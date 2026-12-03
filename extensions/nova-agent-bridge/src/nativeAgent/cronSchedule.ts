/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-agent-bridge
 *  Scheduled tasks of the Nova Agent: the `.cron.md` spec files (YAML-like front matter, the prompt
 *  as the body) and a five-field cron matcher. No
 *  vscode import, so the unit tests can run it under plain Node.
 *-------------------------------------------------------------------------------------------*/

/** One scheduled task, read from `<name>.cron.md`. */
export interface ScheduleSpec {
	/** File name without `.cron.md`. */
	readonly id: string;
	readonly title: string;
	/** Five-field cron expression (minute hour day-of-month month day-of-week), local time. */
	readonly schedule: string;
	readonly prompt: string;
	/** Folder the agent works in. */
	readonly workspace: string | undefined;
	/** Model picker value; the default model when unset. */
	readonly model: string | undefined;
	/** Nova Agent mode (`plan`, `default`, `acceptEdits`); `plan` when unset, since nobody may be watching. */
	readonly mode: string;
	readonly enabled: boolean;
	/** Why the file could not be used, when it could not. */
	readonly error?: string;
}

/** Parses a spec file. Front matter is `key: value` lines between `---` lines; values may be quoted. */
export function parseScheduleSpec(id: string, raw: string): ScheduleSpec {
	const text = raw.replace(/^﻿/, '').replace(/\r\n/g, '\n');
	const match = /^---\n(?<front>[\s\S]*?)\n---\n?(?<body>[\s\S]*)$/.exec(text);
	const fields: Record<string, string> = {};
	for (const line of (match?.groups?.front ?? '').split('\n')) {
		const field = /^(?<key>[A-Za-z_][\w-]*)\s*:\s*(?<value>.*)$/.exec(line.trim());
		if (field?.groups) {
			fields[field.groups.key.toLowerCase()] = unquote(field.groups.value.trim());
		}
	}
	const prompt = (match ? match.groups!.body : text).trim();
	const schedule = fields.schedule ?? '';
	let error: string | undefined;
	if (!match) {
		error = 'missing front matter (--- … ---)';
	} else if (!prompt) {
		error = 'the prompt (the text after the front matter) is empty';
	} else {
		error = cronError(schedule);
	}
	return {
		id,
		title: fields.title || id,
		schedule,
		prompt,
		workspace: fields.workspace || fields.workspaceroot || undefined,
		model: fields.model || undefined,
		mode: ['plan', 'default', 'acceptEdits'].includes(fields.mode) ? fields.mode : 'plan',
		enabled: !/^(false|no|0|off)$/i.test(fields.enabled ?? 'true'),
		...error ? { error } : {}
	};
}

/** The text of a spec file. */
export function formatScheduleSpec(spec: Omit<ScheduleSpec, 'id' | 'error'>): string {
	const lines = ['---', `title: ${quote(spec.title)}`, `schedule: ${quote(spec.schedule)}`];
	if (spec.workspace) {
		lines.push(`workspace: ${quote(spec.workspace)}`);
	}
	if (spec.model) {
		lines.push(`model: ${quote(spec.model)}`);
	}
	lines.push(`mode: ${spec.mode}`, `enabled: ${spec.enabled}`, '---', '', spec.prompt.trim(), '');
	return lines.join('\n');
}

function unquote(value: string): string {
	return /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value;
}

function quote(value: string): string {
	return `"${value.replace(/"/g, '\'')}"`;
}

const FIELDS: readonly { readonly min: number; readonly max: number; readonly names?: readonly string[] }[] = [
	{ min: 0, max: 59 },
	{ min: 0, max: 23 },
	{ min: 1, max: 31 },
	{ min: 1, max: 12, names: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] },
	{ min: 0, max: 7, names: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] }
];

const ALIASES: Readonly<Record<string, string>> = {
	'@hourly': '0 * * * *',
	'@daily': '0 0 * * *',
	'@weekly': '0 0 * * 0',
	'@monthly': '0 0 1 * *',
	'@yearly': '0 0 1 1 *'
};

/** The allowed values of each of the five fields, or an error message. */
export function parseCron(expression: string): Set<number>[] | string {
	const fields = (ALIASES[expression.trim().toLowerCase()] ?? expression).trim().split(/\s+/);
	if (fields.length !== 5) {
		return 'the schedule needs five fields: minute hour day month weekday (e.g. "0 9 * * 1-5")';
	}
	const sets: Set<number>[] = [];
	for (let index = 0; index < 5; index++) {
		const { min, max, names } = FIELDS[index];
		const values = new Set<number>();
		for (const part of fields[index].toLowerCase().split(',')) {
			const step = /^(?<range>[^/]+)(?:\/(?<step>\d+))?$/.exec(part);
			if (!step?.groups) {
				return `invalid schedule field "${fields[index]}"`;
			}
			const increment = step.groups.step ? Number(step.groups.step) : 1;
			let from: number;
			let to: number;
			if (step.groups.range === '*') {
				from = min;
				to = max;
			} else {
				const bounds = step.groups.range.split('-');
				const parse = (value: string) => names?.includes(value) ? names.indexOf(value) + min : Number(value);
				from = parse(bounds[0]);
				to = bounds.length > 1 ? parse(bounds[1]) : step.groups.step ? max : from;
			}
			if (!Number.isInteger(from) || !Number.isInteger(to) || from < min || to > max || from > to || increment < 1) {
				return `invalid schedule field "${fields[index]}"`;
			}
			for (let value = from; value <= to; value += increment) {
				values.add(index === 4 && value === 7 ? 0 : value);
			}
		}
		sets.push(values);
	}
	return sets;
}

export function cronError(expression: string): string | undefined {
	const parsed = parseCron(expression);
	return typeof parsed === 'string' ? parsed : undefined;
}

/** Whether the schedule fires in the minute of `date` (local time). Day of month and weekday follow cron: either matches when both are restricted. */
export function cronMatches(expression: string, date: Date): boolean {
	const sets = parseCron(expression);
	if (typeof sets === 'string') {
		return false;
	}
	const [minutes, hours, days, months, weekdays] = sets;
	if (!minutes.has(date.getMinutes()) || !hours.has(date.getHours()) || !months.has(date.getMonth() + 1)) {
		return false;
	}
	const dayRestricted = days.size < 31;
	const weekdayRestricted = weekdays.size < 7;
	const dayMatch = days.has(date.getDate());
	const weekdayMatch = weekdays.has(date.getDay());
	return dayRestricted && weekdayRestricted ? dayMatch || weekdayMatch : dayMatch && weekdayMatch;
}

/** The next minute (after `from`) in which the schedule fires, looking at most a year ahead. */
export function nextRun(expression: string, from: Date): Date | undefined {
	if (cronError(expression)) {
		return undefined;
	}
	const date = new Date(from.getTime());
	date.setSeconds(0, 0);
	for (let i = 0; i < 366 * 24 * 60; i++) {
		date.setMinutes(date.getMinutes() + 1);
		if (cronMatches(expression, date)) {
			return date;
		}
	}
	return undefined;
}

/** Minute key of a date (local time), used to run each task at most once per minute across windows. */
export function minuteKey(date: Date): string {
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/** Chat mode of the native agent for a spec mode: `plan` only reads; the others work as the Agent mode (terminal commands still ask). */
export function nativeChatMode(mode: string): string {
	return mode === 'plan' ? 'Plan' : 'Agent';
}

/** Whether this window should run a task tied to `workspace` (unset: any window with a folder open). */
export function runsInThisWindow(workspace: string | undefined, openFolders: readonly string[]): boolean {
	if (!workspace) {
		return openFolders.length > 0;
	}
	const wanted = normalizeFolder(workspace);
	return openFolders.some(folder => normalizeFolder(folder) === wanted);
}

function normalizeFolder(folder: string): string {
	return folder.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
