#!/usr/bin/env node
/**
 * One-time post-Jan-11 delta recovery script:
 * Runs safely until Supabase unlocks after quota reset, merges any rows created
 * between Dec 11 and Jan 1 into local PostgreSQL using ON CONFLICT DO NOTHING,
 * then writes /opt/backups/supabase-jan11-delta.done so it never runs again.
 */
import fs from "fs";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { Pool } = require("/opt/anime-nova/artifacts/api-server/node_modules/pg");

const DONE_MARKER = "/opt/backups/supabase-jan11-delta.done";
if (fs.existsSync(DONE_MARKER) && !process.argv.includes("--force")) {
  process.exit(0);
}

const env = {};
for (const line of fs.readFileSync("/opt/anime-nova/.env", "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
}

const SB_URL = (env.SUPABASE_URL || "").replace(/\/$/, "");
const SB_KEY = env.SUPABASE_SERVICE_KEY || "";
if (!SB_URL || !SB_KEY || !env.DATABASE_URL) {
  console.log("[sync-delta] Missing env vars, exiting.");
  process.exit(0);
}

const sbHeaders = {
  apikey: SB_KEY,
  Authorization: `Bearer ${SB_KEY}`,
  Accept: "application/json",
};

// Probe Supabase first — exit quietly if still restricted (402)
const probe = await fetch(`${SB_URL}/rest/v1/users?select=id&limit=1`, {
  headers: sbHeaders,
  signal: AbortSignal.timeout(8000),
}).catch(() => null);

if (!probe || !probe.ok) {
  console.log(`[sync-delta] Supabase still unavailable (status=${probe?.status || "net"}), will retry later.`);
  process.exit(0);
}

const pool = new Pool({ connectionString: env.DATABASE_URL });

async function fetchAllFromSupabase(table, filterQs = "") {
  const rows = [];
  const pageSize = 1000;
  for (let offset = 0; offset < 100000; offset += pageSize) {
    const qs = `${filterQs ? filterQs + "&" : ""}select=*&limit=${pageSize}&offset=${offset}`;
    const res = await fetch(`${SB_URL}/rest/v1/${table}?${qs}`, {
      headers: sbHeaders,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`Supabase ${table} HTTP ${res.status}`);
    const page = await res.json();
    if (!Array.isArray(page) || page.length === 0) break;
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}

async function getValidCols(table) {
  const r = await pool.query(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
    [table],
  );
  return new Set(r.rows.map((x) => x.column_name));
}

async function mergeTable(table, filterQs = "") {
  const rows = await fetchAllFromSupabase(table, filterQs);
  const validCols = await getValidCols(table);
  let inserted = 0;
  for (const row of rows) {
    const entries = Object.entries(row).filter(([k, v]) => validCols.has(k) && v !== undefined);
    if (!entries.length) continue;
    const cols = entries.map(([k]) => `"${k}"`).join(", ");
    const ph = entries.map((_, i) => `$${i + 1}`).join(", ");
    const vals = entries.map(([, v]) => (v !== null && typeof v === "object" ? JSON.stringify(v) : v));
    try {
      const res = await pool.query(
        `INSERT INTO "${table}" (${cols}) VALUES (${ph}) ON CONFLICT DO NOTHING`,
        vals,
      );
      if (res.rowCount > 0) inserted++;
    } catch {}
  }
  return { total: rows.length, inserted };
}

const summary = {};
try {
  summary.users = await mergeTable("users");
  summary.favorites = await mergeTable("favorites");
  summary.watch_history = await mergeTable("watch_history");
  summary.watch_progress = await mergeTable("watch_progress");
  summary.comments = await mergeTable("comments");
  summary.comment_likes = await mergeTable("comment_likes");
  summary.app_config = await mergeTable("app_config");

  fs.mkdirSync("/opt/backups", { recursive: true });
  fs.writeFileSync(DONE_MARKER, JSON.stringify({ completedAt: new Date().toISOString(), summary }, null, 2));
  console.log("[sync-delta] Completed:", summary);

  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    const msg =
      `✅ اكتملت مزامنة بيانات Supabase المفقودة تلقائياً إلى قاعدة البيانات المحلية:\n` +
      `• حسابات مسترجعة: +${summary.users.inserted}\n` +
      `• قوائم مفضلة: +${summary.favorites.inserted}\n` +
      `• سجل مشاهدة: +${summary.watch_history.inserted}\n` +
      `• تعليقات: +${summary.comments.inserted}\n` +
      `• إعدادات وقوائم مخصصة: +${summary.app_config.inserted}`;
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: msg }),
    }).catch(() => {});
  }
} finally {
  await pool.end();
}
