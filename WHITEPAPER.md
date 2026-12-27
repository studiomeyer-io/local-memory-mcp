# local-memory-mcp — Whitepaper

**Local-first persistent memory for AI agents. One SQLite file, no cloud, no API keys.**

**Version:** 1.0 (covers local-memory-mcp v2.2.0)
**Date:** 2026-06-20
**Repo:** [github.com/studiomeyer-io/local-memory-mcp](https://github.com/studiomeyer-io/local-memory-mcp)
**npm:** `@studiomeyer/local-memory-mcp`
**License (code):** MIT · **License (this paper):** CC BY 4.0

---

## Executive Summary

AI assistants have no memory. Every session starts from zero. In 2026 this is still the biggest unsolved problem in the LLM application layer.

`local-memory-mcp` solves it the boring, durable way: a single SQLite file on your own machine, exposed to any MCP client (Claude Desktop, Claude Code, Cursor, Codex, Continue) over stdio. There is no server to run, no account to create, no API key to manage, and — by design — no network call other than one optional, opt-out model download. Your data never leaves the machine it was created on.

It is not a thin note-taker. Under the hood it is a structured, bi-temporal knowledge graph with hybrid retrieval:

- **25 tools** spanning sessions, learnings, decisions, a typed knowledge graph, lifecycle management, reflection, and portability.
- **Hybrid search** — FTS5/BM25 fused with sqlite-vec cosine similarity via Reciprocal Rank Fusion (RRF, k=60), over multilingual embeddings (DE / EN / ES + 100 more) computed locally.
- **Bi-temporal facts** — every observation carries `valid_from`/`valid_to`, so you can ask "what did I know on date X?" and retire a stale fact without deleting its history.
- **LLM-free cognition** — contradiction detection and reflection run as deterministic heuristics in SQL, so the no-API-key promise holds end to end.

It is MIT-licensed, shipped on npm and as one-click `.mcpb` bundles for macOS, Windows, and Linux, and it is the open, local sibling of the hosted [StudioMeyer Memory](https://memory.studiomeyer.io) service. Section 3 is explicit about where the line between the two sits — and why that line is a feature, not a limitation.

---

## 1. The Problem — AI memory in 2026

### 1.1 Three things all called "memory"

The market sells three very different things under one word. Conflating them compares apples to oranges.

**Layer 1 — static notes.** A markdown file like `CLAUDE.md` or `AGENTS.md`. You write "we use TypeScript strict" and the assistant reads it every session. No algorithm, no embeddings, no cloud. Enough for many solo developers.

**Layer 2 — accumulating notes.** What Claude Code's auto-memory does: the model appends to that same markdown file as it works, a nightly pass consolidates. Local, file-system bound, no semantic retrieval. ChatGPT Memory is the same idea without the edit access.

**Layer 3 — structured memory with a knowledge graph.** Facts as nodes plus edges, with semantic search, confidence, and temporal validity. Solves what layers 1 and 2 cannot. This is the category `local-memory-mcp` competes in — while staying entirely on your machine.

### 1.2 Where a markdown file stops being enough

- **Cross-tool recall** — Claude Code, Cursor, and Codex sharing one memory file on the same machine.
- **Semantic retrieval** — finding "the thing about SSL" even when it was stored as "certbot renewal."
- **Bi-temporality** — what was true when, and what superseded it.
- **Contradiction surfacing** — "I live in Berlin" vs. three weeks later "I live in Hamburg" — not both true at once.
- **A knowledge graph** — people, projects, tools, and the typed relations between them, not a flat blob.

### 1.3 Who this is for

This server is for people who want persistent memory on one machine without an account or API key. Section 4 describes how to move records to another local installation. Section 6.2 compares local and hosted storage.

---

## 2. What local-memory-mcp does

### 2.1 Core functions

**Sessions.** Each conversation can be started and ended; `memory_session_start` loads context from the last few sessions so the assistant resumes where you left off.

**Learnings.** Typed knowledge entries (`pattern`, `mistake`, `insight`, `research`, `architecture`, `infrastructure`, `tool`, `workflow`, `performance`, `security`) with confidence, tags, and an episodic/semantic type that is auto-classified. A gatekeeper prevents duplicates: an exact match bumps a usage counter instead of storing the content twice. Enriching an existing entry is explicit, via `memory_learn_update` against its id, so a write never silently rewrites a row the caller did not name.

**Decisions.** Strategic choices with reasoning and alternatives, so months later you can reconstruct *why* you chose something — not just what.

**Knowledge graph.** Entities (people, projects, companies, tools, concepts) with bi-temporal observations and typed, directed relations. The graph is the structure that a flat note file can never be.

**Contradiction scanner (LLM-free).** Surfaces observation pairs that are semantically close (cosine similarity) but disagree — either by a negation marker (7-language regex) or by a large confidence drift. It flags candidates; the AI client judges. No LLM call, no API key.

**Fact supersession (v2.2).** The execution arm of the scanner: retire a stale observation by setting its `valid_to` tombstone. It drops out of live search and the live entity view but remains reachable through a point-in-time `asOf` query. Invalidate, never delete — the Zep fact-supersession pattern, implemented locally.

**Reflection (LLM-free).** An aggregation pass — most-used learnings, stale candidates, hot entities, open decisions — returned as both structured data and a markdown summary. Stanford's "generative agents" reflection step, minus the model call.

**Portability (v2.2).** `memory_export` / `memory_import` move your whole memory as a versioned JSON envelope (Section 4).

### 2.2 Tool inventory — 25 tools

| Block | Count | Examples |
|---|---|---|
| Sessions | 2 | `session_start`, `session_end` |
| Learnings | 5 | `learn`, `recall`, `learn_archive`, `learn_update`, `learn_bulk` |
| Search | 1 | `search` (hybrid: FTS5 + vector via RRF) |
| Decisions | 1 | `decide` |
| Knowledge graph | 7 | `entity_create/observe/search/open/relate/delete`, `observation_supersede` |
| Cognition (LLM-free) | 2 | `contradictions`, `reflect` |
| Metadata + help | 4 | `insights`, `profile`, `goal`, `guide` |
| Portability | 2 | `export`, `import` |
| Health | 1 | `health` |

Every tool ships MCP annotation hints (`readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`, the last always `false` — the server only ever touches the local file), so a client can decide whether to auto-run a tool or ask for confirmation first.

### 2.3 Architecture

```
MCP Client (Claude Desktop / Claude Code / Cursor / Codex / Continue)
    │  stdio (JSON-RPC) — no network, no port
    ▼
local-memory-mcp  (Node, TypeScript strict)
    │  Tool layer (25 tools, Zod-validated)
    │  Hybrid retrieval (RRF k=60 over BM25 + cosine)
    │  Local embeddings (Transformers.js, multilingual-e5-small)
    │  Gatekeeper · bi-temporal valid_from/valid_to · LLM-free heuristics
    ▼
One SQLite file  (better-sqlite3, WAL)
    - FTS5 (unicode61, accent-folding) — keyword/BM25
    - sqlite-vec vec0 (384-dim) — cosine KNN
    - bi-temporal observations + typed relations
    - lives under your OS data dir; MEMORY_DB_PATH to relocate
```

No daemon, no socket, no container. The server is a stdio subprocess your MCP client spawns; the database is a file you can copy, back up, or delete with `cp` and `rm`.

### 2.4 The search stack

A query runs through two rankers and a fusion step:

1. **FTS5 / BM25** over a unified full-text index (`unicode61 remove_diacritics 2`, so "münchen" matches "munchen"), kept in sync by triggers.
2. **Vector cosine** via sqlite-vec's `vec0` virtual table against locally-computed 384-dim embeddings.
3. **Reciprocal Rank Fusion** (k=60, the canonical constant) merges the two rankings — high recall, multilingual, robust to vocabulary mismatch ("send" finds "publish").

`mode` is selectable: `hybrid` (default), `fts`, or `vector`. If the vector extension can't load on a platform, or the embedding model is disabled, search **transparently degrades to FTS5** and a `notice` field tells the caller it did — so "vector ran and found nothing" is never confused with "vector silently fell back."

### 2.5 Embeddings — local, multilingual, optional

The default model is `Xenova/multilingual-e5-small` (Apache-2.0, 384-dim, q8-quantized to ~30 MB, strong on DE / EN / ES + 100 more), run on the CPU via Transformers.js. It is lazy-loaded on the first embedding call and cached locally; every call after is fully offline. Three modes:

- **Real** (default) — the local model.
- **`MEMORY_EMBED_DISABLED=1`** — no model, FTS5-only. For air-gapped or proxy-restricted machines.
- **`MEMORY_EMBED_MODEL=…`** — point at any alternative feature-extraction model.

Writes embed in one place each, and `memory_learn_bulk` / `memory_import` embed a whole batch in a **single model forward pass** — the throughput-correct way, since `Promise.all` over a CPU-only backend would run sequentially anyway.

### 2.6 Bi-temporal facts + asOf

Observations have carried `valid_from`/`valid_to` since v1. `memory_entity_open({ asOf })` filters to the validity window that contained that instant — the snapshot of belief at a moment in time. v2.2 added an expression index on `(entity_id, datetime(valid_from))` so that query stays fast as an entity accumulates history, and `memory_observation_supersede` to set the `valid_to` cutoff (Section 2.1).

---

## 3. Design principles — the local-first contract

Four invariants define this project. They are what make it trustworthy, and they are deliberately narrower than the hosted product.

1. **Local.** One SQLite file on one machine. No replication, no multi-tenant, no remote state.
2. **No API key, no LLM at runtime.** Cognition (contradictions, reflection, the gatekeeper) is deterministic heuristics in SQL. The only outbound network event the server can produce is the optional, opt-out embedding-model fetch.
3. **Deterministic.** Same input, same output. The mock embedder is a stable hash; the real embedder is fixed given a model version. No sampling in search.
4. **Honest degradation.** If a native piece (sqlite-vec, the model) can't load, the server falls back to FTS5 and says so — it never crashes the client or pretends.

### 3.1 What this is NOT — and why that's on purpose

`local-memory-mcp` intentionally does **not** include:

- **LLM-powered cognition** — no model deciding ADD/UPDATE/DELETE, no episodic→semantic "dreaming," no LLM reranking or agentic multi-hop retrieval.
- **Multi-device sync or a server** — it's one file on one machine.
- **Multi-tenant / team sharing / auth** — single user, no identity layer.

[StudioMeyer Memory](https://github.com/studiomeyer-io/studiomeyer-memory) provides managed storage for teams and multiple devices. Both products have their own storage and import formats.

---

## 4. Moving records between local installations

Use `memory_export` to make a portable copy of your records. For a database backup, use SQLite’s backup facilities. A copy of the main file alone can miss recent writes in the write-ahead log.

**`memory_export`** returns a versioned JSON document (`format` is `studiomeyer-memory-export`, `version` is `1`). It contains learnings, decisions, entities, observations, relations, sessions, the profile and the goal. The destination can compute fresh embeddings from the contents.

**`memory_import`** accepts this document in the `data` field. It adds records without replacing existing rows, so importing the same file twice is safe. The result includes counts for skipped observations and relations whose references could not be resolved.

The [hosted importer](https://github.com/studiomeyer-io/studiomeyer-memory#import) reads chat histories from ChatGPT, Claude, Gemini, GitHub Copilot and Perplexity. It cannot restore a local export. Keep the original file when moving your data.

---

## 5. Install + integration

**Claude Code:**
```bash
claude mcp add memory -- npx -y @studiomeyer/local-memory-mcp
```

**Claude Desktop:** download the one-click `.mcpb` bundle for your OS from the [latest release](https://github.com/studiomeyer-io/local-memory-mcp/releases/latest) and double-click — no JSON, no terminal. Bundles are built per-platform (macOS Intel + Apple Silicon, Windows x64, Linux x64) because `better-sqlite3` ships a native binary; the matching one is inside the bundle.

**Cursor / VS Code / Codex / Continue:** any MCP client that speaks stdio. Point it at `npx -y @studiomeyer/local-memory-mcp`.

Once the tools are available, the assistant uses them on its own — "remember this" calls `memory_learn`, "what do you know about Sarah" calls `memory_entity_search`. For automatic session tracking, wire a SessionStart hook (Claude Code) or just say "load memory" at the start of a conversation.

---

## 6. Comparison

### 6.1 vs. other memory servers

| | local-memory-mcp | Penfield | Official MCP Memory | Mem0 (OSS) | Zep | Letta |
|---|---|---|---|---|---|---|
| Local-first, no API key | **Yes** | No (hosted, account required) | Yes | Self-hosted with local models available | No (Zep, cloud) / Self-hosted with local models possible (Graphiti OSS) | Partial |
| Hybrid BM25 + vector | **Yes (RRF)** | Yes | No | Vector + BM25 and entity scoring where supported | Yes (RRF, optional graph traversal) | File search, hybrid as an optional mod |
| Multilingual local embeddings | **Yes (e5-small)** | Unknown | No | Depends on the embedding model | EN-leaning | Mixed |
| Knowledge graph | Yes | Yes | Triples | Removed from OSS in v3 | Yes | No |
| Bi-temporal asOf + supersession | **Yes** | Unknown | No | No equivalent documented in OSS | Yes | Partial |
| Contradiction scan (LLM-free) | **Yes** | No | No | No equivalent documented in OSS | LLM-driven | No |
| Decision tracking | **Yes** | No | No | No | No | No |
| Portable export/import | **Yes (JSON)** | Unknown | No | API | API | Git repository |
| Storage | SQLite + sqlite-vec | Cloud | JSON file | Configurable vector store | Cloud (Zep) / Neo4j, FalkorDB, Neptune or Relate (Graphiti) | Markdown files in Git |
| Install | `npx` / `.mcpb` | sign-up | `npx` | `pip` or `npm` | sign-up (Zep) / `pip` (Graphiti) | `npm`, `uv` or `pipx` |
| License | MIT | Hosted service | MIT, moving to Apache 2.0 | Apache 2.0 | Apache 2.0 (Graphiti) | Apache 2.0 |

Mem0 sources checked on 20 December 2026 include [Mem0 OSS](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/README.md), [Platform and OSS](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/docs/platform/platform-vs-oss.mdx) and [Dream](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/docs/platform/features/dream.mdx). The table covers the open-source engine. The hosted platform adds graph memory and uses Dream to consolidate records and supersede outdated facts.

Zep is the hosted service. [Graphiti](https://github.com/getzep/graphiti/blob/6a2a9daa06ea75c8e6f3aec362aba04273db78a9/README.md) is its open-source engine. You run Graphiti yourself with your own graph database and a hosted or local LLM. Zep sources checked on 27 December 2026 include [graph search](https://help.getzep.com/searching-the-graph), [Zep vs Graphiti](https://help.getzep.com/zep-vs-graphiti), [the paper](https://arxiv.org/abs/2501.13956) and [pricing](https://www.getzep.com/pricing). Further sources from the same day are [Penfield](https://github.com/penfieldlabs/penfield-mcp/blob/544f5282e2074415b4cacd062a8fcac20882a872/README.md), [Official MCP Memory](https://github.com/modelcontextprotocol/servers/blob/aeb33c4a7f9761f1428760579209344cbb7cb997/src/memory/README.md) and [Letta](https://docs.letta.com/concepts/memfs).

The local server lets you record a decision, retain the previous version of a fact and query an entity as it stood at a given time. These operations run locally without an LLM.

**Benchmarks.** The [hosted LongMemEval sample](https://github.com/studiomeyer-io/studiomeyer-memory#benchmark--longmemeval) used a different database, model and retrieval stack. We have no published LongMemEval result for local-memory-mcp.

### 6.2 vs. StudioMeyer Memory (hosted)

| | local-memory-mcp (this repo) | StudioMeyer Memory (hosted) |
|---|---|---|
| Where | Your machine (SQLite + sqlite-vec) | PostgreSQL on Hetzner in Nuremberg, Germany |
| Tools | 25 | [Depends on profile and permissions](https://github.com/studiomeyer-io/studiomeyer-memory#connect-over-mcp) |
| Processing | Local search and deterministic checks | Server-side processing with model-assisted writes and optional reranking |
| Multi-device / multi-agent | No | Yes |
| Team / multi-tenant | No | Yes |
| Price | Free forever (MIT) | Free tier / paid Pro & Team |

For current quotas and search options by plan, see [StudioMeyer Memory pricing](https://github.com/studiomeyer-io/studiomeyer-memory#pricing).

---

## 7. Security + Privacy

The full threat model is in [SECURITY.md](SECURITY.md). In short:

- **No network code in source.** No HTTP server, no `fetch`, no API calls. The process talks to its parent over stdio only.
- **No shell execution.** Zero `child_process` / `spawn` / `execSync` / `execFile` (verifiable with `grep`; the one `db.exec()` is better-sqlite3's SQL executor, documented as a known SAST false positive).
- **No telemetry.** No analytics, no phone-home, no crash reporting.
- **One opt-out network event.** The first embedding call fetches the model from the Hugging Face Hub over HTTPS, then runs offline forever. `MEMORY_EMBED_DISABLED=1` skips it entirely.
- **v2.2 portability tools add no new surface** — `export`/`import`/`bulk`/`supersede` are pure local SQLite operations with parameterized SQL; the envelope is never interpolated into a query.

Your data lives in one file under your user account. There is no privilege-escalation surface and nothing to leak to a third party.

---

## 8. Roadmap

- **A published local benchmark** — a reproducible LongMemEval (or LoCoMo/ConvoMem) run against the SQLite stack, with config and caveats, so Section 6.1 can carry a real number.
- **Full four-timestamp bi-temporal model** (real-world `valid_at`/`invalid_at` + system-time `created_at`/`expired_at`) plus a `superseded_by` provenance column — pending a proper schema-migration runner.
- **`dry_run` on import** — preview what would be imported/skipped before writing.
- **Envelope field-name alignment** with the emerging Memory-Interchange-Format core, for cheap adapters to/from other systems.
- **An immutable `learnings_history` table** for point-in-time recovery of edited learnings.

These are tracked openly; none ships until it is tested and reviewed.

---

## 9. Limitations + Honesty

- **No published local benchmark yet** (Section 6.1, 8). We will not borrow the hosted server's score.
- **CPU embedding latency.** On a CPU-only machine the first embedding pays the model load, and large batches take real time. The batched-forward-pass path mitigates it, and FTS5-only mode (`MEMORY_EMBED_DISABLED=1`) removes the model entirely if you don't want it.
- **Embeddings are English-leaning.** multilingual-e5-small is genuinely multilingual but EN-trained; very nuanced paraphrase queries in DE/ES are occasionally weaker than EN.
- **No LLM cognition — by design** (Section 3.1). If you want a model deciding what to merge, episodic→semantic consolidation, or agentic multi-hop retrieval, that is the hosted tier.
- **Single machine.** You can transfer a local export between installations. The copies do not sync.

We document this openly because an honest tool is more trustworthy than a marketing wall.

---

## 10. References

- MCP Specification: [modelcontextprotocol.io/specification](https://modelcontextprotocol.io/specification)
- MCP Apps Spec (2026-01-26): [blog.modelcontextprotocol.io](https://blog.modelcontextprotocol.io)
- sqlite-vec: [github.com/asg017/sqlite-vec](https://github.com/asg017/sqlite-vec) (MIT/Apache-2.0)
- multilingual-e5-small: [huggingface.co/intfloat/multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small) (Apache-2.0)
- Transformers.js: [huggingface.co/docs/transformers.js](https://huggingface.co/docs/transformers.js)
- Reciprocal Rank Fusion (hybrid search recipe): [alexgarcia.xyz/sqlite-vec](https://alexgarcia.xyz/sqlite-vec)
- Zep / fact supersession: arXiv 2501.13956
- LongMemEval: arXiv 2410.10813

---

## Contact

- **Email:** hello@studiomeyer.io
- **GitHub:** [studiomeyer-io/local-memory-mcp](https://github.com/studiomeyer-io/local-memory-mcp)
- **Hosted sibling:** [memory.studiomeyer.io](https://memory.studiomeyer.io)

---

*This whitepaper is licensed CC BY 4.0 — share, quote, and reuse with attribution to studiomeyer.io. Covers local-memory-mcp v2.2.0; last updated 2026-06-20.*
