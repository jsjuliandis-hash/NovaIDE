/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  "Nova" (2026-12-03): the router over the free OpenRouter models.
 *-------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { novaIsComplexRequest, novaModelSize, novaRoute, NovaRouterCandidate, NovaRouterError, NovaRouterHealth } from '../novaRouter';

const never = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => { } }) };

const candidates: NovaRouterCandidate[] = [
	{ id: 'small/fast-8b:free', maxInputTokens: 32_000, vision: false },
	{ id: 'big/qwen3-235b-a22b:free', maxInputTokens: 128_000, vision: false },
	{ id: 'mid/gpt-oss-120b:free', maxInputTokens: 128_000, vision: true },
	{ id: 'openrouter/free', maxInputTokens: 200_000, vision: true },
];

describe('Nova router', () => {
	it('reads the model size from the id and tells complex requests apart', () => {
		expect([novaModelSize('qwen/qwen3-235b-a22b:free'), novaModelSize('openai/gpt-oss-120b:free'), novaModelSize('meta/llama-3.3-70b-instruct:free'), novaModelSize('z-ai/glm-4.5-air:free')]).toEqual([235, 120, 70, 0]);
		expect([
			novaIsComplexRequest({ tokens: 2_000, hasImages: false, toolCount: 0 }),
			novaIsComplexRequest({ tokens: 8_000, hasImages: false, toolCount: 30 }),
			novaIsComplexRequest({ tokens: 20_000, hasImages: false, toolCount: 0 }),
		]).toEqual([false, true, true]);
	});

	it('ranks by fit, health, size for complex work, and keeps OpenRouter\'s router last', () => {
		let now = 0;
		const health = new NovaRouterHealth(() => now);
		expect({
			complex: health.rank(candidates, { tokens: 40_000, hasImages: false, toolCount: 40 }),
			images: health.rank(candidates, { tokens: 1_000, hasImages: true, toolCount: 0 }),
		}).toEqual({
			complex: ['big/qwen3-235b-a22b:free', 'mid/gpt-oss-120b:free', 'openrouter/free'],
			images: ['mid/gpt-oss-120b:free', 'openrouter/free'],
		});
		health.recordFailure('big/qwen3-235b-a22b:free', '429 rate limited');
		health.recordSuccess('small/fast-8b:free', 900);
		const afterFailure = health.rank(candidates, { tokens: 1_000, hasImages: false, toolCount: 0 });
		now += 11 * 60_000;
		expect({ afterFailure, available: health.isAvailable('big/qwen3-235b-a22b:free') }).toEqual({
			afterFailure: ['small/fast-8b:free', 'mid/gpt-oss-120b:free', 'big/qwen3-235b-a22b:free', 'openrouter/free'],
			available: true,
		});
	});

	it('moves on when a model fails or takes too long to start, and stops once one answers', async () => {
		const health = new NovaRouterHealth();
		const tried: string[] = [];
		const used = await novaRoute(['a', 'b', 'c'], health, async (id, onPart, cancellation) => {
			tried.push(id);
			if (id === 'a') {
				throw new Error('503 provider down');
			}
			if (id === 'b') {
				// never answers: the router cancels it at the timeout
				await new Promise<void>(resolve => cancellation.onCancellationRequested(resolve));
				throw new Error('cancelled');
			}
			onPart();
		}, never, 30);
		expect({ used, tried, a: health.unavailableReason('a'), b: health.unavailableReason('b'), lastUsed: health.lastUsed }).toEqual({
			used: 'c', tried: ['a', 'b', 'c'], a: '503 provider down', b: 'no answer in 0 s', lastUsed: 'c',
		});
	});

	it('does not switch once part of the answer is in the chat, and says who failed when none answers', async () => {
		await expect(novaRoute(['a', 'b'], new NovaRouterHealth(), async (_id, onPart) => {
			onPart();
			throw new Error('stream broke');
		}, never, 1_000)).rejects.toThrow('stream broke');
		await expect(novaRoute(['a'], new NovaRouterHealth(), async () => { throw new Error('402 no credit'); }, never, 1_000)).rejects.toBeInstanceOf(NovaRouterError);
	});
});
