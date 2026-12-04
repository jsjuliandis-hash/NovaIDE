/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Unit tests for Claude Code JSONL incremental line buffer, translator, tool descriptors,
 *  usage deduplication, and file tailer. Run: node --test "out/test/*.test.js"
 *-------------------------------------------------------------------------------------------*/

import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { AcpToolContentItem, diffText } from '../activityLog';
import { ClaudeJsonlTranslator, JsonlFileTailer, JsonlLineBuffer } from '../claudePty/claudeJsonlTranslator';
import { contextWindowForClaudeModel, describeClaudeTool } from '../claudePty/claudeToolDescribe';

test('JsonlLineBuffer preserves truncated EOF lines until newline arrives', () => {
	const buf = new JsonlLineBuffer();
	assert.deepStrictEqual(buf.push('{"a":1}\n{"b":'), ['{"a":1}']);
	assert.strictEqual(buf.bufferedLength, 5);
	assert.deepStrictEqual(buf.flushIfCompleteJson(), []);
	assert.deepStrictEqual(buf.push('2}\r\n{"c":3}'), ['{"b":2}']);
	assert.deepStrictEqual(buf.flushIfCompleteJson(), ['{"c":3}']);
	assert.strictEqual(buf.bufferedLength, 0);
});

test('describeClaudeTool maps built-in and MCP tools including diffs and nova-browser title', () => {
	const edit = describeClaudeTool('Edit', {
		file_path: 'src/app.ts',
		old_string: 'const a = 1;\nconst b = 2;',
		new_string: 'const a = 1;\nconst b = 3;',
	});
	assert.strictEqual(edit.kind, 'edit');
	assert.strictEqual(edit.title, 'src/app.ts');
	assert.deepStrictEqual(edit.locations, [{ path: 'src/app.ts' }]);
	assert.strictEqual(diffText(edit.diffContent), '@@ src/app.ts\n- const b = 2;\n+ const b = 3;');

	const write = describeClaudeTool('Write', { file_path: 'src/new.ts', content: 'export const x = 1;' });
	assert.strictEqual(diffText(write.diffContent), '@@ src/new.ts\n+ export const x = 1;');

	const mcp = describeClaudeTool('mcp__nova-browser__ide_open_file', { path: 'README.md' });
	assert.ok(/nova-browser/.test(mcp.title), `Expected nova-browser in "${mcp.title}"`);
	assert.deepStrictEqual(mcp.locations, [{ path: 'README.md' }]);

	assert.strictEqual(contextWindowForClaudeModel('claude-sonnet-4-5'), 200_000);
	assert.strictEqual(contextWindowForClaudeModel('claude-sonnet-5-5'), 400_000);
	assert.strictEqual(contextWindowForClaudeModel('claude-opus-5-5'), 400_000);
	assert.strictEqual(contextWindowForClaudeModel('claude-haiku-5-5'), 400_000);
	assert.strictEqual(contextWindowForClaudeModel('claude-opus-4-6[1m]'), 1_000_000);
});

test('ClaudeJsonlTranslator handles real Claude 2.1.x multi-block assistant lines, deduplicates usage by message.id, and emits tool updates', () => {
	const translator = new ClaudeJsonlTranslator();
	translator.beginTurn();

	// Sidechain entries must be ignored.
	assert.deepStrictEqual(translator.processEntry({
		type: 'assistant',
		uuid: 'side-1',
		isSidechain: true,
		message: { id: 'msg_side', content: [{ type: 'text', text: 'subagent output' }] },
	}), []);

	// Block 0: thinking (non-empty) + usage snapshot for msg_1
	const u1 = translator.processEntry({
		type: 'assistant',
		uuid: 'u-1',
		apiBlockIndex: 0,
		message: {
			id: 'msg_1',
			model: 'claude-haiku-5-5',
			stop_reason: 'tool_use',
			content: [{ type: 'thinking', thinking: 'Let me run echo.' }],
			usage: {
				input_tokens: 2,
				cache_creation_input_tokens: 30000,
				cache_read_input_tokens: 20000,
				output_tokens: 80,
				output_tokens_details: { thinking_tokens: 40 },
			},
		},
	});
	assert.strictEqual(u1[0].sessionUpdate, 'agent_thought_chunk');
	assert.strictEqual(u1[0].content?.text, 'Let me run echo.');
	assert.strictEqual(u1[1].sessionUpdate, 'usage_update');
	assert.strictEqual(u1[1].used, 50082);
	assert.strictEqual(u1[1].size, 400_000);

	// Block 1 of the SAME message.id (tool_use) with updated output_tokens — must NOT double-count msg_1 usage
	const u2 = translator.processEntry({
		type: 'assistant',
		uuid: 'u-2',
		apiBlockIndex: 1,
		message: {
			id: 'msg_1',
			model: 'claude-haiku-5-5',
			stop_reason: 'tool_use',
			content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo NOVA_PTY_OK' } }],
			usage: {
				input_tokens: 2,
				cache_creation_input_tokens: 30000,
				cache_read_input_tokens: 20000,
				output_tokens: 160,
				output_tokens_details: { thinking_tokens: 65 },
			},
		},
	});
	assert.strictEqual(u2[0].sessionUpdate, 'tool_call');
	assert.strictEqual(u2[0].toolCallId, 'toolu_1');
	assert.strictEqual(u2[0].kind, 'execute');
	assert.strictEqual(u2[0].title, 'echo NOVA_PTY_OK');

	// Duplicate UUID is completely ignored.
	assert.deepStrictEqual(translator.processEntry({
		type: 'assistant',
		uuid: 'u-2',
		apiBlockIndex: 1,
		message: { id: 'msg_1', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo NOVA_PTY_OK' } }] },
	}), []);

	// User tool_result (completed)
	const u3 = translator.processEntry({
		type: 'user',
		uuid: 'u-3',
		message: {
			role: 'user',
			content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'NOVA_PTY_OK', is_error: false }],
		},
	});
	assert.strictEqual(u3.length, 1);
	assert.strictEqual(u3[0].sessionUpdate, 'tool_call_update');
	assert.strictEqual(u3[0].status, 'completed');
	assert.strictEqual(u3[0].rawOutput, 'NOVA_PTY_OK');

	// Second API call (msg_2) with final text + usage
	const u4 = translator.processEntry({
		type: 'assistant',
		uuid: 'u-4',
		apiBlockIndex: 0,
		message: {
			id: 'msg_2',
			model: 'claude-haiku-5-5',
			stop_reason: 'end_turn',
			content: [{ type: 'text', text: 'NOVA_PTY_OK' }],
			usage: {
				input_tokens: 2,
				cache_creation_input_tokens: 200,
				cache_read_input_tokens: 50000,
				output_tokens: 13,
			},
		},
	});
	assert.strictEqual(u4[0].sessionUpdate, 'agent_message_chunk');
	assert.strictEqual(u4[0].messageId, 'msg_2');
	assert.strictEqual(u4[0].content?.text, 'NOVA_PTY_OK');

	const summary = translator.endTurn();
	assert.strictEqual(summary.stopReason, 'end_turn');
	// msg_1 (50162) + msg_2 (50215) = 100377 (msg_1 counted ONCE with its final 160 output_tokens)
	assert.strictEqual(summary.usage?.totalTokens, 50162 + 50215);
	assert.strictEqual(summary.usage?.outputTokens, 173);
	assert.strictEqual(summary.usage?.thoughtTokens, 65);
	assert.deepStrictEqual(summary.meta?.quota?.model_usage, [
		{ model: 'claude-haiku-5-5', token_count: { totalTokens: 100377 } },
	]);
});

test('ClaudeJsonlTranslator preserves Edit diff on tool_call_update and marks tool errors as failed', () => {
	const translator = new ClaudeJsonlTranslator();
	translator.beginTurn();

	translator.processEntry({
		type: 'assistant',
		uuid: 'e-1',
		message: {
			id: 'msg_e1',
			content: [{
				type: 'tool_use',
				id: 'toolu_edit',
				name: 'Edit',
				input: { file_path: 'src/index.ts', old_string: 'oldLine', new_string: 'newLine' },
			}],
		},
	});

	const updates = translator.processEntry({
		type: 'user',
		uuid: 'e-2',
		message: {
			role: 'user',
			content: [{
				type: 'tool_result',
				tool_use_id: 'toolu_edit',
				content: '<tool_use_error>File has not been read yet</tool_use_error>',
				is_error: true,
			}],
		},
	});
	assert.strictEqual(updates.length, 1);
	assert.strictEqual(updates[0].status, 'failed');
	assert.strictEqual(updates[0].rawOutput, '<tool_use_error>File has not been read yet</tool_use_error>');
	const diff = diffText(updates[0].content as unknown as readonly AcpToolContentItem[]);
	assert.strictEqual(diff, '@@ src/index.ts\n- oldLine\n+ newLine');
});

test('JsonlFileTailer reads incremental appends and handles partial line writes safely', () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-tailer-test-'));
	const file = path.join(tmpDir, 'session.jsonl');
	try {
		fs.writeFileSync(file, '{"line":1}\n{"line":', 'utf8');
		const seen: string[] = [];
		const tailer = new JsonlFileTailer(file, line => seen.push(line), 50);
		tailer.start();
		assert.deepStrictEqual(seen, ['{"line":1}']);

		// Complete line 2 and append line 3
		fs.appendFileSync(file, '2}\n{"line":3}\n', 'utf8');
		tailer.flush();
		assert.deepStrictEqual(seen, ['{"line":1}', '{"line":2}', '{"line":3}']);
		tailer.dispose();
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('ClaudeJsonlTranslator skips the "No response requested." filler of --resume but keeps other synthetic answers', () => {
	const translator = new ClaudeJsonlTranslator();
	translator.beginTurn();
	const filler = translator.processEntry({ type: 'assistant', uuid: 'f1', message: { id: 'm-f', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'No response requested.' }] } });
	const apiError = translator.processEntry({ type: 'assistant', uuid: 'f2', message: { id: 'm-e', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: Connection refused' }] } });
	assert.deepStrictEqual({ filler, hasStop: translator.hasFinalStopReason(), apiError: apiError.map(u => u.sessionUpdate) }, { filler: [], hasStop: true, apiError: ['agent_message_chunk'] });
});
