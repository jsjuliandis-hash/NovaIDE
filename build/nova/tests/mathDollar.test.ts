/*---------------------------------------------------------------------------------------------
 *  Nova IDE — test bank: "R$" prices turned into math in the Chat.
 *
 *  Bug seen on 2026-12-02 (Nova Agent answer listing six properties): "R$ 3,45M ... R$ 6,8M"
 *  was rendered as one KaTeX formula, so the text between the two prices came out in math italics
 *  without spaces. Cause: the inline math rule refuses a "$" glued to a word, but marked gives the
 *  extension only the text from the "$" on, so the check never saw the "R".
 *
 *  These tests take the real inline math rule from markedKatexExtension.ts and run the Nova
 *  helpers (src/vs/workbench/contrib/markdown/common/novaMathDollar.ts) that start() and
 *  tokenizer() now call.
 *-------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { endsWithWordCharacter, findInlineMathStart } from '../../../src/vs/workbench/contrib/markdown/common/novaMathDollar.ts';

const root = path.join(import.meta.dirname, '..', '..', '..');
const source = fs.readFileSync(path.join(root, 'src', 'vs', 'workbench', 'contrib', 'markdown', 'common', 'markedKatexExtension.ts'), 'utf8');
const literal = /^export const mathInlineRegExp = \/(?<body>.+)\/;/m.exec(source)?.groups?.body;
assert.ok(literal, 'mathInlineRegExp not found in markedKatexExtension.ts');
/** The rule start() and tokenizer() use: the inline math rule anchored at the start. */
const rule = new RegExp('^' + literal);

test('a "$" glued to a word never opens math (R$, US$)', () => {
	const answer = 'Casa Moderna (Serra Azul, R$ 3,45M), Cobertura (Horizonte Central, R$ 6,8M) e Sítio (US$ 500 mil).';
	assert.equal(findInlineMathStart(answer, rule), undefined);
});

test('real math still opens, also after a skipped "R$"', () => {
	assert.equal(findInlineMathStart('A área é $x^2$ m².', rule), 'A área é '.length);
	const mixed = 'Preço R$ 10, fórmula $a+b$.';
	assert.equal(findInlineMathStart(mixed, rule), mixed.indexOf('$a'));
	assert.equal(findInlineMathStart('$$E=mc^2$$', rule), 0);
});

test('the tokenizer check: text before the "$"', () => {
	assert.deepEqual(['Serra Azul, R', 'Preço em US', 'item 3', 'custa ', '(', ''].map(endsWithWordCharacter), [true, true, true, false, false, false]);
});
