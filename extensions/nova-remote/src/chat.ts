/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-remote
 *  Mirrors the desktop chat tabs to the remote panel. The chat lives in the workbench, so this
 *  asks it through the `workbench.action.chat.nova.remote.*` commands (chatViewTabs.ts) about
 *  once a second while a device is connected, and pushes only what changed.
 *-------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { renderMarkdown } from './files';

export interface ITabInfo {
	readonly id: number;
	readonly label: string;
	readonly agent: string;
	readonly model?: string;
	readonly running: boolean;
	readonly needsInput: boolean;
	readonly unseen: boolean;
	readonly requests: number;
}

interface ITranscriptMessage {
	readonly id: string;
	readonly timestamp: number;
	readonly prompt: string;
	readonly response: string;
	readonly complete: boolean;
	readonly canceled: boolean;
	readonly waiting?: string;
}

interface ITranscript {
	readonly id: number;
	readonly running: boolean;
	readonly needsInput: boolean;
	readonly messages: readonly ITranscriptMessage[];
}

export interface IChatMessageOut {
	readonly id: string;
	readonly timestamp: number;
	readonly prompt: string;
	readonly html: string;
	readonly complete: boolean;
	readonly canceled: boolean;
	readonly waiting?: string;
}

export interface IChatUpdate {
	readonly tab: number;
	readonly running: boolean;
	readonly needsInput: boolean;
	readonly order: readonly string[];
	readonly messages: readonly IChatMessageOut[];
	readonly full: boolean;
}

interface ITabCache {
	signatures: Map<string, string>;
	messages: Map<string, IChatMessageOut>;
	order: string[];
	running: boolean;
	needsInput: boolean;
}

export class ChatMirror implements vscode.Disposable {
	private timer: ReturnType<typeof setTimeout> | undefined;
	private lastTabs = '';
	private tabs: { active: number; tabs: ITabInfo[] } = { active: -1, tabs: [] };
	private readonly caches = new Map<number, ITabCache>();
	private polling = false;

	constructor(
		private readonly subscribedTabs: () => ReadonlySet<number>,
		private readonly onTabs: (tabs: { active: number; tabs: ITabInfo[] }) => void,
		private readonly onUpdate: (update: IChatUpdate) => void,
		private readonly log: vscode.LogOutputChannel,
	) { }

	get currentTabs(): { active: number; tabs: ITabInfo[] } {
		return this.tabs;
	}

	start(): void {
		if (!this.timer) {
			this.schedule(0);
		}
	}

	stop(): void {
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		this.caches.clear();
		this.lastTabs = '';
	}

	dispose(): void {
		this.stop();
	}

	/** Snapshot of a tab for a device that just opened it. */
	async full(tab: number): Promise<IChatUpdate | undefined> {
		const transcript = await this.read(tab);
		if (!transcript) {
			return undefined;
		}
		const cache = this.apply(tab, transcript);
		return { tab, running: cache.running, needsInput: cache.needsInput, order: cache.order, messages: cache.order.map(id => cache.messages.get(id)!), full: true };
	}

	/** Polls again right away (after the phone sent something), instead of waiting for the next tick. */
	poke(): void {
		if (this.timer && !this.polling) {
			clearTimeout(this.timer);
			this.schedule(150);
		}
	}

	private schedule(delay: number): void {
		this.timer = setTimeout(() => void this.tick(), delay);
	}

	private async tick(): Promise<void> {
		this.polling = true;
		try {
			const tabs = await vscode.commands.executeCommand<{ active: number; tabs: ITabInfo[] }>('workbench.action.chat.nova.remote.tabs');
			if (tabs) {
				this.tabs = tabs;
				const json = JSON.stringify(tabs);
				if (json !== this.lastTabs) {
					this.lastTabs = json;
					this.onTabs(tabs);
				}
			}
			for (const tab of this.subscribedTabs()) {
				const transcript = await this.read(tab);
				if (!transcript) {
					continue;
				}
				const before = this.caches.get(tab);
				const previous = before ? { order: before.order.join(','), running: before.running, needsInput: before.needsInput, signatures: new Map(before.signatures) } : undefined;
				const cache = this.apply(tab, transcript);
				const changed = cache.order.filter(id => previous?.signatures.get(id) !== cache.signatures.get(id));
				if (!previous || changed.length || previous.order !== cache.order.join(',') || previous.running !== cache.running || previous.needsInput !== cache.needsInput) {
					this.onUpdate({ tab, running: cache.running, needsInput: cache.needsInput, order: cache.order, messages: changed.map(id => cache.messages.get(id)!), full: false });
				}
			}
		} catch (error) {
			this.log.warn(`chat poll failed: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.polling = false;
			if (this.timer) {
				const busy = this.tabs.tabs.some(t => t.running);
				this.schedule(busy ? 700 : 1500);
			}
		}
	}

	private async read(tab: number): Promise<ITranscript | undefined> {
		return vscode.commands.executeCommand<ITranscript | undefined>('workbench.action.chat.nova.remote.transcript', tab);
	}

	private apply(tab: number, transcript: ITranscript): ITabCache {
		let cache = this.caches.get(tab);
		if (!cache) {
			cache = { signatures: new Map(), messages: new Map(), order: [], running: false, needsInput: false };
			this.caches.set(tab, cache);
		}
		const order: string[] = [];
		for (const message of transcript.messages) {
			order.push(message.id);
			const signature = `${message.response.length}:${hash(message.response)}:${message.complete}:${message.canceled}:${message.waiting ?? ''}:${message.prompt.length}`;
			if (cache.signatures.get(message.id) !== signature) {
				cache.signatures.set(message.id, signature);
				cache.messages.set(message.id, {
					id: message.id,
					timestamp: message.timestamp,
					prompt: message.prompt,
					html: renderMarkdown(message.response),
					complete: message.complete,
					canceled: message.canceled,
					waiting: message.waiting,
				});
			}
		}
		for (const id of [...cache.messages.keys()]) {
			if (!order.includes(id)) {
				cache.messages.delete(id);
				cache.signatures.delete(id);
			}
		}
		cache.order = order;
		cache.running = transcript.running;
		cache.needsInput = transcript.needsInput;
		return cache;
	}
}

function hash(text: string): number {
	let h = 0;
	for (let i = 0; i < text.length; i++) {
		h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
	}
	return h;
}
