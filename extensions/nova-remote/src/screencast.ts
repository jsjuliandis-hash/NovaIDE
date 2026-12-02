/*---------------------------------------------------------------------------------------------
 *  Nova IDE — nova-remote
 *  Streams one Integrated Browser page to one device: CDP screencast frames (JPEG) out, taps,
 *  scrolls, text and keys in. When the page is not painting (its editor tab is hidden on the
 *  desktop, for example), it falls back to a screenshot a second.
 *-------------------------------------------------------------------------------------------*/

import type { ICdpSession, INovaBrowser } from './apis';

export interface IFrame {
	readonly data: string;
	/** CSS pixels of the page viewport the frame shows. */
	readonly width: number;
	readonly height: number;
}

export type BrowserInput =
	| { kind: 'tap'; x: number; y: number }
	| { kind: 'scroll'; x: number; y: number; dx: number; dy: number }
	| { kind: 'text'; text: string }
	| { kind: 'key'; key: string };

const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
	Enter: { code: 'Enter', keyCode: 13, text: '\r' },
	Backspace: { code: 'Backspace', keyCode: 8 },
	Tab: { code: 'Tab', keyCode: 9 },
	Escape: { code: 'Escape', keyCode: 27 },
	Delete: { code: 'Delete', keyCode: 46 },
	ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
	ArrowUp: { code: 'ArrowUp', keyCode: 38 },
	ArrowRight: { code: 'ArrowRight', keyCode: 39 },
	ArrowDown: { code: 'ArrowDown', keyCode: 40 },
	PageUp: { code: 'PageUp', keyCode: 33 },
	PageDown: { code: 'PageDown', keyCode: 34 },
	Home: { code: 'Home', keyCode: 36 },
	End: { code: 'End', keyCode: 35 },
};

export class Screencast {
	private session: ICdpSession | undefined;
	private width = 0;
	private height = 0;
	private lastFrameAt = 0;
	private fallbackTimer: ReturnType<typeof setInterval> | undefined;
	private stopped = false;

	constructor(
		private readonly browser: INovaBrowser,
		readonly pageId: string,
		private readonly maxWidth: number,
		private readonly maxHeight: number,
		private readonly onFrame: (frame: IFrame) => void,
		private readonly canSend: () => boolean,
	) { }

	async start(): Promise<void> {
		const session = await this.browser.pageCDPSession(this.pageId);
		if (this.stopped) {
			await session.detach().catch(() => undefined);
			return;
		}
		this.session = session;
		session.on('Page.screencastFrame', (params: { data: string; sessionId: number; metadata: { deviceWidth: number; deviceHeight: number } }) => {
			void session.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => undefined);
			this.width = params.metadata.deviceWidth;
			this.height = params.metadata.deviceHeight;
			this.lastFrameAt = Date.now();
			if (this.canSend()) {
				this.onFrame({ data: params.data, width: this.width, height: this.height });
			}
		});
		await session.send('Page.enable');
		await session.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: this.maxWidth, maxHeight: this.maxHeight, everyNthFrame: 1 });
		this.fallbackTimer = setInterval(() => void this.fallback(), 1000);
		void this.fallback(true);
	}

	async stop(): Promise<void> {
		this.stopped = true;
		if (this.fallbackTimer) {
			clearInterval(this.fallbackTimer);
		}
		const session = this.session;
		this.session = undefined;
		if (session) {
			await session.send('Page.stopScreencast').catch(() => undefined);
			await session.detach().catch(() => undefined);
		}
	}

	/** One frame by screenshot when the screencast has been quiet (hidden page, or a page that is not changing). */
	private async fallback(force = false): Promise<void> {
		const session = this.session;
		if (!session || (!force && Date.now() - this.lastFrameAt < 2500) || !this.canSend()) {
			return;
		}
		try {
			const metrics = await session.send('Page.getLayoutMetrics') as { cssVisualViewport?: { clientWidth: number; clientHeight: number } };
			const viewport = metrics.cssVisualViewport;
			if (viewport) {
				this.width = viewport.clientWidth;
				this.height = viewport.clientHeight;
			}
			const scale = this.width ? Math.min(1, this.maxWidth / this.width, this.maxHeight / Math.max(1, this.height)) : 1;
			const shot = await session.send('Page.captureScreenshot', { format: 'jpeg', quality: 55, clip: viewport ? { x: 0, y: 0, width: viewport.clientWidth, height: viewport.clientHeight, scale } : undefined, captureBeyondViewport: false }) as { data: string };
			if (session === this.session && Date.now() - this.lastFrameAt >= 1000) {
				this.lastFrameAt = Date.now() - 1500; // keep polling while the screencast stays quiet
				this.onFrame({ data: shot.data, width: this.width, height: this.height });
			}
		} catch {
			// the page is navigating or gone; the next tick tries again
		}
	}

	/** `x`/`y` are fractions (0..1) of the frame the device shows. */
	async input(event: BrowserInput): Promise<void> {
		const session = this.session;
		if (!session) {
			return;
		}
		switch (event.kind) {
			case 'tap': {
				const x = clamp(event.x) * this.width;
				const y = clamp(event.y) * this.height;
				await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
				await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
				await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
				break;
			}
			case 'scroll':
				await session.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: clamp(event.x) * this.width, y: clamp(event.y) * this.height, deltaX: event.dx, deltaY: event.dy });
				break;
			case 'text':
				if (event.text) {
					await session.send('Input.insertText', { text: event.text.slice(0, 5000) });
				}
				break;
			case 'key': {
				const key = KEYS[event.key];
				if (key) {
					await session.send('Input.dispatchKeyEvent', { type: key.text ? 'keyDown' : 'rawKeyDown', key: event.key, code: key.code, windowsVirtualKeyCode: key.keyCode, text: key.text });
					await session.send('Input.dispatchKeyEvent', { type: 'keyUp', key: event.key, code: key.code, windowsVirtualKeyCode: key.keyCode });
				}
				break;
			}
		}
		this.lastFrameAt = 0; // show the result even if the screencast stays quiet
	}
}

function clamp(value: number): number {
	return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}
