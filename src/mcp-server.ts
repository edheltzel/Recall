#!/usr/bin/env node

// RECALL - MCP Server
// Exposes memory as first-class tools to any MCP-compatible host.

import { appendFileSync, existsSync as fsExistsSync, mkdirSync } from "fs";
import { randomUUID } from "crypto";
import { SESSION_SOURCES } from "./hosts/session-source.js";
import { join } from "path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { VERSION } from "./version.js";
import { resolveQueryHarness, type QueryHarnessAnswer } from "./lib/query-harness.js";
import { getRecallLogDir } from "./lib/runtime-paths.js";

/**
 * Memory usage logging for metrics and enforcement tracking
 * Logs: timestamp, tool, query, results_count, project
 */
const LOG_DIR = getRecallLogDir();
const MEMORY_LOG = join(LOG_DIR, "memory-usage.jsonl");

function logMemoryUsage(
	tool: string,
	query: string,
	resultsCount: number,
	project?: string,
): void {
	try {
		if (!fsExistsSync(LOG_DIR)) {
			mkdirSync(LOG_DIR, { recursive: true });
		}
		const entry = {
			timestamp: new Date().toISOString(),
			tool,
			query: query.slice(0, 200), // Truncate long queries
			results_count: resultsCount,
			project: project || null,
		};
		appendFileSync(MEMORY_LOG, JSON.stringify(entry) + "\n");
	} catch {
		// Silently fail - logging shouldn't break memory operations
	}
}
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getDb, initDb, getDbPath } from "./db/connection.js";
import {
	search,
	searchClosest,
	getLastSearchReadiness,
	bumpAccess,
	SEARCH_TABLES,
	type SearchTable,
	recentMessages,
	recentDecisions,
	recentLearnings,
	recentBreadcrumbs,
	recentLoaEntries,
	getLoaEntry,
	addDecision,
	addLearning,
	addBreadcrumb,
	getDecision,
	supersedeDecision,
	revertDecision,
	findSimilarDecisions,
	getStats,
	vectorRowContentProvenance,
} from "./lib/memory.js";
import { showRecord } from "./lib/record-source.js";
import type { LifecycleSearchReadiness } from "./lib/lifecycle-search.js";
import {
	blobToEmbedding,
	cosineSimilarity,
	reciprocalRankFusion,
} from "./lib/embeddings.js";
import { embedQueryCached } from "./lib/query-embedding-cache.js";
import { checkEmbeddingServiceCached } from "./lib/availability-cache.js";
import {
	isRebackfillNeeded,
	expectedEmbeddingMarker,
} from "./lib/embedding-marker.js";
import {
	ensureVecIndexSynced,
	isVecAvailable,
	knnSearch,
	withReadSnapshot,
	withConsistentVecIndex,
} from "./db/vec.js";
import { notMarkedDuplicateSql } from "./lib/dedup.js";
import { publishedEmbeddingSql } from "./lib/published-records.js";
import {
	shouldFallbackToHybrid,
	buildHybridFallbackOutcome,
	formatHybridModeNote,
	formatHybridResults,
	type SemanticBackend,
} from "./lib/search-fallback.js";
import { provenanceLabel } from "./lib/provenance.js";
import { detectThreats, summarizeThreats } from "./lib/threat-detect.js";
import type { Provenance } from "./types/index.js";
import { existsSync } from "fs";

type VectorSearchHit = {
	source_table: string;
	source_id: number;
	similarity: number;
	content: string;
	provenance: Provenance | null;
};

type VectorSearchOutcome = {
	hits: VectorSearchHit[];
	semanticBackend: SemanticBackend;
};

/**
 * Brute-force cosine scan over all non-duplicate embeddings — the fallback when
 * sqlite-vec is unavailable (and the original #45/#107 behavior). Returns the
 * top limit*2 by similarity.
 */
function bruteForceVectorScan(
	db: ReturnType<typeof getDb>,
	queryEmbedding: number[],
	limit: number,
): VectorSearchHit[] {
	return withReadSnapshot(db, () => {
		const embeddings = db
			.prepare(`
          SELECT source_table, source_id, embedding FROM embeddings
          WHERE ${notMarkedDuplicateSql("source_table", "source_id")}
            AND ${publishedEmbeddingSql(db, "source_table", "embeddings.source_id")}
        `)
			.all() as Array<{
			source_table: string;
			source_id: number;
			embedding: Buffer;
		}>;

		const ranked = embeddings.map((row) => ({
			source_table: row.source_table,
			source_id: row.source_id,
			similarity: cosineSimilarity(queryEmbedding, blobToEmbedding(row.embedding)),
		}));
		ranked.sort((a, b) => b.similarity - a.similarity);
		return materializeCurrentVectorHits(db, ranked.slice(0, limit * 4))
			.slice(0, limit * 2);
	});
}

/**
 * Vector search with the sqlite-vec fast tier and a brute-force fallback (#148).
 * knnSearch returns exact cosine distances (normalized-L2 index, #217), so
 * nearest == most similar — the same ordering the brute-force cosineSimilarity
 * sort produces. On any vec failure (e.g. the extension absent or a stale
 * dimension), falls back to brute-force.
 */
// Once-per-process stderr marker for the KNN→brute-force fallback: the
// transition matters (a failing vec tier is invisible otherwise) but must not
// spam a long-lived server on every query (#217 review).
let vecFallbackLogged = false;

function materializeCurrentVectorHits(
	db: ReturnType<typeof getDb>,
	hits: Array<Omit<VectorSearchHit, "content" | "provenance">>,
): VectorSearchHit[] {
	const current = db.prepare(`
		SELECT 1 FROM embeddings
		WHERE source_table = ? AND source_id = ?
		  AND ${publishedEmbeddingSql(db, "embeddings.source_table", "embeddings.source_id")}
	`);
	const materialized: VectorSearchHit[] = [];
	for (const hit of hits) {
		if (!current.get(hit.source_table, hit.source_id)) continue;
		const { content, provenance } = vectorRowContentProvenance(
			hit.source_table,
			hit.source_id,
		);
		if (!content) continue;
		materialized.push({ ...hit, content, provenance });
	}
	return materialized;
}

function boundedCurrentKnnHits(
	db: ReturnType<typeof getDb>,
	queryEmbedding: number[],
	limit: number,
): { hits: VectorSearchHit[]; candidatesSeen: number; complete: boolean } {
	const target = Math.max(1, limit * 2);
	const maxPages = 4;
	const hits: VectorSearchHit[] = [];
	const seenCandidates = new Set<string>();
	let indexExhausted = false;
	for (let page = 1; page <= maxPages && hits.length < target; page++) {
		const requested = target * page;
		const candidates = knnSearch(db, queryEmbedding, requested).map((hit) => ({
			source_table: hit.source_table,
			source_id: hit.source_id,
			similarity: 1 - hit.distance,
		}));
		const unseen = candidates.filter((candidate) => {
			const key = `${candidate.source_table}\0${candidate.source_id}`;
			if (seenCandidates.has(key)) return false;
			seenCandidates.add(key);
			return true;
		});
		hits.push(...materializeCurrentVectorHits(db, unseen));
		if (candidates.length < requested) {
			indexExhausted = true;
			break;
		}
	}
	return {
		hits: hits.slice(0, target),
		candidatesSeen: seenCandidates.size,
		complete: hits.length >= target || indexExhausted,
	};
}

function vectorSearch(
	db: ReturnType<typeof getDb>,
	queryEmbedding: number[],
	limit: number,
): VectorSearchOutcome {
	if (isVecAvailable()) {
		try {
			const snapshot = withConsistentVecIndex(db, () =>
				boundedCurrentKnnHits(db, queryEmbedding, limit),
			);
			if (snapshot === null) throw new Error("vec index synchronization unconfirmed");
			const { hits, candidatesSeen, complete } = snapshot;
			if (!complete) {
				throw new Error(
					"bounded KNN filtering exhausted before enough published results; run `recall repair --execute`",
				);
			}
			// #217 ruling: an empty KNN result over a non-empty canonical
			// embeddings table is a FAILURE (e.g. a failed self-heal left the vec
			// index empty — knnSearch returns [] rather than throwing), not a valid
			// knn run. Fall through to brute-force so semantic search still works
			// and the label stays truthful.
			if (hits.length > 0 || candidatesSeen > 0) {
				return { hits, semanticBackend: "knn" };
			}
			const embCount = (db
				.prepare(`SELECT COUNT(*) AS c FROM embeddings
					WHERE ${publishedEmbeddingSql(db, "source_table", "embeddings.source_id")}`)
				.get() as { c: number }).c;
			if (embCount === 0) return { hits, semanticBackend: "knn" };
			if (!vecFallbackLogged) {
				vecFallbackLogged = true;
				console.error(
					`[recall] vec index returned no hits while ${embCount} embeddings exist — falling back to brute-force scan`,
				);
			}
		} catch (err) {
			// vec query failed — fall back to the brute-force scan.
			if (!vecFallbackLogged) {
				vecFallbackLogged = true;
				console.error(
					`[recall] vec KNN failed — falling back to brute-force scan: ${err instanceof Error ? err.message : String(err)}`,
				);
			}
		}
	}
	const hits = bruteForceVectorScan(db, queryEmbedding, limit);
	// "Which backend ran" semantics (#217 ruling): the scan executed, so report
	// "bruteforce" even on zero hits — "none" is reserved for the semantic tier
	// never executing at all.
	return { hits, semanticBackend: "bruteforce" };
}

function lifecycleReadinessMessage(
	readiness: LifecycleSearchReadiness,
): string | undefined {
	return readiness.status === "retryable"
		? `[messages:lifecycle] ${readiness.message}`
		: undefined;
}

/**
 * Hybrid search combining FTS5 + vector embeddings with RRF fusion
 * Used by context_for_agent and memory_hybrid_search
 */
export async function hybridSearch(
	query: string,
	options: { project?: string; limit?: number; biasType?: SearchTable },
): Promise<{
	results: Array<{
		table: string;
		id: number;
		content: string;
		score: number;
		source: "fts" | "vec" | "both";
		provenance: Provenance | null;
	}>;
	embeddingsAvailable: boolean;
	semanticBackend: SemanticBackend;
	readiness: LifecycleSearchReadiness;
	/** No record had every word, so the keyword half holds partial matches. */
	closest: boolean;
}> {
	const db = getDb();
	const limit = options.limit || 10;

	// 1. FTS5 keyword search
	const { results: ftsResults, closest } = searchClosest(query, {
		project: options.project,
		biasType: options.biasType,
		limit: limit * 2,
	});
	const readiness = getLastSearchReadiness();

	// 2. Try semantic search (graceful degradation if unavailable)
	let semanticResults: VectorSearchHit[] = [];
	let semanticBackend: SemanticBackend = "none";
	let embeddingsAvailable = false;

	try {
		// #150: cache the Ollama liveness check (30s TTL) so it isn't an HTTP
		// round-trip on every query. A stale "available" is self-correcting — the
		// embed() below throws and the catch falls back to FTS-only.
		const serviceStatus = await checkEmbeddingServiceCached();
		if (serviceStatus.available) {
			embeddingsAvailable = true;

			// #149: cache the query embedding in-process so a repeated query in
			// this long-lived server skips the Ollama embed call. Keyed on
			// (query, model tag, dims) — a model change can never serve a stale hit.
			const queryResult = await embedQueryCached(query);
			// Fast tier: sqlite-vec native KNN when the extension loaded (#148);
			// otherwise the brute-force cosine scan. Both exclude recall-dedup
			// marked duplicates and return the top limit*2 in the same order.
			const vectorOutcome = vectorSearch(db, queryResult.embedding, limit);
			semanticResults = vectorOutcome.hits;
			semanticBackend = vectorOutcome.semanticBackend;
		}
	} catch {
		// Embedding service unavailable or the query embed failed — continue with
		// FTS only. Reset the flag (it may have been set optimistically before a
		// stale-liveness embed() threw): for THIS query, embeddings were not
		// available, and the mode note must not report hybrid (#224 review).
		embeddingsAvailable = false;
	}

	// 3. Apply RRF fusion if we have both
	if (semanticResults.length > 0) {
		const ftsRanked = ftsResults.map((r) => ({
			id: `${r.table === "loa" ? "loa_entries" : r.table}:${r.id}`,
			content: r.content,
		}));

		const semanticRanked = semanticResults.map((r) => ({
			id: `${r.source_table}:${r.source_id}`,
			content: r.content,
		}));

		const fusedScores = reciprocalRankFusion([ftsRanked, semanticRanked]);

		// Build result set with source tracking
		const resultMap = new Map<
			string,
			{
				table: string;
				id: number;
				content: string;
				score: number;
				source: "fts" | "vec" | "both";
				provenance: Provenance | null;
			}
		>();

		for (const r of ftsResults) {
			const key = `${r.table === "loa" ? "loa_entries" : r.table}:${r.id}`;
			const score = fusedScores.get(key) || 0;
			resultMap.set(key, {
				table: r.table,
				id: r.id,
				content: r.content,
				score,
				source: "fts",
				provenance: r.provenance ?? null,
			});
		}

		for (const r of semanticResults) {
			const key = `${r.source_table}:${r.source_id}`;
			const existing = resultMap.get(key);
			if (existing) {
				existing.source = "both";
			} else {
				resultMap.set(key, {
					table: r.source_table === "loa_entries" ? "loa" : r.source_table,
					id: r.source_id,
					content: r.content,
					score: fusedScores.get(key) || 0,
					source: "vec",
					provenance: r.provenance,
				});
			}
		}

		const results = Array.from(resultMap.values())
			.sort((a, b) => b.score - a.score)
			.slice(0, limit);

		// Bump-on-use (issue #153): only the final returned set, never the
		// limit*2 candidate pool that fed search() above.
		bumpAccess(results);
		return { results, embeddingsAvailable, semanticBackend, readiness, closest };
	}

	// FTS only fallback. Run the single ranked list through RRF so `score` carries
	// the SAME unit as the fused path above (#240). Raw FTS5 bm25 rank is negative
	// and unbounded; emitting it into the same `score` field the fused path fills
	// with RRF made one field mean two incompatible things, and the shared
	// formatter rendered the mix as nonsense (a real "-1121.0%" was observed).
	// RRF over one list is just rank-based scoring — same ordering, honest unit.
	const ftsOnlyFused = reciprocalRankFusion([
		ftsResults.map((r) => ({
			id: `${r.table === "loa" ? "loa_entries" : r.table}:${r.id}`,
		})),
	]);
	const ftsOnly = ftsResults
		.map((r) => ({
			table: r.table,
			id: r.id,
			content: r.content,
			score:
				ftsOnlyFused.get(`${r.table === "loa" ? "loa_entries" : r.table}:${r.id}`) ??
				0,
			source: "fts" as const,
			provenance: r.provenance ?? null,
		}))
		.slice(0, limit);

	// Bump-on-use (issue #153): only the final returned set.
	bumpAccess(ftsOnly);
	return { results: ftsOnly, embeddingsAvailable, semanticBackend, readiness, closest };
}

// Ensure DB exists
const dbPath = getDbPath();
if (!existsSync(dbPath)) {
	initDb();
}

// Embedding model+dims marker check (issue #107) — run ONCE here at process
// start (this long-lived server is the hot query path) and cache for the
// process lifetime. Never re-checked per query/turn. A stale marker only logs
// a hint to stderr (stdout is the MCP protocol channel); semantic search
// already degrades to FTS5 on a dimension mismatch, so this never blocks.
try {
	if (isRebackfillNeeded(getDb())) {
		const { model, dimensions } = expectedEmbeddingMarker();
		process.stderr.write(
			`[recall] Embedding marker is stale — run 'recall embed rebackfill' to re-embed at ${model} (${dimensions}d). ` +
				`Semantic search falls back to FTS5 until then.\n`,
		);
	}
} catch {
	// Never block server startup on the marker check.
}

// Sync the sqlite-vec index from the canonical embeddings ONCE at process start
// (#148) — rebuilds only if out of sync (e.g. first run after a re-backfill).
// Cached for the process lifetime; never rebuilt per query. No-op when the
// extension is unavailable. Never blocks startup.
try {
	ensureVecIndexSynced(getDb());
} catch {
	// Brute-force scan remains available if the index can't be synced.
}

const server = new McpServer({
	name: "recall-memory",
	version: VERSION,
});

// Tool: memory_show - Open one search result in full, with its source
server.tool(
	"memory_show",
	"Open one search result: the full record plus the conversation passage it came from. Use it to check a remembered decision before relying on it. A result printed as [decisions#12] is table 'decisions', id 12.",
	{
		table: z.enum(SEARCH_TABLES).describe("Table name from the search result"),
		id: z.number().int().describe("Record id from the search result"),
	},
	async ({ table, id }) => {
		try {
			const shown = showRecord(table, id);
			if (!shown) {
				return { content: [{ type: "text", text: `${table}#${id} not found` }], isError: true };
			}
			bumpAccess([{ table, id }]);
			return { content: [{ type: "text", text: shown.text }] };
		} catch (err) {
			return {
				content: [{ type: "text", text: `Show error: ${err instanceof Error ? err.message : String(err)}` }],
				isError: true,
			};
		}
	},
);

// Tool: memory_search - Full-text search across all memory
server.tool(
	"memory_search",
	"Search memory using FTS5 full-text search. Use this BEFORE asking the user to repeat anything. Searches across messages, LoA entries, decisions, learnings, and breadcrumbs. Results are previews: open one with memory_show.",
	{
		query: z
			.string()
			.describe(
				'Search query (keywords, phrases). FTS5 supports AND, OR, NOT, prefix*, "exact phrase"',
			),
		project: z.string().optional().describe("Filter by project name"),
		table: z
			.enum(SEARCH_TABLES)
			.optional()
			.describe("Hard-filter search to a specific table"),
		bias_type: z
			.enum(SEARCH_TABLES)
			.optional()
			.describe(
				"Soft ranking bias for a record type. Matching records get a ranking boost but other types can still be returned; use table for hard filtering.",
			),
		limit: z.number().default(10).describe("Max results to return"),
	},
	async ({ query, project, table, bias_type, limit }) => {
		try {
			// A global miss retries below with the semantic tier; a table filter
			// stays inside its table and shows that table's closest matches.
			const searchOptions = { project, biasType: bias_type, limit };
			const { results, closest } = table
				? searchClosest(query, { ...searchOptions, table })
				: { results: search(query, searchOptions), closest: false };
			const readiness = getLastSearchReadiness();
			const readinessMessage = lifecycleReadinessMessage(readiness);
			if (readinessMessage && results.length === 0 && table) {
				logMemoryUsage("memory_search", query, 0, project);
				return {
					content: [{ type: "text", text: readinessMessage }],
					isError: true,
				};
			}

			// Zero keyword hits on a GLOBAL query: retry via hybrid/semantic search
			// so a phrasing mismatch never silently returns nothing (#39). A hard
			// `table` filter is respected — narrowing never widens to other tables.
			if (shouldFallbackToHybrid(results.length, table)) {
				const hybrid = await hybridSearch(query, {
					project,
					biasType: bias_type,
					limit,
				});
				const outcome = buildHybridFallbackOutcome(
					query,
					hybrid.results,
					formatHybridModeNote(hybrid.embeddingsAvailable, hybrid.semanticBackend),
					hybrid.closest,
				);
				const hybridReadiness = lifecycleReadinessMessage(hybrid.readiness);
				logMemoryUsage(outcome.logTool, query, outcome.logCount, project);
				return {
					content: [{
						type: "text",
						text: `${hybridReadiness ? `${hybridReadiness}\n\n` : ""}${outcome.text}`,
					}],
					...(hybridReadiness && hybrid.results.length === 0 ? { isError: true } : {}),
				};
			}

			// Keyword hits, or a table-filtered empty result: one honest log line.
			logMemoryUsage("memory_search", query, results.length, project);

			if (results.length === 0) {
				return {
					content: [{ type: "text", text: `No results found for: "${query}"` }],
				};
			}

			// Bump-on-use (issue #153): these keyword hits are surfaced to the
			// agent. The fallback path above returns hybridSearch results, which
			// are bumped inside hybridSearch — so this only covers the direct path.
			bumpAccess(results);

			const formatted = results
				.map((r) => {
					const preview =
						r.content.length > 200
							? r.content.slice(0, 200) + "..."
							: r.content;
					return `[${r.table}#${r.id}] ${r.project || "no-project"} | ${r.created_at} | ${provenanceLabel(r.provenance)}\n${preview}`;
				})
				.join("\n\n---\n\n");

			return {
				content: [
					{
						type: "text",
						text: `${readinessMessage ? `${readinessMessage}\n\n` : ""}${foundLine(results.length, query, closest)}\n\n${formatted}`,
					},
				],
			};
		} catch (err) {
			return {
				content: [
					{
						type: "text",
						text: `Search error: ${err instanceof Error ? err.message : String(err)}`,
					},
				],
				isError: true,
			};
		}
	},
);

function foundLine(count: number, query: string, closest: boolean): string {
	return closest
		? `No record has every word of "${query}"; showing the ${count} closest:`
		: `Found ${count} results for "${query}":`;
}

async function semanticPreview(query: string, limit: number): Promise<{ error: string } | { lines: string[] }> {
	try {
		const status = await checkEmbeddingServiceCached();
		if (!status.available) return { error: "Embeddings are unavailable." };
		const embedded = await embedQueryCached(query);
		const outcome = vectorSearch(getDb(), embedded.embedding, limit);
		return {
			lines: outcome.hits.map(hit => `[${hit.source_table}#${hit.source_id}] ${hit.content.slice(0, 150)}`),
		};
	} catch (error) {
		return { error: error instanceof Error ? error.message : "Semantic search failed." };
	}
}

function harnessText(answer: Exclude<QueryHarnessAnswer, { kind: 'local' }>) {
	if (answer.kind === 'text') return { content: [{ type: "text" as const, text: answer.text }] };
	return { content: [{ type: "text" as const, text: answer.error }], isError: true as const };
}

// Tool: memory_hybrid_search - Semantic + keyword search with RRF fusion
server.tool(
	"memory_hybrid_search",
	"Hybrid search, or the configured query harness when that key is present. A local win stays on the configured mode. Falls back to keyword-only if embeddings are unavailable and the mode is hybrid.",
	{
		query: z.string().describe("Natural language search query"),
		project: z.string().optional().describe("Filter by project name"),
		limit: z.number().default(10).describe("Max results to return"),
	},
	async ({ query, project, limit }) => {
		try {
			const harness = await resolveQueryHarness(query, { isTTY: false });
			if (harness.kind !== 'local') return harnessText(harness);
			if (harness.mode === 'semantic') {
				const semantic = await semanticPreview(query, limit);
				if ('error' in semantic) {
					return { content: [{ type: "text", text: semantic.error }], isError: true };
				}
				return { content: [{ type: "text", text: semantic.lines.join("\n") || `No semantic results for: "${query}"` }] };
			}
			if (harness.mode === 'keyword') {
				const { results, closest } = searchClosest(query, { project, limit });
				logMemoryUsage("memory_hybrid_search", query, results.length, project);
				if (results.length === 0) {
					return { content: [{ type: "text", text: `No results found for: "${query}"` }] };
				}
				bumpAccess(results);
				const formatted = results.map((r) => `[${r.table}#${r.id}] ${r.content.slice(0, 200)}`).join("\n");
				return { content: [{ type: "text", text: `${foundLine(results.length, query, closest)}\n\n${formatted}` }] };
			}
			const { results, embeddingsAvailable, semanticBackend, readiness, closest } = await hybridSearch(query, {
				project,
				limit,
			});
			const readinessMessage = lifecycleReadinessMessage(readiness);

			// Log memory usage for metrics
			logMemoryUsage("memory_hybrid_search", query, results.length, project);

			const modeNote = formatHybridModeNote(
				embeddingsAvailable,
				semanticBackend,
				closest,
			);

			if (results.length === 0) {
				return {
					content: [{
						type: "text",
						text: readinessMessage ?? `No results found for: "${query}" ${modeNote}`,
					}],
					...(readinessMessage ? { isError: true } : {}),
				};
			}

			// Single-sourced display shape (#240): this was a hand-copied duplicate
			// of formatHybridResults, so the score-unit bug existed in two places
			// and had to be fixed twice. One definition now.
			const formatted = formatHybridResults(results);

			return {
				content: [
					{
						type: "text",
						text: `${readinessMessage ? `${readinessMessage}\n\n` : ""}Found ${results.length} results ${modeNote}:\n\n${formatted}`,
					},
				],
			};
		} catch (err) {
			return {
				content: [
					{
						type: "text",
						text: `Hybrid search error: ${err instanceof Error ? err.message : String(err)}`,
					},
				],
				isError: true,
			};
		}
	},
);

// Tool: memory_recall - Get recent context
server.tool(
	"memory_recall",
	"Recall recent memory entries. Use at session start or when context is needed. Returns recent LoA entries, decisions, and breadcrumbs.",
	{
		limit: z
			.number()
			.default(5)
			.describe("Number of recent entries per category"),
		project: z.string().optional().describe("Filter by project name"),
	},
	async ({ limit, project }) => {
		try {
			const loa = recentLoaEntries(limit, project);
			const decisions = recentDecisions(limit, project);
			const breadcrumbs = recentBreadcrumbs(limit, project);

			let output = "## Recent Memory Context\n\n";

			if (loa.length > 0) {
				output += "### Library of Alexandria\n";
				for (const e of loa) {
					const preview = e.fabric_extract.slice(0, 300).replace(/\n/g, " ");
					output += `- **LoA #${e.id}** [${e.project || "no-project"}] ${e.created_at?.split("T")[0]} (${provenanceLabel(e.provenance)}): ${e.title}\n  ${preview}...\n`;
				}
				output += "\n";
			}

			if (decisions.length > 0) {
				output += "### Recent Decisions\n";
				for (const d of decisions) {
					output += `- **#${d.id}** [${d.project || "no-project"}] (${provenanceLabel(d.provenance)}): ${d.decision}${d.reasoning ? ` (${d.reasoning})` : ""}\n`;
				}
				output += "\n";
			}

			if (breadcrumbs.length > 0) {
				output += "### Breadcrumbs\n";
				for (const b of breadcrumbs) {
					output += `- **#${b.id}** [${b.project || "no-project"}] (${provenanceLabel(b.provenance)}): ${b.content}\n`;
				}
				output += "\n";
			}

			if (
				loa.length === 0 &&
				decisions.length === 0 &&
				breadcrumbs.length === 0
			) {
				output += "No recent memory entries found.\n";
			}

			return {
				content: [{ type: "text", text: output }],
			};
		} catch (err) {
			return {
				content: [
					{
						type: "text",
						text: `Recall error: ${err instanceof Error ? err.message : String(err)}`,
					},
				],
				isError: true,
			};
		}
	},
);

// Tool: loa_show - Show full LoA entry
server.tool(
	"loa_show",
	"Show a full Library of Alexandria entry. The body is fabric_extract (column name, not the writer).",
	{
		id: z.number().describe("LoA entry ID"),
	},
	async ({ id }) => {
		try {
			const loa = getLoaEntry(id);

			if (!loa) {
				return {
					content: [{ type: "text", text: `LoA #${id} not found` }],
					isError: true,
				};
			}

			const output = `# LoA #${loa.id}: ${loa.title}

**Created:** ${loa.created_at}
**Project:** ${loa.project || "N/A"}
**Messages:** ${loa.message_count || 0} (IDs ${loa.message_range_start}-${loa.message_range_end})
${loa.parent_loa_id ? `**Continues:** LoA #${loa.parent_loa_id}` : ""}
${loa.tags ? `**Tags:** ${loa.tags}` : ""}

## Extract

${loa.fabric_extract}`;

			return {
				content: [{ type: "text", text: output }],
			};
		} catch (err) {
			return {
				content: [
					{
						type: "text",
						text: `Error: ${err instanceof Error ? err.message : String(err)}`,
					},
				],
				isError: true,
			};
		}
	},
);

// Surface known-prefix secrets the add path redacted before storing, so the
// caller learns the persisted content was modified. Distinct kinds only, never
// the values. Empty string when nothing was redacted.
function redactionNotice(redactions: string[]): string {
	return redactions.length > 0
		? ` ⚠ redacted secrets before storing: ${redactions.join(", ")}`
		: "";
}

// Tool: memory_add - Add structured memory records
server.tool(
	"memory_add",
	"Add a structured memory record (decision, learning, or breadcrumb). Use to capture important context during sessions.",
	{
		type: z
			.enum(["decision", "learning", "breadcrumb"])
			.describe("Type of record to add"),
		content: z
			.string()
			.min(1, "Content cannot be empty")
			.describe(
				"Main content (decision text, problem description, or breadcrumb note)",
			),
		detail: z
			.string()
			.optional()
			.describe(
				"Additional detail (reasoning for decisions, solution for learnings)",
			),
		project: z.string().optional().describe("Project name"),
		tags: z
			.string()
			.optional()
			.describe("Comma-separated tags (for learnings)"),
		confidence: z
			.enum(["high", "medium", "low"])
			.optional()
			.describe("Confidence level (for decisions and learnings). HIGH=explicit/discussed, MEDIUM=implied/reasonable, LOW=speculative/uncertain"),
		importance: z
			.number()
			.int()
			.min(1)
			.max(10)
			.optional()
			.describe("Importance 1-10 (default: 5). Used by tiered RecallStart to rank L1 records. Set 8-10 for explicit user decisions/preferences, 2-3 for routine context."),
	},
	async ({ type, content, detail, project, tags, confidence, importance }) => {
		try {
			// Threat detection only reports injection/exfiltration and anonymous
			// high-entropy flags; it never blocks or changes input. The add helpers
			// in lib/memory.ts own persistence scrubbing.
			const threats = [
				...detectThreats(content),
				...(detail !== undefined ? detectThreats(detail) : []),
			];
			if (threats.length > 0) {
				console.error(`[recall] threat-detect: ${summarizeThreats(threats)} in memory_add — record stored unchanged`);
			}

			let id: number;

			switch (type) {
				case "decision": {
					// Check for similar active decisions to auto-supersede
					const similar = findSimilarDecisions(content, 3);
					const superseded: number[] = [];

					for (const existing of similar) {
						const existingWords = new Set(existing.decision.toLowerCase().split(/\s+/).filter(w => w.length > 4));
						const newWords = content.toLowerCase().split(/\s+/).filter(w => w.length > 4);
						const overlap = newWords.filter(w => existingWords.has(w)).length;
						if (overlap >= 3 && existingWords.size > 0) {
							supersedeDecision(existing.id!);
							superseded.push(existing.id!);
						}
					}

					// ADR-0001: provenance is stamped from the write path. memory_add
					// deliberately exposes no provenance parameter — agents must not
					// be able to launder extracted content as something else.
					const redactions: string[] = [];
					id = addDecision({
						decision: content,
						reasoning: detail,
						project,
						status: "active",
						confidence: confidence || "medium",
						importance,
						provenance: "user_authored",
					}, redactions);

					let resultText = `Added decision #${id}: ${content}`;
					if (superseded.length > 0) {
						resultText += ` (superseded decision(s) #${superseded.join(', #')})`;
					}
					resultText += redactionNotice(redactions);
					return {
						content: [
							{ type: "text", text: resultText },
						],
					};
				}

				case "learning": {
					const redactions: string[] = [];
					id = addLearning({
						problem: content,
						solution: detail,
						project,
						tags,
						confidence: confidence || "medium",
						importance,
						provenance: "user_authored",
					}, redactions);
					return {
						content: [
							{ type: "text", text: `Added learning #${id}: ${content}${redactionNotice(redactions)}` },
						],
					};
				}

				case "breadcrumb": {
					const redactions: string[] = [];
					id = addBreadcrumb({
						content,
						project,
						importance: importance ?? 5,
						provenance: "user_authored",
					}, redactions);
					return {
						content: [
							{ type: "text", text: `Added breadcrumb #${id}: ${content}${redactionNotice(redactions)}` },
						],
					};
				}
			}
		} catch (err) {
			return {
				content: [
					{
						type: "text",
						text: `Add error: ${err instanceof Error ? err.message : String(err)}`,
					},
				],
				isError: true,
			};
		}
	},
);

// Tool: decision_update - Change decision status (supersede or revert)
server.tool(
	"decision_update",
	"Update a decision's lifecycle status. Use 'supersede' when a newer decision replaces an older one. Use 'revert' when a decision was wrong and rolled back. Only active decisions can be transitioned.",
	{
		id: z.number().describe("The decision ID to update"),
		action: z
			.enum(["supersede", "revert"])
			.describe("The lifecycle action: 'supersede' (replaced by newer) or 'revert' (was wrong)"),
	},
	async ({ id, action }) => {
		try {
			const decision = getDecision(id);
			if (!decision) {
				return {
					content: [{ type: "text", text: `Decision #${id} not found` }],
					isError: true,
				};
			}

			if (decision.status !== "active") {
				return {
					content: [
						{
							type: "text",
							text: `Decision #${id} is already ${decision.status} — only active decisions can be transitioned`,
						},
					],
					isError: true,
				};
			}

			const changes =
				action === "supersede"
					? supersedeDecision(id)
					: revertDecision(id);

			if (changes > 0) {
				return {
					content: [
						{
							type: "text",
							text: `Decision #${id} marked as ${action === "supersede" ? "superseded" : "reverted"}: ${decision.decision}`,
						},
					],
				};
			}

			return {
				content: [
					{ type: "text", text: `Failed to update decision #${id}` },
				],
				isError: true,
			};
		} catch (err) {
			return {
				content: [
					{
						type: "text",
						text: `Decision update error: ${err instanceof Error ? err.message : String(err)}`,
					},
				],
				isError: true,
			};
		}
	},
);

// Tool: memory_dump - Dump current session to SQLite
server.tool(
	"memory_dump",
	"Dump a conversation session into SQLite for immediate searchability. Pass messages for host-portable capture. If messages are omitted, Recall attempts legacy native-session discovery for Claude Code, OpenCode, or Pi; MCP does not provide lifecycle auto-capture by itself.",
	{
		title: z
			.string()
			.min(1)
			.describe("Descriptive title for this session dump"),
		project: z
			.string()
			.optional()
			.describe("Override project name"),
		session_id: z
			.string()
			.optional()
			.describe("Stable caller session ID. Generated when messages are supplied and this is omitted."),
		source: z
			.enum(SESSION_SOURCES)
			.default("mcp")
			.describe("Host/source label for caller-supplied messages."),
		messages: z
			.array(z.object({
				role: z.enum(["user", "assistant", "system"]),
				content: z.string().min(1),
				timestamp: z.string().optional(),
			}))
			.min(1)
			.optional()
			.describe("Explicit visible conversation messages. Required for portable dump on hosts without a supported transcript adapter."),
		skip_fabric: z
			.boolean()
			.default(true)
			.describe(
				"Skip the fabric Extractor and write a basic summary. Default: true for speed.",
			),
	},
	async ({ title, project, session_id, source, messages, skip_fabric }) => {
		try {
			const { coreDump } = await import("./commands/dump.js");
			const now = new Date().toISOString();
			const sessionId = session_id || `mcp-${randomUUID()}`;
			const session = messages ? {
				source,
				sessionId,
				project: project || source,
				filePath: `mcp://${source}/${sessionId}`,
				messages: messages.map(message => ({
					session_id: sessionId,
					timestamp: message.timestamp || now,
					role: message.role,
					content: message.content,
					project: project || source,
				})),
			} : undefined;

			const result = await coreDump(title, {
				project,
				skipFabric: skip_fabric,
				session,
			});

			// Log memory usage
			logMemoryUsage("memory_dump", title, result.messageCount, project);

			if (!result.success) {
				return {
					content: [
						{
							type: "text",
							text: `Dump failed: ${result.error}`,
						},
					],
					isError: true,
				};
			}

			let output = `✓ Session dumped to SQLite\n\n`;
			output += `- **Source:** ${result.source}\n`;
			output += `- **Session ID:** ${result.sessionId}\n`;
			output += `- **Messages:** ${result.messageCount}\n`;
			if (result.loaId) {
				output += `- **LoA Entry:** #${result.loaId}\n`;
			}
			output += `\nMessages are now searchable via \`memory_search\`.`;

			return {
				content: [{ type: "text", text: output }],
			};
		} catch (err) {
			return {
				content: [
					{
						type: "text",
						text: `Dump error: ${err instanceof Error ? err.message : String(err)}`,
					},
				],
				isError: true,
			};
		}
	},
);

// Tool: memory_stats - Database statistics
server.tool("memory_stats", "Get RECALL database statistics.", {}, async () => {
	try {
		const stats = getStats();
		const sizeMB = (stats.db_size_bytes / 1024 / 1024).toFixed(2);

		const output = `## RECALL ${VERSION} Stats

| Metric | Count |
|--------|-------|
| Sessions | ${stats.sessions} |
| Messages | ${stats.messages.toLocaleString()} |
| LoA Entries | ${stats.loa_entries} |
| Decisions | ${stats.decisions} |
| Learnings | ${stats.learnings} |
| Breadcrumbs | ${stats.breadcrumbs} |
| **Database Size** | ${sizeMB} MB |`;

		return {
			content: [{ type: "text", text: output }],
		};
	} catch (err) {
		return {
			content: [
				{
					type: "text",
					text: `Stats error: ${err instanceof Error ? err.message : String(err)}`,
				},
			],
			isError: true,
		};
	}
});

// Tool: context_for_agent - Prepare context before spawning agents
// Uses HYBRID search (FTS5 + embeddings) for best context retrieval
server.tool(
	"context_for_agent",
	"Prepare context before spawning an agent. Uses the configured query harness when that key is present. A local win stays on that mode.",
	{
		agent_task: z
			.string()
			.describe("The task/prompt you plan to give the agent"),
		project: z
			.string()
			.optional()
			.describe("Current project name for filtering"),
	},
	async ({ agent_task, project }) => {
		try {
			const harness = await resolveQueryHarness(agent_task, { isTTY: false });
			if (harness.kind !== 'local') return harnessText(harness);
			if (harness.mode === 'semantic') {
				const semantic = await semanticPreview(agent_task, 5);
				if ('error' in semantic) {
					return { content: [{ type: "text", text: semantic.error }], isError: true };
				}
				return {
					content: [{
						type: "text",
						text: `## Agent Context (INCLUDE IN AGENT PROMPT)\n\n**Search Mode:** semantic\n\n${semantic.lines.map(line => `- ${line}`).join("\n") || "### No relevant memory found"}`,
					}],
				};
			}
			if (harness.mode === 'keyword') {
				const { results: keywordHits, closest } = searchClosest(agent_task, { project, limit: 5 });
				logMemoryUsage("context_for_agent", agent_task, keywordHits.length, project);
				const lines = keywordHits.map((r) => `- [${r.table}#${r.id}] ${r.content.slice(0, 150)}`);
				return {
					content: [{
						type: "text",
						text: `## Agent Context (INCLUDE IN AGENT PROMPT)\n\n**Search Mode:** keyword${closest ? ", closest matches" : ""}\n\n${lines.join("\n") || "### No relevant memory found"}`,
					}],
				};
			}
			const { results: hybridResults, embeddingsAvailable, readiness, closest } =
				await hybridSearch(agent_task, { project, limit: 5 });
			const readinessMessage = lifecycleReadinessMessage(readiness);

			// Log memory usage for metrics (pre-agent context is important to track)
			logMemoryUsage(
				"context_for_agent",
				agent_task,
				hybridResults.length,
				project,
			);

			// Check for recent LoA entries
			const recentLoa = recentLoaEntries(3, project);

			// Check for relevant decisions
			const decisions = recentDecisions(3, project);

			// Determine if Brave search is recommended. Keyword results that share
			// only some of the task's words are not evidence that memory covers it.
			const needsBrave = detectBraveNeed(
				agent_task,
				closest && hybridResults.every((r) => r.source === "fts") ? 0 : hybridResults.length,
			);

			// Build context output
			const searchMode = embeddingsAvailable
				? "hybrid (keywords + semantics)"
				: "keyword-only";
			let output = `## Agent Context (INCLUDE IN AGENT PROMPT)\n\n`;
			output += `**Search Mode:** ${searchMode}\n\n`;
			if (readinessMessage) {
				output += `**Search Readiness:** ${readinessMessage}\n\n`;
			}

			if (hybridResults.length > 0) {
				output += `### ${closest ? "Closest" : "Relevant"} Memory (${hybridResults.length} matches${closest ? ", none has every word of the task" : ""})\n`;
				for (const r of hybridResults) {
					const sourceTag =
						r.source === "both" ? "★" : r.source === "vec" ? "~" : "";
					const preview =
						r.content.length > 150
							? r.content.slice(0, 150) + "..."
							: r.content;
					output += `- ${sourceTag}[${r.table}#${r.id}] ${preview}\n`;
				}
				output +=
					"\n_Legend: ★ = found by both keyword+semantic, ~ = semantic only_\n\n";
			} else {
				output += `### No relevant memory found\n\n`;
			}

			if (recentLoa.length > 0) {
				output += `### Recent Session Knowledge\n`;
				for (const e of recentLoa) {
					output += `- LoA #${e.id}: ${e.title} (${e.created_at?.split("T")[0]})\n`;
				}
				output += "\n";
			}

			if (decisions.length > 0) {
				output += `### Active Decisions\n`;
				for (const d of decisions) {
					output += `- ${d.decision}\n`;
				}
				output += "\n";
			}

			// Brave recommendation
			output += `---\n\n`;
			if (needsBrave.recommend) {
				output += `⚠️ **BRAVE SEARCH RECOMMENDED:** ${needsBrave.reason}\n`;
				output += `Suggested query: \`${needsBrave.suggestedQuery}\`\n`;
				output += `Call \`mcp__brave-search__brave_web_search\` and add results to agent context.\n`;
			} else {
				output += `✓ Local memory sufficient. Brave search not needed.\n`;
			}

			return {
				content: [{ type: "text", text: output }],
			};
		} catch (err) {
			return {
				content: [
					{
						type: "text",
						text: `Context error: ${err instanceof Error ? err.message : String(err)}`,
					},
				],
				isError: true,
			};
		}
	},
);

/**
 * Detect if Brave web search is needed
 */
function detectBraveNeed(
	task: string,
	localResultCount: number,
): { recommend: boolean; reason: string; suggestedQuery: string } {
	const taskLower = task.toLowerCase();

	// Time-sensitive indicators
	const timeIndicators = [
		"latest",
		"current",
		"recent",
		"new",
		"2025",
		"2026",
		"today",
		"now",
		"updated",
	];
	const hasTimeIndicator = timeIndicators.some((t) => taskLower.includes(t));

	// External knowledge indicators
	const externalIndicators = [
		"documentation",
		"docs",
		"api",
		"how to",
		"best practice",
		"example",
		"tutorial",
		"guide",
		"official",
		"release",
		"version",
		"library",
		"package",
		"framework",
	];
	const needsExternal = externalIndicators.some((t) => taskLower.includes(t));

	// No local results
	const noLocalContext = localResultCount === 0;

	// Extract main topic for suggested query
	const topicMatch = task.match(
		/(?:about|for|with|using|implement|create|build|fix|debug|research|find|get|fetch)\s+(.+?)(?:\.|$)/i,
	);
	const suggestedQuery = topicMatch ? topicMatch[1].trim() : task.slice(0, 50);

	if (hasTimeIndicator) {
		return {
			recommend: true,
			reason: "Task mentions time-sensitive information",
			suggestedQuery: `${suggestedQuery} 2026`,
		};
	}

	if (needsExternal) {
		return {
			recommend: true,
			reason: "Task requires external documentation/knowledge",
			suggestedQuery,
		};
	}

	if (noLocalContext) {
		return {
			recommend: true,
			reason: "No relevant local memory found",
			suggestedQuery,
		};
	}

	return { recommend: false, reason: "", suggestedQuery: "" };
}

// Start server
async function main() {
	const transport = new StdioServerTransport();
	await server.connect(transport);
	console.error("RECALL MCP server running");
}

// Only launch the stdio server when this module is the process entrypoint
// (true for the `recall-mcp` bin → dist/mcp-server.js). When imported — e.g.
// by a test driving the exported `hybridSearch` — `import.meta.main` is false,
// so importing the module never starts a server. (#115)
if (import.meta.main) {
	main().catch(console.error);
}
