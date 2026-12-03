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
