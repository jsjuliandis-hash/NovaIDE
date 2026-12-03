/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { CancellationToken, CancellationTokenSource, EventEmitter, l10n, LanguageModelChatMessage, LanguageModelChatMessage2, LanguageModelDataPart, LanguageModelResponsePart2, LanguageModelTextPart, LanguageModelToolCallPart, LanguageModelToolResultPart, Progress, ProvideLanguageModelChatResponseOptions, workspace } from 'vscode'; // NOVA
import { IChatMLFetcher } from '../../../platform/chat/common/chatMLFetcher';
import { IConfigurationService } from '../../../platform/configuration/common/configurationService';
import { IDomainService } from '../../../platform/endpoint/common/domainService';
import { IChatModelInformation, ModelSupportedEndpoint } from '../../../platform/endpoint/common/endpointProvider';
import { ILogService } from '../../../platform/log/common/logService';
import { IFetcherService } from '../../../platform/networking/common/fetcherService';

import { IChatWebSocketManager } from '../../../platform/networking/node/chatWebSocketManager';
import { IExperimentationService } from '../../../platform/telemetry/common/nullExperimentationService';
import { ITokenizerProvider } from '../../../platform/tokenizer/node/tokenizer';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { BYOKModelCapabilities } from '../common/byokProvider';
import { OpenAIEndpoint } from '../node/openAIEndpoint';
import { AbstractOpenAICompatibleLMProvider, LanguageModelChatConfiguration, OpenAICompatibleLanguageModelChatInformation } from './abstractLanguageModelChatProvider';
import { IBYOKStorageService } from './byokStorageService';
import { NovaRouterCandidate, NovaRouterHealth, NovaRouterRequest, novaRoute, novaRouterModelId } from './novaRouter'; // NOVA

interface OpenRouterModelData {
	id: string;
	name: string;
	supported_parameters?: string[];
	architecture?: {
		input_modalities?: string[];
		output_modalities?: string[]; // NOVA
	};
	pricing?: { prompt?: string; completion?: string }; // NOVA
	/**
	 * The model's actual maximum context window, independent of which provider
	 * OpenRouter ranks highest. Prefer this over `top_provider.context_length`,
	 * which only reflects the primary provider and can be far smaller for
	 * multi-provider models.
	 * @see https://openrouter.ai/docs/guides/overview/models
	 */
	context_length?: number;
	top_provider: {
		context_length: number;
		/** Maximum tokens the primary provider will produce in a response. */
		max_completion_tokens?: number;
	};
}

/**
 * Fallback output-token budget used only when OpenRouter does not report
 * `top_provider.max_completion_tokens` for a model. The value is heuristic — most
 * tool-capable models do report an explicit budget, in which case this is unused.
 */
const DEFAULT_MAX_OUTPUT_TOKENS = 16_000;

// NOVA: free models first, and only them while `nova.agent.openRouter.freeOnly` is on (the default)
const novaFreeOnlySetting = 'nova.agent.openRouter.freeOnly';

/** NOVA: OpenRouter's `:free` variants, its `openrouter/free` router and models priced at zero. */
export function novaIsFreeOpenRouterModel(id: string, pricing: OpenRouterModelData['pricing']): boolean {
	return id.endsWith(':free') || id === 'openrouter/free' || (pricing !== undefined && Number(pricing.prompt) === 0 && Number(pricing.completion) === 0);
}

/** NOVA: free ones first (keeping OpenRouter's order inside each part); with `freeOnly`, only the free ones. */
export function novaOrderOpenRouterModels<T extends { id: string }>(models: readonly T[], freeIds: ReadonlySet<string>, freeOnly: boolean): T[] {
	const free = models.filter(model => freeIds.has(model.id));
	return freeOnly ? free : [...free, ...models.filter(model => !freeIds.has(model.id))];
}

/** NOVA: the picker shows models of this category in the "Free" list (see modelPickerItemSections.ts). */
export const novaFreeCategory = 'free';

/** NOVA: rough size of a request (about 4 characters a token), whether it carries images, and its tools. */
export function novaEstimateRequest(messages: ReadonlyArray<LanguageModelChatMessage | LanguageModelChatMessage2>, tools: readonly { name: string; description: string; inputSchema?: object }[] | undefined): NovaRouterRequest {
	let characters = 0;
	let hasImages = false;
	const visit = (part: unknown): void => {
		if (part instanceof LanguageModelTextPart) {
			characters += part.value.length;
		} else if (part instanceof LanguageModelDataPart) {
			if (part.mimeType.startsWith('image/')) {
				hasImages = true;
				characters += 3_000;
			} else if (part.mimeType.startsWith('text/') || part.mimeType.includes('json')) {
				characters += part.data.byteLength;
			}
		} else if (part instanceof LanguageModelToolResultPart) {
			part.content.forEach(visit);
		} else if (part instanceof LanguageModelToolCallPart) {
			characters += JSON.stringify(part.input ?? {}).length + part.name.length;
		} else if (typeof (part as { value?: unknown })?.value === 'string') {
			characters += (part as { value: string }).value.length;
		}
	};
	for (const message of messages) {
		(message.content as readonly unknown[]).forEach(visit);
	}
	for (const tool of tools ?? []) {
		characters += tool.name.length + tool.description.length + JSON.stringify(tool.inputSchema ?? {}).length;
	}
	return { tokens: Math.ceil(characters / 4), hasImages, toolCount: tools?.length ?? 0 };
}

export class OpenRouterLMProvider extends AbstractOpenAICompatibleLMProvider {

	public static readonly providerName = 'OpenRouter';
	public static readonly providerId = this.providerName.toLowerCase();
	private readonly _novaFreeModels = new Set<string>(); // NOVA
	// NOVA: the picker asks for the models again when "free only" is switched
	private readonly _novaOnDidChange = new EventEmitter<void>();
	readonly onDidChangeLanguageModelChatInformation = this._novaOnDidChange.event;
	private _novaWatchingFreeOnly = false;
	// NOVA: the "Nova" router over the free models
	private readonly _novaHealth = new NovaRouterHealth();
	private _novaCandidates: NovaRouterCandidate[] = [];

	constructor(
		byokStorageService: IBYOKStorageService,
		@IFetcherService fetcherService: IFetcherService,
		@ILogService logService: ILogService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IExperimentationService expService: IExperimentationService
	) {
		super(
			OpenRouterLMProvider.providerId,
			OpenRouterLMProvider.providerName,
			undefined,
			byokStorageService,
			fetcherService,
			logService,
			instantiationService,
			configurationService,
			expService
		);
	}

	protected override getModelsBaseUrl(): string | undefined {
		return 'https://openrouter.ai/api/v1';
	}

	protected override getModelsDiscoveryUrl(modelsBaseUrl: string): string {
		return `${modelsBaseUrl}/models?supported_parameters=tools`;
	}

	// NOVA
	protected override async getAllModels(silent: boolean, apiKey: string | undefined, configuration: LanguageModelChatConfiguration | undefined): Promise<OpenAICompatibleLanguageModelChatInformation<LanguageModelChatConfiguration>[]> {
		if (!this._novaWatchingFreeOnly) {
			this._novaWatchingFreeOnly = true;
			// lives as long as the extension, like the provider
			workspace.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration(novaFreeOnlySetting)) {
					this._novaOnDidChange.fire();
				}
			});
		}
		const models = await super.getAllModels(silent, apiKey, configuration);
		const ordered = novaOrderOpenRouterModels(models, this._novaFreeModels, workspace.getConfiguration().get<boolean>(novaFreeOnlySetting, false));
		const free = ordered.filter(model => this._novaFreeModels.has(model.id));
		this._novaCandidates = free.map(model => ({ id: model.id, maxInputTokens: model.maxInputTokens, vision: !!model.capabilities?.imageInput }));
		const marked = ordered.map(model => {
			if (!this._novaFreeModels.has(model.id)) {
				return model;
			}
			const reason = this._novaHealth.unavailableReason(model.id);
			return { ...model, category: novaFreeCategory, ...(reason ? { detail: l10n.t('not answering now'), tooltip: l10n.t('Set aside by Nova IDE for a few minutes: {0}', reason) } : {}) };
		});
		return free.length ? [this._novaRouterModel(free), ...marked] : marked;
	}

	/** NOVA: the "Nova" entry: first in the list and the default of a new chat. */
	private _novaRouterModel(free: readonly OpenAICompatibleLanguageModelChatInformation<LanguageModelChatConfiguration>[]): OpenAICompatibleLanguageModelChatInformation<LanguageModelChatConfiguration> {
		const largest = free.reduce((best, model) => model.maxInputTokens > best.maxInputTokens ? model : best, free[0]);
		// the history is compacted at this size, so most free models still fit it
		const maxInputTokens = Math.min(largest.maxInputTokens, 96_000);
		const lastUsed = this._novaHealth.lastUsed;
		return {
			...largest,
			id: novaRouterModelId,
			name: 'Nova IDE',
			family: novaRouterModelId,
			version: '1.0.0',
			category: novaFreeCategory,
			detail: lastUsed ? l10n.t('now: {0}', lastUsed) : l10n.t('free models, automatic'),
			tooltip: l10n.t('Nova IDE sends each request to one of the free OpenRouter models that is answering now, and switches to another when one fails or takes too long to start answering.'),
			maxInputTokens,
			maxOutputTokens: Math.min(largest.maxOutputTokens, 16_000),
			maxContextWindowTokens: maxInputTokens + Math.min(largest.maxOutputTokens, 16_000),
			isDefault: true,
			isUserSelectable: true,
			capabilities: { toolCalling: true, imageInput: free.some(model => !!model.capabilities?.imageInput) },
			configurationSchema: undefined,
		};
	}

	// NOVA: requests to "Nova" go to a free model that is answering
	override async provideLanguageModelChatResponse(model: OpenAICompatibleLanguageModelChatInformation<LanguageModelChatConfiguration>, messages: Array<LanguageModelChatMessage | LanguageModelChatMessage2>, options: ProvideLanguageModelChatResponseOptions, progress: Progress<LanguageModelResponsePart2>, token: CancellationToken): Promise<void> {
		if (model.id !== novaRouterModelId) {
			return super.provideLanguageModelChatResponse(model, messages, options, progress, token);
		}
		const request = novaEstimateRequest(messages, options.tools);
		const order = this._novaHealth.rank(this._novaCandidates, request);
		const before = this._novaStatusKey();
		try {
			const used = await novaRoute(order, this._novaHealth, async (id, onPart, cancellation) => {
				const source = new CancellationTokenSource();
				const listener = cancellation.onCancellationRequested(() => source.cancel());
				try {
					await super.provideLanguageModelChatResponse({ ...model, id, name: id, family: id }, messages, options, {
						report: part => {
							if (!cancellation.isCancellationRequested) {
								onPart();
								progress.report(part);
							}
						}
					}, source.token);
				} finally {
					listener.dispose();
					source.dispose();
				}
			}, token);
			this._logService.info(`Nova router: ${used} answered (~${request.tokens} tokens, ${request.toolCount} tools)`);
		} finally {
			if (this._novaStatusKey() !== before) {
				this._novaOnDidChange.fire();
			}
		}
	}

	override async provideTokenCount(model: OpenAICompatibleLanguageModelChatInformation<LanguageModelChatConfiguration>, text: string | LanguageModelChatMessage | LanguageModelChatMessage2, token: CancellationToken): Promise<number> {
		const id = model.id === novaRouterModelId ? (this._novaHealth.lastUsed ?? this._novaCandidates[0]?.id) : model.id; // NOVA
		return super.provideTokenCount(id ? { ...model, id } : model, text, token);
	}

	/** NOVA: what the list shows about the router (models set aside, model in use); a change refreshes the list. */
	private _novaStatusKey(): string {
		return `${this._novaHealth.lastUsed}|${this._novaCandidates.filter(candidate => !this._novaHealth.isAvailable(candidate.id)).map(candidate => candidate.id).join(',')}`;
	}

	protected override resolveModelCapabilities(modelData: unknown): BYOKModelCapabilities | undefined {
		const openRouterModelData = modelData as OpenRouterModelData;
		// NOVA: text out only (image, audio and video generators are listed too)
		if ((openRouterModelData.architecture?.output_modalities ?? ['text']).some(modality => modality !== 'text')) {
			return undefined;
		}
		if (novaIsFreeOpenRouterModel(openRouterModelData.id, openRouterModelData.pricing)) {
			this._novaFreeModels.add(openRouterModelData.id);
		}
		const supportedParameters = openRouterModelData.supported_parameters ?? [];
		// OpenRouter reports reasoning support per model via `supported_parameters`. The unified `reasoning` parameter and
		// the OpenAI-style `reasoning_effort` alias both indicate the model accepts an effort level.
		// See https://openrouter.ai/docs/use-cases/reasoning-tokens
		const supportsReasoningEffort = supportedParameters.includes('reasoning') || supportedParameters.includes('reasoning_effort')
			? ['low', 'medium', 'high']
			: undefined;
		// Prefer the model-level `context_length` (the real capability) over
		// `top_provider.context_length`, which only reflects OpenRouter's
		// highest-ranked provider and can be much smaller for multi-provider models.
		const contextWindow = openRouterModelData.context_length ?? openRouterModelData.top_provider.context_length;
		// Reserve output tokens from the window. Clamp the reserve so a small-context
		// model (or a missing/oversized `max_completion_tokens`) never yields a
		// non-positive prompt budget.
		const requestedMaxOutputTokens = openRouterModelData.top_provider.max_completion_tokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
		const maxOutputTokens = Math.min(requestedMaxOutputTokens, Math.floor(contextWindow / 2));
		return {
			name: openRouterModelData.name,
			toolCalling: supportedParameters.includes('tools'),
			vision: openRouterModelData.architecture?.input_modalities?.includes('image') ?? false,
			maxInputTokens: contextWindow - maxOutputTokens,
			maxOutputTokens,
			supportsReasoningEffort
		};
	}

	protected override async createOpenAIEndPoint(model: OpenAICompatibleLanguageModelChatInformation<LanguageModelChatConfiguration>): Promise<OpenAIEndpoint> {
		const modelInfo = this.getModelInfo(model.id, model.url);
		const isAnthropic = isAnthropicModelId(model.id);

		if (isAnthropic) {
			// Anthropic models on OpenRouter use the native Messages API which
			// provides full cache_control, thinking, and tool support identical
			// to the direct Anthropic API.
			modelInfo.supported_endpoints = [ModelSupportedEndpoint.Messages];
		}

		const url = isAnthropic
			? `${model.url}/messages`
			: `${model.url}/chat/completions`;

		return this._instantiationService.createInstance(OpenRouterEndpoint, modelInfo, model.configuration?.apiKey ?? '', url);
	}
}

/**
 * Checks whether an OpenRouter model ID refers to an Anthropic model.
 * OpenRouter model IDs follow the format `provider/model-name`, e.g.
 * `anthropic/claude-sonnet-4` or `anthropic/claude-opus-4`.
 */
function isAnthropicModelId(modelId: string): boolean {
	return modelId.startsWith('anthropic/');
}

/**
 * OpenRouter-specific endpoint that routes Anthropic models through the native
 * Messages API (`/api/v1/messages`) for full prompt caching, thinking, and tool
 * support identical to the direct Anthropic API.
 *
 * @see https://openrouter.ai/docs/api/api-reference/anthropic-messages/create-messages
 */
export class OpenRouterEndpoint extends OpenAIEndpoint {
	constructor(
		modelMetadata: IChatModelInformation,
		apiKey: string,
		modelUrl: string,
		@IDomainService domainService: IDomainService,
		@IChatMLFetcher chatMLFetcher: IChatMLFetcher,
		@ITokenizerProvider tokenizerProvider: ITokenizerProvider,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IExperimentationService expService: IExperimentationService,
		@IChatWebSocketManager chatWebSocketService: IChatWebSocketManager,
		@ILogService logService: ILogService,
	) {
		super(modelMetadata, apiKey, modelUrl, domainService, chatMLFetcher, tokenizerProvider, instantiationService, configurationService, expService, chatWebSocketService, logService);
	}

	/**
	 * Enable the Messages API path for Anthropic models. This bypasses the
	 * experiment flag check in the base class because BYOK models are always
	 * user-controlled — the `supported_endpoints` metadata is already set
	 * correctly by {@link OpenRouterLMProvider.createOpenAIEndPoint}.
	 */
	protected override get useMessagesApi(): boolean {
		return !!this.modelMetadata.supported_endpoints?.includes(ModelSupportedEndpoint.Messages);
	}

	public override getExtraHeaders(): Record<string, string> {
		const headers = super.getExtraHeaders();
		if (this.useMessagesApi) {
			Object.assign(headers, this.getAnthropicBetaHeader());
		}
		return headers;
	}
}
