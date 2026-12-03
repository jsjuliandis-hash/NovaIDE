/*---------------------------------------------------------------------------------------------
 *  Nova IDE — test bank: attachments in the chat input text and "Add Element to Chat" (2026-12-03).
 *  - Files and folders attached to the chat were pills above the text: the user could not say which
 *    one each sentence was about. They now go into the text at the cursor, with icon and name, and
 *    the agent receives `#file:hello.js` / `#folder:Prints` in their place.
 *  - "Add Element to Chat" sent the outer HTML (whole) and every CSS rule; the agent could not tell
 *    which element of the page it was. The text now names the page, a unique selector, the visible
 *    text and the likely source file, with the HTML and CSS capped.
 *  - The ACP bridge dropped every text attachment: external agents got the element as a screenshot
 *    or as nothing.
 *
 *  The real files are read and the real functions imported.
 *-------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { novaHidesPill, novaInlineInsertion, novaInlineLabel, novaIsInlineCandidate } from '../../../src/vs/workbench/contrib/chat/common/attachments/novaInlineReferences.ts';
import { NOVA_OUTER_HTML_LIMIT, novaElementSearchTerms, novaFormatElementContext } from '../../../src/vs/workbench/contrib/browserView/common/novaElementContext.ts';
import { NOVA_DESCRIBE_ELEMENT_IN_PAGE } from '../../../src/vs/platform/browserView/common/novaElementIdentity.ts';
import { isUserTextReference, selectionReferenceText, textReferenceBlock, TEXT_REFERENCE_LIMIT } from '../../../extensions/nova-agent-bridge/src/promptReferences.ts';

const root = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const uri = (p: string) => ({ scheme: 'file', path: p });

test('files, folders, selections, symbols and elements go into the text; images and typed references do not', () => {
	assert.deepEqual([
		novaIsInlineCandidate({ kind: 'file', name: 'hello.js', value: uri('/ws/hello.js') }),
		novaIsInlineCandidate({ kind: 'directory', name: 'Prints', value: uri('/ws/Prints') }),
		novaIsInlineCandidate({ kind: 'file', name: 'hello.js', value: { uri: uri('/ws/hello.js'), range: { startLineNumber: 10, endLineNumber: 20 } } }),
		novaIsInlineCandidate({ kind: 'symbol', name: 'hello', value: { uri: uri('/ws/hello.js'), range: { startLineNumber: 1, endLineNumber: 3 } } }),
		novaIsInlineCandidate({ kind: 'element', name: 'button#buy', value: 'page text' }),
		novaIsInlineCandidate({ kind: 'file', name: 'foto.png', value: uri('/ws/foto.png') }),
		novaIsInlineCandidate({ kind: 'image', name: 'colado.png', value: new Uint8Array() }),
		novaIsInlineCandidate({ kind: 'file', name: 'hello.js', value: uri('/ws/hello.js'), range: { start: 0, endExclusive: 15 } }),
		novaIsInlineCandidate({ kind: 'paste', name: 'Texto colado', value: 'x' }),
	], [true, true, true, true, true, false, false, false, false]);
});

test('the input shows the name; the agent receives #file:, #folder:, #sym: and #element:', () => {
	assert.deepEqual([
		novaInlineLabel({ kind: 'file', name: 'hello.js', value: uri('/ws/hello.js') }),
		novaInlineLabel({ kind: 'directory', name: 'Prints', value: uri('/ws/Prints') }),
		novaInlineLabel({ kind: 'file', name: 'hello.js', value: { uri: uri('/ws/hello.js'), range: { startLineNumber: 10, endLineNumber: 20 } } }),
		novaInlineLabel({ kind: 'symbol', name: 'hello', value: {} }),
		novaInlineLabel({ kind: 'element', name: 'button#buy', value: '' }),
	], [
		{ text: 'hello.js', promptText: '#file:hello.js' },
		{ text: 'Prints', promptText: '#folder:Prints' },
		{ text: 'hello.js:10-20', promptText: '#file:hello.js:10-20' },
		{ text: 'hello', promptText: '#sym:hello' },
		{ text: 'button#buy', promptText: '#element:button#buy' },
	]);
});

test('the reference goes in at the cursor with the spaces the chat parser needs', () => {
	assert.deepEqual([
		novaInlineInsertion('', 1, 'hello.js'),
		novaInlineInsertion('ajuste o ', 10, 'hello.js'),
		novaInlineInsertion('ajuste o', 9, 'hello.js'),
		novaInlineInsertion('ajuste o  agora', 10, 'hello.js'),
	], [
		{ text: 'hello.js ', referenceOffset: 0 },
		{ text: 'hello.js ', referenceOffset: 0 },
		{ text: ' hello.js ', referenceOffset: 1 },
		{ text: 'hello.js', referenceOffset: 0 },
	]);
});

test('an attachment shown in the text has no pill; images always keep theirs', () => {
	const inline = new Set(['a']);
	assert.deepEqual([
		novaHidesPill({ id: 'a', kind: 'file', name: 'hello.js' }, inline),
		novaHidesPill({ id: 'b', kind: 'file', name: 'hello.js' }, inline),
		novaHidesPill({ id: 'c', kind: 'file', name: 'hello.js', range: { start: 0, endExclusive: 5 } }, inline),
		novaHidesPill({ id: 'a', kind: 'image', name: 'x.png' }, inline),
	], [true, false, true, false]);
});

test('the chat wires the inline attachments: inserter, pills, the text the agent receives, Backspace and the setting', () => {
	const model = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'attachments', 'chatAttachmentModel.ts');
	assert.match(model, /if \(this\._novaInlineInserter && !this\._novaInlineSuspended\) \{ \/\/ NOVA\s*attachments = this\._novaInlineInserter\(attachments\);/);
	const variables = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'attachments', 'chatDynamicVariables.ts');
	assert.match(variables, /promptText: ref\.promptText \}; \/\/ NOVA/);
	assert.match(variables, /if \(removed\.length > 0 && !e\.isFlush\) \{ \/\/ NOVA/);
	assert.match(read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'widget', 'input', 'chatInputPart.ts'), /!\(novaInline && novaHidesPill\(attachment, novaInlineIds\)\)/);
	assert.match(read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'chat.shared.contribution.ts'), /import '\.\/attachments\/novaInlineAttachments\.js';/);
	const contrib = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'attachments', 'novaInlineAttachments.ts');
	assert.match(contrib, /ChatWidget\.CONTRIBS\.push\(NovaInlineAttachments\);/);
	assert.match(contrib, /\[NovaInlineAttachmentsSettingId\]: \{\s*type: 'boolean',\s*default: true,/);
	// flows that write the input text themselves keep pills
	assert.match(read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'widget', 'chatWidget.ts'), /novaWithoutInline\(\(\) => this\.input\.attachmentModel\.addContext\(\.\.\.currentContext\)\)/);
	assert.match(read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'widget', 'input', 'editor', 'chatInputCompletions.ts'), /novaWithoutInline\(\(\) => chatWidget\.attachmentModel\.addContext\(\.\.\.toAttach\)\)/);
	assert.match(read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'attachments', 'chatWidgetPasteTarget.ts'), /novaWithoutInline\(\(\) => this\.widget\.attachmentModel\.addContext\(\.\.\.entries\)\)/);
	// the request text carries promptText in place of the shown text (upstream mechanism this relies on)
	assert.match(read('src', 'vs', 'workbench', 'contrib', 'chat', 'common', 'requestParser', 'chatParserTypes.ts'), /return this\.promptTextOverride \?\? this\.text;/);
	// the setting has its pt-BR text
	assert.match(read('src', 'vs', 'base', 'common', 'novaNls.ts'), /'nova\.chat\.inlineAttachments': '/);
});

test('the element text names page, element, selector, visible text and source, with the HTML capped', () => {
	const data = {
		url: 'http://127.0.0.1:5173/',
		outerHTML: `<button id="buy" class="cta-primary px-4 text-white">${'x'.repeat(NOVA_OUTER_HTML_LIMIT + 100)}</button>`,
		attributes: { id: 'buy', class: 'cta-primary px-4 text-white', 'data-testid': 'buy-button', 'aria-label': 'Comprar' },
		computedStyles: { color: 'rgb(255, 255, 255)', 'background-color': 'rgb(34, 187, 119)', display: 'inline-block', 'font-size': '16px', '--brand': '#2b7' },
		ancestors: [{ tagName: 'main', classNames: ['vitrine'] }, { tagName: 'button', id: 'buy', classNames: ['cta-primary', 'px-4', 'text-white'] }],
		dimensions: { top: 80, left: 8, width: 143.6, height: 38 },
		computedStyle: '.cta-primary { color: #fff; }\n\n/* Resolved values */\ncolor: rgb(255, 255, 255);',
		novaIdentity: { pageTitle: 'Loja de Teste', selector: '#buy', visibleText: '  Comprar\n agora ', frameworkSource: 'src/App.tsx:12' },
	};
	const text = novaFormatElementContext(data, 'button#buy', [{ path: 'src/App.tsx', line: 12, matched: 'id "buy"' }]);
	for (const line of [
		'- Page: "Loja de Teste" at http://127.0.0.1:5173/',
		'- Element: button#buy.cta-primary.px-4.text-white',
		'- Unique CSS selector: `#buy`',
		'- Visible text: "Comprar agora"',
		'- Attributes: aria-label="Comprar", data-testid="buy-button"',
		'- Position on the page: x 8px, y 80px; size 144 × 38px',
		'- HTML path: main.vitrine > button#buy.cta-primary.px-4.text-white',
		'- Component source (from the framework\'s dev build): src/App.tsx:12',
		'  - src/App.tsx:12 (id "buy")',
		`Outer HTML (first ${NOVA_OUTER_HTML_LIMIT} of ${data.outerHTML.length} characters):`,
		'background-color: rgb(34, 187, 119);',
		'--brand: #2b7;',
		'.cta-primary { color: #fff; }',
	]) {
		assert.ok(text.includes(line), `missing: ${line}`);
	}
	assert.ok(!text.includes('/* Resolved values */'), 'the long resolved-values block stays out');
	assert.ok(text.length < NOVA_OUTER_HTML_LIMIT + 2000, 'the text stays short');
	// search terms: id, test id, component class (not utility CSS), visible text
	assert.deepEqual(novaElementSearchTerms(data).map(term => term.text), ['buy', 'buy-button', 'cta-primary', 'Comprar agora']);
});

test('the page function finds a unique selector, the visible text and the React source', () => {
	const describe = new Function(`return ${NOVA_DESCRIBE_ELEMENT_IN_PAGE}`)() as (this: object) => object;
	// a tiny page: <main class="vitrine"><button>Comprar</button><button id="buy">Comprar agora</button></main>
	const count: Record<string, number> = { '#buy': 1, 'main.vitrine > button:nth-of-type(1)': 1 };
	const doc = { title: 'Loja de Teste', querySelectorAll: (selector: string) => ({ length: count[selector] ?? 2 }) };
	const node = (localName: string, extra: object) => ({ localName, id: '', ownerDocument: doc, classList: [] as string[], parentElement: null as object | null, children: [] as object[], getAttribute: () => null, ...extra });
	const main = node('main', { classList: ['vitrine'] });
	const first = node('button', { parentElement: main, innerText: 'Comprar', '__reactFiber$x1': { return: { _debugSource: { fileName: 'src/App.tsx', lineNumber: 12 } } } });
	const buy = node('button', { id: 'buy', parentElement: main, innerText: '  Comprar\n  agora ' });
	main.children = [first, buy];
	assert.deepEqual(describe.call(buy), { pageTitle: 'Loja de Teste', selector: '#buy', visibleText: 'Comprar agora', frameworkSource: undefined });
	assert.deepEqual(describe.call(first), { pageTitle: 'Loja de Teste', selector: 'main.vitrine > button:nth-of-type(1)', visibleText: 'Comprar', frameworkSource: 'src/App.tsx:12' });
});

test('the browser reads the element identity in the page and attaches the new text', () => {
	assert.match(read('src', 'vs', 'platform', 'browserView', 'electron-main', 'browserViewFrameInspector.ts'), /const novaIdentity = await novaReadElementIdentity\(connection, nodeId\); \/\/ NOVA/);
	const features = read('src', 'vs', 'workbench', 'contrib', 'browserView', 'electron-browser', 'features', 'browserEditorChatFeatures.ts');
	assert.match(features, /return novaFormatElementContext\(elementData, displayName, novaSourceHits\); \/\/ NOVA/);
	assert.match(features, /novaFindElementSource\(accessor, elementData\)/);
	// the comment flow writes its own reference: its element stays out of the inline insertion
	assert.match(features, /widget\.attachmentModel\.novaWithoutInline\(\(\) => widget\.attachmentModel\.addContext\(\.\.\.toAttach\)\)/);
});

test('ACP agents receive text attachments, named as in the message, and never the chat\'s own instructions', () => {
	const block = textReferenceBlock('button#buy', '- Page: "Loja"', 'Element of a web page');
	assert.equal(block, '<attachment name="button#buy" description="Element of a web page">\n- Page: "Loja"\n</attachment>');
	assert.ok(textReferenceBlock('x', 'y'.repeat(TEXT_REFERENCE_LIMIT + 1)).includes(`[cut: first ${TEXT_REFERENCE_LIMIT} of ${TEXT_REFERENCE_LIMIT + 1} characters]`));
	assert.deepEqual([
		isUserTextReference('element-1733240000000', 'button#buy'),
		isUserTextReference('console-logs-1733240000000', 'Console Logs'),
		isUserTextReference('vscode.customizations.index', 'prompt:customizationsIndex'),
		isUserTextReference('Páginas do navegador', 'Páginas do navegador', 'No browser pages are currently shared with you.'),
	], [true, true, false, false]);
	assert.equal(selectionReferenceText('hello.js', 'E:\\ws\\hello.js', 9, 19), '<attachment name="hello.js">The user selected lines 10-20 of E:\\ws\\hello.js.</attachment>');
	const sessions = read('extensions', 'nova-agent-bridge', 'src', 'agentSessions.ts');
	assert.match(sessions, /if \(value\.trim\(\) && isUserTextReference\(reference\.id, reference\.name, value\)\) \{\s*blocks\.push\(\{ type: 'text', text: textReferenceBlock\(/);
});
