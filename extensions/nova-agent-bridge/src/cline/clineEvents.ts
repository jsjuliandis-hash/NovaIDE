/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Turns the events of a Cline SDK session into the ACP `session/update`s the chat sessions
 *  already render (text, reasoning, tool calls, context usage), and describes Cline's tools
 *  the way ACP agents do (kind, title, paths). No vscode import, so the unit tests can run it
 *  under plain Node. Event shapes were recorded from @cline/sdk 0.2.2 on 2026-12-02.
 *-------------------------------------------------------------------------------------------*/

import * as path from 'path';
import type { AcpSessionUpdate } from '../acp';

/** The parts of a Cline `AgentEvent` the bridge reads (see @cline/shared agents/types.d.ts). */
export interface ClineAgentEvent {
	readonly type: string;
	readonly contentType?: string;
	readonly text?: string;
	readonly reasoning?: string;
	readonly toolName?: string;
	readonly toolCallId?: string;
	readonly input?: unknown;
	readonly output?: unknown;
	readonly error?: unknown;
	readonly iteration?: number;
	readonly agentId?: string;
	readonly parentAgentId?: string | null;
	readonly inputTokens?: number;
	readonly outputTokens?: number;
	readonly cacheReadTokens?: number;
	readonly cacheWriteTokens?: number;
	readonly totalCost?: number;
	readonly message?: string;
	readonly noticeType?: string;
	readonly reason?: string;
	readonly recoverable?: boolean;
}

/** ACP tool kinds the chat knows how to label ("Reading x", "Edited x"...). */
export type AcpToolKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'other';

/** The tools Cline ships, with the ACP kind each one maps to. */
export const CLINE_TOOL_KINDS: Readonly<Record<string, AcpToolKind>> = {
	read_files: 'read',
	search_codebase: 'search',
	run_commands: 'execute',
	fetch_web_content: 'fetch',
	apply_patch: 'edit',
	editor: 'edit',
	skills: 'think',
	ask_question: 'other',
	submit_and_exit: 'other',
	spawn_agent: 'other',
	team_spawn_teammate: 'other',
	team_shutdown_teammate: 'other',
};

/** Tool name prefix of the Nova IDE MCP server; the bridge approves its tools (they ask the user themselves when it matters). */
export const NOVA_MCP_SERVER = 'nova-browser';

/** How one tool call is shown: kind, a short title and the files it touches. */
export interface ToolDescription {
	readonly kind: AcpToolKind;
	readonly title: string;
	readonly paths: readonly string[];
}

/** Describes a Cline tool call for the activity panel and the permission prompt. */
export function describeClineTool(toolName: string, input: unknown, cwd: string): ToolDescription {
	const kind = CLINE_TOOL_KINDS[toolName] ?? (toolName.startsWith('memory_') ? 'think' : 'other');
	const paths = collectStrings(input, PATH_KEYS).map(file => path.isAbsolute(file) ? file : path.join(cwd, file));
	let title: string;
	switch (kind) {
		case 'execute':
			title = collectStrings(input, COMMAND_KEYS).join(' && ') || toolName;
			break;
		case 'search':
			title = collectStrings(input, QUERY_KEYS).join(', ') || toolName;
			break;
		case 'fetch':
			title = collectStrings(input, URL_KEYS).join(', ') || toolName;
			break;
		default:
			title = paths.length ? '' : mcpTitle(toolName) ?? toolName;
	}
	return { kind, title, paths };
}

/** "nova-browser: browser_snapshot" for an MCP tool (Cline names them `<server>__<tool>`), else undefined. */
export function mcpTitle(toolName: string): string | undefined {
	const separator = toolName.indexOf('__');
	return separator > 0 ? `${toolName.slice(0, separator)}: ${toolName.slice(separator + 2)}` : undefined;
}

const PATH_KEYS = new Set(['path', 'file_path', 'filePath', 'files', 'file_paths', 'paths']);
const COMMAND_KEYS = new Set(['commands', 'command']);
const QUERY_KEYS = new Set(['queries', 'query', 'pattern', 'patterns', 'regex']);
const URL_KEYS = new Set(['url', 'urls', 'requests']);

/** Every string found under the given keys (in nested arrays and objects too), at most a few levels deep. */
function collectStrings(value: unknown, keys: ReadonlySet<string>, depth = 0, underKey = false): string[] {
	if (depth > 4 || value === null || value === undefined) {
		return [];
	}
	if (typeof value === 'string') {
		return underKey && value.trim() ? [value.trim()] : [];
	}
	if (Array.isArray(value)) {
		return value.flatMap(item => collectStrings(item, keys, depth + 1, underKey));
	}
	if (typeof value === 'object') {
		return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) => collectStrings(item, keys, depth + 1, keys.has(key) || (underKey && key === 'path')));
	}
	return [];
}

/**
 * The same input with every relative path made absolute against the session folder. Cline 0.2.2 reads files relative to
 * the process folder (its CLI runs inside the project), but here one process hosts sessions of different folders.
 */
export function absolutizePaths(value: unknown, cwd: string, depth = 0, underKey = false): unknown {
	if (depth > 4 || value === null || value === undefined) {
		return value;
	}
	if (typeof value === 'string') {
		return underKey && value.trim() && !path.isAbsolute(value) ? path.join(cwd, value) : value;
	}
	if (Array.isArray(value)) {
		return value.map(item => absolutizePaths(item, cwd, depth + 1, underKey));
	}
	if (typeof value === 'object') {
		return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, absolutizePaths(item, cwd, depth + 1, PATH_KEYS.has(key) || (underKey && key === 'path'))]));
	}
	return value;
}

/** Tools whose relative paths Cline resolves against the process folder instead of the session folder. */
export const PROCESS_RELATIVE_TOOLS: ReadonlySet<string> = new Set(['read_files']);

/** The ACP `diff` content of an edit, from the `editor` tool input (old and new text of the change). */
function editDiff(toolName: string, input: unknown, paths: readonly string[]): { type: 'diff'; path: string; oldText: string | null; newText: string }[] | undefined {
	if (toolName !== 'editor' || !input || typeof input !== 'object' || !paths.length) {
		return undefined;
	}
	const fields = input as Record<string, unknown>;
	const newText = firstString(fields, ['new_text', 'newText', 'new_str', 'content', 'file_text']);
	if (newText === undefined) {
		return undefined;
	}
	return [{ type: 'diff', path: paths[0], oldText: firstString(fields, ['old_text', 'oldText', 'old_str']) ?? null, newText }];
}

function firstString(fields: Record<string, unknown>, keys: readonly string[]): string | undefined {
	for (const key of keys) {
		if (typeof fields[key] === 'string') {
			return fields[key] as string;
		}
	}
	return undefined;
}

/** Text of a tool result for the activity panel. */
export function toolResultText(output: unknown, error: unknown): string | undefined {
	if (error) {
		return typeof error === 'string' ? error : error instanceof Error ? error.message : JSON.stringify(error);
	}
	if (output === undefined || output === null) {
		return undefined;
	}
	if (typeof output === 'string') {
		return output;
	}
	if (Array.isArray(output)) {
		return output.map(item => toolResultText(item, undefined)).filter(Boolean).join('\n');
	}
	if (typeof output === 'object') {
		const record = output as Record<string, unknown>;
		const parts = ['result', 'output', 'stdout', 'stderr', 'error', 'text'].map(key => record[key]).filter(value => typeof value === 'string' && value) as string[];
		if (parts.length) {
			return parts.join('\n');
		}
	}
	return JSON.stringify(output);
}

/** Context usage after one model call: the prompt it read plus what it wrote. */
export interface ContextUsage {
	readonly used: number;
	readonly cost?: number;
}

/**
 * Translates the events of one prompt turn into ACP session updates. One translator per turn: it keeps the
 * tool calls it has seen and starts a new message after each model call, so text after a tool call becomes
 * a new paragraph in the chat.
 */
export class ClineTurnTranslator {
	private iteration = 0;
	private readonly tools = new Map<string, ToolDescription & { readonly toolName: string; readonly input: unknown }>();
	/** Text the lead agent wrote in this turn (what a summary request returns). */
	text = '';
	lastUsage: ContextUsage | undefined;
	lastError: string | undefined;

	constructor(private readonly turnId: string, private readonly cwd: string, private readonly contextWindow: number | undefined) { }

	translate(event: ClineAgentEvent): AcpSessionUpdate[] {
		const subagent = !!event.parentAgentId;
		switch (event.type) {
			case 'iteration_start':
				if (!subagent) {
					this.iteration = event.iteration ?? this.iteration + 1;
				}
				return [];
			case 'content_start':
				if (event.contentType === 'text' && event.text && !subagent) {
					this.text += event.text;
					return [{ sessionUpdate: 'agent_message_chunk', messageId: `${this.turnId}-${this.iteration}`, content: { type: 'text', text: event.text } }];
				}
				if (event.contentType === 'reasoning' && event.reasoning && !subagent) {
					return [{ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: event.reasoning } }];
				}
				if (event.contentType === 'tool' && event.toolCallId && event.toolName) {
					const described = describeClineTool(event.toolName, event.input, this.cwd);
					const title = subagent ? `↳ ${described.title || described.paths.map(file => path.basename(file)).join(', ')}` : described.title;
					this.tools.set(event.toolCallId, { ...described, title, toolName: event.toolName, input: event.input });
					return [{
						sessionUpdate: 'tool_call',
						toolCallId: event.toolCallId,
						title,
						kind: described.kind,
						status: 'in_progress',
						locations: described.paths.map(file => ({ path: file }))
					}];
				}
				return [];
			case 'content_end': {
				if (event.contentType !== 'tool' || !event.toolCallId) {
					return [];
				}
				const known = this.tools.get(event.toolCallId);
				const failed = !!event.error || isFailedOutput(event.output);
				const resultText = toolResultText(event.output, event.error);
				const diff = !failed && known ? editDiff(known.toolName, known.input, known.paths) : undefined;
				const content = diff ?? (resultText ? [{ type: 'content', content: { type: 'text', text: resultText } }] : undefined);
				const update: AcpSessionUpdate & { content?: unknown } = {
					sessionUpdate: 'tool_call_update',
					toolCallId: event.toolCallId,
					title: known?.title,
					kind: known?.kind,
					status: failed ? 'failed' : 'completed',
					rawOutput: resultText,
					locations: known?.paths.map(file => ({ path: file }))
				};
				if (content) {
					// ACP sends tool call content as an array, unlike message chunks (see agentSessions.renderUpdate).
					(update as { content?: unknown }).content = content;
				}
				return [update];
			}
			case 'usage': {
				if (subagent) {
					return [];
				}
				const used = (event.inputTokens ?? 0) + (event.outputTokens ?? 0);
				this.lastUsage = { used, cost: event.totalCost };
				if (!this.contextWindow) {
					return [];
				}
				return [{ sessionUpdate: 'usage_update', used, size: this.contextWindow, cost: event.totalCost !== undefined ? { amount: event.totalCost, currency: 'USD' } : undefined }];
			}
			case 'notice':
				if (!subagent && event.message && (event.reason === 'auto_compaction' || event.reason === 'manual_compaction' || event.noticeType === 'stop')) {
					return [{ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `\n${event.message}\n` } }];
				}
				return [];
			case 'error':
				if (!subagent) {
					this.lastError = event.error instanceof Error ? event.error.message : typeof event.error === 'string' ? event.error : JSON.stringify(event.error);
				}
				return [];
			default:
				return [];
		}
	}
}

/** Cline reports some tool failures as `{ success: false }` outputs instead of errors. */
function isFailedOutput(output: unknown): boolean {
	if (Array.isArray(output)) {
		return output.length > 0 && output.every(isFailedOutput);
	}
	return !!output && typeof output === 'object' && (output as { success?: unknown }).success === false;
}

/** ACP stop reason for a Cline finish reason. */
export function stopReasonOf(finishReason: string | undefined): string {
	switch (finishReason) {
		case 'completed': return 'end_turn';
		case 'aborted': return 'cancelled';
		case 'max_iterations': return 'max_turn_requests';
		case 'mistake_limit': return 'max_turn_requests';
		default: return finishReason ?? 'end_turn';
	}
}
