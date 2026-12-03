/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  Attachments inside the chat input text. A file, folder, symbol, code selection or browser
 *  element added to the chat goes into the text at the cursor ("ajuste o hello.js e use as
 *  imagens de Prints"), as a reference to the attachment, instead of a pill above the text.
 *  The input shows the short name; the agent receives `#file:hello.js`, `#folder:Prints`, ...
 *  so it can tie each sentence to its attachment. Images keep their thumbnail above the text.
 *
 *  No imports: the Nova test bank (build/nova/tests) loads this file directly.
 *-------------------------------------------------------------------------------------------*/

/** The setting that turns inline attachments on (default) or back to the upstream pills. */
export const NovaInlineAttachmentsSettingId = 'nova.chat.inlineAttachments';

/** The kinds of attachment that go into the text; everything else (images included) stays a pill. */
const inlineKinds = new Set(['file', 'directory', 'symbol', 'element']);

/** The fields of a chat attachment that decide how it is shown inline. */
export interface INovaInlineEntry {
	readonly kind: string;
	readonly name: string;
	readonly value?: unknown;
	readonly range?: unknown;
}

interface INovaLineRange {
	readonly startLineNumber: number;
	readonly endLineNumber: number;
}

/** True for a URI-like value (`URI` or its serialized form). */
function isUriLike(value: unknown): value is { readonly path: string } {
	return typeof value === 'object' && value !== null && typeof (value as { path?: unknown }).path === 'string' && typeof (value as { scheme?: unknown }).scheme === 'string';
}

/** The line range of a `Location` value (`{ uri, range }`), if the value is one. */
function locationRange(value: unknown): INovaLineRange | undefined {
	if (typeof value !== 'object' || value === null || (value as { uri?: unknown }).uri === undefined) {
		return undefined;
	}
	const range = (value as { range?: Partial<INovaLineRange> }).range;
	return typeof range?.startLineNumber === 'number' && typeof range.endLineNumber === 'number'
		? { startLineNumber: range.startLineNumber, endLineNumber: range.endLineNumber }
		: undefined;
}

/** True for a file name that the chat attaches as an image (kept as a thumbnail above the text). */
function isImageName(name: string): boolean {
	return /\.(png|jpe?g|gif|bmp|webp|svg|ico|avif)$/i.test(name);
}

/**
 * Whether an attachment goes into the text: files, folders, symbols, code selections and
 * browser elements, never images and never an entry the user already typed (`#file:` has a range).
 */
export function novaIsInlineCandidate(entry: INovaInlineEntry): boolean {
	if (!inlineKinds.has(entry.kind) || entry.range !== undefined || !entry.name || /[\r\n]/.test(entry.name)) {
		return false;
	}
	if (entry.kind === 'file' || entry.kind === 'directory') {
		if (!isUriLike(entry.value) && !locationRange(entry.value)) {
			return false;
		}
		if (entry.kind === 'file' && isImageName(entry.name)) {
			return false;
		}
	}
	if (entry.kind === 'element') {
		return typeof entry.value === 'string';
	}
	return true;
}

/** The text shown in the input and the text the agent receives in its place. */
export interface INovaInlineLabel {
	readonly text: string;
	readonly promptText: string;
}

/** `hello.js` (and `hello.js:10-20` for a selection) in the input; `#file:hello.js` for the agent. */
export function novaInlineLabel(entry: INovaInlineEntry): INovaInlineLabel {
	const name = entry.name.trim();
	switch (entry.kind) {
		case 'directory':
			return { text: name, promptText: `#folder:${name}` };
		case 'symbol':
			return { text: name, promptText: `#sym:${name}` };
		case 'element':
			return { text: name, promptText: `#element:${name}` };
		default: {
			const lines = locationRange(entry.value);
			const text = lines
				? lines.startLineNumber === lines.endLineNumber ? `${name}:${lines.startLineNumber}` : `${name}:${lines.startLineNumber}-${lines.endLineNumber}`
				: name;
			return { text, promptText: `#file:${text}` };
		}
	}
}

/** What to insert at the cursor and where the reference starts inside it. */
export interface INovaInlineInsertion {
	/** The text to insert (the reference with the spaces it needs around it). */
	readonly text: string;
	/** Offset of the reference inside {@link text}. */
	readonly referenceOffset: number;
}

/**
 * The chat only reads a reference that starts a line or follows a space, and the user keeps
 * typing after it: a space goes before the reference when the cursor touches a word, and one
 * goes after it unless a space is already there.
 *
 * @param lineText the text of the cursor's line
 * @param column the cursor column, counted from 1
 */
export function novaInlineInsertion(lineText: string, column: number, label: string): INovaInlineInsertion {
	const before = lineText.charAt(column - 2);
	const after = lineText.charAt(column - 1);
	const prefix = column > 1 && !/\s/.test(before) ? ' ' : '';
	const suffix = after && /\s/.test(after) ? '' : ' ';
	return { text: `${prefix}${label}${suffix}`, referenceOffset: prefix.length };
}

/**
 * Whether the pill of an attachment is hidden because the attachment is shown in the text:
 * referenced inline by Nova, or typed by the user (`#file:`, which gives it a range).
 */
export function novaHidesPill(entry: INovaInlineEntry & { readonly id: string }, inlineIds: ReadonlySet<string>): boolean {
	if (!inlineKinds.has(entry.kind) || (entry.kind === 'file' && isImageName(entry.name))) {
		return false;
	}
	return inlineIds.has(entry.id) || entry.range !== undefined;
}
