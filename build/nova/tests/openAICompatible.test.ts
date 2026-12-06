/*---------------------------------------------------------------------------------------------
 *  Nova IDE — test bank: "OpenAI Compatible" in Add Models (2026-12-06).
 *  - "OpenAI Compatible (Deprecated)" (customoai) asked for a name and a key and then opened
 *    chatLanguageModels.json with an empty model to fill in by hand (id, url, limits...). The new
 *    "OpenAI Compatible" (novaopenaicompatible) asks only for the name, the URL and the key; the models
 *    come from `<url>/models`, and when the server lists none the user types their ids.
 *  - The second button of the Language Models editor ("Install Model Providers") opened the marketplace;
 *    it now opens chatLanguageModels.json for editing by hand ("Edit Models Manually").
 *  - A group row reused from an error row kept the error icon next to the group's name.
 *
 *  The real files are read; a test fails when the Nova line is gone or the upstream line is back.
 *-------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');

type Vendor = { vendor: string; displayName: string; configuration?: { properties: Record<string, { type: string; secret?: boolean; title?: string; description?: string }>; required?: string[] } };

test('"OpenAI Compatible" asks only for the URL and the key after the name, and keeps a models array for editing by hand', () => {
	const manifest = JSON.parse(read('extensions', 'copilot', 'package.json')) as { contributes: { languageModelChatProviders: Vendor[] } };
	const vendor = manifest.contributes.languageModelChatProviders.find(v => v.vendor === 'novaopenaicompatible');
	assert.ok(vendor, 'the vendor is contributed');
	assert.equal(vendor.displayName, 'OpenAI Compatible');
	const properties = vendor.configuration!.properties;
	// the core prompts every string, number and boolean property in order: only url and apiKey may be such
	const prompted = Object.entries(properties).filter(([, p]) => ['string', 'number', 'integer', 'boolean'].includes(p.type)).map(([name]) => name);
	assert.deepEqual(prompted, ['url', 'apiKey']);
	assert.equal(properties.apiKey.secret, true);
	assert.equal(properties.models.type, 'array');
	assert.deepEqual(vendor.configuration!.required, ['url']);
	const nls = JSON.parse(read('extensions', 'copilot', 'package.nls.json')) as Record<string, string>;
	const ptBr = (JSON.parse(read('extensions', 'copilot', 'i18n', 'pt-br.i18n.json')) as { contents: { package: Record<string, string> } }).contents.package;
	for (const key of ['nova.openAICompatible.url', 'nova.openAICompatible.apiKey']) {
		assert.ok(nls[key] && ptBr[key], `${key} has an English text and a pt-BR translation`);
	}
});

test('the provider is registered and lists the models of <url>/models', () => {
	assert.match(read('extensions', 'copilot', 'src', 'extension', 'byok', 'vscode-node', 'byokContribution.ts'), /this\._providers\.set\(NovaOpenAICompatibleLMProvider\.providerId, instantiationService\.createInstance\(NovaOpenAICompatibleLMProvider, this\._byokStorageService\)\);/);
	const provider = read('extensions', 'copilot', 'src', 'extension', 'byok', 'vscode-node', 'novaOpenAICompatibleProvider.ts');
	assert.match(provider, /public static readonly providerId = 'novaopenaicompatible';/);
	assert.match(provider, /this\._fetcherService\.fetch\(`\$\{baseUrl\}\/models`/);
	assert.match(provider, /novaOpenAICompatibleMergeModels\(listed, configuration\?\.models\)/);
});

test('after saving the group, the core asks for the model ids only when the server listed none, and opens no JSON', () => {
	const service = read('src', 'vs', 'workbench', 'contrib', 'chat', 'common', 'languageModels.ts');
	assert.match(service, /if \(vendorId === novaOpenAICompatibleVendor\) \{\s*await this\._novaAskModelIdsWhenNoneListed\(vendorId, name\);\s*return;\s*\}\s*if \(vendor\.configuration && this\.requireConfiguring\(vendor\.configuration\)\)/);
	assert.match(service, /if \(this\._getModelIdsInGroup\(vendorId, groupName\)\.length\) \{\s*return;\s*\}/);
	assert.ok(read('src', 'vs', 'base', 'common', 'novaNls.ts').includes(`'nova.openAICompatible.modelIdsPrompt'`), 'the prompt is translated');
});

test('Add Models shows "OpenAI Compatible" in place of the deprecated one, and the second button opens the JSON file', () => {
	const widget = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'chatManagement', 'chatModelsWidget.ts');
	assert.match(widget, /const customOaiVendor = configurableVendors\.find\(v => v\.vendor === 'novaopenaicompatible'\);/);
	assert.match(widget, /\.filter\(v => v\.vendor !== 'customendpoint' && v\.vendor !== 'customoai' && v\.vendor !== 'novaopenaicompatible'\)/);
	assert.match(widget, /localize\('nova\.models\.editManually', "Edit Models Manually"\)/);
	assert.match(widget, /onDidClick\(\(\) => this\.commandService\.executeCommand\('workbench\.action\.openLanguageModelsJson'\)\)/);
	assert.doesNotMatch(widget, /"Install Model Providers"/);
});

test('a reused row does not keep the error icon of a status row', () => {
	const widget = read('src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'chatManagement', 'chatModelsWidget.ts');
	assert.match(widget, /templateData\.nameLabel\.element\.classList\.remove\('error-status', 'warning-status', 'info-status'\);\s*templateData\.statusIcon\.style\.display = 'none'; \/\/ NOVA/);
});
