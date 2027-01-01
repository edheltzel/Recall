// memory_search → hybrid/semantic fallback (issue #39)
//
// FTS5 matches literal tokens, so a global memory_search can return zero hits
// for a record that exists under different wording. When that happens AND the
// caller did not hard-filter by `table`, the handler retries via hybridSearch
// and surfaces the semantic matches, clearly labeled.
//
// This module holds the pure decision + formatting logic so it is unit-testable
// without importing mcp-server.ts (which has module-level side effects). It is
// the delegate the memory_search handler calls — the same pattern the existing
// hybrid provenance tests use for vectorRowContentProvenance.

import type { Provenance } from "../types/index.js";
import { provenanceLabel } from "./provenance.js";

/**
 * Which semantic backend RAN for this query (#217 design ruling):
 * - "knn"        — the sqlite-vec KNN index executed the semantic search.
 * - "bruteforce" — the JS cosine scan executed it (extension absent, or the
 *                  KNN tier failed and the fallback ran).
 * - "none"       — the semantic tier never executed (embedding service
 *                  unavailable, or the query embed failed).
 * The label reports execution, not hit count: a backend that ran and found
 * nothing still reports its name.
 */
export type SemanticBackend = "none" | "knn" | "bruteforce";

export function formatHybridModeNote(
	embeddingsAvailable: boolean,
	semanticBackend: SemanticBackend,
	closest = false,
): string {
	const backendNote = `semantic backend: ${semanticBackend}`;
	const keywordNote = closest ? "; no record has every word, so these are the closest" : "";
	return embeddingsAvailable
		? `(hybrid: FTS5 + embeddings; ${backendNote}${keywordNote})`
		: `(keyword-only: embeddings unavailable; ${backendNote}${keywordNote})`;
}

/** A single hybridSearch result — mirrors the shape hybridSearch() returns. */
export interface HybridSearchResult {
	table: string;
	id: number;
	content: string;
	score: number;
	source: "fts" | "vec" | "both";
	provenance: Provenance | null;
}

/** Outcome of a zero-keyword-hit query: the response text plus the single,
 *  honest metrics log line to emit for the call. */
export interface SearchFallbackOutcome {
	text: string;
	logTool: string;
	logCount: number;
}

/**
 * Should a zero-keyword-hit query fall back to hybrid/semantic search?
 *
 * Only GLOBAL queries fall back. A hard `table` filter means the caller
 * intentionally narrowed scope, so the honest empty result is respected.
 */
export function shouldFallbackToHybrid(
	keywordResultCount: number,
	table: string | undefined,
): boolean {
	return keywordResultCount === 0 && !table;
}

/**
 * Format hybrid results using the same display shape as memory_hybrid_search:
 * `rrf=${score} ${sourceTag} [${table}#${id}] | provenance: ${provenance}` over a
 * 200-char content preview, blocks joined by `\n\n---\n\n`.
 *
 * `score` is a Reciprocal Rank Fusion score, NOT a percentage (#240). RRF sums
 * 1/(60+rank) per list, so it tops out near 0.033 for a rank-1-in-both-lists hit
 * and has no upper bound of 1. Rendering it as `${score * 100}%` implied a
 * confidence it never carried — and on the FTS-only path, where the field used to
 * hold a raw negative bm25 rank, it printed impossibilities like "-1121.0%".
 * It is a relative ranking signal: comparable within one result set, meaningless
 * as an absolute. Labelled `rrf=` so it can never be misread as confidence.
 */
export function formatHybridResults(results: HybridSearchResult[]): string {
	return results
		.map((r) => {
			const sourceTag =
				r.source === "both"
					? "[FTS+VEC]"
					: r.source === "vec"
						? "[VEC]"
						: "[FTS]";
			const preview =
				r.content.length > 200 ? r.content.slice(0, 200) + "..." : r.content;
			const score = r.score.toFixed(4);
			// Shared provenanceLabel (ADR-0001): NULL is reported as "unknown",
			// never guessed. Single-sourced in lib/provenance.ts.
			const provenance = provenanceLabel(r.provenance);
			return `rrf=${score} ${sourceTag} [${r.table}#${r.id}] | ${provenance}\n${preview}`;
		})
		.join("\n\n---\n\n");
}

/**
 * Build the response + metrics line for a global zero-keyword-hit query after
 * the hybrid fallback has run.
 *
 * - keyword half returned partial matches (`closest`) → say no record has every
 *   word. Each line carries its own [FTS]/[VEC] tag.
 * - only the semantic tier matched → call them semantic matches.
 * - hybrid returned nothing → return the honest empty result.
 *
 * Both carry the mode note, so an empty answer from a keyword-only search is
 * distinguishable from one the semantic tier also came up empty on (#241).
 */
export function buildHybridFallbackOutcome(
	query: string,
	hybridResults: HybridSearchResult[],
	modeNote: string,
	closest: boolean,
): SearchFallbackOutcome {
	if (hybridResults.length > 0) {
		const heading = closest
			? `No record has every word of "${query}"; showing the closest matches`
			: `No exact keyword hits for "${query}"; showing semantic matches`;
		return {
			text: `${heading} ${modeNote}:\n\n${formatHybridResults(hybridResults)}`,
			logTool: "memory_search:hybrid-fallback",
			logCount: hybridResults.length,
		};
	}
	return {
		text: `No results found for: "${query}" ${modeNote}`,
		logTool: "memory_search:hybrid-fallback",
		logCount: 0,
	};
}
