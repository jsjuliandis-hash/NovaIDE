/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-remote
 *  The integrated terminals for the remote panel: their raw output (VT sequences included,
 *  via the terminalDataWriteEvent proposal) is kept in a 256 KB buffer per terminal, so a device
 *  that opens a terminal sees its recent past, then gets the new output as it is written.
 *-------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

const BUFFER_CHARS = 256 * 1024;
/** Output is batched this long before going out, so a busy build is not one message per write. */
const FLUSH_MS = 40;

export interface ITerminalInfo {
	readonly id: number;
	readonly name: string;
	readonly active: boolean;
	readonly cols?: number;
	readonly rows?: number;
}

interface IBuffer {
	chunks: string[];
	size: number;
	pending: string;
}

export class TerminalMirror implements vscode.Disposable {
	private readonly ids = new Map<vscode.Terminal, number>();
	private readonly buffers = new Map<number, IBuffer>();
	private nextId = 1;
	private flushTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly disposables: vscode.Disposable[] = [];

	constructor(
		private readonly onData: (id: number, data: string) => void,
		private readonly onList: () => void,
	) {
		for (const terminal of vscode.window.terminals) {
			this.idOf(terminal);
		}
		this.disposables.push(
			vscode.window.onDidWriteTerminalData(e => this.append(this.idOf(e.terminal), e.data)),
			vscode.window.onDidOpenTerminal(t => { this.idOf(t); this.onList(); }),
			vscode.window.onDidCloseTerminal(t => {
				const id = this.ids.get(t);
				this.ids.delete(t);
				if (id !== undefined) {
					this.buffers.delete(id);
				}
				this.onList();
			}),
			vscode.window.onDidChangeActiveTerminal(() => this.onList()),
			vscode.window.onDidChangeTerminalState(() => this.onList()),
		);
	}

	dispose(): void {
		if (this.flushTimer) {
			clearTimeout(this.flushTimer);
		}
		for (const d of this.disposables) {
			d.dispose();
		}
	}

	list(): ITerminalInfo[] {
		const active = vscode.window.activeTerminal;
		return vscode.window.terminals.map(t => {
			const dims = (t as { dimensions?: { columns: number; rows: number } }).dimensions;
			return { id: this.idOf(t), name: t.name, active: t === active, cols: dims?.columns, rows: dims?.rows };
		});
	}

	/** Everything kept for the terminal so far (what a device sees first). */
	history(id: number): string {
		const buffer = this.buffers.get(id);
		return buffer ? buffer.chunks.join('') + buffer.pending : '';
	}

	find(id: number): vscode.Terminal | undefined {
		for (const [terminal, terminalId] of this.ids) {
			if (terminalId === id) {
				return terminal;
			}
		}
		return undefined;
	}

	/** Types into the terminal as if from the keyboard (no newline is added). */
	input(id: number, data: string): boolean {
		const terminal = this.find(id);
		terminal?.sendText(data, false);
		return !!terminal;
	}

	create(): ITerminalInfo {
		const terminal = vscode.window.createTerminal({ name: vscode.l10n.t('Remote') });
		terminal.show(true);
		return { id: this.idOf(terminal), name: terminal.name, active: true };
	}

	private idOf(terminal: vscode.Terminal): number {
		let id = this.ids.get(terminal);
		if (id === undefined) {
			id = this.nextId++;
			this.ids.set(terminal, id);
		}
		return id;
	}

	private append(id: number, data: string): void {
		let buffer = this.buffers.get(id);
		if (!buffer) {
			buffer = { chunks: [], size: 0, pending: '' };
			this.buffers.set(id, buffer);
		}
		buffer.pending += data;
		if (!this.flushTimer) {
			this.flushTimer = setTimeout(() => this.flush(), FLUSH_MS);
		}
	}

	private flush(): void {
		this.flushTimer = undefined;
		for (const [id, buffer] of this.buffers) {
			if (!buffer.pending) {
				continue;
			}
			const data = buffer.pending;
			buffer.pending = '';
			buffer.chunks.push(data);
			buffer.size += data.length;
			while (buffer.size > BUFFER_CHARS && buffer.chunks.length > 1) {
				buffer.size -= buffer.chunks.shift()!.length;
			}
			this.onData(id, data);
		}
	}
}
