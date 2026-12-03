/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Unit tests of the Nova Agent features that run without vscode: scheduled tasks, the persona
 *  and memory brought over from the old agent (Cline SDK, removed on 2026-12-03).
 *  Run: node --test "out/test/*.test.js"
 *-------------------------------------------------------------------------------------------*/

import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { cronMatches, formatScheduleSpec, nativeChatMode, nextRun, parseScheduleSpec, runsInThisWindow } from '../nativeAgent/cronSchedule';
import { isEditedSoul, memoryNotes, migrateOldAgentData, nativeMemoryFolder, PERSONA_FILE_NAME, personaContent, promptsFolder } from '../nativeAgent/novaAgentFeatures';

test('scheduled tasks: spec files and cron expressions', () => {
	const spec = parseScheduleSpec('revisao', formatScheduleSpec({ title: 'Revisão "semanal"', schedule: '0 9 * * 1-5', prompt: 'Revise as dependências.', workspace: 'D:/proj', model: undefined, mode: 'acceptEdits', enabled: true }));
	assert.deepStrictEqual(spec, { id: 'revisao', title: 'Revisão \'semanal\'', schedule: '0 9 * * 1-5', prompt: 'Revise as dependências.', workspace: 'D:/proj', model: undefined, mode: 'acceptEdits', enabled: true });
	assert.strictEqual(parseScheduleSpec('x', '---\nschedule: 61 * * * *\n---\nfaça').error, 'invalid schedule field "61"');
	assert.strictEqual(parseScheduleSpec('x', '---\nschedule: "@daily"\nmode: yolo\n---\nfaça').mode, 'plan', 'unknown modes fall back to plan');
	const monday9 = new Date(2026, 11, 7, 9, 0); // Monday
	assert.ok(cronMatches('0 9 * * 1-5', monday9));
	assert.ok(!cronMatches('0 9 * * 1-5', new Date(2026, 11, 6, 9, 0)), 'not on Sunday');
	assert.ok(cronMatches('*/15 * * * *', new Date(2026, 11, 6, 3, 45)));
	assert.ok(cronMatches('0 0 1 * sun', new Date(2026, 10, 1, 0, 0)), 'day of month OR weekday when both are set');
	assert.deepStrictEqual(nextRun('30 7 * * *', new Date(2026, 11, 2, 8, 0)), new Date(2026, 11, 3, 7, 30));
});

test('scheduled tasks run in the native chat: plan reads, the rest is Agent; a folder task only where it is open', () => {
	assert.deepStrictEqual(['plan', 'acceptEdits', 'default'].map(nativeChatMode), ['Plan', 'Agent', 'Agent']);
	assert.strictEqual(runsInThisWindow('D:/proj', ['d:\\proj\\']), true);
	assert.strictEqual(runsInThisWindow('D:/proj', ['D:\\outro']), false);
	assert.strictEqual(runsInThisWindow(undefined, ['D:\\outro']), true);
	assert.strictEqual(runsInThisWindow(undefined, []), false, 'a window with no folder does not run tasks');
});

test('persona file and memory notes of the native agent', () => {
	const storage = path.join('C:', 'u', 'User', 'globalStorage', 'nova-ide.nova-agent-bridge');
	assert.strictEqual(promptsFolder(storage), path.join('C:', 'u', 'User', 'prompts'));
	assert.strictEqual(nativeMemoryFolder(storage), path.join('C:', 'u', 'User', 'globalStorage', 'github.copilot-chat', 'memory-tool', 'memories'));
	assert.match(personaContent('Fale como pirata.'), /^---\nname: Persona do Nova Agent\n[\s\S]*applyTo: '\*\*'\n---\nFale como pirata\.\n$/);
	const oldDefault = '# Persona do Nova Agent\n\nVocê é o Nova Agent, o agente de programação embutido na Nova IDE.\nFale em português do Brasil, a menos que o usuário escreva em outro idioma.\nSeja direto.\nVerifique antes.\n';
	assert.deepStrictEqual([isEditedSoul(oldDefault), isEditedSoul(`${oldDefault}Use sempre tabs.\n`), isEditedSoul('Sou o Jarvis.')], [false, true, true]);
	assert.strictEqual(memoryNotes('Sobre o usuário', 'Prefere pt-BR\n§\nUsa\nWindows\n§\n'), '# Sobre o usuário\n\n- Prefere pt-BR\n- Usa Windows\n');
	assert.strictEqual(memoryNotes('x', '  \n'), undefined);
});

test('the old agent\'s persona and memory are brought over once, never overwriting', () => {
	const root = fs.mkdtempSync(path.join(process.env.NOVA_TEST_TMP ?? os.tmpdir(), 'nova-migrate-'));
	try {
		const storage = path.join(root, 'User', 'globalStorage', 'nova-ide.nova-agent-bridge');
		const old = path.join(storage, 'nova-agent');
		fs.mkdirSync(path.join(old, 'memory'), { recursive: true });
		fs.writeFileSync(path.join(old, 'SOUL.md'), 'Sou o Jarvis.');
		fs.writeFileSync(path.join(old, 'memory', 'MEMORY.md'), 'O projeto usa tabs');
		fs.writeFileSync(path.join(old, 'memory', 'USER.md'), '');
		const first = migrateOldAgentData(old, storage);
		const persona = path.join(root, 'User', 'prompts', PERSONA_FILE_NAME);
		const learned = path.join(nativeMemoryFolder(storage), 'nova-agent-aprendizados.md');
		assert.deepStrictEqual(first, { persona, memories: [learned] });
		assert.match(fs.readFileSync(persona, 'utf8'), /Sou o Jarvis\./);
		assert.strictEqual(fs.readFileSync(learned, 'utf8'), '# O que o Nova Agent aprendeu\n\n- O projeto usa tabs\n');
		fs.writeFileSync(persona, 'editado pelo usuário');
		assert.deepStrictEqual(migrateOldAgentData(old, storage), { persona: undefined, memories: [] });
		assert.strictEqual(fs.readFileSync(persona, 'utf8'), 'editado pelo usuário');
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
