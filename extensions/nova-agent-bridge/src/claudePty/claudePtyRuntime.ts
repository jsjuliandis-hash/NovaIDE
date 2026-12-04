/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Thin VS Code adapter for `ClaudePtyConnection`: loads Electron's bundled `node-pty` from
 *  `vscode.env.appRoot` (works in both dev and ASAR-packaged builds), reads Claude Code PTY
 *  settings, and shows an explicit confirmation dialog for pre-hook Trust Folder prompts.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { AcpRequestHandlers } from '../acp';
import type { AgentConnectionStart } from '../agentConnection';
import { ClaudePtyConnection } from './claudePtyConnection';
import { ClaudeTerminalHost } from './claudePtyTerminal';
import type { PtyHandle, PtySpawner, PtySpawnOptions } from './claudePtyTypes';

interface NodePtyModule {
	spawn(file: string, args: string[], options: PtySpawnOptions): PtyHandle;
}

/**
 * Resolves and loads `node-pty` bundled with Nova IDE (no extra native binary in the extension).
 *
 * Packaged builds keep the JavaScript inside `node_modules.asar`. The sibling folder
 * `node_modules.asar.unpacked/node-pty` is not a loadable module: the installer unpacks
 * only the native addon, the conout worker, and `package.json` (so that worker is not
 * parsed as ESM). Requiring it fails because `package.json` `"main"` points at
 * `lib/index.js`, which stays inside the archive. Electron then redirects `.node`
 * files to the unpacked tree. Dev builds use `node_modules/node-pty`.
 */
export function loadBundledNodePty(appRoot: string): NodePtyModule {
	const candidates = [
		path.join(appRoot, 'node_modules.asar', 'node-pty'),
		path.join(appRoot, 'node_modules', 'node-pty'),
	];
	let lastError: unknown;
	for (const candidate of candidates) {
		if (!fs.existsSync(candidate)) {
			continue;
		}
		try {
			// Dynamic require resolved from Electron's own appRoot so the native ABI always matches.
			// eslint-disable-next-line local/code-no-dynamic-import
			const mod = require(candidate) as NodePtyModule;
			if (mod && typeof mod.spawn === 'function') {
				return mod;
			}
		} catch (error) {
			lastError = error;
		}
	}
	const detail = lastError instanceof Error ? ` (${lastError.message})` : '';
	throw new Error(vscode.l10n.t(
		'Could not load bundled node-pty from Nova IDE ({0}){1}. You can switch "nova.agents.claudeCode.transport" back to "acp".',
		candidates.join(', '),
		detail,
	));
}

export class ClaudePtyRuntime implements vscode.Disposable {
	/** Each Claude Code session runs in a Nova IDE terminal too, so the user can also talk to it there. */
	private readonly terminals = new ClaudeTerminalHost();

	constructor(
		private readonly storageDir: string,
		private readonly log: vscode.LogOutputChannel,
	) { }

	dispose(): void {
		this.terminals.dispose();
	}

	async start(cwd: string | undefined, env: Record<string, string>, handlers: AcpRequestHandlers): Promise<AgentConnectionStart> {
		const config = vscode.workspace.getConfiguration('nova.agents.claudeCode');
		const cliCommand = config.get<string>('cliCommand', 'claude') || 'claude';
		const extraArgs = config.get<string[]>('extraArgs', []);

		const nodePty = loadBundledNodePty(vscode.env.appRoot);
		const spawner: PtySpawner = this.terminals.wrap((file, args, options) => nodePty.spawn(file, args, options));

		this.log.info(`[Claude Code] starting interactive PTY transport (${cliCommand})`);
		return ClaudePtyConnection.start({
			cliCommand,
			extraArgs,
			cwd,
			env,
			storageDir: this.storageDir,
			handlers,
			log: this.log,
			spawner,
			confirmTrustFolder: folder => this.confirmTrustFolder(folder),
			confirmBypassPermissions: () => this.confirmBypassPermissions(),
		});
	}

	private async confirmBypassPermissions(): Promise<boolean> {
		// A modal dialog has its own Cancel button: passing another one showed "Cancel" twice.
		const accept = vscode.l10n.t('Accept');
		const picked = await vscode.window.showWarningMessage(
			vscode.l10n.t('Claude Code is running in Bypass Permissions mode: it will not ask before running commands or editing files. Accept the risk? Claude Code remembers this choice.'),
			{ modal: true },
			accept,
		);
		return picked === accept;
	}

	private async confirmTrustFolder(folder: string): Promise<boolean> {
		const allow = vscode.l10n.t('Trust Folder');
		const picked = await vscode.window.showWarningMessage(
			vscode.l10n.t('Claude Code is asking whether you trust the files in "{0}". Allow Claude Code to access this folder?', folder),
			{ modal: true },
			allow,
		);
		return picked === allow;
	}
}
