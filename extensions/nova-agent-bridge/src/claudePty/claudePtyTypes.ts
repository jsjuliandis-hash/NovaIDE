/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Shared types for the interactive Claude Code PTY runtime (JSONL transcript entries,
 *  local HTTP hook payloads, injectable PTY handle and runtime options). No vscode import,
 *  so unit tests run under plain Node.
 *-------------------------------------------------------------------------------------------*/

import type { AcpPermissionOption, AcpRequestHandlers } from '../acp';

/** Minimal logger interface (matches vscode.LogOutputChannel). */
export interface ClaudePtyLogger {
	trace(message: string): void;
	info(message: string): void;
	warn(message: string): void;
	error(message: string): void;
}

/** Injectable PTY process handle (matches node-pty's IPty subset we use). */
export interface PtyHandle {
	readonly pid: number;
	write(data: string): void;
	resize?(cols: number, rows: number): void;
	kill(signal?: string): void;
	onData(listener: (data: string) => void): { dispose(): void } | void;
	onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void } | void;
}

export interface PtySpawnOptions {
	readonly name?: string;
	readonly cols?: number;
	readonly rows?: number;
	readonly cwd?: string;
	readonly env?: Record<string, string | undefined>;
}

export type PtySpawner = (file: string, args: string[], options: PtySpawnOptions) => PtyHandle;

/** ACP MCP server entry as passed to `session/new` (`mcpServers`). */
export interface AcpMcpServerInput {
	readonly name?: string;
	readonly type?: string;
	readonly url?: string;
	readonly headers?: readonly { readonly name: string; readonly value: string }[] | Record<string, string>;
	readonly command?: string;
	readonly args?: readonly string[];
	readonly env?: readonly { readonly name: string; readonly value: string }[] | Record<string, string>;
}

/** Hook payloads posted by Claude Code to our local hook server. */
export interface ClaudeSessionStartPayload {
	readonly session_id?: string;
	readonly transcript_path?: string;
	readonly cwd?: string;
	readonly source?: string;
	readonly model?: string;
	readonly hook_event_name?: string;
}

export interface ClaudePermissionRequestPayload {
	readonly session_id?: string;
	readonly transcript_path?: string;
	readonly cwd?: string;
	readonly tool_name?: string;
	readonly tool_input?: Record<string, unknown>;
	readonly tool_use_id?: string;
	readonly permission_mode?: string;
	readonly hook_event_name?: string;
}

export interface ClaudeStopPayload {
	readonly session_id?: string;
	readonly transcript_path?: string;
	readonly cwd?: string;
	readonly stop_hook_active?: boolean;
	readonly last_assistant_message?: string;
	readonly permission_mode?: string;
	readonly hook_event_name?: string;
}

export interface ClaudePreToolUsePayload {
	readonly session_id?: string;
	readonly transcript_path?: string;
	readonly cwd?: string;
	readonly tool_name?: string;
	readonly tool_input?: Record<string, unknown>;
	readonly tool_use_id?: string;
	readonly hook_event_name?: string;
}

export type ClaudePermissionDecision =
	| { readonly behavior: 'allow'; readonly updatedInput?: Record<string, unknown> }
	| { readonly behavior: 'deny'; readonly message?: string; readonly interrupt?: boolean };

/** Usage object inside a Claude Code JSONL assistant message. */
export interface ClaudeJsonlUsage {
	readonly input_tokens?: number;
	readonly output_tokens?: number;
	readonly cache_creation_input_tokens?: number;
	readonly cache_read_input_tokens?: number;
	readonly output_tokens_details?: {
		readonly thinking_tokens?: number;
	};
}

export interface ClaudeJsonlThinkingBlock {
	readonly type: 'thinking';
	readonly thinking?: string;
	readonly signature?: string;
}

export interface ClaudeJsonlTextBlock {
	readonly type: 'text';
	readonly text?: string;
}

export interface ClaudeJsonlToolUseBlock {
	readonly type: 'tool_use';
	readonly id?: string;
	readonly name?: string;
	readonly input?: Record<string, unknown>;
}

export interface ClaudeJsonlToolResultBlock {
	readonly type: 'tool_result';
	readonly tool_use_id?: string;
	readonly content?: unknown;
	readonly is_error?: boolean;
}

export type ClaudeJsonlContentBlock =
	| ClaudeJsonlThinkingBlock
	| ClaudeJsonlTextBlock
	| ClaudeJsonlToolUseBlock
	| ClaudeJsonlToolResultBlock
	| { readonly type: string; readonly [key: string]: unknown };

export interface ClaudeJsonlEntry {
	readonly type?: string;
	readonly subtype?: string;
	readonly uuid?: string;
	readonly sessionId?: string;
	readonly session_id?: string;
	readonly isSidechain?: boolean;
	readonly apiBlockIndex?: number;
	readonly message?: {
		readonly id?: string;
		readonly role?: string;
		readonly model?: string;
		readonly content?: string | readonly ClaudeJsonlContentBlock[];
		readonly stop_reason?: string | null;
		readonly usage?: ClaudeJsonlUsage;
	};
	readonly toolUseResult?: unknown;
	readonly [key: string]: unknown;
}

/** Confirmation handler when Claude Code shows a pre-hook Trust Folder prompt in the PTY. */
export type TrustFolderHandler = (cwd: string) => Promise<boolean>;
/** Asks the user to accept Claude Code's Bypass Permissions warning; `true` accepts. */
export type BypassPermissionsHandler = () => Promise<boolean>;

/** Standard permission options passed to `handlers.requestPermission`. */
export const CLAUDE_PERMISSION_OPTIONS: readonly AcpPermissionOption[] = [
	{ optionId: 'allow', name: 'Allow', kind: 'allow_once' },
	{ optionId: 'deny', name: 'Reject', kind: 'reject_once' },
];

export interface ClaudePtyConnectionOptions {
	readonly cliCommand: string;
	readonly extraArgs?: readonly string[];
	readonly cwd?: string;
	readonly env?: Record<string, string>;
	readonly storageDir: string;
	readonly handlers: AcpRequestHandlers;
	readonly log: ClaudePtyLogger;
	readonly spawner: PtySpawner;
	readonly confirmTrustFolder?: TrustFolderHandler;
	readonly confirmBypassPermissions?: BypassPermissionsHandler;
	/** Executable used to run the tiny SessionStart relay script (defaults to process.execPath). */
	readonly nodeExecutable?: string;
	/** Whether `nodeExecutable` is Electron (needs ELECTRON_RUN_AS_NODE=1). */
	readonly nodeExecutableIsElectron?: boolean;
	/** Custom home directory (for command discovery in tests). */
	readonly homeDir?: string;
	/** Startup timeout waiting for SessionStart / prompt ready (ms). */
	readonly startupTimeoutMs?: number;
	/** Delay between bracketed paste and pressing Enter (ms). */
	readonly pasteSubmitDelayMs?: number;
	/** Delay after SessionStart before writing the first prompt to the TUI (ms). */
	readonly readySettleDelayMs?: number;
	/** Polling interval fallback for the JSONL tailer (ms). */
	readonly tailPollIntervalMs?: number;
	/** Timeout waiting for Stop after Escape cancellation (ms). */
	readonly cancelFallbackMs?: number;
	/**
	 * How long after Enter the prompt must show up in the transcript (ms, default 5000). Past it Enter is
	 * pressed again, twice; after another two periods without it the turn fails instead of hanging.
	 */
	readonly submitCheckMs?: number;
	/** Permission HTTP hook timeout in seconds (default 600). */
	readonly permissionHookTimeoutSec?: number;
}
