/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  "Criar conta grátis" (2026-12-03): OpenRouter app login (OAuth PKCE), the key comes back by itself.
 *-------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { describe, expect, it } from 'vitest';
import { novaCreatePkce, novaExchangeOpenRouterCode, novaOpenRouterAuthUrl, novaReadCallback } from '../novaOpenRouterSignIn';

describe('Nova: OpenRouter app login', () => {
	it('builds the login URL with an S256 challenge of the verifier', () => {
		const pkce = novaCreatePkce();
		const url = new URL(novaOpenRouterAuthUrl('http://localhost:51423/callback', pkce));
		expect({
			page: `${url.origin}${url.pathname}`,
			params: Object.fromEntries(url.searchParams),
			challengeMatches: createHash('sha256').update(pkce.verifier).digest('base64url') === pkce.challenge,
		}).toEqual({
			page: 'https://openrouter.ai/auth',
			params: { callback_url: 'http://localhost:51423/callback', code_challenge: pkce.challenge, code_challenge_method: 'S256', key_label: 'Nova IDE', state: pkce.state },
			challengeMatches: true,
		});
	});

	it('reads the code only from our callback with our state', () => {
		expect([
			novaReadCallback('/callback?code=abc&state=s1', 's1'),
			novaReadCallback('/callback?code=abc&state=other', 's1'),
			novaReadCallback('/callback', 's1'),
			novaReadCallback('/favicon.ico', 's1'),
		]).toEqual([{ kind: 'code', code: 'abc' }, { kind: 'ignore' }, { kind: 'denied' }, { kind: 'ignore' }]);
	});

	it('exchanges the code for the key, and fails without one', async () => {
		const sent: unknown[] = [];
		const key = await novaExchangeOpenRouterCode('abc', 'verifier', async (url, init) => {
			sent.push({ url, body: JSON.parse(init.body) });
			return { ok: true, status: 200, json: async () => ({ key: 'sk-or-v1-x' }) };
		});
		expect({ key, sent }).toEqual({
			key: 'sk-or-v1-x',
			sent: [{ url: 'https://openrouter.ai/api/v1/auth/keys', body: { code: 'abc', code_verifier: 'verifier', code_challenge_method: 'S256' } }],
		});
		await expect(novaExchangeOpenRouterCode('abc', 'v', async () => ({ ok: false, status: 403, json: async () => ({}) }))).rejects.toThrow('403');
		await expect(novaExchangeOpenRouterCode('abc', 'v', async () => ({ ok: true, status: 200, json: async () => ({}) }))).rejects.toThrow('no key');
	});
});
