/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  Edge TTS Neural: the neural voices of the Microsoft Edge "Read Aloud" service. No key and no
 *  account. It is not an official API, so the protocol can change; the values below follow the
 *  open source `edge-tts` project (rany2/edge-tts). Runs in the Node side and always returns a
 *  whole MP3 file, like the other cloud providers.
 *-------------------------------------------------------------------------------------------*/

import { randomBytes, randomUUID } from 'crypto';
import { encodeNovaTtsError, INovaTtsAudio, INovaTtsRequest } from '../common/novaTts.js';
import { escapeXml, percentRate } from './novaCloudTts.js';

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const BASE_URL = 'speech.platform.bing.com/consumer/speech/synthesize/readaloud';
const CHROMIUM_FULL_VERSION = '143.0.3650.75';
const CHROMIUM_MAJOR_VERSION = CHROMIUM_FULL_VERSION.split('.')[0];
/** Version 2 of the token (since 2026-11-29 the service refuses version 1 for synthesis). */
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;
const USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`;

export const EDGE_WSS_URL = `wss://${BASE_URL}/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}`;
const EDGE_VOICE_LIST_URL = `https://${BASE_URL}/voices/list?trustedclienttoken=${TRUSTED_CLIENT_TOKEN}`;

const REQUEST_TIMEOUT_MS = 30_000;
const WINDOWS_EPOCH_SECONDS = 11_644_473_600;

/** Voice names look like `pt-BR-FranciscaNeural`; anything else must not reach the SSML. */
const VOICE_PATTERN = /^[A-Za-z0-9-]{3,80}$/;

/** The token depends on the clock. The server date of a rejected request corrects a wrong system clock. */
let clockSkewSeconds = 0;

//#region Sec-MS-GEC version 2
// Port of `generate_sec_ms_gec_v2` from edge-tts 7.4 (src/edge_tts/drm.py, LGPL-3.0). The SHA-256
// hashes a secret 57-byte prefix plus the token data; the prefix only exists folded into the
// constants below (state after 14 rounds of the first block and partial message schedule).

const SHA256_K = [
	0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
	0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
	0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
	0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
	0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
	0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
	0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
	0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
];
const SHA256_INITIAL = [0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19];
const SHA256_STATE = [0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A, 0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2];
const SHA256_SCHEDULE = [
	0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA, 0xA622EE8C, 0xD1DD9491, 0xC0DD25A0,
	0xF9E70AB6, 0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33, 0xD258B060, 0x72766564,
];
const SHA256_ADJUSTMENT = 0xC9DC06A7;
const SHA256_BLOCK_K = SHA256_K.map((k, index) => index === 14 ? SHA256_ADJUSTMENT : k);
const SHA256_SIGMA0_ADJUSTMENT = 0x059C0B80;
const SHA256_SIGMA1_ADJUSTMENT = 0x000B92C0;

const CS64_COEFFICIENTS: readonly (readonly [number, number])[] = [
	[0xE82E91B1, 0xB32700D0], [0x44DE24C6, 0x88DFF51D], [0x3BEB65BC, 0x29514038], [0xC89C5933, 0xB328CBDF],
	[0x8D1EC211, 0xD405B4D5], [0x314EF5D5, 0x26E55F3C], [0xE92491B1, 0x607801C6], [0xF0A5B9D5, 0x82B2C1FB],
	[0x06064CF3, 0xFA51A3DA], [0xDA79FA60, 0x207CC464], [0xBED20560, 0x3C3C74F3], [0x89F9C9F8, 0xD2D14B61],
	[0x35FA38C6, 0xBB04A2C1], [0xCB49E3C6, 0xC5626167],
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJUSTMENT0 = 0xF2F90B1A;
const CS64_ADJUSTMENT1 = 0x0B1A0000;

function rotr(value: number, bits: number): number {
	return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

function rol16(value: number): number {
	return ((value << 16) | (value >>> 16)) >>> 0;
}

function mul(a: number, b: number): number {
	return Math.imul(a, b) >>> 0;
}

function smallSigma0(value: number): number {
	return (rotr(value, 7) ^ rotr(value, 18) ^ (value >>> 3)) >>> 0;
}

function smallSigma1(value: number): number {
	return (rotr(value, 17) ^ rotr(value, 19) ^ (value >>> 10)) >>> 0;
}

function expandSchedule(words: number[], firstWord: number): void {
	for (let index = firstWord; index < 64; index++) {
		words.push((smallSigma1(words[index - 2]) + words[index - 7] + smallSigma0(words[index - 15]) + words[index - 16]) >>> 0);
	}
}

/** SHA-256 compression rounds, optionally resuming inside the first block (round 14). Returns the working registers. */
function sha256Rounds(state: readonly number[], words: readonly number[], firstRound: number): number[] {
	const k = firstRound === 14 ? SHA256_BLOCK_K : SHA256_K;
	let [a, b, c, d, e, f, g, h] = state;
	for (let index = firstRound; index < 64; index++) {
		const t1 = (h + ((rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0) + ((g ^ (e & (f ^ g))) >>> 0) + k[index] + words[index]) >>> 0;
		const t2 = (((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0) + (((a & b) | (c & (a | b))) >>> 0)) >>> 0;
		h = g; g = f; f = e; e = (d + t1) >>> 0;
		d = c; c = b; b = a; a = (t1 + t2) >>> 0;
	}
	return [a, b, c, d, e, f, g, h];
}

/** State after the first block, which holds the secret prefix and the first 7 bytes of the data. */
function sha256Init(head: Buffer): number[] {
	const words: number[] = new Array(14).fill(0);
	words.push((head[0] << 16) | (head[1] << 8) | head[2]);
	words.push(head.readUInt32BE(3));
	for (let index = 16; index < 30; index++) {
		let value = SHA256_SCHEDULE[index - 16];
		if (index - 2 >= 14) {
			value += index === 16 ? (smallSigma1(words[index - 2]) ^ SHA256_SIGMA1_ADJUSTMENT) >>> 0 : smallSigma1(words[index - 2]);
		}
		if (index - 7 >= 14) {
			value += words[index - 7];
		}
		if (index - 15 >= 14) {
			value += index === 29 ? (smallSigma0(words[index - 15]) ^ SHA256_SIGMA0_ADJUSTMENT) >>> 0 : smallSigma0(words[index - 15]);
		}
		words.push(value >>> 0);
	}
	words.push((smallSigma1(words[28]) + words[23] + smallSigma0(words[15]) + words[14] + SHA256_ADJUSTMENT - SHA256_K[14]) >>> 0);
	expandSchedule(words, 31);
	const working = sha256Rounds(SHA256_STATE, words, 14);
	return SHA256_INITIAL.map((value, index) => (value + working[index]) >>> 0);
}

function sha256Digest(data: Buffer): Buffer {
	const length = 57 + data.length;
	const zeros = (((55 - length) % 64) + 64) % 64;
	const bitLength = Buffer.alloc(8);
	bitLength.writeBigUInt64BE(BigInt(length * 8));
	const padded = Buffer.concat([data.subarray(7), Buffer.from([0x80]), Buffer.alloc(zeros), bitLength]);
	let state = sha256Init(data.subarray(0, 7));
	for (let offset = 0; offset < padded.length; offset += 64) {
		const words: number[] = [];
		for (let index = 0; index < 16; index++) {
			words.push(padded.readUInt32BE(offset + index * 4));
		}
		expandSchedule(words, 16);
		const working = sha256Rounds(state, words, 0);
		state = state.map((value, index) => (value + working[index]) >>> 0);
	}
	const out = Buffer.alloc(32);
	state.forEach((value, index) => out.writeUInt32BE(value, index * 4));
	return out;
}

/** Little-endian 32-bit words, zero-padded to an even count. */
function wordsLe4Even(data: Buffer): number[] {
	const padded = Buffer.concat([data, Buffer.alloc((4 - data.length % 4) % 4)]);
	const words: number[] = [];
	for (let offset = 0; offset < padded.length; offset += 4) {
		words.push(padded.readUInt32LE(offset));
	}
	if (words.length % 2) {
		words.push(0);
	}
	return words;
}

function cs64Digest(data: Buffer, digest: Buffer): [number, number] {
	const keyA = (digest.readUInt32LE(0) | 1) >>> 0;
	const keyB = (digest.readUInt32LE(4) | 1) >>> 0;
	const factors = [mul(keyA, CS64_FACTOR), mul(keyB, CS64_FACTOR)];
	const terms = CS64_COEFFICIENTS.map(([coefficient], index) => mul(coefficient, factors[index % 2]));
	const offsets = CS64_COEFFICIENTS.map(([, offset]) => offset);
	wordsLe4Even(Buffer.concat([Buffer.from([0]), data])).forEach((word, index) => {
		let term = mul(word, index % 2 === 0 ? keyA : keyB);
		let offset = mul(rol16(word), index % 2 === 0 ? 0xEF0569FB : 0xC31713DB);
		if (index === 0) {
			term = (term + mul(CS64_ADJUSTMENT0, factors[0])) >>> 0;
			offset = (offset + CS64_ADJUSTMENT1) >>> 0;
		}
		terms.push(term);
		offsets.push(offset);
	});
	let swapAcc = 0;
	let swapLast = 0;
	let state = 0;
	let acc = 0;
	for (let index = 0; index < terms.length; index += 2) {
		const x = terms[index];
		const y = terms[index + 1];
		let q = mul(rol16((offsets[index] + x) >>> 0), 0x76F50F34);
		swapAcc = (swapAcc + ((mul(rol16(q), 0xC3EFEA97) + q) >>> 0)) >>> 0;
		q = mul(rol16((offsets[index + 1] + y) >>> 0), 0x1881CE3C);
		swapLast = (mul(rol16(q), 0x35BD1EC9) + q) >>> 0;
		swapAcc = (swapAcc + swapLast) >>> 0;

		state = (mul(state, keyA) + x) >>> 0;
		state = mul(rol16(state), 0xCF98B111);
		state = mul(rol16(state), 0x87085B9F);
		state = mul(rol16(state), 0x12CEB96D);
		state = mul(rol16(state), 0x257E1D83);
		acc = (acc + state) >>> 0;
		let t = (mul(state, keyB) + y) >>> 0;
		t = mul(rol16(t), 0xA27416F5);
		t = mul(rol16(t), 0xD38396FF);
		state = mul(rol16(mul(rol16(t), 0x7C932B89)), 0xBFA49F69);
		acc = (acc + state) >>> 0;
	}
	return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

let lastToken: { data: string; token: string } | undefined;

/** Token that proves the request comes from an Edge-like client (version 2: `<CS64>-<SHA-256>` of the 5-minute-rounded Windows file time plus the client token). Exported for tests. */
export function generateSecMsGec(nowMs: number): string {
	let seconds = Math.floor(nowMs / 1000) + WINDOWS_EPOCH_SECONDS;
	seconds -= seconds % 300;
	const data = `${BigInt(seconds) * 10_000_000n}${TRUSTED_CLIENT_TOKEN}`;
	if (lastToken?.data !== data) {
		const bytes = Buffer.from(data, 'ascii');
		const digest = sha256Digest(bytes);
		const cs64 = Buffer.alloc(8);
		const [low, high] = cs64Digest(bytes, digest);
		cs64.writeUInt32LE(low, 0);
		cs64.writeUInt32LE(high, 4);
		lastToken = { data, token: `${cs64.toString('hex').toUpperCase()}-${digest.toString('hex').toUpperCase()}` };
	}
	return lastToken.token;
}

//#endregion

function currentGec(): string {
	return generateSecMsGec(Date.now() + clockSkewSeconds * 1000);
}

/** The service refuses some control characters (mostly the vertical tab of copied PDFs). */
function removeIncompatibleCharacters(text: string): string {
	return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
}

/** Builds the SSML the service expects. Exported for tests. */
export function buildEdgeSsml(request: Pick<INovaTtsRequest, 'text' | 'voice' | 'speed'>): string {
	if (!VOICE_PATTERN.test(request.voice)) {
		throw encodeNovaTtsError('other', `Invalid Edge voice: ${request.voice}`);
	}
	const text = escapeXml(removeIncompatibleCharacters(request.text));
	return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${request.voice}'><prosody pitch='+0Hz' rate='${percentRate(request.speed)}' volume='+0%'>${text}</prosody></voice></speak>`;
}

/** Javascript-style date the service expects in its message headers. */
function messageTimestamp(): string {
	return new Date().toUTCString().replace(/^(\w{3}), (\d{2}) (\w{3}) (\d{4}) ([\d:]{8}) GMT$/, '$1 $3 $2 $4 $5 GMT+0000 (Coordinated Universal Time)');
}

/** Splits a binary frame into its `Path` header and audio bytes. Returns undefined for a frame that is not audio. */
export function parseEdgeAudioFrame(frame: Buffer): Buffer | undefined {
	if (frame.length < 2) {
		return undefined;
	}
	const headerLength = frame.readUInt16BE(0);
	if (frame.length < 2 + headerLength) {
		return undefined;
	}
	const headers = frame.toString('utf8', 2, 2 + headerLength);
	if (!/(^|\r\n)Path:audio(\r\n|$)/.test(headers)) {
		return undefined;
	}
	return frame.subarray(2 + headerLength);
}

class EdgeAuthError extends Error {
	constructor(readonly serverDate: string | undefined) {
		super('HTTP 403');
	}
}

async function synthesizeOnce(request: INovaTtsRequest, baseUrl: string): Promise<INovaTtsAudio> {
	const ssml = buildEdgeSsml(request);
	const WS = await import('ws');
	const url = `${baseUrl}&ConnectionId=${randomUUID().replace(/-/g, '')}&Sec-MS-GEC=${currentGec()}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;

	return new Promise<INovaTtsAudio>((resolve, reject) => {
		const chunks: Buffer[] = [];
		let settled = false;
		const socket = new WS.WebSocket(url, {
			headers: {
				'Pragma': 'no-cache',
				'Cache-Control': 'no-cache',
				'Origin': 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
				'User-Agent': USER_AGENT,
				'Accept-Language': 'en-US,en;q=0.9',
				'Cookie': `muid=${randomBytes(16).toString('hex').toUpperCase()};`,
			},
		});
		const finish = (error?: unknown) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			socket.terminate();
			if (error) {
				reject(error);
			} else if (!chunks.length) {
				reject(encodeNovaTtsError('other', 'The provider returned no audio.'));
			} else {
				resolve({ audioBase64: Buffer.concat(chunks).toString('base64') });
			}
		};
		const timer = setTimeout(() => finish(encodeNovaTtsError('network', 'Edge TTS took too long to answer.')), REQUEST_TIMEOUT_MS);

		socket.on('open', () => {
			socket.send(`X-Timestamp:${messageTimestamp()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n`);
			socket.send(`X-RequestId:${randomUUID().replace(/-/g, '')}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${messageTimestamp()}Z\r\nPath:ssml\r\n\r\n${ssml}`);
		});
		socket.on('message', (data, isBinary) => {
			if (isBinary) {
				const audio = parseEdgeAudioFrame(Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(new Uint8Array(data)));
				if (audio?.length) {
					chunks.push(audio);
				}
			} else if (/(^|\r\n)Path:turn\.end(\r\n|$)/.test(data.toString())) {
				finish();
			}
		});
		socket.on('unexpected-response', (_req, response) => {
			response.resume();
			const status = response.statusCode ?? 0;
			if (status === 403) {
				finish(new EdgeAuthError(response.headers.date));
			} else {
				finish(encodeNovaTtsError(status === 429 ? 'rateLimit' : 'other', `HTTP ${status}`));
			}
		});
		socket.on('error', err => finish(encodeNovaTtsError('network', err.message)));
		socket.on('close', () => finish(encodeNovaTtsError('network', 'The connection closed before the audio was complete.')));
	});
}

/** Turns text into MP3 audio with an Edge neural voice. Retries once when the server date shows the system clock is wrong. */
export async function edgeSynthesize(request: INovaTtsRequest, baseUrl: string = EDGE_WSS_URL): Promise<INovaTtsAudio> {
	try {
		return await synthesizeOnce(request, baseUrl);
	} catch (err) {
		if (!(err instanceof EdgeAuthError)) {
			throw err;
		}
		const serverTime = err.serverDate ? Date.parse(err.serverDate) : NaN;
		if (Number.isNaN(serverTime)) {
			throw encodeNovaTtsError('auth', 'Edge TTS refused the request. Check the date and time of this computer.');
		}
		clockSkewSeconds += (serverTime - (Date.now() + clockSkewSeconds * 1000)) / 1000;
		try {
			return await synthesizeOnce(request, baseUrl);
		} catch (retryErr) {
			throw retryErr instanceof EdgeAuthError ? encodeNovaTtsError('auth', 'Edge TTS refused the request. Check the date and time of this computer.') : retryErr;
		}
	}
}

export interface INovaEdgeVoice {
	readonly shortName: string;
	readonly gender: string;
	readonly locale: string;
}

/** Lists the voices of a locale (for example `pt-BR`). Throws a network error when the service cannot be reached. */
export async function edgeListVoices(locale: string): Promise<INovaEdgeVoice[]> {
	let response: Response;
	try {
		response = await fetch(`${EDGE_VOICE_LIST_URL}&Sec-MS-GEC=${currentGec()}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`, {
			headers: { 'User-Agent': USER_AGENT, 'Accept': '*/*', 'Accept-Language': 'en-US,en;q=0.9' },
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
	} catch (err) {
		throw encodeNovaTtsError('network', err instanceof Error ? err.message : String(err));
	}
	if (!response.ok) {
		throw encodeNovaTtsError(response.status === 403 ? 'auth' : 'other', `HTTP ${response.status}`);
	}
	const voices = await response.json() as { ShortName?: string; Gender?: string; Locale?: string }[];
	return voices
		.filter(voice => voice.ShortName && voice.Locale === locale && VOICE_PATTERN.test(voice.ShortName))
		.map(voice => ({ shortName: voice.ShortName!, gender: voice.Gender ?? '', locale }));
}
