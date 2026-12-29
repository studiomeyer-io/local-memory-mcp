/**
 * Entity (Knowledge Graph) tools.
 *
 * Entities are nodes: Person, Project, Company, Tool, Concept, etc.
 * Observations are bi-temporal facts about an entity.
 * Relations are typed, directed edges between entities.
 *
 * v2.0.0+: observations get auto-embedded so memory_search's hybrid mode can
 * surface them via cosine similarity to a natural-language query. Entities
 * themselves are not embedded — they're typically just a name plus a short
 * summary, and the linked observations cover the semantic surface.
 */
import { z } from 'zod';
import { getDb, newId, nowIso, escapeFtsQuery } from '../db/client.js';
import { prepareEmbedding, writeEmbeddingSync, deleteEmbeddings, entityEmbedText } from '../db/vector.js';
import type { ToolResult } from '../lib/types.js';

// ─── entity_create ───────────────────────────────────

export const entityCreateSchema = z.object({
  name: z.string().min(1).max(200),
  entityType: z.string().min(1).max(50),
  summary: z.string().max(2000).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

// v2.3.0: entities are now embedded (name + summary + type) so vector / hybrid
// search over `types: ['entity']` actually returns them. The write is split so
// the sync row-insert stays available for callers that can't await
// (entityCreateInternal) while the public MCP path embeds atomically.
//
// `vec` is the precomputed entity embedding (or null when vec is off / the
// caller chose not to embed). When supplied it is written in the SAME
// transaction as the row INSERT — the F4 atomic pattern shared with
// learn/decide/observe: row + vector commit together or roll back together.
// On the "already exists + new summary" path we refresh the embedding too,
// because the summary is part of the embedded surface.
function entityCreateInternal(
  input: z.infer<typeof entityCreateSchema>,
  vec: Float32Array | null,
): ToolResult {
  const db = getDb();

  // Upsert: if name+type already exists, return existing
  const existing = db
    .prepare('SELECT id FROM entities WHERE name = ? AND entity_type = ?')
    .get(input.name, input.entityType) as { id: string } | undefined;

  if (existing) {
    if (input.summary) {
      const tx = db.transaction(() => {
        db.prepare('UPDATE entities SET summary = ?, updated_at = ? WHERE id = ?').run(
          input.summary,
          nowIso(),
          existing.id
        );
        // Summary changed → the embedded surface changed. Refresh atomically.
        // vec is null when the caller didn't pre-embed (sync entityCreate) — in
        // that case writeEmbeddingSync no-ops and the boot backfill / next
        // observe refreshes it.
        writeEmbeddingSync(db, existing.id, 'entity', vec);
      });
      tx();
    }
    return {
      success: true,
      data: { id: existing.id, action: 'existing' },
      message: `Entity "${input.name}" already exists.`,
    };
  }

  const id = newId();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO entities (id, name, entity_type, summary, confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run(id, input.name, input.entityType, input.summary ?? null, input.confidence ?? 0.7);
    writeEmbeddingSync(db, id, 'entity', vec);
  });
  tx();

  return {
    success: true,
    data: { id, action: 'created' },
    message: `Entity "${input.name}" (${input.entityType}) created.`,
  };
}

/**
 * Synchronous entity create — writes the row (and FTS5 trigger) but does NOT
 * embed, because embedding is async. The boot backfill + the observe path keep
 * such rows reachable via vector search eventually. Kept for callers that need
 * a synchronous result (and the existing test surface that calls it sync).
 */
export function entityCreate(input: z.infer<typeof entityCreateSchema>): ToolResult {
  return entityCreateInternal(input, null);
}

/**
 * Async entity create — the canonical MCP write path (used by the registry and
 * by entityObserve's auto-create). Computes the entity embedding outside the
 * transaction, then commits row + vector atomically. Falls back to the row-only
 * write when vec is unavailable (extension off, embed failure). Same observable
 * result shape as the sync entityCreate.
 */
export async function entityCreateEmbedded(input: z.infer<typeof entityCreateSchema>): Promise<ToolResult> {
  const vec = await prepareEmbedding(entityEmbedText(input.name, input.summary ?? null, input.entityType));
  return entityCreateInternal(input, vec);
}

/**
 * Test-only seam: invoke the internal create-with-precomputed-vector path
 * directly. Lets the atomicity test inject a deliberately-malformed vector to
 * prove the row INSERT rolls back when the embedding write throws. Not part of
 * the public tool surface — production callers use entityCreate /
 * entityCreateEmbedded.
 */
export function entityCreateInternalForTest(
  input: z.infer<typeof entityCreateSchema>,
  vec: Float32Array | null,
): ToolResult {
  return entityCreateInternal(input, vec);
}

// ─── entity_observe ──────────────────────────────────

export const entityObserveSchema = z.object({
  entityId: z.string().max(200).optional(),
  // Same bounds as entityCreateSchema: observe auto-creates the entity.
  entityName: z.string().max(200).optional(),
  entityType: z.string().max(50).optional(),
  content: z.string().min(1).max(5000),
  source: z.string().max(200).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

export async function entityObserve(input: z.infer<typeof entityObserveSchema>): Promise<ToolResult> {
  const db = getDb();

  // Resolve entity id (either by id, or by name+type — create if missing)
  let entityId = input.entityId;
  if (!entityId) {
    if (!input.entityName || !input.entityType) {
      return {
        success: false,
        error: 'entityId OR (entityName AND entityType) required.',
        code: 'MISSING_ENTITY_REF',
      };
    }
    // Use the embedded create so an auto-created entity is vector-searchable
    // too (entityObserve is already async). The observation gets its own
    // embedding below; this embeds the entity name+type surface.
    const created = await entityCreateEmbedded({
      name: input.entityName,
      entityType: input.entityType,
    });
    if (!created.success) return created;
    entityId = (created.data as { id: string }).id;
  }

  // F4 atomic pattern: pre-embed outside the transaction (async), then write
  // observation row + entity timestamp bump + embedding in one sync tx so a
  // crash can't leave an FTS row without a vector or vice versa.
  const id = newId();
  const vec = await prepareEmbedding(input.content);

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO entity_observations (id, entity_id, content, source, confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run(id, entityId, input.content, input.source ?? null, input.confidence ?? 0.7);
    db.prepare('UPDATE entities SET updated_at = ? WHERE id = ?').run(nowIso(), entityId);
    writeEmbeddingSync(db, id, 'observation', vec);
  });
  tx();

  return {
    success: true,
    data: { observationId: id, entityId },
    message: 'Observation saved.',
  };
}

// ─── entity_search ───────────────────────────────────

export const entitySearchSchema = z.object({
  query: z.string().min(1).max(1000),
  entityType: z.string().max(50).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export function entitySearch(input: z.infer<typeof entitySearchSchema>): ToolResult {
  const db = getDb();
  const limit = input.limit ?? 10;

  // FTS5 restricts bm25() to the direct FTS-table context — we can't call it
  // across a JOIN whose join condition uses OR to mix entity + observation
  // rows (SQLite raises "unable to use function bm25 in the requested
  // context"). Splitting into two MATCH-ed subqueries and UNION-ing by
  // entity_id keeps bm25 valid for each leg. Both legs aggregate per entity
  // via MIN(rank) so an entity hit and an observation hit on the same entity
  // collapse to their best score.
  try {
    const fts = escapeFtsQuery(input.query);
    // Push the entityType filter DOWN into each UNION leg so the FTS-ranked
    // intermediate result is already type-filtered. The previous version
    // filtered in the outer SELECT, which means bm25 had to rank every
    // match (all types) before we discarded ~N-1 of them. On a 100k-row
    // store that cut runtime by ~10x for narrow-type queries.
    const typeFilterEntity = input.entityType ? 'AND e.entity_type = ?' : '';
    const typeFilterObs = input.entityType ? 'AND e_obs.entity_type = ?' : '';
    const sql = `
      SELECT e.id, e.name, e.entity_type, e.summary, e.updated_at,
             MIN(ranked.rank) AS rank
      FROM (
        SELECT e.id AS entity_id, bm25(search_fts) AS rank
        FROM search_fts
        JOIN entities e
          ON search_fts.content_id = e.id
         AND search_fts.content_type = 'entity'
        WHERE search_fts MATCH ?
          ${typeFilterEntity}
        UNION ALL
        SELECT obs.entity_id AS entity_id, bm25(search_fts) AS rank
        FROM search_fts
        JOIN entity_observations obs
          ON search_fts.content_id = obs.id
         AND search_fts.content_type = 'observation'
         AND obs.valid_to IS NULL
        JOIN entities e_obs ON e_obs.id = obs.entity_id
        WHERE search_fts MATCH ?
          ${typeFilterObs}
      ) ranked
      JOIN entities e ON e.id = ranked.entity_id
      GROUP BY e.id
      ORDER BY rank
      LIMIT ?
    `;
    const args: unknown[] = [fts];
    if (input.entityType) args.push(input.entityType);
    args.push(fts);
    if (input.entityType) args.push(input.entityType);
    args.push(limit);
    const rows = db.prepare(sql).all(...args);
    return { success: true, data: { results: rows, count: (rows as unknown[]).length } };
  } catch {
    // Fallback: LIKE across name AND summary AND observations. The v1.0.6
    // fallback searched name only, which silently dropped every query whose
    // match was in the summary or an observation — symptom of the old
    // bm25-in-JOIN bug. entityType filter is also pushed to the inner WHERE
    // so the DISTINCT aggregate scans fewer rows.
    const pattern = `%${input.query}%`;
    const typeFilter = input.entityType ? 'AND e.entity_type = ?' : '';
    const sql = `
      SELECT DISTINCT e.id, e.name, e.entity_type, e.summary, e.updated_at
      FROM entities e
      LEFT JOIN entity_observations obs
        ON obs.entity_id = e.id AND obs.valid_to IS NULL
      WHERE (e.name LIKE ? OR e.summary LIKE ? OR obs.content LIKE ?)
        ${typeFilter}
      ORDER BY e.updated_at DESC
      LIMIT ?
    `;
    const args: unknown[] = [pattern, pattern, pattern];
    if (input.entityType) args.push(input.entityType);
    args.push(limit);
    const rows = db.prepare(sql).all(...args);
    return { success: true, data: { results: rows, count: (rows as unknown[]).length } };
  }
}

// ─── entity_open ─────────────────────────────────────

// P3.1 v2.1.0: asOf — bi-temporal point-in-time query. Schema already has
// valid_from + valid_to on entity_observations from day 1, but until v2.1.0
// no tool actually filtered on them. When asOf is provided:
//   - observations are filtered to those whose validity window contains the
//     asOf instant: valid_from <= asOf AND (valid_to IS NULL OR valid_to > asOf).
//   - we wrap both sides through SQLite's `datetime()` function so a caller
//     can pass any format SQLite understands (`2026-04-15`,
//     `2026-04-15 00:00:00`, `2026-04-15T00:00:00`, `…Z`) without us having
//     to parse it.
//   - the asOf parameter is also accepted as a flat date (`2026-04-15`) and
//     SQLite treats that as `2026-04-15 00:00:00` — start of day.
// Use case: "what did I know about Matthias on April 15?" — the LLM reads
// the resulting observation set as the snapshot of belief at that moment.
//
// Validation: Date.parse() is permissive (accepts ISO + many forms). If a
// malformed string slips through, SQLite's datetime() returns NULL and every
// comparison becomes UNKNOWN — no rows surface. That's a benign degradation:
// the LLM sees "no observations at this date" instead of an obscure SQL error.
export const entityOpenSchema = z.object({
  id: z.string().max(200).optional(),
  name: z.string().max(200).optional(),
  entityType: z.string().max(50).optional(),
  asOf: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), {
      message: 'asOf must be a parseable date string (ISO 8601 or SQLite-compatible)',
    })
    .optional(),
});

export function entityOpen(input: z.infer<typeof entityOpenSchema>): ToolResult {
  const db = getDb();

  let entity: {
    id: string;
    name: string;
    entity_type: string;
    summary: string | null;
    created_at: string;
    updated_at: string;
    confidence: number;
  } | undefined;

  if (input.id) {
    entity = db.prepare('SELECT * FROM entities WHERE id = ?').get(input.id) as typeof entity;
  } else if (input.name) {
    const sql = input.entityType
      ? 'SELECT * FROM entities WHERE name = ? AND entity_type = ?'
      : 'SELECT * FROM entities WHERE name = ? LIMIT 1';
    const args = input.entityType ? [input.name, input.entityType] : [input.name];
    entity = db.prepare(sql).get(...args) as typeof entity;
  }

  if (!entity) {
    return { success: false, error: 'Entity not found.', code: 'NOT_FOUND' };
  }

  // P3.1: bi-temporal filter when asOf is provided. Otherwise the legacy
  // "show all live observations" path is preserved.
  let observations: unknown[];
  if (input.asOf) {
    observations = db
      .prepare(
        `SELECT id, content, source, valid_from, valid_to, confidence, created_at
         FROM entity_observations
         WHERE entity_id = ?
           AND datetime(valid_from) <= datetime(?)
           AND (valid_to IS NULL OR datetime(valid_to) > datetime(?))
         ORDER BY datetime(valid_from) DESC`
      )
      .all(entity.id, input.asOf, input.asOf);
  } else {
    observations = db
      .prepare(
        `SELECT id, content, source, valid_from, valid_to, confidence, created_at
         FROM entity_observations
         WHERE entity_id = ? AND valid_to IS NULL
         ORDER BY created_at DESC`
      )
      .all(entity.id);
  }

  const relations = db
    .prepare(
      `SELECT r.relation_type, r.weight, e.id, e.name, e.entity_type, 'out' AS direction
       FROM entity_relations r
       JOIN entities e ON e.id = r.to_entity_id
       WHERE r.from_entity_id = ?
       UNION ALL
       SELECT r.relation_type, r.weight, e.id, e.name, e.entity_type, 'in' AS direction
       FROM entity_relations r
       JOIN entities e ON e.id = r.from_entity_id
       WHERE r.to_entity_id = ?`
    )
    .all(entity.id, entity.id);

  return {
    success: true,
    data: {
      entity,
      observations,
      relations,
      ...(input.asOf ? { asOf: input.asOf } : {}),
    },
  };
}

// ─── entity_relate ───────────────────────────────────

export const entityRelateSchema = z.object({
  fromEntityId: z.string().max(200),
  toEntityId: z.string().max(200),
  relationType: z.string().min(1).max(50),
  weight: z.number().min(0).max(1).optional(),
});

export function entityRelate(input: z.infer<typeof entityRelateSchema>): ToolResult {
  const db = getDb();
  const id = newId();

  try {
    db.prepare(
      `INSERT INTO entity_relations (id, from_entity_id, to_entity_id, relation_type, weight)
       VALUES (?, ?, ?, ?, ?)`
    ).run(id, input.fromEntityId, input.toEntityId, input.relationType, input.weight ?? 1.0);
    return { success: true, data: { id }, message: 'Relation created.' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      return { success: false, error: 'This relation already exists.', code: 'DUPLICATE_RELATION' };
    }
    return { success: false, error: msg, code: 'INSERT_FAILED' };
  }
}

// ─── entity_delete ───────────────────────────────────

export const entityDeleteSchema = z.object({
  id: z.string().max(200),
});

export function entityDelete(input: z.infer<typeof entityDeleteSchema>): ToolResult {
  const db = getDb();
  // Check existence first (compatible with both better-sqlite3 and bun:sqlite)
  const exists = db.prepare('SELECT id FROM entities WHERE id = ?').get(input.id);
  if (!exists) {
    return { success: false, error: 'Entity not found.', code: 'NOT_FOUND' };
  }

  // F3 cascade fix (Critic R1): collect the observation ids attached to this
  // entity BEFORE the FK-cascade removes them, then sweep their embeddings.
  // sqlite-vec's `embeddings` virtual table is not part of the FK graph (vec0
  // doesn't model foreign keys), so the ON DELETE CASCADE on
  // `entity_observations` cleans the FTS row and the source row but leaves
  // ghost vectors. Manual cleanup keeps the vector index in sync.
  const observationIds = (
    db
      .prepare('SELECT id FROM entity_observations WHERE entity_id = ?')
      .all(input.id) as Array<{ id: string }>
  ).map((row) => row.id);

  const tx = db.transaction(() => {
    // The entity carries its own vector too (v2.3.0), not just its observations.
    deleteEmbeddings([input.id, ...observationIds], db);
    db.prepare('DELETE FROM entities WHERE id = ?').run(input.id);
  });
  tx();

  return { success: true, data: { id: input.id }, message: 'Entity and its associated data deleted.' };
}

// ─── observation_supersede (v2.2.0) ──────────────────
//
// The execution arm for the contradiction scanner. memory_contradictions
// (v2.1.0) *surfaces* observation pairs that disagree but had no way to act on
// them — a user who confirmed "fact A is stale, B replaces it" still had to
// drop to raw SQL. This closes the loop with the Zep fact-supersession pattern,
// kept fully local + LLM-free:
//
//   - Set `valid_to` on the older observation so it stops being "live". The row
//     stays in the DB, so an asOf query (`entity_open({asOf})`) still surfaces
//     it as the belief that was current before the cutoff. This is a tombstone,
//     not a delete.
//   - When `supersededById` is given we set the cutoff to the *newer*
//     observation's `valid_from` — the canonical Zep semantics: the old fact
//     was true right up until the new one was recorded. Pass `validTo` to
//     override with an explicit instant; pass neither and we use now().
//   - The embedding is intentionally KEPT (content didn't change). Live
//     `memory_search` no longer surfaces it because v2.2.0 added a
//     `valid_to IS NULL` gate to the observation leg of both the FTS and vector
//     rankers (see search.ts) — so a retired fact disappears from live recall
//     but stays reachable for point-in-time queries. The contradictions
//     scanner already skipped `valid_to`-set rows since v2.1.0.
export const observationSupersedeSchema = z.object({
  observationId: z.string().min(1).max(200),
  supersededById: z.string().min(1).max(200).optional(),
  validTo: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), {
      message: 'validTo must be a parseable date string (ISO 8601 or SQLite-compatible)',
    })
    .optional(),
});

export function observationSupersede(input: z.infer<typeof observationSupersedeSchema>): ToolResult {
  const db = getDb();

  const older = db
    .prepare('SELECT id, entity_id, valid_from, valid_to FROM entity_observations WHERE id = ?')
    .get(input.observationId) as
    | { id: string; entity_id: string; valid_from: string; valid_to: string | null }
    | undefined;

  if (!older) {
    return { success: false, error: 'Observation not found.', code: 'NOT_FOUND' };
  }
  if (older.valid_to !== null) {
    return {
      success: true,
      data: { observationId: older.id, entityId: older.entity_id, action: 'already_superseded', validTo: older.valid_to },
      message: 'Observation was already superseded.',
    };
  }

  // Resolve the cutoff instant.
  let validTo: string;
  if (input.validTo) {
    validTo = input.validTo;
  } else if (input.supersededById) {
    if (input.supersededById === input.observationId) {
      return { success: false, error: 'An observation cannot supersede itself.', code: 'SELF_SUPERSEDE' };
    }
    const newer = db
      .prepare('SELECT id, entity_id, valid_from FROM entity_observations WHERE id = ?')
      .get(input.supersededById) as { id: string; entity_id: string; valid_from: string } | undefined;
    if (!newer) {
      return { success: false, error: 'Superseding observation not found.', code: 'SUPERSEDER_NOT_FOUND' };
    }
    // The superseding fact must belong to the SAME entity — using another
    // entity's observation as the cutoff is semantically meaningless (retiring
    // a fact about project A with a timestamp from a fact about person B).
    if (newer.entity_id !== older.entity_id) {
      return {
        success: false,
        error: 'supersededById belongs to a different entity than observationId.',
        code: 'CROSS_ENTITY_SUPERSEDE',
      };
    }
    validTo = newer.valid_from;
  } else {
    validTo = nowIso();
  }

  db.prepare('UPDATE entity_observations SET valid_to = ? WHERE id = ?').run(validTo, older.id);

  // Soft signal: an inverted window (cutoff at/before the fact's own start)
  // means the observation is never "live" at any instant. Allowed — a user may
  // intentionally retire a fact retroactively — but worth surfacing so it's not
  // a silent surprise in a later asOf query.
  const invertedWindow = Date.parse(validTo) <= Date.parse(older.valid_from);

  return {
    success: true,
    data: {
      observationId: older.id,
      entityId: older.entity_id,
      action: 'superseded',
      validTo,
      ...(input.supersededById ? { supersededById: input.supersededById } : {}),
      ...(invertedWindow
        ? { note: 'validTo is at or before the observation valid_from — it will not be live at any point in time.' }
        : {}),
    },
    message: 'Observation superseded (tombstone set; still reachable via asOf queries).',
  };
}
