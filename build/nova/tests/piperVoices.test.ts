/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  03/12/2026: a voz local Piper não baixava mais ("The downloaded file does not match the
 *  expected hash: .../pt_BR-faber-medium.onnx.json"). Causa: as vozes eram baixadas de `main`
 *  no Hugging Face (rhasspy/piper-voices) e, em novembro de 2026, as três vozes pt_BR foram
 *  retreinadas lá: todo arquivo mudou e nenhum hash fixado batia mais. Confere que o endereço das
 *  vozes aponta para um commit fixo (nunca uma branch) e que os hashes continuam os desse commit.
 *-------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.join(import.meta.dirname, '..', '..', '..');
const source = fs.readFileSync(path.join(root, 'src', 'vs', 'platform', 'novaTts', 'electron-main', 'novaTtsMainService.ts'), 'utf8');

test('Piper voices download from a pinned commit, not from a branch', () => {
	const revision = source.match(/const PIPER_VOICES_REVISION = '(?<revision>[^']+)';/)?.groups?.revision;
	assert.equal(revision, 'e7229f7d33a10e145e109b886d661984201ac3c4');
	assert.match(source, /const VOICES_BASE_URL = `https:\/\/huggingface\.co\/rhasspy\/piper-voices\/resolve\/\$\{PIPER_VOICES_REVISION\}\/pt\/pt_BR`;/);
	assert.doesNotMatch(source, /piper-voices\/resolve\/main\//);
});

test('the pinned hashes are the ones of that commit', () => {
	// Taken on 03/12/2026 from the Hugging Face API (LFS oid of each .onnx) and by downloading each .onnx.json at the commit.
	const hashes = [...source.matchAll(/(?<kind>onnx|json): '(?<sha>[0-9a-f]{64})'/g)].map(match => `${match.groups!.kind}:${match.groups!.sha}`);
	assert.deepEqual(hashes, [
		'onnx:858555e3a064209c57088fe6bd70c4c3dc54d03eaa00c45d5ecaf43a33f95aa7',
		'json:7e694de195ae3fc36dd732c445eb04fb49b649854893cb5506b978f0d50a1d6f',
		'onnx:765f0809a6ea9035d4a6d0d008dbf8876e68b2dd32029312672fa8f405bdb535',
		'json:5fe03aa3d4901880554905b12075713cd552598c8a350455a1ec73f8b4e6be19',
		'onnx:3a6f4c46355813c2b7bbc4d16b6d13d60ed72074b952a393baace82a7d0c94b5',
		'json:7bf8145b572b36806f5ce0f1d3322b6711975bc7d0473e8d36fced4a9ec0030d',
	]);
});
