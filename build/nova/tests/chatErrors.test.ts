/*---------------------------------------------------------------------------------------------
 *  Nova IDE — test bank: errors in the chat (2026-12-03).
 *  - A click inside an error notice taller than the chat focused it (tabindex 0) and the browser
 *    scrolled the chat to the notice's top. The click now focuses the chat list; Tab still reaches it.
 *  - A busy free OpenRouter model (HTTP 429) showed the provider's raw JSON and a stack trace. It is now
 *    a short notice that points to the "Nova IDE" router; other failures show no stack trace.
 *
 *  The real files are read; a test fails when the Nova line is gone or the upstream line is back.
 *-------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('a click inside an error notice does not scroll the chat', () => {
	const part = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'widget', 'chatContentParts', 'chatErrorContentPart.ts');
	assert.match(part, /addDisposableListener\(this\.domNode, dom\.EventType\.MOUSE_DOWN, \(\) => \{\s*this\.domNode\.removeAttribute\('tabindex'\);/);
	assert.match(part, /disposableTimeout\(\(\) => this\.domNode\.tabIndex = 0\)/);
});

test('a provider rate limit is a short notice, and failures carry no stack trace', () => {
	const endpoint = read('extensions', 'copilot', 'src', 'platform', 'endpoint', 'vscode-node', 'extChatEndpoint.ts');
	assert.match(endpoint, /const rateLimited = novaRateLimitedResponse\(e, this\.languageModel, ourRequestId\);/);
	assert.match(endpoint, /reason: toErrorMessage\(e, false\), \/\/ NOVA/);
	assert.match(read('extensions', 'copilot', 'src', 'platform', 'chat', 'common', 'commonTypes.ts'), /if \(fetchResult\.capiError\?\.code === NOVA_RATE_LIMITED_CODE && fetchResult\.capiError\.message\) \{ \/\/ NOVA/);
	const bundle = (JSON.parse(read('extensions', 'copilot', 'i18n', 'pt-br.i18n.json')) as { contents: { bundle: Record<string, string> } }).contents.bundle;
	assert.ok(Object.keys(bundle).some(key => key.startsWith('**{0}** is busy right now')), 'the notice is translated');
});

test('a busy free model offers "Switch to Nova IDE", which switches the chat to the router and sends again', () => {
	const intent = read('extensions', 'copilot', 'src', 'extension', 'intents', 'node', 'agentIntent.ts');
	assert.match(intent, /response\.reasonDetail === NOVA_SWITCH_TO_ROUTER/);
	assert.match(intent, /novaSwitchModel: \{ vendor: 'openrouter', id: 'nova' \} \}, label: l10n\.t\('Switch to Nova IDE'\)/);
	const part = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'widget', 'chatContentParts', 'chatErrorConfirmationPart.ts');
	assert.match(part, /widget\.input\.switchModelByIdentifier\(novaModel\.identifier, true, true\);\s*\}\s*Object\.assign\(options, widget\?\.getSelectedModelRequestOptions\(\)\);/);
	const bundle = (JSON.parse(read('extensions', 'copilot', 'i18n', 'pt-br.i18n.json')) as { contents: { bundle: Record<string, string> } }).contents.bundle;
	assert.equal(bundle['Switch to Nova IDE'], 'Mudar para o Nova IDE');
	// the router's model id is the one the button asks for
	assert.match(read('extensions', 'copilot', 'src', 'extension', 'byok', 'vscode-node', 'novaRouter.ts'), /export const novaRouterModelId = 'nova';/);
});

test('the Nova extensions keep their pt-BR texts when a language pack is installed as an extension', () => {
	// 2026-12-03: with Microsoft's pt-BR pack installed, GitHub.copilot-chat had "No bundle location" and showed English
	assert.match(read('src', 'vs', 'platform', 'languagePacks', 'node', 'languagePacks.ts'), /return translation \? URI\.file\(translation\) : this\.getTranslationsUriFromActiveConfig\(id, language\);/);
});
