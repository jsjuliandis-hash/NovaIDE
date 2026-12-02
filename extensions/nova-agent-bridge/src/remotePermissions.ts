/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Permission requests from the agents (session/request_permission), shared with Nova Remote
 *  (extensions/nova-remote): the same request is asked on the desktop and on the paired phone,
 *  and whichever answers first wins. While a phone is connected the desktop asks with a
 *  non-modal notification, since a modal dialog would lock the window while the user is away.
 *-------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

export interface IRemotePermissionOption {
	readonly optionId: string;
	readonly name: string;
	readonly kind?: string;
}

export interface IRemotePermissionRequest {
	readonly id: string;
	readonly agent: string;
	readonly title: string;
	readonly detail?: string;
	readonly options: readonly IRemotePermissionOption[];
	readonly createdAt: number;
}

/** What nova-remote gets from `vscode.extensions.getExtension('nova-ide.nova-agent-bridge').exports.remote`. */
export interface INovaAgentRemoteApi {
	readonly onDidChangePermissions: vscode.Event<void>;
	pendingPermissions(): IRemotePermissionRequest[];
	/** Answers a pending request; `undefined` cancels it. Returns false when it was already answered. */
	answerPermission(id: string, optionId: string | undefined): boolean;
	/** Number of phones/notebooks connected right now (0 brings back the modal dialog on the desktop). */
	setConnectedClients(count: number): void;
	/** Asks on the desktop and on any connected phone at once (also used by nova-browser-bridge for `ide_terminal_run`). */
	ask(agent: string, title: string, detail: string | undefined, options: readonly IRemotePermissionOption[]): Promise<string | undefined>;
}

class RemotePermissions implements INovaAgentRemoteApi {
	private readonly onDidChange = new vscode.EventEmitter<void>();
	readonly onDidChangePermissions = this.onDidChange.event;
	private readonly pending = new Map<string, { request: IRemotePermissionRequest; resolve: (optionId: string | undefined) => void }>();
	private connectedClients = 0;
	private nextId = 1;

	pendingPermissions(): IRemotePermissionRequest[] {
		return [...this.pending.values()].map(p => p.request);
	}

	answerPermission(id: string, optionId: string | undefined): boolean {
		const entry = this.pending.get(id);
		if (!entry || (optionId !== undefined && !entry.request.options.some(o => o.optionId === optionId))) {
			return false;
		}
		entry.resolve(optionId);
		return true;
	}

	setConnectedClients(count: number): void {
		this.connectedClients = Math.max(0, count);
	}

	/** Asks on the desktop and on any connected phone at once; resolves with the chosen option id, or `undefined` when cancelled. */
	ask(agent: string, title: string, detail: string | undefined, options: readonly IRemotePermissionOption[]): Promise<string | undefined> {
		const id = String(this.nextId++);
		const request: IRemotePermissionRequest = { id, agent, title, detail, options, createdAt: Date.now() };
		return new Promise(resolve => {
			let done = false;
			const finish = (optionId: string | undefined) => {
				if (done) {
					return;
				}
				done = true;
				this.pending.delete(id);
				this.onDidChange.fire();
				resolve(optionId);
			};
			this.pending.set(id, { request, resolve: finish });
			this.onDidChange.fire();

			const message = vscode.l10n.t('{0} wants to run: {1}', agent, title);
			const prompt = this.connectedClients > 0
				? vscode.window.showWarningMessage(detail ? `${message} (${detail})` : message, ...options.map(o => o.name))
				: vscode.window.showWarningMessage(message, { modal: true, detail }, ...options.map(o => o.name));
			void prompt.then(choice => {
				// A notification dismissed after the phone already answered must not cancel anything.
				if (!done) {
					finish(options.find(o => o.name === choice)?.optionId);
				}
			});
		});
	}
}

export const remotePermissions = new RemotePermissions();
