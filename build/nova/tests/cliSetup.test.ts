/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  06/12/2026: no Chat, um agente cuja CLI não está instalada mostra o botão "Instalar" na tela
 *  vazia; a ponte instala a CLI com "npm install -g" e abre o login num terminal. Confere que todo
 *  agente da ponte tem como ser instalado, que o pacote de cada CLI é o mesmo do requirements.txt
 *  (a lista existe nos dois lugares) e que o Chat chama os comandos que a ponte registra.
 *-------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const cliSetup = read('extensions', 'nova-agent-bridge', 'src', 'cliSetup.ts');
const setups = new Map([...cliSetup.matchAll(/'(?<type>nova-[a-z-]+)': \{\s*executable: '(?<executable>[^']+)',\s*npmPackage: '(?<npmPackage>[^']+)'/g)]
	.map(match => [match.groups!.type, { executable: match.groups!.executable, npmPackage: match.groups!.npmPackage }]));

test('every agent of the bridge can be installed from the Chat', () => {
	const extension = read('extensions', 'nova-agent-bridge', 'src', 'extension.ts');
	const agents = [...extension.matchAll(/type: '(?<type>nova-[a-z-]+)'/g)].map(match => match.groups!.type).sort();
	assert.deepEqual([...setups.keys()].sort(), agents);
});

test('the npm packages are the same as in requirements.txt', () => {
	const optional = new Map(read('requirements.txt').split(/\r?\n/)
		.map(line => line.split('|').map(field => field.trim()))
		.filter(fields => fields[0] === 'opcional' && fields[3] === 'npm')
		.map(fields => [fields[2], fields[4]]));
	for (const { executable, npmPackage } of setups.values()) {
		assert.equal(optional.get(executable), npmPackage, executable);
	}
});

test('the Chat calls the commands the bridge registers', () => {
	const chat = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'novaCliSetup.ts');
	const called = [...chat.matchAll(/'(?<id>novaAgentBridge\.cli\.[a-zA-Z]+)'/g)].map(match => match.groups!.id).sort();
	const registered = [...cliSetup.matchAll(/registerCommand\('(?<id>novaAgentBridge\.cli\.[a-zA-Z]+)'/g)].map(match => match.groups!.id).sort();
	assert.deepEqual([...new Set(called)], registered);
});
