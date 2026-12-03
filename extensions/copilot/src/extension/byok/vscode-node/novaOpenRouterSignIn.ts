/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  "Criar conta grátis": signs in to OpenRouter with its app login (OAuth PKCE) and hands the key it
 *  returns to the core command `_nova.chat.addOpenRouterGroup`, which stores it in the SecretStorage
 *  as the "OpenRouter" model group (src/vs/workbench/contrib/chat/browser/novaOpenRouterGroup.ts).
 *  The user never copies a key: the browser opens openrouter.ai/auth, OpenRouter sends the code back
 *  to a one-shot server on 127.0.0.1 and the code is exchanged for the key.
 *  @see https://openrouter.ai/docs/guides/overview/auth/oauth
 *-------------------------------------------------------------------------------------------*/
import { createHash, randomBytes } from 'crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { commands, env, l10n, ProgressLocation, Uri, window } from 'vscode';
import { ILogService } from '../../../platform/log/common/logService';
import { Disposable } from '../../../util/vs/base/common/lifecycle';

export const novaOpenRouterSignInCommand = 'nova.agent.openRouter.signIn';
const addGroupCommand = '_nova.chat.addOpenRouterGroup';
const authUrl = 'https://openrouter.ai/auth';
const exchangeUrl = 'https://openrouter.ai/api/v1/auth/keys';
const callbackPath = '/callback';
/** OpenRouter's code expires after 10 minutes; nobody waits that long on the login page. */
const loginTimeout = 10 * 60_000;

export interface NovaPkce {
	readonly verifier: string;
	readonly challenge: string;
	readonly state: string;
}

type FetchLike = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** A fresh verifier, its S256 challenge and a state for the CSRF check. */
export function novaCreatePkce(): NovaPkce {
	const verifier = randomBytes(32).toString('base64url');
	return {
		verifier,
		challenge: createHash('sha256').update(verifier).digest('base64url'),
		state: randomBytes(16).toString('base64url'),
	};
}

/** The OpenRouter login page that sends the code back to `callbackUrl`. */
export function novaOpenRouterAuthUrl(callbackUrl: string, pkce: NovaPkce): string {
	const query = new URLSearchParams({
		callback_url: callbackUrl,
		code_challenge: pkce.challenge,
		code_challenge_method: 'S256',
		key_label: 'Nova IDE',
		state: pkce.state,
	});
	return `${authUrl}?${query.toString()}`;
}

/** What the callback request carries: the code, OpenRouter's refusal, or nothing of ours. */
export function novaReadCallback(requestUrl: string | undefined, state: string): { kind: 'code'; code: string } | { kind: 'denied' } | { kind: 'ignore' } {
	const url = new URL(requestUrl ?? '/', 'http://localhost');
	if (url.pathname !== callbackPath) {
		return { kind: 'ignore' };
	}
	const code = url.searchParams.get('code');
	if (code && url.searchParams.get('state') === state) {
		return { kind: 'code', code };
	}
	// a refusal comes back without code (and without state); a wrong state is someone else's request
	return code ? { kind: 'ignore' } : { kind: 'denied' };
}

/** Exchanges the one-time code for the user's API key. */
export async function novaExchangeOpenRouterCode(code: string, verifier: string, fetchImpl: FetchLike): Promise<string> {
	const response = await fetchImpl(exchangeUrl, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
	});
	if (!response.ok) {
		throw new Error(`OpenRouter answered ${response.status} to the key exchange`);
	}
	const key = (await response.json() as { key?: unknown } | undefined)?.key;
	if (typeof key !== 'string' || !key) {
		throw new Error('OpenRouter returned no key');
	}
	return key;
}

function page(title: string, text: string): string {
	return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>${title}</title>`
		+ '<style>body{font-family:system-ui,sans-serif;background:#1e1e1e;color:#ddd;display:grid;place-items:center;height:100vh;margin:0}'
		+ 'main{text-align:center;max-width:32rem}h1{font-size:1.4rem;color:#fff}</style></head>'
		+ `<body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;
}

/**
 * Waits on a one-shot server on 127.0.0.1 for OpenRouter to bring the code back. Resolves with the code,
 * or with `undefined` when the user refused or the wait was cancelled.
 */
function waitForCode(server: Server, state: string, cancelled: Promise<void>): Promise<string | undefined> {
	return new Promise<string | undefined>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('timeout')), loginTimeout);
		void cancelled.then(() => { clearTimeout(timer); resolve(undefined); });
		server.on('request', (request: IncomingMessage, response: ServerResponse) => {
			const result = novaReadCallback(request.url, state);
			if (result.kind === 'ignore') {
				response.writeHead(404).end();
				return;
			}
			response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
			if (result.kind === 'code') {
				response.end(page(l10n.t('Ready!'), l10n.t('Nova IDE received your OpenRouter key. You can close this tab and go back to Nova IDE.')));
			} else {
				response.end(page(l10n.t('Login cancelled'), l10n.t('No key was created. You can close this tab.')));
			}
			clearTimeout(timer);
			resolve(result.kind === 'code' ? result.code : undefined);
		});
	});
}

function listen(server: Server): Promise<number> {
	return new Promise<number>((resolve, reject) => {
		server.once('error', reject);
		// only this machine: no firewall prompt and nothing reachable from the network
		server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
	});
}

/** The "Criar conta grátis" command: OpenRouter login in the browser, key straight into the model picker. */
export class NovaOpenRouterSignIn extends Disposable {
	private _running = false;

	constructor(private readonly _logService: ILogService) {
		super();
		this._register(commands.registerCommand(novaOpenRouterSignInCommand, () => this._run()));
	}

	private async _run(): Promise<boolean> {
		if (this._running) {
			return false;
		}
		this._running = true;
		const server = createServer();
		try {
			const pkce = novaCreatePkce();
			const port = await listen(server);
			// "localhost", as OpenRouter documents; the browser falls back to 127.0.0.1
			const callbackUrl = `http://localhost:${port}${callbackPath}`;
			// handed over as text: a Uri would be re-encoded on the way and mangle the callback_url inside the query
			const opened = await env.openExternal(novaOpenRouterAuthUrl(callbackUrl, pkce) as unknown as Uri);
			if (!opened) {
				return false;
			}
			const code = await window.withProgress({
				location: ProgressLocation.Notification,
				title: l10n.t('Waiting for the OpenRouter login in the browser...'),
				cancellable: true,
			}, (_progress, token) => waitForCode(server, pkce.state, new Promise<void>(resolve => token.onCancellationRequested(() => resolve()))));
			if (!code) {
				return false;
			}
			const key = await novaExchangeOpenRouterCode(code, pkce.verifier, (url, init) => fetch(url, init));
			await commands.executeCommand(addGroupCommand, key);
			this._logService.info('Nova: OpenRouter connected by app login');
			void window.showInformationMessage(l10n.t('OpenRouter connected. The free models are now in the model picker.'));
			return true;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this._logService.warn(`Nova: OpenRouter login failed: ${message}`);
			void window.showErrorMessage(message === 'timeout'
				? l10n.t('The OpenRouter login took too long. Click "Create Free Account" to try again.')
				: l10n.t('Could not connect OpenRouter: {0}', message));
			return false;
		} finally {
			server.close();
			this._running = false;
		}
	}
}
