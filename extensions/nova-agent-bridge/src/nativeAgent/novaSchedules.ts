/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Scheduled tasks of the Nova Agent (the native agent of the Chat). Specs are `.cron.md` files in
 *  the agent's folder. Nova checks them once a minute and runs each due task in a new Nova Agent
 *  tab of the Chat (`workbench.action.chat.nova.openTab`), with the same models, persona, memory,
 *  tools and approvals as any chat: the user sees the run and approves what asks. Each run writes a
 *  report and tells the user. Only one window runs a given task in a given minute, and a task tied
 *  to a folder runs only in the window that has that folder open.
 *-------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { cronMatches, formatScheduleSpec, minuteKey, nativeChatMode, nextRun, parseScheduleSpec, runsInThisWindow, ScheduleSpec } from './cronSchedule';

/** What `workbench.action.chat.nova.openTab` returns. */
interface OpenTabResult {
	readonly opened: boolean;
	readonly error?: string;
	readonly problems?: readonly string[];
	readonly response?: { readonly text: string; readonly canceled: boolean; readonly error?: string };
}

export class NovaSchedules implements vscode.Disposable {

	private timer: ReturnType<typeof setInterval> | undefined;
	private started = false;
	private readonly running = new Set<string>();

	constructor(private readonly dataDir: string, private readonly log: vscode.LogOutputChannel) { }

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
		return NovaSchedules.folder(this.dataDir);
	}

	dispose(): void {
		if (this.timer) {
			clearTimeout(this.timer);
			clearInterval(this.timer);
		}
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

	private openFolders(): string[] {
		return (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath);
	}

	private async tick(): Promise<void> {
		const now = new Date();
		const folders = this.openFolders();
		for (const spec of this.specs()) {
			if (spec.enabled && !spec.error && cronMatches(spec.schedule, now) && runsInThisWindow(spec.workspace, folders) && this.claim(spec, now)) {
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

	/** Runs one task in a new Nova Agent tab and writes its report. */
	async run(spec: ScheduleSpec): Promise<void> {
		if (this.running.has(spec.id)) {
			return;
		}
		this.running.add(spec.id);
		const startedAt = new Date();
		const mode = nativeChatMode(spec.mode);
		const workspace = spec.workspace || this.openFolders()[0];
		let text = '';
		let failure: string | undefined;
		let outcome = '—';
		this.log.info(`[Nova Agent] scheduled task "${spec.title}" started (${mode}, ${workspace ?? 'no folder'})`);
		try {
			if (!runsInThisWindow(spec.workspace, this.openFolders())) {
				throw new Error(vscode.l10n.t('Open the folder {0} in Nova IDE to run this task.', spec.workspace ?? '—'));
			}
			const result = await vscode.commands.executeCommand<OpenTabResult>('workbench.action.chat.nova.openTab', {
				mode,
				model: spec.model,
				prompt: `${vscode.l10n.t('Scheduled task "{0}":', spec.title)}\n\n${spec.prompt}`,
				waitForResponse: true
			});
			if (!result?.opened) {
				throw new Error(result?.error ?? vscode.l10n.t('The Chat could not open a tab.'));
			}
			for (const problem of result.problems ?? []) {
				this.log.warn(`[Nova Agent] scheduled task "${spec.title}": ${problem}`);
			}
			text = result.response?.text ?? '';
			if (result.response?.error) {
				failure = result.response.error;
			}
			outcome = result.response?.canceled ? vscode.l10n.t('cancelled') : vscode.l10n.t('finished');
		} catch (error) {
			failure = error instanceof Error ? error.message : String(error);
		} finally {
			this.running.delete(spec.id);
		}
		const report = this.writeReport(spec, mode, startedAt, workspace, text, outcome, failure);
		this.log.info(`[Nova Agent] scheduled task "${spec.title}" ${failure ? `failed: ${failure}` : outcome}`);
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

	private writeReport(spec: ScheduleSpec, mode: string, startedAt: Date, workspace: string | undefined, text: string, outcome: string, failure: string | undefined): string | undefined {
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
				`- ${vscode.l10n.t('Mode')}: ${mode}`,
				`- ${vscode.l10n.t('Result')}: ${failure ? `${vscode.l10n.t('failed')}: ${failure}` : outcome}`,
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
				description: spec.error ? vscode.l10n.t('error: {0}', spec.error) : `${spec.schedule} · ${nativeChatMode(spec.mode)}`,
				detail: next ? vscode.l10n.t('Next run: {0}', next.toLocaleString(vscode.env.language)) : spec.enabled ? undefined : vscode.l10n.t('Disabled'),
				action: 'spec',
				spec
			};
		});
		items.push({ label: `$(add) ${vscode.l10n.t('New Scheduled Task…')}`, action: 'new' }, { label: `$(folder-opened) ${vscode.l10n.t('Open Tasks Folder')}`, action: 'folder' });
		const picked = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('Nova Agent: Scheduled Tasks'), placeHolder: vscode.l10n.t('Tasks run in a new Nova Agent tab while Nova IDE is open; each run writes a report.') });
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
			{ label: vscode.l10n.t('Agent (edits files; terminal commands still ask)'), mode: 'acceptEdits' }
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
		fs.writeFileSync(file, formatScheduleSpec({ title, schedule, prompt, workspace: this.openFolders()[0], model: undefined, mode: mode.mode, enabled: true }), 'utf8');
		await this.ensureStarted();
		const next = nextRun(schedule, new Date());
		void vscode.window.showInformationMessage(vscode.l10n.t('Scheduled task "{0}" created. Next run: {1}.', title, next ? next.toLocaleString(vscode.env.language) : '—'));
	}
}

function slug(title: string): string {
	return title.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'tarefa';
}
