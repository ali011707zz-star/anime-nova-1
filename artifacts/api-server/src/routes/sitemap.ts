import { Router } from "express";
import curatedTitlesRaw from "../data/anime-titles-ar.json";
import { INDEXNOW_KEY, SITE_BASE, buildIndexNowPayload } from "../lib/seoLogic.mjs";

const router = Router();
const BASE = SITE_BASE;

let _cachedXml: string | null = null;
let _lastRefreshedAt = 0;
let _refreshInFlight = false;
const REFRESH_TTL = 6 * 3600_000;

function escXml(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

interface SitemapImage {
  loc: string;
  title: string;
}

function url(
  loc: string,
  priority = "0.7",
  changefreq = "weekly",
  lastmod?: string,
  images?: SitemapImage[],
): string {
  const imageTags = (images || []).map((img) =>
    [
      "    <image:image>",
      `      <image:loc>${escXml(img.loc)}</image:loc>`,
      `      <image:title>${escXml(img.title)}</image:title>`,
      "    </image:image>",
    ].join("\n"),
  );
  return [
    "  <url>",
    `    <loc>${escXml(loc)}</loc>`,
    lastmod ? `    <lastmod>${lastmod}</lastmod>` : "",
    `    <changefreq>${changefreq}</changefreq>`,
    `    <priority>${priority}</priority>`,
    ...imageTags,
    "  </url>",
  ].filter(Boolean).join("\n");
}

function buildSitemapXml(trendingAnime: Array<{ id: number; updatedAt?: number }> = []): string {
  const today = new Date().toISOString().split("T")[0];
  const staticUrls = [
    url(`${BASE}/`,          "1.0", "daily",  today, [
      { loc: `${BASE}/opengraph.jpg`, title: "انمي نوفا Anime Nova — الموقع الرسمي" },
      { loc: `${BASE}/icon-512.png`,  title: "شعار تطبيق وموقع انمي نوفا Anime Nova" },
    ]),
    url(`${BASE}/app`,       "1.0", "daily",  today, [
      { loc: `${BASE}/icon-512.png`,                    title: "أيقونة تطبيق انمي نوفا Anime Nova APK" },
      { loc: `${BASE}/app-screens/screen-home.png`,     title: "واجهة تطبيق انمي نوفا الرئيسية" },
      { loc: `${BASE}/app-screens/screen-detail.png`,   title: "صفحة تفاصيل ومشاهدة الأنمي في انمي نوفا" },
      { loc: `${BASE}/app-screens/screen-manga.png`,    title: "قارئ المانجا والمانهوا في تطبيق انمي نوفا" },
      { loc: `${BASE}/app-screens/screen-spacetoon.png`, title: "قسم سبيستون والمدبلج في تطبيق انمي نوفا" },
    ]),
    url(`${BASE}/browse`,    "0.9", "daily",  today),
    url(`${BASE}/manga`,     "0.9", "daily",  today),
    url(`${BASE}/dubbed`,    "0.9", "daily",  today),
    url(`${BASE}/spacetoon`, "0.9", "daily",  today),
    url(`${BASE}/cartoon`,   "0.8", "daily",  today),
    url(`${BASE}/animation`, "0.8", "daily",  today),
    url(`${BASE}/latest`,    "0.9", "hourly", today),
    url(`${BASE}/updates`,   "0.8", "daily",  today),
    url(`${BASE}/schedule`,  "0.8", "daily",  today),
  ];

  const seenAnimeIds = new Set<number>();
  const animeUrls: string[] = [];

  for (const a of trendingAnime) {
    if (!a?.id || seenAnimeIds.has(a.id)) continue;
    seenAnimeIds.add(a.id);
    const lastmod = a.updatedAt ? new Date(a.updatedAt * 1000).toISOString().split("T")[0] : today;
    animeUrls.push(url(`${BASE}/anime/${a.id}`, "0.8", "weekly", lastmod));
  }

  // Keep sitemap focused on top 150 high-demand anime so Google prioritizes / and /app crawl budget
  const curatedList = Array.isArray(curatedTitlesRaw) ? (curatedTitlesRaw as any[]) : [];
  for (const entry of curatedList) {
    if (seenAnimeIds.size >= 150) break;
    const id = Number(entry?.anilistId);
    if (!Number.isSafeInteger(id) || id <= 0 || seenAnimeIds.has(id)) continue;
    seenAnimeIds.add(id);
    animeUrls.push(url(`${BASE}/anime/${id}`, "0.8", "weekly", today));
  }

  const allUrls = [...staticUrls, ...animeUrls];

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset
  xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
  xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${allUrls.join("\n")}
</urlset>`;
}

async function fetchAnilistTrending(page = 1): Promise<Array<{ id: number; updatedAt?: number }>> {
  const query = `query($page:Int){Page(page:$page,perPage:50){media(type:ANIME,sort:TRENDING_DESC,isAdult:false){id updatedAt}}}`;
  try {
    const r = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables: { page } }),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return [];
    const d = (await r.json()) as any;
    return (d?.data?.Page?.media || []).map((m: any) => ({
      id: Number(m.id),
      updatedAt: m.updatedAt,
    }));
  } catch {
    return [];
  }
}

// Non-blocking background refresh: NEVER makes Googlebot wait on upstream APIs
function refreshSitemapInBackground(): void {
  if (_refreshInFlight) return;
  _refreshInFlight = true;
  Promise.all([fetchAnilistTrending(1), fetchAnilistTrending(2)])
    .then(([p1, p2]) => {
      _cachedXml = buildSitemapXml([...p1, ...p2]);
      _lastRefreshedAt = Date.now();
    })
    .catch(() => {
      // Keep existing instant sitemap cached
    })
    .finally(() => {
      _refreshInFlight = false;
    });
}

// Build instant synchronous sitemap immediately on boot (<2ms), then enrich in background
_cachedXml = buildSitemapXml();
setTimeout(() => refreshSitemapInBackground(), 3_000).unref?.();

router.get(["/sitemap.xml", "/sitemap-nova.xml", "/sitemap-main.xml"], (_req, res) => {
  if (!_cachedXml) {
    _cachedXml = buildSitemapXml();
  }
  if (Date.now() - _lastRefreshedAt > REFRESH_TTL) {
    refreshSitemapInBackground();
  }
  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.status(200).send(_cachedXml);
});

// IndexNow domain ownership verification file (Bing, DuckDuckGo, Yandex, Naver, Seznam)
router.get(`/${INDEXNOW_KEY}.txt`, (_req, res) => {
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.send(INDEXNOW_KEY);
});

// Fire-and-forget IndexNow submission once per boot in production (non-blocking)
let _indexNowPinged = false;
async function submitIndexNowOnce(): Promise<void> {
  if (_indexNowPinged || process.env.NODE_ENV === "test") return;
  _indexNowPinged = true;
  try {
    const payload = buildIndexNowPayload(BASE);
    await fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    // non-fatal background SEO ping
  }
}
setTimeout(() => { void submitIndexNowOnce(); }, 25_000).unref?.();

router.get("/robots.txt", (_req, res) => {
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.send(`User-agent: *
Allow: /
Disallow: /api/admin/
Disallow: /api/auth/
Disallow: /auth
Disallow: /admin
Disallow: /profile
Disallow: /settings
Disallow: /library
Disallow: /history
Disallow: /tv
Disallow: /watch
Disallow: /comments
Disallow: /subscription

Sitemap: ${BASE}/sitemap.xml
`);
});

export default router;
