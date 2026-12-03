/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  "Add Element to Chat": finds in the open project the file that most likely renders the picked
 *  element, by looking for its id, test id, a component class and its visible text (plan of
 *  2026-12-03, phase 2). A short, bounded search: a few terms, at most five lines, two and a half
 *  seconds; build output is skipped. Nothing found is fine: the element text just has no
 *  "Likely source" lines.
 *-------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { QueryBuilder } from '../../../../services/search/common/queryBuilder.js';
import { ISearchService, resultIsMatch } from '../../../../services/search/common/search.js';
import { INovaElementContextData, INovaSourceHit, NOVA_SOURCE_HITS_LIMIT, novaElementSearchTerms } from '../../common/novaElementContext.js';

const searchTimeout = 2500;
const buildOutput = /[\\/](?:node_modules|dist|build|out|\.next|\.nuxt|\.svelte-kit|coverage|\.git)[\\/]|\.min\.[a-z]+$|\.map$/i;

export async function novaFindElementSource(accessor: ServicesAccessor, data: INovaElementContextData): Promise<INovaSourceHit[]> {
	const searchService = accessor.get(ISearchService);
	const labelService = accessor.get(ILabelService);
	const folders = accessor.get(IWorkspaceContextService).getWorkspace().folders.map(folder => folder.uri);
	const terms = novaElementSearchTerms(data);
	if (!folders.length || !terms.length) {
		return [];
	}
	const queryBuilder = accessor.get(IInstantiationService).createInstance(QueryBuilder);
	const cancellation = new CancellationTokenSource();
	const timer = setTimeout(() => cancellation.cancel(), searchTimeout);
	try {
		const perTerm = await Promise.all(terms.map(async term => {
			const query = queryBuilder.text({ pattern: term.text, isCaseSensitive: true }, folders, { maxResults: NOVA_SOURCE_HITS_LIMIT * 2, _reason: 'novaElementSource' });
			try {
				const complete = await searchService.textSearch(query, cancellation.token);
				const hits: INovaSourceHit[] = [];
				for (const fileMatch of complete.results) {
					const path = labelService.getUriLabel(fileMatch.resource, { relative: true });
					if (buildOutput.test(fileMatch.resource.path)) {
						continue;
					}
					const match = fileMatch.results?.find(resultIsMatch);
					const line = match?.rangeLocations[0]?.source.startLineNumber;
					hits.push({ path, line: (line ?? 0) + 1, matched: term.label });
				}
				return hits;
			} catch {
				return [];
			}
		}));
		const seen = new Set<string>();
		return perTerm.flat().filter(hit => {
			const key = `${hit.path}:${hit.line}`;
			return seen.has(key) ? false : (seen.add(key), true);
		}).slice(0, NOVA_SOURCE_HITS_LIMIT);
	} finally {
		clearTimeout(timer);
		cancellation.dispose();
	}
}
