/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  Claude Code runs in one of two ways (`nova.agents.claudeCode.transport`): the ACP adapter (default)
 *  or the interactive CLI in a terminal (PTY). Its name in the chat says which one is configured:
 *  "Claude Code ACP" or "Claude Code PTY".
 *-------------------------------------------------------------------------------------------*/

import type { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';

const claudeCodeSessionType = 'nova-claude-code';
export const NOVA_CLAUDE_CODE_TRANSPORT_SETTING = 'nova.agents.claudeCode.transport';

/** The name a contributed chat session type shows in the chat; only Claude Code gets its transport appended. */
export function novaSessionDisplayName(type: string, displayName: string, configurationService: IConfigurationService): string {
	if (type !== claudeCodeSessionType) {
		return displayName;
	}
	const transport = configurationService.getValue<string>(NOVA_CLAUDE_CODE_TRANSPORT_SETTING);
	return `${displayName} ${transport === 'interactive-pty' ? 'PTY' : 'ACP'}`;
}
