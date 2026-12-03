/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  Phase 3 of the native agent plan (2026-12-03): free OpenRouter models first ("free only" by default)
 *  and local model servers detected by themselves.
 *-------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { novaDiscoverLocalEndpoints, novaParseLocalModels, novaParseServerProps } from '../novaLocalEndpoints';
import { novaIsFreeOpenRouterModel, novaOrderOpenRouterModels } from '../openRouterProvider';

describe('Nova: OpenRouter free models', () => {
	it('knows a free model by its id or its zero price', () => {
		expect([
			novaIsFreeOpenRouterModel('qwen/qwen3-coder:free', undefined),
			novaIsFreeOpenRouterModel('openrouter/free', undefined),
			novaIsFreeOpenRouterModel('some/model', { prompt: '0', completion: '0' }),
			novaIsFreeOpenRouterModel('anthropic/claude-sonnet-4', { prompt: '0.000003', completion: '0.000015' }),
			novaIsFreeOpenRouterModel('some/model', undefined),
		]).toEqual([true, true, true, false, false]);
	});

	it('lists free models first, and only them with "free only"', () => {
		const models = [{ id: 'paid/a' }, { id: 'free/b:free' }, { id: 'paid/c' }, { id: 'free/d:free' }];
		const free = new Set(['free/b:free', 'free/d:free']);
		expect({
			all: novaOrderOpenRouterModels(models, free, false).map(m => m.id),
			freeOnly: novaOrderOpenRouterModels(models, free, true).map(m => m.id),
		}).toEqual({
			all: ['free/b:free', 'free/d:free', 'paid/a', 'paid/c'],
			freeOnly: ['free/b:free', 'free/d:free'],
		});
	});
});

describe('Nova: local model servers', () => {
	it('reads the models and the context a server runs with', () => {
		expect({
			llamaCpp: novaParseLocalModels({ data: [{ id: 'inkling', meta: { n_ctx_train: 262144 } }] }, novaParseServerProps({ default_generation_settings: { n_ctx: 65536 }, modalities: { vision: true } })),
			lmStudio: novaParseLocalModels({ data: [{ id: 'qwen', max_context_length: 40960 }, { object: 'model' }] }),
			ollama: novaParseLocalModels({ data: [{ id: 'llama3.2:latest' }] }),
			notModels: novaParseLocalModels({ error: 'x' }),
		}).toEqual({
			llamaCpp: [{ id: 'inkling', contextWindow: 65536, vision: true }],
			lmStudio: [{ id: 'qwen', contextWindow: 40960, vision: false }],
			ollama: [{ id: 'llama3.2:latest', contextWindow: 32768, vision: false }],
			notModels: [],
		});
	});

	it('skips servers that are off or not http, and asks /props at the server root', async () => {
		const asked: string[] = [];
		const fetchImpl = async (url: string) => {
			asked.push(url);
			if (url === 'http://127.0.0.1:2021/v1/models') {
				return { ok: true, json: async () => ({ data: [{ id: 'inkling' }] }) };
			}
			if (url === 'http://127.0.0.1:2021/props') {
				return { ok: true, json: async () => ({ default_generation_settings: { n_ctx: 131072 } }) };
			}
			throw new Error('connection refused');
		};
		const endpoints = await novaDiscoverLocalEndpoints(['http://127.0.0.1:2021/v1/', 'http://127.0.0.1:11434/v1', 'file:///etc', ''], fetchImpl);
		expect({ endpoints, asked }).toEqual({
			endpoints: [{ baseUrl: 'http://127.0.0.1:2021/v1', models: [{ id: 'inkling', contextWindow: 131072, vision: false }] }],
			asked: ['http://127.0.0.1:2021/v1/models', 'http://127.0.0.1:11434/v1/models', 'http://127.0.0.1:2021/props'],
		});
	});
});
