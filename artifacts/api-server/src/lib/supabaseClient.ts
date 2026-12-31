import { collectPaginatedRows } from "./supabasePagination.mjs";
/**
 * supabaseClient.ts — Supabase REST API with PostgreSQL fallback
 *
 * When SUPABASE_URL + SUPABASE_SERVICE_KEY are set, uses Supabase REST API.
 * Otherwise, falls back to direct PostgreSQL queries via DATABASE_URL.
 */

import pg from "pg";

const { Pool } = pg;

let _pool: pg.Pool | null = null;
// Device linking and push delivery tables live in the VPS PostgreSQL database
// when their Supabase migration has not been applied. Once a table returns 404
// from PostgREST (or is known to live in PG), route directly to PostgreSQL so
// background workers do not log 404 PGRST205 on every cycle.
const DEVICE_STORAGE_TABLES = new Set(["device_link_codes", "linked_devices", "mobile_push_tokens", "mobile_push_deliveries", "mobile_episode_alerts"]);
// Ephemeral/high-volume cache tables always live in the persistent local VPS PostgreSQL DB
// to avoid burning Supabase egress bandwidth (e.g. 42 KB subtitle payloads on every episode).
const LOCAL_PG_CACHE_TABLES = new Set([
  "source_cache",
  "cdn_cache",
  "subtitle_cache",
  "translations_cache",
  "anime_meta_cache",
  "anime_poster_cache",
]);
const pgOnlyDeviceTables = new Set<string>();
// حسابات نوفا فيلم منفصلة كلياً: جداولها في PostgreSQL المحلي فقط،
// بينما حسابات أنمي نوفا في Supabase. لا يلتقي النطاقان في جدول واحد.
export const FILM_LOCAL_TABLES = new Set([
  "film_users",
  "film_pending_verifications",
  "film_favorites",
  "film_watch_history",
  "film_watch_progress",
  "film_comments",
  "film_comment_likes",
]);

// Short-TTL read cache for hot Supabase tables — immediately invalidated on any write to that table.
const READ_CACHE_TTL_MS: Record<string, number> = {
  users: 45_000,
  comments: 20_000,
  app_config: 45_000,
  notifications: 60_000,
};
const READ_CACHE_MAX_ENTRIES = 500;
const tableReadCache = new Map<string, { table: string; expiresAt: number; data: any[] }>();

function getReadCacheKey(table: string, filters: Record<string, any>, opts: Record<string, any>): string {
  return `${table}::${JSON.stringify(filters)}::${opts.select || "*"}::${opts.limit || ""}::${opts.offset || ""}`;
}

export function invalidateTableReadCache(table: string): void {
  if (!READ_CACHE_TTL_MS[table]) return;
  for (const [k, v] of tableReadCache.entries()) {
    if (v.table === table) tableReadCache.delete(k);
  }
}

function shouldUseSupabaseForTable(table: string): boolean {
  if (FILM_LOCAL_TABLES.has(table)) return false;
  if (!isSupabaseReady()) return false;
  if (LOCAL_PG_CACHE_TABLES.has(table) && isPgReady()) return false;
  if (pgOnlyDeviceTables.has(table) && isPgReady()) return false;
  return true;
}

function getPool(): pg.Pool {
  if (!_pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL not set and Supabase not configured");
    _pool = new Pool({ connectionString: url, max: 20, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 });
  }
  return _pool;
}

let _deviceStorageSchemaPromise: Promise<void> | null = null;

/**
 * Device-link tables may temporarily live in the VPS PostgreSQL fallback
 * while the Supabase schema is being rolled out. Create them lazily as a
 * last-mile safeguard for an older process that missed startup migration.
 */
async function ensureDeviceStorageSchema(): Promise<void> {
  if (!isPgReady()) return;
  if (!_deviceStorageSchemaPromise) {
    _deviceStorageSchemaPromise = (async () => {
      await getPool().query(`
        CREATE TABLE IF NOT EXISTS device_link_codes (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL,
          code_hash TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          claimed_at TIMESTAMPTZ,
          claimed_device_id TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_device_link_codes_hash_active
          ON device_link_codes(code_hash, claimed_at, expires_at);
        CREATE INDEX IF NOT EXISTS idx_device_link_codes_user_active
          ON device_link_codes(user_id, claimed_at, expires_at);
        -- Device-link identity belongs to Supabase when Supabase is enabled.
        -- Do not enforce a foreign key against a different local users table
        -- when these operational tables are using the PostgreSQL fallback.
        ALTER TABLE device_link_codes
          DROP CONSTRAINT IF EXISTS device_link_codes_user_id_fkey;
        CREATE TABLE IF NOT EXISTS linked_devices (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL,
          device_id TEXT NOT NULL,
          device_name TEXT NOT NULL DEFAULT 'Android TV',
          platform TEXT NOT NULL DEFAULT 'android-tv',
          linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          revoked_at TIMESTAMPTZ,
          UNIQUE(user_id, device_id)
        );
        CREATE INDEX IF NOT EXISTS idx_linked_devices_user_active
          ON linked_devices(user_id, revoked_at, linked_at DESC);
        ALTER TABLE linked_devices
          DROP CONSTRAINT IF EXISTS linked_devices_user_id_fkey;
        CREATE TABLE IF NOT EXISTS mobile_push_tokens (
          token TEXT PRIMARY KEY,
          user_id UUID,
          platform TEXT NOT NULL DEFAULT 'android',
          app_version TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          disabled_at TIMESTAMPTZ
        );
        ALTER TABLE mobile_push_tokens ADD COLUMN IF NOT EXISTS user_id UUID;
        ALTER TABLE mobile_push_tokens ADD COLUMN IF NOT EXISTS channel_id TEXT;
        CREATE INDEX IF NOT EXISTS idx_mobile_push_tokens_active
          ON mobile_push_tokens(disabled_at, last_seen_at DESC);
        CREATE INDEX IF NOT EXISTS idx_mobile_push_tokens_user_active
          ON mobile_push_tokens(user_id, disabled_at);
        CREATE TABLE IF NOT EXISTS mobile_push_deliveries (
          id BIGSERIAL PRIMARY KEY,
          event_key TEXT NOT NULL,
          token TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'queued'
            CHECK (status IN ('queued', 'retry', 'ticket_pending', 'sent', 'invalid_token', 'failed')),
          attempts INTEGER NOT NULL DEFAULT 0,
          next_attempt_at TIMESTAMPTZ,
          ticket_id TEXT,
          last_error TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE(event_key, token)
        );
        CREATE INDEX IF NOT EXISTS idx_mobile_push_deliveries_due
          ON mobile_push_deliveries(status, next_attempt_at);
        CREATE TABLE IF NOT EXISTS mobile_episode_alerts (
          id BIGSERIAL PRIMARY KEY,
          token TEXT NOT NULL,
          user_id UUID,
          content_kind TEXT NOT NULL,
          content_key TEXT NOT NULL,
          anime_id INTEGER,
          title TEXT NOT NULL,
          title_ar TEXT,
          normalized_title TEXT NOT NULL DEFAULT '',
          poster_url TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE(token, content_kind, content_key)
        );
        CREATE INDEX IF NOT EXISTS idx_mobile_episode_alerts_anime_id
          ON mobile_episode_alerts(anime_id) WHERE anime_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_mobile_episode_alerts_kind_key
          ON mobile_episode_alerts(content_kind, content_key);
        CREATE INDEX IF NOT EXISTS idx_mobile_episode_alerts_norm_title
          ON mobile_episode_alerts(normalized_title);
        CREATE INDEX IF NOT EXISTS idx_mobile_episode_alerts_token
          ON mobile_episode_alerts(token);
      `);
    })().catch(error => {
      _deviceStorageSchemaPromise = null;
      throw error;
    });
  }
  await _deviceStorageSchemaPromise;
}

export function isSupabaseReady(): boolean {
  return !!(process.env.SUPABASE_URL && (process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY));
}

function isPgReady(): boolean {
  return !!process.env.DATABASE_URL;
}

// ── Supabase helpers ───────────────────────────────────────────────────────

function getSbUrl(): string {
  const u = process.env.SUPABASE_URL;
  if (!u) throw new Error("SUPABASE_URL not set");
  return u.replace(/\/$/, "");
}

function getSbKey(): string {
  const k = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!k) throw new Error("SUPABASE_SERVICE_KEY not set");
  return k;
}

function sbHeaders(): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "apikey": getSbKey(),
    "Authorization": `Bearer ${getSbKey()}`,
    "Prefer": "return=representation",
  };
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) {
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    }
  }
  return parts.length ? "?" + parts.join("&") : "";
}

// ── PostgreSQL fallback helpers ────────────────────────────────────────────

/**
 * Parse Supabase-style filter strings like "eq.value", "lt.123", "gte.5"
 * into SQL conditions.
 */
function parseFilter(col: string, val: string): { sql: string; value: any } {
  const dotIdx = val.indexOf(".");
  if (dotIdx === -1) return { sql: `"${col}" = $?`, value: val };

  const op = val.slice(0, dotIdx);
  const raw = val.slice(dotIdx + 1);

  const opMap: Record<string, string> = {
    eq: "=", neq: "!=", lt: "<", lte: "<=", gt: ">", gte: ">=",
    like: "LIKE", ilike: "ILIKE",
  };

  if (op === "cs") {
    try {
      return { sql: `"${col}" @> $?::jsonb`, value: JSON.stringify(JSON.parse(raw)) };
    } catch {
      return { sql: "FALSE", value: undefined };
    }
  }

  if (op === "is") {
    if (raw === "null") return { sql: `"${col}" IS NULL`, value: undefined };
    if (raw === "not.null") return { sql: `"${col}" IS NOT NULL`, value: undefined };
  }

  if (op === "in") {
    // Supabase format: in.(val1,val2,...) — strip surrounding parens
    const inner = raw.replace(/^\(|\)$/g, "");
    const values = inner.split(",").map(v => v.trim()).filter(Boolean);
    if (values.length === 0) return { sql: "FALSE", value: undefined };
    const placeholders = values.map((_: string, i: number) => `$IDX_${i}`).join(", ");
    return { sql: `"${col}" IN (${placeholders})`, value: values };
  }

  const sqlOp = opMap[op] || "=";
  return { sql: `"${col}" ${sqlOp} $?`, value: raw };
}

/**
 * Build a WHERE clause from a filters object (Supabase-style).
 * Returns { where, values } where values are positional params.
 */
function buildWhere(
  filters: Record<string, string | number | undefined>,
  startIdx = 1
): { where: string; values: any[]; nextIdx: number } {
  const SKIP = new Set(["select", "limit", "offset", "order"]);
  const conds: string[] = [];
  const values: any[] = [];
  let idx = startIdx;

  for (const [k, v] of Object.entries(filters)) {
    if (SKIP.has(k) || v === undefined || v === null) continue;
    const strVal = String(v);
    const { sql, value } = parseFilter(k, strVal);
    if (value !== undefined) {
      if (Array.isArray(value)) {
        // in.(val1,val2,...) — replace each $IDX_N with sequential positional params
        let resolved = sql;
        for (let i = 0; i < value.length; i++) {
          resolved = resolved.replace(`$IDX_${i}`, `$${idx}`);
          values.push(value[i]);
          idx++;
        }
        conds.push(resolved);
      } else {
        conds.push(sql.replace("$?", `$${idx}`));
        values.push(value);
        idx++;
      }
    } else {
      conds.push(sql);
    }
  }

  return {
    where: conds.length ? "WHERE " + conds.join(" AND ") : "",
    values,
    nextIdx: idx,
  };
}

// ── SELECT ────────────────────────────────────────────────────────────────

export async function sbSelect<T = any>(
  table: string,
  filters: Record<string, string | number | undefined> = {},
  opts: { limit?: number; offset?: number; select?: string; strict?: boolean } = {},
): Promise<T[]> {
  const allowDeviceStorageFallback = DEVICE_STORAGE_TABLES.has(table) && isPgReady();
  let lastError: Error | null = null;

  // Supabase path (with short-TTL read cache for hot tables)
  if (shouldUseSupabaseForTable(table)) {
    const cacheTtl = READ_CACHE_TTL_MS[table];
    const cacheKey = cacheTtl ? getReadCacheKey(table, filters, opts) : "";
    if (cacheKey) {
      const hit = tableReadCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        return hit.data as T[];
      }
      if (hit) tableReadCache.delete(cacheKey);
    }
    try {
      const params: Record<string, string | number | undefined> = {
        ...filters,
        select: opts.select || "*",
        limit: opts.limit || filters.limit || 200,
        offset: opts.offset,
      };
      const url = `${getSbUrl()}/rest/v1/${table}${buildQuery(params)}`;
      const res = await fetch(url, { headers: sbHeaders(), signal: AbortSignal.timeout(10000) });
      if (!res.ok) {
        const err = await res.text();
        lastError = new Error(`Supabase ${res.status}: ${err.slice(0, 200)}`);
        if (res.status === 404 && allowDeviceStorageFallback) {
          pgOnlyDeviceTables.add(table);
        } else {
          console.error(`[sb] sbSelect "${table}" ${res.status}:`, err.slice(0, 200));
        }
        // Device-link/push tables may intentionally live in the VPS
        // PostgreSQL fallback until their Supabase migration is applied.
        // Keep reads consistent with sbInsert/sbPatch: any client/schema
        // error must use the same fallback instead of returning an empty
        // result and making a valid code look invalid.
        if (!(res.status >= 400 && res.status < 500 && allowDeviceStorageFallback)) {
          if (opts.strict) throw lastError;
          return [];
        }
      } else {
        const rows = (await res.json()) as T[];
        if (cacheKey && cacheTtl) {
          if (tableReadCache.size >= READ_CACHE_MAX_ENTRIES) {
            const oldestKey = tableReadCache.keys().next().value;
            if (oldestKey) tableReadCache.delete(oldestKey);
          }
          tableReadCache.set(cacheKey, { table, expiresAt: Date.now() + cacheTtl, data: rows });
        }
        return rows;
      }
    } catch (e: any) {
      lastError = e instanceof Error ? e : new Error(String(e));
      console.error(`[sb] sbSelect "${table}":`, e.message);
      if (!allowDeviceStorageFallback) {
        if (opts.strict) throw lastError;
        return [];
      }
    }
  }

  // PostgreSQL fallback
  if (!isPgReady()) {
    if (opts.strict) throw lastError || new Error("No database configured");
    return [];
  }
  try {
    if (allowDeviceStorageFallback) await ensureDeviceStorageSchema();
    const cols = opts.select && opts.select !== "*"
      ? opts.select.split(",").map(c => `"${c.trim()}"`).join(", ")
      : "*";
    const limit = opts.limit || (filters.limit as number | undefined) || 200;
    const offset = Math.max(0, opts.offset || 0);
    const order = filters.order ? String(filters.order) : null;

    const { where, values, nextIdx } = buildWhere(filters);

    let orderClause = "";
    if (order) {
      const [col, dir] = order.split(".");
      orderClause = `ORDER BY "${col}" ${dir?.toUpperCase() === "DESC" ? "DESC" : "ASC"}`;
    }

    const sql = `SELECT ${cols} FROM "${table}" ${where} ${orderClause} LIMIT $${nextIdx} OFFSET $${nextIdx + 1}`;
    values.push(limit, offset);

    const result = await getPool().query(sql, values);
    return result.rows as T[];
  } catch (e: any) {
    console.error(`[pg] sbSelect "${table}":`, e.message);
    if (opts.strict) throw (e instanceof Error ? e : new Error(String(e)));
    return [];
  }
}

/**
 * Count rows without downloading them. Supabase/PostgREST caps normal
 * responses at 1,000 rows, so counting a fetched array silently undercounts
 * large catalog tables. Uses select="*" so tables without an "id" column
 * (e.g. analytics_episode_views, analytics_sessions) work reliably.
 */
export async function sbCount(
  table: string,
  filters: Record<string, string | number | undefined> = {},
): Promise<number> {
  if (shouldUseSupabaseForTable(table)) {
    try {
      const params: Record<string, string | number | undefined> = {
        ...filters,
        select: "*",
        limit: 1,
      };
      const url = `${getSbUrl()}/rest/v1/${table}${buildQuery(params)}`;
      const res = await fetch(url, {
        headers: { ...sbHeaders(), Prefer: "count=exact" },
        signal: AbortSignal.timeout(10000),
      });
      const range = res.headers.get("content-range") || "";
      const total = Number(range.split("/").pop());
      if (Number.isFinite(total)) return total;
      if (!res.ok) return 0;
      const rows = await res.json();
      return Array.isArray(rows) ? rows.length : 0;
    } catch (e: any) {
      console.error(`[sb] sbCount "${table}":`, e.message);
      return 0;
    }
  }

  if (!isPgReady()) return 0;
  try {
    const { where, values } = buildWhere(filters);
    const result = await getPool().query(
      `SELECT count(*)::int AS count FROM "${table}" ${where}`,
      values,
    );
    return Number(result.rows[0]?.count || 0);
  } catch (e: any) {
    console.error(`[pg] sbCount "${table}":`, e.message);
    return 0;
  }
}

/**
 * Fetch all rows across multiple 1,000-row PostgREST pages up to maxRows.
 */
export async function sbSelectAll<T = any>(
  table: string,
  filters: Record<string, string | number | undefined> = {},
  opts: { select?: string; maxRows?: number; pageSize?: number; strict?: boolean } = {},
): Promise<T[]> {
  const pageSize = Math.min(Math.max(opts.pageSize || 1000, 100), 1000);
  const maxRows = Math.max(opts.maxRows || 25000, pageSize);
  return collectPaginatedRows<T>(
    (limit, offset) => sbSelect<T>(table, filters, {
      select: opts.select || "*",
      limit,
      offset,
      strict: opts.strict,
    }),
    { pageSize, maxRows },
  );
}

// ── INSERT ────────────────────────────────────────────────────────────────

export async function sbInsert<T = any>(
  table: string,
  row: Record<string, any>,
): Promise<T | null> {
  invalidateTableReadCache(table);
  // ── PostgreSQL direct helper ───────────────────────────────────────────
  const pgInsert = async (): Promise<T | null> => {
    if (!isPgReady()) return null;
    try {
      if (DEVICE_STORAGE_TABLES.has(table)) await ensureDeviceStorageSchema();
      const entries = Object.entries(row).filter(([, v]) => v !== undefined);
      const cols = entries.map(([k]) => `"${k}"`).join(", ");
      const placeholders = entries.map((_, i) => `$${i + 1}`).join(", ");
      const values = entries.map(([, v]) => v);
      const sql = `INSERT INTO "${table}" (${cols}) VALUES (${placeholders}) RETURNING *`;
      const result = await getPool().query(sql, values);
      return (result.rows[0] ?? null) as T | null;
    } catch (e: any) {
      console.error(`[pg] sbInsert "${table}":`, e.message);
      return null;
    }
  };

  // Supabase path
  if (shouldUseSupabaseForTable(table)) {
    try {
      const url = `${getSbUrl()}/rest/v1/${table}`;
      const res = await fetch(url, {
        method: "POST",
        headers: sbHeaders(),
        body: JSON.stringify(row),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        const errText = await res.text();
        if (res.status === 404 && DEVICE_STORAGE_TABLES.has(table) && isPgReady()) {
          pgOnlyDeviceTables.add(table);
          return pgInsert();
        }
        console.error(`[sb] sbInsert "${table}" ${res.status}:`, errText.slice(0, 200));
        // عند خطأ 4xx (عمود ناقص، مخطط قديم) — جرّب PostgreSQL كـ fallback
        if (res.status >= 400 && res.status < 500 && isPgReady()) {
          console.warn(`[sb] sbInsert "${table}" Supabase 4xx — falling back to PostgreSQL`);
          return pgInsert();
        }
        return null;
      }
      const data = await res.json();
      return (Array.isArray(data) ? data[0] : data) as T | null;
    } catch (e: any) {
      console.error(`[sb] sbInsert "${table}":`, e.message);
      // شبكة أو timeout — جرّب PostgreSQL
      if (isPgReady()) return pgInsert();
      return null;
    }
  }

  return pgInsert();
}

/**
 * Insert a row once, ignoring a known unique-key collision. Used for durable
 * push delivery intents so a scheduler retry cannot overwrite ticket state.
 */
export async function sbInsertIgnore(
  table: string,
  row: Record<string, any> | Record<string, any>[],
  onConflict: string,
): Promise<boolean> {
  invalidateTableReadCache(table);
  const columns = onConflict.split(",").map((column) => column.trim()).filter(Boolean);
  if (!columns.length || columns.some((column) => !/^[a-z_][a-z0-9_]*$/i.test(column))) {
    throw new Error("Invalid insert-ignore conflict columns");
  }
  const rows = Array.isArray(row) ? row : [row];
  if (!rows.length) return true;

  const pgInsert = async (): Promise<boolean> => {
    if (!isPgReady()) return false;
    try {
      if (DEVICE_STORAGE_TABLES.has(table)) await ensureDeviceStorageSchema();
      const entries = Object.entries(rows[0]).filter(([, value]) => value !== undefined);
      const keys = entries.map(([column]) => column);
      const quotedColumns = keys.map((column) => `"${column}"`).join(", ");
      const conflictColumns = columns.map((column) => `"${column}"`).join(", ");
      const values: unknown[] = [];
      const valueGroups = rows.map((current) => {
        const currentKeys = Object.keys(current).filter((key) => current[key] !== undefined);
        if (currentKeys.length !== keys.length || keys.some((key) => !currentKeys.includes(key))) {
          throw new Error("Insert-ignore batch rows must have matching columns");
        }
        const placeholders = keys.map((key) => {
          values.push(current[key]);
          return `$${values.length}`;
        });
        return `(${placeholders.join(", ")})`;
      });
      const result = await getPool().query(
        `INSERT INTO "${table}" (${quotedColumns}) VALUES ${valueGroups.join(", ")} ON CONFLICT (${conflictColumns}) DO NOTHING RETURNING *`,
        values,
      );
      return result.rows.length > 0;
    } catch (error: any) {
      console.error(`[pg] sbInsertIgnore "${table}":`, error.message);
      return false;
    }
  };

  if (shouldUseSupabaseForTable(table)) {
    try {
      const url = `${getSbUrl()}/rest/v1/${table}?on_conflict=${encodeURIComponent(columns.join(","))}`;
      const response = await fetch(url, {
        method: "POST",
        headers: { ...sbHeaders(), Prefer: "resolution=ignore-duplicates,return=representation" },
        body: JSON.stringify(rows.length === 1 ? rows[0] : rows),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) {
        const data = await response.json();
        return Array.isArray(data) ? data.length > 0 : Boolean(data);
      }
      const errorText = await response.text();
      if (response.status === 404 && DEVICE_STORAGE_TABLES.has(table) && isPgReady()) {
        pgOnlyDeviceTables.add(table);
        return pgInsert();
      }
      console.error(`[sb] sbInsertIgnore "${table}" ${response.status}:`, errorText.slice(0, 200));
      if (response.status === 409) return false;
      if (response.status >= 400 && response.status < 500 && DEVICE_STORAGE_TABLES.has(table) && isPgReady()) {
        return pgInsert();
      }
      return false;
    } catch (error: any) {
      console.error(`[sb] sbInsertIgnore "${table}":`, error.message);
      if (DEVICE_STORAGE_TABLES.has(table)) return pgInsert();
      return false;
    }
  }

  return pgInsert();
}

// ── UPSERT ────────────────────────────────────────────────────────────────

export async function sbUpsert<T = any>(
  table: string,
  row: Record<string, any>,
  onConflict?: string,
): Promise<T | null> {
  invalidateTableReadCache(table);
  const allowDeviceStorageFallback = DEVICE_STORAGE_TABLES.has(table) && isPgReady();

  // Supabase path
  if (shouldUseSupabaseForTable(table)) {
    try {
      const h = { ...sbHeaders(), "Prefer": `resolution=merge-duplicates,return=representation` };
      const qs = onConflict ? `?on_conflict=${encodeURIComponent(onConflict)}` : "";
      const url = `${getSbUrl()}/rest/v1/${table}${qs}`;
      const res = await fetch(url, {
        method: "POST",
        headers: h,
        body: JSON.stringify(row),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        const err = await res.text();
        if (res.status === 400 && /Could not find the '([^']+)' column/.test(err)) {
          const missing = err.match(/Could not find the '([^']+)' column/)?.[1];
          if (missing && Object.prototype.hasOwnProperty.call(row, missing)) {
            const compatibleRow = { ...row }; delete compatibleRow[missing];
            const retry = await fetch(url, { method: "POST", headers: h, body: JSON.stringify(compatibleRow), signal: AbortSignal.timeout(10000) });
            if (retry.ok) { const data = await retry.json(); return (Array.isArray(data) ? data[0] : data) as T | null; }
            const retryErr = await retry.text();
            console.error(`[sb] sbUpsert "${table}" compatible retry ${retry.status}:`, retryErr.slice(0, 200)); return null;
          }
        }
        if (res.status === 404 && allowDeviceStorageFallback) {
          pgOnlyDeviceTables.add(table);
        } else {
          console.error(`[sb] sbUpsert "${table}" ${res.status}:`, err.slice(0, 200));
          return null;
        }
      }
      if (res.ok) {
        const data = await res.json();
        return (Array.isArray(data) ? data[0] : data) as T | null;
      }
    } catch (e: any) {
      console.error(`[sb] sbUpsert "${table}":`, e.message);
      if (!allowDeviceStorageFallback) return null;
    }
  }

  // PostgreSQL fallback
  if (!isPgReady()) return null;
  try {
    if (allowDeviceStorageFallback) await ensureDeviceStorageSchema();
    const entries = Object.entries(row).filter(([, v]) => v !== undefined);
    const cols = entries.map(([k]) => `"${k}"`).join(", ");
    const placeholders = entries.map((_, i) => `$${i + 1}`).join(", ");
    // Serialize objects/arrays to JSON strings so pg doesn't treat them as
    // PostgreSQL arrays ({...}) when the column type is json/jsonb.
    const values = entries.map(([, v]) => {
      if (v !== null && typeof v === "object") return JSON.stringify(v);
      return v;
    });

    let conflictClause = "";
    if (onConflict) {
      const conflictCols = onConflict.split(",").map((c) => c.trim()).filter(Boolean);
      const conflictSet = new Set(conflictCols);
      const conflictTarget = conflictCols.map((c) => `"${c}"`).join(", ");
      const updateCols = entries
        .filter(([k]) => !conflictSet.has(k))
        .map(([k]) => `"${k}" = EXCLUDED."${k}"`)
        .join(", ");
      conflictClause = updateCols
        ? `ON CONFLICT (${conflictTarget}) DO UPDATE SET ${updateCols}`
        : `ON CONFLICT (${conflictTarget}) DO NOTHING`;
    } else {
      conflictClause = "ON CONFLICT DO NOTHING";
    }

    const sql = `INSERT INTO "${table}" (${cols}) VALUES (${placeholders}) ${conflictClause} RETURNING *`;
    const result = await getPool().query(sql, values);
    return (result.rows[0] ?? null) as T | null;
  } catch (e: any) {
    console.error(`[pg] sbUpsert "${table}":`, e.message);
    return null;
  }
}

// ── PATCH (UPDATE) ────────────────────────────────────────────────────────

export async function sbPatch<T = any>(
  table: string,
  filter: Record<string, string | number>,
  data: Record<string, any>,
): Promise<T | null> {
  invalidateTableReadCache(table);
  const allowDeviceStorageFallback = DEVICE_STORAGE_TABLES.has(table) && isPgReady();

  // Supabase path
  if (shouldUseSupabaseForTable(table)) {
    try {
      const params: Record<string, string | number | undefined> = {};
      for (const [k, v] of Object.entries(filter)) params[k] = String(v);
      const url = `${getSbUrl()}/rest/v1/${table}${buildQuery(params)}`;
      const res = await fetch(url, {
        method: "PATCH",
        headers: sbHeaders(),
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        const err = await res.text();
        if (res.status === 404 && allowDeviceStorageFallback) {
          pgOnlyDeviceTables.add(table);
        } else {
          console.error(`[sb] sbPatch "${table}" ${res.status}:`, err.slice(0, 200));
        }
        if (!(res.status >= 400 && res.status < 500 && allowDeviceStorageFallback)) return null;
      } else {
        const result = await res.json();
        return (Array.isArray(result) ? result[0] : result) as T | null;
      }
    } catch (e: any) {
      console.error(`[sb] sbPatch "${table}":`, e.message);
      if (!allowDeviceStorageFallback) return null;
    }
  }

  // PostgreSQL fallback
  if (!isPgReady()) return null;
  try {
    if (allowDeviceStorageFallback) await ensureDeviceStorageSchema();
    const setEntries = Object.entries(data).filter(([, v]) => v !== undefined);
    const setClause = setEntries.map(([k], i) => `"${k}" = $${i + 1}`).join(", ");
    const setValues = setEntries.map(([, v]) => v);

    const { where, values: whereValues } = buildWhere(filter, setEntries.length + 1);
    const sql = `UPDATE "${table}" SET ${setClause} ${where} RETURNING *`;
    const result = await getPool().query(sql, [...setValues, ...whereValues]);
    return (result.rows[0] ?? null) as T | null;
  } catch (e: any) {
    console.error(`[pg] sbPatch "${table}":`, e.message);
    return null;
  }
}

// ── DELETE ────────────────────────────────────────────────────────────────

export async function sbDelete(
  table: string,
  filter: Record<string, string | number>,
): Promise<boolean> {
  invalidateTableReadCache(table);
  const allowDeviceStorageFallback = DEVICE_STORAGE_TABLES.has(table) && isPgReady();

  // Supabase path
  if (shouldUseSupabaseForTable(table)) {
    try {
      const params: Record<string, string | number | undefined> = {};
      for (const [k, v] of Object.entries(filter)) params[k] = String(v);
      const url = `${getSbUrl()}/rest/v1/${table}${buildQuery(params)}`;
      const res = await fetch(url, {
        method: "DELETE",
        headers: sbHeaders(),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return true;
      if (res.status === 404 && allowDeviceStorageFallback) {
        pgOnlyDeviceTables.add(table);
      }
      if (!(res.status >= 400 && res.status < 500 && allowDeviceStorageFallback)) return false;
    } catch (e: any) {
      console.error(`[sb] sbDelete "${table}":`, e.message);
      if (!allowDeviceStorageFallback) return false;
    }
  }

  // PostgreSQL fallback
  if (!isPgReady()) return false;
  try {
    if (allowDeviceStorageFallback) await ensureDeviceStorageSchema();
    const { where, values } = buildWhere(filter);
    if (!where) return false; // safety: never delete all rows
    const sql = `DELETE FROM "${table}" ${where}`;
    await getPool().query(sql, values);
    return true;
  } catch (e: any) {
    console.error(`[pg] sbDelete "${table}":`, e.message);
    return false;
  }
}

// ── CHECK ─────────────────────────────────────────────────────────────────

export async function checkSupabase(): Promise<boolean> {
  if (isSupabaseReady()) {
    try {
      const url = `${getSbUrl()}/rest/v1/app_config?select=key&limit=1`;
      const res = await fetch(url, { headers: sbHeaders(), signal: AbortSignal.timeout(5000) });
      return res.ok;
    } catch { return false; }
  }
  if (isPgReady()) {
    try {
      await getPool().query("SELECT 1");
      return true;
    } catch { return false; }
  }
  return false;
}
