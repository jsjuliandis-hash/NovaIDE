/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  End-to-end unit tests for ClaudePtyConnection using an injectable fake PTY, real local
 *  ClaudeHookServer, and real temporary JSONL transcript files.
 *  Run: node --test "out/test/*.test.js"
 *-------------------------------------------------------------------------------------------*/

import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import type { AcpNewSessionResult, AcpPromptResult, AcpRequestHandlers, AcpSessionUpdate } from '../acp';
import { AcpError } from '../agentConnection';
import { ClaudePtyConnection } from '../claudePty/claudePtyConnection';
import type { ClaudePtyLogger, PtyHandle, PtySpawnOptions } from '../claudePty/claudePtyTypes';

const noopLog: ClaudePtyLogger = {
	trace: () => undefined,
	info: () => undefined,
	warn: () => undefined,
	error: () => undefined,
};

interface FakeSpawnRecord {
	readonly file: string;
	readonly args: string[];
	readonly options: PtySpawnOptions;
	readonly handle: FakePtyHandle;
}

class FakePtyHandle implements PtyHandle {
	readonly pid = 0; // 0 prevents taskkill in tests
	readonly written: string[] = [];
	killed = false;
	private dataListeners: ((data: string) => void)[] = [];
	private exitListeners: ((event: { exitCode: number; signal?: number }) => void)[] = [];
	onWrite?: (data: string) => void;

	write(data: string): void {
		this.written.push(data);
		this.onWrite?.(data);
	}

	kill(): void {
		this.killed = true;
	}

	onData(listener: (data: string) => void): { dispose(): void } {
		this.dataListeners.push(listener);
		return { dispose: () => { this.dataListeners = this.dataListeners.filter(l => l !== listener); } };
	}

	onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void } {
		this.exitListeners.push(listener);
		return { dispose: () => { this.exitListeners = this.exitListeners.filter(l => l !== listener); } };
	}

	emitData(data: string): void {
		for (const l of [...this.dataListeners]) {
			l(data);
		}
	}

	emitExit(exitCode: number): void {
		for (const l of [...this.exitListeners]) {
			l({ exitCode });
		}
	}
}

function postHook(baseUrl: string, endpoint: string, token: string, body: unknown): Promise<{ status: number; json: any }> {
	return new Promise((resolve, reject) => {
		const payload = JSON.stringify(body);
		const req = http.request(`${baseUrl}${endpoint}`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'Content-Length': Buffer.byteLength(payload),
				Authorization: `Bearer ${token}`,
			},
		}, res => {
			const chunks: Buffer[] = [];
			res.on('data', c => chunks.push(c));
			res.on('end', () => {
				const raw = Buffer.concat(chunks).toString('utf8');
				resolve({ status: res.statusCode ?? 0, json: raw ? JSON.parse(raw) : undefined });
			});
		});
		req.on('error', reject);
		req.write(payload);
		req.end();
	});
}

function defaultHandlers(onPermission?: (title: string, kind?: string) => 'allow' | 'deny'): AcpRequestHandlers {
	return {
		requestPermission: async ({ toolCall }) => {
			const choice = onPermission ? onPermission(toolCall.title ?? '', toolCall.kind) : 'allow';
			return { outcome: { outcome: 'selected', optionId: choice } };
		},
		readTextFile: async () => ({ content: '' }),
		writeTextFile: async () => null,
	};
}

test('ClaudePtyConnection: lazy spawn, multi-line paste, JSONL streaming, permissions, --resume on model change, and image attachment', async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-pty-conn-test-'));
	const homeDir = path.join(tmpDir, 'home');
	const customCmdDir = path.join(homeDir, '.claude', 'commands');
	fs.mkdirSync(customCmdDir, { recursive: true });
	fs.writeFileSync(path.join(customCmdDir, 'deploy.md'), '---\ndescription: Deploy project\n---\nRun deploy', 'utf8');

	const transcriptsDir = path.join(tmpDir, 'transcripts');
	fs.mkdirSync(transcriptsDir, { recursive: true });

	const spawns: FakeSpawnRecord[] = [];
	const permissionCalls: { title: string; kind?: string }[] = [];

	const started = await ClaudePtyConnection.start({
		cliCommand: 'claude',
		cwd: tmpDir,
		storageDir: path.join(tmpDir, 'storage'),
		homeDir,
		handlers: defaultHandlers((title, kind) => {
			permissionCalls.push({ title, kind });
			return title.includes('forbidden') ? 'deny' : 'allow';
		}),
		log: noopLog,
		pasteSubmitDelayMs: 5,
		readySettleDelayMs: 5,
		tailPollIntervalMs: 30,
		spawner: (file, args, options) => {
			const handle = new FakePtyHandle();
			spawns.push({ file, args, options, handle });
			return handle;
		},
	});
	const conn = started.connection as ClaudePtyConnection;
	const updates: { sessionId: string; update: AcpSessionUpdate }[] = [];
	conn.onDidUpdate(e => updates.push(e));

	try {
		// 1. session/new is lazy: returns configOptions and does NOT spawn a PTY yet
		const created = await conn.request<AcpNewSessionResult>('session/new', { cwd: tmpDir, mcpServers: [] });
		assert.ok(created.sessionId);
		assert.strictEqual(spawns.length, 0);
		assert.ok(created.configOptions?.some(o => o.id === 'model'));
		assert.ok(created.configOptions?.some(o => o.id === 'mode'));
		assert.ok(created.configOptions?.some(o => o.id === 'effort'));

		// Slash commands update emitted via microtask
		await new Promise(r => setTimeout(r, 10));
		const cmdUpdate = updates.find(u => u.update.sessionUpdate === 'available_commands_update');
		assert.ok(cmdUpdate?.update.availableCommands?.some(c => c.name === 'compact'));
		assert.ok(cmdUpdate?.update.availableCommands?.some(c => c.name === 'deploy' && c.description === 'Deploy project'));

		// 2. Setting options before first prompt applies directly to initial spawn flags
		await conn.request('session/set_config_option', { sessionId: created.sessionId, configId: 'model', value: 'sonnet' });
		await conn.request('session/set_config_option', { sessionId: created.sessionId, configId: 'mode', value: 'acceptEdits' });
		await conn.request('session/set_config_option', { sessionId: created.sessionId, configId: 'effort', value: 'high' });

		const transcriptPath = path.join(transcriptsDir, `${created.sessionId}.jsonl`);
		fs.writeFileSync(transcriptPath, '', 'utf8');

		// 3. First prompt spawns PTY, includes image attachment & multi-line bracketed paste
		const promptPromise = conn.request<AcpPromptResult>('session/prompt', {
			sessionId: created.sessionId,
			prompt: [
				{ type: 'text', text: 'Line 1\nLine 2' },
				{ type: 'image', mimeType: 'image/png', data: Buffer.from('fake-png').toString('base64') },
			],
		});

		await new Promise(r => setTimeout(r, 20));
		assert.strictEqual(spawns.length, 1);
		assert.ok(spawns[0].args.includes('--session-id'));
		assert.ok(spawns[0].args.includes(created.sessionId));
		assert.ok(spawns[0].args.includes('--model') && spawns[0].args.includes('sonnet'));
		assert.ok(spawns[0].args.includes('--permission-mode') && spawns[0].args.includes('acceptEdits'));
		assert.ok(spawns[0].args.includes('--effort') && spawns[0].args.includes('high'));

		// Trigger SessionStart hook
		await postHook(conn.hookBaseUrl, '/hooks/session-start', conn.hookAuthToken, {
			session_id: created.sessionId,
			transcript_path: transcriptPath,
			model: 'claude-sonnet-4-5',
		});

		// Wait for bracketed paste write
		await new Promise(r => setTimeout(r, 50));
		const combinedInput = spawns[0].handle.written.join('');
		assert.ok(combinedInput.includes('\x1b[200~'), 'Prompt must use bracketed paste');
		assert.ok(combinedInput.includes('Line 1\nLine 2'));
		assert.ok(combinedInput.includes('attachment-1.png'), 'Image attachment should be saved and referenced');
		assert.ok(combinedInput.endsWith('\r'));

		// Simulate PermissionRequest (allow & deny)
		const permAllow = await postHook(conn.hookBaseUrl, '/hooks/permission-request', conn.hookAuthToken, {
			session_id: created.sessionId,
			tool_name: 'Bash',
			tool_input: { command: 'npm test' },
		});
		assert.strictEqual(permAllow.json.hookSpecificOutput.decision.behavior, 'allow');
		assert.deepStrictEqual(permissionCalls[0], { title: 'npm test', kind: 'execute' });

		const permDeny = await postHook(conn.hookBaseUrl, '/hooks/permission-request', conn.hookAuthToken, {
			session_id: created.sessionId,
			tool_name: 'Bash',
			tool_input: { command: 'forbidden command' },
		});
		assert.strictEqual(permDeny.json.hookSpecificOutput.decision.behavior, 'deny');

		// Append JSONL entries and fire Stop
		fs.appendFileSync(transcriptPath, JSON.stringify({
			type: 'assistant',
			uuid: 'a1',
			message: {
				id: 'msg_1',
				model: 'claude-sonnet-4-5',
				stop_reason: 'end_turn',
				content: [{ type: 'text', text: 'First reply' }],
				usage: { input_tokens: 100, cache_read_input_tokens: 500, output_tokens: 25 },
			},
		}) + '\n', 'utf8');

		await postHook(conn.hookBaseUrl, '/hooks/stop', conn.hookAuthToken, {
			session_id: created.sessionId,
			transcript_path: transcriptPath,
			last_assistant_message: 'First reply',
		});

		const result1 = await promptPromise;
		assert.strictEqual(result1.stopReason, 'end_turn');
		assert.strictEqual(result1.usage?.totalTokens, 625);
		assert.ok(updates.some(u => u.sessionId === created.sessionId && u.update.sessionUpdate === 'agent_message_chunk' && u.update.content?.text === 'First reply'));

		// 4. Mid-conversation model switch triggers --resume respawn on next prompt without re-emitting old history
		await conn.request('session/set_config_option', { sessionId: created.sessionId, configId: 'model', value: 'opus' });
		const updatesBeforeTurn2 = updates.length;

		const prompt2 = conn.request<AcpPromptResult>('session/prompt', {
			sessionId: created.sessionId,
			prompt: [{ type: 'text', text: 'Second turn' }],
		});
		await new Promise(r => setTimeout(r, 20));
		assert.strictEqual(spawns.length, 2);
		assert.strictEqual(spawns[0].handle.killed, true);
		assert.ok(spawns[1].args.includes('--resume'));
		assert.ok(spawns[1].args.includes(created.sessionId));
		assert.ok(spawns[1].args.includes('opus'));

		await postHook(conn.hookBaseUrl, '/hooks/session-start', conn.hookAuthToken, {
			session_id: created.sessionId,
			transcript_path: transcriptPath,
			model: 'claude-opus-4-6',
		});
		await new Promise(r => setTimeout(r, 40));

		// Append only turn 2's response
		fs.appendFileSync(transcriptPath, JSON.stringify({
			type: 'assistant',
			uuid: 'a2',
			message: {
				id: 'msg_2',
				model: 'claude-opus-4-6',
				stop_reason: 'end_turn',
				content: [{ type: 'text', text: 'Second reply' }],
				usage: { input_tokens: 10, cache_read_input_tokens: 700, output_tokens: 20 },
			},
		}) + '\n', 'utf8');
		await postHook(conn.hookBaseUrl, '/hooks/stop', conn.hookAuthToken, {
			session_id: created.sessionId,
			transcript_path: transcriptPath,
			last_assistant_message: 'Second reply',
		});

		const result2 = await prompt2;
		assert.strictEqual(result2.stopReason, 'end_turn');
		const turn2Texts = updates.slice(updatesBeforeTurn2)
			.filter(u => u.update.sessionUpdate === 'agent_message_chunk')
			.map(u => u.update.content?.text);
		assert.deepStrictEqual(turn2Texts, ['Second reply']);
	} finally {
		conn.dispose();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('ClaudePtyConnection: cancellation sends Escape and resolves cancelled; two concurrent sessions stay isolated', async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-pty-cancel-test-'));
	const spawns: FakeSpawnRecord[] = [];

	const started = await ClaudePtyConnection.start({
		cliCommand: 'claude',
		cwd: tmpDir,
		storageDir: path.join(tmpDir, 'storage'),
		handlers: defaultHandlers(),
		log: noopLog,
		pasteSubmitDelayMs: 5,
		readySettleDelayMs: 5,
		cancelFallbackMs: 60,
		spawner: (file, args, options) => {
			const handle = new FakePtyHandle();
			spawns.push({ file, args, options, handle });
			return handle;
		},
	});
	const conn = started.connection as ClaudePtyConnection;
	const bySession = new Map<string, string[]>();
	conn.onDidUpdate(({ sessionId, update }) => {
		if (update.sessionUpdate === 'agent_message_chunk' && update.content?.text) {
			const arr = bySession.get(sessionId) ?? [];
			arr.push(update.content.text);
			bySession.set(sessionId, arr);
		}
	});

	try {
		const s1 = await conn.request<AcpNewSessionResult>('session/new', { cwd: tmpDir, mcpServers: [] });
		const s2 = await conn.request<AcpNewSessionResult>('session/new', { cwd: tmpDir, mcpServers: [] });
		const t1 = path.join(tmpDir, `${s1.sessionId}.jsonl`);
		const t2 = path.join(tmpDir, `${s2.sessionId}.jsonl`);
		fs.writeFileSync(t1, '', 'utf8');
		fs.writeFileSync(t2, '', 'utf8');

		const p1 = conn.request<AcpPromptResult>('session/prompt', { sessionId: s1.sessionId, prompt: [{ type: 'text', text: 'Task 1' }] });
		const p2 = conn.request<AcpPromptResult>('session/prompt', { sessionId: s2.sessionId, prompt: [{ type: 'text', text: 'Task 2' }] });

		await new Promise(r => setTimeout(r, 20));
		assert.strictEqual(spawns.length, 2);
		await postHook(conn.hookBaseUrl, '/hooks/session-start', conn.hookAuthToken, { session_id: s1.sessionId, transcript_path: t1 });
		await postHook(conn.hookBaseUrl, '/hooks/session-start', conn.hookAuthToken, { session_id: s2.sessionId, transcript_path: t2 });
		await new Promise(r => setTimeout(r, 40));

		// Cancel s1 without firing Stop — fallback Escape + Ctrl+C resolves cancelled
		conn.notify('session/cancel', { sessionId: s1.sessionId });
		const res1 = await p1;
		assert.strictEqual(res1.stopReason, 'cancelled');
		assert.ok(spawns[0].handle.written.includes('\x1b'));

		// Meanwhile s2 completes normally with its own transcript
		fs.appendFileSync(t2, JSON.stringify({
			type: 'assistant',
			uuid: 's2-a1',
			message: { id: 'msg_s2', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Only for S2' }] },
		}) + '\n', 'utf8');
		await postHook(conn.hookBaseUrl, '/hooks/stop', conn.hookAuthToken, { session_id: s2.sessionId, transcript_path: t2 });
		const res2 = await p2;
		assert.strictEqual(res2.stopReason, 'end_turn');
		assert.deepStrictEqual(bySession.get(s1.sessionId) ?? [], []);
		assert.deepStrictEqual(bySession.get(s2.sessionId), ['Only for S2']);
	} finally {
		conn.dispose();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('ClaudePtyConnection: pre-hook Trust Folder confirmation and unauthenticated AcpError(-32000)', async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-pty-edge-test-'));
	const spawns: FakeSpawnRecord[] = [];
	let trustAnswer = false;
	const trustFolders: string[] = [];

	const started = await ClaudePtyConnection.start({
		cliCommand: 'claude',
		cwd: tmpDir,
		storageDir: path.join(tmpDir, 'storage'),
		handlers: defaultHandlers(),
		log: noopLog,
		pasteSubmitDelayMs: 5,
		readySettleDelayMs: 5,
		confirmTrustFolder: async folder => {
			trustFolders.push(folder);
			return trustAnswer;
		},
		spawner: (file, args, options) => {
			const handle = new FakePtyHandle();
			spawns.push({ file, args, options, handle });
			return handle;
		},
	});
	const conn = started.connection as ClaudePtyConnection;

	try {
		// 1. Declined Trust Folder rejects startup and never sends Enter
		const s1 = await conn.request<AcpNewSessionResult>('session/new', { cwd: tmpDir, mcpServers: [] });
		const p1 = conn.request<AcpPromptResult>('session/prompt', { sessionId: s1.sessionId, prompt: [{ type: 'text', text: 'hi' }] });
		await new Promise(r => setTimeout(r, 15));
		spawns[0].handle.emitData('Do you trust the files in this folder?');
		await assert.rejects(p1, /not trusted/i);
		assert.strictEqual(trustFolders.length, 1);
		assert.ok(spawns[0].handle.written.includes('\x1b'));
		assert.strictEqual(spawns[0].handle.written.includes('\r'), false);

		// 2. Accepted Trust Folder moves off "No, exit" with Ctrl+N, then Enter
		trustAnswer = true;
		const sAccept = await conn.request<AcpNewSessionResult>('session/new', { cwd: tmpDir, mcpServers: [] });
		const pAccept = conn.request<AcpPromptResult>('session/prompt', { sessionId: sAccept.sessionId, prompt: [{ type: 'text', text: 'hi' }] });
		pAccept.catch(() => undefined);
		await new Promise(r => setTimeout(r, 15));
		const acceptSpawn = spawns[spawns.length - 1].handle;
		acceptSpawn.emitData('Quick safety check: Is this a project you created or one you trust?\n> No, exit\nYes, I trust this folder');
		await new Promise(r => setTimeout(r, 80));
		const acceptedKeys = acceptSpawn.written.join('');
		assert.ok(acceptedKeys.includes('\x0e'), 'Ctrl+N should move to Yes');
		assert.ok(acceptedKeys.includes('\r'), 'Enter should confirm Yes');
		assert.ok(acceptedKeys.indexOf('\x0e') < acceptedKeys.indexOf('\r'));
		assert.strictEqual(acceptedKeys.includes('\t'), false);
		assert.strictEqual(acceptedKeys.includes('\x1b'), false);

		// 3. Unauthenticated login screen rejects with AcpError code -32000
		const s2 = await conn.request<AcpNewSessionResult>('session/new', { cwd: tmpDir, mcpServers: [] });
		const p2 = conn.request<AcpPromptResult>('session/prompt', { sessionId: s2.sessionId, prompt: [{ type: 'text', text: 'hi' }] });
		await new Promise(r => setTimeout(r, 15));
		spawns[spawns.length - 1].handle.emitData('Select login method:\n1. Claude account with subscription');
		await assert.rejects(p2, (err: unknown) => err instanceof AcpError && err.code === -32000);
	} finally {
		conn.dispose();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('ClaudePtyConnection: pre-hook Bypass Permissions warning is confirmed in the IDE and answered', async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-pty-bypass-test-'));
	const spawns: FakeSpawnRecord[] = [];
	let bypassAnswer = false;
	let bypassAsks = 0;
	// Text as Claude Code renders it in the PTY (spaces collapsed by cursor moves).
	const warning = 'WARNING:ClaudeCoderunninginBypassPermissionsmode\nInBypassPermissionsmode,ClaudeCodewillnotaskforyourapproval\n> 1. No, exit\n2. Yes, I accept';

	const started = await ClaudePtyConnection.start({
		cliCommand: 'claude',
		cwd: tmpDir,
		storageDir: path.join(tmpDir, 'storage'),
		handlers: defaultHandlers(),
		log: noopLog,
		pasteSubmitDelayMs: 5,
		readySettleDelayMs: 5,
		confirmBypassPermissions: async () => {
			bypassAsks++;
			return bypassAnswer;
		},
		spawner: (file, args, options) => {
			const handle = new FakePtyHandle();
			spawns.push({ file, args, options, handle });
			return handle;
		},
	});
	const conn = started.connection as ClaudePtyConnection;

	try {
		// 1. Declined: Escape (No, exit) and startup rejects right away instead of timing out
		const s1 = await conn.request<AcpNewSessionResult>('session/new', { cwd: tmpDir, mcpServers: [] });
		await conn.request('session/set_mode', { sessionId: s1.sessionId, modeId: 'bypassPermissions' });
		const p1 = conn.request<AcpPromptResult>('session/prompt', { sessionId: s1.sessionId, prompt: [{ type: 'text', text: 'hi' }] });
		await new Promise(r => setTimeout(r, 15));
		assert.ok(spawns[0].args.join(' ').includes('--permission-mode bypassPermissions'));
		spawns[0].handle.emitData(warning);
		await assert.rejects(p1, /Bypass Permissions mode was not accepted/);
		assert.strictEqual(spawns[0].handle.written.join(''), '\x1b');

		// 2. Accepted: Ctrl+N moves to "Yes, I accept", then Enter
		bypassAnswer = true;
		const s2 = await conn.request<AcpNewSessionResult>('session/new', { cwd: tmpDir, mcpServers: [] });
		await conn.request('session/set_mode', { sessionId: s2.sessionId, modeId: 'bypassPermissions' });
		const p2 = conn.request<AcpPromptResult>('session/prompt', { sessionId: s2.sessionId, prompt: [{ type: 'text', text: 'hi' }] });
		p2.catch(() => undefined);
		await new Promise(r => setTimeout(r, 15));
		const acceptSpawn = spawns[spawns.length - 1].handle;
		acceptSpawn.emitData(warning);
		await new Promise(r => setTimeout(r, 80));
		assert.strictEqual(acceptSpawn.written.join(''), '\x0e\r');
		assert.strictEqual(bypassAsks, 2);

		// 3. Once accepted, a later warning on the same connection is answered without asking again
		const s3 = await conn.request<AcpNewSessionResult>('session/new', { cwd: tmpDir, mcpServers: [] });
		const p3 = conn.request<AcpPromptResult>('session/prompt', { sessionId: s3.sessionId, prompt: [{ type: 'text', text: 'hi' }] });
		p3.catch(() => undefined);
		await new Promise(r => setTimeout(r, 15));
		const againSpawn = spawns[spawns.length - 1].handle;
		againSpawn.emitData(warning);
		await new Promise(r => setTimeout(r, 80));
		assert.strictEqual(againSpawn.written.join(''), '\x0e\r');
		assert.strictEqual(bypassAsks, 2);
	} finally {
		conn.dispose();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});
