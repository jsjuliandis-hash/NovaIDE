/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-remote
 *  Who may use the remote panel. A device pairs once with a short single-use code shown on the
 *  desktop (valid 10 minutes, a handful of tries) and gets a long random device token, kept in a
 *  HttpOnly + SameSite=Strict cookie; only the token's SHA-256 is stored, in SecretStorage.
 *  Every request also passes a Host allowlist (anti DNS-rebinding) and, for anything that changes
 *  state or opens a WebSocket, an Origin that must match the Host (anti-CSRF).
 *-------------------------------------------------------------------------------------------*/

import * as crypto from 'node:crypto';
import type * as http from 'node:http';
import * as vscode from 'vscode';

const DEVICES_KEY = 'nova.remote.devices';
export const COOKIE_NAME = 'nova_remote';
const COOKIE_MAX_AGE_S = 30 * 24 * 60 * 60;
const CODE_TTL_MS = 10 * 60 * 1000;
const CODE_MAX_ATTEMPTS = 8;
/** No 0/O, 1/I/L: the code is read off a screen and typed on a phone. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export interface IDevice {
	readonly id: string;
	name: string;
	readonly hash: string;
	readonly createdAt: number;
	lastSeenAt: number;
}

export class DeviceAuth {
	private devices: IDevice[] = [];
	private loaded: Promise<void>;
	private code: { value: string; expiresAt: number; attempts: number } | undefined;
	private lastSeenDirty = false;

	constructor(private readonly secrets: vscode.SecretStorage) {
		this.loaded = this.load();
	}

	private async load(): Promise<void> {
		try {
			const raw = await this.secrets.get(DEVICES_KEY);
			this.devices = raw ? JSON.parse(raw) as IDevice[] : [];
		} catch {
			this.devices = [];
		}
	}

	private async save(): Promise<void> {
		await this.secrets.store(DEVICES_KEY, JSON.stringify(this.devices));
	}

	async list(): Promise<readonly IDevice[]> {
		await this.loaded;
		return this.devices;
	}

	async revoke(id: string): Promise<void> {
		await this.loaded;
		this.devices = this.devices.filter(d => d.id !== id);
		await this.save();
	}

	async revokeAll(): Promise<void> {
		await this.loaded;
		this.devices = [];
		await this.save();
	}

	/** A new single-use pairing code; any older code stops working. */
	newPairingCode(): { code: string; expiresAt: number } {
		const bytes = crypto.randomBytes(8);
		const value = [...bytes].map(b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
		this.code = { value, expiresAt: Date.now() + CODE_TTL_MS, attempts: 0 };
		return { code: value, expiresAt: this.code.expiresAt };
	}

	/** Trades a pairing code for a device token (the cookie value), or `undefined` when the code is wrong or gone. */
	async pair(code: string, name: string): Promise<{ cookieValue: string; device: IDevice } | undefined> {
		await this.loaded;
		const current = this.code;
		if (!current || Date.now() > current.expiresAt) {
			this.code = undefined;
			return undefined;
		}
		const typed = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
		if (!safeEqual(typed, current.value)) {
			if (++current.attempts >= CODE_MAX_ATTEMPTS) {
				this.code = undefined;
			}
			return undefined;
		}
		this.code = undefined;
		const id = crypto.randomBytes(6).toString('hex');
		const token = crypto.randomBytes(32).toString('base64url');
		const device: IDevice = { id, name: name.slice(0, 60) || 'Device', hash: sha256(token), createdAt: Date.now(), lastSeenAt: Date.now() };
		this.devices.push(device);
		await this.save();
		return { cookieValue: `${id}.${token}`, device };
	}

	/** The paired device behind the request's cookie, if any. */
	async authenticate(req: http.IncomingMessage): Promise<IDevice | undefined> {
		await this.loaded;
		const value = readCookie(req, COOKIE_NAME);
		const dot = value?.indexOf('.') ?? -1;
		if (!value || dot <= 0) {
			return undefined;
		}
		const id = value.slice(0, dot);
		const device = this.devices.find(d => d.id === id);
		if (!device || !safeEqual(sha256(value.slice(dot + 1)), device.hash)) {
			return undefined;
		}
		if (Date.now() - device.lastSeenAt > 60_000) {
			device.lastSeenAt = Date.now();
			this.lastSeenDirty = true;
		}
		return device;
	}

	/** Persists "last seen" now and then, not on every request. */
	async flushLastSeen(): Promise<void> {
		if (this.lastSeenDirty) {
			this.lastSeenDirty = false;
			await this.save();
		}
	}
}

export function sessionCookie(value: string, secure: boolean): string {
	return `${COOKIE_NAME}=${value}; Path=/; Max-Age=${COOKIE_MAX_AGE_S}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

export function clearedCookie(secure: boolean): string {
	return `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

/** Host name of the request, without the port. */
export function hostName(req: http.IncomingMessage): string {
	const host = (req.headers.host ?? '').toLowerCase();
	return host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
}

export function isLoopbackHost(host: string): boolean {
	return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/** Loopback, any Tailscale MagicDNS name (`*.ts.net`) and the hosts from `nova.remote.allowedHosts`. */
export function isAllowedHost(req: http.IncomingMessage, extraHosts: readonly string[]): boolean {
	const host = hostName(req);
	if (!host) {
		return false;
	}
	return isLoopbackHost(host) || host.endsWith('.ts.net') || extraHosts.some(h => h.toLowerCase() === host);
}

/** Same-origin check for state-changing requests and WebSocket upgrades. */
export function isSameOrigin(req: http.IncomingMessage): boolean {
	const origin = req.headers.origin;
	const host = req.headers.host;
	if (!origin || !host) {
		return false;
	}
	try {
		return new URL(origin).host.toLowerCase() === host.toLowerCase();
	} catch {
		return false;
	}
}

/** Whether the browser reached us over HTTPS (Tailscale Serve and Cloudflare terminate TLS in front of us). */
export function isSecureRequest(req: http.IncomingMessage): boolean {
	const forwarded = req.headers['x-forwarded-proto'];
	if (typeof forwarded === 'string') {
		return forwarded.split(',')[0].trim() === 'https';
	}
	return !isLoopbackHost(hostName(req));
}

function readCookie(req: http.IncomingMessage, name: string): string | undefined {
	for (const part of (req.headers.cookie ?? '').split(';')) {
		const eq = part.indexOf('=');
		if (eq > 0 && part.slice(0, eq).trim() === name) {
			return part.slice(eq + 1).trim();
		}
	}
	return undefined;
}

function sha256(value: string): string {
	return crypto.createHash('sha256').update(value).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && crypto.timingSafeEqual(x, y);
}
