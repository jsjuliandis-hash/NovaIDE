/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Registers external CLI agents that speak the Agent Client Protocol as chat session types,
 *  so they run in the background and talk through the Chat view.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AgentDefinition, AgentSessionProvider, clearChatAndAnnounceSummary } from './agentSessions';
import { ClaudePtyRuntime } from './claudePty/claudePtyRuntime';
import { CliSetupService, refreshProcessPath } from './cliSetup';
import { migrateOldAgentData, PERSONA_FILE_NAME, personaContent, promptsFolder, writeIfMissing } from './nativeAgent/novaAgentFeatures';
import { NovaSchedules } from './nativeAgent/novaSchedules';
import { remotePermissions, type INovaAgentRemoteApi } from './remotePermissions';
import { RecentMetrics } from './requestMetrics';
import { SummaryStore } from './summaryStore';

const AGENTS: readonly AgentDefinition[] = [
	{
		type: 'nova-opencode',
		label: 'OpenCode CLI',
		settingsSection: 'nova.agents.opencode',
		defaultCommand: 'opencode',
		defaultArgs: ['acp'],
		loginHint: 'opencode auth login',
		icon: 'nova-logo-opencode',
		defaultVendor: 'opencode'
	},
	{
		type: 'nova-claude-code',
		label: 'Claude Code',
		settingsSection: 'nova.agents.claudeCode',
		defaultCommand: 'npx',
		defaultArgs: ['-y', '@agentclientprotocol/claude-agent-acp'],
		loginHint: 'claude',
		icon: 'nova-logo-claude-code',
		defaultVendor: 'anthropic',
		usageSemantics: 'request-sum',
		// Claude Code decides by itself what is safe and asks only for risky actions; the user can still pick another mode.
		defaultOptions: { mode: 'auto' }
	},
	{
		type: 'nova-codex',
		label: 'Codex CLI',
		settingsSection: 'nova.agents.codex',
		defaultCommand: 'npx',
		defaultArgs: ['-y', '@agentclientprotocol/codex-acp'],
		loginHint: 'codex login',
		icon: 'nova-logo-codex',
		defaultVendor: 'openai',
		usageSemantics: 'last-call'
	},
	{
		// Google's Antigravity CLI (agy), signed in with the Google account: it uses the quota of the AI Pro and
		// Ultra plans, which the Gemini CLI (removed on 2026-12-06) did not (it needed a paid API key).
		type: 'nova-antigravity',
		label: 'Antigravity CLI',
		settingsSection: 'nova.agents.antigravity',
		defaultCommand: 'agy',
		defaultArgs: ['acp'],
		loginHint: 'agy acp --login',
		icon: 'nova-logo-google',
		defaultVendor: 'google'
	},
	{
		type: 'nova-grok',
		label: 'Grok CLI',
		settingsSection: 'nova.agents.grok',
		defaultCommand: 'grok',
		defaultArgs: ['agent', 'stdio'],
		loginHint: 'grok login',
		icon: 'nova-logo-xai',
		defaultVendor: 'xai'
	}
	// NVIDIA and OpenRouter are not agents here: they only hand out API keys, which the Nova Agent uses
	// through "Add Models" (Language Models) of the Chat.
];

/** Handed to the other Nova extensions through `getExtension('nova-ide.nova-agent-bridge').exports`. */
export interface INovaAgentBridgeApi {
	readonly remote: INovaAgentRemoteApi;
}

export function activate(context: vscode.ExtensionContext): INovaAgentBridgeApi {
	const log = vscode.window.createOutputChannel('Nova Agents', { log: true });
	context.subscriptions.push(log);
	const metrics = new RecentMetrics();
	const providers = new Map<string, AgentSessionProvider>();
	const store = new SummaryStore(context.globalStorageUri);
	const claudePtyRuntime = new ClaudePtyRuntime(context.globalStorageUri.fsPath, log);
	context.subscriptions.push(claudePtyRuntime);
	for (const baseAgent of AGENTS) {
		const agent: AgentDefinition = baseAgent.type === 'nova-claude-code'
			? {
				...baseAgent,
				startConnection: (cwd, env, handlers) => {
					const transport = vscode.workspace.getConfiguration('nova.agents.claudeCode').get<string>('transport', 'acp');
					return transport === 'interactive-pty' ? claudePtyRuntime.start(cwd, env, handlers) : undefined;
				}
			}
			: baseAgent;
		const provider = new AgentSessionProvider(agent, context.secrets, log, metrics, store);
		context.subscriptions.push(provider);
		providers.set(agent.type, provider);
	}
	context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
		if (
			event.affectsConfiguration('nova.agents.claudeCode.transport')
			|| event.affectsConfiguration('nova.agents.claudeCode.cliCommand')
			|| event.affectsConfiguration('nova.agents.claudeCode.extraArgs')
		) {
			const transport = vscode.workspace.getConfiguration('nova.agents.claudeCode').get<string>('transport', 'acp');
			log.info(`[Claude Code] transport configuration changed (transport=${transport}); restarting provider`);
			providers.get('nova-claude-code')?.restart(true);
		}
	}));
	// CLIs installed after the IDE started (by the installer or by the Install button of the Chat) are found by the agents.
	void refreshProcessPath().catch(error => log.warn(`[Nova Agents] could not read the PATH of the system: ${error}`));
	new CliSetupService(new Map(AGENTS.map(agent => [agent.type, agent])), log).register(context);
	context.subscriptions.push(vscode.commands.registerCommand('novaAgentBridge.resumeSaved', () => resumeSaved(store, providers)));
	context.subscriptions.push(vscode.commands.registerCommand('novaAgentBridge.showLog', () => log.show()));
	context.subscriptions.push(vscode.commands.registerCommand('novaAgentBridge.exportMetrics', () => exportMetrics(metrics)));
	registerNovaAgentFeatures(context, log);
	void moveGatewayKeysToAddModels(context, log);
	return { remote: remotePermissions };
}

/** API keys of the old NVIDIA and OpenRouter agent sessions (removed on 2026-12-03), and the "Add Models" vendor each one goes to. */
const OLD_GATEWAY_KEYS: readonly { readonly secret: string; readonly vendor: string }[] = [
	{ secret: 'nova.agents.nova-nvidia.NVIDIA_API_KEY', vendor: 'nvidia' },
	{ secret: 'nova.agents.nova-openrouter.OPENROUTER_API_KEY', vendor: 'openrouter' },
];

/**
 * The NVIDIA and OpenRouter keys the user had given to the old agent sessions go to "Add Models", where the
 * Nova Agent uses them; once per key. A vendor that already has a group there keeps it.
 */
async function moveGatewayKeysToAddModels(context: vscode.ExtensionContext, log: vscode.LogOutputChannel): Promise<void> {
	for (const { secret, vendor } of OLD_GATEWAY_KEYS) {
		const doneKey = `movedToAddModels.${secret}`;
		if (context.globalState.get<boolean>(doneKey)) {
			continue;
		}
		try {
			const key = await context.secrets.get(secret);
			if (key) {
				const added = await vscode.commands.executeCommand<boolean>('_nova.chat.addApiKeyGroup', vendor, key);
				log.info(`[Nova Agents] the ${vendor} key of the old agent session ${added ? 'was added to Add Models' : 'was not needed: Add Models already has a group'}`);
			}
			await context.globalState.update(doneKey, true);
		} catch (error) {
			log.warn(`[Nova Agents] could not move the ${vendor} key to Add Models: ${error}`);
		}
	}
}

/** Nova Agent (the native agent of the Chat): persona, memory, skills and scheduled tasks. */
function registerNovaAgentFeatures(context: vscode.ExtensionContext, log: vscode.LogOutputChannel): void {
	// The folder of the old Nova Agent (Cline SDK): its schedules stay where they were; persona and memory are brought over once.
	const dataDir = path.join(context.globalStorageUri.fsPath, 'nova-agent');
	const storage = context.globalStorageUri.fsPath;
	if (fs.existsSync(dataDir)) {
		try {
			const migrated = migrateOldAgentData(dataDir, storage);
			if (migrated.persona || migrated.memories.length) {
				log.info(`[Nova Agent] brought over from the old agent: ${[migrated.persona, ...migrated.memories].filter(Boolean).join(', ')}`);
			}
		} catch (error) {
			log.warn(`[Nova Agent] could not bring over the old agent's persona and memory: ${error}`);
		}
	}
	const schedules = new NovaSchedules(dataDir, log);
	context.subscriptions.push(schedules);
	context.subscriptions.push(vscode.commands.registerCommand('novaAgentBridge.novaAgent.editPersona', async () => {
		const file = path.join(promptsFolder(storage), PERSONA_FILE_NAME);
		writeIfMissing(file, personaContent());
		await vscode.window.showTextDocument(vscode.Uri.file(file));
		void vscode.window.setStatusBarMessage(vscode.l10n.t('The persona applies to the next message of every Nova Agent chat.'), 8000);
	}));
	context.subscriptions.push(vscode.commands.registerCommand('novaAgentBridge.novaAgent.openMemory', () => vscode.commands.executeCommand('github.copilot.chat.tools.memory.showMemories')));
	context.subscriptions.push(vscode.commands.registerCommand('novaAgentBridge.novaAgent.openSkills', () => vscode.commands.executeCommand('aiCustomization.openManagementEditor', { section: 'skills' })));
	context.subscriptions.push(vscode.commands.registerCommand('novaAgentBridge.novaAgent.schedules', () => schedules.manage()));
	// Scheduled tasks keep running in later sessions; the scheduler only starts when there is a task.
	if (NovaSchedules.hasSpecs(dataDir)) {
		void schedules.ensureStarted().catch(error => log.warn(`[Nova Agent] could not resume the scheduled tasks: ${error}`));
	}
}

/**
 * Lists the saved conversation summaries (newest first, filterable by code, title or agent) and opens a new chat of the
 * agent that wrote the one picked. The summary goes with the first message of that chat; no model call loads it.
 */
async function resumeSaved(store: SummaryStore, providers: ReadonlyMap<string, AgentSessionProvider>): Promise<void> {
	const saved = (await store.list()).filter(summary => providers.has(summary.agentType));
	if (!saved.length) {
		void vscode.window.showInformationMessage(vscode.l10n.t('There are no saved conversations yet. Use the Nova save button under an answer to save one.'));
		return;
	}
	const picked = await vscode.window.showQuickPick(saved.map(summary => ({
		label: `#${summary.code} ${summary.title}`,
		description: `${summary.provider} · ${summary.date.toLocaleString(vscode.env.language)}`,
		detail: summary.summary.replace(/^#+ .*$/gm, '').replace(/\s+/g, ' ').trim().slice(0, 160),
		summary
	})), {
		title: vscode.l10n.t('Resume Saved Conversation'),
		placeHolder: vscode.l10n.t('Type a code, a title or an agent to filter'),
		matchOnDescription: true,
		matchOnDetail: false
	});
	if (!picked) {
		return;
	}
	const { summary } = picked;
	providers.get(summary.agentType)!.queueSummary(summary.summary, summary, new Map(Object.entries(summary.options)));
	// Switch to a chat of the agent that wrote the summary, then clear it, so the chat that gets the summary is always an empty one.
	await vscode.commands.executeCommand(`workbench.action.chat.openNewChatSessionInPlace.${summary.agentType}`, 'sidebar');
	await clearChatAndAnnounceSummary();
	void vscode.window.setStatusBarMessage(vscode.l10n.t('Saved conversation #{0} "{1}" loaded: your first message sends it to {2} along with it.', summary.code, summary.title, summary.provider), 15000);
}

/** Saves the metrics of the latest requests (sizes and counts only, no prompt text) to a JSON file the user picks. */
async function exportMetrics(metrics: RecentMetrics): Promise<void> {
	if (!metrics.size) {
		void vscode.window.showInformationMessage(vscode.l10n.t('No agent requests were measured yet in this window.'));
		return;
	}
	const now = new Date();
	const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
	const name = `nova-agent-metrics-${now.toISOString().replace(/[:.]/g, '-')}.json`;
	const target = await vscode.window.showSaveDialog({
		title: vscode.l10n.t('Export Request Metrics'),
		defaultUri: folder ? vscode.Uri.joinPath(folder, name) : undefined,
		filters: { JSON: ['json'] }
	});
	if (!target) {
		return;
	}
	await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(JSON.stringify(metrics.toExport(now), null, '\t')));
	void vscode.window.showInformationMessage(vscode.l10n.t('Saved the metrics of {0} requests to {1}.', metrics.size, target.fsPath));
}

export function deactivate(): void { }
