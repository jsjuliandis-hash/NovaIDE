/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  A model provider's "rate limited" (HTTP 429) becomes a short notice in the chat, instead of a
 *  failure with the provider's raw JSON and a stack trace. Free OpenRouter models share a pool with
 *  everyone and are often busy: the notice points to the "Nova IDE" router, which skips busy models.
 *-------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ChatFetchResponseType, ChatResponse, NOVA_RATE_LIMITED_CODE, NOVA_SWITCH_TO_ROUTER } from '../../chat/common/commonTypes';

/** The provider's own sentence, from OpenRouter's `metadata.raw` or the error `message`, if there is one. */
export function novaProviderDetail(errorMessage: string): string | undefined {
	const json = errorMessage.slice(errorMessage.indexOf('{'));
	try {
		const body = JSON.parse(json.slice(0, json.lastIndexOf('}') + 1)) as { message?: string; metadata?: { raw?: string } };
		return body.metadata?.raw ?? body.message;
	} catch {
		return undefined;
	}
}

/**
 * The chat response for an error of a model provider, when it is a rate limit (`ChatRateLimited`,
 * thrown by the BYOK providers); `undefined` for any other error.
 */
export function novaRateLimitedResponse(error: unknown, model: { id: string; name: string }, requestId: string): ChatResponse | undefined {
	if (!(error instanceof Error) || error.name !== 'ChatRateLimited') {
		return undefined;
	}
	// a busy free model of OpenRouter: the "Nova IDE" router (OpenRouter's model `nova`) skips busy models
	const free = /:free\b|\(free\)/i.test(`${model.id} ${model.name}`) && model.id !== 'nova';
	const notice = free
		? vscode.l10n.t('**{0}** is busy right now: its provider limits how much the free models can be used at the same time. Switch to **Nova IDE**, which moves to another free model by itself when one is busy, or try again in a moment.', model.name)
		: vscode.l10n.t('The provider of **{0}** refused the request because of its usage limit. Try again in a moment, or pick another model.', model.name);
	const detail = novaProviderDetail(error.message);
	const message = detail ? `${notice}\n\n${vscode.l10n.t('Provider: {0}', detail)}` : notice;
	return {
		type: ChatFetchResponseType.RateLimited,
		reason: error.message,
		reasonDetail: free ? NOVA_SWITCH_TO_ROUTER : undefined,
		requestId,
		serverRequestId: undefined,
		retryAfter: undefined,
		rateLimitKey: model.id,
		isAuto: false,
		capiError: { code: NOVA_RATE_LIMITED_CODE, message },
	};
}
