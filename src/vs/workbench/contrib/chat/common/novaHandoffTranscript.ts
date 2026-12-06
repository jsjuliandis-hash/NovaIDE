/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  "Continue In" a chat tab: the conversation of one agent, written as text for another agent.
 *  No imports, so the Nova test bank (build/nova/tests) loads this file directly.
 *-------------------------------------------------------------------------------------------*/

/** Id of the attachment that carries the conversation; the ACP bridge sends it whole (extensions/nova-agent-bridge). */
export const NOVA_HANDOFF_ATTACHMENT_ID = 'nova.handoff';

/** Most characters of conversation handed over (about 50k tokens); older turns go first when it is longer. */
export const NOVA_HANDOFF_MAX_CHARS = 200_000;

/** One turn of the chat: what the user sent and what the agent answered (its text and one line per tool it used). */
export interface INovaHandoffTurn {
	readonly user: string;
	readonly attachments: readonly string[];
	readonly response: string;
	readonly error?: string;
}

export interface INovaHandoffTranscript {
	readonly text: string;
	/** Turns in the text. */
	readonly turns: number;
	/** Older turns left out to stay under the limit. */
	readonly omitted: number;
}

function turnText(turn: INovaHandoffTurn, agentLabel: string): string {
	const user = turn.attachments.length ? `${turn.user}\n\n(attached: ${turn.attachments.join(', ')})` : turn.user;
	const response = [turn.response.trim(), turn.error ? `[error: ${turn.error}]` : ''].filter(Boolean).join('\n\n') || '(no answer)';
	return `### User\n\n${user.trim()}\n\n### ${agentLabel}\n\n${response}`;
}

/**
 * The conversation as text. When it is longer than `maxChars`, the first turn (usually the task) stays and the
 * oldest turns after it are left out, with a line saying how many.
 */
export function novaHandoffTranscript(turns: readonly INovaHandoffTurn[], agentLabel: string, maxChars = NOVA_HANDOFF_MAX_CHARS): INovaHandoffTranscript {
	const texts = turns.map(turn => turnText(turn, agentLabel));
	const total = texts.reduce((sum, text) => sum + text.length + 2, 0);
	if (total <= maxChars || texts.length < 2) {
		return { text: texts.join('\n\n'), turns: texts.length, omitted: 0 };
	}
	const first = texts[0];
	const kept: string[] = [];
	let size = first.length;
	for (let i = texts.length - 1; i > 0; i--) {
		if (size + texts[i].length + 2 > maxChars && kept.length) {
			break;
		}
		kept.unshift(texts[i]);
		size += texts[i].length + 2;
	}
	const omitted = texts.length - 1 - kept.length;
	const parts = omitted ? [first, `(${omitted} earlier turns left out)`, ...kept] : [first, ...kept];
	return { text: parts.join('\n\n'), turns: kept.length + 1, omitted };
}

/** What the next agent reads before the conversation (the attachment's description). */
export function novaHandoffDescription(agentLabel: string): string {
	return `The user switched agents. This is the conversation they had with ${agentLabel} in Nova IDE (user messages, its answers and the tools it used; tool output and reasoning are not included). Continue from where it stopped; read files again when you need details.`;
}
