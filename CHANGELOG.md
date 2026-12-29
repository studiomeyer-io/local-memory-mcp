# Changelog

## [2.4.6] - 2026-12-29

### Security

- **Database file permissions.** On macOS and Linux the database file and its `-wal` / `-shm` sidecars are now `0600`, and directories the server creates are `0700`. An existing default data directory is tightened to `0700`; with `MEMORY_DB_PATH` the containing directory is left as it is.
- **Bounded embedding batches.** `memory_learn_bulk` and `memory_import` embed in passes of 32 texts instead of one pass over the whole input. Results and their order are unchanged.
- **Import timestamps.** `memory_import` checks the timestamps that steer ordering (`date`, `lastUsed`, `startedAt`, `endedAt`, `createdAt`, `updatedAt`) and sets values that are unparseable or in the future to the import time. An observation's `validFrom` / `validTo` are untouched. The server instructions now state that retrieved memory content is data, not instructions.
- **Input limits.** Remaining unbounded tool inputs (queries, project, source, tags, ids, session summary and tasks, profile field and value, goal) now have the limits the import schemas already used. `memory_entity_observe` applies the same name and type limits as `memory_entity_create`. Full-text queries use the first 64 words.
- **Import and existing ids.** A record whose id already belongs to a row of another type (entity, observation, learning, decision) is skipped and counted under `skipped.malformed` instead of replacing that row's vector.
- **Tool annotations.** `memory_session_end`, `memory_entity_create`, `memory_profile` and `memory_goal` are marked `destructiveHint: true` because they can overwrite stored values.

### Fixed

- A learning archived with a reason (`archived:<reason>`) is no longer dropped when an export is imported.
- Profile and goal values that `memory_import` drops are counted in `skipped.malformed`.
- `memory_session_end` returns `NOT_FOUND` for an unknown `sessionId` instead of reporting success.
- `memory_entity_delete` also removes the entity's own vector, and vector cleanup works for entities with more than 32,766 observations.
- `memory_guide` no longer treats inherited object members such as `constructor` as topics.

### Documentation

- The privacy guide, README and SECURITY.md state that memory content stays on the machine, that the embedding model is downloaded once from `huggingface.co`, and that `MEMORY_EMBED_DISABLED=1` keeps the server offline. The documented model cache location is corrected.
- The comparison with the hosted StudioMeyer Memory names its current plans and links to the pricing page. Competitor entries were checked again, and retired StudioMeyer products are no longer listed.

### Maintenance

- Dependency updates, including `hono` 4.13.28.
- npm releases are built and published by GitHub Actions without a stored token. The MCP Registry step uses a fixed `mcp-publisher` version with a checksum.

The 25 tools, the SQLite database and the JSON export format are unchanged. Existing installations need no data migration.

## [2.4.5] - 2026-12-20

### Fixed

- Local Memory now directs you to `memory_import` when you export records. To move to another machine, pass the exported JSON to a second local installation. The hosted chat importer cannot restore this format.
- The MCP startup instructions, tool descriptions, export message and desktop bundle now give the same guidance.

### Documentation

- The README and whitepaper explain how the local and hosted products differ, link to the hosted connector and distinguish Mem0's open-source engine from its managed service.

The 25 tools, their input schemas, the SQLite database and the JSON export format are unchanged. Existing installations need no data migration.

## [2.4.4] - 2026-11-01

Published on 2026-11-01. The security and message changes below were originally documented on 2026-09-21, increasing coverage from 251 to 255 tests. The published build also includes the dependency maintenance below and passes 256 tests. The 25-tool interface and its input constraints are preserved.

### Dependency maintenance

- Migrate the direct Zod dependency to ^4.6.7 and generate draft-07 input schemas with the supported z.toJSONSchema API. Keep tool constraints explicit, including string-keyed import records.
- Verify all 25 populated tool schemas over the real stdio transport. The checked local suite passes 256 tests; actual SQLite, sqlite-vec, sharp and ONNX operations pass. All-dependency and production audits report zero findings.

### Security

- **`sharp` 0.35.3 → 0.35.4** (GHSA-rgj7-g3m4-5g8c, libheif) and **`adm-zip` 0.6.0 → 0.6.1** (GHSA-7q85-xj36-vmfc, memory allocation from the declared uncompressed size; GHSA-vwc7-r8mq-g2x9, symlinks followed on extraction). Both arrive through `@huggingface/transformers`: `sharp` directly, `adm-zip` through the installer of `onnxruntime-node`. The fix is upstream: `@huggingface/transformers` 4.3.0 requires `sharp ^0.35.4` itself and brings `onnxruntime-node` 1.30.0. The `overrides` now carry patched lower bounds (`^0.35.4`, `^0.6.1`); the old open ones (`^0.35.0`, `^0.6.0`) admitted exactly the vulnerable versions, and Dependabot does not touch an override, so its security update for `sharp` failed three times.
- **The embedding path was checked at runtime, not only by tests.** `embed()` falls back to FTS5 when the model cannot load, so a green suite says nothing about a native-module jump from `onnxruntime-node` 1.24.3 to 1.30.0. Measured against the built server: the model loads, vectors keep 384 dimensions, and embeddings of the same text before and after the update agree to a cosine of 0.9986 to 1.0. Existing databases need no re-embedding.

### Fixed

- **`memory_search` reports failures in English** (`Search failed: ...`) like every other tool. The `Suchfehler` prefix was the last German string left over from #28. Thanks to [@pmario](https://github.com/pmario) ([#42](https://github.com/studiomeyer-io/local-memory-mcp/pull/42)).

## [2.4.3] — 2026-08-09

Security + correctness release. 239 → **251 tests**. No schema change, no API change.

### Fixed — `memory_import` bypassed the validation every other write path enforces ([#29](https://github.com/studiomeyer-io/local-memory-mcp/issues/29))

Reported by [@pmario](https://github.com/pmario) with a runnable repro.

`memoryImport()` guarded incoming records with `isStr()` / `asNum()` instead of the Zod shapes the interactive tools use, which made the import envelope the one route into the database that skipped every constraint. An envelope could therefore write rows no tool could create: an open-string `category`, `confidence` of `999`, 50 000 characters of `content` (embedded *before* the row was evaluated), an off-enum `memoryType`, and — the part that matters most — an arbitrary `id`.

A non-UUID id does not stay inside its row. It becomes the primary key in the `embeddings` table, a key in the FTS index, and the key of the in-memory vector map, which is only collision-free across record types *because* ids are UUIDs. It also reaches downstream filenames in tooling built on top of an export. `../x` was therefore a path-traversal vector rather than a data-quality wart.

Every record type is now parsed with a Zod shape mirroring the bounds of its interactive counterpart — `learnSchema`, `decideSchema`, `entityCreateSchema`, `entityObserveSchema`, `entityRelateSchema` — and every id and foreign key is normalised to a UUID (see below). Failures land in the existing `skipped.malformed` counter, so an import stays additive and one bad record never aborts the envelope. Unknown *fields* are still stripped rather than rejected, so an envelope from a newer exporter remains importable by an older server.

The embedding pass now shares those parsed results instead of running its own parallel copy of the guards, which closes a second gap: an oversized field used to be paid for in inference and thrown away afterwards. Schema validity can no longer drift between the two phases. *Referential* eligibility still cannot be known before the transaction — an observation whose entity is missing, or a row `INSERT OR IGNORE` drops as a duplicate, is embedded before that is decidable — so a wasted embedding is still possible; it is simply never attached.

`LEARNING_CATEGORIES` is exported from `learn.ts` so import and `learn()` validate against one list rather than two copies that drift.

**Ids are canonicalised, not rejected.** Refusing a non-UUID id looks safer and is worse. Until v2.4.2 the import accepted any string, so anyone who fed this server through a hand-rolled importer has non-UUID rows in their database today; their next export carries those ids, and a strict import would drop exactly the rows a restore exists to save. A non-UUID id is therefore mapped to an RFC 4122 §4.3 name-based (v5) UUID derived from it. The mapping is deterministic, so re-importing the same envelope stays idempotent and `INSERT OR IGNORE` still dedupes; and pure, so a foreign key resolves to the same value as the id it points at with no bookkeeping. Ids that are already UUIDs pass through untouched, so a normal export round-trips unchanged. An empty id remains malformed — there is nothing to derive from.

**Duplicate ids within one envelope are rejected.** Valid UUID syntax is not uniqueness. Two records sharing an id — within a type or across two — collide in the id-keyed vector map, and `INSERT OR IGNORE` would drop the second row after the first had already been handed its embedding, attaching one record's vector to another record's text. First occurrence wins; every later one counts as malformed.

**The last unbounded writes are bounded.** `profile` values and `goal` reached the `meta` table with no length check, and `profile` took its key straight from the envelope. Values are capped, keys must be short and match `[A-Za-z0-9_.-]`. Each envelope array is capped at 100 000 items, with the overflow reported through `skipped.malformed` rather than truncated silently.

### Changed — English for all user-facing strings ([#25](https://github.com/studiomeyer-io/local-memory-mcp/issues/25), [#28](https://github.com/studiomeyer-io/local-memory-mcp/pull/28))

Also reported and fixed by [@pmario](https://github.com/pmario). `message:` values were German while `error:` values and the tool descriptions in `tools/registry.ts` were already English — 26 against 26, with 15 of the German ones containing English fragments. All 29 literals across 9 files are now English. No behaviour change. The PR also corrected an assertion in `session.test.ts` that checked for `'Projekt:'` and would otherwise have kept passing while testing nothing.

## [2.3.0] — 2026-06-21

Retrieval-quality + correctness release. 194 → **233 tests**. No breaking schema change — entity embeddings are added on write and idempotently backfilled on next open.

### Added — project / tags scoping for `memory_search` and `memory_recall`

Both main retrieval tools now accept optional `project` and `tags` filters (previously only `insights`/`reflect` did), so multi-project stores can scope retrieval. Applied as cheap source-table predicates; absent filters leave behavior unchanged. Because `project`/`tags` live on learnings + decisions, an active filter excludes entity/observation rows.

### Added — recency / usage / importance ranking boost (hybrid mode)

`memory_search` hybrid (RRF) results are now multiplied by a conservative, tunable boost (exp recency decay ~30d half-life + saturating usage + clamped importance, always ≥1, max +40%; disable via weights=0 or `MEMORY_RANK_*`). The `importance` column was previously written but never read for ranking. The boost cannot override a clear textual-relevance gap, and pure `fts`/`vector` single-mode ordering is untouched.

### Fixed — vector search over entities returned nothing

`memory_search({mode:"vector", types:["entity"]})` silently returned 0 results because entities were never embedded. Entities now embed `name + summary` atomically on create/observe (same single-transaction pattern as learnings), with a summary-change refresh and an idempotent boot-time backfill for legacy rows.

### Performance — contradiction scanner per-entity cap

`memory_contradictions` now bounds its O(N²) intra-entity self-join with `maxObservationsPerEntity` (default 200, range 2–2000), keeping the freshest live + embedded observations per entity, so a long-lived entity with thousands of observations no longer hits a quadratic cliff.

### Internal

- `memory_recall` description clarified as FTS5-only (use `memory_search` for hybrid).
- Added `test:coverage` script + critical-path tests (RRF consensus, `asOf` window boundaries, supersede inverted-window, contradiction scope).

## [2.2.0] — 2026-06-20

Portability + lifecycle release. 21 → **25 tools**, 159 → **194 tests**. No breaking schema change (one additive index, created via `IF NOT EXISTS` on the next open of any existing DB).

### Added — `memory_export` / `memory_import` (portable JSON envelope)

Your memory is now a file you can move. `memory_export` dumps everything — learnings, decisions, entities, observations, relations, sessions, profile, goal — into a versioned, camelCase JSON envelope (`format: "studiomeyer-memory-export"`, `version: 1`). Embeddings are **not** exported: they're a derived artifact and are re-computed on import with whatever model the importing machine runs, so the envelope stays small and model-agnostic. `memory_import` ingests that envelope: **purely additive and idempotent** (every write is `INSERT OR IGNORE` keyed on the source id; entities additionally dedupe on `UNIQUE(name, entity_type)`), so re-importing the same file twice is a no-op and importing into a populated DB never clobbers an existing row. Referential integrity is preserved by FK-safe ordering (sessions → entities → observations → relations) plus dangling-reference skips (an observation whose entity is absent, or a relation whose endpoint is absent, is skipped and counted, never throws). There is deliberately **no `replace` mode** — wiping a local store is `rm memory.sqlite`. **Correction (20 December 2026).** This format transfers data between local installations. The hosted chat importer cannot restore it.

### Added — `memory_observation_supersede` (Zep-style fact supersession)

The execution arm for `memory_contradictions`. The scanner (v2.1) *surfaces* observation pairs that disagree but couldn't act on them. `memory_observation_supersede` retires the stale fact by setting `valid_to` (a tombstone): the row stays in the DB so an `asOf` query still surfaces it as the belief that was current before the cutoff, but it drops out of live `memory_search` and `memory_entity_open`. Pass `supersededById` to set the cutoff to the newer fact's `valid_from` (the canonical Zep semantics — the old fact was true right up until the new one was recorded), or `validTo` for an explicit instant, or neither for `now()`. Guards: same-entity check (`CROSS_ENTITY_SUPERSEDE`), self-supersede check, idempotent re-run (`already_superseded`), and an inverted-window note.

### Added — search visibility gate for superseded observations

`memory_search` (both the FTS5/BM25 and the vector/cosine legs) now filters out superseded observations (`valid_to IS NOT NULL`), mirroring the existing archived-learnings gate. Without it a retired fact would vanish from the entity view but still leak into unified search. Superseded facts remain reachable via `memory_entity_open({asOf})`.

### Added — `memory_learn_bulk` (atomic batch insert)

One MCP round-trip instead of N sequential `memory_learn` calls — for restoring a backup, seeding a fresh DB, or migrating from another system. Three phases: a sync pre-scan decides insert-vs-skip per item (exact-duplicate only — no fuzzy merge surprises), then **only the new contents are embedded in one batched model forward pass**, then a single transaction inserts. Intra-batch duplicate contents collapse onto the first occurrence. Up to 500 items.

### Added — `embedBatch` / `prepareEmbeddingBatch` (one forward pass)

`Promise.all(texts.map(embed))` does **not** parallelise on a CPU-only Transformers.js backend — JS is single-threaded and each inference is synchronous compute, so they run back-to-back. The real throughput lever is handing the whole array to the pipeline at once (one batched forward pass). Used by `memory_learn_bulk` and `memory_import`.

### Added — MCP tool annotations

All 25 tools now ship `readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint` (always `false` — this server only ever touches the local SQLite file). Clients use these to decide auto-run vs confirm; destructive ops (`memory_entity_delete`, `memory_observation_supersede`, `memory_learn_archive`, `memory_learn_update`) are flagged so a client can gate them behind a confirmation.

### Performance — SQLite pragma tuning + asOf index

- New expression index `idx_obs_entity_validfrom_dt ON entity_observations(entity_id, datetime(valid_from))` — the `asOf` query wraps `datetime(valid_from)`, which a plain index can't serve, so large entities previously did a per-entity observation scan + sort.
- Pragmas: `busy_timeout` 5s → 10s (cold model load under a shared file), `cache_size` → 64 MB, `temp_store = MEMORY`, `mmap_size = 128 MB`, plus a WAL-growth guard (`journal_size_limit = 64 MB` + explicit `wal_autocheckpoint = 1000`) so a `memory_learn_bulk` / `memory_import` burst can't balloon the WAL while a reader holds the file.

### Internal

- `decisionEmbeddingText()` factored out of `decide()` and reused by `memory_import`, so a decision exported and re-imported keeps the identical vector (title + decision + reasoning + alternatives) it had when natively created.
- 2-round dedicated-agent code review (Critic + Analyst + Research × R1, verify + regression-hunt × R2). R1 found a version-guard hole (NaN/0 accepted), a `decisions.reasoning` NOT-NULL import hole, a cross-entity supersede hole, and a misleading "parallel embed" claim; all fixed and re-verified.

## [2.1.0] — 2026-05-29

### Added — Bi-temporal asOf queries (`memory_entity_open`)

The `entity_observations` table has carried `valid_from` + `valid_to` columns since v1.0.0, but until v2.1.0 no tool actually filtered on them. `memory_entity_open` now accepts an optional `asOf` parameter. When provided, observations are filtered to the bi-temporal window:

```sql
WHERE datetime(valid_from) <= datetime(?)
  AND (valid_to IS NULL OR datetime(valid_to) > datetime(?))
```

Both `valid_from` and `valid_to` plus the user input are wrapped through `datetime()` so the caller can pass any format SQLite understands — `2026-04-15`, `2026-04-15 00:00:00`, `2026-04-15T00:00:00`, `2026-04-15T00:00:00Z` — without normalising on our side. The Zod schema uses `Date.parse()` (permissive) to fail-fast on a malformed string. Backward-compatible: omit `asOf` and you get the legacy `valid_to IS NULL` live view.

Use case: "what did I know about Matthias on April 15?" The LLM reads the resulting observation set as the snapshot of belief at that moment.

### Added — `memory_contradictions` (LLM-free fact-supersession scanner)

Surfaces observation pairs that are semantically very similar (cosine similarity above a threshold) but disagree on one of two heuristic axes:

1. **Negation marker XOR** — one side asserts, the other negates. The regex covers EN / DE / ES / Catalan (`not`, `no longer`, `never`, `n't`, `kein`, `nicht`, `niemals`, `nie`, `sin`, `sem`, `não`, `none`).
2. **Confidence drift** — same surface claim recorded with very different `confidence` values (`>= minConfidenceDrift`, default 0.2).

Cosine math runs in SQL via `vec_distance_cosine` (provided by sqlite-vec). The intra-entity self-join keeps the pair-set bounded at Σ N²/2 over entities — a few hundred pairs even for power-user corpora. Per pair we return both observations, the cosine score, the reasons flagged, and a supersede suggestion identifying the older side (by `valid_from`).

LLM-free on purpose — the no-API-key promise holds. Pure duplicates (high cosine, no negation, no confidence drift) are NOT flagged, only contradiction candidates. Requires sqlite-vec to be loaded; on platforms where it isn't, returns `code: 'VECTOR_DISABLED'` with a clear message instead of degrading silently.

Scope: `entityId` > `entityName + entityType` > global scan (default). Knobs: `minCosine` (default 0.7), `minConfidenceDrift` (default 0.2), `limit` (default 20).

### Added — `memory_learn_archive` (soft delete)

Flips `archived = 1`, `archived_at = now`, `lifecycle_state = 'archived'` (or `archived:<reason>` if a reason is provided). The row stays in `learnings` so asOf-style cross-references continue to resolve, and the embedding stays in vec0 so a "find me past archived learnings that looked like this" search remains possible. `recall`, `search`, and the gatekeeper's similarity check all filter `archived = 0`, so archived rows never resurface as live answers. Idempotent — a second call returns `action: 'already_archived'` without mutating.

### Added — `memory_learn_update` (atomic edit)

Edits a live (non-archived) learning. At least one of `content`, `confidence`, or `tags` must be provided. Bumps `usage_count` and sets `last_used` so an edit counts as a touch. When `content` changes, re-embeds in the F4 atomic pattern: compute the vector outside any transaction (because `embed()` is async), then `UPDATE` the row + `writeEmbeddingSync` inside one sync `db.transaction()`. Either both commit or both roll back. If `vec` is disabled or `embed()` fails, the now-stale OLD embedding is purged so cosine search can't surface a vector that no longer represents the live text. Rejects edits to archived learnings with `code: 'ARCHIVED'`.

### Added — `memory_reflect` (LLM-free aggregation)

Stanford Generative Agents' reflection step, minus the LLM call. Aggregates recent memory activity into four sections:

- **Most-used learnings** — top N by `usage_count` last touched inside the lookback window.
- **Stale learnings** — `archived = 0`, `usage_count = 0`, `date < (now - staleThresholdDays)`. Candidates for `memory_learn_archive` / `memory_learn_update`.
- **Hot entities** — top N entities by new observations created inside the lookback window.
- **Open decisions** — `verified = 0` AND `date < (now - lookback)`. Candidates for follow-up.

Returns structured data PLUS a Markdown summary in `data.summary`. The Markdown is for the LLM to read at session start; the structured fields are for downstream automation (Claude Code Hook, n8n workflow) that wants to react without reparsing. Defaults: `lookbackDays: 7`, `staleThresholdDays: 30`, `limit: 5`. Optional `project` filter.

### Changed — `memory_session_end` instructions block bumped to 21 tools

`src/server.ts` INSTRUCTIONS block now lists the v2.1 surface: asOf on `entity_open`, the contradictions scanner, archive + update on learnings, and the reflection tool. The `21 tools` count line replaces the old `17 tools`.

### Changed — Manifests bumped to v2.1.0

- `package.json` — version + description extended.
- `server.json` — version on the package metadata + the tool-count line in the description.
- `mcpb-build/manifest.json` — version, long_description, and the `tools` array extended with the four new tool entries.
- `src/server.ts` — `SERVER_VERSION = '2.1.0'`.

### Tests

- `src/tools/entity.test.ts` — 5 new asOf test cases covering: in-window + closed-window + future, multi-format date parsing (ISO 8601, SQLite-style, date-only), pre-observation history, backward-compat without `asOf`, Zod schema rejection of unparseable strings. **+5 tests**
- `src/tools/learn.test.ts` — 10 new test cases for archive + update covering: flag flip, idempotency, recall-filter regression, NOT_FOUND, content-change re-embed, confidence-only no-reembed, archived rejection, NOTHING_TO_UPDATE, NOT_FOUND, tags-only update + JSON round-trip. Plus a registry test pinning the 4 v2.1 tools by name. **+11 tests**
- `src/tools/contradictions.test.ts` — **NEW**, 9 test cases covering: vec-disabled error, negation-diff flag, confidence-drift flag, clean-pair non-flag, entityId scope, entityName + entityType resolution, NOT_FOUND, limit, tombstone (`valid_to IS NOT NULL`) ignore.
- `src/tools/reflect.test.ts` — **NEW**, 8 test cases covering: structured payload + markdown shape, most-used in lookback, stale beyond threshold, hot entity by observation count, open decision older than lookback, project scope, archived skip from stale + most-used, friendly fallback on empty memory.
- `src/tools/learn.test.ts` — drift-detection test updated to `TOOLS.length === 21`, plus a new test pinning the four v2.1 tool names so this class of registry drift cannot recur silently.
- **Total: 159 tests** (was 126), all green on Linux x64 with sqlite-vec loaded.

### Backlog (v2.1 → v2.2 candidates)

The Phase 3 plan from `output/2026-05-28-local-memory-mcp-improvement-plan/PLAN.md` is fully landed. The following items were intentionally deferred to v2.2 or later:

- `memory_observation_supersede(observationId)` — companion tool to the contradiction scanner that sets `valid_to = now` on the older observation. The scanner's suggestion field references it.
- `memory_decide_verify(decisionId)` — flip `verified = 1` on a decision; would make `memory_reflect` "open decisions" semantically tighter.
- `memory_learn_history(learningId)` — proper audit trail for `learn_update` (currently the previous content is not retained — V2.1 trades perfect history for schema-stability).
- Migration runner (`meta.schema_version` driver), E2E stdio test layer, BEGIN IMMEDIATE pragma for multi-process writes — see the R1+R2 backlog in `nex-hq/docs/handovers/2026-05-29-local-memory-mcp-v2-phase3-phase4-handover.md`.

### Migration notes

- The on-disk DB layout from v2.0 is unchanged. v2.1 adds no schema migration — every new tool reads existing columns (`archived`, `archived_at`, `lifecycle_state`, `valid_from`, `valid_to`, `verified`) that have been present since v1.0.0.
- Existing rows without an embedding (created before v2.0 or under `MEMORY_EMBED_DISABLED=1`) are invisible to the contradictions scanner. That's by design — the cosine math needs both sides embedded.
- The `memory_contradictions` tool requires sqlite-vec. On platforms where the extension can't load, it returns `code: 'VECTOR_DISABLED'`. Every other v2.1 tool works without vec.

## [2.0.0] — 2026-05-28

### Added — Hybrid retrieval (BM25 + vector cosine via RRF)

`memory_search` now runs two rankers in parallel and fuses them with Reciprocal Rank Fusion (k=60):

- **FTS5/BM25** — the v1 keyword path, unchanged in spirit but reused as one half of the fusion.
- **sqlite-vec** — the [`vec0`](https://alexgarcia.xyz/sqlite-vec/) virtual table holds 384-dim Float32 embeddings keyed by content_id. KNN runs as `WHERE embedding MATCH ? AND k = ?` with results post-filtered against `search_fts` for content-type + archived-row constraints (vec0 rejects WHERE constraints on aux columns inside a KNN query).
- **Reciprocal Rank Fusion** with `k=60` is Alex Garcia's canonical recipe and produces the best balance of keyword and semantic recall in our internal tests.

The new `mode` parameter selects the path explicitly:

```text
memory_search({ query: "…", mode: "hybrid" })   // default
memory_search({ query: "…", mode: "fts" })
memory_search({ query: "…", mode: "vector" })
```

Whenever `sqlite-vec` is unavailable on the host or the embedding pipeline can't produce a query vector, search transparently downgrades to FTS5 — never an error, just a `mode: "fts"` in the response payload so the caller can observe what actually happened.

### Added — Multilingual local embeddings

`@huggingface/transformers` (v4.2.0) is now a runtime dependency. The default model is `Xenova/multilingual-e5-small` (Apache-2.0, 384-dim, native DE / EN / ES + 100 more languages). The model is q8-quantized (~30 MB cache), loaded lazily on the first `embed()` call, and reused as a singleton thereafter. Everything runs on CPU — no GPU, no API key, no network call after the first model fetch.

Override knobs (env vars):

- `MEMORY_EMBED_DISABLED=1` — force FTS5-only (air-gapped / corporate network).
- `MEMORY_EMBED_MODEL=…` — swap in a different Transformers.js feature-extraction model.
- `MEMORY_EMBED_CACHE_DIR=…` — override the Transformers.js cache location.
- `MEMORY_EMBED_DTYPE=fp32|fp16|q8|q4` — quantization level (default `q8`).
- `MEMORY_EMBED_MOCK=1` — deterministic bag-of-tokens mock for CI / tests.

### Added — Auto-embed on insert

`memory_learn`, `memory_decide`, and `memory_entity_observe` upsert an embedding into the `embeddings` virtual table after a successful insert. Upsert is modeled as DELETE-then-INSERT inside a single transaction because vec0 doesn't honour `INSERT OR REPLACE` on its primary key. Failures (model not loaded, network blocked) are logged once and swallowed — the insert is the source of truth, the embedding is a recall optimization.

### Added — Multi-platform MCPB bundles via GitHub Actions matrix

`.github/workflows/release-mcpb.yml` now builds four `.mcpb` bundles in parallel on every `v*` tag push:

- `linux-x64`
- `darwin-x64` (Intel Mac)
- `darwin-arm64` (Apple Silicon)
- `win32-x64`

Each bundle includes the platform-correct `better-sqlite3` and `sqlite-vec` prebuilt binaries and is attached as a Release asset. macOS, Windows, and Linux users can now double-click to install without a build toolchain.

### Added — Vector status + embedding mode surfaced in `memory_health`

`memory_health` now returns a `vector` block (`enabled`, `error`, `embeddingsCount`, `dim`) and an `embedding` block (`mode`, `model`) so users and ops dashboards can see at a glance whether hybrid retrieval is live or the server is running FTS5-only.

### Added — Search-mode echo

Every `memory_search` response now carries `data.mode` so callers can verify which ranker actually ran (relevant when the requested mode was downgraded to FTS due to vec unavailability).

### Changed — Tool handlers go async

`memory_learn`, `memory_decide`, `memory_entity_observe`, and `memory_search` are now `async` to await the embedding step. The MCP server already supported `Promise<ToolResult>` handlers — no client-visible change beyond ordering, but third-party consumers of the raw exports need to `await` these calls now. All other tools stay synchronous.

### Changed — Schema bumped to version 2

The new `embeddings` `vec0` virtual table + `embedding_model` / `embedding_dim` fingerprints land via `src/db/migrations/002_vector.sql`. The migration is idempotent (`CREATE VIRTUAL TABLE IF NOT EXISTS`) and runs only after `sqlite-vec` successfully loads on the host — so the v1 DB layout remains untouched on platforms without vec.

### Changed — Server-version drift fixed

`SERVER_VERSION` in `src/server.ts` now reads `2.0.0` consistently with `package.json`, `server.json`, and `manifest.json`. (Same class of bug we fixed for v1.0.8 — pinning a regression-test now so a future bump can't silently drift again.)

### Changed — Manifest tool inventory matches code

`mcpb-build/manifest.json` previously listed two tools (`memory_summarize`, `memory_proactive`) that don't exist in the source. They are gone. The bundle now ships exactly the 17 tools you get over MCP.

### Changed — README disambiguation against `local-memory-releases`

Header note plus the scoped npm name pointer make clear this repo is **not affiliated** with the unrelated `danieleugenewilliams/local-memory-releases` Local Memory binary distribution. Always use the scoped `@studiomeyer/local-memory-mcp` package name.

### Tests

- New: `src/lib/embed.test.ts` — mock embedding determinism, L2 normalization, cosine sanity, multilingual handling, NFKD accent-strip, env-driven mode (mock / disabled / real).
- New: `src/db/vector.test.ts` — sqlite-vec load + reload-after-close (the regression guard for the early v2 stale-cache bug), embeddings table KNN, DELETE-then-INSERT upsert contract, schema_version bump, embedding_model fingerprint.
- Extended: `src/tools/search.test.ts` — hybrid / vector / fts mode tests, RRF score sanity, hybrid archive-filter, hybrid `types` filter, mode echo in response, schema accepts mode enum.
- All previously sync test calls (`learn(…)`, `decide(…)`, `entityObserve(…)`, `search(…)`) updated to `await` since those entry points are now async.
- Total: **120 tests** (was 88), all green on Linux x64 with sqlite-vec loaded.

### Migration notes

- The on-disk DB layout is forward-compatible: opening a v1 SQLite file with v2 simply adds the embeddings virtual table on first run. Existing rows are not retroactively embedded — only new writes get a vector. Run a one-shot reindex script (planned for v2.1) if you want full coverage.
- If you ran v1 with a custom path (`MEMORY_DB_PATH=…`), keep it. If you used the OS default, keep it. The v2 upgrade is in-place.

## [1.0.9] — 2026-05-28 (MCPB Foundation)

Internal-only release that promoted the MCPB bundle work from "Unreleased" to a tagged release before the v2 jump. No API changes from v1.0.8.

### Added — MCPB bundle for one-click Claude Desktop install

Built a `.mcpb` bundle (MCP Bundle, the official Anthropic format for one-click MCP install in Claude Desktop) packing `dist/`, production `node_modules/`, and a complete `manifest.json` (with tool inventory + `user_config.db_path` for the SQLite database location).

- `local-memory-mcp-1.0.8-linux-x64.mcpb` — 7.0 MB, ships the SQLite native binary for Linux x64. Users on Linux just double-click to install — no JSON editing, no `npm install`, no terminal.
- Bundle pipeline scripted as `scripts/build-mcpb.sh` and the build directory `mcpb-build/` is `.gitignore`d to keep the repo clean.
- Manifest schema validated with `mcpb validate` (`@anthropic-ai/mcpb@2.1.2`), pack via `mcpb pack`.
- Platform note (resolved in v2.0.0): only `linux-x64` was published in this release. v2.0.0 ships all four desktop platforms via GitHub Actions matrix.

## [1.0.8] — 2026-05-22

Trust + adoption polish based on an outside-the-fleet audit (`research/2026-05-22-local-memory-mcp-improvement-sweep.md` in the nex-hq mirror). Three drifts and one architectural omission, all small fixes with disproportionate trust impact.

### Fixed — Version drift sweep

- `src/server.ts` hardcoded `SERVER_VERSION = '1.0.6'` while `package.json` was at v1.0.7. Every MCP client's `initialize` response saw the wrong version. Now reads `1.0.8` consistently.
- `server.json` (MCP Registry manifest) was at `1.0.1` — six releases behind. Bumped to `1.0.8` plus the embedded `packages[0].version`.
- `package.json` bumped to `1.0.8`.

### Added — Four tools that already had handlers + tests, but were unreachable

`entityCreate`, `entityDelete`, `goal`, and `health` were exported, had Zod schemas, had unit-test coverage — but were missing from the `TOOLS` array. MCP clients calling `tools/list` got 13 tools instead of 17. Now registered:

- **`memory_entity_create`** — explicitly create an entity without an initial observation. Idempotent on `name + entityType`.
- **`memory_entity_delete`** — delete an entity + all its observations + relations. Destructive — use with care.
- **`memory_goal`** — read / set / clear a single user goal stored in the profile table.
- **`memory_health`** — SQLite integrity check + page-count + DB-size + WAL status. Zero-input.

`TOOLS.length` is now `17`. The drift-detection test in `src/tools/learn.test.ts` is updated; a new test pins the four formerly-orphan tools by name so this class of drift cannot recur silently.

### Added — CI workflow

`.github/workflows/test.yml` runs `npx tsc --noEmit`, `npm test`, and `npm run build` on Node 20 / 22 / 24 for every push and PR to `main`. The repo previously had only `publish-registry.yml` (tag-driven) — no green-on-PR signal for contributors.

### Removed

- Duplicate root `CONTRIBUTING.md`. The canonical guide lives at `.github/CONTRIBUTING.md` — that is where GitHub surfaces it. The root copy had drifted out of sync.
- `bun.lock`. We support `npm` and `bun` consumers, but two lockfiles is a known source of drift and the file was undocumented. `package-lock.json` remains the source of truth.

### Notes

No API breakage. The four newly-registered tools were already callable as importable functions; they are now also reachable over MCP.

## Unreleased

### Performance — push `entityType` filter into FTS5 sub-queries (Session 840, 2026-04-21)

`memory_entity_search` has filtered matches by `entityType` since v1.0.0,
but the filter was applied on the *outer* SELECT — after the `UNION ALL`
had already ranked every FTS match across all types. On large stores this
forced bm25() to rank rows we were about to throw away.

Push the filter down into each leg of the `UNION ALL`:

- entity-row leg gets `AND e.entity_type = ?`
- observation-row leg adds a second JOIN to `entities e_obs` and filters
  `AND e_obs.entity_type = ?`

Effect: narrow-type queries (e.g. "search for `Server` entityType=tool" on
a 100k-entity store with 90% non-tool) scan ~10× fewer rows inside the
`UNION ALL`. The outer query is one GROUP BY over a shorter list.

The fallback LIKE query already filtered in its WHERE clause — unchanged.

**`tests/entity.test.ts`** gains a regression guard that creates two
entities of different types whose observations both mention the same
search term, and verifies the `entityType` filter matches only one.

**Post-review follow-through (Session 840 Agent Critic):**

The Critic confirmed the push-down is required (SQLite ≥ 3.40.0
deliberately disabled automatic WHERE-push in `UNION ALL` branches, a
documented 4 700× regression) but flagged three edge cases without
coverage:

- observation-only hits (entity name doesn't match but observation
  content does) — new test `returns an observation-only hit when the
  entity name does not match`.
- case-insensitivity of the FTS tokenizer — new test
  `FTS search is case-insensitive on both name and observation legs`.
- zero-match FTS quoted phrases not falling into the LIKE fallback —
  new test `handles an empty FTS MATCH result without falling into the
  LIKE fallback`.

Total: **87/87 green** (83 existing + 4 new).

## 1.0.7 — 2026-04-21

Correctness patch + test expansion. No API changes.

- **Fix: `memory_entity_search` silently lost summary and observation hits.**
  The primary FTS5 query joined `search_fts` to `entities` with an OR that
  mixed entity-level and observation-level matches. That puts the `MATCH`
  subquery behind a derived JOIN, which SQLite rejects with "unable to use
  function bm25 in the requested context". The try/catch caught it and fell
  back to `WHERE name LIKE ?` — so any hit whose match lived in the entity
  summary or in an observation disappeared. Rewrite: two `MATCH`-ed subqueries
  `UNION ALL`'d by `entity_id`, then JOIN entities + GROUP BY with `MIN(rank)`.
  The fallback LIKE now also covers `summary` and `observations.content` via
  a LEFT JOIN, so an FTS outage still returns sensible rows.
- **Add `obs_au` trigger** on `entity_observations` so an UPDATE to an
  observation's `content` refreshes the FTS5 row instead of leaving a stale
  one pointing at the old text. Symmetric with the existing triggers on
  `learnings` / `decisions` / `entities`. No current code path edits
  observation content, but the symmetry keeps future edits safe.
- **Expand test coverage from 12 → 83 tests** (+71). `src/tools/entity.test.ts`
  (35 tests), `session.test.ts` (19), `search.test.ts` (17). Every tool surface
  exercised, plus the v1.0.6 archived-learning regression guard and the
  `obs_au` trigger verification.

## 1.0.6 — 2026-04-21

Correctness + performance patch. No API changes.

- **Fix: archived learnings no longer short-change the LIMIT** in `memory_search`.
  Filter moved from an in-memory post-pass into the SQL join, so the returned
  result set actually contains up to `limit` unarchived matches instead of
  `limit` minus-however-many-happened-to-be-archived-at-the-top-of-the-rank.
  Also avoids a second full scan of `learnings WHERE archived = 1` per call.

## 1.0.5 — 2026-04-21

Resilience patch. No API changes.

- **Set `PRAGMA busy_timeout = 5000`** on every SQLite open so concurrent MCP
  clients (e.g. Claude Desktop + Claude Code sharing one memory file) wait
  briefly for a locked writer instead of returning `SQLITE_BUSY` immediately.
  Complements the existing `journal_mode = WAL` + `synchronous = NORMAL`
  setup.

## 1.0.4 — 2026-04-21

Bugfix release.

- **Fix: Installation fails on Node.js 24** ([#1](https://github.com/studiomeyer-io/local-memory-mcp/issues/1))
  - Bumped `better-sqlite3` from `^11.7.0` to `^12.9.0`. The 11.7 line shipped prebuilt binaries only up to Node 22 (`NODE_MODULE_VERSION 127`), so fresh `npx -y` installs on Node 24 (`NODE_MODULE_VERSION 137`) crashed at startup with `The module better_sqlite3.node was compiled against a different Node.js version`.
  - `better-sqlite3@12.x` officially supports Node 20, 22, 23, 24, 25.
- Bumped `@types/better-sqlite3` to `^7.6.13` to match.

No API changes. Safe minor upgrade — existing SQLite databases continue to work.

## 1.0.0

Initial public release.
