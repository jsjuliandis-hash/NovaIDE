/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  NVIDIA (build.nvidia.com) in "Add Models" (2026-12-03): which catalog ids become chat models.
 *-------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { novaNvidiaModelCapabilities } from '../nvidiaProvider';

describe('NVIDIA models', () => {
	it('keeps chat models with tools and leaves embedding, reranking, safety and image models out', () => {
		const ids = ['meta/llama-3.3-70b-instruct', 'nvidia/llama-3.2-nv-embedqa-1b-v2', 'nvidia/nv-rerankqa-mistral-4b-v3', 'meta/llama-guard-4-12b', 'stabilityai/stable-diffusion-3-medium', 'qwen/qwen2.5-vl-72b-instruct', 'moonshotai/kimi-k2.6'];
		const kept = ids.map(id => [id, novaNvidiaModelCapabilities(id)] as const).filter(([, c]) => c).map(([id, c]) => `${id} ${c!.name} vision=${c!.vision} tools=${c!.toolCalling}`);
		expect(kept).toEqual([
			'meta/llama-3.3-70b-instruct llama-3.3-70b-instruct (meta) vision=false tools=true',
			'qwen/qwen2.5-vl-72b-instruct qwen2.5-vl-72b-instruct (qwen) vision=true tools=true',
			'moonshotai/kimi-k2.6 kimi-k2.6 (moonshotai) vision=false tools=true',
		]);
	});
});
