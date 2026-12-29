/**
 * SQLite Client — better-sqlite3 wrapper with schema bootstrap.
 *
 * Single-user, single-file. The database lives at:
 *   macOS:   ~/Library/Application Support/local-memory-mcp/memory.sqlite
 *   Linux:   ~/.local/share/local-memory-mcp/memory.sqlite
 *   Windows: %APPDATA%\local-memory-mcp\memory.sqlite
 *
 * Override via MEMORY_DB_PATH env var.
 *
 * v2.0.0+: after the FTS5 schema bootstraps we try to load sqlite-vec and
 * apply the embeddings virtual table migration. Both steps are best-effort —
 * failure leaves us in FTS5-only mode but the rest of the server works
 * unchanged.
 */
import Database from 'better-sqlite3';
import { readFileSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir, platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadVecExtension, applyVectorSchema, _resetForTests as resetVectorState } from './vector.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** The app's own data directory (…/local-memory-mcp), ignoring MEMORY_DB_PATH. */
function appDataDir(): string {
  const home = homedir();
  const os = platform();
  return os === 'darwin'
    ? join(home, 'Library', 'Application Support', 'local-memory-mcp')
    : os === 'win32'
      ? join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'local-memory-mcp')
      : join(process.env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'local-memory-mcp');
}

export function getDefaultDbPath(): string {
  if (process.env.MEMORY_DB_PATH) return resolve(process.env.MEMORY_DB_PATH);
  return join(appDataDir(), 'memory.sqlite');
}

/**
 * Keep the memory file private to the current OS user (owner-only).
 *
 * Best effort and POSIX only: a failed chmod (foreign owner, exotic
 * filesystem) must never stop the server from starting. The directory is only
 * tightened when it is the app's own data directory — with MEMORY_DB_PATH the
 * file may live in a project folder or /tmp, and that folder's permissions
 * are not ours to change.
 */
function restrictPermissions(dbPath: string, dir: string): void {
  if (platform() === 'win32') return;
  const chmodQuiet = (target: string, mode: number): void => {
    try {
      if (existsSync(target)) chmodSync(target, mode);
    } catch {
      // best effort
    }
  };
  if (dir === resolve(appDataDir())) chmodQuiet(dir, 0o700);
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) chmodQuiet(file, 0o600);
}

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (dbInstance) return dbInstance;

  const dbPath = getDefaultDbPath();
  const dir = dirname(dbPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  // 10s lock-wait protects us when multiple MCP clients (e.g. Claude Desktop +
  // Claude Code + Cursor sharing the same file) race on the same SQLite.
  // Without this any SQLITE_BUSY short-circuits the request instead of waiting
  // briefly. Bumped from 5s → 10s (v2.2.0): a cold embedding model load on the
  // first write of a session can hold the write lock for several seconds, and
  // 5s was occasionally too tight on slower laptops with two clients attached.
  db.pragma('busy_timeout = 10000');
  // temp_store = MEMORY keeps transient B-trees (sorts, the RRF/asOf ORDER BYs)
  // off disk. Part of the canonical 2026 production pragma set.
  db.pragma('temp_store = MEMORY');
  // Read-path performance for larger stores (v2.2.0). Pure optimisations with
  // no correctness impact and graceful native fallback:
  //   - cache_size = -64000  → 64 MB page cache (negative = KiB). The default
  //     ~2 MB starts evicting hot index pages once a corpus passes a few
  //     thousand rows; 64 MB keeps the FTS5 + vector + asOf indexes resident.
  //   - mmap_size = 128 MB   → memory-mapped reads skip a userspace copy on the
  //     hot search path. SQLite falls back to regular I/O where mmap is
  //     unavailable. Caveat: on a network/FUSE volume mmap is advertised but
  //     can be unreliable (an I/O fault on a mapped page is SIGBUS, not a
  //     catchable error). Acceptable for the local-internal-disk target; set
  //     MEMORY_DB_PATH onto a real local disk if you see SQLITE_IOERR_MMAP.
  db.pragma('cache_size = -64000');
  db.pragma('mmap_size = 134217728');
  // WAL-growth guard (v2.2.0). All auto-checkpoints are PASSIVE and skip while
  // a reader holds the file, so under a write burst (memory_learn_bulk /
  // memory_import sharing the file with a live Claude Desktop reader) the WAL
  // can balloon unbounded. journal_size_limit truncates it back after each
  // checkpoint; wal_autocheckpoint is the default 1000 pages, set explicitly so
  // the intent is on the page. (Research R1.)
  db.pragma('wal_autocheckpoint = 1000');
  db.pragma('journal_size_limit = 67108864');

  // Bootstrap schema — idempotent because of IF NOT EXISTS.
  // NOTE: db.exec() below is better-sqlite3's SQL-string executor
  // (Database.prototype.exec), NOT child_process.exec. No shell is invoked.
  // Some SAST scanners regex-match `.exec(` without import-resolution and
  // mis-flag this as shell command execution. See SECURITY.md.
  const schemaPath = join(__dirname, 'schema.sql');
  const schema = readFileSync(schemaPath, 'utf-8');
  db.exec(schema);

  // v2.0.0+: best-effort sqlite-vec hookup. Both calls return false silently
  // on unsupported platforms — no exception bubbles up to break stdio.
  if (loadVecExtension(db)) {
    applyVectorSchema(db);
  }

  // After the schema bootstrap so the -wal / -shm sidecars already exist.
  restrictPermissions(dbPath, dir);

  dbInstance = db;
  return db;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
  // Reset the module-level vec flag so the next getDb() rebinds the
  // extension against the new connection (test isolation + correctness
  // when a future MCPB run swaps DB files between processes).
  resetVectorState();
}

// ─── Helpers ─────────────────────────────────────────

export function nowIso(): string {
  return new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, '');
}

/**
 * Generate a short ID — we use crypto.randomUUID but keep it as the full UUID
 * for collision safety across millions of records.
 */
export function newId(): string {
  return crypto.randomUUID();
}

/**
 * Escape a user query string for FTS5 MATCH.
 * FTS5 has special operators: " ^ $ + - & | ( ) and treats quotes specially.
 * We wrap each token in double quotes and OR them together so multi-word
 * queries return results that match ANY token. bm25 ranking ensures documents
 * matching more tokens score higher.
 */
export function escapeFtsQuery(query: string): string {
  const tokens = query
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0)
    // Bound the MATCH expression: a query is a handful of words, and every
    // extra OR term is another index probe.
    .slice(0, 64)
    .map((t) => `"${t.replace(/"/g, '""')}"`);
  if (tokens.length === 0) return '""';
  return tokens.join(' OR ');
}
