/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Unit tests of the text attachments sent to ACP agents. Run: node --test "out/test/*.test.js"
 *-------------------------------------------------------------------------------------------*/

import * as assert from 'node:assert';
import { test } from 'node:test';
import { isUserTextReference, selectionReferenceText, TEXT_REFERENCE_LIMIT, textReferenceBlock } from '../promptReferences';

test('a text attachment keeps its name and description, and quotes or new lines cannot break the tag', () => {
	assert.strictEqual(
		textReferenceBlock('a"b\nc', 'body', 'one "two"'),
		'<attachment name="a&quot;b c" description="one &quot;two&quot;">\nbody\n</attachment>'
	);
	assert.strictEqual(textReferenceBlock('x', 'body'), '<attachment name="x">\nbody\n</attachment>');
});

test('a long text attachment is cut, with a note saying so', () => {
	const block = textReferenceBlock('logs', 'a'.repeat(TEXT_REFERENCE_LIMIT + 10));
	assert.ok(block.includes(`[cut: first ${TEXT_REFERENCE_LIMIT} of ${TEXT_REFERENCE_LIMIT + 10} characters]`));
	assert.ok(block.length < TEXT_REFERENCE_LIMIT + 200);
});

test('only what the user attached is sent: the chat\'s own index and prompt files stay out', () => {
	assert.deepStrictEqual([
		isUserTextReference('element-1', 'button#buy'),
		isUserTextReference('paste-1', 'Texto colado'),
		isUserTextReference('vscode.customizations.index', 'prompt:customizationsIndex'),
		isUserTextReference('some-id', 'prompt:instructions.md'),
		isUserTextReference('Páginas do navegador', 'Páginas do navegador', 'No browser pages are currently shared with you.\n\n2 pages are open but not shared.'),
		isUserTextReference('Browser Pages', 'Browser Pages', 'The following browser pages are currently shared with you and can be interacted with using the browser tools:'),
		isUserTextReference('paste-2', 'Texto colado', 'No browser pages here, just text'),
	], [true, true, false, false, false, false, true]);
});

test('a code selection says its lines, counted from 1', () => {
	assert.strictEqual(selectionReferenceText('hello.js', '/ws/hello.js', 0, 0), '<attachment name="hello.js">The user selected line 1 of /ws/hello.js.</attachment>');
	assert.strictEqual(selectionReferenceText('hello.js', '/ws/hello.js', 4, 9), '<attachment name="hello.js">The user selected lines 5-10 of /ws/hello.js.</attachment>');
});
