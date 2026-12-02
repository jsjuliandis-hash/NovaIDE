/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  The models the Nova Agent offers in the model picker: the ones a local OpenAI-compatible
 *  server reports (llama.cpp, Ollama, LM Studio...) and the catalog models of each provider the
 *  user added with a key. No vscode import, so the unit tests can run it under plain Node.
 *-------------------------------------------------------------------------------------------*/

import type { NovaAgentModel } from './clineConnection';
import type { ClineModelInfo, ClineSdk } from './clineSdk';

/** A provider the user added ("Nova Agent: Add Model Provider"); its key, if any, is in the secure storage. */
export interface NovaProviderEntry {
	readonly providerId: string;
	readonly name: string;
	/** For OpenAI-compatible and other self-hosted providers. */
	readonly baseUrl?: string;
}

/** Providers listed first when adding one; the rest of Cline's catalog follows in alphabetical order. */
export const POPULAR_PROVIDERS: readonly string[] = ['anthropic', 'openai-native', 'gemini', 'openrouter', 'deepseek', 'xai', 'groq', 'mistral', 'nvidia', 'ollama', 'lmstudio', 'openai-compatible'];

/** Providers that run on the user's machine or their own server: a base URL, no key required. */
export const SELF_HOSTED_PROVIDERS: ReadonlySet<string> = new Set(['openai-compatible', 'ollama', 'lmstudio', 'litellm']);

/** At most this many catalog models per provider in the picker (newest first). */
export const MAX_MODELS_PER_PROVIDER = 25;

/** Context window assumed for a local model whose server does not report one. */
export const DEFAULT_LOCAL_CONTEXT = 32768;

type Fetch = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Picker value of a local model: the server and the model id, so two servers can serve models with the same name. */
export function localModelValue(baseUrl: string, modelId: string): string {
	return `local|${baseUrl}|${modelId}`;
}

/** Picker value of a catalog model. */
export function catalogModelValue(providerId: string, modelId: string): string {
	return `${providerId}|${modelId}`;
}

/** Asks each local server for its models (`GET /models`); a server that is off is skipped quickly. */
export async function discoverLocalModels(baseUrls: readonly string[], fetchImpl: Fetch, timeoutMs = 1500): Promise<NovaAgentModel[]> {
	const found = await Promise.all(baseUrls.map(async raw => {
		const baseUrl = raw.trim().replace(/\/+$/, '');
		if (!baseUrl) {
			return [];
		}
		try {
			const response = await fetchImpl(`${baseUrl}/models`, { signal: AbortSignal.timeout(timeoutMs) });
			if (!response.ok) {
				return [];
			}
			return parseLocalModels(baseUrl, await response.json());
		} catch {
			return [];
		}
	}));
	return found.flat();
}

/** The models of an OpenAI-compatible `/models` answer; llama.cpp also reports the context it runs with (`meta.n_ctx`). */
export function parseLocalModels(baseUrl: string, body: unknown): NovaAgentModel[] {
	const data = (body as { data?: unknown })?.data;
	if (!Array.isArray(data)) {
		return [];
	}
	const host = hostLabel(baseUrl);
	return data.filter(item => typeof item?.id === 'string').map((item: { id: string; meta?: { n_ctx?: number }; context_length?: number; max_context_length?: number; architecture?: { input_modalities?: string[] } }) => {
		const contextWindow = positive(item.meta?.n_ctx) ?? positive(item.context_length) ?? positive(item.max_context_length) ?? DEFAULT_LOCAL_CONTEXT;
		return {
			value: localModelValue(baseUrl, item.id),
			name: `${item.id} (local)`,
			description: `${host} · ${Math.round(contextWindow / 1024)}k`,
			providerId: 'openai-compatible',
			modelId: item.id,
			baseUrl,
			contextWindow,
			images: !!item.architecture?.input_modalities?.includes('image')
		};
	});
}

/** The models of an added provider from Cline's catalog: language models with tool calling, newest first. */
export async function catalogModels(sdk: ClineSdk, provider: NovaProviderEntry): Promise<NovaAgentModel[]> {
	let models: Readonly<Record<string, ClineModelInfo>>;
	try {
		models = await sdk.Llms.getModelsForProvider(provider.providerId);
	} catch {
		return [];
	}
	return selectCatalogModels(Object.values(models)).map(info => ({
		value: catalogModelValue(provider.providerId, info.id),
		name: info.name || info.id,
		description: [provider.name, info.contextWindow ? `${Math.round(info.contextWindow / 1000)}k` : undefined].filter(Boolean).join(' · '),
		providerId: provider.providerId,
		modelId: info.id,
		baseUrl: provider.baseUrl,
		contextWindow: info.contextWindow ?? info.maxInputTokens,
		maxTokens: info.maxTokens,
		images: !!info.capabilities?.includes('images')
	}));
}

/** Language models that can call tools and are not deprecated, newest first, at most {@link MAX_MODELS_PER_PROVIDER}. */
export function selectCatalogModels(models: readonly ClineModelInfo[]): ClineModelInfo[] {
	return models
		.filter(info => (!info.operation || info.operation === 'language') && (!info.capabilities || info.capabilities.includes('tools')) && info.status !== 'deprecated' && info.status !== 'legacy')
		.sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? '') || a.id.localeCompare(b.id))
		.slice(0, MAX_MODELS_PER_PROVIDER);
}

function positive(value: unknown): number | undefined {
	return typeof value === 'number' && value > 0 ? value : undefined;
}

function hostLabel(baseUrl: string): string {
	try {
		return new URL(baseUrl).host;
	} catch {
		return baseUrl;
	}
}
