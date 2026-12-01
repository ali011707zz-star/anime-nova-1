import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeDetailParams,
  buildDetailFetchPlan,
  buildAnimeDetailRoute,
  withHardTimeout,
  executeDetailFetchPlan,
} from "./animeDetailFetchLogic.mjs";

test("normalizeDetailParams rejects missing, undefined, and null IDs", () => {
  assert.equal(normalizeDetailParams({ id: "" }).validId, false);
  assert.equal(normalizeDetailParams({ id: "undefined" }).validId, false);
  assert.equal(normalizeDetailParams({ id: "null" }).validId, false);
  assert.equal(normalizeDetailParams({ id: "NaN" }).validId, false);
  const ok = normalizeDetailParams({ id: ["20"], title: ["NARUTO"], english: "Naruto", src: "MAL" });
  assert.equal(ok.validId, true);
  assert.equal(ok.numericId, 20);
  assert.equal(ok.source, "mal");
  assert.equal(ok.sourceTitle, "NARUTO");
});

test("buildDetailFetchPlan includes proxy -> direct -> retry -> title-search fallback for numeric IDs", () => {
  const params = normalizeDetailParams({ id: "20", title: "NARUTO" });
  const plan = buildDetailFetchPlan(params);
  assert.deepEqual(
    plan.map((s) => s.kind),
    ["proxy-id", "direct-id", "proxy-id", "proxy-search", "direct-search"],
  );
});

test("buildDetailFetchPlan uses meta-by-id first for MAL/Kitsu sources", () => {
  const params = normalizeDetailParams({ id: "1735", src: "mal", title: "Naruto Shippuden" });
  const plan = buildDetailFetchPlan(params);
  assert.deepEqual(
    plan.map((s) => s.kind),
    ["meta-by-id", "proxy-search", "direct-search"],
  );
});

test("buildAnimeDetailRoute preserves idSource and cover image", () => {
  const url = buildAnimeDetailRoute({
    id: 20,
    idSource: "mal",
    title: { romaji: "NARUTO", english: "Naruto" },
    coverImage: { extraLarge: "https://cdn.example/naruto.jpg" },
  });
  assert.equal(
    url,
    "/anime/20?title=NARUTO&english=Naruto&cover=https%3A%2F%2Fcdn.example%2Fnaruto.jpg&src=mal",
  );
  assert.equal(buildAnimeDetailRoute({ id: undefined }), null);
});

test("executeDetailFetchPlan falls back to direct AniList when proxy throws", async () => {
  const called = [];
  const plan = buildDetailFetchPlan(normalizeDetailParams({ id: "20", title: "NARUTO" }));
  const media = await executeDetailFetchPlan(plan, {
    fetchMetaById: async () => null,
    fetchProxyById: async () => {
      called.push("proxy-id");
      throw new Error("anilist_502");
    },
    fetchDirectById: async (numId) => {
      called.push("direct-id");
      return { id: numId, title: { romaji: "NARUTO" } };
    },
    fetchProxyBySearch: async () => null,
    fetchDirectBySearch: async () => null,
  });

  assert.equal(media?.id, 20);
  assert.deepEqual(called, ["proxy-id", "direct-id"]);
});

test("executeDetailFetchPlan falls back to title search when ID returns null", async () => {
  const called = [];
  const plan = buildDetailFetchPlan(normalizeDetailParams({ id: "9999999", title: "NARUTO" }));
  const media = await executeDetailFetchPlan(plan, {
    fetchMetaById: async () => null,
    fetchProxyById: async () => {
      called.push("proxy-id");
      return null;
    },
    fetchDirectById: async () => {
      called.push("direct-id");
      return null;
    },
    fetchProxyBySearch: async (search) => {
      called.push(`proxy-search:${search}`);
      return { id: 20, title: { romaji: "NARUTO" } };
    },
    fetchDirectBySearch: async () => null,
  });

  assert.equal(media?.id, 20);
  assert.deepEqual(called, ["proxy-id", "direct-id", "proxy-id", "proxy-search:NARUTO"]);
});

test("withHardTimeout rejects even if underlying promise ignores AbortSignal", async () => {
  const start = Date.now();
  await assert.rejects(
    withHardTimeout(() => new Promise(() => {}), 60),
    /timeout_60/,
  );
  assert.ok(Date.now() - start < 400);
});
