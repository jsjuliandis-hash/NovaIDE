/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  08/12/2026: na página "Dependências Obrigatórias" do instalador, ao instalar o FFmpeg (ou o
 *  Node.js e o Git) a barra não andava: o winget rodava com Exec(..., ewWaitUntilTerminated), que
 *  trava a janela inteira (a barra "marquee" também) e parecia que nada acontecia. Agora o winget
 *  roda sem bloquear, a saída dele vai para um arquivo e a barra segue os marcos que ele escreve
 *  (pacote achado, download, hash conferido, instalação), com o tamanho do arquivo baixado.
 *  Confere no code.iss real que o winget não volta a travar a janela e que os marcos continuam lá.
 *-------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.join(import.meta.dirname, '..', '..', '..');
const iss = fs.readFileSync(path.join(root, 'build', 'win32', 'code.iss'), 'utf8');
const messages = (language: string) => fs.readFileSync(path.join(root, 'build', 'win32', 'i18n', `messages.${language}.isl`), 'utf8');

/** Body of a Pascal procedure of code.iss, up to its closing "end;" at the start of a line. */
function body(name: string): string {
	const start = iss.search(new RegExp(`^procedure ${name}\\(`, 'm'));
	assert.ok(start >= 0, `procedure ${name} not found in code.iss`);
	return iss.slice(start, iss.indexOf('\nend;', start));
}

test('winget runs without freezing the installer window, and the bar follows its checkpoints', () => {
	const run = body('NovaRunWinget');
	assert.match(run, /Exec\(ExpandConstant\('\{cmd\}'\), [\s\S]*?ewNoWait, Code\)/);
	const page = iss.slice(iss.indexOf('// NOVA: required dependencies page'), iss.indexOf('// Whether the language page applies'));
	assert.doesNotMatch(page.replace(/\/\/.*$/gm, ''), /ewWaitUntilTerminated/);
	// The loop moves the bar (SetProgress also repaints the wizard) until cmd writes the exit code.
	assert.match(run, /while not FileExists\(DoneFile\) do begin[\s\S]*Progress\.SetProgress\([\s\S]*Sleep\(/);
	// The log is read through a copy: cmd keeps it open for writing.
	assert.match(body('NovaReadWingetLog'), /FileCopy\(LogFile, LogFile \+ '\.read', False\)/);
	// The download size comes from the file itself, not from the folder listing.
	const downloaded = iss.slice(iss.indexOf('function NovaDownloadedBytes('), iss.indexOf('procedure NovaReadWingetLog('));
	assert.match(downloaded, /FileSize64\(/);
	assert.match(body('NovaInstallMissingDeps'), /NovaRunWinget\(Progress, Winget, i, /);
});

test('every package of the page has a size and an install time for the bar, and every step has its text', () => {
	const create = body('NovaCreateDepsPage');
	const last = Number(/NovaDepLast = (?<last>\d+);/.exec(iss)!.groups!.last);
	for (let i = 0; i <= last; i++) {
		assert.match(create, new RegExp(`NovaDepSizeMb\\[${i}\\] := \\d+;`), `size of package ${i}`);
		assert.match(create, new RegExp(`NovaDepInstallSecs\\[${i}\\] := \\d+;`), `install time of package ${i}`);
	}
	const used = [...new Set([...iss.matchAll(/CustomMessage\('(?<id>NovaDepsStep\w+)'\)/g)].map(match => match.groups!.id))].sort();
	assert.deepEqual(used, ['NovaDepsStepChecking', 'NovaDepsStepDownloading', 'NovaDepsStepDownloadingMb', 'NovaDepsStepInstalling', 'NovaDepsStepPreparing']);
	for (const language of ['pt-br', 'en']) {
		for (const id of used) {
			assert.match(messages(language), new RegExp(`^${id}=.+$`, 'm'), `${id} in messages.${language}.isl`);
		}
	}
});
