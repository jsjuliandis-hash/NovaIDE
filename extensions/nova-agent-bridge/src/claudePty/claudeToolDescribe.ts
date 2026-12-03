/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Maps Claude Code built-in and MCP tool names/inputs to Nova activity panel metadata
 *  (kind, short title, locations, and ACP-compatible diff items). No vscode import.
 *-------------------------------------------------------------------------------------------*/

import type { AcpToolContentItem } from '../activityLog';

export type ClaudeToolKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'fetch' | 'think' | 'other';

export interface DescribedClaudeTool {
	readonly kind: ClaudeToolKind;
	readonly title: string;
	readonly locations?: readonly { readonly path: string; readonly line?: number }[];
	readonly diffContent?: readonly AcpToolContentItem[];
}

function asString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Describes a Claude Code tool call for both the activity panel and permission dialogs.
 * Note: MCP tools from `nova-browser` keep `nova-browser` in the title so `AgentSessionProvider.autoApprove`
 * recognizes them automatically.
 */
export function describeClaudeTool(name: string, input?: Record<string, unknown>): DescribedClaudeTool {
	const args = input ?? {};
	const filePath = asString(args.file_path) ?? asString(args.path) ?? asString(args.notebook_path);
	const line = asNumber(args.offset) ?? asNumber(args.line);
	const locations = filePath ? [{ path: filePath, ...(line !== undefined ? { line } : {}) }] : undefined;

	switch (name) {
		case 'Read':
		case 'ReadMcpResourceTool':
		case 'ReadMcpResourceDirTool':
		case 'ListMcpResourcesTool':
			return {
				kind: 'read',
				title: filePath ?? asString(args.uri) ?? name,
				locations,
			};

		case 'Edit':
		case 'MultiEdit':
		case 'Write':
		case 'NotebookEdit':
			return {
				kind: 'edit',
				title: filePath ?? name,
				locations,
				diffContent: buildToolDiffContent(name, args),
			};

		case 'Bash':
		case 'PowerShell': {
			const cmd = asString(args.command) ?? asString(args.description) ?? name;
			return {
				kind: 'execute',
				title: cmd,
			};
		}

		case 'Grep': {
			const pattern = asString(args.pattern);
			const target = asString(args.path);
			const title = pattern && target ? `${pattern} (${target})` : pattern ?? target ?? name;
			return {
				kind: 'search',
				title,
				locations: target ? [{ path: target }] : undefined,
			};
		}

		case 'Glob':
		case 'LS': {
			const pattern = asString(args.pattern);
			const target = asString(args.path);
			const title = pattern && target ? `${pattern} (${target})` : pattern ?? target ?? name;
			return {
				kind: 'search',
				title,
				locations: target ? [{ path: target }] : undefined,
			};
		}

		case 'WebFetch':
			return {
				kind: 'fetch',
				title: asString(args.url) ?? name,
			};

		case 'WebSearch':
			return {
				kind: 'search',
				title: asString(args.query) ?? name,
			};

		case 'Agent':
		case 'Task': {
			const desc = asString(args.description) ?? asString(args.subagent_type);
			return {
				kind: 'think',
				title: desc ? `Agent: ${desc}` : 'Agent',
			};
		}

		case 'TodoWrite':
			return {
				kind: 'think',
				title: 'Updating plan',
			};

		case 'Skill':
			return {
				kind: 'other',
				title: asString(args.skill) ? `/${asString(args.skill)}` : name,
			};

		default: {
			// MCP tools arrive as `mcp__<server>__<tool>` (e.g. `mcp__nova-browser__ide_open_file`).
			if (name.startsWith('mcp__')) {
				const parts = name.slice(5).split('__');
				const server = parts[0] || 'mcp';
				const tool = parts.slice(1).join('__') || name;
				const hint = filePath ?? asString(args.url) ?? asString(args.command);
				const title = hint ? `${server}:${tool} (${hint})` : `${server}:${tool}`;
				return {
					kind: inferMcpToolKind(tool),
					title,
					locations,
				};
			}
			return {
				kind: 'other',
				title: filePath ?? asString(args.command) ?? name,
				locations,
			};
		}
	}
}

function inferMcpToolKind(tool: string): ClaudeToolKind {
	if (/^(read|get|list|snapshot|screenshot|console|network|inspect|ide_manual)/i.test(tool)) {
		return 'read';
	}
	if (/^(edit|write|update|set|type|fill|click|ide_show_diff)/i.test(tool)) {
		return 'edit';
	}
	if (/^(search|find|grep|query)/i.test(tool)) {
		return 'search';
	}
	if (/^(run|exec|eval|terminal|start|stop|navigate)/i.test(tool)) {
		return 'execute';
	}
	return 'other';
}

/**
 * Builds ACP-compatible `diff` content items from `Edit`, `MultiEdit`, `Write`, or `NotebookEdit` inputs
 * so `activityLog.ts`'s `diffText()` renders expandable line diffs in Nova's activity panel.
 */
export function buildToolDiffContent(name: string, input: Record<string, unknown>): AcpToolContentItem[] | undefined {
	const filePath = asString(input.file_path) ?? asString(input.path) ?? asString(input.notebook_path);
	if (name === 'Edit') {
		const oldText = typeof input.old_string === 'string' ? input.old_string : null;
		const newText = typeof input.new_string === 'string' ? input.new_string : undefined;
		if (newText !== undefined) {
			return [{ type: 'diff', path: filePath, oldText, newText }];
		}
	} else if (name === 'MultiEdit' && Array.isArray(input.edits)) {
		const items: AcpToolContentItem[] = [];
		for (const rawEdit of input.edits) {
			if (!rawEdit || typeof rawEdit !== 'object') {
				continue;
			}
			const edit = rawEdit as Record<string, unknown>;
			const oldText = typeof edit.old_string === 'string' ? edit.old_string : null;
			const newText = typeof edit.new_string === 'string' ? edit.new_string : undefined;
			if (newText !== undefined) {
				items.push({ type: 'diff', path: filePath, oldText, newText });
			}
		}
		return items.length ? items : undefined;
	} else if (name === 'Write') {
		const content = typeof input.content === 'string' ? input.content : undefined;
		if (content !== undefined) {
			return [{ type: 'diff', path: filePath, oldText: null, newText: content }];
		}
	} else if (name === 'NotebookEdit') {
		const newSource = typeof input.new_source === 'string' ? input.new_source : undefined;
		if (newSource !== undefined) {
			return [{ type: 'diff', path: filePath, oldText: null, newText: newSource }];
		}
	}
	return undefined;
}

/** Extracts displayable plain text from a JSONL `tool_result` block and optional `toolUseResult` metadata. */
export function extractToolResultText(content: unknown, toolUseResult?: unknown): string | undefined {
	if (typeof content === 'string') {
		return content;
	}
	if (Array.isArray(content)) {
		const parts: string[] = [];
		for (const item of content) {
			if (typeof item === 'string') {
				parts.push(item);
			} else if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
				parts.push((item as { text: string }).text);
			}
		}
		if (parts.length) {
			return parts.join('\n');
		}
	}
	if (toolUseResult && typeof toolUseResult === 'object') {
		const record = toolUseResult as Record<string, unknown>;
		const stdout = typeof record.stdout === 'string' ? record.stdout : '';
		const stderr = typeof record.stderr === 'string' ? record.stderr : '';
		const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
		if (combined) {
			return combined;
		}
	}
	return undefined;
}

/** Infers the context window size (in tokens) for a Claude model id. */
export function contextWindowForClaudeModel(modelId: string | undefined): number {
	if (!modelId) {
		return 200_000;
	}
	if (/\[1m\]|\b1m\b|1000k/i.test(modelId)) {
		return 1_000_000;
	}
	// Claude 5.x (Sonnet, Opus, Haiku) is shown as a 400k window in the chat donut.
	if (/claude-(?:sonnet|opus|haiku)-5(?:\b|[-.])/i.test(modelId)) {
		return 400_000;
	}
	return 200_000;
}
