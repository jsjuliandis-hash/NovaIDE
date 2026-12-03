/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Local loopback HTTP server (127.0.0.1:<ephemeral>) authenticated with a per-instance
 *  Bearer token. Receives Claude Code lifecycle hooks (`SessionStart`, `PermissionRequest`,
 *  `Stop`) and writes per-session `--settings` and `--mcp-config` files. No vscode import.
 *-------------------------------------------------------------------------------------------*/

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import type {
	AcpMcpServerInput,
	ClaudePermissionDecision,
	ClaudePermissionRequestPayload,
	ClaudePtyLogger,
	ClaudeSessionStartPayload,
	ClaudeStopPayload,
} from './claudePtyTypes';

export interface HookSessionCallbacks {
	onSessionStart(payload: ClaudeSessionStartPayload): void | Promise<void>;
	onPermissionRequest(payload: ClaudePermissionRequestPayload): Promise<ClaudePermissionDecision>;
	onStop(payload: ClaudeStopPayload): void | Promise<void>;
}

export interface SessionConfigFiles {
	readonly dir: string;
	readonly settingsPath: string;
	readonly mcpConfigPath?: string;
}

export interface HookServerOptions {
	readonly storageDir: string;
	readonly log: ClaudePtyLogger;
	readonly nodeExecutable?: string;
	readonly nodeExecutableIsElectron?: boolean;
	readonly permissionHookTimeoutSec?: number;
}

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB safety limit for hook payloads

export class ClaudeHookServer {
	private readonly token = crypto.randomBytes(24).toString('hex');
	private readonly sessions = new Map<string, HookSessionCallbacks>();
	private readonly tempDirs = new Set<string>();
	private readonly server: http.Server;
	private port = 0;
	private relayScriptPath: string | undefined;
	private rootTempDir: string | undefined;
	private disposed = false;

	constructor(private readonly options: HookServerOptions) {
		this.server = http.createServer((req, res) => {
			void this.handleRequest(req, res);
		});
		// Long timeout so `PermissionRequest` HTTP hooks stay open while the user approves on desktop or Nova Remote.
		const timeoutMs = ((options.permissionHookTimeoutSec ?? 600) + 30) * 1000;
		this.server.requestTimeout = timeoutMs;
		this.server.headersTimeout = Math.min(60_000, timeoutMs);
	}

	async start(): Promise<void> {
		if (this.port > 0) {
			return;
		}
		await new Promise<void>((resolve, reject) => {
			const onError = (err: Error) => {
				this.server.off('listening', onListening);
				reject(err);
			};
			const onListening = () => {
				this.server.off('error', onError);
				const addr = this.server.address();
				if (!addr || typeof addr === 'string') {
					reject(new Error('Failed to bind ClaudeHookServer to loopback port.'));
					return;
				}
				this.port = addr.port;
				resolve();
			};
			this.server.once('error', onError);
			this.server.once('listening', onListening);
			this.server.listen(0, '127.0.0.1');
		});

		this.rootTempDir = path.join(this.options.storageDir, 'claude-pty-hooks', `run-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
		fs.mkdirSync(this.rootTempDir, { recursive: true });
		this.tempDirs.add(this.rootTempDir);
		this.relayScriptPath = this.writeSessionStartRelay(this.rootTempDir);
		this.options.log.info(`[Claude PTY] hook server listening on http://127.0.0.1:${this.port}`);
	}

	get baseUrl(): string {
		return `http://127.0.0.1:${this.port}`;
	}

	get authToken(): string {
		return this.token;
	}

	registerSession(sessionId: string, callbacks: HookSessionCallbacks): void {
		this.sessions.set(sessionId, callbacks);
	}

	unregisterSession(sessionId: string): void {
		this.sessions.delete(sessionId);
	}

	/**
	 * Writes per-session `--settings` (hooks) and optional `--mcp-config` files under the temporary directory.
	 */
	createSessionConfigFiles(sessionId: string, mcpServers?: readonly AcpMcpServerInput[]): SessionConfigFiles {
		if (!this.port || !this.rootTempDir || !this.relayScriptPath) {
			throw new Error('ClaudeHookServer must be started before creating session config files.');
		}
		const dir = path.join(this.rootTempDir, `session-${sessionId}`);
		fs.mkdirSync(dir, { recursive: true });
		this.tempDirs.add(dir);

		const settingsPath = path.join(dir, 'settings.json');
		const permissionTimeout = this.options.permissionHookTimeoutSec ?? 600;
		const settingsJson = {
			hooks: {
				// Claude Code (issue #30170) silently skips `type: "http"` for SessionStart, so we use a tiny
				// Node/Electron command relay that forwards stdin JSON to our authenticated loopback endpoint.
				SessionStart: [{
					hooks: [{
						type: 'command',
						command: this.buildRelayCommand(this.relayScriptPath),
						timeout: 15,
					}],
				}],
				PermissionRequest: [{
					matcher: '*',
					hooks: [{
						type: 'http',
						url: `${this.baseUrl}/hooks/permission-request`,
						headers: { Authorization: `Bearer ${this.token}` },
						timeout: permissionTimeout,
					}],
				}],
				Stop: [{
					hooks: [{
						type: 'http',
						url: `${this.baseUrl}/hooks/stop`,
						headers: { Authorization: `Bearer ${this.token}` },
						timeout: 30,
					}],
				}],
			},
		};
		writeRestrictedJson(settingsPath, settingsJson);

		let mcpConfigPath: string | undefined;
		const claudeMcp = convertMcpServersToClaudeConfig(mcpServers);
		if (claudeMcp) {
			mcpConfigPath = path.join(dir, 'mcp-config.json');
			writeRestrictedJson(mcpConfigPath, claudeMcp);
		}

		return { dir, settingsPath, mcpConfigPath };
	}

	removeSessionConfigFiles(files: SessionConfigFiles | undefined): void {
		if (!files) {
			return;
		}
		try {
			fs.rmSync(files.dir, { recursive: true, force: true });
		} catch {
			// ignore cleanup failure
		}
		this.tempDirs.delete(files.dir);
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.sessions.clear();
		try {
			this.server.close();
		} catch {
			// ignore
		}
		for (const dir of this.tempDirs) {
			try {
				fs.rmSync(dir, { recursive: true, force: true });
			} catch {
				// ignore
			}
		}
		this.tempDirs.clear();
	}

	private buildRelayCommand(relayPath: string): string {
		const execPath = this.options.nodeExecutable ?? process.execPath;
		const isElectron = this.options.nodeExecutableIsElectron ?? isElectronBinary(execPath);
		// cmd.exe does not treat `VAR=value command` as an environment assignment. Claude Code
		// runs hooks through cmd on Windows, so a Unix prefix never starts the Electron relay
		// and SessionStart never arrives.
		if (process.platform === 'win32' && isElectron) {
			const cmdPath = relayPath.replace(/\.js$/i, '.cmd');
			const body = [
				'@echo off',
				'set ELECTRON_RUN_AS_NODE=1',
				`"${execPath}" "${relayPath}"`,
				'',
			].join('\r\n');
			fs.writeFileSync(cmdPath, body, { encoding: 'utf8' });
			return `"${cmdPath}"`;
		}
		const prefix = isElectron ? 'ELECTRON_RUN_AS_NODE=1 ' : '';
		return `${prefix}"${execPath}" "${relayPath}"`;
	}

	private writeSessionStartRelay(dir: string): string {
		const relayPath = path.join(dir, 'session-start-relay.js');
		const url = `${this.baseUrl}/hooks/session-start`;
		const script = [
			`const http = require('http');`,
			`let data = '';`,
			`process.stdin.setEncoding('utf8');`,
			`process.stdin.on('data', c => { data += c; });`,
			`process.stdin.on('end', () => {`,
			`  const req = http.request(${JSON.stringify(url)}, {`,
			`    method: 'POST',`,
			`    headers: { 'Content-Type': 'application/json', 'Authorization': ${JSON.stringify(`Bearer ${this.token}`)} }`,
			`  }, res => {`,
			`    res.resume();`,
			`    res.on('end', () => process.exit(0));`,
			`  });`,
			`  req.setTimeout(10000, () => { req.destroy(); process.exit(0); });`,
			`  req.on('error', () => process.exit(0));`,
			`  req.write(data || '{}');`,
			`  req.end();`,
			`});`,
			'',
		].join('\n');
		fs.writeFileSync(relayPath, script, { encoding: 'utf8', mode: 0o600 });
		return relayPath;
	}

	private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		if (req.method !== 'POST') {
			sendJson(res, 405, { error: 'method_not_allowed' });
			return;
		}
		const auth = req.headers.authorization;
		if (!auth || !safeEquals(auth, `Bearer ${this.token}`)) {
			this.options.log.warn(`[Claude PTY] rejected unauthorized hook request to ${req.url ?? ''}`);
			sendJson(res, 401, { error: 'unauthorized' });
			return;
		}

		let rawBody: string;
		try {
			rawBody = await readBody(req, MAX_BODY_BYTES);
		} catch (error) {
			sendJson(res, 413, { error: error instanceof Error ? error.message : 'body_too_large' });
			return;
		}

		let payload: Record<string, unknown>;
		try {
			const parsed = rawBody.trim() ? JSON.parse(rawBody) : {};
			payload = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
		} catch {
			sendJson(res, 400, { error: 'invalid_json' });
			return;
		}

		const sessionId = typeof payload.session_id === 'string' ? payload.session_id : undefined;
		const urlPath = (req.url ?? '').split('?')[0];
		this.options.log.trace(`[Claude PTY] hook ${urlPath} session=${sessionId ?? '?'}`);

		if (!sessionId) {
			sendJson(res, 200, {});
			return;
		}
		const callbacks = this.sessions.get(sessionId);
		if (!callbacks) {
			this.options.log.trace(`[Claude PTY] ignoring hook ${urlPath} for unknown session ${sessionId}`);
			sendJson(res, 200, {});
			return;
		}

		try {
			switch (urlPath) {
				case '/hooks/session-start':
					await callbacks.onSessionStart(payload as ClaudeSessionStartPayload);
					sendJson(res, 200, {});
					return;

				case '/hooks/permission-request': {
					const decision = await callbacks.onPermissionRequest(payload as ClaudePermissionRequestPayload);
					sendJson(res, 200, {
						hookSpecificOutput: {
							hookEventName: 'PermissionRequest',
							decision,
						},
					});
					return;
				}

				case '/hooks/stop':
					await callbacks.onStop(payload as ClaudeStopPayload);
					sendJson(res, 200, {});
					return;

				default:
					sendJson(res, 404, { error: 'not_found' });
					return;
			}
		} catch (error) {
			this.options.log.error(`[Claude PTY] hook ${urlPath} handler failed: ${error instanceof Error ? error.message : String(error)}`);
			sendJson(res, 500, { error: 'internal_error' });
		}
	}
}

/** Converts ACP `mcpServers` entries (like `nova-browser`) into Claude Code's `--mcp-config` JSON format. */
export function convertMcpServersToClaudeConfig(servers: readonly AcpMcpServerInput[] | undefined): { readonly mcpServers: Record<string, Record<string, unknown>> } | undefined {
	if (!servers?.length) {
		return undefined;
	}
	const result: Record<string, Record<string, unknown>> = {};
	for (const server of servers) {
		const name = server?.name?.trim();
		if (!name) {
			continue;
		}
		if (server.url) {
			const entry: Record<string, unknown> = {
				type: server.type === 'sse' ? 'sse' : 'http',
				url: server.url,
			};
			const headers = normalizeKeyValueRecord(server.headers);
			if (headers) {
				entry.headers = headers;
			}
			result[name] = entry;
		} else if (server.command) {
			const entry: Record<string, unknown> = {
				type: 'stdio',
				command: server.command,
				...(server.args?.length ? { args: [...server.args] } : {}),
			};
			const env = normalizeKeyValueRecord(server.env);
			if (env) {
				entry.env = env;
			}
			result[name] = entry;
		}
	}
	return Object.keys(result).length ? { mcpServers: result } : undefined;
}

function normalizeKeyValueRecord(input: readonly { readonly name: string; readonly value: string }[] | Record<string, string> | undefined): Record<string, string> | undefined {
	if (!input) {
		return undefined;
	}
	const out: Record<string, string> = {};
	if (Array.isArray(input)) {
		for (const item of input) {
			if (item?.name) {
				out[item.name] = item.value;
			}
		}
	} else {
		for (const [key, value] of Object.entries(input)) {
			if (key && typeof value === 'string') {
				out[key] = value;
			}
		}
	}
	return Object.keys(out).length ? out : undefined;
}

function writeRestrictedJson(filePath: string, data: unknown): void {
	fs.writeFileSync(filePath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
}

function isElectronBinary(execPath: string): boolean {
	const base = path.basename(execPath).toLowerCase();
	return base !== 'node' && base !== 'node.exe';
}

function safeEquals(a: string, b: string): boolean {
	const bufA = Buffer.from(a);
	const bufB = Buffer.from(b);
	if (bufA.length !== bufB.length) {
		return false;
	}
	return crypto.timingSafeEqual(bufA, bufB);
}

function readBody(req: http.IncomingMessage, maxBytes: number): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		req.on('data', (chunk: Buffer) => {
			total += chunk.length;
			if (total > maxBytes) {
				reject(new Error('Request body too large'));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
		req.on('error', reject);
	});
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
	if (res.writableEnded) {
		return;
	}
	const text = JSON.stringify(body);
	res.writeHead(status, {
		'Content-Type': 'application/json',
		'Content-Length': Buffer.byteLength(text),
	});
	res.end(text);
}
