/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Scheduled tasks of the Nova Agent. Specs are `.cron.md` files in the agent's folder (the
 *  layout of Cline's cron specs). Cline's own automation runner starts sessions without the
 *  API key and server address of the model, which would mean keeping keys in Cline's files, so
 *  Nova checks the schedules itself (once a minute) and runs each task in a Cline session with
 *  the same models, keys, persona, memory and permissions as the chat. Each run writes a report
 *  and tells the user. Only one window runs a given task in a given minute.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { AcpNewSessionResult, AcpPromptResult, AcpRequestHandlers } from '../acp';
import type { AgentConnection } from '../agentConnection';
import { readNovaBrowserMcpServers } from '../agentSessions';
import type { NovaAgentRuntime } from '../novaAgent';
import { remotePermissions } from '../remotePermissions';
import { cronMatches, formatScheduleSpec, minuteKey, nextRun, parseScheduleSpec, ScheduleSpec } from './cronSchedule';
import { MODE_OPTION_ID, MODEL_OPTION_ID } from './clineConnection';

const EDIT_KINDS = new Set(['read', 'search', 'edit']);

export class NovaSchedules implements vscode.Disposable {

	private timer: ReturnType<typeof setInterval> | undefined;
	private started = false;
	private connection: Promise<AgentConnection> | undefined;
	private readonly running = new Set<string>();
	/** Mode of each running task's session, for the approvals. */
	private readonly sessionModes = new Map<string, { mode: string; title: string }>();

	constructor(private readonly runtime: NovaAgentRuntime, private readonly log: vscode.LogOutputChannel) { }

	static folder(dataDir: string): string {
		return path.join(dataDir, 'schedules');
	}

	static hasSpecs(dataDir: string): boolean {
		try {
			return fs.readdirSync(NovaSchedules.folder(dataDir)).some(name => name.endsWith('.cron.md'));
		} catch {
			return false;
		}
	}

	private get folder(): string {
		return NovaSchedules.folder(this.runtime.dataDir);
	}

	dispose(): void {
		if (this.timer) {
			clearTimeout(this.timer);
			clearInterval(this.timer);
		}
		void this.connection?.then(c => c.dispose(), () => undefined);
	}

	specs(): ScheduleSpec[] {
		let names: string[];
		try {
			names = fs.readdirSync(this.folder).filter(name => name.endsWith('.cron.md')).sort();
		} catch {
			return [];
		}
		return names.map(name => {
			const id = name.slice(0, -'.cron.md'.length);
			try {
				return parseScheduleSpec(id, fs.readFileSync(path.join(this.folder, name), 'utf8'));
			} catch (error) {
				return { id, title: id, schedule: '', prompt: '', workspace: undefined, model: undefined, mode: 'plan', enabled: false, error: String(error) };
			}
		});
	}

	/** Checks the schedules once a minute, at the start of each minute. */
	async ensureStarted(): Promise<void> {
		if (this.started) {
			return;
		}
		this.started = true;
		const tick = () => void this.tick().catch(error => this.log.warn(`[Nova Agent] schedules: ${error}`));
		const delay = 60_000 - (Date.now() % 60_000) + 500;
		this.timer = setTimeout(() => {
			tick();
			this.timer = setInterval(tick, 60_000);
		}, delay);
		this.log.info(`[Nova Agent] schedules: watching ${this.specs().length} tasks`);
	}

	private async tick(): Promise<void> {
		const now = new Date();
		for (const spec of this.specs()) {
			if (spec.enabled && !spec.error && cronMatches(spec.schedule, now) && this.claim(spec, now)) {
				void this.run(spec);
			}
		}
	}

	/** First window to create the lock file of this task and minute runs it. */
	private claim(spec: ScheduleSpec, now: Date): boolean {
		const locks = path.join(this.folder, 'locks');
		try {
			fs.mkdirSync(locks, { recursive: true });
			fs.closeSync(fs.openSync(path.join(locks, `${spec.id}-${minuteKey(now)}.lock`), 'wx'));
			return true;
		} catch {
			return false;
		}
	}

	/** Runs one task in a new Cline session and writes its report. */
	async run(spec: ScheduleSpec): Promise<void> {
		if (this.running.has(spec.id)) {
			return;
		}
		this.running.add(spec.id);
		const startedAt = new Date();
		const workspace = spec.workspace || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		let text = '';
		let result: AcpPromptResult | undefined;
		let failure: string | undefined;
		this.log.info(`[Nova Agent] scheduled task "${spec.title}" started (${spec.mode}, ${workspace ?? 'no folder'})`);
		try {
			if (!workspace) {
				throw new Error(vscode.l10n.t('The task has no workspace folder and no folder is open.'));
			}
			const connection = await this.getConnection();
			const session = await connection.request<AcpNewSessionResult>('session/new', { cwd: workspace, mcpServers: readNovaBrowserMcpServers() });
			this.sessionModes.set(session.sessionId, { mode: spec.mode, title: spec.title });
			await connection.request('session/set_config_option', { sessionId: session.sessionId, configId: MODE_OPTION_ID, value: spec.mode });
			if (spec.model) {
				await connection.request('session/set_config_option', { sessionId: session.sessionId, configId: MODEL_OPTION_ID, value: spec.model });
			}
			const listener = connection.onDidUpdate(({ sessionId, update }) => {
				if (sessionId === session.sessionId && update.sessionUpdate === 'agent_message_chunk' && update.content?.text) {
					text += update.content.text;
				} else if (sessionId === session.sessionId && update.sessionUpdate === 'tool_call' && update.title) {
					text += `\n\n> ${update.kind ?? 'tool'}: ${update.title}\n\n`;
				}
			});
			try {
				result = await connection.request<AcpPromptResult>('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: spec.prompt }] });
			} finally {
				listener.dispose();
				this.sessionModes.delete(session.sessionId);
			}
		} catch (error) {
			failure = error instanceof Error ? error.message : String(error);
		} finally {
			this.running.delete(spec.id);
		}
		const report = this.writeReport(spec, startedAt, workspace, text, result, failure);
		this.log.info(`[Nova Agent] scheduled task "${spec.title}" ${failure ? `failed: ${failure}` : `finished (${result?.stopReason})`}`);
		const open = vscode.l10n.t('Open Report');
		const message = failure
			? vscode.l10n.t('Scheduled task "{0}" failed: {1}', spec.title, failure)
			: vscode.l10n.t('Scheduled task "{0}" finished.', spec.title);
		const show = failure ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
		void show(message, open).then(choice => {
			if (choice === open && report) {
				void vscode.window.showTextDocument(vscode.Uri.file(report));
			}
		});
	}

	private writeReport(spec: ScheduleSpec, startedAt: Date, workspace: string | undefined, text: string, result: AcpPromptResult | undefined, failure: string | undefined): string | undefined {
		try {
			const folder = path.join(this.folder, 'reports');
			fs.mkdirSync(folder, { recursive: true });
			const file = path.join(folder, `${spec.id}-${minuteKey(startedAt)}.md`);
			const lines = [
				`# ${spec.title}`,
				'',
				`- ${vscode.l10n.t('Started')}: ${startedAt.toLocaleString(vscode.env.language)}`,
				`- ${vscode.l10n.t('Finished')}: ${new Date().toLocaleString(vscode.env.language)}`,
				`- ${vscode.l10n.t('Folder')}: ${workspace ?? '—'}`,
				`- ${vscode.l10n.t('Mode')}: ${spec.mode}`,
				`- ${vscode.l10n.t('Result')}: ${failure ? `${vscode.l10n.t('failed')}: ${failure}` : result?.stopReason ?? '—'}`,
				result?.usage ? `- Tokens: ${result.usage.inputTokens ?? 0} in, ${result.usage.outputTokens ?? 0} out` : '',
				'',
				'## Pedido',
				'',
				spec.prompt,
				'',
				'## Resposta',
				'',
				text.trim() || '—',
				''
			];
			fs.writeFileSync(file, lines.join('\n'), 'utf8');
			return file;
		} catch (error) {
			this.log.warn(`[Nova Agent] could not write the report of "${spec.title}": ${error}`);
			return undefined;
		}
	}

	private getConnection(): Promise<AgentConnection> {
		if (!this.connection) {
			const pending = this.runtime.start(this.handlers()).then(start => start.connection);
			this.connection = pending;
			pending.catch(() => {
				if (this.connection === pending) {
					this.connection = undefined;
				}
			});
		}
		return this.connection;
	}

	/** Approvals of unattended runs: reading always, editing in the "accept edits" mode, anything else asks the user (commands always do). */
	private handlers(): AcpRequestHandlers {
		return {
			requestPermission: async ({ sessionId, toolCall, options }) => {
				const task = this.sessionModes.get(sessionId);
				const allow = options.find(o => o.kind === 'allow_once');
				if (allow && toolCall.kind && (toolCall.kind === 'read' || toolCall.kind === 'search' || (task?.mode === 'acceptEdits' && EDIT_KINDS.has(toolCall.kind)))) {
					return { outcome: { outcome: 'selected', optionId: allow.optionId } };
				}
				const target = toolCall.locations?.[0]?.path;
				const optionId = await remotePermissions.ask(vscode.l10n.t('Nova Agent (scheduled task "{0}")', task?.title ?? ''), toolCall.title ?? toolCall.kind ?? '', target ? vscode.workspace.asRelativePath(target) : undefined, options);
				return optionId !== undefined ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } };
			},
			readTextFile: async () => { throw new Error('not used by the Nova Agent'); },
			writeTextFile: async () => { throw new Error('not used by the Nova Agent'); }
		};
	}

	// --- the "Scheduled Tasks" command ---------------------------------------------------------

	async manage(): Promise<void> {
		await this.ensureStarted();
		const now = new Date();
		const specs = this.specs();
		type Item = vscode.QuickPickItem & { action: 'new' | 'folder' | 'spec'; spec?: ScheduleSpec };
		const items: Item[] = specs.map(spec => {
			const next = spec.enabled && !spec.error ? nextRun(spec.schedule, now) : undefined;
			return {
				label: `${spec.enabled ? '$(clock)' : '$(circle-slash)'} ${spec.title}`,
				description: spec.error ? vscode.l10n.t('error: {0}', spec.error) : `${spec.schedule} · ${spec.mode}`,
				detail: next ? vscode.l10n.t('Next run: {0}', next.toLocaleString(vscode.env.language)) : spec.enabled ? undefined : vscode.l10n.t('Disabled'),
				action: 'spec',
				spec
			};
		});
		items.push({ label: `$(add) ${vscode.l10n.t('New Scheduled Task…')}`, action: 'new' }, { label: `$(folder-opened) ${vscode.l10n.t('Open Tasks Folder')}`, action: 'folder' });
		const picked = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('Nova Agent: Scheduled Tasks'), placeHolder: vscode.l10n.t('Tasks run while Nova IDE is open; each run writes a report.') });
		if (!picked) {
			return;
		}
		if (picked.action === 'new') {
			await this.create();
		} else if (picked.action === 'folder') {
			fs.mkdirSync(this.folder, { recursive: true });
			await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(this.folder));
		} else if (picked.spec) {
			await this.manageOne(picked.spec);
		}
	}

	private async manageOne(spec: ScheduleSpec): Promise<void> {
		const runNow = vscode.l10n.t('Run Now');
		const edit = vscode.l10n.t('Edit');
		const toggle = spec.enabled ? vscode.l10n.t('Disable') : vscode.l10n.t('Enable');
		const reports = vscode.l10n.t('Open Last Report');
		const remove = vscode.l10n.t('Delete');
		const choice = await vscode.window.showQuickPick([runNow, edit, toggle, reports, remove], { title: spec.title });
		const file = path.join(this.folder, `${spec.id}.cron.md`);
		if (choice === runNow) {
			void this.run(spec);
			void vscode.window.setStatusBarMessage(vscode.l10n.t('Running "{0}"…', spec.title), 5000);
		} else if (choice === edit) {
			await vscode.window.showTextDocument(vscode.Uri.file(file));
		} else if (choice === toggle) {
			fs.writeFileSync(file, formatScheduleSpec({ ...spec, enabled: !spec.enabled }), 'utf8');
		} else if (choice === reports) {
			const folder = path.join(this.folder, 'reports');
			const last = fs.existsSync(folder) ? fs.readdirSync(folder).filter(name => name.startsWith(`${spec.id}-`)).sort().pop() : undefined;
			if (last) {
				await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, last)));
			} else {
				void vscode.window.showInformationMessage(vscode.l10n.t('"{0}" has not run yet.', spec.title));
			}
		} else if (choice === remove) {
			const confirm = vscode.l10n.t('Delete');
			if (await vscode.window.showWarningMessage(vscode.l10n.t('Delete the scheduled task "{0}"?', spec.title), { modal: true }, confirm) === confirm) {
				fs.unlinkSync(file);
			}
		}
	}

	private async create(): Promise<void> {
		const title = await vscode.window.showInputBox({ title: vscode.l10n.t('New Scheduled Task (1/4)'), prompt: vscode.l10n.t('Name of the task'), ignoreFocusOut: true });
		if (!title) {
			return;
		}
		const presets = [
			{ label: vscode.l10n.t('Every weekday at 9:00'), schedule: '0 9 * * 1-5' },
			{ label: vscode.l10n.t('Every day at 18:00'), schedule: '0 18 * * *' },
			{ label: vscode.l10n.t('Every Monday at 8:00'), schedule: '0 8 * * 1' },
			{ label: vscode.l10n.t('Every hour'), schedule: '0 * * * *' },
			{ label: vscode.l10n.t('Custom (cron expression)…'), schedule: '' }
		];
		const preset = await vscode.window.showQuickPick(presets.map(p => ({ ...p, description: p.schedule })), { title: vscode.l10n.t('New Scheduled Task (2/4)'), placeHolder: vscode.l10n.t('When should it run?') });
		if (!preset) {
			return;
		}
		const schedule = preset.schedule || await vscode.window.showInputBox({
			title: vscode.l10n.t('New Scheduled Task (2/4)'),
			prompt: vscode.l10n.t('Cron expression: minute hour day month weekday (local time), e.g. "30 7 * * 1-5"'),
			validateInput: value => parseScheduleSpec('x', `---\nschedule: ${value}\n---\nx`).error ?? null,
			ignoreFocusOut: true
		});
		if (!schedule) {
			return;
		}
		const prompt = await vscode.window.showInputBox({ title: vscode.l10n.t('New Scheduled Task (3/4)'), prompt: vscode.l10n.t('What should the Nova Agent do? (you can edit the full text in the file later)'), ignoreFocusOut: true });
		if (!prompt) {
			return;
		}
		const modes = [
			{ label: vscode.l10n.t('Plan (read only)'), mode: 'plan' },
			{ label: vscode.l10n.t('Agent (accept edits; commands still ask)'), mode: 'acceptEdits' },
			{ label: vscode.l10n.t('Agent (asks before editing)'), mode: 'default' }
		];
		const mode = await vscode.window.showQuickPick(modes, { title: vscode.l10n.t('New Scheduled Task (4/4)'), placeHolder: vscode.l10n.t('What may it do without asking?') });
		if (!mode) {
			return;
		}
		const id = slug(title);
		fs.mkdirSync(this.folder, { recursive: true });
		let file = path.join(this.folder, `${id}.cron.md`);
		for (let n = 2; fs.existsSync(file); n++) {
			file = path.join(this.folder, `${id}-${n}.cron.md`);
		}
		fs.writeFileSync(file, formatScheduleSpec({ title, schedule, prompt, workspace: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath, model: undefined, mode: mode.mode, enabled: true }), 'utf8');
		const next = nextRun(schedule, new Date());
		void vscode.window.showInformationMessage(vscode.l10n.t('Scheduled task "{0}" created. Next run: {1}.', title, next ? next.toLocaleString(vscode.env.language) : '—'));
	}
}

function slug(title: string): string {
	return title.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'tarefa';
}
