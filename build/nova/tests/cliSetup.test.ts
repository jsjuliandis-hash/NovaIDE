/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  06/12/2026: no Chat, um agente cuja CLI não está instalada mostra o botão "Instalar" na tela
 *  vazia; a ponte instala a CLI e abre o login num terminal. Confere que todo agente da ponte tem
 *  como ser instalado, que o jeito de instalar cada CLI é o mesmo do requirements.txt (a lista
 *  existe nos dois lugares) e que o Chat chama os comandos que a ponte registra.
 *  06/12/2026, depois: o Codex instalado pelo npm abria uma janela de terminal toda vez que um
 *  programa o chamava em segundo plano (o lançador do npm abre o codex.exe sem esconder a janela).
 *  As CLIs passaram a vir do winget, com o npm de reserva, e os processos da ponte sobem sem janela.
 *  O Gemini CLI saiu (pedia chave de API paga) e o Antigravity CLI entrou no lugar.
 *-------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');

interface Setup {
	readonly executable: string;
	readonly wingetId?: string;
	readonly npmPackage?: string;
	readonly installScript?: string;
}

const cliSetup = read('extensions', 'nova-agent-bridge', 'src', 'cliSetup.ts');
const setupsSource = cliSetup.slice(cliSetup.indexOf('export const CLI_SETUPS'), cliSetup.indexOf('\n};', cliSetup.indexOf('export const CLI_SETUPS')));
const setups = new Map<string, Setup>([...setupsSource.matchAll(/'(?<type>nova-[a-z-]+)': \{(?<body>[\s\S]*?)\n\t\},/g)].map(match => {
	const field = (name: string) => new RegExp(`\\n\\t\\t${name}: '(?<value>[^']+)'`).exec(match.groups!.body)?.groups?.value;
	return [match.groups!.type, { executable: field('executable')!, wingetId: field('wingetId'), npmPackage: field('npmPackage'), installScript: field('installScript') }];
}));

test('every agent of the bridge can be installed from the Chat', () => {
	const extension = read('extensions', 'nova-agent-bridge', 'src', 'extension.ts');
	const agents = [...extension.matchAll(/type: '(?<type>nova-[a-z-]+)'/g)].map(match => match.groups!.type).sort();
	assert.deepEqual([...setups.keys()].sort(), agents);
	const manifest = JSON.parse(read('extensions', 'nova-agent-bridge', 'package.json')) as { contributes: { chatSessions: { type: string }[] } };
	assert.deepEqual(manifest.contributes.chatSessions.map(session => session.type).sort(), agents);
	for (const [type, setup] of setups) {
		assert.ok(setup.executable && (setup.wingetId || setup.npmPackage || setup.installScript), type);
	}
});

test('the CLIs are installed the same way as in requirements.txt', () => {
	const optional = new Map(read('requirements.txt').split(/\r?\n/)
		.map(line => line.split('|').map(field => field.trim()))
		.filter(fields => fields[0] === 'opcional')
		.map(fields => [fields[2], { installer: fields[3], packageId: fields[4] }]));
	for (const setup of setups.values()) {
		const line = optional.get(setup.executable);
		assert.ok(line, setup.executable);
		// requirements.txt names the first way the Chat tries: winget, then the official script, then npm.
		const first = setup.wingetId ? { installer: 'winget', packageId: setup.wingetId }
			: setup.installScript ? { installer: 'script', packageId: setup.installScript }
				: { installer: 'npm', packageId: setup.npmPackage };
		assert.deepEqual(line, first, setup.executable);
	}
});

test('the bridge starts agents and installers without a console window', () => {
	const acp = read('extensions', 'nova-agent-bridge', 'src', 'acp.ts');
	assert.match(acp, /this\.process = spawn\([^;]*windowsHide: true/);
	const terminals = read('extensions', 'nova-agent-bridge', 'src', 'acpTerminals.ts');
	assert.match(terminals, /this\.child = spawn\([^;]*windowsHide: true/);
	const runHidden = cliSetup.slice(cliSetup.indexOf('private runHidden('), cliSetup.indexOf('let canceled', cliSetup.indexOf('private runHidden(')));
	assert.equal(runHidden.match(/windowsHide: true/g)?.length, 2);
});

test('a winget package without its command (no Developer Mode) gets a .cmd that runs the exe, before npm is tried', () => {
	// 06/12/2026: sem o Modo de Desenvolvedor, o winget instalou o Codex mas não criou o comando "codex"
	// (o executável se chama codex-x86_64-pc-windows-msvc.exe); a Nova caiu no npm e as janelas voltaram.
	const add = cliSetup.slice(cliSetup.indexOf('function addWingetCommand('), cliSetup.indexOf('function hasCredential('));
	assert.match(add, /-package\.json/);
	assert.match(add, /fs\.writeFileSync\(command, `@"%~dp0\$\{entrypoint\}" %\*\\r\\n`\)/);
	const install = cliSetup.slice(cliSetup.indexOf('private async runInstall('), cliSetup.indexOf('private async wingetCommand('));
	assert.ok(install.indexOf('this.wingetCommand(agent, setup)') < install.indexOf('installMethods(setup, folders)'), 'tried before installing again');
	assert.match(install, /method\.kind === 'winget'[^\n]*\n\s*installed = await this\.wingetCommand\(agent, setup\);/);
});

test('a PC that refuses to let the IDE start powershell.exe still installs the CLI (through cmd, then in a terminal)', () => {
	// 08/12/2026: no notebook, o Antigravity não instalava: "[powershell] could not start: Error: spawn EPERM"
	// (o Windows recusou abrir o powershell.exe direto, mas abria o cmd.exe do `agy acp`).
	const runHidden = cliSetup.slice(cliSetup.indexOf('private runHidden('), cliSetup.indexOf('private async runSignIn('));
	assert.match(runHidden, /catch \(error\) \{\n[^\n]*could not start[^\n]*\n\s*resolve\('notStarted'\)/, 'a spawn that throws (EPERM) is "not started"');
	assert.match(runHidden, /done\(started \? 'failed' : 'notStarted'\)/);
	const install = cliSetup.slice(cliSetup.indexOf('private async runInstall('), cliSetup.indexOf('private runWithProgress('));
	assert.match(install, /result === 'notStarted' && !method\.shell[^\n]*\n(?:\s*\/\/[^\n]*\n)*[^\n]*\n\s*result = await this\.runWithProgress\(agent, \{ \.\.\.method, shell: true \}\)/);
	assert.match(install, /installed = await this\.runInTerminal\(agent, setup, /);
	if (process.platform === 'win32') {
		// The command line the bridge builds through cmd keeps the | of `irm <url> | iex` inside PowerShell.
		const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
		const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `'nova-ok' | Write-Output`];
		const run = spawnSync(`"${powershell}"`, args.map(arg => `"${arg}"`), { shell: true, windowsHide: true, encoding: 'utf8' });
		assert.equal(run.stdout.trim(), 'nova-ok');
	}
});

test('the Chat calls the commands the bridge registers', () => {
	const chat = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'novaCliSetup.ts');
	const called = [...chat.matchAll(/'(?<id>novaAgentBridge\.cli\.[a-zA-Z]+)'/g)].map(match => match.groups!.id).sort();
	const registered = [...cliSetup.matchAll(/registerCommand\('(?<id>novaAgentBridge\.cli\.[a-zA-Z]+)'/g)].map(match => match.groups!.id).sort();
	assert.deepEqual([...new Set(called)], registered);
});

test('a chat whose agent CLI is not ready does not send', () => {
	const actions = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'actions', 'chatExecuteActions.ts');
	const submit = actions.slice(actions.indexOf('export class ChatSubmitAction'), actions.indexOf('super({', actions.indexOf('export class ChatSubmitAction')));
	assert.match(submit, /novaCliNotReadyContextKey\.negate\(\)/);
	const widget = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'widget', 'chatWidget.ts');
	const acceptInput = widget.slice(widget.indexOf('async acceptInput('), widget.indexOf('return this._acceptInput(', widget.indexOf('async acceptInput(')));
	assert.match(acceptInput, /if \(this\.novaCliNotReady\.get\(\)\) \{\s*return undefined;/);
	const setup = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'novaCliSetup.ts');
	assert.match(setup, /return state === 'installed' \|\| state === 'unknown';/);
});

test('a chat opened before the bridge starts checks the CLI again when the bridge is up', () => {
	// 08/12/2026: num PC novo, o botão "Instalar" não apareceu. A ponte sobe com "onStartupFinished",
	// depois do Chat; a primeira conferência falhava (comando ainda não registrado), o estado ficava
	// "unknown" para sempre e o chat vazio não oferecia instalar a CLI.
	const manifest = JSON.parse(read('extensions', 'nova-agent-bridge', 'package.json')) as { activationEvents: string[] };
	const setup = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'novaCliSetup.ts');
	if (!manifest.activationEvents.includes('*')) {
		const failed = setup.slice(setup.indexOf('error => {', setup.indexOf('recheck(sessionType: string)')), setup.indexOf('.finally(', setup.indexOf('recheck(sessionType: string)')));
		assert.match(failed, /this\.recheckWhenBridgeStarts\(sessionType\);/);
		assert.match(setup, /CommandsRegistry\.onDidRegisterCommand\(id => \{[\s\S]*?id !== NOVA_CLI_STATUS_COMMAND[\s\S]*?this\.recheck\(type\);/);
	}
});

test('the stacked sessions list does not cover the empty chat that offers to install the CLI', () => {
	// 08/12/2026: com modelos de chave própria (NVIDIA, OpenRouter), o painel do Chat mostra a lista
	// "Sessões" no lugar do chat vazio; a mensagem com o botão "Instalar" ficava espremida, sem altura,
	// embaixo da lista (notebook do usuário e PC de uma colega). Enquanto a CLI não está pronta, a lista sai.
	const pane = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'widgetHosts', 'viewPane', 'chatViewPane.ts');
	const stacked = pane.slice(pane.indexOf('if (this.sessionsViewerOrientation === AgentSessionsViewerOrientation.Stacked) {', pane.indexOf('private updateSessionsControlVisibility(')), pane.indexOf('// Sessions control: sidebar'));
	assert.match(stacked, /!this\._widget\?\.novaCliNeedsSetup &&/);
	const listeners = pane.slice(pane.indexOf('private registerControlsListeners('), pane.indexOf('// Track the active chat model'));
	assert.match(listeners, /chatWidget\.onDidChangeNovaCliReady,/);
	const widget = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'widget', 'chatWidget.ts');
	const sync = widget.slice(widget.indexOf('private novaSyncCliState('), widget.indexOf('get isLockedToCodingAgent('));
	assert.match(sync, /this\._onDidChangeNovaCliReady\.fire\(\);/);
	assert.match(sync, /get novaCliNeedsSetup\(\): boolean \{\s*return !!this\.novaCliNotReady\.get\(\);/);
});
