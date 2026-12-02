/*---------------------------------------------------------------------------------------------
 *  Nova IDE — inline math in Markdown: a "$" glued to a word never opens a formula.
 *
 *  The inline math rule already refuses an opening "$" preceded by a letter or digit, but marked
 *  hands the extension only the text from the "$" on, so that check never saw "R" in "R$ 3,45M".
 *  Two prices in one answer ("R$ 1,85M ... R$ 4,2M") then became one formula and the text between
 *  them was set in math italics. These helpers look at the text before the "$" instead. No imports,
 *  so the Nova test bank (build/nova/tests) can load this file under plain Node.
 *-------------------------------------------------------------------------------------------*/

/** True when the text ends with a letter or digit (any script), as in "R" of "R$" or "US" of "US$". */
export function endsWithWordCharacter(text: string): boolean {
	return /[\p{L}\p{N}]$/u.test(text);
}

/**
 * Index of the first "$" in `src` that can open inline math: not glued to a word before it, and
 * matched by `rule` (the inline math rule anchored with "^") from there on. Undefined if none.
 */
export function findInlineMathStart(src: string, rule: RegExp): number | undefined {
	let offset = 0;
	while (offset < src.length) {
		const index = src.indexOf('$', offset);
		if (index === -1) {
			return undefined;
		}
		if (!endsWithWordCharacter(src.substring(0, index)) && rule.test(src.substring(index))) {
			return index;
		}
		offset = index + 1;
		while (src[offset] === '$') {
			offset++;
		}
	}
	return undefined;
}
