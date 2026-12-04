/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  What the chat sessions need from a running agent: an external CLI that speaks the Agent Client
 *  Protocol (AcpConnection). The Nova Agent itself is the native agent of the Chat (extensions/copilot),
 *  not a session of this bridge. No vscode value import, so the unit tests can run it under plain Node.
 *-------------------------------------------------------------------------------------------*/

import type { AcpAuthMethod, AcpSessionUpdate } from './acp';

/** RPC/agent error carrying an optional numeric code (e.g. -32000 for authentication required) and extra details. */
export class AcpError extends Error {
	constructor(message: string, readonly code: number | undefined, readonly data: unknown) {
		super(message);
	}
}

/** A listener registration that can be undone (matches vscode.Disposable). */
export interface AgentDisposable {
	dispose(): void;
}

/** An event (matches vscode.Event). */
export type AgentEvent<T> = (listener: (e: T) => unknown, thisArgs?: unknown, disposables?: AgentDisposable[]) => AgentDisposable;

/**
 * One running agent. Sessions are multiplexed over it. Requests and notifications use the ACP method names
 * (`session/new`, `session/prompt`, `session/cancel`, `session/set_config_option`...).
 */
export interface AgentConnection extends AgentDisposable {
	readonly onDidUpdate: AgentEvent<{ sessionId: string; update: AcpSessionUpdate }>;
	readonly onDidExit: AgentEvent<number | null>;
	/**
	 * Only for agents whose session is also open in a terminal (Claude Code over PTY): the user typed a prompt there.
	 * `session/await_external_turn` then streams that turn's updates and returns its result, like `session/prompt`.
	 */
	readonly onDidStartExternalTurn?: AgentEvent<{ sessionId: string; text: string }>;
	readonly isAlive: boolean;
	request<T>(method: string, params: unknown): Promise<T>;
	notify(method: string, params: unknown): void;
}

/** What starting an agent reports, besides the connection itself. */
export interface AgentConnectionStart {
	readonly connection: AgentConnection;
	readonly agentName: string | undefined;
	readonly authMethods: readonly AcpAuthMethod[];
	/** Whether the agent accepts images in a prompt. */
	readonly imagePrompts: boolean;
}

/** A small event emitter for the agents that run without vscode (the Nova Agent and its tests). */
export class AgentEmitter<T> implements AgentDisposable {
	private listeners: ((e: T) => unknown)[] = [];

	readonly event: AgentEvent<T> = (listener, thisArgs, disposables) => {
		const bound = thisArgs ? (e: T) => listener.call(thisArgs, e) : listener;
		this.listeners.push(bound);
		const registration = { dispose: () => { this.listeners = this.listeners.filter(l => l !== bound); } };
		disposables?.push(registration);
		return registration;
	};

	fire(value: T): void {
		for (const listener of [...this.listeners]) {
			try {
				listener(value);
			} catch {
				// A failing listener must not stop the others.
			}
		}
	}

	dispose(): void {
		this.listeners = [];
	}
}
