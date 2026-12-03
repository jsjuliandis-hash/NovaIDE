/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  Local model servers (llama.cpp, Ollama, LM Studio...) become "Local (host)" groups of the Custom
 *  Endpoint vendor without the user typing anything. The native agent extension probes the servers
 *  listed in `nova.agents.novaAgent.localEndpoints` (the workbench cannot fetch http: under its CSP)
 *  and hands what it found to this command.
 *-------------------------------------------------------------------------------------------*/

import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILanguageModelsService } from '../common/languageModels.js';
import { ILanguageModelsConfigurationService, ILanguageModelsProviderGroup } from '../common/languageModelsConfiguration.js';

export const NOVA_SYNC_LOCAL_MODEL_GROUPS_COMMAND = '_nova.chat.syncLocalModelGroups';

const customEndpointVendor = 'customendpoint';

/** One model a local server reported. */
export interface INovaLocalModel {
	readonly id: string;
	readonly contextWindow: number;
	readonly vision: boolean;
}

/** A local server that answered, with its models. */
export interface INovaLocalEndpoint {
	readonly baseUrl: string;
	readonly models: readonly INovaLocalModel[];
}

interface ICustomEndpointModel {
	readonly id: string;
	readonly url?: string;
	readonly [key: string]: unknown;
}

/** `http://127.0.0.1:2021/v1/` and `http://127.0.0.1:2021/v1` are the same server. */
export function novaNormalizeBaseUrl(url: string): string {
	return url.trim().replace(/\/+$/, '').toLowerCase();
}

/** The name of the group Nova creates for a server, e.g. "Local (127.0.0.1:2021)". */
export function novaLocalGroupName(baseUrl: string): string {
	try {
		return `Local (${new URL(baseUrl).host})`;
	} catch {
		return `Local (${baseUrl})`;
	}
}

/** The Custom Endpoint model entry for a model a local server reported; output gets a quarter of the window, at most 8k. */
export function novaLocalModelEntry(baseUrl: string, model: INovaLocalModel): ICustomEndpointModel {
	const contextWindow = Math.max(4096, Math.floor(model.contextWindow));
	const maxOutputTokens = Math.min(8192, Math.floor(contextWindow / 4));
	return {
		id: model.id,
		name: model.id,
		url: baseUrl,
		toolCalling: true,
		vision: model.vision,
		maxInputTokens: contextWindow - maxOutputTokens,
		maxOutputTokens
	};
}

function groupModels(group: ILanguageModelsProviderGroup): readonly ICustomEndpointModel[] {
	return Array.isArray(group.models) ? group.models as ICustomEndpointModel[] : [];
}

/**
 * What to do with one server: `skip` when the user already has a group of their own for it (Nova never
 * touches it), `add` when there is no group yet, `update` when Nova's group lists other models now
 * (the entries of models that stay are kept, with any change the user made to them), `none` otherwise.
 */
export function novaPlanLocalGroup(groups: readonly ILanguageModelsProviderGroup[], endpoint: INovaLocalEndpoint): { action: 'skip' | 'none' } | { action: 'add' | 'update'; name: string; models: ICustomEndpointModel[]; group?: ILanguageModelsProviderGroup } {
	const baseUrl = endpoint.baseUrl.trim().replace(/\/+$/, '');
	const key = novaNormalizeBaseUrl(baseUrl);
	const name = novaLocalGroupName(baseUrl);
	const custom = groups.filter(group => group.vendor === customEndpointVendor);
	const own = custom.find(group => group.name === name);
	if (custom.some(group => group !== own && groupModels(group).some(model => typeof model.url === 'string' && novaNormalizeBaseUrl(model.url) === key))) {
		return { action: 'skip' };
	}
	if (!endpoint.models.length) {
		return { action: 'none' };
	}
	const previous = own ? groupModels(own) : [];
	const models = endpoint.models.map(model => previous.find(entry => entry.id === model.id) ?? novaLocalModelEntry(baseUrl, model));
	if (!own) {
		return { action: 'add', name, models };
	}
	const same = previous.length === models.length && models.every(model => previous.some(entry => entry.id === model.id));
	return same ? { action: 'none' } : { action: 'update', name, models, group: own };
}

CommandsRegistry.registerCommand(NOVA_SYNC_LOCAL_MODEL_GROUPS_COMMAND, async (accessor: ServicesAccessor, endpoints: readonly INovaLocalEndpoint[] | undefined) => {
	const languageModelsService = accessor.get(ILanguageModelsService);
	const configurationService = accessor.get(ILanguageModelsConfigurationService);
	await configurationService.whenReady;
	if (!Array.isArray(endpoints) || !languageModelsService.getVendors().some(vendor => vendor.vendor === customEndpointVendor)) {
		return;
	}
	for (const endpoint of endpoints) {
		if (typeof endpoint?.baseUrl !== 'string' || !/^https?:\/\//i.test(endpoint.baseUrl) || !Array.isArray(endpoint.models)) {
			continue;
		}
		const models = (endpoint.models as readonly INovaLocalModel[]).filter(model => typeof model?.id === 'string' && model.id && typeof model.contextWindow === 'number');
		const plan = novaPlanLocalGroup(configurationService.getLanguageModelsProviderGroups(), { baseUrl: endpoint.baseUrl, models });
		if (plan.action === 'add') {
			// a local server needs no key, but the vendor requires one: any text works
			await languageModelsService.addLanguageModelsProviderGroup(plan.name, customEndpointVendor, { apiKey: 'local', apiType: 'chat-completions', models: plan.models });
		} else if (plan.action === 'update' && plan.group) {
			const { range, modelsRange, ...group } = plan.group;
			await configurationService.updateLanguageModelsProviderGroup(plan.group, { ...group, models: plan.models });
		}
	}
});
