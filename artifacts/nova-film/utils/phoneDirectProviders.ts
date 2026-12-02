import type { FilmServerLink, TmdbMediaType } from "./filmCatalog";
import { decryptCastlePayload } from "./aes128Cbc.mjs";
import {
  absUrl,
  collectAkwamSeasons,
  encodeNonAsciiUrl,
  expandSearchQueries,
  extractAflaamMediaFromHtml,
  extractAkwamVideoSources,
  extractAkwamWatchPaths,
  extractCastleCipher,
  extractCastleDataBlock,
  findAflaamEpisodeUrl,
  matchAkwamSeasons,
  parseAkwamCards,
  parseAkwamEpisodes,
  parseAkwamPageYear,
  parseCastleVideoStreams,
  parseHtml,
  parseVidlinkM3U8,
  pathKey,
  pickAflaamSearchResult,
  parseAflaamPageYear,
  pickAkwamEpisode,
  pickCastleMovieId,
  pickVidlinkPlaybackHeaders,
  processVidlinkPayload,
  scoreTitleMatch,
  titleKey,
} from "./phoneDirectLogic.mjs";

const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36";

const TMDB_READ_KEY = "439c478a771f35c05022f9feabcca01c";
const AKWAM_BASES = ["https://akwam.ss"];
const AKWAM_PAGE_OK = /entry-title|widget-body|link-show|series-episodes|col-lg-auto|navbar|<source\b|<video\b/i;

const AFLAAM_BASE = "https://aflaam.com";

const CASTLE_BASE = "https://api.hlowb.com";
const CASTLE_PKG = "com.external.castle";
const CASTLE_CHANNEL = "IndiaA";
const CASTLE_CLIENT = "1";
const CASTLE_LANG = "en-US";
const CASTLE_API_HEADERS: Record<string, string> = {
  "User-Agent": "okhttp/4.9.3",
  Accept: "application/json",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: CASTLE_BASE,
};
const CASTLE_PLAYBACK_HEADERS: Record<string, string> = {
  "User-Agent": "ExoPlayerLib/2.19.1",
};

const VIDLINK_ENC_API = "https://enc-dec.app/api/enc-vidlink";
const VIDLINK_API = "https://vidlink.pro/api/b";
const VIDLINK_API_HEADERS: Record<string, string> = {
  "User-Agent": DESKTOP_UA,
  Referer: "https://vidlink.pro/",
  Origin: "https://vidlink.pro",
};

const CACHE_TTL_MS = 15 * 60_000;
const PROVIDER_CACHE = new Map<string, { ts: number; items: FilmServerLink[] }>();
const INFLIGHT_CACHE = new Map<string, Promise<FilmServerLink[]>>();
const TMDB_META_CACHE = new Map<
  string,
  { ts: number; titles: string[]; englishTitle: string; year: number | null }
>();
let akwamActiveBase: string | null = null;
let castleSecKeyCache: { key: string; ts: number } | null = null;

export interface PhoneDirectParams {
  tmdbId?: number | null;
  type: TmdbMediaType;
  season?: number;
  episode?: number;
  titleAr?: string;
  titleEn?: string;
  title?: string;
  year?: number | string | null;
  isRegionalSkip?: boolean;
  forceRefresh?: boolean;
  signal?: AbortSignal;
  onSource?: (srv: FilmServerLink) => void;
}

function qualityToTier(q: string): FilmServerLink["qualityTier"] {
  const s = String(q || "").toLowerCase();
  if (s.includes("4k") || s.includes("2160")) return "4K";
  if (s.includes("1080") || s.includes("1440") || s.includes("fhd")) return "FHD";
  if (s.includes("480") || s.includes("360") || s.includes("sd")) return "SD";
  return "HD";
}

function getCached(key: string): FilmServerLink[] | null {
  const hit = PROVIDER_CACHE.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > CACHE_TTL_MS) {
    PROVIDER_CACHE.delete(key);
    return null;
  }
  return hit.items;
}

function setCached(key: string, items: FilmServerLink[]): void {
  if (PROVIDER_CACHE.size > 160) {
    const first = PROVIDER_CACHE.keys().next().value;
    if (first) PROVIDER_CACHE.delete(first);
  }
  PROVIDER_CACHE.set(key, { ts: Date.now(), items });
}

function dedupeProviderRun(
  cacheKey: string,
  forceRefresh: boolean | undefined,
  runner: () => Promise<FilmServerLink[]>,
): Promise<FilmServerLink[]> {
  if (!forceRefresh) {
    const cached = getCached(cacheKey);
    if (cached) return Promise.resolve(cached);
    const inflight = INFLIGHT_CACHE.get(cacheKey);
    if (inflight) return inflight;
  }
  const job = runner()
    .then((items) => {
      if (items.length > 0) setCached(cacheKey, items);
      return items;
    })
    .finally(() => {
      if (INFLIGHT_CACHE.get(cacheKey) === job) INFLIGHT_CACHE.delete(cacheKey);
    });
  INFLIGHT_CACHE.set(cacheKey, job);
  return job;
}

let _cachedNativeFetch: typeof fetch | null = null;
async function getPhoneFetch(): Promise<typeof fetch> {
  if (_cachedNativeFetch) return _cachedNativeFetch;
  try {
    const mod = await import("expo/fetch");
    if (typeof mod?.fetch === "function") {
      _cachedNativeFetch = mod.fetch as unknown as typeof fetch;
      return _cachedNativeFetch;
    }
  } catch {}
  return fetch;
}
void getPhoneFetch();

async function timedFetch(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  outerSignal?.addEventListener("abort", onAbort, { once: true });
  try {
    const fn = await getPhoneFetch();
    const { body: _b, ...rest } = init;
    return await (fn(url, {
      ...rest,
      ...(_b != null ? { body: _b as any } : {}),
      signal: ctrl.signal,
    } as any) as unknown as Promise<Response>);
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onAbort);
  }
}

async function verifyPlayableDirectLink(
  link: FilmServerLink,
  outerSignal?: AbortSignal,
  timeoutMs = 3800,
): Promise<boolean> {
  if (outerSignal?.aborted) return false;
  const playUrl = String(link.url || link.directUrl || "").trim();
  if (!/^https?:\/\//i.test(playUrl)) return false;
  const isHls = link.kind === "hls" || link.type === "hls" || playUrl.toLowerCase().includes(".m3u8");
  const baseHeaders: Record<string, string> = {
    ...(link.headers && typeof link.headers === "object" ? link.headers : {}),
  };
  try {
    const res = await timedFetch(
      playUrl,
      {
        method: "GET",
        headers: isHls ? baseHeaders : { ...baseHeaders, Range: "bytes=0-511" },
        redirect: "follow",
      },
      timeoutMs,
      outerSignal,
    );
    if (res.status !== 200 && res.status !== 206) return false;
    const ct = String(res.headers.get("content-type") || "").toLowerCase();
    if (isHls) {
      const txt = await res.text();
      return txt.includes("#EXTM3U");
    }
    if (/text\/html|application\/json|text\/plain/i.test(ct)) return false;
    return /video|octet|mp4|mpeg|stream/i.test(ct) || res.status === 206;
  } catch {
    return false;
  }
}

async function filterLiveVerifiedLinks(
  links: FilmServerLink[],
  signal?: AbortSignal,
): Promise<FilmServerLink[]> {
  if (!links.length || signal?.aborted) return [];
  const checks = await Promise.all(
    links.map(async (item) => ((await verifyPlayableDirectLink(item, signal)) ? item : null)),
  );
  return checks.filter((x): x is FilmServerLink => Boolean(x));
}

async function fetchTmdbMetaOnPhone(
  tmdbId: number | null | undefined,
  type: TmdbMediaType,
  signal?: AbortSignal,
): Promise<{ titles: string[]; englishTitle: string; year: number | null } | null> {
  const id = Number(tmdbId || 0);
  if (!Number.isFinite(id) || id <= 0) return null;
  const key = `${type}:${id}`;
  const hit = TMDB_META_CACHE.get(key);
  if (hit && Date.now() - hit.ts < 30 * 60_000) return hit;

  try {
    const endpoint = type === "tv" ? "tv" : "movie";
    const res = await timedFetch(
      `https://api.themoviedb.org/3/${endpoint}/${id}?api_key=${TMDB_READ_KEY}&language=en-US`,
      { method: "GET", headers: { Accept: "application/json" } },
      4500,
      signal,
    );
    if (!res.ok) return null;
    const d = await res.json();
    const en = String(d?.title || d?.name || "").trim();
    const orig = String(d?.original_title || d?.original_name || "").trim();
    const dateStr = String(d?.release_date || d?.first_air_date || "");
    const year = /^\d{4}/.test(dateStr) ? parseInt(dateStr.slice(0, 4), 10) : null;
    const titles: string[] = [];
    for (const t of [en, orig]) {
      if (t && !titles.some((x) => titleKey(x) === titleKey(t))) titles.push(t);
    }
    const entry = { ts: Date.now(), titles, englishTitle: en || orig, year };
    TMDB_META_CACHE.set(key, entry);
    return entry;
  } catch {
    return null;
  }
}

async function resolveTitlesAndYear(
  params: PhoneDirectParams,
): Promise<{ titles: string[]; englishTitle: string; year: number | null }> {
  const raw = [params.titleEn, params.title, params.titleAr];
  const titles: string[] = [];
  const seen = new Set<string>();
  const add = (val: string | null | undefined) => {
    const v = String(val || "").trim();
    const k = titleKey(v);
    if (v && k && !seen.has(k)) {
      seen.add(k);
      titles.push(v);
    }
  };
  for (const item of raw) add(item);

  let englishTitle = titles.find((t) => /[A-Za-z]/.test(t)) || "";
  let year = params.year ? parseInt(String(params.year), 10) || null : null;

  // If English title or year is missing and we have a real TMDB ID, resolve directly from TMDB
  if ((!englishTitle || !year) && params.tmdbId && Number(params.tmdbId) > 0) {
    const tmdb = await fetchTmdbMetaOnPhone(params.tmdbId, params.type, params.signal);
    if (tmdb) {
      if (tmdb.englishTitle && !englishTitle) englishTitle = tmdb.englishTitle;
      for (const t of tmdb.titles) add(t);
      if (tmdb.year && !year) year = tmdb.year;
    }
  }

  return { titles, englishTitle, year };
}

// ═══════════════════════════════════════════════════════════════
// 1. AKWAM (أكوام) — Direct Phone MP4 (Arabic Hardsub)
// ═══════════════════════════════════════════════════════════════
async function akwamGetHtml(
  path: string,
  referer: string | null,
  signal?: AbortSignal,
): Promise<{ body: string; url: string } | null> {
  const bases = akwamActiveBase
    ? [akwamActiveBase, ...AKWAM_BASES.filter((b) => b !== akwamActiveBase)]
    : AKWAM_BASES;

  for (const base of bases) {
    if (signal?.aborted) return null;
    try {
      const targetUrl = base + encodeNonAsciiUrl(path);
      const res = await timedFetch(
        targetUrl,
        {
          method: "GET",
          headers: {
            "User-Agent": DESKTOP_UA,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "ar,en;q=0.8",
            Referer: encodeNonAsciiUrl(referer || `${akwamActiveBase || base}/`),
          },
          redirect: "follow",
        },
        5800,
        signal,
      );
      const body = await res.text();
      const isReal = body.length > 500 && AKWAM_PAGE_OK.test(body);
      if (res.status >= 200 && res.status < 400 && isReal) {
        const finalUrl = res.url || targetUrl;
        const m = /^(https?:\/\/[^/?#]+)/i.exec(finalUrl);
        akwamActiveBase = m ? m[1] : base;
        return { body, url: finalUrl };
      }
      if (res.status === 404 && isReal) return null;
    } catch {
      // Try next mirror
    }
  }
  return null;
}

export async function resolveAkwamOnPhone(params: PhoneDirectParams): Promise<FilmServerLink[]> {
  if (params.signal?.aborted) return [];
  const { titles, englishTitle, year: targetYear } = await resolveTitlesAndYear(params);
  if (titles.length === 0 || params.signal?.aborted) return [];

  const season = Math.max(1, Number(params.season || 1));
  const episode = Math.max(1, Number(params.episode || 1));
  const idPart = params.tmdbId && Number(params.tmdbId) > 0 ? String(params.tmdbId) : titleKey(englishTitle || titles[0]);
  const cacheKey = `akwam:${params.type}:${idPart}:s${season}:e${episode}`;

  return dedupeProviderRun(cacheKey, params.forceRefresh, async () => {
    const isMovie = params.type === "movie";
    const wantType = isMovie ? "movie" : "series";
    const searchQueries = expandSearchQueries(englishTitle ? [englishTitle, ...titles] : titles);

    try {
      const pool = new Map<string, { title: string; path: string; type: "movie" | "series" }>();
      let ranked: Array<{ title: string; path: string; type: "movie" | "series"; score: number }> = [];

      for (const q of searchQueries.slice(0, 4)) {
        if (params.signal?.aborted) return [];
        const res = await akwamGetHtml(`/search?q=${encodeURIComponent(q)}`, null, params.signal);
        if (!res) continue;
        for (const card of parseAkwamCards(res.body)) {
          if (card.type === wantType && !pool.has(pathKey(card.path))) {
            pool.set(pathKey(card.path), card);
          }
        }
        ranked = Array.from(pool.values())
          .map((c) => ({ ...c, score: scoreTitleMatch(c.title, titles) }))
          .filter((c) => c.score >= 55)
          .sort((a, b) => b.score - a.score);
        if (ranked.length > 0 && ranked[0].score === 100) break;
      }

      if (!ranked.length) return [];

      const loadPage = async (path: string, referer: string | null) => {
        const r = await akwamGetHtml(path, referer, params.signal);
        if (!r) return null;
        return { path, url: r.url, root: parseHtml(r.body) };
      };

      const resolveWatchPage = async (page: { path: string; url: string; root: any }): Promise<FilmServerLink[]> => {
        const watchPaths = extractAkwamWatchPaths(page.root).slice(0, 3);
        if (!watchPaths.length) return [];
        const htmlResults = await Promise.all(
          watchPaths.map((wp) => akwamGetHtml(wp, page.url, params.signal).catch(() => null)),
        );
        const combined: Array<{ url: string; quality: string; qn: number }> = [];
        for (const hr of htmlResults) {
          if (!hr) continue;
          // Akwam video CDNs (*.downet.net / *.dl365s.com) have expired TLS certs, so http:// is required
          combined.push(...extractAkwamVideoSources(hr.body, hr.url, true));
        }
        const seenBucket = new Set<string>();
        const out: FilmServerLink[] = [];
        const referer = encodeNonAsciiUrl(page.url);
        for (const item of combined.sort((a, b) => b.qn - a.qn)) {
          if (seenBucket.has(item.quality)) continue;
          seenBucket.add(item.quality);
          const tier = qualityToTier(item.quality);
          const isHls = item.url.toLowerCase().includes(".m3u8");
          out.push({
            id: `akwam-${cacheKey}-${item.quality}`,
            name: "السيرفر AK",
            label: "السيرفر AK",
            url: item.url,
            directUrl: item.url,
            site: "akwam",
            quality: `${item.quality} ${tier}`,
            qualityTier: tier,
            tier: item.quality,
            kind: isHls ? "hls" : "direct",
            type: isHls ? "hls" : "direct",
            isEmbed: false,
            isArabic: true,
            hardsubbed: true,
            clientSideOnly: true,
            headers: {
              "User-Agent": DESKTOP_UA,
              Referer: referer,
            },
            note: "مباشر من الهاتف • مترجم عربي",
          });
        }
        return filterLiveVerifiedLinks(out, params.signal);
      };

      if (isMovie) {
        for (const cand of ranked.slice(0, 3)) {
          if (params.signal?.aborted) break;
          const page = await loadPage(cand.path, null);
          if (!page) continue;
          const py = parseAkwamPageYear(page.root);
          if (py && targetYear && Math.abs(py - targetYear) > (cand.score === 100 ? 2 : 1)) {
            continue;
          }
          const links = await resolveWatchPage(page);
          if (links.length > 0) return links;
        }
      } else {
        for (const cand of ranked.slice(0, 3)) {
          if (params.signal?.aborted) break;
          const anchor = await loadPage(cand.path, null);
          if (!anchor) continue;
          const seasons = collectAkwamSeasons(anchor.root, anchor.path);
          const options = matchAkwamSeasons(seasons, season);
          let pickedPage = anchor;
          let eps = parseAkwamEpisodes(anchor.root);

          if (options.length > 0) {
            for (const opt of options.slice(0, 2)) {
              const p = pathKey(opt.path) === pathKey(anchor.path) ? anchor : await loadPage(opt.path, anchor.url);
              if (!p) continue;
              const pEps = parseAkwamEpisodes(p.root);
              if (pEps.length > 0) {
                pickedPage = p;
                eps = pEps;
                break;
              }
            }
          }
          const ep = pickAkwamEpisode(eps, episode, 0);
          if (!ep) continue;
          const epPage = await loadPage(ep.path, pickedPage.url);
          if (!epPage) continue;
          const links = await resolveWatchPage(epPage);
          if (links.length > 0) return links;
        }
      }
      return [];
    } catch {
      return [];
    }
  });
}

// ═══════════════════════════════════════════════════════════════
// 2. AFLAAM (أفلام) — Direct Phone HTTPS MP4 (Arabic Hardsub)
// ═══════════════════════════════════════════════════════════════
async function aflaamFetchHtml(
  url: string,
  referer: string,
  signal?: AbortSignal,
): Promise<{ text: string; url: string } | null> {
  try {
    const res = await timedFetch(
      url,
      {
        method: "GET",
        headers: {
          "User-Agent": DESKTOP_UA,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "ar,en;q=0.8",
          Referer: encodeNonAsciiUrl(referer),
        },
        redirect: "follow",
      },
      5800,
      signal,
    );
    if (!res.ok) return null;
    const text = await res.text();
    return text ? { text, url: res.url || url } : null;
  } catch {
    return null;
  }
}

export async function resolveAflaamOnPhone(params: PhoneDirectParams): Promise<FilmServerLink[]> {
  if (params.signal?.aborted) return [];
  const { titles, englishTitle, year: targetYear } = await resolveTitlesAndYear(params);
  if (titles.length === 0 || params.signal?.aborted) return [];

  const season = Math.max(1, Number(params.season || 1));
  const episode = Math.max(1, Number(params.episode || 1));
  const idPart = params.tmdbId && Number(params.tmdbId) > 0 ? String(params.tmdbId) : titleKey(englishTitle || titles[0]);
  const cacheKey = `aflaam:${params.type}:${idPart}:s${season}:e${episode}`;

  return dedupeProviderRun(cacheKey, params.forceRefresh, async () => {
    try {
      const searchQueries = expandSearchQueries(englishTitle ? [englishTitle, ...titles] : titles);
      let targetUrl: string | null = null;
      for (const q of searchQueries.slice(0, 3)) {
        if (params.signal?.aborted) return [];
        const sUrl = `${AFLAAM_BASE}/search?q=${encodeURIComponent(q)}`;
        const res = await aflaamFetchHtml(sUrl, `${AFLAAM_BASE}/`, params.signal);
        if (!res) continue;
        const hit = pickAflaamSearchResult(res.text, res.url, titles, params.type);
        if (hit) {
          targetUrl = hit;
          break;
        }
      }
      if (!targetUrl || params.signal?.aborted) return [];

      const pageRes = await aflaamFetchHtml(targetUrl, `${AFLAAM_BASE}/`, params.signal);
      if (!pageRes) return [];

      let html = pageRes.text;
      let finalUrl = pageRes.url;

      if (params.type === "tv") {
        const epUrl = findAflaamEpisodeUrl(html, finalUrl, season, episode);
        if (!epUrl) return [];
        const epRes = await aflaamFetchHtml(epUrl, finalUrl, params.signal);
        if (!epRes) return [];
        html = epRes.text;
        finalUrl = epRes.url;
      }

      const watchUrls: string[] = [];
      const watchRe =
        /<a[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*(?:watch_player|xtgo|link-show)[^"']*["']|<a[^>]*class=["'][^"']*(?:watch_player|xtgo|link-show)[^"']*["'][^>]*href=["']([^"']+)["']/gi;
      let wm: RegExpExecArray | null;
      while ((wm = watchRe.exec(html)) !== null && watchUrls.length < 2) {
        const href = wm[1] || wm[2];
        if (!href) continue;
        const abs = absUrl(href, AFLAAM_BASE);
        if (abs && !watchUrls.includes(abs)) watchUrls.push(abs);
      }
      const watchPathRe = /href=["']([^"']*\/watch\/\d+\/[^"']+)["']/gi;
      while ((wm = watchPathRe.exec(html)) !== null && watchUrls.length < 3) {
        const abs = absUrl(wm[1], AFLAAM_BASE);
        if (abs && !watchUrls.includes(abs)) watchUrls.push(abs);
      }
      if (watchUrls.length > 0) {
        const watchPages = await Promise.all(
          watchUrls.map((wUrl) => aflaamFetchHtml(wUrl, finalUrl, params.signal).catch(() => null)),
        );
        for (const wRes of watchPages) {
          if (wRes) {
            html = `${wRes.text}\n${html}`;
            finalUrl = wRes.url;
          }
        }
      }

      const media = extractAflaamMediaFromHtml(html, finalUrl, AFLAAM_BASE);
      const rawAf: FilmServerLink[] = media.map((m) => {
        const tier = qualityToTier(m.quality);
        return {
          id: `aflaam-${cacheKey}-${m.quality}`,
          name: "السيرفر AF",
          label: "السيرفر AF",
          url: m.url,
          directUrl: m.url,
          site: "aflaam",
          quality: `${m.quality} ${tier}`,
          qualityTier: tier,
          tier: m.quality,
          kind: m.isHls ? "hls" : "direct",
          type: m.isHls ? "hls" : "direct",
          isEmbed: false,
          isArabic: true,
          hardsubbed: true,
          clientSideOnly: true,
          headers: {
            "User-Agent": DESKTOP_UA,
            Referer: encodeNonAsciiUrl(m.referer || finalUrl),
          },
          note: "مباشر من الهاتف • مترجم عربي",
        };
      });
      return filterLiveVerifiedLinks(rawAf, params.signal);
    } catch {
      return [];
    }
  });
}

// ═══════════════════════════════════════════════════════════════
// 3. CASTLE — Direct Phone Encrypted API + Pure-JS AES-128-CBC HLS
// ═══════════════════════════════════════════════════════════════
async function getCastleSecurityKey(signal?: AbortSignal): Promise<string> {
  if (castleSecKeyCache && Date.now() - castleSecKeyCache.ts < 20 * 60_000) {
    return castleSecKeyCache.key;
  }
  const url = `${CASTLE_BASE}/v0.1/system/getSecurityKey/1?channel=${CASTLE_CHANNEL}&clientType=${CASTLE_CLIENT}&lang=${CASTLE_LANG}`;
  const res = await timedFetch(url, { method: "GET", headers: CASTLE_API_HEADERS }, 6500, signal);
  if (!res.ok) throw new Error(`Castle key HTTP ${res.status}`);
  const json = await res.json();
  if (json?.code !== 200 || typeof json?.data !== "string" || !json.data) {
    throw new Error("Invalid Castle security key");
  }
  castleSecKeyCache = { key: json.data, ts: Date.now() };
  return json.data;
}

async function castleEncryptedRequest(
  url: string,
  securityKey: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<any> {
  const res = await timedFetch(
    url,
    {
      ...init,
      headers: { ...CASTLE_API_HEADERS, ...(init.headers as Record<string, string> | undefined) },
    },
    7500,
    signal,
  );
  if (!res.ok) throw new Error(`Castle HTTP ${res.status}`);
  const cipher = extractCastleCipher(await res.text());
  const plain = decryptCastlePayload(cipher, securityKey);
  return JSON.parse(plain);
}

export async function resolveCastleOnPhone(params: PhoneDirectParams): Promise<FilmServerLink[]> {
  if (params.isRegionalSkip || params.signal?.aborted) return [];
  const { englishTitle, year } = await resolveTitlesAndYear(params);
  if (!englishTitle || params.signal?.aborted) return [];

  const season = Math.max(1, Number(params.season || 1));
  const episode = Math.max(1, Number(params.episode || 1));
  const idPart = params.tmdbId && Number(params.tmdbId) > 0 ? String(params.tmdbId) : titleKey(englishTitle);
  const cacheKey = `castle:${params.type}:${idPart}:s${season}:e${episode}`;

  return dedupeProviderRun(cacheKey, params.forceRefresh, async () => {
    try {
      const secKey = await getCastleSecurityKey(params.signal);
      const searchUrl = (kw: string) =>
        `${CASTLE_BASE}/film-api/v1.1.0/movie/searchByKeyword?channel=${CASTLE_CHANNEL}&clientType=${CASTLE_CLIENT}&keyword=${encodeURIComponent(kw)}&lang=${CASTLE_LANG}&mode=1&packageName=${CASTLE_PKG}&page=1&size=20`;

      // Search clean title first (avoids year mismatch), fallback to title + year
      let searchJson = await castleEncryptedRequest(searchUrl(englishTitle), secKey, { method: "GET" }, params.signal);
      let movieId = pickCastleMovieId(searchJson, englishTitle, year);
      if (!movieId && year) {
        searchJson = await castleEncryptedRequest(
          searchUrl(`${englishTitle} ${year}`),
          secKey,
          { method: "GET" },
          params.signal,
        );
        movieId = pickCastleMovieId(searchJson, englishTitle, year);
      }
      if (!movieId || params.signal?.aborted) return [];

      let currentMovieId = movieId;
      let details = await castleEncryptedRequest(
        `${CASTLE_BASE}/film-api/v1.9.9/movie?channel=${CASTLE_CHANNEL}&clientType=${CASTLE_CLIENT}&lang=${CASTLE_LANG}&movieId=${movieId}&packageName=${CASTLE_PKG}`,
        secKey,
        { method: "GET" },
        params.signal,
      );

      if (params.type === "tv") {
        const data = extractCastleDataBlock(details);
        const seasons = Array.isArray(data.seasons) ? data.seasons : [];
        const matchedSeason = seasons.find((s: any) => Number(s?.number) === season);
        if (matchedSeason?.movieId && String(matchedSeason.movieId) !== currentMovieId) {
          currentMovieId = String(matchedSeason.movieId);
          details = await castleEncryptedRequest(
            `${CASTLE_BASE}/film-api/v1.9.9/movie?channel=${CASTLE_CHANNEL}&clientType=${CASTLE_CLIENT}&lang=${CASTLE_LANG}&movieId=${currentMovieId}&packageName=${CASTLE_PKG}`,
            secKey,
            { method: "GET" },
            params.signal,
          );
        }
      }

      const detailsData = extractCastleDataBlock(details);
      const episodes = Array.isArray(detailsData.episodes) ? detailsData.episodes : [];
      const matchedEp =
        params.type === "tv"
          ? episodes.find((e: any) => Number(e?.number) === episode)
          : episodes[0];
      const episodeId = matchedEp?.id != null ? String(matchedEp.id) : null;
      if (!episodeId || params.signal?.aborted) return [];

      const videoEndpoint = `${CASTLE_BASE}/film-api/v2.0.1/movie/getVideo2?clientType=${CASTLE_CLIENT}&packageName=${CASTLE_PKG}&channel=${CASTLE_CHANNEL}&lang=${CASTLE_LANG}`;
      const baseBody: Record<string, string> = {
        mode: "1",
        appMarket: "GuanWang",
        clientType: CASTLE_CLIENT,
        woolUser: "false",
        apkSignKey: "ED0955EB04E67A1D9F3305B95454FED485261475",
        androidVersion: "13",
        movieId: currentMovieId,
        episodeId,
        isNewUser: "true",
        resolution: "2",
        packageName: CASTLE_PKG,
      };

      let parsed: ReturnType<typeof parseCastleVideoStreams> = [];
      const tracks = Array.isArray(matchedEp?.tracks) ? matchedEp.tracks : [];
      const preferredTrack =
        tracks.find(
          (t: any) =>
            t?.existIndividualVideo &&
            t?.languageId &&
            /en|english|orig/i.test(`${t.languageName || ""} ${t.abbreviate || ""}`),
        ) || tracks.find((t: any) => t?.existIndividualVideo && t?.languageId);

      if (preferredTrack?.languageId) {
        try {
          const v1Json = await castleEncryptedRequest(
            videoEndpoint,
            secKey,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ...baseBody, languageId: String(preferredTrack.languageId) }),
            },
            params.signal,
          );
          parsed = parseCastleVideoStreams(v1Json);
        } catch {}
      }

      if (parsed.length === 0) {
        const videoJson = await castleEncryptedRequest(
          videoEndpoint,
          secKey,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(baseBody),
          },
          params.signal,
        );
        parsed = parseCastleVideoStreams(videoJson);
      }

      const rawCs: FilmServerLink[] = parsed.map((item) => {
        const tier = qualityToTier(item.quality);
        return {
          id: `castle-${cacheKey}-${item.quality}`,
          name: "السيرفر CS",
          label: "السيرفر CS",
          url: item.url,
          directUrl: item.url,
          site: "castle",
          quality: `${item.quality} ${tier}`,
          qualityTier: tier,
          tier: item.quality,
          kind: item.isHls ? "hls" : "direct",
          type: item.isHls ? "hls" : "direct",
          isEmbed: false,
          hardsubbed: false,
          clientSideOnly: true,
          subtitleUrl: item.arSubtitleUrl,
          headers: CASTLE_PLAYBACK_HEADERS,
          note: "بث مباشر HLS من الهاتف",
        };
      });
      return filterLiveVerifiedLinks(rawCs, params.signal);
    } catch {
      return [];
    }
  });
}

// ═══════════════════════════════════════════════════════════════
// 4. VIDLINK — Direct Phone Fast 1080p/720p/480p + Arabic Subtitles
// ═══════════════════════════════════════════════════════════════
export async function resolveVidLinkOnPhone(params: PhoneDirectParams): Promise<FilmServerLink[]> {
  const tmdbId = Number(params.tmdbId || 0);
  if (params.isRegionalSkip || !Number.isFinite(tmdbId) || tmdbId <= 0 || params.signal?.aborted) {
    return [];
  }

  const season = Math.max(1, Number(params.season || 1));
  const episode = Math.max(1, Number(params.episode || 1));
  const cacheKey = `vidlink:${params.type}:${tmdbId}:s${season}:e${episode}`;

  return dedupeProviderRun(cacheKey, params.forceRefresh, async () => {
    try {
      const encRes = await timedFetch(
        `${VIDLINK_ENC_API}?text=${encodeURIComponent(String(tmdbId))}`,
        { method: "GET", headers: { "User-Agent": DESKTOP_UA, Accept: "application/json,*/*" } },
        5500,
        params.signal,
      );
      if (!encRes.ok) return [];
      const encJson = await encRes.json();
      const encryptedId = typeof encJson?.result === "string" ? encJson.result.trim() : "";
      if (!encryptedId || params.signal?.aborted) return [];

      const endpoint =
        params.type === "tv"
          ? `${VIDLINK_API}/tv/${encryptedId}/${season}/${episode}`
          : `${VIDLINK_API}/movie/${encryptedId}`;

      const apiRes = await timedFetch(
        endpoint,
        { method: "GET", headers: { ...VIDLINK_API_HEADERS, Accept: "application/json,*/*" } },
        7000,
        params.signal,
      );
      if (!apiRes.ok) return [];
      const data = await apiRes.json();
      const processed = processVidlinkPayload(data);

      let allItems = [...processed.streams];
      if (allItems.length === 0 && processed.playlists.length > 0) {
        const playlistUrl = processed.playlists[0];
        try {
          const m3uRes = await timedFetch(
            playlistUrl,
            { method: "GET", headers: VIDLINK_API_HEADERS },
            6000,
            params.signal,
          );
          if (m3uRes.ok) {
            const text = await m3uRes.text();
            const variants = parseVidlinkM3U8(text, playlistUrl, processed.arSubtitleUrl);
            if (variants.length > 0) {
              allItems = variants;
            } else if (text.includes("#EXTM3U")) {
              allItems = [
                {
                  url: playlistUrl,
                  quality: "1080p",
                  qn: 1080,
                  isHls: true,
                  arSubtitleUrl: processed.arSubtitleUrl,
                },
              ];
            }
          }
        } catch {}
      }

      const rawVl: FilmServerLink[] = allItems.map((item) => {
        const tier = qualityToTier(item.quality);
        return {
          id: `vidlink-${cacheKey}-${item.quality}`,
          name: "السيرفر VL",
          label: "السيرفر VL",
          url: item.url,
          directUrl: item.url,
          site: "vidlink",
          quality: `${item.quality} ${tier}`,
          qualityTier: tier,
          tier: item.quality,
          kind: item.isHls ? "hls" : "direct",
          type: item.isHls ? "hls" : "direct",
          isEmbed: false,
          hardsubbed: false,
          clientSideOnly: true,
          subtitleUrl: item.arSubtitleUrl,
          headers: pickVidlinkPlaybackHeaders(item.url, item.isHls, VIDLINK_API_HEADERS),
          note: "بث مباشر سريع من الهاتف",
        };
      });
      return filterLiveVerifiedLinks(rawVl, params.signal);
    } catch {
      return [];
    }
  });
}

// ═══════════════════════════════════════════════════════════════
// Unified Parallel Phone-Direct Runners (0% VPS bandwidth)
// ═══════════════════════════════════════════════════════════════
export async function resolveArabicDirectProvidersOnPhone(
  params: PhoneDirectParams,
): Promise<FilmServerLink[]> {
  const collected: FilmServerLink[] = [];
  const emit = (items: FilmServerLink[]) => {
    for (const item of items) {
      if (params.signal?.aborted) return;
      collected.push(item);
      params.onSource?.(item);
    }
  };
  await Promise.allSettled([
    resolveAkwamOnPhone(params).then(emit),
    resolveAflaamOnPhone(params).then(emit),
  ]);
  return collected;
}

export async function resolveGlobalDirectProvidersOnPhone(
  params: PhoneDirectParams,
): Promise<FilmServerLink[]> {
  if (params.isRegionalSkip || params.signal?.aborted) return [];
  const collected: FilmServerLink[] = [];
  const emit = (items: FilmServerLink[]) => {
    for (const item of items) {
      if (params.signal?.aborted) return;
      collected.push(item);
      params.onSource?.(item);
    }
  };
  await Promise.allSettled([
    resolveCastleOnPhone(params).then(emit),
    resolveVidLinkOnPhone(params).then(emit),
  ]);
  return collected;
}
