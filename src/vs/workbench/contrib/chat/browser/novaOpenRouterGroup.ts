/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  The key that the OpenRouter app login returns ("Criar conta grátis" in the model picker, see
 *  extensions/copilot/src/extension/byok/vscode-node/novaOpenRouterSignIn.ts) becomes the "OpenRouter"
 *  model group. The key goes to the SecretStorage like any key the user types in "Add Models".
 *  Keys of the removed NVIDIA/OpenRouter agent sessions are brought into "Add Models" the same way.
 *-------------------------------------------------------------------------------------------*/

import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILanguageModelsService } from '../common/languageModels.js';
import { ILanguageModelsConfigurationService, ILanguageModelsProviderGroup } from '../common/languageModelsConfiguration.js';

export const NOVA_ADD_OPENROUTER_GROUP_COMMAND = '_nova.chat.addOpenRouterGroup';
/** The command of the native agent extension that runs the OpenRouter app login. */
export const NOVA_OPENROUTER_SIGN_IN_COMMAND = 'nova.agent.openRouter.signIn';

const openRouterVendor = 'openrouter';
const groupName = 'OpenRouter';

/** Nova's own group, replaced by a new login; groups the user named differently are never touched. */
export function novaFindOpenRouterGroup(groups: readonly ILanguageModelsProviderGroup[]): ILanguageModelsProviderGroup | undefined {
	return groups.find(group => group.vendor === openRouterVendor && group.name === groupName);
}

CommandsRegistry.registerCommand(NOVA_ADD_OPENROUTER_GROUP_COMMAND, async (accessor: ServicesAccessor, key: unknown) => {
	if (typeof key !== 'string' || !key.trim()) {
		return;
	}
	const languageModelsService = accessor.get(ILanguageModelsService);
	const configurationService = accessor.get(ILanguageModelsConfigurationService);
	await configurationService.whenReady;
	if (novaFindOpenRouterGroup(configurationService.getLanguageModelsProviderGroups())) {
		// a new login replaces the old key (and deletes it from the SecretStorage)
		await languageModelsService.removeLanguageModelsProviderGroup(openRouterVendor, groupName);
	}
	await languageModelsService.addLanguageModelsProviderGroup(groupName, openRouterVendor, { apiKey: key.trim() });
});

/** Brings an API key kept by the old NVIDIA/OpenRouter agent sessions (nova-agent-bridge) into "Add Models", once. */
export const NOVA_ADD_API_KEY_GROUP_COMMAND = '_nova.chat.addApiKeyGroup';
const novaKeyGroupNames: Readonly<Record<string, string>> = { openrouter: groupName, nvidia: 'NVIDIA' };

/**
 * Adds the group unless the user already has one of that vendor (a key added by hand or by the login wins).
 * Returns whether a group was added.
 */
CommandsRegistry.registerCommand(NOVA_ADD_API_KEY_GROUP_COMMAND, async (accessor: ServicesAccessor, vendor: unknown, key: unknown): Promise<boolean> => {
	const name = typeof vendor === 'string' ? novaKeyGroupNames[vendor] : undefined;
	if (!name || typeof vendor !== 'string' || typeof key !== 'string' || !key.trim()) {
		return false;
	}
	const languageModelsService = accessor.get(ILanguageModelsService);
	const configurationService = accessor.get(ILanguageModelsConfigurationService);
	await configurationService.whenReady;
	if (configurationService.getLanguageModelsProviderGroups().some(group => group.vendor === vendor)) {
		return false;
	}
	await languageModelsService.addLanguageModelsProviderGroup(name, vendor, { apiKey: key.trim() });
	return true;
});
