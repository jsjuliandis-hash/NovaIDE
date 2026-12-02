/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Long-term memory of the Nova Agent, kept between sessions: two small Markdown files, one
 *  with what the agent learned (MEMORY.md) and one about the user (USER.md). A snapshot of both
 *  goes into the system prompt when a session starts (so it is cached and never changes in the
 *  middle of a conversation); the `memory` tool adds, replaces or removes entries.
 *
 *  Design ported to TypeScript from the memory tool of Hermes Agent (Nous Research), MIT License:
 *  Copyright (c) 2025 Nous Research. Permission is hereby granted, free of charge, to any person
 *  obtaining a copy of this software and associated documentation files, to deal in the Software
 *  without restriction, subject to the following condition: the above copyright notice and this
 *  permission notice shall be included in all copies or substantial portions of the Software.
 *  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
 *
 *  No vscode import, so the unit tests can run it under plain Node.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';

export type MemoryTarget = 'memory' | 'user';

/** Most characters each file keeps: memory must stay small, because it is read on every model call. */
export const MEMORY_LIMITS: Readonly<Record<MemoryTarget, number>> = { memory: 2200, user: 1400 };

/** Entries are separated by this line, so an entry may span several lines. */
const ENTRY_SEPARATOR = '\n§\n';

const FILE_NAMES: Readonly<Record<MemoryTarget, string>> = { memory: 'MEMORY.md', user: 'USER.md' };

export interface MemoryToolInput {
	readonly action: 'add' | 'replace' | 'remove' | 'read';
	readonly target?: MemoryTarget;
	readonly content?: string;
	/** For replace and remove: a piece of text that appears in exactly one entry. */
	readonly old_text?: string;
}

/** The two memory files of the Nova Agent, in one folder of Nova's storage. */
export class NovaMemory {

	constructor(private readonly folder: string) { }

	file(target: MemoryTarget): string {
		return path.join(this.folder, FILE_NAMES[target]);
	}

	entries(target: MemoryTarget): string[] {
		let text: string;
		try {
			text = fs.readFileSync(this.file(target), 'utf8');
		} catch {
			return [];
		}
		return text.replace(/\r\n/g, '\n').split(ENTRY_SEPARATOR).map(entry => entry.trim()).filter(Boolean);
	}

	/** The block that goes into the system prompt when a session starts; empty when there is nothing to remember. */
	snapshot(): string {
		const parts: string[] = [];
		const memory = this.entries('memory');
		const user = this.entries('user');
		if (memory.length) {
			parts.push(`<memory>\n${memory.map(entry => `- ${entry.replace(/\n/g, '\n  ')}`).join('\n')}\n</memory>`);
		}
		if (user.length) {
			parts.push(`<user-profile>\n${user.map(entry => `- ${entry.replace(/\n/g, '\n  ')}`).join('\n')}\n</user-profile>`);
		}
		return parts.join('\n');
	}

	/** Runs one `memory` tool call; the answer tells the model what happened and how much room is left. */
	apply(input: MemoryToolInput): string {
		const target: MemoryTarget = input.target === 'user' ? 'user' : 'memory';
		const entries = this.entries(target);
		const content = input.content?.trim() ?? '';
		switch (input.action) {
			case 'read':
				return entries.length ? entries.map((entry, index) => `${index + 1}. ${entry}`).join('\n') + this.usage(target, entries) : `${FILE_NAMES[target]} is empty.`;
			case 'add': {
				if (!content) {
					return 'Error: content is required to add an entry.';
				}
				if (entries.some(entry => entry === content)) {
					return `Already remembered.${this.usage(target, entries)}`;
				}
				return this.save(target, [...entries, content], 'Added.');
			}
			case 'replace': {
				const index = this.find(entries, input.old_text);
				if (typeof index === 'string') {
					return index;
				}
				if (!content) {
					return 'Error: content is required to replace an entry.';
				}
				const next = [...entries];
				next[index] = content;
				return this.save(target, next, 'Replaced.');
			}
			case 'remove': {
				const index = this.find(entries, input.old_text);
				if (typeof index === 'string') {
					return index;
				}
				return this.save(target, entries.filter((_, i) => i !== index), 'Removed.');
			}
			default:
				return 'Error: action must be add, replace, remove or read.';
		}
	}

	private find(entries: readonly string[], oldText: string | undefined): number | string {
		const needle = oldText?.trim();
		if (!needle) {
			return 'Error: old_text is required (a piece of text from the entry to change).';
		}
		const matches = entries.map((entry, index) => entry.includes(needle) ? index : -1).filter(index => index >= 0);
		if (!matches.length) {
			return 'Error: no entry contains old_text. Use action "read" to see the entries.';
		}
		if (matches.length > 1) {
			return 'Error: old_text appears in more than one entry; use a longer piece of text.';
		}
		return matches[0];
	}

	private save(target: MemoryTarget, entries: readonly string[], done: string): string {
		const text = entries.join(ENTRY_SEPARATOR);
		const limit = MEMORY_LIMITS[target];
		if (text.length > limit) {
			return `Error: ${FILE_NAMES[target]} would have ${text.length} of at most ${limit} characters. Shorten or remove entries first (replace/remove), then try again.`;
		}
		fs.mkdirSync(this.folder, { recursive: true });
		const file = this.file(target);
		const temp = `${file}.${process.pid}.tmp`;
		fs.writeFileSync(temp, text ? text + '\n' : '', 'utf8');
		fs.renameSync(temp, file);
		return `${done} It takes effect in the next session.${this.usage(target, entries)}`;
	}

	private usage(target: MemoryTarget, entries: readonly string[]): string {
		return ` (${FILE_NAMES[target]}: ${entries.join(ENTRY_SEPARATOR).length} of ${MEMORY_LIMITS[target]} characters)`;
	}
}

/** Definition of the `memory` tool for `createTool`. */
export function memoryToolDefinition(memory: NovaMemory): { name: string; description: string; inputSchema: object; execute(input: MemoryToolInput): Promise<string> } {
	return {
		name: 'memory',
		description: [
			'Long-term memory that persists between sessions (it is shown at the start of every new session).',
			'target "memory": durable facts you learned (project conventions, environment details, decisions, lessons).',
			'target "user": who the user is and how they like to work (preferences, language, corrections).',
			'Save only what will matter in future sessions; never secrets, keys or passwords, never the task at hand.',
			'Keep entries short. Memory is small: when it is full, replace or remove old entries.'
		].join(' '),
		inputSchema: {
			type: 'object',
			properties: {
				action: { type: 'string', enum: ['add', 'replace', 'remove', 'read'] },
				target: { type: 'string', enum: ['memory', 'user'], description: 'Default: memory' },
				content: { type: 'string', description: 'The entry to add, or the new text for replace' },
				old_text: { type: 'string', description: 'For replace/remove: text that appears in exactly one entry' }
			},
			required: ['action']
		},
		execute: async input => memory.apply(input)
	};
}
