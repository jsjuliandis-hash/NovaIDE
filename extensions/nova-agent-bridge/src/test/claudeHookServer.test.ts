/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Unit tests for ClaudeHookServer (Bearer auth, SessionStart, PermissionRequest allow/deny,
 *  Stop, unknown session isolation, config file generation, and cleanup).
 *  Run: node --test "out/test/*.test.js"
 *-------------------------------------------------------------------------------------------*/

import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { ClaudeHookServer, convertMcpServersToClaudeConfig } from '../claudePty/claudeHookServer';
import type { ClaudePtyLogger } from '../claudePty/claudePtyTypes';

const noopLog: ClaudePtyLogger = {
	trace: () => undefined,
	info: () => undefined,
	warn: () => undefined,
	error: () => undefined,
};

function postJson(url: string, body: unknown, token?: string): Promise<{ status: number; json: any }> {
	return new Promise((resolve, reject) => {
		const payload = JSON.stringify(body);
		const req = http.request(url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'Content-Length': Buffer.byteLength(payload),
				...(token ? { Authorization: `Bearer ${token}` } : {}),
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

test('convertMcpServersToClaudeConfig converts ACP http and stdio servers', () => {
	const converted = convertMcpServersToClaudeConfig([
		{
			type: 'http',
			name: 'nova-browser',
			url: 'http://127.0.0.1:47800/mcp',
			headers: [{ name: 'Authorization', value: 'Bearer secret' }],
		},
		{
			name: 'local-tool',
			command: 'node',
			args: ['server.js'],
			env: [{ name: 'FOO', value: 'bar' }],
		},
	]);
	assert.deepStrictEqual(converted, {
		mcpServers: {
			'nova-browser': {
				type: 'http',
				url: 'http://127.0.0.1:47800/mcp',
				headers: { Authorization: 'Bearer secret' },
			},
			'local-tool': {
				type: 'stdio',
				command: 'node',
				args: ['server.js'],
				env: { FOO: 'bar' },
			},
		},
	});
	assert.strictEqual(convertMcpServersToClaudeConfig([]), undefined);
});

test('ClaudeHookServer enforces Bearer auth, routes hooks by session_id, and cleans up temp files', async () => {
	const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-hook-server-test-'));
	const server = new ClaudeHookServer({
		storageDir,
		log: noopLog,
		nodeExecutable: process.execPath,
		nodeExecutableIsElectron: false,
		permissionHookTimeoutSec: 300,
	});
	let configDir: string | undefined;

	try {
		await server.start();

		// 1. Unauthorized requests are rejected with 401
		const unauth = await postJson(`${server.baseUrl}/hooks/stop`, { session_id: 's1' });
		assert.strictEqual(unauth.status, 401);
		const badToken = await postJson(`${server.baseUrl}/hooks/stop`, { session_id: 's1' }, 'wrong-token');
		assert.strictEqual(badToken.status, 401);

		// 2. Config files are created with hooks + mcpServers
		const files = server.createSessionConfigFiles('s1', [
			{ type: 'http', name: 'nova-browser', url: 'http://127.0.0.1:47800/mcp', headers: [{ name: 'Authorization', value: 'Bearer abc' }] },
		]);
		configDir = files.dir;
		assert.ok(fs.existsSync(files.settingsPath));
		assert.ok(files.mcpConfigPath && fs.existsSync(files.mcpConfigPath));
		const settings = JSON.parse(fs.readFileSync(files.settingsPath, 'utf8'));
		assert.strictEqual(settings.hooks.SessionStart[0].hooks[0].type, 'command');
		assert.doesNotMatch(settings.hooks.SessionStart[0].hooks[0].command, /^ELECTRON_RUN_AS_NODE=/);
		assert.strictEqual(settings.hooks.PermissionRequest[0].hooks[0].type, 'http');
		assert.strictEqual(settings.hooks.PermissionRequest[0].hooks[0].timeout, 300);
		assert.strictEqual(settings.hooks.Stop[0].hooks[0].type, 'http');

		// 3. Registered session receives SessionStart, PermissionRequest (allow & deny), Stop
		let startedTranscript: string | undefined;
		let stoppedMessage: string | undefined;
		server.registerSession('s1', {
			onSessionStart: p => { startedTranscript = p.transcript_path; },
			onPermissionRequest: async p => p.tool_name === 'Bash' && String(p.tool_input?.command).includes('ok')
				? { behavior: 'allow' }
				: { behavior: 'deny', message: 'Denied in test' },
			onStop: p => { stoppedMessage = p.last_assistant_message; },
		});

		const rStart = await postJson(`${server.baseUrl}/hooks/session-start`, { session_id: 's1', transcript_path: '/tmp/s1.jsonl' }, server.authToken);
		assert.strictEqual(rStart.status, 200);
		assert.strictEqual(startedTranscript, '/tmp/s1.jsonl');

		const rAllow = await postJson(`${server.baseUrl}/hooks/permission-request`, { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'echo ok' } }, server.authToken);
		assert.strictEqual(rAllow.status, 200);
		assert.deepStrictEqual(rAllow.json, {
			hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
		});

		const rDeny = await postJson(`${server.baseUrl}/hooks/permission-request`, { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'rm -rf /' } }, server.authToken);
		assert.strictEqual(rDeny.status, 200);
		assert.deepStrictEqual(rDeny.json, {
			hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'Denied in test' } },
		});

		const rStop = await postJson(`${server.baseUrl}/hooks/stop`, { session_id: 's1', last_assistant_message: 'Done!' }, server.authToken);
		assert.strictEqual(rStop.status, 200);
		assert.strictEqual(stoppedMessage, 'Done!');

		// 4. Unknown session_id is ignored safely without touching s1
		const rUnknown = await postJson(`${server.baseUrl}/hooks/stop`, { session_id: 'other', last_assistant_message: 'Leak?' }, server.authToken);
		assert.strictEqual(rUnknown.status, 200);
		assert.strictEqual(stoppedMessage, 'Done!');
	} finally {
		server.dispose();
		if (configDir) {
			assert.strictEqual(fs.existsSync(configDir), false, 'Temp session config dir should be removed on dispose');
		}
		fs.rmSync(storageDir, { recursive: true, force: true });
	}
});

test('SessionStart relay on Windows Electron is a cmd wrapper, not a Unix env prefix', async () => {
	if (process.platform !== 'win32') {
		return;
	}
	const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-hook-server-win-'));
	const server = new ClaudeHookServer({
		storageDir,
		log: noopLog,
		nodeExecutable: 'D:\\Nova IDE\\Nova IDE.exe',
		nodeExecutableIsElectron: true,
	});
	try {
		await server.start();
		const files = server.createSessionConfigFiles('s-win');
		const settings = JSON.parse(fs.readFileSync(files.settingsPath, 'utf8'));
		const command = settings.hooks.SessionStart[0].hooks[0].command as string;
		assert.match(command, /session-start-relay\.cmd"$/);
		assert.doesNotMatch(command, /ELECTRON_RUN_AS_NODE/);
		const cmdPath = command.slice(1, -1);
		const body = fs.readFileSync(cmdPath, 'utf8');
		assert.match(body, /set ELECTRON_RUN_AS_NODE=1/);
		assert.match(body, /Nova IDE\.exe/);
		assert.match(body, /session-start-relay\.js/);
	} finally {
		server.dispose();
		fs.rmSync(storageDir, { recursive: true, force: true });
	}
});
