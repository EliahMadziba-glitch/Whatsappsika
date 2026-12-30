/**
 * Storage layer with two interchangeable backends.
 *
 *   sqlite    – local development / self-hosting. node:sqlite file in ./data
 *   postgres  – serverless deployments (Supabase). Set DATABASE_URL.
 *
 * Every query in the app is written once, in portable SQL, with `?`
 * placeholders. The Postgres backend rewrites `?` to `$n`. Backend-specific SQL
 * is avoided deliberately:
 *
 *   - no datetime('now')  -> pass an ISO string from nowIso()
 *   - no INSERT OR IGNORE -> INSERT ... ON CONFLICT DO NOTHING (both speak it)
 *   - no ::int casts      -> wrap counts with Number() in JS
 *   - search              -> LOWER(col) LIKE LOWER(?) (case-insensitive in both)
 *   - ids back            -> store.insert(), which uses lastInsertRowid on
 *                            SQLite and RETURNING id on Postgres
 *
 * setExecutor() swaps the low-level driver, which is how the Postgres code path
 * is tested locally against PGlite (a real Postgres, compiled to WASM).
 */

import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(__dirname, '..', 'data');
export const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');

export const nowIso = () => new Date().toISOString();

let backend = null;   // 'sqlite' | 'postgres'
let executor = null;  // { query, exec, run }

export function getBackend() {
  if (!backend) backend = process.env.DATABASE_URL ? 'postgres' : 'sqlite';
  return backend;
}

/** Install a custom driver { query(sql, params), exec(script), run(sql, params) }. */
export function setExecutor(next, label = 'postgres') {
  if (executor?.close) Promise.resolve(executor.close()).catch(() => {});
  executor = next;
  backend = label;
}

/** For tests: force the backend name before the first query. */
export function selectBackend(name) {
  backend = name;
}

const SELECTISH = /^\s*(select|with|values)\b/i;
const RETURNS = /\breturning\b/i;

/** Portable `?` placeholders -> Postgres `$n`. Shared by every Postgres driver. */
function toDollarParams(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

function forSqlite(v) {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

function forPostgres(v) {
  return v === undefined ? null : v;
}

async function ensureSqlite() {
  const { DatabaseSync } = await import('node:sqlite');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const db = new DatabaseSync(path.join(DATA_DIR, 'effy.db'));
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  return {
    async query(sql, params = []) {
      return { rows: db.prepare(sql).all(...params.map(forSqlite)) };
    },
    async run(sql, params = []) {
      const info = db.prepare(sql).run(...params.map(forSqlite));
      return { changes: Number(info.changes), lastId: Number(info.lastInsertRowid) };
    },
    exec: (script) => { db.exec(script); },
    close: () => db.close(),
  };
}

/**
 * Turn any Postgres engine (the `postgres` TCP driver, or PGlite in tests) into
 * a store executor. App SQL uses `?` placeholders, so the translation happens
 * here — once, for every Postgres-backed path — and both the real deployment
 * and the local test run the same statement text.
 */
function asPgExecutor({ query, exec, close }) {
  const params = (list) => (list || []).map(forPostgres);
  // postgres.js resolves to an array of rows (with .count attached), while other
  // Postgres engines resolve to { rows, affectedRows }. Normalise both shapes —
  // guessing wrong here silently turns every generated id into 0.
  const shape = (res) => {
    if (Array.isArray(res)) return { rows: res, affected: Number(res.count ?? res.length) };
    if (res && Array.isArray(res.rows)) return { rows: res.rows, affected: Number(res.affectedRows ?? res.rowCount ?? res.rows.length) };
    return { rows: [], affected: 0 };
  };
  return {
    async query(sql, list = []) {
      const { rows } = shape(await query(toDollarParams(sql), params(list)));
      return { rows };
    },
    async run(sql, list = []) {
      const res = await query(toDollarParams(sql), params(list));
      const { rows, affected } = shape(res);
      return { changes: affected, lastId: rows[0]?.id ?? null };
    },
    exec: (script) => exec(script),
    close,
  };
}

async function ensurePostgres() {
  const { default: postgres } = await import('postgres');
  // The transaction-mode pooler (port 6543) suits short-lived serverless
  // invocations, and it forbids named prepared statements -> prepare: false.
  const sql = postgres(process.env.DATABASE_URL, {
    max: Number(process.env.PG_POOL_MAX || 2),
    prepare: false,
    idle_timeout: 10_000,
    connect_timeout: 15,
    retry: { retries: 1 },
  });
  return asPgExecutor({
    query: async (text, values) => sql.unsafe(text, values),
    exec: async (script) => { await sql.unsafe(script); },
    close: () => sql.end({ timeout: 1 }),
  });
}

/** PGlite (real Postgres compiled to WASM) as a Postgres executor, for tests. */
export function pgliteExecutor(db) {
  return asPgExecutor({
    query: async (text, values) => db.query(text, values),
    exec: async (script) => db.exec(script),
    close: () => db.close(),
  });
}

async function getExecutor() {
  if (executor) return executor;
  const next = getBackend() === 'postgres' ? await ensurePostgres() : await ensureSqlite();
  // Only memoise a driver that actually works, so a transient boot failure
  // (e.g. the database is still starting) can be retried on the next request.
  executor = next;
  return executor;
}

/* ---------------- query helpers used by the rest of the app ---------------- */

export async function all(sql, params = []) {
  const { rows } = await (await getExecutor()).query(sql, params);
  return rows;
}

export async function get(sql, params = []) {
  const rows = await all(sql, params);
  return rows[0] || null;
}

/** Mutation helper. Returns { changes }. */
export async function run(sql, params = []) {
  const ex = await getExecutor();
  if (RETURNS.test(sql) || SELECTISH.test(sql)) {
    const { rows } = await ex.query(sql, params);
    return { changes: rows.length };
  }
  const { changes } = await ex.run(sql, params);
  return { changes };
}

/** INSERT helper that returns the generated id on both backends. */
export async function insert(sql, params = []) {
  const ex = await getExecutor();
  if (getBackend() === 'postgres') {
    // Each driver's query() handles its own placeholder dialect.
    const { rows } = await ex.query(RETURNS.test(sql) ? sql : `${sql} RETURNING id`, params);
    return rows[0] ? Number(rows[0].id) : null;
  }
  const { lastId } = await ex.run(sql, params);
  return Number.isFinite(lastId) && lastId > 0 ? lastId : null;
}

export async function countOf(sql, params = []) {
  const row = await get(sql, params);
  return Number(row?.c ?? 0);
}

export async function initSchema() {
  const { ddl } = await import('./schema.js');
  const ex = await getExecutor();
  await ex.exec(ddl(getBackend()));
}

export async function closeStore() {
  if (executor?.close) await executor.close();
  executor = null;
}

export function imageDir() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  return UPLOAD_DIR;
}
