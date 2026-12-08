/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  First steps of the agent CLIs: tells whether the CLI of an agent is installed, installs it
 *  (no terminal, progress in a notification) and then opens the CLI's own sign-in screen in a
 *  terminal that closes by itself once the sign-in is done.
 *  On Windows the CLI comes from winget first, then from npm: some npm packages start the CLI
 *  through a Node launcher that opens the real executable without hiding its window, so every
 *  program that runs the CLI in the background (an extension, a script) pops up a console.
 *  The winget package is the CLI's own executable and has no launcher in between.
 *  The Chat calls these commands from the "Install" button of an empty chat
 *  (src/vs/workbench/contrib/chat/browser/novaCliSetup.ts).
 *-------------------------------------------------------------------------------------------*/

import { ChildProcess, execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

/** How an agent's CLI is installed and signed in to. The packages are the same as in requirements.txt. */
export interface CliSetup {
	/** Command the CLI is started with (also what tells it is installed). */
	readonly executable: string;
	/** Package of winget, tried first on Windows. */
	readonly wingetId?: string;
	/** Package installed with "npm install -g": the fallback on Windows (no winget, or winget failed) and the way elsewhere. */
	readonly npmPackage?: string;
	/** Official PowerShell install script (Windows), for a CLI that has no winget nor npm package. */
	readonly installScript?: string;
	/** Folders (under the home folder) where the CLI's own installer puts it, which may not be on the PATH. */
	readonly installFolders?: readonly string[];
	/** Arguments that open the CLI's sign-in screen; empty when the CLI signs in on its first start. */
	readonly signInArgs: readonly string[];
	/** Files (under the home folder) the CLI writes when the user signs in: a change in one of them means the sign-in is done. */
	readonly credentialFiles: readonly string[];
	/** Entry of the Windows Credential Manager the CLI writes when the user signs in, for a CLI that keeps no credential file. */
	readonly credentialTarget?: string;
	/** Setting (under the agent's settings section) that replaces `executable`, when the agent starts the CLI itself. */
	readonly commandSetting?: string;
}

/** The CLIs of the agents of the Chat, by chat session type. */
export const CLI_SETUPS: Readonly<Record<string, CliSetup>> = {
	'nova-claude-code': {
		executable: 'claude',
		// npm only: the package runs claude.exe directly (no Node launcher), and winget has no "stable" channel.
		npmPackage: '@anthropic-ai/claude-code@stable',
		signInArgs: ['auth', 'login'],
		credentialFiles: ['.claude/.credentials.json'],
	},
	'nova-codex': {
		executable: 'codex',
		wingetId: 'OpenAI.Codex',
		npmPackage: '@openai/codex',
		signInArgs: ['login'],
		credentialFiles: ['.codex/auth.json'],
	},
	'nova-antigravity': {
		executable: 'agy',
		// No winget nor npm package of the CLI (Google.Antigravity in winget is the desktop app): the official script.
		installScript: 'https://antigravity.google/cli/install.ps1',
		// Where the script puts agy.exe now, and where older versions put it.
		installFolders: ['AppData/Local/agy/bin', '.gemini/bin'],
		// Signs in with the Google account (the quota of its AI Pro or Ultra plan) and exits.
		signInArgs: ['acp', '--login'],
		credentialFiles: [],
		credentialTarget: 'gemini:antigravity',
		commandSetting: 'command',
	},
	'nova-opencode': {
		executable: 'opencode',
		wingetId: 'Anomaly.OpenCode',
		npmPackage: 'opencode-ai',
		signInArgs: ['auth', 'login'],
		credentialFiles: ['.local/share/opencode/auth.json'],
		commandSetting: 'command',
	},
	'nova-grok': {
		executable: 'grok',
		wingetId: 'xAI.GrokBuild',
		npmPackage: '@xai-official/grok',
		signInArgs: ['login'],
		credentialFiles: ['.grok/auth.json'],
		commandSetting: 'command',
	},
};

/** One way of installing a CLI: a program run without a window. */
interface InstallMethod {
	readonly kind: 'winget' | 'script' | 'npm';
	/** The command as the user would type it (logs and messages). */
	readonly display: string;
	readonly file: string;
	readonly args: readonly string[];
	/** npm is a .cmd file on Windows, which needs a shell to start. */
	readonly shell: boolean;
}

/** How an installer ended; `notStarted` when Windows refused to start the program (spawn EPERM, EACCES...). */
type InstallOutcome = 'ok' | 'failed' | 'canceled' | 'notStarted';

/** The longest an install may take before it is given up. */
const INSTALL_TIMEOUT_MS = 10 * 60_000;
/** The longest the sign-in terminal is watched. */
const SIGN_IN_TIMEOUT_MS = 20 * 60_000;
/** How long the sign-in terminal stays open after the sign-in is done, so the user sees it worked. */
const CLOSE_DELAY_MS = 2_500;

/** What the agent of a chat session type needs to know: its name, icon and settings. */
export interface CliAgent {
	readonly type: string;
	readonly label: string;
	readonly icon: string;
	readonly settingsSection: string;
	readonly defaultCommand: string;
}

/**
 * Folders where a CLI may be: the PATH of this process, the PATH the system has now (a program
 * installed after the IDE started is already there), the folders of "npm install -g" and of the
 * winget links, and the folders where a CLI's own installer puts it.
 */
async function searchFolders(): Promise<string[]> {
	const folders = (process.env.PATH ?? '').split(path.delimiter);
	if (process.platform === 'win32') {
		folders.push(...await registryPath('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'));
		folders.push(...await registryPath('HKCU\\Environment'));
		if (process.env.APPDATA) {
			folders.push(path.join(process.env.APPDATA, 'npm'));
		}
		const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
		// Where winget links the portable packages, and where the winget command itself is.
		folders.push(path.join(localAppData, 'Microsoft', 'WinGet', 'Links'), path.join(localAppData, 'Microsoft', 'WindowsApps'));
	}
	folders.push(path.join(os.homedir(), '.local', 'bin'));
	for (const setup of Object.values(CLI_SETUPS)) {
		folders.push(...(setup.installFolders ?? []).map(folder => path.join(os.homedir(), folder)));
	}
	const seen = new Set<string>();
	return folders.map(folder => folder.trim()).filter(folder => {
		const key = process.platform === 'win32' ? folder.toLowerCase() : folder;
		if (!folder || seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
}

/** The `Path` value of a registry key, split into folders with %VARIABLES% expanded. */
function registryPath(key: string): Promise<string[]> {
	return new Promise(resolve => {
		execFile('reg.exe', ['query', key, '/v', 'Path'], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
			const value = error ? undefined : /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(?<value>.*)$/im.exec(stdout)?.groups?.value;
			resolve(value ? value.split(';').map(folder => folder.replace(/%(?<name>[^%]+)%/g, (match, name: string) => process.env[name] ?? match)) : []);
		});
	});
}

/** Full path of a command found in `folders`, or `undefined`. */
function findIn(command: string, folders: readonly string[]): string | undefined {
	if (path.isAbsolute(command)) {
		return fs.existsSync(command) ? command : undefined;
	}
	const extensions = process.platform === 'win32'
		? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
		: [''];
	for (const folder of folders) {
		for (const extension of extensions) {
			const candidate = path.join(folder, command + extension.toLowerCase());
			if (isProgram(candidate)) {
				return candidate;
			}
		}
	}
	return undefined;
}

/** True for a file, and for an app execution alias of Windows (winget.exe), which `stat` cannot open. */
function isProgram(candidate: string): boolean {
	try {
		return fs.statSync(candidate).isFile();
	} catch {
		try {
			return process.platform === 'win32' && fs.lstatSync(candidate).isSymbolicLink();
		} catch {
			return false;
		}
	}
}

/** The ways a CLI can be installed on this computer, in the order they are tried. */
function installMethods(setup: CliSetup, folders: readonly string[]): InstallMethod[] {
	const methods: InstallMethod[] = [];
	if (process.platform === 'win32') {
		const winget = setup.wingetId ? findIn('winget', folders) : undefined;
		if (winget && setup.wingetId) {
			methods.push({
				kind: 'winget',
				display: `winget install --id ${setup.wingetId} --exact`,
				file: winget,
				args: ['install', '--id', setup.wingetId, '--exact', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'],
				shell: false,
			});
		}
		if (setup.installScript) {
			const command = `irm ${setup.installScript} | iex`;
			methods.push({
				kind: 'script',
				display: command,
				file: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
				args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
				shell: false,
			});
		}
	}
	const npm = setup.npmPackage ? findIn('npm', folders) : undefined;
	if (npm && setup.npmPackage) {
		methods.push({ kind: 'npm', display: `npm install -g ${setup.npmPackage}`, file: npm, args: ['install', '-g', setup.npmPackage], shell: true });
	}
	return methods;
}

/** The command that installs a CLI by hand, for the error messages. */
function manualCommand(setup: CliSetup): string {
	if (process.platform === 'win32' && setup.wingetId) {
		return `winget install --id ${setup.wingetId} --exact`;
	}
	if (process.platform === 'win32' && setup.installScript) {
		return `irm ${setup.installScript} | iex`;
	}
	return setup.npmPackage ? `npm install -g ${setup.npmPackage}` : setup.installScript ?? setup.executable;
}

/**
 * Without the Developer Mode of Windows, winget cannot create the command link of a portable package
 * ("Command line alias added" is printed anyway): it puts the package folder on the PATH instead, and a CLI
 * whose executable has another name (Codex: codex-x86_64-pc-windows-msvc.exe) gets no command. Writes
 * `<executable>.cmd` in that folder, calling the executable directly: no Node launcher, so no window.
 * Returns the path of the command file, or `undefined` when the package is not there.
 */
function addWingetCommand(setup: CliSetup): string | undefined {
	if (process.platform !== 'win32' || !setup.wingetId) {
		return undefined;
	}
	const packages = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Packages');
	try {
		const folder = fs.readdirSync(packages).find(name => name.toLowerCase().startsWith(`${setup.wingetId!.toLowerCase()}_`));
		if (!folder) {
			return undefined;
		}
		const directory = path.join(packages, folder);
		const files = fs.readdirSync(directory);
		if (files.some(file => file.toLowerCase() === `${setup.executable}.exe`)) {
			return undefined; // the command is there already, with the right name
		}
		// The package tells its entry point (codex-package.json); otherwise the one executable named after the CLI.
		let entrypoint: string | undefined;
		const manifest = files.find(file => file.toLowerCase() === `${setup.executable}-package.json`);
		if (manifest) {
			entrypoint = (JSON.parse(fs.readFileSync(path.join(directory, manifest), 'utf8')) as { entrypoint?: string }).entrypoint;
		}
		if (!entrypoint) {
			const candidates = files.filter(file => file.toLowerCase().startsWith(`${setup.executable}-`) && file.toLowerCase().endsWith('.exe'));
			entrypoint = candidates.length === 1 ? candidates[0] : undefined;
		}
		if (!entrypoint || !/^[\w.-]+\.exe$/i.test(entrypoint) || !fs.existsSync(path.join(directory, entrypoint))) {
			return undefined;
		}
		const command = path.join(directory, `${setup.executable}.cmd`);
		fs.writeFileSync(command, `@"%~dp0${entrypoint}" %*\r\n`);
		return command;
	} catch {
		return undefined;
	}
}

/** True when the Windows Credential Manager has the entry `target` (`cmdkey` prints a "Target: <name>" line for it). */
function hasCredential(target: string): Promise<boolean> {
	return new Promise(resolve => {
		execFile('cmdkey', [`/list:${target}`], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
			const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			// The label is translated ("Target:", "Destino:"); the header line also names the target but ends with ":".
			resolve(!error && new RegExp(`^\\s*[^\\s:]+:\\s*(?:LegacyGeneric:target=)?${escaped}\\s*$`, 'im').test(stdout));
		});
	});
}

/**
 * Puts the folders where the CLIs are (see `searchFolders`) in the PATH of this process, so the
 * agents started from here find a CLI installed after the IDE started.
 */
export async function refreshProcessPath(): Promise<void> {
	const current = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
	const known = new Set(current.map(folder => process.platform === 'win32' ? folder.toLowerCase() : folder));
	const added = (await searchFolders()).filter(folder => !known.has(process.platform === 'win32' ? folder.toLowerCase() : folder) && fs.existsSync(folder));
	if (added.length) {
		process.env.PATH = [...current, ...added].join(path.delimiter);
	}
}

/** First steps of the agent CLIs (see the file header). */
export class CliSetupService {

	private readonly installs = new Map<string, Promise<boolean>>();
	private readonly signIns = new Map<string, Promise<boolean>>();

	constructor(
		private readonly agents: ReadonlyMap<string, CliAgent>,
		private readonly log: vscode.LogOutputChannel,
	) { }

	register(context: vscode.ExtensionContext): void {
		context.subscriptions.push(vscode.commands.registerCommand('novaAgentBridge.cli.status', (type: unknown) => this.status(type)));
		context.subscriptions.push(vscode.commands.registerCommand('novaAgentBridge.cli.install', (type: unknown) => this.install(type)));
		context.subscriptions.push(vscode.commands.registerCommand('novaAgentBridge.cli.signIn', (type: unknown) => this.signIn(type)));
	}

	/** `{ installed }` for an agent with a CLI, `undefined` for any other chat session type. */
	async status(type: unknown): Promise<{ installed: boolean } | undefined> {
		const target = this.target(type);
		if (!target) {
			return undefined;
		}
		return { installed: !!findIn(this.command(target.agent, target.setup), await searchFolders()) };
	}

	/** Installs the CLI of an agent with npm; true when it is installed at the end. */
	install(type: unknown): Promise<boolean> {
		const target = this.target(type);
		if (!target) {
			return Promise.resolve(false);
		}
		let running = this.installs.get(target.agent.type);
		if (!running) {
			running = this.runInstall(target.agent, target.setup).finally(() => this.installs.delete(target.agent.type));
			this.installs.set(target.agent.type, running);
		}
		return running;
	}

	/** Opens the CLI's sign-in screen in a terminal; true when the user signed in. */
	signIn(type: unknown): Promise<boolean> {
		const target = this.target(type);
		if (!target) {
			return Promise.resolve(false);
		}
		let running = this.signIns.get(target.agent.type);
		if (!running) {
			running = this.runSignIn(target.agent, target.setup).finally(() => this.signIns.delete(target.agent.type));
			this.signIns.set(target.agent.type, running);
		}
		return running;
	}

	private target(type: unknown): { agent: CliAgent; setup: CliSetup } | undefined {
		const agent = typeof type === 'string' ? this.agents.get(type) : undefined;
		const setup = agent && CLI_SETUPS[agent.type];
		return agent && setup ? { agent, setup } : undefined;
	}

	/** The command that tells the CLI is installed: the one the user set for the agent, when the agent starts the CLI itself. */
	private command(agent: CliAgent, setup: CliSetup): string {
		if (setup.commandSetting) {
			const configured = vscode.workspace.getConfiguration(agent.settingsSection).get<string>(setup.commandSetting)?.trim();
			if (configured && configured !== agent.defaultCommand) {
				return configured;
			}
		}
		return setup.executable;
	}

	private async runInstall(agent: CliAgent, setup: CliSetup): Promise<boolean> {
		const folders = await searchFolders();
		if (findIn(this.command(agent, setup), folders)) {
			return true;
		}
		// A winget package installed before without its command (see addWingetCommand): give it one instead of installing again.
		if (await this.wingetCommand(agent, setup)) {
			return true;
		}
		const methods = installMethods(setup, folders);
		if (!methods.length) {
			if (setup.npmPackage) {
				this.log.warn(`[${agent.label}] cannot install: neither winget nor npm was found`);
				const download = vscode.l10n.t('Download Node.js');
				const picked = await vscode.window.showErrorMessage(vscode.l10n.t('{0} is installed with npm, which comes with Node.js, and Node.js was not found on this computer. Install Node.js LTS and try again.', agent.label), download);
				if (picked === download) {
					void vscode.env.openExternal(vscode.Uri.parse('https://nodejs.org/'));
				}
			} else {
				this.log.warn(`[${agent.label}] cannot install it on this system`);
				void vscode.window.showErrorMessage(vscode.l10n.t('Could not install {0}. To install it by hand, run `{1}` in a terminal.', agent.label, manualCommand(setup)));
			}
			return false;
		}

		let installed = false;
		let result: InstallOutcome = 'failed';
		for (const method of methods) {
			this.log.info(`[${agent.label}] installing: ${method.display}`);
			result = await this.runWithProgress(agent, method);
			if (result === 'notStarted' && !method.shell && process.platform === 'win32') {
				// Some PCs (antivirus, security policy) refuse to let the IDE start powershell.exe or winget.exe
				// directly (spawn EPERM) and still let it start cmd.exe: the same command, through cmd.
				this.log.info(`[${agent.label}] trying again through cmd: ${method.display}`);
				result = await this.runWithProgress(agent, { ...method, shell: true });
			}
			await refreshProcessPath();
			installed = !!findIn(this.command(agent, setup), await searchFolders());
			if (!installed && method.kind === 'winget' && result !== 'canceled') {
				installed = await this.wingetCommand(agent, setup);
			}
			this.log.info(`[${agent.label}] ${method.display} finished (${result}); installed: ${installed}`);
			if (installed || result === 'canceled') {
				break;
			}
		}
		if (!installed && result !== 'canceled') {
			const inTerminal = vscode.l10n.t('Install in a Terminal');
			const showLog = vscode.l10n.t('Show Log');
			const picked = await vscode.window.showErrorMessage(vscode.l10n.t('Could not install {0} in the background. Click "Install in a Terminal" to run `{1}` in a terminal of the Nova, where you can see what happens.', agent.label, manualCommand(setup)), inTerminal, showLog);
			if (picked === inTerminal) {
				installed = await this.runInTerminal(agent, setup, methods[methods.length - 1]);
			} else if (picked === showLog) {
				this.log.show();
			}
		}
		return installed;
	}

	private runWithProgress(agent: CliAgent, method: InstallMethod): Thenable<InstallOutcome> {
		return vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: vscode.l10n.t('Installing {0}…', agent.label),
			cancellable: true,
		}, (_progress, token) => this.runHidden(method, token));
	}

	/**
	 * Runs an install method in a visible terminal of the Nova (the last resort, when the background install failed)
	 * and waits for the CLI to appear; the terminal closes by itself then, and stays open on an error so the user reads it.
	 */
	private async runInTerminal(agent: CliAgent, setup: CliSetup, method: InstallMethod): Promise<boolean> {
		const quote = (value: string) => /[\s"|&<>^]/.test(value) ? `"${value}"` : value;
		const line = [`"${method.file}"`, ...method.args.map(quote)].join(' ');
		this.log.info(`[${agent.label}] installing in a terminal: ${method.display}`);
		const terminal = vscode.window.createTerminal({
			name: vscode.l10n.t('Install {0}', agent.label),
			iconPath: new vscode.ThemeIcon(agent.icon),
			location: vscode.TerminalLocation.Editor,
			cwd: os.homedir(),
			isTransient: true,
			...(process.platform === 'win32'
				// cmd /s /c "<line>": the outer quotes are taken off; a | inside the quoted script is not a cmd pipe.
				// `pause` on an error keeps the window open so the user reads it.
				? { shellPath: process.env.ComSpec || 'cmd.exe', shellArgs: `/d /s /c "${line} || pause"` }
				: { shellPath: method.file, shellArgs: [...method.args] }),
		});
		terminal.show();
		const found = async () => {
			await refreshProcessPath();
			return !!findIn(this.command(agent, setup), await searchFolders()) || (method.kind === 'winget' && await this.wingetCommand(agent, setup));
		};
		const installed = await new Promise<boolean>(resolve => {
			const started = Date.now();
			let checking = false;
			const timer = setInterval(async () => {
				if (checking) {
					return;
				}
				checking = true;
				try {
					const exit = terminal.exitStatus;
					if (await found()) {
						clearInterval(timer);
						setTimeout(() => terminal.dispose(), CLOSE_DELAY_MS);
						resolve(true);
					} else if (exit || Date.now() - started > INSTALL_TIMEOUT_MS) {
						clearInterval(timer);
						resolve(false);
					}
				} finally {
					checking = false;
				}
			}, 1500);
		});
		this.log.info(`[${agent.label}] install in a terminal: installed: ${installed}`);
		return installed;
	}

	/** Gives a winget package its command when winget could not (see addWingetCommand); true when the CLI is found then. */
	private async wingetCommand(agent: CliAgent, setup: CliSetup): Promise<boolean> {
		const command = addWingetCommand(setup);
		if (!command) {
			return false;
		}
		this.log.info(`[${agent.label}] winget gave no "${setup.executable}" command (no Developer Mode of Windows): wrote ${command}`);
		await refreshProcessPath();
		return !!findIn(this.command(agent, setup), await searchFolders());
	}

	/** Runs an installer without a window, writing its output to the log; resolves with how it ended. */
	private runHidden(method: InstallMethod, token: vscode.CancellationToken): Promise<InstallOutcome> {
		const tag = `[${path.basename(method.file, path.extname(method.file)).toLowerCase()}]`;
		return new Promise(resolve => {
			let child: ChildProcess;
			try {
				child = method.shell
					? spawn(`"${method.file}"`, method.args.map(arg => `"${arg}"`), { shell: true, windowsHide: true, env: process.env, cwd: os.homedir(), stdio: ['ignore', 'pipe', 'pipe'] })
					: spawn(method.file, [...method.args], { windowsHide: true, env: process.env, cwd: os.homedir(), stdio: ['ignore', 'pipe', 'pipe'] });
			} catch (error) {
				this.log.error(`${tag} could not start: ${error}`);
				resolve('notStarted');
				return;
			}
			let canceled = false;
			const stop = () => {
				if (child.pid && process.platform === 'win32') {
					spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
				} else {
					child.kill();
				}
			};
			const timer = setTimeout(() => {
				this.log.warn(`${tag} took too long; stopped`);
				stop();
			}, INSTALL_TIMEOUT_MS);
			const cancel = token.onCancellationRequested(() => {
				canceled = true;
				stop();
			});
			// winget redraws its progress bar with carriage returns: only the lines with text go to the log.
			const write = (data: Buffer) => {
				for (const line of data.toString().split(/[\r\n]+/)) {
					if (/[\p{L}\p{N}]/u.test(line)) {
						this.log.info(`${tag} ${line.trim()}`);
					}
				}
			};
			child.stdout?.on('data', write);
			child.stderr?.on('data', write);
			const done = (outcome: InstallOutcome) => {
				clearTimeout(timer);
				cancel.dispose();
				resolve(outcome);
			};
			let started = false;
			child.on('spawn', () => started = true);
			child.on('error', error => {
				this.log.error(`${tag} ${started ? '' : 'could not start: '}${error.message}`);
				done(started ? 'failed' : 'notStarted');
			});
			child.on('close', code => done(canceled ? 'canceled' : code === 0 ? 'ok' : 'failed'));
		});
	}

	private async runSignIn(agent: CliAgent, setup: CliSetup): Promise<boolean> {
		const executable = findIn(this.command(agent, setup), await searchFolders());
		if (!executable) {
			return false;
		}
		const credentialFiles = setup.credentialFiles.map(file => path.join(os.homedir(), file));
		const before = credentialFiles.map(modifiedAt);
		// A CLI that keeps its sign-in in the Credential Manager: an entry already there means the user is signed in.
		const target = process.platform === 'win32' ? setup.credentialTarget : undefined;
		if (target && await hasCredential(target)) {
			this.log.info(`[${agent.label}] already signed in (Credential Manager)`);
			return true;
		}
		const options: vscode.TerminalOptions = {
			name: vscode.l10n.t('Sign In to {0}', agent.label),
			iconPath: new vscode.ThemeIcon(agent.icon),
			location: vscode.TerminalLocation.Editor,
			cwd: os.homedir(),
			env: { PATH: process.env.PATH ?? '' },
			isTransient: true,
			...(process.platform === 'win32'
				// cmd /s /c ""<cli>" args": the outer quotes are taken off and the path keeps its own, even with spaces.
				? { shellPath: process.env.ComSpec || 'cmd.exe', shellArgs: `/d /s /c ""${executable}"${setup.signInArgs.map(arg => ` ${arg}`).join('')}"` }
				: { shellPath: executable, shellArgs: [...setup.signInArgs] }),
		};
		this.log.info(`[${agent.label}] opening the sign-in terminal: ${executable} ${setup.signInArgs.join(' ')}`);
		const terminal = vscode.window.createTerminal(options);
		terminal.show();

		const signedIn = await new Promise<boolean>(resolve => {
			const started = Date.now();
			let finished = false;
			const finish = (value: boolean, close: boolean) => {
				if (finished) {
					return;
				}
				finished = true;
				clearInterval(timer);
				closed.dispose();
				if (close) {
					setTimeout(() => terminal.dispose(), CLOSE_DELAY_MS);
				}
				resolve(value);
			};
			const credentialsChanged = async () => credentialFiles.some((file, index) => {
				const now = modifiedAt(file);
				return now !== undefined && now !== before[index];
			}) || (!!target && await hasCredential(target));
			const closed = vscode.window.onDidCloseTerminal(async closedTerminal => {
				if (closedTerminal === terminal) {
					finish(await credentialsChanged(), false);
				}
			});
			let checking = false;
			const timer = setInterval(async () => {
				if (checking || finished) {
					return;
				}
				checking = true;
				try {
					const exit = terminal.exitStatus;
					if (exit) {
						// Signed in only when the CLI wrote its credentials (a canceled sign-in may also end with 0).
						// A clean end closes the terminal; an error stays on screen so the user can read it.
						finish(await credentialsChanged(), exit.code === 0);
					} else if (await credentialsChanged()) {
						finish(true, true);
					} else if (Date.now() - started > SIGN_IN_TIMEOUT_MS) {
						finish(false, false);
					}
				} finally {
					checking = false;
				}
			}, 1000);
		});

		this.log.info(`[${agent.label}] sign-in ${signedIn ? 'done' : 'not completed'}`);
		if (signedIn) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Done: you are signed in to {0}. You can chat with it now.', agent.label));
		}
		return signedIn;
	}
}

/** Last change time of a file, or `undefined` when it does not exist. */
function modifiedAt(file: string): number | undefined {
	try {
		return fs.statSync(file).mtimeMs;
	} catch {
		return undefined;
	}
}
