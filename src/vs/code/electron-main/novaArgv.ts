/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  Edits of argv.json made as plain text (so its comments stay), kept apart from app.ts so the
 *  Nova test bank (build/nova/tests) can check them without loading the main process.
 *-------------------------------------------------------------------------------------------*/

/**
 * Adds lines (properties, the last line closing the object with "}") at the end of the argv.json object.
 *
 * The upstream code cut the last two characters, expecting the file to end in "\n}". A file that ends
 * in "}\r\n" or "}\n" (as the v0.2.0 installer wrote it) then got its object closed early. Here the cut
 * is at the last "}", whatever the line endings and whitespace after it.
 */
export function appendArgvProperties(argvString: string, additionalLines: readonly string[]): string {
	const closing = argvString.lastIndexOf('}');
	const head = closing >= 0 ? argvString.substring(0, closing).trimEnd() : argvString.substring(0, argvString.length - 2);
	return head.concat(head.endsWith('{') ? '\n' : ',\n', additionalLines.join('\n'));
}
