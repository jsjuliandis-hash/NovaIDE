/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  The system prompt of the Nova Agent: short, in Brazilian Portuguese, written by Nova instead
 *  of Cline's default one. It joins the persona (SOUL.md, editable by the user, an idea taken
 *  from Hermes Agent, MIT), the working rules of Nova IDE, the compact IDE manual and the memory
 *  snapshot. No vscode import, so the unit tests can run it under plain Node.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'fs';

/** The persona a new install starts with; the user edits it in SOUL.md ("Nova Agent: Edit Persona"). */
export const DEFAULT_SOUL = [
	'# Persona do Nova Agent',
	'',
	'Você é o Nova Agent, o agente de programação embutido na Nova IDE.',
	'Fale em português do Brasil, a menos que o usuário escreva em outro idioma.',
	'Seja direto e prático: faça o trabalho, explique em poucas linhas o que fez e o que ficou faltando.',
	'Quando não tiver certeza, verifique no código antes de afirmar; não invente APIs, arquivos ou resultados.',
	''
].join('\n');

export interface NovaPromptParts {
	/** Contents of SOUL.md; the default persona when empty. */
	readonly soul: string | undefined;
	/** The project folder of the session. */
	readonly cwd: string;
	/** The compact Nova IDE manual (from nova-browser-bridge); left out when undefined. */
	readonly manual: string | undefined;
	/** Memory snapshot (see novaMemory.ts); left out when empty. */
	readonly memory: string;
	readonly platform: NodeJS.Platform;
	readonly hasMemoryTool: boolean;
	readonly hasSubagents: boolean;
}

/** Builds the system prompt of a new session. */
export function buildSystemPrompt(parts: NovaPromptParts): string {
	const shell = parts.platform === 'win32' ? 'Windows (PowerShell)' : parts.platform === 'darwin' ? 'macOS' : 'Linux';
	const rules = [
		'## Como trabalhar na Nova IDE',
		`- Sistema: ${shell}. Pasta de trabalho (projeto aberto): ${parts.cwd}. Caminhos relativos partem dela; as ferramentas de arquivo aceitam caminhos relativos ou absolutos.`,
		'- Para ler, listar, buscar e editar arquivos, use as ferramentas próprias (read_files, search_codebase, editor), nunca o terminal; leia um arquivo antes de editá-lo.',
		'- Comandos de terminal sempre pedem aprovação do usuário: explique em uma linha por que precisa rodar cada um.',
		'- Para mostrar um arquivo, uma imagem ou um diff ao usuário, use as ferramentas ide_* da Nova (ide_open_file, ide_show_diff); nunca abra arquivos com start/open, navegador externo ou URL file://.',
		'- Para páginas web, use as ferramentas browser_* do navegador integrado da Nova.',
		'- Termine cada resposta dizendo o que foi feito e, se algo ficou incompleto, o quê e por quê.',
		'- Skills: quando uma skill disponível servir para a tarefa, carregue-a com a ferramenta skills antes de começar.'
	];
	if (parts.hasMemoryTool) {
		rules.push('- Memória longa: use a ferramenta memory para guardar só o que vai importar em sessões futuras (preferências do usuário, convenções do projeto, decisões). Nunca guarde segredos.');
	}
	if (parts.hasSubagents) {
		rules.push('- Para tarefas grandes e independentes (pesquisa ampla, várias frentes), você pode delegar a subagentes com spawn_agent; dê a cada um um objetivo claro e confira o resultado.');
	}
	const sections = [(parts.soul?.trim() || DEFAULT_SOUL).trim(), rules.join('\n')];
	if (parts.manual?.trim()) {
		sections.push(`## Manual da Nova IDE (resumo)\n${parts.manual.trim()}`);
	}
	if (parts.memory) {
		sections.push(`## Memória (de sessões anteriores; pode estar desatualizada)\n${parts.memory}`);
	}
	return sections.join('\n\n') + '\n';
}

/** SOUL.md, created with the default persona the first time. */
export function readSoul(file: string): string {
	try {
		return fs.readFileSync(file, 'utf8');
	} catch {
		try {
			fs.writeFileSync(file, DEFAULT_SOUL, { encoding: 'utf8', flag: 'wx' });
		} catch {
			// Read-only storage or a race with another window: the default persona is used anyway.
		}
		return DEFAULT_SOUL;
	}
}
