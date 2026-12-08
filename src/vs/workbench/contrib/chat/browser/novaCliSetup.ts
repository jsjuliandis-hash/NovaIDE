/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  First steps of the agent CLIs in the Chat: when the user picks an agent (Claude Code, Codex,
 *  Antigravity, OpenCode, Grok) whose CLI is not installed, the empty chat shows an "Install" button.
 *  The button installs the CLI and then opens its sign-in screen in a terminal that closes by
 *  itself. The work is done by nova-agent-bridge (extensions/nova-agent-bridge/src/cliSetup.ts);
 *  this service only keeps the state of each CLI for the chat widgets.
 *-------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { IMarkdownString, MarkdownString } from '../../../../base/common/htmlContent.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';

/** The command behind the "Install" button of the empty chat. */
const NOVA_SETUP_CLI_COMMAND = '_nova.chat.setupCli';
/** The command of nova-agent-bridge that tells whether an agent's CLI is installed. */
const NOVA_CLI_STATUS_COMMAND = 'novaAgentBridge.cli.status';

/**
 * - `unknown`: not checked yet, or not an agent with a CLI;
 * - `installed`: ready to use;
 * - `missing`: the empty chat offers to install it;
 * - `installing` / `signingIn`: the install or the sign-in terminal is running;
 * - `failed`: the install did not work; the empty chat offers to try again.
 */
export type NovaCliState = 'unknown' | 'installed' | 'missing' | 'installing' | 'signingIn' | 'failed';

/** True in a chat whose agent's CLI is not ready (missing, being installed or signed in to): the chat does not send. */
export const novaCliNotReadyContextKey = new RawContextKey<boolean>('novaCliNotReady', false, { type: 'boolean', description: localize('nova.cliSetup.notReadyKey', "True when the CLI of the chat's agent is not installed yet.") });

/** Whether a chat of an agent in this state can send messages. */
export function novaCliIsReady(state: NovaCliState): boolean {
	return state === 'installed' || state === 'unknown';
}

/** What the input box says while the agent's CLI is not ready. */
export function novaCliPlaceholder(label: string): string {
	return localize('nova.cliSetup.placeholder', "Install {0} to chat with it", label);
}

export const INovaCliSetupService = createDecorator<INovaCliSetupService>('novaCliSetupService');

export interface INovaCliSetupService {
	readonly _serviceBrand: undefined;
	/** Fires with the chat session type whose state changed. */
	readonly onDidChange: Event<string>;
	/** The state of the CLI of an agent; the first call for a session type starts checking it. */
	getState(sessionType: string): NovaCliState;
	/** Checks again whether the CLI of an agent is installed (the user picked the agent). */
	recheck(sessionType: string): void;
	/** Installs the CLI of an agent and opens its sign-in screen. */
	setup(sessionType: string): Promise<void>;
}

/** Agents of nova-agent-bridge: their session types start with "nova-". */
function isNovaAgent(sessionType: string): boolean {
	return sessionType.startsWith('nova-');
}

class NovaCliSetupService extends Disposable implements INovaCliSetupService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<string>());
	readonly onDidChange = this._onDidChange.event;

	private readonly states = new Map<string, NovaCliState>();
	private readonly checking = new Set<string>();
	/** Session types checked before the bridge was up (see `recheckWhenBridgeStarts`). */
	private readonly waitingForBridge = new Set<string>();
	private readonly bridgeListener = this._register(new MutableDisposable());

	constructor(
		@ICommandService private readonly commandService: ICommandService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
	}

	getState(sessionType: string): NovaCliState {
		if (!isNovaAgent(sessionType)) {
			return 'unknown';
		}
		if (!this.states.has(sessionType)) {
			this.recheck(sessionType);
		}
		return this.states.get(sessionType) ?? 'unknown';
	}

	recheck(sessionType: string): void {
		const state = this.states.get(sessionType);
		if (!isNovaAgent(sessionType) || this.checking.has(sessionType) || state === 'installing' || state === 'signingIn') {
			return;
		}
		this.checking.add(sessionType);
		this.commandService.executeCommand<{ installed: boolean } | undefined>(NOVA_CLI_STATUS_COMMAND, sessionType).then(
			status => this.set(sessionType, !status ? 'unknown' : status.installed ? 'installed' : 'missing'),
			error => {
				// No button for now, the chat works as before.
				this.logService.trace(`[Nova] could not check the CLI of ${sessionType}: ${error}`);
				this.set(sessionType, 'unknown');
				this.recheckWhenBridgeStarts(sessionType);
			},
		).finally(() => this.checking.delete(sessionType));
	}

	/**
	 * The bridge starts with "onStartupFinished", after the chat: a chat opened (or restored) before
	 * that finds no command, and the CommandService gives up once the "*" extensions are up. On a
	 * first start (slow PC, antivirus scanning the new files) this is the usual case, and the
	 * "Install" button never showed. Checks again as soon as the bridge registers its command.
	 */
	private recheckWhenBridgeStarts(sessionType: string): void {
		if (CommandsRegistry.getCommand(NOVA_CLI_STATUS_COMMAND)) {
			return; // the bridge is up and the check itself failed: no loop
		}
		this.waitingForBridge.add(sessionType);
		if (!this.bridgeListener.value) {
			this.bridgeListener.value = CommandsRegistry.onDidRegisterCommand(id => {
				if (id !== NOVA_CLI_STATUS_COMMAND) {
					return;
				}
				this.bridgeListener.clear();
				const waiting = [...this.waitingForBridge];
				this.waitingForBridge.clear();
				for (const type of waiting) {
					this.recheck(type);
				}
			});
		}
	}

	async setup(sessionType: string): Promise<void> {
		const state = this.states.get(sessionType);
		if (!isNovaAgent(sessionType) || state === 'installing' || state === 'signingIn') {
			return;
		}
		this.set(sessionType, 'installing');
		try {
			const installed = await this.commandService.executeCommand<boolean>('novaAgentBridge.cli.install', sessionType);
			if (!installed) {
				this.set(sessionType, 'failed');
				return;
			}
			this.set(sessionType, 'signingIn');
			await this.commandService.executeCommand<boolean>('novaAgentBridge.cli.signIn', sessionType);
			// Signed in or not, the CLI is installed; an agent that still needs a sign-in asks for it on the first message.
			this.set(sessionType, 'installed');
		} catch (error) {
			this.logService.error(`[Nova] could not set up the CLI of ${sessionType}`, error);
			this.set(sessionType, 'failed');
		}
	}

	private set(sessionType: string, state: NovaCliState): void {
		if (this.states.get(sessionType) !== state) {
			this.states.set(sessionType, state);
			this._onDidChange.fire(sessionType);
		}
	}
}

registerSingleton(INovaCliSetupService, NovaCliSetupService, InstantiationType.Delayed);

CommandsRegistry.registerCommand(NOVA_SETUP_CLI_COMMAND, (accessor: ServicesAccessor, sessionType: unknown) => {
	if (typeof sessionType === 'string') {
		return accessor.get(INovaCliSetupService).setup(sessionType);
	}
	return undefined;
});

/**
 * What the empty chat of an agent says while its CLI is not ready (replacing the agent's own
 * welcome message), or `undefined` when the CLI is ready or unknown.
 */
export function novaCliWelcome(state: NovaCliState, sessionType: string, label: string): { readonly message: IMarkdownString; readonly primaryAction?: { readonly label: string; readonly href: string } } | undefined {
	const href = `command:${NOVA_SETUP_CLI_COMMAND}?${encodeURIComponent(JSON.stringify([sessionType]))}`;
	switch (state) {
		case 'missing':
			return {
				message: new MarkdownString(localize('nova.cliSetup.missing', "{0} is not installed on this computer. Click **Install {0}** to download it. Then a terminal window opens with the sign-in screen: sign in with your account and the window closes by itself.", label)),
				primaryAction: { label: localize('nova.cliSetup.install', "Install {0}", label), href },
			};
		case 'installing':
			return { message: new MarkdownString(localize('nova.cliSetup.installing', "Installing {0}… This can take a few minutes.", label)) };
		case 'signingIn':
			return { message: new MarkdownString(localize('nova.cliSetup.signingIn', "{0} is installed. Sign in with your account in the terminal window that opened: it closes by itself when the sign-in is done.", label)) };
		case 'failed':
			return {
				message: new MarkdownString(localize('nova.cliSetup.failed', "{0} could not be installed. The notification has the details; you can try again.", label)),
				primaryAction: { label: localize('nova.cliSetup.retry', "Try Again"), href },
			};
		default:
			return undefined;
	}
}
