/*---------------------------------------------------------------------------------------------
 *  Nova IDE — test bank: the assistant is called Nova IDE, never Copilot (2026-12-03).
 *
 *  Upstream texts keep saying Copilot in the sources (so the monthly rebase brings no conflicts); every
 *  text the user reads passes through novaRebrand on its way to the screen, in any language, English
 *  included: the core's localize()/localize2(), the native agent's manifest (localized and literal
 *  strings) and its l10n.t() texts. The prompts tell the model its name is Nova IDE.
 *
 *  The real files are read; a test fails when the Nova line is gone or the upstream line is back.
 *-------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { novaRebrand } from '../../../src/vs/nls.ts';

const root = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('novaRebrand says Nova IDE where Copilot is the assistant, with the Portuguese article', () => {
	assert.deepEqual([
		'O Copilot usa suas configurações definidas',
		'O GitHub Copilot está disponível. Experimente gratuitamente.',
		'Gerenciar as Configurações do Copilot',
		'Entre para usar o GitHub Copilot',
		'a versão instalada da extensão de Copilot Chat',
		'realizada pela extensão GitHub Copilot Chat em vez do workbench',
		'Copilot will install the extension {0}.',
		'Ask GitHub Copilot programming questions',
		'Use o **GitHub Copilot** agora',
	].map(novaRebrand), [
		'A Nova IDE usa suas configurações definidas',
		'A Nova IDE está disponível. Experimente gratuitamente.',
		'Gerenciar as Configurações da Nova IDE',
		'Entre para usar a Nova IDE',
		'a versão instalada da extensão da Nova IDE',
		'realizada pela extensão Nova IDE em vez do workbench',
		'Nova IDE will install the extension {0}.',
		'Ask Nova IDE programming questions',
		'Use a **Nova IDE** agora',
	]);
});

test('novaRebrand keeps GitHub product names, ids, links and command ids', () => {
	const kept = [
		'Abrir Arquivo de Estado da CLI do Copilot',
		'Use the Agent Host Copilot CLI',
		'Atualizar para GitHub Copilot Pro',
		'sessões do SDK do Copilot',
		'{0} Delegar ao agente de codificação do Copilot',
		'github.copilot.chat.rerunWithCopilotDebug',
		'GitHubCopilot',
		'https://img.shields.io/badge/GitHub%20Copilot-Subscription%20Required-orange',
		'config.github.copilot.chat.enabled',
	];
	assert.deepEqual(kept.map(novaRebrand), kept);
});

test('every text the user reads passes through novaRebrand, in any language', () => {
	const nls = read('src', 'vs', 'nls.ts');
	assert.match(nls, /return _format\(novaRebrand\(lookupMessage\(data, message\)\), args\);/);
	assert.match(nls, /return _format\(novaRebrand\(lookupDevMessage\(data, message\)\), args\);/);
	assert.match(nls, /const value = _format\(novaRebrand\(message\), args\);/);
	assert.match(read('src', 'vs', 'platform', 'extensionManagement', 'common', 'extensionNls.ts'), /=== NOVA_NATIVE_AGENT_EXTENSION_ID\) \{\s*novaRebrandManifest\(extensionManifest\);/);
	assert.match(read('src', 'vs', 'workbench', 'api', 'common', 'extHostLocalizationService.ts'), /return format2\(rebrand\(str \?\? message\), \(args \?\? \{\}\)\);/);
	const manifest = JSON.parse(read('extensions', 'copilot', 'package.json')) as { publisher: string; name: string };
	assert.equal(`${manifest.publisher}.${manifest.name}`.toLowerCase(), 'github.copilot-chat', 'the id novaRebrand looks for');
});

test('Nova translations win over the language pack', () => {
	assert.match(read('src', 'vs', 'base', 'node', 'nls.ts'), /novaModuleTranslations\?\.\[nlsKey\] \|\| moduleTranslations\?\.\[nlsKey\] \|\| nlsDefaultMessages\[nlsIndex\]/);
	assert.match(read('build', 'nova', 'devNls.ts'), /\{ \.\.\.main\.contents\[moduleId\], \.\.\.novaTranslations\[locale\]\?\.\[moduleId\] \}/);
});

test('the native agent tells the model its name is Nova IDE', () => {
	const prompts = path.join(root, 'extensions', 'copilot', 'src', 'extension');
	const identity = /respond with "GitHub Copilot"|Your name is GitHub Copilot|I am GitHub Copilot|you are GitHub Copilot speaking|you are using GitHub Copilot/;
	const offenders: string[] = [];
	const walk = (dir: string) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (entry.name !== 'test' && entry.name !== '__snapshots__') {
					walk(full);
				}
			} else if (/\.tsx?$/.test(entry.name) && identity.test(fs.readFileSync(full, 'utf8'))) {
				offenders.push(path.relative(root, full));
			}
		}
	};
	walk(prompts);
	assert.deepEqual(offenders, []);
	assert.match(read('extensions', 'copilot', 'src', 'extension', 'prompts', 'node', 'base', 'copilotIdentity.tsx'), /When asked for your name, you must respond with "Nova IDE"\./);
});

test('the Nova Agent writes proper names in bold, whatever the model', () => {
	// 2026-12-03: nemotron answered "Meu nome é Nova IDE." with no bold; no rule asked for it
	assert.match(read('extensions', 'nova-agent-bridge', 'media', 'nova-agent.instructions.md'), /destaque em \*\*negrito\*\* os nomes próprios/);
});

test('"Saiba mais sobre permissões" opens Nova\'s page on GitHub, not Microsoft\'s', () => {
	const pickers = [
		['src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'widget', 'input', 'permissionPickerActionItem.ts'],
		['src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'agentSessions', 'agentHost', 'agentHostChatInputPicker.ts'],
		['src', 'vs', 'sessions', 'contrib', 'providers', 'copilotChatSessions', 'browser', 'permissionPicker.ts'],
		['src', 'vs', 'sessions', 'contrib', 'providers', 'copilotChatSessions', 'browser', 'mobilePermissionPicker.ts'],
	];
	for (const picker of pickers) {
		const source = read(...picker);
		assert.doesNotMatch(source, /aka\.ms\/vscode\/docs\/permissions/, picker.at(-1));
		assert.match(source, /https:\/\/github\.com\/jsjuliandis-hash\/NovaIDE\/blob\/main\/docs\/permissoes\.md/, picker.at(-1));
	}
	assert.ok(fs.existsSync(path.join(root, 'docs', 'permissoes.md')), 'the page the link opens');
});
