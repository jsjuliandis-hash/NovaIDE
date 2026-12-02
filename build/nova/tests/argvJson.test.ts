/*---------------------------------------------------------------------------------------------
 *  Nova IDE — test bank: argv.json written by the installer and edited by the IDE.
 *
 *  Bug of v0.2.0: the installer wrote argv.json ending in "}" + CRLF; on the first start the IDE
 *  cut the last two characters before adding the crash reporter keys, so the object was closed
 *  early ("}," in the middle, a "}" left at the end) and the IDE reported that argv.json had errors.
 *
 *  These tests read the strings the installer really writes from build/win32/code.iss, run the
 *  first start of the IDE on them (src/vs/code/electron-main/novaArgv.ts) and parse the result
 *  with the IDE's own parser (src/vs/base/common/jsonc.ts), for LF and CRLF files alike.
 *-------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { appendArgvProperties } from '../../../src/vs/code/electron-main/novaArgv.ts';
import { parse } from '../../../src/vs/base/common/jsonc.ts';

const root = path.join(import.meta.dirname, '..', '..', '..');
const codeIss = fs.readFileSync(path.join(root, 'build', 'win32', 'code.iss'), 'utf8');

/** The lines app.ts (updateCrashReporterEnablement) adds on the first start. */
const CRASH_REPORTER_LINES = [
	'',
	'	// Allows to disable crash reporting.',
	'	// Should restart the app if the value is changed.',
	'	"enable-crash-reporter": true,',
	'',
	'	// Unique id used for correlating crash reports sent from this instance.',
	'	// Do not edit this value.',
	'	"crash-reporter-id": "00000000-0000-0000-0000-000000000000"',
	'}'
];

/** What the IDE does with argv.json on its first start. */
function firstStart(argv: string): string {
	return appendArgvProperties(argv, CRASH_REPORTER_LINES);
}

/** The argv.json created by the IDE itself when there is none (src/main.ts, createDefaultArgvConfigSync). */
const IDE_DEFAULT_ARGV = [
	'// This configuration file allows you to pass permanent command line arguments to VS Code.',
	'// NOTE: Changing this file requires a restart of VS Code.',
	'{',
	'	// Use software rendering instead of hardware accelerated rendering.',
	'	// "disable-hardware-acceleration": true',
	'}'
].join('\n');

/** The file the v0.2.0 installer wrote (CRLF and a line break after the "}"). */
const V020_INSTALLER_ARGV = '{\r\n\t"locale": "pt-br"\r\n}\r\n';

/** Body of a Pascal procedure of code.iss, up to its closing "end;" at the start of a line. */
function pascalProcedure(name: string): string {
	const start = codeIss.indexOf(`procedure ${name}(`);
	assert.ok(start >= 0, `procedure ${name} not found in code.iss`);
	const end = codeIss.indexOf('\nend;', start);
	return codeIss.substring(start, end);
}

/** Evaluates a Pascal string expression of code.iss: 'text' (with '' as a quote), #13/#10 and variables, joined by "+". */
function pascalString(expression: string, variables: Record<string, string>): string {
	// "+" is optional between parts: Pascal also joins character codes written side by side (#13#10).
	const token = /\s*(?:'(?<text>(?:[^']|'')*)'|#(?<code>\d+)|(?<name>[A-Za-z_]\w*))\s*\+?/y;
	let result = '';
	while (token.lastIndex < expression.length) {
		const match = token.exec(expression);
		assert.ok(match?.groups, `cannot read the Pascal expression: ${expression}`);
		const { text, code, name } = match.groups;
		if (text !== undefined) {
			result += text.replace(/''/g, '\'');
		} else if (code !== undefined) {
			result += String.fromCharCode(Number(code));
		} else {
			assert.ok(name in variables, `unknown variable ${name} in: ${expression}`);
			result += variables[name];
		}
	}
	return result;
}

function capture(body: string, pattern: RegExp, what: string): string {
	const match = pattern.exec(body);
	assert.ok(match, `${what} not found in code.iss (the test must follow the installer code)`);
	return match[1];
}

const writeArgvLocale = pascalProcedure('WriteArgvLocale');
const repairArgvJson = pascalProcedure('RepairArgvJson');

/** argv.json created by the installer when there is none (first install). */
function installerNewFile(locale: string): string {
	return pascalString(capture(writeArgvLocale, /SaveStringToFile\(GetArgvJsonPath\(\), ('.*'), False\);/, 'the new argv.json of WriteArgvLocale'), { Locale: locale });
}

/** argv.json rewritten by the installer when the existing file has no "{". */
function installerNoObject(locale: string): string {
	return pascalString(capture(writeArgvLocale, /Content := ('\{'.*)$/m, 'the "no {" branch of WriteArgvLocale'), { Locale: locale });
}

/** "locale" added by the installer to an existing argv.json without that key. */
function installerInsert(existing: string, locale: string): string {
	const inserted = pascalString(capture(writeArgvLocale, /Insert\((.*), Content, P \+ 1\);/, 'the Insert of WriteArgvLocale'), { Locale: locale });
	const brace = existing.indexOf('{');
	return existing.substring(0, brace + 1) + inserted + existing.substring(brace + 1);
}

/** The repair of RepairArgvJson (StringChangeEx replaces every occurrence). */
function installerRepair(content: string): string {
	const match = /StringChangeEx\(Content, (.*?), (.*?), True\)/.exec(repairArgvJson);
	assert.ok(match, 'the StringChangeEx of RepairArgvJson not found in code.iss');
	return content.split(pascalString(match[1], {})).join(pascalString(match[2], {}));
}

function withEol(text: string, eol: string, trailing: boolean): string {
	const converted = text.replace(/\r\n/g, '\n').replace(/\n/g, eol);
	return trailing ? converted.replace(/\s*$/, '') + eol : converted.replace(/\s*$/, '');
}

function assertValidAfterFirstStart(argv: string, expected: Record<string, unknown>, label: string): void {
	const result = firstStart(argv);
	let parsed: Record<string, unknown>;
	try {
		parsed = parse<Record<string, unknown>>(result);
	} catch (error) {
		assert.fail(`${label}: argv.json invalid after the first start (${error})\n${JSON.stringify(result)}`);
	}
	assert.deepEqual(parsed, { ...expected, 'enable-crash-reporter': true, 'crash-reporter-id': '00000000-0000-0000-0000-000000000000' }, label);
}

test('the installer writes a new argv.json that stays valid after the first start of the IDE', () => {
	for (const locale of ['pt-br', 'en']) {
		assertValidAfterFirstStart(installerNewFile(locale), { locale }, `new file (${locale})`);
		assertValidAfterFirstStart(installerNoObject(locale), { locale }, `file without "{" (${locale})`);
	}
});

test('the installer writes the new argv.json with LF and nothing after the last "}", like the IDE', () => {
	const written = installerNewFile('pt-br');
	assert.ok(!written.includes('\r'), `CR in the new argv.json: ${JSON.stringify(written)}`);
	assert.ok(written.endsWith('}'), `text after the last "}": ${JSON.stringify(written)}`);
});

test('the first start keeps argv.json valid with LF, CRLF, with and without a line break at the end', () => {
	const files: { name: string; text: string; expected: Record<string, unknown> }[] = [
		{ name: 'installer', text: '{\n\t"locale": "pt-br"\n}', expected: { locale: 'pt-br' } },
		{ name: 'IDE default', text: IDE_DEFAULT_ARGV, expected: {} },
		{ name: 'installer + IDE default', text: installerInsert(IDE_DEFAULT_ARGV, 'pt-br'), expected: { locale: 'pt-br' } },
		{ name: 'two keys', text: '{\n\t"locale": "en",\n\t"disable-hardware-acceleration": true\n}', expected: { locale: 'en', 'disable-hardware-acceleration': true } },
		{ name: 'empty object', text: '{\n}', expected: {} },
	];
	for (const file of files) {
		for (const [eolName, eol] of [['LF', '\n'], ['CRLF', '\r\n']]) {
			for (const trailing of [false, true]) {
				assertValidAfterFirstStart(withEol(file.text, eol, trailing), file.expected, `${file.name}, ${eolName}, ${trailing ? 'with' : 'without'} line break at the end`);
			}
		}
	}
});

test('the file of the v0.2.0 installer stays valid after the first start (the reported bug)', () => {
	assertValidAfterFirstStart(V020_INSTALLER_ARGV, { locale: 'pt-br' }, 'v0.2.0 installer file');
});

test('the installer repairs the argv.json broken by v0.2.0 and leaves valid files as they are', () => {
	// What the upstream code (cut of the last two characters) made of the v0.2.0 file.
	const broken = V020_INSTALLER_ARGV.substring(0, V020_INSTALLER_ARGV.length - 2).concat(',\n', CRASH_REPORTER_LINES.join('\n'));
	assert.throws(() => parse(broken), 'the fixture should reproduce the broken file');
	assert.deepEqual(parse(installerRepair(broken)), { locale: 'pt-br', 'enable-crash-reporter': true, 'crash-reporter-id': '00000000-0000-0000-0000-000000000000' });

	for (const valid of [firstStart(installerNewFile('pt-br')), firstStart(V020_INSTALLER_ARGV), withEol(firstStart(IDE_DEFAULT_ARGV), '\r\n', true)]) {
		assert.equal(installerRepair(valid), valid, `the repair changed a valid file: ${JSON.stringify(valid)}`);
	}
});
