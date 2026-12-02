/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-remote
 *  Folders and files for the remote panel, limited to the workspace folders: every path is
 *  resolved to its real location (symlinks and junctions included) and must stay inside one
 *  of them.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import MarkdownIt from 'markdown-it';
import * as vscode from 'vscode';

/** Text bigger than this is sent cut, with a note; images and PDFs go as they are up to {@link MAX_RAW_BYTES}. */
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_RAW_BYTES = 40 * 1024 * 1024;
/** Folders that are noise on a phone; still reachable by opening them. */
const COLLAPSED = new Set(['node_modules', '.git', 'out', 'dist', '.build', '__pycache__', '.venv']);

const RAW_TYPES: Record<string, string> = {
	'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
	'.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.bmp': 'image/bmp', '.avif': 'image/avif',
	'.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
};

export interface IEntry {
	readonly name: string;
	readonly path: string;
	readonly dir: boolean;
	readonly size?: number;
	readonly mtime?: number;
	readonly heavy?: boolean;
}

export interface IRoot {
	readonly name: string;
	readonly path: string;
}

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: false });

export function renderMarkdown(text: string): string {
	return markdown.render(text);
}

export function roots(): IRoot[] {
	return (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => ({ name: f.name, path: f.uri.fsPath }));
}

/** Resolves `requested` to its real path, or throws when it is outside the workspace folders. */
export async function resolveInside(requested: string): Promise<string> {
	if (!requested || !path.isAbsolute(requested)) {
		throw new HttpError(400, 'An absolute path is required.');
	}
	let real: string;
	try {
		real = await fs.realpath(path.resolve(requested));
	} catch {
		throw new HttpError(404, 'Not found.');
	}
	for (const root of roots()) {
		const realRoot = await fs.realpath(root.path).catch(() => root.path);
		const relative = path.relative(realRoot, real);
		if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
			return real;
		}
	}
	throw new HttpError(403, 'Outside the workspace folders.');
}

export async function listDirectory(requested: string): Promise<IEntry[]> {
	const dir = await resolveInside(requested);
	const entries = await fs.readdir(dir, { withFileTypes: true });
	const result = await Promise.all(entries.map(async (entry): Promise<IEntry> => {
		const full = path.join(dir, entry.name);
		let isDir = entry.isDirectory();
		let size: number | undefined;
		let mtime: number | undefined;
		try {
			const stat = await fs.stat(full);
			isDir = stat.isDirectory();
			size = isDir ? undefined : stat.size;
			mtime = stat.mtimeMs;
		} catch {
			// broken link: listed, opening it fails
		}
		return { name: entry.name, path: full, dir: isDir, size, mtime, heavy: isDir && COLLAPSED.has(entry.name) ? true : undefined };
	}));
	return result.sort((a, b) => a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) : a.dir ? -1 : 1);
}

export type FileContent =
	| { kind: 'raw'; path: string; contentType: string; size: number }
	| { kind: 'text'; path: string; text: string; truncated: boolean; size: number; language: string; html?: string }
	| { kind: 'binary'; path: string; size: number };

export async function readFile(requested: string): Promise<FileContent> {
	const file = await resolveInside(requested);
	const stat = await fs.stat(file);
	if (stat.isDirectory()) {
		throw new HttpError(400, 'This is a folder.');
	}
	const ext = path.extname(file).toLowerCase();
	const rawType = RAW_TYPES[ext];
	if (rawType) {
		if (stat.size > MAX_RAW_BYTES) {
			return { kind: 'binary', path: file, size: stat.size };
		}
		return { kind: 'raw', path: file, contentType: rawType, size: stat.size };
	}
	const handle = await fs.open(file, 'r');
	try {
		const length = Math.min(stat.size, MAX_TEXT_BYTES);
		const buffer = Buffer.alloc(length);
		await handle.read(buffer, 0, length, 0);
		if (buffer.subarray(0, Math.min(length, 8000)).includes(0)) {
			return { kind: 'binary', path: file, size: stat.size };
		}
		const text = buffer.toString('utf8');
		const language = ext.replace('.', '') || path.basename(file).toLowerCase();
		const html = ext === '.md' || ext === '.markdown' ? renderMarkdown(text) : undefined;
		return { kind: 'text', path: file, text, truncated: stat.size > MAX_TEXT_BYTES, size: stat.size, language, html };
	} finally {
		await handle.close();
	}
}

/** Opens the file in the desktop IDE, without stealing the focus of whatever the user left there. */
export async function openInIde(requested: string): Promise<void> {
	const file = await resolveInside(requested);
	await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file), { preview: true, preserveFocus: true });
}

export class HttpError extends Error {
	constructor(readonly status: number, message: string) {
		super(message);
	}
}
