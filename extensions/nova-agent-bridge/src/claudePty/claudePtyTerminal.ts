/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Shows each interactive Claude Code PTY as a Nova IDE terminal (created minimized: listed in the
 *  terminal panel, never brought to front by itself). The chat and the terminal drive the same
 *  Claude Code session: the terminal echoes what the TUI prints and forwards what the user types.
 *  The terminal also answers the TUI's terminal queries, as a real terminal would.
 *-------------------------------------------------------------------------------------------*/

import * as path from 'path';
import * as vscode from 'vscode';
import type { PtyHandle, PtySpawner } from './claudePtyTypes';

/** How long a terminal waits, after the bridge stops its process, for the same session to start again (`--resume`). */
const REUSE_GRACE_MS = 5000;
/** Most output kept for a terminal that was not opened yet. */
const MAX_PENDING_CHARS = 1_000_000;

/** The session id in `claude --session-id <id>` or `claude --resume <id>`. */
export function claudeSessionIdFromArgs(args: readonly string[]): string | undefined {
	for (let i = 0; i < args.length - 1; i++) {
		if (args[i] === '--session-id' || args[i] === '--resume') {
			return args[i + 1];
		}
	}
	return undefined;
}

class SessionTerminal implements vscode.Pseudoterminal {
	private readonly writeEmitter = new vscode.EventEmitter<string>();
	private readonly closeEmitter = new vscode.EventEmitter<number | void>();
	readonly onDidWrite = this.writeEmitter.event;
	readonly onDidClose = this.closeEmitter.event;
	readonly terminal: vscode.Terminal;
	private opened = false;
	private pending = '';
	private handle: PtyHandle | undefined;
	private attachedOnce = false;
	private dimensions: vscode.TerminalDimensions | undefined;
	private closeTimer: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;

	constructor(name: string, private readonly onGone: () => void) {
		this.terminal = vscode.window.createTerminal({ name, pty: this, iconPath: new vscode.ThemeIcon('terminal'), isTransient: true });
	}

	get isDisposed(): boolean {
		return this.disposed;
	}

	open(initialDimensions: vscode.TerminalDimensions | undefined): void {
		this.opened = true;
		if (initialDimensions) {
			this.setDimensions(initialDimensions);
		}
		if (this.pending) {
			this.writeEmitter.fire(this.pending);
			this.pending = '';
		}
	}

	/** The user closed the terminal: Claude Code stops; the next chat message starts it again with `--resume`. */
	close(): void {
		if (this.disposed) {
			return;
		}
		const handle = this.handle;
		this.handle = undefined;
		this.dispose();
		handle?.kill();
	}

	handleInput(data: string): void {
		this.handle?.write(data);
	}

	setDimensions(dimensions: vscode.TerminalDimensions): void {
		this.dimensions = dimensions;
		this.resizeHandle();
	}

	/** A (re)started Claude Code process of this session now runs in this terminal. */
	attach(handle: PtyHandle): void {
		if (this.closeTimer) {
			clearTimeout(this.closeTimer);
			this.closeTimer = undefined;
		}
		if (this.attachedOnce) {
			// The resumed TUI redraws everything: start from a clean screen.
			this.output('\x1b[2J\x1b[3J\x1b[H');
		}
		this.attachedOnce = true;
		this.handle = handle;
		this.resizeHandle();
	}

	/** The bridge stopped this process (option change or the chat tab closed): close unless the session restarts soon. */
	detach(handle: PtyHandle): void {
		if (this.handle !== handle) {
			return;
		}
		this.handle = undefined;
		this.closeTimer = setTimeout(() => this.dispose(), REUSE_GRACE_MS);
	}

	/** The process ended by itself (`/exit`, a crash): the terminal stays, with the reason, for the next start. */
	exited(handle: PtyHandle, exitCode: number): void {
		if (this.handle !== handle) {
			return;
		}
		this.handle = undefined;
		this.output('\r\n' + vscode.l10n.t('[Claude Code ended (exit code {0}). The next chat message starts it again.]', exitCode) + '\r\n');
	}

	output(data: string): void {
		if (this.disposed) {
			return;
		}
		if (this.opened) {
			this.writeEmitter.fire(data);
		} else {
			this.pending = (this.pending + data).slice(-MAX_PENDING_CHARS);
		}
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		if (this.closeTimer) {
			clearTimeout(this.closeTimer);
		}
		this.onGone();
		this.terminal.dispose();
		this.writeEmitter.dispose();
		this.closeEmitter.dispose();
	}

	private resizeHandle(): void {
		if (this.handle && this.dimensions && this.dimensions.columns > 0 && this.dimensions.rows > 0) {
			try {
				this.handle.resize?.(this.dimensions.columns, this.dimensions.rows);
			} catch {
				// The process may have just exited.
			}
		}
	}
}

/** One Nova IDE terminal per Claude Code session, reused when the bridge restarts the session's process. */
export class ClaudeTerminalHost implements vscode.Disposable {
	private readonly terminals = new Map<string, SessionTerminal>();

	/** A spawner that runs Claude Code exactly like `spawner`, and mirrors each process in the session's terminal. */
	wrap(spawner: PtySpawner): PtySpawner {
		return (file, args, options) => {
			const handle = spawner(file, args, options);
			const sessionId = claudeSessionIdFromArgs(args);
			if (!sessionId) {
				return handle;
			}
			let terminal = this.terminals.get(sessionId);
			if (!terminal || terminal.isDisposed) {
				const folder = options.cwd ? path.basename(options.cwd) : '';
				const name = folder ? `Claude Code · ${folder} · ${sessionId.slice(0, 8)}` : `Claude Code · ${sessionId.slice(0, 8)}`;
				const created: SessionTerminal = new SessionTerminal(name, () => {
					if (this.terminals.get(sessionId) === created) {
						this.terminals.delete(sessionId);
					}
				});
				terminal = created;
				this.terminals.set(sessionId, terminal);
			}
			const shown = terminal;
			shown.attach(handle);
			handle.onData(data => shown.output(data));
			handle.onExit(event => shown.exited(handle, event.exitCode));
			return {
				get pid() {
					return handle.pid;
				},
				write: data => handle.write(data),
				resize: (columns, rows) => handle.resize?.(columns, rows),
				kill: signal => {
					shown.detach(handle);
					handle.kill(signal);
				},
				onData: listener => handle.onData(listener),
				onExit: listener => handle.onExit(listener),
			};
		};
	}

	dispose(): void {
		for (const terminal of [...this.terminals.values()]) {
			terminal.dispose();
		}
		this.terminals.clear();
	}
}
