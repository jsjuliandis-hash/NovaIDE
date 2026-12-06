/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  "OpenAI Compatible" in "Add Models": any server that speaks the OpenAI Chat Completions API
 *  (Coarena, Numes, Together, vLLM, LM Studio...). The user gives only a name, the base URL and the
 *  API key; the models come from the server's `/models` list. Models typed by hand in the group's
 *  `models` array (chatLanguageModels.json) are added to the list and override listed ones with the
 *  same id, so a server that does not list its models still works. When nothing is listed, the core
 *  asks for the model ids (src/vs/workbench/contrib/chat/common/languageModels.ts, NOVA).
 *-------------------------------------------------------------------------------------------*/
import { IConfigurationService } from '../../../platform/configuration/common/configurationService';
import { ILogService } from '../../../platform/log/common/logService';
import { IFetcherService } from '../../../platform/networking/common/fetcherService';
import { IExperimentationService } from '../../../platform/telemetry/common/nullExperimentationService';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { BYOKModelCapabilities, resolveModelInfo } from '../common/byokProvider';
import { OpenAIEndpoint } from '../node/openAIEndpoint';
import { AbstractOpenAICompatibleLMProvider, LanguageModelChatConfiguration, OpenAICompatibleLanguageModelChatInformation } from './abstractLanguageModelChatProvider';
import { byokKnownModelToAPIInfoWithEffort } from './byokModelInfo';
import { IBYOKStorageService } from './byokStorageService';

/** A model typed by hand in the group's `models` array: only `id` is required. */
export interface NovaOpenAICompatibleModelConfig {
	readonly id: string;
	readonly name?: string;
	readonly contextWindow?: number;
	readonly maxOutputTokens?: number;
	readonly toolCalling?: boolean;
	readonly vision?: boolean;
	readonly thinking?: boolean;
}

export interface NovaOpenAICompatibleConfig extends LanguageModelChatConfiguration {
	readonly url?: string;
	readonly models?: readonly NovaOpenAICompatibleModelConfig[];
}

const defaultContextWindow = 128_000;
const defaultMaxOutputTokens = 16_000;
/** The output reserve listed models get at most: some servers list 128k, which would eat the prompt's room. */
const maxListedOutputTokens = 32_000;
const listTimeout = 15_000;
const listCacheTime = 60_000;
const listFailureCacheTime = 10_000;

/** Entries of a `/models` list that are not chat models (embeddings, speech, images, moderation...). */
const novaNonChatModel = /embed|rerank|moderation|whisper|\btts\b|-tts|transcri|dall-e|gpt-image|imagen|diffusion|\bflux\b|sdxl|guard|safety|reward/i;
/** Model families that read images, for lists that do not say so. */
const novaVisionModel = /vision|[-_]vl\b|[-_]vl[-_]|llava|claude|gemini|gpt-4o|gpt-4\.1|gpt-5|gpt-6|grok-4|omni|pixtral|nova-(lite|pro|premier)|nova-2/i;

function positive(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

/**
 * The base URL of the API: no trailing slash and no API path, so `https://x.ai/api/v1/`,
 * `https://x.ai/api/v1/chat/completions` and `https://x.ai/api/v1` are the same server.
 */
export function novaOpenAICompatibleBaseUrl(url: string | undefined): string | undefined {
	if (typeof url !== 'string') {
		return undefined;
	}
	const base = url.trim().replace(/\/+$/, '').replace(/\/(chat\/completions|responses|completions|models)$/i, '').replace(/\/+$/, '');
	return /^https?:\/\/[^/\s]+/i.test(base) ? base : undefined;
}

/** Limits and capabilities of a hand-typed model, with defaults for what was left out. */
export function novaOpenAICompatibleManualCapabilities(model: NovaOpenAICompatibleModelConfig): BYOKModelCapabilities {
	const contextWindow = positive(model.contextWindow) ?? defaultContextWindow;
	const maxOutputTokens = Math.min(positive(model.maxOutputTokens) ?? defaultMaxOutputTokens, Math.floor(contextWindow / 2));
	return {
		name: typeof model.name === 'string' && model.name.trim() ? model.name.trim() : model.id,
		contextWindow,
		maxInputTokens: contextWindow - maxOutputTokens,
		maxOutputTokens,
		toolCalling: model.toolCalling ?? true,
		vision: model.vision ?? novaVisionModel.test(model.id),
		thinking: model.thinking ?? false,
	};
}

type ListedModel = {
	id?: unknown;
	name?: unknown;
	display_name?: unknown;
	type?: unknown;
	lifecycle?: unknown;
	context_length?: unknown;
	max_context_length?: unknown;
	context_window?: unknown;
	max_model_len?: unknown;
	max_input_tokens?: unknown;
	max_output_tokens?: unknown;
	max_completion_tokens?: unknown;
	meta?: { n_ctx?: unknown };
	top_provider?: { context_length?: unknown; max_completion_tokens?: unknown };
	architecture?: { input_modalities?: unknown; output_modalities?: unknown };
	supported_parameters?: unknown;
	capabilities?: { vision?: unknown; function_calling?: unknown; tool_calling?: unknown; tools?: unknown; efforts?: unknown };
};

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * Capabilities of one entry of an OpenAI-compatible `/models` list, or `undefined` when it is not a chat
 * model. Lists differ: OpenAI gives only ids; OpenRouter-style lists give the context, the modalities and
 * the supported parameters; Coarena gives `display_name`, `capabilities` and the reasoning `efforts`;
 * vLLM gives `max_model_len`; llama.cpp gives `meta.n_ctx`.
 */
export function novaOpenAICompatibleListedCapabilities(item: ListedModel): BYOKModelCapabilities | undefined {
	if (typeof item?.id !== 'string' || !item.id) {
		return undefined;
	}
	const outputs = Array.isArray(item.architecture?.output_modalities) ? item.architecture.output_modalities as unknown[] : undefined;
	if (novaNonChatModel.test(item.id) || (outputs && !outputs.includes('text')) || (typeof item.type === 'string' && !/^(chat|language|llm|text|model)$/i.test(item.type))
		|| (typeof item.lifecycle === 'string' && /^(retired|deprecated|disabled)$/i.test(item.lifecycle))) {
		return undefined;
	}
	const contextWindow = positive(item.context_length) ?? positive(item.top_provider?.context_length) ?? positive(item.context_window)
		?? positive(item.max_context_length) ?? positive(item.max_model_len) ?? positive(item.max_input_tokens) ?? positive(item.meta?.n_ctx) ?? defaultContextWindow;
	const listedOutput = positive(item.top_provider?.max_completion_tokens) ?? positive(item.max_output_tokens) ?? positive(item.max_completion_tokens);
	const maxOutputTokens = Math.min(listedOutput ?? defaultMaxOutputTokens, maxListedOutputTokens, Math.floor(contextWindow / 2));
	const inputs = Array.isArray(item.architecture?.input_modalities) ? item.architecture.input_modalities as unknown[] : undefined;
	const vision = typeof item.capabilities?.vision === 'boolean' ? item.capabilities.vision : inputs ? inputs.includes('image') : novaVisionModel.test(item.id);
	const parameters = Array.isArray(item.supported_parameters) ? item.supported_parameters as unknown[] : undefined;
	const toolFlag = [item.capabilities?.function_calling, item.capabilities?.tool_calling, item.capabilities?.tools].find(value => typeof value === 'boolean') as boolean | undefined;
	// reasoning levels the model accepts, sent as the Chat Completions `reasoning_effort` ("none" is the picker's off)
	const efforts = Array.isArray(item.capabilities?.efforts) ? (item.capabilities.efforts as unknown[]).filter((effort): effort is string => typeof effort === 'string' && !!effort && effort !== 'none') : [];
	return {
		name: text(item.display_name) ?? text(item.name) ?? item.id,
		contextWindow,
		maxInputTokens: contextWindow - maxOutputTokens,
		maxOutputTokens,
		toolCalling: toolFlag ?? (parameters ? parameters.includes('tools') : true),
		vision,
		...(efforts.length ? { thinking: true, supportsReasoningEffort: efforts, reasoningEffortFormat: 'chat-completions' as const } : {}),
	};
}

/** The chat models of a `/models` answer (`{ data: [...] }` or `{ models: [...] }`), by id. */
export function novaOpenAICompatibleParseList(body: unknown): Map<string, BYOKModelCapabilities> {
	const list = (body as { data?: unknown; models?: unknown } | undefined);
	const items = Array.isArray(list?.data) ? list.data : Array.isArray(list?.models) ? list.models : Array.isArray(body) ? body : [];
	const models = new Map<string, BYOKModelCapabilities>();
	for (const item of items as ListedModel[]) {
		const capabilities = novaOpenAICompatibleListedCapabilities(item);
		if (capabilities && typeof item.id === 'string' && !models.has(item.id)) {
			models.set(item.id, capabilities);
		}
	}
	return models;
}

/** Listed models, then the hand-typed ones (which win over a listed model with the same id). */
export function novaOpenAICompatibleMergeModels(listed: ReadonlyMap<string, BYOKModelCapabilities>, manual: readonly NovaOpenAICompatibleModelConfig[] | undefined): Map<string, BYOKModelCapabilities> {
	const models = new Map(listed);
	for (const model of Array.isArray(manual) ? manual : []) {
		if (typeof model?.id === 'string' && model.id.trim()) {
			models.set(model.id.trim(), novaOpenAICompatibleManualCapabilities({ ...model, id: model.id.trim() }));
		}
	}
	return models;
}

export class NovaOpenAICompatibleLMProvider extends AbstractOpenAICompatibleLMProvider<NovaOpenAICompatibleConfig> {

	public static readonly providerName = 'OpenAI Compatible';
	public static readonly providerId = 'novaopenaicompatible';

	/** What the last listing found, by base URL and model id, for the endpoint of each request. */
	private readonly _capabilities = new Map<string, BYOKModelCapabilities>();
	/** Recent `/models` answers, by base URL and key (see {@link _listModels}). */
	private readonly _listCache = new Map<string, { time: number; failed: boolean; models: Promise<Map<string, BYOKModelCapabilities>> }>();

	constructor(
		byokStorageService: IBYOKStorageService,
		@IFetcherService fetcherService: IFetcherService,
		@ILogService logService: ILogService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IExperimentationService expService: IExperimentationService
	) {
		super(NovaOpenAICompatibleLMProvider.providerId, NovaOpenAICompatibleLMProvider.providerName, undefined, byokStorageService, fetcherService, logService, instantiationService, configurationService, expService);
	}

	protected override async configureDefaultGroupWithApiKeyOnly(): Promise<string | undefined> {
		// No-op: every group has its own URL and key
		return;
	}

	protected override async getAllModels(silent: boolean, apiKey: string | undefined, configuration: NovaOpenAICompatibleConfig | undefined): Promise<OpenAICompatibleLanguageModelChatInformation<NovaOpenAICompatibleConfig>[]> {
		const baseUrl = novaOpenAICompatibleBaseUrl(configuration?.url);
		if (!baseUrl) {
			if (!silent) {
				throw new Error(`Invalid URL "${configuration?.url ?? ''}": it must start with http:// or https://, e.g. https://api.example.com/v1`);
			}
			return [];
		}
		let listed = new Map<string, BYOKModelCapabilities>();
		let listError: string | undefined;
		try {
			listed = await this._listModels(baseUrl, apiKey);
		} catch (error) {
			listError = error instanceof Error ? error.message : String(error);
			this._logService.warn(`Nova: OpenAI Compatible could not list the models of ${baseUrl}: ${listError}`);
		}
		const models = novaOpenAICompatibleMergeModels(listed, configuration?.models);
		if (!models.size && listError && !silent) {
			throw new Error(`Could not list the models of ${baseUrl}: ${listError}`);
		}
		for (const [id, capabilities] of models) {
			this._capabilities.set(`${baseUrl}\n${id}`, capabilities);
		}
		return [...models].map(([id, capabilities]) => ({
			...byokKnownModelToAPIInfoWithEffort(this._name, id, capabilities),
			url: baseUrl
		}));
	}

	/**
	 * The editor asks for the models several times in a row (open, refresh, each group): the answer is kept for a
	 * while, so a server with a request limit (Coarena: 30 a minute) is asked once. A failure is kept for less time.
	 */
	private _listModels(baseUrl: string, apiKey: string | undefined): Promise<Map<string, BYOKModelCapabilities>> {
		const key = `${baseUrl}\n${apiKey ?? ''}`;
		const cached = this._listCache.get(key);
		if (cached && Date.now() - cached.time < (cached.failed ? listFailureCacheTime : listCacheTime)) {
			return cached.models;
		}
		const entry: { time: number; failed: boolean; models: Promise<Map<string, BYOKModelCapabilities>> } = { time: Date.now(), failed: false, models: this._fetchModels(baseUrl, apiKey) };
		entry.models.catch(() => entry.failed = true);
		this._listCache.set(key, entry);
		return entry.models;
	}

	private async _fetchModels(baseUrl: string, apiKey: string | undefined): Promise<Map<string, BYOKModelCapabilities>> {
		const headers: Record<string, string> = apiKey ? { Accept: 'application/json', Authorization: `Bearer ${apiKey}` } : { Accept: 'application/json' };
		const response = await this._fetcherService.fetch(`${baseUrl}/models`, { method: 'GET', headers, timeout: listTimeout, callSite: 'byok-models-discovery' });
		if (!response.ok) {
			throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
		}
		return novaOpenAICompatibleParseList(await response.json());
	}

	protected override async createOpenAIEndPoint(model: OpenAICompatibleLanguageModelChatInformation<NovaOpenAICompatibleConfig>): Promise<OpenAIEndpoint> {
		const url = `${model.url}/chat/completions`;
		const known = this._capabilities.get(`${model.url}\n${model.id}`);
		const capabilities: BYOKModelCapabilities = known ? { ...known, url } : {
			name: model.name,
			url,
			maxInputTokens: model.maxInputTokens,
			maxOutputTokens: model.maxOutputTokens,
			contextWindow: model.maxInputTokens + model.maxOutputTokens,
			toolCalling: !!model.capabilities?.toolCalling,
			vision: !!model.capabilities?.imageInput,
		};
		const modelInfo = resolveModelInfo(model.id, this._name, undefined, capabilities);
		return this._instantiationService.createInstance(OpenAIEndpoint, modelInfo, model.configuration?.apiKey ?? '', url);
	}

	protected getModelsBaseUrl(configuration: NovaOpenAICompatibleConfig | undefined): string | undefined {
		return novaOpenAICompatibleBaseUrl(configuration?.url);
	}
}
