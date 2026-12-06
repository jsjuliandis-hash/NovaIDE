/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  First steps of the agent CLIs: tells whether the CLI of an agent is installed, installs it
 *  with "npm install -g" (no terminal, progress in a notification) and then opens the CLI's own
 *  sign-in screen in a terminal that closes by itself once the sign-in is done.
 *  The Chat calls these commands from the "Install" button of an empty chat
 *  (src/vs/workbench/contrib/chat/browser/novaCliSetup.ts).
 *-------------------------------------------------------------------------------------------*/

import { ChildProcess, execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

/** How an agent's CLI is installed and signed in to. */
export interface CliSetup {
	/** Command the CLI is started with (also what tells it is installed). */
	readonly executable: string;
	/** Package installed with "npm install -g"; the same as in requirements.txt. */
	readonly npmPackage: string;
	/** Arguments that open the CLI's sign-in screen; empty when the CLI signs in on its first start. */
	readonly signInArgs: readonly string[];
	/** Files (under the home folder) the CLI writes when the user signs in: a change in one of them means the sign-in is done. */
	readonly credentialFiles: readonly string[];
	/** Setting (under the agent's settings section) that replaces `executable`, when the agent starts the CLI itself. */
	readonly commandSetting?: string;
}

/** The CLIs of the agents of the Chat, by chat session type. */
export const CLI_SETUPS: Readonly<Record<string, CliSetup>> = {
	'nova-claude-code': {
		executable: 'claude',
		npmPackage: '@anthropic-ai/claude-code@stable',
		signInArgs: ['auth', 'login'],
		credentialFiles: ['.claude/.credentials.json'],
	},
	'nova-codex': {
		executable: 'codex',
		npmPackage: '@openai/codex',
		signInArgs: ['login'],
		credentialFiles: ['.codex/auth.json'],
	},
	'nova-gemini': {
		executable: 'gemini',
		npmPackage: '@google/gemini-cli',
		signInArgs: [],
		credentialFiles: ['.gemini/oauth_creds.json'],
	},
	'nova-opencode': {
		executable: 'opencode',
		npmPackage: 'opencode-ai',
		signInArgs: ['auth', 'login'],
		credentialFiles: ['.local/share/opencode/auth.json'],
		commandSetting: 'command',
	},
	'nova-grok': {
		executable: 'grok',
		npmPackage: '@xai-official/grok',
		signInArgs: ['login'],
		credentialFiles: ['.grok/auth.json'],
		commandSetting: 'command',
	},
};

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
 * installed after the IDE started is already there) and the folder of "npm install -g".
 */
async function searchFolders(): Promise<string[]> {
	const folders = (process.env.PATH ?? '').split(path.delimiter);
	if (process.platform === 'win32') {
		folders.push(...await registryPath('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'));
		folders.push(...await registryPath('HKCU\\Environment'));
		if (process.env.APPDATA) {
			folders.push(path.join(process.env.APPDATA, 'npm'));
		}
	}
	folders.push(path.join(os.homedir(), '.local', 'bin'));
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
			if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
				return candidate;
			}
		}
	}
	return undefined;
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
		const npm = findIn('npm', folders);
		if (!npm) {
			this.log.warn(`[${agent.label}] cannot install: npm was not found`);
			const download = vscode.l10n.t('Download Node.js');
			const picked = await vscode.window.showErrorMessage(vscode.l10n.t('{0} is installed with npm, which comes with Node.js, and Node.js was not found on this computer. Install Node.js LTS and try again.', agent.label), download);
			if (picked === download) {
				void vscode.env.openExternal(vscode.Uri.parse('https://nodejs.org/'));
			}
			return false;
		}

		this.log.info(`[${agent.label}] installing: npm install -g ${setup.npmPackage}`);
		const result = await vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: vscode.l10n.t('Installing {0}…', agent.label),
			cancellable: true,
		}, (_progress, token) => this.runNpm(npm, ['install', '-g', setup.npmPackage], token));

		await refreshProcessPath();
		const installed = !!findIn(this.command(agent, setup), await searchFolders());
		this.log.info(`[${agent.label}] npm finished (${result}); installed: ${installed}`);
		if (!installed && result !== 'canceled') {
			const showLog = vscode.l10n.t('Show Log');
			const picked = await vscode.window.showErrorMessage(vscode.l10n.t('Could not install {0}. To install it by hand, run `{1}` in a terminal.', agent.label, `npm install -g ${setup.npmPackage}`), showLog);
			if (picked === showLog) {
				this.log.show();
			}
		}
		return installed;
	}

	/** Runs npm without a window, writing its output to the log; resolves with how it ended. */
	private runNpm(npm: string, args: readonly string[], token: vscode.CancellationToken): Promise<'ok' | 'failed' | 'canceled'> {
		return new Promise(resolve => {
			let child: ChildProcess;
			try {
				child = spawn(`"${npm}"`, args.map(arg => `"${arg}"`), { shell: true, windowsHide: true, env: process.env, cwd: os.homedir() });
			} catch (error) {
				this.log.error(`[npm] could not start: ${error}`);
				resolve('failed');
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
				this.log.warn('[npm] took too long; stopped');
				stop();
			}, INSTALL_TIMEOUT_MS);
			const cancel = token.onCancellationRequested(() => {
				canceled = true;
				stop();
			});
			child.stdout?.on('data', (data: Buffer) => this.log.info(`[npm] ${data.toString().trimEnd()}`));
			child.stderr?.on('data', (data: Buffer) => this.log.info(`[npm] ${data.toString().trimEnd()}`));
			const done = (outcome: 'ok' | 'failed' | 'canceled') => {
				clearTimeout(timer);
				cancel.dispose();
				resolve(outcome);
			};
			child.on('error', error => {
				this.log.error(`[npm] ${error.message}`);
				done('failed');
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
			const credentialsChanged = () => credentialFiles.some((file, index) => {
				const now = modifiedAt(file);
				return now !== undefined && now !== before[index];
			});
			const closed = vscode.window.onDidCloseTerminal(closedTerminal => {
				if (closedTerminal === terminal) {
					finish(credentialsChanged(), false);
				}
			});
			const timer = setInterval(() => {
				const exit = terminal.exitStatus;
				if (exit) {
					// Signed in only when the CLI wrote its credentials (a canceled sign-in may also end with 0).
					// A clean end closes the terminal; an error stays on screen so the user can read it.
					finish(credentialsChanged(), exit.code === 0);
				} else if (credentialsChanged()) {
					finish(true, true);
				} else if (Date.now() - started > SIGN_IN_TIMEOUT_MS) {
					finish(false, false);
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
