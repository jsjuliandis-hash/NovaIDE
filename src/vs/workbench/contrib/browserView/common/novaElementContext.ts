/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  The text an agent receives for "Add Element to Chat" (plan of 2026-12-03, phase 2). Upstream sent
 *  the outer HTML (whole, however long) and the full CSS: the agent could not tell which element of
 *  the page it was. This text names the page, the element, a selector that finds only it, its
 *  visible text, where it is on the screen and, when found, the project file that renders it;
 *  the outer HTML is capped and only the styles that matter go along.
 *
 *  No imports: the Nova test bank (build/nova/tests) loads this file directly.
 *-------------------------------------------------------------------------------------------*/

/** What the attachment is; the Nova Agent writes it above the element text, ACP sends it as the description. */
export const NOVA_ELEMENT_DESCRIPTION = 'Element of a web page in the Nova IDE Integrated Browser, picked by the user';

/** Outer HTML longer than this is cut, with a note saying so. */
export const NOVA_OUTER_HTML_LIMIT = 4000;
/** Visible text longer than this is cut. */
export const NOVA_VISIBLE_TEXT_LIMIT = 200;
/** The CSS rules that apply to the element are cut at this length (upstream sent all of them). */
export const NOVA_CSS_RULES_LIMIT = 2000;
/** At most this many "likely source" lines. */
export const NOVA_SOURCE_HITS_LIMIT = 5;

/** The styles worth sending: colors, font, size, spacing and layout. */
const keyStyles = [
	'display', 'position', 'color', 'background-color', 'background-image', 'font-family', 'font-size', 'font-weight', 'line-height',
	'width', 'height', 'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
	'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
	'border', 'border-radius', 'gap', 'flex-direction', 'justify-content', 'align-items', 'text-align', 'opacity', 'z-index',
];

/** Attributes that say what an element is, in this order. */
const describingAttributes = ['role', 'type', 'name', 'aria-label', 'title', 'alt', 'placeholder', 'href', 'src', 'data-testid'];

/** The element data the text is made from (a subset of IElementData). */
export interface INovaElementContextData {
	readonly url?: string;
	readonly outerHTML: string;
	/** The CSS rules that apply, with their selectors, as the frame inspector writes them. */
	readonly computedStyle?: string;
	readonly attributes?: Readonly<Record<string, string>>;
	readonly computedStyles?: Readonly<Record<string, string>>;
	readonly ancestors?: readonly { readonly tagName: string; readonly id?: string; readonly classNames?: readonly string[] }[];
	readonly dimensions?: { readonly top: number; readonly left: number; readonly width: number; readonly height: number };
	readonly novaIdentity?: {
		readonly pageTitle?: string;
		readonly selector?: string;
		readonly visibleText?: string;
		readonly frameworkSource?: string;
	};
}

/** A place in the project where the element's id, class or text appears. */
export interface INovaSourceHit {
	readonly path: string;
	readonly line: number;
	/** What was found there: `id "buy"`, `class "cta-primary"`, `text "Comprar agora"`. */
	readonly matched: string;
}

/** A search the workbench runs in the project to find the file that renders the element. */
export interface INovaSourceSearchTerm {
	readonly text: string;
	readonly label: string;
}

function oneLine(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

/** `text` cut to `max` characters with "…" at the end when cut. */
export function novaCut(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/** Classes that name a style rather than a component (utility CSS), poor search terms. */
function isUtilityClass(name: string): boolean {
	return name.length < 5
		|| /^(?:-?[mp][trblxy]?-|text-|bg-|flex|grid|col-|row|w-|h-|min-|max-|border|rounded|shadow|font-|items-|justify-|gap-|hidden|block|inline|container|wrapper|active|disabled|selected|open|show|fade|clearfix)/.test(name)
		|| /[:[\]/]/.test(name);
}

/**
 * What to look for in the project, most telling first: the id, a test id, a component-like class
 * (not utility CSS) and the visible text when it is short enough to be written in the source.
 */
export function novaElementSearchTerms(data: INovaElementContextData): INovaSourceSearchTerm[] {
	const terms: INovaSourceSearchTerm[] = [];
	const attributes = data.attributes ?? {};
	if (attributes.id && attributes.id.length >= 3) {
		terms.push({ text: attributes.id, label: `id "${attributes.id}"` });
	}
	for (const attribute of ['data-testid', 'data-test', 'data-cy']) {
		if (attributes[attribute]) {
			terms.push({ text: attributes[attribute], label: `${attribute} "${attributes[attribute]}"` });
		}
	}
	const classes = (attributes.class ?? '').split(/\s+/).filter(name => name && !isUtilityClass(name));
	for (const name of classes.sort((a, b) => b.length - a.length).slice(0, 2)) {
		terms.push({ text: name, label: `class "${name}"` });
	}
	const text = oneLine(data.novaIdentity?.visibleText ?? '');
	if (text.length >= 4 && text.length <= 60) {
		terms.push({ text, label: `text "${text}"` });
	}
	return terms;
}

/** `button#buy.cta.primary` */
function describeElement(data: INovaElementContextData, displayName: string): string {
	const attributes = data.attributes ?? {};
	const last = data.ancestors?.at(-1);
	const tag = last?.tagName.toLowerCase() ?? displayName.split(/[#.]/)[0];
	const id = attributes.id ? `#${attributes.id}` : '';
	const classes = (attributes.class ?? '').split(/\s+/).filter(Boolean).map(name => `.${name}`).join('');
	return `${tag}${id}${classes}` || displayName;
}

/**
 * The text sent to the agent for one element.
 *
 * @param displayName the short name the chat shows for the element (`button#buy`)
 * @param sourceHits where the element's id, classes or text appear in the project
 */
export function novaFormatElementContext(data: INovaElementContextData, displayName: string, sourceHits: readonly INovaSourceHit[] = []): string {
	const identity = data.novaIdentity ?? {};
	const lines: string[] = [];

	const title = identity.pageTitle ? oneLine(identity.pageTitle) : '';
	if (title || data.url) {
		lines.push(`- Page: ${[title && `"${novaCut(title, 120)}"`, data.url].filter(Boolean).join(' at ')}`);
	}
	lines.push(`- Element: ${novaCut(describeElement(data, displayName), 200)}`);
	if (identity.selector) {
		lines.push(`- Unique CSS selector: \`${identity.selector}\``);
	}
	const text = oneLine(identity.visibleText ?? '');
	if (text) {
		lines.push(`- Visible text: "${novaCut(text, NOVA_VISIBLE_TEXT_LIMIT)}"`);
	}
	const attributes = data.attributes ?? {};
	const described = describingAttributes.filter(name => attributes[name]).map(name => `${name}="${novaCut(oneLine(attributes[name]), 150)}"`);
	if (described.length) {
		lines.push(`- Attributes: ${described.join(', ')}`);
	}
	if (data.dimensions) {
		const { top, left, width, height } = data.dimensions;
		lines.push(`- Position on the page: x ${Math.round(left)}px, y ${Math.round(top)}px; size ${Math.round(width)} × ${Math.round(height)}px`);
	}
	if (data.ancestors?.length) {
		const path = data.ancestors.map(ancestor => `${ancestor.tagName}${ancestor.id ? `#${ancestor.id}` : ''}${ancestor.classNames?.length ? `.${ancestor.classNames.join('.')}` : ''}`).join(' > ');
		lines.push(`- HTML path: ${novaCut(path, 500)}`);
	}
	if (identity.frameworkSource) {
		lines.push(`- Component source (from the framework's dev build): ${identity.frameworkSource}`);
	}
	if (sourceHits.length) {
		lines.push('- Likely source in the project (where its id, class or text appears):');
		for (const hit of sourceHits.slice(0, NOVA_SOURCE_HITS_LIMIT)) {
			lines.push(`  - ${hit.path}:${hit.line} (${hit.matched})`);
		}
	}

	const sections = [lines.join('\n')];
	const html = data.outerHTML ?? '';
	const cut = html.length > NOVA_OUTER_HTML_LIMIT;
	sections.push(`Outer HTML${cut ? ` (first ${NOVA_OUTER_HTML_LIMIT} of ${html.length} characters)` : ''}:\n\`\`\`html\n${cut ? html.slice(0, NOVA_OUTER_HTML_LIMIT) : html}\n\`\`\``);

	const styles = data.computedStyles ?? {};
	const styleLines = keyStyles.filter(name => styles[name] && styles[name] !== 'none' && styles[name] !== 'normal' && styles[name] !== 'auto').map(name => `${name}: ${styles[name]};`);
	const variables = Object.keys(styles).filter(name => name.startsWith('--')).slice(0, 20).map(name => `${name}: ${novaCut(styles[name], 120)};`);
	if (styleLines.length || variables.length) {
		sections.push(`Key computed styles:\n\`\`\`css\n${[...styleLines, ...variables].join('\n')}\n\`\`\``);
	}
	const rules = (data.computedStyle ?? '').split('/* Resolved values */')[0].trim();
	if (rules) {
		const rulesCut = rules.length > NOVA_CSS_RULES_LIMIT;
		sections.push(`CSS rules that apply${rulesCut ? ` (first ${NOVA_CSS_RULES_LIMIT} of ${rules.length} characters)` : ''}:\n\`\`\`css\n${rulesCut ? rules.slice(0, NOVA_CSS_RULES_LIMIT) : rules}\n\`\`\``);
	}
	return sections.join('\n\n');
}
