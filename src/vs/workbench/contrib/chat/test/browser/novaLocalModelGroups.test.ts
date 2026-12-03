/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  Local model servers become "Local (host)" Custom Endpoint groups (phase 3 of the native agent plan).
 *-------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageModelsProviderGroup } from '../../common/languageModelsConfiguration.js';
import { novaLocalGroupName, novaPlanLocalGroup } from '../../browser/novaLocalModelGroups.js';

suite('NovaLocalModelGroups', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const baseUrl = 'http://127.0.0.1:2021/v1';
	const inkling = { id: 'inkling', contextWindow: 65536, vision: true };
	const own = (models: unknown[]): ILanguageModelsProviderGroup => ({ name: novaLocalGroupName(baseUrl), vendor: 'customendpoint', apiKey: '${input:x}', models });

	test('adds a group for a new server, does nothing when it already lists the same models', () => {
		const added = novaPlanLocalGroup([], { baseUrl: `${baseUrl}/`, models: [inkling] });
		const again = novaPlanLocalGroup([own([{ id: 'inkling', url: baseUrl }])], { baseUrl, models: [inkling] });
		assert.deepStrictEqual({ added, again }, {
			added: {
				action: 'add', name: 'Local (127.0.0.1:2021)',
				models: [{ id: 'inkling', name: 'inkling', url: baseUrl, toolCalling: true, vision: true, maxInputTokens: 57344, maxOutputTokens: 8192 }]
			},
			again: { action: 'none' }
		});
	});

	test('updates its own group when the server lists other models, keeping what the user changed', () => {
		const edited = { id: 'inkling', url: baseUrl, maxInputTokens: 1000 };
		const plan = novaPlanLocalGroup([own([edited, { id: 'old', url: baseUrl }])], { baseUrl, models: [inkling, { id: 'new', contextWindow: 8192, vision: false }] });
		assert.deepStrictEqual(plan.action === 'update' ? plan.models : plan, [
			edited,
			{ id: 'new', name: 'new', url: baseUrl, toolCalling: true, vision: false, maxInputTokens: 6144, maxOutputTokens: 2048 }
		]);
	});

	test('never touches a group the user made for the same server', () => {
		const users: ILanguageModelsProviderGroup = { name: 'My llama', vendor: 'customendpoint', models: [{ id: 'inkling', url: 'HTTP://127.0.0.1:2021/v1/' }] };
		assert.deepStrictEqual(novaPlanLocalGroup([users], { baseUrl, models: [inkling] }), { action: 'skip' });
	});
});
