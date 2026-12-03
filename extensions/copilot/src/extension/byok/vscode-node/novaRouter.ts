/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  "Nova": the first model of the OpenRouter list and the default of a new chat. It is not a model of
 *  its own: each request goes to one of the free OpenRouter models, picked by how they have been
 *  answering, by the size of the request and by how complex it looks. A model that fails or does
 *  not start answering in time is set aside for a while and the request goes to the next one, so a
 *  user who has just signed in can talk to the agent right away.
 *
 *  The switch only happens before the first piece of the answer arrives: once a model is answering,
 *  what it wrote is already in the chat.
 *-------------------------------------------------------------------------------------------*/

export const novaRouterModelId = 'nova';

/** A free model the router can send a request to. */
export interface NovaRouterCandidate {
	readonly id: string;
	readonly maxInputTokens: number;
	readonly vision: boolean;
}

/** What the router knows about the request it is routing. */
export interface NovaRouterRequest {
	/** Rough size of the prompt (messages and tools), in tokens. */
	readonly tokens: number;
	readonly hasImages: boolean;
	readonly toolCount: number;
}

interface ModelHealth {
	successes: number;
	failures: number;
	/** Average time to the first piece of the answer, over the last answers. */
	firstPartMs?: number;
	/** Set aside until this time after a failure or a timeout. */
	coolUntil?: number;
	lastError?: string;
}

/** Waiting longer than this for the first piece of the answer means trying another model. */
export const novaFirstPartTimeoutMs = 25_000;
/** At most this many models per request. */
export const novaMaxAttempts = 4;
const cooldownMs = 3 * 60_000;
/** Rate limits of the free models last longer: one minute per request window, and the daily quota. */
const rateLimitCooldownMs = 10 * 60_000;
/** Above this size, or with tools and a long history, a request counts as complex. */
const complexTokens = 12_000;
/** OpenRouter's own free router: used only when every other free model was set aside. */
const lastResortId = 'openrouter/free';

/** Parameter count in a model id, e.g. `qwen3-235b-a22b` → 235, `gpt-oss-120b` → 120; 0 when it has none. */
export function novaModelSize(id: string): number {
	const sizes = [...id.toLowerCase().matchAll(/(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)b(?![a-z0-9])/g)].map(match => Number(match[1]));
	return sizes.length ? Math.max(...sizes) : 0;
}

/** Whether the request looks complex: a big prompt, or tools with a long history. */
export function novaIsComplexRequest(request: NovaRouterRequest): boolean {
	return request.tokens > complexTokens || (request.toolCount > 0 && request.tokens > complexTokens / 2);
}

/** The router's memory of how each free model has been answering (lives as long as the extension). */
export class NovaRouterHealth {
	private readonly _health = new Map<string, ModelHealth>();
	private _lastUsed: string | undefined;

	constructor(private readonly _now: () => number = Date.now) { }

	get lastUsed(): string | undefined {
		return this._lastUsed;
	}

	isAvailable(id: string): boolean {
		const coolUntil = this._health.get(id)?.coolUntil;
		return coolUntil === undefined || coolUntil <= this._now();
	}

	/** The reason a model is set aside right now, if it is. */
	unavailableReason(id: string): string | undefined {
		return this.isAvailable(id) ? undefined : this._health.get(id)?.lastError;
	}

	recordSuccess(id: string, firstPartMs: number): void {
		const health = this._get(id);
		health.successes++;
		health.coolUntil = undefined;
		health.lastError = undefined;
		health.firstPartMs = health.firstPartMs === undefined ? firstPartMs : Math.round(health.firstPartMs * 0.7 + firstPartMs * 0.3);
		this._lastUsed = id;
	}

	/** A failure sets the model aside; rate limits (429) and spent quota (402) for longer. */
	recordFailure(id: string, reason: string): void {
		const health = this._get(id);
		health.failures++;
		health.lastError = reason;
		const rateLimited = /\b(429|402)\b|rate.?limit|quota/i.test(reason);
		health.coolUntil = this._now() + (rateLimited ? rateLimitCooldownMs : cooldownMs);
	}

	/**
	 * The models to try, best first, at most {@link novaMaxAttempts}. Models that do not fit the request
	 * (too small a context, no image input when there are images) are left out. Available models come
	 * before set-aside ones; among them, models that have answered before come first, then:
	 * - complex requests prefer bigger models (by the size in their id) and bigger contexts;
	 * - simple requests prefer the faster ones (by the time they took to start answering).
	 * OpenRouter's own free router closes the list.
	 */
	rank(candidates: readonly NovaRouterCandidate[], request: NovaRouterRequest): string[] {
		const complex = novaIsComplexRequest(request);
		const fitting = candidates.filter(candidate => candidate.id !== lastResortId
			&& candidate.maxInputTokens >= request.tokens * 1.2
			&& (!request.hasImages || candidate.vision));
		const score = (candidate: NovaRouterCandidate): number[] => {
			const health = this._health.get(candidate.id);
			const reliable = health && health.successes > 0 ? 1 : 0;
			const failureRate = health ? health.failures / (health.failures + health.successes) : 0;
			const speed = -(health?.firstPartMs ?? 8_000);
			return complex
				? [reliable, -Math.round(failureRate * 4), novaModelSize(candidate.id), candidate.maxInputTokens]
				: [reliable, -Math.round(failureRate * 4), speed, novaModelSize(candidate.id)];
		};
		const compare = (left: NovaRouterCandidate, right: NovaRouterCandidate): number => {
			const leftScore = score(left);
			const rightScore = score(right);
			for (let i = 0; i < leftScore.length; i++) {
				if (leftScore[i] !== rightScore[i]) {
					return rightScore[i] - leftScore[i];
				}
			}
			return 0;
		};
		const available = fitting.filter(candidate => this.isAvailable(candidate.id)).sort(compare);
		const setAside = fitting.filter(candidate => !this.isAvailable(candidate.id)).sort((left, right) => (this._health.get(left.id)?.coolUntil ?? 0) - (this._health.get(right.id)?.coolUntil ?? 0));
		const ids = [...available, ...setAside].map(candidate => candidate.id).slice(0, novaMaxAttempts - 1);
		const lastResort = candidates.find(candidate => candidate.id === lastResortId);
		if (lastResort && (!request.hasImages || lastResort.vision)) {
			ids.push(lastResort.id);
		}
		return ids;
	}

	private _get(id: string): ModelHealth {
		let health = this._health.get(id);
		if (!health) {
			health = { successes: 0, failures: 0 };
			this._health.set(id, health);
		}
		return health;
	}
}

/** One attempt: sends the request to `modelId`, reporting through `onPart`; rejects when it fails. */
export type NovaRouterAttempt = (modelId: string, onPart: () => void, cancelled: { readonly isCancellationRequested: boolean; onCancellationRequested(listener: () => void): { dispose(): void } }) => Promise<void>;

/** A token that the router cancels on its own (timeout) or when the caller cancels. */
class LinkedCancellation {
	private readonly _listeners = new Set<() => void>();
	isCancellationRequested = false;

	cancel(): void {
		if (this.isCancellationRequested) {
			return;
		}
		this.isCancellationRequested = true;
		for (const listener of [...this._listeners]) {
			listener();
		}
	}

	onCancellationRequested(listener: () => void): { dispose(): void } {
		if (this.isCancellationRequested) {
			listener();
			return { dispose: () => { } };
		}
		this._listeners.add(listener);
		return { dispose: () => this._listeners.delete(listener) };
	}
}

export class NovaRouterError extends Error {
	constructor(readonly attempts: readonly { id: string; reason: string }[]) {
		super(attempts.length
			? `No free model answered. Tried: ${attempts.map(attempt => `${attempt.id} (${attempt.reason})`).join('; ')}`
			: 'No free OpenRouter model fits this request.');
		this.name = 'NovaRouterError';
	}
}

/**
 * Tries the ranked models one after the other until one answers. A model is abandoned when it fails, or
 * when its first piece of the answer takes longer than `firstPartTimeoutMs`, as long as nothing of its
 * answer was shown yet. Returns the model that answered.
 */
export async function novaRoute(
	order: readonly string[],
	health: NovaRouterHealth,
	attempt: NovaRouterAttempt,
	caller: { readonly isCancellationRequested: boolean; onCancellationRequested(listener: () => void): { dispose(): void } },
	firstPartTimeoutMs = novaFirstPartTimeoutMs,
	now: () => number = Date.now,
): Promise<string> {
	const failed: { id: string; reason: string }[] = [];
	for (const id of order) {
		if (caller.isCancellationRequested) {
			break;
		}
		const cancellation = new LinkedCancellation();
		const callerListener = caller.onCancellationRequested(() => cancellation.cancel());
		const startedAt = now();
		let firstPartAt: number | undefined;
		let timedOut = false;
		const timer = setTimeout(() => {
			if (firstPartAt === undefined) {
				timedOut = true;
				cancellation.cancel();
			}
		}, firstPartTimeoutMs);
		try {
			await attempt(id, () => { firstPartAt ??= now(); }, cancellation);
			if (timedOut && firstPartAt === undefined) {
				throw new Error('timeout');
			}
			health.recordSuccess(id, (firstPartAt ?? now()) - startedAt);
			return id;
		} catch (error) {
			if (caller.isCancellationRequested) {
				throw error;
			}
			const reason = timedOut ? `no answer in ${Math.round(firstPartTimeoutMs / 1000)} s` : (error instanceof Error ? error.message : String(error)).slice(0, 200);
			health.recordFailure(id, reason);
			if (firstPartAt !== undefined) {
				// part of the answer is already in the chat: switching now would mix two answers
				throw error;
			}
			failed.push({ id, reason });
		} finally {
			clearTimeout(timer);
			callerListener.dispose();
		}
	}
	throw new NovaRouterError(failed);
}
