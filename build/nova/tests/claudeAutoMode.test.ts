/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  03/12/2026: o seletor de modo do Claude Code no modo interativo (PTY) não tinha o modo Auto
 *  (`--permission-mode auto`), o que o usuário usa no dia a dia: o próprio Claude Code aprova as
 *  ações seguras e só pergunta nas arriscadas. Confere que o Auto está no seletor, que vira
 *  `--permission-mode auto` na linha de comando e que o rodapé "auto mode on" conta como TUI pronta.
 *-------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildClaudeCliArgs, ClaudePtyProcess } from '../../../extensions/nova-agent-bridge/src/claudePty/claudePtyProcess.ts';

const root = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('the mode picker offers Auto', () => {
	const connection = read('extensions', 'nova-agent-bridge', 'src', 'claudePty', 'claudePtyConnection.ts');
	const modeBlock = connection.slice(connection.indexOf("id: 'mode'"), connection.indexOf("id: 'effort'"));
	const modes = [...modeBlock.matchAll(/\{ value: '(?<value>[A-Za-z]+)', name: '[^']+', description: '[^']+' \}/g)].map(match => match.groups!.value);
	assert.deepEqual(modes, ['default', 'auto', 'acceptEdits', 'plan', 'bypassPermissions']);
});

test('Auto becomes --permission-mode auto', () => {
	const args = buildClaudeCliArgs({ cliCommand: 'claude', sessionId: 's1', permissionMode: 'auto', settingsPath: 'settings.json', cwd: '.' });
	assert.equal(args[args.indexOf('--permission-mode') + 1], 'auto');
});

test('the "auto mode on" status line counts as the TUI being ready', () => {
	let emit: (chunk: string) => void = () => { };
	const events: string[] = [];
	new ClaudePtyProcess(
		{ cliCommand: 'C:/fake/claude.exe', sessionId: 's1', permissionMode: 'auto', settingsPath: 'settings.json', cwd: '.' },
		() => ({
			pid: 0,
			write: () => { },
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
	emit('\x1b[38;2;175;135;255m ⏵⏵ auto mode on\x1b[39m (shift+tab to cycle)');
	assert.deepEqual(events, ['ready']);
});
