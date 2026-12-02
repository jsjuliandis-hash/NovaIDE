/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-remote
 *  The Nova Remote server: listens on 127.0.0.1 only (Tailscale Serve, and later a Cloudflare
 *  Tunnel, bring it to the devices over HTTPS), serves the phone app from media/app, a small
 *  JSON API under /api and one WebSocket per device at /ws for everything live: chat tabs and
 *  messages, agent permission requests, terminal output and browser frames.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import type { Duplex } from 'node:stream';
import * as vscode from 'vscode';
import { WebSocket, WebSocketServer } from 'ws';
import type { IAgentRemote, INovaBrowser } from './apis';
import { clearedCookie, DeviceAuth, isAllowedHost, isSameOrigin, isSecureRequest, sessionCookie, type IDevice } from './auth';
import { ChatMirror, type IChatUpdate } from './chat';
import { HttpError, listDirectory, openInIde, readFile, roots } from './files';
import { Screencast, type BrowserInput } from './screencast';
import { TerminalMirror } from './terminals';

const MAX_BODY_BYTES = 1024 * 1024;
/** Frames are skipped while this much is still queued for a slow connection. */
const MAX_BUFFERED_FRAME_BYTES = 1.5 * 1024 * 1024;

const STATIC_TYPES: Record<string, string> = {
	'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
	'.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

const APP_CSP = [
	'default-src \'self\'',
	'img-src \'self\' data: blob:',
	'media-src \'self\' blob:',
	'style-src \'self\' \'unsafe-inline\'',
	'script-src \'self\'',
	'connect-src \'self\'',
	'frame-src \'self\'',
	'object-src \'self\'',
	'base-uri \'none\'',
	'frame-ancestors \'none\'',
].join('; ');

interface IClient {
	readonly ws: WebSocket;
	readonly device: IDevice;
	chatTab?: number;
	terminal?: number;
	screencast?: Screencast;
}

export interface IRemoteServerOptions {
	readonly port: number;
	readonly extensionPath: string;
	readonly auth: DeviceAuth;
	readonly browser: INovaBrowser | undefined;
	readonly agents: IAgentRemote | undefined;
	readonly log: vscode.LogOutputChannel;
	readonly allowedHosts: () => readonly string[];
	readonly allowTerminalInput: () => boolean;
	readonly onClientsChanged: (count: number) => void;
}

export class RemoteServer implements vscode.Disposable {
	private readonly server: http.Server;
	private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY_BYTES });
	private readonly clients = new Set<IClient>();
	private readonly chat: ChatMirror;
	private readonly terminals: TerminalMirror;
	private readonly disposables: vscode.Disposable[] = [];
	private pagesTimer: ReturnType<typeof setInterval> | undefined;
	private lastPages = '';
	private port = 0;

	constructor(private readonly options: IRemoteServerOptions) {
		this.chat = new ChatMirror(
			() => new Set([...this.clients].map(c => c.chatTab).filter((t): t is number => t !== undefined)),
			tabs => this.broadcast({ t: 'tabs', ...tabs }),
			update => this.sendChatUpdate(update),
			options.log,
		);
		this.terminals = new TerminalMirror(
			(id, data) => {
				for (const client of this.clients) {
					if (client.terminal === id) {
						this.send(client, { t: 'term.data', id, data });
					}
				}
			},
			() => this.broadcast({ t: 'terminals', list: this.terminals.list() }),
		);
		this.disposables.push(this.chat, this.terminals);
		if (options.agents) {
			this.disposables.push(options.agents.onDidChangePermissions(() => this.broadcast({ t: 'permissions', list: options.agents!.pendingPermissions() })));
		}
		this.server = http.createServer((req, res) => void this.handle(req, res));
		this.server.on('upgrade', (req, socket, head) => void this.upgrade(req, socket, head));
	}

	get listeningPort(): number {
		return this.port;
	}

	get clientCount(): number {
		return this.clients.size;
	}

	listen(): Promise<number> {
		return new Promise((resolve, reject) => {
			this.server.once('error', reject);
			this.server.listen(this.options.port, '127.0.0.1', () => {
				this.server.removeListener('error', reject);
				const address = this.server.address();
				this.port = typeof address === 'object' && address ? address.port : this.options.port;
				resolve(this.port);
			});
		});
	}

	dispose(): void {
		for (const client of this.clients) {
			void client.screencast?.stop();
			client.ws.close(1001, 'Nova Remote stopped');
		}
		this.clients.clear();
		this.options.onClientsChanged(0);
		if (this.pagesTimer) {
			clearInterval(this.pagesTimer);
		}
		for (const d of this.disposables) {
			d.dispose();
		}
		this.wss.close();
		this.server.close();
		this.server.closeAllConnections?.();
	}

	/** Disconnects one device right away (after it is revoked). */
	disconnectDevice(id: string): void {
		for (const client of this.clients) {
			if (client.device.id === id) {
				client.ws.close(4001, 'Device revoked');
			}
		}
	}

	// #region HTTP

	private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		if (!isAllowedHost(req, this.options.allowedHosts())) {
			return this.text(res, 403, 'Forbidden: unexpected Host header.');
		}
		const url = new URL(req.url ?? '/', 'http://internal');
		try {
			if (url.pathname.startsWith('/api/')) {
				await this.api(req, res, url);
			} else {
				await this.serveStatic(req, res, url.pathname);
			}
		} catch (error) {
			const status = error instanceof HttpError ? error.status : 500;
			if (status === 500) {
				this.options.log.error(`${req.method} ${url.pathname}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
			}
			if (!res.headersSent) {
				this.json(res, status, { error: error instanceof Error ? error.message : String(error) });
			} else {
				res.end();
			}
		}
	}

	private async api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
		const route = `${req.method} ${url.pathname}`;
		if (req.method !== 'GET' && !isSameOrigin(req)) {
			throw new HttpError(403, 'Forbidden: cross-origin request.');
		}

		// The only routes open to a device that is not paired yet.
		if (route === 'POST /api/pair') {
			const body = await readBody(req);
			const paired = await this.options.auth.pair(String(body.code ?? ''), String(body.name ?? ''));
			if (!paired) {
				this.options.log.warn('pairing attempt with a wrong or expired code');
				throw new HttpError(401, 'Wrong or expired code.');
			}
			this.options.log.info(`device paired: ${paired.device.name} (${paired.device.id})`);
			void vscode.window.showInformationMessage(vscode.l10n.t('Nova Remote: "{0}" is now paired with this computer.', paired.device.name));
			res.setHeader('Set-Cookie', sessionCookie(paired.cookieValue, isSecureRequest(req)));
			return this.json(res, 200, { paired: true, device: paired.device.name });
		}
		const device = await this.options.auth.authenticate(req);
		if (route === 'GET /api/session') {
			return this.json(res, 200, device ? { paired: true, device: device.name, workspace: vscode.workspace.name ?? null } : { paired: false });
		}
		if (!device) {
			throw new HttpError(401, 'This device is not paired.');
		}
		if (route === 'POST /api/logout') {
			await this.options.auth.revoke(device.id);
			res.setHeader('Set-Cookie', clearedCookie(isSecureRequest(req)));
			this.disconnectDevice(device.id);
			return this.json(res, 200, { ok: true });
		}

		const body = req.method === 'POST' ? await readBody(req) : {};
		switch (route) {
			case 'GET /api/roots':
				return this.json(res, 200, roots());
			case 'GET /api/list':
				return this.json(res, 200, await listDirectory(url.searchParams.get('path') ?? ''));
			case 'GET /api/file': {
				const file = await readFile(url.searchParams.get('path') ?? '');
				return this.json(res, 200, file.kind === 'raw' ? { kind: 'raw', path: file.path, contentType: file.contentType, size: file.size } : file);
			}
			case 'GET /api/raw': {
				const file = await readFile(url.searchParams.get('path') ?? '');
				if (file.kind !== 'raw') {
					throw new HttpError(415, 'Not an image, PDF or media file.');
				}
				res.writeHead(200, {
					'content-type': file.contentType,
					'content-length': file.size,
					'cache-control': 'private, no-cache',
					'x-content-type-options': 'nosniff',
					// An SVG opened on its own must not run script with the panel's cookie.
					'content-security-policy': 'sandbox; default-src \'none\'; img-src \'self\' data:; style-src \'unsafe-inline\'',
				});
				res.end(await fs.readFile(file.path));
				return;
			}
			case 'POST /api/open':
				await openInIde(String(body.path ?? ''));
				return this.json(res, 200, { ok: true });

			case 'POST /api/chat/send': {
				const result = await vscode.commands.executeCommand<{ sent: boolean; error?: string }>('workbench.action.chat.nova.remote.send', Number(body.tab), String(body.text ?? '').slice(0, 100_000));
				this.options.log.info(`chat message from ${device.name} to tab ${body.tab}: ${String(body.text ?? '').length} chars`);
				this.chat.poke();
				return this.json(res, result?.sent ? 200 : 400, result ?? { sent: false });
			}
			case 'POST /api/chat/cancel':
				await vscode.commands.executeCommand('workbench.action.chat.nova.remote.cancel', Number(body.tab));
				this.chat.poke();
				return this.json(res, 200, { ok: true });
			case 'POST /api/chat/activate':
				await vscode.commands.executeCommand('workbench.action.chat.nova.remote.activate', Number(body.tab));
				return this.json(res, 200, { ok: true });
			case 'POST /api/chat/new': {
				const result = await vscode.commands.executeCommand('workbench.action.chat.nova.openTab', {
					provider: body.provider ? String(body.provider) : undefined,
					prompt: body.prompt ? String(body.prompt) : undefined,
				});
				this.chat.poke();
				return this.json(res, 200, result ?? {});
			}
			case 'POST /api/permission': {
				const ok = this.options.agents?.answerPermission(String(body.id), body.optionId === undefined || body.optionId === null ? undefined : String(body.optionId)) ?? false;
				this.options.log.info(`permission ${body.id} answered from ${device.name}: ${body.optionId ?? 'cancel'}`);
				return this.json(res, ok ? 200 : 409, { ok });
			}

			case 'POST /api/terminal/new':
				return this.json(res, 200, this.terminals.create());
			case 'POST /api/terminal/show': {
				this.terminals.find(Number(body.id))?.show(true);
				return this.json(res, 200, { ok: true });
			}

			case 'POST /api/browser/open': {
				const browser = this.requireBrowser();
				const id = await browser.open(normalizeUrl(String(body.url ?? '')), { background: true });
				this.pollPages();
				return this.json(res, 200, { id });
			}
			case 'POST /api/browser/navigate':
				await this.requireBrowser().navigate(String(body.page), normalizeUrl(String(body.url ?? '')));
				return this.json(res, 200, { ok: true });
			case 'POST /api/browser/reload':
				await this.requireBrowser().reload(String(body.page));
				return this.json(res, 200, { ok: true });
			case 'POST /api/browser/history':
				await this.requireBrowser().goHistory(String(body.page), Number(body.delta) < 0 ? -1 : 1).catch(() => undefined);
				return this.json(res, 200, { ok: true });
			case 'POST /api/browser/close':
				await this.requireBrowser().close(String(body.page));
				this.pollPages();
				return this.json(res, 200, { ok: true });
		}
		throw new HttpError(404, `No such route: ${route}`);
	}

	private requireBrowser(): INovaBrowser {
		if (!this.options.browser) {
			throw new HttpError(503, 'The Integrated Browser bridge is not available.');
		}
		return this.options.browser;
	}

	private async serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): Promise<void> {
		if (req.method !== 'GET' && req.method !== 'HEAD') {
			throw new HttpError(405, 'Method not allowed.');
		}
		const vendor: Record<string, string> = {
			'/vendor/xterm.js': 'node_modules/@xterm/xterm/lib/xterm.js',
			'/vendor/xterm.css': 'node_modules/@xterm/xterm/css/xterm.css',
			'/vendor/addon-fit.js': 'node_modules/@xterm/addon-fit/lib/addon-fit.js',
		};
		let file: string;
		if (vendor[pathname]) {
			file = path.join(this.options.extensionPath, vendor[pathname]);
		} else {
			const name = pathname === '/' ? 'index.html' : pathname.slice(1);
			if (!/^[a-z0-9-]+\.(html|js|css|svg|png|webmanifest)$/i.test(name)) {
				throw new HttpError(404, 'Not found.');
			}
			file = path.join(this.options.extensionPath, 'media', 'app', name);
		}
		const content = await fs.readFile(file).catch(() => { throw new HttpError(404, 'Not found.'); });
		res.writeHead(200, {
			'content-type': STATIC_TYPES[path.extname(file)] ?? 'application/octet-stream',
			'content-length': content.byteLength,
			'cache-control': 'no-cache',
			'content-security-policy': APP_CSP,
			'x-content-type-options': 'nosniff',
			'referrer-policy': 'no-referrer',
			'x-frame-options': 'DENY',
		});
		res.end(req.method === 'HEAD' ? undefined : content);
	}

	private json(res: http.ServerResponse, status: number, value: unknown): void {
		const payload = JSON.stringify(value ?? {});
		res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
		res.end(payload);
	}

	private text(res: http.ServerResponse, status: number, message: string): void {
		res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
		res.end(message);
	}

	// #endregion

	// #region WebSocket

	private async upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
		const reject = (status: number, message: string) => {
			socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`);
		};
		if (!isAllowedHost(req, this.options.allowedHosts()) || !isSameOrigin(req) || (req.url ?? '').split('?')[0] !== '/ws') {
			return reject(403, 'Forbidden');
		}
		const device = await this.options.auth.authenticate(req);
		if (!device) {
			return reject(401, 'Unauthorized');
		}
		this.wss.handleUpgrade(req, socket, head, ws => this.connected(ws, device));
	}

	private connected(ws: WebSocket, device: IDevice): void {
		const client: IClient = { ws, device };
		this.clients.add(client);
		this.options.log.info(`device connected: ${device.name} (${this.clients.size} online)`);
		this.clientsChanged();

		ws.on('message', (data, isBinary) => {
			if (!isBinary) {
				void this.message(client, data.toString()).catch(error => this.send(client, { t: 'error', message: error instanceof Error ? error.message : String(error) }));
			}
		});
		ws.on('close', () => {
			this.clients.delete(client);
			void client.screencast?.stop();
			this.options.log.info(`device disconnected: ${device.name} (${this.clients.size} online)`);
			this.clientsChanged();
		});
		// Keeps idle connections through proxies alive and notices dead ones.
		const ping = setInterval(() => ws.readyState === WebSocket.OPEN ? ws.ping() : clearInterval(ping), 25_000);
		ws.on('close', () => clearInterval(ping));

		this.send(client, { t: 'hello', device: device.name, workspace: vscode.workspace.name ?? null, terminalInput: this.options.allowTerminalInput() });
		this.send(client, { t: 'tabs', ...this.chat.currentTabs });
		this.send(client, { t: 'terminals', list: this.terminals.list() });
		this.send(client, { t: 'permissions', list: this.options.agents?.pendingPermissions() ?? [] });
		this.send(client, { t: 'pages', list: this.options.browser?.listPages() ?? [] });
	}

	private clientsChanged(): void {
		const count = this.clients.size;
		this.options.agents?.setConnectedClients(count);
		this.options.onClientsChanged(count);
		if (count > 0) {
			this.chat.start();
			if (!this.pagesTimer) {
				this.pagesTimer = setInterval(() => this.pollPages(), 2000);
			}
		} else {
			this.chat.stop();
			if (this.pagesTimer) {
				clearInterval(this.pagesTimer);
				this.pagesTimer = undefined;
			}
		}
	}

	private pollPages(): void {
		const list = this.options.browser?.listPages() ?? [];
		const json = JSON.stringify(list);
		if (json !== this.lastPages) {
			this.lastPages = json;
			this.broadcast({ t: 'pages', list });
		}
	}

	private async message(client: IClient, raw: string): Promise<void> {
		const msg = JSON.parse(raw) as Record<string, unknown>;
		switch (msg.t) {
			case 'chat.open': {
				client.chatTab = typeof msg.tab === 'number' ? msg.tab : undefined;
				if (client.chatTab !== undefined) {
					const full = await this.chat.full(client.chatTab);
					if (full) {
						this.send(client, { t: 'chat', ...full });
					}
				}
				break;
			}
			case 'term.open': {
				client.terminal = typeof msg.id === 'number' ? msg.id : undefined;
				if (client.terminal !== undefined) {
					const info = this.terminals.list().find(t => t.id === client.terminal);
					this.send(client, { t: 'term.reset', id: client.terminal, data: this.terminals.history(client.terminal), cols: info?.cols, rows: info?.rows });
				}
				break;
			}
			case 'term.input': {
				if (!this.options.allowTerminalInput()) {
					throw new Error('Typing in the terminal from a device is turned off (nova.remote.allowTerminalInput).');
				}
				const data = String(msg.data ?? '').slice(0, 10_000);
				if (this.terminals.input(Number(msg.id), data) && /[\r\n]/.test(data)) {
					this.options.log.info(`terminal ${msg.id} input from ${client.device.name}`);
				}
				break;
			}
			case 'browser.open': {
				await client.screencast?.stop();
				client.screencast = undefined;
				const browser = this.options.browser;
				if (!browser || typeof msg.page !== 'string') {
					break;
				}
				const maxWidth = clampInt(msg.maxWidth, 320, 1920, 1080);
				const maxHeight = clampInt(msg.maxHeight, 320, 2400, 1920);
				const screencast = new Screencast(browser, msg.page, maxWidth, maxHeight,
					frame => this.send(client, { t: 'frame', page: screencast.pageId, ...frame }),
					() => client.ws.bufferedAmount < MAX_BUFFERED_FRAME_BYTES);
				client.screencast = screencast;
				await screencast.start();
				break;
			}
			case 'browser.close':
				await client.screencast?.stop();
				client.screencast = undefined;
				break;
			case 'browser.input':
				await client.screencast?.input(msg.input as BrowserInput);
				break;
		}
	}

	private sendChatUpdate(update: IChatUpdate): void {
		for (const client of this.clients) {
			if (client.chatTab === update.tab) {
				this.send(client, { t: 'chat', ...update });
			}
		}
	}

	private broadcast(message: object): void {
		for (const client of this.clients) {
			this.send(client, message);
		}
	}

	private send(client: IClient, message: object): void {
		if (client.ws.readyState === WebSocket.OPEN) {
			client.ws.send(JSON.stringify(message));
		}
	}

	// #endregion
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		req.on('data', (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				reject(new HttpError(413, 'Request too large.'));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => {
			if (!chunks.length) {
				return resolve({});
			}
			try {
				const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
				resolve(value && typeof value === 'object' ? value as Record<string, unknown> : {});
			} catch {
				reject(new HttpError(400, 'Invalid JSON body.'));
			}
		});
		req.on('error', reject);
	});
}

/** "example.com" → "https://example.com"; "localhost:5173" → "http://localhost:5173". */
function normalizeUrl(value: string): string {
	const text = value.trim();
	if (!text) {
		throw new HttpError(400, 'A URL is required.');
	}
	if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[a-z0-9.-]+:\d/i.test(text)) {
		if (!/^https?:\/\//i.test(text)) {
			throw new HttpError(400, 'Only http and https addresses can be opened.');
		}
		return text;
	}
	return /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(text) ? `http://${text}` : `https://${text}`;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
	const n = Math.round(Number(value));
	return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}
