/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Incremental JSONL reader (incomplete-line safe) and translator from Claude Code session
 *  transcript entries to ACP session updates + per-turn token usage. No vscode import, so
 *  unit tests run under plain Node.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import type { AcpPromptMeta, AcpSessionUpdate, AcpUsage } from '../acp';
import type { AcpToolContentItem } from '../activityLog';
import type { ClaudeJsonlEntry, ClaudeJsonlUsage } from './claudePtyTypes';
import { contextWindowForClaudeModel, describeClaudeTool, extractToolResultText } from './claudeToolDescribe';

/**
 * Splits streamed UTF-8 chunks into complete lines without losing a partial line at EOF.
 * Only advances past `\n`; any trailing incomplete line stays buffered until completed.
 */
/**
 * The filler answer Claude Code writes on `--resume` when the session ended on a message that got no reply (an
 * interrupted turn): `model: "<synthetic>"`, text "No response requested.". It is not an answer to the new prompt.
 * Other synthetic entries (API errors) are real answers and are not matched.
 */
export function isResumeFiller(model: string | undefined, text: string): boolean {
	return model === '<synthetic>' && text.trim() === 'No response requested.';
}

export class JsonlLineBuffer {
	private remainder = '';

	push(chunk: string): string[] {
		if (!chunk) {
			return [];
		}
		this.remainder += chunk;
		const lines: string[] = [];
		let start = 0;
		for (let nl = this.remainder.indexOf('\n', start); nl >= 0; nl = this.remainder.indexOf('\n', start)) {
			const line = this.remainder.slice(start, nl).replace(/\r$/, '');
			if (line.trim()) {
				lines.push(line);
			}
			start = nl + 1;
		}
		this.remainder = this.remainder.slice(start);
		return lines;
	}

	/** Returns any buffered partial line only if it is valid JSON (useful on forced flush at session end). */
	flushIfCompleteJson(): string[] {
		const candidate = this.remainder.trim();
		if (!candidate) {
			return [];
		}
		try {
			JSON.parse(candidate);
			this.remainder = '';
			return [candidate];
		} catch {
			return [];
		}
	}

	get bufferedLength(): number {
		return this.remainder.length;
	}

	reset(): void {
		this.remainder = '';
	}
}

interface TrackedToolCall {
	readonly toolCallId: string;
	readonly name: string;
	readonly title: string;
	readonly kind: string;
	readonly locations?: readonly { readonly path: string; readonly line?: number }[];
	readonly diffContent?: readonly AcpToolContentItem[];
	completed: boolean;
}

interface MessageUsageSnapshot {
	readonly model?: string;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cachedReadTokens: number;
	readonly cachedWriteTokens: number;
	readonly thoughtTokens: number;
	readonly totalTokens: number;
}

export interface TurnSummary {
	readonly usage?: AcpUsage;
	readonly meta?: AcpPromptMeta;
	readonly stopReason?: string;
	readonly sawCompactBoundary: boolean;
}

/**
 * Translates Claude Code transcript JSONL entries into `AcpSessionUpdate`s.
 *
 * Key invariants from Claude Code 2.1.x transcripts:
 * - Multiple `type: "assistant"` lines share the same `message.id` (one per content block, e.g.
 *   `apiBlockIndex: 0` thinking, `apiBlockIndex: 1` tool_use/text). Each repeats `message.usage`.
 * - We deduplicate entries by `uuid` and content blocks by `(message.id, blockKey)` so streaming
 *   or re-read lines never duplicate text, thinking, tool calls, or token counts.
 * - Sidechain entries (`isSidechain: true`) belong to subagents and are ignored in the main stream.
 */
export class ClaudeJsonlTranslator {
	private readonly seenEntryUuids = new Set<string>();
	private readonly seenBlockKeys = new Set<string>();
	private readonly toolCalls = new Map<string, TrackedToolCall>();
	private readonly turnMessageUsage = new Map<string, MessageUsageSnapshot>();
	private lastReportedContext: { used: number; size: number } | undefined;
	private lastStopReason: string | undefined;
	private sawCompactBoundary = false;
	private fallbackModel: string | undefined;

	constructor(initialModel?: string) {
		this.fallbackModel = initialModel;
	}

	setModelHint(model: string | undefined): void {
		if (model) {
			this.fallbackModel = model;
		}
	}

	/** Starts accumulating usage/stopReason for a new prompt turn. */
	beginTurn(): void {
		this.turnMessageUsage.clear();
		this.lastStopReason = undefined;
		this.sawCompactBoundary = false;
	}

	/** True once the current turn has observed a non-tool_use assistant stop_reason in the transcript. */
	hasFinalStopReason(): boolean {
		return !!this.lastStopReason && this.lastStopReason !== 'tool_use';
	}

	/**
	 * Marks historical lines as already observed without emitting updates (used when attaching to
	 * a resumed session's existing transcript file before sending the next prompt).
	 */
	ingestHistoryLine(line: string): void {
		const entry = parseJsonlLine(line);
		if (!entry) {
			return;
		}
		if (entry.uuid) {
			this.seenEntryUuids.add(entry.uuid);
		}
		if (entry.type === 'assistant' && entry.message?.id) {
			const blocks = Array.isArray(entry.message.content) ? entry.message.content : [];
			const apiBlockIndex = typeof entry.apiBlockIndex === 'number' ? entry.apiBlockIndex : 0;
			for (let i = 0; i < blocks.length; i++) {
				const block = blocks[i];
				this.seenBlockKeys.add(blockKey(entry.message.id, apiBlockIndex, i, block));
				if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
					const desc = describeClaudeTool(block.name, block.input as Record<string, unknown> | undefined);
					this.toolCalls.set(block.id, {
						toolCallId: block.id,
						name: block.name,
						title: desc.title,
						kind: desc.kind,
						locations: desc.locations,
						diffContent: desc.diffContent,
						completed: true,
					});
				}
			}
			if (entry.message.model) {
				this.fallbackModel = entry.message.model;
			}
		} else if (entry.type === 'user' && Array.isArray(entry.message?.content)) {
			for (const block of entry.message!.content) {
				if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
					this.seenBlockKeys.add(`tool_result:${block.tool_use_id}`);
				}
			}
		}
	}

	/** Parses and translates one complete JSONL line into zero or more ACP session updates. */
	processLine(line: string): AcpSessionUpdate[] {
		const entry = parseJsonlLine(line);
		if (!entry) {
			return [];
		}
		return this.processEntry(entry);
	}

	/** Translates a parsed JSONL entry into zero or more ACP session updates. */
	processEntry(entry: ClaudeJsonlEntry): AcpSessionUpdate[] {
		if (entry.isSidechain) {
			return [];
		}
		if (entry.uuid) {
			if (this.seenEntryUuids.has(entry.uuid)) {
				return [];
			}
			this.seenEntryUuids.add(entry.uuid);
		}

		if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
			this.sawCompactBoundary = true;
			return [];
		}

		if (entry.type === 'assistant' && entry.message) {
			if (isResumeFiller(entry.message.model, assistantText(entry.message.content))) {
				return [];
			}
			return this.processAssistantEntry(entry);
		}

		if (entry.type === 'user' && entry.message && Array.isArray(entry.message.content)) {
			return this.processUserToolResults(entry);
		}

		return [];
	}

	/** Returns the deduplicated usage sum and stopReason collected since `beginTurn()`. */
	endTurn(): TurnSummary {
		if (this.turnMessageUsage.size === 0) {
			return { stopReason: this.lastStopReason, sawCompactBoundary: this.sawCompactBoundary };
		}
		let inputTokens = 0;
		let outputTokens = 0;
		let cachedReadTokens = 0;
		let cachedWriteTokens = 0;
		let thoughtTokens = 0;
		let totalTokens = 0;
		const perModel = new Map<string, number>();

		for (const snap of this.turnMessageUsage.values()) {
			inputTokens += snap.inputTokens;
			outputTokens += snap.outputTokens;
			cachedReadTokens += snap.cachedReadTokens;
			cachedWriteTokens += snap.cachedWriteTokens;
			thoughtTokens += snap.thoughtTokens;
			totalTokens += snap.totalTokens;
			if (snap.model) {
				perModel.set(snap.model, (perModel.get(snap.model) ?? 0) + snap.totalTokens);
			}
		}

		const usage: AcpUsage = {
			inputTokens,
			outputTokens,
			...(cachedReadTokens > 0 ? { cachedReadTokens } : {}),
			...(cachedWriteTokens > 0 ? { cachedWriteTokens } : {}),
			...(thoughtTokens > 0 ? { thoughtTokens } : {}),
			totalTokens,
		};

		const meta: AcpPromptMeta | undefined = perModel.size > 0
			? {
				quota: {
					model_usage: [...perModel.entries()].map(([model, tokens]) => ({
						model,
						token_count: { totalTokens: tokens },
					})),
				},
			}
			: undefined;

		return {
			usage,
			meta,
			stopReason: this.lastStopReason,
			sawCompactBoundary: this.sawCompactBoundary,
		};
	}

	private processAssistantEntry(entry: ClaudeJsonlEntry): AcpSessionUpdate[] {
		const msg = entry.message!;
		const updates: AcpSessionUpdate[] = [];
		const messageId = msg.id ?? entry.uuid ?? `msg-${this.seenBlockKeys.size}`;
		const model = msg.model ?? this.fallbackModel;
		if (msg.model) {
			this.fallbackModel = msg.model;
		}
		if (typeof msg.stop_reason === 'string' && msg.stop_reason) {
			this.lastStopReason = mapClaudeStopReason(msg.stop_reason);
		}

		const blocks = Array.isArray(msg.content) ? msg.content : [];
		const apiBlockIndex = typeof entry.apiBlockIndex === 'number' ? entry.apiBlockIndex : 0;

		for (let i = 0; i < blocks.length; i++) {
			const block = blocks[i];
			const key = blockKey(messageId, apiBlockIndex, i, block);
			if (this.seenBlockKeys.has(key)) {
				continue;
			}
			this.seenBlockKeys.add(key);

			if (block.type === 'thinking') {
				const thinking = typeof block.thinking === 'string' ? block.thinking : '';
				if (thinking.trim()) {
					updates.push({
						sessionUpdate: 'agent_thought_chunk',
						content: { type: 'text', text: thinking },
					});
				}
			} else if (block.type === 'text') {
				const text = typeof block.text === 'string' ? block.text : '';
				if (text) {
					updates.push({
						sessionUpdate: 'agent_message_chunk',
						messageId,
						content: { type: 'text', text },
					});
				}
			} else if (block.type === 'tool_use') {
				const toolCallId = typeof block.id === 'string' && block.id ? block.id : `tool-${messageId}-${i}`;
				const name = typeof block.name === 'string' && block.name ? block.name : 'Tool';
				const input = (block.input && typeof block.input === 'object') ? block.input as Record<string, unknown> : undefined;

				if (name === 'TodoWrite' && Array.isArray(input?.todos)) {
					const entries = (input!.todos as unknown[])
						.filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
						.map(t => ({
							content: typeof t.content === 'string' ? t.content : String(t.subject ?? ''),
							status: typeof t.status === 'string' ? t.status : 'pending',
						}))
						.filter(e => e.content);
					if (entries.length) {
						updates.push({ sessionUpdate: 'plan', entries });
					}
				}

				const desc = describeClaudeTool(name, input);
				this.toolCalls.set(toolCallId, {
					toolCallId,
					name,
					title: desc.title,
					kind: desc.kind,
					locations: desc.locations,
					diffContent: desc.diffContent,
					completed: false,
				});
				updates.push({
					sessionUpdate: 'tool_call',
					toolCallId,
					title: desc.title,
					kind: desc.kind,
					status: 'in_progress',
					...(desc.locations ? { locations: desc.locations } : {}),
					...(desc.diffContent ? { content: desc.diffContent as unknown as AcpSessionUpdate['content'] } : {}),
				});
			}
		}

		if (msg.usage) {
			const usageUpdate = this.recordUsage(messageId, model, msg.usage);
			if (usageUpdate) {
				updates.push(usageUpdate);
			}
		}

		return updates;
	}

	private processUserToolResults(entry: ClaudeJsonlEntry): AcpSessionUpdate[] {
		const updates: AcpSessionUpdate[] = [];
		const blocks = Array.isArray(entry.message?.content) ? entry.message!.content : [];
		for (const block of blocks) {
			if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string' || !block.tool_use_id) {
				continue;
			}
			const key = `tool_result:${block.tool_use_id}`;
			if (this.seenBlockKeys.has(key)) {
				continue;
			}
			this.seenBlockKeys.add(key);

			const tracked = this.toolCalls.get(block.tool_use_id);
			if (tracked) {
				tracked.completed = true;
			}
			const isError = block.is_error === true;
			const outputText = extractToolResultText(block.content, entry.toolUseResult);
			const contentItems: AcpToolContentItem[] = [];
			if (tracked?.diffContent?.length) {
				contentItems.push(...tracked.diffContent);
			}
			if (outputText && (!tracked || tracked.kind !== 'edit' || isError)) {
				contentItems.push({ type: 'content', content: { type: 'text', text: outputText } });
			}

			updates.push({
				sessionUpdate: 'tool_call_update',
				toolCallId: block.tool_use_id,
				...(tracked ? { title: tracked.title, kind: tracked.kind, ...(tracked.locations ? { locations: tracked.locations } : {}) } : {}),
				status: isError ? 'failed' : 'completed',
				...(outputText !== undefined ? { rawOutput: outputText } : {}),
				...(contentItems.length ? { content: contentItems as unknown as AcpSessionUpdate['content'] } : {}),
			});
		}
		return updates;
	}

	private recordUsage(messageId: string, model: string | undefined, raw: ClaudeJsonlUsage): AcpSessionUpdate | undefined {
		const input = nonNeg(raw.input_tokens);
		const cacheWrite = nonNeg(raw.cache_creation_input_tokens);
		const cacheRead = nonNeg(raw.cache_read_input_tokens);
		const output = nonNeg(raw.output_tokens);
		const thought = nonNeg(raw.output_tokens_details?.thinking_tokens);
		const contextUsed = input + cacheWrite + cacheRead + output;
		if (contextUsed <= 0) {
			return undefined;
		}

		const prev = this.turnMessageUsage.get(messageId);
		// Keep the snapshot with the largest total (later blocks of the same API message carry final output_tokens).
		if (!prev || contextUsed >= prev.totalTokens) {
			this.turnMessageUsage.set(messageId, {
				model,
				inputTokens: input + cacheWrite + cacheRead,
				outputTokens: output,
				cachedReadTokens: cacheRead,
				cachedWriteTokens: cacheWrite,
				thoughtTokens: thought,
				totalTokens: contextUsed,
			});
		}

		const size = contextWindowForClaudeModel(model);
		if (this.lastReportedContext && this.lastReportedContext.used === contextUsed && this.lastReportedContext.size === size) {
			return undefined;
		}
		this.lastReportedContext = { used: contextUsed, size };
		return {
			sessionUpdate: 'usage_update',
			used: contextUsed,
			size,
		};
	}
}

function blockKey(messageId: string, apiBlockIndex: number, localIndex: number, block: { readonly type: string; readonly id?: unknown }): string {
	if (block.type === 'tool_use' && typeof block.id === 'string' && block.id) {
		return `tool_use:${block.id}`;
	}
	return `${messageId}:${apiBlockIndex}:${localIndex}:${block.type}`;
}

function nonNeg(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function mapClaudeStopReason(reason: string): string {
	switch (reason) {
		case 'end_turn':
		case 'stop_sequence':
			return 'end_turn';
		case 'max_tokens':
			return 'max_tokens';
		case 'refusal':
			return 'refusal';
		default:
			return reason;
	}
}

function parseJsonlLine(line: string): ClaudeJsonlEntry | undefined {
	const trimmed = line.trim();
	if (!trimmed) {
		return undefined;
	}
	try {
		const parsed = JSON.parse(trimmed);
		return parsed && typeof parsed === 'object' ? parsed as ClaudeJsonlEntry : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Watches a single JSONL file incrementally without external dependencies (`fs.watch` + short fallback poll).
 * Never advances past an incomplete line at EOF (delegated to `JsonlLineBuffer`).
 */
export class JsonlFileTailer {
	private offset = 0;
	private readonly lineBuffer = new JsonlLineBuffer();
	private watcher: fs.FSWatcher | undefined;
	private pollTimer: ReturnType<typeof setInterval> | undefined;
	private disposed = false;
	private reading = false;

	constructor(
		private readonly filePath: string,
		private readonly onLine: (line: string) => void,
		private readonly pollIntervalMs = 200,
	) { }

	/**
	 * Initializes the tailer. If `skipExisting` is true, existing complete lines are passed to
	 * `onExistingLine` (if provided) and the offset is positioned right after them.
	 */
	start(options?: { readonly skipExisting?: boolean; readonly onExistingLine?: (line: string) => void }): void {
		if (this.disposed) {
			return;
		}
		if (options?.skipExisting) {
			this.readAvailable(line => options.onExistingLine?.(line));
		} else {
			this.readAvailable(this.onLine);
		}
		this.tryWatch();
		this.pollTimer = setInterval(() => {
			if (!this.watcher) {
				this.tryWatch();
			}
			this.readAvailable(this.onLine);
		}, this.pollIntervalMs);
	}

	/** Synchronously drains any bytes appended to disk up to now. */
	flush(): void {
		if (this.disposed) {
			return;
		}
		this.readAvailable(this.onLine);
		for (const line of this.lineBuffer.flushIfCompleteJson()) {
			this.onLine(line);
		}
	}

	dispose(): void {
		this.disposed = true;
		if (this.pollTimer) {
			clearInterval(this.pollTimer);
			this.pollTimer = undefined;
		}
		if (this.watcher) {
			try {
				this.watcher.close();
			} catch {
				// ignore watcher close errors
			}
			this.watcher = undefined;
		}
	}

	private tryWatch(): void {
		if (this.disposed || this.watcher) {
			return;
		}
		try {
			if (!fs.existsSync(this.filePath)) {
				return;
			}
			this.watcher = fs.watch(this.filePath, () => {
				this.readAvailable(this.onLine);
			});
			this.watcher.on('error', () => {
				try {
					this.watcher?.close();
				} catch {
					// ignore
				}
				this.watcher = undefined;
			});
		} catch {
			// File may not exist yet; poll timer will retry.
		}
	}

	private readAvailable(emit: (line: string) => void): void {
		if (this.disposed || this.reading) {
			return;
		}
		this.reading = true;
		try {
			let stat: fs.Stats;
			try {
				stat = fs.statSync(this.filePath);
			} catch {
				return;
			}
			if (stat.size < this.offset) {
				// File was truncated/rotated.
				this.offset = 0;
				this.lineBuffer.reset();
			}
			if (stat.size === this.offset) {
				return;
			}
			const toRead = stat.size - this.offset;
			const buf = Buffer.allocUnsafe(toRead);
			const fd = fs.openSync(this.filePath, 'r');
			let bytesRead = 0;
			try {
				bytesRead = fs.readSync(fd, buf, 0, toRead, this.offset);
			} finally {
				fs.closeSync(fd);
			}
			if (bytesRead <= 0) {
				return;
			}
			this.offset += bytesRead;
			const chunk = buf.subarray(0, bytesRead).toString('utf8');
			for (const line of this.lineBuffer.push(chunk)) {
				emit(line);
			}
		} catch {
			// Transient file lock or missing file; next tick will retry.
		} finally {
			this.reading = false;
		}
	}
}

/** The text blocks of an assistant message, joined. */
function assistantText(content: NonNullable<ClaudeJsonlEntry['message']>['content']): string {
	if (typeof content === 'string') {
		return content;
	}
	return (content ?? []).map(block => block.type === 'text' && 'text' in block && typeof block.text === 'string' ? block.text : '').join('');
}
