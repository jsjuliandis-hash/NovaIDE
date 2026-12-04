/*---------------------------------------------------------------------------------------------
 *  Nova IDE — test bank: the native agent (extensions/copilot fork) without GitHub, cloud or C:.
 *
 *  Phase 1 of PLANOS/plano_nova_agent_nativo_fork_copilot_2026-12-02.md (2026-12-02). What these
 *  tests guard, each one a cut that an upstream rebase could silently undo:
 *  - the core disabled the built-in chat extension in every profile where the Copilot "chat setup"
 *    was never completed (always, in Nova), so the native agent never loaded;
 *  - the Copilot CLI wrote ~/.copilot/ide/*.lock on C: and shipped a 95 MB runtime.node;
 *  - the extension fetched main.vscode-cdn.net (known models) and embeddings.vscode-cdn.net at start;
 *  - telemetry, Microsoft experiments, anonymous GitHub access (device id) and GitHub cloud sessions;
 *  - utility flows (titles, summaries) asked for Copilot models instead of the chosen one;
 *  - without the Copilot CLI, the extension never activated for BYOK models (and the GitHub MCP
 *    provider, declared but not registered, blocked the chat on "Activating MCP extensions").
 *
 *  Phase 2 (2026-12-03), brand and screens: Nova Agent instead of GitHub Copilot in the extension, no
 *  Copilot setup/sign-in anywhere (title bar, status bar, Accounts, Add Models, chat), Copilot API URLs
 *  out of product.json, no Microsoft survey, and the per-turn request limit with Nova's text and default.
 *
 *  Phase 3 (2026-12-03), models: OpenRouter lists the free models first and only them by default, and the
 *  local model servers (`nova.agents.novaAgent.localEndpoints`) become Custom Endpoint groups by themselves.
 *  The behavior is unit tested next to the code (novaModels.spec.ts, novaLocalModelGroups.test.ts).
 *
 *  Phase 4 (2026-12-03, partial), Nova features: the Nova IDE MCP server, the persona and the Nova IDE skill
 *  reach the native agent, and terminal commands always ask (Nova's rule).
 *
 *  Phase 5 (2026-12-03): the native agent is the default Nova Agent with the Nova logo; the Cline SDK, its
 *  session and its provider commands are gone; persona, memory, skills and scheduled tasks moved to the
 *  native agent (nova-agent-bridge/src/nativeAgent); themed dialogs and pick lists that close on a click outside.
 *
 *  The real files are read; a test fails when the Nova line is gone or the upstream line is back.
 *-------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const copilot = (...parts: string[]) => read('extensions', 'copilot', ...parts);

test('the core keeps the built-in chat extension enabled (no "chat setup not completed" disable)', () => {
	const source = read('src', 'vs', 'workbench', 'services', 'extensionManagement', 'browser', 'extensionEnablementService.ts');
	assert.match(source, /const novaKeepsChatExtensionEnabled = true as boolean;/);
	const nova = source.indexOf('if (novaKeepsChatExtensionEnabled) {');
	const upstreamDisable = source.indexOf("this._disableExtension({ id: this._chatExtensionId });");
	assert.ok(nova > 0 && upstreamDisable > nova, 'the Nova early return must come before the upstream disable');
});

test('no Copilot CLI, GitHub cloud agent, GitHub MCP server nor cloud session sync is registered', () => {
	const contributions = copilot('src', 'extension', 'extension', 'vscode-node', 'contributions.ts');
	for (const registration of ['asContributionFactory(ChatSessionsContrib),', 'asContributionFactory(GitHubMcpContrib),', 'sessionSyncContribution,']) {
		const active = contributions.split('\n').some(line => line.trim().startsWith(registration));
		assert.equal(active, false, `${registration} is registered again`);
	}
	const manifest = JSON.parse(copilot('package.json')) as { contributes: Record<string, unknown> };
	assert.equal('chatSessions' in manifest.contributes, false, 'package.json contributes chatSessions (Copilot CLI / cloud) again');
	// A declared MCP provider that is never registered left the chat on "Activating MCP extensions..." forever
	assert.equal('mcpServerDefinitionProviders' in manifest.contributes, false, 'package.json declares the GitHub MCP provider again');
});

test('activation does not wait for a Copilot token or the Copilot CLI models (BYOK models used to never load)', () => {
	// Without the Copilot CLI, activation waited for the BYOK model query, which waits for the extension to activate
	const feature = copilot('src', 'extension', 'conversation', 'vscode-node', 'conversationFeature.ts');
	assert.match(feature, /const novaUnblocksActivation = true as boolean;/);
	assert.match(feature, /if \(novaUnblocksActivation && !activationBlockerDeferred\.isSettled\) \{\s*activationBlockerDeferred\.complete\(\);/);
});

test('the extension makes no request besides the chosen model (no vscode-cdn.net)', () => {
	const byok = copilot('src', 'extension', 'byok', 'vscode-node', 'byokContribution.ts');
	assert.match(byok, /const novaBundlesKnownModels = true as boolean;/);
	assert.match(byok, /if \(novaBundlesKnownModels\) \{\s*return novaKnownModels;/);
	const embeddings = copilot('src', 'platform', 'embeddings', 'common', 'embeddingsIndex.ts');
	assert.match(embeddings, /const novaAllowsRemoteEmbeddingsCache = false as boolean;/);
	assert.equal(embeddings.match(/if \(!novaAllowsRemoteEmbeddingsCache\)/g)?.length, 3, 'the three remote cache fetches must be guarded');
});

test('no telemetry, no experiments, no anonymous GitHub access', () => {
	const services = copilot('src', 'extension', 'extension', 'vscode-node', 'services.ts');
	assert.match(services, /const novaAllowsTelemetry = false as boolean;/);
	assert.equal(services.match(/if \(novaAllowsTelemetry && /g)?.length, 2, 'telemetry and experimentation must both be gated');
	const tokens = copilot('src', 'platform', 'authentication', 'vscode-node', 'copilotTokenManager.ts');
	assert.match(tokens, /const allowNoAuthAccess = false as boolean && /);
});

test('utility flows use the chosen model by default (mainAgent)', () => {
	const setting = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'chat.shared.contribution.ts');
	const block = setting.slice(setting.indexOf('[ChatConfiguration.BYOKUtilityModelDefault]: {'), setting.indexOf('[ChatConfiguration.UtilityModel]: {'));
	assert.match(block, /default: BYOKUtilityModelDefault\.MainAgent,/);
	const endpoint = copilot('src', 'extension', 'prompt', 'vscode-node', 'endpointProviderImpl.ts');
	assert.match(endpoint, /case undefined:[^]*?return BYOKUtilityModelDefault\.MainAgent;/);
});

test('the build ships the extension without the Copilot CLI SDK nor production dependencies', () => {
	const extensions = read('build', 'lib', 'extensions.ts');
	assert.match(extensions, /const novaShipsCopilotWithoutDependencies = true as boolean;/);
	assert.match(extensions, /filter\(\['\*\*', '!node_modules\/@github\/copilot\/\*\*'\], \{ dot: true \}\)/);
	const gulpfile = read('build', 'gulpfile.vscode.ts');
	assert.match(gulpfile, /^\s*compileCopilotExtensionBuildTask, \/\/ NOVA/m);
});

test('telemetry is off by default (built-in extensions sent it to mobile.events.data.microsoft.com)', () => {
	// Found by the native agent audit on 2026-12-02: with the upstream default ("all"), git, the GitHub and
	// Microsoft authentication, TypeScript, markdown and merge-conflict extensions sent telemetry.
	const service = read('src', 'vs', 'platform', 'telemetry', 'common', 'telemetryService.ts');
	assert.match(service, /'default': TelemetryConfiguration\.OFF, \/\/ NOVA/);
});

// ---- Phase 2: brand and screens

const core = (...parts: string[]) => read('src', 'vs', 'workbench', ...parts);

test('the extension is branded Nova Agent (name, icon, chat participants, pt-BR translations)', () => {
	const manifest = JSON.parse(copilot('package.json')) as {
		displayName: string; icon: string; contributes: { chatParticipants: { fullName?: string }[]; walkthroughs?: unknown };
	};
	assert.equal(manifest.displayName, 'Nova Agent');
	assert.equal(manifest.icon, 'assets/nova-agent.png');
	assert.ok(fs.existsSync(path.join(root, 'extensions', 'copilot', manifest.icon)), 'the Nova Agent icon is missing');
	assert.deepEqual(manifest.contributes.chatParticipants.filter(p => p.fullName === 'GitHub Copilot'), [], 'a chat participant is called GitHub Copilot again');
	assert.equal('walkthroughs' in manifest.contributes, false, 'the GitHub sign-in walkthrough is back');
	// built-in extensions only get translations in language-pack format (see build/nova/devNls.ts and src/vs/base/node/nls.ts)
	const i18n = JSON.parse(copilot('i18n', 'pt-br.i18n.json')) as { contents: { package: Record<string, string>; bundle: Record<string, string> } };
	assert.equal(i18n.contents.package['nova.description'] !== undefined && i18n.contents.bundle['Continue to iterate?'] !== undefined, true);
	assert.match(copilot('.vscodeignore'), /^!i18n\/\*\.i18n\.json$/m, 'the pt-BR translations are not shipped');
	// the chat would show the Copilot icon and point /help to the GitHub Copilot docs and walkthrough
	const participants = copilot('src', 'extension', 'conversation', 'vscode-node', 'chatParticipants.ts');
	assert.equal(participants.includes("new vscode.ThemeIcon('copilot')"), false, 'a chat participant uses the Copilot icon again');
	assert.equal(participants.includes('github.copilot.open.walkthrough'), false, '/help links the Copilot walkthrough again');
});

test('Copilot-only commands and menus stay hidden (Copilot CLI, cloud agent, completions, GitHub issue reporter)', () => {
	const manifest = JSON.parse(copilot('package.json')) as {
		contributes: { menus: Record<string, { command?: string; when?: string }[]>; languageModelChatProviders: { vendor: string; when?: string }[] };
	};
	const menus = manifest.contributes.menus;
	const hidden = new Set(menus.commandPalette.filter(i => i.when === 'false').map(i => i.command));
	for (const command of ['github.copilot.cli.newSession', 'github.copilot.chat.cloudSessions.clearCaches', 'github.copilot.chat.toggleStatusMenu', 'github.copilot.chat.completions.toggle', 'github.copilot.chat.codeReview.run', 'github.copilot.report', 'github.copilot.open.walkthrough', 'github.copilot.interactiveSession.feedback']) {
		assert.ok(hidden.has(command), `${command} is in the Command Palette again`);
	}
	const inMenu = (menu: string, command: string) => (menus[menu] ?? []).some(i => i.command === command);
	assert.equal(inMenu('chat/newSession', 'github.copilot.cli.newSession'), false, 'New Copilot CLI Session is in the new chat menu again');
	assert.equal(inMenu('scm/sourceControl', 'github.copilot.cli.openInCopilotCLI'), false, 'Open in GitHub Copilot CLI is in Source Control again');
	assert.equal(inMenu('issue/reporter', 'github.copilot.report'), false, 'the Copilot issue reporter is back');
	// "Add Models" listed "Copilot", which needs a GitHub subscription
	assert.equal(manifest.contributes.languageModelChatProviders.find(v => v.vendor === 'copilot')?.when, 'false');
});

test('the core never runs the Copilot setup nor offers a Copilot sign-in', () => {
	const runner = core('contrib', 'chat', 'browser', 'chatSetup', 'chatSetupRunner.ts');
	assert.match(runner, /const novaRunsCopilotSetup = false as boolean;/);
	assert.match(runner, /if \(!novaRunsCopilotSetup\) \{\s*await instantiationService\.invokeFunction\(accessor => accessor\.get\(ICommandService\)\.executeCommand\(MANAGE_CHAT_COMMAND_ID\)\);/);
	for (const file of ['chatSetupContributions.ts', 'chatSetupProviders.ts']) {
		const source = core('contrib', 'chat', 'browser', 'chatSetup', file);
		assert.equal(/ChatSetup\.getInstance\([^)]*\)\.run\(/.test(source), false, `${file} runs the Copilot setup directly again (use novaRunChatSetup)`);
	}
	const contributions = core('contrib', 'chat', 'browser', 'chatSetup', 'chatSetupContributions.ts');
	assert.match(contributions, /const novaUsesCopilotSetup = false as boolean;/);
	assert.match(contributions, /if \(novaUsesCopilotSetup\) \{ \/\/ NOVA\s*registerAction2\(ChatSetupFromAccountsAction\);\s*registerAction2\(ChatSetupSignInTitleBarAction\);\s*registerAction2\(ToggleSignInTitleBarAction\);/);
	assert.match(contributions, /if \(novaUsesCopilotSetup\) \{ \/\/ NOVA\s*this\.registerSignInTitleBarEntry\(actionViewItemService\);/);
	// Copilot status bar entry (Sign In, plans, quotas)
	assert.match(core('contrib', 'chat', 'browser', 'chat.shared.contribution.ts'), /if \(novaShowsCopilotStatus\) \{ \/\/ NOVA\s*registerWorkbenchContribution2\(ChatStatusBarEntry\.ID/);
	// "GitHub Copilot" sign-in entry in Add Models
	assert.match(core('contrib', 'chat', 'browser', 'chatManagement', 'chatModelsWidget.ts'), /novaOffersCopilotSignIn && this\.defaultAccountResolved/);
	// a request without a model explains how to add one instead of "set up GitHub Copilot and sign in"
	assert.match(core('contrib', 'chat', 'browser', 'chatSetup', 'chatSetupProviders.ts'), /localize\('nova\.chatSetup\.modelNeeded'/);
});

test('an enabled built-in agent counts as set up, but the chat welcome still depends on having a model', () => {
	// completed hides the "set up Copilot" placeholders (agents, code actions, rename, Explain/Fix menus)
	const entitlement = core('services', 'chat', 'common', 'chatEntitlementService.ts');
	assert.match(entitlement, /if \(novaTreatsEnabledChatExtensionAsSetUp\) \{ \/\/ NOVA\s*this\._state\.completed = true;/);
	// with completed alone, the empty sessions list replaced the Nova welcome for users without a model
	assert.match(core('contrib', 'chat', 'browser', 'widgetHosts', 'viewPane', 'chatViewPane.ts'), /newSessionsContainerVisible =\s*this\.chatEntitlementService\.hasByokModels && \/\* NOVA/);
	assert.match(core('contrib', 'chat', 'browser', 'widget', 'chatWidget.ts'), /'chat-view-getting-started-disabled',\s*this\.chatEntitlementService\.hasByokModels\); \/\/ NOVA/);
	// the built-in agent's responses hide the name header, as upstream does for "GitHub Copilot"
	assert.match(core('contrib', 'chat', 'browser', 'widget', 'chatListRenderer.ts'), /username === COPILOT_USERNAME \|\| username === NOVA_AGENT_USERNAME \|\| \/\/ NOVA/);
});

test('product.json has no Copilot plan pages nor GitHub Copilot API endpoints', () => {
	const agent = (JSON.parse(read('product.json')) as { defaultChatAgent: Record<string, unknown> }).defaultChatAgent;
	for (const key of ['entitlementUrl', 'entitlementSignupLimitedUrl', 'tokenEntitlementUrl', 'mcpRegistryDataUrl', 'managedSettingsUrl', 'termsStatementUrl', 'privacyStatementUrl', 'upgradePlanUrl', 'managePlanUrl', 'signUpUrl']) {
		assert.equal(agent[key], '', `defaultChatAgent.${key} points somewhere again`);
	}
	assert.equal(JSON.stringify(agent).includes('copilot_internal'), false);
});

test('utility tasks before the first chat request use the chosen model (Generate Commit Message asked for a GitHub login)', () => {
	const endpoint = copilot('src', 'extension', 'prompt', 'vscode-node', 'endpointProviderImpl.ts');
	assert.match(endpoint, /const novaUtilityFallsBackToFirstUserModel = true as boolean;/);
	assert.match(endpoint, /if \(!this\._mainAgentBYOKModel && novaUtilityFallsBackToFirstUserModel\) \{\s*this\._mainAgentBYOKModel = \(await lm\.selectChatModels\(\)\)\.find\(model => model\.vendor !== 'copilot'\);/);
});

test('per-turn request limit: Nova default and text, and no Microsoft survey', () => {
	assert.match(core('contrib', 'chat', 'browser', 'chat.shared.contribution.ts'), /const novaAgentMaxRequests = 100;[^]*default: novaAgentMaxRequests, \/\/ NOVA/);
	const loop = copilot('src', 'extension', 'intents', 'node', 'toolCallingLoop.ts');
	assert.match(loop, /message: 'Nova Agent has been working on this problem for a while\./);
	assert.equal(loop.includes("message: 'Copilot has been working"), false);
	const survey = copilot('src', 'platform', 'survey', 'vscode', 'surveyServiceImpl.ts');
	assert.match(survey, /const novaPromptsSurvey = false as boolean;/);
	assert.match(survey, /private async promptSurvey\([^)]*\): Promise<void> \{\s*if \(!novaPromptsSurvey\) \{\s*return;/);
});

// ---- Phase 3: models

test('OpenRouter: free models first, "free only" on by default, no image or audio generators', () => {
	const manifest = JSON.parse(copilot('package.json')) as { contributes: { configuration: { title: string; properties: Record<string, { default?: unknown }> }[] } };
	const section = manifest.contributes.configuration[0];
	assert.equal(section.title, 'Nova Agent', 'the settings section is called GitHub Copilot Chat again');
	assert.equal(section.properties['nova.agent.openRouter.freeOnly']?.default, false); // paid models listed apart, under Other Models
	const provider = copilot('src', 'extension', 'byok', 'vscode-node', 'openRouterProvider.ts');
	assert.match(provider, /const ordered = novaOrderOpenRouterModels\(models, this\._novaFreeModels, workspace\.getConfiguration\(\)\.get<boolean>\(novaFreeOnlySetting, false\)\);/);
	assert.match(provider, /if \(\(openRouterModelData\.architecture\?\.output_modalities \?\? \['text'\]\)\.some\(modality => modality !== 'text'\)\) \{\s*return undefined;/);
});

test('local model servers become Custom Endpoint groups by themselves', () => {
	const byok = copilot('src', 'extension', 'byok', 'vscode-node', 'byokContribution.ts');
	assert.match(byok, /this\._novaLocalEndpoints \?\?= this\._register\(new NovaLocalEndpointsSync\(this\._logService\)\);/);
	assert.match(copilot('src', 'extension', 'byok', 'vscode-node', 'novaLocalEndpoints.ts'), /const syncCommand = '_nova\.chat\.syncLocalModelGroups';/);
	assert.match(core('contrib', 'chat', 'browser', 'chat.shared.contribution.ts'), /^import '\.\/novaLocalModelGroups\.js'; \/\/ NOVA/m);
	assert.match(core('contrib', 'chat', 'browser', 'novaLocalModelGroups.ts'), /export const NOVA_SYNC_LOCAL_MODEL_GROUPS_COMMAND = '_nova\.chat\.syncLocalModelGroups';/);
});

// ---- Phase 4: Nova features in the native agent

test('the Nova IDE MCP server (browser and IDE tools) is offered to the native agent', () => {
	const manifest = JSON.parse(read('extensions', 'nova-browser-bridge', 'package.json')) as { contributes: { mcpServerDefinitionProviders?: { id: string }[]; chatSkills?: { path: string }[] } };
	assert.deepEqual(manifest.contributes.mcpServerDefinitionProviders?.map(p => p.id), ['nova-ide']);
	const extension = read('extensions', 'nova-browser-bridge', 'src', 'extension.ts');
	assert.match(extension, /vscode\.lm\.registerMcpServerDefinitionProvider\('nova-ide', \{/);
	// the browser profile: the native agent has its own terminal and file tools
	assert.match(extension, /new vscode\.McpHttpServerDefinition\('Nova IDE', vscode\.Uri\.parse\(`http:\/\/127\.0\.0\.1:\$\{bridge\.port\}\/mcp\/browser`\), \{ Authorization: `Bearer \$\{token\}` \}\)/);
	assert.deepEqual(manifest.contributes.chatSkills?.map(s => s.path), ['./media/nova-ide/SKILL.md']);
});

test('the Nova persona is an instruction applied to every native (local) request', () => {
	const manifest = JSON.parse(read('extensions', 'nova-agent-bridge', 'package.json')) as { contributes: { chatInstructions?: { path: string; sessionTypes?: string[] }[] } };
	assert.deepEqual(manifest.contributes.chatInstructions, [{ path: './media/nova-agent.instructions.md', sessionTypes: ['local'] }]);
	const persona = read('extensions', 'nova-agent-bridge', 'media', 'nova-agent.instructions.md');
	assert.match(persona, /^---\r?\n[^]*?applyTo: '\*\*'\r?\n---/);
	assert.match(persona, /Fale em português do Brasil/);
});

test('terminal commands of the native agent always ask (no auto approval by default)', () => {
	const configuration = read('src', 'vs', 'workbench', 'contrib', 'terminalContrib', 'chatAgentTools', 'common', 'terminalChatAgentToolsConfiguration.ts');
	const block = configuration.slice(configuration.indexOf('[TerminalChatAgentToolsSettingId.EnableAutoApprove]: {'));
	assert.match(block, /^[^]{0,400}?default: false, \/\/ NOVA/);
});

// ---- "Criar Grátis" (2026-12-03): OpenRouter app login instead of the Copilot sign-in

test('the model picker offers the OpenRouter app login instead of the Copilot sign-in', () => {
	const sections = core('contrib', 'chat', 'browser', 'widget', 'input', 'modelPicker', 'modelPickerItemSections.ts');
	assert.match(sections, /localize\('nova\.modelPicker\.createAccount', "Create an OpenRouter account to start using it"\)/);
	assert.doesNotMatch(sections, /"Sign in to use Copilot/);
	const widget = core('contrib', 'chat', 'browser', 'widget', 'input', 'modelPicker', 'modelPickerWidget.ts');
	assert.match(widget, /this\._commandService\.executeCommand\(NOVA_OPENROUTER_SIGN_IN_COMMAND\);/);
	assert.match(core('contrib', 'chat', 'browser', 'novaOpenRouterGroup.ts'), /export const NOVA_OPENROUTER_SIGN_IN_COMMAND = 'nova\.agent\.openRouter\.signIn';/);
	assert.match(core('contrib', 'chat', 'browser', 'chat.shared.contribution.ts'), /^import '\.\/novaOpenRouterGroup\.js'; \/\/ NOVA/m);
	assert.match(copilot('src', 'extension', 'byok', 'vscode-node', 'byokContribution.ts'), /this\._register\(new NovaOpenRouterSignIn\(this\._logService\)\);/);
	assert.match(copilot('src', 'extension', 'byok', 'vscode-node', 'novaOpenRouterSignIn.ts'), /server\.listen\(0, '127\.0\.0\.1'/);
});

test('the local session is called Nova Agent, not Local', () => {
	assert.match(core('contrib', 'chat', 'browser', 'agentSessions', 'agentSessions.ts'), /localize\('nova\.session\.providerLabel\.local', "Nova Agent"\)/);
});

// ---- "Nova" (2026-12-03): router over the free OpenRouter models, default of a new chat, and a voice from the start

test('"Nova" routes over the free models and is the default of a new native chat', () => {
	const provider = copilot('src', 'extension', 'byok', 'vscode-node', 'openRouterProvider.ts');
	assert.match(provider, /return free\.length \? \[this\._novaRouterModel\(free\), \.\.\.marked\] : marked;/);
	assert.match(provider, /isDefault: true,/);
	assert.match(provider, /const used = await novaRoute\(order, this\._novaHealth,/);
	assert.match(copilot('src', 'extension', 'byok', 'vscode-node', 'novaRouter.ts'), /export const novaRouterModelId = 'nova';/);
	// the Local chat used to start with no model at all ("Auto", which never answered)
	const controller = core('contrib', 'chat', 'browser', 'widget', 'input', 'chatInputModelSelectionController.ts');
	assert.match(controller, /return this\._runtime\.getDeclaredDefaultModel\(usable\) \?\? usable\[0\];/);
	const sections = core('contrib', 'chat', 'browser', 'widget', 'input', 'modelPicker', 'modelPickerItemSections.ts');
	assert.match(sections, /appendNovaFreeModels\(context\); \/\/ NOVA/);
});

test('answers are read with the Edge voice Thalita; automatic reading is off and push to talk on by default (04/12/2026)', () => {
	const settings = core('contrib', 'chat', 'browser', 'chat.shared.contribution.ts');
	assert.match(settings, /'nova\.tts\.autoSpeak': \{\s*type: 'boolean',\s*default: false,/);
	assert.match(settings, /\[NovaDictationSettingId\.PushToTalk\]: \{\s*type: 'boolean',\s*default: true,/);
	assert.match(settings, /'nova\.tts\.provider': \{[^}]*?default: 'edge',/);
	assert.match(settings, /default: 'pt-BR-ThalitaMultilingualNeural',/);
	assert.match(read('src', 'vs', 'platform', 'novaTts', 'common', 'novaTts.ts'), /edge: 'pt-BR-ThalitaMultilingualNeural',/);
});

// ---- Phase 5 (2026-12-03): the native agent is the Nova Agent; the Cline SDK is gone

test('the router is called "Nova IDE" and the account button says "Create Free Account"', () => {
	assert.match(copilot('src', 'extension', 'byok', 'vscode-node', 'openRouterProvider.ts'), /name: 'Nova IDE',/);
	const sections = core('contrib', 'chat', 'browser', 'widget', 'input', 'modelPicker', 'modelPickerItemSections.ts');
	assert.match(sections, /localize\('nova\.modelPicker\.createFreeAccount', "Create Free Account"\)/);
	assert.doesNotMatch(sections, /"Create Free"\)/);
	assert.match(read('src', 'vs', 'base', 'common', 'novaNls.ts'), /'nova\.modelPicker\.createFreeAccount': 'Criar conta grátis',/);
});

test('the Nova Agent session shows the Nova logo', () => {
	assert.match(core('contrib', 'chat', 'browser', 'agentSessions', 'agentSessions.ts'), /case AgentSessionProviders\.Local:\s*return ThemeIcon\.fromId\('nova-logo-nova'\); \/\/ NOVA/);
});

test('the native Nova Agent is the default of the Chat and no Cline session or SDK is left', () => {
	const constants = core('contrib', 'chat', 'common', 'constants.ts');
	assert.doesNotMatch(constants, /NOVA_AGENT_SESSION_TYPE/);
	assert.match(constants, /\/\/ NOVA: the native Nova Agent \(the Local session\) is the default of the Chat[^\n]*\n\tif \(isEditorLocalAgentEnabled\(/);
	const bridge = JSON.parse(read('extensions', 'nova-agent-bridge', 'package.json')) as { dependencies?: Record<string, string>; contributes: { chatSessions: { type: string }[] } };
	assert.equal(bridge.dependencies?.['@cline/sdk'], undefined);
	assert.ok(!bridge.contributes.chatSessions.some(s => s.type === 'nova-agent'));
	assert.ok(!fs.existsSync(path.join(root, 'extensions', 'nova-agent-bridge', 'src', 'cline')));
});

test('Nova Agent tabs take a mode and a model, and scheduled tasks run in them', () => {
	const tabs = core('contrib', 'chat', 'browser', 'widgetHosts', 'viewPane', 'chatViewTabs.ts');
	assert.match(tabs, /localWidget\.input\.setChatMode\(value, false\);/);
	assert.match(tabs, /if \(args\.waitForResponse && response\) \{ \/\/ NOVA/);
	const schedules = read('extensions', 'nova-agent-bridge', 'src', 'nativeAgent', 'novaSchedules.ts');
	assert.match(schedules, /executeCommand<OpenTabResult>\('workbench\.action\.chat\.nova\.openTab', \{/);
});

test('dialogs follow the Nova theme and the OpenRouter login opens without the external link prompt', () => {
	assert.match(read('src', 'vs', 'workbench', 'electron-browser', 'desktop.contribution.ts'), /'default': 'custom', \/\/ NOVA/);
	const product = JSON.parse(read('product.json')) as { linkProtectionTrustedDomains?: string[] };
	assert.ok(product.linkProtectionTrustedDomains?.includes('https://openrouter.ai'));
});

test('voice and dictation lists close with a click outside', () => {
	const tts = core('contrib', 'chat', 'electron-browser', 'novaTextToSpeech', 'novaTextToSpeechService.ts');
	assert.match(tts, /title: localize\('nova\.tts\.pickTitle', "Voice: Who Should Read Aloud\?"\),[^}]*?ignoreFocusLost: false,/);
	assert.match(core('contrib', 'chat', 'browser', 'speechToText', 'novaCloudTranscription.ts'), /pick\.ignoreFocusOut = false; \/\/ NOVA/);
});

test('the Nova IDE MCP server cannot be disabled from the Customizations editor or the MCP views', () => {
	assert.match(core('contrib', 'mcp', 'common', 'novaLockedMcpServer.ts'), /const NOVA_LOCKED_MCP_SERVER_ID = 'nova-ide\.nova-browser-bridge\/nova ide';/);
	const service = core('contrib', 'mcp', 'common', 'mcpService.ts');
	assert.match(service, /return isNovaLockedMcpServer\(key\) \? ContributionEnablementState\.EnabledProfile : super\.readEnabled\(key, reader\);/);
	assert.match(service, /if \(isNovaLockedMcpServer\(key\) && !isContributionEnabled\(state\)\) \{\s*return;/);
	const list = core('contrib', 'chat', 'browser', 'aiCustomization', 'mcpListWidget.ts');
	assert.equal(list.match(/this\.isInstalledEntryLocked\(/g)?.length, 2, 'both switches of the list are locked');
	assert.match(core('contrib', 'mcp', 'browser', 'mcpServerActions.ts'), /if \(isNovaLockedMcpServer\(this\.mcpServer\?\.id\)\) \{ \/\/ NOVA/);
	// the id the core locks is the one the extension registers: `<publisher>.<name>/<label>`
	const bridge = JSON.parse(read('extensions', 'nova-browser-bridge', 'package.json')) as { publisher: string; name: string };
	assert.equal(`${bridge.publisher}.${bridge.name}`.toLowerCase(), 'nova-ide.nova-browser-bridge');
	assert.match(read('extensions', 'nova-browser-bridge', 'src', 'extension.ts'), /new vscode\.McpHttpServerDefinition\('Nova IDE',/);
});

test('NVIDIA is in "Add Models"; NVIDIA and OpenRouter are no longer agent sessions, their old keys move to "Add Models"', () => {
	const manifest = JSON.parse(copilot('package.json')) as { contributes: { languageModelChatProviders: { vendor: string; displayName: string }[] } };
	assert.ok(manifest.contributes.languageModelChatProviders.some(p => p.vendor === 'nvidia' && p.displayName === 'NVIDIA'));
	assert.match(copilot('src', 'extension', 'byok', 'vscode-node', 'byokContribution.ts'), /this\._providers\.set\(NvidiaBYOKLMProvider\.providerId, /);
	assert.match(copilot('src', 'extension', 'byok', 'vscode-node', 'nvidiaProvider.ts'), /return 'https:\/\/integrate\.api\.nvidia\.com\/v1';/);
	const bridge = JSON.parse(read('extensions', 'nova-agent-bridge', 'package.json')) as { contributes: { chatSessions: { type: string }[]; commands: { command: string }[] } };
	assert.deepEqual(bridge.contributes.chatSessions.map(s => s.type).filter(t => /nvidia|openrouter/.test(t)), []);
	assert.ok(!bridge.contributes.commands.some(c => c.command === 'novaAgentBridge.setApiKey'));
	assert.match(read('extensions', 'nova-agent-bridge', 'src', 'extension.ts'), /executeCommand<boolean>\('_nova\.chat\.addApiKeyGroup', vendor, key\)/);
	assert.match(core('contrib', 'chat', 'browser', 'novaOpenRouterGroup.ts'), /export const NOVA_ADD_API_KEY_GROUP_COMMAND = '_nova\.chat\.addApiKeyGroup';/);
});

test('the reasoning-done marker of a model provider does not pull the first words of the answer into the thinking box', () => {
	// 2026-12-03, NVIDIA nemotron: the empty `vscode_reasoning_done` part came after the first text chunk and,
	// passed on as thinking, reopened the box; "O" stayed inside it and "i! Como posso ajudar hoje?" outside.
	const endpoint = copilot('src', 'platform', 'endpoint', 'vscode-node', 'extChatEndpoint.ts');
	assert.match(endpoint, /if \(!novaThinkingText && chunk\.metadata\?\.vscode_reasoning_done\) \{\s*continue;\s*\}/);
});
