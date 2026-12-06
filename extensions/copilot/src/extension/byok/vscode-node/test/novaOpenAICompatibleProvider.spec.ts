/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  "OpenAI Compatible" in "Add Models" (2026-12-06): the base URL the user types, the chat models
 *  read from different `/models` lists, and the models typed by hand.
 *-------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { novaOpenAICompatibleBaseUrl, novaOpenAICompatibleMergeModels, novaOpenAICompatibleParseList } from '../novaOpenAICompatibleProvider';

describe('OpenAI Compatible', () => {
	it('accepts the base URL with or without a trailing slash or an API path', () => {
		const urls = ['https://coarena.ai/api/v1', 'https://coarena.ai/api/v1/', ' https://api.numes.ai/api/v1/chat/completions ', 'http://127.0.0.1:1234/v1/models', 'coarena.ai/api/v1', ''];
		expect(urls.map(novaOpenAICompatibleBaseUrl)).toEqual(['https://coarena.ai/api/v1', 'https://coarena.ai/api/v1', 'https://api.numes.ai/api/v1', 'http://127.0.0.1:1234/v1', undefined, undefined]);
	});

	it('reads the chat models of OpenAI, OpenRouter, vLLM and llama.cpp style lists and leaves the others out', () => {
		const list = {
			data: [
				{ id: 'claude-fable-5-2', object: 'model' },
				{ id: 'text-embedding-3-large', object: 'model' },
				{ id: 'kimi-k3-1-pro', name: 'Kimi K3.1 Pro', context_length: 262144, top_provider: { max_completion_tokens: 32768 }, architecture: { input_modalities: ['text'], output_modalities: ['text'] }, supported_parameters: ['tools', 'temperature'] },
				{ id: 'flux-schnell', architecture: { input_modalities: ['text'], output_modalities: ['image'] } },
				{ id: 'qwen3-8b', max_model_len: 32768, supported_parameters: ['temperature'] },
				{ id: 'local.gguf', meta: { n_ctx: 8192 } },
				{ id: 'claude-fable-5-2', name: 'repeated' },
			]
		};
		const models = [...novaOpenAICompatibleParseList(list)].map(([id, c]) => `${id} "${c.name}" ctx=${c.contextWindow} out=${c.maxOutputTokens} tools=${c.toolCalling} vision=${c.vision}`);
		expect(models).toEqual([
			'claude-fable-5-2 "claude-fable-5-2" ctx=128000 out=16000 tools=true vision=true',
			'kimi-k3-1-pro "Kimi K3.1 Pro" ctx=262144 out=32000 tools=true vision=false',
			'qwen3-8b "qwen3-8b" ctx=32768 out=16000 tools=false vision=false',
			'local.gguf "local.gguf" ctx=8192 out=4096 tools=true vision=false',
		]);
	});

	it('reads a Coarena list: display name, capabilities, reasoning levels, output capped at 32k, retired models left out', () => {
		const list = {
			object: 'list', data: [
				{ id: 'gpt-6-1-sol', type: 'model', display_name: 'GPT-6.1 Sol', lifecycle: 'active', context_length: 1050000, max_completion_tokens: 128000, capabilities: { vision: true, tools: true, efforts: ['low', 'medium', 'high', 'xhigh'] } },
				{ id: 'kimi-k2-5', type: 'model', display_name: 'Kimi K2.5', lifecycle: 'active', context_length: 256000, max_completion_tokens: 16000, capabilities: { vision: false, tools: true, efforts: [] } },
				{ id: 'gpt-6-sol', type: 'model', display_name: 'GPT-6 Sol', lifecycle: 'retired', context_length: 1050000 },
			]
		};
		const models = [...novaOpenAICompatibleParseList(list)].map(([id, c]) => `${id} "${c.name}" ctx=${c.contextWindow} out=${c.maxOutputTokens} tools=${c.toolCalling} vision=${c.vision} efforts=${c.supportsReasoningEffort?.join('/') ?? '-'}`);
		expect(models).toEqual([
			'gpt-6-1-sol "GPT-6.1 Sol" ctx=1050000 out=32000 tools=true vision=true efforts=low/medium/high/xhigh',
			'kimi-k2-5 "Kimi K2.5" ctx=256000 out=16000 tools=true vision=false efforts=-',
		]);
	});

	it('accepts a `models` list and an answer that is not a list', () => {
		expect([...novaOpenAICompatibleParseList({ models: [{ id: 'gpt-6-1-sol' }] }).keys()]).toEqual(['gpt-6-1-sol']);
		expect(novaOpenAICompatibleParseList({ error: 'unauthorized' }).size).toBe(0);
		expect(novaOpenAICompatibleParseList(undefined).size).toBe(0);
	});

	it('adds the models typed by hand, which win over a listed model with the same id', () => {
		const listed = novaOpenAICompatibleParseList({ data: [{ id: 'gpt-6-1-sol' }, { id: 'grok-4-7' }] });
		const merged = novaOpenAICompatibleMergeModels(listed, [{ id: ' grok-4-7 ', name: 'Grok', contextWindow: 256000, vision: false }, { id: 'ergo-1-0' }, { id: '' }]);
		expect([...merged].map(([id, c]) => `${id} "${c.name}" ctx=${c.contextWindow} in=${c.maxInputTokens} out=${c.maxOutputTokens} vision=${c.vision}`)).toEqual([
			'gpt-6-1-sol "gpt-6-1-sol" ctx=128000 in=112000 out=16000 vision=true',
			'grok-4-7 "Grok" ctx=256000 in=240000 out=16000 vision=false',
			'ergo-1-0 "ergo-1-0" ctx=128000 in=112000 out=16000 vision=false',
		]);
	});
});
