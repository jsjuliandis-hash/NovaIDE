/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-remote
 *  What nova-remote uses from the other Nova extensions (their `activate` exports), typed by
 *  shape so the extensions stay separately compiled.
 *-------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

export interface IPageInfo {
	readonly id: string;
	readonly url: string;
	readonly title: string;
	readonly active: boolean;
}

/** The part of Playwright's CDPSession used here. */
export interface ICdpSession {
	send(method: string, params?: object): Promise<unknown>;
	on(event: string, listener: (params: never) => void): unknown;
	detach(): Promise<void>;
}

export interface INovaBrowser {
	listPages(): IPageInfo[];
	open(url: string, opts?: { reuse?: boolean; background?: boolean }): Promise<string>;
	navigate(pageId: string, url: string): Promise<void>;
	reload(pageId: string): Promise<void>;
	close(pageId: string): Promise<void>;
	goHistory(pageId: string, delta: -1 | 1): Promise<void>;
	pageCDPSession(pageId: string): Promise<ICdpSession>;
}

export interface IPermissionRequest {
	readonly id: string;
	readonly agent: string;
	readonly title: string;
	readonly detail?: string;
	readonly options: readonly { readonly optionId: string; readonly name: string; readonly kind?: string }[];
	readonly createdAt: number;
}

export interface IAgentRemote {
	readonly onDidChangePermissions: vscode.Event<void>;
	pendingPermissions(): IPermissionRequest[];
	answerPermission(id: string, optionId: string | undefined): boolean;
	setConnectedClients(count: number): void;
}

export async function getNovaBrowser(): Promise<INovaBrowser | undefined> {
	const ext = vscode.extensions.getExtension<{ browser: INovaBrowser }>('nova-ide.nova-browser-bridge');
	try {
		return (ext?.isActive ? ext.exports : await ext?.activate())?.browser;
	} catch {
		return undefined;
	}
}

export async function getAgentRemote(): Promise<IAgentRemote | undefined> {
	const ext = vscode.extensions.getExtension<{ remote: IAgentRemote }>('nova-ide.nova-agent-bridge');
	try {
		return (ext?.isActive ? ext.exports : await ext?.activate())?.remote;
	} catch {
		return undefined;
	}
}
