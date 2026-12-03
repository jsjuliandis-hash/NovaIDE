/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  Read Aloud and automatic speech for chat answers. The default voice is Edge TTS Neural (no key,
 *  no download, so it works the first time); Piper is the local offline voice, downloaded when picked;
 *  Azure, Google, ElevenLabs and Amazon Polly work with the user's own key.
 *-------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { raceCancellation } from '../../../../../base/common/async.js';
import { toAction } from '../../../../../base/common/actions.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { decodeBase64 } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { INovaTtsCredentials, INovaTtsService, NOVA_EDGE_VOICES, NOVA_GOOGLE_VOICES, NOVA_PIPER_VOICES, NOVA_TTS_DEFAULT_VOICES, NOVA_TTS_PROVIDERS, NovaTtsProviderId, decodeNovaTtsError, novaGoogleVoiceId } from '../../../../../platform/novaTts/common/novaTts.js';
import { IProgressService, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IChatSessionsService } from '../../common/chatSessionsService.js';
import { isUntitledChatSession } from '../../common/model/chatUri.js';
import { ITextToSpeechEvent, ITextToSpeechSession, TextToSpeechInProgress, TextToSpeechStatus } from '../../../speech/common/speechService.js';

/** True in a chat widget whose current tab reads new answers aloud automatically. */
export const NovaAutoSpeakOn = new RawContextKey<boolean>('nova.tts.autoSpeakOn', false, { type: 'boolean', description: localize('nova.tts.autoSpeakOnKey', "True when the current chat tab reads new answers aloud automatically.") });

/** Command that opens the voice setup box (provider, voice and key). */
export const CONFIGURE_NOVA_TTS_COMMAND_ID = 'nova.tts.configure';

export const enum NovaTtsSettingId {
	Provider = 'nova.tts.provider',
	AutoSpeak = 'nova.tts.autoSpeak',
	Speed = 'nova.tts.speed',
	Language = 'nova.tts.language',
	AzureRegion = 'nova.tts.azure.region',
	AmazonRegion = 'nova.tts.amazon.region',
}

export function novaTtsVoiceSettingId(provider: NovaTtsProviderId): string {
	return `nova.tts.${provider}.voice`;
}

const SECRET_API_KEY = (provider: NovaTtsProviderId) => `nova.tts.${provider}.apiKey`;
const SECRET_AMAZON_SECRET = 'nova.tts.amazon.secretKey';

const AUTO_SPEAK_STORAGE_KEY = 'nova.tts.autoSpeakSessions';
const MAX_AUTO_SPEAK_ENTRIES = 300;

/** Longest text sent in one request. Piper starts a process per request, so it wants fewer, larger pieces than a cloud API wants. */
const MAX_PIECE_CHARS: Record<NovaTtsProviderId, number> = { piper: 700, edge: 1500, azure: 2500, google: 2000, elevenlabs: 2500, amazon: 2500 };

/** How many pieces are synthesized ahead while the previous one plays, so the next one is ready when the current one ends. */
const PREFETCH_PIECES = 1;

/** A piece shorter than this that is still waiting in the queue is joined with the next one: a short sentence should not cost a request of its own. */
const COALESCE_BELOW_CHARS = 300;

export const INovaTextToSpeechService = createDecorator<INovaTextToSpeechService>('novaTextToSpeechService');

export interface INovaTextToSpeechSession extends ITextToSpeechSession {
	/** No more text will come: the session stops once the audio already queued has been played. */
	finish(): void;
}

export interface INovaTextToSpeechService {
	readonly _serviceBrand: undefined;

	readonly provider: NovaTtsProviderId;
	readonly providerLabel: string;

	createSession(token: CancellationToken): INovaTextToSpeechSession;

	/** Fires with the chat session (tab) whose automatic speech was switched on or off. */
	readonly onDidChangeAutoSpeak: Event<URI>;

	/** Whether new answers of this chat session (one chat tab) are read aloud automatically. */
	isAutoSpeakEnabled(sessionResource: URI): boolean;

	/** The user's choice for one chat session (one chat tab). It survives restarts. */
	setAutoSpeak(sessionResource: URI, enabled: boolean): void;

	/** Opens the setup box. Resolves to `true` when a provider was configured. */
	configure(): Promise<boolean>;
}

/** Symbols the voice must not read out: asterisks, backticks, slashes, backslashes, underscores, arrows and emojis (with their joiners, variation selectors and skin tones). */
const UNSPOKEN_SYMBOLS = /[*`/\\_←-⇿⟰-⟿⤀-⥿⬀-⯿]+|[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}‍️⃣]+/gu;

/** A hyphen with a space on each side, as in "x - y", is a minus sign: it is spoken as the word "menos" (Portuguese, like the default voice language). */
const SPACED_HYPHEN = /(?<=[ \t])-(?=[ \t])/g;

/** Any other hyphen is read only when the next character is a digit or another symbol ("-5", "->", "-("); a hyphen before a letter or a space, as in "guarda-chuva", is not read. A run of hyphens counts as one, so only its last one can be read. */
const UNSPOKEN_HYPHEN = /-(?!(?!-)[\p{N}\p{P}\p{S}])/gu;

/** Extensions that make a word a file name. A short fixed list, so ordinary text such as "fim.Depois" or "3.5" is never touched. */
const FILE_EXTENSIONS = 'ts|tsx|js|jsx|mjs|cjs|json|jsonc|md|py|css|scss|html|htm|yml|yaml|toml|ini|txt|log|xml|sql|sh|bat|ps1|cs|java|go|rs|c|cpp|h|hpp|php|rb|vue|lock|env|csv|zip|exe|dll|png|jpg|svg|pdf';

/** A file name or path (with its extension) and an optional `:line` or `:line:column` after it. */
const FILE_NAME = new RegExp(String.raw`(?<![\w.-])([A-Za-z]:(?=[/\\]))?[/\\]?((?:[\w.-]+[/\\])*[\w-]+(?:\.[\w-]+)*)\.(${FILE_EXTENSIONS})\b(?::(\d+)(?::\d+)?)?`, 'g');

/** Breaks `novaTextToSpeechService` into "nova Text To Speech Service" so the voice reads words instead of one long name. */
function splitCamelCase(name: string): string {
	return name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/[_-]+/g, ' ');
}

/**
 * Makes file names readable: words of the name apart, "ponto" before the extension, the folders of a path
 * as plain words, a drive letter as the letter and `:245` as "linha 245". The words are Portuguese, like the default voice language.
 */
function speakFileNames(text: string): string {
	return text.replace(FILE_NAME, (_match, drive: string | undefined, name: string, extension: string, line: string | undefined) => {
		const words = name.split(/[/\\]/).map(part => part.split('.').map(splitCamelCase).join(' ponto ')).join(' ');
		return `${drive ? `${drive[0]} ` : ''}${words} ponto ${extension}${line ? `, linha ${line}` : ''}`;
	});
}

/**
 * Cuts text into pieces of at most `max` characters, at sentence ends when possible, and drops
 * pieces that have nothing to read (no letter or digit). Links are replaced by the word "link", file names are spelled out (see {@link speakFileNames}) and asterisks, backticks, slashes, backslashes, underscores and emojis are never read (they become spaces), and neither are hyphens unless a digit or another symbol follows them.
 */
export function splitForSynthesis(text: string, max: number): string[] {
	const clean = speakFileNames(text.replace(/https?:\/\/\S+/g, 'link')).replace(UNSPOKEN_SYMBOLS, ' ').replace(SPACED_HYPHEN, 'menos').replace(UNSPOKEN_HYPHEN, ' ').replace(/[ \t]+/g, ' ');
	const sentences = clean.match(/[^.!?\n]+[.!?]*\n*|\n+/g) ?? [clean];
	const pieces: string[] = [];
	let current = '';
	const flush = () => {
		if (current.trim()) {
			pieces.push(current.trim());
		}
		current = '';
	};
	for (const sentence of sentences) {
		if (current.length + sentence.length > max) {
			flush();
		}
		if (sentence.length > max) {
			for (let i = 0; i < sentence.length; i += max) {
				current = sentence.slice(i, i + max);
				flush();
			}
			continue;
		}
		current += sentence;
	}
	flush();
	return pieces.filter(piece => /[\p{L}\p{N}]/u.test(piece));
}

//#region Player

/** What the session needs from the player: whole audio files are queued and played one after the other. */
export interface INovaAudioPlayer extends IDisposable {
	readonly isBusy: boolean;
	readonly onDidBecomeIdle: Event<void>;
	/** Queues one audio file. Resolves, once it is decoded and scheduled, with the milliseconds of silence that came before it (0 when it followed the previous audio without a gap). */
	enqueue(audioBase64: string): Promise<number>;
	stop(): void;
}

/** Plays whole audio files (WAV or MP3) one after the other, at the sample rate of each file. */
class NovaAudioPlayer extends Disposable implements INovaAudioPlayer {

	private readonly _onDidBecomeIdle = this._register(new Emitter<void>());
	readonly onDidBecomeIdle = this._onDidBecomeIdle.event;

	private _context: AudioContext | undefined;
	private _nextStart = 0;
	private _pending = 0;
	private _stopped = false;
	private readonly _sources = new Set<AudioBufferSourceNode>();

	get isBusy(): boolean {
		return this._pending > 0;
	}

	async enqueue(audioBase64: string): Promise<number> {
		this._context ??= new mainWindow.AudioContext();
		const context = this._context;
		if (context.state === 'suspended') {
			context.resume().catch(() => { /* best effort */ });
		}
		const bytes = decodeBase64(audioBase64).buffer;
		const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

		this._pending++;
		let decoded: AudioBuffer;
		try {
			decoded = await context.decodeAudioData(data);
		} catch (err) {
			this._pending--;
			throw err;
		}
		if (this._stopped) {
			this._pending--;
			return 0;
		}

		const source = context.createBufferSource();
		source.buffer = decoded;
		source.connect(context.destination);
		const silence = this._nextStart > 0 && this._nextStart < context.currentTime ? Math.round((context.currentTime - this._nextStart) * 1000) : 0;
		const start = Math.max(context.currentTime + 0.02, this._nextStart);
		source.start(start);
		this._nextStart = start + decoded.duration;
		this._sources.add(source);
		source.onended = () => {
			this._sources.delete(source);
			this._pending--;
			if (!this._stopped && !this.isBusy) {
				this._onDidBecomeIdle.fire();
			}
		};
		return silence;
	}

	stop(): void {
		this._stopped = true;
		for (const source of this._sources) {
			source.onended = null;
			try { source.stop(); } catch { /* not started yet */ }
		}
		this._sources.clear();
		this._pending = 0;
	}

	override dispose(): void {
		this.stop();
		this._context?.close().catch(() => { /* already closed */ });
		this._context = undefined;
		super.dispose();
	}
}

//#endregion

//#region Session

export class NovaTextToSpeechSession extends Disposable implements INovaTextToSpeechSession {

	private readonly _onDidChange = this._register(new Emitter<ITextToSpeechEvent>());
	readonly onDidChange = this._onDidChange.event;

	private readonly _player: INovaAudioPlayer;
	private _started = false;
	private _finished = false;
	private _ended = false;
	private _floor: Promise<(() => void) | undefined> | undefined;
	private _releaseFloor: (() => void) | undefined;

	/** Pieces that wait for their turn to be synthesized, in reading order. */
	private readonly _pieces: string[] = [];
	private _pumping = false;
	/** True until the first piece of the answer starts: nothing is joined into it, so the voice starts as soon as possible. */
	private _firstPending = true;

	constructor(
		private readonly _token: CancellationToken,
		private readonly _acquireFloor: (token: CancellationToken) => Promise<(() => void) | undefined>,
		private readonly _synthesizePiece: (text: string) => Promise<string>,
		private readonly _maxPieceChars: number,
		private readonly _prefetch: number,
		private readonly _onError: (error: unknown) => void,
		private readonly _trace: (message: string) => void = () => { },
		player: INovaAudioPlayer = new NovaAudioPlayer(),
	) {
		super();
		this._player = this._register(player);
		this._register(this._token.onCancellationRequested(() => this._end()));
		this._register(this._player.onDidBecomeIdle(() => this._endIfDone()));
	}

	/**
	 * Adds text to the queue and returns at once, so the chat can keep handing over the answer while the
	 * voice works. The pieces are synthesized ahead of the one that is playing and played in order.
	 */
	async synthesize(text: string): Promise<void> {
		if (this._ended) {
			return;
		}
		// Shown as "speaking" right away, so the tab offers Stop even while it waits for its turn.
		if (!this._started) {
			this._started = true;
			this._onDidChange.fire({ status: TextToSpeechStatus.Started });
		}
		this._enqueue(splitForSynthesis(text, this._maxPieceChars));
		void this._pump();
	}

	private _enqueue(pieces: string[]): void {
		for (const piece of pieces) {
			const last = this._pieces[this._pieces.length - 1];
			const canJoin = last !== undefined
				&& last.length < COALESCE_BELOW_CHARS
				&& last.length + 1 + piece.length <= this._maxPieceChars
				&& !(this._firstPending && this._pieces.length === 1);
			if (canJoin) {
				this._pieces[this._pieces.length - 1] = `${last} ${piece}`;
			} else {
				this._pieces.push(piece);
			}
		}
	}

	private _start(piece: string): Promise<{ readonly audio: string; readonly chars: number; readonly synthMs: number }> {
		const began = Date.now();
		const result = this._synthesizePiece(piece).then(audio => ({ audio, chars: piece.length, synthMs: Date.now() - began }));
		result.catch(() => { /* reported when it is awaited, in order */ });
		return result;
	}

	private async _pump(): Promise<void> {
		if (this._pumping) {
			return;
		}
		this._pumping = true;
		try {
			// Only one tab speaks at a time. The others wait for their turn instead of talking over it.
			this._floor ??= this._acquireFloor(this._token).then(release => {
				this._releaseFloor = release;
				if (this._ended) {
					release?.();
				}
				return release;
			});
			if (!await this._floor) {
				return;
			}

			const ahead: ReturnType<NovaTextToSpeechSession['_start']>[] = [];
			while (!this._ended) {
				while (ahead.length <= this._prefetch && this._pieces.length) {
					this._firstPending = false;
					ahead.push(this._start(this._pieces.shift()!));
				}
				const next = ahead.shift();
				if (!next) {
					break;
				}
				const { audio, chars, synthMs } = await next;
				if (this._ended) {
					return;
				}
				const gapMs = await this._player.enqueue(audio);
				this._trace(`piece of ${chars} characters: synthesized in ${synthMs} ms, ${gapMs} ms of silence before it, ${ahead.length} more in progress, ${this._pieces.length} waiting`);
			}
		} catch (err) {
			if (!this._ended) {
				this._onError(err);
				this._onDidChange.fire({ status: TextToSpeechStatus.Error, text: err instanceof Error ? err.message : String(err) });
				this._end();
			}
		} finally {
			this._pumping = false;
			this._endIfDone();
		}
	}

	finish(): void {
		this._finished = true;
		this._endIfDone();
	}

	private _endIfDone(): void {
		if (this._finished && !this._pumping && !this._pieces.length && !this._player.isBusy) {
			this._end();
		}
	}

	private _end(): void {
		if (this._ended) {
			return;
		}
		this._ended = true;
		this._pieces.length = 0;
		this._releaseFloor?.();
		this._player.stop();
		this._onDidChange.fire({ status: TextToSpeechStatus.Stopped });
	}

	override dispose(): void {
		this._end();
		super.dispose();
	}
}

//#endregion

//#region Service

interface IProviderPickItem extends IQuickPickItem {
	readonly id: NovaTtsProviderId;
}

export class NovaTextToSpeechService extends Disposable implements INovaTextToSpeechService {

	declare readonly _serviceBrand: undefined;

	/** Guards against two setup boxes opening at once. */
	private _setup: Promise<boolean> | undefined;

	private _sessions = 0;
	private readonly _inProgress: IContextKey<boolean>;

	/** Tail of the queue of tabs waiting to speak. */
	private _floorTail: Promise<void> = Promise.resolve();

	private readonly _onDidChangeAutoSpeak = this._register(new Emitter<URI>());
	readonly onDidChangeAutoSpeak = this._onDidChangeAutoSpeak.event;

	/** Per chat session choice, by session resource. Sessions without a choice follow `nova.tts.autoSpeak`. */
	private readonly _autoSpeak: Map<string, boolean>;

	constructor(
		@INovaTtsService private readonly _tts: INovaTtsService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ISecretStorageService private readonly _secretStorageService: ISecretStorageService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IProgressService private readonly _progressService: IProgressService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IStorageService private readonly _storageService: IStorageService,
		@IChatSessionsService private readonly _chatSessionsService: IChatSessionsService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._inProgress = TextToSpeechInProgress.bindTo(contextKeyService);
		this._autoSpeak = this._loadAutoSpeak();

		// A new tab starts as an untitled session and becomes the real session on the first message.
		// The tab is the same one, so its choice has to follow.
		this._register(this._chatSessionsService.onDidCommitSession(e => this._moveAutoSpeak(e.original, e.committed)));
	}

	private _moveAutoSpeak(from: URI, to: URI): void {
		const choice = this._autoSpeak.get(from.toString());
		if (choice === undefined) {
			return;
		}
		this._autoSpeak.delete(from.toString());
		this.setAutoSpeak(to, choice);
	}

	private _loadAutoSpeak(): Map<string, boolean> {
		try {
			const stored = JSON.parse(this._storageService.get(AUTO_SPEAK_STORAGE_KEY, StorageScope.PROFILE, '[]')) as [string, boolean][];
			return new Map(stored);
		} catch {
			return new Map();
		}
	}

	isAutoSpeakEnabled(sessionResource: URI): boolean {
		return this._autoSpeak.get(sessionResource.toString())
			?? this._choiceOfUntitledSession(sessionResource)
			?? !!this._configurationService.getValue<boolean>(NovaTtsSettingId.AutoSpeak);
	}

	/**
	 * A new tab is an untitled session until its first message, and the choice was made on the untitled
	 * session. The link "untitled → real" only lives while the session is open (and the commit event
	 * only exists for sessions of extensions), so the choice moves to the real session the first time
	 * it is looked up, which is while sending the first message.
	 */
	private _choiceOfUntitledSession(sessionResource: URI): boolean | undefined {
		for (const [key, choice] of this._autoSpeak) {
			const untitled = URI.parse(key);
			if (isUntitledChatSession(untitled) && isEqual(this._chatSessionsService.getMaterializedSessionResource(untitled), sessionResource)) {
				this._autoSpeak.delete(key);
				this._autoSpeak.set(sessionResource.toString(), choice);
				this._saveAutoSpeak();
				return choice;
			}
		}
		return undefined;
	}

	private _saveAutoSpeak(): void {
		this._storageService.store(AUTO_SPEAK_STORAGE_KEY, JSON.stringify([...this._autoSpeak]), StorageScope.PROFILE, StorageTarget.USER);
	}

	setAutoSpeak(sessionResource: URI, enabled: boolean): void {
		const key = sessionResource.toString();
		this._autoSpeak.delete(key); // re-inserted last, so the oldest choices are the ones dropped
		this._autoSpeak.set(key, enabled);
		while (this._autoSpeak.size > MAX_AUTO_SPEAK_ENTRIES) {
			this._autoSpeak.delete(this._autoSpeak.keys().next().value!);
		}
		this._saveAutoSpeak();
		this._onDidChangeAutoSpeak.fire(sessionResource);
	}

	/**
	 * Waits for this session's turn to speak. Resolves with the function that gives the turn up, or
	 * `undefined` when `token` was cancelled while waiting.
	 */
	private async _acquireFloor(token: CancellationToken): Promise<(() => void) | undefined> {
		let release!: () => void;
		const turn = new Promise<void>(resolve => release = resolve);
		const previous = this._floorTail;
		this._floorTail = previous.then(() => turn);
		await raceCancellation(previous, token);
		if (token.isCancellationRequested) {
			release();
			return undefined;
		}
		return release;
	}

	get provider(): NovaTtsProviderId {
		const value = this._configurationService.getValue<string>(NovaTtsSettingId.Provider);
		return (NOVA_TTS_PROVIDERS as readonly string[]).includes(value) ? value as NovaTtsProviderId : 'edge';
	}

	get providerLabel(): string {
		return providerLabel(this.provider);
	}

	private _voice(provider: NovaTtsProviderId): string {
		return this._configurationService.getValue<string>(novaTtsVoiceSettingId(provider)) || NOVA_TTS_DEFAULT_VOICES[provider];
	}

	createSession(token: CancellationToken): INovaTextToSpeechSession {
		const provider = this.provider;
		const disposables = new DisposableStore();
		this._sessions++;
		this._inProgress.set(true);
		const session = new NovaTextToSpeechSession(
			token,
			floorToken => this._acquireFloor(floorToken),
			text => this._synthesizePiece(provider, text),
			MAX_PIECE_CHARS[provider],
			provider === 'piper' ? 0 : PREFETCH_PIECES, // Piper runs a process per piece and answers fast: no need to work ahead
			error => this._reportError(error),
			message => this._logService.debug('[nova-tts]', message),
		);
		disposables.add(session.onDidChange(e => {
			if (e.status === TextToSpeechStatus.Stopped) {
				this._sessions = Math.max(0, this._sessions - 1);
				if (!this._sessions) {
					this._inProgress.reset();
				}
				// Dispose after the other listeners have seen `Stopped`; the player and its audio context go with the session.
				mainWindow.setTimeout(() => session.dispose(), 0);
				disposables.dispose();
			}
		}));
		return session;
	}

	private async _synthesizePiece(provider: NovaTtsProviderId, text: string): Promise<string> {
		try {
			return await this._synthesizeWith(provider, text);
		} catch (err) {
			// Edge TTS needs the internet and is not an official API: when it fails, use the local voice if it is already downloaded (nothing is downloaded by surprise).
			const { kind } = decodeNovaTtsError(err);
			if (provider === 'edge' && kind !== 'other' && await this._tts.isPiperReady(this._voice('piper'))) {
				this._logService.warn('[nova-tts] Edge TTS failed, using the local voice', decodeNovaTtsError(err).message);
				return this._synthesizeWith('piper', text);
			}
			throw err;
		}
	}

	private async _synthesizeWith(provider: NovaTtsProviderId, text: string): Promise<string> {
		const voice = this._voice(provider);
		if (provider === 'piper' && !await this._tts.isPiperReady(voice)) {
			await this._installPiper(voice);
		}
		const result = await this._tts.synthesize({
			provider,
			text,
			voice,
			speed: this._configurationService.getValue<number>(NovaTtsSettingId.Speed) || 1,
			language: this._configurationService.getValue<string>(NovaTtsSettingId.Language) || 'pt-BR',
			credentials: provider === 'piper' || provider === 'edge' ? undefined : await this._credentials(provider),
		});
		return result.audioBase64;
	}

	private async _credentials(provider: NovaTtsProviderId): Promise<INovaTtsCredentials> {
		return {
			apiKey: await this._secretStorageService.get(SECRET_API_KEY(provider)),
			secretKey: provider === 'amazon' ? await this._secretStorageService.get(SECRET_AMAZON_SECRET) : undefined,
			region: provider === 'azure' ? this._configurationService.getValue<string>(NovaTtsSettingId.AzureRegion)
				: provider === 'amazon' ? this._configurationService.getValue<string>(NovaTtsSettingId.AmazonRegion)
					: undefined,
		};
	}

	private _installPiper(voice: string): Promise<void> {
		return this._progressService.withProgress({
			location: ProgressLocation.Notification,
			title: localize('nova.tts.installing', "Downloading the local voice (Piper). This happens only once."),
		}, progress => {
			let last = 0;
			const listener = this._tts.onDidInstallProgress(e => {
				if (e.percent >= 0 && e.percent > last) {
					progress.report({ increment: e.percent - last });
					last = e.percent;
				}
			});
			return this._tts.installPiper(voice).finally(() => listener.dispose());
		});
	}

	private _reportError(error: unknown): void {
		const { kind, message } = decodeNovaTtsError(error);
		this._logService.warn('[nova-tts]', kind, message);
		const configure = toAction({ id: CONFIGURE_NOVA_TTS_COMMAND_ID, label: localize('nova.tts.configure', "Configure Voice"), run: () => this.configure() });
		switch (kind) {
			case 'auth':
				this._notificationService.notify({ severity: Severity.Error, message: localize('nova.tts.authError', "The voice provider rejected your key. Check the key and the region."), actions: { primary: [configure] } });
				break;
			case 'rateLimit':
				this._notificationService.notify({ severity: Severity.Warning, message: localize('nova.tts.rateLimit', "The voice provider's free limit was reached. Try again later or pick another voice."), actions: { primary: [configure] } });
				break;
			case 'network':
				this._notificationService.notify({ severity: Severity.Error, message: localize('nova.tts.networkError', "Could not reach the voice provider or download the local voice. Check your internet connection. ({0})", message), actions: { primary: [configure] } });
				break;
			case 'unsupported':
				this._notificationService.notify({ severity: Severity.Warning, message: localize('nova.tts.unsupported', "The local voice is not available on this system yet. Pick a cloud voice."), actions: { primary: [configure] } });
				break;
			default:
				this._notificationService.notify({ severity: Severity.Error, message: localize('nova.tts.error', "The voice could not read this text: {0}", message), actions: { primary: [configure] } });
		}
	}

	configure(): Promise<boolean> {
		this._setup ??= this._runSetup().finally(() => this._setup = undefined);
		return this._setup;
	}

	private async _runSetup(): Promise<boolean> {
		const current = this.provider;
		const currentLabel = localize('nova.tts.current', "current");
		const items: IProviderPickItem[] = [
			{ id: 'edge', label: localize('nova.tts.pickEdge', "Edge TTS Neural (no key)"), description: current === 'edge' ? currentLabel : localize('nova.tts.recommended', "recommended"), detail: localize('nova.tts.pickEdgeDetail', "Natural Microsoft Edge voices, free and without an account. Needs internet. It is not an official API, so it may stop working.") },
			{ id: 'piper', label: localize('nova.tts.pickPiper', "Piper (local, offline, free)"), description: current === 'piper' ? currentLabel : undefined, detail: localize('nova.tts.pickPiperDetail', "No key, no account, no limit. Downloads about 100 MB once. Windows only for now.") },
			{ id: 'azure', label: localize('nova.tts.pickAzure', "Microsoft Azure Speech"), description: current === 'azure' ? currentLabel : undefined, detail: localize('nova.tts.pickAzureDetail', "Your own key. Free plan: about 500,000 characters per month.") },
			{ id: 'google', label: localize('nova.tts.pickGoogle', "Google Cloud Text-to-Speech (Chirp 3 HD)"), description: current === 'google' ? currentLabel : undefined, detail: localize('nova.tts.pickGoogleDetail', "Your own API key from a Google Cloud project. Free plan: about 1 million characters per month.") },
			{ id: 'elevenlabs', label: localize('nova.tts.pickEleven', "ElevenLabs"), description: current === 'elevenlabs' ? currentLabel : undefined, detail: localize('nova.tts.pickElevenDetail', "Your own key. Very natural voices, but the free plan is small (about 10,000 characters per month).") },
			{ id: 'amazon', label: localize('nova.tts.pickAmazon', "Amazon Polly"), description: current === 'amazon' ? currentLabel : undefined, detail: localize('nova.tts.pickAmazonDetail', "Your own AWS access key and secret. Free plan for the first 12 months.") },
		];
		const picked = await this._quickInputService.pick(items, {
			title: localize('nova.tts.pickTitle', "Voice: Who Should Read Aloud?"),
			placeHolder: localize('nova.tts.pickPlaceholder', "Piper works on this computer. Cloud voices send the text to the provider."),
			ignoreFocusLost: false, // NOVA: a click outside closes the list
		});
		if (!picked) {
			return false;
		}

		const provider = picked.id;
		if (provider === 'piper') {
			return this._setupPiper();
		}
		if (provider === 'edge') {
			return this._setupEdge();
		}
		return this._setupCloud(provider);
	}

	private async _setupEdge(): Promise<boolean> {
		const language = this._configurationService.getValue<string>(NovaTtsSettingId.Language) || 'pt-BR';
		let voices: readonly { readonly name: string; readonly female: boolean }[] = NOVA_EDGE_VOICES;
		try {
			const listed = await this._tts.listEdgeVoices(language);
			if (listed.length) {
				voices = listed;
			}
		} catch (err) {
			this._logService.warn('[nova-tts] Could not list the Edge voices, using the built-in list', decodeNovaTtsError(err).message);
		}
		const currentVoice = this._voice('edge');
		const female = localize('nova.tts.voiceFemale', "female");
		const male = localize('nova.tts.voiceMale', "male");
		const voice = await this._quickInputService.pick(voices.map(v => ({ id: v.name, label: v.name.replace(/^[a-z]{2}-[A-Z]{2}-/, '').replace(/Neural$/, ''), description: v.name === currentVoice ? localize('nova.tts.current', "current") : undefined, detail: v.female ? female : male })), {
			title: localize('nova.tts.edgeVoiceTitle', "Edge TTS Neural Voice"),
			ignoreFocusLost: false, // NOVA: a click outside closes the list
		});
		if (!voice) {
			return false;
		}
		await this._configurationService.updateValue(novaTtsVoiceSettingId('edge'), voice.id, ConfigurationTarget.USER);
		await this._configurationService.updateValue(NovaTtsSettingId.Provider, 'edge', ConfigurationTarget.USER);
		this._notificationService.info(localize('nova.tts.savedEdge', "The voice is now {0}.", providerLabel('edge')));
		return true;
	}

	private async _setupPiper(): Promise<boolean> {
		const currentVoice = this._voice('piper');
		const voice = await this._quickInputService.pick(NOVA_PIPER_VOICES.map(id => ({ id, label: id.replace('pt_BR-', '').replace('-medium', ''), description: id === currentVoice ? localize('nova.tts.current', "current") : undefined })), {
			title: localize('nova.tts.voiceTitle', "Piper Voice"),
			ignoreFocusLost: false, // NOVA: a click outside closes the list
		});
		if (!voice) {
			return false;
		}
		try {
			if (!await this._tts.isPiperReady(voice.id)) {
				await this._installPiper(voice.id);
			}
		} catch (err) {
			this._reportError(err);
			return false;
		}
		await this._configurationService.updateValue(novaTtsVoiceSettingId('piper'), voice.id, ConfigurationTarget.USER);
		await this._configurationService.updateValue(NovaTtsSettingId.Provider, 'piper', ConfigurationTarget.USER);
		this._notificationService.info(localize('nova.tts.savedPiper', "The voice is now Piper (local)."));
		return true;
	}

	private async _setupCloud(provider: NovaTtsProviderId): Promise<boolean> {
		const label = providerLabel(provider);
		const existing = await this._credentials(provider);
		let errorMessage: string | undefined;

		for (; ;) {
			const apiKey = await this._ask({
				title: provider === 'amazon' ? localize('nova.tts.awsAccessTitle', "{0}: AWS Access Key ID", label) : localize('nova.tts.keyTitle', "{0}: API Key", label),
				prompt: errorMessage ?? localize('nova.tts.keyPrompt', "Paste the key. It is stored in the system's secret storage, never in settings."),
				password: true,
				existing: existing.apiKey,
			});
			if (apiKey === undefined) {
				return false;
			}

			let secretKey = existing.secretKey;
			if (provider === 'amazon') {
				const entered = await this._ask({ title: localize('nova.tts.awsSecretTitle', "{0}: AWS Secret Access Key", label), prompt: localize('nova.tts.keyPrompt', "Paste the key. It is stored in the system's secret storage, never in settings."), password: true, existing: existing.secretKey });
				if (entered === undefined) {
					return false;
				}
				secretKey = entered;
			}

			let region = existing.region;
			if (provider === 'azure' || provider === 'amazon') {
				const entered = await this._ask({
					title: localize('nova.tts.regionTitle', "{0}: Region", label),
					prompt: provider === 'azure' ? localize('nova.tts.azureRegionPrompt', "Region of your Speech resource, for example brazilsouth.") : localize('nova.tts.awsRegionPrompt', "AWS region, for example us-east-1."),
					existing: region || (provider === 'azure' ? 'brazilsouth' : 'us-east-1'),
					password: false,
					allowEmpty: true,
				});
				if (entered === undefined) {
					return false;
				}
				region = entered;
			}

			try {
				await this._tts.verifyCredentials(provider, { apiKey, secretKey, region });
			} catch (err) {
				const { kind } = decodeNovaTtsError(err);
				errorMessage = kind === 'auth'
					? localize('nova.tts.keyInvalid', "That key or region was rejected by the provider. Check it and paste it again.")
					: localize('nova.tts.keyNetwork', "Could not check the key with the provider. Check your internet connection and try again.");
				continue;
			}

			await this._secretStorageService.set(SECRET_API_KEY(provider), apiKey);
			if (provider === 'amazon' && secretKey) {
				await this._secretStorageService.set(SECRET_AMAZON_SECRET, secretKey);
			}
			if (provider === 'azure' && region) {
				await this._configurationService.updateValue(NovaTtsSettingId.AzureRegion, region, ConfigurationTarget.USER);
			}
			if (provider === 'amazon' && region) {
				await this._configurationService.updateValue(NovaTtsSettingId.AmazonRegion, region, ConfigurationTarget.USER);
			}
			if (provider === 'google') {
				const currentVoice = this._voice('google');
				const female = localize('nova.tts.voiceFemale', "female");
				const male = localize('nova.tts.voiceMale', "male");
				const voice = await this._quickInputService.pick(NOVA_GOOGLE_VOICES.map(v => ({ id: novaGoogleVoiceId(v.name), label: v.name, description: novaGoogleVoiceId(v.name) === currentVoice ? localize('nova.tts.current', "current") : undefined, detail: v.female ? female : male })), {
					title: localize('nova.tts.googleVoiceTitle', "Google Voice (Chirp 3 HD)"),
					ignoreFocusLost: false, // NOVA: a click outside closes the list
				});
				if (voice) {
					await this._configurationService.updateValue(novaTtsVoiceSettingId('google'), voice.id, ConfigurationTarget.USER);
				}
			}
			await this._configurationService.updateValue(NovaTtsSettingId.Provider, provider, ConfigurationTarget.USER);
			this._notificationService.info(localize('nova.tts.saved', "The voice is now {0}.", label));
			return true;
		}
	}

	/** Input box that keeps the saved value when left empty (secrets) or offers it as the default (plain text). */
	private async _ask(options: { title: string; prompt: string; password: boolean; existing: string | undefined; allowEmpty?: boolean }): Promise<string | undefined> {
		const entered = await this._quickInputService.input({
			title: options.title,
			prompt: options.prompt,
			value: options.password ? undefined : options.existing,
			placeHolder: options.password && options.existing ? localize('nova.tts.keyKeep', "Leave empty to keep the saved value") : undefined,
			password: options.password,
			ignoreFocusLost: true,
			validateInput: async value => (!value.trim() && !options.existing && !options.allowEmpty) ? localize('nova.tts.required', "This value is required.") : undefined,
		});
		if (entered === undefined) {
			return undefined;
		}
		return entered.trim() || options.existing || '';
	}
}

function providerLabel(provider: NovaTtsProviderId): string {
	switch (provider) {
		case 'piper': return localize('nova.tts.labelPiper', "Piper (local)");
		case 'edge': return localize('nova.tts.labelEdge', "Edge TTS Neural");
		case 'azure': return localize('nova.tts.labelAzure', "Azure Speech");
		case 'google': return localize('nova.tts.labelGoogle', "Google Cloud");
		case 'elevenlabs': return localize('nova.tts.labelEleven', "ElevenLabs");
		case 'amazon': return localize('nova.tts.labelAmazon', "Amazon Polly");
	}
}

registerSingleton(INovaTextToSpeechService, NovaTextToSpeechService, InstantiationType.Delayed);

//#endregion
