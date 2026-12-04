/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  03/12/2026: no modo interativo (PTY) do Claude Code, a primeira mensagem depois do /nova-save
 *  (manual + resumo + pedido, uns 7,5 mil caracteres) não chegava ao Claude e o chat esperava para
 *  sempre. A tela do Claude mostrava "Pasting…" e depois "[Pasted text #1 +62 lines]" ainda na
 *  caixa de texto: a ponte apertava Enter 400 ms depois de colar, enquanto o Claude ainda estava
 *  recebendo a colagem, e ele descartava o Enter. Confere, com a classe real do PTY, que o Enter
 *  espera o "Pasting…" virar "[Pasted text …]" e que não espera à toa quando não há colagem lenta.
 *-------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClaudePtyProcess, isStillPasting } from '../../../extensions/nova-agent-bridge/src/claudePty/claudePtyProcess.ts';

function startFakePty() {
	const written: { data: string; at: number }[] = [];
	let emit: (chunk: string) => void = () => { };
	const proc = new ClaudePtyProcess(
		{ cliCommand: 'C:/fake/claude.exe', sessionId: 's1', settingsPath: 'settings.json', cwd: '.' },
		() => ({
			pid: 0,
			write: (data: string) => { written.push({ data, at: Date.now() }); },
			kill: () => { },
			onData: (listener: (chunk: string) => void) => { emit = listener; return { dispose: () => { } }; },
			onExit: () => ({ dispose: () => { } }),
		}),
		{ onTrustPrompt: () => { }, onBypassPermissionsPrompt: () => { }, onAuthRequired: () => { }, onTuiReady: () => { }, onExit: () => { } },
		{ info: () => { }, warn: () => { }, error: () => { }, trace: () => { } },
	);
	proc.markSessionStarted();
	return { proc, written, emit: (chunk: string) => emit(chunk) };
}

test('"Pasting…" without "[Pasted text …]" after it means the paste is still coming in', () => {
	assert.equal(isStillPasting(''), false);
	assert.equal(isStillPasting('⏵⏵ auto mode on · ← for agentsPasting…'), true);
	assert.equal(isStillPasting('Pasting…[Pasted text #1 +62 lines]paste again to expand⏵⏵ auto mode on'), false);
	assert.equal(isStillPasting('Pasting…[Pasted text #1 +62 lines] ... Pasting…'), true);
});

test('Enter waits until Claude Code finished taking a large paste, as on the screen of 03/12/2026', async () => {
	const fake = startFakePty();
	const prompt = 'x'.repeat(7500);
	const sent = fake.proc.sendPrompt(prompt);
	await new Promise(resolve => setTimeout(resolve, 60));
	fake.emit('\x1b[2mPasting…\x1b[0m');
	await new Promise(resolve => setTimeout(resolve, 900));
	const placeholderAt = Date.now();
	fake.emit('[Pasted text #1 +62 lines]paste again to expand');
	await sent;
	const enter = fake.written.find(w => w.data === '\r');
	assert.ok(enter, 'Enter is pressed');
	assert.ok(enter.at >= placeholderAt, 'Enter only after "[Pasted text …]" (the old code pressed it 400 ms after the paste)');
	assert.equal(fake.written.map(w => w.data).join('').replace('\r', '').replace(/\x1b\[20[01]~/g, ''), prompt, 'the whole prompt was pasted, between the bracketed paste markers');
});

test('a small paste that the TUI does not mark as "Pasting…" gets Enter without a long wait', async () => {
	const fake = startFakePty();
	const startedAt = Date.now();
	await fake.proc.sendPrompt('oi');
	assert.equal(fake.written.at(-1)?.data, '\r');
	assert.ok(Date.now() - startedAt < 1000);
});

test('a turn cancelled while pasting does not get Enter', async () => {
	const fake = startFakePty();
	await fake.proc.sendPrompt('não envie', () => true);
	assert.equal(fake.written.some(w => w.data === '\r'), false);
});
