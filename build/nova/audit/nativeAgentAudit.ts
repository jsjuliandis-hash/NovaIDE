/*---------------------------------------------------------------------------------------------
 *  Nova IDE — network and disk audit of the native agent (extensions/copilot fork, no GitHub).
 *
 *  Item 7 of PLANOS/plano_nova_agent_nativo_fork_copilot_2026-12-02.md. Run it after every upstream
 *  rebase that touches extensions/copilot (it needs the dev build: out/ transpiled and the
 *  extension dist built):
 *
 *      node build/nova/audit/nativeAgentAudit.ts --dir E:\tmp\nova-audit
 *
 *  What it does, all with a temporary profile under --dir (the user's windows are not touched):
 *  1. starts a logging HTTP proxy (no MITM: it records the hosts) and a fake OpenAI-compatible model;
 *  2. launches `.build/electron/<app>.exe` with `http.proxy`, `HTTPS_PROXY` and `--log-net-log`;
 *  3. opens a native ("Local") chat, picks the fake model and sends a 4-tool request;
 *  4. waits, closes the instance and reads the hosts from the proxy log and the Chromium net-log;
 *  5. compares the user folder (home, temp, ~/.copilot) before and after.
 *
 *  Passes when only the chosen model (127.0.0.1) and known Nova hosts show up, nothing from GitHub,
 *  Copilot, Microsoft or Azure is contacted and nothing new appears in the user folder.
 *-------------------------------------------------------------------------------------------*/

import { spawn, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

const repo = path.join(import.meta.dirname, '..', '..', '..');
const dirArg = process.argv.indexOf('--dir');
const base = path.resolve(dirArg > 0 ? process.argv[dirArg + 1] : path.join(os.tmpdir(), 'nova-audit'));
const profile = path.join(base, 'profile');
const workspace = path.join(base, 'ws');
const netLog = path.join(base, 'netlog.json');
const debugPort = 9431;
/** `--telemetry-off`: profile with `telemetry.telemetryLevel: off`, to tell the agent apart from the built-in extensions' telemetry. */
const telemetryOff = process.argv.includes('--telemetry-off');
const require = createRequire(path.join(repo, 'extensions', 'nova-browser-bridge', 'package.json'));
const { chromium } = require('playwright-core');

/** Hosts that fail the audit: anything that would mean GitHub, Copilot, Microsoft or Azure is contacted. */
const forbidden = [/github/i, /githubcopilot/i, /visualstudio\.com$/i, /microsoft\.com$/i, /vscode-cdn\.net$/i, /azure\.com$/i, /applicationinsights/i, /^169\.254\.169\.254$/, /exp-tas\.com$/i, /msedge\.net$/i];
/** Hosts that are expected: the chosen model, Windows proxy discovery and the Nova donation button (core). */
const expected = [/^127\.0\.0\.1$/, /^localhost$/, /^wpad$/i, /livepix\.gg$/i, /^fonts\.(googleapis|gstatic)\.com$/i];

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function listing(dir: string): Set<string> {
	try {
		return new Set(fs.readdirSync(dir));
	} catch {
		return new Set();
	}
}

function mtimes(dir: string): Map<string, number> {
	const result = new Map<string, number>();
	const walk = (d: string, depth: number) => {
		let entries: fs.Dirent[] = [];
		try {
			entries = fs.readdirSync(d, { withFileTypes: true });
			result.set(d, fs.statSync(d).mtimeMs);
		} catch {
			return;
		}
		for (const e of entries) {
			const f = path.join(d, e.name);
			if (e.isDirectory() && depth < 3) {
				walk(f, depth + 1);
			} else {
				try { result.set(f, fs.statSync(f).mtimeMs); } catch { /* gone */ }
			}
		}
	};
	walk(dir, 0);
	return result;
}

function startProxy(hosts: Set<string>): Promise<{ server: http.Server; port: number }> {
	const server = http.createServer((req, res) => {
		try {
			const u = new URL(req.url ?? '');
			hosts.add(u.hostname);
			const upstream = http.request({ host: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: req.method, headers: req.headers }, r => {
				res.writeHead(r.statusCode ?? 502, r.headers);
				r.pipe(res);
			});
			upstream.on('error', () => { res.writeHead(502); res.end(); });
			req.pipe(upstream);
		} catch {
			res.writeHead(400);
			res.end();
		}
	});
	server.on('connect', (req, socket, head) => {
		const [host, port] = (req.url ?? '').split(':');
		hosts.add(host);
		const upstream = net.connect(Number(port) || 443, host, () => {
			socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
			upstream.write(head);
			upstream.pipe(socket);
			socket.pipe(upstream);
		});
		upstream.on('error', () => socket.destroy());
		socket.on('error', () => upstream.destroy());
	});
	return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as net.AddressInfo).port })));
}

/** Fake OpenAI-compatible model: calls `list_dir` on the workspace until N tool results exist ("N=4" in the prompt), then answers. */
function startFakeModel(): Promise<{ server: http.Server; port: number }> {
	const server = http.createServer((req, res) => {
		let body = '';
		req.on('data', c => body += c);
		req.on('end', () => {
			if (req.url?.endsWith('/models')) {
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end(JSON.stringify({ data: [{ id: 'audit', object: 'model' }] }));
				return;
			}
			let request: { messages?: { role: string; content?: unknown }[]; tools?: { function?: { name?: string } }[]; stream?: boolean } = {};
			try { request = JSON.parse(body || '{}'); } catch { /* empty */ }
			const messages = request.messages ?? [];
			const text = messages.filter(m => m.role === 'user').map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')).join(' ');
			const n = Number(/N=(?<n>\d+)/.exec(text)?.groups?.n ?? '0');
			const tools = (request.tools ?? []).map(t => t.function?.name ?? '');
			const tool = tools.find(t => t === 'list_dir');
			const done = messages.filter(m => m.role === 'tool').length;
			if (!request.stream) {
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end(JSON.stringify({ id: 'a', object: 'chat.completion', model: 'audit', choices: [{ index: 0, message: { role: 'assistant', content: 'Audit' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } }));
				return;
			}
			const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({ id: 'a', object: 'chat.completion.chunk', model: 'audit', choices: [{ index: 0, delta, finish_reason: finish }], usage: finish ? { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 } : undefined })}\n\n`;
			res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
			if (tool && done < n) {
				res.write(chunk({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: `call_${done}`, type: 'function', function: { name: tool, arguments: JSON.stringify({ path: workspace }) } }] }, null));
				res.end(chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
			} else {
				res.write(chunk({ role: 'assistant', content: 'Finished.' }, null));
				res.end(chunk({}, 'stop') + 'data: [DONE]\n\n');
			}
		});
	});
	return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as net.AddressInfo).port })));
}

/** PIDs of the audited instance (every process started with the temporary profile). */
function instancePids(): Set<number> {
	try {
		const out = process.platform === 'win32'
			? execSync('powershell -NoProfile -EncodedCommand ' + Buffer.from(`$ProgressPreference = 'SilentlyContinue'; Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${profile.replace(/'/g, "''")}*' } | ForEach-Object { $_.ProcessId }`, 'utf16le').toString('base64'), { stdio: ['ignore', 'pipe', 'ignore'] }).toString()
			: execSync(`pgrep -f -- '${profile}'`).toString();
		return new Set(out.split(/\s+/).filter(s => /^\d+$/.test(s)).map(Number));
	} catch {
		return new Set();
	}
}

/**
 * Files written under ~/.copilot while the instance runs. Other programs write there too (the user's own
 * VS Code with Copilot, the Copilot CLI), so a file counts against Nova only when its name carries a PID of
 * the audited instance or its content names the audit workspace or profile (Copilot CLI locks list the
 * workspace folders). Watched while running, because the lock is deleted when the window closes.
 */
function watchCopilotHome(copilotHome: string, since: number): { stop(): Map<string, string> } {
	const seen = new Map<string, string>();
	const scan = () => {
		for (const [file, mtime] of mtimes(copilotHome)) {
			if (mtime < since || seen.has(file)) {
				continue;
			}
			let content = '';
			try {
				const stat = fs.statSync(file);
				content = stat.isFile() && stat.size < 65536 ? fs.readFileSync(file, 'utf8') : '';
			} catch { /* gone */ }
			seen.set(file, content);
		}
	};
	const timer = setInterval(scan, 1000);
	return {
		stop: () => {
			clearInterval(timer);
			scan();
			return seen;
		}
	};
}

function closeInstance(): void {
	if (process.platform === 'win32') {
		const script = `$ProgressPreference = 'SilentlyContinue'; Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${profile.replace(/'/g, "''")}*' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} }`;
		try { execSync('powershell -NoProfile -EncodedCommand ' + Buffer.from(script, 'utf16le').toString('base64'), { stdio: 'ignore' }); } catch { /* already gone */ }
	} else {
		try { execSync(`pkill -f -- '${profile}'`); } catch { /* already gone */ }
	}
}

async function driveChat(): Promise<string> {
	const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
	try {
		const page = browser.contexts().flatMap((c: { pages(): unknown[] }) => c.pages()).find((p: { url(): string }) => p.url().includes('workbench'));
		const editor = page.locator('.editor-group-container');
		await page.keyboard.press('F1');
		await sleep(400);
		await page.keyboard.type('Chat: New Chat Editor');
		await sleep(700);
		await page.keyboard.press('Enter');
		await sleep(2500);
		// Session type picker under the input: pick the native "Local" agent
		const sessionPicker = editor.getByText(/^(Nova Agent|Local)$/).last();
		if ((await sessionPicker.textContent())?.trim() !== 'Local') {
			await sessionPicker.click();
			await sleep(600);
			await page.locator('.monaco-list-row, .action-menu-item').filter({ hasText: /^Local$/ }).first().click();
			await sleep(1500);
		}
		await editor.locator('.interactive-input-part .monaco-editor .view-lines').first().click({ force: true });
		await page.keyboard.type('N=4 audit');
		await page.keyboard.press('Enter');
		const start = Date.now();
		while (Date.now() - start < 90_000) {
			const allow = page.locator('.editor-group-container .monaco-button:visible').filter({ hasText: /^(Permitir Uma Vez|Allow Once)$/ });
			if (await allow.count()) {
				await allow.first().click();
			}
			const answer = await editor.locator('.interactive-response .value').last().textContent().catch(() => '');
			if (answer?.includes('Finished.')) {
				return answer.trim();
			}
			await sleep(1000);
		}
		return '';
	} finally {
		await browser.close();
	}
}

function hostsFromNetLog(): Set<string> {
	const hosts = new Set<string>();
	let text = '';
	try { text = fs.readFileSync(netLog, 'utf8'); } catch { return hosts; }
	for (const m of text.matchAll(/"(?:url|original_url)":"(?:https?|wss?):\/\/(?<host>[^/":]+)/g)) {
		hosts.add(m.groups!.host);
	}
	for (const m of text.matchAll(/"host":"(?<host>[^":]+)/g)) {
		hosts.add(m.groups!.host);
	}
	return hosts;
}

async function main(): Promise<number> {
	const exe = fs.readdirSync(path.join(repo, '.build', 'electron')).find(f => f.endsWith('.exe') && !/crashpad|chrome_/i.test(f));
	if (!exe) {
		throw new Error('No Electron executable in .build/electron');
	}
	fs.rmSync(base, { recursive: true, force: true });
	fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
	fs.mkdirSync(workspace, { recursive: true });
	fs.writeFileSync(path.join(workspace, 'readme.txt'), 'audit workspace\n');

	const home = os.homedir();
	const copilotHome = path.join(home, '.copilot');
	const before = { home: listing(home), temp: listing(os.tmpdir()) };

	const proxyHosts = new Set<string>();
	const proxy = await startProxy(proxyHosts);
	const model = await startFakeModel();
	log('proxy', proxy.port, 'model', model.port, 'profile', profile);

	fs.writeFileSync(path.join(profile, 'User', 'settings.json'), JSON.stringify({
		'security.workspace.trust.enabled': false,
		'workbench.startupEditor': 'none',
		'update.mode': 'none',
		'window.dialogStyle': 'custom',
		'http.proxy': `http://127.0.0.1:${proxy.port}`,
		...(telemetryOff ? { 'telemetry.telemetryLevel': 'off' } : {})
	}, null, '\t'));
	fs.writeFileSync(path.join(profile, 'User', 'chatLanguageModels.json'), JSON.stringify([{
		vendor: 'customendpoint', name: 'Audit', apiKey: 'local', apiType: 'chat-completions',
		models: [{ id: 'audit', name: 'Audit', url: `http://127.0.0.1:${model.port}/v1`, toolCalling: true, vision: false, contextWindow: 32768, maxOutputTokens: 2000 }]
	}], null, '\t'));

	const proxyUrl = `http://127.0.0.1:${proxy.port}`;
	const child = spawn(path.join(repo, '.build', 'electron', exe), ['.', `--user-data-dir=${profile}`, `--extensions-dir=${path.join(base, 'ext')}`, `--remote-debugging-port=${debugPort}`, `--log-net-log=${netLog}`, '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust', workspace], {
		cwd: repo, detached: true, stdio: 'ignore',
		env: { ...process.env, NODE_ENV: 'development', VSCODE_DEV: '1', VSCODE_CLI: '1', VSCODE_SKIP_PRELAUNCH: '1', HTTPS_PROXY: proxyUrl, HTTP_PROXY: proxyUrl }
	});
	child.unref();
	const copilotWatch = watchCopilotHome(copilotHome, Date.now());
	let pids = new Set<number>();

	let answer = '';
	let extensionLoaded = false;
	try {
		const logs = path.join(profile, 'logs');
		const start = Date.now();
		while (Date.now() - start < 90_000 && !extensionLoaded) {
			await sleep(2000);
			extensionLoaded = listing(logs).size > 0 && [...listing(logs)].some(d => fs.existsSync(path.join(logs, d, 'window1', 'exthost', 'GitHub.copilot-chat')));
		}
		log('native agent extension loaded:', extensionLoaded);
		if (extensionLoaded) {
			await sleep(6000);
			answer = await driveChat();
			log('answer:', answer || '(none)');
			await sleep(20_000); // idle: background requests show up here
		}
		pids = instancePids();
	} finally {
		closeInstance();
		await sleep(3000);
		proxy.server.close();
		model.server.close();
	}

	const hosts = new Set([...proxyHosts, ...hostsFromNetLog()]);
	hosts.delete('http');
	hosts.delete('https');
	const bad = [...hosts].filter(h => forbidden.some(r => r.test(h)));
	const unknown = [...hosts].filter(h => !bad.includes(h) && !expected.some(r => r.test(h)));
	const after = { home: listing(home), temp: listing(os.tmpdir()) };
	const newInHome = [...after.home].filter(f => !before.home.has(f));
	const newCopilotTemp = [...after.temp].filter(f => !before.temp.has(f) && /copilot/i.test(f));
	const written = copilotWatch.stop();
	const names = [workspace, profile].flatMap(p => [p, p.replace(/\\/g, '/'), JSON.stringify(p).slice(1, -1)]);
	const isOurs = (file: string, content: string) => [...pids].some(pid => new RegExp(`\\b${pid}\\b`).test(path.basename(file))) || names.some(n => content.includes(n));
	const copilotChanged = [...written].filter(([f, c]) => isOurs(f, c)).map(([f]) => f);
	const copilotOthers = [...written].filter(([f, c]) => !isOurs(f, c)).map(([f]) => f);

	log('hosts:', [...hosts].sort().join(', ') || '(none)');
	const failures = [
		...(!extensionLoaded ? ['the native agent extension (GitHub.copilot-chat) did not load'] : []),
		...(extensionLoaded && !answer ? ['the native chat did not answer with the fake model'] : []),
		...bad.map(h => `forbidden host contacted: ${h}`),
		...newInHome.map(f => `new entry in the user folder: ${path.join(home, f)}`),
		...newCopilotTemp.map(f => `new Copilot file in temp: ${path.join(os.tmpdir(), f)}`),
		...copilotChanged.map(f => `changed under ~/.copilot: ${f}`),
	];
	for (const f of copilotOthers) {
		log('INFO written under ~/.copilot by another program (not the audited instance):', f);
	}
	for (const h of unknown) {
		log('WARN unknown host (not forbidden, review it):', h);
	}
	if (failures.length) {
		for (const f of failures) {
			log('FAIL', f);
		}
		return 1;
	}
	log('PASS: only the chosen model and known Nova hosts; nothing new in the user folder');
	return 0;
}

process.exitCode = await main();
