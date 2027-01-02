import test from "node:test";
import assert from "node:assert/strict";
import { parsePostgrestFilter, buildPgWhere, buildPgOrder, isSupabaseQuotaRestricted } from "./pgQueryFilter.mjs";

test("parsePostgrestFilter handles not.is.null, is.not.null, ilike star wildcards, and in lists", () => {
  assert.deepEqual(parsePostgrestFilter("episode_number", "not.is.null"), {
    sql: '"episode_number" IS NOT NULL',
    value: undefined,
  });
  assert.deepEqual(parsePostgrestFilter("title", "ilike.*Conan*"), {
    sql: '"title" ILIKE $?',
    value: "%Conan%",
  });
  assert.deepEqual(parsePostgrestFilter("id", "in.(a,b,c)"), {
    sql: '"id" IN ($IDX_0, $IDX_1, $IDX_2)',
    value: ["a", "b", "c"],
  });
});

test("buildPgWhere compiles OR groups alongside standard AND filters", () => {
  const out = buildPgWhere({
    anime_type: "eq.anime",
    or: "(title.ilike.*Naruto*,title_ar.ilike.*ناروتو*)",
    order: "created_at.desc",
  });
  assert.equal(out.where, 'WHERE "anime_type" = $1 AND ("title" ILIKE $2 OR "title_ar" ILIKE $3)');
  assert.deepEqual(out.values, ["anime", "%Naruto%", "%ناروتو%"]);
  assert.equal(out.nextIdx, 4);
});

test("buildPgOrder handles multi-column orders and nullslast", () => {
  assert.equal(buildPgOrder("updated_at.desc.nullslast,id.asc"), 'ORDER BY "updated_at" DESC NULLS LAST, "id" ASC');
});

test("isSupabaseQuotaRestricted flags 402 and exceed_egress_quota", () => {
  assert.equal(isSupabaseQuotaRestricted(402, ""), true);
  assert.equal(isSupabaseQuotaRestricted(403, '{"message":"exceed_egress_quota"}'), true);
  assert.equal(isSupabaseQuotaRestricted(404, "not found"), false);
});

test("supports safe PostgREST JSONB path selectors and rejects unsafe ones", () => {
  const res = buildPgWhere({
    "provider_metadata->classification->>status": "eq.approved",
  });
  assert.equal(res.where, `WHERE "provider_metadata"->'classification'->>'status' = $1`);
  assert.deepEqual(res.values, ["approved"]);

  assert.throws(
    () => buildPgWhere({ "provider_metadata->bad'key->>x": "eq.1" }),
    /Invalid SQL identifier/,
  );
});
