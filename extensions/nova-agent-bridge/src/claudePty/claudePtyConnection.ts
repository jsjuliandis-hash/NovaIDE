/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  `AgentConnection` implementation that drives real interactive Claude Code sessions over a
 *  PTY, tails each session's exact JSONL transcript, and handles lifecycle & tool permissions
 *  via the local HTTP HookServer. No vscode import, so unit tests run under plain Node.
 *-------------------------------------------------------------------------------------------*/

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type {
	AcpAvailableCommand,
	AcpConfigOption,
	AcpContentBlock,
	AcpNewSessionResult,
	AcpPromptResult,
	AcpSessionUpdate,
} from '../acp';
import { AcpError, AgentConnection, AgentConnectionStart, AgentEmitter } from '../agentConnection';
import { ClaudeHookServer, SessionConfigFiles } from './claudeHookServer';
import { ClaudeJsonlTranslator, JsonlFileTailer } from './claudeJsonlTranslator';
import { ClaudePtyProcess } from './claudePtyProcess';
import {
	AcpMcpServerInput,
	CLAUDE_PERMISSION_OPTIONS,
	ClaudePermissionDecision,
	ClaudePermissionRequestPayload,
	ClaudePtyConnectionOptions,
	ClaudeSessionStartPayload,
	ClaudeStopPayload,
} from './claudePtyTypes';
import { describeClaudeTool } from './claudeToolDescribe';

const BUILTIN_SLASH_COMMANDS: readonly AcpAvailableCommand[] = [
	{ name: 'compact', description: 'Compact the conversation history to save context', input: { hint: 'optional focus instructions' } },
	{ name: 'cost', description: 'Show token usage and cost for the current session' },
	{ name: 'usage', description: 'Show current subscription usage limits' },
	{ name: 'review', description: 'Review current git changes' },
];

export function defaultClaudeConfigOptions(): readonly AcpConfigOption[] {
	return [
		{
			id: 'model',
			name: 'Model',
			category: 'model',
			type: 'select',
			currentValue: 'default',
			options: [
				{ value: 'default', name: 'Default', description: 'Claude Code configured default model' },
				{ value: 'sonnet', name: 'Sonnet 5.5', description: 'Balanced speed and coding quality, 400k context' },
				{ value: 'opus', name: 'Opus 5.5', description: 'Deepest reasoning for complex tasks, 400k context' },
				{ value: 'haiku', name: 'Haiku 5.5', description: 'Fastest and lightest model, 400k context' },
				{ value: 'sonnet[1m]', name: 'Sonnet 5.5 (1M)', description: 'Sonnet 5.5 with 1M token context window' },
				{ value: 'opus[1m]', name: 'Opus 5.5 (1M)', description: 'Opus 5.5 with 1M token context window' },
			],
		},
		{
			id: 'mode',
			name: 'Mode',
			category: 'mode',
			type: 'select',
			currentValue: 'default',
			options: [
				{ value: 'default', name: 'Ask', description: 'Ask before editing files or running commands' },
				{ value: 'auto', name: 'Auto', description: 'Claude Code approves safe actions by itself and asks only for risky ones' },
				{ value: 'acceptEdits', name: 'Accept Edits', description: 'Auto-approve file edits; commands still ask' },
				{ value: 'plan', name: 'Plan', description: 'Read-only planning mode' },
				{ value: 'bypassPermissions', name: 'Bypass Permissions', description: 'Approve all tool calls without asking' },
			],
		},
		{
			id: 'effort',
			name: 'Effort',
			category: 'thought_level',
			type: 'select',
			currentValue: 'medium',
			options: [
				{ value: 'low', name: 'Low', description: 'Quick answers with minimal thinking' },
				{ value: 'medium', name: 'Medium', description: 'Balanced thinking depth' },
				{ value: 'high', name: 'High', description: 'Thorough reasoning for hard tasks' },
				{ value: 'max', name: 'Max', description: 'Maximum reasoning effort' },
			],
		},
	];
}

interface ActiveTurn {
	readonly isCompact: boolean;
	readonly resolve: (result: AcpPromptResult) => void;
	readonly reject: (error: Error) => void;
	cancelled: boolean;
	emittedAssistantText: boolean;
	settled: boolean;
	cancelTimer1?: ReturnType<typeof setTimeout>;
	cancelTimer2?: ReturnType<typeof setTimeout>;
	compactTimer?: ReturnType<typeof setTimeout>;
}

interface PtySessionRecord {
	readonly sessionId: string;
	readonly cwd: string;
	readonly mcpServers: readonly AcpMcpServerInput[];
	readonly translator: ClaudeJsonlTranslator;
	readonly attachmentDir: string;
	attachmentCounter: number;
	model: string;
	mode: string;
	effort: string;
	hasStartedOnce: boolean;
	needsRespawn: boolean;
	transcriptPath: string | undefined;
	configFiles: SessionConfigFiles | undefined;
	ptyProcess: ClaudePtyProcess | undefined;
	tailer: JsonlFileTailer | undefined;
	activeTurn: ActiveTurn | undefined;
	startupSettler: {
		resolve(payload: ClaudeSessionStartPayload): void;
		reject(error: Error): void;
	} | undefined;
	tuiReady: boolean;
	tuiReadyWaiters: (() => void)[];
}

/** Path form Claude Code uses as the project key in `~/.claude.json` (forward slashes, real casing). */
function toClaudeCwd(raw: string): string {
	let resolved = raw;
	try {
		resolved = fs.realpathSync.native(raw);
	} catch {
		resolved = path.resolve(raw);
	}
	return process.platform === 'win32' ? resolved.replace(/\\/g, '/') : resolved;
}

export class ClaudePtyConnection implements AgentConnection {
	private readonly onDidUpdateEmitter = new AgentEmitter<{ sessionId: string; update: AcpSessionUpdate }>();
	readonly onDidUpdate = this.onDidUpdateEmitter.event;

	private readonly onDidExitEmitter = new AgentEmitter<number | null>();
	readonly onDidExit = this.onDidExitEmitter.event;

	private readonly hookServer: ClaudeHookServer;
	private readonly sessions = new Map<string, PtySessionRecord>();
	private readonly attachmentRootDir: string;
	private alive = true;
	/** Set once the user accepts the Bypass Permissions warning, so respawns of this connection do not ask again. */
	private bypassPermissionsAccepted = false;

	private constructor(private readonly options: ClaudePtyConnectionOptions) {
		this.hookServer = new ClaudeHookServer({
			storageDir: options.storageDir,
			log: options.log,
			nodeExecutable: options.nodeExecutable,
			nodeExecutableIsElectron: options.nodeExecutableIsElectron,
			permissionHookTimeoutSec: options.permissionHookTimeoutSec,
		});
		this.attachmentRootDir = path.join(options.storageDir, 'claude-pty-attachments', `run-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
	}

	static async start(options: ClaudePtyConnectionOptions): Promise<AgentConnectionStart> {
		const connection = new ClaudePtyConnection(options);
		try {
			await connection.hookServer.start();
			return {
				connection,
				agentName: 'Claude Code (Interactive PTY)',
				authMethods: [],
				imagePrompts: true,
			};
		} catch (error) {
			connection.dispose();
			throw error;
		}
	}

	get isAlive(): boolean {
		return this.alive;
	}

	/** Exposed for unit tests to post simulated hook payloads to the loopback server. */
	get hookBaseUrl(): string {
		return this.hookServer.baseUrl;
	}

	/** Exposed for unit tests to authenticate simulated hook payloads. */
	get hookAuthToken(): string {
		return this.hookServer.authToken;
	}

	async request<T>(method: string, params: unknown): Promise<T> {
		if (!this.alive) {
			throw new Error('The Claude Code PTY connection is closed.');
		}
		const p = (params && typeof params === 'object') ? params as Record<string, unknown> : {};
		switch (method) {
			case 'session/new':
				return this.handleSessionNew(p) as T;
			case 'session/prompt':
				return await this.handleSessionPrompt(p) as T;
			case 'session/set_config_option':
				return this.handleSetConfigOption(p) as T;
			case 'session/set_model':
				return this.handleSetConfigOption({ sessionId: p.sessionId, configId: 'model', value: p.modelId }) as T;
			case 'session/set_mode':
				return this.handleSetConfigOption({ sessionId: p.sessionId, configId: 'mode', value: p.modeId }) as T;
			default:
				throw new Error(`Unsupported Claude PTY method: ${method}`);
		}
	}

	notify(method: string, params: unknown): void {
		if (!this.alive) {
			return;
		}
		const p = (params && typeof params === 'object') ? params as Record<string, unknown> : {};
		if (method === 'session/cancel' && typeof p.sessionId === 'string') {
			this.handleSessionCancel(p.sessionId);
		}
	}

	dispose(): void {
		if (!this.alive) {
			return;
		}
		this.alive = false;
		for (const session of this.sessions.values()) {
			this.teardownSession(session, new Error('The agent connection was closed.'));
		}
		this.sessions.clear();
		this.hookServer.dispose();
		try {
			fs.rmSync(this.attachmentRootDir, { recursive: true, force: true });
		} catch {
			// ignore
		}
		this.onDidExitEmitter.fire(0);
		this.onDidUpdateEmitter.dispose();
		this.onDidExitEmitter.dispose();
	}

	// --- session lifecycle -------------------------------------------------------------------

	private handleSessionNew(params: Record<string, unknown>): AcpNewSessionResult {
		const sessionId = crypto.randomUUID();
		const rawCwd = typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd : (this.options.cwd ?? process.cwd());
		const cwd = toClaudeCwd(rawCwd);
		const mcpServers = Array.isArray(params.mcpServers) ? params.mcpServers as AcpMcpServerInput[] : [];

		const session: PtySessionRecord = {
			sessionId,
			cwd,
			mcpServers,
			translator: new ClaudeJsonlTranslator(),
			attachmentDir: path.join(this.attachmentRootDir, sessionId),
			attachmentCounter: 0,
			model: 'default',
			mode: 'default',
			effort: 'medium',
			hasStartedOnce: false,
			needsRespawn: false,
			transcriptPath: undefined,
			configFiles: undefined,
			ptyProcess: undefined,
			tailer: undefined,
			activeTurn: undefined,
			startupSettler: undefined,
			tuiReady: false,
			tuiReadyWaiters: [],
		};
		this.sessions.set(sessionId, session);
		this.options.log.info(`[Claude PTY] registered lazy session ${sessionId} (cwd=${cwd})`);

		// Report built-in + custom slash commands asynchronously so listeners registered right after start receive them.
		const commands = discoverClaudeSlashCommands(cwd, this.options.homeDir ?? os.homedir());
		queueMicrotask(() => {
			if (this.alive) {
				this.onDidUpdateEmitter.fire({
					sessionId,
					update: { sessionUpdate: 'available_commands_update', availableCommands: commands },
				});
			}
		});

		return {
			sessionId,
			configOptions: defaultClaudeConfigOptions(),
		};
	}

	private handleSetConfigOption(params: Record<string, unknown>): Record<string, never> {
		const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
		const configId = typeof params.configId === 'string' ? params.configId : '';
		const value = typeof params.value === 'string' ? params.value : '';
		const session = this.sessions.get(sessionId);
		if (!session || !value) {
			return {};
		}

		let changed = false;
		if (configId === 'model' && session.model !== value) {
			session.model = value;
			session.translator.setModelHint(value === 'default' ? undefined : value);
			changed = true;
		} else if (configId === 'mode' && session.mode !== value) {
			session.mode = value;
			changed = true;
		} else if ((configId === 'effort' || configId === 'reasoning_effort') && session.effort !== value) {
			session.effort = value;
			changed = true;
		}

		if (changed && session.ptyProcess?.isAlive) {
			// Deterministic mid-conversation option switch: respawn with `--resume <sessionId>` on the next prompt.
			session.needsRespawn = true;
			this.options.log.info(`[Claude PTY] session ${sessionId}: option "${configId}" -> "${value}" (scheduled --resume respawn)`);
		}
		return {};
	}

	private async handleSessionPrompt(params: Record<string, unknown>): Promise<AcpPromptResult> {
		const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
		const session = this.sessions.get(sessionId);
		if (!session) {
			throw new Error(`Unknown Claude PTY session: ${sessionId}`);
		}
		if (session.activeTurn) {
			throw new Error(`Session ${sessionId} already has an active prompt turn.`);
		}

		const blocks = Array.isArray(params.prompt) ? params.prompt as AcpContentBlock[] : [];
		const promptText = this.materializePromptBlocks(session, blocks);
		if (!promptText.trim()) {
			return { stopReason: 'end_turn' };
		}

		await this.ensurePtyRunning(session);

		const isCompact = /^\/compact(?:\s|$)/i.test(promptText.trim());
		session.translator.beginTurn();

		return await new Promise<AcpPromptResult>((resolve, reject) => {
			const turn: ActiveTurn = {
				isCompact,
				resolve,
				reject,
				cancelled: false,
				emittedAssistantText: false,
				settled: false,
			};
			session.activeTurn = turn;

			session.ptyProcess!.sendPrompt(promptText).catch(error => {
				if (!turn.settled) {
					this.finishTurnWithError(session, turn, error instanceof Error ? error : new Error(String(error)));
				}
			});
		});
	}

	private handleSessionCancel(sessionId: string): void {
		const session = this.sessions.get(sessionId);
		const turn = session?.activeTurn;
		if (!session || !turn || turn.settled) {
			return;
		}
		if (turn.cancelled) {
			return;
		}
		turn.cancelled = true;
		this.options.log.info(`[Claude PTY] cancelling active turn on session ${sessionId}`);
		session.ptyProcess?.sendCancel();

		const fallbackMs = this.options.cancelFallbackMs ?? 2000;
		turn.cancelTimer1 = setTimeout(() => {
			if (turn.settled) {
				return;
			}
			this.options.log.info(`[Claude PTY] session ${sessionId}: sending second Escape to cancel`);
			session.ptyProcess?.sendCancel();
			turn.cancelTimer2 = setTimeout(() => {
				if (turn.settled) {
					return;
				}
				this.options.log.warn(`[Claude PTY] session ${sessionId}: Stop hook did not fire after cancel; sending Ctrl+C and resolving cancelled`);
				session.ptyProcess?.sendCtrlC();
				this.finishTurn(session, turn, undefined);
			}, fallbackMs);
		}, fallbackMs);
	}

	// --- PTY spawning & resume ---------------------------------------------------------------

	private async ensurePtyRunning(session: PtySessionRecord): Promise<void> {
		if (session.ptyProcess?.isAlive && !session.needsRespawn) {
			return;
		}

		const shouldResume = session.hasStartedOnce;
		if (session.ptyProcess) {
			this.stopPtyOnly(session);
		}
		session.needsRespawn = false;
		session.tuiReady = false;
		session.tuiReadyWaiters = [];

		if (!session.configFiles) {
			session.configFiles = this.hookServer.createSessionConfigFiles(session.sessionId, session.mcpServers);
		}

		this.hookServer.registerSession(session.sessionId, {
			onSessionStart: payload => this.onSessionStartHook(session, payload),
			onPermissionRequest: payload => this.onPermissionRequestHook(session, payload),
			onStop: payload => this.onStopHook(session, payload),
		});

		const startupPromise = new Promise<ClaudeSessionStartPayload>((resolve, reject) => {
			session.startupSettler = { resolve, reject };
		});

		// Cold start of claude.exe on Windows, plus the SessionStart hook, often exceeds 30s.
		const startupTimeoutMs = this.options.startupTimeoutMs ?? 90_000;
		let startupTimer: ReturnType<typeof setTimeout> | undefined;
		const timeoutPromise = new Promise<never>((_, reject) => {
			startupTimer = setTimeout(() => {
				reject(new Error(`Timed out waiting for Claude Code interactive session (${session.sessionId}) to start.`));
			}, startupTimeoutMs);
		});

		try {
			session.ptyProcess = new ClaudePtyProcess(
				{
					cliCommand: this.options.cliCommand,
					sessionId: session.sessionId,
					resume: shouldResume,
					model: session.model,
					permissionMode: session.mode,
					effort: session.effort,
					settingsPath: session.configFiles.settingsPath,
					mcpConfigPath: session.configFiles.mcpConfigPath,
					extraArgs: this.options.extraArgs,
					cwd: session.cwd,
					env: this.options.env,
				},
				this.options.spawner,
				{
					onTrustPrompt: () => {
						void this.handleTrustPrompt(session);
					},
					onBypassPermissionsPrompt: () => {
						void this.handleBypassPermissionsPrompt(session);
					},
					onAuthRequired: snippet => {
						this.options.log.warn(`[Claude PTY] session ${session.sessionId}: authentication required`);
						const authError = new AcpError('Claude Code is not signed in.', -32000, { details: snippet });
						const settler = session.startupSettler;
						session.startupSettler = undefined;
						this.stopPtyOnly(session);
						settler?.reject(authError);
					},
					onTuiReady: () => {
						session.tuiReady = true;
						for (const wake of session.tuiReadyWaiters.splice(0)) {
							wake();
						}
					},
					onExit: code => {
						const exitErr = new Error(`Claude Code process exited unexpectedly (code ${code}).`);
						if (session.startupSettler) {
							const settler = session.startupSettler;
							session.startupSettler = undefined;
							settler.reject(exitErr);
						}
						if (session.activeTurn && !session.activeTurn.settled) {
							if (session.activeTurn.cancelled) {
								this.finishTurn(session, session.activeTurn, undefined);
							} else {
								this.finishTurnWithError(session, session.activeTurn, exitErr);
							}
						}
					},
				},
				this.options.log,
				this.options.pasteSubmitDelayMs ?? 250,
			);

			const startPayload = await Promise.race([startupPromise, timeoutPromise]);
			session.hasStartedOnce = true;
			session.ptyProcess.markSessionStarted();
			if (startPayload.model) {
				session.translator.setModelHint(startPayload.model);
			}
			if (startPayload.transcript_path) {
				this.attachTailer(session, startPayload.transcript_path, shouldResume);
			}

			// Wait briefly for the interactive TUI input box to settle before pasting the first prompt.
			await this.waitForTuiSettle(session);
		} catch (error) {
			const screen = session.ptyProcess?.recentOutput?.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\s+/g, ' ').trim();
			if (screen) {
				this.options.log.error(`[Claude PTY] session ${session.sessionId} startup failed. Last screen: ${screen.slice(-500)}`);
			}
			session.startupSettler = undefined;
			this.stopPtyOnly(session);
			throw error;
		} finally {
			if (startupTimer) {
				clearTimeout(startupTimer);
			}
		}
	}

	private async handleTrustPrompt(session: PtySessionRecord): Promise<void> {
		let allowed = false;
		try {
			if (this.options.confirmTrustFolder) {
				allowed = await this.options.confirmTrustFolder(session.cwd);
			}
		} catch (error) {
			this.options.log.warn(`[Claude PTY] trust confirmation failed: ${error instanceof Error ? error.message : String(error)}`);
			allowed = false;
		}

		if (!session.ptyProcess?.isAlive) {
			return;
		}
		if (allowed) {
			this.options.log.info(`[Claude PTY] user trusted folder ${session.cwd}`);
			session.ptyProcess.respondTrustPrompt(true);
		} else {
			this.options.log.info(`[Claude PTY] user declined trusting folder ${session.cwd}`);
			session.ptyProcess.respondTrustPrompt(false);
			const settler = session.startupSettler;
			session.startupSettler = undefined;
			this.stopPtyOnly(session);
			settler?.reject(new Error(`Claude Code did not start because folder "${session.cwd}" was not trusted.`));
		}
	}

	/**
	 * Claude Code shows a "running in Bypass Permissions mode" warning before `SessionStart` until
	 * the user accepts it once (it then remembers the choice). Without an answer the session hangs
	 * until the startup timeout, so the IDE asks the user and answers the TUI for them.
	 */
	private async handleBypassPermissionsPrompt(session: PtySessionRecord): Promise<void> {
		let accepted = this.bypassPermissionsAccepted;
		if (!accepted) {
			try {
				if (this.options.confirmBypassPermissions) {
					accepted = await this.options.confirmBypassPermissions();
				}
			} catch (error) {
				this.options.log.warn(`[Claude PTY] bypass permissions confirmation failed: ${error instanceof Error ? error.message : String(error)}`);
				accepted = false;
			}
		}

		if (!session.ptyProcess?.isAlive) {
			return;
		}
		if (accepted) {
			this.bypassPermissionsAccepted = true;
			this.options.log.info(`[Claude PTY] user accepted Bypass Permissions mode for session ${session.sessionId}`);
			session.ptyProcess.respondBypassPermissionsPrompt(true);
		} else {
			this.options.log.info(`[Claude PTY] user declined Bypass Permissions mode for session ${session.sessionId}`);
			session.ptyProcess.respondBypassPermissionsPrompt(false);
			const settler = session.startupSettler;
			session.startupSettler = undefined;
			this.stopPtyOnly(session);
			settler?.reject(new Error('Claude Code did not start because Bypass Permissions mode was not accepted. Choose another mode or accept the warning.'));
		}
	}

	private async waitForTuiSettle(session: PtySessionRecord): Promise<void> {
		const settleMs = this.options.readySettleDelayMs ?? 800;
		if (settleMs <= 0) {
			return;
		}
		if (!session.tuiReady) {
			await Promise.race([
				new Promise<void>(resolve => session.tuiReadyWaiters.push(resolve)),
				delay(settleMs),
			]);
		}
		// Short grace period after TUI banner/prompt renders so bracketed paste mode is active.
		await delay(Math.min(300, settleMs));
	}

	private attachTailer(session: PtySessionRecord, transcriptPath: string, skipExisting: boolean): void {
		if (session.tailer && session.transcriptPath === transcriptPath) {
			return;
		}
		session.tailer?.dispose();
		session.transcriptPath = transcriptPath;
		const tailer = new JsonlFileTailer(
			transcriptPath,
			line => this.onTranscriptLine(session, line),
			this.options.tailPollIntervalMs ?? 200,
		);
		session.tailer = tailer;
		tailer.start({
			skipExisting,
			onExistingLine: line => session.translator.ingestHistoryLine(line),
		});
		this.options.log.info(`[Claude PTY] tailing transcript ${transcriptPath} (skipExisting=${skipExisting})`);
	}

	private onTranscriptLine(session: PtySessionRecord, line: string): void {
		const updates = session.translator.processLine(line);
		for (const update of updates) {
			if (session.activeTurn && update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text' && update.content.text) {
				session.activeTurn.emittedAssistantText = true;
			}
			this.onDidUpdateEmitter.fire({ sessionId: session.sessionId, update });
		}

		// Native `/compact` records a `compact_boundary` entry and may not always fire `Stop`.
		const turn = session.activeTurn;
		if (turn && turn.isCompact && !turn.settled && !turn.compactTimer) {
			const parsed = safePeekSubtype(line);
			if (parsed === 'compact_boundary') {
				turn.compactTimer = setTimeout(() => {
					if (!turn.settled) {
						this.finishTurn(session, turn, undefined);
					}
				}, 500);
			}
		}
	}

	// --- hook handlers -----------------------------------------------------------------------

	private onSessionStartHook(session: PtySessionRecord, payload: ClaudeSessionStartPayload): void {
		this.options.log.info(`[Claude PTY] SessionStart hook for ${session.sessionId} (transcript=${payload.transcript_path ?? 'none'}, model=${payload.model ?? '?'})`);
		if (payload.transcript_path && !session.tailer && session.hasStartedOnce) {
			this.attachTailer(session, payload.transcript_path, true);
		}
		const settler = session.startupSettler;
		session.startupSettler = undefined;
		settler?.resolve(payload);
	}

	private async onPermissionRequestHook(session: PtySessionRecord, payload: ClaudePermissionRequestPayload): Promise<ClaudePermissionDecision> {
		const toolName = payload.tool_name || 'Tool';
		const described = describeClaudeTool(toolName, payload.tool_input);
		this.options.log.info(`[Claude PTY] PermissionRequest hook for ${session.sessionId}: ${toolName} -> ${described.title}`);
		try {
			const response = await this.options.handlers.requestPermission({
				sessionId: session.sessionId,
				toolCall: {
					title: described.title,
					kind: described.kind,
					locations: described.locations,
				},
				options: CLAUDE_PERMISSION_OPTIONS,
			});
			if (response.outcome.outcome === 'selected' && response.outcome.optionId === 'allow') {
				return { behavior: 'allow' };
			}
			return { behavior: 'deny', message: 'Denied by user in Nova IDE.' };
		} catch (error) {
			this.options.log.warn(`[Claude PTY] requestPermission handler error: ${error instanceof Error ? error.message : String(error)}`);
			return { behavior: 'deny', message: 'Permission dialog failed in Nova IDE.' };
		}
	}

	private async onStopHook(session: PtySessionRecord, payload: ClaudeStopPayload): Promise<void> {
		if (payload.transcript_path && !session.tailer) {
			this.attachTailer(session, payload.transcript_path, false);
		}
		const turn = session.activeTurn;
		if (!turn || turn.settled) {
			return;
		}
		this.options.log.trace(`[Claude PTY] Stop hook for ${session.sessionId}`);
		// Claude Code fires the Stop HTTP hook slightly before asynchronously flushing the final
		// assistant entry (text + final usage + stop_reason) to the JSONL transcript. Poll briefly
		// so we capture the final entry deterministically without delaying when it is already on disk.
		session.tailer?.flush();
		const expectText = !!payload.last_assistant_message?.trim();
		const deadline = Date.now() + 600;
		while (!turn.settled && Date.now() < deadline) {
			const hasFinalEntry = (!expectText || turn.emittedAssistantText)
				&& session.translator.hasFinalStopReason();
			if (hasFinalEntry) {
				break;
			}
			await delay(50);
			session.tailer?.flush();
		}
		this.finishTurn(session, turn, payload);
	}

	private finishTurn(session: PtySessionRecord, turn: ActiveTurn, stopPayload: ClaudeStopPayload | undefined): void {
		if (turn.settled) {
			return;
		}
		turn.settled = true;
		clearTurnTimers(turn);
		if (session.activeTurn === turn) {
			session.activeTurn = undefined;
		}
		session.tailer?.flush();

		// Fallback if Stop delivered a final assistant message that was not yet seen in JSONL text blocks.
		const fallbackText = stopPayload?.last_assistant_message?.trim();
		if (fallbackText && !turn.emittedAssistantText && !turn.cancelled) {
			this.onDidUpdateEmitter.fire({
				sessionId: session.sessionId,
				update: {
					sessionUpdate: 'agent_message_chunk',
					content: { type: 'text', text: fallbackText },
				},
			});
		}

		const summary = session.translator.endTurn();
		const rawStop = summary.stopReason;
		const stopReason = turn.cancelled
			? 'cancelled'
			: (rawStop && rawStop !== 'tool_use' ? rawStop : 'end_turn');
		turn.resolve({
			stopReason,
			...(summary.usage ? { usage: summary.usage } : {}),
			...(summary.meta ? { _meta: summary.meta } : {}),
		});
	}

	private finishTurnWithError(session: PtySessionRecord, turn: ActiveTurn, error: Error): void {
		if (turn.settled) {
			return;
		}
		turn.settled = true;
		clearTurnTimers(turn);
		if (session.activeTurn === turn) {
			session.activeTurn = undefined;
		}
		turn.reject(error);
	}

	// --- prompt block materialization --------------------------------------------------------

	private materializePromptBlocks(session: PtySessionRecord, blocks: readonly AcpContentBlock[]): string {
		const parts: string[] = [];
		for (const block of blocks) {
			if (block.type === 'text') {
				if (block.text) {
					parts.push(block.text);
				}
			} else if (block.type === 'resource_link') {
				const fsPath = uriToFsPath(block.uri);
				parts.push(`Attached file (${block.name}): ${fsPath}`);
			} else if (block.type === 'image') {
				const savedPath = this.saveAttachedImage(session, block.mimeType, block.data);
				if (savedPath) {
					parts.push(`Attached image (use the Read tool to inspect this image): ${savedPath}`);
				}
			}
		}
		return parts.join('\n\n');
	}

	private saveAttachedImage(session: PtySessionRecord, mimeType: string, base64Data: string): string | undefined {
		try {
			fs.mkdirSync(session.attachmentDir, { recursive: true });
			const ext = imageExtensionForMime(mimeType);
			const fileName = `attachment-${++session.attachmentCounter}.${ext}`;
			const fullPath = path.join(session.attachmentDir, fileName);
			fs.writeFileSync(fullPath, Buffer.from(base64Data, 'base64'));
			return fullPath;
		} catch (error) {
			this.options.log.warn(`[Claude PTY] failed to save attached image: ${error instanceof Error ? error.message : String(error)}`);
			return undefined;
		}
	}

	// --- cleanup -----------------------------------------------------------------------------

	private stopPtyOnly(session: PtySessionRecord): void {
		if (session.tailer) {
			session.tailer.dispose();
			session.tailer = undefined;
		}
		if (session.ptyProcess) {
			session.ptyProcess.kill();
			session.ptyProcess = undefined;
		}
	}

	private teardownSession(session: PtySessionRecord, error: Error): void {
		this.hookServer.unregisterSession(session.sessionId);
		if (session.startupSettler) {
			const settler = session.startupSettler;
			session.startupSettler = undefined;
			settler.reject(error);
		}
		if (session.activeTurn && !session.activeTurn.settled) {
			this.finishTurnWithError(session, session.activeTurn, error);
		}
		this.stopPtyOnly(session);
		this.hookServer.removeSessionConfigFiles(session.configFiles);
		session.configFiles = undefined;
		try {
			fs.rmSync(session.attachmentDir, { recursive: true, force: true });
		} catch {
			// ignore
		}
	}
}

/** Discovers built-in slash commands plus `.md` files in `~/.claude/commands` and `<cwd>/.claude/commands`. */
export function discoverClaudeSlashCommands(cwd: string, homeDir: string = os.homedir()): AcpAvailableCommand[] {
	const byName = new Map<string, AcpAvailableCommand>();
	for (const cmd of BUILTIN_SLASH_COMMANDS) {
		byName.set(cmd.name, cmd);
	}
	const dirs = [
		path.join(homeDir, '.claude', 'commands'),
		path.join(cwd, '.claude', 'commands'),
	];
	for (const dir of dirs) {
		scanCommandMarkdownDir(dir, '', byName);
	}
	return [...byName.values()];
}

function scanCommandMarkdownDir(dir: string, prefix: string, out: Map<string, AcpAvailableCommand>): void {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			scanCommandMarkdownDir(full, prefix ? `${prefix}:${entry.name}` : entry.name, out);
		} else if (entry.isFile() && /\.md$/i.test(entry.name)) {
			const base = entry.name.replace(/\.md$/i, '');
			const name = prefix ? `${prefix}:${base}` : base;
			const description = readFirstLineDescription(full);
			out.set(name, { name, ...(description ? { description } : {}) });
		}
	}
}

function readFirstLineDescription(filePath: string): string | undefined {
	try {
		const raw = fs.readFileSync(filePath, 'utf8').slice(0, 600);
		// Check YAML frontmatter description first.
		const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
		if (fmMatch) {
			const descMatch = fmMatch[1].match(/^description:\s*(.+)$/m);
			if (descMatch?.[1]) {
				return descMatch[1].trim().replace(/^["']|["']$/g, '').slice(0, 120);
			}
		}
		const body = fmMatch ? raw.slice(fmMatch[0].length) : raw;
		const firstLine = body.split(/\r?\n/).map(l => l.replace(/^#+\s*/, '').trim()).find(Boolean);
		return firstLine?.slice(0, 120);
	} catch {
		return undefined;
	}
}

function uriToFsPath(uri: string): string {
	if (uri.startsWith('file://')) {
		try {
			return fileURLToPath(uri);
		} catch {
			return uri;
		}
	}
	return uri;
}

function imageExtensionForMime(mimeType: string): string {
	const lower = mimeType.toLowerCase();
	if (lower.includes('jpeg') || lower.includes('jpg')) {
		return 'jpg';
	}
	if (lower.includes('webp')) {
		return 'webp';
	}
	if (lower.includes('gif')) {
		return 'gif';
	}
	return 'png';
}

function safePeekSubtype(line: string): string | undefined {
	if (!line.includes('compact_boundary')) {
		return undefined;
	}
	try {
		const parsed = JSON.parse(line) as { type?: string; subtype?: string };
		return parsed.type === 'system' ? parsed.subtype : undefined;
	} catch {
		return undefined;
	}
}

function clearTurnTimers(turn: ActiveTurn): void {
	if (turn.cancelTimer1) {
		clearTimeout(turn.cancelTimer1);
		turn.cancelTimer1 = undefined;
	}
	if (turn.cancelTimer2) {
		clearTimeout(turn.cancelTimer2);
		turn.cancelTimer2 = undefined;
	}
	if (turn.compactTimer) {
		clearTimeout(turn.compactTimer);
		turn.compactTimer = undefined;
	}
}

function delay(ms: number): Promise<void> {
	return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
}
