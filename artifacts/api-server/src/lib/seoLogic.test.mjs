import test from "node:test";
import assert from "node:assert/strict";
import {
  SEO_DEFAULTS,
  OFFICIAL_FAQ_ITEMS,
  OFFICIAL_TELEGRAM_URL,
  INDEXNOW_KEY,
  normalizeSeoPath,
  needsTrailingSlashRedirect,
  buildCanonicalUrl,
  buildHreflangTags,
  buildIndexNowPayload,
  classifySpaRoute,
  buildPageJsonLd,
} from "./seoLogic.mjs";

test("SEO_DEFAULTS keep titles within 30-60 chars and descriptions within 120-160 chars with exact brand queries", () => {
  for (const [key, cfg] of Object.entries(SEO_DEFAULTS)) {
    assert.ok(cfg.title.length >= 30 && cfg.title.length <= 60, `${key} title length=${cfg.title.length}`);
    assert.ok(cfg.description.length >= 120 && cfg.description.length <= 160, `${key} desc length=${cfg.description.length}`);
    assert.ok(cfg.title.includes("انمي نوفا"), `${key} title must include انمي نوفا`);
    assert.ok(cfg.title.includes("Anime Nova"), `${key} title must include Anime Nova`);
  }
  assert.ok(SEO_DEFAULTS.app.description.includes("2576388"));
});

test("normalizeSeoPath and trailing-slash redirect prevent duplicate canonical alternates", () => {
  assert.equal(normalizeSeoPath("/"), "/");
  assert.equal(normalizeSeoPath("/app/"), "/app");
  assert.equal(normalizeSeoPath("/browse///?sort=pop"), "/browse");
  assert.equal(needsTrailingSlashRedirect("/"), false);
  assert.equal(needsTrailingSlashRedirect("/app/"), true);
  assert.equal(needsTrailingSlashRedirect("/app"), false);
  assert.equal(needsTrailingSlashRedirect("/api/anime/"), false);
  assert.equal(buildCanonicalUrl("/"), "https://animenovaa.duckdns.org/");
  assert.equal(buildCanonicalUrl("/app/"), "https://animenovaa.duckdns.org/app");
});

test("buildHreflangTags emits ar and x-default matching canonical URL", () => {
  const tags = buildHreflangTags("/app/");
  assert.deepEqual(tags, [
    { hrefLang: "ar", href: "https://animenovaa.duckdns.org/app" },
    { hrefLang: "x-default", href: "https://animenovaa.duckdns.org/app" },
  ]);
});

test("buildIndexNowPayload includes primary brand pages and valid keyLocation", () => {
  const payload = buildIndexNowPayload();
  assert.equal(payload.host, "animenovaa.duckdns.org");
  assert.equal(payload.key, INDEXNOW_KEY);
  assert.equal(payload.keyLocation, `https://animenovaa.duckdns.org/${INDEXNOW_KEY}.txt`);
  assert.ok(payload.urlList.includes("https://animenovaa.duckdns.org/"));
  assert.ok(payload.urlList.includes("https://animenovaa.duckdns.org/app"));
});

test("classifySpaRoute returns 200 indexable for valid routes, 200 noindex for search/private, and 404 noindex for unknown routes", () => {
  for (const p of ["/", "/app", "/browse", "/manga", "/dubbed", "/spacetoon", "/cartoon", "/animation", "/anime/21", "/dubbed/conan"]) {
    const r = classifySpaRoute(p);
    assert.equal(r.status, 200, p);
    assert.equal(r.kind, "indexable", p);
    assert.match(r.robots, /^index, follow/);
  }
  for (const p of ["/search", "/watch", "/watch/21", "/auth", "/profile", "/settings", "/library"]) {
    const r = classifySpaRoute(p);
    assert.equal(r.status, 200, p);
    assert.equal(r.kind, "noindex_ok", p);
    assert.equal(r.robots, "noindex, follow");
  }
  for (const p of ["/this-page-does-not-exist", "/apk", "/install", "/mobile", "/anime/abc"]) {
    const r = classifySpaRoute(p);
    assert.equal(r.status, 404, p);
    assert.equal(r.kind, "not_found", p);
    assert.equal(r.robots, "noindex, nofollow");
  }
});

test("buildPageJsonLd includes brand entity sameAs, featureList, and scoped FAQPage only on / and /app", () => {
  const homeLd = buildPageJsonLd({ cleanPath: "/", title: SEO_DEFAULTS.home.title, desc: SEO_DEFAULTS.home.description });
  const org = homeLd["@graph"].find((n) => n["@type"] === "Organization");
  const app = homeLd["@graph"].find((n) => Array.isArray(n["@type"]) && n["@type"].includes("SoftwareApplication"));
  const faq = homeLd["@graph"].find((n) => n["@type"] === "FAQPage");
  assert.ok(org && org.sameAs.includes(OFFICIAL_TELEGRAM_URL));
  assert.ok(app && Array.isArray(app.featureList) && app.featureList.length >= 4);
  assert.ok(faq && faq.mainEntity.length === OFFICIAL_FAQ_ITEMS.length);

  const appLd = buildPageJsonLd({ cleanPath: "/app", title: SEO_DEFAULTS.app.title, desc: SEO_DEFAULTS.app.description });
  assert.ok(appLd["@graph"].some((n) => n["@type"] === "FAQPage"));
  assert.ok(appLd["@graph"].some((n) => n["@type"] === "Organization"));

  const animeLd = buildPageJsonLd({ cleanPath: "/anime/21", title: "ون بيس", desc: "وصف", animeName: "ون بيس (ONE PIECE)" });
  assert.equal(animeLd["@graph"].some((n) => n["@type"] === "FAQPage"), false);
  assert.equal(animeLd["@graph"].some((n) => n["@type"] === "TVSeries"), true);
});
