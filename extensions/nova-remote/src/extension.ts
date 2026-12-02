/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-remote
 *  Nova Remote: follow and drive the running IDE from a phone or notebook (folders, file
 *  viewer, chat, agent permissions, terminals, Integrated Browser). Off by default; when on,
 *  the server listens on 127.0.0.1 and Tailscale Serve publishes it to the user's own devices.
 *-------------------------------------------------------------------------------------------*/

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { getAgentRemote, getNovaBrowser } from './apis';
import { DeviceAuth } from './auth';
import { RemoteServer } from './server';

const CONFIG = 'nova.remote';

let server: RemoteServer | undefined;
let starting: Promise<void> | undefined;

export function activate(context: vscode.ExtensionContext): void {
	const log = vscode.window.createOutputChannel('Nova Remote', { log: true });
	context.subscriptions.push(log);
	const auth = new DeviceAuth(context.secrets);

	const status = vscode.window.createStatusBarItem('novaRemote.status', vscode.StatusBarAlignment.Right, 99);
	status.name = vscode.l10n.t('Nova Remote');
	status.command = 'novaRemote.menu';
	context.subscriptions.push(status);
	const updateStatus = (clients = server?.clientCount ?? 0) => {
		if (!server) {
			status.hide();
			return;
		}
		status.text = clients > 0 ? `$(remote) ${clients}` : '$(remote)';
		status.tooltip = clients > 0
			? vscode.l10n.t('Nova Remote is on: {0} device(s) connected.', clients)
			: vscode.l10n.t('Nova Remote is on (port {0}). No device connected.', server.listeningPort);
		status.show();
	};

	const start = async () => {
		if (server || starting) {
			return starting;
		}
		starting = (async () => {
			const config = vscode.workspace.getConfiguration(CONFIG);
			const instance = new RemoteServer({
				port: config.get<number>('port', 47810),
				extensionPath: context.extensionPath,
				auth,
				browser: await getNovaBrowser(),
				agents: await getAgentRemote(),
				log,
				allowedHosts: () => vscode.workspace.getConfiguration(CONFIG).get<string[]>('allowedHosts', []),
				allowTerminalInput: () => vscode.workspace.getConfiguration(CONFIG).get<boolean>('allowTerminalInput', true),
				onClientsChanged: count => {
					updateStatus(count);
					void auth.flushLastSeen();
				},
			});
			try {
				const port = await instance.listen();
				server = instance;
				log.info(`Nova Remote listening on http://127.0.0.1:${port}`);
			} catch (error) {
				instance.dispose();
				const message = error instanceof Error ? error.message : String(error);
				log.error(`Nova Remote could not start: ${message}`);
				void vscode.window.showErrorMessage(vscode.l10n.t('Nova Remote could not start: {0}', message));
			}
			updateStatus();
		})();
		try {
			await starting;
		} finally {
			starting = undefined;
		}
	};
	const stop = () => {
		server?.dispose();
		server = undefined;
		updateStatus();
		log.info('Nova Remote stopped');
	};
	context.subscriptions.push({ dispose: stop });

	context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
		if (e.affectsConfiguration(`${CONFIG}.enabled`) || e.affectsConfiguration(`${CONFIG}.port`)) {
			stop();
			if (vscode.workspace.getConfiguration(CONFIG).get<boolean>('enabled', false)) {
				void start();
			}
		}
	}));

	const enable = async () => {
		await vscode.workspace.getConfiguration(CONFIG).update('enabled', true, vscode.ConfigurationTarget.Global);
		await start();
	};

	context.subscriptions.push(vscode.commands.registerCommand('novaRemote.enable', async () => {
		await enable();
		if (server) {
			await pairDevice(auth, server.listeningPort, log);
		}
	}));
	context.subscriptions.push(vscode.commands.registerCommand('novaRemote.disable', async () => {
		await vscode.workspace.getConfiguration(CONFIG).update('enabled', false, vscode.ConfigurationTarget.Global);
		stop();
	}));
	context.subscriptions.push(vscode.commands.registerCommand('novaRemote.pair', async () => {
		await enable();
		if (server) {
			await pairDevice(auth, server.listeningPort, log);
		}
	}));
	context.subscriptions.push(vscode.commands.registerCommand('novaRemote.devices', () => manageDevices(auth, id => server?.disconnectDevice(id))));
	context.subscriptions.push(vscode.commands.registerCommand('novaRemote.setupTailscale', async () => {
		await enable();
		if (server) {
			await setupTailscale(server.listeningPort, log);
		}
	}));
	context.subscriptions.push(vscode.commands.registerCommand('novaRemote.showLog', () => log.show()));
	context.subscriptions.push(vscode.commands.registerCommand('novaRemote.menu', async () => {
		const items: (vscode.QuickPickItem & { command: string })[] = [
			{ label: `$(device-mobile) ${vscode.l10n.t('Pair a Device')}`, command: 'novaRemote.pair' },
			{ label: `$(account) ${vscode.l10n.t('Manage Paired Devices')}`, command: 'novaRemote.devices' },
			{ label: `$(globe) ${vscode.l10n.t('Publish on Tailscale')}`, command: 'novaRemote.setupTailscale' },
			{ label: `$(output) ${vscode.l10n.t('Show Log')}`, command: 'novaRemote.showLog' },
			{ label: `$(debug-disconnect) ${vscode.l10n.t('Turn Off Nova Remote')}`, command: 'novaRemote.disable' },
		];
		const picked = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('Nova Remote') });
		if (picked) {
			await vscode.commands.executeCommand(picked.command);
		}
	}));

	if (vscode.workspace.getConfiguration(CONFIG).get<boolean>('enabled', false)) {
		void start();
	}
}

export function deactivate(): void {
	server?.dispose();
	server = undefined;
}

async function pairDevice(auth: DeviceAuth, port: number, log: vscode.LogOutputChannel): Promise<void> {
	const { code } = auth.newPairingCode();
	const pretty = `${code.slice(0, 4)}-${code.slice(4)}`;
	const tailscale = await tailscaleUrl(log);
	const url = tailscale ?? `http://127.0.0.1:${port}`;
	const copy = vscode.l10n.t('Copy Link');
	const detail = tailscale
		? vscode.l10n.t('On the phone or notebook (with Tailscale on, same account), open {0} and type the code {1}. The code works once, for 10 minutes.', url, pretty)
		: vscode.l10n.t('Tailscale is not publishing Nova Remote yet, so only this computer can open {0} (use "Nova Remote: Publish on Tailscale" for the other devices). Code: {1}. It works once, for 10 minutes.', url, pretty);
	const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Pairing code: {0}', pretty), { modal: true, detail }, copy);
	if (choice === copy) {
		await vscode.env.clipboard.writeText(url);
	}
}

async function manageDevices(auth: DeviceAuth, disconnect: (id: string) => void): Promise<void> {
	const devices = await auth.list();
	if (!devices.length) {
		void vscode.window.showInformationMessage(vscode.l10n.t('No device is paired with Nova Remote.'));
		return;
	}
	const revokeAll = { label: `$(close-all) ${vscode.l10n.t('Unpair All Devices')}`, id: '*' };
	const picked = await vscode.window.showQuickPick([
		...devices.map(d => ({
			label: `$(device-mobile) ${d.name}`,
			description: vscode.l10n.t('paired {0} · last seen {1}', new Date(d.createdAt).toLocaleDateString(vscode.env.language), new Date(d.lastSeenAt).toLocaleString(vscode.env.language)),
			id: d.id,
		})),
		revokeAll,
	], { title: vscode.l10n.t('Choose a Device to Unpair') });
	if (!picked) {
		return;
	}
	if (picked.id === '*') {
		for (const d of devices) {
			disconnect(d.id);
		}
		await auth.revokeAll();
	} else {
		disconnect(picked.id);
		await auth.revoke(picked.id);
	}
	void vscode.window.showInformationMessage(vscode.l10n.t('Device unpaired. It needs a new pairing code to come back.'));
}

// #region Tailscale

function tailscaleExe(): string {
	const installed = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
	return process.platform === 'win32' && fs.existsSync(installed) ? installed : 'tailscale';
}

function runTailscale(args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
	return new Promise(resolve => {
		execFile(tailscaleExe(), args, { timeout: 20_000, windowsHide: true }, (error, stdout, stderr) => {
			resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr || (error ? error.message : '')) });
		});
	});
}

/** `https://<pc>.<tailnet>.ts.net` when Tailscale is running and logged in. */
async function tailscaleUrl(log: vscode.LogOutputChannel): Promise<string | undefined> {
	const result = await runTailscale(['status', '--json']);
	if (!result.ok) {
		log.info(`tailscale status: ${result.stderr.trim()}`);
		return undefined;
	}
	try {
		const statusJson = JSON.parse(result.stdout) as { BackendState?: string; Self?: { DNSName?: string } };
		const dns = statusJson.Self?.DNSName?.replace(/\.$/, '');
		return statusJson.BackendState === 'Running' && dns ? `https://${dns}` : undefined;
	} catch {
		return undefined;
	}
}

async function setupTailscale(port: number, log: vscode.LogOutputChannel): Promise<void> {
	const check = await runTailscale(['status', '--json']);
	if (!check.ok) {
		const open = vscode.l10n.t('Open Tailscale Download Page');
		const choice = await vscode.window.showWarningMessage(vscode.l10n.t('Tailscale was not found on this computer.'), {
			modal: true,
			detail: vscode.l10n.t('Install Tailscale (winget install Tailscale.Tailscale), log in, and install the Tailscale app on the phone and notebook with the same account. Then run this command again.'),
		}, open);
		if (choice === open) {
			await vscode.env.openExternal(vscode.Uri.parse('https://tailscale.com/download'));
		}
		return;
	}
	const url = await tailscaleUrl(log);
	if (!url) {
		void vscode.window.showWarningMessage(vscode.l10n.t('Tailscale is installed but not logged in. Log in from the Tailscale icon in the taskbar and run this command again.'));
		return;
	}
	// Private to the tailnet: `serve`, never `funnel` (which would put it on the public internet).
	const serve = await runTailscale(['serve', '--bg', String(port)]);
	log.info(`tailscale serve --bg ${port}: ${(serve.stdout + serve.stderr).trim()}`);
	if (!serve.ok) {
		const help = /https|cert|enable/i.test(serve.stderr)
			? vscode.l10n.t('Turn on MagicDNS and HTTPS certificates in the Tailscale admin console (DNS page), then try again.')
			: serve.stderr.trim();
		void vscode.window.showErrorMessage(vscode.l10n.t('Tailscale could not publish Nova Remote: {0}', help));
		return;
	}
	const copy = vscode.l10n.t('Copy Link');
	const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Nova Remote is published on your tailnet: {0}', url), {
		modal: true,
		detail: vscode.l10n.t('Only devices logged in to your Tailscale account reach this address, and each one still needs a pairing code ("Nova Remote: Pair a Device"). To stop publishing, run: tailscale serve reset'),
	}, copy);
	if (choice === copy) {
		await vscode.env.clipboard.writeText(url);
	}
}

// #endregion
