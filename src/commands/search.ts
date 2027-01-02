// recall search command

import {
  search,
  searchClosest,
  getLastSearchErrors,
  bumpAccess,
  SEARCH_TABLES,
  type SearchTable,
} from '../lib/memory.js';
import { formatProvenanceTag } from './provenance-display.js';

interface SearchOptions {
  project?: string;
  table?: string;
  biasType?: string;
  limit?: number;
  showProvenance?: boolean;
  includeDuplicates?: boolean;
  json?: boolean;
}

export function runSearch(query: string, options: SearchOptions): void {
  if (options.biasType && !SEARCH_TABLES.includes(options.biasType as SearchTable)) {
    console.error(
      `Invalid --bias-type "${options.biasType}". Valid types: ${SEARCH_TABLES.join(', ')}.`
    );
    process.exitCode = 1;
    return;
  }

  const searchOptions = {
    project: options.project,
    table: options.table,
    biasType: options.biasType as SearchTable | undefined,
    limit: options.limit || 20,
    includeDuplicates: options.includeDuplicates
  };
  // The JSON contract is a bare array with no room to say "closest", so it stays exact.
  const { results, closest } = options.json
    ? { results: search(query, searchOptions), closest: false }
    : searchClosest(query, searchOptions);
  const searchErrors = getLastSearchErrors();
  for (const error of searchErrors) console.error(error);

  if (options.json) {
    if (searchErrors.length > 0) {
      process.exitCode = 1;
      return;
    }
    bumpAccess(results);
    console.log(JSON.stringify(results.map(r => ({
      table: r.table,
      id: r.id,
      project: r.project ?? null,
      created_at: r.created_at,
      provenance: r.provenance ?? null,
      content: r.content,
    }))));
    return;
  }

  if (results.length === 0) {
    console.log('No results found.');
    return;
  }

  // Bump-on-use (issue #153): these results are surfaced to the user.
  bumpAccess(results);

  const lines = [closest
    ? `No record has every word. Showing the ${results.length} closest:`
    : `Found ${results.length} result(s):`, ''];
  for (const result of results) {
    const preview = result.content.length > 100
      ? result.content.slice(0, 100) + '...'
      : result.content;

    const projectTag = result.project ? ` [${result.project}]` : '';
    const date = result.created_at.split('T')[0];

    const provenanceTag = formatProvenanceTag(result.provenance, options.showProvenance);

    lines.push(`[${result.table}#${result.id}]${projectTag} ${date}${provenanceTag}`,
      `  ${preview.replace(/\n/g, ' ')}`, '');
  }
  console.log(lines.join('\n'));
}
