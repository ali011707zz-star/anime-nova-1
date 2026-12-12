import test from "node:test";
import assert from "node:assert/strict";
import {
  SEO_DEFAULTS,
  SITE_DISPLAY_NAME,
  OFFICIAL_FAQ_ITEMS,
  OFFICIAL_TELEGRAM_URL,
  INDEXNOW_KEY,
  CATEGORY_SEO_PAGES,
  buildRobotsTxt,
  getCategorySeoPage,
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
  assert.equal(buildCanonicalUrl("/"), "https://anime-nova.top/");
  assert.equal(buildCanonicalUrl("/app/"), "https://anime-nova.top/app");
});

test("buildHreflangTags emits ar and x-default matching canonical URL", () => {
  const tags = buildHreflangTags("/app/");
  assert.deepEqual(tags, [
    { hrefLang: "ar", href: "https://anime-nova.top/app" },
    { hrefLang: "x-default", href: "https://anime-nova.top/app" },
  ]);
});

test("buildIndexNowPayload includes primary brand pages and valid keyLocation", () => {
  const payload = buildIndexNowPayload();
  assert.equal(payload.host, "anime-nova.top");
  assert.equal(payload.key, INDEXNOW_KEY);
  assert.equal(payload.keyLocation, `https://anime-nova.top/${INDEXNOW_KEY}.txt`);
  assert.ok(payload.urlList.includes("https://anime-nova.top/"));
  assert.ok(payload.urlList.includes("https://anime-nova.top/app"));
  assert.ok(payload.urlList.includes("https://anime-nova.top/updates"));
  assert.ok(payload.urlList.includes("https://anime-nova.top/seasons"));
  assert.ok(!payload.urlList.includes("https://anime-nova.top/search"));
});

test("classifySpaRoute returns 200 indexable for canonical routes, 200 noindex for utility/scraper/player routes, and 404 noindex for unknown routes", () => {
  for (const p of ["/", "/app", "/browse", "/manga", "/dubbed", "/spacetoon", "/cartoon", "/animation", "/latest", "/updates", "/schedule", "/seasons", "/upcoming", "/anime/21"]) {
    const r = classifySpaRoute(p);
    assert.equal(r.status, 200, p);
    assert.equal(r.kind, "indexable", p);
    assert.match(r.robots, /^index, follow/);
  }
  for (const p of ["/search", "/episodes/21", "/manga/test", "/dubbed/conan", "/watch", "/watch/21", "/dubbed/watch", "/aw-dubbed/watch", "/stardima/watch", "/auth", "/profile", "/settings", "/library", "/stats", "/download"]) {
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

test("buildRobotsTxt disallows all noindex private/player/search-query routes without blocking clean /search", () => {
  const txt = buildRobotsTxt();
  assert.ok(txt.includes("Disallow: /search?"));
  assert.ok(!txt.includes("Disallow: /search\n"));
  for (const mustBlock of ["/watch", "/dubbed/watch", "/aw-dubbed/watch", "/stardima/watch", "/stardima/servers", "/stats", "/download", "/library", "/auth", "/admin"]) {
    assert.ok(txt.includes(`Disallow: ${mustBlock}`), `Missing Disallow for ${mustBlock}`);
  }
  assert.ok(txt.includes("Sitemap: https://anime-nova.top/sitemap.xml"));
});

test("CATEGORY_SEO_PAGES gives every canonical category page a unique title, unique description, and substantive SSR copy", () => {
  const canonicalPages = Object.entries(CATEGORY_SEO_PAGES).filter(([path, cfg]) => cfg.canonicalPath === path);
  const titles = new Set();
  const descs = new Set();

  for (const [p, cfg] of canonicalPages) {
    assert.ok(!titles.has(cfg.title), `Duplicate title on ${p}: ${cfg.title}`);
    assert.ok(!descs.has(cfg.description), `Duplicate description on ${p}`);
    titles.add(cfg.title);
    descs.add(cfg.description);
    assert.ok(cfg.title.length >= 30 && cfg.title.length <= 70, `${p} title length=${cfg.title.length}`);
    assert.ok(cfg.description.length >= 110 && cfg.description.length <= 165, `${p} desc length=${cfg.description.length}`);
    const totalWords = [cfg.heading, cfg.lead, cfg.subheading, ...cfg.bullets, cfg.extraParagraph]
      .join(" ")
      .trim()
      .split(/\s+/).length;
    assert.ok(totalWords >= 90, `${p} SSR word count too low (${totalWords})`);
  }

  // /updates must NOT duplicate /latest
  assert.notEqual(CATEGORY_SEO_PAGES["/updates"].title, CATEGORY_SEO_PAGES["/latest"].title);
  assert.notEqual(CATEGORY_SEO_PAGES["/updates"].description, CATEGORY_SEO_PAGES["/latest"].description);

  // /aw-dubbed canonicalizes cleanly to /dubbed
  assert.equal(getCategorySeoPage("/aw-dubbed").canonicalUrl, "https://anime-nova.top/dubbed");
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

  const animeLd = buildPageJsonLd({
    cleanPath: "/anime/21",
    title: "ون بيس",
    desc: "وصف",
    animeName: "ون بيس (ONE PIECE)",
    animeGenres: ["Action", "Adventure"],
    animeEpisodes: 1122,
    animeYear: 1999,
  });
  assert.equal(animeLd["@graph"].some((n) => n["@type"] === "FAQPage"), false);
  const series = animeLd["@graph"].find((n) => n["@type"] === "TVSeries");
  assert.ok(series);
  assert.deepEqual(series.genre, ["Action", "Adventure"]);
  assert.equal(series.numberOfEpisodes, 1122);
  assert.equal(series.datePublished, "1999");
});

test("SITE_DISPLAY_NAME is one consistent full brand name matching og:site_name, titles and manifest so Google shows it instead of domain", () => {
  assert.equal(SITE_DISPLAY_NAME, "انمي نوفا - Anime Nova");
  const homeLd = buildPageJsonLd({ cleanPath: "/", title: SEO_DEFAULTS.home.title, desc: SEO_DEFAULTS.home.description });
  const ws = homeLd["@graph"].find((n) => n["@type"] === "WebSite");
  const org = homeLd["@graph"].find((n) => n["@type"] === "Organization");
  assert.equal(ws.name, "انمي نوفا - Anime Nova");
  assert.equal(org.name, "انمي نوفا - Anime Nova");
  assert.deepEqual(ws.alternateName, ["انمي نوفا", "Anime Nova"]);
  assert.deepEqual(org.alternateName, ["انمي نوفا", "Anime Nova"]);
});
