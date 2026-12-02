/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  The vscode side of the Nova Agent (the Cline SDK inside this extension host): its folder in
 *  Nova's storage, the models and API keys (keys only in the SecretStorage), the persona, the
 *  long-term memory, skills and scheduled tasks, and the commands that manage them.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { AcpRequestHandlers } from './acp';
import type { AgentConnectionStart } from './agentConnection';
import { ClineConnection, NovaAgentModel, NovaAgentSettings } from './cline/clineConnection';
import { ClineSdk, clineEnvironment, clineSdkEntry, loadClineSdk } from './cline/clineSdk';
import { catalogModels, discoverLocalModels, NovaProviderEntry, POPULAR_PROVIDERS, SELF_HOSTED_PROVIDERS } from './cline/novaModels';
import { memoryToolDefinition, NovaMemory } from './cline/novaMemory';
import { buildSystemPrompt, readSoul } from './cline/novaPrompt';
import { NovaSchedules } from './cline/novaSchedules';

const PROVIDERS_KEY = 'novaAgent.providers';
const LAST_MODEL_KEY = 'novaAgent.lastModel';
const SETTINGS = 'nova.agents.novaAgent';

/** Everything the Nova Agent needs from this extension, shared by the chat sessions and the commands. */
export class NovaAgentRuntime implements vscode.Disposable {

	readonly dataDir: string;
	private readonly memory: NovaMemory;
	private readonly modelsChanged = new vscode.EventEmitter<void>();
	/** Fires when the model list changes (a provider was added or removed), so new chats get the new list. */
	readonly onDidChangeModels = this.modelsChanged.event;
	private readonly disposables: vscode.Disposable[] = [this.modelsChanged];
	private schedules: NovaSchedules | undefined;

	constructor(private readonly context: vscode.ExtensionContext, private readonly log: vscode.LogOutputChannel) {
		this.dataDir = vscode.Uri.joinPath(context.globalStorageUri, 'nova-agent').fsPath;
		this.memory = new NovaMemory(path.join(this.dataDir, 'memory'));
		this.disposables.push(vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(`${SETTINGS}.localEndpoints`)) {
				this.modelsChanged.fire();
			}
		}));
	}

	dispose(): void {
		this.schedules?.dispose();
		this.disposables.forEach(d => d.dispose());
	}

	/** Loads the SDK (once) with its folders under Nova's storage and telemetry off. */
	sdk(): Promise<ClineSdk> {
		fs.mkdirSync(this.dataDir, { recursive: true });
		return loadClineSdk(clineSdkEntry(this.context.extensionPath), clineEnvironment(this.dataDir));
	}

	/** Starts the agent for the chat sessions; called by AgentSessionProvider when the first Nova Agent chat needs it. */
	async start(handlers: AcpRequestHandlers): Promise<AgentConnectionStart> {
		const sdk = await this.sdk();
		await this.installNovaSkill();
		return ClineConnection.start({
			sdk,
			dataDir: this.dataDir,
			handlers,
			log: this.log,
			settings: cwd => this.settings(sdk, cwd),
			apiKey: async providerId => (await this.context.secrets.get(secretKey(providerId))) || undefined,
			modelPicked: value => void this.context.globalState.update(LAST_MODEL_KEY, value),
			permissionLabels: { allow: vscode.l10n.t('Allow'), reject: vscode.l10n.t('Reject'), edit: vscode.l10n.t('Edit {0}') }
		});
	}

	// --- settings of a new session ------------------------------------------------------------

	private async settings(sdk: ClineSdk, cwd: string): Promise<NovaAgentSettings> {
		const config = vscode.workspace.getConfiguration(SETTINGS);
		const models = await this.models(sdk);
		const useMemory = config.get<boolean>('memory.enabled', true);
		const enableSubagents = config.get<boolean>('subagents.enabled', true);
		const soul = readSoul(this.soulFile());
		let manual: string | undefined;
		try {
			manual = await vscode.commands.executeCommand<string | undefined>('novaBrowserBridge.ideManual', 'compact');
		} catch {
			manual = undefined;
		}
		const systemPrompt = buildSystemPrompt({
			soul,
			cwd,
			manual,
			memory: useMemory ? this.memory.snapshot() : '',
			platform: process.platform,
			hasMemoryTool: useMemory,
			hasSubagents: enableSubagents
		});
		const tools = useMemory ? [sdk.createTool(memoryToolDefinition(this.memory))] : [];
		const configured = config.get<string>('defaultModel', '');
		const last = this.context.globalState.get<string>(LAST_MODEL_KEY);
		const defaultModel = [configured, last].find(value => value && models.some(m => m.value === value));
		this.log.info(`[Nova Agent] session settings: ${models.length} models, default ${defaultModel ?? models[0]?.value ?? 'none'}, system prompt ${systemPrompt.length} characters, memory ${useMemory ? 'on' : 'off'}, subagents ${enableSubagents ? 'on' : 'off'}`);
		return {
			models,
			defaultModel,
			systemPrompt,
			enableSubagents,
			tools,
			toolPolicies: useMemory ? { memory: { autoApprove: true } } : undefined
		};
	}

	/** Local models first (they cost nothing), then the models of each added provider. */
	async models(sdk?: ClineSdk): Promise<NovaAgentModel[]> {
		const loaded = sdk ?? await this.sdk();
		const endpoints = vscode.workspace.getConfiguration(SETTINGS).get<string[]>('localEndpoints', []);
		const local = await discoverLocalModels(endpoints, (url, init) => fetch(url, init));
		const providers = this.providers();
		const catalog = (await Promise.all(providers.map(provider => catalogModels(loaded, provider, (url, init) => fetch(url, init))))).flat();
		return [...local, ...catalog];
	}

	providers(): NovaProviderEntry[] {
		return this.context.globalState.get<NovaProviderEntry[]>(PROVIDERS_KEY, []);
	}

	// --- commands -------------------------------------------------------------------------------

	/** Adds a provider: picks it from Cline's catalog, asks for the key (and the address, for self-hosted ones). */
	async addProvider(): Promise<void> {
		const sdk = await this.sdk();
		const all = [...await sdk.Llms.getAllProviders()];
		const rank = (id: string) => {
			const index = POPULAR_PROVIDERS.indexOf(id);
			return index < 0 ? POPULAR_PROVIDERS.length : index;
		};
		all.sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
		const added = new Set(this.providers().map(p => p.providerId));
		const picked = await vscode.window.showQuickPick(all.map(provider => ({
			label: provider.name,
			description: [provider.id, added.has(provider.id) ? vscode.l10n.t('added') : undefined].filter(Boolean).join(' · '),
			detail: provider.description,
			provider
		})), { title: vscode.l10n.t('Nova Agent: Add Model Provider'), placeHolder: vscode.l10n.t('Choose the provider (type to filter)'), matchOnDescription: true, ignoreFocusOut: true });
		if (!picked) {
			return;
		}
		const provider = picked.provider;
		let baseUrl: string | undefined;
		const selfHosted = SELF_HOSTED_PROVIDERS.has(provider.id);
		if (selfHosted) {
			baseUrl = await vscode.window.showInputBox({
				title: vscode.l10n.t('{0}: Server Address', provider.name),
				prompt: vscode.l10n.t('Base URL of the API, for example http://127.0.0.1:11434/v1'),
				value: provider.baseUrl ?? 'http://127.0.0.1:11434/v1',
				ignoreFocusOut: true
			});
			if (!baseUrl) {
				return;
			}
		}
		const key = await vscode.window.showInputBox({
			title: vscode.l10n.t('{0} API Key', provider.name),
			prompt: selfHosted
				? vscode.l10n.t('Optional for a local server. The key is kept in the secure storage of Nova IDE.')
				: vscode.l10n.t('The key is kept in the secure storage of Nova IDE and only sent to {0}.', provider.name),
			password: true,
			ignoreFocusOut: true
		});
		if (key === undefined || (!key.trim() && !selfHosted)) {
			return;
		}
		if (key.trim()) {
			await this.context.secrets.store(secretKey(provider.id), key.trim());
		}
		const entry: NovaProviderEntry = { providerId: provider.id, name: provider.name, ...baseUrl ? { baseUrl: baseUrl.trim().replace(/\/+$/, '') } : {} };
		await this.context.globalState.update(PROVIDERS_KEY, [...this.providers().filter(p => p.providerId !== provider.id), entry]);
		const count = (await catalogModels(sdk, entry, (url, init) => fetch(url, init))).length;
		this.log.info(`[Nova Agent] provider ${provider.id} added (${count} models)`);
		this.modelsChanged.fire();
		void vscode.window.showInformationMessage(vscode.l10n.t('{0} added: {1} models in the Nova Agent model picker of new chats.', provider.name, count));
	}

	async removeProvider(): Promise<void> {
		const providers = this.providers();
		if (!providers.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t('No model provider was added to the Nova Agent yet.'));
			return;
		}
		const picked = await vscode.window.showQuickPick(providers.map(provider => ({ label: provider.name, description: provider.baseUrl ?? provider.providerId, provider })), { title: vscode.l10n.t('Nova Agent: Remove Model Provider'), ignoreFocusOut: true });
		if (!picked) {
			return;
		}
		await this.context.secrets.delete(secretKey(picked.provider.providerId));
		await this.context.globalState.update(PROVIDERS_KEY, providers.filter(p => p.providerId !== picked.provider.providerId));
		this.modelsChanged.fire();
		void vscode.window.showInformationMessage(vscode.l10n.t('{0} removed from the Nova Agent, together with its key.', picked.provider.name));
	}

	async editPersona(): Promise<void> {
		fs.mkdirSync(this.dataDir, { recursive: true });
		readSoul(this.soulFile());
		await vscode.window.showTextDocument(vscode.Uri.file(this.soulFile()));
		void vscode.window.setStatusBarMessage(vscode.l10n.t('The persona applies to the next Nova Agent chat.'), 8000);
	}

	async openMemory(): Promise<void> {
		const picked = await vscode.window.showQuickPick([
			{ label: vscode.l10n.t('What the Agent Learned'), description: 'MEMORY.md', target: 'memory' as const },
			{ label: vscode.l10n.t('About You'), description: 'USER.md', target: 'user' as const }
		], { title: vscode.l10n.t('Nova Agent: Open Memory') });
		if (!picked) {
			return;
		}
		const file = this.memory.file(picked.target);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		if (!fs.existsSync(file)) {
			fs.writeFileSync(file, '', 'utf8');
		}
		await vscode.window.showTextDocument(vscode.Uri.file(file));
	}

	async openSkillsFolder(): Promise<void> {
		const folder = path.join(this.dataDir, 'skills');
		fs.mkdirSync(folder, { recursive: true });
		await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(folder));
		void vscode.window.showInformationMessage(vscode.l10n.t('Each skill is a folder with a SKILL.md file. The Nova Agent also reads the skills shared by your agents (~/.agents/skills) and those of the open project (.claude/skills, .agents/skills, .cline/skills).'));
	}

	/** Scheduled tasks: created on first use, so a window that never uses them starts nothing. */
	async manageSchedules(): Promise<void> {
		this.schedules ??= new NovaSchedules(this, this.log);
		await this.schedules.manage();
	}

	/** Starts the scheduler when the user has scheduled tasks (called at startup). */
	async resumeSchedules(): Promise<void> {
		if (NovaSchedules.hasSpecs(this.dataDir)) {
			this.schedules ??= new NovaSchedules(this, this.log);
			await this.schedules.ensureStarted();
		}
	}

	apiKey(providerId: string): Thenable<string | undefined> {
		return this.context.secrets.get(secretKey(providerId));
	}

	private soulFile(): string {
		return path.join(this.dataDir, 'SOUL.md');
	}

	/** The full Nova IDE manual as a skill the agent can load on demand (the compact one is in the system prompt). */
	private async installNovaSkill(): Promise<void> {
		try {
			const manual = await vscode.commands.executeCommand<string | undefined>('novaBrowserBridge.ideManual', 'full');
			if (!manual?.startsWith('---')) {
				return;
			}
			const folder = path.join(this.dataDir, 'skills', 'nova-ide');
			fs.mkdirSync(folder, { recursive: true });
			const file = path.join(folder, 'SKILL.md');
			if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== manual) {
				fs.writeFileSync(file, manual, 'utf8');
			}
		} catch (error) {
			this.log.warn(`[Nova Agent] could not install the Nova IDE skill: ${error}`);
		}
	}
}

function secretKey(providerId: string): string {
	return `nova.agents.nova-agent.key.${providerId}`;
}
