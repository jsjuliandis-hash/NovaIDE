/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  The Nova Agent: the Cline SDK running inside this extension host, presented to the chat
 *  sessions as if it were an ACP agent. ACP requests become ClineCore calls and Cline events
 *  become ACP `session/update`s, so the chat, the donut, the Nova compact/save, the activity
 *  panel, the modes and the permissions work as they do for the external agents. No vscode
 *  import, so it can be tested under plain Node with a local model.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { AcpConfigOption, AcpContentBlock, AcpNewSessionResult, AcpPermissionOption, AcpPromptResult, AcpRequestHandlers, AcpSessionUpdate } from '../acp';
import { AgentConnection, AgentConnectionStart, AgentEmitter } from '../agentConnection';
import { absolutizePaths, ClineAgentEvent, ClineTurnTranslator, describeClineTool, NOVA_MCP_SERVER, PROCESS_RELATIVE_TOOLS, stopReasonOf } from './clineEvents';
import type { ClineCoreApi, ClineSdk, ClineTool, ClineToolApprovalRequest, ClineToolPolicy } from './clineSdk';

/** A model the Nova Agent can use, as the model picker lists it. */
export interface NovaAgentModel {
	/** Picker value; opaque, unique across providers. */
	readonly value: string;
	readonly name: string;
	readonly description?: string;
	readonly providerId: string;
	readonly modelId: string;
	readonly baseUrl?: string;
	readonly contextWindow?: number;
	readonly maxTokens?: number;
	/** Whether the model reads images. */
	readonly images?: boolean;
}

/** What each new Nova Agent session starts with; read again for every session. */
export interface NovaAgentSettings {
	readonly models: readonly NovaAgentModel[];
	/** Picker value of the model new sessions start with. */
	readonly defaultModel: string | undefined;
	readonly systemPrompt: string;
	readonly enableSubagents: boolean;
	/** Extra tools (memory...) built with the loaded SDK. */
	readonly tools: readonly ClineTool[];
	/** Tool policies on top of the Nova defaults (for the extra tools). */
	readonly toolPolicies?: Readonly<Record<string, ClineToolPolicy>>;
}

/** The parts of a log channel the connection writes to (vscode.LogOutputChannel has them all). */
export interface AgentLog {
	trace(message: string): void;
	info(message: string): void;
	warn(message: string): void;
	error(message: string): void;
}

export interface ClineConnectionOptions {
	readonly sdk: ClineSdk;
	/** The SDK's own folder (CLINE_DIR); the MCP settings file is written there. */
	readonly dataDir: string;
	readonly handlers: Pick<AcpRequestHandlers, 'requestPermission'>;
	readonly log: AgentLog;
	/** Settings of a new session in the given folder. */
	readonly settings: (cwd: string) => Promise<NovaAgentSettings>;
	/** API key of a provider, from Nova's secure storage; undefined for providers without one (local models). */
	readonly apiKey: (providerId: string) => Promise<string | undefined>;
	/** Remembers the model the user picked, so the next session starts with it. */
	readonly modelPicked?: (value: string) => void;
	/** Button labels of the permission prompt, in the IDE's language. */
	readonly permissionLabels?: { readonly allow: string; readonly reject: string; /** Title of an edit, `{0}` = file names. */ readonly edit?: string };
}

/** Nova's permission modes for the Nova Agent; `acceptEdits` and the read/search/edit kinds are what agentSessions auto-approves. */
export const NOVA_AGENT_MODES: readonly { readonly value: string; readonly name: string; readonly description: string; readonly clineMode: 'plan' | 'act' }[] = [
	{ value: 'default', name: 'Agente', description: 'Lê e busca sozinho; pede aprovação para editar arquivos e rodar comandos.', clineMode: 'act' },
	{ value: 'acceptEdits', name: 'Agente (aceitar edições)', description: 'Edita arquivos sem perguntar; comandos de terminal continuam pedindo aprovação.', clineMode: 'act' },
	{ value: 'plan', name: 'Planejar', description: 'Só lê, busca e planeja; não edita nem roda comandos.', clineMode: 'plan' },
];

export const MODEL_OPTION_ID = 'model';
export const MODE_OPTION_ID = 'mode';

/**
 * Tool policies of every Nova Agent session. `*` makes every tool not listed here ask first (Cline approves unlisted
 * tools by default); reading and searching run alone; editing goes through the bridge, which approves it in the
 * "accept edits" mode; terminal commands always ask (Nova rule).
 */
export function novaToolPolicies(extra?: Readonly<Record<string, ClineToolPolicy>>): Record<string, ClineToolPolicy> {
	return {
		'*': { autoApprove: false },
		read_files: { autoApprove: true },
		search_codebase: { autoApprove: true },
		skills: { autoApprove: true },
		spawn_agent: { autoApprove: true },
		submit_and_exit: { autoApprove: true },
		editor: { autoApprove: false },
		apply_patch: { autoApprove: false },
		fetch_web_content: { autoApprove: false },
		ask_question: { enabled: false },
		team_spawn_teammate: { enabled: false },
		team_shutdown_teammate: { enabled: false },
		...extra,
		run_commands: { autoApprove: false }
	};
}

/** The ACP description of the Nova MCP server becomes Cline's MCP settings (servers keyed by name, headers as a record). */
export function toClineMcpSettings(mcpServers: readonly unknown[]): { mcpServers: Record<string, object> } {
	const servers: Record<string, object> = {};
	for (const server of mcpServers as readonly { type?: string; name?: string; url?: string; headers?: readonly { name: string; value: string }[] }[]) {
		if (server?.name && server.url && (server.type === 'http' || server.type === 'sse')) {
			servers[server.name] = {
				type: server.type === 'http' ? 'streamableHttp' : 'sse',
				url: server.url,
				headers: Object.fromEntries((server.headers ?? []).map(header => [header.name, header.value]))
			};
		}
	}
	return { mcpServers: servers };
}

interface ClineSessionState {
	readonly cwd: string;
	model: NovaAgentModel;
	mode: string;
	models: readonly NovaAgentModel[];
	/** The turn running now; a new prompt waits for it (the chat never sends two at once, but a compact may follow a cancel). */
	turn: Promise<unknown> | undefined;
}

/** One Nova Agent: a `ClineCore` in this process; sessions are multiplexed over it like the sessions of an ACP agent process. */
export class ClineConnection implements AgentConnection {

	private readonly sessions = new Map<string, ClineSessionState>();
	private readonly updates = new AgentEmitter<{ sessionId: string; update: AcpSessionUpdate }>();
	private readonly exits = new AgentEmitter<number | null>();
	private disposed = false;
	readonly onDidUpdate = this.updates.event;
	readonly onDidExit = this.exits.event;

	private constructor(private readonly core: ClineCoreApi, private readonly options: ClineConnectionOptions) { }

	static async start(options: ClineConnectionOptions): Promise<AgentConnectionStart> {
		let connection: ClineConnection | undefined;
		const core = await options.sdk.ClineCore.create({
			clientName: 'nova-ide',
			backendMode: 'local',
			// A fixed id: without it the SDK reads the machine id, which only telemetry would use.
			distinctId: 'nova-ide',
			automation: false,
			capabilities: {
				requestToolApproval: (request: ClineToolApprovalRequest) => connection!.approveTool(request)
			}
		});
		connection = new ClineConnection(core, options);
		options.log.info('[Nova Agent] Cline core ready (local backend, no telemetry)');
		return { connection, agentName: 'Nova Agent', authMethods: [], imagePrompts: true };
	}

	get isAlive(): boolean {
		return !this.disposed;
	}

	async request<T>(method: string, params: unknown): Promise<T> {
		if (this.disposed) {
			throw new Error('The Nova Agent is not running.');
		}
		const p = params as Record<string, unknown>;
		switch (method) {
			case 'session/new':
				return await this.newSession(p.cwd as string, (p.mcpServers as unknown[]) ?? []) as T;
			case 'session/prompt':
				return await this.prompt(p.sessionId as string, p.prompt as AcpContentBlock[]) as T;
			case 'session/set_config_option':
				return await this.setConfigOption(p.sessionId as string, p.configId as string, p.value as string) as T;
			case 'session/set_mode':
				return await this.setConfigOption(p.sessionId as string, MODE_OPTION_ID, p.modeId as string) as T;
			case 'session/set_model':
				return await this.setConfigOption(p.sessionId as string, MODEL_OPTION_ID, p.modelId as string) as T;
			default:
				throw new Error(`Method not supported by the Nova Agent: ${method}`);
		}
	}

	notify(method: string, params: unknown): void {
		if (method === 'session/cancel' && !this.disposed) {
			const sessionId = (params as { sessionId: string }).sessionId;
			this.options.log.info(`[Nova Agent] cancel ${sessionId}`);
			void this.core.abort(sessionId, 'cancelled by the user').catch(error => this.options.log.warn(`[Nova Agent] abort failed: ${error}`));
		}
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		void this.core.dispose('nova agent connection closed').catch(() => undefined);
		this.exits.fire(0);
		this.updates.dispose();
		this.exits.dispose();
	}

	// --- sessions ---------------------------------------------------------------------------

	private async newSession(cwd: string, mcpServers: readonly unknown[]): Promise<AcpNewSessionResult> {
		const folder = path.normalize(cwd);
		const settings = await this.options.settings(folder);
		const model = settings.models.find(m => m.value === settings.defaultModel) ?? settings.models[0];
		if (!model) {
			throw new Error('The Nova Agent has no model yet. Run "Nova Agent: Add Model Provider" to add a provider or a local model.');
		}
		this.writeMcpSettings(mcpServers);
		const mode = NOVA_AGENT_MODES[0];
		const started = await this.core.start({
			config: {
				...await this.connectionOf(model),
				knownModels: knownModels(model),
				cwd: folder,
				workspaceRoot: folder,
				mode: mode.clineMode,
				enableTools: true,
				enableSpawnAgent: settings.enableSubagents,
				enableAgentTeams: false,
				systemPrompt: settings.systemPrompt,
				extraTools: [...settings.tools],
				// Cline's own compaction is off unless asked for: on, the session summarizes old messages with the same model at 90% of
				// the context window (falls back to trimming if the summary fails), instead of failing with a full context.
				compaction: { enabled: true, strategy: 'agentic' },
				hooks: {
					beforeTool: (context: { tool?: { name?: string }; input: unknown }) => context.tool?.name && PROCESS_RELATIVE_TOOLS.has(context.tool.name) ? { input: absolutizePaths(context.input, folder) } : undefined
				}
			},
			interactive: true,
			source: 'nova-ide',
			toolPolicies: novaToolPolicies(settings.toolPolicies),
			// No hooks or plugins from the opened folder: they would run code the user did not choose to run.
			localRuntime: { configExtensions: ['rules', 'skills', 'workflows'] }
		});
		this.sessions.set(started.sessionId, { cwd: folder, model, mode: mode.value, models: settings.models, turn: undefined });
		this.options.log.info(`[Nova Agent] new session ${started.sessionId}: ${model.providerId}/${model.modelId}, ${settings.models.length} models, cwd ${folder}`);
		return { sessionId: started.sessionId, configOptions: this.configOptions(started.sessionId) };
	}

	private configOptions(sessionId: string): AcpConfigOption[] {
		const state = this.sessions.get(sessionId)!;
		return [
			{
				id: MODEL_OPTION_ID, name: 'Model', category: 'model', type: 'select', currentValue: state.model.value,
				options: state.models.map(m => ({ value: m.value, name: m.name, description: m.description }))
			},
			{
				id: MODE_OPTION_ID, name: 'Mode', category: 'mode', type: 'select', currentValue: state.mode,
				options: NOVA_AGENT_MODES.map(m => ({ value: m.value, name: m.name, description: m.description }))
			}
		];
	}

	private async setConfigOption(sessionId: string, configId: string, value: string): Promise<{ configOptions: AcpConfigOption[] }> {
		const state = this.requireSession(sessionId);
		if (configId === MODE_OPTION_ID) {
			if (!NOVA_AGENT_MODES.some(m => m.value === value)) {
				throw new Error(`Unknown config option value: ${value}`);
			}
			state.mode = value;
		} else if (configId === MODEL_OPTION_ID) {
			// The picker may list a model added after this session started.
			const model = state.models.find(m => m.value === value) ?? (await this.options.settings(state.cwd)).models.find(m => m.value === value);
			if (!model) {
				throw new Error(`Unknown config option value: ${value}`);
			}
			await this.core.updateSessionConnection(sessionId, await this.connectionOf(model));
			state.model = model;
			this.options.modelPicked?.(value);
		} else {
			throw new Error(`Unknown config option: ${configId}`);
		}
		this.options.log.info(`[Nova Agent] session ${sessionId}: ${configId} → ${value}`);
		return { configOptions: this.configOptions(sessionId) };
	}

	private async connectionOf(model: NovaAgentModel): Promise<{ providerId: string; modelId: string; apiKey?: string; baseUrl?: string }> {
		const apiKey = await this.options.apiKey(model.providerId);
		return {
			providerId: model.providerId,
			modelId: model.modelId,
			// openai-compatible servers (llama.cpp, LM Studio...) want some key even when they ignore it.
			apiKey: apiKey ?? (model.baseUrl ? 'nova-local' : undefined),
			...model.baseUrl ? { baseUrl: model.baseUrl } : {}
		};
	}

	/** The MCP servers of the session (the Nova browser bridge) in the file the SDK reads them from when a session starts. */
	private writeMcpSettings(mcpServers: readonly unknown[]): void {
		const file = path.join(this.options.dataDir, 'nova_mcp_settings.json');
		try {
			fs.mkdirSync(this.options.dataDir, { recursive: true });
			fs.writeFileSync(file, JSON.stringify(toClineMcpSettings(mcpServers), null, '\t'), { encoding: 'utf8', mode: 0o600 });
		} catch (error) {
			this.options.log.warn(`[Nova Agent] could not write the MCP settings: ${error}`);
		}
	}

	private requireSession(sessionId: string): ClineSessionState {
		const state = this.sessions.get(sessionId);
		if (!state) {
			throw new Error(`Unknown Nova Agent session: ${sessionId}`);
		}
		return state;
	}

	// --- prompts ---------------------------------------------------------------------------

	private async prompt(sessionId: string, blocks: readonly AcpContentBlock[]): Promise<AcpPromptResult> {
		const state = this.requireSession(sessionId);
		await state.turn?.catch(() => undefined);
		const run = this.runTurn(sessionId, state, blocks);
		state.turn = run;
		try {
			return await run;
		} finally {
			if (state.turn === run) {
				state.turn = undefined;
			}
		}
	}

	private async runTurn(sessionId: string, state: ClineSessionState, blocks: readonly AcpContentBlock[]): Promise<AcpPromptResult> {
		const { text, userImages, userFiles } = toClineInput(blocks);
		const translator = new ClineTurnTranslator(Date.now().toString(36), state.cwd, state.model.contextWindow);
		const unsubscribe = this.core.subscribe(event => {
			if (event.type !== 'agent_event' || event.payload.sessionId !== sessionId) {
				return;
			}
			for (const update of translator.translate(event.payload.event as ClineAgentEvent)) {
				this.updates.fire({ sessionId, update });
			}
		}, { sessionId });
		try {
			const clineMode = NOVA_AGENT_MODES.find(m => m.value === state.mode)?.clineMode ?? 'act';
			const result = await this.core.send({
				sessionId,
				prompt: text,
				mode: clineMode,
				...userImages.length ? { userImages } : {},
				...userFiles.length ? { userFiles } : {}
			});
			if (!result) {
				throw new Error(translator.lastError ?? 'The Nova Agent returned no result.');
			}
			if (result.finishReason === 'error') {
				throw new Error(translator.lastError ?? 'The model call failed.');
			}
			return {
				stopReason: stopReasonOf(result.finishReason),
				usage: {
					inputTokens: result.usage.inputTokens,
					outputTokens: result.usage.outputTokens,
					cachedReadTokens: result.usage.cacheReadTokens,
					cachedWriteTokens: result.usage.cacheWriteTokens,
					totalTokens: result.usage.inputTokens + result.usage.outputTokens
				}
			};
		} catch (error) {
			throw new Error(explainProviderError(error, state.model));
		} finally {
			unsubscribe();
		}
	}

	// --- approvals -------------------------------------------------------------------------

	/**
	 * Cline asks before every tool whose policy is not auto-approved. The Nova browser tools are approved here (they ask
	 * the user themselves when it matters); everything else goes through the same `session/request_permission` flow as an
	 * ACP agent, which auto-approves by the session's mode and otherwise asks on the desktop and on a paired phone.
	 */
	private async approveTool(request: ClineToolApprovalRequest): Promise<{ approved: boolean; reason?: string }> {
		if (request.toolName.startsWith(`${NOVA_MCP_SERVER}__`)) {
			return { approved: true };
		}
		const state = this.sessions.get(request.sessionId);
		const described = describeClineTool(request.toolName, request.input, state?.cwd ?? process.cwd());
		const options: AcpPermissionOption[] = [
			{ optionId: 'allow_once', name: this.options.permissionLabels?.allow ?? 'Allow', kind: 'allow_once' },
			{ optionId: 'reject_once', name: this.options.permissionLabels?.reject ?? 'Reject', kind: 'reject_once' }
		];
		const files = described.paths.map(file => path.basename(file)).join(', ');
		const title = described.kind === 'edit' && files ? (this.options.permissionLabels?.edit ?? 'Edit {0}').replace('{0}', files) : described.title || files || request.toolName;
		try {
			const answer = await this.options.handlers.requestPermission({
				sessionId: request.sessionId,
				toolCall: { title, kind: described.kind, locations: described.paths.map(file => ({ path: file })) },
				options
			});
			const approved = answer.outcome.outcome === 'selected' && answer.outcome.optionId === 'allow_once';
			this.options.log.info(`[Nova Agent] ${request.toolName} ${approved ? 'approved' : 'rejected'}`);
			return approved ? { approved } : { approved, reason: 'The user rejected this tool call.' };
		} catch (error) {
			this.options.log.warn(`[Nova Agent] permission request failed: ${error}`);
			return { approved: false, reason: 'The permission request failed.' };
		}
	}
}

/** Text, images and files of an ACP prompt as Cline takes them. */
export function toClineInput(blocks: readonly AcpContentBlock[]): { text: string; userImages: string[]; userFiles: string[] } {
	const texts: string[] = [];
	const userImages: string[] = [];
	const userFiles: string[] = [];
	for (const block of blocks) {
		if (block.type === 'text') {
			texts.push(block.text);
		} else if (block.type === 'image') {
			userImages.push(`data:${block.mimeType};base64,${block.data}`);
		} else if (block.type === 'resource_link') {
			try {
				userFiles.push(block.uri.startsWith('file:') ? fileURLToPath(block.uri) : block.uri);
			} catch {
				texts.push(block.uri);
			}
		}
	}
	return { text: texts.join('\n\n'), userImages, userFiles };
}

/** Model metadata for the SDK, so a model it does not know (a local one) still gets its context window and automatic compaction. */
function knownModels(model: NovaAgentModel): Record<string, object> | undefined {
	if (!model.contextWindow) {
		return undefined;
	}
	return {
		[model.modelId]: {
			id: model.modelId,
			name: model.name,
			contextWindow: model.contextWindow,
			maxInputTokens: model.contextWindow,
			maxTokens: model.maxTokens ?? 8192,
			capabilities: ['tools', 'streaming', ...model.images ? ['images'] : []]
		}
	};
}

/** A provider error with what the user can do about it. */
export function explainProviderError(error: unknown, model: NovaAgentModel): string {
	const message = error instanceof Error ? error.message : String(error);
	if (/\b401\b|unauthori[sz]ed|invalid.{0,20}(api[ _-]?key|x-api-key)|incorrect api key|authentication/i.test(message)) {
		return `${model.providerId} rejected the API key (${message}). Run "Nova Agent: Add Model Provider" to set it again.`;
	}
	if (/ECONNREFUSED|fetch failed|ENOTFOUND|connect/i.test(message) && model.baseUrl) {
		return `Could not reach ${model.baseUrl} for ${model.modelId} (${message}). Check that the local model server is running.`;
	}
	return message;
}
