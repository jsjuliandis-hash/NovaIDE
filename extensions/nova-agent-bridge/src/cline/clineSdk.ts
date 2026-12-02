/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Loads the Cline SDK (@cline/sdk, Apache-2.0) into this extension host. The SDK is ESM only
 *  and this extension is CommonJS, so it is loaded with a real dynamic import of its file URL.
 *  Only the parts Nova uses are typed here, so an SDK update that changes them shows up in one
 *  place. No vscode import, so the unit tests can run it under plain Node.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';

/** Tool approval request from Cline (see @cline/shared llms/tools.d.ts). */
export interface ClineToolApprovalRequest {
	readonly sessionId: string;
	readonly agentId: string;
	readonly toolCallId: string;
	readonly toolName: string;
	readonly input: unknown;
}

export interface ClineToolPolicy {
	readonly enabled?: boolean;
	readonly autoApprove?: boolean;
}

/** Model metadata (see @cline/shared llms/model-info.d.ts). */
export interface ClineModelInfo {
	readonly id: string;
	readonly name?: string;
	readonly contextWindow?: number;
	readonly maxInputTokens?: number;
	readonly maxTokens?: number;
	readonly capabilities?: readonly string[];
	readonly status?: string;
	readonly operation?: string;
	readonly releaseDate?: string;
	readonly reasoningOptions?: readonly { readonly type: string; readonly values?: readonly string[] }[];
}

export interface ClineProviderInfo {
	readonly id: string;
	readonly name: string;
	readonly description?: string;
	readonly baseUrl?: string;
	readonly defaultModelId?: string;
	readonly env?: readonly string[];
	readonly client?: string;
}

/** The result of one turn (see @cline/shared AgentResult). */
export interface ClineTurnResult {
	readonly text: string;
	readonly finishReason: string;
	readonly iterations: number;
	readonly usage: { readonly inputTokens: number; readonly outputTokens: number; readonly cacheReadTokens?: number; readonly cacheWriteTokens?: number; readonly totalCost?: number };
	readonly model?: { readonly id: string; readonly provider: string; readonly info?: ClineModelInfo };
}

export interface ClineCoreEvent {
	readonly type: string;
	readonly payload: { readonly sessionId?: string; readonly event?: unknown; readonly status?: string; readonly reason?: string; readonly [key: string]: unknown };
}

/** An agent tool built with `createTool`; opaque to Nova. */
export type ClineTool = object;

export interface ClineToolDefinition<TInput> {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: object;
	execute(input: TInput, context: unknown): Promise<unknown>;
}

/** The parts of `ClineCore` Nova uses. */
export interface ClineCoreApi {
	start(input: object): Promise<{ readonly sessionId: string }>;
	send(input: { sessionId: string; prompt: string; mode?: string; userImages?: string[]; userFiles?: string[] }): Promise<ClineTurnResult | undefined>;
	abort(sessionId: string, reason?: unknown): Promise<void>;
	stop(sessionId: string): Promise<void>;
	dispose(reason?: string): Promise<void>;
	subscribe(listener: (event: ClineCoreEvent) => void, options?: { sessionId?: string }): () => void;
	updateSessionConnection(sessionId: string, updates: { providerId?: string; modelId?: string; apiKey?: string; baseUrl?: string; reasoningEffort?: string | null }): Promise<void>;
	readonly automation: ClineAutomationApi;
}

/** Scheduled tasks of `ClineCore` (cron specs in a folder, runs in SQLite). */
export interface ClineAutomationApi {
	start(): Promise<void>;
	stop(): Promise<void>;
	reconcileNow(): Promise<void>;
	listSpecs(options?: { includeRemoved?: boolean; limit?: number }): readonly ClineAutomationSpec[];
	listRuns(options?: { specId?: string; limit?: number }): readonly ClineAutomationRun[];
}

export interface ClineAutomationSpec {
	readonly specId: string;
	readonly title?: string;
	readonly triggerKind?: string;
	readonly schedule?: string;
	readonly enabled?: boolean;
	readonly parseStatus?: string;
	readonly parseError?: string;
	readonly sourcePath?: string;
	readonly nextRunAt?: string;
	readonly [key: string]: unknown;
}

export interface ClineAutomationRun {
	readonly runId: string;
	readonly specId: string;
	readonly status: string;
	readonly sessionId?: string;
	readonly startedAt?: string;
	readonly completedAt?: string;
	readonly error?: string;
	readonly reportPath?: string;
	readonly [key: string]: unknown;
}

export interface ClineSdk {
	readonly ClineCore: { create(options: object): Promise<ClineCoreApi> };
	createTool<TInput>(definition: ClineToolDefinition<TInput>): ClineTool;
	readonly Llms: {
		getAllProviders(): Promise<readonly ClineProviderInfo[]>;
		getModelsForProvider(providerId: string): Promise<Readonly<Record<string, ClineModelInfo>>>;
		getProvider(providerId: string): Promise<ClineProviderInfo | undefined>;
	};
}

/** Where the SDK lives in this extension's node_modules. */
export function clineSdkEntry(extensionRoot: string): string {
	return path.join(extensionRoot, 'node_modules', '@cline', 'sdk', 'dist', 'index.js');
}

// A real `import()`: TypeScript would turn a plain one into `require`, which cannot load this ESM-only package.
const importModule = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<unknown>;
const loaded = new Map<string, Promise<ClineSdk>>();

/**
 * Loads the SDK once per entry file. The data folders and the "no telemetry" switches are set before the
 * first import, because the SDK reads some of them when its modules load.
 */
export function loadClineSdk(entry: string, environment: Readonly<Record<string, string>>): Promise<ClineSdk> {
	let sdk = loaded.get(entry);
	if (!sdk) {
		for (const [name, value] of Object.entries(environment)) {
			process.env[name] = value;
		}
		sdk = fs.promises.access(entry).then(() => importModule(pathToFileURL(entry).href) as Promise<ClineSdk>);
		loaded.set(entry, sdk);
		sdk.catch(() => loaded.delete(entry));
	}
	return sdk;
}

/** Environment for the SDK: its folders under Nova's storage, no telemetry, nothing under the user's home. */
export function clineEnvironment(dataDir: string): Record<string, string> {
	return {
		CLINE_DIR: dataDir,
		CLINE_DATA_DIR: path.join(dataDir, 'data'),
		CLINE_MCP_SETTINGS_PATH: path.join(dataDir, 'nova_mcp_settings.json'),
		CLINE_TELEMETRY_DISABLED: '1',
		CLINE_NO_AUTO_UPDATE: '1',
		DO_NOT_TRACK: '1'
	};
}
