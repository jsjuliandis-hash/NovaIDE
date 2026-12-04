/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  03/12/2026: Claude Code no modo interativo (PTY) com o modo "Bypass Permissions" travava o
 *  chat e, depois de 90 s, dava "Timed out waiting for Claude Code interactive session ... to
 *  start". Causa: com `--permission-mode bypassPermissions`, o Claude Code mostra antes do hook
 *  SessionStart o aviso "WARNING: Claude Code running in Bypass Permissions mode" (No, exit /
 *  Yes, I accept) e ninguém respondia. Confere, com a classe real do PTY, que o aviso é detectado
 *  (inclusive com os espaços sumidos do jeito que o PTY desenha) e respondido com Ctrl+N + Enter
 *  (aceitar) ou Escape (recusar), e que a conexão pergunta ao usuário e trata a recusa.
 *-------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ClaudePtyProcess } from '../../../extensions/nova-agent-bridge/src/claudePty/claudePtyProcess.ts';

const root = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');

function startFakePty() {
	const written: string[] = [];
	let emit: (chunk: string) => void = () => { };
	const events: string[] = [];
	const proc = new ClaudePtyProcess(
		{ cliCommand: 'C:/fake/claude.exe', sessionId: 's1', permissionMode: 'bypassPermissions', settingsPath: 'settings.json', cwd: '.' },
		() => ({
			pid: 0,
			write: (data: string) => { written.push(data); },
			kill: () => { },
			onData: (listener: (chunk: string) => void) => { emit = listener; return { dispose: () => { } }; },
			onExit: () => ({ dispose: () => { } }),
		}),
		{
			onTrustPrompt: () => events.push('trust'),
			onBypassPermissionsPrompt: () => events.push('bypass'),
			onAuthRequired: () => events.push('auth'),
			onTuiReady: () => events.push('ready'),
			onExit: () => events.push('exit'),
		},
		{ info: () => { }, warn: () => { }, error: () => { }, trace: () => { } },
	);
	return { proc, written, events, emit: (chunk: string) => emit(chunk) };
}

test('the Bypass Permissions warning is detected once, even with the spaces the PTY drops', () => {
	const fake = startFakePty();
	fake.emit('\x1b[1mWARNING:ClaudeCoderunninginBypassPermissionsmode\x1b[0m\nInBypassPermissionsmode,ClaudeCodewillnotask');
	fake.emit('\n❯ No, exit\n  Yes, I accept\nEnter to confirm · Esc to cancel');
	assert.deepEqual(fake.events, ['bypass']);
});

test('accepting moves to "Yes, I accept" with Ctrl+N and confirms with Enter; declining sends Escape', async () => {
	const accept = startFakePty();
	accept.proc.respondBypassPermissionsPrompt(true);
	await new Promise(resolve => setTimeout(resolve, 80));
	assert.equal(accept.written.join(''), '\x0e\r');

	const decline = startFakePty();
	decline.proc.respondBypassPermissionsPrompt(false);
	await new Promise(resolve => setTimeout(resolve, 80));
	assert.equal(decline.written.join(''), '\x1b');
});

test('the connection asks the user and the runtime wires the IDE confirmation', () => {
	const connection = read('extensions', 'nova-agent-bridge', 'src', 'claudePty', 'claudePtyConnection.ts');
	assert.match(connection, /onBypassPermissionsPrompt: \(\) => \{\s*void this\.handleBypassPermissionsPrompt\(session\);/);
	assert.match(connection, /this\.options\.confirmBypassPermissions\(\)/);
	const runtime = read('extensions', 'nova-agent-bridge', 'src', 'claudePty', 'claudePtyRuntime.ts');
	assert.match(runtime, /confirmBypassPermissions: \(\) => this\.confirmBypassPermissions\(\)/);
	const ptBr = JSON.parse(read('extensions', 'nova-agent-bridge', 'i18n', 'pt-br.i18n.json')) as { contents: Record<string, Record<string, string>> };
	const bundle = Object.values(ptBr.contents).find(entries => 'Trust Folder' in entries) ?? {};
	assert.ok(Object.keys(bundle).some(key => key.startsWith('Claude Code is running in Bypass Permissions mode')));
});
