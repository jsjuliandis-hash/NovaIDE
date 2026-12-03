/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  The Nova Agent's own features on top of the native agent of the Chat (extensions/copilot):
 *  - persona: `nova-persona.instructions.md` in the user's prompts folder (`applyTo: '**'`), which
 *    the native agent reads with every request; the built-in rules stay in media/nova-agent.instructions.md;
 *  - memory: the native memory tool (`/memories/`), kept in the native agent's storage;
 *  - skills: the Customizations editor of the Chat;
 *  - scheduled tasks (novaSchedules.ts).
 *  It also brings over, once, what the old Nova Agent (Cline SDK, until 2026-12) kept in its folder:
 *  the edited persona (SOUL.md) and the memory (MEMORY.md, USER.md). Nothing there is deleted.
 *  The pure helpers have no vscode import, so the unit tests can run them under plain Node.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';

export const PERSONA_FILE_NAME = 'nova-persona.instructions.md';
/** Folder of the native agent's user memories, relative to the globalStorage folder of all extensions. */
const NATIVE_MEMORY_PATH = ['github.copilot-chat', 'memory-tool', 'memories'];
/** Separator of the entries in the old MEMORY.md and USER.md. */
const OLD_ENTRY_SEPARATOR = /\r?\n§\r?\n/;
/** The persona the old agent wrote to SOUL.md when the user had not edited it. */
const OLD_DEFAULT_SOUL_FIRST_LINE = 'Você é o Nova Agent, o agente de programação embutido na Nova IDE.';

/** The user's prompts folder of this profile: `<profile>/prompts`, next to `<profile>/globalStorage`. */
export function promptsFolder(globalStorageFolder: string): string {
	return path.join(path.dirname(path.dirname(globalStorageFolder)), 'prompts');
}

/** The native agent's user memory folder (`/memories/` of its memory tool). */
export function nativeMemoryFolder(globalStorageFolder: string): string {
	return path.join(path.dirname(globalStorageFolder), ...NATIVE_MEMORY_PATH);
}

/** Text of the persona file; `soul` is a persona the user wrote for the old agent, if any. */
export function personaContent(soul?: string): string {
	const body = soul?.trim() || [
		'# Minha persona do Nova Agent',
		'',
		'Escreva aqui como o Nova Agent deve falar e trabalhar com você: tom, idioma, o que evitar.',
		'Vale para todos os chats do Nova Agent, a partir da próxima mensagem.',
		'As regras da Nova IDE (ferramentas, terminal, navegador) já vêm embutidas e continuam valendo.',
	].join('\n');
	return [
		'---',
		'name: Persona do Nova Agent',
		'description: Como o Nova Agent fala e trabalha com este usuário.',
		'applyTo: \'**\'',
		'---',
		body,
		''
	].join('\n');
}

/** Whether a SOUL.md of the old agent was edited by the user (the default one is not worth bringing over). */
export function isEditedSoul(soul: string): boolean {
	const lines = soul.replace(/\r\n/g, '\n').split('\n').map(line => line.trim()).filter(Boolean);
	return lines.length > 0 && !(lines[0] === '# Persona do Nova Agent' && lines[1] === OLD_DEFAULT_SOUL_FIRST_LINE && lines.length <= 5);
}

/** The entries of an old MEMORY.md or USER.md as a markdown list. */
export function memoryNotes(title: string, raw: string): string | undefined {
	const entries = raw.split(OLD_ENTRY_SEPARATOR).map(entry => entry.trim().replace(/\s*\r?\n\s*/g, ' ')).filter(Boolean);
	return entries.length ? `# ${title}\n\n${entries.map(entry => `- ${entry}`).join('\n')}\n` : undefined;
}

export interface MigrationResult {
	readonly persona?: string;
	readonly memories: readonly string[];
}

/**
 * Brings the old agent's persona and memory into the native agent's folders. Never overwrites a file that
 * already exists, so running it twice does nothing the second time.
 */
export function migrateOldAgentData(oldDataDir: string, globalStorageFolder: string): MigrationResult {
	const memories: string[] = [];
	let persona: string | undefined;
	const soul = readIfExists(path.join(oldDataDir, 'SOUL.md'));
	if (soul && isEditedSoul(soul)) {
		const target = path.join(promptsFolder(globalStorageFolder), PERSONA_FILE_NAME);
		if (writeIfMissing(target, personaContent(soul))) {
			persona = target;
		}
	}
	const sources: readonly [string, string, string][] = [
		['MEMORY.md', 'nova-agent-aprendizados.md', 'O que o Nova Agent aprendeu'],
		['USER.md', 'nova-agent-sobre-voce.md', 'Sobre o usuário'],
	];
	for (const [source, target, title] of sources) {
		const raw = readIfExists(path.join(oldDataDir, 'memory', source));
		const notes = raw && memoryNotes(title, raw);
		const file = path.join(nativeMemoryFolder(globalStorageFolder), target);
		if (notes && writeIfMissing(file, notes)) {
			memories.push(file);
		}
	}
	return { persona, memories };
}

function readIfExists(file: string): string | undefined {
	try {
		return fs.readFileSync(file, 'utf8');
	} catch {
		return undefined;
	}
}

/** Creates the file with `content` unless it exists; true when it was written. */
export function writeIfMissing(file: string, content: string): boolean {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	try {
		fs.writeFileSync(file, content, { encoding: 'utf8', flag: 'wx' });
		return true;
	} catch {
		return false;
	}
}
