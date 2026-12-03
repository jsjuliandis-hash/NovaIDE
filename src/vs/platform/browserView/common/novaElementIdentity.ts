/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  What the page itself knows about an element picked with "Add Element to Chat": the page title,
 *  a CSS selector that finds only this element, its visible text and, in a dev build of React,
 *  Vue or Svelte, the source file the framework records for it. Read once in the page with
 *  `Runtime.callFunctionOn` (browserViewFrameInspector.ts).
 *
 *  The function is JavaScript source text: it runs in the page, not here, and this layer has no
 *  DOM types. No imports: the Nova test bank (build/nova/tests) loads this file directly.
 *-------------------------------------------------------------------------------------------*/

/** What {@link NOVA_DESCRIBE_ELEMENT_IN_PAGE} returns. */
export interface INovaElementIdentity {
	readonly pageTitle?: string;
	readonly selector?: string;
	readonly visibleText?: string;
	readonly frameworkSource?: string;
}

/** Runs in the page with `this` = the picked element; returns an {@link INovaElementIdentity}. */
export const NOVA_DESCRIBE_ELEMENT_IN_PAGE = String.raw`function () {
	const element = this;
	const doc = element.ownerDocument;
	const escape = value => typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(value) : value.replace(/[^a-zA-Z0-9_-]/g, char => '\\' + char);
	const isUnique = selector => {
		try {
			return doc.querySelectorAll(selector).length === 1;
		} catch {
			return false;
		}
	};
	const quote = value => '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

	// One step of the selector: an id or a test attribute that is unique ends the walk.
	const step = node => {
		const tag = node.localName;
		if (node.id && isUnique('#' + escape(node.id))) {
			return { selector: '#' + escape(node.id), unique: true };
		}
		for (const attribute of ['data-testid', 'data-test', 'data-cy', 'data-id', 'name', 'aria-label']) {
			const value = node.getAttribute(attribute);
			if (value && value.length <= 80) {
				const selector = tag + '[' + attribute + '=' + quote(value) + ']';
				if (isUnique(selector)) {
					return { selector, unique: true };
				}
			}
		}
		let selector = tag;
		const classes = Array.from(node.classList).filter(name => !/^(is-|has-|hover|active|focus|ng-|css-|sc-|jsx-)/.test(name) && name.length <= 40).slice(0, 3);
		if (classes.length) {
			selector += classes.map(name => '.' + escape(name)).join('');
		}
		const parent = node.parentElement;
		if (parent) {
			const sameTag = Array.from(parent.children).filter(child => child.localName === tag);
			if (sameTag.length > 1) {
				selector += ':nth-of-type(' + (sameTag.indexOf(node) + 1) + ')';
			}
		}
		return { selector, unique: false };
	};

	let selector;
	const steps = [];
	for (let node = element; node && steps.length < 12; node = node.parentElement) {
		const current = step(node);
		steps.unshift(current.selector);
		const candidate = steps.join(' > ');
		if (current.unique || isUnique(candidate) || node.localName === 'body') {
			selector = candidate;
			break;
		}
	}

	const text = (element.innerText ?? element.textContent ?? '').replace(/\s+/g, ' ').trim();

	// Dev builds of the frameworks record where a component comes from.
	let frameworkSource;
	for (let node = element, depth = 0; node && !frameworkSource && depth < 15; node = node.parentElement, depth++) {
		const fiberKey = Object.keys(node).find(key => key.startsWith('__reactFiber$'));
		for (let fiber = fiberKey ? node[fiberKey] : undefined, hops = 0; fiber && !frameworkSource && hops < 30; fiber = fiber.return, hops++) {
			if (fiber._debugSource && fiber._debugSource.fileName) {
				frameworkSource = fiber._debugSource.fileName + ':' + (fiber._debugSource.lineNumber ?? 1);
			}
		}
		if (!frameworkSource && node.__vueParentComponent && node.__vueParentComponent.type && node.__vueParentComponent.type.__file) {
			frameworkSource = node.__vueParentComponent.type.__file;
		}
		if (!frameworkSource && node.__svelte_meta && node.__svelte_meta.loc && node.__svelte_meta.loc.file) {
			frameworkSource = node.__svelte_meta.loc.file + ':' + ((node.__svelte_meta.loc.line ?? 0) + 1);
		}
	}

	return {
		pageTitle: doc.title || undefined,
		selector,
		visibleText: text ? text.slice(0, 300) : undefined,
		frameworkSource,
	};
}`;
