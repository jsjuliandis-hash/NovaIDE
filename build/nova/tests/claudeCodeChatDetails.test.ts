/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  04/12/2026: ajustes do Claude Code no chat pedidos pelo usuário.
 *  - O nome mostra o transporte configurado: "Claude Code ACP" (padrão) ou "Claude Code PTY".
 *  - O modo de permissão padrão do Claude Code é "auto" (ACP e PTY).
 *  - "OpenCode CLI", como Codex CLI, Antigravity CLI e Grok CLI.
 *  - O diálogo de confiar na pasta mostrava "Cancelar" duas vezes (o modal já põe o seu).
 *  - Uma resposta parada antes de chegar qualquer coisa ficava com "Conectando ao Claude Code…".
 *-------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { novaSessionDisplayName } from '../../../src/vs/workbench/contrib/chat/browser/chatSessions/novaSessionDisplayName.ts';

const repo = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(repo, ...parts), 'utf8');

function configWith(transport: string | undefined) {
	return { getValue: () => transport } as unknown as Parameters<typeof novaSessionDisplayName>[2];
}

test('Claude Code shows its transport; the other agents keep their names', () => {
	assert.deepEqual(
		[
			novaSessionDisplayName('nova-claude-code', 'Claude Code', configWith(undefined)),
			novaSessionDisplayName('nova-claude-code', 'Claude Code', configWith('acp')),
			novaSessionDisplayName('nova-claude-code', 'Claude Code', configWith('interactive-pty')),
			novaSessionDisplayName('nova-codex', 'Codex CLI', configWith('interactive-pty')),
		],
		['Claude Code ACP', 'Claude Code ACP', 'Claude Code PTY', 'Codex CLI'],
	);
	const service = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'chatSessions', 'chatSessions.contribution.ts');
	assert.match(service, /displayName: novaSessionDisplayName\(contribution\.type, contribution\.displayName, this\._configurationService\)/);
});

test('Claude Code starts in the "auto" permission mode and OpenCode is "OpenCode CLI"', () => {
	const extension = read('extensions', 'nova-agent-bridge', 'src', 'extension.ts');
	assert.match(extension, /type: 'nova-claude-code',[\s\S]*?defaultOptions: \{ mode: 'auto' \}/);
	assert.match(extension, /type: 'nova-opencode',\s*label: 'OpenCode CLI',/);
	const contributions = JSON.parse(read('extensions', 'nova-agent-bridge', 'package.json')).contributes.chatSessions as { type: string; displayName: string }[];
	assert.equal(contributions.find(c => c.type === 'nova-opencode')?.displayName, 'OpenCode CLI');
});

test('the Claude Code confirmation dialogs do not add a second Cancel button', () => {
	const runtime = read('extensions', 'nova-agent-bridge', 'src', 'claudePty', 'claudePtyRuntime.ts');
	assert.doesNotMatch(runtime, /l10n\.t\('Cancel'\)/);
});

test('a canceled response hides the step that was still running', () => {
	const part = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'widget', 'chatContentParts', 'chatProgressContentPart.ts');
	assert.match(part, /const staleAfterCancel = isResponseVM\(context\.element\) && context\.element\.isCanceled && followingContent\.length === 0;/);
	assert.match(part, /this\.isHidden = forceShowMessage !== true && \(staleAfterCancel \|\| /);
});
