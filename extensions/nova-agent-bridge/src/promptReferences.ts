/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Chat attachments that are text (a browser element, console logs, pasted text, a code selection's
 *  lines) as ACP prompt blocks. Until 2026-12-03 the bridge only sent images and `file://` links:
 *  an element added with "Add Element to Chat" reached Claude Code, Codex, Gemini, OpenCode and
 *  Grok as a screenshot or as nothing. No vscode import, so the unit tests run under plain Node.
 *-------------------------------------------------------------------------------------------*/

/**
 * The list of open browser pages that the chat adds to every request while a page is open ("Browser
 * Pages"). It points the model at the chat's built-in browser tools (`open_browser_page`), which an
 * external agent does not have: it drives the browser through the Nova MCP tools instead.
 */
const browserPagesContext = /^(?:No browser pages are currently shared with you\.|The following browser pages are currently shared with you)/;

/**
 * Whether a text reference is something the user attached. The chat also adds text of its own to every
 * request: the customizations index (about 33 KB, id `vscode.customizations.index`, name `prompt:...`),
 * which an external agent replaces with its own instructions, and the list of open browser pages
 * (see {@link browserPagesContext}). That text is never sent.
 */
export function isUserTextReference(id: string, name: string | undefined, value = ''): boolean {
	return !id.startsWith('vscode.') && !(name ?? '').startsWith('prompt:') && !browserPagesContext.test(value);
}

/** A text attachment longer than this is cut, with a note saying so. */
export const TEXT_REFERENCE_LIMIT = 20_000;

function attributeValue(value: string): string {
	return value.replace(/[\r\n]+/g, ' ').replace(/"/g, '&quot;');
}

/**
 * One text attachment, named the way the message names it (`#element:button#buy` in the text,
 * `name="button#buy"` here), so the agent ties the sentence to the attachment.
 */
export function textReferenceBlock(name: string, value: string, description?: string): string {
	const cut = value.length > TEXT_REFERENCE_LIMIT;
	const body = cut ? `${value.slice(0, TEXT_REFERENCE_LIMIT)}\n[cut: first ${TEXT_REFERENCE_LIMIT} of ${value.length} characters]` : value;
	const about = description ? ` description="${attributeValue(description)}"` : '';
	return `<attachment name="${attributeValue(name)}"${about}>\n${body}\n</attachment>`;
}

/** Id of the attachment with the conversation of the previous agent ("Continue In" in a chat tab; core: novaHandoffTranscript.ts). */
export const HANDOFF_REFERENCE_ID = 'nova.handoff';

/** The conversation of the previous agent, whole: unlike other text attachments it is not cut at {@link TEXT_REFERENCE_LIMIT} (the core keeps it under its own limit). */
export function handoffReferenceBlock(name: string, value: string, description?: string): string {
	const about = description ? ` description="${attributeValue(description)}"` : '';
	return `<previous-conversation name="${attributeValue(name)}"${about}>\n${value}\n</previous-conversation>`;
}

/** A code selection: the file goes as a link, and this says which lines (`range` lines count from 0). */
export function selectionReferenceText(name: string, filePath: string, startLine: number, endLine: number): string {
	const lines = startLine === endLine ? `line ${startLine + 1}` : `lines ${startLine + 1}-${endLine + 1}`;
	return `<attachment name="${attributeValue(name)}">The user selected ${lines} of ${filePath}.</attachment>`;
}
