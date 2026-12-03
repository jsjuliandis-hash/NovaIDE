/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  Local model servers listed in `nova.agents.novaAgent.localEndpoints` (llama.cpp, Ollama, LM Studio...)
 *  are probed here and handed to the core command `_nova.chat.syncLocalModelGroups`, which turns each
 *  one into a "Local (host)" Custom Endpoint group (src/vs/workbench/contrib/chat/browser/novaLocalModelGroups.ts).
 *  Only the listed local addresses are contacted; a server that is off is skipped in 1.5 s.
 *-------------------------------------------------------------------------------------------*/
import { commands, window, workspace } from 'vscode';
import { ILogService } from '../../../platform/log/common/logService';
import { Disposable } from '../../../util/vs/base/common/lifecycle';

const syncCommand = '_nova.chat.syncLocalModelGroups';
const endpointsSetting = 'nova.agents.novaAgent.localEndpoints';
/** Same defaults as the setting (declared by nova-agent-bridge): Ollama and LM Studio. */
const defaultEndpoints = ['http://127.0.0.1:11434/v1', 'http://127.0.0.1:1234/v1'];
const defaultContextWindow = 32768;
/** Probing again when the window gets focus finds a server started meanwhile, at most once a minute. */
const refocusInterval = 60_000;
const probeTimeout = 1500;

export interface NovaLocalModel {
	readonly id: string;
	readonly contextWindow: number;
	readonly vision: boolean;
}

export interface NovaLocalEndpoint {
	readonly baseUrl: string;
	readonly models: readonly NovaLocalModel[];
}

interface ServerProps {
	readonly contextWindow?: number;
	readonly vision?: boolean;
}

type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

function positive(value: unknown): number | undefined {
	return typeof value === 'number' && value > 0 ? value : undefined;
}

/**
 * The models of an OpenAI-compatible `/models` answer. The context comes from llama.cpp's `/props` (what the
 * server runs with), else from the model entry, else 32k.
 */
export function novaParseLocalModels(body: unknown, props: ServerProps = {}): NovaLocalModel[] {
	const data = (body as { data?: unknown } | undefined)?.data;
	if (!Array.isArray(data)) {
		return [];
	}
	type Item = { id?: unknown; meta?: { n_ctx?: unknown }; context_length?: unknown; max_context_length?: unknown; architecture?: { input_modalities?: unknown } };
	return (data as Item[]).flatMap(item => {
		if (typeof item?.id !== 'string' || !item.id) {
			return [];
		}
		const inputs = Array.isArray(item.architecture?.input_modalities) ? item.architecture.input_modalities as unknown[] : [];
		return [{
			id: item.id,
			contextWindow: props.contextWindow ?? positive(item.meta?.n_ctx) ?? positive(item.context_length) ?? positive(item.max_context_length) ?? defaultContextWindow,
			vision: inputs.includes('image') || !!props.vision
		}];
	});
}

/** llama.cpp's `/props` (at the server root, next to `/v1`): the context it runs with and whether it reads images. */
export function novaParseServerProps(body: unknown): ServerProps {
	const props = body as { default_generation_settings?: { n_ctx?: unknown }; n_ctx?: unknown; modalities?: { vision?: unknown } } | undefined;
	return {
		contextWindow: positive(props?.default_generation_settings?.n_ctx) ?? positive(props?.n_ctx),
		vision: props?.modalities?.vision === true
	};
}

async function getJson(fetchImpl: FetchLike, url: string): Promise<unknown | undefined> {
	try {
		const response = await fetchImpl(url, { signal: AbortSignal.timeout(probeTimeout) });
		return response.ok ? await response.json() : undefined;
	} catch {
		return undefined;
	}
}

/** Asks each listed server for its models; servers that are off or answer something else are left out. */
export async function novaDiscoverLocalEndpoints(urls: readonly string[], fetchImpl: FetchLike): Promise<NovaLocalEndpoint[]> {
	const found = await Promise.all(urls.map(async (raw): Promise<NovaLocalEndpoint | undefined> => {
		const baseUrl = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
		if (!/^https?:\/\//i.test(baseUrl)) {
			return undefined;
		}
		const models = await getJson(fetchImpl, `${baseUrl}/models`);
		if (models === undefined) {
			return undefined;
		}
		const props = await getJson(fetchImpl, `${baseUrl.replace(/\/v1$/i, '')}/props`);
		const parsed = novaParseLocalModels(models, props === undefined ? {} : novaParseServerProps(props));
		return parsed.length ? { baseUrl, models: parsed } : undefined;
	}));
	return found.filter((endpoint): endpoint is NovaLocalEndpoint => !!endpoint);
}

/** Probes the local servers at start, when the setting changes and when the window gets focus again. */
export class NovaLocalEndpointsSync extends Disposable {
	private _lastRun = 0;
	private _running: Promise<void> | undefined;

	constructor(private readonly _logService: ILogService) {
		super();
		this._register(workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(endpointsSetting)) {
				void this.sync();
			}
		}));
		this._register(window.onDidChangeWindowState(state => {
			if (state.focused && Date.now() - this._lastRun > refocusInterval) {
				void this.sync();
			}
		}));
		void this.sync();
	}

	sync(): Promise<void> {
		this._running ??= this._sync().finally(() => this._running = undefined);
		return this._running;
	}

	private async _sync(): Promise<void> {
		this._lastRun = Date.now();
		const urls = workspace.getConfiguration().get<string[]>(endpointsSetting) ?? defaultEndpoints;
		try {
			const endpoints = await novaDiscoverLocalEndpoints(Array.isArray(urls) ? urls : defaultEndpoints, (url, init) => fetch(url, init));
			if (endpoints.length) {
				this._logService.info(`Nova: local model servers found: ${endpoints.map(e => `${e.baseUrl} (${e.models.length})`).join(', ')}`);
				await commands.executeCommand(syncCommand, endpoints);
			}
		} catch (error) {
			this._logService.warn(`Nova: could not add the local model servers: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}
