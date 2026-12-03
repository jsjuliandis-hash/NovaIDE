/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export function getNLSMessages(): string[] {
	return globalThis._VSCODE_NLS_MESSAGES;
}

export function getNLSLanguage(): string | undefined {
	return globalThis._VSCODE_NLS_LANGUAGE;
}

declare const document: { location?: { hash?: string } } | undefined;
const isPseudo = getNLSLanguage() === 'pseudo' || (typeof document !== 'undefined' && document.location && typeof document.location.hash === 'string' && document.location.hash.indexOf('pseudo=true') >= 0);

export interface ILocalizeInfo {
	key: string;
	comment: string[];
}

export interface ILocalizedString {
	original: string;
	value: string;
}

function _format(message: string, args: (string | number | boolean | undefined | null)[]): string {
	let result: string;

	if (args.length === 0) {
		result = message;
	} else {
		result = message.replace(/\{(\d+)\}/g, (match, rest) => {
			const index = parseInt(rest, 10);
			const arg = args[index];
			let result = match;
			if (typeof arg === 'string') {
				result = arg;
			} else if (typeof arg === 'number' || typeof arg === 'boolean' || arg === void 0 || arg === null) {
				result = String(arg);
			}
			return result;
		});
	}

	if (isPseudo) {
		// FF3B and FF3D is the Unicode zenkaku representation for [ and ]
		result = '\uFF3B' + result.replace(/[aouei]/g, '$&$&') + '\uFF3D';
	}

	return result;
}

// NOVA: the assistant is called Nova IDE. Every text that passes through localize()/localize2(), in any
// language (English included, with or without a language pack), says "Nova IDE" where it said Copilot.
// Upstream strings stay untouched in the sources, so monthly rebases bring no conflicts, and new upstream
// strings are covered too.

/**
 * The extension id of Nova's native agent (the fork of the Copilot Chat extension), whose manifest and
 * l10n texts are rebranded with {@link novaRebrand}.
 */
export const NOVA_NATIVE_AGENT_EXTENSION_ID = 'github.copilot-chat';

// "Copilot", "GitHub Copilot" or "GitHub Copilot Chat" as the name of the assistant, with the Portuguese
// article or contraction before it. GitHub product names (Copilot CLI, Copilot Pro, CLI do Copilot...) stay.
// `\b` is not used: in JavaScript it ends a word at "ã", so the "o" of "extensão" would be an article.
// `\s` also matches the no-break spaces (U+00A0) that the language pack uses.
const novaCopilotName = /(?:(?<![\p{L}\p{N}_])(?<article>[OoAa]|[DdNn]o|[Dd]e|[Aa]o|[Pp]elo)\s(?<mark>\*{1,2}|_{1,2})?)?(?<!(?:CLI|SDK|[Aa]gente de codificação)\sd[oe]\s)(?<![\p{L}\p{N}_])(?:GitHub\s)?Copilot(?:\sChat)?(?![\p{L}\p{N}_])(?!\s(?:CLI|SDK|Pro|Free|Business|Enterprise|Student|Max)(?![\p{L}\p{N}_]))/gu;
const novaFeminineArticle: Readonly<Record<string, string>> = { o: 'a', O: 'A', a: 'a', A: 'A', do: 'da', Do: 'Da', de: 'da', De: 'Da', no: 'na', No: 'Na', ao: 'à', Ao: 'À', pelo: 'pela', Pelo: 'Pela' };

/**
 * Says "Nova IDE" where a text names Copilot as the assistant (pt-BR: "a Nova IDE", "da Nova IDE").
 * Ids, links and command ids are lowercase (`github.copilot.*`) and are not touched.
 */
export function novaRebrand(text: string): string {
	if (!text.includes('Copilot')) {
		return text;
	}
	return text.replace(novaCopilotName, (...args) => {
		// bold or italic markers between the article and the name stay: "o **Copilot**" -> "a **Nova IDE**"
		const { article, mark } = args[args.length - 1] as { article?: string; mark?: string };
		return article ? `${novaFeminineArticle[article] ?? article} ${mark ?? ''}Nova IDE` : 'Nova IDE';
	});
}

/**
 * Marks a string to be localized. Returns the localized string.
 *
 * @param info The {@linkcode ILocalizeInfo} which describes the id and comments associated with the localized string.
 * @param message The string to localize
 * @param args The arguments to the string
 *
 * @note `message` can contain `{n}` notation where it is replaced by the nth value in `...args`
 * @example `localize({ key: 'sayHello', comment: ['Welcomes user'] }, 'hello {0}', name)`
 *
 * @returns string The localized string.
 */
export function localize(info: ILocalizeInfo, message: string, ...args: (string | number | boolean | undefined | null)[]): string;

/**
 * Marks a string to be localized. Returns the localized string.
 *
 * @param key The key to use for localizing the string
 * @param message The string to localize
 * @param args The arguments to the string
 *
 * @note `message` can contain `{n}` notation where it is replaced by the nth value in `...args`
 * @example For example, `localize('sayHello', 'hello {0}', name)`
 *
 * @returns string The localized string.
 */
export function localize(key: string, message: string, ...args: (string | number | boolean | undefined | null)[]): string;

/**
 * @skipMangle
 */
export function localize(data: ILocalizeInfo | string /* | number when built */, message: string /* | null when built */, ...args: (string | number | boolean | undefined | null)[]): string {
	if (typeof data === 'number') {
		return _format(novaRebrand(lookupMessage(data, message)), args); // NOVA
	}
	return _format(novaRebrand(lookupDevMessage(data, message)), args); // NOVA
}

// NOVA: in dev builds localize() keeps its key/message, so translations generated by
// build/nova/devNls.ts arrive as an object keyed by `key\0message` instead of the built index array.
function lookupDevMessage(data: ILocalizeInfo | string, message: string): string {
	const messages: unknown = getNLSMessages();
	if (!messages || Array.isArray(messages)) {
		return message;
	}
	const key = typeof data === 'string' ? data : data.key;
	const translation = (messages as Record<string, string | undefined>)[`${key}\u0000${message}`];
	return typeof translation === 'string' ? translation : message;
}

/**
 * Only used when built: Looks up the message in the global NLS table.
 * This table is being made available as a global through bootstrapping
 * depending on the target context.
 */
function lookupMessage(index: number, fallback: string | null): string {
	const message = getNLSMessages()?.[index];
	if (typeof message !== 'string') {
		if (typeof fallback === 'string') {
			return fallback;
		}
		throw new Error(`!!! NLS MISSING: ${index} !!!`);
	}
	return message;
}

/**
 * Marks a string to be localized. Returns an {@linkcode ILocalizedString}
 * which contains the localized string and the original string.
 *
 * @param info The {@linkcode ILocalizeInfo} which describes the id and comments associated with the localized string.
 * @param message The string to localize
 * @param args The arguments to the string
 *
 * @note `message` can contain `{n}` notation where it is replaced by the nth value in `...args`
 * @example `localize2({ key: 'sayHello', comment: ['Welcomes user'] }, 'hello {0}', name)`
 *
 * @returns ILocalizedString which contains the localized string and the original string.
 */
export function localize2(info: ILocalizeInfo, message: string, ...args: (string | number | boolean | undefined | null)[]): ILocalizedString;

/**
 * Marks a string to be localized. Returns an {@linkcode ILocalizedString}
 * which contains the localized string and the original string.
 *
 * @param key The key to use for localizing the string
 * @param message The string to localize
 * @param args The arguments to the string
 *
 * @note `message` can contain `{n}` notation where it is replaced by the nth value in `...args`
 * @example `localize('sayHello', 'hello {0}', name)`
 *
 * @returns ILocalizedString which contains the localized string and the original string.
 */
export function localize2(key: string, message: string, ...args: (string | number | boolean | undefined | null)[]): ILocalizedString;

/**
 * @skipMangle
 */
export function localize2(data: ILocalizeInfo | string /* | number when built */, originalMessage: string, ...args: (string | number | boolean | undefined | null)[]): ILocalizedString {
	let message: string;
	if (typeof data === 'number') {
		message = lookupMessage(data, originalMessage);
	} else {
		message = lookupDevMessage(data, originalMessage); // NOVA
	}

	const value = _format(novaRebrand(message), args); // NOVA

	return {
		value,
		original: originalMessage === message ? value : _format(novaRebrand(originalMessage), args) // NOVA
	};
}

export interface INLSLanguagePackConfiguration {

	/**
	 * The path to the translations config file that contains pointers to
	 * all message bundles for `main` and extensions.
	 */
	readonly translationsConfigFile: string;

	/**
	 * The path to the file containing the translations for this language
	 * pack as flat string array.
	 */
	readonly messagesFile: string;

	/**
	 * The path to the file that can be used to signal a corrupt language
	 * pack, for example when reading the `messagesFile` fails. This will
	 * instruct the application to re-create the cache on next startup.
	 */
	readonly corruptMarkerFile: string;
}

export interface INLSConfiguration {

	/**
	 * Locale as defined in `argv.json` or `app.getLocale()`.
	 */
	readonly userLocale: string;

	/**
	 * Locale as defined by the OS (e.g. `app.getPreferredSystemLanguages()`).
	 */
	readonly osLocale: string;

	/**
	 * The actual language of the UI that ends up being used considering `userLocale`
	 * and `osLocale`.
	 */
	readonly resolvedLanguage: string;

	/**
	 * Defined if a language pack is used that is not the
	 * default english language pack. This requires a language
	 * pack to be installed as extension.
	 */
	readonly languagePack?: INLSLanguagePackConfiguration;

	/**
	 * The path to the file containing the default english messages
	 * as flat string array. The file is only present in built
	 * versions of the application.
	 */
	readonly defaultMessagesFile: string;

	/**
	 * Below properties are deprecated and only there to continue support
	 * for `vscode-nls` module that depends on them.
	 * Refs https://github.com/microsoft/vscode-nls/blob/main/src/node/main.ts#L36-L46
	 */
	/** @deprecated */
	readonly locale: string;
	/** @deprecated */
	readonly availableLanguages: Record<string, string>;
	/** @deprecated */
	readonly _languagePackSupport?: boolean;
	/** @deprecated */
	readonly _languagePackId?: string;
	/** @deprecated */
	readonly _translationsConfigFile?: string;
	/** @deprecated */
	readonly _cacheRoot?: string;
	/** @deprecated */
	readonly _resolvedLanguagePackCoreLocation?: string;
	/** @deprecated */
	readonly _corruptedFile?: string;
}

export interface ILanguagePack {
	readonly hash: string;
	readonly label: string | undefined;
	readonly extensions: {
		readonly extensionIdentifier: { readonly id: string; readonly uuid?: string };
		readonly version: string;
	}[];
	readonly translations: Record<string, string | undefined>;
}

export type ILanguagePacks = Record<string, ILanguagePack | undefined>;
