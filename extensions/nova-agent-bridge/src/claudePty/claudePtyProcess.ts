/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Wrapper around a single interactive Claude Code PTY process (`claude --session-id ...` or
 *  `--resume ...`): Windows/POSIX CLI resolution, bracketed paste prompt submission, Escape
 *  cancellation, minimal pre-hook ANSI screen detection (Trust Folder / login), and clean
 *  process-tree termination. No vscode import.
 *-------------------------------------------------------------------------------------------*/

import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ClaudePtyLogger, PtyHandle, PtySpawner } from './claudePtyTypes';

/** Strips ANSI CSI/OSC escape sequences so pre-hook prompts can be inspected reliably. */
export function stripAnsi(text: string): string {
	return text
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
		.replace(/\x1b[@-Z\\-_]/g, '');
}

export interface ClaudeSpawnSpec {
	readonly cliCommand: string;
	readonly sessionId: string;
	readonly resume?: boolean;
	readonly model?: string;
	readonly permissionMode?: string;
	readonly effort?: string;
	readonly settingsPath: string;
	readonly mcpConfigPath?: string;
	readonly extraArgs?: readonly string[];
	readonly cwd: string;
	readonly env?: Record<string, string>;
}

export interface ClaudePtyProcessCallbacks {
	onTrustPrompt(): void;
	/** Pre-hook "WARNING: Claude Code running in Bypass Permissions mode" screen (No, exit / Yes, I accept). */
	onBypassPermissionsPrompt(): void;
	onAuthRequired(snippet: string): void;
	onTuiReady(): void;
	onExit(exitCode: number, signal?: number): void;
}

const TRUST_PROMPT_RE = /do you trust the files|trust the files in this folder|yes,?\s*i trust this folder|is this a project you created or one you trust|quick safety check[\s\S]{0,120}trust|yes,itrustthisfolder|isthisaprojectyoucreatedoroneyoutrust/i;
const BYPASS_PROMPT_RE = /running in bypass permissions mode|runninginbypasspermissionsmode/i;
const AUTH_PROMPT_RE = /select login method|claude account with subscription|anthropic console account|not logged in|please log in|sign in to claude|run `claude login`/i;
const TUI_READY_RE = /for shortcuts|manual mode on|auto mode on|accept edits on|plan mode on|bypass permissions on|❯\s*$|>\s*Try "/im;

const BRACKETED_PASTE_START = '\x1b[200~';
const BRACKETED_PASTE_END = '\x1b[201~';
const PASTE_CHUNK_SIZE = 4096;
/** The TUI must be quiet this long after a paste before Enter is pressed. */
const PASTE_QUIET_MS = 250;
/** Upper bound of the wait while the TUI shows "Pasting…"; Enter is pressed anyway after it. */
const PASTE_SETTLE_MAX_MS = 10_000;
/** Upper bound of the wait for quiet when the TUI keeps printing something else (a spinner, a status line). */
const PASTE_NOISY_MAX_MS = 1500;

/**
 * True while Claude Code is still taking in a paste: it shows "Pasting…" and, for a large paste, replaces
 * it with "[Pasted text #N +M lines]" once it is done. Enter pressed before that is swallowed and the
 * prompt stays in the input box (03/12/2026: the first prompt after `/nova-save` never reached the agent).
 */
export function isStillPasting(screenSincePaste: string): boolean {
	const pasting = Math.max(screenSincePaste.lastIndexOf('Pasting…'), screenSincePaste.lastIndexOf('Pasting...'));
	return pasting >= 0 && screenSincePaste.indexOf('Pasted text', pasting) < 0;
}

/**
 * Trust screen (Claude Code Select, `cancelFirst`, focus on cancel):
 * row 1 is "No, exit", row 2 is "Yes, I trust this folder".
 * Printable keys are disabled and snap back to No. Tab does not move the row.
 * A Down arrow starts with Escape, and this screen treats Escape as cancel.
 * Ctrl+N is bound to `select:next` and is a single byte.
 */
const TRUST_MOVE_TO_YES = '\x0e';
const TRUST_CONFIRM = '\r';
const TRUST_DECLINE = '\x1b';
/** Let the Select commit the new row before Enter confirms it. */
const TRUST_YES_SETTLE_MS = 40;

/**
 * Resolves the Claude Code CLI executable on Windows/macOS/Linux.
 * On Windows, prefers the native `~/.local/bin/claude.exe` or `where.exe` `.exe` hit over `.cmd` shims.
 */
export function resolveClaudeCliCommand(configured: string, platform: NodeJS.Platform = process.platform, homeDir: string = os.homedir()): string {
	const trimmed = configured.trim() || 'claude';
	if (path.isAbsolute(trimmed) || trimmed.includes('/') || trimmed.includes('\\')) {
		return trimmed;
	}
	if (platform === 'win32') {
		if (trimmed.toLowerCase() === 'claude' || trimmed.toLowerCase() === 'claude.exe') {
			const nativeExe = path.join(homeDir, '.local', 'bin', 'claude.exe');
			if (fs.existsSync(nativeExe)) {
				return nativeExe;
			}
		}
		try {
			const found = spawnSync('where.exe', [trimmed], { encoding: 'utf8', timeout: 3000 });
			if (found.status === 0 && found.stdout) {
				const candidates = found.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
				const exe = candidates.find(c => /\.exe$/i.test(c));
				if (exe) {
					return exe;
				}
				const cmd = candidates.find(c => /\.(cmd|bat)$/i.test(c));
				if (cmd) {
					return cmd;
				}
				if (candidates[0]) {
					return candidates[0];
				}
			}
		} catch {
			// Fall back to configured command.
		}
	}
	return trimmed;
}

/** Builds the interactive CLI argument vector for spawning or resuming a Claude Code PTY session. */
export function buildClaudeCliArgs(spec: ClaudeSpawnSpec): string[] {
	const args: string[] = [];
	if (spec.resume) {
		args.push('--resume', spec.sessionId);
	} else {
		args.push('--session-id', spec.sessionId);
	}
	if (spec.model && spec.model !== 'default') {
		args.push('--model', spec.model);
	}
	if (spec.permissionMode) {
		args.push('--permission-mode', mapPermissionModeFlag(spec.permissionMode));
	}
	if (spec.effort) {
		args.push('--effort', spec.effort);
	}
	args.push('--settings', spec.settingsPath);
	if (spec.mcpConfigPath) {
		args.push('--mcp-config', spec.mcpConfigPath);
	}
	if (spec.extraArgs?.length) {
		args.push(...spec.extraArgs);
	}
	return args;
}

/** Maps picker mode values to flags accepted by Claude Code CLI (`--permission-mode`). */
export function mapPermissionModeFlag(mode: string): string {
	switch (mode) {
		case 'default':
			return 'manual';
		case 'acceptEdits':
		case 'bypassPermissions':
		case 'plan':
		case 'manual':
		case 'auto':
		case 'dontAsk':
			return mode;
		default:
			return 'manual';
	}
}

export class ClaudePtyProcess {
	private readonly handle: PtyHandle;
	private ptyTail = '';
	private exited = false;
	private trustReported = false;
	private bypassReported = false;
	private authReported = false;
	private tuiReadyReported = false;
	private sessionStarted = false;
	/** When the PTY last printed anything, to tell when the TUI is done reacting to a paste. */
	private lastDataAt = 0;
	/** What the TUI printed since the current paste started; undefined outside `sendPrompt`. */
	private pasteScreen: string | undefined;
	private readonly disposables: { dispose(): void }[] = [];
	// Plain fields instead of parameter properties, so `build/nova/tests` can load this file with Node's type stripping.
	private readonly callbacks: ClaudePtyProcessCallbacks;
	private readonly log: ClaudePtyLogger;
	private readonly pasteSubmitDelayMs: number;

	constructor(
		spec: ClaudeSpawnSpec,
		spawner: PtySpawner,
		callbacks: ClaudePtyProcessCallbacks,
		log: ClaudePtyLogger,
		pasteSubmitDelayMs = 250,
	) {
		this.callbacks = callbacks;
		this.log = log;
		this.pasteSubmitDelayMs = pasteSubmitDelayMs;
		const resolved = resolveClaudeCliCommand(spec.cliCommand);
		const cliArgs = buildClaudeCliArgs(spec);

		// On Windows, .cmd/.bat shims must run through cmd.exe inside ConPTY.
		const needsCmdWrapper = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolved);
		const spawnFile = needsCmdWrapper ? (process.env.COMSPEC || 'cmd.exe') : resolved;
		const spawnArgs = needsCmdWrapper ? ['/c', resolved, ...cliArgs] : cliArgs;

		this.log.info(`[Claude PTY] spawning ${spawnFile} ${spawnArgs.join(' ')} (cwd=${spec.cwd})`);

		this.handle = spawner(spawnFile, spawnArgs, {
			name: 'xterm-256color',
			cols: 120,
			rows: 36,
			cwd: spec.cwd,
			env: { ...process.env, ...spec.env },
		});

		const dataDisp = this.handle.onData(chunk => this.onData(chunk));
		if (dataDisp) {
			this.disposables.push(dataDisp);
		}
		const exitDisp = this.handle.onExit(event => {
			if (this.exited) {
				return;
			}
			this.exited = true;
			this.log.info(`[Claude PTY] process exited (code=${event.exitCode}, signal=${event.signal ?? 'none'})`);
			this.callbacks.onExit(event.exitCode, event.signal);
		});
		if (exitDisp) {
			this.disposables.push(exitDisp);
		}
	}

	get isAlive(): boolean {
		return !this.exited;
	}

	get pid(): number {
		return this.handle.pid;
	}

	get recentOutput(): string {
		return this.ptyTail;
	}

	/** Called once the `SessionStart` hook fires so pre-hook auth/trust heuristics stand down. */
	markSessionStarted(): void {
		this.sessionStarted = true;
	}

	/** Answers a pre-hook Trust Folder prompt in the TUI. */
	respondTrustPrompt(trust: boolean): void {
		if (this.exited) {
			return;
		}
		this.answerNoYesSelect(trust);
	}

	/**
	 * Answers the pre-hook Bypass Permissions warning. It is the same Select as the trust screen
	 * (row 1 "No, exit", row 2 "Yes, I accept", focus on No), so the same keys apply.
	 */
	respondBypassPermissionsPrompt(accept: boolean): void {
		if (this.exited) {
			return;
		}
		this.answerNoYesSelect(accept);
	}

	private answerNoYesSelect(yes: boolean): void {
		if (!yes) {
			this.handle.write(TRUST_DECLINE);
			return;
		}
		this.handle.write(TRUST_MOVE_TO_YES);
		setTimeout(() => {
			if (!this.exited) {
				this.handle.write(TRUST_CONFIRM);
			}
		}, TRUST_YES_SETTLE_MS);
	}

	/**
	 * Sends a (possibly multi-line, large) prompt into the interactive TUI using bracketed paste
	 * followed by Enter (`\r`), preventing premature submission on newlines. Enter waits until the
	 * TUI has taken the paste in (see {@link isStillPasting}); `isCancelled` skips it when the turn
	 * was cancelled meanwhile.
	 */
	async sendPrompt(text: string, isCancelled: () => boolean = () => false): Promise<void> {
		if (this.exited) {
			throw new Error('Claude Code PTY process is not running.');
		}
		const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
		this.pasteScreen = '';
		try {
			if (normalized.length <= PASTE_CHUNK_SIZE) {
				this.handle.write(`${BRACKETED_PASTE_START}${normalized}${BRACKETED_PASTE_END}`);
			} else {
				this.handle.write(BRACKETED_PASTE_START);
				for (let offset = 0; offset < normalized.length; offset += PASTE_CHUNK_SIZE) {
					if (this.exited) {
						throw new Error('Claude Code PTY process exited while sending prompt.');
					}
					this.handle.write(normalized.slice(offset, offset + PASTE_CHUNK_SIZE));
					await delay(15);
				}
				this.handle.write(BRACKETED_PASTE_END);
			}
			const minDelay = normalized.length > PASTE_CHUNK_SIZE
				? Math.max(this.pasteSubmitDelayMs, 400)
				: this.pasteSubmitDelayMs;
			await this.waitForPasteToSettle(minDelay);
		} finally {
			this.pasteScreen = undefined;
		}
		if (!this.exited && !isCancelled()) {
			this.handle.write('\r');
		}
	}

	/**
	 * Waits at least `minDelay`, then while the TUI is still "Pasting…" (at most {@link PASTE_SETTLE_MAX_MS})
	 * and until it is quiet (at most {@link PASTE_NOISY_MAX_MS}, since a spinner may never stop).
	 */
	private async waitForPasteToSettle(minDelay: number): Promise<void> {
		const started = Date.now();
		await delay(minDelay);
		while (!this.exited) {
			const quiet = Date.now() - this.lastDataAt >= PASTE_QUIET_MS;
			if (!isStillPasting(this.pasteScreen ?? '') && (quiet || Date.now() - started >= PASTE_NOISY_MAX_MS)) {
				return;
			}
			if (Date.now() - started >= PASTE_SETTLE_MAX_MS) {
				this.log.warn(`[Claude PTY] the paste did not settle after ${PASTE_SETTLE_MAX_MS} ms; pressing Enter anyway`);
				return;
			}
			await delay(50);
		}
	}

	/** Sends a single Escape (`\x1b`) to interrupt the active turn without killing the session. */
	sendCancel(): void {
		if (!this.exited) {
			this.handle.write('\x1b');
		}
	}

	/** Sends Ctrl+C (`\x03`) as a stronger interrupt fallback. */
	sendCtrlC(): void {
		if (!this.exited) {
			this.handle.write('\x03');
		}
	}

	/** Writes raw bytes (e.g. `/exit\r` or fallback key). */
	writeRaw(data: string): void {
		if (!this.exited) {
			this.handle.write(data);
		}
	}

	/** Terminates the PTY process and any descendant processes cleanly. */
	kill(): void {
		if (!this.exited) {
			this.exited = true;
			const pid = this.handle.pid;
			if (pid > 0 && process.platform === 'win32') {
				try {
					spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
				} catch {
					// fallback to handle.kill() below
				}
			}
			try {
				this.handle.kill();
			} catch {
				// ignore if already gone
			}
		}
		for (const d of this.disposables) {
			try {
				d.dispose();
			} catch {
				// ignore
			}
		}
		this.disposables.length = 0;
	}

	private onData(chunk: string): void {
		this.lastDataAt = Date.now();
		const clean = stripAnsi(chunk);
		if (!clean) {
			return;
		}
		this.ptyTail = (this.ptyTail + clean).slice(-4000);
		if (this.pasteScreen !== undefined) {
			this.pasteScreen = (this.pasteScreen + clean).slice(-8000);
		}

		if (!this.sessionStarted) {
			const flatTail = this.ptyTail.replace(/\s+/g, '');
			if (!this.trustReported && (TRUST_PROMPT_RE.test(this.ptyTail) || TRUST_PROMPT_RE.test(flatTail))) {
				this.trustReported = true;
				this.log.info('[Claude PTY] detected pre-hook Trust Folder prompt');
				this.callbacks.onTrustPrompt();
				return;
			}
			if (!this.bypassReported && (BYPASS_PROMPT_RE.test(this.ptyTail) || BYPASS_PROMPT_RE.test(flatTail))) {
				this.bypassReported = true;
				this.log.info('[Claude PTY] detected pre-hook Bypass Permissions warning');
				this.callbacks.onBypassPermissionsPrompt();
				return;
			}
			if (!this.authReported && AUTH_PROMPT_RE.test(this.ptyTail)) {
				this.authReported = true;
				this.log.warn('[Claude PTY] detected unauthenticated/login prompt in PTY');
				this.callbacks.onAuthRequired(this.ptyTail.slice(-500));
				return;
			}
		}

		if (!this.tuiReadyReported && TUI_READY_RE.test(this.ptyTail)) {
			this.tuiReadyReported = true;
			this.callbacks.onTuiReady();
		}
	}
}

function delay(ms: number): Promise<void> {
	return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
}
