# Recall Benchmarks (Phase 2)

> Status: Suites A (cross-session recall), B (token efficiency), C (precision under noise), E (replay), and F (search latency) are implemented. Suite D is planned. See `.atlas/plans/2026-04-17-mempalace-research-borrow-list.md` for the full Phase 2 design.

## Why this exists

The MemPalace research surfaced a discipline gap: their headline numbers (96.6% R@5, 30x compression) blended retrieval-presence with answer-accuracy, and conflated the vector DB's contribution with the system's spatial metaphor. We do not want to make the same mistake.

This harness exists so every claim Recall makes about persistent memory is traceable to a specific number with a specific methodology.

## Usage

```bash
# Run all available suites
recall benchmark run

# Run a single suite
recall benchmark run B

# Scope to a specific project
recall benchmark run B --project atlas-recall

# List what's available
recall benchmark list
```

Direct invocation also works:

```bash
bun run docs/benchmarks/runner.ts B atlas-recall
```

## Output

Each run writes two files to `docs/benchmarks/results/`:

- `<timestamp>-<suite>.jsonl` — machine-readable result, one JSON object per line. **Source of truth.** Diffable across runs.
- `<timestamp>-<suite>.md` — rendered markdown report for humans.

## Methodology rules (non-negotiable)

1. **No composite scores.** Each suite reports per-metric numbers with explicit units. The reader interprets.
2. **Retrieval-presence and answer-accuracy are reported separately.** They are different things. We don't blend them.
3. **Caveats are part of the result.** Every suite emits a `caveats` array that is rendered alongside the metrics. No "this number means X is good" — let the reader decide.
4. **Baselines are real, not strawmen.** v1 (flat-blob RecallStart) and CLAUDE.md are the relevant comparisons. We don't compare against "no memory at all" to make ourselves look good.
5. **Token estimates are estimates.** We use chars/4 as a proxy. We do NOT call it a token count; we call it a token *estimate*.

## Suites

| ID | Name | Status | What it measures |
|---|---|---|---|
| A | Cross-session recall | **Built** | Whether a later question finds the decision, its session and its source messages; stale, empty, failed and false results; capture and search latency |
| B | Token efficiency | **Built** | Wake-up bundle char/token cost vs v1 baseline and CLAUDE.md |
| C | Precision under noise | **Built** | P@5 / R@5 / MRR@5 + latency p50/p95 at corpus sizes 100 / 1k / 10k / 100k |
| D | Structured-knowledge fidelity | Planned | Supersession correctness, LoA elevation in mixed results |
| E | Replay | **Built** | Help rate and wrong-direction rate of session-start context and search, 1 / 20 / 100 sessions after a decision |
| F | Search latency | **Built** | p50/p95 for the FTS5 / vector / hybrid paths at growing DB sizes (A0 gate for epic #146) |

## Suites A and E methodology — cross-session recall and replay

Suite A answers: **weeks later, does a question find what was decided?** Suite E answers: **at the moment a session needs an earlier decision, did memory help or mislead?**

- **History.** Both play the same synthetic project history (`suites/cross-session-scenario.ts`, seed 47) in a temporary DB. Sessions go through `ingestCaptureText`, the function behind `recall capture`; decisions go through `addDecision` and `supersedeDecision`. No real session content is used, and the user's database and identity file are never opened.
- **Ground truth.** Twelve topics, each decided in one session. Four are later revised, which leaves the old conversation behind as a stale answer. Four further questions ask about things that were never decided.
- **Two forms per question.** Suite A asks each question as keywords and as a sentence, and reports them apart. Queries are written from the topic rather than copied from stored text.
- **Not measured.** Answer accuracy, extraction quality, and the semantic retry that `memory_search` makes when an embedding service is running. A model-graded accuracy metric would have to be reported separately (rule 2).
- **Small sample.** One topic moves a Suite A ratio by 8.3 points. Treat only large differences as real.

## Suite C methodology — precision under noise

Suite C answers one question: **when the database is full of junk, does `search()` still surface the right record?**

- **Corpus.** For each size in the ladder (default 100 / 1,000 / 10,000 / 100,000 records), a synthetic corpus is built in a temporary DB using the real schema (`initDb()`) and the real write paths from `src/lib/memory.ts`, so FTS triggers populate exactly as in production. The user's real DB is never touched.
- **Determinism.** Fixture generation is seeded (mulberry32, default seed 47). The same seed and size produce byte-identical record content, so runs are comparable across machines and over time. Tests assert this.
- **Ground truth.** A fixed set of target records (constant across sizes) carries labels: table, project, and provenance. The rest of the corpus is noise in three roles: near-duplicates of targets (the precision trap), entity-name collisions, and low-signal filler. Noise spans all five searchable tables, including messages.
- **Queries.** Four labeled categories: exact project/name lookup, paraphrased decision lookup, learning/problem lookup, and noisy ambiguous queries. Ambiguous queries carry explicit collision labels (name / project / topic) so failures can be attributed to entity ambiguity vs generic ranking noise.
- **Metrics.** Precision@5, Recall@5, and MRR@5 per corpus size, plus breakdowns by query category, by ground-truth table (`r_at_5_table_*`), and by provenance (`r_at_5_prov_*`). No composite scores, per the methodology rules.
- **Latency.** One unmeasured warmup pass per corpus size, then 5 measured repeats per query on a warm connection; p50/p95 are computed across all measured calls at that size. The report caveats state the protocol and whether the embedding service was available — Suite C exercises the FTS5 keyword path only.
- **Baseline-first.** The first run records an honest baseline; there is no pass/fail threshold. Later regression gating can diff runs against the checked-in baseline JSONL in `docs/benchmarks/results/`.
- **Overrides.** `RECALL_BENCH_C_SIZES` (comma-separated) and `RECALL_BENCH_C_REPEATS` override the corpus ladder and repeat count — used by tests to keep CI fast; leave unset for comparable real runs. `RECALL_BENCH_C_DEDUP=1` runs `recall dedup --execute` (exact + stored-embedding semantic, non-destructive marking) over each corpus between seeding and measurement, so a run can be diffed against the no-dedup baseline (issue #78); default off, so the baseline path is unchanged. `RECALL_BENCH_C_EMBED_BACKFILL=1` (issue #99) additionally backfills embeddings for every dedup-eligible record before that dedup pass — via the real embedding service — so the semantic pass actually runs instead of skipping; it requires `RECALL_BENCH_C_DEDUP=1` and a reachable embedding service (it throws rather than fabricating vectors), and is default off so both the baseline and the #78 exact-only paths are unchanged.

## Suite F methodology — search latency

Suite F answers one question: **how does query latency grow as the DB grows, for each path a search can take?** It is the **A0 verify gate** for the Search-Performance epic (#146 / issue #147): it records a reproducible before/after baseline so the `sqlite-vec` index (#148) and the A1–A4 caches can prove their wins.

- **Measured paths, real primitives.** Each measured path calls the production code, not a reimplementation: `fts` runs `search()` (the FTS5 keyword path); `fts_published_view` times FTS joined to the `published_messages` view (the pre-rewrite first query); `fts_messages_join` times FTS joined to `messages` with the publication and active-generation predicates; `vec` runs the brute-force scan inside `hybridSearch` (SELECT every embedding, decode each BLOB, `cosineSimilarity` in a JS loop, sort, slice — the confirmed O(n) bottleneck); `vec_index` runs sqlite-vec KNN when the extension is available; `hybrid` runs full fusion (`fts` + brute-force `vec` + `reciprocalRankFusion` + vec-only content/provenance resolution); `hybrid_index` runs that same hybrid fusion/content-resolution work with KNN semantic hits from `vecIndexPath`. The two JOIN measurements have no pass/fail millisecond gate.
- **Corpus.** Reuses Suite C's seeded fixture generator (`generateFixtureSpec` / `seedFixture`) at sizes **1,000 / 10,000** by default, built in a temporary DB via `initDb()` and the real write paths. The user's real DB is never touched, and the env override is restored after.
- **Synthetic embeddings, on purpose.** The vector/hybrid paths need stored vectors and a query vector, which production gets from Ollama. To stay deterministic AND dependency-free (CI, no network), Suite F seeds **deterministic synthetic 1024-dim vectors** directly into the `embeddings` table and uses a seeded query vector in place of `embed()`. This isolates the in-process scan/fusion cost the epic optimizes. **It measures latency only, never relevance** — the random vectors make ranking meaningless (relevance is Suite C's job).
- **What's excluded.** The Ollama `embed(query)` network call is deliberately not measured — production hybrid latency additionally pays it per query. Excluding it keeps before/after deltas attributable to the index change, not embedding-service variance.
- **Latency protocol.** One unmeasured warmup pass per size, then 5 measured repeats per query on a warm connection; p50/p95 are computed across all measured calls at that size. Always-emitted samples are `fts_latency_p{50,95}_ms`, `fts_published_view_latency_p{50,95}_ms`, `fts_messages_join_latency_p{50,95}_ms`, `vec_latency_p{50,95}_ms`, `hybrid_latency_p{50,95}_ms`, plus `corpus_records` and `embeddings_indexed` (the brute-force scan size). When sqlite-vec loads on the host, the suite also emits `vec_index_latency_p{50,95}_ms` and `hybrid_index_latency_p{50,95}_ms`; when it does not, those indexed metrics are intentionally absent and the caveats state that brute-force `hybrid_latency_*` is not the KNN-backed SLO path.
- **Baseline-first.** No pass/fail threshold. The epic SLO (≤10 ms ideal / ≤50 ms acceptable) is recorded as a caveat for reference; use `hybrid_index_latency_*` — not brute-force `hybrid_latency_*` — as the indexed hybrid measurement when sqlite-vec is available. Absolute milliseconds are machine-dependent — compare distributions only against runs of this suite on the same host.
- **Overrides.** `RECALL_BENCH_F_SIZES` (comma-separated) and `RECALL_BENCH_F_REPEATS` override the size ladder and repeat count — tests use them to keep CI fast. For the **full growth curve**, run `RECALL_BENCH_F_SIZES=1000,10000,100000 recall benchmark run F`.

## Adding a new suite

1. Create `docs/benchmarks/suites/suite-<id>-<name>.ts` exporting `runSuite<id>(): Promise<SuiteResult>`.
2. Add a case in `docs/benchmarks/runner.ts:dispatchSuite`.
3. Add tests under `tests/benchmarks/`.
4. Update this README.
