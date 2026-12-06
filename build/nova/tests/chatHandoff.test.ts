/*---------------------------------------------------------------------------------------------
 *  Nova IDE — test bank: "Continue In" a chat tab (2026-12-06).
 *  When an agent's quota runs out (or the user just wants another agent), the conversation has to go
 *  on with another one. Each CLI keeps its own history, so the Nova menu "Continue In (With the
 *  Conversation)" opens the other agent in a new tab with the conversation attached to the input:
 *  the user messages, the answers and one line per tool used (no tool output, no reasoning). It goes
 *  with the next message, and the agent keeps it from then on.
 *
 *  The formatter is imported (it has no imports); the wiring is read from the real files.
 *-------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { NOVA_HANDOFF_ATTACHMENT_ID, novaHandoffTranscript } from '../../../src/vs/workbench/contrib/chat/common/novaHandoffTranscript.ts';

const root = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('the conversation is written turn by turn, with attachments and errors', () => {
	const transcript = novaHandoffTranscript([
		{ user: 'Fix the login page', attachments: ['login.ts'], response: 'Ran terminal command: npm test\n\nDone.' },
		{ user: 'And the footer?', attachments: [], response: '', error: 'quota exceeded' },
	], 'Codex CLI');
	assert.deepStrictEqual(transcript, {
		text: '### User\n\nFix the login page\n\n(attached: login.ts)\n\n### Codex CLI\n\nRan terminal command: npm test\n\nDone.\n\n### User\n\nAnd the footer?\n\n### Codex CLI\n\n[error: quota exceeded]',
		turns: 2,
		omitted: 0,
	});
});

test('a long conversation keeps the first turn and the latest ones', () => {
	const turns = Array.from({ length: 10 }, (_, i) => ({ user: `message ${i} ${'x'.repeat(80)}`, attachments: [], response: 'ok' }));
	const transcript = novaHandoffTranscript(turns, 'Agent', 400);
	assert.ok(transcript.text.startsWith('### User\n\nmessage 0 '), 'the first turn (the task) stays');
	assert.ok(transcript.text.includes('message 9 '), 'the latest turn stays');
	assert.ok(transcript.text.includes(`(${transcript.omitted} earlier turns left out)`) && transcript.omitted > 0);
	assert.ok(transcript.text.length <= 400 + 40);
});

test('the menu, the tab command and the bridge carry the conversation', () => {
	const picker = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'widget', 'input', 'delegationSessionPickerActionItem.ts');
	assert.match(picker, /if \(sessionTypeItem\.commandId === NOVA_CONTINUE_MARKER\) \{\s*this\.commandService\.executeCommand\(NOVA_OPEN_TAB_COMMAND, \{ provider: sessionTypeItem\.type, continueConversation: true \}\);/);
	assert.match(picker, /return \[\.\.\.this\.upstreamAdditionalActions\(\), \.\.\.this\.novaContinueInActions\(\)\];/);
	const tabs = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'widgetHosts', 'viewPane', 'chatViewTabs.ts');
	assert.match(tabs, /const handoffSourceResource = args\?\.continueConversation \? tabs\.tabs\[tabs\.activeIndex\]\?\.resource : undefined;\s*const handoffSource = [^\n]+\s*const model = await tabs\.newTab\(sessionType\);/, 'the source is taken before the new tab becomes active');
	assert.match(tabs, /response: request\.response\?\.response\.toString\(\) \?\? '',/);
	assert.match(tabs, /attachments\.novaWithoutInline\(\(\) => attachments\.addContext\(handoff\.entry\)\);/);
	const references = read('extensions', 'nova-agent-bridge', 'src', 'promptReferences.ts');
	assert.ok(references.includes(`export const HANDOFF_REFERENCE_ID = '${NOVA_HANDOFF_ATTACHMENT_ID}';`), 'the bridge and the core use the same id');
	assert.match(read('extensions', 'nova-agent-bridge', 'src', 'agentSessions.ts'), /if \(reference\.id === HANDOFF_REFERENCE_ID\) \{\s*blocks\.push\(\{ type: 'text', text: handoffReferenceBlock\(/);
	const nls = read('src', 'vs', 'base', 'common', 'novaNls.ts');
	assert.match(nls, /'nova\.chat\.continueIn': 'Continuar em \(com a Conversa\)'/);
	assert.match(nls, /'nova\.chatTabs\.handoffName': 'Conversa com \{0\}'/);
});
