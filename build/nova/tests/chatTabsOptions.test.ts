/*---------------------------------------------------------------------------------------------
 *  Nova IDE — test bank: chat tabs of the agents (2026-12-06).
 *  - After the first message of an agent chat (Codex, Claude Code, Antigravity…), going to another
 *    chat tab and back made the model, effort and permission pickers disappear. The first message
 *    commits the untitled session to a real one; the options stayed in the untitled entry, found
 *    through an alias, and that entry was disposed when the tab's untitled chat model was released.
 *    The options now move to the real session, and lookups fall back to the real session's entry.
 *  - In a chat with messages the provider picker ("Continue In") only showed the current provider,
 *    greyed out. The other providers are now listed under "Open in New Tab" and open in a new tab.
 *
 *  The real files are read; a test fails when the Nova line is gone or the upstream line is back.
 *-------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const chatBrowser = ['src', 'vs', 'workbench', 'contrib', 'chat', 'browser'];

test('the options of a committed agent session survive the untitled session going away', () => {
	const service = read(...chatBrowser, 'chatSessions', 'chatSessions.contribution.ts');
	assert.match(service, /return this\._sessions\.get\(this\._resolveResource\(resource\)\) \?\? this\._sessions\.get\(resource\);/);
	for (const method of ['getSessionOption(sessionResource: URI, optionId: string)', 'getSessionOptions(sessionResource: URI)', 'updateSessionOptions(sessionResource: URI, updates: ReadonlyChatSessionOptionsMap)']) {
		const start = service.indexOf(`public ${method}`);
		assert.ok(start > 0, `${method} exists`);
		assert.match(service.slice(start, start + 300), /const session = this\.novaSessionData\(sessionResource\); \/\/ NOVA/, `${method} falls back to the real session`);
	}
	assert.match(service, /this\._sessions\.delete\(resource\);\s*this\.novaCarryOptionsToRealSessions\(resource, sessionData\); \/\/ NOVA/);
	assert.match(service, /const novaCarried = this\._novaCarriedOptions\.get\(sessionResource\);/);
});

test('in a chat with messages, the other providers open in a new tab instead of being greyed out', () => {
	const picker = read(...chatBrowser, 'widget', 'input', 'delegationSessionPickerActionItem.ts');
	assert.match(picker, /const NOVA_OPEN_TAB_COMMAND = 'workbench\.action\.chat\.nova\.openTab';/);
	assert.match(picker, /if \(this\.novaOpensInNewTab\(sessionTypeItem\.type\)\) \{\s*this\.commandService\.executeCommand\(NOVA_OPEN_TAB_COMMAND, \{ provider: sessionTypeItem\.type \}\);/);
	assert.match(picker, /if \(this\.novaOpensInNewTab\(type\)\) \{\s*return super\.novaIsProviderRegistered\(type\);/);
	assert.match(picker, /if \(!this\._isSessionsWindow\) \{\s*return super\._isVisible\(type\);/);
	assert.match(read(...chatBrowser, 'widgetHosts', 'viewPane', 'chatViewTabs.ts'), /id: 'workbench\.action\.chat\.nova\.openTab'/);
	assert.match(read('src', 'vs', 'base', 'common', 'novaNls.ts'), /'nova\.chat\.openInNewTab': 'Abrir em Nova Aba'/);
});
