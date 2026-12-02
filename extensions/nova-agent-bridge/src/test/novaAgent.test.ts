/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Unit tests of the Nova Agent pieces that run without vscode: Cline event translation, tool
 *  policies, memory, models, prompt and scheduled tasks. Event shapes were recorded from
 *  @cline/sdk 0.2.2 with a local model on 2026-12-02. Run: node --test "out/test/*.test.js"
 *-------------------------------------------------------------------------------------------*/

import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { novaToolPolicies, toClineInput, toClineMcpSettings } from '../cline/clineConnection';
import { absolutizePaths, CLINE_TOOL_KINDS, ClineTurnTranslator, describeClineTool, stopReasonOf } from '../cline/clineEvents';
import { cronMatches, formatScheduleSpec, nextRun, parseScheduleSpec } from '../cline/cronSchedule';
import { MEMORY_LIMITS, NovaMemory } from '../cline/novaMemory';
import { parseLocalModels, parseOpenRouterModels, selectCatalogModels } from '../cline/novaModels';
import { buildSystemPrompt, DEFAULT_SOUL } from '../cline/novaPrompt';

const cwd = path.resolve('/work/project');
const lead = { agentId: 'agent_1', parentAgentId: null };

test('a turn becomes ACP updates: text by model call, reasoning, tool call with diff, usage', () => {
	const translator = new ClineTurnTranslator('t', cwd, 114688);
	const updates = [
		{ type: 'iteration_start', iteration: 1, ...lead },
		{ type: 'content_start', contentType: 'reasoning', reasoning: 'Vou criar', ...lead },
		{ type: 'usage', inputTokens: 2710, outputTokens: 85, cacheReadTokens: 2182, totalCost: 0, ...lead },
		{ type: 'content_start', contentType: 'tool', toolName: 'editor', toolCallId: 'c1', input: { path: 'hello.txt', new_text: 'oi' }, ...lead },
		{ type: 'content_end', contentType: 'tool', toolName: 'editor', toolCallId: 'c1', output: { query: 'edit:hello.txt', result: 'File created', success: true }, ...lead },
		{ type: 'iteration_start', iteration: 2, ...lead },
		{ type: 'content_start', contentType: 'text', text: 'Pronto', ...lead },
		{ type: 'content_start', contentType: 'text', text: '.', ...lead }
	].flatMap(event => translator.translate(event));
	const file = path.join(cwd, 'hello.txt');
	assert.deepStrictEqual(updates, [
		{ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Vou criar' } },
		{ sessionUpdate: 'usage_update', used: 2795, size: 114688, cost: { amount: 0, currency: 'USD' } },
		{ sessionUpdate: 'tool_call', toolCallId: 'c1', title: '', kind: 'edit', status: 'in_progress', locations: [{ path: file }] },
		{ sessionUpdate: 'tool_call_update', toolCallId: 'c1', title: '', kind: 'edit', status: 'completed', rawOutput: 'File created', locations: [{ path: file }], content: [{ type: 'diff', path: file, oldText: null, newText: 'oi' }] },
		{ sessionUpdate: 'agent_message_chunk', messageId: 't-2', content: { type: 'text', text: 'Pronto' } },
		{ sessionUpdate: 'agent_message_chunk', messageId: 't-2', content: { type: 'text', text: '.' } }
	]);
	assert.strictEqual(translator.text, 'Pronto.');
});

test('a rejected or failed tool call is reported as failed; subagent text stays out of the chat', () => {
	const translator = new ClineTurnTranslator('t', cwd, undefined);
	translator.translate({ type: 'content_start', contentType: 'tool', toolName: 'run_commands', toolCallId: 'c2', input: { commands: ['echo nova'] }, ...lead });
	const [failed] = translator.translate({ type: 'content_end', contentType: 'tool', toolName: 'run_commands', toolCallId: 'c2', error: 'The user rejected this tool call.', ...lead });
	assert.strictEqual(failed.status, 'failed');
	assert.strictEqual(failed.title, 'echo nova');
	const sub = { agentId: 'agent_2', parentAgentId: 'agent_1' };
	assert.deepStrictEqual(translator.translate({ type: 'content_start', contentType: 'text', text: 'sub', ...sub }), []);
	const [subTool] = translator.translate({ type: 'content_start', contentType: 'tool', toolName: 'read_files', toolCallId: 'c3', input: { files: [{ path: 'a.ts' }] }, ...sub });
	assert.strictEqual(subTool.title, '↳ a.ts');
	assert.deepStrictEqual(translator.translate({ type: 'usage', inputTokens: 1, outputTokens: 1, ...lead }), [], 'no donut without a context window');
});

test('Cline tools are described like ACP tools', () => {
	assert.deepStrictEqual(describeClineTool('read_files', { files: [{ path: 'src/a.ts' }, 'b.ts'] }, cwd), { kind: 'read', title: '', paths: [path.join(cwd, 'src/a.ts'), path.join(cwd, 'b.ts')] });
	assert.deepStrictEqual(describeClineTool('search_codebase', { queries: ['foo', 'bar'] }, cwd), { kind: 'search', title: 'foo, bar', paths: [] });
	assert.deepStrictEqual(describeClineTool('nova-browser__browser_snapshot', {}, cwd), { kind: 'other', title: 'nova-browser: browser_snapshot', paths: [] });
	assert.deepStrictEqual(absolutizePaths({ files: [{ path: 'a.ts', start_line: 1 }, 'b.ts', path.resolve('/abs.ts')], note: 'x' }, cwd), { files: [{ path: path.join(cwd, 'a.ts'), start_line: 1 }, path.join(cwd, 'b.ts'), path.resolve('/abs.ts')], note: 'x' });
	assert.strictEqual(stopReasonOf('completed'), 'end_turn');
	assert.strictEqual(stopReasonOf('aborted'), 'cancelled');
	assert.strictEqual(stopReasonOf('max_iterations'), 'max_turn_requests');
});

test('tool policies: unlisted tools ask, reading runs alone, terminal commands always ask', () => {
	const policies = novaToolPolicies({ run_commands: { autoApprove: true }, memory: { autoApprove: true } });
	assert.deepStrictEqual(policies['*'], { autoApprove: false });
	assert.deepStrictEqual(policies.run_commands, { autoApprove: false }, 'extra policies cannot auto-approve commands');
	assert.deepStrictEqual(policies.read_files, { autoApprove: true });
	assert.deepStrictEqual(policies.editor, { autoApprove: false });
	assert.deepStrictEqual(policies.memory, { autoApprove: true });
	for (const tool of Object.keys(CLINE_TOOL_KINDS)) {
		assert.ok(policies[tool], `tool ${tool} has an explicit policy`);
	}
});

test('every built-in tool of the installed Cline SDK has a Nova policy (fails when an SDK update adds one)', async () => {
	const entry = path.join(__dirname, '..', '..', 'node_modules', '@cline', 'sdk', 'dist', 'index.js');
	if (!fs.existsSync(entry)) {
		return; // dependencies not installed
	}
	const importModule = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<{ ALL_DEFAULT_TOOL_NAMES?: string[] }>;
	const sdk = await importModule(pathToFileURL(entry).href);
	const policies = novaToolPolicies();
	const missing = (sdk.ALL_DEFAULT_TOOL_NAMES ?? []).filter(tool => !policies[tool] || !CLINE_TOOL_KINDS[tool]);
	assert.deepStrictEqual(missing, []);
});

test('the Nova MCP server becomes Cline MCP settings; prompts become text, images and files', () => {
	assert.deepStrictEqual(toClineMcpSettings([{ type: 'http', name: 'nova-browser', url: 'http://127.0.0.1:47800/mcp', headers: [{ name: 'Authorization', value: 'Bearer x' }] }, { type: 'stdio', name: 'ignored' }]), {
		mcpServers: { 'nova-browser': { type: 'streamableHttp', url: 'http://127.0.0.1:47800/mcp', headers: { Authorization: 'Bearer x' } } }
	});
	const file = path.resolve('/work/project/a.ts');
	assert.deepStrictEqual(toClineInput([{ type: 'text', text: 'oi' }, { type: 'image', mimeType: 'image/png', data: 'AAA' }, { type: 'resource_link', uri: pathToFileURL(file).href, name: 'a.ts' }]), {
		text: 'oi', userImages: ['data:image/png;base64,AAA'], userFiles: [file]
	});
});

test('memory: add, replace, remove, limits and the session snapshot', () => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-memory-'));
	try {
		const memory = new NovaMemory(folder);
		assert.strictEqual(memory.snapshot(), '');
		assert.match(memory.apply({ action: 'add', content: 'Projeto usa tabs' }), /^Added/);
		assert.match(memory.apply({ action: 'add', target: 'user', content: 'Prefere pt-BR' }), /^Added/);
		assert.match(memory.apply({ action: 'replace', old_text: 'tabs', content: 'Projeto usa tabs, nunca espaços' }), /^Replaced/);
		assert.match(memory.apply({ action: 'remove', old_text: 'nada disso' }), /^Error: no entry/);
		assert.match(memory.apply({ action: 'add', content: 'x'.repeat(MEMORY_LIMITS.memory) }), /^Error: MEMORY\.md would have/);
		assert.strictEqual(memory.snapshot(), '<memory>\n- Projeto usa tabs, nunca espaços\n</memory>\n<user-profile>\n- Prefere pt-BR\n</user-profile>');
		assert.match(memory.apply({ action: 'remove', target: 'user', old_text: 'pt-BR' }), /^Removed/);
		assert.deepStrictEqual(memory.entries('user'), []);
	} finally {
		fs.rmSync(folder, { recursive: true, force: true });
	}
});

test('local models from an OpenAI-compatible /models answer; catalog models filtered and capped', () => {
	assert.deepStrictEqual(parseLocalModels('http://127.0.0.1:2021/v1', { data: [{ id: 'inkling-2-mini', meta: { n_ctx: 114688 }, architecture: { input_modalities: ['text', 'image'] } }, { id: 'tiny' }] }).map(m => [m.value, m.contextWindow, m.images]), [
		['local|http://127.0.0.1:2021/v1|inkling-2-mini', 114688, true],
		['local|http://127.0.0.1:2021/v1|tiny', 32768, false]
	]);
	const selected = selectCatalogModels([
		{ id: 'old', releaseDate: '2024-01-01', capabilities: ['tools'] },
		{ id: 'new', releaseDate: '2026-11-01', capabilities: ['tools'] },
		{ id: 'no-tools', releaseDate: '2026-11-02', capabilities: ['images'] },
		{ id: 'gone', releaseDate: '2026-11-03', capabilities: ['tools'], status: 'deprecated' },
		{ id: 'tts', releaseDate: '2026-11-04', operation: 'speech' }
	]);
	assert.deepStrictEqual(selected.map(m => m.id), ['new', 'old']);
});

test('catalog models: free models skip the cap; OpenRouter live catalog keeps text models with tools', () => {
	const paid = Array.from({ length: 40 }, (_, i) => ({ id: `paid-${String(i).padStart(2, '0')}`, releaseDate: `2026-11-${String(i % 28 + 1).padStart(2, '0')}`, capabilities: ['tools'] }));
	const selected = selectCatalogModels([...paid, { id: 'old/model:free', releaseDate: '2024-01-01', capabilities: ['tools'] }, { id: 'openrouter/free', capabilities: ['tools'] }]);
	assert.deepStrictEqual([selected.length, selected[0].id, selected[1].id], [27, 'old/model:free', 'openrouter/free']);
	assert.strictEqual(selectCatalogModels(paid, Infinity).length, 40, 'no cap for the live OpenRouter catalog');
	const live = parseOpenRouterModels({
		data: [
			{ id: 'a/b:free', name: 'A B', created: 1764633600, context_length: 131072, pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'], architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
			{ id: 'openrouter/free', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'] },
			{ id: 'no-tools:free', pricing: { prompt: '0', completion: '0' }, supported_parameters: [] },
			{ id: 'music', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'], architecture: { output_modalities: ['text', 'audio'] } },
			{ id: 'paid', pricing: { prompt: '0.000001', completion: '0.000002' }, supported_parameters: ['tools'] },
			{ id: 'image-gen', supported_parameters: ['tools'], architecture: { output_modalities: ['image', 'text'] } },
			{ id: 'video-gen', supported_parameters: ['tools'], architecture: { output_modalities: ['video'] } }
		]
	});
	assert.deepStrictEqual(live.map(m => [m.id, m.contextWindow, m.capabilities, m.releaseDate]), [
		['a/b:free', 131072, ['tools', 'images'], '2025-12-02'],
		['openrouter/free', undefined, ['tools'], undefined],
		['paid', undefined, ['tools'], undefined]
	]);
});

test('system prompt: persona, Nova rules, manual and memory', () => {
	const prompt = buildSystemPrompt({ soul: '', cwd: 'D:/proj', manual: 'Use ide_open_file.', memory: '<memory>\n- x\n</memory>', platform: 'win32', hasMemoryTool: true, hasSubagents: false });
	assert.ok(prompt.startsWith(DEFAULT_SOUL.trim()));
	assert.match(prompt, /Windows \(PowerShell\)\. Pasta de trabalho \(projeto aberto\): D:\/proj\./);
	assert.match(prompt, /Comandos de terminal sempre pedem aprovação/);
	assert.match(prompt, /## Manual da Nova IDE \(resumo\)\nUse ide_open_file\./);
	assert.match(prompt, /ferramenta memory/);
	assert.doesNotMatch(prompt, /spawn_agent/);
	assert.match(prompt, /<memory>\n- x\n<\/memory>\n$/);
});

test('scheduled tasks: spec files and cron expressions', () => {
	const spec = parseScheduleSpec('revisao', formatScheduleSpec({ title: 'Revisão "semanal"', schedule: '0 9 * * 1-5', prompt: 'Revise as dependências.', workspace: 'D:/proj', model: undefined, mode: 'acceptEdits', enabled: true }));
	assert.deepStrictEqual(spec, { id: 'revisao', title: 'Revisão \'semanal\'', schedule: '0 9 * * 1-5', prompt: 'Revise as dependências.', workspace: 'D:/proj', model: undefined, mode: 'acceptEdits', enabled: true });
	assert.strictEqual(parseScheduleSpec('x', '---\nschedule: 61 * * * *\n---\nfaça').error, 'invalid schedule field "61"');
	assert.strictEqual(parseScheduleSpec('x', '---\nschedule: "@daily"\nmode: yolo\n---\nfaça').mode, 'plan', 'unknown modes fall back to plan');
	const monday9 = new Date(2026, 11, 7, 9, 0); // Monday
	assert.ok(cronMatches('0 9 * * 1-5', monday9));
	assert.ok(!cronMatches('0 9 * * 1-5', new Date(2026, 11, 6, 9, 0)), 'not on Sunday');
	assert.ok(cronMatches('*/15 * * * *', new Date(2026, 11, 6, 3, 45)));
	assert.ok(cronMatches('0 0 1 * sun', new Date(2026, 10, 1, 0, 0)), 'day of month OR weekday when both are set');
	assert.deepStrictEqual(nextRun('30 7 * * *', new Date(2026, 11, 2, 8, 0)), new Date(2026, 11, 3, 7, 30));
});
