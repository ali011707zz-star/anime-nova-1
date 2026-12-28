import { Router, type Request } from "express";
import { scraperQueueMiddleware } from "../lib/scraperQueue.js";
import { getTelegramAnimeSources } from "../lib/telegramStorage.js";
import { getTelegramEpisodeById, getEpisodeFileSizeFallback, getStreamSigningSecret, streamTelegramEpisodeRange } from "../lib/telegramStorage.js";
import { parseHttpByteRange, verifyTgStreamToken } from "../lib/telegramStorageLogic.mjs";
import { logger } from "../lib/logger.js";
import { getDirectModeFlags, toDirectAnimeSource } from "../lib/directStreamMode.js";
import {
  SOURCE_AVAILABILITY_CONCURRENCY,
  orderAvailabilityJobs,
  sourceAvailabilityJobTimeoutMs,
  sourceAvailabilityScanTimeoutMs,
  sourceAvailabilityTimeoutMs,
} from "../lib/sourceAvailabilityPolicy.mjs";
import {
  evaluateAvailabilityEarlyStop,
  shouldEmitIncompleteScan,
} from "../lib/availabilityScanLogic.mjs";
import {
  getSourceAvailabilityCache,
  setSourceAvailabilityCache,
} from "../lib/sourceAvailabilityCache.mjs";
import {
  SANIME_API_PREFIX,
  SANIME_USER_AGENT,
  sanimeEpisodeVariants,
} from "../lib/sanimeSource.mjs";
import { createKawaiiApiResolver } from "../lib/kawaiiApiFailover.mjs";
import {
  classifySourceQuality,
  inspectHlsAvailability,
} from "../lib/sourceAvailabilityCheck.mjs";
import { findExactAniListTitleMatch, normalizeAniListTitle } from "../lib/aniListTitleMatch.mjs";
import { markKawaiiRecovered, notifyKawaiiIncident } from "../lib/kawaiiHealthAlert.js";
import { readExpressDecodedQueryString } from "../lib/proxyUrlPolicy.mjs";
import { buildMediaRequestHeaders, copyMediaResponse } from "../lib/mediaProxyCore.mjs";
import {
  cancelInspectedBody,
  collectInspectedBody,
  fetchWithHeaderTimeout,
  inspectReadableBody,
  startDelayedAbortableRequest,
  streamInspectedBody,
} from "../lib/mediaStreamTools.mjs";
import { rewriteHlsManifest } from "../lib/hlsManifestRewrite.mjs";
import { streamMultiRangeMediaVPS } from "../lib/multiRangeStreamer.js";
import { getAnimeFillerData } from "../services/fillerService.js";
import { getPersistentArabicTitles, savePersistentArabicTitles, getSavedTranslation } from "../services/episodeTitlesStore.js";
import { extractExplicitMangaChapters, arcChapterRangeForEpisode } from "../lib/episodeMangaChaptersLogic.mjs";
import { createHash, createHmac, createDecipheriv, createCipheriv, randomBytes } from "crypto";
import { execSync, execFile, spawn } from "child_process";
import { createReadStream, existsSync, writeFileSync, readFileSync, readdirSync, mkdirSync, rmSync, statSync, renameSync, openSync, writeSync, closeSync } from "fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { join as pathJoin } from "path";
import {
  makeSourceCacheKey,
  getFromSourceCache,
  setSourceCache,
  getOrCreateSourceFlight,
  shouldRefreshCache,
  cdnManifestGet,
  cdnManifestSet,
  getSubtitleCache,
  setSubtitleCache,
} from "../lib/sourceCache.js";
import { encryptProxyUrl, encryptParam, decryptParam, isEncrypted, isSafeExternalUrl, isSafeExternalUrlResolved, fetchExternalSafely, mediaAuthorizationKind, checkRateLimit, checkAppSecret, isTrustedInternalRequest } from "../lib/security.js";
import { isWebAdmin } from "./webAdmin.js";
import {
  fetchSafeExternalResponse,
  isAllowedStardimaPageUrl,
  probeStardimaMediaUrl,
} from "../lib/stardima-playback.mjs";
import { stardimaPlayableType } from "../jobs/stardima-catalog-utils.mjs";
import { ANIVEXA_SOURCES, getAnivexaSources, isAnivexaSite } from "../lib/anivexa.js";
import { decodeReanimeImageSegment } from "../lib/reanimeSource.js";
import { selectHlsVariantForQuality, normalizeTargetHlsQuality } from "../lib/hlsQualityFilter.js";
import { selectHlsPreferredAudio } from "../lib/hlsAudioRewrite.mjs";
import {
  CONSUMET_SOURCES,
  decodeEncryptedHlsPlaylist,
  getConsumetSources,
  isConsumetSite,
  probeHlsManifest,
  probeHlsQuality,
  probeHlsVariants,
} from "../lib/consumet.js";
import { sbSelect, sbUpsert, sbPatch } from "../lib/supabaseClient.js";
import { attachArabicTitles, findArabicAnimeTitles, getArabicAnimeTitleById, resolveArabicAnimeTitle } from "../lib/arabicAnimeTitles.js";
import { fetchAnimeRiftLatestEpisodes } from "../lib/animeRiftLatest.js";
import { mergeLatestEpisodesWithAnimeRift } from "../lib/animeRiftLatestLogic.mjs";
import {
  catalogQualityRank,
  getSourceCatalogHint,
  getSourceCatalogHints,
  type CatalogEpisodeHint,
} from "../lib/sourceCatalog.js";
import pg from "pg";
import { translate as nodeGoogleTranslate } from "node-google-translator";
import { translate as googletransTranslate } from "googletrans";
// Pool مباشر لـ translations_cache + anime_meta_ar (بدون Supabase REST)
let _tcPool: pg.Pool | null = null;
function getTcPool(): pg.Pool | null {
  if (!process.env.DATABASE_URL) return null;
  if (!_tcPool) _tcPool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
  return _tcPool;
}
async function pgTranslateGet(key: string): Promise<string | null> {
  try {
    const pool = getTcPool();
    if (!pool) return null;
    const r = await pool.query("SELECT translated FROM translations_cache WHERE cache_key=$1 LIMIT 1", [key]);
    return r.rows[0]?.translated ?? null;
  } catch { return null; }
}
async function pgTranslateSave(key: string, translated: string, from: string, to: string): Promise<void> {
  try {
    const pool = getTcPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO translations_cache (cache_key, translated, from_lang, to_lang)
       VALUES ($1,$2,$3,$4) ON CONFLICT (cache_key) DO UPDATE SET translated=EXCLUDED.translated`,
      [key, translated, from, to]
    );
  } catch { /* silent */ }
}
const router = Router();
// Disabled by the user; keep these out of both availability probes and
// playback extraction even if stale client/config data still requests them.
const TEMPORARILY_DISABLED_SOURCE_SITES = new Set<string>(["animekai", "anineko", "consumet_gogo", "animedar", "anslayer", "anifox", "anime4up2", "anime4up2_hard", "sanime", "animeify", "anifam"]); // anifam: standby backup only (see docs/anifam-standby-plan.md)

async function pipeWebMediaBody(
  body: ReadableStream<Uint8Array> | null,
  res: import("express").Response,
): Promise<void> {
  if (!body) {
    res.end();
    return;
  }
  await pipeline(Readable.fromWeb(body as any), res);
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const BASE_HDRS: Record<string, string> = {
  "User-Agent": BROWSER_UA,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
  "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
  Connection: "keep-alive",
};

// ── Lightweight media telemetry + bounded manifest cache ─────────────────────
// Keep this cache deliberately small and manifest-only. Segments/MP4s are never
// buffered here: they must flow through Readable.fromWeb() with backpressure.
type HlsManifestCacheEntry = {
  body: string;
  expiresAt: number;
};
const HLS_MANIFEST_CACHE = new Map<string, HlsManifestCacheEntry>();
const HLS_MANIFEST_INFLIGHT = new Map<string, Promise<string | null>>();
const HLS_MANIFEST_CACHE_MAX = 256;
const HLS_MANIFEST_TTL_MS = 4_000;
const HLS_MASTER_TTL_MS = 30_000;
const mediaMetrics = {
  activeMedia: 0,
  activeManifests: 0,
  mediaRequests: 0,
  manifestRequests: 0,
  upstreamErrors: 0,
  lastCpuSample: process.cpuUsage(),
  lastCpuAt: Date.now(),
  cpuPercent: 0,
};


// ── Parallel segment prefetch ─────────────────────────────────────────────
// Some dubbed-anime CDNs (VOE/Uqload mirrors) throttle each connection to
// ~45KB/s while parallel connections scale linearly. A player fetching HLS
// segments sequentially therefore buffers forever even on a fast network.
// When a predictable seg-N segment is requested through seg-proxy we fetch
// the next segments in parallel into a bounded memory cache, so the player
// receives them at full speed when it asks.
type SegPrefetchEntry = {
  promise: Promise<{ buf: Buffer; ct: string } | null>;
  buf?: Buffer;
  ct?: string;
  expiresAt: number;
};
const SEG_PREFETCH_CACHE = new Map<string, SegPrefetchEntry>();
const SEG_PREFETCH_MAX_ENTRIES = 160;
const SEG_PREFETCH_MAX_BYTES = 256 * 1024 * 1024;
const SEG_PREFETCH_AHEAD = 6;
let segPrefetchBytes = 0;

function segPrefetchKey(url: string, ref: string): string {
  return `${url}\n${ref}`;
}

function predictableSegmentUrls(url: string, ahead: number): string[] {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (!/(latencywriter-uplink\.com|uqload\.)/.test(host)) return [];
    const m = u.pathname.match(/seg-(\d+)(-v\d+\.m4s)$/i);
    if (!m) return [];
    const n = Number(m[1]);
    const out: string[] = [];
    for (let i = 1; i <= ahead; i++) {
      const next = new URL(url);
      next.pathname = u.pathname.replace(/seg-\d+(-v\d+\.m4s)$/i, `seg-${n + i}$1`);
      out.push(next.toString());
    }
    return out;
  } catch {
    return [];
  }
}

function evictSegPrefetchIfNeeded(): void {
  const now = Date.now();
  for (const [key, entry] of SEG_PREFETCH_CACHE) {
    if (entry.expiresAt <= now) {
      if (entry.buf) segPrefetchBytes -= entry.buf.length;
      SEG_PREFETCH_CACHE.delete(key);
    }
  }
  while (
    SEG_PREFETCH_CACHE.size >= SEG_PREFETCH_MAX_ENTRIES ||
    segPrefetchBytes >= SEG_PREFETCH_MAX_BYTES
  ) {
    const oldest = SEG_PREFETCH_CACHE.keys().next().value;
    if (!oldest) break;
    const entry = SEG_PREFETCH_CACHE.get(oldest);
    if (entry?.buf) segPrefetchBytes -= entry.buf.length;
    SEG_PREFETCH_CACHE.delete(oldest);
  }
}

function fetchSegmentIntoCache(
  url: string,
  ref: string,
  hdrs: Record<string, string>,
): Promise<{ buf: Buffer; ct: string } | null> {
  const key = segPrefetchKey(url, ref);
  const existing = SEG_PREFETCH_CACHE.get(key);
  if (existing && existing.expiresAt > Date.now()) return existing.promise;
  evictSegPrefetchIfNeeded();
  const entry: SegPrefetchEntry = {
    expiresAt: Date.now() + 10 * 60_000,
    promise: Promise.resolve(null),
  };
  entry.promise = (async () => {
      try {
        const r = await fetchExternalSafely(url, {
          headers: hdrs,
          signal: AbortSignal.timeout(120_000),
        });
        if (!r.ok || !r.body) {
          try { await r.body?.cancel(); } catch {}
          return null;
        }
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length === 0 || buf.length > 16 * 1024 * 1024) return null;
        const ct = r.headers.get("content-type") || "video/mp4";
        entry.buf = buf;
        entry.ct = ct;
        segPrefetchBytes += buf.length;
        return { buf, ct };
      } catch {
        return null;
      }
  })();
  SEG_PREFETCH_CACHE.set(key, entry);
  void entry.promise.then((result) => {
    if (!result && SEG_PREFETCH_CACHE.get(key) === entry) {
      SEG_PREFETCH_CACHE.delete(key);
    }
  });
  return entry.promise;
}

function prefetchNextSegments(
  url: string,
  ref: string,
  hdrs: Record<string, string>,
): void {
  for (const nextUrl of predictableSegmentUrls(url, SEG_PREFETCH_AHEAD)) {
    void fetchSegmentIntoCache(nextUrl, ref, hdrs);
  }
}

function hlsCacheKey(url: string, ref: string, manifestKey: string): string {
  return `${url}\n${ref}\n${manifestKey}`;
}

function hlsCacheTtl(url: string, body: string): number {
  // Never cache beyond an explicit epoch-style expiry embedded in a signed URL.
  const now = Date.now();
  let ttl = body.includes("#EXT-X-STREAM-INF") ? HLS_MASTER_TTL_MS : HLS_MANIFEST_TTL_MS;
  try {
    const parsed = new URL(url);
    for (const key of ["expires", "expires_at", "exp", "e"]) {
      const raw = parsed.searchParams.get(key);
      const value = raw ? Number(raw) : NaN;
      if (!Number.isFinite(value)) continue;
      const expiryMs = value < 10_000_000_000 ? value * 1000 : value;
      ttl = Math.min(ttl, Math.max(0, expiryMs - now - 1_000));
    }
  } catch {}
  return ttl;
}

function putHlsManifestCache(key: string, body: string, url: string): void {
  const ttl = hlsCacheTtl(url, body);
  if (ttl <= 0) return;
  if (HLS_MANIFEST_CACHE.size >= HLS_MANIFEST_CACHE_MAX) {
    const oldest = HLS_MANIFEST_CACHE.keys().next().value;
    if (oldest) HLS_MANIFEST_CACHE.delete(oldest);
  }
  HLS_MANIFEST_CACHE.set(key, { body, expiresAt: Date.now() + ttl });
}

function sampleMediaCpu(): void {
  const now = Date.now();
  const elapsedMs = now - mediaMetrics.lastCpuAt;
  if (elapsedMs < 500) return;
  const usage = process.cpuUsage(mediaMetrics.lastCpuSample);
  mediaMetrics.cpuPercent = Math.min(999, ((usage.user + usage.system) / 1000 / elapsedMs) * 100);
  mediaMetrics.lastCpuSample = process.cpuUsage();
  mediaMetrics.lastCpuAt = now;
}

// أحدث الحلقات تستخدم معرّف AnimeSlayer في الرابط، بينما مصادر البث
// (خصوصاً KW) تحتاج AniList ID. نحل العنوان مرة واحدة عند غياب AniList ID.
type AniListSourceMeta = {
  id: number;
  ts: number;
  titles: string[];
  romaji?: string;
  english?: string;
  native?: string;
};
const _titleAniListCache = new Map<string, AniListSourceMeta>();
const TITLE_ANILIST_TTL = 6 * 60 * 60 * 1000;

function normalizeAniTitle(value: string): string {
  return normalizeAniListTitle(value);
}

async function resolveAniListIdForSource(
  title: string,
  english: string | null,
  variants: string[],
  titleAr: string | null,
): Promise<number | undefined> {
  const candidates = Array.from(new Set(
    [english, title, ...variants, titleAr]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 1)
      .map(value => value.trim()),
  ));
  if (!candidates.length) return undefined;

  const cacheKey = normalizeAniTitle(candidates[0]);
  const cached = _titleAniListCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < TITLE_ANILIST_TTL) return cached.id;

  const query = `query($search:String!){Page(perPage:8){media(search:$search,type:ANIME){id title{romaji english native userPreferred}}}}`;
  for (const candidate of candidates) {
    try {
      const response = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", ...BASE_HDRS },
        body: JSON.stringify({ query, variables: { search: candidate } }),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) continue;
      const payload = await response.json() as any;
      const media = Array.isArray(payload?.data?.Page?.media) ? payload.data.Page.media : [];
      const match = findExactAniListTitleMatch(candidate, media);
      if (!match) continue;
      const id = Number(match?.id || 0);
      if (id > 0) {
        const titleValues = [
          match?.title?.romaji,
          match?.title?.english,
          match?.title?.native,
          match?.title?.userPreferred,
        ].filter((value): value is string => typeof value === "string" && value.trim().length > 1);
        _titleAniListCache.set(cacheKey, {
          id,
          ts: Date.now(),
          titles: Array.from(new Set(titleValues)),
          romaji: match?.title?.romaji || undefined,
          english: match?.title?.english || undefined,
          native: match?.title?.native || undefined,
        });
        return id;
      }
    } catch { /* try the next title variant */ }
  }
  return undefined;
}

function getCachedAniListSourceMeta(id: number): AniListSourceMeta | undefined {
  for (const meta of _titleAniListCache.values()) {
    if (meta.id === id) return meta;
  }
  return undefined;
}

/**
 * Upstream source sites occasionally reset connections or return transient
 * 5xx/429 responses. Retry those requests locally so a brief upstream issue
 * does not become an empty shared-cache result.
 */
async function fetchSourceWithRetry(
  input: string | URL,
  init: RequestInit = {},
  timeoutMs = 10_000,
  attempts = 2,
  parentSignal?: AbortSignal,
): Promise<Response | null> {
  for (let attempt = 0; attempt < Math.max(1, attempts); attempt++) {
    if (parentSignal?.aborted) return null;
    const controller = new AbortController();
    const abortFromParent = () => controller.abort(parentSignal?.reason);
    parentSignal?.addEventListener("abort", abortFromParent, { once: true });
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(input, {
        ...init,
        signal: controller.signal,
      });
      if (response.ok || (response.status < 500 && response.status !== 429)) {
        return response;
      }
    } catch {
      // Retry below; upstream failures are expected to be transient sometimes.
    } finally {
      clearTimeout(timeout);
      parentSignal?.removeEventListener("abort", abortFromParent);
    }
    if (parentSignal?.aborted) return null;
    if (attempt + 1 < attempts) {
      await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  return null;
}

// ── In-memory caches ──
const searchCache    = new Map<string, { result: any; ts: number }>();
const translateCache = new Map<string, string>();
const SEARCH_TTL     = 3_600_000;
const SRC_TTL        = 6 * 3_600_000;
const adarSlugCache  = new Map<string, { url: string | null; ts: number }>();

// CDN response cache
const cdnCache = new Map<string, { body: Buffer; ct: string; ts: number }>();
const CDN_CACHE_TTL = 15 * 60_000; // 15 دقيقة — كافية لمشاهدة فيلم كامل من cache
const CDN_CACHE_HOSTS = [
  "vault-13.owocdn.top", "owocdn.top", "kwik.cx",
];
function isCdnCacheable(url: string): boolean {
  try { return CDN_CACHE_HOSTS.some(h => new URL(url).hostname.endsWith(h)); } catch { return false; }
}
function evictCdnCache() {
  const now = Date.now();
  for (const [k, v] of cdnCache) { if (now - v.ts > CDN_CACHE_TTL) cdnCache.delete(k); }
}
setInterval(evictCdnCache, 2 * 60_000);
const adarSrcCache = new Map<string, { sources: UnifiedSource[]; ts: number }>();

// ── Known-dead / unplayable file hosts ──
const DEAD_FILE_HOSTS = [
  "4shared.com","solidfiles.com","d000d.com",
  "vadbam.net","vadbam.com","okfiles.com","gofile.io","uploadfiles.io","hexupload.net",
  "filerio.in","doodstream.com","dood.watch","dood.to","dood.la","dood.ws","dood.pm",
  "dooood.com","doodrive.com","megaup.net","1fichier.com",
  "bayfiles.com","uploadhaven.com","tusfiles.com","letsupload.co","letsupload.io","workupload.com",
  "hexload.com","mp4upload.com","uqload.net","uqload.com","file-up.org",
  "mega.nz","mega.co.nz","mediafire.com",
  "drive.google","docs.google","googleapis.com/drive",
  "ok.ru","odnoklassniki.ru","youtube.com","youtu.be",
  "cloudflareinsights.com","beacon.min.js",
  "jquery.min.js","bootstrap.min.js",
  ".css",".png",".jpg",".jpeg",".gif",".svg",".ico",
  "favicon","robots.txt","sitemap",
  "larhu.net","larhu.website","larhu.tv","larhu.me","larhu.io","larhu.org","larhu.co",
  "hubcloud.cx","hubcloud.co","hubcloud.fun",
  "file-upload.com","file-upload.org","file-upload.net","fileupload.pw","fileupload.net",
  "uptobox.com","uptobox.fr","upstream.to",
  "flashx.tv","gostream.site","embedrise.com",
  "megaplay.buzz",
  "dood.wf","dood.gg","dood.li","dood.re","dood.sh","dood.cx",
  "doodstream.io","ds2play.com","doods.pro",
];

// ── Embed-only hosts (skip server-side extraction) ──
// Hosts allowed as sandboxed iframe embed (vidmoly has Cloudflare Turnstile — can't extract server-side)
const VIDMOLY_HOSTS = ["vidmoly.biz","vidmoly.to","vidmoly.net"];
/** مواقع محمية بـ Cloudflare/Turnstile — مسموح بتمرير مصادرها كـ isEmbed لأن تطبيق
 * الموبايل يحاول حلها عبر WebView مخفي (IP سكني) قبل عرض بطاقة "يحتاج تطبيق أصلي".
 * بدون هذه القائمة تُحذف هذه المصادر بالكامل بواسطة سياسة iframe (mega/vidmoly فقط). */
const HIDDEN_RESOLVE_EMBED_HOSTS = ["fasel-hd.cam", "animelek.top", "animedar.com", "ristoanime"];
// مواقع تُحلَّل عبر متصفح خفي على جهاز المستخدم (WEBVIEW_RESOLVE_SITES في التطبيق) —
// روابط سيرفراتها متنوّعة (mp4plus/anafast/vidoba/... لماي سيما، عدة CDNs لويت أنمي)
// لذا نسمح بها بالاعتماد على site بدل مطابقة hostname واحد.
const HIDDEN_RESOLVE_EMBED_SITES = ["mycima", "moviz_time"];

// Hosts that cannot be extracted AND are NOT allowed as embed → skip entirely
const EMBED_ONLY_HOSTS = [
  "vidbm.com","vidbm.me","uptostream.com",
  "playerwish.com","wishfast.top",
  "streamvid.net","streamlare.com",
  "asnwish.com",
  "uqload.is","uqload.co","uqload.com",
  "dailymotion.com",
  "videa.hu",
  "vkvideo.ru","vk.com",
  "ok.ru","odnoklassniki.ru",
  "yourupload.com",
  "voe.sx","voe.tv",
  "megamax.me","megamax.io","megamax.tv",
];

const CLOUDFLARE_PATTERNS = ["just a moment", "cf_chl_"];

function isCloudflareBlock(html: string): boolean {
  const lower = html.toLowerCase();
  return CLOUDFLARE_PATTERNS.some(p => lower.includes(p));
}

// ════════════════════════════════════════════════════════════════════
//  cfGet — attempt fetch with browser-like headers (best-effort CF bypass)
//  Works on sites where CF JS challenge is not triggered server-side.
//  Returns null if Cloudflare blocks the request.
// ════════════════════════════════════════════════════════════════════
const CF_BROWSER_HDRS: Record<string, string> = {
  "sec-ch-ua": '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
  "upgrade-insecure-requests": "1",
  "accept-language": "ar,en-US;q=0.9,en;q=0.8",
};

async function cfProxyPost(
  url: string,
  body: string,
  contentType = "application/x-www-form-urlencoded",
  referer?: string,
  timeoutMs = 12000,
): Promise<string | null> {
  if (!(await isSafeExternalUrlResolved(url))) return null;
  const now = Date.now();
  if (_cfProxyAlive === null || now - _cfProxyCheckedAt > 60_000) {
    try {
      const h = await fetch(`${CF_PROXY_BASE}/health`, { signal: AbortSignal.timeout(2000) });
      _cfProxyAlive = h.ok;
    } catch { _cfProxyAlive = false; }
    _cfProxyCheckedAt = now;
  }
  if (!_cfProxyAlive) return null;
  try {
    const proxyUrl = new URL(`${CF_PROXY_BASE}/fetch`);
    proxyUrl.searchParams.set("url", url);
    proxyUrl.searchParams.set("method", "POST");
    if (referer) proxyUrl.searchParams.set("ref", referer);
    proxyUrl.searchParams.set("timeout", String(Math.floor(timeoutMs / 1000)));
    const r = await fetch(proxyUrl.toString(), {
      method: "POST",
      headers: { "Content-Type": contentType, "X-Requested-With": "XMLHttpRequest" },
      body,
      signal: AbortSignal.timeout(timeoutMs + 2000),
    });
    if (!r.ok) return null;
    const text = await r.text();
    if (text.length < 10) return null;
    return text;
  } catch { _cfProxyAlive = false; return null; }
}

async function cfGet(url: string, extraHdrs: Record<string, string> = {}): Promise<string | null> {
  try {
    const r = await fetchExternalSafely(url, {
      headers: { ...BASE_HDRS, ...CF_BROWSER_HDRS, ...extraHdrs },
      signal: AbortSignal.timeout(12000),
    });
    if (r.ok) {
      const html = await r.text();
      return isCloudflareBlock(html) ? null : html;
    }
    /* ── nomore403 bypass: retry with IP-spoofing / path-override headers ── */
    if (r.status === 403 || r.status === 401) {
      const bypassHdrs: Record<string, string>[] = [
        { "X-Forwarded-For": "127.0.0.1", "X-Real-IP": "127.0.0.1" },
        { "X-Originating-IP": "127.0.0.1", "X-Remote-IP": "127.0.0.1", "X-Client-IP": "127.0.0.1" },
        { "X-Original-URL": "/", "X-Rewrite-URL": "/" },
        { "X-Custom-IP-Authorization": "127.0.0.1" },
      ];
      for (const bh of bypassHdrs) {
        try {
          const r2 = await fetchExternalSafely(url, {
            headers: { ...BASE_HDRS, ...CF_BROWSER_HDRS, ...extraHdrs, ...bh },
            signal: AbortSignal.timeout(10000),
          });
          if (r2.ok) {
            const html2 = await r2.text();
            if (!isCloudflareBlock(html2)) return html2;
          }
        } catch { /* try next */ }
      }
    }
    return null;
  } catch { return null; }
}

// ════════════════════════════════════════════════════════════════════
//  cycleTLSGet — TLS fingerprint spoofing via CycleTLS (JA3/Chrome120)
//  Bypasses Cloudflare TLS fingerprint detection.
//  NOTE: r.data is a Buffer — NOT r.body (confirmed from tests).
//  Does NOT solve JS IUAM/Managed Challenge — for that use cfProxyGet.
// ════════════════════════════════════════════════════════════════════
const CYCLE_JA3 =
  "771,4865-4866-4867-49195-49199-49196-49200-52393-52392-49171-49172-156-157-47-53," +
  "0-23-65281-10-11-35-16-5-13-18-51-45-43-27-21,29-23-24,0";
const CYCLE_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

let _cycleTLS: any = null;
let _cycleTLSPending: Promise<any> | null = null;

async function getCycleTLS(): Promise<any> {
  if (_cycleTLS) return _cycleTLS;
  if (_cycleTLSPending) return _cycleTLSPending;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const initCycleTLS = require("cycletls");
    _cycleTLSPending = initCycleTLS().then((c: any) => {
      _cycleTLS = c;
      _cycleTLSPending = null;
      return c;
    });
    return _cycleTLSPending;
  } catch (e: any) {
    console.warn("[CycleTLS] init failed:", e?.message);
    return null;
  }
}

async function cycleTLSGet(url: string, referer?: string): Promise<string | null> {
  if (!(await isSafeExternalUrlResolved(url))) return null;
  try {
    const client = await getCycleTLS();
    if (!client) return null;
    const r = await client.get(url, {
      ja3: CYCLE_JA3,
      userAgent: CYCLE_UA,
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ar,en;q=0.9",
        ...(referer ? { Referer: referer } : {}),
      },
    });
    if (r.status !== 200) return null;
    // CycleTLS response body is in r.data (Buffer) — NOT r.body
    const text: string = Buffer.isBuffer(r.data)
      ? r.data.toString("utf-8")
      : typeof r.data === "string" ? r.data : "";
    if (!text || isCloudflareBlock(text)) return null;
    return text;
  } catch { return null; }
}

// ════════════════════════════════════════════════════════════════════
//  cfProxyGet — fetches via Python curl_cffi proxy (port 8000 locally)
//  على VPS: CF_PROXY_BASE = http://localhost:8000 (مباشر)
//  على Replit: NOVA_PROXY_BASE=https://anime-nova.top → /api/cfproxy
// ════════════════════════════════════════════════════════════════════
const CF_PROXY_PORT = process.env.CF_PROXY_PORT || "8000";
const _NOVA_PROXY_BASE = process.env.NOVA_PROXY_BASE;
const CF_PROXY_BASE = _NOVA_PROXY_BASE
  ? `${_NOVA_PROXY_BASE}/api/cfproxy`
  : `http://localhost:${CF_PROXY_PORT}`;
// The VPS cf-proxy may require its internal key for binary media streams.
// Keep it server-side; it is never included in client-facing URLs.
const CF_PROXY_KEY = process.env.CF_PROXY_KEY || "";
const CF_WORKER_URL = process.env.CF_WORKER_URL || "";
let _cfProxyAlive: boolean | null = null;
let _cfProxyCheckedAt = 0;

// cfProxyChainFetch — يجلب url1 ثم url2 بنفس الجلسة (session-persistent cookies)
// يُستخدم لـ FaselHD: player_token مرتبط بـ session cookies من صفحة الحلقة
async function cfProxyChainFetch(
  url1: string,
  url2: string,
  ref1?: string,
  timeoutMs = 20_000,
): Promise<string | null> {
  if (!(await isSafeExternalUrlResolved(url1)) || !(await isSafeExternalUrlResolved(url2))) return null;
  const now = Date.now();
  if (_cfProxyAlive === null || now - _cfProxyCheckedAt > 60_000) {
    try {
      const h = await fetch(`${CF_PROXY_BASE}/health`, { signal: AbortSignal.timeout(2000) });
      _cfProxyAlive = h.ok;
    } catch { _cfProxyAlive = false; }
    _cfProxyCheckedAt = now;
  }
  if (!_cfProxyAlive) return null;

  try {
    const params = new URLSearchParams({ url1, url2, timeout: String(Math.floor(timeoutMs / 1000)) });
    if (ref1) params.set("ref1", ref1);
    const r = await fetch(`${CF_PROXY_BASE}/chain-fetch?${params}`, {
      signal: AbortSignal.timeout(timeoutMs + 5_000),
    });
    const chainSize2 = parseInt(r.headers.get("X-Chain-Size2") || "0");
    if (!r.ok || chainSize2 < 100) return null;
    return await r.text();
  } catch { _cfProxyAlive = false; return null; }
}

async function cfProxyGet(
  url: string,
  referer?: string,
  timeoutMs = 18000,
): Promise<string | null> {
  if (!(await isSafeExternalUrlResolved(url))) return null;
  // Health-check proxy once per 60s
  const now = Date.now();
  if (_cfProxyAlive === null || now - _cfProxyCheckedAt > 60_000) {
    try {
      const h = await fetch(`${CF_PROXY_BASE}/health`, { signal: AbortSignal.timeout(2000) });
      _cfProxyAlive = h.ok;
    } catch { _cfProxyAlive = false; }
    _cfProxyCheckedAt = now;
  }

  if (_cfProxyAlive) {
    try {
      const proxyUrl = new URL(`${CF_PROXY_BASE}/fetch`);
      proxyUrl.searchParams.set("url", url);
      if (referer) proxyUrl.searchParams.set("ref", referer);
      proxyUrl.searchParams.set("timeout", String(Math.floor(timeoutMs / 1000)));
      const r = await fetch(proxyUrl.toString(), { signal: AbortSignal.timeout(timeoutMs + 2000) });
      const cfBlocked = r.headers.get("x-cf-blocked") === "1";
      if (!r.ok || cfBlocked) return null;
      return await r.text();
    } catch { _cfProxyAlive = false; }
  }

  // Fallback to regular cfGet
  return cfGet(url, referer ? { Referer: referer } : {});
}

// Binary companion for the local curl_cffi proxy. Reanime's media CDN
// rejects the VPS fetch implementation, while the dedicated stream route
// preserves the browser fingerprint, Referer, Origin, and Range headers.
async function cfProxyStreamFetch(
  url: string,
  referer?: string,
  range?: string,
  externalSignal?: AbortSignal,
): Promise<Response | null> {
  if (!(await isSafeExternalUrlResolved(url))) return null;
  try {
    const streamUrl = new URL(`${CF_PROXY_BASE}/stream`);
    streamUrl.searchParams.set("url", url);
    if (referer) streamUrl.searchParams.set("ref", referer);
    if (CF_PROXY_KEY) streamUrl.searchParams.set("key", CF_PROXY_KEY);
    const headers: Record<string, string> = {};
    if (range) headers.Range = range;
    return await fetchWithHeaderTimeout(
      fetch,
      streamUrl,
      { headers, ...(externalSignal ? { signal: externalSignal } : {}) },
      35_000,
    );
  } catch {
    return null;
  }
}

function buildCfWorkerUrl(url: string, ref: string): string | null {
  if (!CF_WORKER_URL || !CF_PROXY_KEY) return null;
  try {
    const key = Buffer.from(CF_PROXY_KEY.padEnd(32, "0").slice(0, 32));
    const iv = randomBytes(12);
    const payload = JSON.stringify({
      url,
      ref,
      exp: Math.floor(Date.now() / 1000) + 6 * 60 * 60,
    });
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
    const token = iv.toString("hex") + Buffer.concat([encrypted, cipher.getAuthTag()]).toString("hex");
    const workerUrl = new URL(CF_WORKER_URL);
    workerUrl.searchParams.set("t", token);
    return workerUrl.toString();
  } catch {
    return null;
  }
}

async function fetchViaCfWorker(
  url: string,
  ref: string,
  range?: string,
  externalSignal?: AbortSignal,
): Promise<Response | null> {
  if (!(await isSafeExternalUrlResolved(url))) return null;
  const workerUrl = buildCfWorkerUrl(url, ref);
  if (!workerUrl) return null;
  const headers: Record<string, string> = {};
  if (range) headers.Range = range;
  try {
    return await fetchWithHeaderTimeout(
      fetch,
      workerUrl,
      { headers, ...(externalSignal ? { signal: externalSignal } : {}) },
      12_000,
    );
  } catch {
    return null;
  }
}

async function fetchMediaUpstream(
  url: string,
  ref: string,
  headers: Record<string, string>,
  range: string | undefined,
  signal: AbortSignal,
): Promise<Response> {
  const directRaceAbort = new AbortController();
  const directSignal = AbortSignal.any([signal, directRaceAbort.signal]);
  const directPromise = fetchExternalSafely(url, { headers, signal: directSignal }).then(
    response => ({ kind: "direct", response } as const),
    error => ({ kind: "direct-error", error } as const),
  );
  const pendingHedge = startDelayedAbortableRequest(
    2500,
    signal,
    hedgeSignal => cfProxyStreamFetch(url, ref, range, hedgeSignal),
  );
  const cancelHedge = () => pendingHedge.cancel();
  const hedgePromise = pendingHedge.promise.then(async response => {
    if (response?.ok) return { kind: "cf", response };
    try { await response?.body?.cancel(); } catch {}
    return { kind: "cf-error" };
  });
  const tryWorkerFallback = async (): Promise<Response | null> => {
    const response = await fetchViaCfWorker(url, ref, range, signal);
    if (response?.ok) {
      console.info(`[media-hedge] route=cf-worker host=${safeHost(url)}`);
      return response;
    }
    if (response) {
      console.warn(`[media-hedge] route=cf-worker rejected host=${safeHost(url)} status=${response.status}`);
      try { await response.body?.cancel(); } catch {}
    }
    return null;
  };

  const first: any = await Promise.race([directPromise, hedgePromise]);
  if (first.kind === "direct" && first.response.ok) {
    cancelHedge();
    return first.response;
  }
  if (first.kind === "cf" && first.response.ok) {
    directRaceAbort.abort();
    console.info(`[media-hedge] route=cf host=${safeHost(url)}`);
    return first.response;
  }

  if (first.kind === "direct" || first.kind === "direct-error") {
    // A definitive primary failure makes the alternate useful immediately;
    // do not wait out the remaining hedge delay before starting it.
    pendingHedge.start();
    const alternate: any = await hedgePromise;
    if (alternate.kind === "cf" && alternate.response.ok) {
      directRaceAbort.abort();
      console.info(`[media-hedge] route=cf host=${safeHost(url)}`);
      return alternate.response;
    }
    cancelHedge();
    const workerResponse = await tryWorkerFallback();
    if (workerResponse) {
      directRaceAbort.abort();
      if (first.kind === "direct") {
        try { await first.response.body?.cancel(); } catch {}
      }
      return workerResponse;
    }
    if (first.kind === "direct") {
      try { await first.response.body?.cancel(); } catch {}
      return first.response;
    }
    throw first.error;
  }

  const direct: any = await directPromise;
  cancelHedge();
  if (direct.kind === "direct" && direct.response.ok) return direct.response;
  const workerResponse = await tryWorkerFallback();
  if (workerResponse) {
    if (direct.kind === "direct") {
      try { await direct.response.body?.cancel(); } catch {}
    }
    return workerResponse;
  }
  if (direct.kind === "direct") {
    try { await direct.response.body?.cancel(); } catch {}
    return direct.response;
  }
  throw direct.error;
}

// ════════════════════════════════════════════════════════════════════
//  denoProxyGet — جلب HTML عبر Deno Deploy proxy (IP مختلف عن Replit)
//  يُستخدم فقط لسحب روابط الحلقات من مواقع تحجب IP Replit تحديداً.
//  يُفعَّل عبر env vars: DENO_PROXY_URL + DENO_PROXY_SECRET (اختياري)
//  لا يُستخدم للمصادقة أو التخزين أو أي شيء آخر — scraping فقط.
// ════════════════════════════════════════════════════════════════════
const DENO_PROXY_URL    = (process.env.DENO_PROXY_URL    || "").replace(/\/$/, "");
const DENO_PROXY_SECRET = process.env.DENO_PROXY_SECRET  || "";
let _denoProxyAlive: boolean | null = null;
let _denoProxyCheckedAt = 0;

async function denoProxyGet(
  url: string,
  referer?: string,
  extraHeaders: Record<string, string> = {},
  timeoutMs = 20000,
): Promise<string | null> {
  if (!DENO_PROXY_URL) return null;
  if (!(await isSafeExternalUrlResolved(url))) return null;

  // Health-check الـ proxy مرة كل 120 ثانية
  const now = Date.now();
  if (_denoProxyAlive === null || now - _denoProxyCheckedAt > 120_000) {
    try {
      const h = await fetch(`${DENO_PROXY_URL}/health`, {
        headers: DENO_PROXY_SECRET ? { "X-Proxy-Key": DENO_PROXY_SECRET } : {},
        signal: AbortSignal.timeout(5000),
      });
      _denoProxyAlive = h.ok;
    } catch { _denoProxyAlive = false; }
    _denoProxyCheckedAt = now;
  }
  if (!_denoProxyAlive) return null;

  try {
    const proxyUrl = new URL(DENO_PROXY_URL);
    proxyUrl.searchParams.set("url", url);
    if (referer) proxyUrl.searchParams.set("ref", referer);
    if (Object.keys(extraHeaders).length) {
      proxyUrl.searchParams.set("headers", JSON.stringify(extraHeaders));
    }

    const reqHeaders: Record<string, string> = {};
    if (DENO_PROXY_SECRET) reqHeaders["X-Proxy-Key"] = DENO_PROXY_SECRET;

    const r = await fetch(proxyUrl.toString(), {
      headers: reqHeaders,
      signal: AbortSignal.timeout(timeoutMs + 3000),
    });
    if (!r.ok) return null;
    const text = await r.text();
    return text.length > 50 ? text : null;
  } catch { _denoProxyAlive = false; return null; }
}

// ════════════════════════════════════════════════════════════════════
//  orkestGet — يستخدم CF_PROXY_BASE (curl_cffi + primp محلي)
// ════════════════════════════════════════════════════════════════════
async function orkestGet(
  url: string,
  referer?: string,
  timeoutMs = 25000,
): Promise<string | null> {
  // cfProxy (curl_cffi + primp) — hopx حُذف نهائياً
  return await cfProxyGet(url, referer, timeoutMs).catch(() => null);
}

// ════════════════════════════════════════════════════════════════════
//  scrapingAntGet — جلب HTML عبر ScrapingAnt (10,000 كريدت/شهر مجاناً)
//  Chrome headless حقيقي — يتجاوز Cloudflare
//  التسجيل المجاني: https://app.scrapingant.com/signup (بدون بطاقة بنك)
//  يتطلب: SCRAPINGANT_KEY في env vars
// ════════════════════════════════════════════════════════════════════
const SCRAPINGANT_KEY = process.env.SCRAPINGANT_KEY || "";

async function scrapingAntGet(
  url: string,
  opts: { browser?: boolean; timeoutMs?: number } = {},
): Promise<string | null> {
  if (!SCRAPINGANT_KEY) return null;
  if (!(await isSafeExternalUrlResolved(url))) return null;
  const { browser = false, timeoutMs = 35000 } = opts;
  try {
    // browser=true → 10 كريدت (يحل JS Challenge) | browser=false → 1 كريدت (HTML فقط)
    const apiUrl = new URL("https://api.scrapingant.com/v2/general");
    apiUrl.searchParams.set("url", url);
    apiUrl.searchParams.set("x-api-key", SCRAPINGANT_KEY);
    if (browser) apiUrl.searchParams.set("browser", "true");
    const r = await fetch(apiUrl.toString(), { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) {
      console.warn(`[scrapingant] ${r.status} for ${url}`);
      return null;
    }
    const text = await r.text();
    if (isCloudflareBlock(text)) return null;
    return text.length > 50 ? text : null;
  } catch (e: any) {
    console.warn(`[scrapingant] error: ${e.message}`);
    return null;
  }
}

// ════════════════════════════════════════════════════════════════════
// hopxProxyGet — معطَّل نهائياً (hopx-manager حُذف 2026-08-03)
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function hopxProxyGet(_url: string, _ref?: string, _t?: number): Promise<string | null> { return null; }

// hopxBrowserExtract — معطَّل (hopx-manager حُذف)
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function hopxBrowserExtract(
  _url: string, _referer?: string, _timeoutMs = 25000,
): Promise<{ url: string; type: "hls" | "mp4" } | null> { return null; }


// ════════════════════════════════════════════════════════════════════
//  extractViaYtDlp — استخراج رابط مباشر من embed page عبر yt-dlp
//  تعمل بشكل ممتاز مع: videa.hu · mp4upload · أي embed تدعمه yt-dlp
// ════════════════════════════════════════════════════════════════════
async function extractViaYtDlp(
  embedUrl: string,
  referer?: string,
  timeoutMs = 25000,
  format = "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best",
): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    const args = [
      "--no-warnings",
      "--no-download",
      "--get-url",
      "--no-playlist",
      "-f", format,
    ];
    if (referer) {
      args.push("--add-header", `Referer:${referer}`);
    }
    args.push(embedUrl);

    const timer = setTimeout(() => resolve(null), timeoutMs);
    execFile("/usr/local/bin/yt-dlp", args, { timeout: timeoutMs }, (err, stdout) => {
      clearTimeout(timer);
      if (err || !stdout.trim()) { resolve(null); return; }
      // bestvideo+bestaudio يُرجع سطرين (video URL + audio URL) — نأخذ الأول فقط
      const urls = stdout.trim().split("\n").map((l: string) => l.trim()).filter((l: string) => l.startsWith("http"));
      resolve(urls[0] ?? null);
    });
  });
}

/** استخرج جودة الفيديو من رابط videa.hu (w1080p/w720p/360p/…) */
function videaQualityFromUrl(url: string): { quality: string; qualityRank: number } {
  const m = url.match(/\/(?:w(\d+)p|(\d+)p)\//);
  const h = m ? parseInt(m[1] ?? m[2], 10) : 0;
  if (h >= 1080) return { quality: "FHD", qualityRank: 11 };
  if (h >= 720)  return { quality: "HD",  qualityRank: 9  };
  if (h >= 480)  return { quality: "SD+", qualityRank: 7  };
  if (h >= 360)  return { quality: "SD",  qualityRank: 5  };
  return { quality: "SD", qualityRank: 5 };
}

//  smartFetch — جلب ذكي يجرب كل الوسائل بالترتيب (تلقائياً)
//  1. cfProxy (curl_cffi + primp محلي)
//  2. ScrapingAnt (Chrome headless — آخر خيار لتوفير الكريدت)
//  ملاحظة: hopx حُذف نهائياً 2026-08-03
// ════════════════════════════════════════════════════════════════════
async function smartFetch(
  url: string,
  opts: { referer?: string; timeoutMs?: number; forceAnt?: boolean } = {},
): Promise<string | null> {
  const { referer, timeoutMs = 20000, forceAnt = false } = opts;

  // 1) cfProxy (curl_cffi + primp) — المحلي الأسرع
  const fromProxy = await cfProxyGet(url, referer, timeoutMs).catch(() => null);
  if (fromProxy && !isCloudflareBlock(fromProxy)) return fromProxy;

  // 2) ScrapingAnt — الأقوى لكن يستهلك كريدت أكثر
  if (SCRAPINGANT_KEY) {
    const fromAnt = await scrapingAntGet(url, { browser: forceAnt, timeoutMs: timeoutMs + 15000 });
    if (fromAnt) return fromAnt;
  }

  return null;
}

// ════════════════════════════════════════════════════════════════════
//  UTILITIES
// ════════════════════════════════════════════════════════════════════

function normalize(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
}
function similarity(a: string, b: string) {
  a = normalize(a); b = normalize(b);
  if (a === b) return 1;
  const aWords = a.split(" ").length;
  const bWords = b.split(" ").length;
  // If b includes a: a is a prefix/subset of b (a is shorter query, b is longer site title)
  // Penalise by word-count ratio so "dragon ball super" doesn't score 0.85 for "dragon ball super broly"
  if (b.includes(a)) {
    const ratio = aWords / bWords; // 0..1, lower = a covers less of b
    return 0.85 * (0.4 + ratio * 0.6); // range: 0.34 (very short a) → 0.85 (a≈b)
  }
  // If a includes b (a is longer, b is a subset) → penalise by word-count ratio
  if (a.includes(b)) {
    const ratio = bWords / aWords; // 0..1, lower = b covers less of a
    return 0.85 * (0.4 + ratio * 0.6); // range: 0.34 (very short b) → 0.85 (b≈a)
  }
  const aw = a.split(" ");
  const bw = b.split(" ");
  // Fuzzy word match: also match if one word is a prefix of the other (≥4 chars)
  // e.g. "haikyu" matches "haikyuu", "boku" matches "bokurano"
  const matches = bw.filter(bWord =>
    aw.some(aWord =>
      aWord === bWord ||
      (aWord.length >= 4 && bWord.length >= 4 &&
        (aWord.startsWith(bWord) || bWord.startsWith(aWord)))
    )
  ).length;
  return matches / Math.max(aw.length, bw.length);
}

/**
 * Similarity that works for mixed Arabic-English slug strings.
 * Replaces non-ASCII chars and hyphens with spaces before comparing,
 * so "انمي-ون-بيس-one-piece-hg" → "one piece hg" which matches "One Piece".
 */
function asciiSimilarity(a: string, b: string): number {
  const toAscii = (s: string) => s.replace(/[^\x00-\x7F]/g, " ").replace(/-/g, " ");
  return similarity(toAscii(a), b);
}

/** All AniList title forms accepted by source catalogues. */
function titleQueries(
  title: string,
  english: string | null,
  variants: string[] = [],
): string[] {
  return [...new Set([title, english, ...variants]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map(value => value.trim()))];
}
/**
 * Stricter similarity for movie/OVA matching:
 * Combines normal similarity with a character-length ratio penalty.
 * Prevents "Dragon Ball Super" (18 chars) from matching "Dragon Ball Super: Broly" (24 chars) too closely.
 */
function strictMovieSimilarity(siteTitle: string, queryTitle: string): number {
  const base = Math.max(
    similarity(siteTitle, queryTitle),
    asciiSimilarity(siteTitle, queryTitle),
  );
  const aN = normalize(siteTitle), bN = normalize(queryTitle);
  if (!aN || !bN) return base;
  const lenRatio = Math.min(aN.length, bN.length) / Math.max(aN.length, bN.length);
  // If char lengths differ by more than 35%, apply additional length penalty
  if (lenRatio < 0.65) return base * lenRatio;
  return base;
}
// ─── Multi-criteria matching helpers ─────────────────────────────────────────

/**
 * Extracts the season/part number from any title string.
 * Handles Arabic ("الموسم الثاني"), English ("Season 2", "2nd Season"),
 * Roman numerals ("II", "III"), and bare trailing digits ("Dragon Ball Super 2").
 * Returns null if no explicit season marker found (treated as season 1 / unknown).
 */
function extractSeasonNum(title: string): number | null {
  if (!title) return null;
  const t = title.toLowerCase();
  // Arabic ordinals for الموسم / الجزء context
  const arOrdinals: [string, number][] = [
    ["العاشر",10],["التاسع",9],["الثامن",8],["السابع",7],
    ["السادس",6],["الخامس",5],["الرابع",4],["الثالث",3],["الثاني",2],
  ];
  if (t.includes("الموسم") || t.includes("الجزء")) {
    for (const [ar, n] of arOrdinals) { if (t.includes(ar)) return n; }
    const dm = t.match(/(?:الموسم|الجزء)\s*(\d+)/); if (dm) return parseInt(dm[1]);
  }
  // English "Season N" / "Nth Season" / "Cour N"
  let m = t.match(/\b(?:season|cour)\s*(\d+)\b/i); if (m) return parseInt(m[1]);
  m = t.match(/\b(\d+)(?:st|nd|rd|th)\s+(?:season|cour)\b/i); if (m) return parseInt(m[1]);
  // Part N / Part-N
  m = t.match(/\bpart[-\s]*(\d+)\b/i); if (m) return parseInt(m[1]);
  // S2, S3 … S9 (S1 → null same as no marker)
  m = t.match(/\bs([2-9]|1[0-9])\b/i); if (m) return parseInt(m[1]);
  // Roman numerals as standalone words (order: longer first to avoid partial match)
  const romMap: [RegExp, number][] = [
    [/\bviii\b/, 8],[/\bvii\b/, 7],[/\bvi\b/, 6],[/\biv\b/, 4],
    [/\biii\b/, 3],[/\bii\b/, 2],
  ];
  for (const [re, n] of romMap) { if (re.test(t)) return n; }
  // Bare trailing digit ≥ 2 with word boundary (e.g. "Sword Art Online 2")
  m = t.match(/\b([2-9])\s*$/); if (m) return parseInt(m[1]);
  return null;
}

/** Context object for multi-criteria matching — passed through scraper call chain */
interface MatchCtx {
  romaji: string;
  english?: string | null;
  native?: string | null;
  year?: number | null;       // AniList seasonYear
  totalEps?: number | null;   // AniList total episodes
  seasonNum?: number | null;  // expected season number (derived from romaji/english title)
  isMovie: boolean;
  scraper: string;            // label for console.log
}

/**
 * Multi-criteria match score.
 * Combines title similarity + year bonus + season number match + ep count hint.
 * Returns score (0..1.2, slightly above 1 for excellent multi-signal matches)
 * and a human-readable log string.
 *
 * Usage: replace `similarity(siteTitle, queryTitle) > threshold`
 *        with    `multiScore(siteTitle, ctx).score > threshold`
 */
function multiScore(
  siteTitle: string,
  ctx: MatchCtx,
  siteYear?: number | null,
  siteTotalEps?: number | null,
): { score: number; log: string } {
  const { romaji, english, native, year, totalEps, seasonNum, isMovie, scraper } = ctx;
  const simFn = isMovie ? strictMovieSimilarity : similarity;

  // 1. Base title similarity — max across all known title variants
  const baseSim = Math.max(
    simFn(siteTitle, romaji),
    english  ? simFn(siteTitle, english) : 0,
    native   ? simFn(siteTitle, native)  : 0,
    asciiSimilarity(siteTitle, romaji),
    english  ? asciiSimilarity(siteTitle, english) : 0,
  );

  let score = baseSim;
  const parts: string[] = [`base=${baseSim.toFixed(2)}`];

  // 2. Year match bonus / penalty (only when both sides available)
  if (siteYear && year) {
    const diff = Math.abs(siteYear - year);
    if (diff === 0)      { score += 0.15; parts.push(`year✓+0.15`); }
    else if (diff === 1) { score += 0.05; parts.push(`year≈+0.05`); }
    else if (diff <= 3)  {                parts.push(`year~`); }
    else                 { score -= 0.15; parts.push(`year✗-0.15`); }
  }

  // 3. Season number match / mismatch
  const siteSeasonNum = extractSeasonNum(siteTitle);
  if (seasonNum !== null && seasonNum !== undefined) {
    if (siteSeasonNum !== null) {
      if (siteSeasonNum === seasonNum) { score += 0.12; parts.push(`s${siteSeasonNum}✓+0.12`); }
      else                            { score -= 0.25; parts.push(`s${siteSeasonNum}≠s${seasonNum}-0.25`); }
    } else if (seasonNum >= 2) {
      // Expected season ≥2 but site title has no season marker → likely wrong season
      score -= 0.10; parts.push(`noSMark(exp:s${seasonNum})-0.10`);
    }
  }

  // 4. Episode count proximity (small bonus, never penalise)
  if (siteTotalEps && totalEps && totalEps > 0) {
    const ratio = Math.min(siteTotalEps, totalEps) / Math.max(siteTotalEps, totalEps);
    if (ratio >= 0.90) { score += 0.05; parts.push(`eps≈+0.05`); }
  }

  const clamped = Math.max(0, Math.min(1.2, score));
  const log = `[match:${scraper}] "${siteTitle}" ${parts.join(" | ")} = ${clamped.toFixed(3)}`;
  console.log(log);
  return { score: clamped, log };
}

function toSlug(s: string): string {
  return s.toLowerCase()
    .replace(/[^\w\s-]/g, " ").trim()
    .replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

/**
 * Build stable, language-aware search slugs without adding a runtime
 * dependency.  ASCII slugs are useful to Arabic/Latin catalogues, while the
 * Unicode slug keeps Japanese, Korean, Chinese, and other native titles
 * searchable instead of silently dropping their characters.
 */
const ARABIC_TRANSLITERATION: Record<string, string> = {
  ا: "a", أ: "a", إ: "i", آ: "a", ء: "a", ؤ: "w", ئ: "y",
  ب: "b", ت: "t", ث: "th", ج: "j", ح: "h", خ: "kh", د: "d",
  ذ: "dh", ر: "r", ز: "z", س: "s", ش: "sh", ص: "s", ض: "d",
  ط: "t", ظ: "z", ع: "a", غ: "gh", ف: "f", ق: "q", ك: "k",
  ل: "l", م: "m", ن: "n", ه: "h", و: "w", ي: "y", ى: "a",
  ة: "a", لا: "la",
};

function transliterateTitle(value: string): string {
  let out = value.normalize("NFKD").replace(/\p{M}/gu, "");
  for (const [from, to] of Object.entries(ARABIC_TRANSLITERATION)) {
    out = out.split(from).join(to);
  }
  return out
    .replace(/[^\p{ASCII}\p{L}\p{N}]+/gu, " ")
    .normalize("NFKD")
    .replace(/[^\x00-\x7F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function unicodeSlug(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function buildAnimeSlugs(titles: string[]): string[] {
  const slugs = new Set<string>();
  for (const raw of titles) {
    const title = String(raw || "").trim();
    if (!title) continue;
    const nativeSlug = unicodeSlug(title);
    if (nativeSlug) slugs.add(nativeSlug);
    const latin = transliterateTitle(title);
    const latinSlug = toSlug(latin);
    if (latinSlug) slugs.add(latinSlug);
    const compact = latinSlug.replace(/-/g, "");
    if (compact.length >= 3) slugs.add(compact);
    // Keep a compact native form too; this helps catalogues that omit spaces.
    const compactNative = nativeSlug.replace(/-/g, "");
    if (compactNative.length >= 3) slugs.add(compactNative);
  }
  return [...slugs].slice(0, 80);
}

function slugSimilarity(a: string, b: string): number {
  const left = new Set(buildAnimeSlugs([a]));
  const right = new Set(buildAnimeSlugs([b]));
  return slugSimilarityFromSets(left, right);
}

function slugSimilarityFromSets(left: Set<string>, right: Set<string>): number {
  for (const item of left) if (right.has(item)) return 1;
  const leftAscii = [...left].filter(s => /^[a-z0-9-]+$/i.test(s));
  const rightAscii = [...right].filter(s => /^[a-z0-9-]+$/i.test(s));
  let best = 0;
  for (const l of leftAscii) {
    for (const r of rightAscii) best = Math.max(best, similarity(l.replace(/-/g, " "), r.replace(/-/g, " ")));
  }
  return best;
}

type AnimeSlugRecord = { slugs: string[]; titles: string[] };
const animeSlugCache = new Map<number, { record: AnimeSlugRecord; ts: number }>();
const ANIME_SLUG_CACHE_TTL = 24 * 3_600_000;

/**
 * Production Supabase currently exposes the canonical title as `slug`, while
 * newer migrations add the richer `slugs` JSONB column. Keep the runtime
 * representation rich without making source lookup depend on one schema
 * version. This is intentionally read-compatible with both layouts.
 */
function normalizeAnimeSlugRow(row: {
  slug?: unknown;
  slugs?: unknown;
  titles?: unknown;
}): AnimeSlugRecord {
  const titles = Array.isArray(row.titles)
    ? row.titles.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    : [];
  const storedSlugs = Array.isArray(row.slugs)
    ? row.slugs.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    : [];
  const canonicalSlug = typeof row.slug === "string" ? row.slug.trim() : "";
  return {
    titles,
    slugs: [...new Set([...storedSlugs, canonicalSlug, ...buildAnimeSlugs(titles)])],
  };
}

async function getAnimeSlugRecord(anilistId: number): Promise<AnimeSlugRecord | null> {
  if (!anilistId) return null;
  const cached = animeSlugCache.get(anilistId);
  if (cached && Date.now() - cached.ts < ANIME_SLUG_CACHE_TTL) return cached.record;
  try {
    const rows = await sbSelect<{ data?: unknown }>(
      "anime_meta_cache",
      { cache_key: `eq.anime-slug:${anilistId}` },
      { limit: 1, select: "data" },
    );
    const raw = rows[0]?.data;
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!value || !Array.isArray(value.titles) || !Array.isArray(value.slugs)) return null;
    const record = normalizeAnimeSlugRow(value);
    animeSlugCache.set(anilistId, { record, ts: Date.now() });
    return record;
  } catch { return null; }
}

async function saveAnimeSlugRecord(anilistId: number, titles: string[]): Promise<AnimeSlugRecord | null> {
  if (!anilistId) return null;
  const cleanTitles = [...new Set(titles.map(t => String(t || "").trim()).filter(Boolean))].slice(0, 30);
  const record: AnimeSlugRecord = { titles: cleanTitles, slugs: buildAnimeSlugs(cleanTitles) };
  if (!record.slugs.length) return null;
  animeSlugCache.set(anilistId, { record, ts: Date.now() });
  sbUpsert(
    "anime_meta_cache",
    {
      cache_key: `anime-slug:${anilistId}`,
      data: JSON.stringify(record),
      ttl_seconds: 30 * 24 * 60 * 60,
      source: "anilist",
      updated_at: new Date().toISOString(),
    },
    "cache_key",
  ).catch(() => {});
  return record;
}

async function ensureAnimeSlugRecord(
  anilistId: number | undefined,
  titles: string[],
): Promise<AnimeSlugRecord | null> {
  if (!anilistId) return null;
  const existing = await getAnimeSlugRecord(anilistId);
  if (existing?.slugs.length) return existing;
  return saveAnimeSlugRecord(anilistId, titles);
}

function cacheAnimeSlugsFromAniListResponse(response: any): void {
  const mediaItems: any[] = [];
  if (response?.data?.Media) mediaItems.push(response.data.Media);
  if (Array.isArray(response?.data?.Page?.media)) mediaItems.push(...response.data.Page.media);
  for (const media of mediaItems) {
    const anilistId = Number(media?.id);
    if (!Number.isInteger(anilistId) || anilistId <= 0) continue;
    const titles = [
      media?.title?.romaji,
      media?.title?.english,
      media?.title?.native,
      ...(Array.isArray(media?.synonyms) ? media.synonyms : []),
    ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
    if (titles.length) saveAnimeSlugRecord(anilistId, titles).catch(() => {});
  }
}

function qualityRank(quality: string): number {
  const q = quality.toUpperCase();
  if (q.includes("FHD") || q.includes("1080") || q.includes("FULLHD")) return 3;
  if (q.includes("HD") || q.includes("720")) return 2;
  if (q.includes("SD") || q.includes("480") || q.includes("360")) return 1;
  return 0;
}

/** فحص HLS master.m3u8 وإعادة قائمة الجودات المتاحة مع روابطها */
async function parseM3u8Qualities(
  masterUrl: string,
  referer: string,
): Promise<Array<{ quality: string; rank: number; url: string }>> {
  try {
    const text = await fetch(masterUrl, {
      headers: { ...BASE_HDRS, Referer: referer },
      signal: AbortSignal.timeout(8000),
    }).then(r => r.ok ? r.text() : "").catch(() => "");

    if (!text || !text.includes("#EXTM3U") || !text.includes("#EXT-X-STREAM-INF")) return [];

    const results: Array<{ quality: string; rank: number; url: string }> = [];
    const base = masterUrl.replace(/[^/]+$/, "");
    const lines = text.split("\n").map(l => l.trim()).filter(Boolean);

    for (let i = 0; i < lines.length - 1; i++) {
      if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
      const urlLine = lines[i + 1];
      if (!urlLine || urlLine.startsWith("#")) continue;

      const resM = lines[i].match(/RESOLUTION=(\d+)x(\d+)/i);
      const bwM  = lines[i].match(/BANDWIDTH=(\d+)/i);
      const height = resM ? parseInt(resM[2]) : 0;
      const bw     = bwM  ? parseInt(bwM[1])  : 0;

      let quality: string, rank: number;
      if      (height >= 1080 || bw >= 2_000_000) { quality = "1080p"; rank = 11; }
      else if (height >=  720 || bw >= 1_000_000) { quality = "720p";  rank = 10; }
      else if (height >=  480 || bw >=   500_000) { quality = "480p";  rank = 9;  }
      else                                          { quality = "360p";  rank = 8;  }

      const url = urlLine.startsWith("http") ? urlLine
        : urlLine.startsWith("//") ? "https:" + urlLine
        : base + urlLine;

      if (!results.find(r => r.quality === quality)) {
        results.push({ quality, rank, url });
      }
    }

    return results.sort((a, b) => b.rank - a.rank);
  } catch { return []; }
}
async function safeHead(url: string, headers: Record<string, string>): Promise<number> {
  try {
    const r = await fetch(url, { method: "HEAD", headers, signal: AbortSignal.timeout(4000), redirect: "follow" });
    return r.status;
  } catch { return 0; }
}

// ════════════════════════════════════════════════════════════════════
//  VIDEO EXTRACTION ENGINE
// ════════════════════════════════════════════════════════════════════

/**
 * Find the substring inside the balanced parens/braces/brackets that open right after
 * `str[openCharIdx]` (which must be `(`, `{`, or `[`). Respects string literals so
 * quoted parens/braces inside packed JS strings don't throw off the scan. Never
 * executes anything — pure text scanning.
 */
function extractBalanced(str: string, openCharIdx: number): string | null {
  const open = str[openCharIdx];
  const close = open === "(" ? ")" : open === "{" ? "}" : open === "[" ? "]" : null;
  if (!close) return null;
  let depth = 1;
  let inStr: string | null = null;
  for (let i = openCharIdx + 1; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (ch === "\\") { i++; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { inStr = ch; continue; }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return str.slice(openCharIdx + 1, i);
    }
  }
  return null;
}

/** Split a top-level comma-separated argument list, ignoring commas inside strings/parens/brackets. */
function splitTopLevelArgs(argsStr: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inStr: string | null = null;
  let cur = "";
  for (let i = 0; i < argsStr.length; i++) {
    const ch = argsStr[i];
    if (inStr) {
      cur += ch;
      if (ch === "\\") { i++; cur += argsStr[i] ?? ""; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { inStr = ch; cur += ch; continue; }
    if (ch === "(" || ch === "[" || ch === "{") { depth++; cur += ch; continue; }
    if (ch === ")" || ch === "]" || ch === "}") { depth--; cur += ch; continue; }
    if (ch === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim().length) parts.push(cur);
  return parts;
}

/** Unescape a single-quoted or double-quoted JS string literal (no eval). */
function unquoteJsString(literal: string): string | null {
  const t = literal.trim();
  if (t.length < 2) return null;
  const q = t[0];
  if ((q !== "'" && q !== '"') || t[t.length - 1] !== q) return null;
  const body = t.slice(1, -1);
  // Minimal, safe unescape — no code execution, just character substitution.
  return body.replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c));
}

/**
 * Unpack Dean-Edwards-style `eval(function(p,a,c,k,e,d){...}('...',a,c,'...'.split('|')[,e,d]))`
 * packed JS blocks purely by text-parsing the packer's own arguments — never executes the
 * scraped payload (avoids remote-code-execution risk from untrusted third-party HTML).
 * Uses balanced-paren/brace scanning (not a fixed-shape regex) because real-world payloads
 * (e.g. fastvip.space/StreamHG) often carry extra trailing args like `,0,{}` before the
 * closing parens, which a regex anchored on `.split('|')))` silently fails to match.
 */
function unpackPacked(html: string): string | null {
  let result = html;
  let found = false;
  let searchFrom = 0;
  const marker = "function(p,a,c,k,e,d)";
  while (true) {
    const fnIdx = result.indexOf(marker, searchFrom);
    if (fnIdx === -1) break;
    const evalIdx = result.lastIndexOf("eval(", fnIdx);
    if (evalIdx === -1 || evalIdx < searchFrom) { searchFrom = fnIdx + marker.length; continue; }

    // Locate the function body { ... } right after the params list, then the call args ( ... ) after it.
    const bodyOpenIdx = result.indexOf("{", fnIdx + marker.length);
    if (bodyOpenIdx === -1) { searchFrom = fnIdx + marker.length; continue; }
    const body = extractBalanced(result, bodyOpenIdx);
    if (body === null) { searchFrom = fnIdx + marker.length; continue; }
    const bodyCloseIdx = bodyOpenIdx + 1 + body.length; // index of closing "}"
    const callOpenIdx = result.indexOf("(", bodyCloseIdx + 1);
    if (callOpenIdx === -1) { searchFrom = fnIdx + marker.length; continue; }
    const argsStr = extractBalanced(result, callOpenIdx);
    if (argsStr === null) { searchFrom = fnIdx + marker.length; continue; }
    const callCloseIdx = callOpenIdx + 1 + argsStr.length; // index of matching ")"
    // The whole eval(...) call ends at the closing ")" that matches "eval(".
    const evalArgsStr = extractBalanced(result, evalIdx + "eval".length);
    if (evalArgsStr === null) { searchFrom = fnIdx + marker.length; continue; }
    const evalEndIdx = evalIdx + "eval(".length + evalArgsStr.length + 1; // one past matching ")"

    try {
      const args = splitTopLevelArgs(argsStr);
      // args[0]="'...'"  args[1]=base(number)  args[2]=count(number)  args[3]="'...'.split('|')" [,e,d]
      const packed = args[0] !== undefined ? unquoteJsString(args[0]) : null;
      const base = args[1] !== undefined ? parseInt(args[1].trim(), 10) : NaN;
      const count = args[2] !== undefined ? parseInt(args[2].trim(), 10) : NaN;
      const keywordsLiteralMatch = args[3] !== undefined ? args[3].match(/^\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/) : null;
      const keywordsStr = keywordsLiteralMatch ? unquoteJsString(keywordsLiteralMatch[1]) : null;

      if (packed !== null && keywordsStr !== null && Number.isFinite(base) && Number.isFinite(count)) {
        const k = keywordsStr.split("|");
        const toS = (n: number, b: number): string => {
          const c = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
          return n < b ? (c[n] ?? "") : toS(Math.floor(n / b), b) + (c[n % b] ?? "");
        };
        let unpacked = packed;
        for (let i = count - 1; i >= 0; i--) {
          if (k[i]) unpacked = unpacked.replace(new RegExp("\\b" + toS(i, base) + "\\b", "g"), k[i]);
        }
        result = result.slice(0, evalIdx) + unpacked + result.slice(evalEndIdx);
        found = true;
        searchFrom = evalIdx + unpacked.length;
        continue;
      }
    } catch {}
    searchFrom = Math.max(callCloseIdx, fnIdx + marker.length);
  }
  return found ? result : null;
}

function parseVideoUrl(html: string): { url: string; type: "hls" | "mp4" } | null {
  const unpacked = unpackPacked(html);
  const alts = [
    html,
    html.replace(/\\\/\//g, "//").replace(/\\\//g, "/").replace(/\\"/g, '"'),
    html.replace(/\\u003[Cc]/g, "<").replace(/\\u003[Ee]/g, ">"),
    html.replace(/\\n/g, "\n").replace(/\\t/g, "\t"),
    ...(unpacked ? [unpacked] : []),
  ];
  for (const text of alts) {
    const m3u8Pats = [
      // Quoted keys: "file":"url"
      /"(?:file|src|url|source|hls|videoUrl|streamUrl)"\s*:\s*"(https?:\/\/[^"\\]+\.m3u8[^"\\]*)"/i,
      /'(?:file|src|url|source)'\s*:\s*'(https?:\/\/[^'\\]+\.m3u8[^'\\]*)'/i,
      // Unquoted keys (after JS unpacking): file:"url" or src:'url'
      /\b(?:file|src|url|source|hls|videoUrl|streamUrl)\s*:\s*["'`](https?:\/\/[^"'`\s]+\.m3u8[^"'`\s]*)["'`]/i,
      /<source[^>]+src=["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i,
      /['"](https?:\/\/[^\s"'<>\\]+\.m3u8(?:\?[^\s"'<>\\]*)?)["']/i,
      /https?:\/\/[^\s"'<>\\,\)]+\.m3u8(?:\?[^\s"'<>\\,\)]*)?/i,
    ];
    for (const p of m3u8Pats) {
      const m = text.match(p);
      if (m) {
        const url = (m[1] || m[0]).replace(/[\\,;\)\s]+$/, "").replace(/\\n.*/s, "");
        if (url.startsWith("http") && url.length > 20) return { url, type: "hls" };
      }
    }
    const mp4Pats = [
      /"(?:file|src|url|source|videoUrl|mp4)"\s*:\s*"(https?:\/\/[^"\\]+\.mp4[^"\\]*)"/i,
      /'(?:file|src|url|source)'\s*:\s*'(https?:\/\/[^'\\]+\.mp4[^'\\]*)'/i,
      /\b(?:file|src|url|source|videoUrl|mp4)\s*:\s*["'`](https?:\/\/[^"'`\s]+\.mp4[^"'`\s]*)["'`]/i,
      /<source[^>]+src=["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i,
      /['"](https?:\/\/[^\s"'<>\\]+\.mp4(?:\?[^\s"'<>\\]*)?)["']/i,
    ];
    for (const p of mp4Pats) {
      const m = text.match(p);
      if (m) {
        const url = (m[1] || m[0]).replace(/[\\,;\)\s]+$/, "");
        if (url.startsWith("http") && url.length > 20 &&
            !url.match(/\/(ads?|banner|track|pixel|promo|thumb|poster)\//i)) {
          return { url, type: "mp4" };
        }
      }
    }
    // DASH manifests (.mpd)
    const mpdPats = [
      /"(?:file|src|url|source|dash|mpd)[^"]*"\s*:\s*"(https?:\/\/[^"\\]+\.mpd[^"\\]*)"/i,
      /\b(?:file|src|url|dash|mpd)\s*:\s*["'`](https?:\/\/[^"'`\s]+\.mpd[^"'`\s]*)["'`]/i,
      /['"](https?:\/\/[^\s"'<>\\]+\.mpd(?:\?[^\s"'<>\\]*)?)["']/i,
    ];
    for (const p of mpdPats) {
      const m = text.match(p);
      if (m) {
        const url = (m[1] || m[0]).replace(/[\\,;\)\s]+$/, "");
        if (url.startsWith("http") && url.length > 20) return { url, type: "mp4" }; // treat as mp4 stream
      }
    }
    // WebM
    const webmPats = [
      /"(?:file|src|url|source)[^"]*"\s*:\s*"(https?:\/\/[^"\\]+\.webm[^"\\]*)"/i,
      /['"](https?:\/\/[^\s"'<>\\]+\.webm(?:\?[^\s"'<>\\]*)?)["']/i,
    ];
    for (const p of webmPats) {
      const m = text.match(p);
      if (m) {
        const url = (m[1] || m[0]).replace(/[\\,;\)\s]+$/, "");
        if (url.startsWith("http") && url.length > 20) return { url, type: "mp4" };
      }
    }
  }
  return null;
}

function parseStreamtape(html: string): { url: string; type: "mp4" } | null {
  try {
    // --- Pattern A: الصيغة الجديدة (2025+) ---
    // innerHTML = '//str' + '' + ('xcdeamtape.com/get_video?...&token=T').substring(1).substring(2)
    // أو: innerHTML = '//str' + ('defgeamtape.com/get_video?...').substring(4)
    // الحل: استخرج الـ prefix + الـ garbled string + عمليات substring ثم طبّقها
    const substRe = /["'`]([^"'`]{1,10})["'`]\s*(?:\+\s*["'`][^"'`]{0,20}["'`]\s*)*\+\s*\(\s*["'`]([A-Za-z0-9+/=]{0,20}[A-Za-z]*(?:tape|stre)[^"'`]*)["'`]\s*\)((?:\.substring\(\d+\))*)/gm;
    for (const m of html.matchAll(substRe)) {
      const prefix = m[1];
      let garbled  = m[2];
      const ops    = m[3] || "";
      for (const s of ops.matchAll(/\.substring\((\d+)\)/g)) {
        garbled = garbled.substring(parseInt(s[1]));
      }
      const combined = (prefix + garbled).replace(/\s/g, "");
      const url = combined.startsWith("//") ? "https:" + combined
                : combined.startsWith("/")  ? "https://streamtape.com" + combined
                : combined;
      if ((url.includes("streamtape.com") || url.includes("streamtape.to")) && url.includes("get_video")) {
        return { url, type: "mp4" };
      }
    }

    // --- Pattern B: الصيغة الكلاسيكية --- innerHTML = "part1" + "part2"
    const m1 = html.match(/getElementById\(['"]\S+['"]\)\.innerHTML\s*=\s*["']([^"']+)["']\s*\+\s*["']([^"']+)["']/);
    if (m1) {
      const combined = (m1[1] + m1[2]).replace(/\s/g, "");
      const url = combined.startsWith("//") ? "https:" + combined
                : combined.startsWith("/")  ? "https://streamtape.com" + combined
                : combined;
      if (url.includes("streamtape") || url.includes("get_video")) return { url, type: "mp4" };
    }

    // --- Pattern C: var A="//streamtape.../get_video" ; innerHTML = A + "token=..."
    const m2 = html.match(/var\s+\w+\s*=\s*["'](\/\/[^"']+get_video[^"']*)["'][^;]*;\s*[^;]*innerHTML\s*=\s*\w+\s*\+\s*["']([^"']*)["']/);
    if (m2) {
      const combined = (m2[1] + m2[2]).replace(/\s/g, "");
      return { url: "https:" + combined, type: "mp4" };
    }

    // --- Pattern E: محتوى مباشر في div#robotlink (2025+) ---
    // <div id="robotlink" style="display:none;">/streamtape.to/get_video?id=...&token=...</div>
    const mRobot = html.match(/id=["']robotlink["'][^>]*>([^<]+)/);
    if (mRobot) {
      let raw = mRobot[1].trim();
      // /streamtape.to/get_video?... → https://streamtape.to/get_video?...
      if (raw.startsWith("/") && !raw.startsWith("//")) raw = "https:/" + raw;
      else if (raw.startsWith("//")) raw = "https:" + raw;
      if (raw.includes("get_video")) return { url: raw, type: "mp4" };
    }

    // --- Pattern D: get_video?id=...&token=... مباشراً في سياق JS ---
    // نبحث فقط في سياق JS (بعد إزالة محتوى divs لتجنب الـ token المزيّف)
    const jsSection = html.replace(/<div[^>]*>.*?<\/div>/gis, "");
    const m3 = jsSection.match(/get_video\?id=[^&"'<\s]+&expires=\d+(?:&ip=[^&"'<\s]+)?&token=[^&"'<>\s;)]+/);
    if (m3) return { url: "https://streamtape.com/" + m3[0], type: "mp4" };

  } catch {}
  return null;
}

function parseStreamwish(html: string): { url: string; type: "hls" | "mp4" } | null {
  const unpacked = unpackPacked(html);
  const texts = unpacked ? [unpacked, html] : [html];
  const pats = [
    /sources\s*:\s*\[\s*\{[^}]*file\s*:\s*["'`](https?:\/\/[^"'`]+)["'`]/i,
    /jwplayer\([^)]+\)\.setup\s*\([^{]*\{[^}]*file\s*:\s*["'`](https?:\/\/[^"'`]+)["'`]/i,
    /["']file["']\s*:\s*["'`](https?:\/\/[^"'`]+\.m3u8[^"'`]*)["'`]/i,
    /\bfile\s*:\s*["'`](https?:\/\/[^"'`\s]+\.m3u8[^"'`\s]*)["'`]/i,
    /['"](https?:\/\/[^\s"'<>\\]+\.m3u8(?:\?[^\s"'<>\\]*)?)["']/i,
  ];
  for (const text of texts) {
    for (const p of pats) {
      const m = text.match(p);
      if (m) {
        const url = m[1];
        if (url.includes(".m3u8")) return { url, type: "hls" };
        if (url.includes(".mp4")) return { url, type: "mp4" };
      }
    }
  }
  return null;
}

function parseMp4Upload(html: string): string | null {
  const m = html.match(/\bsrc\s*:\s*["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i);
  if (m?.[1]?.startsWith("http")) return m[1];
  return null;
}

function parseUqloadHls(html: string): string | null {
  // Uqload يشفّر الـ player setup بـ Dean Edwards packer
  const re = /eval\(function\(p,a,c,k,e,d?\)\{[\s\S]+?\}\('([\s\S]+?)',(\d+),(\d+),'([\s\S]+?)'\.split/;
  const m = html.match(re);
  if (!m) return null;
  let [, p, a, c, k] = m as [string, string, string, string, string];
  const base = parseInt(a), count = parseInt(c);
  const keys = k.split("|");
  let decoded = p;
  let i = count;
  while (i--) if (keys[i]) decoded = decoded.replace(new RegExp("\\b" + i.toString(base) + "\\b", "g"), keys[i]);
  // استخرج file URL من jwplayer sources
  const fm = decoded.match(/['"]file['"]\s*:\s*['"]( https?:\/\/[^'"]+)['"]/);
  if (fm) return fm[1].trim();
  const fm2 = decoded.match(/file["']?\s*:\s*["'](https?:\/\/[^"']+)["']/);
  return fm2 ? fm2[1].trim() : null;
}

function anifoxQualityRank(quality: string): number {
  const q = quality.toLowerCase();
  return q.includes("1080") || q.includes("fhd") ? 14
    : q.includes("720") || q.includes("hd") ? 10
    : q.includes("480") || q.includes("sd") ? 7
    : 6;
}

/* AW returns quality in several fields and occasionally embeds it in the
 * server name or URL. Keep one canonical tier so availability and playback
 * use the same picker rows. */
function normalizeAwQuality(value: string): "1080p" | "720p" | "480p" | "360p" {
  const q = String(value || "").toLowerCase();
  if (/(?:2160|4k|1080|fhd)/i.test(q)) return "1080p";
  if (/(?:720|hd)/i.test(q)) return "720p";
  if (/(?:480|sd)/i.test(q)) return "480p";
  return "360p";
}

async function extractAnifoxExternal(
  pageUrl: string,
  quality: string,
  sourceName: string,
): Promise<UnifiedSource | null> {
  const lower = pageUrl.toLowerCase();
  if (lower.includes("yandex.com") || lower.includes("yadi.sk")) return null;
  try {
    const r = await fetchSourceWithRetry(pageUrl, {
      headers: { ...BASE_HDRS, Referer: "https://max-panel.monster/" },
      redirect: "follow",
    }, 12_000);
    if (!r) return null;
    const html = await r.text();
    let directUrl: string | null = null;
    let directType: "mp4" | "hls" = "mp4";
    let referer = pageUrl;

    if (lower.includes("mp4upload.com")) {
      directUrl = parseMp4Upload(html);
    } else if (lower.includes("mediafire.com")) {
      directUrl = await extractMediafireDirect(pageUrl);
    } else if (lower.includes("uqload.is") || lower.includes("uqload.co") || lower.includes("uqload.com")) {
      directUrl = parseUqloadHls(html);
      referer = "https://uqload.is/";
      if (directUrl) directType = "hls";
    } else if (/\.(mp4|mkv|webm)(?:[?#]|$)/i.test(pageUrl) || lower.includes("archive.org/download/")) {
      directUrl = pageUrl;
      referer = "https://archive.org/";
    }
    if (!directUrl) return null;
    if (!(await probeAnifoxDirectUrl(directUrl, referer))) {
      console.log(`[ANIFOX] dead direct URL skipped: ${directUrl.slice(0, 100)}`);
      return null;
    }

    // HLS → hls-proxy ، MP4 → video-proxy
    const proxied = directType === "hls"
      ? `/api/anime/hls-proxy?url=${encodeURIComponent(directUrl)}&ref=${encodeURIComponent(referer)}`
      : `/api/anime/video-proxy?url=${encodeURIComponent(directUrl)}&ref=${encodeURIComponent(referer)}`;

    return {
      name: `ANIFOX · ${sourceName} · ${quality || "HD"}`,
      url: pageUrl,
      quality: quality || "HD",
      qualityRank: anifoxQualityRank(quality),
      site: "anifox",
      directUrl: proxied,
      directType,
      headers: { Referer: referer },
    };
  } catch { return null; }
}

/**
 * ANIFOX may keep a catalog row alive after the underlying file disappears.
 * Probe the extracted file itself and reject HTML error pages, 404/410, and
 * upstream 5xx responses before returning it or writing it to source_cache.
 */
const anifoxProbeCache = new Map<string, { ok: boolean; expiresAt: number }>();
const anifoxProbeInFlight = new Map<string, Promise<boolean>>();
const ANIFOX_PROBE_OK_TTL = 45_000;
const ANIFOX_PROBE_FAIL_TTL = 8_000;

async function probeAnifoxDirectUrl(url: string, referer?: string): Promise<boolean> {
  const key = `${url}|${referer || ""}`;
  const cached = anifoxProbeCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.ok;
  const active = anifoxProbeInFlight.get(key);
  if (active) return active;

  const promise = (async () => {
    let ok = false;
    try {
      const r = await fetch(url, {
        headers: {
          ...BASE_HDRS,
          ...(referer ? { Referer: referer } : {}),
          Range: "bytes=0-2048",
        },
        signal: AbortSignal.timeout(7000),
        redirect: "follow",
      });
      const contentType = (r.headers.get("content-type") || "").toLowerCase();
      ok = r.status !== 404 && r.status !== 410 && r.status < 500
        && !contentType.includes("text/html")
        && !contentType.includes("application/json")
        && (r.ok || r.status === 206);
      if (r.body) await r.body.cancel().catch(() => {});
    } catch {
      ok = false;
    }
    anifoxProbeCache.set(key, {
      ok,
      expiresAt: Date.now() + (ok ? ANIFOX_PROBE_OK_TTL : ANIFOX_PROBE_FAIL_TTL),
    });
    return ok;
  })();
  anifoxProbeInFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    if (anifoxProbeInFlight.get(key) === promise) anifoxProbeInFlight.delete(key);
  }
}

function unwrapSourceProxyUrl(value: string): string | null {
  if (!value.startsWith("/api/")) return value.startsWith("http") ? value : null;
  try {
    const query = value.split("?")[1] || "";
    const inner = new URLSearchParams(query).get("url");
    return inner && /^https?:\/\//i.test(inner) ? inner : null;
  } catch {
    return null;
  }
}

async function filterAnifoxCachedSources(sources: UnifiedSource[]): Promise<UnifiedSource[]> {
  if (TEMPORARILY_DISABLED_SOURCE_SITES.has("anifox")) return [];
  const checked = await Promise.allSettled(sources.map(async source => {
    const raw = source.directUrl ? unwrapSourceProxyUrl(source.directUrl) : null;
    if (!raw) return null;
    const referer = source.headers?.Referer;
    return await probeAnifoxDirectUrl(raw, referer) ? source : null;
  }));
  return checked
    .filter((item): item is PromiseFulfilledResult<UnifiedSource | null> => item.status === "fulfilled")
    .map(item => item.value)
    .filter((source): source is UnifiedSource => source !== null);
}

// ── ANIFOX catalog cache — يمنع جلب 9 صفحات عند كل طلب (كان يسبب timeout 75s) ──
const _anifoxCatalog: { items: Array<{ content_id: string; content_title: string }>; ts: number } = {
  items: [], ts: 0,
};
let _anifoxCatalogInFlight: Promise<Array<{ content_id: string; content_title: string }>> | null = null;
const ANIFOX_CATALOG_TTL = 24 * 3_600_000; // 24h — الكاتلوج لا يتغير كثيراً

async function _getAnifoxCatalog(): Promise<Array<{ content_id: string; content_title: string }>> {
  if (_anifoxCatalog.items.length && Date.now() - _anifoxCatalog.ts < ANIFOX_CATALOG_TTL) {
    return _anifoxCatalog.items;
  }
  if (_anifoxCatalogInFlight) return _anifoxCatalogInFlight;

  _anifoxCatalogInFlight = (async () => {
  const all: Array<{ content_id: string; content_title: string }> = [];
  // The endpoint accepts the complete catalog in one bounded response. This
  // avoids the old 10-page fan-out that made the availability check time out.
  for (const start of [0]) {
    const starts = [start];
    const pages = await Promise.allSettled(starts.map(start => {
      const body = new URLSearchParams({ start: String(start), limit: "5000", genre_id: "0", order_by: "content_title", order_direction: "ASC" });
      return fetchSourceWithRetry("https://max-panel.monster/api/Content/searchContent", {
        method: "POST",
        headers: { "Unique-Key": "flix!123", Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body,
      }, 14_000).then(r => r ? r.json() : null).catch(() => null);
    }));
    let lastPageFull = false;
    for (const p of pages) {
      if (p.status !== "fulfilled" || !p.value) continue;
      const items: any[] = Array.isArray(p.value?.data) ? p.value.data : [];
      if (items.length) {
        items.forEach(item => all.push({ content_id: String(item.content_id || ""), content_title: String(item.content_title || "") }));
        if (items.length >= 500) lastPageFull = true;
      }
    }
    if (!lastPageFull) break; // الكاتلوج انتهى قبل 4000
  }
  // Do not replace a complete catalog with a partial result after a transient
  // batch failure; partial catalogs cause false "no match" responses.
  const deduped = [...new Map(
    all.filter(item => item.content_id && item.content_title)
      .map(item => [item.content_id, item]),
  ).values()];
  if (deduped.length >= 100 || !_anifoxCatalog.items.length) {
    _anifoxCatalog.items = deduped;
    _anifoxCatalog.ts = Date.now();
  }
  console.log(`[ANIFOX] catalog cached: ${_anifoxCatalog.items.length} titles`);
  return _anifoxCatalog.items;
  })();

  try {
    return await _anifoxCatalogInFlight;
  } finally {
    _anifoxCatalogInFlight = null;
  }
}

async function getAnifoxSources(
  title: string,
  english: string | null,
  ep: number,
  variants: string[] = [],
  anilistId?: number,
  availabilityOnly = false,
  catalogHint?: CatalogEpisodeHint | null,
): Promise<UnifiedSource[]> {
  if (TEMPORARILY_DISABLED_SOURCE_SITES.has("anifox")) return [];
  if (!availabilityOnly && catalogHint?.servers.length) {
    const catalogSources = await getCatalogPageSources("anifox", catalogHint);
    if (catalogSources.length) return catalogSources;
  }
  const out: UnifiedSource[] = [];
  const seen = new Set<string>();
  const queries = titleQueries(title, english, variants);
  try {
    // ── البحث من الكاش (< 1ms بعد أول جلب) بدل 9 HTTP requests متسلسلة ──
    const [catalog, animeRecord] = await Promise.all([
      catalogHint?.providerTitleId ? Promise.resolve([]) : _getAnifoxCatalog(),
      catalogHint?.providerTitleId
        ? Promise.resolve(null)
        : ensureAnimeSlugRecord(anilistId, [title, english || "", ...variants]),
    ]);
    const storedSlugs = animeRecord?.slugs ?? [];
    const candidates: Array<{ content_id: string; content_title: string; score: number }> = [];
    const querySlugSets = queries.map(query => new Set(buildAnimeSlugs([query])));
    const storedSlugSet = new Set(storedSlugs);
    const catalogSlugSets = new Map<string, Set<string>>();
    for (const item of catalog) {
      const titleScore = Math.max(...queries.map(q =>
        Math.max(similarity(q, item.content_title), asciiSimilarity(item.content_title, q)),
      ));
      let itemSlugSet = catalogSlugSets.get(item.content_id);
      if (!itemSlugSet) {
        itemSlugSet = new Set(buildAnimeSlugs([item.content_title]));
        catalogSlugSets.set(item.content_id, itemSlugSet);
      }
      const slugScore = storedSlugs.length
        ? slugSimilarityFromSets(storedSlugSet, itemSlugSet)
        : Math.max(...querySlugSets.map(querySet => slugSimilarityFromSets(querySet, itemSlugSet)));
      const score = Math.max(titleScore, slugScore);
      if (score > 0.50) candidates.push({ ...item, score });
    }
    candidates.sort((a, b) => b.score - a.score);
    const best = catalogHint?.providerTitleId
      ? {
          content_id: catalogHint.providerTitleId,
          content_title: String(catalogHint.title.title || english || title),
          score: 1,
        }
      : candidates[0];
    if (!best?.content_id) { console.log(`[ANIFOX] no match ≥0.50 for "${queries.join(" / ")}"`); return []; }
    console.log(`[ANIFOX] match: "${best.content_title}" score=${best.score.toFixed(2)}`);

    const seasonBody = new URLSearchParams({
      user_id: "",
      content_id: best.content_id,
      lazy: "0",
    });
    const seasonRes = await fetchSourceWithRetry("https://max-panel.monster/api/Content/getSeasonByContentID", {
      method: "POST",
      headers: { "Unique-Key": "flix!123", Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: seasonBody,
    }, 16_000);
    if (!seasonRes) return [];
    const seasonJson = await seasonRes.json().catch(() => null) as any;
    const episodes = (Array.isArray(seasonJson?.data) ? seasonJson.data : [])
      .flatMap((s: any) => Array.isArray(s?.episodes) ? s.episodes : []);
    const episode = episodes.find((e: any) => Number(e?.episode_id) && Number(e?.episode_title?.match(/\d+/)?.[0]) === ep)
      || episodes.find((e: any) => Number(e?.episode_id) && String(e?.episode_title || "").includes(`الحلقة ${ep}`));
    if (!episode?.episode_id) return [];

    // المصادر مضمّنة في getSeasonByContentID مباشرةً — لا حاجة لـ getSourceByEpisodeID
    const allSources = Array.isArray(episode.sources) ? episode.sources : [];
    if (availabilityOnly) {
      return allSources
        .filter((source: any) => String(source?.source || source?.source_url || "").trim())
        .map((source: any) => {
          const quality = String(source?.source_quality || "HD");
          const name = String(source?.source_title || "Server");
          return {
            name: `ANIFOX · ${name} · ${quality}`, url: "", quality,
            qualityRank: anifoxQualityRank(quality), site: "anifox", verified: true,
          } as UnifiedSource;
        });
    }
    // ── فلتر المصادر الموثوقة فقط — نتجاهل الـ embeds وصفحات الهبوط غير المدعومة ──
    // مصادر مدعومة: archive.org · mediafire · mp4upload · uqload · direct CDN (.mp4/.mkv/.webm)
    const ANIFOX_TRUSTED = (url: string) => {
      const l = url.toLowerCase();
      return (
        /archive\.org\/download\//i.test(l) ||        // Archive.org — MP4 مباشر موثوق
        /\.(?:mp4|mkv|webm)(?:[?#]|$)/i.test(l) ||  // أي CDN مباشر (server.sanime.net وغيره)
        l.includes("mediafire.com") ||                // MediaFire — تحتاج page fetch → direct link
        l.includes("mp4upload.com") ||                // MP4Upload — HTML parse → CDN link
        l.includes("uqload.is") || l.includes("uqload.co") || l.includes("uqload.com") // Uqload
      );
    };
    const jobs = allSources
      .filter((s: any) => {
        if (!s?.source) return false;
        const url = String(s.source);
        if (/yandex\.(com|ru)|yadi\.sk/i.test(url)) return false;
        if (!ANIFOX_TRUSTED(url)) {
          console.log(`[ANIFOX] skip unsupported host: ${url.slice(0, 60)}`);
          return false;
        }
        return true;
      })
      .map(async (s: any) => {
        const pageUrl = String(s.source);
        const quality = String(s.source_quality || "HD");
        const name = String(s.source_title || "Server");
        let result: UnifiedSource | null = null;
        if (/archive\.org\/download\/.*\.(?:mp4|mkv|webm)/i.test(pageUrl) || /\.(?:mp4|mkv|webm)(?:[?#]|$)/i.test(pageUrl)) {
          const isArchive = pageUrl.includes("archive.org");
          const referer = isArchive ? "https://archive.org/" : pageUrl.split("/").slice(0, 3).join("/") + "/";
          if (!(await probeAnifoxDirectUrl(pageUrl, referer))) {
            console.log(`[ANIFOX] dead direct source skipped: ${pageUrl.slice(0, 100)}`);
            return;
          }
          result = {
            name: `ANIFOX · ${name} · ${quality}`,
            url: pageUrl,
            quality,
            qualityRank: anifoxQualityRank(quality) + 2,
            site: "anifox",
            directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(pageUrl)}&ref=${encodeURIComponent(referer)}`,
            directType: "mp4",
            headers: { Referer: referer },
          };
        } else {
          result = await extractAnifoxExternal(pageUrl, quality, name);
        }
        if (result && !seen.has(result.directUrl || result.url)) {
          seen.add(result.directUrl || result.url);
          out.push(result);
        }
      });
    await Promise.allSettled(jobs);
    out.sort((a, b) => b.qualityRank - a.qualityRank);
    console.log(`[ANIFOX] "${best.content_title}" ep${ep} → ${out.length} direct sources`);
  } catch (e: any) {
    console.warn("[ANIFOX]", e?.message || e);
  }
  return out;
}

function parseMegamax(html: string): { url: string; type: "hls" | "mp4" } | null {
  const pats = [
    /["']sources["']\s*:\s*\[.*?["']file["']\s*:\s*["'](https?:\/\/[^"']+)["']/is,
    /sources\s*=\s*\[.*?file\s*:\s*["'](https?:\/\/[^"']+)["']/is,
    /["']src["']\s*:\s*["'](https?:\/\/[^"']+\.(?:mp4|m3u8)[^"']*)["']/i,
  ];
  for (const p of pats) {
    const m = html.match(p);
    if (m) {
      const url = m[1];
      return { url, type: url.includes(".m3u8") ? "hls" : "mp4" };
    }
  }
  return null;
}

// ── share4max.com / megamax.me — Inertia.js stream extraction ──
async function parseShareMaxStreams(
  host: string,
  fileId: string,
  referer: string,
): Promise<{ url: string; type: "hls" | "mp4" } | null> {
  const iframeUrl = `https://${host}/iframe/${fileId}`;
  const FALLBACK_VERSION = "d98bcc9c79d1c5ff36a86cc41dfcd275";
  try {
    const pageRes = await fetch(iframeUrl, {
      headers: { "User-Agent": BROWSER_UA, Referer: referer, Accept: "text/html" },
      signal: AbortSignal.timeout(12000),
      redirect: "follow",
    });
    if (!pageRes.ok) return null;
    const pageHtml = await pageRes.text();
    if (isCloudflareBlock(pageHtml)) return null;
    const version = pageHtml.match(/"version"\s*:\s*"([a-f0-9]{20,})"/)?.[1] || FALLBACK_VERSION;
    const rawCookies = pageRes.headers.getSetCookie?.() ?? [pageRes.headers.get("set-cookie") ?? ""];
    const cookieStr = rawCookies.map(c => c.split(";")[0]).filter(Boolean).join("; ");

    const reload = await fetch(iframeUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        "X-Inertia": "true",
        "X-Inertia-Version": version,
        "X-Inertia-Partial-Data": "streams",
        "X-Inertia-Partial-Component": "files/mirror/video",
        Referer: iframeUrl,
        Accept: "application/json, text/plain, */*",
        ...(cookieStr ? { Cookie: cookieStr } : {}),
      },
      signal: AbortSignal.timeout(14000),
    });
    if (!reload.ok) return null;
    const data = (await reload.json()) as any;

    const streams = data?.props?.streams;
    if (streams?.status !== "success" || !Array.isArray(streams.data) || !streams.data.length) {
      return null;
    }

    for (const quality of streams.data) {
      for (const mirror of (quality.mirrors ?? [])) {
        let link: string = mirror.link ?? "";
        if (link.startsWith("//")) link = "https:" + link;
        if (!link.startsWith("http")) continue;
        const drv: string = mirror.driver ?? "";
        // ── ok.ru: fastest reliable direct HLS ──────────────────────────────
        if (drv === "ok" || link.includes("ok.ru/videoembed/")) {
          const okm = link.match(/\/videoembed\/(\d+)/);
          if (okm) {
            try {
              const vids = await extractOkRuVideo(okm[1]);
              const hlsSrc = vids.find((v: any) => v.type === "hls" && v.url);
              if (hlsSrc) return { url: hlsSrc.url, type: "hls" };
              const bestMp4 = vids.filter((v: any) => v.url && v.type !== "hls")
                .sort((a: any, b: any) => {
                  const rank = (n: string) =>
                    n.includes("1080") || n.includes("fhd") ? 4 :
                    n.includes("720")  || n.includes("hd")  ? 3 :
                    n.includes("480")  || n.includes("sd")  ? 2 : 1;
                  return rank(b.name.toLowerCase()) - rank(a.name.toLowerCase());
                })[0];
              if (bestMp4) return { url: bestMp4.url, type: "mp4" };
            } catch {}
          }
        } else if (drv === "streamhg" || link.includes("streamwish")) {
          try {
            const r = await fetch(link, {
              headers: { "User-Agent": BROWSER_UA, Referer: iframeUrl },
              signal: AbortSignal.timeout(10000),
              redirect: "follow",
            });
            if (r.ok) {
              const v = parseStreamwish(await r.text());
              if (v?.url) return v;
            }
          } catch {}
        } else if (drv === "streamtape") {
          try {
            const r = await fetch(link, {
              headers: { "User-Agent": BROWSER_UA, Referer: iframeUrl },
              signal: AbortSignal.timeout(10000),
              redirect: "follow",
            });
            if (r.ok) {
              const v = parseStreamtape(await r.text());
              if (v?.url) return v;
            }
          } catch {}
        } else if (
          drv === "lulustream" || drv === "earnvids" || drv === "vidhide" ||
          /lulustream|lplaygo|morencius|vidhide/i.test(link)
        ) {
          try {
            const r = await fetch(link, {
              headers: { "User-Agent": BROWSER_UA, Referer: iframeUrl },
              signal: AbortSignal.timeout(7000),
              redirect: "follow",
            });
            if (r.ok) {
              const html = await r.text();
              const finalOrigin = (() => { try { return new URL(r.url).origin; } catch { return ""; } })();
              const sw = parseStreamwish(html);
              if (sw?.url) return sw;
              const vh = parseVidhidePro(html, finalOrigin);
              if (vh) return { url: vh, type: "hls" };
            }
          } catch {}
        }
      }
    }
  } catch {}
  return null;
}

/** Decode VOE.sx obfuscated JSON payload and extract fast direct HLS master URL. */
async function parseVoe(
  embedUrl: string,
  referer?: string,
): Promise<{ url: string; type: "hls"; referer: string } | null> {
  try {
    const r1 = await fetch(embedUrl, {
      headers: { "User-Agent": BROWSER_UA, ...(referer ? { Referer: referer } : {}) },
      signal: AbortSignal.timeout(4500),
      redirect: "follow",
    });
    if (!r1.ok) return null;
    let html = await r1.text();
    let finalUrl = r1.url || embedUrl;

    // VOE redirects via JS window.location.href on the initial embed page
    const redir = html.match(/window\.location\.href\s*=\s*["'](https?:\/\/[^"']+)["']/)?.[1];
    if (redir) {
      const r2 = await fetch(redir, {
        headers: { "User-Agent": BROWSER_UA, Referer: finalUrl },
        signal: AbortSignal.timeout(4500),
        redirect: "follow",
      });
      if (!r2.ok) return null;
      html = await r2.text();
      finalUrl = r2.url || redir;
    }

    const finalOrigin = (() => { try { return new URL(finalUrl).origin; } catch { return "https://voe.sx"; } })();
    const outRef = `${finalOrigin}/`;

    // Primary: VOE <script type="application/json">["<obfuscated>"]</script>
    const jsonScripts = html.matchAll(/<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi);
    for (const jm of jsonScripts) {
      try {
        const arr = JSON.parse(jm[1].trim());
        const raw = Array.isArray(arr) ? arr[0] : null;
        if (typeof raw !== "string" || raw.length < 40) continue;
        // 1. ROT13
        let s = raw.replace(/[a-zA-Z]/g, c => {
          const base = c <= "Z" ? 65 : 97;
          return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
        });
        // 2. Strip junk tokens
        for (const tok of ["@$", "^^", "~@", "%?", "*~", "!!", "#&"]) {
          s = s.split(tok).join("");
        }
        // 3. Base64 decode -> shift -3 -> reverse -> Base64 decode -> JSON
        s = Buffer.from(s, "base64").toString("utf8");
        s = [...s].map(ch => String.fromCharCode(ch.charCodeAt(0) - 3)).join("");
        s = [...s].reverse().join("");
        s = Buffer.from(s, "base64").toString("utf8");
        const parsed = JSON.parse(s);
        const hlsUrl = typeof parsed?.source === "string" ? parsed.source
          : typeof parsed?.hls === "string" ? parsed.hls
          : null;
        if (hlsUrl && /^https?:\/\//i.test(hlsUrl)) {
          return { url: hlsUrl, type: "hls", referer: outRef };
        }
      } catch {}
    }

    // Fallback: legacy VOE direct or base64-encoded HLS URL
    const directHls = html.match(/["']hls["']\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i)?.[1];
    if (directHls) return { url: directHls, type: "hls", referer: outRef };
    const b64Hls = html.match(/["']hls["']\s*:\s*["'](aHR0cHM6Ly9[A-Za-z0-9+/=]+)["']/i)?.[1];
    if (b64Hls) {
      const decoded = Buffer.from(b64Hls, "base64").toString("utf8");
      if (/^https?:\/\//i.test(decoded)) return { url: decoded, type: "hls", referer: outRef };
    }
    return null;
  } catch {
    return null;
  }
}

/** Quick manifest sanity check so broken/stalled mirrors automatically fall through. */
async function verifyHlsManifestFast(url: string, referer: string, timeoutMs = 2800): Promise<boolean> {
  try {
    const hdrs: Record<string, string> = { "User-Agent": BROWSER_UA, Accept: "*/*" };
    if (referer) {
      hdrs.Referer = referer;
      try { hdrs.Origin = new URL(referer).origin; } catch {}
    }
    const r = await fetch(url, { headers: hdrs, signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
    if (!r.ok) return false;
    const text = await r.text();
    return text.includes("#EXTM3U") || text.includes("#EXT-X-");
  } catch {
    return false;
  }
}

function parseMixDrop(html: string): string | null {
  const unpacked = unpackPacked(html);
  const texts = unpacked ? [unpacked, html] : [html];
  for (const text of texts) {
    const wurl = text.match(/MDCore\.wurl\s*=\s*["']([^"']+)["']/i)?.[1]
      || text.match(/((?:https?:)?\/\/[^"'\s\\]+mxcontent\.net\/[^"'\s\\]+\.(?:mp4|mkv)[^"'\s\\]*)/i)?.[1]
      || text.match(/((?:https?:)?\/\/[^"'\s\\]+\.(?:mp4|mkv)(?:\?[^"'\s\\]*)?)/i)?.[1];
    if (wurl) {
      const normalized = wurl.startsWith("//") ? "https:" + wurl : wurl;
      if (/^https?:\/\//i.test(normalized)) return normalized;
    }
  }
  return null;
}

/** Multi-quality extractor for MegaMax / Share4Max (returns 1080p / 720p / 480p direct HLS/MP4). */
async function parseShareMaxMultiStreams(
  host: string,
  fileId: string,
  referer: string,
  forDownload = false,
): Promise<Array<{ url: string; type: "hls" | "mp4"; quality: string; referer: string; embedUrl?: string }>> {
  const iframeUrl = `https://${host}/iframe/${fileId}`;
  const FALLBACK_VERSION = "d98bcc9c79d1c5ff36a86cc41dfcd275";
  try {
    const pageRes = await fetch(iframeUrl, {
      headers: { "User-Agent": BROWSER_UA, Referer: referer, Accept: "text/html" },
      signal: AbortSignal.timeout(8000),
      redirect: "follow",
    });
    if (!pageRes.ok) return [];
    const pageHtml = await pageRes.text();
    if (isCloudflareBlock(pageHtml)) return [];
    const version = pageHtml.match(/"version"\s*:\s*"([a-f0-9]{20,})"/)?.[1] || FALLBACK_VERSION;
    const rawCookies = pageRes.headers.getSetCookie?.() ?? [pageRes.headers.get("set-cookie") ?? ""];
    const cookieStr = rawCookies.map(c => c.split(";")[0]).filter(Boolean).join("; ");

    const reload = await fetch(iframeUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        "X-Inertia": "true",
        "X-Inertia-Version": version,
        "X-Inertia-Partial-Data": "streams",
        "X-Inertia-Partial-Component": "files/mirror/video",
        Referer: iframeUrl,
        Accept: "application/json, text/plain, */*",
        ...(cookieStr ? { Cookie: cookieStr } : {}),
      },
      signal: AbortSignal.timeout(9000),
    });
    if (!reload.ok) return [];
    const data = (await reload.json()) as any;
    const streams = data?.props?.streams;
    if (streams?.status !== "success" || !Array.isArray(streams.data) || !streams.data.length) {
      return [];
    }

    const normalizeQ = (lbl: string): string => {
      const l = String(lbl || "").toLowerCase();
      if (l.includes("1080") || l.includes("fhd")) return "1080p";
      if (l.includes("720") || l.includes("hd")) return "720p";
      if (l.includes("480") || l.includes("sd")) return "480p";
      if (l.includes("360")) return "360p";
      return "720p";
    };

    const extractOneQuality = async (qObj: any): Promise<{ url: string; type: "hls" | "mp4"; quality: string; referer: string; embedUrl?: string } | null> => {
      const quality = normalizeQ(qObj?.label || qObj?.quality || qObj?.name || "");
      const mirrors: any[] = Array.isArray(qObj?.mirrors) ? qObj.mirrors : [];
      const scoreMirror = (m: any): number => {
        const d = String(m?.driver || "").toLowerCase();
        const l = String(m?.link || "").toLowerCase();
        if (forDownload) {
          // For offline downloads, direct Range-capable MP4 mirrors start instantly
          // and accelerate to multi-MB/s instead of stalling 60-180s on HLS remux.
          if (d === "ok" || l.includes("ok.ru")) return 130;
          if (d === "mixdrop" || l.includes("mixdrop") || l.includes("mxdrop")) return 120;
          if (d === "mp4upload" || l.includes("mp4upload")) return 110;
          if (d === "streamtape") return 105;
          if (d === "voe" || l.includes("voe.sx")) return 85;
          if (d === "earnvids" || d === "vidhide" || l.includes("morencius")) return 75;
          if (d === "streamhg" || l.includes("streamwish")) return 70;
          if (d === "lulustream" || l.includes("lulustream") || l.includes("lplaygo")) return 40;
          return 0;
        }
        if (d === "voe" || l.includes("voe.sx")) return 120;
        if (d === "ok" || l.includes("ok.ru")) return 95;
        if (d === "streamhg" || l.includes("streamwish")) return 85;
        if (d === "earnvids" || d === "vidhide" || l.includes("morencius")) return 70;
        if (d === "streamtape") return 60;
        if (d === "mixdrop" || l.includes("mixdrop") || l.includes("mxdrop")) return 50;
        if (d === "lulustream" || l.includes("lulustream") || l.includes("lplaygo")) return 40;
        return 0;
      };
      const sorted = mirrors
        .filter(m => scoreMirror(m) > 0)
        .sort((a, b) => scoreMirror(b) - scoreMirror(a));

      for (const mirror of sorted) {
        let link: string = mirror.link ?? "";
        if (link.startsWith("//")) link = "https:" + link;
        if (!link.startsWith("http")) continue;
        const drv = String(mirror.driver || "").toLowerCase();
        try {
          if (drv === "voe" || link.includes("voe.sx")) {
            const voe = await parseVoe(link, iframeUrl);
            if (voe && await verifyHlsManifestFast(voe.url, voe.referer, 2800)) {
              return { url: voe.url, type: "hls", quality, referer: voe.referer, embedUrl: link };
            }
          } else if (drv === "ok" || link.includes("ok.ru/videoembed/")) {
            const okm = link.match(/\/videoembed\/(\d+)/);
            if (okm) {
              const vids = await extractOkRuVideo(okm[1]);
              const mp4Src = forDownload ? vids.find((v: any) => v.type === "mp4" && v.url) : null;
              if (mp4Src) {
                return { url: mp4Src.url, type: "mp4", quality, referer: "https://ok.ru/", embedUrl: link };
              }
              const hlsSrc = vids.find((v: any) => v.type === "hls" && v.url);
              if (hlsSrc && await verifyHlsManifestFast(hlsSrc.url, "https://ok.ru/", 2800)) {
                return { url: hlsSrc.url, type: "hls", quality, referer: "https://ok.ru/", embedUrl: link };
              }
            }
          } else {
            const r = await fetch(link, {
              headers: { "User-Agent": BROWSER_UA, Referer: iframeUrl },
              signal: AbortSignal.timeout(5000),
              redirect: "follow",
            });
            if (!r.ok) continue;
            const html = await r.text();
            const finalOrigin = (() => { try { return new URL(r.url).origin; } catch { return ""; } })();
            const outRef = finalOrigin ? `${finalOrigin}/` : iframeUrl;
            if (drv === "streamtape") {
              const st = parseStreamtape(html);
              if (st?.url) return { url: st.url, type: st.type, quality, referer: outRef, embedUrl: r.url || link };
            } else if (drv === "mixdrop" || link.includes("mixdrop") || link.includes("mxdrop")) {
              const mdUrl = parseMixDrop(html);
              if (mdUrl) return { url: mdUrl, type: "mp4", quality, referer: outRef, embedUrl: r.url || link };
            } else if (drv === "mp4upload" || link.includes("mp4upload")) {
              const unpacked = unpackPacked(html);
              const mp4Url = parseMp4Upload(unpacked || html) || parseMp4Upload(html);
              if (mp4Url) return { url: mp4Url, type: "mp4", quality, referer: outRef, embedUrl: r.url || link };
            } else {
              const sw = parseStreamwish(html);
              if (sw?.url) {
                if (sw.type !== "hls" || await verifyHlsManifestFast(sw.url, outRef, 2800)) {
                  return { url: sw.url, type: sw.type, quality, referer: outRef, embedUrl: r.url || link };
                }
              }
              const vh = parseVidhidePro(html, finalOrigin);
              if (vh && await verifyHlsManifestFast(vh, outRef, 2800)) {
                return { url: vh, type: "hls", quality, referer: outRef, embedUrl: r.url || link };
              }
            }
          }
        } catch {}
      }
      return null;
    };

    const settled = await Promise.allSettled(streams.data.slice(0, 4).map(extractOneQuality));
    const out: Array<{ url: string; type: "hls" | "mp4"; quality: string; referer: string; embedUrl?: string }> = [];
    const seenQ = new Set<string>();
    for (const r of settled) {
      if (r.status === "fulfilled" && r.value && !seenQ.has(r.value.quality)) {
        seenQ.add(r.value.quality);
        out.push(r.value);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function extractIframeSrc(html: string, baseUrl: string): string | null {
  const re = /<iframe[^>]+(?:src|data-src)=["']([^"']+)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  const skip = ["facebook.com","twitter.com","google.com","googleapis.com","youtube-nocookie","ads","doubleclick","analytics"];
  const origin = (() => { try { return new URL(baseUrl).hostname; } catch { return ""; } })();
  while ((m = re.exec(html)) !== null) {
    let src = m[1].trim();
    if (!src || src === "about:blank" || src.startsWith("javascript:")) continue;
    if (skip.some(s => src.includes(s))) continue;
    if (src.includes(origin)) continue;
    if (src.startsWith("//")) src = "https:" + src;
    if (src.startsWith("/")) { try { src = new URL(src, baseUrl).href; } catch { continue; } }
    if (src.startsWith("http")) return src;
  }
  return null;
}

// ── vidhls.com parser ──────────────────────────────────────────────
// The player page includes a FirePlayer() call with the full video config inline.
// Config has: videoUrl (relative path), videoServer (key), hostList (key→[hostname])
// Constructed URL: https://{hostList[videoServer][0]}{videoUrl}
// Call format: FirePlayer(vhash, {config}) OR FirePlayer(vhash, {config}, true/false)
// The site has 14 CDN servers — probes each until one returns 200.
async function parseVidHls(
  html: string,
  referer?: string,
): Promise<{ url: string; type: "hls" | "mp4" } | null> {
  // Find FirePlayer( call and extract the config object using a JSON-aware scanner.
  // Non-greedy regex breaks on nested JSON objects; bracket counting alone breaks when
  // '}' appears inside a quoted string value. This scanner tracks string context properly.
  const fpIdx = html.search(/FirePlayer\s*\(/);
  if (fpIdx === -1) return null;
  // Skip to the opening '{' of the config argument (second arg after vhash)
  const objStart = html.indexOf("{", fpIdx);
  if (objStart === -1) return null;
  // JSON-aware bracket scan: ignore '{' and '}' inside string literals
  let depth = 0, configEnd = -1;
  let inStr = false, escNext = false;
  for (let i = objStart; i < html.length; i++) {
    const ch = html[i];
    if (escNext) { escNext = false; continue; }
    if (ch === "\\" && inStr) { escNext = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === "{") depth++;
    else if (ch === "}") { depth--; if (depth === 0) { configEnd = i; break; } }
  }
  if (configEnd === -1) return null;
  const configStr = html.slice(objStart, configEnd + 1);
  try {
    const config = JSON.parse(configStr);
    const rawVideoUrl: string = config.videoUrl || "";
    if (!rawVideoUrl) return null;
    const cleanUrl = rawVideoUrl.replace(/\\\//g, "/");
    const type: "hls" | "mp4" = cleanUrl.includes(".mp4") ? "mp4" : "hls";
    const videoServer: string = String(config.videoServer ?? "1");
    const hostList: Record<string, string[]> = config.hostList || {};

    // Collect CDN hosts: selected server first, then all others
    const seen = new Set<string>();
    const allHosts: string[] = [];
    for (const key of [videoServer, ...Object.keys(hostList)]) {
      for (const h of (hostList[key] ?? [])) {
        if (!seen.has(h)) { seen.add(h); allHosts.push(h); }
      }
    }
    if (!allHosts.length) return null;

    const hdrs: Record<string, string> = {
      "User-Agent": BROWSER_UA,
      ...(referer ? { Referer: referer } : {}),
    };

    // Probe each CDN host (max 6 attempts) for a working URL
    for (const host of allHosts.slice(0, 6)) {
      const fullUrl = `https://${host}${cleanUrl}`;
      const status = await safeHead(fullUrl, hdrs);
      if (status === 200 || status === 206 || status === 301 || status === 302) {
        return { url: fullUrl, type };
      }
    }

    // Fallback: return first host (may still work from browser with different IP)
    return { url: `https://${allHosts[0]}${cleanUrl}`, type };
  } catch {
    return null;
  }
}

// ────── VIDHIDEPRO / FILELIONS CDN ──────────────────────────────────
// vidhidepro.com (FileLions) uses packed JS with var links={hls4,hls2,hls3}
// hls4 is a relative /stream/... URL that follows redirects to callistanise.com CDN
function parseVidhidePro(html: string, pageOrigin?: string): string | null {
  try {
    let unpacked: string | null = null;
    const re = /eval\(function\(p,a,c,k,e,?d?\)\{[\s\S]*?\}\('((?:[^'\\]|\\[\s\S])*)',\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:[^'\\]|\\[\s\S])*)'\s*\.split\('\|'\)/;
    const m = html.match(re);
    if (m) {
      const packed = m[1].replace(/\\'/g, "'");
      const base   = parseInt(m[2], 10);
      const count  = parseInt(m[3], 10);
      const k      = m[4].replace(/\\'/g, "'").split("|");
      const toS = (n: number, b: number): string => {
        const chars = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
        return n < b ? (chars[n] ?? "") : toS(Math.floor(n / b), b) + (chars[n % b] ?? "");
      };
      unpacked = packed;
      for (let i = count - 1; i >= 0; i--) {
        if (k[i]) unpacked = unpacked.replace(new RegExp("\\b" + toS(i, base) + "\\b", "g"), k[i]);
      }
    } else {
      unpacked = unpackPacked(html);
    }
    if (!unpacked) return null;
    // Extract var links={hls4:"/stream/...", hls2:"https://...m3u8?..."}
    const linksM = unpacked.match(/var\s+links\s*=\s*\{([^}]+)\}/);
    if (linksM) {
      const ls = linksM[1];
      const hls2M = ls.match(/"hls2"\s*:\s*"(https?:\/\/[^"]+\.m3u8[^"]*)"/);
      const hls4M = ls.match(/"hls4"\s*:\s*"(\/[^"]+)"/);
      if (hls2M) return hls2M[1];
      if (hls4M) return `${pageOrigin || "https://vidhidepro.com"}${hls4M[1]}`;
    }
    // Fallback: generic parseVideoUrl on the unpacked content
    return parseVideoUrl(unpacked)?.url ?? null;
  } catch { return null; }
}

async function readBoundedExternalPage(response: Response, maxBytes = 1_000_000): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value?.length) break;
      const remaining = maxBytes - total;
      const part = value.subarray(0, remaining);
      chunks.push(part);
      total += part.length;
      if (part.length < value.length) break;
    }
  } finally {
    try { await reader.cancel(); } catch {}
    try { reader.releaseLock(); } catch {}
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

async function extractVideoDeep(
  startUrl: string,
  referer?: string,
  options: { safeExternal?: boolean } = {},
): Promise<{ url: string; type: "hls" | "mp4" } | null> {
  const visited = new Set<string>();
  let url = startUrl;
  let ref = referer || startUrl;
  for (let hop = 0; hop < 4; hop++) {
    if (visited.has(url)) break;
    visited.add(url);
    try {
      let html: string;
      // FileMoon و StreamWish و مشابهاتها تحجب Replit IP → نستخدم CF proxy (curl_cffi)
      const needsCfProxy = url.includes("filemoon") || url.includes("streamwish") ||
        url.includes("wishembed") || url.includes("swdyu") || url.includes("luluvdo");
      if (options.safeExternal) {
        if (!isAllowedStardimaPageUrl(url)) break;
        const origin = new URL(url).origin;
        const result = await fetchSafeExternalResponse(url, {
          safeUrl: isAllowedStardimaPageUrl,
          timeoutMs: 7000,
          headers: {
            "User-Agent": BROWSER_UA,
            Referer: ref,
            Origin: origin,
            Accept: "text/html,application/json,text/plain,*/*;q=0.7",
            "Accept-Language": "ar,en;q=0.9",
          },
        });
        if (!result.response?.ok) break;
        url = result.url;
        const contentType = String(result.response.headers.get("content-type") || "");
        if (/^(?:video\/|audio\/|application\/octet-stream)/i.test(contentType)) {
          try { await result.response.body?.cancel(); } catch {}
          break;
        }
        html = await readBoundedExternalPage(result.response);
        if (!html) break;
      } else if (needsCfProxy) {
        const cfHtml = await cfProxyGet(url, ref, 14000);
        if (!cfHtml) break;
        html = cfHtml;
      } else {
        let origin = "";
        try { origin = new URL(url).origin; } catch {}
        const r = await fetch(url, {
          headers: { "User-Agent": BROWSER_UA, Referer: ref, Origin: origin, Accept: "text/html,*/*;q=0.9", "Accept-Language": "ar,en;q=0.9" },
          signal: AbortSignal.timeout(10000),
          redirect: "follow",
        });
        if (!r.ok) break;
        html = await r.text();
      }
      if (isCloudflareBlock(html)) break;
      if (url.includes("streamtape.com") || url.includes("streamtape.net")) {
        const v = parseStreamtape(html); if (v) return v;
      }
      if (url.includes("streamwish") || url.includes("wishembed") || url.includes("embedwish") ||
          url.includes("filemoon") ||
          url.includes("swdyu") || url.includes("awish") || url.includes("playerwish") ||
          url.includes("hlswish.com") || url.includes("vidspeed.org") ||
          url.includes("luluvdo.com") || url.includes("darkibox.com") || url.includes("hydracker.com") ||
          url.includes("1vid.xyz") || url.includes("1vid1shar.space") ||
          url.includes("uqload.is") || url.includes("uqload.co") ||
          (options.safeExternal && url.includes("uqload.vc")) ||
          url.includes("voe.sx") || url.includes("vidoza.net") ||
          url.includes("bigwarp.io") || url.includes("forafile.com") ||
          url.includes("anafast.com") || url.includes("listeamed.net") ||
          url.includes("fastvip.space") || url.includes("streamup.ws") ||
          url.includes("mxdrop.to") || url.includes("vidtube.one") ||
          url.includes("mp4plus.cyou") || url.includes("vidoba.cyou") ||
          url.includes("vidspeed.cyou") || url.includes("anafast.cyou") ||
          url.includes("hgcloud.to") || url.includes("stmruby.com") ||
          url.includes("bysekoze.com") || url.includes("vidaraa.cc") ||
          url.includes("playmogo.com") || url.includes("mixdrop.top") ||
          url.includes("mixdrop.ag") || url.includes("mixdrop.ch") ||
          url.includes("mixdrop.co")) {
        const v = parseStreamwish(html); if (v) return v;
      }
      if (url.includes("share4max.com/iframe/") || url.includes("megamax.me/iframe/")) {
        const m2 = url.match(/\/iframe\/([^/?#]+)/);
        if (m2) {
          let hn = "";
          try { hn = new URL(url).hostname; } catch {}
          const v = await parseShareMaxStreams(hn, m2[1], ref);
          if (v) return v;
          break;
        }
      }
      // vidhidepro.com / vidhidefast.com / filelions family = packed JS with var links={hls4,hls2}
      if (url.includes("vidhidepro.com/v/") || url.includes("filelions.online/v/") || url.includes("filelions.to/v/") ||
          url.includes("vidhidefast.com/v/") || url.includes("filelions.live/v/") || url.includes("vidhide.com/v/")) {
        const m3u8 = parseVidhidePro(html);
        if (m3u8) return { url: m3u8, type: "hls" };
      }
      if (url.includes("vidbm.com") || url.includes("uptostream.com") ||
          url.includes("vidlink") || url.includes("vidhide") || url.includes("streamlare")) {
        const v = parseMegamax(html); if (v) return v;
      }
      if (url.includes("vidhls.com/player/")) {
        const v = await parseVidHls(html, ref); if (v) return v;
      }
      // ── ok.ru / odnoklassniki videoembed ─────────────────────────
      if (url.includes("ok.ru/videoembed/") || url.includes("odnoklassniki.ru/videoembed/")) {
        const okm = url.match(/\/videoembed\/(\d+)/);
        if (okm) {
          try {
            const vids = await extractOkRuVideo(okm[1]);
            // Prefer HLS master (adaptive), fall back to best MP4
            const hlsSrc = vids.find(v => v.type === "hls" && v.name === "auto" && v.url);
            if (hlsSrc) return { url: hlsSrc.url, type: "hls" };
            const bestMp4 = vids.filter(v => v.url && v.type !== "hls")
              .sort((a, b) => {
                const rank = (n: string) =>
                  n.includes("1080") || n.includes("fhd") ? 4 :
                  n.includes("720")  || n.includes("hd")  ? 3 :
                  n.includes("480")  || n.includes("sd")  ? 2 : 1;
                return rank(b.name.toLowerCase()) - rank(a.name.toLowerCase());
              })[0];
            if (bestMp4) return { url: bestMp4.url, type: "mp4" };
          } catch {}
        }
        break; // don't follow iframes for ok.ru
      }
      // ── mp4upload — direct HTML parse (~800ms, confirmed 2026-07-24) ────
      // URL is in plain HTML: player.src({ type:"video/mp4", src:"https://a4.mp4upload.com:183/..." })
      // Rocket Loader obfuscates <script> types but leaves inline player.src() intact.
      if (url.includes("mp4upload.com/embed-")) {
        const m = html.match(/player\.src\s*\(\s*\{[^}]*src\s*:\s*["'](https?:[^"']+\.mp4[^"']*)/s)
               || html.match(/["']src["']\s*:\s*["'](https?:[^"']+\.mp4[^"']*)/);
        if (m) return { url: m[1], type: "mp4" };
        break;
      }
      // ── upvideo.to — TLS fingerprint blocked from any non-browser client ────
      if (url.includes("upvideo.to/e/")) break;
      const direct = parseVideoUrl(html);
      if (direct) return direct;
      const nextSrc = extractIframeSrc(html, url);
      if (!nextSrc) break;
      if (options.safeExternal && !isSafeExternalUrl(nextSrc)) break;
      ref = url;
      url = nextSrc;
    } catch { break; }
  }
  return null;
}


// ════════════════════════════════════════════════════════════════════
//  SHAHIID-ANIME.NET scraper
// ════════════════════════════════════════════════════════════════════
const SHAHIID_BASE = "https://shahiid-anime.net";
const SHAHIID_HDRS: Record<string, string> = {
  ...BASE_HDRS,
  Referer: "https://shahiid-anime.net/",
};
const SHAHIID_EP_PER_PAGE = 54;

const shahiidSeriesCache = new Map<string, { url: string | null; ts: number }>();
const shahiidEpUrlCache  = new Map<string, { url: string | null; ts: number }>();
const shahiidSrcCache    = new Map<string, { sources: UnifiedSource[]; ts: number }>();

async function searchShahiid(query: string): Promise<Array<{ url: string; label: string }>> {
  const fd = new URLSearchParams({ action: "data_fetch", keyword: query });
  try {
    const r = await fetch(`${SHAHIID_BASE}/wp-admin/admin-ajax.php`, {
      method: "POST",
      headers: { ...SHAHIID_HDRS, "Content-Type": "application/x-www-form-urlencoded" },
      body: fd.toString(),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return [];
    const html = await r.text();
    const results: Array<{ url: string; label: string }> = [];
    const seen = new Set<string>();
    const re = /href="(https?:\/\/shahiid-anime\.net\/(?:series|anime|serieses|seasonses|seasons)\/([^/"]+)\/?)"/gi;
    for (const m of html.matchAll(re)) {
      const url = m[1].replace(/\/?$/, "/");
      if (seen.has(url)) continue;
      seen.add(url);
      const slugLabel = decodeURIComponent(m[2]).replace(/-/g, " ");
      const nearby = html.slice(m.index!, m.index! + 400);
      const h2m = nearby.match(/<h2>([^<]{1,80})<\/h2>/i);
      const label = (h2m?.[1] || slugLabel).trim();
      results.push({ url, label });
    }
    return results;
  } catch { return []; }
}

async function resolveShahiidUrl(romaji: string, english?: string | null): Promise<string | null> {
  const cacheKey = romaji.toLowerCase().trim();
  const cached = shahiidSeriesCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < SRC_TTL) return cached.url;

  let best: string | null = null;
  let bestScore = 0;

  for (const q of [english, romaji].filter(Boolean) as string[]) {
    const results = await searchShahiid(q);
    for (const r of results) {
      const s = Math.max(
        similarity(r.label, romaji),
        english ? similarity(r.label, english) : 0,
      );
      if (s > bestScore && s > 0.40) { bestScore = s; best = r.url; }
    }
    if (best && bestScore > 0.60) break;
  }

  shahiidSeriesCache.set(cacheKey, { url: best, ts: Date.now() });
  return best;
}

async function resolveAllShahiidUrls(romaji: string, english?: string | null, isMovie = false, ctx?: MatchCtx): Promise<string[]> {
  const seen = new Set<string>();
  const all: Array<{ url: string; score: number }> = [];
  const MIN_SCORE = isMovie ? 0.65 : 0.52; // lower threshold since multiScore is more precise

  for (const q of [english, romaji].filter(Boolean) as string[]) {
    const results = await searchShahiid(q);
    for (const r of results) {
      if (seen.has(r.url)) continue;
      seen.add(r.url);
      let s: number;
      if (ctx) {
        s = multiScore(r.label, { ...ctx, scraper: "shahiid" }).score;
      } else {
        s = isMovie
          ? Math.max(strictMovieSimilarity(r.label, romaji), english ? strictMovieSimilarity(r.label, english) : 0)
          : Math.max(similarity(r.label, romaji), english ? similarity(r.label, english) : 0);
      }
      if (s > MIN_SCORE) all.push({ url: r.url, score: s });
    }
  }

  // Sort: higher score first, then prefer seasons/seasonses URLs (fastest to find episodes)
  all.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aIsSeason = a.url.includes("/seasons") ? 1 : 0;
    const bIsSeason = b.url.includes("/seasons") ? 1 : 0;
    return bIsSeason - aIsSeason;
  });
  return all.map(x => x.url);
}

async function getShahiidSeasonsUrl(seriesUrl: string): Promise<string> {
  if (seriesUrl.includes("/anime/")) return seriesUrl;
  if (seriesUrl.includes("/seasonses/") || seriesUrl.includes("?serie=")) return seriesUrl;
  if (seriesUrl.includes("/seasons/") && !seriesUrl.includes("/serieses/")) return seriesUrl;

  try {
    const r = await fetch(seriesUrl, {
      headers: SHAHIID_HDRS,
      signal: AbortSignal.timeout(10000),
      redirect: "follow",
    });
    if (r.ok) {
      const html = await r.text();
      const jsRedir = html.match(/window\.location\s*=\s*["'](https?:\/\/shahiid-anime\.net\/seasonses\/?[^"']+)["']/i);
      if (jsRedir) return jsRedir[1];
      const hrefSeasonses = html.match(/href="(https?:\/\/shahiid-anime\.net\/seasonses\/[^"]+)"/i);
      if (hrefSeasonses) return hrefSeasonses[1];
      const seasonsHref = html.match(/href="(https?:\/\/shahiid-anime\.net\/seasons\/(?!(?:page|feed|tag|category|author)\/)[^"]+)"/i);
      if (seasonsHref) return seasonsHref[1].replace(/\/?$/, "/");
    }
  } catch {}

  return seriesUrl.replace(/\/(series|serieses|seasonses)\//, "/seasons/");
}

interface ShahiidServerBtn {
  post: string;
  serv: string;
  frameserver: string;
  serverCode: string;
  isFilm: string;
}

function parseShahiidButtons(html: string): ShahiidServerBtn[] {
  const servers: ShahiidServerBtn[] = [];
  const re = /<a[^>]*class="[^"]*buttosn[^"]*"[^>]*>/gi;
  for (const m of html.matchAll(re)) {
    const tag = m[0];
    const post        = tag.match(/data-post=["']([^"']+)["']/)?.[1] || "";
    const serv        = tag.match(/data-serv=["']([^"']+)["']/)?.[1] || "";
    const frameserver = tag.match(/data-frameserver=["']([^"']+)["']/)?.[1] || "";
    const serverCode  = tag.match(/data-_server_code_=["']([^"']+)["']/)?.[1] || "";
    const isFilm      = tag.match(/data-is_film=["']([^"']+)["']/)?.[1] || "";
    if (post && serv) servers.push({ post, serv, frameserver, serverCode, isFilm });
  }
  return servers;
}

async function callShahiidAjax(btn: ShahiidServerBtn, refUrl: string): Promise<string | null> {
  const fd = new URLSearchParams({
    action: "codecanal_ajax_request",
    post: btn.post,
    "_server_code_": btn.serverCode,
    frameserver: btn.frameserver,
    is_film: btn.isFilm,
    serv: btn.serv,
  });
  try {
    const r = await fetch(`${SHAHIID_BASE}/wp-admin/admin-ajax.php`, {
      method: "POST",
      headers: {
        ...SHAHIID_HDRS,
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Requested-With": "XMLHttpRequest",
        Referer: refUrl,
      },
      body: fd.toString(),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return null;
    const html = await r.text();
    if (!html || html.trim() === "0" || html.trim() === "-1") return null;
    const iframeSrc = extractIframeSrc(html, SHAHIID_BASE + "/");
    if (iframeSrc) return iframeSrc;
    const urlM = html.match(/(?:src|href|url)=["'](https?:\/\/[^"']+)["']/i);
    if (urlM) return urlM[1];
  } catch {}
  return null;
}

function epNumInSlug(link: string, epNum: number): boolean {
  const padded2 = String(epNum).padStart(2, "0");
  const padded3 = String(epNum).padStart(3, "0");
  const decoded = decodeURIComponent(link).toLowerCase();
  const raw = link.toLowerCase();
  if (decoded.includes(`-${padded2}-`) || decoded.includes(`-${padded3}-`) ||
      decoded.includes(`-${epNum}-`) ||
      raw.includes(`-${padded2}-`) || raw.includes(`-${padded3}-`) ||
      raw.includes(`-${epNum}-`) ||
      raw.includes(`-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-${padded2}-`) ||
      raw.includes(`-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-${padded3}-`) ||
      raw.includes(`-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-${epNum}-`)) return true;
  // -eN or -ep-N patterns at segment boundary (e.g. s4-e6/, s4-ep-7/)
  const epPat = new RegExp(`-ep?-?${epNum}(?:[/_.-]|$)`, "i");
  if (epPat.test(raw) || epPat.test(decoded)) return true;
  // URL ending in -01/ or -1/ (without anything after)
  if (raw.endsWith(`-${padded2}/`) || raw.endsWith(`-${epNum}/`)) return true;
  return false;
}

function extractEpLinks(html: string): string[] {
  const seen = new Set<string>();
  const links: string[] = [];
  for (const m of html.matchAll(/href="(https?:\/\/shahiid-anime\.net\/episodes(?:es)?\/[^"]+)"/gi)) {
    if (!seen.has(m[1])) { seen.add(m[1]); links.push(m[1]); }
  }
  return links;
}

async function shahiidLoadMore(html: string, seasonsUrl: string, page: number): Promise<string[]> {
  try {
    // Try "misha_nonce" key first, then "nonce" inside misha_loadmore_params JSON
    const nonceM =
      html.match(/["']misha_nonce["']\s*:\s*["']([a-f0-9]+)["']/i) ??
      html.match(/"nonce"\s*:\s*"([a-f0-9]{8,12})"/i);
    if (!nonceM) return [];
    const nonce = nonceM[1];

    // Extract WP_Query args: try "query":{...} first, then "posts":"JSON_STRING"
    let query = "{}";
    const queryM = html.match(/["']query["']\s*:\s*(\{[\s\S]*?\})\s*,\s*["'](?:current_page|page|nonce)/);
    if (queryM) {
      query = queryM[1];
    } else {
      // misha_loadmore_params uses "posts":"<escaped-json>" instead of "query":
      const postsM = html.match(/"posts"\s*:\s*"((?:[^"\\]|\\.)*)"/);
      if (postsM) {
        try { query = JSON.parse(`"${postsM[1]}"`); } catch { query = postsM[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\'); }
      }
    }
    const fd = new URLSearchParams({
      action: "misha_loadmore",
      nonce,
      page: String(page),
      query,
    });
    const r = await fetch(`${SHAHIID_BASE}/wp-admin/admin-ajax.php`, {
      method: "POST",
      headers: { ...SHAHIID_HDRS, "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest", Referer: seasonsUrl },
      body: fd.toString(),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return [];
    const moreHtml = await r.text();
    if (!moreHtml || moreHtml.trim() === "0" || moreHtml.trim() === "-1") return [];
    return extractEpLinks(moreHtml);
  } catch { return []; }
}

async function findShahiidEpisodeUrl(seasonsUrl: string, epNum: number): Promise<string | null> {
  const epCacheKey = `${seasonsUrl}:${epNum}`;
  const cached = shahiidEpUrlCache.get(epCacheKey);
  if (cached && Date.now() - cached.ts < SRC_TTL) return cached.url;

  const padded2 = String(epNum).padStart(2, "0");

  try {
    const r = await fetch(seasonsUrl, {
      headers: SHAHIID_HDRS,
      signal: AbortSignal.timeout(12000),
      redirect: "follow",
    });
    if (!r.ok) { shahiidEpUrlCache.set(epCacheKey, { url: null, ts: Date.now() }); return null; }
    const html = await r.text();
    if (isCloudflareBlock(html)) { shahiidEpUrlCache.set(epCacheKey, { url: null, ts: Date.now() }); return null; }

    let links = extractEpLinks(html);

    if (!links.length && seasonsUrl.includes("seasonses") && seasonsUrl.includes("serie=")) {
      const subUrls = [...html.matchAll(/href="(https?:\/\/shahiid-anime\.net\/seasonses\/[^?#"][^"]+\/?)"/gi)]
        .map(m => m[1]).filter((u, i, a) => a.indexOf(u) === i).slice(0, 10);
      if (subUrls.length) {
        const subResults = await Promise.allSettled(subUrls.map(async (subUrl) => {
          const r2 = await fetch(subUrl, { headers: SHAHIID_HDRS, signal: AbortSignal.timeout(8000), redirect: "follow" });
          if (!r2.ok) return [] as string[];
          const h2 = await r2.text();
          return isCloudflareBlock(h2) ? [] as string[] : extractEpLinks(h2);
        }));
        for (const res of subResults) {
          if (res.status === "fulfilled" && res.value.length) links = [...links, ...res.value];
        }
      }
    }

    // For ?serie= filtered pages, episodes load via AJAX (not in initial HTML)
    const isSerieFilter = seasonsUrl.includes("?serie=") || seasonsUrl.includes("&serie=");
    const needsMore = !links.some(l => epNumInSlug(l, epNum));
    if (needsMore && (links.length > 0 || isSerieFilter)) {
      const maxPages = isSerieFilter && links.length === 0 ? 10 : 3;
      for (let page = 2; page <= maxPages; page++) {
        const moreLinks = await shahiidLoadMore(html, seasonsUrl, page);
        if (!moreLinks.length) break;
        links = [...links, ...moreLinks];
        if (links.some(l => epNumInSlug(l, epNum))) break;
      }
    }

    // Fallback for ?serie= pages where misha_loadmore fails (empty query → no results):
    // try WP paged pagination: ?serie=N&paged=M which works for query-filtered pages
    if (isSerieFilter && !links.some(l => epNumInSlug(l, epNum))) {
      const serieBase = seasonsUrl.split("?")[0].replace(/\/?$/, "/");
      const serieParam = seasonsUrl.match(/[?&]serie=(\d+)/)?.[1];
      if (serieParam) {
        const epsPerPage = 20;
        const startPage = Math.max(1, Math.floor((epNum - 1) / epsPerPage) + 1);
        for (let p = startPage; p <= startPage + 3; p++) {
          try {
            const pagedUrl = `${serieBase}?serie=${serieParam}&paged=${p}`;
            const pr = await fetch(pagedUrl, {
              headers: SHAHIID_HDRS,
              signal: AbortSignal.timeout(8000),
              redirect: "follow",
            });
            if (!pr.ok) break;
            const pHtml = await pr.text();
            if (isCloudflareBlock(pHtml)) break;
            const pLinks = extractEpLinks(pHtml);
            if (!pLinks.length) break;
            links = [...links, ...pLinks];
            if (links.some(l => epNumInSlug(l, epNum))) break;
          } catch { break; }
        }
      }
    }

    if (!links.length) { shahiidEpUrlCache.set(epCacheKey, { url: null, ts: Date.now() }); return null; }

    for (const link of links) {
      if (epNumInSlug(link, epNum)) {
        shahiidEpUrlCache.set(epCacheKey, { url: link, ts: Date.now() });
        return link;
      }
    }

    for (const sample of links.slice(0, 3)) {
      const firstDecoded = decodeURIComponent(sample);
      const tmpl = firstDecoded.match(/\/episodeses?\/(.+?)-(?:الحلقة|%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9)-(\d+)(?:-(.+))?\//i);
      if (!tmpl) continue;
      const [, seriesBase, , suffix] = tmpl;
      const epScheme = firstDecoded.includes("/episodeses/") ? "episodeses" : "episodes";
      const epFormatted = epNum < 10 ? padded2 : String(epNum);
      const epEncoded = encodeURIComponent("الحلقة");
      const candidates: string[] = [];
      if (suffix) {
        candidates.push(`${SHAHIID_BASE}/${epScheme}/${encodeURIComponent(seriesBase)}-${epEncoded}-${epFormatted}-${encodeURIComponent(suffix)}/`);
        candidates.push(`${SHAHIID_BASE}/${epScheme}/${seriesBase}-${epEncoded}-${epFormatted}-${suffix}/`);
      }
      candidates.push(`${SHAHIID_BASE}/${epScheme}/${encodeURIComponent(seriesBase)}-${epEncoded}-${epFormatted}/`);
      for (const candidateUrl of candidates) {
        const status = await safeHead(candidateUrl, SHAHIID_HDRS);
        if (status === 200 || status === 301 || status === 302) {
          shahiidEpUrlCache.set(epCacheKey, { url: candidateUrl, ts: Date.now() });
          return candidateUrl;
        }
      }
    }
  } catch {}

  shahiidEpUrlCache.set(epCacheKey, { url: null, ts: Date.now() });
  return null;
}

async function getShahiidSources(
  romaji: string, english?: string | null, ep: number = 1, isMovie = false,
  ctx?: MatchCtx,
): Promise<UnifiedSource[]> {
  const ck = `shahiid:${romaji.toLowerCase()}:${ep}`;
  const cached = shahiidSrcCache.get(ck);
  if (cached && Date.now() - cached.ts < SRC_TTL) return cached.sources;

  try {
    let candidateUrls = await resolveAllShahiidUrls(romaji, english, isMovie, ctx);

    // Supplement with direct slug construction (covers Season 1 not returned by search)
    const slugsToTry: string[] = [];
    for (const q of [romaji, english].filter(Boolean) as string[]) {
      const s = toSlug(q);
      if (s) {
        slugsToTry.push(s);
        const noColon = toSlug(q.replace(/[:：].*/g, "").trim());
        if (noColon && noColon !== s) slugsToTry.push(noColon);
      }
    }
    const extraUrls: string[] = [];
    for (const slug of [...new Set(slugsToTry)]) {
      // For movies: try /anime/ prefix FIRST (Shahiid uses /anime/ for OVA/movies)
      const prefixes = isMovie
        ? ["anime", "seasons", "series", "serieses", "seasonses"]
        : ["seasons", "series", "serieses", "seasonses"];
      for (const prefix of prefixes) {
        const u = `${SHAHIID_BASE}/${prefix}/${slug}/`;
        if (!candidateUrls.includes(u)) extraUrls.push(u);
      }
    }
    // Search results FIRST (already sorted: seasons > series by score), slug URLs as fallback
    // Rationale: slug-constructed URLs often 404 for non-ASCII anime titles (Arabic slugs),
    // wasting serial time before the correct search result URL is even attempted.
    candidateUrls = [...candidateUrls, ...extraUrls];
    // For movies: prioritize /anime/ URLs (OVA/movie pages) and sort them first
    if (isMovie) {
      candidateUrls.sort((a, b) => {
        const aIsAnime = a.includes("/anime/") ? 0 : 1;
        const bIsAnime = b.includes("/anime/") ? 0 : 1;
        return aIsAnime - bIsAnime;
      });
    }
    if (!candidateUrls.length) return [];

    let episodePage: string | null = null;

    for (const seriesUrl of candidateUrls) {
      if (seriesUrl.includes("/anime/")) {
        episodePage = seriesUrl;
        break;
      }
      const seasonsUrl = await getShahiidSeasonsUrl(seriesUrl);
      const epUrl = await findShahiidEpisodeUrl(seasonsUrl, ep);
      if (epUrl) { episodePage = epUrl; break; }
    }

    if (!episodePage) return [];

    const epR = await fetch(episodePage, {
      headers: SHAHIID_HDRS,
      signal: AbortSignal.timeout(10000),
      redirect: "follow",
    });
    if (!epR.ok) return [];
    const epHtml = await epR.text();
    if (isCloudflareBlock(epHtml)) return [];

    const buttons = parseShahiidButtons(epHtml);
    if (!buttons.length) return [];

    const embedUrls: Array<{ url: string; idx: number }> = [];
    await Promise.allSettled(buttons.map(async (btn, idx) => {
      try {
        const embedUrl = await callShahiidAjax(btn, episodePage);
        if (embedUrl) embedUrls.push({ url: embedUrl, idx });
      } catch {}
    }));

    embedUrls.sort((a, b) => a.idx - b.idx);

    const sources: UnifiedSource[] = [];
    await Promise.allSettled(embedUrls.map(async ({ url }, i) => {
      try {
        const result = await Promise.race([
          extractVideoDeep(url, episodePage ?? url),
          new Promise<null>(resolve => setTimeout(() => resolve(null), 12000)),
        ]);
        if (result?.url) {
          const directUrl = result.type === "hls"
            ? `/api/anime/hls-proxy?url=${encodeURIComponent(result.url)}&ref=${encodeURIComponent(url)}`
            : result.url;
          sources.push({
            name: `شاهيد · سيرفر ${i + 1}`,
            url,
            quality: "HD",
            qualityRank: 9,
            site: "shahiid",
            directUrl,
            directType: result.type,
          });
        } else {
          sources.push({
            name: `شاهيد · سيرفر ${i + 1}`,
            url,
            quality: "HD",
            qualityRank: 9,
            site: "shahiid",
          });
        }
      } catch {
        sources.push({
          name: `شاهيد · سيرفر ${i + 1}`,
          url,
          quality: "HD",
          qualityRank: 9,
          site: "shahiid",
        });
      }
    }));
    sources.sort((a, b) => {
      const ai = embedUrls.findIndex(e => e.url === a.url);
      const bi = embedUrls.findIndex(e => e.url === b.url);
      return ai - bi;
    });

    if (sources.length) shahiidSrcCache.set(ck, { sources, ts: Date.now() });
    return sources;
  } catch { return []; }
}


// ════════════════════════════════════════════════════════════════════
//  UnifiedSource type + helpers
// ════════════════════════════════════════════════════════════════════
interface UnifiedSource {
  name: string; url: string; quality: string; qualityRank: number; site: string;
  directUrl?: string; directType?: "hls" | "mp4";
  candidateKey?: string;
  corsOk?: boolean;     // CDN يدعم CORS * + Range → تشغيل مباشر في المتصفح بدون proxy
  isEmbed?: boolean;
  subtitleUrl?: string;
  hasBuiltinSub?: boolean;
  skipIntro?: { start: number; end: number };
  skipOutro?: { start: number; end: number };
  /** Referer/Origin headers مطلوبة للـ CDN — تُرسَل مع كل طلب (segments + redirects) */
  headers?: Record<string, string>;
}

/**
 * Mobile players cannot reliably send provider Referer headers to every HLS
 * segment. Keep HLS playback on our proxy, and proxy direct MP4 links when the
 * provider requires a Referer. Existing internal proxy URLs remain untouched.
 */
function wrapForMobile(source: UnifiedSource): UnifiedSource {
  const raw = String(source.directUrl || "").trim();
  if (!raw || source.isEmbed) return source;

  const existingProxy = [source.url, source.directUrl].find((value) =>
    typeof value === "string" && /^\/api\/anime\/(?:hls|video)-proxy(?:[/?#]|$)/i.test(value),
  );
  if (existingProxy) {
    return { ...source, url: existingProxy, directUrl: existingProxy };
  }

  // Kawaii signed MP4s are intentionally passed through so the mobile client
  // can normalize them to video-proxy with the provider-specific bypass header.
  if (source.site === "kawaii" && source.directType === "mp4") return source;

  if (!isSafeExternalUrl(raw)) return source;

  const ref = String(source.headers?.Referer || source.headers?.referer || "").trim();
  const isHls =
    source.directType === "hls" ||
    /\.m3u8(?:[?#]|$)/i.test(raw) ||
    /\/(?:hls|playlist)\//i.test(raw);

  let proxyUrl: string;
  if (isHls) {
    const params = new URLSearchParams({
      url: encryptParam(raw),
      ref: encryptParam(ref || raw),
    });
    proxyUrl = `/api/anime/hls-proxy?${params.toString()}`;
  } else if (ref) {
    const params = new URLSearchParams({
      url: encryptParam(raw),
      ref: encryptParam(ref),
    });
    proxyUrl = `/api/anime/video-proxy?${params.toString()}`;
  } else {
    return source;
  }

  // Set both fields: mobile clients prefer `url` when it is already a proxy,
  // while `directUrl` remains the canonical playable source for older builds.
  return { ...source, url: proxyUrl, directUrl: proxyUrl };
}

// ── Shirayuki / AniKuro bridge ─────────────────────────────────────────────
// Shirayuki runs as a separate local service on the VPS (pm2: shirayuki-api).
// Keep its network address server-side; the browser/mobile clients only receive
// our own HLS proxy URL.
const SHIRAYUKI_API_BASE = process.env.SHIRAYUKI_API_URL || "http://127.0.0.1:3100";

const SHIRAYUKI_PROVIDER_SITE: Record<string, string> = {
  anikoto: "shirayuki_anikoto",
  animix: "shirayuki_animix",
};

async function getShirayukiSources(
  anilistId: number | undefined,
  ep: number,
  onlyProvider?: string,
): Promise<UnifiedSource[]> {
  if (!anilistId) return [];

  try {
    const ref = `${anilistId}:${ep}`;
    const serversResponse = await fetch(
      `${SHIRAYUKI_API_BASE}/api/v2/anikuro/episode/servers?animeEpisodeId=${encodeURIComponent(ref)}`,
      { signal: AbortSignal.timeout(8_000) },
    );
    if (!serversResponse.ok) return [];
    const serversPayload = await serversResponse.json() as {
      data?: {
        servers?: {
          sub?: Array<{ name?: string; nameId?: string; provider?: string }>;
          dub?: Array<{ name?: string; nameId?: string; provider?: string }>;
        };
      };
    };
    const providers = (serversPayload.data?.servers?.sub || []).filter(
      (provider): provider is { name?: string; nameId?: string; provider?: string } =>
        Boolean(provider.provider || provider.nameId) &&
        (!onlyProvider || (provider.provider || provider.nameId) === onlyProvider),
    );
    if (!providers.length) return [];

    const results = await Promise.allSettled(providers.map(async (provider) => {
      const server = provider.nameId || provider.provider || "";
      const sourceResponse = await fetch(
        `${SHIRAYUKI_API_BASE}/api/v2/anikuro/episode/sources?animeEpisodeId=${encodeURIComponent(ref)}&server=${encodeURIComponent(server)}&category=sub`,
        { signal: AbortSignal.timeout(18_000) },
      );
      if (!sourceResponse.ok) return [];
      type ShirayukiSourceRow = {
        m3u8?: string; type?: string; quality?: string; referer?: string;
      };
      const payload = await sourceResponse.json() as {
        data?: {
          sources?: ShirayukiSourceRow[];
          variants?: Array<{ quality?: string; sources?: ShirayukiSourceRow[] }>;
          tracks?: Array<{ file?: string; label?: string }>;
        };
      };
      const tracks = payload.data?.tracks || [];
      // Recent Shirayuki responses group sources under quality variants while
      // older responses expose a flat sources array. Accept both response
      // shapes and let the HLS manifest provide the actual quality when it is
      // available.
      const sourceRows = [
        ...(payload.data?.sources || []),
        ...(payload.data?.variants || []).flatMap(variant =>
          (variant.sources || []).map(source => ({
            ...source,
            quality: source.quality || variant.quality,
          })),
        ),
      ];
      const expanded: UnifiedSource[] = [];

      for (const source of sourceRows) {
        if (!source.m3u8) continue;
        const referer = source.referer || "https://anikuro.ru/";
        const subtitleUrl = tracks.find(track => track.file)?.file;
        const isShirayukiProxy = source.m3u8.includes("proxy.anikuro.ru/");

        // Discard stale CDN rows instead of presenting a dead source. This
        // is especially important for AX, whose CDN hostname can rotate while
        // the Shirayuki API still has an old cached row.
        const manifestProbe = await fetch(source.m3u8, {
          headers: { ...BASE_HDRS, Accept: "*/*", Referer: referer },
          signal: AbortSignal.timeout(8_000),
        }).catch(() => null);
        if (!manifestProbe?.ok) continue;
        const manifestText = await manifestProbe.text().catch(() => "");
        if (!manifestText.includes("#EXTM3U")) continue;

        const parsedQualities = await parseM3u8Qualities(source.m3u8, referer);
        const qualities = parsedQualities.length
          ? parsedQualities.map(item => ({
              url: item.url,
              quality: item.quality,
              rank: item.rank >= 11 ? 14 : item.rank >= 10 ? 13 : 11,
            }))
          : [{
              url: source.m3u8,
              quality: source.quality || "HD",
              rank: qualityRank(source.quality || "") || 9,
            }];

        for (const variant of qualities) {
          // Shirayuki's proxy already rewrites child playlists and segments.
          // Wrapping it again through Nova creates a proxy-to-proxy request.
          const directUrl = isShirayukiProxy
            ? variant.url
            : `/api/anime/hls-proxy?url=${encodeURIComponent(variant.url)}&ref=${encodeURIComponent(referer)}`;
          expanded.push({
            name: `${server === "anikoto" ? "AK" : "AX"} · ${variant.quality}`,
            url: variant.url,
            quality: variant.quality,
            qualityRank: variant.rank,
            // Keep each AniKuro provider as its own Nova source. The picker
            // uses this value for independent status and caching.
            site: SHIRAYUKI_PROVIDER_SITE[server] || `shirayuki_${server}`,
            directUrl,
            directType: "hls" as const,
            corsOk: isShirayukiProxy,
            ...(subtitleUrl ? { subtitleUrl } : {}),
            headers: { Referer: referer },
          });
        }
      }

      return expanded;
    }));

    return results.flatMap(result => result.status === "fulfilled" ? result.value : []);
  } catch {
    return [];
  }
}

const SKIP_EXTRACT_HOSTS = [
  "drive.google","mega.nz","mediafire.com",
  "ok.ru","odnoklassniki.ru","youtube.com","youtu.be",
  ...EMBED_ONLY_HOSTS,
];

async function probeDirectUrl(url: string, referer?: string): Promise<boolean> {
  if (!url) return false;
  if (url.startsWith("/api/")) return true;
  // HLS m3u8 manifests: CDN servers frequently reject HEAD with HTML error pages
  // but serve fine on GET — trust extracted m3u8 URLs without probing
  if (url.match(/\.m3u8([?#]|$)/i)) return true;
  // Direct MKV/MP4 on workers.dev CDN: blocks server HEAD but plays fine in browser
  if (url.includes("workers.dev")) return true;
  try {
    const r = await fetch(url, {
      method: "HEAD",
      headers: { "User-Agent": BROWSER_UA, ...(referer ? { Referer: referer } : {}), Range: "bytes=0-1024" },
      signal: AbortSignal.timeout(5000),
      redirect: "follow",
    });
    const ct = r.headers.get("content-type") || "";
    if (ct.includes("text/html")) return false;
    // Reject SendVid's 5-second "This video is temporarily unavailable" placeholder MP4 (~36KB)
    if (/sendvid\.com|sendvid\.net/i.test(url)) {
      const cl = parseInt(r.headers.get("content-length") || "0", 10);
      const crTotal = parseInt((r.headers.get("content-range") || "").split("/")[1] || "0", 10);
      const totalBytes = crTotal || cl;
      if (totalBytes > 0 && totalBytes < 1_500_000) return false;
    }
    // Accept 403/405 — CDN blocks HEAD but serves GET (URL is valid)
    return r.ok || r.status === 206 || r.status === 302 || r.status === 301 || r.status === 403 || r.status === 405;
  } catch { return true; }
}

async function probeAnslayerDirectUrl(url: string, referer?: string): Promise<boolean> {
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "*/*",
        Range: "bytes=0-1023",
        ...(referer ? { Referer: referer } : {}),
      },
      signal: AbortSignal.timeout(5_000),
      redirect: "follow",
    });
    const contentType = response.headers.get("content-type") || "";
    const reader = response.body?.getReader();
    const firstChunk = await reader?.read();
    const prefix = firstChunk?.value
      ? new TextDecoder().decode(firstChunk.value.subarray(0, 64)).trimStart().toLowerCase()
      : "";
    const normalizedContentType = contentType.toLowerCase();
    const valid = (response.ok || response.status === 206)
      && !!firstChunk?.value?.byteLength
      && !normalizedContentType.includes("text/html")
      && !normalizedContentType.includes("application/json");
    const looksLikeErrorPage = prefix.startsWith("<!doctype html")
      || prefix.startsWith("<html")
      || /^\{\s*"(?:error|message)"/.test(prefix);
    try { await reader?.cancel(); } catch {}
    return valid && !looksLikeErrorPage;
  } catch {
    // AnimeSlayer links are external and often stale; fail closed so a dead
    // candidate does not replace the source picker with a blank player.
    return false;
  }
}

async function extractAndCollect(
  sources: UnifiedSource[],
  out: UnifiedSource[],
  seenKeys: Set<string>,
  timeoutMs = 14000,
  options: {
    concurrency?: number;
    maxResults?: number;
    accept?: (source: UnifiedSource) => boolean;
    onSource?: (source: UnifiedSource) => void;
    validate?: (source: UnifiedSource) => Promise<boolean>;
  } = {},
): Promise<void> {
  let cursor = 0;
  let collected = 0;
  let stopped = false;
  if (!sources.length) return;

  function collect(s: UnifiedSource) {
    if (!s.directUrl && !s.isEmbed) return;
    // iframe policy: only mega.nz and vidmoly allowed as sandboxed embed
    if (s.isEmbed) {
      const eu = (s.directUrl || s.url).toLowerCase();
      if (!eu.includes("mega.nz") && !eu.includes("mega.co.nz") && !VIDMOLY_HOSTS.some(h => eu.includes(h)) && !HIDDEN_RESOLVE_EMBED_HOSTS.some(h => eu.includes(h)) && !HIDDEN_RESOLVE_EMBED_SITES.includes(s.site || "")) return;
    }
    const checkUrl = s.directUrl || s.url;
    const isOwnProxy = checkUrl.startsWith("/api/");
    if (!s.isEmbed && !isOwnProxy && DEAD_FILE_HOSTS.some(h => checkUrl.toLowerCase().includes(h))) return;
    const key = checkUrl.includes("workers.dev")
      ? "cdn:" + checkUrl.replace(/^https?:\/\/[^/]+/, "")
      : checkUrl;
    if (seenKeys.has(key)) return;
    if (options.accept && !options.accept(s)) return;
    seenKeys.add(key);
    out.push(s);
    collected++;
    try { options.onSource?.(s); } catch { /* delivery errors must not break extraction */ }
    if (options.maxResults && collected >= options.maxResults) stopped = true;
  }

  async function process(s: UnifiedSource): Promise<void> {
    // isEmbed sources (e.g. mega.nz/embed) pass through without extraction
    if (s.isEmbed) { collect(s); return; }
    // Already has directUrl (e.g. Phoenix direct MKV/MP4)
    if (s.directUrl) {
      const alive = await probeDirectUrl(s.directUrl, s.url);
      if (alive && (!options.validate || await options.validate(s))) collect(s);
      return;
    }
    // mega.nz/embed → allowed as sandboxed iframe (MUST be before DEAD_FILE_HOSTS since
    // "mega.nz" appears in that list but /embed/ URLs are safe to show in a sandboxed iframe)
    if (s.url.includes("mega.nz/embed") || s.url.includes("mega.co.nz/embed")) {
      collect({ ...s, directUrl: s.url, isEmbed: true }); return;
    }
    // Vidmoly → allowed as sandboxed iframe (Cloudflare Turnstile blocks server-side extraction)
    // Must also be before DEAD_FILE_HOSTS in case any vidmoly domain lands there
    if (VIDMOLY_HOSTS.some(h => s.url.includes(h))) {
      collect({ ...s, directUrl: s.url, isEmbed: true }); return;
    }
    // Dead file hosts → skip entirely
    if (DEAD_FILE_HOSTS.some(h => s.url.includes(h))) return;
    // Bare .m3u8 → wrap with hls-proxy to bypass CORS restrictions
    if (s.url.match(/\.m3u8([?#]|$)/i)) {
      const proxied = `/api/anime/hls-proxy?url=${encodeURIComponent(s.url)}&ref=${encodeURIComponent(s.url)}`;
      const hlsSource = { ...s, directUrl: proxied, directType: "hls" };
      if (!options.validate || await options.validate(hlsSource)) collect(hlsSource);
      return;
    }
    // Bare .mp4 → direct MP4
    if (s.url.match(/\.mp4([?#]|$)/i)) {
      const mp4Source = { ...s, directUrl: s.url, directType: "mp4" as const };
      if (options.validate && !(await probeDirectUrl(s.url, s.url))) return;
      if (!options.validate || await options.validate(mp4Source)) collect(mp4Source);
      return;
    }
    // Known un-extractable hosts (social media, junk CDNs) → skip entirely (no embed)
    if (EMBED_ONLY_HOSTS.some(h => s.url.includes(h))) return;
    // Other skippable extraction blockers (drive.google, mega.nz plain, etc.) → skip entirely
    if (SKIP_EXTRACT_HOSTS.some(h => s.url.includes(h))) return;

    // Try to extract a direct MP4/HLS URL from the embed page
    try {
      const result = await Promise.race([
        extractVideoDeep(s.url, s.url),
        new Promise<null>(r => setTimeout(() => r(null), timeoutMs)),
      ]);
      if (result?.url) {
        if (result.type === "hls") {
          // Some CDNs block Replit server IP but allow direct browser HLS.js access — skip proxy
          const NO_HLS_PROXY_HOSTS = ["yaviidcdn.com", "vidcache.net"];
          const skipProxy = NO_HLS_PROXY_HOSTS.some(h => result.url.includes(h));
          let hlsSource: UnifiedSource;
          if (skipProxy) {
            hlsSource = { ...s, url: result.url, directUrl: result.url, directType: "hls" };
          } else {
            // Wrap extracted HLS with hls-proxy to bypass CORS
            const proxied = `/api/anime/hls-proxy?url=${encodeURIComponent(result.url)}&ref=${encodeURIComponent(s.url)}`;
            hlsSource = { ...s, url: proxied, directUrl: proxied, directType: "hls" };
          }
          if (!options.validate || await options.validate(hlsSource)) collect(hlsSource);
        } else {
          // MP4: probe to filter dead links
          const alive = await probeDirectUrl(result.url, s.url);
          if (alive) {
            // sendvid CDN URLs are IP-tied (contain ip=SERVER_IP in URL)
            // Must go through video-proxy so the request comes from our server IP
            const isIpTied = result.url.includes("sendvid.com") || result.url.includes("sendvid.net");
            if (isIpTied) {
              const proxied = `/api/anime/video-proxy?url=${encodeURIComponent(result.url)}&ref=${encodeURIComponent(s.url)}`;
              collect({ ...s, url: proxied, directUrl: proxied, directType: "mp4" });
            } else {
              collect({ ...s, url: result.url, directUrl: result.url, directType: "mp4" });
            }
          }
        }
      }
      // Extraction failed → drop (only mega.nz/embed and vidmoly allowed as iframes)
    } catch {
      // Exception during extraction → drop
    }
  }

  async function worker(): Promise<void> {
    while (!stopped) {
      const index = cursor++;
      if (index >= sources.length) return;
      try { await process(sources[index]); } catch { /* one broken server must not cancel its siblings */ }
    }
  }

  const concurrency = Math.max(1, Math.min(
    sources.length || 1,
    Math.floor(options.concurrency || sources.length || 1),
  ));
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}

/**
 * Resolve the stable provider pages saved by the catalog importer before
 * falling back to a provider-wide search. Catalog rows are references only:
 * final MP4/HLS URLs are still resolved on demand and are never persisted.
 */
type ProviderQualityTier = "1080p" | "720p" | "480p" | "360p";

function providerQualityTier(value: unknown): ProviderQualityTier | null {
  const text = String(value ?? "").toLowerCase();
  if (/(2160|1440|1080|uhd|fhd)/.test(text)) return "1080p";
  if (/(720|hd)/.test(text)) return "720p";
  if (/(480|sd)/.test(text)) return "480p";
  if (/360/.test(text)) return "360p";
  return null;
}

async function getCatalogPageSources(
  provider: CatalogEpisodeHint["provider"],
  hint: CatalogEpisodeHint,
  timeoutMs = 9000,
  options: { requestedQuality?: ProviderQualityTier | null; firstPlayable?: boolean } = {},
): Promise<UnifiedSource[]> {
  const direct: UnifiedSource[] = [];
  const pages: UnifiedSource[] = [];
  const eligibleServers = hint.servers.filter(server =>
    !options.requestedQuality ||
    providerQualityTier(server.quality) === options.requestedQuality,
  );

  if (options.firstPlayable && options.requestedQuality) {
    // Try same-quality catalog mirrors in their stored order. Stop at the first
    // playable server, using the next mirror only when the preferred one fails.
    for (const server of eligibleServers) {
      const resolved = await getCatalogPageSources(
        provider,
        { ...hint, servers: [server] },
        timeoutMs,
      );
      if (resolved.length) return resolved.slice(0, 1);
    }
    return [];
  }

  for (const server of eligibleServers) {
    const pageUrl = String(server.page_url || "").trim();
    if (!/^https?:\/\//i.test(pageUrl)) continue;
    if (["dead", "unsupported"].includes(String(server.availability_status || "").toLowerCase())) continue;

    const quality = String(server.quality || "HD");
    const base: UnifiedSource = {
      name: `${provider} · ${server.server_name || server.server_key || "server"}`,
      url: pageUrl,
      quality,
      qualityRank: catalogQualityRank(quality),
      site: provider,
    };

    if (/\.mp4(?:[?#]|$)/i.test(pageUrl)) {
      const ref = provider === "sanime" ? "https://app.sanime.net/" : pageUrl;
      direct.push({
        ...base,
        directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(pageUrl)}&ref=${encodeURIComponent(ref)}`,
        directType: "mp4",
        headers: { Referer: ref },
      });
      continue;
    }
    if (/\.m3u8(?:[?#]|$)/i.test(pageUrl)) {
      direct.push({
        ...base,
        directUrl: `/api/anime/hls-proxy?url=${encodeURIComponent(pageUrl)}&ref=${encodeURIComponent(pageUrl)}`,
        directType: "hls",
      });
      continue;
    }
    if (/mega(?:\.co)?\.nz\/embed\//i.test(pageUrl)) {
      direct.push({ ...base, directUrl: pageUrl, isEmbed: true });
      continue;
    }

    // MediaFire and OK.ru need provider-specific extraction, but the catalog
    // already gives us the exact episode page so no title/episode search is
    // necessary.
    if (/mediafire\.com/i.test(pageUrl)) {
      const directMp4 = await extractMediafireDirect(pageUrl).catch(() => null);
      if (directMp4) {
        direct.push({
          ...base,
          url: pageUrl,
          directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(directMp4)}&ref=${encodeURIComponent("https://www.mediafire.com/")}`,
          directType: "mp4",
          headers: { Referer: "https://www.mediafire.com/", Origin: "https://www.mediafire.com" },
        });
      }
      continue;
    }
    const okId = pageUrl.match(/ok\.ru\/(?:video|videoembed)\/(\d+)/i)?.[1];
    if (okId) {
      const videos = await Promise.race([
        extractOkRuVideo(okId),
        new Promise<[]>(resolve => setTimeout(() => resolve([]), timeoutMs)),
      ]);
      const hls = videos.find(video => video.type === "hls" && video.name === "auto");
      const mp4 = videos
        .filter(video => video.type !== "hls")
        .sort((a, b) => (parseInt(b.name, 10) || 0) - (parseInt(a.name, 10) || 0))[0];
      if (hls) {
        direct.push({
          ...base,
          directUrl: `/api/anime/hls-proxy?url=${encodeURIComponent(hls.url)}&ref=${encodeURIComponent("https://ok.ru/")}`,
          directType: "hls",
        });
      } else if (mp4) {
        direct.push({
          ...base,
          directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(mp4.url)}&ref=${encodeURIComponent("https://ok.ru/")}`,
          directType: "mp4",
          headers: { Referer: "https://ok.ru/" },
        });
      }
      continue;
    }
    pages.push(base);
  }

  if (!pages.length) return direct;
  const extracted: UnifiedSource[] = [];
  await extractAndCollect(pages, extracted, new Set<string>(), timeoutMs);
  return [...direct, ...extracted];
}


// ════════════════════════════════════════════════════════════════════
//  ANIMELEK.TOP scraper  (Arabic anime — عربي مترجم)
// ════════════════════════════════════════════════════════════════════

const ALK_BASE = "https://animelek.top";
const ALK_HDRS: Record<string, string> = { ...BASE_HDRS, Referer: "https://animelek.top/" };

const alkSlugCache = new Map<string, { slug: string | null; ts: number }>();
const alkSrcCache  = new Map<string, { sources: UnifiedSource[]; ts: number }>();

async function searchAnimelek(title: string, english: string | null, isMovie = false, ctx?: MatchCtx): Promise<string | null> {
  const ck = (title + "|" + (english || "")).toLowerCase();
  const hit = alkSlugCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.slug;

  // Build slug variations from english + title
  const slugVariants: string[] = [];
  for (const q of [english, title].filter(Boolean) as string[]) {
    const s = toSlug(q as string);
    if (!s) continue;
    slugVariants.push(s);
    // Without colon suffix (e.g. "fullmetal-alchemist-brotherhood" from "fullmetal-alchemist:-brotherhood")
    const noColon = toSlug((q as string).replace(/[:：].*/g, "").trim());
    if (noColon && noColon !== s) slugVariants.push(noColon);
    // Without trailing season indicator
    const stripped = s.replace(/[-–](?:season[-–]?\d+|\d+(?:nd|rd|th)[-–]season)$/i, "");
    if (stripped !== s) slugVariants.push(stripped);
  }

  // Direct slug check (faster than search) — use cfProxyGet to bypass CF/IP blocks
  for (const slug of [...new Set(slugVariants)]) {
    const html = await cfProxyGet(`${ALK_BASE}/anime/${slug}/`, `${ALK_BASE}/`);
    if (html && html.includes("/episode/")) {
      alkSlugCache.set(ck, { slug, ts: Date.now() });
      return slug;
    }
  }

  // Search fallback — use ?s= (standard WP search, ?search_term_string= is broken)
  const alkMinScore = ctx ? 0.52 : (isMovie ? 0.68 : 0.60);
  for (const q of [english, title].filter(Boolean) as string[]) {
    const html = await cfProxyGet(`${ALK_BASE}/search/?s=${encodeURIComponent(q as string)}`, `${ALK_BASE}/`);
    if (!html || !html.includes("/anime/")) continue;
    let best: string | null = null, bestScore = 0;
    for (const m of html.matchAll(/href="https?:\/\/animelek\.top\/anime\/([^/"]+)\/?"/gi)) {
      const s = m[1];
      const label = s.replace(/-/g, " ");
      const score = ctx
        ? multiScore(label, { ...ctx, scraper: "animelek" }).score
        : isMovie
          ? Math.max(strictMovieSimilarity(label, title), english ? strictMovieSimilarity(label, english as string) : 0)
          : Math.max(similarity(label, title), english ? similarity(label, english as string) : 0);
      if (score > bestScore && score > alkMinScore) { bestScore = score; best = s; }
    }
    if (best && bestScore > alkMinScore) {
      // Verify the found slug actually has episodes
      const vhtml = await cfProxyGet(`${ALK_BASE}/anime/${best}/`, `${ALK_BASE}/`);
      if (vhtml && vhtml.includes("/episode/")) {
        alkSlugCache.set(ck, { slug: best, ts: Date.now() });
        return best;
      }
    }
  }

  alkSlugCache.set(ck, { slug: null, ts: Date.now() });
  return null;
}

async function getAnimelekSources(
  title: string, english: string | null, ep: number, isMovie = false,
  ctx?: MatchCtx,
): Promise<UnifiedSource[]> {
  const ck = `alk:${(title + "|" + (english || "")).toLowerCase()}:${ep}`;
  const hit = alkSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;

  try {
    const slug = await searchAnimelek(title, english, isMovie, ctx);
    if (!slug) return [];

    const seriesUrl = `${ALK_BASE}/anime/${slug}/`;
    const sHtml = await cfProxyGet(seriesUrl, `${ALK_BASE}/`);
    if (!sHtml) return [];

    let epUrl: string | null = null;
    for (const m of sHtml.matchAll(/href="(https?:\/\/animelek\.top\/episode\/[^"]+)"/gi)) {
      const url = m[1];
      const decoded = decodeURIComponent(url);
      const m1 = decoded.match(/[-](\d+)[-](?:والاخيرة|الحلقة)/);
      const m2 = decoded.match(/والاخيرة(\d+)[-]/);
      const num = parseInt((m2?.[1] ?? m1?.[1]) || "");
      if (!isNaN(num) && num === ep) { epUrl = url; break; }
    }

    if (!epUrl) {
      const epPad = String(ep).padStart(2, "0");
      const candidates = [
        `${ALK_BASE}/episode/${slug}-${ep}-%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9/`,
        `${ALK_BASE}/episode/${slug}-${ep}-الحلقة/`,
        `${ALK_BASE}/episode/${slug}-${epPad}-%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9/`,
        `${ALK_BASE}/episode/${slug}-${epPad}-الحلقة/`,
        `${ALK_BASE}/episode/${slug}-%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9-${ep}/`,
        `${ALK_BASE}/episode/${slug}-%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9-${epPad}/`,
      ];
      for (const u of candidates) {
        const ph = await cfProxyGet(u, seriesUrl);
        if (ph && ph.includes("data-embed=")) { epUrl = u; break; }
        // fallback: plain HEAD check
        try {
          const pr = await fetch(u, {
            method: "HEAD",
            headers: { ...ALK_HDRS, Referer: seriesUrl },
            signal: AbortSignal.timeout(4000), redirect: "follow",
          });
          if (pr.ok) { epUrl = u; break; }
        } catch {}
      }
    }
    if (!epUrl) return [];

    const eHtml = await cfProxyGet(epUrl, seriesUrl);
    if (!eHtml) return [];

    const sources: UnifiedSource[] = [];
    const seenHosts = new Set<string>();
    let idx = 0;
    for (const aM of eHtml.matchAll(/<a\b[^>]*\bdata-embed="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const embedAttr = aM[1];
      const innerHtml = aM[2];
      const randM = embedAttr.match(/[?&]random=([^"&\s]+)/i);
      let rawUrl = randM ? randM[1] : embedAttr;
      try { rawUrl = decodeURIComponent(rawUrl); } catch {}
      rawUrl = rawUrl.replace(/&amp;/g, "&");
      if (!rawUrl.startsWith("http")) continue;

      // mega.nz/embed is allowed as sandboxed iframe — handle BEFORE DEAD_FILE_HOSTS
      const isMegaEmbed = rawUrl.includes("mega.nz/embed") || rawUrl.includes("mega.co.nz/embed");
      if (isMegaEmbed) {
        const host = (rawUrl.split("/")[2] || "").replace(/^www\./, "");
        if (seenHosts.has(host)) continue; seenHosts.add(host);
        const nameM = innerHtml.match(/<span[^>]*class="[^"]*server[^"]*"[^>]*>([^<]+)<\/span>/i);
        const label = (nameM?.[1] || "").trim().replace(/\s*\|.*$/, "").trim();
        idx++;
        sources.push({
          name: `AnimeLek · ${label || `Mega ${idx}`}`,
          url: rawUrl, quality: "HD", qualityRank: 9, site: "animelek",
          directUrl: rawUrl, isEmbed: true,
        });
        continue;
      }

      if (DEAD_FILE_HOSTS.some(h => rawUrl.includes(h))) continue;
      if (EMBED_ONLY_HOSTS.some(h => rawUrl.includes(h))) continue;
      const host = (rawUrl.split("/")[2] || "").replace(/^www\./, "");
      if (seenHosts.has(host)) continue; seenHosts.add(host);
      const nameM = innerHtml.match(/<span[^>]*class="[^"]*server[^"]*"[^>]*>([^<]+)<\/span>/i);
      const label = (nameM?.[1] || "").trim().replace(/\s*\|.*$/, "").trim();
      idx++;
      // Try to extract direct HLS/MP4 stream for better quality
      try {
        const result = await Promise.race([
          extractVideoDeep(rawUrl, seriesUrl),
          new Promise<null>(resolve => setTimeout(() => resolve(null), 10000)),
        ]);
        if (result?.url) {
          const directUrl = result.type === "hls"
            ? `/api/anime/hls-proxy?url=${encodeURIComponent(result.url)}&ref=${encodeURIComponent(rawUrl)}`
            : result.url;
          sources.push({
            name: `AnimeLek · ${label || `سيرفر ${idx}`}`,
            url: rawUrl,
            quality: "HD",
            qualityRank: 9,
            site: "animelek",
            directUrl,
            directType: result.type,
          });
          continue;
        }
      } catch {}
      sources.push({
        name: `AnimeLek · ${label || `سيرفر ${idx}`}`,
        url: rawUrl,
        quality: "HD",
        qualityRank: 9,
        site: "animelek",
      });
    }

    if (sources.length) alkSrcCache.set(ck, { sources, ts: Date.now() });
    return sources;
  } catch { return []; }
}


// ════════════════════════════════════════════════════════════════════
//  ANIMEDAR.NET scraper  (Arabic anime — WordPress/animestream theme)
// ════════════════════════════════════════════════════════════════════

const ADAR_BASE = "https://web.animedar.net";
const ADAR_HDRS: Record<string, string> = {
  ...BASE_HDRS,
  Referer: "https://animedar.net/",
};

const ADAR_DEAD_TYPES = new Set([
  "4shared","drive","ok","okru","uqload","fembed","videa",
  "doodstream","dood","waaw","facebook","dailymotion",
  "highload","sblanh","upvideo","turbobit","1fichier","solidfiles",
]);

function buildAnimestreamEmbed(type: string, data: string): string | null {
  const t = type.toLowerCase().trim();
  const d = data.trim();
  if (!d || d.length < 3) return null;
  if (ADAR_DEAD_TYPES.has(t)) return null;
  switch (t) {
    case "mega": {
      // Full URL already (starts with https)
      if (d.startsWith("https://mega.nz/embed") || d.startsWith("https://mega.co.nz/embed")) return d;
      // Protocol-relative: "//mega.nz/embed#!..." → "https://mega.nz/embed#!..."
      if (d.startsWith("//mega.nz") || d.startsWith("//mega.co.nz")) return "https:" + d;
      // Truncated scheme: ":/mega.nz/embed#!..." (https was stripped, leaving colon+1-slash)
      if (d.startsWith(":/mega.nz") || d.startsWith(":/mega.co.nz")) return "https://" + d.slice(2);
      // Old-style hash-bang "!fileId!key" — no # in this format, must check before the # guard
      if (d.startsWith("!")) return `https://mega.nz/embed#${d}`;
      // Standard format: "fileId#key" — requires a # separator
      if (!d.includes("#")) return null;
      return `https://mega.nz/embed/${d}`;
    }
    case "vidmoly":     return `https://vidmoly.biz/embed-${d}.html`;
    case "asnwish":     return `https://asnwish.com/embed/${d}`;
    case "streamwish":  return `https://streamwish.to/e/${d}`;
    case "filemoon":    return `https://filemoon.sx/e/${d}`;
    case "vidhide":     return `https://vidhide.com/e/${d}`;
    case "vidhide2":    return `https://vidhide.com/e/${d}`;
    case "streamlare":  return `https://streamlare.com/v/${d}`;
    case "uptostream":  return `https://uptostream.com/${d}`;
    case "doodstream":  return null;
    case "mp4upload":   return null;
    case "uqload":      return null;
    default:
      if (d.startsWith("http")) return d;
      return null;
  }
}

function parseAnimadarServers(
  html: string,
): Array<Array<{ type: string; data: string; quality: string }>> {
  const episodes: Array<Array<{ type: string; data: string; quality: string }>> = [];
  const ulRe = /<ul\s+class="ul-server-position\d+"[^>]*>([\s\S]*?)<\/ul>/gi;
  for (const ulM of html.matchAll(ulRe)) {
    const ulHtml = ulM[1];
    const servers: Array<{ type: string; data: string; quality: string }> = [];
    for (const liM of ulHtml.matchAll(/<li\b([^>]+)>/gi)) {
      const attrs = liM[1];
      if (!/source=["']ani["']/i.test(attrs)) continue;
      const type    = attrs.match(/\btype=["']([^"']+)["']/)?.[1]         || "";
      const data    = attrs.match(/(?:^|\s)data=["']([^"']+)["']/)?.[1]    || "";
      const quality = attrs.match(/\bquality-data=["']([^"']+)["']/)?.[1] || "HD";
      if (type && data && data.length >= 3) servers.push({ type, data, quality });
    }
    if (servers.length) episodes.push(servers);
  }
  return episodes;
}

async function searchAnimedar(title: string, english: string | null, isMovie = false, ctx?: MatchCtx): Promise<string | null> {
  const ck = (title + "|" + (english || "")).toLowerCase();
  const hit = adarSlugCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.url;

  const SKIP_SLUGS = ["feed/", "wp-", "/page/", "genre/", "cast/", "tag/", "category/",
    "dmca", "contact", "about", "privacy", "xmlrpc", "wp-json"];

  for (const q of [english, title].filter(Boolean) as string[]) {
    try {
      const html = await cfProxyGet(`${ADAR_BASE}/?s=${encodeURIComponent(q)}`, `${ADAR_BASE}/`, 4500);
      if (!html || isCloudflareBlock(html)) continue;

      let best: string | null = null;
      let bestScore = 0;

      const anchorRe = /<a\s+href="(https?:\/\/(?:web\.)?animedar\.net\/(?:anime-page\/)?([^"#?]+))"(?:[^>]*title="([^"]*)")?[^>]*>/gi;
      for (const m of html.matchAll(anchorRe)) {
        const url      = m[1];
        const slug     = m[2];
        const rawLabel = m[3] || "";
        if (SKIP_SLUGS.some(s => slug.includes(s) || decodeURIComponent(slug).includes(s))) continue;
        let slugDecoded = slug;
        try { slugDecoded = decodeURIComponent(slug); } catch {}
        const slugAscii = slugDecoded.replace(/-/g, " ").replace(/[^\x00-\x7F]/g, " ").replace(/\s+/g, " ").trim();
        const label = rawLabel.replace(/&amp;/g, "&").replace(/&#\d+;/g, "").replace(/&[a-z]+;/g, " ").trim()
          || slugAscii
          || slugDecoded.replace(/-/g, " ");
        const adarMin = ctx ? 0.52 : (isMovie ? 0.68 : 0.60);
        const score = ctx
          ? multiScore(label || slugAscii, { ...ctx, scraper: "animedar" }).score
          : isMovie
            ? Math.max(
                strictMovieSimilarity(label, title),
                english ? strictMovieSimilarity(label, english) : 0,
                slugAscii ? strictMovieSimilarity(slugAscii, title) : 0,
                slugAscii && english ? strictMovieSimilarity(slugAscii, english) : 0,
              )
            : Math.max(
                similarity(label, title),
                english ? similarity(label, english) : 0,
                slugAscii ? similarity(slugAscii, title) : 0,
                slugAscii && english ? similarity(slugAscii, english) : 0,
              );
        if (score > bestScore && score > adarMin) { bestScore = score; best = url.replace(/\/?$/, "/"); }
      }

      if (best && bestScore > 0.38) {
        adarSlugCache.set(ck, { url: best, ts: Date.now() });
        return best;
      }
    } catch {}
  }

  adarSlugCache.set(ck, { url: null, ts: Date.now() });
  return null;
}

async function getAnimadarSources(
  title: string, english: string | null, ep: number, isMovie = false,
  ctx?: MatchCtx, anilistId?: number,
): Promise<UnifiedSource[]> {
  // AD (أنمي فور أب): Fetch live Anime4Up streams first and return them under site="animedar" (AD)
  try {
    const a4upSources = await getAnime4up2Sources(title, english, ep, anilistId);
    if (a4upSources.length > 0) {
      return a4upSources.map(s => ({
        ...s,
        site: "animedar",
      }));
    }
  } catch {}

  const ck = `adar:${(title + "|" + (english || "")).toLowerCase()}:${ep}`;
  const hit = adarSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;

  try {
    const seriesUrl = await searchAnimedar(title, english, isMovie, ctx);
    if (!seriesUrl) return [];

    const html = await cfProxyGet(seriesUrl, `${ADAR_BASE}/`, 5500);
    if (!html || isCloudflareBlock(html)) return [];

    const allEpisodes = parseAnimadarServers(html);
    if (!allEpisodes.length) return [];

    let epIndex = ep - 1;
    const firstEpLabel = html.match(/id=["']IDSB1["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || "";
    const firstEpNum   = parseInt(firstEpLabel.replace(/\D/g, ""));
    if (!isNaN(firstEpNum) && firstEpNum > 1) {
      epIndex = firstEpNum - ep;
    }

    if (epIndex < 0 || epIndex >= allEpisodes.length) {
      adarSrcCache.set(ck, { sources: [], ts: Date.now() });
      return [];
    }

    const servers = allEpisodes[epIndex];
    const sources: UnifiedSource[] = [];

    for (const { type, data, quality } of servers) {
      const embedUrl = buildAnimestreamEmbed(type, data);
      if (!embedUrl) continue;
      const t = type.toLowerCase();
      const isMegaEmbed = t === "mega";
      const qRank = quality.toUpperCase().includes("FHD") ? 3
                  : quality.toUpperCase().includes("HD")  ? 2 : 1;
      sources.push({
        name: `أنمي فور أب · ${type.toUpperCase()} · ${quality}`,
        url: embedUrl,
        quality,
        qualityRank: isMegaEmbed ? 8 : qRank,
        site: "animedar",
        directUrl: isMegaEmbed ? embedUrl : undefined,
        isEmbed: isMegaEmbed || undefined,
      });
    }

    if (sources.length) adarSrcCache.set(ck, { sources, ts: Date.now() });
    return sources;
  } catch { return []; }
}


// ════════════════════════════════════════════════════════════════════
//  MITANIME.COM scraper  (RSC endpoint — Japanese audio + Arabic subtitles)
// ════════════════════════════════════════════════════════════════════
const MITANIME_BASE = "https://mitanime.com";
const MITANIME_RSC_HDRS: Record<string, string> = {
  "User-Agent": BROWSER_UA,
  "Rsc": "1",
  "Accept": "text/x-component,text/html,*/*",
  "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
};

const mitanimeSlugCache = new Map<string, { slug: string | null; ts: number }>();
const mitanimeSrcCache  = new Map<string, { sources: UnifiedSource[]; ts: number }>();

function parseMitanimeServers(
  rsc: string,
): Array<{ name: string; quality: string; url: string; isLocked: boolean }> {
  // RSC response embeds plain JSON (not escaped) — search for "servers":[
  // Confirmed 2026-07-24: Node.js fetch returns "servers":[ (no backslash-escaping).
  const MARKER = '"servers":[';
  const idx = rsc.indexOf(MARKER);
  if (idx === -1) return [];
  const start = idx + MARKER.length - 1; // point to opening '['
  let depth = 0;
  let end = start;
  for (let i = start; i < rsc.length; i++) {
    if (rsc[i] === "[") depth++;
    else if (rsc[i] === "]") { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  try {
    const raw = rsc.slice(start, end);
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) return arr;
  } catch {}
  return [];
}

async function resolveMitanimeSlug(title: string, english: string | null): Promise<string | null> {
  const ck = (title + "|" + (english || "")).toLowerCase();
  const cached = mitanimeSlugCache.get(ck);
  if (cached && Date.now() - cached.ts < SRC_TTL) return cached.slug;

  // Build slug candidates from both title variants
  // MitAnime often uses Japanese romanization slug (e.g. "kimetsu-no-yaiba") even when
  // the English title differs ("Demon Slayer: Kimetsu no Yaiba"). Generate many variants.
  const candidates: string[] = [];
  for (const t of [english, title].filter(Boolean) as string[]) {
    const full = toSlug(t);
    if (full) candidates.push(full);
    const beforeColon = toSlug(t.split(/[：:]/)[0].trim());
    if (beforeColon && beforeColon !== full) candidates.push(beforeColon);
    const colonParts = t.split(/[：:]/);
    if (colonParts.length > 1) {
      const afterColon = toSlug(colonParts.slice(1).join(" ").trim());
      if (afterColon && afterColon !== full) candidates.push(afterColon);
    }
    const noSeason = toSlug(t.replace(/\b(season|part|cour|s\d+)\s*\d*/gi, "").trim());
    if (noSeason && noSeason !== full) candidates.push(noSeason);
  }

  // ── PARALLEL slug validation: run all candidates at once, first success wins ──
  // Previously sequential (each 8s timeout) → up to 40s total. Now max ~5s.
  const uniqueCandidates = [...new Set(candidates)];
  const slugResult = await Promise.race([
    (async (): Promise<string | null> => {
      const checks = uniqueCandidates.map(async (slug): Promise<string | null> => {
        try {
          const r = await fetch(`${MITANIME_BASE}/anime/${slug}`, {
            headers: MITANIME_RSC_HDRS,
            signal: AbortSignal.timeout(5000),
            redirect: "follow",
          });
          if (!r.ok) return null;
          const text = await r.text();
          if (!text.includes('"/_not-found"') && text.length > 20000) return slug;
        } catch {}
        return null;
      });
      // Return the first non-null result (preserving candidate priority order)
      for (const p of checks) {
        const result = await p;
        if (result) return result;
      }
      return null;
    })(),
    new Promise<null>(res => setTimeout(() => res(null), 8000)),
  ]);

  if (slugResult) {
    mitanimeSlugCache.set(ck, { slug: slugResult, ts: Date.now() });
    return slugResult;
  }

  // Fallback: search RSC endpoint (parallel for both queries)
  const searchQueries = [english, title].filter(Boolean) as string[];
  const searchResults = await Promise.all(searchQueries.map(async (q): Promise<string | null> => {
    try {
      const r = await fetch(
        `${MITANIME_BASE}/search?q=${encodeURIComponent(q)}`,
        { headers: MITANIME_RSC_HDRS, signal: AbortSignal.timeout(6000), redirect: "follow" },
      );
      if (!r.ok) return null;
      const text = await r.text();
      const slugsFound: string[] = [];
      for (const m of text.matchAll(/"slug":"([a-z0-9][a-z0-9-]*)"/g)) {
        if (/^[a-z0-9-]+$/.test(m[1]) && m[1].length > 2) slugsFound.push(m[1]);
      }
      for (const m of text.matchAll(/href="\/anime\/([a-z0-9][a-z0-9-]*)"/g)) {
        if (/^[a-z0-9-]+$/.test(m[1]) && m[1].length > 2) slugsFound.push(m[1]);
      }
      let best: string | null = null;
      let bestScore = 0;
      for (const slug of [...new Set(slugsFound)]) {
        const label = slug.replace(/-/g, " ");
        const score = Math.max(
          similarity(label, title),
          english ? similarity(label, english) : 0,
        );
        if (score > bestScore && score > 0.40) { bestScore = score; best = slug; }
      }
      return best;
    } catch { return null; }
  }));
  const best = searchResults.find(Boolean) || null;
  mitanimeSlugCache.set(ck, { slug: best, ts: Date.now() });
  return best;
}

async function getMitanimeSources(
  title: string, english: string | null, ep: number,
): Promise<UnifiedSource[]> {

  const ck = `mitanime:${(title + "|" + (english || "")).toLowerCase()}:${ep}`;
  const hit = mitanimeSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;

  try {
    const slug = await resolveMitanimeSlug(title, english);
    if (!slug) return [];

    const r = await fetch(`${MITANIME_BASE}/watch/${slug}/${ep}`, {
      headers: MITANIME_RSC_HDRS,
      signal: AbortSignal.timeout(10000),
      redirect: "follow",
    });
    if (!r.ok) return [];
    const text = await r.text();
    if (!text.includes('"servers":[')) return [];

    const servers = parseMitanimeServers(text);
    const sources: UnifiedSource[] = [];
    // Skip file-hosting/download sites (not streamable embeds)
    // Sites confirmed dead/parked — skip immediately to save time
    const MITA_SKIP = ["mediafire.com","workupload","gofile.io","4shared.com",
                       "drive.google","soraplay","suzihazarpc.com","vivystream.com",
                       "my.mail.ru","vk.com","wtsrv.xyz",
                       "dotplay.net",  // 404 on all tested links (dead embed — 2026-07-24)
                       "fembed.com",   // TLS error / dead (2026-07-24)
                       "upvideo.to",   // TLS JA3 fingerprint block — no browser = no access
                       "ok.ru","odnoklassniki.ru",  // VPS IP blocked — embed returns "user not found" (2026-07-24)
                       "videa.hu",                  // too slow via extractVideoDeep (15-22s); removed 2026-07-25
                       // HLS-only sources — skipped by user request 2026-07-24
                       // (cfProxy + hls-proxy chain is slow and unreliable on mobile)
                       "streamwish","hlswish","wishembed","embedwish","awish","swdyu",
                       "luluvdo.com","darkibox.com","hydracker.com",
                       "playerwish.com","bigwarp.io","voe.sx",
                       ];

    // Process all servers in PARALLEL — yt-dlp/ok.ru each take ~5-25s so sequential
    // would exceed the 60s race timeout for episodes with many servers.
    const serverTasks = servers
      .filter(sv => sv.url && sv.url !== "premium" && sv.url.startsWith("http"))  // isLocked ignored — server-side fetch bypasses JS paywall
      .filter(sv => !MITA_SKIP.some(n => sv.url.toLowerCase().includes(n)))
      .map(async (server): Promise<UnifiedSource[]> => {
        const sUrl   = server.url;
        const qRank  = server.quality === "FHD" ? 12 : server.quality === "HD" ? 11 : 10;
        const qLabel = server.quality === "FHD" ? "1080p" : server.quality === "HD" ? "720p" : "480p";
        const sName  = server.name || (() => { try { return new URL(sUrl).hostname.replace(/^www\./, ""); } catch { return "stream"; } })();
        const out: UnifiedSource[] = [];

        // ── mega.nz → isEmbed ──────────────────────────────────────────────────
        if (sUrl.includes("mega.nz/embed") || sUrl.includes("mega.co.nz/embed")) {
          out.push({ name: `ميتانيمي · ميغا · ${qLabel}`, url: sUrl, quality: qLabel,
            qualityRank: qRank, site: "mitanime", directUrl: sUrl, isEmbed: true });
          return out;
        }

        // ── ok.ru → in MITA_SKIP (VPS IP blocked, 2026-07-24) — handler removed ──

        // ── mp4upload → direct HTML parse (~800ms vs 15-30s yt-dlp) ───────────
        // Confirmed 2026-07-24: MP4 URL is in plain HTML inside player.src({src:"..."})
        // Cloudflare Rocket Loader obfuscates <script> types but leaves inline player init intact.
        if (sUrl.includes("mp4upload.com/embed-")) {
          try {
            const r = await fetch(sUrl, {
              headers: { "User-Agent": BROWSER_UA, Referer: `${MITANIME_BASE}/` },
              signal: AbortSignal.timeout(10000),
            });
            if (r.ok) {
              const html = await r.text();
              // Pattern: player.src({ type: "video/mp4", src: "https://a4.mp4upload.com:183/d/.../video.mp4" })
              const m = html.match(/player\.src\s*\(\s*\{[^}]*src\s*:\s*["'](https?:[^"']+\.mp4[^"']*)/s)
                     || html.match(/["']src["']\s*:\s*["'](https?:[^"']+\.mp4[^"']*)/);
              if (m) {
                const rawUrl = m[1];
                // mp4upload CDN uses non-standard port :183 — route through video-proxy
                // Use URL.port (handles 2-5 digit ports correctly, unlike \d{4,5} regex)
                let hasNonStdPort = false;
                try { const p = new URL(rawUrl).port; hasNonStdPort = p !== "" && !["80","443","8080","8443"].includes(p); } catch {}
                const directUrl = hasNonStdPort
                  ? `/api/anime/video-proxy?url=${encodeURIComponent(rawUrl)}&ref=${encodeURIComponent(sUrl)}`
                  : rawUrl;
                out.push({ name: `ميتانيمي · MP4Upload · ${qLabel}`,
                  url: sUrl, quality: qLabel, qualityRank: qRank, site: "mitanime",
                  directUrl, directType: "mp4" });
              }
            }
          } catch {}
          return out;
        }

        // ── upvideo.to — TLS fingerprint blocked (JA3 check), skip ────────────
        if (sUrl.includes("upvideo.to/")) return out;

        // ── share4max / playerwish / streamwish-family → extractVideoDeep ──────
        try {
          const result = await Promise.race([
            extractVideoDeep(sUrl, `${MITANIME_BASE}/`),
            new Promise<null>(resolve => setTimeout(() => resolve(null), 22000)),
          ]);
          if (result?.url) {
            const isHls = result.type === "hls";
            const hasNonStdPort = /:\d{4,5}\//.test(result.url) &&
              !/:(80|443|8080|8443)\//.test(result.url);
            const directUrl = isHls
              ? `/api/anime/hls-proxy?url=${encodeURIComponent(result.url)}&ref=${encodeURIComponent(sUrl)}`
              : hasNonStdPort
                ? `/api/anime/video-proxy?url=${encodeURIComponent(result.url)}&ref=${encodeURIComponent(sUrl)}`
                : result.url;
            out.push({ name: `ميتانيمي · ${sName} · ${qLabel}`,
              url: sUrl, quality: qLabel, qualityRank: qRank, site: "mitanime",
              directUrl, directType: result.type });
          }
        } catch {}
        return out;
      });

    const perServer = await Promise.all(serverTasks);
    for (const batch of perServer) sources.push(...batch);

    if (sources.length) mitanimeSrcCache.set(ck, { sources, ts: Date.now() });
    return sources;
  } catch { return []; }
}


// ════════════════════════════════════════════════════════════════════
//  TOONSTREAM.VIP scraper  (Japanese/multi-audio HLS)
//  Episode slug: {anime-slug}-1x{ep}
//  Player chain: episode page → outer server iframe → .Video iframe
//                → as-cdn21.top (HEAD cookie + POST getVideo → m3u8)
//                → OR rubystm.com (packed JS → m3u8)
// ════════════════════════════════════════════════════════════════════

const TOON_VIP = "https://toonstream.vip";
const AS_CDN_B = "https://as-cdn21.top";
const RUBY_B   = "https://rubystm.com";

const toonSrcCache    = new Map<string, { sources: UnifiedSource[]; ts: number }>();
const toonSeriesCache = new Map<string, { urls: string[]; ts: number }>();

async function extractAsCdn(playerUrl: string): Promise<string | null> {
  try {
    const r1 = await fetch(playerUrl, {
      method: "HEAD",
      headers: { "User-Agent": BROWSER_UA },
      signal: AbortSignal.timeout(7000),
    });
    const rawCookies = (r1.headers.getSetCookie?.() ?? [r1.headers.get("set-cookie") ?? ""])
      .filter(Boolean);
    const cook = rawCookies.map((c: string) => c.split(";")[0]).join("; ");
    const hash = playerUrl.split("/").pop() || "";
    if (!hash || hash.length < 5) return null;

    const r2 = await fetch(`${AS_CDN_B}/player/index.php?data=${hash}&do=getVideo`, {
      method: "POST",
      body: JSON.stringify({ hash, r: "" }),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
        Origin: AS_CDN_B,
        Referer: playerUrl,
        "User-Agent": BROWSER_UA,
        ...(cook ? { Cookie: cook } : {}),
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!r2.ok) return null;
    const j = await r2.json() as any;
    const url = j.securedLink || j.videoSource;
    return (url && typeof url === "string" && url.startsWith("http")) ? url : null;
  } catch { return null; }
}

async function extractRubyStm(playerUrl: string, referer: string): Promise<string | null> {
  const fc = playerUrl.replace(".html", "").split("/").pop() || "";
  if (!fc) return null;
  try {
    const r = await fetch(`${RUBY_B}/dl`, {
      method: "POST",
      body: `op=embed&file_code=${fc}&auto=1&referer=${encodeURIComponent(referer)}`,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: playerUrl,
        "User-Agent": BROWSER_UA,
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return null;
    const html = await r.text();
    const direct = parseVideoUrl(html);
    if (direct?.url && direct.url.includes(".m3u8")) return direct.url;
    return null;
  } catch { return null; }
}

/** Decode HTML entities in URLs captured from HTML attributes */
function decodeHtmlEntities(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&#038;/g, "&").replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

/**
 * Resolve ALL ToonStream series page URLs for a given title.
 * Returns multiple candidates (ordered best-first) so the caller
 * can try each until one yields working HLS sources.
 */
async function resolveToonSeriesUrls(title: string, english: string | null): Promise<string[]> {
  const ck = (title + "|" + (english || "")).toLowerCase();
  const hit = toonSeriesCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.urls;

  const slugCandidates: string[] = [];
  for (const q of [english, title].filter(Boolean) as string[]) {
    const s = toSlug(q as string);
    if (!s) continue;
    slugCandidates.push(s);
    if (s.startsWith("the-")) slugCandidates.push(s.slice(4));
    const stripped = s.replace(/[-–](?:season[-–]?\d+|\d+(?:nd|rd|th)[-–]season|s\d+)$/i, "");
    if (stripped !== s && stripped.length > 2) slugCandidates.push(stripped);
    const noColon = toSlug((q as string).replace(/[:：].*/g, "").trim());
    if (noColon && noColon !== s) slugCandidates.push(noColon);
  }

  const found: string[] = [];
  const seenUrls = new Set<string>();

  function addCandidate(url: string) {
    // Reject non-Japanese-audio series (Hindi, dubbed, multi-audio, fandub, etc.)
    if (/[\-/](?:hindi|dubbed|eng-dub|english-dub|arabic-dub|multi-audio|multi-sub|fandub)(?:[\-/.]|$)/i.test(url)) return;
    if (!seenUrls.has(url)) { seenUrls.add(url); found.push(url); }
  }

  // Direct slug check — collect ALL matching series pages
  for (const slug of [...new Set(slugCandidates)]) {
    try {
      const r = await fetch(`${TOON_VIP}/series/${slug}/`, {
        headers: { "User-Agent": BROWSER_UA, Referer: TOON_VIP + "/" },
        signal: AbortSignal.timeout(7000), redirect: "follow",
      });
      if (r.ok) {
        const html = await r.text();
        if (html.includes("/episode/") && !html.includes("Page not found")) {
          addCandidate(`${TOON_VIP}/series/${slug}/`);
          // Also check for cross-domain episode links (toonstream.co slugs) that
          // point to alternative series on toonstream.vip
          for (const m of html.matchAll(/href="https?:\/\/toonstream\.co\/episode\/([^/"]+)-\d+x\d+\/"/gi)) {
            // Extract series slug from episode URL: "haikyu-multi-audio-1x1" → "haikyu-multi-audio"
            const epSlug = m[1];
            const altSeriesSlug = epSlug.replace(/-\d+x\d+$/, "");
            const altUrl = `${TOON_VIP}/series/${altSeriesSlug}/`;
            if (!seenUrls.has(altUrl)) {
              // Verify the alt series exists on toonstream.vip
              try {
                const rAlt = await fetch(altUrl, {
                  headers: { "User-Agent": BROWSER_UA, Referer: TOON_VIP + "/" },
                  signal: AbortSignal.timeout(5000), redirect: "follow",
                });
                if (rAlt.ok) {
                  const hAlt = await rAlt.text();
                  if (hAlt.includes("/episode/") && !hAlt.includes("Page not found")) {
                    addCandidate(altUrl);
                  }
                }
              } catch {}
            }
          }
        }
      }
    } catch {}
  }

  // Search /?s= — collect all matching series pages by score
  for (const q of [english, title].filter(Boolean) as string[]) {
    try {
      const r = await fetch(`${TOON_VIP}/?s=${encodeURIComponent(q as string)}`, {
        headers: { "User-Agent": BROWSER_UA, Referer: TOON_VIP + "/" },
        signal: AbortSignal.timeout(10000), redirect: "follow",
      });
      if (!r.ok) continue;
      const html = await r.text();

      const candidates: Array<{ url: string; score: number }> = [];
      for (const m of html.matchAll(/href="(https?:\/\/toonstream\.vip\/series\/([^/"]+)\/)"/gi)) {
        const seriesUrl = m[1];
        const slug = m[2];
        const label = slug.replace(/-/g, " ");
        const score = Math.max(
          similarity(label, title),
          english ? similarity(label, english) : 0,
        );
        if (score > 0.22) candidates.push({ url: seriesUrl, score });
      }
      // Prefer Arabic-dubbed series; reject Hindi
      candidates.sort((a, b) => {
        const aAr = /arabic|عربي/i.test(a.url) ? 1 : 0;
        const bAr = /arabic|عربي/i.test(b.url) ? 1 : 0;
        if (aAr !== bAr) return bAr - aAr;
        return b.score - a.score;
      });
      for (const c of candidates.slice(0, 4)) addCandidate(c.url);
      if (found.length) break;
    } catch {}
  }

  toonSeriesCache.set(ck, { urls: found, ts: Date.now() });
  return found;
}

/** Extract the episode URL from a ToonStream episode page and pull HLS sources. */
async function extractToonEpisodeSources(epPageUrl: string): Promise<UnifiedSource[]> {
  const sources: UnifiedSource[] = [];
  try {
    const r = await fetch(epPageUrl, {
      headers: { "User-Agent": BROWSER_UA, Referer: TOON_VIP + "/" },
      signal: AbortSignal.timeout(12000), redirect: "follow",
    });
    if (!r.ok) return [];
    const html = await r.text();
    if (html.length < 500) return [];

    const outerSrcs: string[] = [];
    for (const m of html.matchAll(/data-src=["']([^"']+)["']/gi)) {
      const decoded = decodeHtmlEntities(m[1]);
      if (decoded.includes("toonstream.vip") && decoded.includes("trembed")) {
        if (!outerSrcs.includes(decoded)) outerSrcs.push(decoded);
      }
    }
    if (!outerSrcs.length) return [];

    for (const outerSrc of outerSrcs.slice(0, 3)) {
      try {
        const r2 = await fetch(outerSrc, {
          headers: { "User-Agent": BROWSER_UA, Referer: TOON_VIP + "/" },
          signal: AbortSignal.timeout(10000),
        });
        if (!r2.ok) continue;
        const html2 = await r2.text();

        const innerM = html2.match(
          /<iframe[^>]+src=["']([^"']*(?:as-cdn21\.top|rubystm\.com)[^"']*)["']/i
        );
        if (!innerM) continue;
        const playerUrl = innerM[1];

        if (playerUrl.includes("as-cdn21.top")) {
          const m3u8 = await extractAsCdn(playerUrl);
          if (m3u8) {
            const proxied = `/api/anime/hls-proxy?url=${encodeURIComponent(m3u8)}&ref=${encodeURIComponent(playerUrl)}`;
            sources.push({
              name: "تون ستريم · ياباني",
              url: playerUrl,
              quality: "HD",
              qualityRank: 10,
              site: "toonstream",
              directUrl: proxied,
              directType: "hls",
            });
            if (sources.length >= 2) break;
          }
        } else if (playerUrl.includes("rubystm.com")) {
          const m3u8 = await extractRubyStm(playerUrl, outerSrc);
          if (m3u8) {
            const proxied = `/api/anime/hls-proxy?url=${encodeURIComponent(m3u8)}&ref=${encodeURIComponent(playerUrl)}`;
            sources.push({
              name: "تون ستريم · ياباني",
              url: playerUrl,
              quality: "HD",
              qualityRank: 10,
              site: "toonstream",
              directUrl: proxied,
              directType: "hls",
            });
            if (sources.length >= 2) break;
          }
        }
      } catch {}
      if (sources.length >= 2) break;
    }
  } catch {}
  return sources;
}

async function getToonStreamSources(
  title: string, english: string | null, ep: number,
): Promise<UnifiedSource[]> {
  const ck = `toon:${(title + "|" + (english || "")).toLowerCase()}:${ep}`;
  const hit = toonSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;

  // ── Step 1: Try direct episode URL guess (fast path, works for many anime) ─
  const slugCandidates: string[] = [];
  for (const q of [english, title].filter(Boolean) as string[]) {
    const s = toSlug(q as string);
    if (!s) continue;
    slugCandidates.push(s);
    if (s.startsWith("the-")) slugCandidates.push(s.slice(4));
    const stripped = s.replace(/[-–](?:season[-–]?\d+|\d+(?:nd|rd|th)[-–]season|s\d+)$/i, "");
    if (stripped !== s && stripped.length > 2) slugCandidates.push(stripped);
    const noColon = toSlug((q as string).replace(/[:：].*/g, "").trim());
    if (noColon && noColon !== s) slugCandidates.push(noColon);
  }

  for (const baseSlug of [...new Set(slugCandidates)]) {
    const epSlug = `${baseSlug}-1x${ep}`;
    try {
      const r = await fetch(`${TOON_VIP}/episode/${epSlug}/`, {
        headers: { "User-Agent": BROWSER_UA, Referer: TOON_VIP + "/" },
        signal: AbortSignal.timeout(8000), redirect: "follow",
      });
      if (r.ok) {
        const html = await r.text();
        if (html.length > 500 && html.includes("trembed")) {
          const sources = await extractToonEpisodeSources(`${TOON_VIP}/episode/${epSlug}/`);
          if (sources.length) {
            toonSrcCache.set(ck, { sources, ts: Date.now() });
            return sources;
          }
        }
      }
    } catch {}
  }

  // ── Step 2: Find series page(s) via search, then pick episode by position ─
  const seriesPageUrls = await resolveToonSeriesUrls(title, english);
  if (!seriesPageUrls.length) return [];

  for (const seriesPageUrl of seriesPageUrls) {
    try {
      const r = await fetch(seriesPageUrl, {
        headers: { "User-Agent": BROWSER_UA, Referer: TOON_VIP + "/" },
        signal: AbortSignal.timeout(10000), redirect: "follow",
      });
      if (!r.ok) continue;
      const html = await r.text();

      // Collect ordered, deduplicated episode links (toonstream.vip only)
      const epLinks: string[] = [];
      for (const m of html.matchAll(/href="(https?:\/\/toonstream\.vip\/episode\/[^"]+)"/gi)) {
        if (!epLinks.includes(m[1])) epLinks.push(m[1]);
      }
      if (!epLinks.length || ep > epLinks.length) continue;

      const epPageUrl = epLinks[ep - 1];
      const sources = await extractToonEpisodeSources(epPageUrl);
      if (sources.length) {
        toonSrcCache.set(ck, { sources, ts: Date.now() });
        return sources;
      }
    } catch {}
  }
  return [];
}


// ════════════════════════════════════════════════════════════════════
//  OKANIME.XYZ scraper  (Arabic anime — عربي مترجم)
//  Search: GET /api/search?q= → JSON [{name, slug, ...}]
//  Episode: GET /episode/{slug}-episode-{N}
//  Servers: Alpine.js @click="setServer('URL')" pattern
// ════════════════════════════════════════════════════════════════════

const OK_DOMAINS = [
  "https://ww3.okanime.xyz",  // ✅ confirmed working 2026-06
  "https://okanime.xyz",
  "https://ww1.okanime.xyz",
  "https://ww2.okanime.xyz",
  "https://ww4.okanime.xyz",
];
let OK_BASE = OK_DOMAINS[0];
const OK_HDRS: Record<string, string> = { ...BASE_HDRS, Referer: `${OK_BASE}/` };

const okSlugCache = new Map<string, { slug: string | null; ts: number }>();
const okSrcCache  = new Map<string, { sources: UnifiedSource[]; ts: number }>();

async function searchOkAnime(title: string, english: string | null, isMovie = false, ctx?: MatchCtx): Promise<string | null> {
  const ck = (title + "|" + (english || "")).toLowerCase();
  const hit = okSlugCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.slug;

  // Build slug variants from titles (fallback if API search fails)
  const slugVariants: string[] = [];
  for (const q of [english, title].filter(Boolean) as string[]) {
    const s = toSlug(q as string);
    if (!s) continue;
    slugVariants.push(s);
    const stripped = s.replace(/[-–](?:season[-–]?\d+|\d+(?:nd|rd|th)[-–]season|s\d+)$/i, "");
    if (stripped !== s && stripped.length > 2) slugVariants.push(stripped);
    const noColon = toSlug((q as string).replace(/[:：].*/g, "").trim());
    if (noColon && noColon !== s) slugVariants.push(noColon);
  }

  // Resolve the active OkAnime domain by testing /api/search (fast JSON endpoint)
  async function resolveOkBase(): Promise<string> {
    for (const domain of OK_DOMAINS) {
      try {
        const r = await fetch(`${domain}/api/search?q=naruto`, {
          headers: { ...BASE_HDRS, Referer: `${domain}/` },
          signal: AbortSignal.timeout(5000), redirect: "follow",
        });
        if (r.ok) { OK_BASE = domain; return domain; }
      } catch {}
    }
    return OK_BASE;
  }

  // Method 1 (PRIMARY): /api/search?q= JSON endpoint — direct fetch, no CF needed
  // Returns [{name, name_arabic, slug, poster, type}] — fast and reliable
  const activeBase = await resolveOkBase();
  const okMin = ctx ? 0.52 : (isMovie ? 0.68 : 0.60);
  for (const q of [english, title].filter(Boolean) as string[]) {
    try {
      const r = await fetch(
        `${activeBase}/api/search?q=${encodeURIComponent(q as string)}`,
        { headers: { ...BASE_HDRS, Referer: `${activeBase}/` }, signal: AbortSignal.timeout(8000), redirect: "follow" },
      );
      if (!r.ok) continue;
      const data = await r.json() as Array<{ name?: string; name_arabic?: string; slug?: string; type?: string }>;
      if (!Array.isArray(data) || !data.length) continue;

      let best: string | null = null, bestScore = 0;
      for (const item of data) {
        if (!item.slug) continue;
        // Filter by type if we know it (مسلسل=TV, فيلم=movie) to avoid wrong matches
        if (isMovie && item.type && !["فيلم", "movie", "فيلم قصير"].some(t => (item.type || "").includes(t))) continue;
        const nameLabel = (item.name || "").toLowerCase();
        const nameAr    = (item.name_arabic || "").toLowerCase();
        const slugLabel = item.slug.replace(/-/g, " ");
        const score = ctx
          ? Math.max(
              multiScore(nameLabel || slugLabel, { ...ctx, scraper: "okanime" }).score,
              nameAr ? multiScore(nameAr, { ...ctx, scraper: "okanime" }).score : 0,
            )
          : isMovie
            ? Math.max(
                strictMovieSimilarity(nameLabel, title),
                english ? strictMovieSimilarity(nameLabel, english) : 0,
                strictMovieSimilarity(slugLabel, title),
                english ? strictMovieSimilarity(slugLabel, english) : 0,
              )
            : Math.max(
                similarity(nameLabel, title),
                english ? similarity(nameLabel, english) : 0,
                similarity(slugLabel, title),
                english ? similarity(slugLabel, english) : 0,
              );
        if (score > bestScore && score > okMin) { bestScore = score; best = item.slug; }
      }
      if (best) { okSlugCache.set(ck, { slug: best, ts: Date.now() }); return best; }
    } catch {}
  }

  // Method 2 (FALLBACK): Direct slug guess via /anime/{slug} page
  // okanime does NOT block datacenter IPs — direct fetch works (HTTP 200 confirmed)
  const okDirectMin = ctx ? 0.52 : (isMovie ? 0.68 : 0.60);
  for (const slug of [...new Set(slugVariants)]) {
    for (const domain of OK_DOMAINS) {
      try {
        const r = await fetch(`${domain}/anime/${slug}`, {
          headers: { ...BASE_HDRS, Referer: `${domain}/` }, signal: AbortSignal.timeout(8000), redirect: "follow",
        });
        if (!r.ok) continue;
        const html = await r.text();
        if (!html.includes("/episode/")) continue;
        const pageTitleM = html.match(/<title[^>]*>([^<]{2,120})<\/title>/i)
          || html.match(/<h1[^>]*>([^<]{2,120})<\/h1>/i);
        const pageTitle = (pageTitleM?.[1] || "").replace(/\s*[-–|].*$/, "").replace(/\s*–\s*okanime.*/i, "").trim();
        const slugLabel = slug.replace(/-/g, " ");
        const verScore = ctx
          ? multiScore(pageTitle || slugLabel, { ...ctx, scraper: "okanime" }).score
          : Math.max(
            pageTitle ? similarity(pageTitle, title) : 0,
            pageTitle && english ? similarity(pageTitle, english) : 0,
            similarity(slugLabel, title),
            english ? similarity(slugLabel, english) : 0,
          );
        if (verScore >= okDirectMin) {
          OK_BASE = domain;
          okSlugCache.set(ck, { slug, ts: Date.now() });
          return slug;
        }
      } catch {}
    }
  }

  okSlugCache.set(ck, { slug: null, ts: Date.now() });
  return null;
}

// Dead/unreliable embed hosts on okanime — skip to avoid wasted iframe loads
const OK_SKIP_SERVERS = new Set(["solidfiles", "4shared", "uptostream"]);

// Quality label → qualityRank mapping (from okanime <span> labels)
const OK_QUALITY_RANK: Record<string, number> = { FHD: 14, HD: 11, SD: 7 };
const OK_QUALITY_MAP:  Record<string, string>  = { FHD: "FHD 1080p", HD: "HD 720p", SD: "SD 480p" };

async function getOkAnimeSources(
  title: string, english: string | null, ep: number, isMovie = false,
  ctx?: MatchCtx,
): Promise<UnifiedSource[]> {
  const ck = `ok:${(title + "|" + (english || "")).toLowerCase()}:${ep}`;
  const hit = okSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;

  try {
    const slug = await searchOkAnime(title, english, isMovie, ctx);
    if (!slug) return [];

    // okanime does NOT block datacenter IPs — direct fetch works (HTTP 200 confirmed 2026-07)
    // No need for cfProxy. Try non-padded then padded episode number.
    let html = "";
    for (const epCandidate of [
      `${OK_BASE}/episode/${slug}-episode-${ep}`,
      `${OK_BASE}/episode/${slug}-episode-${String(ep).padStart(2, "0")}`,
    ]) {
      try {
        const r = await fetch(epCandidate, {
          headers: { ...BASE_HDRS, Referer: `${OK_BASE}/` }, signal: AbortSignal.timeout(12000), redirect: "follow",
        });
        if (r.ok) { html = await r.text(); break; }
      } catch {}
    }
    if (html.length < 500) return [];

    // Parse structured source entries from Alpine.js HTML and resolve directly.
    // NOTE: data-server and @click are on SEPARATE LINES in the HTML, so we
    // split by <a tag and extract each attribute independently from each block.
    type OkRawEntry = { serverKey: string; rawUrl: string; qlabel: string; slabel: string };
    const rawEntries: OkRawEntry[] = [];
    const linkBlocks = html.split(/<a\s/i).slice(1);
    for (const block of linkBlocks) {
      const serverKeyM = block.match(/data-server="([^"]+)"/);
      const urlM       = block.match(/@click="setServer\('([^']+)'\)"/);
      const qlM        = block.match(/<span>(FHD|HD|SD)<\/span>/i);
      const lblM       = block.match(/<span>(?:FHD|HD|SD)<\/span>([^<]+)/i);
      if (!serverKeyM || !urlM) continue;
      const serverKey = serverKeyM[1].trim();
      const rawUrl    = decodeHtmlEntities(urlM[1].trim());
      const qlabel    = qlM ? qlM[1].trim().toUpperCase() : "HD";
      const slabel    = lblM ? lblM[1].trim() : serverKey;
      if (!rawUrl.startsWith("http") || seen.has(rawUrl)) continue;
      if (OK_SKIP_SERVERS.has(serverKey)) continue;
      seen.add(rawUrl);
      rawEntries.push({ serverKey, rawUrl, qlabel, slabel });
    }

    // Resolve in parallel — direct API calls, not embed loading
    const resolvedBatches = await Promise.all(rawEntries.map(async ({ serverKey, rawUrl, qlabel, slabel }) => {
      const quality     = OK_QUALITY_MAP[qlabel]  ?? "HD 720p";
      const qualityRank = OK_QUALITY_RANK[qlabel] ?? 11;
      const displayName = `أوك أنمي · ${slabel} ${qlabel}`;

      // share4max / megamax → Inertia API (ok.ru mirror → direct HLS, no iframe needed)
      if (rawUrl.includes("share4max.com/iframe/") || rawUrl.includes("megamax.me/iframe/")) {
        const hashMatch = rawUrl.match(/\/iframe\/([^/?#]+)/);
        // Always return isEmbed fallback — race parseShareMaxStreams with 6s timeout
        // (ok.ru geo-blocked = 12s+; this prevents 38s wait before fallback)
        const isEmbedResult: UnifiedSource = { name: displayName, url: rawUrl, quality, qualityRank,
                                               site: "okanime", isEmbed: true };
        if (hashMatch) {
          try {
            let hn = "share4max.com";
            try { hn = new URL(rawUrl).hostname; } catch {}
            const race = Promise.race([
              parseShareMaxStreams(hn, hashMatch[1], rawUrl),
              new Promise<null>(res => setTimeout(() => res(null), 6000)),
            ]);
            const direct = await race;
            if (direct?.url) {
              const directUrl = direct.type === "hls"
                ? `/api/anime/hls-proxy?url=${encodeURIComponent(direct.url)}&ref=${encodeURIComponent(rawUrl)}`
                : direct.url;
              return [{ name: displayName, url: rawUrl, quality, qualityRank, site: "okanime",
                        directUrl, directType: direct.type } as UnifiedSource];
            }
          } catch {}
        }
        return [isEmbedResult];
      }

      // ok.ru / okru → direct HLS extractor
      if (serverKey === "okru" || rawUrl.includes("ok.ru/videoembed/") || rawUrl.includes("odnoklassniki.ru/videoembed/")) {
        const okm = rawUrl.match(/\/videoembed\/(\d+)/);
        if (okm) {
          try {
            // Race with 5s — ok.ru is geo-blocked from VPS (12s default timeout wastes time)
            const vids = await Promise.race([
              extractOkRuVideo(okm[1]),
              new Promise<[]>(res => setTimeout(() => res([]), 5000)),
            ]);
            const hlsSrc = vids.find((v: any) => v.type === "hls" && v.url);
            if (hlsSrc) {
              const directUrl = `/api/anime/hls-proxy?url=${encodeURIComponent(hlsSrc.url)}&ref=${encodeURIComponent(rawUrl)}`;
              return [{ name: displayName, url: rawUrl, quality, qualityRank, site: "okanime",
                        directUrl, directType: "hls" } as UnifiedSource];
            }
          } catch {}
        }
        return [];
      }

      // mega.nz embed → return as embed (fragment key handled by browser)
      if (rawUrl.includes("mega.nz/embed")) {
        return [{ name: displayName, url: rawUrl, quality, qualityRank, site: "okanime",
                  isEmbed: true } as UnifiedSource];
      }

      // Other embeds (uqload, mp4upload, doodstream…) → skip (CDN blocks VPS IPs)
      return [] as UnifiedSource[];
    }));
    for (const batch of resolvedBatches) sources.push(...batch);

        // Fallback: simple setServer() scan (no structured data — handles edge-case HTML variants)
    // Fallback: setServer() scan — only accept share4max/ok.ru/mega (resolvable without embed loading)
    if (!sources.length) {
      for (const m of html.matchAll(/@click="setServer\('([^']+)'\)"/gs)) {
        const url = decodeHtmlEntities(m[1].trim());
        if (!url.startsWith("http") || seen.has(url)) continue;
        seen.add(url);
        if (url.includes("share4max.com/iframe/") || url.includes("megamax.me/iframe/")) {
          const hm = url.match(/\/iframe\/([^/?#]+)/);
          if (hm) {
            try {
              let hn = "share4max.com"; try { hn = new URL(url).hostname; } catch {}
              const direct = await parseShareMaxStreams(hn, hm[1], url);
              if (direct?.url) {
                const directUrl = direct.type === "hls"
                  ? `/api/anime/hls-proxy?url=${encodeURIComponent(direct.url)}&ref=${encodeURIComponent(url)}`
                  : direct.url;
                sources.push({ name: `أوك أنمي · سيرفر ${sources.length + 1}`, url, quality: "HD 720p", qualityRank: 11,
                               site: "okanime", directUrl, directType: direct.type });
              }
            } catch {}
          }
        } else if (url.includes("ok.ru/videoembed/") || url.includes("odnoklassniki.ru/videoembed/")) {
          const okm = url.match(/\/videoembed\/(\d+)/);
          if (okm) {
            try {
              const vids = await Promise.race([
                extractOkRuVideo(okm[1]),
                new Promise<[]>(res => setTimeout(() => res([]), 5000)),
              ]);
              const hlsSrc = vids.find((v: any) => v.type === "hls" && v.url);
              if (hlsSrc) {
                sources.push({ name: `أوك أنمي · سيرفر ${sources.length + 1}`, url, quality: "HD 720p", qualityRank: 11,
                               site: "okanime", directUrl: `/api/anime/hls-proxy?url=${encodeURIComponent(hlsSrc.url)}&ref=${encodeURIComponent(url)}`, directType: "hls" });
              }
            } catch {}
          }
        } else if (url.includes("mega.nz/embed")) {
          sources.push({ name: `أوك أنمي · ميغا ${sources.length + 1}`, url, quality: "HD 720p", qualityRank: 11,
                        site: "okanime", isEmbed: true });
        }
        // Skip other embeds (uqload, mp4upload, etc.) — VPS IP blocked by their CDNs
      }
    }

    if (!sources.length) return [];
    okSrcCache.set(ck, { sources, ts: Date.now() });
    return sources;
  } catch { return []; }
}


// animetime (AT / anime-time.live): أُزيل كلياً بطلب المستخدم 2026-07-09

// ════════════════════════════════════════════════════════════════════
//  RISTOANIME.CO scraper  (Arabic anime — WordPress TopAnime theme)
//  Search: POST /wp-content/themes/TopAnime/Ajaxt/Searching.php
//  Series page → extract post_id + season IDs
//  Episodes AJAX: POST /wp-content/themes/TopAnime/Ajaxt/Single/Episodes.php
//  Episode page: ul#watch li[data-watch="IFRAME_URL"]
// ════════════════════════════════════════════════════════════════════

const RISTO_BASE = "https://ristoanime.me";
const RISTO_AJAX = `${RISTO_BASE}/wp-content/themes/TopAnime/Ajaxt`;
const RISTO_HDRS: Record<string, string> = { ...BASE_HDRS, Referer: "https://ristoanime.me/" };
const RISTOANIME_DISABLED = true; // ristoanime.me — DNS failure (site dead) 2026-07-08

const ristoSeriesCache = new Map<string, { url: string | null; ts: number }>();
const ristoSrcCache    = new Map<string, { sources: UnifiedSource[]; ts: number }>();

async function searchRistoAnime(title: string, english: string | null): Promise<string | null> {
  const ck = (title + "|" + (english || "")).toLowerCase();
  const hit = ristoSeriesCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.url;

  for (const q of [english, title].filter(Boolean) as string[]) {
    try {
      // ristoanime.me AJAX works directly from Replit IPs (confirmed 2026-06)
      // Try direct fetch first (faster), fall back to cfProxyPost if blocked
      let html: string | null = null;
      try {
        const direct = await fetch(`${RISTO_AJAX}/Searching.php`, {
          method: "POST",
          headers: {
            ...RISTO_HDRS,
            "Content-Type": "application/x-www-form-urlencoded",
            "X-Requested-With": "XMLHttpRequest",
          },
          body: `search=${encodeURIComponent(q as string)}`,
          signal: AbortSignal.timeout(7000),
        });
        if (direct.ok) html = await direct.text();
      } catch { /* fall through */ }
      if (!html || isCloudflareBlock(html) || html.length < 50) {
        html = await cfProxyPost(
          `${RISTO_AJAX}/Searching.php`,
          `search=${encodeURIComponent(q as string)}`,
          "application/x-www-form-urlencoded",
          `${RISTO_BASE}/`,
          8000,
        );
      }
      if (!html || isCloudflareBlock(html) || html.length < 50) continue;

      const seriesUrls: Array<{ url: string; score: number }> = [];
      for (const m of html.matchAll(/href="(https?:\/\/ristoanime\.me\/series\/[^"]+)"/g)) {
        const u = m[1];
        const slug = decodeURIComponent(u.replace(RISTO_BASE + "/series/", "").replace(/\/$/, "")).toLowerCase();
        // Use both regular + ASCII-only similarity to handle mixed Arabic-English slugs
        // e.g. "انمي-ون-بيس-one-piece-hg" → asciiSimilarity extracts "one piece hg" first
        const score = Math.max(
          similarity(slug, title),
          english ? similarity(slug, english) : 0,
          asciiSimilarity(slug, title),
          english ? asciiSimilarity(slug, english) : 0,
        );
        seriesUrls.push({ url: u, score });
      }

      const best = seriesUrls.sort((a, b) => b.score - a.score)[0];
      if (best && best.score > 0.2) {
        ristoSeriesCache.set(ck, { url: best.url, ts: Date.now() });
        return best.url;
      }
    } catch {}
  }

  ristoSeriesCache.set(ck, { url: null, ts: Date.now() });
  return null;
}

async function getRistoAnimeSources(
  title: string, english: string | null, ep: number,
): Promise<UnifiedSource[]> {
  if (RISTOANIME_DISABLED) return [];
  const ck = `risto:${(title + "|" + (english || "")).toLowerCase()}:${ep}`;
  const hit = ristoSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;

  try {
    const seriesUrl = await searchRistoAnime(title, english);
    if (!seriesUrl) return [];

    // ristoanime.me is accessible directly from Replit (confirmed 2026-06)
    // Try direct fetch first; fall back to Orkestr/cfProxy if blocked
    let seriesHtml: string | null = null;
    try {
      const dr = await fetch(seriesUrl, { headers: RISTO_HDRS, signal: AbortSignal.timeout(10000), redirect: "follow" });
      if (dr.ok) seriesHtml = await dr.text();
    } catch { /* fall through */ }
    if (!seriesHtml || isCloudflareBlock(seriesHtml)) {
      seriesHtml = (await orkestGet(seriesUrl, `${RISTO_BASE}/`, 12000))
        ?? await cfProxyGet(seriesUrl, `${RISTO_BASE}/`, 10000);
    }
    if (!seriesHtml || isCloudflareBlock(seriesHtml)) return [];

    const postIdM = seriesHtml.match(/post_id:\s*['"](\d+)['"]/);   // single OR double quotes
    if (!postIdM) return [];
    const postId = postIdM[1];

    // Collect season IDs from the series page (WordPress category/term IDs, not sequential)
    const seasonIds = [...seriesHtml.matchAll(/data-season="([^"]+)"/g)].map(m => m[1]);
    const seasons = seasonIds.length ? [...new Set(seasonIds)] : ["1"];

    let epUrl: string | null = null;

    for (const season of seasons.slice(0, 4)) {
      const postBody = `season=${encodeURIComponent(season)}&post_id=${postId}`;
      // Try cfProxy first (bypasses IP block on AJAX endpoint), fallback to plain fetch
      let epsHtml = await cfProxyPost(`${RISTO_AJAX}/Single/Episodes.php`, postBody, "application/x-www-form-urlencoded", seriesUrl);
      if (!epsHtml) {
        try {
          const eR = await fetch(`${RISTO_AJAX}/Single/Episodes.php`, {
            method: "POST",
            body: postBody,
            headers: {
              ...RISTO_HDRS,
              "Content-Type": "application/x-www-form-urlencoded",
              "X-Requested-With": "XMLHttpRequest",
              Referer: seriesUrl,
            },
            signal: AbortSignal.timeout(8000),
          });
          if (eR.ok) epsHtml = await eR.text();
        } catch {}
      }
      if (!epsHtml || isCloudflareBlock(epsHtml) || epsHtml.length < 50) continue;

      // Episode links are at root domain (e.g. https://ristoanime.me/انمي-dandadan-الحلقة-1-...)
      const epLinks: string[] = [];
      for (const m of epsHtml.matchAll(/href="(https?:\/\/ristoanime\.me\/[^"]+)"/g)) {
        const u = m[1];
        // Skip WP system paths, series pages, feed/tag/category
        if (/\/(series|category|tag|wp-admin|wp-content|wp-json|feed|page)\//i.test(u)) continue;
        if (u === RISTO_BASE + "/" || u.endsWith("/series/")) continue;
        if (!epLinks.includes(u)) epLinks.push(u);
      }
      if (!epLinks.length) continue;

      // Match episode by Arabic URL pattern: الحلقة-{N}- or الحلقة-{N}/
      const byArabic = epLinks.find(u => {
        const dec = decodeURIComponent(u);
        return dec.includes(`الحلقة-${ep}-`) || dec.includes(`الحلقة-${ep}/`);
      });
      if (byArabic) { epUrl = byArabic; break; }

      // Fallback: slug ends with -N/ or -0N/
      const bySlug = epLinks.find(u => {
        const slug = decodeURIComponent(u).toLowerCase();
        return slug.endsWith(`-${ep}/`) || slug.endsWith(`-${String(ep).padStart(2, "0")}/`);
      });
      if (bySlug) { epUrl = bySlug; break; }

      // No position-based fallback: wrong episodes are worse than no source
    }

    if (!epUrl) return [];

    // Fetch episode page with ?watch=1 → server list is only in this variant
    const watchEpUrl = epUrl + (epUrl.includes("?") ? "&" : "?") + "watch=1";
    let epHtml: string | null = null;
    try {
      const edr = await fetch(watchEpUrl, { headers: RISTO_HDRS, signal: AbortSignal.timeout(10000), redirect: "follow" });
      if (edr.ok) epHtml = await edr.text();
    } catch { /* fall through */ }
    if (!epHtml || isCloudflareBlock(epHtml)) {
      epHtml = (await orkestGet(watchEpUrl, seriesUrl, 12000))
        ?? await cfProxyGet(watchEpUrl, seriesUrl, 10000);
    }
    if (!epHtml || isCloudflareBlock(epHtml)) return [];

    const watchUrls: string[] = [];
    for (const m of epHtml.matchAll(/data-watch=["']([^"']+)["']/g)) {
      const url = decodeHtmlEntities(m[1].trim());
      if (url.startsWith("http") && !watchUrls.includes(url)) watchUrls.push(url);
    }
    if (!watchUrls.length) return [];

    const sources: UnifiedSource[] = watchUrls.map((url, i) => ({
      name: `ريستو أنمي · سيرفر ${i + 1}`,
      url,
      quality: "HD",
      qualityRank: 11,
      site: "ristoanime",
    }));

    ristoSrcCache.set(ck, { sources, ts: Date.now() });
    return sources;
  } catch { return []; }
}


// ════════════════════════════════════════════════════════════════════
//  W1.ANIME4UP.REST scraper  (Arabic anime — Anime4up WordPress theme)
//  Search:  GET /?s={query} → /anime/{slug}/ links
//  Series:  GET /anime/{slug}/ → 48 visible episode links + old-format slug prefix
//  Episode: GET /episode/{slug}-الحلقة-{N}/ → src= iframe video embeds
//  Old-format URL (works for ALL episodes): /episode/{romaji-slug}-الحلقة-{N}/
// ════════════════════════════════════════════════════════════════════

const A4UP_BASE = "https://anime4up.pro";
const A4UP_HDRS: Record<string, string> = { ...BASE_HDRS, Referer: "https://anime4up.pro/" };

const a4upSeriesCache = new Map<string, { url: string | null; ts: number }>();
const a4upSrcCache    = new Map<string, { sources: UnifiedSource[]; ts: number }>();

/**
 * Fetch an anime4up.cam page, handling the JS bot-protection redirect.
 * The site sometimes returns: <script>window.location.replace('URL?ch=1&js=JWT')</script>
 * We extract the redirect URL and follow it to get the real page.
 */
async function a4upFetchHtml(url: string): Promise<{ ok: boolean; html: string }> {
  const isJwtRedir = (h: string) => /window\.location\.replace\(/.test(h);

  // ── المسار 1: Orkestr EU relay (يتجاوز CF) ──────────────────────────────
  try {
    let html = await orkestGet(url, `${A4UP2_BASE}/`, 15000) ?? "";
    if (html && !isCloudflareBlock(html)) {
      // تحقق من JWT redirect وتابعه عبر Orkestr
      const redir = html.match(/window\.location\.replace\(['"]([^'"]+)['"]\)/)?.[1];
      if (redir && isJwtRedir(html)) {
        const html2 = await orkestGet(redir, `${A4UP2_BASE}/`, 12000) ?? "";
        if (html2 && !isCloudflareBlock(html2) && !isJwtRedir(html2) && html2.length > 300)
          return { ok: true, html: html2 };
      } else if (html.length > 300 && !isJwtRedir(html)) {
        return { ok: true, html };
      }
    }
  } catch { /* fall through */ }

  // ── المسار 2: direct fetch مع متابعة JWT redirect مباشرة ─────────────────
  try {
    const r = await fetch(url, {
      headers: A4UP_HDRS, signal: AbortSignal.timeout(12000), redirect: "follow",
    });
    if (!r.ok) return { ok: false, html: "" };
    let html = await r.text();
    const jsRedir = html.match(/window\.location\.replace\(['"]([^'"]+)['"]\)/)?.[1];
    if (jsRedir) {
      const r2 = await fetch(jsRedir, {
        headers: A4UP_HDRS, signal: AbortSignal.timeout(12000), redirect: "follow",
      });
      if (!r2.ok) return { ok: false, html: "" };
      html = await r2.text();
    }
    if (html.length > 300 && !isCloudflareBlock(html)) return { ok: true, html };
  } catch { /* fall through */ }

  // ── المسار 3: Hopx proxy (IP مختلف) — يتجاوز IP block لكن لا يحل JS challenge ──────
  try {
    const hopxHtml = await hopxProxyGet(url, `${A4UP2_BASE}/`, 18000).catch(() => null);
    if (hopxHtml && hopxHtml.length > 300 && !isCloudflareBlock(hopxHtml) && !isJwtRedir(hopxHtml))
      return { ok: true, html: hopxHtml };
    if (hopxHtml && isJwtRedir(hopxHtml)) {
      const hopxRedir = hopxHtml.match(/window\.location\.replace\(['"]([^'"]+)['"]\)/)?.[1];
      if (hopxRedir) {
        const hopxHtml2 = await hopxProxyGet(hopxRedir, `${A4UP2_BASE}/`, 15000).catch(() => null);
        if (hopxHtml2 && hopxHtml2.length > 300 && !isCloudflareBlock(hopxHtml2) && !isJwtRedir(hopxHtml2))
          return { ok: true, html: hopxHtml2 };
      }
    }
  } catch { /* fall through */ }

  return { ok: false, html: "" };
}

async function searchAnime4up(title: string, english: string | null): Promise<string | null> {
  const ck = (title + "|" + (english || "")).toLowerCase();
  const hit = a4upSeriesCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.url;

  for (const q of [english, title].filter(Boolean) as string[]) {
    const { ok, html } = await a4upFetchHtml(`${A4UP_BASE}/?s=${encodeURIComponent(q)}`);
    if (!ok || isCloudflareBlock(html)) continue;

    const candidates: Array<{ url: string; score: number }> = [];
    for (const m of html.matchAll(/href="(https?:\/\/anime4up\.cam\/anime\/[^"]+)"/g)) {
      const u = m[1];
      if (u.includes("/page/") || u.includes("/feed/")) continue;
      const slug = decodeURIComponent(u.replace(A4UP_BASE + "/anime/", "").replace(/\/$/, "")).toLowerCase();
      const score = Math.max(
        asciiSimilarity(slug, title),
        english ? asciiSimilarity(slug, english) : 0,
        similarity(slug, title),
        english ? similarity(slug, english) : 0,
      );
      if (score > 0.25) candidates.push({ url: u, score });
    }
    if (candidates.length) {
      candidates.sort((a, b) => b.score - a.score);
      const best = candidates[0].url;
      a4upSeriesCache.set(ck, { url: best, ts: Date.now() });
      return best;
    }
  }

  a4upSeriesCache.set(ck, { url: null, ts: Date.now() });
  return null;
}

async function getAnime4upSources(
  title: string, english: string | null, ep: number,
): Promise<UnifiedSource[]> {
  const ck = `a4up:${(title + "|" + (english || "")).toLowerCase()}:${ep}`;
  const hit = a4upSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;

  const epStr = String(ep);
  const epPad = ep < 10 ? `0${ep}` : epStr;
  let cfBlocked = false;

  /* ── try one episode URL → return sources or null ── */
  async function tryEpUrl(url: string): Promise<UnifiedSource[] | null> {
    if (cfBlocked) return null;
    const { ok, html } = await a4upFetchHtml(url);
    if (!ok) return null;
    if (isCloudflareBlock(html)) { cfBlocked = true; return null; }
    /* Real episode pages have the Arabic word for "episode" or data-src attributes */
    if (!html.includes("الحلقة") && !html.includes("data-src") && !html.includes("player")) return null;
    const seen = new Set<string>();
    const iframeUrls: string[] = [];
    for (const m of html.matchAll(/(?:src|data-src)=["']([^"']{10,})["']/gi)) {
      const raw = m[1].trim();
      if (!raw.startsWith("https://")) continue;
      // Skip anime4up links that appear in wrong context (check by both old+new domains)
      const a4upHosts = ["anime4up.cam","w1.anime4up.rest","anime4up.pro","ww5.anime4up.pro"];
      if (a4upHosts.some(h => raw.includes(h))) continue;
      if (/google-analytics|googleapis|gstatic|facebook|twitter|cloudflare|jquery|bootstrap/i.test(raw)) continue;
      if (!seen.has(raw)) { seen.add(raw); iframeUrls.push(raw); }
    }
    if (!iframeUrls.length) return null;
    return iframeUrls.map((u, i) => ({
      name: `أنمي فور أب · سيرفر ${i + 1}`,
      url: u, quality: "HD", qualityRank: 10, site: "anime4up",
    }));
  }

  /* ── helper: try ep number variants on a known series slug ── */
  async function trySlug(slug: string): Promise<UnifiedSource[] | null> {
    for (const n of [epStr, ...(ep < 10 ? [epPad] : [])]) {
      const u = `${A4UP_BASE}/episode/${encodeURIComponent(slug + "-الحلقة-" + n)}/`;
      const s = await tryEpUrl(u);
      if (cfBlocked) return null;
      if (s && s.length > 0) return s;
    }
    return null;
  }

  // ── Step 1: Search + series page → extract real episode slug ──
  const seriesUrl = await searchAnime4up(title, english);
  if (seriesUrl && !cfBlocked) {
    try {
      const { ok: srOk, html: srHtml } = await a4upFetchHtml(seriesUrl);
      if (srOk) {
        if (isCloudflareBlock(srHtml)) {
          cfBlocked = true;
        } else {
          /* Collect all episode links from the series page */
          const epLinks: string[] = [];
          for (const m of srHtml.matchAll(/href="(https?:\/\/anime4up\.cam\/episode\/[^"]+)"/g)) {
            if (!epLinks.includes(m[1])) epLinks.push(m[1]);
          }
          /* First: look for exact episode in visible links */
          for (const link of epLinks) {
            const rawSlug = decodeURIComponent(link.replace(A4UP_BASE + "/episode/", "").replace(/\/$/, ""));
            if (rawSlug.endsWith(`-الحلقة-${epStr}`) || rawSlug.endsWith(`-الحلقة-${epPad}`)) {
              const sources = await tryEpUrl(link);
              if (cfBlocked) break;
              if (sources && sources.length > 0) {
                a4upSrcCache.set(ck, { sources, ts: Date.now() });
                return sources;
              }
            }
          }
          /* Second: extract series slug prefix from any visible link → construct episode URL */
          if (!cfBlocked && epLinks.length > 0) {
            for (const link of epLinks) {
              const rawSlug = decodeURIComponent(link.replace(A4UP_BASE + "/episode/", "").replace(/\/$/, ""));
              const m = rawSlug.match(/^(.+?)-الحلقة-\d+/);
              if (!m) continue;
              const seriesSlug = m[1];
              const sources = await trySlug(seriesSlug);
              if (cfBlocked) break;
              if (sources && sources.length > 0) {
                a4upSrcCache.set(ck, { sources, ts: Date.now() });
                return sources;
              }
              break; // only use slug from the first valid link
            }
          }
        }
      }
    } catch {}
  }

  if (cfBlocked) {
    a4upSrcCache.set(ck, { sources: [], ts: Date.now() });
    return [];
  }

  // ── Step 2: Fallback — derive slug from title directly ──
  const slugCandidates: string[] = [];
  for (const q of [english, title].filter(Boolean) as string[]) {
    const s = toSlug(q as string);
    if (!s || slugCandidates.includes(s)) continue;
    slugCandidates.push(s);
    const stripped = s.replace(/[-–](?:season[-–]?\d+|\d+(?:nd|rd|th)[-–]season|s\d+)$/i, "");
    if (stripped !== s && stripped.length > 2 && !slugCandidates.includes(stripped)) slugCandidates.push(stripped);
    if (s.startsWith("the-") && !slugCandidates.includes(s.slice(4))) slugCandidates.push(s.slice(4));
    const colonJoined = toSlug((q as string).replace(/[：:]/g, ""));
    if (colonJoined && colonJoined !== s && !slugCandidates.includes(colonJoined)) slugCandidates.push(colonJoined);
  }
  for (const slug of slugCandidates) {
    const sources = await trySlug(slug);
    if (cfBlocked) break;
    if (sources && sources.length > 0) {
      a4upSrcCache.set(ck, { sources, ts: Date.now() });
      return sources;
    }
  }

  a4upSrcCache.set(ck, { sources: [], ts: Date.now() });
  return [];
}


// ════════════════════════════════════════════════════════════════════
//  Anime4up (anime4up.pro) — Arabic dubbed/subbed scraper
//  Confirmed working via CF proxy (200). 13 servers per episode.
//  Episode structure: <li data-watch="URL"><a>Name</a></li>
//  Series page: shows latest 48 eps. Search: /?search_param=animes&s=
// ════════════════════════════════════════════════════════════════════

const A4UP2_BASE = "https://w1.anime4up.rest";
const a4up2SeriesCache = new Map<string, { url: string | null; ts: number }>();
const a4up2SrcCache    = new Map<string, { sources: UnifiedSource[]; ts: number }>();

async function a4up2Fetch(url: string, timeoutMs = 6000): Promise<string> {
  try {
    const r = await fetch(url, {
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
        "Referer": `${A4UP2_BASE}/`,
      },
      signal: AbortSignal.timeout(Math.min(timeoutMs, 4500)),
    });
    if (r.ok || r.status === 404) {
      const html = await r.text();
      if (html && html.length > 200 && !isCloudflareBlock(html)) {
        return html;
      }
    }
  } catch { /* fall through */ }

  try {
    const proxyUrl = new URL(`${CF_PROXY_BASE}/fetch`);
    proxyUrl.searchParams.set("url", url);
    proxyUrl.searchParams.set("ref", `${A4UP2_BASE}/`);
    proxyUrl.searchParams.set("timeout", String(Math.max(3, Math.floor(timeoutMs / 1000))));
    const r = await fetch(proxyUrl.toString(), { signal: AbortSignal.timeout(timeoutMs + 1000) });
    const cfBlocked = r.headers.get("x-cf-blocked") === "1";
    if (cfBlocked) return "";
    return await r.text();
  } catch { return ""; }
}

async function fetchAnime4upVnxServers(malId: number, ep: number): Promise<UnifiedSource[]> {
  if (!malId || malId <= 0 || ep <= 0) return [];
  const endpoints = [
    { url: `${A4UP2_BASE}/Anime4up-S1/mal/${malId}/${ep}/sub/`, label: "S1" },
    { url: `${A4UP2_BASE}/Anime4up-S2/mal/${malId}/${ep}/sub/`, label: "S2" },
  ];
  const results = await Promise.allSettled(
    endpoints.map(async ({ url, label }) => {
      let html = await fetch(url, {
        headers: {
          "User-Agent": BROWSER_UA,
          "Referer": `${A4UP2_BASE}/`,
          "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
        },
        signal: AbortSignal.timeout(3200),
      }).then(r => (r.ok ? r.text() : "")).catch(() => "");
      if (!html || !/streamUrl\s*=/i.test(html)) {
        html = (await a4up2Fetch(url, 4000)) || "";
      }
      if (!html) return [];
      const streamMatch = html.match(/let\s+streamUrl\s*=\s*["'](https?:\/\/[^"']+)["']/i)
        || html.match(/streamUrl\s*=\s*["'](https?:\/\/[^"']+)["']/i);
      if (!streamMatch?.[1]) return [];
      const rawStreamUrl = streamMatch[1].trim();
      const proxiedHls = `/api/anime/hls-proxy?url=${encodeURIComponent(rawStreamUrl)}&ref=${encodeURIComponent(url)}`;

      const subtitles: Array<{ url: string; lang: string; label: string; isDefault?: boolean }> = [];
      const tracksMatch = html.match(/const\s+tracks\s*=\s*(\[[\s\S]*?\]);/i);
      if (tracksMatch?.[1]) {
        try {
          const parsedTracks = JSON.parse(tracksMatch[1]) as Array<{ file?: string; label?: string; kind?: string; default?: boolean }>;
          for (const t of parsedTracks) {
            if (!t?.file || t.kind === "thumbnails") continue;
            const lbl = String(t.label || "العربية").trim();
            const isAr = /arab|عرب/i.test(lbl) || /_ar\.vtt/i.test(t.file);
            subtitles.push({
              url: t.file,
              lang: isAr ? "ar" : "en",
              label: isAr ? "العربية" : lbl,
              isDefault: Boolean(t.default || isAr),
            });
          }
        } catch {}
      }

      let intro: { start: number; end: number } | undefined;
      let outro: { start: number; end: number } | undefined;
      const skipMatch = html.match(/let\s+skipSegments\s*=\s*(\{[\s\S]*?\});/i);
      if (skipMatch?.[1]) {
        try {
          const parsedSkip = JSON.parse(skipMatch[1]);
          if (
            parsedSkip?.intro &&
            typeof parsedSkip.intro.start === "number" &&
            typeof parsedSkip.intro.end === "number" &&
            parsedSkip.intro.end > parsedSkip.intro.start
          ) {
            intro = { start: parsedSkip.intro.start, end: parsedSkip.intro.end };
          }
          const rawOutro = parsedSkip?.outro || parsedSkip?.ed || parsedSkip?.ending;
          if (
            rawOutro &&
            typeof rawOutro.start === "number" &&
            typeof rawOutro.end === "number" &&
            rawOutro.end > rawOutro.start
          ) {
            outro = { start: rawOutro.start, end: rawOutro.end };
          }
        } catch {}
      }

      const headers = { Referer: url, Origin: A4UP2_BASE };
      const arSub = subtitles.find(s => s.lang === "ar") || subtitles[0];
      const subtitleUrl = arSub?.url
        ? `/api/anime/proxy-text?url=${encodeURIComponent(arSub.url)}&ref=${encodeURIComponent(url)}`
        : undefined;
      return [
        {
          name: `أنمي فور أب · ${label} · 1080p`,
          label: `أنمي فور أب (${label})`,
          url: proxiedHls,
          directUrl: proxiedHls,
          directType: "hls" as const,
          quality: "1080p",
          qualityRank: 14,
          site: "anime4up2",
          headers,
          ...(subtitleUrl ? { subtitleUrl } : {}),
          subtitles: subtitles.length ? subtitles : undefined,
          ...(intro ? { intro, skipIntro: intro } : {}),
          ...(outro ? { outro, skipOutro: outro } : {}),
          verified: true,
        },
        {
          name: `أنمي فور أب · ${label} · 720p`,
          label: `أنمي فور أب (${label})`,
          url: proxiedHls,
          directUrl: proxiedHls,
          directType: "hls" as const,
          quality: "720p",
          qualityRank: 10,
          site: "anime4up2",
          headers,
          ...(subtitleUrl ? { subtitleUrl } : {}),
          subtitles: subtitles.length ? subtitles : undefined,
          ...(intro ? { intro, skipIntro: intro } : {}),
          ...(outro ? { outro, skipOutro: outro } : {}),
          verified: true,
        },
      ] as UnifiedSource[];
    })
  );

  const out: UnifiedSource[] = [];
  const seenStreams = new Set<string>();
  for (const r of results) {
    if (r.status === "fulfilled" && r.value.length) {
      for (const s of r.value) {
        const dedupKey = `${s.directUrl}|${s.quality}`;
        if (seenStreams.has(dedupKey)) continue;
        seenStreams.add(dedupKey);
        out.push(s);
      }
    }
  }
  return out;
}

async function searchAnime4up2(title: string, english: string | null): Promise<string | null> {
  const ck = `a4up2:${(title + "|" + (english ?? "")).toLowerCase()}`;
  const hit = a4up2SeriesCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.url;

  for (const q of [english, title].filter(Boolean) as string[]) {
    const html = await a4up2Fetch(`${A4UP2_BASE}/?search_param=animes&s=${encodeURIComponent(q as string)}`, 5000);
    if (!html || isCloudflareBlock(html)) continue;

    const candidates: Array<{ url: string; score: number }> = [];
    const cardRe = /<a\s+href="(https?:\/\/(?:anime4up\.cam|w1\.anime4up\.rest|(?:ww\d+\.)?anime4up\.pro)\/anime\/[^"]+)"[^>]*>/gi;
    for (const m of html.matchAll(cardRe)) {
      const url = m[1].replace(/^https?:\/\/[^/]+/i, A4UP2_BASE);
      const rawSlug = decodeURIComponent(url.replace(/^.*\/anime\//, "").replace(/\/$/, "")).replace(/-/g, " ");
      const ariaM = m[0].match(/(?:aria-label|title)=["']([^"']+)["']/i);
      const rawTitle = (ariaM?.[1] || rawSlug).trim();
      if (!rawTitle) continue;
      const score = Math.max(
        similarity(rawTitle, title),
        english ? similarity(rawTitle, english) : 0,
        asciiSimilarity(rawTitle, title),
        english ? asciiSimilarity(rawTitle, english) : 0,
      );
      if (score > 0.28) candidates.push({ url, score });
    }

    if (candidates.length) {
      candidates.sort((a, b) => b.score - a.score);
      const best = candidates[0].url;
      a4up2SeriesCache.set(ck, { url: best, ts: Date.now() });
      return best;
    }
  }

  a4up2SeriesCache.set(ck, { url: null, ts: Date.now() });
  return null;
}

async function getAnime4up2ArSubUrl(
  title: string, english: string | null, ep: number, anilistId?: number,
): Promise<string | undefined> {
  try {
    const srcs = await Promise.race([
      getAnime4up2Sources(title, english, ep, anilistId),
      new Promise<UnifiedSource[]>(r => setTimeout(() => r([]), 1500)),
    ]);
    return srcs.find(s => typeof s.subtitleUrl === "string" && s.subtitleUrl.length > 0)?.subtitleUrl;
  } catch {
    return undefined;
  }
}

async function getAnime4up2Sources(
  title: string, english: string | null, ep: number, anilistId?: number,
): Promise<UnifiedSource[]> {
  const ck = `a4up2:${(title + "|" + (english ?? "")).toLowerCase()}:${ep}:${anilistId || 0}`;
  const hit = a4up2SrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;

  // ── ULTRA-FAST PATH: Direct VnxPlayer via MAL ID (~250-350ms) ──
  if (anilistId && anilistId > 0) {
    try {
      const malId = await Promise.race([
        fetchAniZipMappings(0, anilistId).then(z => Number(z?.mappings?.mal_id || 0) || null).catch(() => null),
        getMalIdForAniList(anilistId).catch(() => null),
        new Promise<number | null>(r => setTimeout(() => r(null), 2200)),
      ]);
      if (malId) {
        const vnxSources = await fetchAnime4upVnxServers(malId, ep);
        if (vnxSources.length > 0) {
          a4up2SrcCache.set(ck, { sources: vnxSources, ts: Date.now() });
          return vnxSources;
        }
      }
    } catch {}
  }

  const epStr = String(ep);

  function parseDataWatch(html: string): UnifiedSource[] {
    const sources: UnifiedSource[] = [];
    const seenUrls = new Set<string>();
    const patterns = [
      /<li[^>]*\sdata-watch=["'](https?:\/\/[^"']{5,})["'][^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/gi,
      /<a[^>]*\sdata-(?:ep-url|embed|watch|url)=["'](https?:\/\/[^"']{5,})["'][^>]*>([\s\S]*?)<\/a>/gi,
      /<button[^>]*\sdata-(?:ep-url|embed|watch|url)=["'](https?:\/\/[^"']{5,})["'][^>]*>([\s\S]*?)<\/button>/gi,
    ];
    for (const re of patterns) {
      for (const m of html.matchAll(re)) {
        const url = m[1].trim();
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);
        // Exclude unplayable embeds (mega.nz) on mobile to prevent "هذا المصدر يحتاج التطبيق الأصلي"
        if (/mega\.nz|mega\.co\.nz/i.test(url)) continue;
        const label = m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
        sources.push({
          name: `أنمي فور أب · ${label || "سيرفر"}`,
          url, quality: "1080p", qualityRank: 10, site: "anime4up2",
        });
      }
    }
    return sources;
  }

  async function fetchEpSources(epUrl: string): Promise<UnifiedSource[] | null> {
    const html = await a4up2Fetch(epUrl, 4500);
    if (!html || isCloudflareBlock(html)) return null;
    const malMatch = html.match(/Anime4up-S[12]\/mal\/(\d+)\/(\d+)/i);
    if (malMatch?.[1]) {
      const vnx = await fetchAnime4upVnxServers(parseInt(malMatch[1], 10), ep);
      if (vnx.length) return vnx;
    }
    // AD 2 is strictly VnxPlayer (external-sub). Never fall back to raw data-watch embeds
    // (which are hardsubbed or broken SendVid 5-second placeholders — handled by AD 1).
    return null;
  }

  const searchPromise = searchAnime4up2(title, english);

  const fastCandidates: string[] = [];
  const seenSlugs = new Set<string>();
  for (const q of [english, title].filter(Boolean) as string[]) {
    const slug = toSlug(q as string);
    if (!slug || seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);
    fastCandidates.push(`${A4UP2_BASE}/episode/${encodeURIComponent(slug + "-الحلقة-" + epStr)}/`);
    fastCandidates.push(`${A4UP2_BASE}/episode/${encodeURIComponent(slug + "-الحلقة-" + epStr + "-مترجمة")}/`);
  }

  if (fastCandidates.length > 0) {
    const fastResults = await Promise.allSettled(
      fastCandidates.map(url => fetchEpSources(url))
    );
    for (const r of fastResults) {
      if (r.status === "fulfilled" && r.value && r.value.length) {
        a4up2SrcCache.set(ck, { sources: r.value, ts: Date.now() });
        return r.value;
      }
    }
  }

  const seriesUrl = await searchPromise;
  if (!seriesUrl) {
    a4up2SrcCache.set(ck, { sources: [], ts: Date.now() });
    return [];
  }

  const srHtml = await a4up2Fetch(seriesUrl, 4500);
  if (!srHtml || isCloudflareBlock(srHtml)) {
    a4up2SrcCache.set(ck, { sources: [], ts: Date.now() });
    return [];
  }

  const epLinks: string[] = [];
  for (const m of srHtml.matchAll(/href=["'](https?:\/\/(?:anime4up\.cam|w1\.anime4up\.rest|(?:ww\d+\.)?anime4up\.pro)\/episode\/[^"']+)["']/g)) {
    const normalizedLink = m[1].replace(/^https?:\/\/[^/]+/i, A4UP2_BASE);
    if (!normalizedLink.includes("/page/") && !epLinks.includes(normalizedLink)) epLinks.push(normalizedLink);
  }

  for (const link of epLinks) {
    try {
      const decoded = decodeURIComponent(link);
      if (new RegExp(`الحلقة-${epStr}[/-]`).test(decoded) ||
          decoded.endsWith(`الحلقة-${epStr}/`) ||
          decoded.endsWith(`الحلقة-${epStr}`)) {
        const sources = await fetchEpSources(link);
        if (sources && sources.length) {
          a4up2SrcCache.set(ck, { sources, ts: Date.now() });
          return sources;
        }
      }
    } catch {}
  }

  a4up2SrcCache.set(ck, { sources: [], ts: Date.now() });
  return [];
}

const a4up2HardSrcCache = new Map<string, { sources: UnifiedSource[]; ts: number }>();

/** AD 1: Anime4Up Hardsubbed Arabic servers (data-watch embeds, excluding VnxPlayer external-sub S1/S2). */
async function getAnime4up2HardsubSources(
  title: string,
  english: string | null,
  ep: number,
  availabilityOnly = false,
  forDownload = false,
): Promise<UnifiedSource[]> {
  const ck = `a4up2hard:${(title + "|" + (english ?? "")).toLowerCase()}:${ep}:${availabilityOnly ? "chk" : forDownload ? "dl" : "play"}`;
  const hardTtl = availabilityOnly ? SRC_TTL : 45 * 60 * 1000;
  const hit = a4up2HardSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < hardTtl) return hit.sources;

  const epStr = String(ep);

  function parseHardsubDataWatch(html: string): UnifiedSource[] {
    const sources: UnifiedSource[] = [];
    const seenUrls = new Set<string>();
    const patterns = [
      /<li[^>]*\sdata-watch=["'](https?:\/\/[^"']{5,})["'][^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/gi,
      /<a[^>]*\sdata-(?:ep-url|embed|watch|url)=["'](https?:\/\/[^"']{5,})["'][^>]*>([\s\S]*?)<\/a>/gi,
      /<button[^>]*\sdata-(?:ep-url|embed|watch|url)=["'](https?:\/\/[^"']{5,})["'][^>]*>([\s\S]*?)<\/button>/gi,
    ];
    for (const re of patterns) {
      for (const m of html.matchAll(re)) {
        const url = m[1].trim();
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);
        // Skip VnxPlayer external-subtitle servers (handled by AD 2) & broken/placeholder hosts
        if (/Anime4up-S[12]\/mal\/|4n\.kiuy6h1\.shop|mega\.nz|mega\.co\.nz|mp4upload|sendvid\.com|sendvid\.net/i.test(url)) continue;
        const label = m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
        sources.push({
          name: `أنمي فور أب (مدمج) · ${label || "سيرفر"}`,
          url,
          quality: "1080p",
          qualityRank: 10,
          site: "anime4up2_hard",
        });
      }
    }
    return sources;
  }

  async function fetchHardsubEp(epUrl: string): Promise<UnifiedSource[] | null> {
    const html = await a4up2Fetch(epUrl, availabilityOnly ? 3800 : 4800);
    if (!html || isCloudflareBlock(html)) return null;
    const srcs = parseHardsubDataWatch(html);
    if (!srcs.length) return null;
    if (availabilityOnly) return srcs;

    // Playback mode: extract direct 1080p/720p/480p hardsubbed HLS from MegaMax/Share4Max first
    const megaEntry = srcs.find(s => /(?:megamax\.me|share4max\.com)\/iframe\//i.test(s.url));
    if (megaEntry) {
      const hm = megaEntry.url.match(/\/iframe\/([^/?#]+)/);
      if (hm) {
        let hn = "megamax.me";
        try { hn = new URL(megaEntry.url).hostname; } catch {}
        const directStreams = await parseShareMaxMultiStreams(hn, hm[1], epUrl, forDownload);
        if (directStreams.length > 0) {
          const qRank = (q: string) => q === "1080p" ? 10 : q === "720p" ? 8 : q === "480p" ? 6 : 4;
          return directStreams.map((ds): UnifiedSource => ({
            name: `أنمي فور أب (مدمج) · ${ds.quality}`,
            url: megaEntry.url,
            embedUrl: ds.embedUrl || megaEntry.url,
            directUrl: ds.type === "hls"
              ? `/api/anime/hls-proxy?url=${encodeURIComponent(ds.url)}&ref=${encodeURIComponent(ds.referer)}`
              : ds.url,
            directType: ds.type,
            isEmbed: false,
            referer: ds.referer,
            quality: ds.quality,
            qualityRank: qRank(ds.quality),
            site: "anime4up2_hard",
          } as UnifiedSource));
        }
      }
    }

    // Fallback: direct VOE embed on the episode page itself
    const voeEntry = srcs.find(s => /voe\.sx\/e\//i.test(s.url));
    if (voeEntry) {
      const voe = await parseVoe(voeEntry.url, epUrl);
      if (voe && await verifyHlsManifestFast(voe.url, voe.referer, 2800)) {
        return [{
          name: "أنمي فور أب (مدمج) · 1080p",
          url: voeEntry.url,
          directUrl: `/api/anime/hls-proxy?url=${encodeURIComponent(voe.url)}&ref=${encodeURIComponent(voe.referer)}`,
          directType: "hls",
          isEmbed: false,
          referer: voe.referer,
          quality: "1080p",
          qualityRank: 10,
          site: "anime4up2_hard",
        }];
      }
    }

    return srcs;
  }

  const searchPromise = searchAnime4up2(title, english);
  const fastCandidates: string[] = [];
  const seenSlugs = new Set<string>();
  for (const q of [english, title].filter(Boolean) as string[]) {
    const slug = toSlug(q as string);
    if (!slug || seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);
    fastCandidates.push(`${A4UP2_BASE}/episode/${encodeURIComponent(slug + "-الحلقة-" + epStr)}/`);
    fastCandidates.push(`${A4UP2_BASE}/episode/${encodeURIComponent(slug + "-الحلقة-" + epStr + "-مترجمة")}/`);
  }

  if (fastCandidates.length > 0) {
    const fastResults = await Promise.allSettled(fastCandidates.map(u => fetchHardsubEp(u)));
    for (const r of fastResults) {
      if (r.status === "fulfilled" && r.value && r.value.length) {
        a4up2HardSrcCache.set(ck, { sources: r.value, ts: Date.now() });
        return r.value;
      }
    }
  }

  const seriesUrl = await searchPromise;
  if (!seriesUrl) {
    a4up2HardSrcCache.set(ck, { sources: [], ts: Date.now() });
    return [];
  }
  const srHtml = await a4up2Fetch(seriesUrl, availabilityOnly ? 3800 : 4800);
  if (!srHtml || isCloudflareBlock(srHtml)) {
    a4up2HardSrcCache.set(ck, { sources: [], ts: Date.now() });
    return [];
  }
  const epLinks: string[] = [];
  for (const m of srHtml.matchAll(/href=["'](https?:\/\/(?:anime4up\.cam|w1\.anime4up\.rest|(?:ww\d+\.)?anime4up\.pro)\/episode\/[^"']+)["']/g)) {
    const normalizedLink = m[1].replace(/^https?:\/\/[^/]+/i, A4UP2_BASE);
    if (!normalizedLink.includes("/page/") && !epLinks.includes(normalizedLink)) epLinks.push(normalizedLink);
  }
  for (const link of epLinks) {
    try {
      const decoded = decodeURIComponent(link);
      if (new RegExp(`الحلقة-${epStr}[/-]`).test(decoded) ||
          decoded.endsWith(`الحلقة-${epStr}/`) ||
          decoded.endsWith(`الحلقة-${epStr}`)) {
        const sources = await fetchHardsubEp(link);
        if (sources && sources.length) {
          a4up2HardSrcCache.set(ck, { sources, ts: Date.now() });
          return sources;
        }
      }
    } catch {}
  }
  a4up2HardSrcCache.set(ck, { sources: [], ts: Date.now() });
  return [];
}

// ════════════════════════════════════════════════════════════════════
//  MyCima / WeCima scraper (mycima.gives — WP-JSON + data-watch)
//  ماي سيما: أنمي مترجم + أفلام + كرتون مدبلج
//  Approach: WP-JSON search → episode post → data-watch servers → extractVideoDeep
// ════════════════════════════════════════════════════════════════════
const MYCIMA_BASE = "https://wecima.gold";

const mycimaSrcCache = new Map<string, { sources: UnifiedSource[]; ts: number }>();

/** Decode MyCima's custom player wrappers (mycima-my.com?mycimafsd=BASE64, mycima.cx/?wplvp=BASE64, ?my_player=BASE64) */
function decodeMyCimaWrap(url: string): string {
  try {
    const u = new URL(url);
    // my_player=VALUE: WeCima movie player token (used in /افلام/ pages instead of mycimafsd)
    const b64 = u.searchParams.get("mycimafsd") ?? u.searchParams.get("wplvp") ?? u.searchParams.get("my_player");
    if (b64) {
      const decoded = Buffer.from(b64, "base64").toString("utf-8");
      if (decoded.startsWith("http")) return decoded;
    }
  } catch {}
  return url;
}

/** Extract data-watch servers from a MyCima episode/movie page */
function parseMyCimaDataWatch(html: string, siteName: string): UnifiedSource[] {
  const sources: UnifiedSource[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<li[^>]*\sdata-watch=["'](https?:\/\/[^"']{5,})["'][^>]*>([\s\S]*?)<\/li>/gi)) {
    let url = m[1].trim();
    const labelRaw = m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    // Decode MyCima custom player wrappers
    url = decodeMyCimaWrap(url);
    if (seen.has(url)) continue;
    seen.add(url);
    sources.push({
      name: `ماي سيما · ${labelRaw || "سيرفر"}`,
      url, quality: "HD", qualityRank: 10, site: siteName,
      // صفحة سيرفر مضمّنة (iframe) وليست ملف فيديو مباشر
      isEmbed: true,
    });
  }
  return sources;
}

async function getMyCimaSources(
  title: string, english: string | null, ep: number, isMovie = false,
): Promise<UnifiedSource[]> {
  const ck = `mycima:${(title + "|" + (english ?? "")).toLowerCase()}:${ep}:${isMovie}`;
  const hit = mycimaSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;

  const cache = (s: UnifiedSource[]) => { mycimaSrcCache.set(ck, { sources: s, ts: Date.now() }); return s; };

  // ── Search WP-JSON for episode/movie post ──
  // NOTE: cfProxyGet double-encodes URLs (searchParams.set + Flask decode once).
  // Pass + for spaces (not %20) — %20 becomes %2520 through double-encode chain.
  // Use ASCII-only search terms to avoid Arabic triple-encoding issues.
  const epStr = String(ep);
  const toWpSearch = (s: string) => s.replace(/\s+/g, "+").replace(/[^\x20-\x7E+]/g, "").replace(/\s/g, "+");

  // Build search terms — try Arabic "الحلقة N" format first (more precise for MyCima)
  const searchTerms: Array<{ term: string; encoded: boolean }> = [];
  if (!isMovie) {
    // 1st try: Arabic episode term (most precise)
    const asciiTitle = toWpSearch(english || title);
    if (asciiTitle) searchTerms.push({ term: `${asciiTitle}+%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9+${epStr}`, encoded: true });
    // 2nd try: English title + ep number
    if (english) searchTerms.push({ term: toWpSearch(`${english} ${epStr}`), encoded: false });
    searchTerms.push({ term: toWpSearch(`${title} ${epStr}`), encoded: false });
    // 3rd try: just title (match any episode)
    if (english) searchTerms.push({ term: toWpSearch(english), encoded: false });
  } else {
    if (english) searchTerms.push({ term: toWpSearch(english), encoded: false });
    searchTerms.push({ term: toWpSearch(title), encoded: false });
  }

  let postUrl: string | null = null;
  for (const { term, encoded } of searchTerms) {
    const apiUrl = `${MYCIMA_BASE}/wp-json/wp/v2/posts?search=${term}&per_page=10&_fields=id,link,title`;
    try {
      const resp = await cfProxyGet(apiUrl, undefined, 14000);
      if (!resp) continue;
      let posts: Array<{ id: number; link: string; title: { rendered: string } }> = [];
      try { posts = JSON.parse(resp); } catch { continue; }
      if (!Array.isArray(posts) || posts.length === 0) continue;

      for (const post of posts) {
        const pTitle = post.title?.rendered ?? "";
        const pTitleAscii = pTitle.replace(/[^\x20-\x7E]/g, " ").toLowerCase();
        if (!isMovie) {
          // Match episode number in post title — Arabic numeral OR Western numeral
          const epMatch =
            new RegExp(`الحلقة[-\\s]*0*${epStr}(?:[^\\d]|$)`).test(pTitle) ||
            new RegExp(`ep[-\\s]*0*${epStr}(?:[^\\d]|$)`, "i").test(pTitle);
          // Also check ASCII title similarity
          const asciiSearch = toWpSearch(english || title).toLowerCase().replace(/\+/g, " ");
          const titleMatch = asciiSearch.split(" ").filter(w => w.length >= 3)
            .every(w => pTitleAscii.includes(w));
          if (epMatch && titleMatch) { postUrl = post.link; break; }
        } else {
          const queryWords = (english || title).toLowerCase()
            .replace(/[^\x20-\x7E]/g, " ").split(/\s+/).filter(w => w.length >= 3);
          const allMatch = queryWords.length > 0 && queryWords.every(w => pTitleAscii.includes(w));
          const sim = similarity(english || title, pTitle);
          if (allMatch || sim >= 0.38) { postUrl = post.link; break; }
        }
      }
      if (postUrl) break;
    } catch {}
  }

  if (!postUrl) return cache([]);

  // ── Fetch the post page and extract data-watch servers ──
  const pageHtml = await cfProxyGet(postUrl, undefined, 12000);
  if (!pageHtml || isCloudflareBlock(pageHtml)) return cache([]);
  if (!pageHtml.includes("data-watch")) return cache([]);

  let sources = parseMyCimaDataWatch(pageHtml, "mycima");

  // ── Fallback: mycami.skin → albaplayer embeds (when data-watch empty) ──
  if (!sources.length && postUrl) {
    try {
      const skinUrl = postUrl.replace(/^https?:\/\/[^/]+/, "https://mycami.skin");
      const skinHtml = await cfProxyGet(skinUrl, "https://mycami.skin/", 10000);
      if (skinHtml && !isCloudflareBlock(skinHtml)) {
        const albaM = skinHtml.match(/https:\/\/w\.aflamy\.pro\/albaplayer\/[^\s"'<>]+/);
        if (albaM) {
          const albaHtml = await cfProxyGet(albaM[0], "https://mycami.skin/", 8000);
          if (albaHtml) {
            const albaSeen = new Set<string>();
            for (const em of albaHtml.matchAll(
              /https?:\/\/(?:mp4plus|anafast|vidoba|vidspeed)[^\s"'<>]+/gi
            )) {
              if (!albaSeen.has(em[0])) {
                albaSeen.add(em[0]);
                const n = em[0].includes("mp4plus") ? "MP4Plus"
                  : em[0].includes("anafast") ? "AnaFast"
                  : em[0].includes("vidoba") ? "Vidoba" : "VidSpeed";
                sources.push({
                  name: `ماي سيما · ${n}`,
                  url: em[0], quality: "HD", qualityRank: 9, site: "mycima",
                  // صفحة سيرفر مضمّنة (iframe) وليست ملف فيديو مباشر
                  isEmbed: true,
                });
              }
            }
          }
        }
      }
    } catch {}
  }

  return cache(sources);
}

// ════════════════════════════════════════════════════════════════════
//  EgyBest scraper (egytbest.live — WordPress WP-JSON + data-embed-url)
//  أفلام + مسلسلات + أنمي عربي مترجم
//  Flow: WP-JSON search → episode post page → data-embed-url servers (hgcloud, fastvip, voe, mixdrop…)
//  NOTE: WP-JSON يعمل مباشرة بدون CF proxy — الموقع لا يحجب Replit/VPS IPs
// ════════════════════════════════════════════════════════════════════
const EGYBEST_BASE = "https://egytbest.live";
const egyBestSrcCache = new Map<string, { sources: UnifiedSource[]; ts: number }>();

async function getEgyBestSources(
  title: string, english: string | null, ep: number, isMovie = false,
): Promise<UnifiedSource[]> {
  const ck = `egybest:${(title + "|" + (english ?? "")).toLowerCase()}:${ep}:${isMovie}`;
  const hit = egyBestSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;
  const cache = (s: UnifiedSource[]) => { egyBestSrcCache.set(ck, { sources: s, ts: Date.now() }); return s; };

  const epStr = String(ep);
  const mainTitle = english || title;

  let postUrl: string | null = null;

  // ── الخطوة 1: البحث عبر WP-JSON مباشرة (لا يحتاج CF proxy) ─────────────
  const searchTerms = isMovie
    ? [mainTitle]
    : [`${mainTitle} ${epStr}`, mainTitle];

  for (const term of searchTerms) {
    const apiUrl = `${EGYBEST_BASE}/wp-json/wp/v2/posts?search=${encodeURIComponent(term)}&per_page=10&_fields=id,link,title`;
    try {
      const resp = await fetch(apiUrl, {
        headers: { "User-Agent": BROWSER_UA },
        signal: AbortSignal.timeout(14_000),
      });
      if (!resp.ok) continue;
      const posts = await resp.json() as Array<{ id: number; link: string; title: { rendered: string } }>;
      if (!Array.isArray(posts) || !posts.length) continue;

      for (const post of posts) {
        const pTitle = post.title?.rendered ?? "";
        if (!isMovie) {
          // مطابقة رقم الحلقة بالعربي أو الإنجليزي في عنوان البوست
          const epMatch =
            new RegExp(`الحلق[ةه][-\\s]*0*${epStr}(?:[^\\d]|$)`).test(pTitle) ||
            new RegExp(`ep[-\\s]*0*${epStr}(?:[^\\d]|$)`, "i").test(pTitle);
          const simMatch = Math.max(similarity(mainTitle, pTitle), asciiSimilarity(mainTitle, pTitle)) > 0.25;
          if (epMatch && simMatch) { postUrl = post.link; break; }
        } else {
          if (Math.max(similarity(mainTitle, pTitle), asciiSimilarity(mainTitle, pTitle)) > 0.35) { postUrl = post.link; break; }
        }
      }
      if (postUrl) break;
    } catch { /* جرب العبارة التالية */ }
  }

  if (!postUrl) return cache([]);

  // ── الخطوة 2: جلب صفحة الحلقة/الفيلم واستخراج data-embed-url ────────────
  try {
    const r = await fetch(postUrl, {
      headers: { "User-Agent": BROWSER_UA, Referer: `${EGYBEST_BASE}/` },
      signal: AbortSignal.timeout(12_000),
    });
    if (!r.ok) return cache([]);
    const html = await r.text();
    if (isCloudflareBlock(html)) return cache([]);

    const sources: UnifiedSource[] = [];
    const seen = new Set<string>();

    // كل سيرفر يظهر كـ data-embed-url داخل أزرار اختيار السيرفر
    for (const m of html.matchAll(/data-embed-url=["'](https?:\/\/[^"']+)["']/g)) {
      const url = m[1];
      if (seen.has(url)) continue;
      seen.add(url);
      // اسم السيرفر من دومين رابط الـ embed
      let serverName = "سيرفر";
      try {
        serverName = new URL(url).hostname.replace(/^www\./, "").split(".")[0];
        // تحسين أسماء الأسماء المعروفة
        if (serverName === "hgcloud")    serverName = "StreamHG";
        else if (serverName === "fastvip") serverName = "FastVIP";
        else if (serverName === "voe")     serverName = "VOE";
        else if (serverName === "mixdrop") serverName = "MixDrop";
        else if (serverName === "stmruby") serverName = "StmRuby";
        else if (serverName === "bysekoze") serverName = "BySekoze";
        else if (serverName === "vidaraa") serverName = "Vidaraa";
        else if (serverName === "playmogo") serverName = "PlayMogo";
      } catch { /* use default */ }

      sources.push({
        name: `EgyBest · ${serverName}`,
        url, quality: "HD", qualityRank: 9, site: "egybest",
      });
    }
    return cache(sources);
  } catch {
    return cache([]);
  }
}

// ════════════════════════════════════════════════════════════════════
//  Moviz-Time scraper (moviz-time.vip — WordPress "pinthis" theme)
//  أنمي (صفحات موسم تحتوي أزرار <button class='ep-item'> فيها كل الحلقات
//  مع سيرفراتها كـ onclick=".../href='URL'" + عنوان "الحلقة N") +
//  أفلام (WP-JSON posts search عادي، أول iframe_area زر).
// ════════════════════════════════════════════════════════════════════
const MOVIZTIME_BASE = "https://moviz-time.vip";
const movizTimeSeriesCache = new Map<string, { link: string | null; ts: number }>();
const movizTimeSrcCache    = new Map<string, { sources: UnifiedSource[]; ts: number }>();

/** استخرج كل أزرار الحلقات (رقم الحلقة + رابط السيرفر) من صفحة موسم/فيلم */
async function getMovizTimeEpisodeButtons(pageUrl: string): Promise<Array<{ ep: number; url: string }>> {
  try {
    let html: string | null = null;
    // حاول plain fetch أولاً
    try {
      const r = await fetch(pageUrl, {
        headers: { "User-Agent": BROWSER_UA, Referer: `${MOVIZTIME_BASE}/` },
        signal: AbortSignal.timeout(14_000),
      });
      if (r.ok) {
        const t = await r.text();
        if (!isCloudflareBlock(t) && t.length > 1000) html = t;
      }
    } catch { /* silent */ }
    // fallback: hopxProxy إذا plain fetch فشل أو CF-blocked
    if (!html) html = await hopxProxyGet(pageUrl, `${MOVIZTIME_BASE}/`, 18_000).catch(() => null);
    if (!html || html.length < 500) return [];
    const out: Array<{ ep: number; url: string }> = [];
    for (const m of html.matchAll(/<button class='ep-item' onclick="[^"]*?href='([^']+)'[^"]*">\s*الحلقة\s*(\d+)/gs)) {
      out.push({ url: m[1], ep: parseInt(m[2], 10) });
    }
    // نمط بديل: iframe_area.location.href= خارج onclick
    if (!out.length) {
      for (const m of html.matchAll(/iframe_area\.location\.href='([^']+)'[^<]*<[^>]+>\s*الحلقة\s*(\d+)/gs)) {
        out.push({ url: m[1], ep: parseInt(m[2], 10) });
      }
    }
    return out;
  } catch { return []; }
}

/** لفيلم بلا ترقيم حلقات — صفحات الأفلام تستخدم بنية مختلفة عن المسلسلات:
 *  <div class="single_tab" data-tab-id="server_00N" is-iframe="true"><iframe data-src="URL">
 *  (بعض المسلسلات القديمة تستخدم iframe_area.location.href= أيضاً — نجرّب الاثنين) */
async function getMovizTimeMovieButtons(pageUrl: string): Promise<string[]> {
  try {
    const r = await fetch(pageUrl, {
      headers: { "User-Agent": BROWSER_UA, Referer: `${MOVIZTIME_BASE}/` },
      signal: AbortSignal.timeout(14_000),
    });
    if (!r.ok) return [];
    const html = await r.text();
    if (isCloudflareBlock(html)) return [];
    const urls = [...html.matchAll(/<iframe[^>]*\sdata-src=["']([^"']+)["']/gi)].map(m => m[1]);
    if (urls.length) return urls;
    return [...html.matchAll(/iframe_area\.location\.href='([^']+)'/g)].map(m => m[1]);
  } catch { return []; }
}

async function getMovizTimeSources(
  title: string, english: string | null, ep: number, isMovie = false,
): Promise<UnifiedSource[]> {
  const ck = `moviz_time:${(title + "|" + (english ?? "")).toLowerCase()}:${ep}:${isMovie}`;
  const hit = movizTimeSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;
  const cache = (s: UnifiedSource[]) => { movizTimeSrcCache.set(ck, { sources: s, ts: Date.now() }); return s; };
  const mainTitle = english || title;

  try {
    if (isMovie) {
      const apiUrl = `${MOVIZTIME_BASE}/wp-json/wp/v2/posts?search=${encodeURIComponent(mainTitle)}&per_page=10&_fields=id,link,title`;
      const sr = await fetch(apiUrl, { headers: { "User-Agent": BROWSER_UA }, signal: AbortSignal.timeout(12_000) });
      if (!sr.ok) return cache([]);
      const posts = await sr.json() as Array<{ id: number; link: string; title: { rendered: string } }>;
      if (!Array.isArray(posts) || !posts.length) return cache([]);
      let best: { link: string; score: number } | null = null;
      for (const p of posts) {
        const t = p.title?.rendered ?? "";
        const score = Math.max(similarity(mainTitle, t), asciiSimilarity(mainTitle, t));
        if (!best || score > best.score) best = { link: p.link, score };
      }
      if (!best || best.score < 0.3) return cache([]);
      const urls = await getMovizTimeMovieButtons(best.link);
      if (!urls.length) return cache([]);
      const sources = urls.slice(0, 6).map((url, i) => ({
        name: `وقت الأفلام · سيرفر ${i + 1}`, url, quality: "HD", qualityRank: 8, site: "moviz_time", isEmbed: true,
      }));
      return cache(sources);
    }

    // ── أنمي (مسلسل): بحث HTML → كل روابط /anime/ المطابقة، مرتّبة بالتشابه ──
    // ملاحظة مهمة: المسلسلات الطويلة (366+ حلقة) تُقسَّم على عدة صفحات "موسم"
    // بروابط شبه متطابقة (فرق حرف/تشكيل فقط) لكن كل صفحة تغطي مدى حلقات مختلف
    // تماماً (مثال: bleach → 3 صفحات تغطي 1-122 / 123-244 / 245-366) — لذا يجب
    // تجربة كل الروابط المرشّحة (وليس الأفضل تشابهاً فقط) حتى نجد الحلقة المطلوبة.
    const sCacheKey = mainTitle.toLowerCase();
    let candidates: string[] = [];
    const sHit = movizTimeSeriesCache.get(sCacheKey);
    if (sHit && Date.now() - sHit.ts < SRC_TTL) {
      candidates = sHit.link ? JSON.parse(sHit.link) : [];
    } else {
      const sr = await fetch(`${MOVIZTIME_BASE}/?s=${encodeURIComponent(mainTitle)}`, {
        headers: { "User-Agent": BROWSER_UA, Referer: `${MOVIZTIME_BASE}/` },
        signal: AbortSignal.timeout(12_000),
      });
      if (sr.ok) {
        const html0 = await sr.text();
        const links = [...new Set(
          [...html0.matchAll(/href="(https:\/\/moviz-time\.vip\/anime\/[^"]+)"/g)].map(m => decodeURIComponent(m[1])),
        )];
        const scored = links
          .map(link => {
            const slug = (link.split("/").filter(Boolean).pop() || "").replace(/-/g, " ");
            return { link, score: Math.max(similarity(mainTitle, slug), asciiSimilarity(mainTitle, slug)) };
          })
          .filter(x => x.score > 0.2)
          .sort((a, b) => b.score - a.score);
        candidates = scored.map(x => x.link);
      }
      movizTimeSeriesCache.set(sCacheKey, { link: candidates.length ? JSON.stringify(candidates) : null, ts: Date.now() });
    }
    if (!candidates.length) return cache([]);

    let match: { ep: number; url: string } | undefined;
    for (const link of candidates.slice(0, 5)) {
      match = (await getMovizTimeEpisodeButtons(link)).find(b => b.ep === ep);
      if (match) break;
    }
    if (!match) return cache([]);

    return cache([{
      name: "وقت الأفلام", url: match.url, quality: "HD", qualityRank: 8, site: "moviz_time", isEmbed: true,
    }]);
  } catch { return cache([]); }
}

// ════════════════════════════════════════════════════════════════════
//  TopCinemaa scraper (web.topcinemaa.com — WordPress custom theme)
//  أنمي + أفلام + مسلسلات عربية مترجمة — HLS/MP4 عبر vidtube وغيره
//  Flow: /?s={title}+الحلقة+{ep} → episode URL (Arabic slug) → ?embedScreen=true → iframe
// ════════════════════════════════════════════════════════════════════
const TC_BASE = "https://web.topcinemaa.com";
const tcSrcCache = new Map<string, { sources: UnifiedSource[]; ts: number }>();

// الحلقة (الحلقة) URL-encoded lowercase
const TC_EP_AR_ENC = "%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9";

/** Extract episode number from a web.topcinemaa.com URL slug (Arabic-encoded) */
function tcParseEpNum(url: string): number | null {
  // Decode URL then look for "الحلقة-{N}" pattern
  try {
    const decoded = decodeURIComponent(url);
    const m = decoded.match(/الحلقة[\s-]+(\d+)/i);
    if (m) return parseInt(m[1], 10);
  } catch {}
  // Fallback: look for encoded form الحلقة-{N}
  const m2 = url.match(new RegExp(`${TC_EP_AR_ENC}-0*(\\d+)-`, "i"));
  if (m2) return parseInt(m2[1], 10);
  return null;
}

async function getTopCimaaSources(
  title: string, english: string | null, ep: number, isMovie = false,
): Promise<UnifiedSource[]> {
  const ck = `topcinemaa:${(title + "|" + (english ?? "")).toLowerCase()}:${ep}:${isMovie}`;
  const hit = tcSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;
  const cache = (s: UnifiedSource[]) => { tcSrcCache.set(ck, { sources: s, ts: Date.now() }); return s; };

  // ── 1. Search with English title → get any episode URL to learn slug pattern ──
  // web.topcinemaa.com: search returns episode posts ordered newest-first
  // Strategy: grab any episode URL from search results, extract slug prefix/suffix,
  // then CONSTRUCT the specific episode URL by substituting the episode number.
  const q = english || title;
  const searchHtml = await cfProxyGet(
    `${TC_BASE}/?s=${encodeURIComponent(q)}`,
    `${TC_BASE}/`, 10000,
  );
  if (!searchHtml || isCloudflareBlock(searchHtml)) return cache([]);

  // Collect all episode/content links from results
  const TC_SKIP_RE = /wp-content|wp-includes|\/page\/|\/category\/|\/tag\/|\/movies\/|\/netflix|\/recent\/|\/top-rating|\/full-packs\//i;
  const allLinks = [...searchHtml.matchAll(
    /href="(https?:\/\/web\.topcinemaa\.com\/[^"]{10,})"/gi,
  )].map(m => m[1]).filter(u => !TC_SKIP_RE.test(u));

  let epUrl: string | null = null;

  if (isMovie) {
    // Movies: pick best-similarity link
    let bestScore = 0;
    for (const u of allLinks) {
      const slug = decodeURIComponent(u.split("/").filter(Boolean).pop() || "");
      const sim = similarity(q, slug.replace(/-/g, " "));
      if (sim > bestScore) { bestScore = sim; epUrl = u; }
    }
  } else {
    // ── Direct match: any link with الحلقة-{ep} already in results ──
    for (const u of allLinks) {
      if (tcParseEpNum(u) === ep) { epUrl = u; break; }
    }

    // ── Construct URL: grab any episode link → replace its number with {ep} ──
    if (!epUrl && allLinks.length > 0) {
      for (const sampleUrl of allLinks.slice(0, 5)) {
        const foundNum = tcParseEpNum(sampleUrl);
        if (foundNum === null) continue;

        // URL has percent-encoded Arabic. Replace the encoded episode number segment.
        // Pattern in URL: %d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-{N}-  (الحلقة-N-)
        const encEp  = `${TC_EP_AR_ENC}-${foundNum}-`;
        const encNew = `${TC_EP_AR_ENC}-${ep}-`;
        if (sampleUrl.toLowerCase().includes(encEp.toLowerCase())) {
          const candidate = sampleUrl.toLowerCase().replace(
            encEp.toLowerCase(), encNew,
          );
          // Restore original casing for the non-replaced part
          epUrl = sampleUrl.slice(0, sampleUrl.toLowerCase().indexOf(encEp.toLowerCase()))
            + encNew
            + sampleUrl.slice(sampleUrl.toLowerCase().indexOf(encEp.toLowerCase()) + encEp.length);
          break;
        }
        // Fallback: try replacing the plain number in the URL string
        const numStr = String(foundNum);
        const numIdx = sampleUrl.lastIndexOf(`-${numStr}-`);
        if (numIdx !== -1) {
          epUrl = sampleUrl.slice(0, numIdx + 1) + ep + sampleUrl.slice(numIdx + 1 + numStr.length);
          break;
        }
      }
    }
  }

  if (!epUrl) return cache([]);

  // ── 2. Fetch ?embedScreen=true → extract iframes ──
  const embedUrl = `${epUrl.replace(/\/+$/, "")}/?embedScreen=true`;
  const embedHtml = await cfProxyGet(embedUrl, `${TC_BASE}/`, 12000);
  if (!embedHtml || isCloudflareBlock(embedHtml)) return cache([]);

  const sources: UnifiedSource[] = [];
  const seenTc = new Set<string>();
  for (const m of embedHtml.matchAll(
    /<iframe[^>]+src=["'](https?:\/\/[^"']{10,})["']/gi,
  )) {
    const url = m[1];
    if (seenTc.has(url)) continue;
    seenTc.add(url);
    const label = url.includes("vidtube")  ? "VidTube"
      : url.includes("mp4plus")   ? "MP4Plus"
      : url.includes("vidspeed")  ? "VidSpeed"
      : url.includes("anafast")   ? "AnaFast"
      : url.includes("vidoba")    ? "Vidoba"
      : url.includes("filemoon")  ? "FileMoon"
      : "سيرفر";
    sources.push({
      name: `توب سيما · ${label}`,
      url,
      quality: "HD",
      qualityRank: 7,
      site: "topcinemaa",
    });
  }

  return cache(sources);
}

// ════════════════════════════════════════════════════════════════════
//  Animeify.net scraper (ani-cli-arabic API → FileMoon HLS + MediaFire MP4 + Mega embed)
// ════════════════════════════════════════════════════════════════════
let _animeifyCreds: { base: string; token: string; ts: number } | null = null;
let _animeifyFallbackCreds: { base: string; token: string } | null = null; // last known good
const _animeifyInFlight = new Map<string, Promise<UnifiedSource[]>>();
const ANIMEIFY_CREDS_TTL = 12 * 60 * 60_000; // 12 hours — token نادراً ما يتغير، تجنّب طلب الخادم عند كل سحب

function invalidateAnimeifyCreds() { _animeifyCreds = null; }

async function getAnimeifyCreds(force = false): Promise<{ base: string; token: string } | null> {
  if (!force && _animeifyCreds && Date.now() - _animeifyCreds.ts < ANIMEIFY_CREDS_TTL) {
    return { base: _animeifyCreds.base, token: _animeifyCreds.token };
  }
  try {
    const r = await fetch("https://api.ani-cli-arabic.dev/credentials", {
      headers: { "X-Auth-Key": "6rK9z0XyW8vQ3J7pL2mN4sB1tH5gD0fA", "User-Agent": "AniCliAr/2.0" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      invalidateAnimeifyCreds();
      return _animeifyFallbackCreds; // use last known good if server down
    }
    const data = await r.json() as Record<string, string>;
    const base = String(data.ANI_CLI_AR_API_BASE || "");
    const token = String(data.ANI_CLI_AR_TOKEN || "");
    if (!base || !token) {
      invalidateAnimeifyCreds();
      return _animeifyFallbackCreds;
    }
    _animeifyCreds = { base, token, ts: Date.now() };
    _animeifyFallbackCreds = { base, token }; // persist as last known good
    return { base, token };
  } catch {
    invalidateAnimeifyCreds();
    return _animeifyFallbackCreds; // fallback on network error
  }
}

/** Fetch a URL with the animeify API token; auto-refresh on 401/403 and retry once */
async function animeifyPost(base: string, token: string, path: string, body: URLSearchParams): Promise<Response | null> {
  const doFetch = (tok: string) => fetch(base + path, {
    method: "POST",
    body: new URLSearchParams([...body.entries(), ["Token", tok]]),
    headers: { "User-Agent": "AniCliAr/2.0" },
    signal: AbortSignal.timeout(10000),
  });
  let r = await doFetch(token);
  if (r.status === 401 || r.status === 403) {
    // Token expired — force-refresh and retry once
    invalidateAnimeifyCreds();
    const fresh = await getAnimeifyCreds(true);
    if (!fresh) return null;
    r = await doFetch(fresh.token);
  }
  return r.ok ? r : null;
}

/** استخراج quick_key من رابط MediaFire */
function extractMediafireKey(urlOrKey: string): string | null {
  if (!urlOrKey.includes("/")) return urlOrKey.trim() || null; // already a key
  // https://www.mediafire.com/file/{quick_key}/filename.mp4[/file]
  // https://www.mediafire.com/file_premium/{quick_key}/filename.mp4[/file]
  const m = urlOrKey.match(/mediafire\.com\/file(?:_premium)?\/([^/?#]+)/i);
  return m?.[1] || null;
}

/**
 * Extract a direct MediaFire download link.
 * Strategy: API (quick_key) → HTML scrape fallback.
 * API URL doesn't need Referer → works on mobile without proxy.
 */
const mediafireDirectCache = new Map<string, { url: string | null; expiresAt: number }>();
const mediafireDirectInFlight = new Map<string, Promise<string | null>>();
const MEDIAFIRE_DIRECT_TTL = 60_000;

async function extractMediafireDirect(serverId: string): Promise<string | null> {
  const key = String(serverId || "").trim();
  const cached = mediafireDirectCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.url;
  const active = mediafireDirectInFlight.get(key);
  if (active) return active;
  const promise = extractMediafireDirectUncached(key).then(url => {
    mediafireDirectCache.set(key, { url, expiresAt: Date.now() + MEDIAFIRE_DIRECT_TTL });
    return url;
  });
  mediafireDirectInFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    if (mediafireDirectInFlight.get(key) === promise) mediafireDirectInFlight.delete(key);
  }
}

async function extractMediafireDirectUncached(serverId: string): Promise<string | null> {
  // ── 1) Official API (fast, no HTML parsing) ──
  try {
    const key = extractMediafireKey(serverId);
    if (key) {
      const apiUrl = `https://www.mediafire.com/api/1.5/file/get_links.php?quick_key=${key}&response_format=json`;
      const apiR = await fetch(apiUrl, {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(8000),
      });
      if (apiR.ok) {
        const data = await apiR.json().catch(() => null);
        const download: string | undefined =
          data?.response?.links?.[0]?.normal_download ||
          data?.response?.links?.[0]?.download;
        if (download && download.startsWith("http") && !download.includes("mediafire.com/file")) {
          return download;
        }
      }
    }
  } catch { /* fall through to HTML scrape */ }

  // ── 2) HTML scrape fallback ──
  try {
    const url = serverId.startsWith("http") ? serverId : `https://www.mediafire.com/file/${serverId}`;
    const r = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36" },
      signal: AbortSignal.timeout(10000),
      redirect: "follow",
    });
    if (!r.ok) return null;
    const html = await r.text();
    const raw =
      (/(https:\/\/download\d*\.mediafire\.com\/[^"' \n<>]+)/.exec(html))?.[1] ||
      (/(https:\/\/download[^"' \n<>]*mediafire[^"' \n<>]+\.(?:mp4|mkv|avi|mov|webm)[^"' \n<>]*)/.exec(html))?.[1] ||
      (/id="downloadButton"[^>]*href="([^"]+)"/.exec(html))?.[1] ||
      (/aria-label="[Dd]ownload [Ff]ile"[^>]*href="([^"]+)"/.exec(html))?.[1] ||
      (/class="[^"]*download[^"]*"[^>]*href="(https:\/\/[^"]+)"/.exec(html))?.[1] ||
      (/(https:\/\/download\d*[^"' \n<>]+)/.exec(html))?.[1] ||
      null;
    return raw?.replace(/&amp;/g, "&") || null;
  } catch { return null; }
}

async function getAnimeifySourcesUncached(
  title: string,
  english: string | null,
  ep: number,
  variants: string[] = [],
  availabilityOnly = false,
  catalogHint?: CatalogEpisodeHint | null,
  requestedQuality?: ProviderQualityTier | null,
): Promise<UnifiedSource[]> {
  try {
    if (!availabilityOnly && catalogHint?.servers.length) {
      const catalogSources = await getCatalogPageSources(
        "animeify",
        catalogHint,
        9000,
        { requestedQuality, firstPlayable: Boolean(requestedQuality) },
      );
      if (catalogSources.length) return catalogSources;
    }
    const creds = await getAnimeifyCreds();
    if (!creds) return [];
    let { base, token } = creds;

    // Search with both titles; pick best match across SERIES + MOVIE — بالتوازي لسرعة أكبر
    const queries = titleQueries(title, english, variants);
    let best: { score: number; item: any } = catalogHint?.providerTitleId
      ? {
          score: 1,
          item: {
            AnimeId: catalogHint.providerTitleId,
            _type: String(catalogHint.title.media_type || "").toUpperCase() === "MOVIE" ? "MOVIE" : "SERIES",
          },
        }
      : { score: 0, item: null };

    // Four title variants are enough for the API's fuzzy search. More variants
    // multiplied the same four upstream requests and made AF slower under load.
    const searchCombinations = queries.slice(0, 4).flatMap(q =>
      (["SERIES", "MOVIE"] as const).flatMap(type =>
        (["English", "Arabic"] as const).map(lang => ({ q, type, lang }))
      )
    );

    if (!best.item) {
      const searchResults = await Promise.allSettled(
        searchCombinations.map(async ({ q, type, lang }) => {
          const body = new URLSearchParams({
            UserId: "0", Language: lang, FilterType: "SEARCH",
            FilterData: q, Type: type, From: "0",
          });
          const r = await animeifyPost(base, token, "anime/load_anime_list_v2.php", body);
          if (!r) return [];
          const data = await r.json() as any[];
          if (!Array.isArray(data)) return [];
          return data.map(item => ({ item, type, q }));
        })
      );

      for (const searchRes of searchResults) {
        if (searchRes.status !== "fulfilled") continue;
        for (const { item, type, q } of searchRes.value) {
          const enTitle  = String(item.EN_Title  || "");
          const arTitle  = String(item.AR_Title  || "");
          const synonyms = String(item.Synonyms  || "");
          const tags      = String(item.Tags      || "");
          const s = Math.max(
            enTitle   ? similarity(q, enTitle)   : 0,
            enTitle   ? asciiSimilarity(q, enTitle) : 0,
            enTitle   ? similarity(title, enTitle)   : 0,
            enTitle   ? asciiSimilarity(title, enTitle) : 0,
            english && enTitle ? similarity(english, enTitle) : 0,
            english && enTitle ? asciiSimilarity(english, enTitle) : 0,
            arTitle   ? similarity(q, arTitle)   : 0,
            synonyms  ? similarity(q, synonyms)  : 0,
            tags      ? similarity(q, tags)      : 0,
          );
          if (s > best.score) best = { score: s, item: { ...item, _type: type } };
        }
      }
    }

    if (!best.item || best.score < 0.25) return [];

    const animeId: string = String(best.item.AnimeId);
    const animeType: string = best.item._type || "SERIES";

    // Search can rotate the token, but catalog-id lookups never call search.
    // Avoid a redundant credentials read on the fast catalog path.
    if (!catalogHint?.providerTitleId) {
      const latestCreds = await getAnimeifyCreds();
      if (latestCreds) { base = latestCreds.base; token = latestCreds.token; }
    }

    // Get episode list
    const epsRes = await animeifyPost(base, token, "episodes/load_episodes.php",
      new URLSearchParams({ AnimeID: animeId }));
    if (!epsRes) return [];
    const epsData = await epsRes.json() as any[];
    if (!Array.isArray(epsData) || !epsData.length) return [];

    const epItem = epsData.find(e => Math.abs(parseFloat(String(e.Episode || 0)) - ep) < 0.5);
    if (!epItem) return [];

    // Get streaming servers for this episode
    const srvRes = await animeifyPost(base, token, "anime/load_servers.php",
      new URLSearchParams({ UserId: "0", AnimeId: animeId, Episode: String(epItem.Episode), AnimeType: animeType }));
    if (!srvRes) return [];
    const srvData = await srvRes.json() as any;
    const epData = srvData.CurrentEpisode || epItem;

    if (availabilityOnly) {
      const rows: Array<{ key: string; name: string; quality: string; qualityRank: number }> = [
        { key: "FDLink", name: "فايل مون", quality: "FHD", qualityRank: 30 },
        { key: "FRFhdQ", name: "ميديافاير", quality: "FHD", qualityRank: 29 },
        { key: "FRLink", name: "ميديافاير", quality: "HD", qualityRank: 28 },
        { key: "FRLowQ", name: "ميديافاير", quality: "SD", qualityRank: 26 },
        { key: "SVLink", name: "سيندفيد", quality: "HD", qualityRank: 22 },
        { key: "MALink", name: "MEGA", quality: "FHD", qualityRank: 20 },
        { key: "OKLink", name: "OK.ru", quality: "SD", qualityRank: 5 },
        { key: "VKLink", name: "VK Video", quality: "HD", qualityRank: 7 },
        { key: "DELink", name: "Dailymotion", quality: "HD", qualityRank: 6 },
      ];
      return rows
        .filter(row => String(epData[row.key] || "").trim())
        .map(row => ({
          name: `Animeify · ${row.name} · ${row.quality}`, url: "",
          quality: row.quality, qualityRank: row.qualityRank, site: "animeify",
          verified: true,
        } as UnifiedSource));
    }

    if (requestedQuality) {
      const resolveMediaFire = async (
        key: string,
        name: string,
        quality: "FHD" | "HD" | "SD",
        qualityRank: number,
      ): Promise<UnifiedSource | null> => {
        const pageUrl = String(epData[key] || "").trim();
        if (!pageUrl) return null;
        const direct = await extractMediafireDirect(pageUrl).catch(() => null);
        if (!direct) return null;
        return {
          name: `Animeify · ${name} · ${quality}`,
          url: pageUrl,
          quality,
          qualityRank,
          site: "animeify",
          directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(direct)}&ref=${encodeURIComponent("https://www.mediafire.com/")}`,
          directType: "mp4",
        };
      };
      const resolveFileMoon = async (
        value: string,
        quality: "FHD" | "HD",
        qualityRank: number,
      ): Promise<UnifiedSource | null> => {
        const link = String(value || "").trim();
        if (!link) return null;
        const pageUrl = link.startsWith("http") ? link : `https://filemoon.sx/e/${link}`;
        const extracted = await extractVideoDeep(pageUrl, pageUrl).catch(() => null);
        if (!extracted?.url) return null;
        return {
          name: `Animeify · FileMoon · ${quality}`,
          url: pageUrl,
          quality,
          qualityRank,
          site: "animeify",
          directUrl: extracted.type === "hls"
            ? `/api/anime/hls-proxy?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(pageUrl)}`
            : `/api/anime/video-proxy?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(pageUrl)}`,
          directType: extracted.type,
        };
      };
      const resolveEmbed = (
        value: string,
        name: string,
        quality: "HD" | "SD",
        qualityRank: number,
      ): UnifiedSource | null => {
        const link = String(value || "").trim();
        if (!link) return null;
        const url = link.startsWith("http") ? link : `https://sendvid.com/embed/${link}`;
        return {
          name: `Animeify · ${name} · ${quality}`,
          url,
          quality,
          qualityRank,
          site: "animeify",
          directUrl: url,
          isEmbed: true,
        };
      };
      const resolveDirectDeep = async (
        value: string,
        name: string,
        quality: "HD" | "SD",
        qualityRank: number,
        makeUrl: (value: string) => string,
      ): Promise<UnifiedSource | null> => {
        const raw = String(value || "").trim();
        if (!raw) return null;
        const pageUrl = makeUrl(raw);
        const extracted = await extractVideoDeep(pageUrl, pageUrl).catch(() => null);
        if (!extracted?.url) return null;
        return {
          name: `Animeify · ${name} · ${quality}`,
          url: pageUrl,
          quality,
          qualityRank,
          site: "animeify",
          directUrl: extracted.type === "hls"
            ? `/api/anime/hls-proxy?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(pageUrl)}`
            : `/api/anime/video-proxy?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(pageUrl)}`,
          directType: extracted.type,
        };
      };
      const targetCandidates: Array<() => Promise<UnifiedSource | null>> =
        requestedQuality === "1080p"
          ? [
              () => resolveMediaFire("FRFhdQ", "MediaFire", "FHD", 29),
              () => resolveFileMoon(String(epData.FDLink || ""), "FHD", 30),
            ]
          : requestedQuality === "720p"
            ? [
                () => resolveMediaFire("FRLink", "MediaFire", "HD", 28),
                async () => resolveEmbed(String(epData.SVLink || ""), "SendVid", "HD", 22),
                () => resolveFileMoon(String(epData.SFLink || ""), "HD", 27),
                () => resolveDirectDeep(
                  String(epData.GDLink || ""),
                  "Google Drive",
                  "HD",
                  26,
                  value => {
                    if (!value.startsWith("http")) return `https://drive.google.com/uc?export=download&confirm=t&id=${value}`;
                    const id = new URL(value).searchParams.get("id") || value.match(/\/d\/([^/?#]+)/)?.[1];
                    return id ? `https://drive.google.com/uc?export=download&confirm=t&id=${id}` : value;
                  },
                ),
                () => resolveDirectDeep(String(epData.VKLink || ""), "VK Video", "HD", 7,
                  value => value.startsWith("http") ? value : `https://vk.com/video_ext.php?${value}`),
                () => resolveDirectDeep(String(epData.DELink || ""), "Dailymotion", "HD", 6,
                  value => value.startsWith("http") ? value : `https://www.dailymotion.com/embed/video/${value}`),
              ]
            : requestedQuality === "480p"
              ? [
                  () => resolveMediaFire("FRLowQ", "MediaFire", "SD", 26),
                  () => resolveDirectDeep(String(epData.OKLink || ""), "OK.ru", "SD", 5,
                    value => value.startsWith("http") ? value : `https://ok.ru/videoembed/${value}`),
                ]
              : [];
      for (const resolve of targetCandidates) {
        const source = await resolve().catch(() => null);
        if (source && providerQualityTier(source.quality) === requestedQuality) return [source];
      }
      return [];
    }

    const sources: UnifiedSource[] = [];

    // ── FileMoon (FDLink) → HLS مباشر → مشغّل داخلي بدون إعلانات ──
    // Start this extraction while MediaFire links are being resolved below.
    // FileMoon is the slowest AF branch on a cold cache.
    const fdLink = String(epData.FDLink || "").trim();
    const filemoonTask = fdLink
      ? (async (): Promise<UnifiedSource | null> => {
          const filemoonUrl = `https://filemoon.sx/e/${fdLink}`;
          try {
            const extracted = await extractVideoDeep(filemoonUrl, filemoonUrl);
            if (extracted?.url) {
              const proxyUrl = `/api/anime/hls-proxy?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(filemoonUrl)}`;
              return {
                name: "فايل مون · 1080p", url: filemoonUrl, quality: "FHD",
                qualityRank: 30, site: "animeify", directUrl: proxyUrl, directType: "hls",
              };
            }
            // AF fallback: FileMoon extraction failed → iframe only.
            return {
              name: "فايل مون · embed", url: filemoonUrl, quality: "HD",
              qualityRank: 8, site: "animeify", directUrl: filemoonUrl, isEmbed: true,
            };
          } catch { return null; }
        })()
      : Promise.resolve(null);

    // ── MediaFire MP4 (FRFhdQ=1080p, FRLink=720p, FRLowQ=480p) → مشغّل داخلي مباشر ──
    const mfSlots = [
      { key: "FRFhdQ", label: "ميديافاير · FHD", quality: "FHD", qualityRank: 29 },
      { key: "FRLink",  label: "ميديافاير · HD",  quality: "HD",  qualityRank: 28 },
      { key: "FRLowQ", label: "ميديافاير · SD",  quality: "SD",  qualityRank: 26  },
    ] as const;

    await Promise.all(mfSlots.map(async ({ key, label, quality, qualityRank }) => {
      const serverId = String((epData as any)[key] || "").trim();
      if (!serverId) return;
      const directMp4 = await extractMediafireDirect(serverId);
      if (!directMp4) return;
      const proxyUrl = `/api/anime/video-proxy?url=${encodeURIComponent(directMp4)}&ref=https://www.mediafire.com/`;
      sources.push({
        name: label,
        url: directMp4,
        quality,
        qualityRank,
        site: "animeify",
        directUrl: proxyUrl,
        directType: "mp4",
      });
    }));

    const filemoonSource = await filemoonTask;
    if (filemoonSource) sources.push(filemoonSource);

    // ── SendVid (SVLink) → embed iframe ──────────────────────────────────────
    // ⚠️ sendvid.com يُصدر MP4 موقَّعاً بـ IP+TTL-4h، لكن SRC_TTL=6h
    //    → لا نخزّن الرابط الموقَّع في الكاش؛ نستخدم embed URL مستقر بدلاً منه
    const svLink = String(epData.SVLink || "").trim();
    if (svLink) {
      const sendvidUrl = `https://sendvid.com/embed/${svLink}`;
      sources.push({
        name: "سيندفيد · HD",
        url: sendvidUrl,
        quality: "HD",
        qualityRank: 22,
        site: "animeify",
        directUrl: sendvidUrl,
        isEmbed: true,
      });
    }

    // ── Mega.nz embed (MALink) — يدعم عدة صيغ ──
    // الصيغ الممكنة: "fileId!key" | "fileId#key" | "https://mega.nz/embed/fileId#key"
    //               | "https://mega.nz/file/fileId#key" | "fileId" (بدون مفتاح)
    const maLinkRaw = String(epData.MALink || "").trim();
    if (maLinkRaw) {
      let embedUrl: string | null = null;

      if (maLinkRaw.startsWith("https://mega.nz/embed/") || maLinkRaw.startsWith("https://mega.co.nz/embed/")) {
        // صيغة كاملة جاهزة
        embedUrl = maLinkRaw;
      } else if (maLinkRaw.startsWith("https://mega.nz/") || maLinkRaw.startsWith("https://mega.co.nz/")) {
        // رابط عادي → حوّله لـ embed
        const u = new URL(maLinkRaw);
        const pathParts = u.pathname.split("/").filter(Boolean); // ["file","fileId"] أو ["embed","fileId"]
        const fileId = pathParts[pathParts.length - 1];
        const key    = u.hash.replace(/^#/, "");
        if (fileId) embedUrl = key ? `https://mega.nz/embed/${fileId}#${key}` : `https://mega.nz/embed/${fileId}`;
      } else if (maLinkRaw.includes("!")) {
        // صيغة "fileId!key"
        const bang   = maLinkRaw.indexOf("!");
        const fileId = maLinkRaw.slice(0, bang);
        const key    = maLinkRaw.slice(bang + 1);
        if (fileId) embedUrl = key ? `https://mega.nz/embed/${fileId}#${key}` : `https://mega.nz/embed/${fileId}`;
      } else if (maLinkRaw.includes("#")) {
        // صيغة "fileId#key"
        const hash   = maLinkRaw.indexOf("#");
        const fileId = maLinkRaw.slice(0, hash);
        const key    = maLinkRaw.slice(hash + 1);
        if (fileId) embedUrl = key ? `https://mega.nz/embed/${fileId}#${key}` : `https://mega.nz/embed/${fileId}`;
      } else if (maLinkRaw.length > 4) {
        // مجرد fileId بدون مفتاح
        embedUrl = `https://mega.nz/embed/${maLinkRaw}`;
      }

      if (embedUrl) {
        // تحقق سريع: Mega API ترجع [-9] إذا الملف محذوف
        let megaOk = true;
        try {
          const u2      = new URL(embedUrl);
          const pathSeg = u2.pathname.split("/").filter(Boolean);
          const fileId  = pathSeg[pathSeg.length - 1];
          const megaCheck = await fetch("https://g.api.mega.co.nz/cs?id=0", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify([{ a: "g", p: fileId }]),
            signal: AbortSignal.timeout(5000),
          });
          const megaData = await megaCheck.json();
          megaOk = !(Array.isArray(megaData) && megaData[0] === -9);
        } catch { megaOk = true; }

        if (megaOk) {
          sources.push({
            name: "ميغا · embed",
            url: embedUrl,
            quality: "HD",
            qualityRank: 8,
            site: "animeify",
            directUrl: embedUrl,
            isEmbed: true,
          });
        }
      }
    }

    /*
     * The remaining AF providers are independent. They used to run in a
     * serial tail after FileMoon/MediaFire, so an unavailable OK/VK page
     * delayed every later result. Start all branches together; the final
     * quality sort keeps the picker deterministic.
     */
    await Promise.allSettled([
      // ── SFLink → filemoon.sx أولاً (strwish.com محجوب من VPS — 452 bytes) ──
      //   نفس الـ ID يعمل على filemoon.sx (extractVideoDeep يدعمها عبر cfProxy)
      (async () => {
        const sfLink = String(epData.SFLink || "").trim();
        if (!sfLink) return;
        const sfCandidates = sfLink.startsWith("http")
          ? [sfLink]
          : [`https://filemoon.sx/e/${sfLink}`, `https://strwish.com/e/${sfLink}`];
        for (const sfUrl of sfCandidates) {
          try {
            const extracted = await extractVideoDeep(sfUrl, sfUrl);
            if (extracted?.url) {
              const proxyUrl = extracted.url.includes(".m3u8")
                ? `/api/anime/hls-proxy?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(sfUrl)}`
                : `/api/anime/video-proxy?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(sfUrl)}`;
              sources.push({
                name: "فايل مون SF · HD",
                url: sfUrl,
                quality: "HD",
                qualityRank: 27,
                site: "animeify",
                directUrl: proxyUrl,
                directType: extracted.url.includes(".m3u8") ? "hls" : "mp4",
              });
              break;
            }
          } catch {}
        }
      })(),

      // ── GDLink (Google Drive) → MP4 مباشر ──
      (async () => {
        const gdLink = String(epData.GDLink || "").trim();
        if (!gdLink) return;
        try {
          let gdId = gdLink;
          if (gdLink.startsWith("http")) {
            gdId = new URL(gdLink).searchParams.get("id") ||
                   gdLink.match(/\/d\/([^/?#]+)/)?.[1] ||
                   gdLink;
          }
          if (gdId) {
            const gdDownload = `https://drive.google.com/uc?export=download&confirm=t&id=${gdId}`;
            const proxyUrl = `/api/anime/video-proxy?url=${encodeURIComponent(gdDownload)}&ref=https://drive.google.com/`;
            sources.push({
              name: "جوجل درايف · HD",
              url: gdDownload,
              quality: "HD",
              qualityRank: 26,
              site: "animeify",
              directUrl: proxyUrl,
              directType: "mp4",
            });
          }
        } catch {}
      })(),

      // ── OKLink (OK.ru) — جودة متوسطة لكن مستقرة ──
      (async () => {
        const okLink = String(epData.OKLink || "").trim();
        if (!okLink) return;
        try {
          const okUrl = okLink.startsWith("http") ? okLink : `https://ok.ru/videoembed/${okLink}`;
          const extracted = await extractVideoDeep(okUrl, okUrl);
          if (extracted?.url) {
            const proxyUrl = `/api/anime/video-proxy?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(okUrl)}`;
            sources.push({
              name: "OK.ru · SD",
              url: okUrl,
              quality: "SD",
              qualityRank: 5,
              site: "animeify",
              directUrl: proxyUrl,
              directType: "mp4",
            });
          }
        } catch {}
      })(),

      // ── VKLink (VK Video) — مشاركة مباشرة ──
      (async () => {
        const vkLink = String(epData.VKLink || "").trim();
        if (!vkLink) return;
        try {
          const vkUrl = vkLink.startsWith("http") ? vkLink : `https://vk.com/video_ext.php?${vkLink}`;
          const extracted = await extractVideoDeep(vkUrl, vkUrl);
          if (extracted?.url) {
            const proxyUrl = `/api/anime/video-proxy?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(vkUrl)}`;
            sources.push({
              name: "VK Video · HD",
              url: vkUrl,
              quality: "HD",
              qualityRank: 7,
              site: "animeify",
              directUrl: proxyUrl,
              directType: "mp4",
            });
          }
        } catch {}
      })(),

      // ── DELink (Dailymotion) — جودة متوسطة ──
      (async () => {
        const deLink = String(epData.DELink || "").trim();
        if (!deLink) return;
        try {
          const deUrl = deLink.startsWith("http") ? deLink : `https://www.dailymotion.com/embed/video/${deLink}`;
          const extracted = await extractVideoDeep(deUrl, deUrl);
          if (extracted?.url) {
            const proxyUrl = `/api/anime/video-proxy?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(deUrl)}`;
            sources.push({
              name: "Dailymotion · HD",
              url: deUrl,
              quality: "HD",
              qualityRank: 6,
              site: "animeify",
              directUrl: proxyUrl,
              directType: "mp4",
            });
          }
        } catch {}
      })(),
    ]);

    sources.sort((a, b) => b.qualityRank - a.qualityRank || a.name.localeCompare(b.name));

    return sources;
  } catch { return []; }
}

/** Share one AF lookup between the stream picker and background downloads. */
async function getAnimeifySources(
  title: string,
  english: string | null,
  ep: number,
  variants: string[] = [],
  availabilityOnly = false,
  catalogHint?: CatalogEpisodeHint | null,
  requestedQuality?: ProviderQualityTier | null,
): Promise<UnifiedSource[]> {
  const key = `animeify:${catalogHint?.providerTitleId || normalize(english || title).replace(/\s+/g, "-")}:${ep}:${availabilityOnly ? "availability" : `playback:${requestedQuality || "any"}`}`;
  const active = _animeifyInFlight.get(key);
  if (active) return active;
  const promise = getAnimeifySourcesUncached(title, english, ep, variants, availabilityOnly, catalogHint, requestedQuality);
  _animeifyInFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    if (_animeifyInFlight.get(key) === promise) _animeifyInFlight.delete(key);
  }
}


//  Domain: akwam.it (Laravel-based, JS player — video loads via JS)
//  Flow: /search?q={q} → /series/{id}/{slug} → /episode/{id}/{slug}/الحلقة-{N}
//  NOTE: since video loads via JavaScript, we return the episode page URL as isEmbed
//        so the user's browser iframe runs the JS and shows the video player.
// ════════════════════════════════════════════════════════════════════
const AKOAM_BASE = "https://akwam.it";
const AKOAM_HDRS: Record<string, string> = { ...BASE_HDRS, Referer: AKOAM_BASE + "/" };

const akoamSeriesCache = new Map<string, { url: string | null; ts: number }>();
const akoamSrcCache    = new Map<string, { sources: UnifiedSource[]; ts: number }>();

async function akoamFetch(url: string, timeoutMs = 10000): Promise<string | null> {
  try {
    const r = await fetch(url, { headers: AKOAM_HDRS, signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
    if (r.ok) {
      const t = await r.text();
      if (t.length > 200 && !isCloudflareBlock(t)) return t;
    }
  } catch { /* fall through */ }
  return cfProxyGet(url, AKOAM_BASE + "/", timeoutMs + 3000).catch(() => null);
}

/** بحث عن سيريال في akwam.it — يُرجع رابط صفحة /series/{id}/{slug} */
async function searchAkoam(query: string): Promise<string | null> {
  // akwam.it يستخدم /search?q= وليس /?s=
  const html = await akoamFetch(`${AKOAM_BASE}/search?q=${encodeURIComponent(query)}`);
  if (!html) return null;
  const candidates: Array<{ url: string; score: number; rank: number }> = [];
  let rank = 0;
  // نمط الروابط: /series/{numeric-id}/{arabic-or-latin-slug}
  const seen = new Set<string>();
  for (const m of html.matchAll(/href="(https?:\/\/akwam\.it\/series\/(\d+)\/([^"/#?]+))"[^>]*/gi)) {
    const url = m[1];
    if (seen.has(url)) continue;
    seen.add(url);
    const rawSlug = m[3];
    const slug = decodeURIComponent(rawSlug).replace(/-/g, " ");
    // المقارنة الأساسية بين الأحرف اللاتينية في الـ slug والـ query
    const latinInSlug = slug.replace(/[^\x00-\x7F]+/g, " ").trim(); // نستخرج الأجزاء اللاتينية فقط
    const slugNoSeason = slug.replace(/\u0627\u0644\u0645\u0648\u0633\u0645.*$/u, "").trim();
    const score = Math.max(
      similarity(slug, query),
      asciiSimilarity(rawSlug, query),
      similarity(latinInSlug, query),
      similarity(slugNoSeason, query),
      asciiSimilarity(latinInSlug, query),
    );
    // نقبل أي نتيجة أرجعها الموقع بدون threshold — الموقع هو من أجرى المطابقة
    candidates.push({ url, score, rank: rank++ });
  }
  if (!candidates.length) return null;
  // نُفضّل النتيجة ذات highest score، وإذا تعادلوا نُفضّل الأعلى في الصفحة (rank أصغر)
  candidates.sort((a, b) => b.score - a.score || a.rank - b.rank);
  // نقبل أي نتيجة أرجعها الموقع (score > 0 أو rank = 0)
  return candidates[0] ? candidates[0].url : null;
}

async function getAkoamSources(
  title: string, english: string | null, ep: number,
): Promise<UnifiedSource[]> {
  const ck = "akoam:" + (title + "|" + (english ?? "")).toLowerCase() + ":" + ep;
  const hit = akoamSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;

  try {
    const sCk = "akoam:s:" + (english ?? title).toLowerCase();
    let seriesUrl = akoamSeriesCache.get(sCk)?.url;
    if (seriesUrl === undefined) {
      for (const q of [...new Set([english, title].filter(Boolean) as string[])]) {
        seriesUrl = await searchAkoam(q);
        console.log(`[akoam] search "${q}" → ${seriesUrl ?? "null"}`);
        if (seriesUrl) break;
      }
      akoamSeriesCache.set(sCk, { url: seriesUrl ?? null, ts: Date.now() });
    }
    if (!seriesUrl) { akoamSrcCache.set(ck, { sources: [], ts: Date.now() }); console.log("[akoam] no series URL found"); return []; }

    const seriesHtml = await akoamFetch(seriesUrl, 12000);
    console.log(`[akoam] series page len=${seriesHtml?.length ?? 0}`);
    if (!seriesHtml) { akoamSrcCache.set(ck, { sources: [], ts: Date.now() }); return []; }

    // نمط روابط الحلقات: /episode/{id}/{series-slug}/الحلقة-{N}
    const epStr = String(ep);
    let epUrl: string | null = null;
    const EP_WORD = "\u0627\u0644\u062d\u0644\u0642\u0629"; // "الحلقة" literal
    const seenLinks = new Set<string>();
    let linkCount = 0;
    for (const m of seriesHtml.matchAll(/href="(https?:\/\/akwam\.it\/episode\/\d+\/[^"#?]+)"/gi)) {
      const link = m[1];
      if (seenLinks.has(link)) continue;
      seenLinks.add(link);
      linkCount++;
      try {
        const decoded = decodeURIComponent(link);
        const ep1 = EP_WORD + "-" + epStr;
        const ep0 = EP_WORD + "-0" + epStr;
        // بحث مبسّط: هل ينتهي الرابط بـ "الحلقة-N" حرفياً؟
        if (decoded.endsWith("/" + ep1) || decoded.endsWith("/" + ep0)) {
          epUrl = link; break;
        }
      } catch { /* skip */ }
    }
    console.log(`[akoam] ep${ep} search: ${linkCount} links checked, found=${epUrl !== null}`);
    if (epUrl) console.log("[akoam] epUrl:", epUrl);

    if (!epUrl) { akoamSrcCache.set(ck, { sources: [], ts: Date.now() }); return []; }

    // استخراج رابط الفيديو مباشرة عبر Playwright (hopxBrowserExtract)
    // صفحة الحلقة تحمّل الفيديو عبر JS — المتصفح يعترض طلبات .m3u8 ويُعيدها مباشرة
    const browserVideo = await hopxBrowserExtract(epUrl, AKOAM_BASE + "/", 25_000);
    if (browserVideo?.url.startsWith("http")) {
      console.log(`[akoam] browser-extract → ${browserVideo.url.slice(0, 80)}`);
      const akRef = encodeURIComponent(epUrl);
      const directUrl = browserVideo.type === "hls"
        ? `/api/anime/hls-proxy?url=${encodeURIComponent(browserVideo.url)}&ref=${akRef}`
        : `/api/anime/video-proxy?url=${encodeURIComponent(browserVideo.url)}&ref=${akRef}`;
      const sources: UnifiedSource[] = [{
        name: "أكوام",
        url: browserVideo.url,
        quality: "HD",
        qualityRank: 8,
        site: "akoam",
        directUrl,
        directType: browserVideo.type,
      }];
      akoamSrcCache.set(ck, { sources, ts: Date.now() });
      return sources;
    }

    // fallback: إذا لم يُتح Playwright — نُرجع رابط الصفحة كـ isEmbed
    // (أكوام يحجب الـ iframe لكن على الأقل يظهر المصدر)
    console.warn("[akoam] browser-extract failed, falling back to isEmbed");
    const sources: UnifiedSource[] = [{
      name: "أكوام",
      url: epUrl, quality: "HD", qualityRank: 8, site: "akoam",
      isEmbed: true,
    }];

    akoamSrcCache.set(ck, { sources, ts: Date.now() });
    return sources;
  } catch (e: any) {
    console.warn("[akoam]", e?.message ?? e);
    akoamSrcCache.set(ck, { sources: [], ts: Date.now() });
    return [];
  }
}


//  API: GET /api/watch?anilistId={id}&ep={ep}
//  Returns sources from cdn.momentoai.dev CDN via kawaiianime.cc API
//  AniList ID used directly — no slug lookup needed
// ════════════════════════════════════════════════════════════════════
// الدومين الجديد (kawaii-anime.com → kawaiianime.cc، CDN: cdn.momentoai.dev).
// KW أبقى نفس API على أكثر من نطاق أثناء تدوير الدومين؛ نحتفظ بها كـ
// fallback حتى لا تفشل كل الحلقات إذا تعطل alias واحد أو أعاد 5xx.
const KAWAII_BASE = "https://kawaiianime.cc";
// kawaii-anime.com & www.kawaii-anime.com now 308-redirect back to kawaiianime.cc;
// keep only distinct active origins here to avoid duplicate requests & false timeouts.
const KAWAII_API_BASES = [
  KAWAII_BASE,
] as const;
const kawaiiApiResolver = createKawaiiApiResolver();
const KAWAII_CDN_HOSTS = new Set([
  "cdn.momentoai.dev",
  "video.kawaii-anime.com",
  "cdn.mewstream.buzz",
  // Kawaii rotates among these exact krussdomi media hosts.
  "hls.krussdomi.com",
  "bl.krussdomi.com",
  // Kawaii rotated /api/miruro HLS responses to this unsigned CDN host.
  "cdn.imgnex.top",
  // Kawaii currently serves some episodes through its rotating Watching CDN.
  // The URL is still signed and is returned by the trusted Kawaii API.
  "cdn.watching.onl",
  "cdn.kryntal.top",
  "fetch.nexabloom.top",
  "fetch1.nexabloom.top",
]);

type SkipInterval = { start: number; end: number };
type SkipTimes = { intro: SkipInterval | null; outro: SkipInterval | null };
type SkipTimesCacheEntry = {
  value: SkipTimes;
  checkedIntro: boolean;
  checkedOutro: boolean;
  expiresAt: number;
  retryIntroAt?: number;
  retryOutroAt?: number;
};
type SkipNeeds = { intro: boolean; outro: boolean };

const SKIP_TIMES_CACHE = new Map<string, SkipTimesCacheEntry>();
const SKIP_TIMES_INFLIGHT = new Map<string, Promise<SkipTimesCacheEntry>>();
const SKIP_MAL_ID_CACHE = new Map<number, { malId: number | null; expiresAt: number }>();
const SKIP_MAL_ID_INFLIGHT = new Map<number, Promise<number | null>>();
const SKIP_TIMES_CACHE_MAX = 2_000;
const SKIP_MAL_ID_CACHE_MAX = 2_000;
const SKIP_TIMES_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
const SKIP_TIMES_FAILURE_TTL_MS = 60 * 1_000;

function normalizeSkipInterval(value: unknown): SkipInterval | null {
  if (!value || typeof value !== "object") return null;
  const outer = value as Record<string, unknown>;
  const nestedValue = outer.interval ?? outer.timestamps ?? outer.time ?? value;
  if (!nestedValue || typeof nestedValue !== "object") return null;
  const nested = nestedValue as Record<string, unknown>;
  const readNumber = (candidate: unknown): number | null => {
    if (typeof candidate !== "number" && typeof candidate !== "string") return null;
    if (typeof candidate === "string" && !candidate.trim()) return null;
    const number = Number(candidate);
    return Number.isFinite(number) ? number : null;
  };
  const start = readNumber(
    nested.start_time ?? nested.startTime ?? nested.start ?? nested.from
      ?? outer.start_time ?? outer.startTime ?? outer.start,
  );
  const end = readNumber(
    nested.end_time ?? nested.endTime ?? nested.end ?? nested.to
      ?? outer.end_time ?? outer.endTime ?? outer.end,
  );
  if (start === null || end === null || start < 0 || end <= 0 || end <= start) return null;
  return { start, end };
}

function getSkipResultTypes(result: any): string[] {
  const values = [
    result?.skip_type,
    result?.skipType,
    result?.type,
    result?.kind,
    result?.category,
    ...(Array.isArray(result?.types) ? result.types : []),
  ];
  return values.flatMap((value: unknown) => {
    if (typeof value === "string") return [value.toLowerCase().trim()];
    if (value && typeof value === "object") {
      const item = value as Record<string, unknown>;
      return [item.name, item.type, item.id]
        .filter((part): part is string => typeof part === "string")
        .map(part => part.toLowerCase().trim());
    }
    return [];
  });
}

function skipResultHasType(result: any, aliases: Set<string>): boolean {
  return getSkipResultTypes(result).some(type =>
    aliases.has(type) || type.split(/[\s_-]+/).some(part => aliases.has(part)),
  );
}

function parseAniSkipPayload(payload: any): SkipTimes {
  const value: SkipTimes = { intro: null, outro: null };
  const results = Array.isArray(payload?.results) ? payload.results : [];
  for (const result of results) {
    const interval = normalizeSkipInterval(result);
    if (!interval) continue;
    if (!value.intro && skipResultHasType(result, new Set(["op", "opening", "intro"]))) {
      value.intro = interval;
    }
    if (!value.outro && skipResultHasType(result, new Set(["ed", "ending", "outro"]))) {
      value.outro = interval;
    }
    if (value.intro && value.outro) break;
  }
  return value;
}

function parseKawaiiSkipPayload(payload: any): SkipTimes {
  const data = payload?.data && typeof payload.data === "object"
    ? { ...payload, ...payload.data }
    : payload;
  const nested = data?.skipTimes ?? data?.skip_times ?? {};
  return {
    intro: normalizeSkipInterval(
      data?.intro ?? data?.opening ?? data?.op ?? data?.skipIntro
        ?? nested?.intro ?? nested?.opening ?? nested?.op,
    ),
    outro: normalizeSkipInterval(
      data?.outro ?? data?.ending ?? data?.ed ?? data?.skipOutro
        ?? nested?.outro ?? nested?.ending ?? nested?.ed,
    ),
  };
}

async function getMalIdForAniList(anilistId: number): Promise<number | null> {
  const cached = SKIP_MAL_ID_CACHE.get(anilistId);
  if (cached && cached.expiresAt > Date.now()) return cached.malId;
  if (cached) SKIP_MAL_ID_CACHE.delete(anilistId);

  const pending = SKIP_MAL_ID_INFLIGHT.get(anilistId);
  if (pending) return pending;

  const work = (async () => {
    const body = {
      query: "query($id:Int){Media(id:$id){idMal}}",
      variables: { id: anilistId },
    };
    const response = await anilistFetchAndCache(body, metaHash(body), metaTtl(body));
    const rawMalId = response?.data?.Media?.idMal;
    const malId = Number.isSafeInteger(Number(rawMalId)) && Number(rawMalId) > 0
      ? Number(rawMalId)
      : null;
    SKIP_MAL_ID_CACHE.set(anilistId, {
      malId,
      expiresAt: Date.now() + (malId ? SKIP_TIMES_CACHE_TTL_MS : SKIP_TIMES_FAILURE_TTL_MS),
    });
    while (SKIP_MAL_ID_CACHE.size > SKIP_MAL_ID_CACHE_MAX) {
      const oldestId = SKIP_MAL_ID_CACHE.keys().next().value;
      if (oldestId === undefined) break;
      SKIP_MAL_ID_CACHE.delete(oldestId);
    }
    return malId;
  })().finally(() => {
    if (SKIP_MAL_ID_INFLIGHT.get(anilistId) === work) {
      SKIP_MAL_ID_INFLIGHT.delete(anilistId);
    }
  });
  SKIP_MAL_ID_INFLIGHT.set(anilistId, work);
  return work;
}

async function fetchAniSkipTimes(
  malId: number,
  episode: number,
  needs: SkipNeeds,
): Promise<{ ok: boolean; value: SkipTimes }> {
  const params = new URLSearchParams();
  if (needs.intro) params.append("types[]", "op");
  if (needs.outro) params.append("types[]", "ed");
  try {
    const response = await fetch(
      `https://api.aniskip.com/v1/skip-times/${malId}/${episode}?${params.toString()}`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8_000) },
    );
    const payload = await response.json().catch(() => null);
    // AniSkip may return a JSON `found:false` body with 404 for a genuine
    // no-result. Other non-success responses are provider failures, not absence.
    if (!payload || typeof payload !== "object" || (!response.ok && response.status !== 404)) {
      logger.warn({ provider: "aniskip", status: response.status }, "skip-times provider request failed");
      return { ok: false, value: { intro: null, outro: null } };
    }
    return { ok: true, value: parseAniSkipPayload(payload) };
  } catch {
    logger.warn({ provider: "aniskip" }, "skip-times provider request failed");
    return { ok: false, value: { intro: null, outro: null } };
  }
}

async function fetchKawaiiSkipTimes(
  anilistId: number,
  episode: number,
  needs: SkipNeeds,
): Promise<{ ok: boolean; value: SkipTimes }> {
  const urls = KAWAII_API_BASES.map(base => ({
    url: `${base}/api/miruro?anilistId=${anilistId}&ep=${episode}`,
    referer: `${base}/`,
  }));
  const responses = await Promise.all(urls.map(async ({ url, referer }) => {
    try {
      const response = await fetch(url, {
        headers: { ...BASE_HDRS, Accept: "application/json", Referer: referer },
        signal: AbortSignal.timeout(7_000),
      });
      if (!response.ok) return null;
      const payload = await response.json().catch(() => null);
      return payload && typeof payload === "object" ? parseKawaiiSkipPayload(payload) : null;
    } catch {
      return null;
    }
  }));
  const merged: SkipTimes = { intro: null, outro: null };
  for (const result of responses) {
    if (!result) continue;
    if (needs.intro && !merged.intro && result.intro) merged.intro = result.intro;
    if (needs.outro && !merged.outro && result.outro) merged.outro = result.outro;
  }
  const hadSuccessfulResponse = responses.some(result => result !== null);
  if (!hadSuccessfulResponse) {
    logger.warn({ provider: "kawaii" }, "skip-times fallback provider request failed");
  }
  return { ok: hadSuccessfulResponse, value: merged };
}

async function fetchMegaPlaySkipTimes(
  anilistId: number,
  episode: number,
  needs: SkipNeeds,
): Promise<{ ok: boolean; value: SkipTimes }> {
  try {
    const embedUrl = `https://megaplay.buzz/stream/ani/${anilistId}/${episode}/sub`;
    const page = await fetch(embedUrl, {
      headers: { ...BASE_HDRS, Referer: "https://hianimez.to/", Accept: "text/html" },
      signal: AbortSignal.timeout(7_000),
    });
    if (!page.ok) return { ok: false, value: { intro: null, outro: null } };
    const html = await page.text();
    const fileId = html.match(/data-id\s*=\s*["']([^"']+)["']/i)?.[1]
      || html.match(/["']data-id["']\s*:\s*["']([^"']+)["']/i)?.[1];
    if (!fileId) return { ok: true, value: { intro: null, outro: null } };
    const srcRes = await fetch(
      `https://megaplay.buzz/stream/getSources?id=${encodeURIComponent(fileId)}`,
      {
        headers: {
          ...BASE_HDRS,
          Referer: embedUrl,
          "X-Requested-With": "XMLHttpRequest",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(7_000),
      },
    );
    if (!srcRes.ok) return { ok: false, value: { intro: null, outro: null } };
    const data = await srcRes.json().catch(() => null) as any;
    if (!data || typeof data !== "object") return { ok: false, value: { intro: null, outro: null } };
    return {
      ok: true,
      value: {
        intro: needs.intro ? normalizeSkipInterval(data.intro) : null,
        outro: needs.outro ? normalizeSkipInterval(data.outro) : null,
      },
    };
  } catch {
    return { ok: false, value: { intro: null, outro: null } };
  }
}

async function fetchAniZipSkipTimes(
  anilistId: number,
  episode: number,
  needs: SkipNeeds,
): Promise<{ ok: boolean; value: SkipTimes }> {
  try {
    const response = await fetch(
      `https://api.anizip.moe/mappings?anilist_id=${anilistId}`,
      { headers: { ...BASE_HDRS, Accept: "application/json" }, signal: AbortSignal.timeout(6_000) },
    );
    if (!response.ok) return { ok: false, value: { intro: null, outro: null } };
    const mapping = await response.json().catch(() => null) as any;
    const epData = mapping?.episodes?.[String(episode)];
    if (!epData || typeof epData !== "object") return { ok: true, value: { intro: null, outro: null } };
    return {
      ok: true,
      value: {
        intro: needs.intro ? normalizeSkipInterval(epData.intro) : null,
        outro: needs.outro ? normalizeSkipInterval(epData.outro) : null,
      },
    };
  } catch {
    return { ok: false, value: { intro: null, outro: null } };
  }
}

const SKIP_TIMES_FALLBACK_PROVIDERS: Array<{
  name: string;
  fetch: (anilistId: number, episode: number, needs: SkipNeeds) =>
    Promise<{ ok: boolean; value: SkipTimes }>;
}> = [
  { name: "kawaii", fetch: fetchKawaiiSkipTimes },
  { name: "megaplay", fetch: fetchMegaPlaySkipTimes },
  { name: "anizip", fetch: fetchAniZipSkipTimes },
];

function getSkipTimesCacheEntry(key: string): SkipTimesCacheEntry | null {
  const entry = SKIP_TIMES_CACHE.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    SKIP_TIMES_CACHE.delete(key);
    return null;
  }
  SKIP_TIMES_CACHE.delete(key);
  SKIP_TIMES_CACHE.set(key, entry);
  return entry;
}

function setSkipTimesCacheEntry(key: string, entry: SkipTimesCacheEntry): void {
  SKIP_TIMES_CACHE.delete(key);
  SKIP_TIMES_CACHE.set(key, entry);
  while (SKIP_TIMES_CACHE.size > SKIP_TIMES_CACHE_MAX) {
    const oldestKey = SKIP_TIMES_CACHE.keys().next().value;
    if (oldestKey === undefined) break;
    SKIP_TIMES_CACHE.delete(oldestKey);
  }
}

async function resolveCachedSkipTimes(
  cacheKey: string,
  anilistId: number,
  malId: number | null,
  episode: number,
  requested: SkipNeeds,
): Promise<SkipTimesCacheEntry> {
  const existing = getSkipTimesCacheEntry(cacheKey);
  const now = Date.now();
  const needs: SkipNeeds = {
    intro: requested.intro && !existing?.checkedIntro
      && !(existing?.retryIntroAt && existing.retryIntroAt > now),
    outro: requested.outro && !existing?.checkedOutro
      && !(existing?.retryOutroAt && existing.retryOutroAt > now),
  };
  const empty: SkipTimesCacheEntry = {
    value: { intro: null, outro: null },
    checkedIntro: false,
    checkedOutro: false,
    expiresAt: now + SKIP_TIMES_CACHE_TTL_MS,
  };
  const current: SkipTimesCacheEntry = existing ?? empty;
  if (!needs.intro && !needs.outro) {
    return current;
  }

  let next: SkipTimesCacheEntry = {
    ...current,
    value: { ...current.value },
  };
  let unresolved: SkipNeeds = { ...needs };
  let aniSkipChecked = !malId;
  if (malId) {
    const aniskip = await fetchAniSkipTimes(malId, episode, unresolved);
    if (aniskip.ok) {
      aniSkipChecked = true;
      if (unresolved.intro && aniskip.value.intro) {
        next.value.intro = aniskip.value.intro;
        next.checkedIntro = true;
      }
      if (unresolved.outro && aniskip.value.outro) {
        next.value.outro = aniskip.value.outro;
        next.checkedOutro = true;
      }
      unresolved = {
        intro: unresolved.intro && !aniskip.value.intro,
        outro: unresolved.outro && !aniskip.value.outro,
      };
    }
  }

  let hadFallbackSuccess = false;
  for (const provider of SKIP_TIMES_FALLBACK_PROVIDERS) {
    if (!unresolved.intro && !unresolved.outro) break;
    const result = await provider.fetch(anilistId, episode, unresolved);
    if (!result.ok) continue;
    hadFallbackSuccess = true;
    if (unresolved.intro && result.value.intro) {
      next.value.intro = result.value.intro;
      next.checkedIntro = true;
      unresolved.intro = false;
    }
    if (unresolved.outro && result.value.outro) {
      next.value.outro = result.value.outro;
      next.checkedOutro = true;
      unresolved.outro = false;
    }
  }
  if (aniSkipChecked && hadFallbackSuccess) {
    if (needs.intro) next.checkedIntro = true;
    if (needs.outro) next.checkedOutro = true;
  }

  const resolvedAt = Date.now();
  next.expiresAt = resolvedAt + SKIP_TIMES_CACHE_TTL_MS;
  if (needs.intro) {
    next.retryIntroAt = next.checkedIntro ? undefined : resolvedAt + SKIP_TIMES_FAILURE_TTL_MS;
  }
  if (needs.outro) {
    next.retryOutroAt = next.checkedOutro ? undefined : resolvedAt + SKIP_TIMES_FAILURE_TTL_MS;
  }
  setSkipTimesCacheEntry(cacheKey, next);
  return next;
}

async function getCachedSkipTimes(
  cacheKey: string,
  anilistId: number,
  malId: number | null,
  episode: number,
  requested: SkipNeeds,
): Promise<SkipTimesCacheEntry> {
  const cached = getSkipTimesCacheEntry(cacheKey);
  if (
    cached
    && (!requested.intro || cached.checkedIntro)
    && (!requested.outro || cached.checkedOutro)
  ) return cached;
  const now = Date.now();
  const canResolveIntro = requested.intro && !cached?.checkedIntro
    && !(cached?.retryIntroAt && cached.retryIntroAt > now);
  const canResolveOutro = requested.outro && !cached?.checkedOutro
    && !(cached?.retryOutroAt && cached.retryOutroAt > now);
  if (!canResolveIntro && !canResolveOutro) return cached ?? {
    value: { intro: null, outro: null },
    checkedIntro: false,
    checkedOutro: false,
    expiresAt: now + SKIP_TIMES_CACHE_TTL_MS,
  };

  const inFlight = SKIP_TIMES_INFLIGHT.get(cacheKey);
  if (inFlight) {
    await inFlight;
    return getCachedSkipTimes(cacheKey, anilistId, malId, episode, requested);
  }

  const work = resolveCachedSkipTimes(cacheKey, anilistId, malId, episode, requested)
    .finally(() => SKIP_TIMES_INFLIGHT.delete(cacheKey));
  SKIP_TIMES_INFLIGHT.set(cacheKey, work);
  return work;
}

function kawaiiQualityRank(value: unknown): number {
  const text = String(value || "").toLowerCase();
  const m = text.match(/(?:^|[^0-9])(2160|1440|1080|720|480|360)(?:p)?(?:[^0-9]|$)/);
  const height = m ? Number(m[1]) : 0;
  if (height >= 1080 || /\bfhd\b|\bfull[ ._-]*hd\b/.test(text)) return 20;
  if (height >= 720 || /\bhd\b/.test(text)) return 14;
  if (height >= 480) return 10;
  return 6;
}

/* Kawaii sometimes labels an adaptive HLS master as "auto". Availability
   advertises the first adaptive row as 1080p, so playback must use the same
   tier or the requested 1080p row is filtered out for mobile only. */
function kawaiiSourceQuality(value: unknown, index: number): string {
  const text = String(value || "").trim().toLowerCase();
  if (/(?:2160|1440|1080)\s*p?|fhd|full[ ._-]*hd/.test(text)) return "1080p";
  if (/(?:720)\s*p?|(?<!f)\bhd\b/.test(text)) return "720p";
  if (/(?:480)\s*p?/.test(text)) return "480p";
  if (/(?:360)\s*p?|sd/.test(text)) return "360p";
  return index === 0 ? "1080p" : "720p";
}

/**
 * Kawaii rotates the hostname used for signed media URLs. Keep the explicit
 * hosts for compatibility, but also accept a rotated Kawaii subdomain or a
 * CDN-shaped hostname carrying Kawaii's md5+expiry signature. The URL still
 * has to be HTTPS and must come from the trusted Kawaii API response.
 */
function isTrustedKawaiiCdnUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl, KAWAII_BASE);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) return false;
    const host = parsed.hostname.toLowerCase();
    if (
      KAWAII_CDN_HOSTS.has(host) ||
      host.endsWith(".kawaii-anime.com") ||
      host.endsWith(".momentoai.dev") ||
      host === "mewstream.buzz" ||
      host.endsWith(".mewstream.buzz") ||
      host === "nexabloom.top" ||
      host.endsWith(".nexabloom.top") ||
      host === "krussdomi.com" ||
      host.endsWith(".krussdomi.com") ||
      host.endsWith(".imgnex.top") ||
      host.endsWith(".watching.onl") ||
      host.endsWith(".kryntal.top")
    ) return true;

    const signed = parsed.searchParams.has("md5") && (
      parsed.searchParams.has("expires") ||
      parsed.searchParams.has("expire") ||
      parsed.searchParams.has("exp") ||
      parsed.searchParams.has("validto")
    );
    return signed && /^(cdn|video)([.-][a-z0-9-]+)*\./i.test(host);
  } catch {
    return false;
  }
}

function isUsableKawaiiCache(
  cached: { sources: UnifiedSource[]; expiresAt: number; stale?: boolean } | null,
): cached is { sources: UnifiedSource[]; expiresAt: number; stale?: boolean } {
  // Kawaii media URLs are signed or short-lived. Use a cached row only while
  // its computed safe expiry still has a few minutes remaining.
  return !!cached &&
    !cached.stale &&
    cached.sources.length > 0 &&
    Number.isFinite(cached.expiresAt) &&
    cached.expiresAt - Date.now() > 3 * 60_000;
}

function rebuildKawaiiCachedSources(sources: UnifiedSource[]): UnifiedSource[] {
  return sources.map(source => {
    if (source.site !== "kawaii") return source;
    const cachedSource = source as UnifiedSource & {
      rawUrl?: string;
      headers?: Record<string, string>;
    };
    const rawUrl = String(cachedSource.rawUrl || "");
    if (!rawUrl || !isTrustedKawaiiCdnUrl(rawUrl)) return source;

    const host = new URL(rawUrl).hostname.toLowerCase();
    const referer =
      host === "krussdomi.com" || host.endsWith(".krussdomi.com")
        ? "https://krussdomi.com/"
        : host === "mewstream.buzz" || host.endsWith(".mewstream.buzz") || host === "nexabloom.top" || host.endsWith(".nexabloom.top")
          ? "https://megaplay.buzz/"
          : cachedSource.headers?.Referer || cachedSource.headers?.referer || `${KAWAII_BASE}/`;
    const isHls = source.directType === "hls" || kawaiiMediaIsHls(rawUrl);
    const path = isHls ? "/api/anime/hls-proxy" : "/api/anime/video-proxy";
    const proxyUrl = `${path}?url=${encodeURIComponent(rawUrl)}&ref=${encodeURIComponent(referer)}`;
    let origin = referer;
    try { origin = new URL(referer).origin; } catch {}
    return {
      ...source,
      url: proxyUrl,
      directUrl: proxyUrl,
      directType: isHls ? "hls" : "mp4",
      headers: { ...(cachedSource.headers || {}), Referer: referer, Origin: origin },
    } as UnifiedSource;
  });
}

async function getKawaiiAnimeSources(
  _title: string,
  _english: string | null,
  ep: number,
  anilistId?: number,
  availabilityOnly = false,
  parentSignal?: AbortSignal,
  traceId = "",
): Promise<UnifiedSource[]> {
  if (!anilistId) return [];
  try {
    type KawaiiApiData = {
      sources?: Array<{ url: string; quality?: string; isM3U8?: boolean; type?: string }>;
      subtitles?: Array<{ url: string; lang?: string; label?: string }>;
      headers?: Record<string, string>;
      intro?: { start: number; end: number };
      outro?: { start: number; end: number };
    };
    type KawaiiResolved = {
      data: KawaiiApiData;
      apiBase: string;
      trustedSources: NonNullable<KawaiiApiData["sources"]>;
    };
    const endpoints = KAWAII_API_BASES.map((base) => ({
      base,
      url: `${base}/api/miruro?anilistId=${anilistId}&ep=${ep}`,
    }));
    const attemptEvents: Array<{ outcome: string; status: number | null; host?: string }> = [];
    const untrustedMediaHosts = new Set<string>();
    let sawUntrustedMediaHost = false;
    let sawMalformedPayload = false;
    let sawValidEmptyPayload = false;
    const resolved = await kawaiiApiResolver.resolve<KawaiiResolved>({
      endpoints,
      headers: { ...BASE_HDRS, Accept: "application/json" },
      parentSignal,
      timeoutMs: availabilityOnly ? 5_000 : 6_000,
      budgetMs: availabilityOnly ? 7_500 : 14_000,
      maxRequests: availabilityOnly ? 2 : 3,
      validate: (candidate, base) => {
        const data = candidate as (KawaiiApiData & {
          data?: KawaiiApiData & { sources?: KawaiiApiData["sources"] };
        }) | null;
        const payload = data?.data && typeof data.data === "object"
          ? { ...data, ...data.data }
          : data;
        if (!payload || !Array.isArray(payload.sources)) {
          sawMalformedPayload = true;
          return null;
        }
        const rawSources = payload.sources;
        if (rawSources.length === 0) {
          sawValidEmptyPayload = true;
          return null;
        }
        const urlSources = rawSources.filter(source =>
          typeof source?.url === "string" && !!source.url.trim()
        );
        if (!urlSources.length) {
          sawMalformedPayload = true;
          return null;
        }
        const trustedSources = urlSources.flatMap(source => {
          if (typeof source?.url !== "string" || !source.url.trim()) return [];
          try {
            const url = new URL(source.url, base).toString();
            if (isTrustedKawaiiCdnUrl(url)) return [{ ...source, url }];
            untrustedMediaHosts.add(new URL(url).hostname.toLowerCase());
            return [];
          } catch {
            return [];
          }
        });
        if (trustedSources.length === 0) {
          sawUntrustedMediaHost = true;
        }
        if (!trustedSources.length) return null;
        return {
          data: { ...payload, sources: trustedSources },
          apiBase: base,
          trustedSources,
        };
      },
      onAttempt: event => {
        attemptEvents.push({
          outcome: typeof event.outcome === "string" ? event.outcome : "unknown",
          status: typeof event.status === "number" ? event.status : null,
          host: typeof event.base === "string" ? safeHost(event.base) : undefined,
        });
        tracePlayback(
          traceId,
          "kawaii-api",
          event.outcome,
          safeHost(event.base),
          event.elapsedMs,
          `status=${event.status} endpoint=${event.endpoint || "primary"}`,
        );
      },
    });
    if (!resolved) {
      const systemicFailure = attemptEvents.length > 0 && attemptEvents.every(({ outcome, status }) =>
        ["timeout", "budget_timeout", "network_error", "invalid_json"].includes(outcome || "") ||
        (outcome === "http_error" && status !== null && status >= 400 && status <= 599)
      );
      const malformedApiFailure = !sawValidEmptyPayload && sawMalformedPayload && attemptEvents.length > 0;
      const incidentContext = {
        anilistId,
        episode: ep,
        mediaHosts: [...untrustedMediaHosts].slice(0, 5),
      };
      if (sawUntrustedMediaHost) {
        notifyKawaiiIncident("untrusted_media_host", attemptEvents, incidentContext);
      } else if (systemicFailure || malformedApiFailure) {
        notifyKawaiiIncident("api_unavailable", attemptEvents, incidentContext);
      }
      return [];
    }
    markKawaiiRecovered();
    const { data, apiBase, trustedSources } = resolved.value;

    if (availabilityOnly) {
      return trustedSources.map((source, index) => {
        const label = kawaiiSourceQuality(source.quality, index);
        return {
          name: `كواي أنمي · ${label}`, url: "", quality: label,
          qualityRank: kawaiiQualityRank(label), site: "kawaii",
          verified: true,
        } as UnifiedSource;
      });
    }

    // Kawaii may return several labels. Match complete language tokens only;
    // the old includes("ar") misclassified labels such as "Spanish".
    const languageOf = (s: { lang?: string; label?: string }) =>
      `${s.lang || ""} ${s.label || ""}`.toLowerCase().trim();
    const isArabicSub = (s: { lang?: string; label?: string }) =>
      /(?:^|[\s_\-([])(?:ar|ara|arab|arabic|العربية|عربي)(?:$|[\s_\-])/.test(languageOf(s));
    const isEnglishSub = (s: { lang?: string; label?: string }) =>
      /(?:^|[\s_\-([])(?:en|eng|english|الإنجليزية|انجليزي)(?:$|[\s_\-])/.test(languageOf(s));
    const arEntry  = data.subtitles?.find(isArabicSub);
    const enEntry  = data.subtitles?.find(isEnglishSub);
    const rawSubUrl = arEntry?.url || enEntry?.url || data.subtitles?.find(s => !!s.url)?.url || undefined;

    // Always proxy the subtitle first. Use the provider-specific Referer from API headers
    // (or megaplay.buzz for mysubsplay/mewstream/nexabloom) so Cloudflare does not 403.
    let subHost = "";
    try { if (rawSubUrl) subHost = new URL(rawSubUrl, apiBase).hostname.toLowerCase(); } catch {}
    const kawaiiSubRef =
      data.headers?.Referer?.trim() ||
      data.headers?.referer?.trim() ||
      (subHost === "mysubsplay.com" ||
        subHost.endsWith(".mysubsplay.com") ||
        subHost === "mewstream.buzz" ||
        subHost.endsWith(".mewstream.buzz") ||
        subHost === "nexabloom.top" ||
        subHost.endsWith(".nexabloom.top")
        ? "https://megaplay.buzz/"
        : subHost === "krussdomi.com" || subHost.endsWith(".krussdomi.com")
          ? "https://krussdomi.com/"
          : apiBase + "/");
    const proxiedSubUrl = rawSubUrl
      ? `/api/anime/proxy-text?url=${encodeURIComponent(rawSubUrl)}&ref=${encodeURIComponent(kawaiiSubRef)}`
      : undefined;
    const kawaiiSubUrl = proxiedSubUrl
      ? arEntry
        ? proxiedSubUrl
        : `/api/anime/translate-vtt?url=${encodeURIComponent(proxiedSubUrl)}&from=en&to=ar`
      : undefined;
    const ad2SubUrl = !availabilityOnly
      ? await Promise.race([
          getAnime4up2ArSubUrl(_title, _english, ep, anilistId),
          new Promise<undefined>(r => setTimeout(() => r(undefined), 1200)),
        ])
      : undefined;
    const subtitleUrl = ad2SubUrl || kawaiiSubUrl;

    const subLangLabel = subtitleUrl ? "عربي" : null;

    // بيانات تخطي المقدمة/الخاتمة من API مباشرة
    const skipIntro = normalizeSkipInterval(data.intro) ?? undefined;
    const skipOutro = normalizeSkipInterval(data.outro) ?? undefined;

    /* Prefer the original MP4 when Kawaii returns both MP4 and HLS variants.
       Android can otherwise enter the source-fallback loop on an HLS row even
       though the same episode has a directly playable file. HLS remains in
       the list as a fallback when no MP4 is available. */
    const isKawaiiHls = (src: { url: string; isM3U8?: boolean; type?: string }) => {
      const type = String(src.type || "").toLowerCase();
      return src.isM3U8 === true
        || type === "hls"
        || type === "m3u8"
        || /\.m3u8(?:[?#]|$)/i.test(src.url)
        || /\/(?:hls|playlist)(?:\/|$)/i.test(src.url);
    };
    trustedSources.sort((a, b) => Number(isKawaiiHls(a)) - Number(isKawaiiHls(b)));

    // Kawaii can route newer episodes through another provider. For example,
    // Grand Blue S3 ep6 currently returns megaplay/mewstream and rejects the
    // Kawaii page as Referer (403); the API tells us the provider's Referer.
    // Keep the old Kawaii page as a fallback for legacy video.kawaii-anime.com
    // URLs where the API does not include headers.
    const apiReferer = data.headers?.Referer || data.headers?.referer;

    return trustedSources.map((src, index) => {
      // Kawaii has returned the HLS flag as a boolean, a string ("hls"/"m3u8"),
      // and occasionally omitted it while keeping the playlist-shaped URL.
      // If this is misclassified as MP4, mobile playback and the download
      // conversion path both use the wrong proxy.
      const sourceType = String(src.type || "").toLowerCase();
      const isHls =
        src.isM3U8 === true ||
        sourceType === "hls" ||
        sourceType === "m3u8" ||
        /\.m3u8(?:[?#]|$)/i.test(src.url) ||
        /\/(?:hls|playlist)(?:\/|$)/i.test(src.url);
      let sourceHost = "";
      try { sourceHost = new URL(src.url).hostname.toLowerCase(); } catch {}
      // The Kawaii API has briefly returned a stale top-level headers object
      // while rotating a source to Mewstream. The CDN host is authoritative:
      // Mewstream accepts Megaplay's Referer, not kawaiianime.cc.
      const kawaiiRefValue =
        sourceHost === "krussdomi.com" || sourceHost.endsWith(".krussdomi.com")
          ? "https://krussdomi.com/"
          : sourceHost === "mewstream.buzz" || sourceHost.endsWith(".mewstream.buzz") || sourceHost === "nexabloom.top" || sourceHost.endsWith(".nexabloom.top")
            ? "https://megaplay.buzz/"
            : apiReferer?.trim() || apiBase + "/";
      const kawaiiRef = encodeURIComponent(kawaiiRefValue);
      // Every Kawaii source goes through the VPS proxy so the provider-specific
      // Referer reaches both the manifest and its rewritten segments.
      const directUrl = isHls
        ? `/api/anime/hls-proxy?url=${encodeURIComponent(src.url)}&ref=${kawaiiRef}`
        : `/api/anime/video-proxy?url=${encodeURIComponent(src.url)}&ref=${kawaiiRef}`;
      const quality = kawaiiSourceQuality(src.quality, index);
      return {
        name: `كواي أنمي · ${quality}${subLangLabel ? ` · ${subLangLabel}` : ""}`,
        url: directUrl,
        quality,
        qualityRank: kawaiiQualityRank(quality),
        site: "kawaii",
        directUrl,
        directType: isHls ? "hls" : "mp4",
        rawUrl: src.url,
        corsOk: false,
         headers: {
           Referer: kawaiiRefValue,
           Origin: (() => {
             try { return new URL(kawaiiRefValue).origin; } catch { return kawaiiRefValue.replace(/\/$/, ""); }
           })(),
         },
        subtitleUrl,
        skipIntro,
        skipOutro,
        verified: true,
      } as UnifiedSource;
    });
  } catch { return []; }
}


// ════════════════════════════════════════════════════════════════════
//  MEGAPLAY / ANIKOTO — raw Japanese HLS with real master-playlist qualities
//  MegaPlay's public /api page documents the stream endpoints, while the
//  playable response is an HTML page -> data-id -> /stream/getSources.
//  Its external tracks are deliberately ignored: this provider must remain
//  raw audio with no built-in/bundled subtitles. Arabic subtitles come only
//  from Kawaii's external VTT track below.
// ════════════════════════════════════════════════════════════════════
const MEGAPLAY_RAW_BASE = "https://megaplay.buzz";
const MEGAPLAY_RAW_REF = `${MEGAPLAY_RAW_BASE}/`;

type MegaPlayVariant = { url: string; quality: string; qualityRank: number };

function megaPlayQuality(height: number, bandwidth = 0): { quality: string; qualityRank: number } {
  if (height >= 1080 || bandwidth >= 5_000_000) return { quality: "1080p", qualityRank: 18 };
  if (height >= 720 || bandwidth >= 2_500_000) return { quality: "720p", qualityRank: 13 };
  if (height >= 480 || bandwidth >= 1_000_000) return { quality: "480p", qualityRank: 9 };
  return { quality: "360p", qualityRank: 6 };
}

function parseMegaPlayVariants(masterUrl: string, manifest: string): MegaPlayVariant[] {
  const lines = manifest.split(/\r?\n/);
  const out: MegaPlayVariant[] = [];
  for (let i = 0; i < lines.length; i++) {
    const info = lines[i].match(/^#EXT-X-STREAM-INF:(.+)$/i)?.[1];
    if (!info) continue;
    const resolution = info.match(/(?:^|,)RESOLUTION=(\d+)x(\d+)/i);
    const bandwidth = Number(info.match(/(?:^|,)BANDWIDTH=(\d+)/i)?.[1] || 0);
    let child = "";
    for (let j = i + 1; j < lines.length; j++) {
      const candidate = lines[j].trim();
      if (!candidate || candidate.startsWith("#")) continue;
      child = candidate;
      break;
    }
    if (!child) continue;
    try {
      const url = new URL(child, masterUrl).href;
      const { quality, qualityRank } = megaPlayQuality(Number(resolution?.[2] || 0), bandwidth);
      if (!out.some(v => v.url === url)) out.push({ url, quality, qualityRank });
    } catch { /* ignore malformed variant */ }
  }
  return out;
}

function decryptMegaPlayEnc(enc: string): { file?: string; url?: string } | null {
  try {
    const key = Buffer.alloc(32);
    Buffer.from("i?LMTAx0Q6,:}50U", "utf8").copy(key);
    const iv = Buffer.from("W0;27ToaUpl_P%'c", "utf8");
    const b64 = String(enc).replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "====".slice(b64.length % 4 || 4);
    const encBuf = Buffer.from(padded, "base64");
    const decipher = createDecipheriv("aes-256-cbc", key, iv);
    const decStr = Buffer.concat([decipher.update(encBuf), decipher.final()]).toString("utf8");
    return JSON.parse(decStr);
  } catch {
    return null;
  }
}

function signMegaPlayCdnUrl(rawUrl: string): string {
  try {
    if (/[?&]token=/i.test(rawUrl)) return rawUrl;
    const m = rawUrl.match(/\/([a-f0-9]{32})\/([a-f0-9]{32})\//i);
    if (!m) return rawUrl;
    const pathKey = `${m[1].toLowerCase()}/${m[2].toLowerCase()}`;
    const exp = Math.floor(Date.now() / 1000) + 7200;
    const payload = `${exp}|${pathKey}`;
    const sig = createHmac("sha256", "MpCdnT0k3n!9f2K#xQ7vL5mR8wN1pY4s").update(payload).digest("base64url");
    const token = `${Buffer.from(payload).toString("base64url")}.${sig}`;
    return `${rawUrl}${rawUrl.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
  } catch {
    return rawUrl;
  }
}

async function getMegaPlayAnimeSources(
  _title: string,
  _english: string | null,
  ep: number,
  anilistId?: number,
  availabilityOnly = false,
  signal?: AbortSignal,
  audioMode: "sub" | "dub" = "sub",
): Promise<UnifiedSource[]> {
  if (!anilistId || !Number.isFinite(ep) || ep < 1) return [];
  const isDubMode = audioMode === "dub";
  const targetSite = isDubMode ? "megaplay_dub" : "megaplay";
  const category = isDubMode ? "dub" : "sub";
  try {
    const kawaiiSubPromise = (!availabilityOnly && anilistId)
      ? Promise.all([
          getAnime4up2ArSubUrl(_title, _english, ep, anilistId),
          getKawaiiSubForSource(anilistId, ep).catch(() => undefined),
        ]).then(([ad2, kw]) => ad2 || kw)
      : Promise.resolve(undefined);
    const dubAvailPromise = (availabilityOnly && !isDubMode)
      ? (async () => {
          try {
            const dubUrl = `${MEGAPLAY_RAW_BASE}/stream/ani/${anilistId}/${ep}/dub`;
            const dp = await fetchSourceWithRetry(dubUrl, {
              headers: { ...BASE_HDRS, Referer: "https://hianimez.to/", Accept: "text/html" },
            }, 3_000, 1, signal);
            if (!dp?.ok) return false;
            const dHtml = await dp.text();
            return Boolean(
              dHtml.match(/data-id\s*=\s*["']([^"']+)["']/i)?.[1]
              || dHtml.match(/["']data-id["']\s*:\s*["']([^"']+)["']/i)?.[1]
            );
          } catch {
            return false;
          }
        })()
      : Promise.resolve(false);
    const embedUrl = `${MEGAPLAY_RAW_BASE}/stream/ani/${anilistId}/${ep}/${category}`;
    const page = await fetchSourceWithRetry(embedUrl, {
      headers: { ...BASE_HDRS, Referer: "https://hianimez.to/", Accept: "text/html" },
    }, availabilityOnly ? 4_000 : 14_000, availabilityOnly ? 1 : 2, signal);
    if (!page?.ok) return [];
    const html = await page.text();
    const fileId = html.match(/data-id\s*=\s*["']([^"']+)["']/i)?.[1]
      || html.match(/["']data-id["']\s*:\s*["']([^"']+)["']/i)?.[1];
    if (!fileId) return [];

    const sourceEndpoints = [
      `${MEGAPLAY_RAW_BASE}/stream/getSourcesNew?id=${encodeURIComponent(fileId)}&category=${category}`,
      `${MEGAPLAY_RAW_BASE}/stream/getSources?id=${encodeURIComponent(fileId)}`,
    ];
    let data: {
      sources?: { file?: string; url?: string } | Array<{ file?: string; url?: string }>;
      tracks?: Array<{ file?: string; label?: string; kind?: string }>;
      enc?: string;
      intro?: { start?: number; end?: number };
      outro?: { start?: number; end?: number };
    } | null = null;
    const endpointControllers = sourceEndpoints.map(() => new AbortController());
    let winningEndpointIndex: number | null = null;
    const abortEndpoints = () => endpointControllers.forEach(controller => controller.abort());
    signal?.addEventListener("abort", abortEndpoints, { once: true });
    if (signal?.aborted) abortEndpoints();
    try {
      const resolvedEndpoint = await Promise.any(sourceEndpoints.map(async (sourceEndpoint, index) => {
        const endpointSignal = signal
          ? AbortSignal.any([signal, endpointControllers[index].signal])
          : endpointControllers[index].signal;
        const sourceResponse = await fetchSourceWithRetry(sourceEndpoint, {
          headers: {
            ...BASE_HDRS,
            Referer: embedUrl,
            "X-Requested-With": "XMLHttpRequest",
            Accept: "application/json",
          },
        }, availabilityOnly ? 4_000 : 12_000, availabilityOnly ? 1 : 2, endpointSignal);
        if (!sourceResponse?.ok) throw new Error("MegaPlay source endpoint unavailable");
        const candidate = await sourceResponse.json().catch(() => null) as typeof data;
        if (!candidate?.sources && !candidate?.enc) throw new Error("MegaPlay source endpoint returned no sources");
        winningEndpointIndex = index;
        return candidate;
      }));
      data = resolvedEndpoint;
    } catch {
      data = null;
    } finally {
      signal?.removeEventListener("abort", abortEndpoints);
      endpointControllers.forEach((controller, index) => {
        if (index !== winningEndpointIndex) controller.abort();
      });
    }
    if (!data) return [];

    const sourceValue = data.sources
      ? (Array.isArray(data.sources) ? data.sources[0] : data.sources)
      : (data.enc ? decryptMegaPlayEnc(data.enc) : null);
    const rawMasterUrl = String(sourceValue?.file || sourceValue?.url || "").trim();
    if (!rawMasterUrl.startsWith("https://") || !/\.m3u8(?:[?#]|$)/i.test(rawMasterUrl)) return [];
    const masterUrl = signMegaPlayCdnUrl(rawMasterUrl);
    if (availabilityOnly) {
      const availRows: UnifiedSource[] = [
        {
          name: isDubMode ? "MegaPlay (EN Dub) · 1080p" : "MegaPlay · 1080p", url: "", quality: "1080p",
          qualityRank: 18, site: targetSite, verified: true,
        } as UnifiedSource,
        {
          name: isDubMode ? "MegaPlay (EN Dub) · 720p" : "MegaPlay · 720p", url: "", quality: "720p",
          qualityRank: 13, site: targetSite, verified: true,
        } as UnifiedSource,
      ];
      if (!isDubMode && await dubAvailPromise) {
        availRows.push(
          {
            name: "MegaPlay (EN Dub) · 1080p", url: "", quality: "1080p",
            qualityRank: 18, site: "megaplay_dub", verified: true,
          } as UnifiedSource,
          {
            name: "MegaPlay (EN Dub) · 720p", url: "", quality: "720p",
            qualityRank: 13, site: "megaplay_dub", verified: true,
          } as UnifiedSource,
        );
      }
      return availRows;
    }

    const manifestResponse = await fetchSourceWithRetry(masterUrl, {
      headers: { ...BASE_HDRS, Referer: MEGAPLAY_RAW_REF, Accept: "application/vnd.apple.mpegurl" },
    }, 12_000);
    const manifest = manifestResponse?.ok ? await manifestResponse.text() : "";
    const variants = parseMegaPlayVariants(masterUrl, manifest).map(v => ({
      ...v,
      url: signMegaPlayCdnUrl(v.url),
    }));
    if (!variants.length) variants.push({ url: masterUrl, ...megaPlayQuality(1080) });
    if (!variants.some(v => v.quality === "720p")) {
      variants.push({ url: variants[0].url, quality: "720p", qualityRank: 13 });
    }

    const kawaiiSubtitle = await Promise.race([
      kawaiiSubPromise,
      new Promise<undefined>(r => setTimeout(() => r(undefined), 1500)),
    ]);
    const megaArabicTrack = Array.isArray(data.tracks)
      ? data.tracks.find(t =>
          t?.file && /^https?:///i.test(t.file)
          && (/arab|ar|عرب/i.test(String(t.label || "")) || /arab/i.test(String(t.file || "")))
        )?.file
      : undefined;
    const arabicSubtitle = kawaiiSubtitle
      || (megaArabicTrack
        ? `/api/anime/proxy-text?url=${encodeURIComponent(megaArabicTrack)}&ref=${encodeURIComponent(MEGAPLAY_RAW_REF)}`
        : undefined);
    const skipIntro = data.intro && Number(data.intro.start) >= 0 && Number(data.intro.end) > Number(data.intro.start)
      ? { start: Number(data.intro.start), end: Number(data.intro.end) } : undefined;
    const skipOutro = data.outro && Number(data.outro.start) >= 0 && Number(data.outro.end) > Number(data.outro.start)
      ? { start: Number(data.outro.start), end: Number(data.outro.end) } : undefined;

    return variants.map((variant) => {
      const directUrl = `/api/anime/hls-proxy?url=${encodeURIComponent(variant.url)}&ref=${encodeURIComponent(MEGAPLAY_RAW_REF)}`;
      return {
        name: isDubMode
          ? `MegaPlay · EN Dub · ${variant.quality}${arabicSubtitle ? " · ترجمة عربية" : ""}`
          : `MegaPlay · ${variant.quality} · صوت خام${arabicSubtitle ? " · ترجمة Kawaii" : ""}`,
        url: directUrl,
        quality: variant.quality,
        qualityRank: variant.qualityRank,
        site: targetSite,
        directUrl,
        directType: "hls",
        rawUrl: variant.url,
        hasBuiltinSub: false,
        verified: true,
        ...(arabicSubtitle ? { subtitleUrl: arabicSubtitle } : {}),
        ...(skipIntro ? { skipIntro } : {}),
        ...(skipOutro ? { skipOutro } : {}),
      } as UnifiedSource;
    });
  } catch (e: any) {
    console.warn("[megaplay]", e?.message || e);
    return [];
  }
}

const _kawaiiMetaCache = new Map<string, { data: any; ts: number }>();
router.get("/anime/kawaii-meta", async (req: Request, res: Response) => {
  let anilistId = parseInt(String(req.query.anilistId || "0"), 10);
  const ep = parseInt(String(req.query.ep || "1"), 10);
  const title = String(req.query.title || "").trim();
  const english = String(req.query.english || "").trim() || null;
  const titleAr = String(req.query.titleAr || "").trim() || null;
  const empty = { arabicSubUrl: null, englishSubUrl: null, subtitleRef: null, intro: null, outro: null };
  if (title && !(Number.isSafeInteger(anilistId) && anilistId > 0)) {
    anilistId = await Promise.race([
      resolveAniListIdForSource(title, english, [], titleAr),
      new Promise<number | undefined>(resolve => setTimeout(() => resolve(undefined), 3500)),
    ]) || anilistId;
  }
  if (!anilistId) return res.json(empty);
  const kawaiiCacheKey = `${anilistId}:${ep}`;
  const kawaiiHit = _kawaiiMetaCache.get(kawaiiCacheKey);
  if (kawaiiHit && Date.now() - kawaiiHit.ts < (kawaiiHit.data?.arabicSubUrl || kawaiiHit.data?.englishSubUrl ? 6 * 3600_000 : 600_000)) {
    return res.json(kawaiiHit.data);
  }
  try {
    type KawaiiMeta = {
      subtitles?: Array<{ url: string; lang?: string; label?: string }>;
      headers?: Record<string, string>;
      intro?: { start: number; end: number };
      outro?: { start: number; end: number };
    };
    let data: KawaiiMeta | null = null;
    let apiBase = KAWAII_BASE;
    for (const base of KAWAII_API_BASES) {
      for (const apiUrl of [
        `${base}/api/miruro?anilistId=${anilistId}&ep=${ep}`,
      ]) {
        const r = await fetchSourceWithRetry(apiUrl, {
          headers: { ...BASE_HDRS, Accept: "application/json", Referer: `${base}/` },
        }, 6_000, 1);
        if (!r?.ok) continue;
        const candidate = await r.json().catch(() => null) as any;
        const payload = candidate?.data && typeof candidate.data === "object"
          ? { ...candidate, ...candidate.data }
          : candidate;
        if (payload && typeof payload === "object" && (payload.subtitles?.length || payload.intro || payload.outro)) {
          data = payload;
          apiBase = base;
          break;
        }
      }
      if (data) break;
    }
    const language = (s: { lang?: string; label?: string }) => `${s.lang || ""} ${s.label || ""}`.toLowerCase().trim();
    const isArabic = (s: { lang?: string; label?: string }) => {
      const value = language(s);
      return value === "ar" || value === "ara" || value.includes("arabic") || value.includes("arab") || value.includes("عربي") || value.includes("العربية");
    };
    const isEnglish = (s: { lang?: string; label?: string }) => {
      const value = language(s);
      return value === "en" || value === "eng" || value.includes("english") || value.includes("انجليزي");
    };
    const arEntry = data?.subtitles?.find(isArabic);
    const enEntry = data?.subtitles?.find(isEnglish);
    const subtitleRef = data?.headers?.Referer || data?.headers?.referer || `${apiBase}/`;
    const kawaiiSkip = data ? parseKawaiiSkipPayload(data) : { intro: null, outro: null };
    let intro = kawaiiSkip.intro;
    let outro = kawaiiSkip.outro;
    if (!intro || !outro) {
      try {
        const malId = await getMalIdForAniList(anilistId).catch(() => null);
        const cacheKey = malId ? `mal:${malId}:${ep}` : `al:${anilistId}:${ep}`;
        const resolved = await getCachedSkipTimes(cacheKey, anilistId, malId, ep, {
          intro: !intro,
          outro: !outro,
        });
        if (!intro && resolved.value.intro) intro = resolved.value.intro;
        if (!outro && resolved.value.outro) outro = resolved.value.outro;
      } catch {}
    }
    const payload = {
      arabicSubUrl: arEntry?.url || null,
      englishSubUrl: enEntry?.url || null,
      subtitleRef,
      intro,
      outro,
    };
    if (_kawaiiMetaCache.size > 5000) _kawaiiMetaCache.clear();
    _kawaiiMetaCache.set(kawaiiCacheKey, { data: payload, ts: Date.now() });
    return res.json(payload);
  } catch {
    return res.json(empty);
  }
});

router.get("/anime/skip-times", async (req: Request, res: Response) => {
  let anilistId = Number(req.query.anilistId || 0);
  const episode = Number(req.query.ep);
  const title = String(req.query.title || "").trim();
  const english = String(req.query.english || "").trim() || null;
  const titleAr = String(req.query.titleAr || "").trim() || null;
  const isRequested = (value: unknown) => {
    if (value === undefined) return true;
    const text = String(value).trim().toLowerCase();
    return !["0", "false", "no", "off"].includes(text);
  };
  const requested: SkipNeeds = {
    intro: isRequested(req.query.intro),
    outro: isRequested(req.query.outro),
  };

  if (title && (!Number.isSafeInteger(anilistId) || anilistId <= 0)) {
    anilistId = (await Promise.race([
      resolveAniListIdForSource(title, english, [], titleAr),
      new Promise<number | undefined>(resolve => setTimeout(() => resolve(undefined), 3500)),
    ])) || anilistId;
  }

  if (
    !Number.isSafeInteger(anilistId) || anilistId <= 0
    || !Number.isSafeInteger(episode) || episode <= 0
    || (!requested.intro && !requested.outro)
  ) {
    return res.status(400).json({ error: "anilistId و ep يجب أن يكونا عددين موجبين، ويجب طلب نوع واحد على الأقل" });
  }

  try {
    let malId: number | null = null;
    try {
      malId = await getMalIdForAniList(anilistId);
    } catch {
      logger.warn({ provider: "anilist" }, "skip-times MAL ID lookup failed");
    }
    if (!malId && title) {
      const resolvedId = await Promise.race([
        resolveAniListIdForSource(title, english, [], titleAr),
        new Promise<number | undefined>(resolve => setTimeout(() => resolve(undefined), 3500)),
      ]);
      if (resolvedId && resolvedId !== anilistId) {
        anilistId = resolvedId;
        malId = await getMalIdForAniList(anilistId).catch(() => null);
      }
    }
    const cacheKey = malId
      ? `mal:${malId}:${episode}`
      : `al:${anilistId}:${episode}`;
    const result = await getCachedSkipTimes(
      cacheKey,
      anilistId,
      malId,
      episode,
      requested,
    );
    const retryAt = Math.max(
      requested.intro && !result.checkedIntro ? result.retryIntroAt ?? 0 : 0,
      requested.outro && !result.checkedOutro ? result.retryOutroAt ?? 0 : 0,
    );
    const retryAfterMs = Math.max(0, retryAt - Date.now());
    const response = {
      ...result.value,
      checkedIntro: result.checkedIntro,
      checkedOutro: result.checkedOutro,
      retryAfterMs,
    };
    const requestComplete =
      (!requested.intro || result.checkedIntro)
      && (!requested.outro || result.checkedOutro);
    if (!requestComplete) {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1_000))));
      return res.status(503).json(response);
    }
    res.setHeader("Cache-Control", "public, max-age=300");
    return res.json(response);
  } catch {
    logger.warn({ anilistId, episode }, "skip-times resolution failed");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Retry-After", "60");
    return res.status(503).json({
      intro: null,
      outro: null,
      checkedIntro: false,
      checkedOutro: false,
      retryAfterMs: SKIP_TIMES_FAILURE_TTL_MS,
    });
  }
});

router.get("/anime/aniskip", async (req: Request, res: Response) => {
  const malId = Number(req.query.malId || 0);
  const ep = Number(req.query.ep || 0);
  if (!malId || !ep) return res.status(400).json({ found: false });
  try {
    const r = await fetch(
      `https://api.aniskip.com/v2/skip-times/${malId}/${ep}?types[]=op&types[]=ed&episodeLength=0`,
      { headers: { ...BASE_HDRS, Accept: "application/json" }, signal: AbortSignal.timeout(8_000) },
    );
    if (!r.ok) return res.json({ found: false });
    const data = await r.json();
    return res.json(data);
  } catch {
    return res.json({ found: false });
  }
});

router.get("/anime/anizip", async (req: Request, res: Response) => {
  const anilistId = Number(req.query.anilistId || 0);
  const ep = Number(req.query.ep || 1);
  if (!anilistId || !ep) return res.json({ found: false });
  try {
    const resSkip = await fetchAniZipSkipTimes(anilistId, ep, { intro: true, outro: true });
    if (!resSkip.value.intro && !resSkip.value.outro) return res.json({ found: false });
    return res.json({ found: true, ep, intro: resSkip.value.intro, outro: resSkip.value.outro });
  } catch {
    return res.json({ found: false });
  }
});

// ════════════════════════════════════════════════════════════════════
//  AnimeWitcher Firestore + Algolia helpers (TVNESH8OZY + episodes_summery)
// ════════════════════════════════════════════════════════════════════

const AW_FS_BASE = "https://firestore.googleapis.com/v1/projects/animewitcher-1c66d/databases/(default)/documents";
let AW_ALGOLIA_APP = "TVNESH8OZY";
let AW_ALGOLIA_KEY = "54098ae17637c217f486e6165c8a913c";
let _awCredsRefreshedAt = 0;

async function awRefreshAlgoliaCredentials(): Promise<void> {
  if (Date.now() - _awCredsRefreshedAt < 30 * 60_000) return;
  _awCredsRefreshedAt = Date.now();
  try {
    const r = await fetch(`${AW_FS_BASE}/Settings/search_service`, {
      headers: BASE_HDRS,
      signal: AbortSignal.timeout(5_000),
    });
    if (!r.ok) return;
    const doc = await r.json() as any;
    const f = doc?.fields || {};
    const appId = f.algolia_app_id?.stringValue || f.app_id?.stringValue;
    const apiKey = f.algolia_api_key?.stringValue || f.api_key?.stringValue || f.search_key?.stringValue;
    if (appId && apiKey) {
      AW_ALGOLIA_APP = String(appId).trim();
      AW_ALGOLIA_KEY = String(apiKey).trim();
    }
  } catch {}
}

function awRequestSignal(parentSignal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!parentSignal) return timeoutSignal;
  if (typeof (AbortSignal as any).any === "function") {
    return (AbortSignal as any).any([parentSignal, timeoutSignal]);
  }
  return timeoutSignal;
}

function _awFv(v: any): any {
  if (!v || typeof v !== "object") return null;
  if ("stringValue"    in v) return v.stringValue;
  if ("integerValue"   in v) return Number(v.integerValue);
  if ("doubleValue"    in v) return Number(v.doubleValue);
  if ("booleanValue"   in v) return Boolean(v.booleanValue);
  if ("nullValue"      in v) return null;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue"     in v) return (v.arrayValue?.values || []).map(_awFv);
  if ("mapValue"       in v) {
    const out: Record<string, any> = {};
    for (const [k, val] of Object.entries(v.mapValue?.fields || {})) out[k] = _awFv(val);
    return out;
  }
  return null;
}

function _awDoc(doc: any): Record<string, any> {
  const out: Record<string, any> = {
    _id: String(doc?.name || "").split("/").pop() || "",
  };
  for (const [k, val] of Object.entries(doc?.fields || {})) {
    out[k] = _awFv(val);
  }
  return out;
}

async function awAlgoliaSearch(query: string, parentSignal?: AbortSignal): Promise<any[]> {
  if (parentSignal?.aborted) return [];
  await awRefreshAlgoliaCredentials();
  const params = `query=${encodeURIComponent(query)}&hitsPerPage=15`;
  for (const indexName of ["series", "all_anime"]) {
    const url = `https://${AW_ALGOLIA_APP.toLowerCase()}-dsn.algolia.net/1/indexes/${indexName}/query`;
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: {
          "X-Algolia-Application-Id": AW_ALGOLIA_APP,
          "X-Algolia-API-Key": AW_ALGOLIA_KEY,
          "Content-Type": "application/json",
          "Accept": "application/json",
        },
        body: JSON.stringify({ params }),
        signal: awRequestSignal(parentSignal, 6_000),
      });
      if (!r.ok) {
        _awCredsRefreshedAt = 0;
        continue;
      }
      const data = await r.json() as any;
      if (Array.isArray(data?.hits) && data.hits.length > 0) return data.hits;
    } catch {
      // try next index
    }
  }
  return [];
}

async function awFetchEpisodes(animeId: string, parentSignal?: AbortSignal): Promise<Array<{ id: string; num: number; name: string }>> {
  if (parentSignal?.aborted) return [];
  const encId = encodeURIComponent(animeId);

  // Fast Path (<200ms): جلب كل الحلقات في طلب واحد عبر episodes_summery/summery
  try {
    const sumRes = await fetch(`${AW_FS_BASE}/anime_list/${encId}/episodes_summery/summery`, {
      headers: BASE_HDRS,
      signal: awRequestSignal(parentSignal, 6_000),
    });
    if (sumRes.ok) {
      const sumDoc = _awDoc(await sumRes.json());
      const rawEps = Array.isArray(sumDoc.episodes) ? sumDoc.episodes : [];
      if (rawEps.length > 0) {
        const list: Array<{ id: string; num: number; name: string }> = [];
        for (const item of rawEps) {
          if (!item || typeof item !== "object") continue;
          const docId = String(item.doc_id || item.id || "").trim();
          const nameStr = String(item.name ?? "").trim();
          const numMatch = nameStr.match(/(\d+(?:\.\d+)?)/) || docId.match(/-(\d+(?:\.\d+)?)$/);
          const num = numMatch ? parseFloat(numMatch[1]) : NaN;
          if (docId && !isNaN(num)) {
            list.push({ id: docId, num, name: nameStr });
          }
        }
        if (list.length > 0) return list.sort((a, b) => a.num - b.num);
      }
    }
  } catch {}

  // Fallback: pagination على /episodes?pageSize=300
  const all: Array<{ id: string; num: number; name: string }> = [];
  let pageToken = "";
  for (let page = 0; page < 5; page++) {
    if (parentSignal?.aborted) break;
    const url = `${AW_FS_BASE}/anime_list/${encId}/episodes?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    try {
      const r = await fetch(url, {
        headers: BASE_HDRS,
        signal: awRequestSignal(parentSignal, 8_000),
      });
      if (!r.ok) break;
      const data = await r.json() as any;
      for (const raw of (data.documents || [])) {
        const d = _awDoc(raw);
        const num = parseFloat(String(d.number ?? d.name ?? ""));
        if (!isNaN(num)) all.push({ id: d._id, num, name: String(d.name ?? num) });
      }
      pageToken = data.nextPageToken || "";
      if (!pageToken) break;
    } catch { break; }
  }
  return all.sort((a, b) => a.num - b.num);
}

async function awDirectEpId(
  animeId: string,
  ep: number,
  parentSignal?: AbortSignal,
): Promise<string | null> {
  if (parentSignal?.aborted) return null;
  const encAnime = encodeURIComponent(animeId);
  const paddings = [
    String(ep).padStart(3, "0"),
    String(ep).padStart(2, "0"),
    String(ep),
    String(ep).padStart(4, "0"),
  ];
  const uniquePads = [...new Set(paddings)];
  const candidates = [
    ...uniquePads,
    ...uniquePads.map(pad => `${animeId}-${pad}`),
  ];
  const checks = await Promise.allSettled(
    candidates.map(async candidate => {
      const r = await fetch(
        `${AW_FS_BASE}/anime_list/${encAnime}/episodes/${encodeURIComponent(candidate)}/servers2/all_servers`,
        { headers: BASE_HDRS, signal: awRequestSignal(parentSignal, 3_500) },
      );
      if (r.ok) return candidate;
      const rEp = await fetch(
        `${AW_FS_BASE}/anime_list/${encAnime}/episodes/${encodeURIComponent(candidate)}`,
        { headers: BASE_HDRS, signal: awRequestSignal(parentSignal, 3_500) },
      );
      if (rEp.ok) return candidate;
      throw new Error("not found");
    }),
  );
  for (const c of checks) {
    if (c.status === "fulfilled" && c.value) return c.value;
  }
  return null;
}

async function awFetchServers(
  animeId: string,
  epId: string,
  parentSignal?: AbortSignal,
): Promise<Array<{ name: string; url: string; quality: string }>> {
  if (parentSignal?.aborted) return [];
  const base = `${AW_FS_BASE}/anime_list/${encodeURIComponent(animeId)}/episodes/${encodeURIComponent(epId)}`;

  const [r2Res, r1Res] = await Promise.allSettled([
    fetch(`${base}/servers2/all_servers`, {
      headers: BASE_HDRS, signal: awRequestSignal(parentSignal, 5_000),
    }),
    fetch(`${base}/servers?pageSize=30`, {
      headers: BASE_HDRS, signal: awRequestSignal(parentSignal, 5_000),
    }),
  ]);

  const servers: Array<{ name: string; url: string; quality: string }> = [];
  const seen = new Set<string>();
  const addSrv = (name: string, url: string, quality: string) => {
    const cleanName = String(name || "").trim();
    const cleanUrl = String(url || "").trim();
    if (!cleanName || !cleanUrl) return;
    const key = `${cleanName.toUpperCase()}|${cleanUrl}`;
    if (seen.has(key)) return;
    seen.add(key);
    servers.push({ name: cleanName, url: cleanUrl, quality: String(quality || "720p") });
  };

  if (r2Res.status === "fulfilled" && r2Res.value.ok) {
    try {
      const doc = await r2Res.value.json() as any;
      const d = _awDoc(doc);
      if (Array.isArray(d.servers)) {
        for (const s of d.servers) {
          if (s && typeof s === "object") addSrv(s.name, s.link || s.url, s.quality || s.q || "720p");
        }
      }
    } catch {}
  }

  if (r1Res.status === "fulfilled" && r1Res.value.ok) {
    try {
      const data = await r1Res.value.json() as any;
      for (const raw of (data.documents || [])) {
        const d = _awDoc(raw);
        addSrv(d.name, d.link || d.url, d.quality || d.q || "720p");
      }
    } catch {}
  }

  return servers;
}

/** Resolve Pixeldrain ID مباشرة — بدون proxy (200 OK مؤكد من VPS) */
function awResolvePd(pageUrl: string): string | null {
  const m = pageUrl.match(/pixeldrain\.com\/(?:u|l)\/([A-Za-z0-9_-]+)/);
  if (!m) return null;
  return `https://pixeldrain.com/api/file/${m[1]}`;
}

/** Resolve FireStream (SF) — يستخرج رابط MP4 المباشر من <script id="video-data"> بطلب HTTP خفيف */
async function awResolveSf(pageUrl: string, parentSignal?: AbortSignal): Promise<string | null> {
  if (!/firestream\.to\//i.test(pageUrl)) return null;
  try {
    const r = await fetch(pageUrl, {
      headers: {
        ...BASE_HDRS,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Referer": "https://firestream.to/",
      },
      signal: awRequestSignal(parentSignal, 8_000),
    });
    if (!r.ok) return null;
    const html = await r.text();
    const scriptMatch = html.match(/<script[^>]*id=["']video-data["'][^>]*>([\s\S]*?)<\/script>/i);
    if (scriptMatch?.[1]) {
      const parsed = JSON.parse(scriptMatch[1].trim());
      const dlUrl = parsed?.video?.downloadUrl || parsed?.downloadUrl;
      if (typeof dlUrl === "string" && dlUrl.startsWith("http")) return dlUrl;
    }
    const rawMatch = html.match(/"downloadUrl"\s*:\s*"(https?:\/\/[^"]+)"/i);
    if (rawMatch?.[1]) return rawMatch[1].replace(/\\\//g, "/");
  } catch {}
  return null;
}

/** Resolve KrakenFiles — HTML scraping (API blocked by CF from datacenter IPs) */
async function awResolveKf(pageUrl: string, parentSignal?: AbortSignal): Promise<string | null> {
  const m = pageUrl.match(/krakenfiles\.com\/view\/([A-Za-z0-9_-]+)/);
  if (!m) return null;
  const fileId = m[1];
  const KF_HDRS = {
    ...BASE_HDRS,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://krakenfiles.com/",
    "Origin": "https://krakenfiles.com",
  };

  // 1. جلب صفحة الملف
  let html = "";
  try {
    const r = await fetch(`https://krakenfiles.com/view/${fileId}/file.html`, {
      headers: KF_HDRS, signal: awRequestSignal(parentSignal, 12_000),
    });
    if (r.ok) html = await r.text();
  } catch {}

  if (html && !html.includes("File not found")) {
    // 1a. CDN URL مباشر في الـ JS
    const cdnRe = /(https?:\/\/[^\s"'`<>\\]*krakencloud\.net\/[^\s"'`<>\\]+\.(?:mp4|mkv|webm|avi)[^\s"'`<>\\]*)/i;
    const cdnM  = html.match(cdnRe);
    if (cdnM?.[1]) return cdnM[1];

    // 1b. استخراج _token + hash من الـ form ثم POST
    const tokenVal = html.match(/name=["']_token["'][^>]*value=["']([^"']+)["']/i)?.[1]
                  || html.match(/name=["']token["'][^>]*value=["']([^"']+)["']/i)?.[1];
    const hashVal  = html.match(/name=["']hash["'][^>]*value=["']([^"']+)["']/i)?.[1];
    if (tokenVal) {
      try {
        const body = `_token=${encodeURIComponent(tokenVal)}`
                   + (hashVal ? `&hash=${encodeURIComponent(hashVal)}` : "");
        const fr = await fetch(`https://krakenfiles.com/download/${fileId}`, {
          method: "POST",
          headers: { ...KF_HDRS, "Content-Type": "application/x-www-form-urlencoded" },
          body,
          redirect: "manual",
          signal: awRequestSignal(parentSignal, 12_000),
        });
        const loc = fr.headers.get("location") || fr.headers.get("Location") || "";
        if (loc && (loc.includes("krakencloud") || loc.includes(".mp4"))) return loc;
        if (fr.ok) {
          const txt  = await fr.text();
          const jCDN = txt.match(/"url"\s*:\s*["']([^"']+krakencloud[^"']+)["']/i)?.[1];
          if (jCDN) return jCDN;
        }
      } catch {}
    }
  }

  // 2. fallback — token API (يعمل أحياناً بدون CF block)
  try {
    const r = await fetch(
      `https://krakenfiles.com/api/master/file/${fileId}/download/token?website=1`,
      {
        method: "POST",
        headers: { ...BASE_HDRS, "Content-Type": "application/json", "Referer": `https://krakenfiles.com/view/${fileId}/file.html`, "Origin": "https://krakenfiles.com" },
        signal: awRequestSignal(parentSignal, 8_000),
      },
    );
    if (r.ok) {
      const data = await r.json() as any;
      const token = data?.data?.token || data?.token;
      if (token) return `https://krakenfiles.com/api/master/file/${fileId}/download?token=${token}`;
    }
  } catch {}

  return null;
}

/** جلب episode doc كاملاً للحصول على bunny_video_id + bunny_library_id */
async function awFetchEpDoc(animeId: string, epId: string, parentSignal?: AbortSignal): Promise<Record<string, any>> {
  if (parentSignal?.aborted) return {};
  try {
    const r = await fetch(
      `${AW_FS_BASE}/anime_list/${encodeURIComponent(animeId)}/episodes/${encodeURIComponent(epId)}`,
      { headers: BASE_HDRS, signal: awRequestSignal(parentSignal, 8_000) },
    );
    if (!r.ok) return {};
    const doc = await r.json() as any;
    return _awDoc(doc);
  } catch { return {}; }
}

// ════════════════════════════════════════════════════════════════════
//  AnimeWitcher DB helpers — aw_links table (142k pre-loaded links)
// ════════════════════════════════════════════════════════════════════

interface AwLinkRow {
  id?: number;
  anime_id: string;
  anime_name: string;
  anilist_id: number | null;
  ep_number: number;
  ep_id: string;
  server: string;
  quality: string;
  link: string;
  imported_at: string;
  verified_at?: string | null;
}

/** DB-first lookup: يبحث في aw_links بـ anilistId + ep_number — أسرع بـ ~10x من Algolia */
async function awDbLookup(anilistId: number, ep: number): Promise<AwLinkRow[]> {
  try {
    return await sbSelect<AwLinkRow>("aw_links", {
      "anilist_id": `eq.${anilistId}`,
      "ep_number":  `eq.${ep}`,
    }, { limit: 100 });
  } catch { return []; }
}

/** Exact AnimeWitcher catalog id lookup for latest-episode cards. */
async function awDbLookupById(animeId: string, ep: number): Promise<AwLinkRow[]> {
  try {
    return await sbSelect<AwLinkRow>("aw_links", {
      "anime_id":  `eq.${animeId}`,
      "ep_number": `eq.${ep}`,
    }, { limit: 100 });
  } catch { return []; }
}

/** DB lookup بالعنوان (fallback إذا لم يكن anilistId متاحاً) */
async function awDbLookupByTitle(animeName: string, ep: number): Promise<AwLinkRow[]> {
  try {
    return await sbSelect<AwLinkRow>("aw_links", {
      "anime_id":  `ilike.${animeName}`,
      "ep_number": `eq.${ep}`,
    }, { limit: 100 });
  } catch { return []; }
}

/** حفظ روابط جديدة في aw_links (تحديث DB تلقائي بعد كل Algolia-hit) */
async function awDbSaveLinks(
  animeId: string,
  animeName: string,
  anilistId: number | undefined,
  ep: number,
  epId: string,
  servers: Array<{ name: string; url: string; quality: string }>,
): Promise<void> {
  try {
    for (const srv of servers) {
      if (!srv.url) continue;
      const srvName = srv.name.toUpperCase();
      if (!["PD","SF","KF","MF","MF2","ST","VT"].includes(srvName)) continue;
      const row = {
        anime_id:    animeId,
        anime_name:  animeName,
        anilist_id:  anilistId ?? null,
        ep_number:   ep,
        ep_id:       epId,
        server:      srvName,
        quality:     srv.quality || "720p",
        link:        srv.url,
        imported_at: new Date().toISOString(),
      };
      /*
       * The logical key includes quality: the same server can expose several
       * quality tiers for one episode. Update that exact row when it exists,
       * otherwise insert it.
       */
      const existing = await sbSelect<{ id?: number }>("aw_links", {
        anime_id: `eq.${animeId}`,
        ep_id: `eq.${epId}`,
        server: `eq.${srvName}`,
        quality: `eq.${row.quality}`,
      }, { limit: 1, select: "id" });
      if (existing[0]?.id != null) {
        await sbPatch("aw_links", { id: `eq.${existing[0].id}` }, row);
      } else {
        await sbUpsert("aw_links", row);
      }
    }
  } catch (e: any) {
    console.warn("[AW-DB] save error:", e?.message);
  }
}

async function awResolveHlsVariants(
  mediaUrl: string,
  referer: string,
): Promise<Array<{ url: string; label: string; rank: number }>> {
  const variants = await probeHlsVariants(mediaUrl, referer);
  if (variants.length) return variants;
  const quality = await probeHlsQuality(mediaUrl, referer);
  return [{ url: mediaUrl, label: quality.rank > 0 ? quality.label : "Auto", rank: quality.rank }];
}

/** بناء UnifiedSources من صفوف aw_links (بدون Algolia/Firestore) */
async function isPixeldrainAlive(url: string, parentSignal?: AbortSignal): Promise<boolean> {
  try {
    const r = await fetch(url, {
      headers: { ...BASE_HDRS, Range: "bytes=0-0" },
      signal: awRequestSignal(parentSignal, 2_500),
      redirect: "follow",
    });
    try { await r.body?.cancel(); } catch {}
    return r.ok || r.status === 206;
  } catch {
    return false;
  }
}

async function awBuildSourcesFromDb(rows: AwLinkRow[], parentSignal?: AbortSignal, validatePd = false): Promise<UnifiedSource[]> {
  /*
   * Each AW row is independent. The old loop resolved KF/MediaFire/
   * Streamtape/VT one after another, so one slow host delayed every other
   * quality. Resolve rows concurrently, then flatten in DB order so picker
   * ordering remains stable and deduplication still happens centrally.
   */
  const rowResults = await Promise.allSettled(rows.map(async row => {
    const rowSources: Array<{ key: string; source: UnifiedSource }> = [];
    if (parentSignal?.aborted) return rowSources;
    const srvName = String(row.server || "").toUpperCase();
    const qText = `${row.quality || ""} ${row.server || ""} ${row.ep_id || ""} ${row.link || ""}`;
    const q      = normalizeAwQuality(qText);
    const qRank  = q === "1080p" ? 22 : q === "720p" ? 21 : q === "480p" ? 10 : 5;
    const qLabel = q === "1080p" ? "FHD 1080p" : q === "720p" ? "HD 720p" : q;
    const seenKey = (url: string) => `${srvName}|${q}|${url}`;
    const add = (url: string, source: UnifiedSource) => {
      if (url) rowSources.push({ key: seenKey(url), source });
    };

    if (srvName === "PD") {
      const direct = awResolvePd(row.link);
      if (!direct) return rowSources;
      if (validatePd && !(await isPixeldrainAlive(direct, parentSignal))) {
        return rowSources;
      }
      add(direct, {
        name: `AnimeWitcher · ${qLabel} · PD`,
        url: row.link, quality: q, qualityRank: qRank + 1,
        site: "animewitcher",
        directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(direct)}&ref=${encodeURIComponent("https://pixeldrain.com/")}`,
        directType: "mp4",
      });
    } else if (srvName === "SF") {
      try {
        const sfDirect = await awResolveSf(row.link, parentSignal);
        if (sfDirect) {
          add(sfDirect, {
            name: `AnimeWitcher · ${qLabel} · SF`,
            url: row.link, quality: q, qualityRank: qRank + 2,
            site: "animewitcher",
            directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(sfDirect)}&ref=${encodeURIComponent("https://firestream.to/")}`,
            directType: "mp4",
            headers: { Referer: "https://firestream.to/", Origin: "https://firestream.to" },
          });
        }
      } catch {}
    } else if (srvName === "KF") {
      try {
        const kfDirect = await awResolveKf(row.link, parentSignal);
        if (kfDirect) {
          add(kfDirect, {
            name: `AnimeWitcher · ${qLabel} · KF`,
            url: row.link, quality: q, qualityRank: qRank + 1,
            site: "animewitcher",
            directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(kfDirect)}&ref=${encodeURIComponent("https://krakenfiles.com/")}`,
            directType: "mp4",
            headers: { Referer: "https://krakenfiles.com/", Origin: "https://krakenfiles.com/" },
          });
        }
      } catch {}
    } else if (srvName === "MF" || srvName === "MF2") {
      try {
        const mfDirect = await extractMediafireDirect(row.link);
        if (mfDirect) {
          add(mfDirect, {
            name: `AnimeWitcher · ${qLabel} · ${srvName}`,
            url: row.link, quality: q, qualityRank: qRank + (srvName === "MF2" ? 1 : 0),
            site: "animewitcher",
            directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(mfDirect)}&ref=${encodeURIComponent("https://www.mediafire.com/")}`,
            directType: "mp4",
          });
        }
      } catch {}
    } else if (srvName === "ST") {
      try {
        const stHtml = await fetch(row.link, {
          headers: { ...BASE_HDRS, Referer: "https://streamtape.com/" },
          signal: awRequestSignal(parentSignal, 8_000),
        }).then(r => r.ok ? r.text() : "").catch(() => "");
        const stResult = parseStreamtape(stHtml);
        if (stResult) {
          add(stResult.url, {
            name: `AnimeWitcher · ${qLabel} · ST`,
            url: row.link, quality: q, qualityRank: qRank,
            site: "animewitcher",
            directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(stResult.url)}&ref=${encodeURIComponent("https://streamtape.com/")}`,
            directType: "mp4",
          });
        }
      } catch {}
    } else if (srvName === "VT") {
      try {
        if (parentSignal?.aborted) return rowSources;
        const vtResult = await extractVideoDeep(row.link, row.link);
        if (vtResult) {
          if (vtResult.type === "hls") {
            const hlsVariants = await awResolveHlsVariants(vtResult.url, row.link);
            for (const variant of hlsVariants) {
              const directUrl = `/api/anime/hls-proxy?url=${encodeURIComponent(variant.url)}&ref=${encodeURIComponent(row.link)}`;
              add(variant.url, {
                name: `AnimeWitcher · ${variant.label} · VT`,
                url: row.link, quality: variant.label, qualityRank: variant.rank,
                site: "animewitcher", directUrl, directType: "hls",
              });
            }
          } else {
            const directUrl = `/api/anime/video-proxy?url=${encodeURIComponent(vtResult.url)}&ref=${encodeURIComponent(row.link)}`;
            add(vtResult.url, {
              name: `AnimeWitcher · ${qLabel} · VT`,
              url: row.link, quality: q, qualityRank: qRank,
              site: "animewitcher", directUrl, directType: "mp4",
            });
          }
        }
      } catch {}
    }
    return rowSources;
  }));

  const sources: UnifiedSource[] = [];
  const seenUrls = new Set<string>();
  for (const result of rowResults) {
    if (result.status !== "fulfilled") continue;
    for (const item of result.value) {
      if (seenUrls.has(item.key)) continue;
      seenUrls.add(item.key);
      sources.push(item.source);
    }
  }
  return sources;
}

async function getAnimeWitcherSources(
  title: string, english: string | null, ep: number, _anilistId?: number, variants: string[] = [],
  availabilityOnly = false, signal?: AbortSignal, requestedQuality?: ProviderQualityTier | null,
  directAwAnimeId?: string,
): Promise<UnifiedSource[]> {
  try {
    if (signal?.aborted) return [];
    const buildAwSources = async (rows: AwLinkRow[]): Promise<UnifiedSource[]> => {
      if (availabilityOnly || !requestedQuality) return awBuildSourcesFromDb(rows, signal, !availabilityOnly);
      const priority: Record<string, number> = { MF2: 100, MF: 98, SF: 95, PD: 92, KF: 80, ST: 30, VT: 20 };
      const candidates = rows
        .filter(row => {
          const server = String(row.server || "").toUpperCase();
          return server === "VT" || normalizeAwQuality(
            `${row.quality || ""} ${row.server || ""} ${row.ep_id || ""} ${row.link || ""}`,
          ) === requestedQuality;
        })
        .sort((a, b) =>
          (priority[String(b.server || "").toUpperCase()] || 0) -
          (priority[String(a.server || "").toUpperCase()] || 0),
        );
      for (const row of candidates) {
        if (signal?.aborted) return [];
        const resolved = await awBuildSourcesFromDb([row], signal, true);
        const exactQuality = resolved.filter(source =>
          normalizeAwQuality(`${source.quality || ""} ${source.name || ""}`) === requestedQuality,
        );
        if (exactQuality.length) return exactQuality.slice(0, 1);
      }
      return [];
    };
    if (directAwAnimeId) {
      const directRows = await awDbLookupById(directAwAnimeId, ep);
      if (signal?.aborted) return [];
      if (directRows.length) {
        const directSources = await buildAwSources(directRows);
        if (directSources.length) return directSources;
      }
    }
    // ── DB-first path: aw_links (142k pre-loaded) — أسرع بـ ~10x من Algolia ─
    if (_anilistId) {
      const dbRows = await awDbLookup(_anilistId, ep);
      if (signal?.aborted) return [];
      if (dbRows.length) {
        console.log(`[AW] DB-hit: ${dbRows.length} rows for anilistId=${_anilistId} ep${ep}`);
        if (availabilityOnly) {
          // Fast availability path: استخرج الجودات مباشرة من صفوف DB بدون scraping لـ KF/MF/ST
          const seenFastQ = new Set<string>();
          const fastRows: UnifiedSource[] = [];
          for (const row of dbRows) {
            const srvName = String(row.server || "").toUpperCase();
            if (srvName === "VT") continue;
            const q = normalizeAwQuality(`${row.quality || ""} ${row.server || ""} ${row.ep_id || ""} ${row.link || ""}`);
            if (seenFastQ.has(q)) continue;
            seenFastQ.add(q);
            const qRank = q === "1080p" ? 22 : q === "720p" ? 21 : q === "480p" ? 10 : 5;
            fastRows.push({
              name: `AnimeWitcher · ${q} · ${srvName}`,
              url: row.link,
              quality: q,
              qualityRank: qRank,
              site: "animewitcher",
              verified: true,
            });
          }
          if (fastRows.length > 0) {
            return fastRows;
          }
          const dbSources = await awBuildSourcesFromDb(dbRows, signal);
          if (signal?.aborted) return [];
          const dbQualities = new Set(dbSources.map(source => normalizeAwQuality(
            `${source.quality || ""} ${source.name || ""}`,
          )));
          if (dbSources.length && dbQualities.size >= 2) {
            return dbSources.map(source => ({
              ...source,
              url: source.directUrl || source.url,
              name: source.name || `AnimeWitcher · ${source.quality || "720p"}`,
              verified: true,
            }));
          }
          console.log(`[AW] DB availability incomplete (${dbQualities.size} quality tiers) — refreshing Firestore`);
        }
        const dbSources = await buildAwSources(dbRows);
        if (signal?.aborted) return [];
        const dbQualities = new Set(dbSources.map(source => normalizeAwQuality(
          `${source.quality || ""} ${source.name || ""}`,
        )));
        if (dbSources.length && (requestedQuality || dbQualities.size >= 2)) {
          console.log(`[AW] ✅ DB-path: ${dbSources.length} sources`);
          return dbSources;
        }
        console.log(`[AW] DB playback incomplete (${dbQualities.size} quality tiers) — refreshing Firestore`);
      }
      /* Latest-episode cards can carry an AniList id that was resolved from a
         title while the imported AW rows still have a null/older id. Recheck
         the exact title before falling back to the slower Algolia path so all
         stored qualities for this episode remain visible. */
      const titleRows = await awDbLookupByTitle(title, ep);
      if (signal?.aborted) return [];
      if (titleRows.length) {
        const titleSources = await buildAwSources(titleRows);
        if (signal?.aborted) return [];
        const titleQualities = new Set(titleSources.map(source => normalizeAwQuality(
          `${source.quality || ""} ${source.name || ""}`,
        )));
        if (titleSources.length && (requestedQuality || titleQualities.size >= 2)) return titleSources;
      }
    }
    // title fallback (بدون anilistId)
    if (!_anilistId) {
      const titleRows = await awDbLookupByTitle(title, ep);
      if (signal?.aborted) return [];
      if (titleRows.length) {
        const titleSources = await buildAwSources(titleRows);
        if (signal?.aborted) return [];
        const titleQualities = new Set(titleSources.map(source => normalizeAwQuality(
          `${source.quality || ""} ${source.name || ""}`,
        )));
        if (titleSources.length && (requestedQuality || titleQualities.size >= 2)) return titleSources;
      }
    }

    // ── Algolia → Firestore fallback (DB miss) ──────────────────────────────
    // 1. بحث Algolia بـ credentials جديدة (D8LH9I7ZL7) — تعمل مباشرة من VPS
    let animeId: string | null = null;

    const allQueries = titleQueries(title, english, variants);
    const queries = availabilityOnly ? allQueries.slice(0, 3) : allQueries;
    for (const q of queries) {
      if (signal?.aborted) return [];
      const hits = await awAlgoliaSearch(q, signal);
      if (!hits.length) continue;

      let bestHit: any = null, bestScore = 0, bestIdScore = 0;
      for (const h of hits) {
        const hName    = String(h.name || "");
        const hObjId   = String(h.objectID || "");
        const engTitle = h.details?.english_title || "";
        const s = Math.max(
          similarity(hName, title),
          english ? similarity(hName, english) : 0,
          asciiSimilarity(q, hName),
          engTitle ? similarity(engTitle, title) : 0,
          english && engTitle ? similarity(engTitle, english) : 0,
        );
        // objectID tiebreaker: يُفضَّل الـ ID الأقرب للعنوان (يمنع "One Piece Live Action" من سرقة "One Piece")
        const idScore = Math.max(
          similarity(hObjId, title),
          english ? similarity(hObjId, english) : 0,
        );
        // نختار إذا كانت النتيجة أعلى، أو مساوية لكن idScore أفضل
        if (s > bestScore || (s === bestScore && idScore > bestIdScore)) {
          bestScore = s; bestIdScore = idScore; bestHit = h;
        }
      }
      if (!bestHit || bestScore < 0.35) continue;

      // objectID من Algolia = document ID في Firestore anime_list
      animeId = String(bestHit.objectID || "");
      console.log(`[AW] match: "${bestHit.name}" score=${bestScore.toFixed(2)} → id="${animeId}"`);
      break;
    }
    if (!animeId) return [];

    // 2. جلب episode ID — fast path أولاً (بناء مباشر)، ثم full scan fallback
    let epId: string | null = await awDirectEpId(animeId, ep, signal);

    if (epId) {
      console.log(`[AW] ep${ep} → direct id="${epId}"`);
    } else {
      if (signal?.aborted) return [];
      // fallback: جلب قائمة كاملة (بطيء لأنمي طويل مثل One Piece)
      console.log(`[AW] direct miss for ep${ep} — falling back to full scan`);
      const eps = await awFetchEpisodes(animeId, signal);
      if (!eps.length) { console.warn(`[AW] no episodes for "${animeId}"`); return []; }
      const epObj = eps.find(e => Math.round(e.num) === ep)
        || eps.find(e => Math.abs(e.num - ep) < 0.6);
      if (!epObj) return [];
      epId = epObj.id;
      console.log(`[AW] ep${ep} → fallback scan id="${epId}"`);
    }

    // 3. جلب servers + episode doc بالتوازي
    const [rawServers, epDoc] = await Promise.all([
      awFetchServers(animeId, epId, signal),
      awFetchEpDoc(animeId, epId, signal),
    ]);
    if (signal?.aborted) return [];
    if (!rawServers.length && !epDoc.bunny_video_id) return [];

    // Read every AW server row during availability. Returning one hard-coded
    // 720p row here hid 1080p/480p for new episodes not yet in aw_links.
    if (availabilityOnly) {
      const seenQuality = new Set<string>();
      const rows = rawServers.map(srv => {
        const quality = normalizeAwQuality(
          `${srv.quality || ""} ${srv.name || ""} ${srv.url || ""}`,
        );
        return {
          name: `AnimeWitcher · ${quality} · الحلقة موجودة`,
          url: "",
          quality,
          qualityRank: quality === "1080p" ? 22 : quality === "720p" ? 21 : quality === "480p" ? 10 : 5,
          site: "animewitcher",
          verified: true,
        } as UnifiedSource;
      }).filter(row => {
        if (seenQuality.has(row.quality!)) return false;
        seenQuality.add(row.quality!);
        return true;
      });
      if (rows.length) return rows;
      return [{
        name: "AnimeWitcher · 1080p · الحلقة موجودة",
        url: "",
        quality: "1080p",
        qualityRank: 22,
        site: "animewitcher",
        verified: true,
      }];
    }

    const sources: UnifiedSource[] = [];
    const seenUrls = new Set<string>();
    const awServerPriority: Record<string, number> = {
      PD: 100, SF: 95, KF: 80, MF2: 60, MF: 50, ST: 30, VT: 20,
    };

    const sortedRawServers = [...rawServers].sort(
      (a, b) => (awServerPriority[String(b.name || "").toUpperCase()] || 0)
        - (awServerPriority[String(a.name || "").toUpperCase()] || 0),
    ).filter(srv => {
      const srvName = String(srv.name || "").toUpperCase();
      const q = String(srv.quality || "720p").replace(/p$/i, "p");
      if (
        requestedQuality &&
        srvName !== "VT" &&
        normalizeAwQuality(`${q} ${srv.name || ""} ${srv.url || ""}`) !== requestedQuality
      ) return false;
      return true;
    });

    const resolveSingleAwServer = async (srv: { name: string; url: string; quality: string }): Promise<Array<{ key: string; source: UnifiedSource }>> => {
      const out: Array<{ key: string; source: UnifiedSource }> = [];
      if (signal?.aborted) return out;
      const srvName = String(srv.name || "").toUpperCase();
      const q       = normalizeAwQuality(`${srv.quality || ""} ${srv.name || ""} ${srv.url || ""}`);
      const qRank   = q === "1080p" ? 22 : q === "720p" ? 21 : q === "480p" ? 10 : 5;
      const qLabel  = q === "1080p" ? "FHD 1080p" : q === "720p" ? "HD 720p" : q;

      if (srvName === "PD") {
        const direct = awResolvePd(srv.url);
        if (direct) {
          out.push({
            key: direct,
            source: {
              name: `AnimeWitcher · ${qLabel} · PD`,
              url: srv.url, quality: q, qualityRank: qRank + 2,
              site: "animewitcher",
              directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(direct)}&ref=${encodeURIComponent("https://pixeldrain.com/")}`,
              directType: "mp4",
            },
          });
        }
      } else if (srvName === "SF") {
        try {
          const sfDirect = await awResolveSf(srv.url, signal);
          if (sfDirect) {
            out.push({
              key: sfDirect,
              source: {
                name: `AnimeWitcher · ${qLabel} · SF`,
                url: srv.url, quality: q, qualityRank: qRank + 2,
                site: "animewitcher",
                directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(sfDirect)}&ref=${encodeURIComponent("https://firestream.to/")}`,
                directType: "mp4",
                headers: { Referer: "https://firestream.to/", Origin: "https://firestream.to" },
              },
            });
          }
        } catch {}
      } else if (srvName === "KF") {
        try {
          const kfDirect = await awResolveKf(srv.url, signal);
          if (kfDirect) {
            out.push({
              key: kfDirect,
              source: {
                name: `AnimeWitcher · ${qLabel} · KF`,
                url: srv.url, quality: q, qualityRank: qRank + 1,
                site: "animewitcher",
                directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(kfDirect)}&ref=${encodeURIComponent("https://krakenfiles.com/")}`,
                directType: "mp4",
                headers: { Referer: "https://krakenfiles.com/", Origin: "https://krakenfiles.com/" },
              },
            });
          }
        } catch {}
      } else if (srvName === "MF" || srvName === "MF2") {
        try {
          const mfDirect = await extractMediafireDirect(srv.url);
          if (mfDirect) {
            out.push({
              key: mfDirect,
              source: {
                name: `AnimeWitcher · ${qLabel} · ${srvName}`,
                url: srv.url, quality: q, qualityRank: qRank + (srvName === "MF2" ? 1 : 0),
                site: "animewitcher",
                directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(mfDirect)}&ref=${encodeURIComponent("https://www.mediafire.com/")}`,
                directType: "mp4",
              },
            });
          }
        } catch {}
      } else if (srvName === "ST") {
        try {
          const stHtml = await fetch(srv.url, {
            headers: { ...BASE_HDRS, Referer: "https://streamtape.com/" },
            signal: awRequestSignal(signal, 8_000),
          }).then(r => r.ok ? r.text() : "").catch(() => "");
          const stResult = parseStreamtape(stHtml);
          if (stResult) {
            out.push({
              key: stResult.url,
              source: {
                name: `AnimeWitcher · ${qLabel} · ST`,
                url: srv.url, quality: q, qualityRank: qRank,
                site: "animewitcher",
                directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(stResult.url)}&ref=${encodeURIComponent("https://streamtape.com/")}`,
                directType: "mp4",
              },
            });
          }
        } catch {}
      } else if (srvName === "VT") {
        try {
          const vtResult = await extractVideoDeep(srv.url, srv.url);
          if (vtResult) {
            if (vtResult.type === "hls") {
              const hlsVariants = await awResolveHlsVariants(vtResult.url, srv.url);
              for (const variant of hlsVariants) {
                if (requestedQuality && normalizeAwQuality(variant.label) !== requestedQuality) continue;
                const directUrl = `/api/anime/hls-proxy?url=${encodeURIComponent(variant.url)}&ref=${encodeURIComponent(srv.url)}`;
                out.push({
                  key: variant.url,
                  source: {
                    name: `AnimeWitcher · ${variant.label} · VT`,
                    url: srv.url, quality: variant.label, qualityRank: variant.rank,
                    site: "animewitcher", directUrl, directType: "hls",
                  },
                });
              }
            } else {
              const directUrl = `/api/anime/video-proxy?url=${encodeURIComponent(vtResult.url)}&ref=${encodeURIComponent(srv.url)}`;
              out.push({
                key: vtResult.url,
                source: {
                  name: `AnimeWitcher · ${qLabel} · VT`,
                  url: srv.url, quality: q, qualityRank: qRank,
                  site: "animewitcher", directUrl, directType: "mp4",
                },
              });
            }
          }
        } catch {}
      }
      return out;
    };

    const resolvedLists = await Promise.allSettled(sortedRawServers.map(resolveSingleAwServer));
    for (const resItem of resolvedLists) {
      if (resItem.status !== "fulfilled") continue;
      for (const { key, source } of resItem.value) {
        if (seenUrls.has(key)) continue;
        seenUrls.add(key);
        sources.push(source);
      }
    }
    if (requestedQuality && sources.length) {
      if (rawServers.length) {
        awDbSaveLinks(animeId, animeId, _anilistId, ep, epId!, rawServers).catch(() => {});
      }
      return sources.slice(0, 1);
    }

    // BUNNY: محذوف 2026-07-28 — vz-*.b-cdn.net "Domain suspended or not configured"

    console.log(`[AW] ✅ ${sources.length} sources for "${animeId}" ep${ep}`);

    // ── حفظ نتائج Algolia في DB تلقائياً (يُغني عن Algolia في المرة القادمة) ──
    if (sources.length && rawServers.length) {
      const animeName = animeId; // animeId = string title in AW
      awDbSaveLinks(animeId, animeName, _anilistId, ep, epId!, rawServers).catch(() => {});
    }

    return sources;
  } catch (e) {
    console.warn("[AW] getAnimeWitcherSources err:", e);
    return [];
  }
}



// ════════════════════════════════════════════════════════════════════
//  ANIMEHUB (123animehub.cc) — ياباني مترجم · HLS عبر echovideo.ru
//  Flow: /ajax/film/search?keyword= → slug →
//        /ajax/episode/info?epr={slug}/1/{ep} → target embed URL →
//        echovideo origin/hs/getSources?id= → HLS m3u8
// ════════════════════════════════════════════════════════════════════
const ANIMEHUB_BASE = "https://123animehub.cc";
const ANIMEHUB_UA   = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

async function getAnimeHubSources(
  title: string, english: string | null, ep: number
): Promise<UnifiedSource[]> {
  try {
    // 1. Build candidate keywords (English preferred, romaji fallback)
    const keywords: string[] = [];
    for (const t of [english, title].filter(Boolean) as string[]) {
      const clean = t.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
      if (clean) keywords.push(clean);
      // First 2–3 words shortcut (helps when full title has season suffix)
      const words = clean.split(/\s+/).filter((w: string) => w.length > 1);
      if (words.length >= 2) {
        const short = words.slice(0, 3).join(" ");
        if (short !== clean) keywords.push(short);
      }
    }

    // Simple title similarity helper (lower-case word overlap ratio)
    function ahSimilarity(a: string, b: string): number {
      const tok = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, " ").split(/\s+/).filter(Boolean);
      const ta = new Set(tok(a)); const tb = new Set(tok(b));
      if (!ta.size || !tb.size) return 0;
      let shared = 0; ta.forEach(w => { if (tb.has(w)) shared++; });
      return shared / Math.max(ta.size, tb.size);
    }

    // 2. Search for slug candidates — scored by title similarity, best first
    interface AHCandidate { slug: string; displayTitle: string; score: number; }
    let allCandidates: AHCandidate[] = [];
    for (const keyword of keywords) {
      try {
        const r = await fetch(
          `${ANIMEHUB_BASE}/ajax/film/search?keyword=${encodeURIComponent(keyword)}&_=${Date.now()}`,
          {
            headers: {
              "X-Requested-With": "XMLHttpRequest",
              "Referer": ANIMEHUB_BASE + "/",
              "Accept": "application/json",
              "User-Agent": ANIMEHUB_UA,
            },
            signal: AbortSignal.timeout(8_000),
          }
        );
        if (!r.ok) continue;
        const d: any = await r.json();
        const html: string = d?.html || d?.content || "";
        // Extract slug + display title from each result item
        const itemRe = /href="\/anime\/([^"?#]+)"[^>]*>([^<]+)</g;
        let m: RegExpExecArray | null;
        while ((m = itemRe.exec(html)) !== null) {
          const slug  = m[1].replace(/\/$/, "");
          const dTitle = m[2].trim();
          if (allCandidates.some(c => c.slug === slug)) continue;
          const bestScore = Math.max(
            ahSimilarity(dTitle, english || title),
            ahSimilarity(dTitle, title),
          );
          allCandidates.push({ slug, displayTitle: dTitle, score: bestScore });
        }
        if (allCandidates.length > 0) break;
      } catch { /* try next keyword */ }
    }
    if (!allCandidates.length) return [];

    // Sort by similarity descending — exact/best match first
    allCandidates.sort((a, b) => b.score - a.score);
    // Reject if best match score is too low — prevents fetching a completely wrong anime
    if (allCandidates[0].score < 0.35) return [];
    const slugCandidates = allCandidates.map(c => c.slug);

    // 3. Try each slug — fetch episode info and extract HLS
    for (const slug of slugCandidates.slice(0, 6)) {
      try {
        // The epr param is {slug}/{season}/{episode}; season is always 1 on animehub
        const epr = `${slug}/1/${ep}`;
        const epR = await fetch(
          `${ANIMEHUB_BASE}/ajax/episode/info?epr=${encodeURIComponent(epr)}&ts=1&_=${Date.now()}`,
          {
            headers: {
              "Referer": `${ANIMEHUB_BASE}/anime/${slug}`,
              "X-Requested-With": "XMLHttpRequest",
              "Accept": "application/json, text/javascript, */*; q=0.01",
              "User-Agent": ANIMEHUB_UA,
            },
            signal: AbortSignal.timeout(10_000),
          }
        );
        if (!epR.ok) continue;
        const epData: any = await epR.json();
        const embedUrl: string = epData?.target || epData?.link || epData?.url || "";
        if (!embedUrl || !embedUrl.startsWith("http")) continue;

        // 4. Identify embed ID and origin from the embed URL
        const embedMatch = embedUrl.match(/\/embed-[^/]*\/([A-Za-z0-9+/=_%-]+)$/);
        if (!embedMatch) continue;
        const encodedId = embedMatch[1];
        const embedOrigin = new URL(embedUrl).origin;

        // 5. Fetch embed page to get session cookie
        const embedR = await fetch(embedUrl, {
          headers: { "User-Agent": ANIMEHUB_UA, "Referer": `${ANIMEHUB_BASE}/` },
          signal: AbortSignal.timeout(10_000),
        });
        if (!embedR.ok) continue;
        const rawCookie = embedR.headers.get("set-cookie") || "";
        const cookie    = rawCookie ? rawCookie.split(";")[0].trim() : "";

        // 6. Call getSources API
        const srcR = await fetch(`${embedOrigin}/hs/getSources?id=${encodedId}`, {
          headers: {
            "Referer": embedUrl,
            "Accept": "*/*",
            "User-Agent": ANIMEHUB_UA,
            "X-Requested-With": "XMLHttpRequest",
            ...(cookie ? { "Cookie": cookie } : {}),
          },
          signal: AbortSignal.timeout(10_000),
        });
        if (!srcR.ok) continue;
        const srcData: any = await srcR.json();
        if (!srcData) continue;

        // 7. Extract HLS URL from response
        let hlsUrl: string | null = null;
        if (typeof srcData.sources === "string" && srcData.sources.startsWith("http")) {
          hlsUrl = srcData.sources;
        } else if (Array.isArray(srcData.sources) && srcData.sources.length > 0) {
          const first = srcData.sources[0];
          hlsUrl = first?.file || first?.src || first?.url || null;
        }
        if (!hlsUrl || !hlsUrl.startsWith("http")) continue;

        const proxied = `/api/anime/hls-proxy?url=${encodeURIComponent(hlsUrl)}&ref=${encodeURIComponent(embedOrigin + "/")}`;
        return [{
          name:        "AnimeHub · ياباني مترجم",
          url:         proxied,
          quality:     "1080p",
          qualityRank: 9,
          site:        "animehub",
          directUrl:   proxied,
          directType:  "hls",
        }];
      } catch { continue; }
    }
    return [];
  } catch { return []; }
}


// ════════════════════════════════════════════════════════════════════
//  ANIMEGG (www.animegg.org) — ياباني مترجم · MP4 مباشر عبر video-proxy
//  Flow (Anivexa): /search/?q= → /series/{slug} → anm_det_pop links
//        → data-toggle="tab" embed tabs → /embed/{id} → videoSources
// ════════════════════════════════════════════════════════════════════
const ANIMEGG_BASE = "https://www.animegg.org";

async function getAnimeGGSources(
  title: string, english: string | null, ep: number
): Promise<UnifiedSource[]> {
  try {
    const q = (english || title).replace(/[^\w\s]/g, " ").trim();

    // 1. Search (trailing slash required!) → /series/{slug} links
    const searchHtml = await cfGet(
      `${ANIMEGG_BASE}/search/?q=${encodeURIComponent(q)}`,
      { "Referer": ANIMEGG_BASE },
    );
    if (!searchHtml) return [];

    // Parse series from <a class="...mse..." href="/series/{slug}">
    const slugCandidates: { slug: string; text: string }[] = [];
    for (const m of searchHtml.matchAll(/<a\b[^>]*class=["'][^"']*\bmse\b[^"']*["'][^>]*>[\s\S]*?<\/a>/gi)) {
      const tag = m[0].match(/<a\b[^>]*>/i)?.[0] ?? "";
      const href = tag.match(/href=["']([^"']+)["']/i)?.[1] ?? "";
      const slug = href.match(/^\/series\/([^/?#]+)/)?.[1];
      if (!slug) continue;
      const strong = m[0].match(/<strong[^>]*>([\s\S]*?)<\/strong>/i)?.[1];
      slugCandidates.push({ slug, text: strong ? strong.replace(/<[^>]+>/g, "").trim() : slug.replace(/-/g, " ") });
    }
    // Fallback: any /series/ href
    if (!slugCandidates.length) {
      for (const m of searchHtml.matchAll(/href="(\/series\/[^"?#]+)"/gi)) {
        const slug = m[1].replace("/series/", "");
        if (!slug.includes("/page/") && !slugCandidates.find(c => c.slug === slug))
          slugCandidates.push({ slug, text: slug.replace(/-/g, " ") });
      }
    }
    if (!slugCandidates.length) return [];

    // 2. Best match by title similarity
    const scored = slugCandidates.slice(0, 8).map(c => ({
      slug: c.slug, score: similarity(q, c.text)
    })).sort((a, b) => b.score - a.score);
    if (!scored[0] || scored[0].score < 0.1) return [];
    const seriesSlug = scored[0].slug;

    // 3. Build episode URL directly: /{seriesSlug}-episode-{N}
    // AnimeGG series pages only show the latest ~15 episodes (pagination),
    // so we construct the URL directly instead of searching the series page.
    let epPath: string | null = `/${seriesSlug}-episode-${ep}`;

    // Verify the direct URL is a real episode page (not soft-404)
    const testHtml = await cfGet(
      `${ANIMEGG_BASE}${epPath}`,
      { "Referer": `${ANIMEGG_BASE}/series/${seriesSlug}` },
    );
    const hasTabs = testHtml && (
      testHtml.includes('data-version="subbed"') ||
      testHtml.includes("data-version='subbed'") ||
      testHtml.includes('data-version=&quot;subbed&quot;')
    );
    if (!hasTabs) {
      // Fallback: load series page and scan episode list (works for recent eps)
      const seriesHtml = await cfGet(
        `${ANIMEGG_BASE}/series/${seriesSlug}`,
        { "Referer": `${ANIMEGG_BASE}/search/?q=${encodeURIComponent(q)}` },
      );
      if (!seriesHtml) return [];
      epPath = null;
      for (const m of seriesHtml.matchAll(/<a\b[^>]*class=["'][^"']*anm_det_pop[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)) {
        const tag = m[0].match(/<a\b[^>]*>/i)?.[0] ?? "";
        const href = (tag.match(/href=["']([^"']+)["']/i)?.[1] ?? "").split("#")[0];
        const strong = (m[0].match(/<strong[^>]*>([\s\S]*?)<\/strong>/i)?.[1] ?? "").replace(/<[^>]+>/g, "").trim();
        const numM = strong.match(/\b(\d+)\s*$/);
        if (numM && parseInt(numM[1]) === ep && href) {
          epPath = href.startsWith("/") ? href : "/" + href;
          break;
        }
      }
      if (!epPath) return [];
    }

    // 4. Episode page → server tabs (data-toggle="tab" data-id data-version)
    const epUrl  = `${ANIMEGG_BASE}${epPath}`;
    // Reuse testHtml if it was fetched for the direct URL (same page); otherwise fetch now
    const epHtml = (hasTabs && testHtml) ? testHtml
      : await cfGet(epUrl, { "Referer": `${ANIMEGG_BASE}/series/${seriesSlug}` });
    if (!epHtml) return [];

    const tabs: { embedId: string; server: string }[] = [];
    for (const m of epHtml.matchAll(/<a\b[^>]*data-toggle=["']tab["'][^>]*>/gi)) {
      const tag = m[0];
      const getA = (n: string) => tag.match(new RegExp(`\\b${n}=["']([^"']*)["']`, "i"))?.[1] ?? "";
      const embedId = getA("data-id");
      const version = (getA("data-version") || "").toLowerCase();
      const server  = getA("data-mirror") || "AnimeGG";
      // Only keep subbed versions — skip any dubbed/dub/english-dub content
      if (!embedId) continue;
      if (version && !version.includes("sub")) continue;
      if (!tabs.find(t => t.embedId === embedId)) tabs.push({ embedId, server });
    }
    // No fallback: if no subbed tabs found, this episode has no subtitled version
    if (!tabs.length) return [];

    // 5. Fetch embed pages → videoSources[{file, label, bk}] + tracks[{file, label, kind}]
    const sources: UnifiedSource[] = [];
    for (const tab of tabs.slice(0, 3)) {
      const embedUrl  = `${ANIMEGG_BASE}/embed/${tab.embedId}`;
      const embedHtml = await cfGet(embedUrl, { "Referer": epUrl });
      if (!embedHtml) continue;

      const vsMatch = /var\s+videoSources\s*=\s*(\[[\s\S]*?\]);/.exec(embedHtml);
      if (!vsMatch) continue;

      /* Extract subtitle tracks: var tracks = [...] */
      let embedSubUrl: string | undefined;
      const tracksMatch = /var\s+tracks\s*=\s*(\[[\s\S]*?\]);/.exec(embedHtml);
      if (tracksMatch) {
        try {
          const tracksJson = tracksMatch[1]
            .replace(/([{,]\s*)([a-zA-Z_]\w*)\s*:/g, '$1"$2":')
            .replace(/:\s*'([^']*)'/g, ': "$1"');
          const tracks: Array<{ file?: string; label?: string; kind?: string }> = JSON.parse(tracksJson);
          /* Prefer explicit captions/subtitles kind; fallback to any non-thumbnail track */
          const subTrack =
            tracks.find(t => (t.kind === "captions" || t.kind === "subtitles") && t.file?.startsWith("http")) ||
            tracks.find(t => t.kind !== "thumbnails" && t.kind !== "chapters" && t.file?.startsWith("http"));
          if (subTrack?.file) {
            const rawProxy = `/api/anime/proxy-text?url=${encodeURIComponent(subTrack.file)}&ref=${encodeURIComponent(embedUrl)}`;
            embedSubUrl = `/api/anime/translate-vtt?url=${encodeURIComponent(rawProxy)}&from=en&to=ar`;
          }
        } catch { /* bad JSON */ }
      }

      try {
        const json = vsMatch[1]
          .replace(/([{,]\s*)([a-zA-Z_]\w*)\s*:/g, '$1"$2":')
          .replace(/:\s*'([^']*)'/g, ': "$1"');
        const arr: { file?: string; label?: string; bk?: string }[] = JSON.parse(json);
        for (const item of arr) {
          if (!item.file) continue;
          let finalUrl = item.file.startsWith("http") ? item.file : `${ANIMEGG_BASE}${item.file}`;
          // bk = backup embed URL (base64 of URL-encoded href) — it decodes to an embed page
          // (e.g. mp4upload.com/embed-*.html), NOT a direct video URL, so we do NOT use it
          // as finalUrl. The primary /play/N/video.mp4 URL works via video-proxy.
          const proxied = `/api/anime/video-proxy?url=${encodeURIComponent(finalUrl)}&ref=${encodeURIComponent(embedUrl)}`;
          const label   = item.label || "360p";
          const rank    = label.includes("1080") ? 10 : label.includes("720") ? 9 : 7;
          sources.push({
            name: `AnimeGG · ${tab.server} · ${label} · ياباني مترجم`,
            url: finalUrl, quality: label, qualityRank: rank,
            site: "animegg", directUrl: proxied, directType: "mp4",
            subtitleUrl: embedSubUrl,
          });
        }
      } catch { /* bad JSON */ }
    }
    return sources;
  } catch { return []; }
}


// ════════════════════════════════════════════════════════════════════
//  ALLMANGA (via AllAnime API — api.allanime.day)
//  صوت ياباني + ترجمة إنجليزية | AES-CTR + hex decode + AES-CBC
// ════════════════════════════════════════════════════════════════════
const ALLANIME_API   = "https://api.allanime.day";
const ALLANIME_REF   = "https://youtu-chan.com";   // allmanga.to → 400; youtu-chan.com → 200 ✅
const ALLANIME_UA    = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:150.0) Gecko/20100101 Firefox/150.0";
const ALLANIME_PASS  = "Xot36i3lK3:v1";
const ALLANIME_EP_H  = "d405d0edd690624b66baba3068e0edc3ac90f1597d898a1ec8db4e5c43c00fec";

const ALLANIME_HEX: Record<string, string> = {
  "79":"A","7a":"B","7b":"C","7c":"D","7d":"E","7e":"F","7f":"G","70":"H","71":"I","72":"J",
  "73":"K","74":"L","75":"M","76":"N","77":"O","68":"P","69":"Q","6a":"R","6b":"S","6c":"T",
  "6d":"U","6e":"V","6f":"W","60":"X","61":"Y","62":"Z","59":"a","5a":"b","5b":"c","5c":"d",
  "5d":"e","5e":"f","5f":"g","50":"h","51":"i","52":"j","53":"k","54":"l","55":"m","56":"n",
  "57":"o","48":"p","49":"q","4a":"r","4b":"s","4c":"t","4d":"u","4e":"v","4f":"w","40":"x",
  "41":"y","42":"z","08":"0","09":"1","0a":"2","0b":"3","0c":"4","0d":"5","0e":"6","0f":"7",
  "00":"8","01":"9","15":"-","16":".","67":"_","46":"~","02":":","17":"/","07":"?","1b":"#",
  "63":"[","65":"]","78":"@","19":"!","1c":"$","1e":"&","10":"(","11":")","12":"*","13":"+",
  "14":",","03":";","05":"=","1d":"%",
};

let _aaKey: CryptoKey | null = null;
let _aaKeyGcm: CryptoKey | null = null;
async function getAllAnimeKey(): Promise<CryptoKey> {
  if (_aaKey) return _aaKey;
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ALLANIME_PASS));
  _aaKey = await crypto.subtle.importKey("raw", h, { name: "AES-CTR" }, false, ["decrypt"]);
  return _aaKey;
}
async function getAllAnimeKeyGcm(): Promise<CryptoKey> {
  if (_aaKeyGcm) return _aaKeyGcm;
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ALLANIME_PASS));
  _aaKeyGcm = await crypto.subtle.importKey("raw", h, { name: "AES-GCM" }, false, ["decrypt"]);
  return _aaKeyGcm;
}
async function aaDecryptB64(b64: string): Promise<string> {
  const buf = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  // محاولة AES-GCM أولاً (anipy-cli): iv=12 بايت، ciphertext+tag=باقي البيانات
  try {
    const iv = buf.slice(0, 12);
    const cipherAndTag = buf.slice(12); // SubtleCrypto يتوقع tag مُلحقة بنهاية ciphertext
    const keyGcm = await getAllAnimeKeyGcm();
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, keyGcm, cipherAndTag);
    return new TextDecoder().decode(plain);
  } catch { /* fallback → AES-CTR */ }
  // Fallback: AES-CTR (legacy format)
  const ctr = new Uint8Array(16); ctr.set(buf.slice(1, 13)); ctr[15] = 2;
  const key = await getAllAnimeKey();
  const ctLen = buf.length - 13 - 16;
  const plain = await crypto.subtle.decrypt({ name: "AES-CTR", counter: ctr, length: 32 }, key, buf.slice(13, 13 + ctLen));
  return new TextDecoder().decode(plain);
}
function aaHexDecode(hex: string): string {
  let out = "";
  for (let i = 0; i < hex.length; i += 2) out += ALLANIME_HEX[hex.substring(i, i+2).toLowerCase()] ?? hex.substring(i, i+2);
  return out;
}
async function aaUnsDec(hex: string): Promise<string> {
  const hexToU8 = (h: string) => { const b = new Uint8Array(h.length/2); for (let i=0;i<b.length;i++) b[i]=parseInt(h.slice(i*2,i*2+2),16); return b; };
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode("kiemtienmua911ca"), { name: "AES-CBC" }, false, ["decrypt"]);
  const p = await crypto.subtle.decrypt({ name: "AES-CBC", iv: new TextEncoder().encode("1234567890oiuytr") }, k, hexToU8(hex));
  return new TextDecoder().decode(p);
}
async function aaPost(gql: string, vars: object): Promise<any> {
  const r = await fetch(`${ALLANIME_API}/api`, {
    method: "POST",
    headers: { "User-Agent": ALLANIME_UA, "Referer": ALLANIME_REF, "Origin": ALLANIME_REF, "Content-Type": "application/json" },
    body: JSON.stringify({ variables: vars, query: gql }),
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`AllAnime POST ${r.status}`);
  const j = await r.json() as any;
  if (j?.data?.tobeparsed) j.data = JSON.parse(await aaDecryptB64(j.data.tobeparsed));
  return j.data;
}
async function aaGet(url: string): Promise<any> {
  const r = await fetch(url, { headers: { "User-Agent": ALLANIME_UA, "Referer": ALLANIME_REF, "Origin": ALLANIME_REF }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error(`AllAnime GET ${r.status}`);
  const j = await r.json() as any;
  if (j?.data?.tobeparsed) j.data = JSON.parse(await aaDecryptB64(j.data.tobeparsed));
  return j.data;
}

async function getAllMangaSources(
  title: string, english: string | null, ep: number, anilistId?: number,
): Promise<UnifiedSource[]> {
  try {
    const q = english || title;
    // 1. Search
    const sd = await aaPost(
      `query($search:SearchInput $limit:Int $page:Int $translationType:VaildTranslationTypeEnumType $countryOrigin:VaildCountryOriginEnumType){shows(search:$search limit:$limit page:$page translationType:$translationType countryOrigin:$countryOrigin){edges{_id name englishName nativeName availableEpisodes aniListId __typename}}}`,
      { search: { allowAdult: false, allowUnknown: false, query: q }, limit: 40, page: 1, translationType: "sub", countryOrigin: "ALL" }
    );
    const results: any[] = sd?.shows?.edges ?? [];
    if (!results.length) return [];

    // 2. Best match — AniList ID أولاً، ثم مطابقة الاسم
    const normQ = q.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    let best = results[0];
    for (const r of results) {
      if (anilistId && String(r.aniListId) === String(anilistId)) { best = r; break; }
      const names = [r.name, r.englishName].filter(Boolean).map((s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
      if (names.includes(normQ)) { best = r; break; }
    }

    // 3. Episode sources — API schema updated 2026-07: sourceUrls is now a scalar Object
    //    (no subfield selection allowed); variables must be non-nullable (String!).
    //    Response wraps result in tobeparsed AES-GCM at top-level data field.
    const EP_GQL = `query($showId:String! $translationType:VaildTranslationTypeEnumType! $episodeString:String!){episode(showId:$showId translationType:$translationType episodeString:$episodeString){sourceUrls}}`;
    const epRaw = await aaPost(EP_GQL, {
      showId: best._id,
      translationType: "sub",
      episodeString: String(ep),
    }).catch(() => null);

    // 4. استخراج sourceUrls — aaPost يفكّ تشفير tobeparsed تلقائياً على مستوى data
    //    بعد الفكّ، epRaw = {episode:{sourceUrls:[...]}} أو {episode:{sourceUrls: Object/string}}
    let srcUrls: any[] = [];
    if (epRaw?.episode?.sourceUrls) {
      const sv = epRaw.episode.sourceUrls;
      if (Array.isArray(sv)) {
        srcUrls = sv;
      } else if (typeof sv === "string") {
        try { srcUrls = JSON.parse(sv); } catch { srcUrls = []; }
      } else if (sv && typeof sv === "object") {
        // sourceUrls قد تكون Object بمفاتيح رقمية ({0:{...}, 1:{...}}) — حوّلها لمصفوفة
        srcUrls = Object.values(sv);
      }
    }
    if (!srcUrls.length) return [];

    // 5. معالجة المصادر بالأولوية:
    //    player/Yt-mp4 → MP4 مباشر من fast4speed (الأفضل) ← أولاً
    //    mp4upload     → embed scrape                    ← ثانياً
    //    clock.json    → 500 من VPS — تُتجاهل
    //    Ss-Hls        → streamsb ميت — تُتجاهل
    const sources: UnifiedSource[] = [];
    const HDRS = { "User-Agent": ALLANIME_UA, "Referer": ALLANIME_REF + "/" };

    // مرور أول: Yt-mp4 / player (مصدر مباشر — الأسرع والأوثق)
    // AllAnime "player" type → fast4speed CDN (MP4/HLS مباشر).
    // بعض الحلقات ترجع رابط صفحة HTML بدل ملف وسائط → نُصفِّي بـ domain/extension.
    for (const src of srcUrls) {
      if (src.type !== "player") continue;
      const url: string = src.sourceUrl ?? "";
      if (!url || !url.startsWith("http")) continue;
      // نقبل fast4speed CDN أو أي رابط يحتوي امتداد وسائط مباشر
      const isFast4Speed = url.includes("fast4speed") || url.includes("tools.fast4speed");
      const isDirectExt  = /\.(mp4|m3u8|webm|mkv)(\?|$)/i.test(url);
      if (!isFast4Speed && !isDirectExt) continue; // تجاهل embed pages (player.allanime.day وغيرها)
      const isHls = url.includes(".m3u8");
      sources.push({
        name: "AllAnime · ياباني مترجم",
        url,
        quality: src.resolutionStr || "auto",
        qualityRank: 12,  // رُفع من 9 (يُؤهله للـ auto-play في بعض الحالات)
        site: "allmanga",
        // لف MP4 في video-proxy مع ALLANIME_REF الصحيح لتفادي CORS وضمان Referer سليم
        directUrl: isHls
          ? `/api/anime/hls-proxy?url=${encodeURIComponent(url)}&ref=${encodeURIComponent(ALLANIME_REF + "/")}`
          : `/api/anime/video-proxy?url=${encodeURIComponent(url)}&ref=${encodeURIComponent(ALLANIME_REF + "/")}`,
        directType: isHls ? "hls" : "mp4",
      });
      if (sources.length >= 1) break; // مصدر واحد مباشر يكفي
    }

    // مرور ثانٍ: mp4upload إن لم يُوجد player
    if (sources.length < 2) {
      for (const src of srcUrls) {
        let url: string = src.sourceUrl ?? "";
        if (!url) continue;
        // hex decode للروابط المشفّرة
        if (url.startsWith("--")) {
          url = aaHexDecode(url.slice(2));
          // clock.json → يُعيد 500 من VPS → تخطَّ
          if (url.includes("/clock")) continue;
        }
        // clock.json URLs مباشرة → تخطَّ
        if (url.includes("clock.json") || url.includes("/apivtwo/clock")) continue;
        // Ss-Hls (streamsb) ميت → تخطَّ
        if ((src.sourceName ?? "").includes("Ss-Hls") || url.includes("streamsb")) continue;

        if (url.includes("mp4upload.com")) {
          try {
            const m = url.match(/embed-([a-zA-Z0-9]+)\.html/);
            if (!m) continue;
            const er = await fetch(`https://www.mp4upload.com/embed-${m[1]}.html`, {
              headers: HDRS, signal: AbortSignal.timeout(8000),
            });
            if (!er.ok) continue;
            const html = await er.text();
            const mp = html.match(/player\.src\s*\(\s*\{[^}]*\bsrc\s*:\s*"([^"]+)"/) ||
                       html.match(/"file"\s*:\s*"(https?:[^"]+\.mp4[^"]*)"/);
            const mp4Url = mp?.[1]?.replace(/\\/g, "");
            if (!mp4Url) continue;
            sources.push({
              name: "AllAnime · MP4Upload · ياباني مترجم",
              url: mp4Url, quality: "1080p", qualityRank: 7, site: "allmanga",
              directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(mp4Url)}&ref=${encodeURIComponent("https://www.mp4upload.com/")}`,
              directType: "mp4",
            });
          } catch { /* skip */ }
        }
        if (sources.length >= 2) break;
      }
    }

    return sources;
  } catch { return []; }
}


// ════════════════════════════════════════════════════════════════════
//  REANIME (reanime.to via FlixCloud) — صوت ياباني + ترجمة
//  Flow: api/flix/{anilistId}/{ep} → embed HTML → WASM+PBKDF2+AES-CBC decrypt → HLS
// ════════════════════════════════════════════════════════════════════
const REANIME_BASE = "https://reanime.to";
const REANIME_FLIX = "https://flixcloud.cc";
const REANIME_UA   = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const REANIME_H    = { "User-Agent": REANIME_UA, "Accept": "application/json, */*" };

const re_enc = new TextEncoder();
const re_dec = new TextDecoder();

async function re_sha256hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", re_enc.encode(s));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
}
function re_b64toU8(b64: string): Uint8Array {
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function re_deriveFields(seed: string) {
  let e = seed;
  for (let i = 0; i < 3; i++) e = await re_sha256hex(e + i);
  let l = e;
  for (let i = 0; i < 3; i++) l = await re_sha256hex(l + i);
  return {
    keyField: "kf_" + e.substring(8, 16),
    ivField:  "ivf_" + e.substring(16, 24),
    containerName: "cd_" + e.substring(24, 32),
    arrayName:     "ad_" + e.substring(32, 40),
    objectName:    "od_" + e.substring(40, 48),
    tokenField:    e.substring(48, 64) + "_" + e.substring(56, 64),
    keyFrag2Field: l.substring(0, 16) + "_" + l.substring(16, 24),
  };
}
function re_extractSsrObj(html: string): string {
  const m = html.match(/\{type:"data",data:(\{)/);
  if (!m) throw new Error("SSR data block not found");
  let depth = 0;
  const start = html.indexOf("{", m.index! + m[0].length - 1);
  for (let i = start; i < html.length; i++) {
    if (html[i] === "{") depth++;
    else if (html[i] === "}") { if (--depth === 0) return html.slice(start, i + 1); }
  }
  throw new Error("SSR brace matching failed");
}
function re_parseJsLiteral(src: string): any {
  let i = 0;
  const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
  function parseValue(): any {
    ws();
    if (src[i] === "{") return parseObject();
    if (src[i] === "[") return parseArray();
    if (src[i] === '"') return parseDStr();
    if (src[i] === "'") return parseSStr();
    if (src.startsWith("true", i))  { i += 4; return true; }
    if (src.startsWith("false", i)) { i += 5; return false; }
    if (src.startsWith("null", i))  { i += 4; return null; }
    if (src.startsWith("undefined", i)) { i += 9; return null; }
    if (src.startsWith("!0", i)) { i += 2; return true; }
    if (src.startsWith("!1", i)) { i += 2; return false; }
    const m = src.slice(i).match(/^-?[\d.]+([eE][+-]?\d+)?/);
    if (m) { i += m[0].length; return parseFloat(m[0]); }
    throw new Error(`JS parse error at ${i}: ${src.slice(i, i+20)}`);
  }
  function parseDStr(): string {
    let r = ""; i++;
    while (i < src.length && src[i] !== '"') {
      if (src[i] === "\\") { i++; const e: Record<string,string> = {n:"\n",t:"\t",r:"\r",'"':'"',"\\":"\\"}; r += e[src[i]] ?? src[i]; i++; }
      else r += src[i++];
    } i++; return r;
  }
  function parseSStr(): string {
    let r = ""; i++;
    while (i < src.length && src[i] !== "'") {
      if (src[i] === "\\") { i++; r += src[i] === "'" ? "'" : ({n:"\n",t:"\t",r:"\r","\\":"\\"}[src[i]] ?? src[i]); i++; }
      else r += src[i++];
    } i++; return r;
  }
  function parseKey(): string {
    ws();
    if (src[i] === '"') return parseDStr();
    if (src[i] === "'") return parseSStr();
    const m = src.slice(i).match(/^[a-zA-Z_$][a-zA-Z0-9_$]*/);
    if (m) { i += m[0].length; return m[0]; }
    throw new Error(`Bad key at ${i}: ${src.slice(i, i+20)}`);
  }
  function parseObject(): any {
    const obj: any = {}; i++; ws();
    while (i < src.length && src[i] !== "}") {
      if (src[i] === ",") { i++; ws(); continue; }
      const k = parseKey(); ws(); i++; obj[k] = parseValue(); ws();
    } i++; return obj;
  }
  function parseArray(): any[] {
    const arr: any[] = []; i++; ws();
    while (i < src.length && src[i] !== "]") {
      if (src[i] === ",") { i++; ws(); continue; }
      arr.push(parseValue()); ws();
    } i++; return arr;
  }
  return parseValue();
}
function re_parseWasm(wasm: Uint8Array): { step: number; transform: (b: number) => number } {
  const b = wasm; let pos = 8;
  while (pos < b.length) {
    const secId = b[pos++]; let sz = 0, sh = 0, by: number;
    do { by = b[pos++]; sz |= (by & 127) << sh; sh += 7; } while (by & 128);
    if (secId === 10) {
      pos++; let sbs = 0, sh2 = 0, by2: number;
      do { by2 = b[pos++]; sbs |= (by2 & 127) << sh2; sh2 += 7; } while (by2 & 128);
      pos += sbs; break;
    } pos += sz;
  }
  let rbs = 0, sh3 = 0, by3: number;
  do { by3 = b[pos++]; rbs |= (by3 & 127) << sh3; sh3 += 7; } while (by3 & 128);
  const r = b.slice(pos, pos + rbs);
  function leb(arr: Uint8Array, ii: number): [number, number] {
    let v = 0, s = 0, bx: number;
    do { bx = arr[ii++]; v |= (bx & 127) << s; s += 7; } while (bx & 128);
    return [v, ii];
  }
  const XOR_END = [32, 2, 32, 5, 106, 45, 0, 0, 115, 33, 6];
  let txStart = -1;
  outer: for (let ii = 0; ii < r.length - XOR_END.length; ii++) {
    for (let j = 0; j < XOR_END.length; j++) if (r[ii+j] !== XOR_END[j]) continue outer;
    txStart = ii + XOR_END.length; break;
  }
  if (txStart < 0) throw new Error("WASM: transform start not found");
  let txEnd = -1, step = 36;
  for (let ii = txStart; ii < r.length - 4; ii++) {
    if (r[ii] === 32 && r[ii+1] === 5 && r[ii+2] === 65) {
      const [val, ni] = leb(r, ii + 3);
      if (r[ni] === 108) { txEnd = ii; step = val; break; }
    }
  }
  if (txEnd < 0) throw new Error("WASM: keystream not found");
  const code = r.slice(txStart, txEnd);
  function transform(inputByte: number): number {
    let local6 = inputByte & 255; const stk: number[] = []; let ii = 0;
    while (ii < code.length) {
      const op = code[ii++];
      if (op === 32) { const [idx, ni] = leb(code, ii); ii = ni; stk.push(idx === 6 ? local6 : 0); }
      else if (op === 33) { const [idx, ni] = leb(code, ii); ii = ni; const v = stk.pop()!; if (idx === 6) local6 = v & 255; }
      else if (op === 65) { const [v, ni] = leb(code, ii); ii = ni; stk.push(v); }
      else if (op === 106) { const bv = stk.pop()!, a = stk.pop()!; stk.push((a + bv) & 255); }
      else if (op === 107) { const bv = stk.pop()!, a = stk.pop()!; stk.push((a - bv + 256) & 255); }
      else if (op === 113) { const bv = stk.pop()!, a = stk.pop()!; stk.push(a & bv & 255); }
      else if (op === 114) { const bv = stk.pop()!, a = stk.pop()!; stk.push((a | bv) & 255); }
      else if (op === 115) { const bv = stk.pop()!, a = stk.pop()!; stk.push((a ^ bv) & 255); }
      else if (op === 116) { const bv = stk.pop()!, a = stk.pop()!; stk.push((a << (bv & 7)) & 255); }
      else if (op === 118) { const bv = stk.pop()!, a = stk.pop()!; stk.push(a >>> (bv & 7) & 255); }
    }
    return local6;
  }
  return { step, transform };
}
async function re_runDecrypt(
  wasm: Uint8Array,
  frag1: Uint8Array,
  kf2: Uint8Array,
  T: Uint8Array,
  seedInt: number,
): Promise<{ decryptedKey: Uint8Array; manifestKey: Uint8Array }> {
  // The WASM module exposes both the video decryption key and the
  // manifest XOR key. The latter is required by fetch.flixcloud.cc HLS.
  const instantiated = await WebAssembly.instantiate(wasm, {});
  const instance = "instance" in instantiated ? instantiated.instance : instantiated;
  const wasmExports: any = instance.exports;
  const length = frag1.length;
  const fragmentPtr = 1000;
  const keyFragmentPtr = fragmentPtr + length;
  const tokenPtr = keyFragmentPtr + length;
  const outputPtr = tokenPtr + length;
  const requiredBytes = outputPtr + length;
  while (wasmExports.memory.buffer.byteLength < requiredBytes) wasmExports.memory.grow(1);
  const memory = new Uint8Array(wasmExports.memory.buffer);
  memory.set(frag1, fragmentPtr);
  memory.set(kf2, keyFragmentPtr);
  memory.set(T, tokenPtr);
  wasmExports._s(seedInt);
  wasmExports._r(fragmentPtr, keyFragmentPtr, tokenPtr, outputPtr, length);
  const decryptedKey = memory.slice(outputPtr, outputPtr + length);
  const manifestKeyPtr = wasmExports._c();
  const manifestKey = memory.slice(manifestKeyPtr, manifestKeyPtr + 32);
  return { decryptedKey, manifestKey };
}
async function re_decryptEmbed(html: string): Promise<{ url: string; subtitles: any[]; introChapter: any; outroChapter: any; manifestKey: string }> {
  const raw  = re_extractSsrObj(html);
  const data = re_parseJsLiteral(raw);
  const seed: string = data.obfuscation_seed;
  if (!seed) throw new Error("obfuscation_seed missing");
  const fields = await re_deriveFields(seed);
  const ocd = data.obfuscated_crypto_data;
  if (!ocd) throw new Error("obfuscated_crypto_data missing");
  const container = ocd[fields.containerName];
  if (!container) throw new Error(`containerName "${fields.containerName}" missing`);
  const arr = container[fields.arrayName];
  if (!arr) throw new Error(`arrayName "${fields.arrayName}" missing`);
  const obj = arr[0][fields.objectName];
  if (!obj) throw new Error(`objectName "${fields.objectName}" missing`);
  const frag1 = re_b64toU8(obj[fields.keyField]);
  const iv    = re_b64toU8(obj[fields.ivField]);
  const kf2raw: string = data[fields.keyFrag2Field];
  if (!kf2raw) throw new Error(`kf2 field "${fields.keyFrag2Field}" missing`);
  const kf2   = re_b64toU8(kf2raw);
  const token: string = data[fields.tokenField];
  if (!token) throw new Error(`tokenField "${fields.tokenField}" missing`);
  const tokUrl = `${REANIME_FLIX}/api/m3u8/${token}`;
  let tokData: any = await fetch(tokUrl, {
    headers: { ...REANIME_H, "Referer": `${REANIME_BASE}/` },
    signal: AbortSignal.timeout(8000),
  }).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (!tokData) {
    tokData = await cfProxyGet(tokUrl, `${REANIME_BASE}/`, 8000).then(t => {
      if (!t) return null;
      try { return JSON.parse(t); } catch { return null; }
    }).catch(() => null);
  }
  if (!tokData) throw new Error("Token API failed");
  const vidKey  = (await re_sha256hex(token + "vid")).substring(0, 10);
  const keyKey  = (await re_sha256hex(token + "key")).substring(0, 10);
  const v_bytes = re_b64toU8(tokData[vidKey]);
  const T_bytes = re_b64toU8(tokData[keyKey]);
  if (!v_bytes.length || !T_bytes.length) throw new Error("Token fields missing");
  const seedInt  = parseInt(seed.substring(0, 8), 16);
  const wPayload = re_b64toU8(data.w_payload ?? "");
  if (!wPayload.length) throw new Error("w_payload missing");
  const { decryptedKey: wasmOut, manifestKey } = await re_runDecrypt(wPayload, frag1, kf2, T_bytes, seedInt);
  const keyMat   = await crypto.subtle.importKey("raw", Buffer.from(wasmOut), { name: "PBKDF2" }, false, ["deriveBits"]);
  const derivedBuf = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: re_enc.encode(seed), iterations: 1000, hash: "SHA-256" }, keyMat, 256
  );
  const derived  = new Uint8Array(derivedBuf);
  for (let i = 0; i < 32; i++) derived[i] ^= seed.charCodeAt(i % seed.length);
  const aesKeyBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", Buffer.from(derived)));
  const aesKey = await crypto.subtle.importKey("raw", Buffer.from(aesKeyBytes), { name: "AES-CBC" }, false, ["decrypt"]);
  const plain  = await crypto.subtle.decrypt({ name: "AES-CBC", iv: Buffer.from(iv) }, aesKey, Buffer.from(v_bytes));
  const url    = re_dec.decode(plain).trim().replace(/\0+$/, "");
  if (!url.startsWith("http")) throw new Error(`Unexpected decrypted value: ${url.substring(0, 60)}`);
  return {
    url,
    subtitles: data.subtitles ?? [],
    introChapter: data.intro_chapter ?? null,
    outroChapter: data.outro_chapter ?? null,
    manifestKey: Buffer.from(manifestKey).toString("base64"),
  };
}

const reanimeSrcCache = new Map<string, { sources: UnifiedSource[]; ts: number }>();
const reanimeFlixApiCache = new Map<string, { servers: any[]; ts: number }>();
const reanimeFlixInFlight = new Map<string, Promise<any[]>>();
const REANIME_TTL = 5 * 60_000;
const REANIME_FLIX_API_TTL = 2 * 60 * 1000;
const REANIME_DISABLED = false;

async function fetchReanimeFlixServers(anilistId: number, ep: number, signal?: AbortSignal): Promise<any[]> {
  const apiKey = `${anilistId}:${ep}`;
  const cached = reanimeFlixApiCache.get(apiKey);
  if (cached && Date.now() - cached.ts < REANIME_FLIX_API_TTL) {
    return cached.servers;
  }
  const existing = reanimeFlixInFlight.get(apiKey);
  if (existing) return existing;

  const flight = (async () => {
    const flixRes = await fetch(`${REANIME_BASE}/api/flix/${anilistId}/${ep}`, {
      headers: { ...REANIME_H, "Referer": `${REANIME_BASE}/` },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
    });
    if (!flixRes.ok) return [];
    const flixData: any = await flixRes.json();
    const servers: any[] = flixData?.servers ?? flixData?.episode_links ?? [];
    if (servers.length) {
      if (reanimeFlixApiCache.size > 200) reanimeFlixApiCache.clear();
      reanimeFlixApiCache.set(apiKey, { servers, ts: Date.now() });
    }
    return servers;
  })()
    .catch(() => [])
    .finally(() => {
      reanimeFlixInFlight.delete(apiKey);
    });
  reanimeFlixInFlight.set(apiKey, flight);
  return flight;
}

async function getReanímeSources(
  title: string,
  english: string | null,
  ep: number,
  anilistId?: number,
  availabilityOnly = false,
  signal?: AbortSignal,
  audioMode: "sub" | "dub" = "sub",
): Promise<UnifiedSource[]> {
  if (REANIME_DISABLED) return [];
  if (!anilistId) return [];
  const isDubMode = audioMode === "dub";
  const targetSite = isDubMode ? "reflix_dub" : "reflix";
  const ck = `reanime-q2:${audioMode}:${anilistId}:${ep}`;
  if (!availabilityOnly) {
    const cached = reanimeSrcCache.get(ck);
    if (cached && Date.now() - cached.ts < REANIME_TTL) return cached.sources;
  }
  try {
    // رانيمي يستخدم AniList ID مباشرة عبر endpoint مخصص بدون متصفح (مع كاش مشترك بين sub و dub)
    const servers = await fetchReanimeFlixServers(anilistId, ep, signal);
    if (!servers.length) return [];

    let candidates: any[];
    if (isDubMode) {
      const dubServers = servers.filter((server: any) => {
        const kind = String(server.dataType || server.type || "").toLowerCase();
        const srvName = String(server.serverName || server.name || "").toUpperCase();
        return kind.includes("dub") || srvName.includes("DUB");
      });
      if (!dubServers.length) return [];
      candidates = [...dubServers].sort((a: any, b: any) => {
        const av = String(a.dataLink || a.link || "").includes("?v=2") ? 1 : 0;
        const bv = String(b.dataLink || b.link || "").includes("?v=2") ? 1 : 0;
        return bv - av;
      });
    } else {
      const subServers = servers.filter((server: any) => {
        const kind = String(server.dataType || server.type || "").toLowerCase();
        const srvName = String(server.serverName || server.name || "").toUpperCase();
        return kind.includes("sub") && !kind.includes("dub") && !srvName.includes("H-SUB");
      });
      const fallbackServers = servers.filter((server: any) => !subServers.includes(server));
      candidates = [...subServers, ...fallbackServers].sort((a: any, b: any) => {
        const av = String(a.dataLink || a.link || "").includes("?v=2") ? 1 : 0;
        const bv = String(b.dataLink || b.link || "").includes("?v=2") ? 1 : 0;
        return bv - av;
      });
    }
    if (!candidates.length) return [];
    if (availabilityOnly) {
      const availRows: UnifiedSource[] = [
        { name: isDubMode ? "Reanime (EN Dub) · 1080p" : "Reanime · 1080p", url: "", quality: "1080p", qualityRank: 18, site: targetSite, verified: true } as UnifiedSource,
        { name: isDubMode ? "Reanime (EN Dub) · 720p"  : "Reanime · 720p",  url: "", quality: "720p",  qualityRank: 13, site: targetSite, verified: true } as UnifiedSource,
        { name: isDubMode ? "Reanime (EN Dub) · 480p"  : "Reanime · 480p",  url: "", quality: "480p",  qualityRank: 9,  site: targetSite, verified: true } as UnifiedSource,
      ];
      if (!isDubMode) {
        const hasDubServer = servers.some((server: any) => {
          const kind = String(server.dataType || server.type || "").toLowerCase();
          const srvName = String(server.serverName || server.name || "").toUpperCase();
          return kind.includes("dub") || srvName.includes("DUB");
        });
        if (hasDubServer) {
          availRows.push(
            { name: "Reanime (EN Dub) · 1080p", url: "", quality: "1080p", qualityRank: 18, site: "reflix_dub", verified: true } as UnifiedSource,
            { name: "Reanime (EN Dub) · 720p",  url: "", quality: "720p",  qualityRank: 13, site: "reflix_dub", verified: true } as UnifiedSource,
            { name: "Reanime (EN Dub) · 480p",  url: "", quality: "480p",  qualityRank: 9,  site: "reflix_dub", verified: true } as UnifiedSource,
          );
        }
      }
      return availRows;
    }

    // تمرير نفس ترجمة Kawaii التي تُمرَّر لـ KW و MP + تجهيز تخطي البداية/النهاية بالتوازي
    const kawaiiSubPromise = Promise.all([
      getAnime4up2ArSubUrl(title, english, ep, anilistId),
      getKawaiiSubForSource(anilistId, ep).catch(() => undefined),
    ]).then(([ad2, kw]) => ad2 || kw);
    const skipFallbackPromise = (anilistId && anilistId > 0 && ep > 0)
      ? (async () => {
          try {
            const aniZip = await fetchAniZipMappings(0, anilistId).catch(() => null);
            const malId = Number(aniZip?.mappings?.mal_id || 0) || (await getMalIdForAniList(anilistId).catch(() => null));
            const cacheKey = malId ? `mal:${malId}:${ep}` : `al:${anilistId}:${ep}`;
            const entry = await getCachedSkipTimes(cacheKey, anilistId, malId, ep, { intro: true, outro: true });
            return entry?.value || null;
          } catch {
            return null;
          }
        })()
      : Promise.resolve(null);

    const uniqueEmbedUrls: string[] = [];
    for (const server of candidates) {
      const embedUrl: string = server.dataLink || server.link || "";
      if (embedUrl.startsWith("http") && !uniqueEmbedUrls.includes(embedUrl)) {
        uniqueEmbedUrls.push(embedUrl);
      }
    }

    const candidateResults = await Promise.all(uniqueEmbedUrls.slice(0, 2).map(async (embedUrl) => {
      try {
        // طلب مباشر أولاً (أسرع ولا يحتاج متصفح)، مع cfProxyGet كاحتياطي فقط
        let embedHtml = await fetch(embedUrl, {
          headers: { "User-Agent": REANIME_UA, "Referer": `${REANIME_BASE}/` },
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(7000)]) : AbortSignal.timeout(7000),
        }).then(r => (r.ok ? r.text() : "")).catch(() => "");
        if (!embedHtml || !embedHtml.includes("obfuscation_seed")) {
          embedHtml = (await cfProxyGet(embedUrl, `${REANIME_BASE}/`, 8000)) || "";
        }
        if (!embedHtml) return [];

        const decrypted = await re_decryptEmbed(embedHtml);
        const m3u8Url = String(decrypted?.url || "").trim();
        const manifestKey = String(decrypted?.manifestKey || "").trim();
        if (!/^https?:\/\//i.test(m3u8Url)) return [];
        const subtitles = Array.isArray(decrypted?.subtitles) ? decrypted.subtitles : [];
        const introChapter = decrypted?.introChapter;
        const outroChapter = decrypted?.outroChapter;

        // الأولوية لترجمة Kawaii (مع سقف زمني 1.2 ثانية حتى لا تتأخر بداية البث)، ثم ترجمة ReAnime
        const kawaiiSub = await Promise.race([
          kawaiiSubPromise,
          new Promise<undefined>(r => setTimeout(() => r(undefined), 1200)),
        ]);
        let subtitleUrl: string | undefined = kawaiiSub;
        if (!subtitleUrl && subtitles.length > 0) {
          const arTrack = subtitles.find((s: any) =>
            /arab|عرب/i.test(String(s.label || s.language || s.lang || ""))
          );
          const enTrack = subtitles.find((s: any) =>
            /eng|english/i.test(String(s.label || s.language || s.lang || ""))
          ) ?? subtitles[0];
          if (arTrack?.file || arTrack?.url) {
            const rawAr: string = arTrack.file || arTrack.url;
            subtitleUrl = `/api/anime/proxy-text?url=${encodeURIComponent(rawAr)}&ref=${encodeURIComponent(embedUrl)}`;
          } else if (enTrack?.file || enTrack?.url) {
            const rawVtt: string = enTrack.file || enTrack.url;
            const proxyVtt = `/api/anime/proxy-text?url=${encodeURIComponent(rawVtt)}&ref=${encodeURIComponent(embedUrl)}`;
            subtitleUrl = `/api/anime/translate-vtt?url=${encodeURIComponent(proxyVtt)}&from=en&to=ar`;
          }
        }

        let skipIntro = normalizeSkipInterval(introChapter) ?? undefined;
        let skipOutro = normalizeSkipInterval(outroChapter) ?? undefined;
        if (!skipIntro || !skipOutro) {
          const fallbackSkip = await Promise.race([
            skipFallbackPromise,
            new Promise<null>(r => setTimeout(() => r(null), 900)),
          ]);
          if (!skipIntro && fallbackSkip?.intro) skipIntro = fallbackSkip.intro;
          if (!skipOutro && fallbackSkip?.outro) skipOutro = fallbackSkip.outro;
        }

        const isHd2 = embedUrl.includes("?v=2");
        const srvTag = isHd2 ? "HD-2" : "HD-1";
        const manifestKeyParam = manifestKey
          ? `&mk=${encodeURIComponent(encryptParam(manifestKey))}`
          : "";
        const audioParam = isDubMode ? "&audio=eng" : "";
        const baseProxied = `/api/anime/hls-proxy?url=${encodeURIComponent(m3u8Url)}&ref=${encodeURIComponent(embedUrl)}${manifestKeyParam}${audioParam}`;
        const tiers: Array<{ q: string; rank: number }> = [
          { q: "1080p", rank: isHd2 ? 17 : 15 },
          { q: "720p",  rank: isHd2 ? 12 : 11 },
          { q: "480p",  rank: isHd2 ? 9  : 8 },
          { q: "360p",  rank: isHd2 ? 6  : 5 },
        ];
        return tiers.map(t => {
          const proxied = `${baseProxied}&q=${encodeURIComponent(t.q)}`;
          return ({
          name: isDubMode
            ? `Reanime · EN Dub ${srvTag} · ${t.q}`
            : `Reanime · FlixCloud ${srvTag} · ${t.q}${subtitleUrl ? " · ترجمة Kawaii" : ""}`,
          url: proxied,
          quality: t.q,
          qualityRank: t.rank,
          site: targetSite,
          directUrl: proxied,
          directType: "hls",
          rawUrl: m3u8Url,
          hasBuiltinSub: false,
          verified: true,
          headers: { Referer: embedUrl },
          subtitleUrl,
          ...(skipIntro ? { skipIntro, intro: skipIntro } : {}),
          ...(skipOutro ? { skipOutro, outro: skipOutro } : {}),
          ...(manifestKey ? { manifestKey } : {}),
        } as UnifiedSource);
        });
      } catch (candidateError: any) {
        console.warn(`[reanime] server candidate failed: ${candidateError?.message ?? candidateError}`);
        return [];
      }
    }));

    const collectedSources = candidateResults.flat();
    if (collectedSources.length) reanimeSrcCache.set(ck, { sources: collectedSources, ts: Date.now() });
    return collectedSources;
  } catch (e: any) { console.error("[reanime] error:", e?.message ?? e); return []; }
}

// ════════════════════════════════════════════════════════════════════
//  ANIME-DAY.COM scraper  (Arabic dubbed anime — مدبلج)
//  APK API: GET /app/anime.php    → catalog (12 entries, Arabic+English names)
//           GET /app/servers.php  → all episode/server entries (474 entries)
//  Video:   FileLions → vidhidepro.com (packed JS → HLS via parseVidhidePro)
//           embedwish.com        → streamwish-family (parseStreamwish)
// ════════════════════════════════════════════════════════════════════
const ANIMEDAY_BASE = "https://www.anime-day.com";
const ANIMEDAY_HDRS: Record<string, string> = {
  ...BASE_HDRS,
  "User-Agent": "com.anime.day/4.0 (Android)",
};

let animeDayAnimeListCache: { data: any[]; ts: number } | null = null;
let animeDayServersCache: { data: any[]; ts: number } | null = null;

async function fetchAnimeDayAnimeList(): Promise<any[]> {
  const now = Date.now();
  if (animeDayAnimeListCache && now - animeDayAnimeListCache.ts < 3_600_000)
    return animeDayAnimeListCache.data;
  try {
    const r = await fetch(`${ANIMEDAY_BASE}/app/anime.php`, {
      headers: ANIMEDAY_HDRS,
      signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) return [];
    const j = await r.json() as any;
    const data: any[] = j.data ?? [];
    animeDayAnimeListCache = { data, ts: now };
    return data;
  } catch { return []; }
}

async function fetchAnimeDayServers(): Promise<any[]> {
  const now = Date.now();
  if (animeDayServersCache && now - animeDayServersCache.ts < 3_600_000)
    return animeDayServersCache.data;
  try {
    const r = await fetch(`${ANIMEDAY_BASE}/app/servers.php`, {
      headers: ANIMEDAY_HDRS,
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return [];
    const j = await r.json() as any;
    const data: any[] = j.data ?? (Array.isArray(j) ? j : []);
    animeDayServersCache = { data, ts: now };
    return data;
  } catch { return []; }
}

/**
 * يحوّل URL نسبي من servers.php إلى URL كامل باستخدام اسم السيرفر
 * للتمييز بين المزودين الذين يشتركون في نفس نمط الـ URL.
 */
function animeDayResolveUrl(server: any): string | null {
  const url: string   = server.url || "";
  const name: string  = (server.name || "").toLowerCase();
  const provider      = name.split(" ").pop() || "";

  if (!url) return null;
  if (url.startsWith("https://")) return url; // direct URL

  // ── /v/{code} → FileLions (vidhidefast.com — vidhidepro redirects here) ──
  if (url.startsWith("/v/")) return `https://vidhidefast.com${url}`;

  // ── /e/{code}[.html] → بحسب المزود ──────────────────────────────────────
  if (/^\/e\//.test(url)) {
    if (provider === "dood" || name.includes("doodstream"))
      return `https://dood.to${url}`;
    if (provider === "mixdrop")  return `https://mixdrop.ag${url}`;
    if (provider === "kerapoxy") return `https://kerapoxy.cc${url}`;
    if (provider === "filemoon") return `https://filemoon.sx${url}`;
    if (provider === "voe_sx" || provider === "voe") return `https://voe.sx${url}`;
    if (provider === "wish")     return `https://embedwish.com${url}`;
    // افتراضي: embedwish (wish-family)
    return `https://embedwish.com${url}`;
  }

  // ── /embed-{code}.html → بحسب المزود ────────────────────────────────────
  if (/^\/embed-[^/]+\.html$/.test(url)) {
    if (provider === "upstream")  return `https://upstream.to${url}`;
    if (provider === "uqload")    return `https://uqload.is${url}`;   // uqload.co → uqload.is
    if (provider === "mp4upload") return `https://www.mp4upload.com${url}`;
    // vadbam / viidshar / segavid → ميتة (000 timeout) → تجاهل
    if (provider === "vadbam" || provider === "viidshar" || provider === "segavid") return null;
    return `https://upstream.to${url}`; // افتراضي
  }

  // ── /ajax/ , /tv/ , /watch/ → JS-rendered أو ميتة ──────────────────────
  return null;
}

async function getAnimeDaySources(
  title: string, english: string | null, ep: number,
): Promise<UnifiedSource[]> {
  const sources: UnifiedSource[] = [];
  try {
    const [animeList, serverList] = await Promise.all([
      fetchAnimeDayAnimeList(),
      fetchAnimeDayServers(),
    ]);
    if (!animeList.length || !serverList.length) return sources;

    // ── المطابقة: ابحث في second_name (يحتوي كلمات عربية وإنجليزية) ──
    const searchQ = (english || title).toLowerCase().replace(/[^a-z0-9\s]/g, " ").trim();
    let bestAnime: any = null;
    let bestScore = 0;

    for (const anime of animeList) {
      // second_name يحتوي بدائل إنجليزية وعربية (مثال JJK: "Jujutsu Kaisen جوجوتسو كايسن")
      const sn = (anime.second_name || "").toLowerCase().replace(/[^a-z0-9\s\u0600-\u06ff]/g, " ");
      // الاسم الرئيسي بعد حذف "الموسم/Season N"
      const nm = (anime.name || "").toLowerCase().replace(/\s*(season|الموسم)\s+.*/i, "").replace(/[^a-z0-9\s\u0600-\u06ff]/g, " ").trim();
      // استخدم asciiSimilarity أيضاً لمطابقة "jujutsu kaisen" مع second_name الذي يحتوي "Jujutsu Kaisen"
      const sc = Math.max(similarity(searchQ, sn), similarity(searchQ, nm), asciiSimilarity(searchQ, sn));
      if (sc > bestScore) { bestScore = sc; bestAnime = anime; }
    }

    if (!bestAnime || bestScore < 0.38) return sources;

    // ── ابنِ prefix المطابقة حسب نوع الأنمي ───────────────────────────────
    const animeName: string = bestAnime.name || "";
    // العنوان عربي إذا بدأ بحرف عربي (لا مجرد احتواء "الموسم")
    const firstWord = animeName.split(/\s+/)[0] || "";
    const isArabic = /[\u0600-\u06FF]/.test(firstWord);

    let matchPrefix: string;
    let epStr: string;
    if (isArabic) {
      // اسم عربي مثل "جوجوتسو كايسن" — servers تطابق بـ "الحلقة N"
      // نستبعد كلمات الموسم/الترجمة (الموسم، الأول، مدبلج…) لأن servers لا تحتوي عليها
      const ANIMEDAY_STOP = new Set([
        "الموسم","مدبلج","مترجم","مترجمة",
        "الأول","الاول","الأولى","الأولي",
        "الثاني","الثانى","الثانية",
        "الثالث","الثالثة","الرابع","الرابعة",
        "الخامس","السادس","السابع","الثامن","التاسع","العاشر",
      ]);
      const arabicWords = animeName.split(/\s+/).filter((w: string) =>
        /[\u0600-\u06FF]/.test(w) && !ANIMEDAY_STOP.has(w),
      );
      matchPrefix = arabicWords.slice(0, 3).join(" ");
      epStr = `الحلقة ${ep}`;
    } else {
      // اسم إنجليزي مثل "Regular Show" — servers: "regular show season N eps M"
      matchPrefix = animeName.toLowerCase().replace(/\s+(season|الموسم)\s+.*/i, "").trim();
      // نُحدد الـ season من الاسم (رقم عادي أو كلمة عربية)
      const arOrdinal: Record<string, number> = {
        'الأول':1,'الاول':1,'الأولى':1,'الأولي':1,
        'الثاني':2,'الثانى':2,'الثانية':2,
        'الثالث':3,'الثالثة':3,'الرابع':4,'الرابعة':4,
        'الخامس':5,'السادس':6,'السابع':7,'الثامن':8,'التاسع':9,'العاشر':10,
      };
      let season = 1;
      const digitSeason = animeName.match(/(?:season)\s+(\d+)/i);
      if (digitSeason) {
        season = parseInt(digitSeason[1], 10);
      } else {
        const arabicSeason = animeName.match(/الموسم\s+(\S+)/);
        if (arabicSeason) season = arOrdinal[arabicSeason[1]] ?? 1;
      }
      epStr = `season ${season} eps ${ep}`;
    }
    if (!matchPrefix) return sources;

    // ── فلترة السيرفرات المطابقة ───────────────────────────────────────────
    const epServers = serverList.filter((s: any) => {
      const name: string = (s.name || "").toLowerCase();
      return name.includes(matchPrefix.toLowerCase()) && name.includes(epStr.toLowerCase());
    });
    if (!epServers.length) return sources;

    // ── بناء مصادر UnifiedSource لكل سيرفر ────────────────────────────────
    const seen = new Set<string>();
    for (const server of epServers) {
      const relUrl: string = server.url || "";
      if (!relUrl || seen.has(relUrl)) continue;
      seen.add(relUrl);

      const fullUrl = animeDayResolveUrl(server);
      if (!fullUrl) continue;

      const provName = (server.name || "").split(" ").pop() || "";
      const quality  = isArabic ? "مدبلج HD" : "HD";
      const qRank    = fullUrl.includes("vidhidefast") ? 9
                     : fullUrl.includes("filemoon")    ? 8
                     : fullUrl.includes("uqload")      ? 8
                     : fullUrl.includes("dood")         ? 7
                     : fullUrl.includes("mixdrop")      ? 7
                     : 6;

      sources.push({
        url      : fullUrl,
        directUrl: undefined,
        quality  : `${quality} · ${provName}`,
        qualityRank: qRank,
        site     : "animeday",
        label    : `أنمي داي · ${provName}`,
      });
    }
  } catch { /* silently fail */ }
  return sources;
}


// ════════════════════════════════════════════════════════════════════
//  SEEPANEL (panel.seepanel.top) — Arabic dubbed/subbed anime + movies
//  API key + UUID hardcoded in APK (com.seedrama.orgs v4.3)
//  Sources: hlswish (streamwish), vidhideplus, uqload, hgcloud, etc.
// ════════════════════════════════════════════════════════════════════
const SEEPANEL_BASE = "https://panel.seepanel.top/api";
const SEEPANEL_KEY  = "4F5A9C3D9A86FA54EACEDDD635185";
const SEEPANEL_UUID = "d506abfd-9fe2-4b71-b979-feff21bcad13";
const seepanelSearchCache = new Map<string, { data: any; ts: number }>();
const SEEPANEL_SEARCH_TTL = 3_600_000; // 1h

async function seepanelFetch<T>(path: string): Promise<T | null> {
  try {
    const r = await fetch(
      `${SEEPANEL_BASE}/${path}/${SEEPANEL_KEY}/${SEEPANEL_UUID}/`,
      {
        headers: { "User-Agent": "okhttp/4.12.0", Accept: "application/json" },
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!r.ok) return null;
    const text = await r.text();
    if (text.startsWith("<!")) return null; // HTML 404 page
    return JSON.parse(text) as T;
  } catch { return null; }
}

interface SeepanelSource {
  id: number; type: string; quality: string;
  premium: string; external: boolean; url: string;
}
interface SeepanelEpisode {
  id: number; title: string; sources: SeepanelSource[];
}
interface SeepanelSeason {
  id: number; title: string; episodes: SeepanelEpisode[];
}
interface SeepanelPoster {
  id: number; title: string; type: "serie" | "movie"; year?: number;
}
interface SeepanelSearchResult {
  posters: SeepanelPoster[];
  channels: any[];
}
interface SeepanelMovie {
  id: number; title: string; type: string; sources: SeepanelSource[];
}

async function seepanelSearch(query: string): Promise<SeepanelPoster[]> {
  const cKey = `sp:search:${query.toLowerCase()}`;
  const cached = seepanelSearchCache.get(cKey);
  if (cached && Date.now() - cached.ts < SEEPANEL_SEARCH_TTL) return cached.data;
  const data = await seepanelFetch<SeepanelSearchResult>(
    `search/${encodeURIComponent(query)}`,
  );
  const posters = data?.posters ?? [];
  seepanelSearchCache.set(cKey, { data: posters, ts: Date.now() });
  return posters;
}

function seepanelQualityRank(q: string): number {
  const u = q.toUpperCase();
  if (u.includes("1080")) return 11;
  if (u.includes("720") || u.includes("متعدد")) return 10;
  if (u.includes("480")) return 9;
  return 8;
}

// hostLabel for the source name
function seepanelHostLabel(url: string): string {
  if (url.includes("hlswish"))      return "HLSwish";
  if (url.includes("vidhideplus"))  return "VidHidePlus";
  if (url.includes("vidspeed"))     return "VidSpeed";
  if (url.includes("uqload"))       return "UQLoad";
  if (url.includes("hgcloud"))      return "HGCloud";
  if (url.includes("bigwarp"))      return "BigWarp";
  if (url.includes("filemoon"))     return "Filemoon";
  if (url.includes("1vid"))         return "1Vid";
  if (url.includes("goveed"))       return "GovEed";
  if (url.includes("vdbtm"))        return "VidBTM";
  if (url.includes("forafile"))     return "ForaFile";
  if (url.includes("okprime"))      return "OKPrime";
  return new URL(url).hostname.replace(/^www\./, "").split(".")[0];
}

// Hosts that return empty / HTML pages / are blocked from server-side extraction
const SEEPANEL_DEAD_HOSTS = [
  "wecima.video",          // dead → MPAA redirect
  "dailymotion",           // iframe-only
  "faselhds.life",         // Arabic HTML page (162 bytes), not an embed
  "goveed1.space",         // empty response from Replit
  "vdbtm.shop",            // empty response from Replit
  "okprime.site",          // 40-byte redirect/empty
  "vk.com",                // VK social media video_ext
  "hgcloud.to",            // CF-protected, blocks server-side extraction
  "vidhideplus.com",       // CF-protected, blocks server-side extraction
  "mixdrop",               // embed-only, no server extraction
];

function seepanelBuildSources(
  rawSrcs: SeepanelSource[], siteName: string, labelPrefix: string,
): UnifiedSource[] {
  const out: UnifiedSource[] = [];
  const seen = new Set<string>();
  for (const src of rawSrcs) {
    const url = src.url || "";
    if (!url || !url.startsWith("http")) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    if (SEEPANEL_DEAD_HOSTS.some(h => url.includes(h))) continue;
    try {
      out.push({
        name: `${labelPrefix} · ${seepanelHostLabel(url)} · ${src.quality}`,
        url,
        quality: src.quality,
        qualityRank: seepanelQualityRank(src.quality),
        site: siteName,
      });
    } catch { /* bad URL */ }
  }
  return out;
}

// Extract episode sources from a known SeePanal serie ID
async function seepanelGetEpSources(
  poster: SeepanelPoster, ep: number, labelPrefix: string,
): Promise<UnifiedSource[]> {
  if (poster.type === "movie") {
    const movie = await seepanelFetch<SeepanelMovie>(`movie/by/${poster.id}`);
    if (!movie?.sources?.length) return [];
    return seepanelBuildSources(movie.sources, "seepanel", labelPrefix);
  }

  const seasons = await seepanelFetch<SeepanelSeason[]>(
    `season/by/serie/${poster.id}`,
  );
  if (!seasons?.length) return [];

  const activeSeasons = seasons
    .filter(s => !s.title.includes("قريبا") && s.episodes.some(e => e.sources?.length))
    .sort((a, b) => a.id - b.id);

  // First pass: match by episode number embedded in title (e.g. "الحلقة : 800" or "الحلقة 800")
  const EP_NUM_RE = /الحلقة\s*:?\s*(\d+)/;
  for (const season of activeSeasons) {
    for (const episode of season.episodes) {
      if (!episode.sources?.length) continue;
      const m = EP_NUM_RE.exec(episode.title ?? "");
      if (m && parseInt(m[1], 10) === ep) {
        return seepanelBuildSources(
          episode.sources, "seepanel",
          `${labelPrefix} · ${season.title}`,
        );
      }
    }
  }

  // Second pass: fallback to global sequential index (works for series stored in order, e.g. DBZ)
  let globalIdx = 0;
  for (const season of activeSeasons) {
    for (const episode of season.episodes) {
      if (!episode.sources?.length) continue;
      globalIdx++;
      if (globalIdx === ep) {
        return seepanelBuildSources(
          episode.sources, "seepanel",
          `${labelPrefix} · ${season.title}`,
        );
      }
    }
  }
  return [];
}

async function getSeepanelSources(
  title: string, english: string | null, ep: number, isMovie = false,
): Promise<UnifiedSource[]> {
  try {
    const queries = [title, english].filter(Boolean) as string[];
    const seen = new Set<number>();
    // Map: posterId → score
    const candidates: Array<{ poster: SeepanelPoster; score: number }> = [];
    const spMin = isMovie ? 0.58 : 0.50;

    for (const q of queries) {
      const posters = await seepanelSearch(q);
      for (const p of posters) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        const spTitle = p.title.replace(/\s*-\s*[\u0600-\u06ff].*$/u, "").trim();
        const spLow = spTitle.toLowerCase();
        const tLow  = title.toLowerCase();
        const eLow  = english?.toLowerCase() ?? "";
        const score = isMovie
          ? Math.max(
              strictMovieSimilarity(tLow, spLow),
              eLow ? strictMovieSimilarity(eLow, spLow) : 0,
              strictMovieSimilarity(spTitle, title),
              eLow ? strictMovieSimilarity(spTitle, english!) : 0,
            )
          : Math.max(
              similarity(tLow, spLow),
              eLow ? similarity(eLow, spLow) : 0,
              asciiSimilarity(spTitle, title),
              eLow ? asciiSimilarity(spTitle, english!) : 0,
              // Substring bonus: if the search title appears inside the SeePanal title
              // AND the title is long enough (≥5 chars) to avoid false matches.
              // Caps at 0.52 so it never beats a real similarity match.
              (tLow.length >= 5 && spLow.includes(tLow)) ? 0.52 :
              (eLow && eLow.length >= 5 && spLow.includes(eLow)) ? 0.52 : 0,
            );
        if (score >= spMin) candidates.push({ poster: p, score });
      }
    }

    if (!candidates.length) return [];

    // Sort: highest similarity first; ties → for movies prefer movie type, for series prefer serie
    candidates.sort((a, b) =>
      b.score !== a.score ? b.score - a.score :
      isMovie
        ? (a.poster.type === "movie" ? -1 : 1)
        : (a.poster.type === "serie" ? -1 : 1),
    );

    // Try each candidate — return the first that has the requested episode
    // For ep > 1, skip movie-type posters (they only have 1 episode)
    // For movies (isMovie=true), prefer movie-type posters
    const filtered = isMovie
      ? candidates.filter(c => c.poster.type === "movie").length > 0
        ? candidates.filter(c => c.poster.type === "movie")
        : candidates
      : ep > 1
        ? candidates.filter(c => c.poster.type !== "movie")
        : candidates;

    for (const { poster } of filtered.slice(0, 6)) {
      const srcs = await seepanelGetEpSources(
        poster, ep, `SeePanal · مدبلج`,
      );
      if (srcs.length > 0) return srcs;
    }
    return [];
  } catch { return []; }
}


// ════════════════════════════════════════════════════════════════════
//  ARABSEED (arabseed.ink / a.asd.ink) — Arabic dubbed/subbed anime (مدبلج/مترجم)
//  WordPress site — REST API on arabseed.ink, episode pages on a.asd.ink
//  Search:  GET arabseed.ink/wp-json/wp/v2/posts?search={title}+الحلقة+{ep}&per_page=10
//           → episode posts with "الحلقة N" in title (exact URL per ep on a.asd.ink)
//  Servers: POST a.asd.ink/get__quality__servers/ → server list HTML
//           POST a.asd.ink/get__watch__server/    → embed URL per server index
//  NOTE: arabseed.ink accessible directly from VPS (no CF proxy needed)
//        m.asd.ink was CF-blocked from Replit; arabseed.ink is the replacement
// ════════════════════════════════════════════════════════════════════
const ARABSEED_BASE   = "https://arabseed.ink";
const ARABSEED_EP_BASE = "https://a.asd.ink";
const ARABSEED_HDRS: Record<string, string> = {
  ...BASE_HDRS,
  "Referer": `${ARABSEED_BASE}/`,
  "Origin": ARABSEED_BASE,
};

type ArabseedPost = { id: number; link: string; title: { rendered: string } };

function arabseedDecodeTitle(raw: string): string {
  return raw.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
            .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

async function arabseedFetchPosts(params: string): Promise<ArabseedPost[]> {
  const url = `${ARABSEED_BASE}/wp-json/wp/v2/posts?${params}&_fields=id,link,title`;
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": BROWSER_UA, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return [];
    const data = await r.json() as ArabseedPost[];
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}

/** Find the direct episode page URL via WP REST API.
 *  Three parallel search strategies to cover all episode ranges:
 *  1. Targeted: "{title} الحلقة {ep}" — best for mid-range eps
 *  2. ASC date order: oldest first — covers ep 1-100
 *  3. DESC date order: newest first — covers last 100 eps */
async function arabseedFindEpisodeUrl(q: string, ep: number): Promise<string | null> {
  const EP_RE = /الحلقة\s+(\d+)/;
  const qWords = q.toLowerCase().split(/\s+/).filter(w => w.length > 2);

  function matchEp(posts: ArabseedPost[]): string | null {
    for (const post of posts) {
      const title = arabseedDecodeTitle(post.title?.rendered || "");
      const epM   = EP_RE.exec(title);
      if (!epM || parseInt(epM[1], 10) !== ep) continue;
      const titleLow = title.toLowerCase();
      if (qWords.some(w => titleLow.includes(w))) return post.link;
    }
    return null;
  }

  const enc = encodeURIComponent(q);
  // Run all three searches in parallel
  const [targeted, asc, desc] = await Promise.all([
    arabseedFetchPosts(`search=${encodeURIComponent(q + " الحلقة " + ep)}&per_page=20`),
    arabseedFetchPosts(`search=${enc}&per_page=100&orderby=date&order=asc`),
    arabseedFetchPosts(`search=${enc}&per_page=100&orderby=date&order=desc`),
  ]);

  // Try targeted first (most precise), then asc (early eps), then desc (recent)
  return matchEp(targeted) ?? matchEp(asc) ?? matchEp(desc) ?? null;
}

/** Find a movie page URL on ArabSeed by title (no episode number required). */
async function arabseedFindMovieUrl(q: string): Promise<string | null> {
  const enc = encodeURIComponent(q);
  const qWords = q.toLowerCase().replace(/[^\x20-\x7E]/g, " ").split(/\s+/).filter(w => w.length >= 3);

  const posts = await arabseedFetchPosts(`search=${enc}&per_page=20`);
  for (const post of posts) {
    const pTitle = arabseedDecodeTitle(post.title?.rendered || "");
    // Skip posts that are episodes (contain "الحلقة")
    if (/الحلقة\s+\d+/.test(pTitle)) continue;
    const pLow = pTitle.toLowerCase().replace(/[^\x20-\x7E]/g, " ");
    const allMatch = qWords.length > 0 && qWords.every(w => pLow.includes(w));
    const sim = similarity(q, pTitle);
    if (allMatch || sim >= 0.42) return post.link;
  }
  return null;
}

async function getArabSeedSources(
  title: string, english: string | null, ep: number, isMovie = false,
): Promise<UnifiedSource[]> {
  try {
    // Try English title first (most reliable), then romaji
    const queries = [english, title].filter((q): q is string => !!q && q.trim().length > 0);
    let epUrl: string | null = null;
    for (const q of queries) {
      epUrl = isMovie
        ? await arabseedFindMovieUrl(q)
        : await arabseedFindEpisodeUrl(q, ep);
      if (epUrl) break;
    }
    if (!epUrl) return [];

    // Fetch episode page → extract psot_id and csrf_token
    // Episode pages are on a.asd.ink — fetch directly (no CF proxy needed from VPS)
    const epHtml = await fetch(epUrl, {
      headers: { ...ARABSEED_HDRS, "Referer": `${ARABSEED_BASE}/` },
      signal: AbortSignal.timeout(12000),
      redirect: "follow",
    }).then(r => r.ok ? r.text() : null).catch(() => null);
    if (!epHtml) return [];

    // psot_id: object__info = {'psot_id': '12345'} or psot_id: "12345"
    const psotMatch = epHtml.match(/psot_id['"]?\s*[:']\s*['"](\d+)['"]/i);
    if (!psotMatch) return [];
    const psotId = psotMatch[1];

    // csrf__token: main__obj = {'csrf__token': "87c547ce81"} — typically ~10 hex chars
    const csrfMatch = epHtml.match(/csrf[_]{1,2}token['"]?\s*[:']\s*["']([a-zA-Z0-9_/-]{4,80})["']/i);
    if (!csrfMatch) return [];
    const csrf = csrfMatch[1];

    // AJAX endpoints are on a.asd.ink (same domain as episode pages)
    const epBase = new URL(epUrl).origin; // https://a.asd.ink
    const ajaxHdrs: Record<string, string> = {
      ...ARABSEED_HDRS,
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Requested-With": "XMLHttpRequest",
      "Referer": epUrl,
      "Origin": epBase,
    };

    // POST /get__quality__servers/ → {html: serverButtonsHtml, server: firstEmbedUrl}
    let serverIndices: number[] = [];
    let firstEmbedUrl = "";
    try {
      const qRes = await fetch(`${epBase}/get__quality__servers/`, {
        method: "POST",
        headers: ajaxHdrs,
        body: new URLSearchParams({ post_id: psotId, quality: "1080", csrf_token: csrf }).toString(),
        signal: AbortSignal.timeout(10000),
      });
      if (qRes.ok) {
        const qData = await qRes.json() as { html?: string; server?: string };
        firstEmbedUrl = qData.server || "";
        const btnHtml = qData.html || "";
        for (const m of btnHtml.matchAll(/data-server=["'](\d+)["']/gi)) {
          const idx = parseInt(m[1], 10);
          if (!serverIndices.includes(idx)) serverIndices.push(idx);
        }
      }
    } catch { /* use fallback indices */ }

    if (!serverIndices.length) serverIndices = [0, 1, 2, 3, 4];

    const sources: UnifiedSource[] = [];

    await Promise.allSettled(serverIndices.slice(0, 5).map(async (serverIdx) => {
      try {
        // POST /get__watch__server/ → {type, server: embedUrl}
        const sRes = await fetch(`${epBase}/get__watch__server/`, {
          method: "POST",
          headers: ajaxHdrs,
          body: new URLSearchParams({
            post_id: psotId, quality: "1080",
            server: String(serverIdx), csrf_token: csrf,
          }).toString(),
          signal: AbortSignal.timeout(9000),
        });
        if (!sRes.ok) return;
        const sData = await sRes.json() as { type?: string; server?: string };
        const embedUrl: string = sData.server || (serverIdx === 0 ? firstEmbedUrl : "");
        if (!embedUrl || !embedUrl.startsWith("http")) return;

        // Skip dead/blocked servers
        if (embedUrl.includes("luluvid")) return;

        const srvLabel = `عرب سيد · سيرفر ${serverIdx + 1} · 1080p FHD`;

        // m.reviewrate.net → extract <source src="..."> → direct MP4 via video-proxy
        if (embedUrl.includes("reviewrate.net")) {
          const rvHtml = await fetch(embedUrl, {
            headers: { ...ARABSEED_HDRS, "Referer": epUrl! },
            signal: AbortSignal.timeout(8000),
          }).then(r2 => r2.ok ? r2.text() : "").catch(() => "");
          const srcMatch = rvHtml.match(/<source\b[^>]*src=["'](https?:\/\/[^"']+)["']/i);
          if (srcMatch) {
            const mp4Url = srcMatch[1];
            const proxied = `/api/anime/video-proxy?url=${encodeURIComponent(mp4Url)}&ref=${encodeURIComponent(embedUrl)}`;
            sources.push({
              name: `عرب سيد · ReviewRate · 1080p FHD · مترجم عربي`,
              url: mp4Url, quality: "1080p", qualityRank: 12,
              site: "arabseed", directUrl: proxied, directType: "mp4",
            });
          }
          return;
        }

        // vidaraa / bysezejataos / vidmoly / other → push for extractAndCollect
        sources.push({
          name: `${srvLabel} · مترجم عربي`,
          url: embedUrl, quality: "1080p", qualityRank: 10,
          site: "arabseed",
        });
      } catch { /* skip failing server */ }
    }));

    return sources;
  } catch { return []; }
}


// ════════════════════════════════════════════════════════════════════
//  TMDB-native sources for anime (Videasy / VidLink / LordFlix / Vyla / StarCima)
//  Each uses TMDB TV ID resolved from the English title via TMDB search.
//  These same sources were confirmed working with anime in animation tests.
// ════════════════════════════════════════════════════════════════════

// Simple in-memory cache for TMDB ID lookups (6h TTL)
const animeTmdbCache = new Map<string, { id: number | null; ts: number }>();
const ANIME_TMDB_TTL = 6 * 60 * 60 * 1000;
const TMDB_KEY_ANIME = "8265bd1679663a7ea12ac168da84d2e8";

async function fetchAnimeTmdbId(english: string | null, romaji: string, anilistId?: number): Promise<number | null> {
  const query = (english || romaji || "").trim();
  if (!query) return null;
  const cKey = anilistId ? `anilist:${anilistId}` : query.toLowerCase();
  const hit = animeTmdbCache.get(cKey);
  if (hit && Date.now() - hit.ts < ANIME_TMDB_TTL) return hit.id;

  // ── 1. animeapi.my.id — AniList ID → TMDB (أسرع وأدق من بحث TMDB) ──
  if (anilistId) {
    try {
      const r = await fetch(`https://animeapi.my.id/anilist/${anilistId}`, {
        headers: { "User-Agent": BROWSER_UA, "Accept": "application/json" },
        signal: AbortSignal.timeout(6_000),
      });
      if (r.ok) {
        const data = await r.json() as { themoviedb?: number; themoviedb_type?: string };
        if (data.themoviedb && (data.themoviedb_type === "tv" || data.themoviedb_type === "series")) {
          animeTmdbCache.set(cKey, { id: data.themoviedb, ts: Date.now() });
          // Cache also by title for reuse in other scrapers without anilistId
          if (query) animeTmdbCache.set(query.toLowerCase(), { id: data.themoviedb, ts: Date.now() });
          return data.themoviedb;
        }
      }
    } catch { /* fall through to TMDB search */ }
  }

  // ── 1.5. arm.haglund.dev — AniList → {TMDB, MAL, AniDB, ...} كل المعرفات دفعة واحدة ──
  if (anilistId) {
    try {
      const r = await fetch(`https://arm.haglund.dev/api/v2/ids?source=anilist&id=${anilistId}`, {
        headers: { "User-Agent": BROWSER_UA, "Accept": "application/json" },
        signal: AbortSignal.timeout(5_000),
      });
      if (r.ok) {
        const armData = await r.json() as { themoviedb?: number | null; myanimelist?: number | null };
        if (armData.themoviedb) {
          animeTmdbCache.set(cKey, { id: armData.themoviedb, ts: Date.now() });
          if (query) animeTmdbCache.set(query.toLowerCase(), { id: armData.themoviedb, ts: Date.now() });
          return armData.themoviedb;
        }
      }
    } catch { /* fall through */ }
  }

  // ── 2. TMDB search (fallback) ──
  const attempts = [english, romaji].filter((v): v is string => !!v && v.trim().length > 0);
  for (const q of attempts) {
    try {
      const r = await fetch(
        `https://api.themoviedb.org/3/search/tv?api_key=${TMDB_KEY_ANIME}&query=${encodeURIComponent(q)}&language=en`,
        { headers: { "User-Agent": BROWSER_UA }, signal: AbortSignal.timeout(8_000) },
      );
      if (!r.ok) continue;
      const data = await r.json() as { results?: Array<{ id: number; name: string; original_name?: string }> };
      if (!data.results?.length) continue;
      const qLow = q.toLowerCase();
      let bestId: number | null = null, bestSc = 0;
      for (const res of data.results.slice(0, 8)) {
        const resName = (res.name || res.original_name || "").toLowerCase();
        const sc = Math.max(
          similarity(resName, qLow),
          english ? similarity(resName, english.toLowerCase()) : 0,
          similarity(resName, romaji.toLowerCase()),
        );
        if (sc > bestSc) { bestSc = sc; bestId = res.id; }
      }
      if (bestId && bestSc >= 0.35) {
        animeTmdbCache.set(cKey, { id: bestId, ts: Date.now() });
        return bestId;
      }
    } catch { continue; }
  }
  animeTmdbCache.set(cKey, { id: null, ts: Date.now() });
  return null;
}

// ── In-process cache for kawaii sub lookups (5-min TTL) ──
// Prevents triple kawaii API calls per episode (once from getKawaiiAnimeSources + twice from getKawaiiSubForSource for Videasy+VidLink)
const _kawaiiSubCache = new Map<string, { val: string | undefined; ts: number }>();
const KAWAII_SUB_TTL = 5 * 60 * 1000;

// ── Helper: kawaii subtitle للمصادر الأخرى (عربي مباشر أو إنجليزي→عربي) ──
async function getKawaiiSubForSource(anilistId: number | undefined, ep: number): Promise<string | undefined> {
  if (!anilistId) return undefined;
  const cKey = `${anilistId}:${ep}`;
  const hit = _kawaiiSubCache.get(cKey);
  if (hit && Date.now() - hit.ts < KAWAII_SUB_TTL) return hit.val;
  try {
    let payload: any = null;
    let apiBase = KAWAII_BASE;
    for (const base of KAWAII_API_BASES) {
      const endpoint = `${base}/api/miruro?anilistId=${anilistId}&ep=${ep}`;
      const r = await fetch(endpoint, {
        headers: { ...BASE_HDRS, Accept: "application/json", Referer: base + "/" },
        signal: AbortSignal.timeout(6000),
      });
      if (!r.ok) continue;
      const candidate = await r.json().catch(() => null) as any;
      payload = candidate?.data && typeof candidate.data === "object"
        ? { ...candidate, ...candidate.data }
        : candidate;
      if (payload?.subtitles?.length) {
        apiBase = base;
        break;
      }
    }
    const subs = payload?.subtitles ?? [];
    const resolveSubRef = (subUrl: string): string => {
      let subHost = "";
      try { subHost = new URL(subUrl, apiBase).hostname.toLowerCase(); } catch {}
      return (
        payload?.headers?.Referer?.trim() ||
        payload?.headers?.referer?.trim() ||
        (subHost === "mysubsplay.com" ||
          subHost.endsWith(".mysubsplay.com") ||
          subHost === "mewstream.buzz" ||
          subHost.endsWith(".mewstream.buzz") ||
          subHost === "nexabloom.top" ||
          subHost.endsWith(".nexabloom.top")
          ? "https://megaplay.buzz/"
          : subHost === "krussdomi.com" || subHost.endsWith(".krussdomi.com")
            ? "https://krussdomi.com/"
            : apiBase + "/")
      );
    };
    // الأولوية: عربي مباشر → إنجليزي مترجم
    type KawaiiSubRow = { url?: string; lang?: string; label?: string };
    const arSub = (subs as KawaiiSubRow[]).find(s => /(?:^|[\s_\-([])(?:ar|ara|arab|arabic|العربية|عربي)(?:$|[\s_\-])/.test(`${s.lang || ""} ${s.label || ""}`.toLowerCase().trim()));
    let result: string | undefined;
    if (arSub?.url) {
      const proxied = `/api/anime/proxy-text?url=${encodeURIComponent(arSub.url)}&ref=${encodeURIComponent(resolveSubRef(arSub.url))}`;
      result = proxied;
    } else {
      const enSub = (subs as KawaiiSubRow[]).find(s => /(?:^|[\s_\-([])(?:en|eng|english|الإنجليزية|انجليزي)(?:$|[\s_\-])/.test(`${s.lang || ""} ${s.label || ""}`.toLowerCase().trim()));
      if (enSub?.url) {
        const proxied = `/api/anime/proxy-text?url=${encodeURIComponent(enSub.url)}&ref=${encodeURIComponent(resolveSubRef(enSub.url))}`;
        result = `/api/anime/translate-vtt?url=${encodeURIComponent(proxied)}&from=en&to=ar`;
      }
    }
    _kawaiiSubCache.set(cKey, { val: result, ts: Date.now() });
    return result;
  } catch { _kawaiiSubCache.set(cKey, { val: undefined, ts: Date.now() }); return undefined; }
}

// ════════════════════════════════════════════════════════════════════
//  Videasy / Vidking "STREAMCRYPTO" engine — reverse-engineered natively
//  [2026-07-12] api.videasy.to itself is dead (now redirects to unrelated
//  TMDB readme docs). The real backend moved to api.wingsdatabase.com —
//  discovered by inspecting vidking.net (an official Videasy sub-brand,
//  loads users.videasy.to/api/script.js) whose Vite bundle ships the full
//  plain-JS decrypt algorithm (not WASM). Reimplemented below — no
//  external decryptor service (enc-dec.app) needed at all.
//  Algorithm: fetch a short-lived seed from /seed?mediaId=, then a custom
//  PRNG-based XOR stream cipher (RC4 KSA when seed length is odd, else a
//  bespoke 61-slot LCG-like generator) keyed by the seed + tmdbId,
//  verified via a 4-byte "mvm1" magic prefix on the decrypted payload.
// ════════════════════════════════════════════════════════════════════
// [2026-07-15] domain moved again: api.wingsdatabase.com → api.speedracelight.com
// (discovered via vidking.net's live VideoPlayer-*.js chunk; same endpoint/query/decrypt shape)
const WINGS_BASE = "https://api.speedracelight.com";
const WINGS_SERVERS: Record<string, string> = {
  Hydrogen: "cdn/sources-with-title",
  Titanium: "tejo/sources-with-title",
  Oxygen:   "neon2/sources-with-title",
  Lithium:  "downloader2/sources-with-title",
  Helium:   "1movies/sources-with-title",
};
const WINGS_HDRS = {
  "User-Agent": BROWSER_UA,
  "Referer": "https://www.vidking.net/",
  "Origin": "https://www.vidking.net",
};
const WC_Hl = [1116352408,1899447441,3049323471,3921009573,961987163,1508970993,2453635748,2870763221,3624381080,310598401,607225278,1426881987,1925078388,2162078206,2614888103,3248222580];
const WC_f0 = 1732584193, WC_Js = 61, WC_Sf = 8, WC_ms = 2654435769, WC_Ys = [109,118,109,49]; // "mvm1"
const wcBf = (l: number) => (l * (l + 1) & 1) === 0;
const wcIf = (l: number) => (l * (l + 1) & 1) === 1;
function wcUi(l: number): number { l >>>= 0; l ^= l >>> 16; l = Math.imul(l, 2246822507) >>> 0; l ^= l >>> 13; l = Math.imul(l, 3266489909) >>> 0; l ^= l >>> 16; return l >>> 0; }
function wcPs(l: number, o: number): number { l >>>= 0; o &= 31; return o === 0 ? l >>> 0 : (l << o | l >>> 32 - o) >>> 0; }
function wcAf(l: string): number { let o = WC_f0 >>> 0; for (let e = 0; e < l.length; e++) o = wcPs((o ^ Math.imul(l.charCodeAt(e), WC_Hl[e & 15])) >>> 0, 5); return wcUi(o); }
function wcWf(l: string): number[] { const o = new Array(256); for (let i = 0; i < 256; i++) o[i] = i; let e = 0; for (let i = 0; i < 256; i++) { e = e + o[i] + l.charCodeAt(i % l.length) & 255; const r = o[i]; o[i] = o[e]; o[e] = r; } return o; }
function wcVf(l: string): number { let o = 2166136261; for (let e = 0; e < l.length; e++) o = Math.imul(o ^ l.charCodeAt(e), 16777619) >>> 0; return wcUi(o); }
function wcNf(l: number, o: number, e: number): number { return ((l ^ o) >>> 0 | (l & o & e) >>> 0) >>> 0; }
function wcRf(l: string, o: number): { S: number[]; acc: number } {
  if (wcIf(l.length)) return { S: wcWf(l), acc: wcAf(l) };
  const e = new Array(WC_Js);
  let i = wcUi(wcVf(l) ^ wcUi(o >>> 0 ^ WC_ms)) >>> 0;
  for (let r = 0; r < WC_Sf; r++) {
    if (wcBf(r)) {
      const n = i % WC_Js;
      i = wcPs(i + WC_ms >>> 0, 7 + (r & 7));
      e[n] = (i ^ wcUi(i)) >>> 0;
      i = wcUi(i + n >>> 0);
    } else {
      e[r] = WC_Hl[r & 15];
    }
  }
  return { S: e, acc: wcUi(i ^ 2779096485) >>> 0 };
}
function wcCf(l: { S: number[]; acc: number }, o: number): number {
  const e = l.S; let i = l.acc;
  const r = i % WC_Js;
  const n = 0 - +(r in e);
  const u = e[r] >>> 0;
  const d = Math.imul(WC_ms, o + 1) >>> 0;
  let g = wcNf(i, (u ^ d) >>> 0, n);
  g = (wcPs(g + i >>> 0, r & 31) ^ wcPs(i, Math.imul(r, 7) & 31)) >>> 0;
  i = wcUi(g + WC_ms >>> 0);
  e[r] = i >>> 0;
  l.acc = i;
  return i >>> 0;
}
function wcXf(l: string, o: number, e: number): Buffer {
  const i = wcRf(l, o);
  const r = Buffer.alloc(e);
  let n = 0;
  for (let u = 0; u < e;) {
    const d = wcCf(i, n++);
    r[u++] = d & 255;
    if (u < e) r[u++] = (d >>> 8) & 255;
    if (u < e) r[u++] = (d >>> 16) & 255;
    if (u < e) r[u++] = (d >>> 24) & 255;
  }
  return r;
}
function wcDf(l: string): Buffer {
  const o = l.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(l.length / 4) * 4, "=");
  return Buffer.from(o, "base64");
}
function wcDecrypt(cipherB64Url: string, seed: string, mediaIdNum: number): string {
  const ct = wcDf(cipherB64Url);
  const ks = wcXf(seed, mediaIdNum, ct.length);
  const out = Buffer.alloc(ct.length);
  for (let n = 0; n < ct.length; n++) out[n] = ct[n] ^ ks[n];
  for (let n = 0; n < WC_Ys.length; n++) if (out[n] !== WC_Ys[n]) throw new Error("bad seed or tampered payload");
  return out.subarray(WC_Ys.length).toString("utf8");
}
const _wingsSeedCache = new Map<string, { seed: string; expiresAt: number }>();
async function wingsFetchSeed(mediaId: string | number): Promise<string> {
  const key = `${WINGS_BASE}|${mediaId}`;
  const hit = _wingsSeedCache.get(key);
  if (hit && hit.expiresAt - 5000 > Date.now()) return hit.seed;
  const r = await fetch(`${WINGS_BASE}/seed?mediaId=${encodeURIComponent(String(mediaId))}`, { headers: WINGS_HDRS, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`seed request failed: ${r.status}`);
  const d = await r.json() as { seed: string; ttlMs?: number };
  _wingsSeedCache.set(key, { seed: d.seed, expiresAt: Date.now() + (d.ttlMs ?? 30000) });
  return d.seed;
}

async function getVideasyAnimeSources(title: string, english: string | null, ep: number, anilistId?: number): Promise<UnifiedSource[]> {
  const tmdbId = await fetchAnimeTmdbId(english, title, anilistId);
  if (!tmdbId) return [];
  const sources: UnifiedSource[] = [];
  const kawaiiSub = await getKawaiiSubForSource(anilistId, ep);

  await Promise.allSettled(Object.entries(WINGS_SERVERS).map(async ([serverName, endpoint]) => {
    try {
      const seed = await wingsFetchSeed(tmdbId);
      const url = new URL(`${WINGS_BASE}/${endpoint}`);
      url.searchParams.set("title", english || title);
      url.searchParams.set("mediaType", "tv");
      url.searchParams.set("year", "");
      url.searchParams.set("episodeId", String(ep));
      url.searchParams.set("seasonId", "1");
      url.searchParams.set("tmdbId", String(tmdbId));
      url.searchParams.set("imdbId", "");
      url.searchParams.set("enc", "2");
      url.searchParams.set("seed", seed);
      const r = await fetch(url, { headers: { ...WINGS_HDRS, "Cache-Control": "no-cache" }, signal: AbortSignal.timeout(12_000) });
      if (!r.ok) return;
      const ciphertext = await r.text();
      if (!ciphertext || ciphertext.length < 10) return;
      const decrypted = wcDecrypt(ciphertext, seed, tmdbId);
      const data = JSON.parse(decrypted) as { sources?: Array<{ url?: string; type?: string; quality?: string }>; subtitles?: Array<{ lang?: string; language?: string; url?: string }> };
      if (!data.sources?.length) return;

      const araSub = (data.subtitles ?? []).find(s => /arabic|^ar$/i.test(s.lang || s.language || ""));
      const chosenSub = kawaiiSub || (araSub?.url ? `/api/anime/proxy-text?url=${encodeURIComponent(araSub.url)}` : undefined);

      for (const src of data.sources) {
        if (!src?.url) continue;
        const isHls = src.type === "hls" || src.url.includes(".m3u8");
        const isDash = src.type === "dash" || src.url.toLowerCase().includes(".mpd");
        if (isDash) continue; // no DASH support in our player pipeline
        const q = src.quality || "HD";
        const proxied = isHls
          ? `/api/anime/hls-proxy?url=${encodeURIComponent(src.url)}&ref=${encodeURIComponent("https://www.vidking.net/")}`
          : `/api/anime/video-proxy?url=${encodeURIComponent(src.url)}&ref=${encodeURIComponent("https://www.vidking.net/")}`;
        sources.push({
          name: `Videasy · ${serverName} · ${q}`, url: proxied, quality: q, qualityRank: 19,
          site: "videasy_anim", directUrl: proxied, directType: isHls ? "hls" : "mp4",
          ...(chosenSub ? { subtitleUrl: chosenSub } : {}),
        });
      }
    } catch { /* silent per server */ }
  }));
  return sources;
}

// ── MX Player sources (mxplayer.in — licensed anime/animation) ──────────────
// بدون ترجمة مدمجة: نعيد روابط HLS/DASH الخام فقط، بدون أي معالجة للترجمة.
// يتصل بـ mxplayer_service.py (Flask) على منفذ MXP_SERVICE_PORT (8002 افتراضياً).
const _mxpSrcCache = new Map<string, { sources: UnifiedSource[]; ts: number }>();
const MXP_TTL = 2 * 3_600_000; // 2 hours

async function getMXPlayerSources(title: string, english: string | null, ep: number): Promise<UnifiedSource[]> {
  return []; // [2026-07-09] DISABLED: MXPlayer service (port 8002) not running
  const q  = (english || title).trim();
  const ck = `mxp:${q.toLowerCase()}:${ep}`;
  const hit = _mxpSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < MXP_TTL) return hit.sources;

  try {
    const mxpPort = process.env.MXP_SERVICE_PORT || "8002";
    const url = `http://localhost:${mxpPort}/search?q=${encodeURIComponent(q)}&ep=${ep}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) { _mxpSrcCache.set(ck, { sources: [], ts: Date.now() }); return []; }
    const data = await r.json() as { sources?: Array<{ url: string; type?: string; label?: string; quality?: string }> };
    const raw = data.sources || [];
    const sources: UnifiedSource[] = raw.map((s: any) => {
      const isHls = s.type === "hls" || (s.url || "").includes(".m3u8");
      const proxied = isHls
        ? `/api/anime/hls-proxy?url=${encodeURIComponent(s.url)}&ref=${encodeURIComponent("https://www.mxplayer.in/")}`
        : s.url;
      return {
        name:        s.label || `MXPlayer · ${s.quality || "HD"}`,
        url:         proxied,
        quality:     s.quality || "HD",
        qualityRank: 8,
        site:        "mxplayer",
        directUrl:   proxied,
        directType:  isHls ? "hls" as const : undefined,
      };
    });
    _mxpSrcCache.set(ck, { sources, ts: Date.now() });
    return sources;
  } catch {
    _mxpSrcCache.set(ck, { sources: [], ts: Date.now() });
    return [];
  }
}

// ── VidLink via enc-dec.app (TMDB-native, auth-token IP-tied → hls-proxy) ──
// DISABLED 2026-07-08: enc-dec.app/api/enc-vidlink is suspended — service returns errors consistently
async function getVidLinkAnimeSources(title: string, english: string | null, ep: number, anilistId?: number): Promise<UnifiedSource[]> {
  // re-enabled 2026-07-17 — enc-dec.app restored
  const tmdbId = await fetchAnimeTmdbId(english, title, anilistId);
  if (!tmdbId) return [];
  try {
    const encR = await fetch(`https://enc-dec.app/api/enc-vidlink?text=${tmdbId}`,
      { headers: { "User-Agent": BROWSER_UA }, signal: AbortSignal.timeout(10_000) });
    if (!encR.ok) { console.error(`[vidlink_anim] enc-dec returned ${encR.status}`); return []; }
    const encData = await encR.json() as { status?: number; result?: string; data?: string };
    const encrypted = encData.result || encData.data || "";
    if (!encrypted) { console.error("[vidlink_anim] enc-dec no result", encData); return []; }
    const vlUrl = `https://vidlink.pro/api/b/tv/${encrypted}/1/${ep}`;
    const vlR = await fetch(vlUrl, {
      headers: { "User-Agent": BROWSER_UA, "Origin": "https://vidlink.pro", "Referer": "https://vidlink.pro/" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!vlR.ok) { console.error(`[vidlink_anim] vidlink API ${vlR.status} for ${vlUrl}`); return []; }
    const vlText = await vlR.text();
    if (!vlText || !vlText.trim()) return [];
    let vlData: any;
    try { vlData = JSON.parse(vlText); } catch { return []; }
    let hlsUrl: string = vlData?.stream?.playlist || vlData?.stream?.url || vlData?.playlist || "";
    // VidLink may return stream.qualities (file/MP4 type) instead of stream.playlist (HLS)
    if (!hlsUrl && vlData?.stream?.qualities) {
      const quals = vlData.stream.qualities as Record<string, { type?: string; url?: string }>;
      // Skip H.265/HEVC URLs — browsers don't support them; prefer H.264
      for (const q of ["1080", "720", "480", "360"]) {
        const qUrl = quals[q]?.url || "";
        if (qUrl && !/h265|hevc|av1/i.test(qUrl)) { hlsUrl = qUrl; break; }
      }
      // Fallback: if all qualities are HEVC, take any URL (better than nothing)
      if (!hlsUrl) {
        for (const q of ["1080", "720", "480", "360"]) {
          if (quals[q]?.url) { hlsUrl = quals[q].url; break; }
        }
      }
    }
    if (!hlsUrl) return [];
    const captions: any[] = vlData?.stream?.captions || vlData?.captions || [];
    const araCap = captions.find((c: any) => c.language === "ara" || c.language === "ar");
    const VL_REF  = "https://vidlink.pro/";
    const isVlHls = hlsUrl.includes(".m3u8") || hlsUrl.includes("manifest");
    const proxied = isVlHls
      ? `/api/anime/hls-proxy?url=${encodeURIComponent(hlsUrl)}&ref=${encodeURIComponent(VL_REF)}`
      : `/api/anime/video-proxy?url=${encodeURIComponent(hlsUrl)}&ref=${encodeURIComponent(VL_REF)}`;
    // kawaii subtitle (EN→AR) يُفضَّل على caption VidLink — الجودة أفضل
    const kawaiiSub  = await getKawaiiSubForSource(anilistId, ep);
    const fallbackSub = araCap?.url ? `/api/anime/translate-vtt?url=${encodeURIComponent(araCap.url)}&from=ar&to=ar` : undefined;
    const chosenSub  = kawaiiSub || fallbackSub;
    const vlLabel = isVlHls ? "VidLink · HLS" : "VidLink · MP4";
    return [{ name: vlLabel, url: proxied, quality: "HD", qualityRank: 18, site: "vidlink_anim", directUrl: proxied, directType: isVlHls ? "hls" : "mp4", ...(chosenSub ? { subtitleUrl: chosenSub } : {}) }];
  } catch (err) { console.error("[vidlink_anim] error:", err); return []; }
}

// LordFlix (snowhouse.lordflix.club) — محذوف: يعيد JS browser-challenge (Cloudflare) بدل البيانات

// ── Vyla SSE (missourimonster-vyla.hf.space, TMDB TV with season=1) ──
async function getVylaAnimeSources(title: string, english: string | null, ep: number, anilistId?: number): Promise<UnifiedSource[]> {
  const tmdbId = await fetchAnimeTmdbId(english, title, anilistId);
  if (!tmdbId) return [];
  const VYLA_BASE = "https://missourimonster-vyla.hf.space";
  const sources: UnifiedSource[] = [];
  try {
    const sseUrl = `${VYLA_BASE}/api/tv?id=${tmdbId}&season=1&episode=${ep}`;
    const r = await fetch(sseUrl, {
      headers: { "User-Agent": BROWSER_UA, "Accept": "text/event-stream" },
      signal: AbortSignal.timeout(22_000),
    });
    if (!r.ok || !r.body) return [];
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let provIdx = 0;
    const seen = new Set<string>();
    outer: while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        try {
          const d = JSON.parse(line.slice(5).trim()) as any;
          if (d.type === "source") {
            const proxyUrl: string = d.source?.url || "";
            if (!proxyUrl) continue;
            // deduplicate by inner URL
            let innerUrl = proxyUrl;
            try { const pu = new URL(proxyUrl); const enc = pu.searchParams.get("url"); if (enc) innerUrl = enc; } catch {}
            if (!innerUrl || seen.has(innerUrl)) continue;
            seen.add(innerUrl);
            // Quick probe
            const ok = await fetch(proxyUrl, { method: "HEAD", headers: { "User-Agent": BROWSER_UA, "Origin": "https://www.netflix.com" }, signal: AbortSignal.timeout(5_000) }).then(r => r.ok).catch(() => false);
            if (!ok) continue;
            const provLabel = d.source?.provider ? `Vyla · ${d.source.provider}` : `Vyla · ${++provIdx}`;
            sources.push({ name: provLabel, url: proxyUrl, quality: "HD", qualityRank: 9, site: "vyla_anim", directUrl: proxyUrl });
          } else if (d.type === "done" || d.type === "end") { break outer; }
        } catch {}
      }
    }
    reader.cancel().catch(() => {});
  } catch {}
  return sources;
}

// ── StarCima vidzee (TMDB-native, direct HLS CDN) ──
const SC_HINDI_RE = /\b(hindi|bolly|bollywood|hin|urdu)\b/i;
async function getStarCimaAnimeSources(title: string, english: string | null, ep: number, anilistId?: number): Promise<UnifiedSource[]> {
  const tmdbId = await fetchAnimeTmdbId(english, title, anilistId);
  if (!tmdbId) return [];
  const SC_BASE = "https://starcima.com";
  const SC_VIDZEE = `${SC_BASE}/api/vidzee`;
  const SC_REF_HLS = "https://player.vidzee.wtf/";
  const watchRef = `${SC_BASE}/watch/${tmdbId}?type=tv`;
  const scHeaders = {
    "User-Agent": BROWSER_UA,
    "Referer": watchRef,
    "Origin": SC_BASE,
    "Accept": "application/json",
    "Accept-Language": "ar,en;q=0.9",
  };
  try {
    const r = await fetch(
      `${SC_VIDZEE}?tmdbId=${tmdbId}&type=tv&title=${encodeURIComponent(title)}&season=1&episode=${ep}`,
      { headers: scHeaders, signal: AbortSignal.timeout(18_000) },
    );
    if (!r.ok) return [];
    const data: any = await r.json();
    const servers: any[] = data.servers || [];
    if (!servers.length) return [];

    // الترتيب: isMain أولاً، ثم الباقي، ثم Najm (CDN أبطأ) — وفلترة الخوادم الهندية
    const srvSorted = [...servers]
      .filter((srv: any) => !!srv.url && !SC_HINDI_RE.test(srv.name || ""))
      .sort((a: any, b: any) => {
        const rank = (s: any) => s.isMain ? 0 : (s.name || "").startsWith("Najm") ? 2 : 1;
        return rank(a) - rank(b);
      });

    const PROBE_PORT = parseInt(String(process.env.PORT || 5000), 10);
    const prepared = srvSorted.map((srv: any) => {
      let rawUrl = String(srv.url);
      let referer = SC_REF_HLS;
      if (rawUrl.includes(`${SC_BASE}/cdn/?`)) {
        try { const pu = new URL(rawUrl); rawUrl = pu.searchParams.get("url") || rawUrl; referer = pu.searchParams.get("referer") || SC_REF_HLS; } catch {}
      }
      const proxied = `/api/anime/hls-proxy?url=${encodeURIComponent(rawUrl)}&ref=${encodeURIComponent(referer)}`;
      return { proxied, rawUrl, label: `StarCima · ${srv.name || "HD"}` };
    });

    // كل المصادر تمر عبر hls-proxy → CF Worker يُضيف Referer ويمنع رابط CDN المباشر
    return prepared.map(({ proxied, label }) => ({
      name: label,
      url: proxied,
      quality: "HD",
      qualityRank: 9,
      site: "starcima_anim",
      directUrl: proxied,
      directType: "hls" as const,
    }));
  } catch { return []; }
}

// ════════════════════════════════════════════════════════════════════
//  VidFast Pro (TMDB-native, AES-256-GCM, multi-server HLS)
//  Source: github.com/sharoon7171/vidfast-pro-stream-resolver
// ════════════════════════════════════════════════════════════════════
const VF_K1 = Buffer.from("6430779f4751854e855dcf55adedd397341ca1917f499326d39987a9de3f10b1", "hex");
const VF_K2 = Buffer.from("7c81780901000000", "hex");
const VF_K3 = Buffer.from("2339bbcb00000000", "hex");
const VF_ORIGIN       = "https://vidfast.pro";
const VF_PROBE_PREFIX = "/c1e375a038fedd84d8efd9f3a6b2aba044d1f28e/x";
const VF_STREAM_PFX   = "j2iuFyZz_-A";
const VF_UA_VF        = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const VF_PROBE_B64    = "yRAVs22iAf78iGHUOkZQsthwfhH1kgU62bZJTiUFjKFlVxqZQpb5nQgHa88lcTxORJbT9ptkm1J8AEOgR0RLloWg4GDpW7Lsny332wNyuXRg+y1q5EoP1Y089BNFi5cXfokMadNBaaBodNW1tHwLVOKf6cTw1R6fXP2HdVMUs45jovc3xZqBZAv72JBpGU7LUQv5EcIn6+r36B3ULPz8d1qf/cpyaqZjgGfQoQjtySeeLaRPqeO97n+DDTHWiW0iaNPHQfyMiDWSMcv1fLK8x+cT1zbiPMDN5Pt/+O/7QYxQ35YN7/dmD9uq7mmKp+vZqfxNV7tDqqGT3HpaxdnLN+afklfMiX2kyWmMuCeaBDmGUnvm6gCZ/uTcCBs51xP16O5EGVAGoa5t8uY2W1vT2YkjJ53C0+/BP6bUEaLjIFnp4lyiKqWiBZ27BiQR3B46BRLsy5YOmVg9w49bg6+joS3JfELpc+4SFlfPKo1RVCxqoPhH7hkYL6BFwFUwvPuecRjQ8NoRch0xozGZZwWbCvUBFTkGPSS734lUJ9MoaXMyetIGcSdn06dulmwRsNgistOAThXnPn3QXE7dx9fUUTLsiphYB42SGV6wmXN3Cwgl5Fs4zt2WgjLJFFnssitKuDkRNg1C2m8MkKaGcvo2hQRPBVtl118bZPYBdxrFX4UXCkLjgHM+VrnmfFWJIpxyusEi5DudgG85wpL77T2r7V7G6Gufrl/7Nh0oRps9qug3/aD1v3aJvZWpYEBDFeWCRH5xqiyUQzkSkJX6jgcAfMRa1DvHjaQhqkVjx10e2KtFQYa3jcF0LNTUYj2bp7wxidSfR6LVqu06cFiBDvT7aoxBKi80ky27Zr5885gcRmRW/M1jpVO/vBaOz/cNqmZL9QKUlKSt9L6CdR7qLF29tYmf0WfFNkvzDNOPXNzpLihQyMqi1yNg11OJFdox5Zu3FgOhzN1fhXkasJV3YF0ZXdU+DEuOgFpnjk2dE1/ozIYAsD4UDqT9rwjNQFcpXEyneb2J0Lk/0zaSjUfsj8YnD2TA6moODOiPy2PvG5wqJeUH/qSOnYbzCDWB/C+048bP7aLOAVMDhvNlW613Qa76/47S1L38cu3NlUdMl7l4TGbcyrcbqLJZsWJWbGJhmC3PTIx/rkw78TiuwyC+r5PVLDjOb2iAOwqXT+Wa08X62Z0pxJx5PCPz7/o3chcY5NLxOXAZszI2MepSXuc8TlsF+j9wvqWPaBN/OVYBtDQKlWZG4TSueyGeRPTBARekYEPVHE3aDe8C5XRFq5NXrmrGlyq5Bts57rXbIvAq4okUhWD20eso3dP2bcCaTxPZyxOsQKuaCAv3t7v1DafeUxNa3cl41Y/GbvaIULBVsTAaAb82s/Tr9NoNqH96DcyHzNsCK7WxNIcG7DJqEDH5LAJx5dP6QZ+otvrHPD7jMD4Z9cx1wKEAjoCjHxO4qt5iyjzYUp85fDJ8/GOuMb6wan96PnFVcX7Mj41rCJDE2a86cGKjP+Wm9qRX/e5f054XE0y2bqtDIB14XTVq0wjABgRGaYp1ePFTs0Ue3Ehby0AdinGaxbalQQXPlhmArWIKFqT1kEmdeX7DyMB7ekQ/1wNKPjgEJuXsBHfX4shr+jvS8EZA2cqaTT9eiZ/Qlas+81x8D9oHECCrPLAoyxPdZJhvx5KP/zcmY1Npg+qN5AqtLAOkcQck1ETFTJ1FI5uY07alm45MSglEaMbZNAQSybMqjCCUk7auA8gL9zaf+ojS97nhzbJ+STTfeZv2m3iDzrKXks/HQK44EJ6JRw4ymCtfjTKwAlZ9gk65o9wZssKj1P28MotJJbrg6G3Ntzndg2OOPDysAyK+6gifGe1IU1bDNjaVRjpuyZI5D1T4GzsGarlyBP/H8vTSVNBZfqZ8Dcf6P1dLeEVAXUiXYb7WyCtVmmk6W12zDdqWFRbalZ+0ElLeilv8v68gFGCWNuBruHmMgqeYv8PD1qzDvQ9I3TJZmX4JFpFm5brF+u9HiF0UJp+dd+VlXBxcxaBcwUyFafj7dNBKEwjNqHVf6GCUHebbaBMa4YuL8XtcBmdY9JhtueCQCKC4ETKSenzZ4oqO8Q4VR+M6JRjj60ZaWHjxjnBi47mund22TZm6TNnPcGmeRlnJXCGirgLa3xYVIYOvbAZyoUL0fUDhCghFMxhHXXSJxtPUrG3NmvgHNDsAI+cF6cGT2mapb/Z9EyHVVmJIB7C4qNr1WjV8pgvf72QHi/dmciPtuIniswSXsILiaQ6mBgurIetIJYlNITFrn90LGgo/4IFKPhP+okfxszl3FxkxMDMg9y7TGM2Ncnfi2TnAeyXY9h5lDmLq0Rsv/M0QCa1qPWdj3NBo/oyLrk64Eu9Cvtm73z3MyNshGXCz+DwfdOpXA1onxQ/IoaJFLVJQpzAG/NS5Cfo3dMn3TbNGpOOEqGIRulnW02KroWdVYkH6q7L8ZnOlHBQi+2/41UTOWiWQtDnIkE54tfbRC86gBjbAN6ezqX9Q3YSyV8JqxCW1wlDWUif5Dxw0cXDTpeGc0/gT0Im9tx1h0qHCnpKTAPYDltYk8M3oDWGuoDUqeNLe6qhOS3sHx8vZM4QFXnkuJzKIyxhV9wTfD2/K7eMp9X5oZpDd9/LPZanp6+mUAMuRGpe6hoFedMkw535r9IcsJo8r0DkxA4BWM6O9mTEY++brqyXTbKfqzRr4rF6OIvLvro5WYBQT4hjI5KvPU2dBBqYSYVweCZx54zqlb+80rcEOYHPDJ+KHB63r63Xp46ekkyWIXb+SMY24peOcHrFlws47tuaBv14IrD1veqwR0cOLksEDBzbX93nGxaIyu9R3ViJZ2XeHJ9EPPZ3ZGNDN4gSmjWpOvaQjiVYXHGzPhPqChK6IEacZrGkE+/v36wcnMZOL9FJ5d9O/NWBSWSTUVs3s/tWdlWny3lBxerQ2PAErHOEc+hOvIMr2Qp20AKF25be2kItv7qnsPLAOH9mGfwyVI9KZHPj9tBoOlEETjKdL3FXXDzcFcThvFw1jm82e/G0nDTtCE539dtF7gyn5Oi15M+Z09akXhap09aKFRfeZsbrAhqHHOI7WkpLXcIDMufIcScL4JkDO6i58Bx4hZ2PzpPFJ0ThxIuPN6B5hJ/v2C0iI16RMFFfa6LQg0nx+sWk8+jHjTOY/pe+3VcRfjem9g3Y/RzCDOvsKR5Q+ZyTAmHzZu6lZvassz8qfGkOGdSO6spTFCczlDl62YoOR28XtwsapqLkAA5NmSKuNH0VUzsIK91ywofMtY2JM3Da6ALxUT0qLNbhK9P2qBKaJ1X65mphnfzR3qjyCznJ5rg0o0x3c5mtwkLBzjZFC2I4/fbYk739KNKk3GlfH6Z1lJ0jP/uEmlnuBnxZ/Zjdue4nvj3vzYdRXTxUvphKh6CKVLmqojLAFUJ1tR7g/FuVM4nV7qAl31w09ljJzzcJOsnFfTFDPzuqf5ylWc7vMu2mCXcXUgj7oIuejJVE7SzRhKFjxNHWBxAdNd99c/Gn1WWDmMKmLQ58hbo2AqrA+xtMTb6xp1DoRpBZZa+Q8Y3QHMUpcyJeVYp+pgTosAd0s/RRj0rBHSpRRtAPNkQnbybtsHMoxpp3XePX5HURUT8j4BLUCaH8cFFgXXvbrlb0WdwjRZ+LtqTXfyUm6o7lm9R/LLYBG9FOItUUFs6HcYAbCtP2Cr9unKZZ8G1LM4QTky0DJdeKUhlGNpoWe4AIzpxwbltg3EYtJuBXfGGj+PXPHpHTx1ju2eD6k0oYGvfqycuHhzIBBcL5fSq1pbD6fDJ2IkzNTGNXloHjpjic8sPQ+rJ7ZLlcnCBkQID/g0odYwZyCkLTnBWi2aytj6EFG7Y35200ODKOxJB6Dqy2yzPhRllRC/UQpHO7hPDkB0RPqqIIADAiLb3kciIA3j3YCxcTfD6WayQqBdaa71PYfOK1kLH/BQw/Qw4TIDhG8GlL25KzVEGxLVPtXbG0mGBoo+zsihbj5PzNxKawj0wMSIN27NuWjOF2QRuj1wT9z5L/XIbLXaail2MjBYal8RJeTLNBTiT5qTUPbQKyUcpFcn+SZwYkAe4pAg3hEcqfj2Kt95c2X244qYFInRtBMxQECEqv6f6uPDCZtC7kFcvjkc41Xd3kYfufANgK+KuMbRWfRXcqBWGcb4ALyJIMns6KSDOT8xrOV38gA7awgBdlFLj4Ob1gB8LpOx2yGVljC+JOXrDGsCsW12SBk6juFGf2CtnSLKbwr20d4dlS0bpLJ/POGBi6iVqkFn1pfneBbjP46jAIKJpn28bC042APoZRB3r7WQtgYKuFHGnwN7lv6DrSLgeAt3IvaQwxkAvF+ERiJv5Wn2L8gllS8GbXZz0XhvkdnqRxDY/pIyCuvZ8moKoN8NhLI72UWX+xDcx97CqBRbzIQdJa+aSvwWVd5PvH/kx7qmtw9b2TnIawM5Il0L7ZLDS05E84cXMdg830b6BcgY8wdXqzZkcuqp970U+gMPvBFnktQ1+CdCs91vtrkIPxO+iMR/EJ9Dol+pAGArXM0V5FRjudoCgZEbEOtyreGA4GvFwRo/b5hREHsl04c4apwPPEQ90Yy5zL6X55FJ2dzvscgD9lhM1LmMHuIFedjtvgnOfKI9MIi5j+40LJzeVRkcQMm8+AKYYkmDVZnyGJGDunlJAOTapEp40vpnl55ZB4llKwCaXazwMH1Ih/T9rKwtLbxXQX5fsi+fvfAAh3P2i2NhHo2iqWqT0PCMuvkgIyNYDC24WZAbvqXw0/KTzVLHhdIJpVxCmEsqL19Nq/qPpzztOFPystavbZN1a9eRvo4vCOvW3ZGziBAKGrzcJ26LgAyAO9wuxmyIi8vGk7HvGZCU7iR0OJs/xwYq0pnmK+qDhH+1RO+DO0xfT47KadsORgAL4FdAlfF0Dx13XGe8+r754LhxOqtGfCY+P7jz4boFNmchrI8O6o0kOjya4ibp4orssz1rJPJ5OVm1SpqFLKaEqSEmEOV5uVY6GsdloSNyBD2hgZ/4LOUZUR5Xjhfrm2oXuketlbO7ChL82VBEBir3OiPsaJPDNcx+GXLV7kDlPSWIZvYlBM/HsRfRDgfTw19R0QE6xTs2ysNxqedFrjq6OoZjiXedn3Qls1Lx2mL+5by07XkgnEmKtoD3dGQFCKglwpBkH/tvNxGY/TRJ2hejvfNnM5jVzabkqh9/ECrchI3JIH4hVi/3aTjf5o/xbRing8bh6ZxiKkowYrzloTVrbcsO6m+nTvuTvU63pLy5AmtpyNnTUmvqaP5hzOf8Xsx5B21A9STopsAzUFnOyeBTBO8j9ZZCV8fP7DzwcuiZ+MwWrahKTByWplkpeaoF1aGHTbtn9Oh9PygUGUSmTTN09MXU5hFm3/Wv8GW5QW2QpiOWMAFlebJyBquzE+2CEs8RBcymX+7Qiv6ybSATxgEKQJmwksQWj/XdPzWFbfsvkcvpYDLBofLDmT0MTx0PiGayltGBQgEP4ooF6cUD/DvNKqX2JAWj96zIJDq9CvSpGmuCFM5gnsqDo0fthSvgkbYDEA5ye8cswiUQLuCqP7YDsZztoENTM2IyEfbx66/wW4sdVkETRPpBHQ2Xrvh/j5DbhuQDJcnB5RDDwAEXt2jijw0J3ZiFQjpB/LX88bWV0uCYc2Bsl0G406VS12oZLZ3thdNjGS8sy3SYZx8pK4Wo2CX8m05f5AtqAkchRQTMIgtKY/Z0FrA5toBkJWKc3S6ukK25cKaZ+qNHgqXCgalk39ZFE1ZrRYQhQyl8tNyVIpKOJnQ/W8QfoIwlBKUW7LbRt++GCRkIpKKQNSOmbVhMMm2DdKSg+RR+qObPdmr/geOTIEaD7bc6PcLthMpjx15oe+pxwpOoBtqIVM6HhahG2aIkQfYqU7ofveiMP93F6zUguV6y2lQhCJaOKj3hp8NsldDGqem3sI1MVFd6BRCN1xW0I2w1zoe0DblZpV7YL7Jr0GfBhdp5GNoyT6HRqNF3kE61nKuEeX6uwBWRPfbl1XoIR31tUlj6KT1NSFZsW7GEPpGlWgg2ACOMtypkhT8DHbcGz3HAeXr7/GMaRh2UIRVWw3PjLpbf5hbCdvEaXPo6kyHP+w/ZaFef8p6a+37ToC3svmih2kih4lyfoQ22hLM3pvYkY12VFMtkHOBpTPFd4YEroyDmnp2WZw8TV0JYIaqC1z1K6Geb+aIJyq2koC7oGiZp+a19LbVTb30LiRcbWm1oam1B2HeAOXNVJhQHb/XqjbDv7WdjkALI5qO2Q8EoFlMFtC9eG4N1r1zqCMoBkkeeKeDXSaMrbpCSBYdKZsagpF1CJYSLI5eg0DQYGwU12Mx6OoSd+fbuGkoA5nVjA19o6J3g92g2XtYNuNN3ujr+4i2z7gIkJTqeYK9Egno0ZI3rBTTgxVfu7CK2fNiYvvWhQiXNrXQUxGkf3S53vqzNFRooF+i0037lMEDKLbt+1XppkkVz2xCky35TX1DMynl5bDIdj7mSdEakrftrvgCk+yE5rw/kpItv5V3Z6yk4Og9FV5wvAKHufji9CK2/W3HZsmTIi8i0NlXmJouZGzGNzvdqCYTj39+vv1/73UZP2jzM64UKhRgjU00cHdsKiSN1VOF3PVDmh9ujCeck21NY3TYkJH/9cNt6G5HV4+iTyc5q/mnsMmgf28YdjeHXivh5UpL4Zfki4yNBBeaBgc69bSwa/VEmOVLHy7ohLconkikBfDPpH9734GIp2h+wbxDkfsVXYrsFKwynemFpzE4hKBS9OcwQN4iMStpCvPhyHctWc0Q5Ugdp3T0ee8snMZrRLXjD2xM2aOy9QjFVD7jT6NUdIu0RYJTmdNgvrnzL4WPNfCT8w7CbHWfwQlVOpdxW00LnFQOjDXWSCje47BYPUOi1057I9sRnt6W14UD2RoHQj2bJhpAqsnDSG0lOO7p2EsZ63utMDMbJQLEPva5Qp8vUa0rYXVNHY60pImKaK+BDiNdS20QLd9Cl9Ux/HhNtrGIQshl1Q1ZfIdJHjKshgm7JpLK2kMj/M1m7ZvcVYStVjJ3x/tXO9/ngRizmtkq+cmpa+6mvMCwTnuMl+d5KAXIILm6jr5nyVBcdk9013izZyw+3aoUJv//4CR+Z7jfflTkJZNX0ol+NuXxX55WKq4z5JDCeQIC7jSW5fHKjjz/5WT8t0ckZONNFk+Q/OnP8pDQzAdtlesqE/dhgRccvR0+ao1Zg3TmJ49EUrob5WXaPsJGgtCoQYV31hWMM+G+pXM44IsuOVAI5rC2dfVi444LLZYoA+SzKvtkw3cJ8EzgyHwbu76Eys3ApI1dRZqNNYQ/6vBn/DyXJYBu+HpxGAvTdqThM2vSDdcuYY0CyzXjk3mMsqOIqV++7/f57Ch3oYqz/bMBsAc4AgmB/SmrUbkcSU7gkj7dfoJRFePb9xFSfUM7I3dGmtT6KHz8FDp67NpWxA==";

interface VFServerRow { name: string; data: string; description: string; image: string; }
let _vfProbeCache: VFServerRow[] | null = null;

function vfDeriveKey(header: Buffer): Buffer {
  const h1 = createHash("sha256").update(VF_K1).update(VF_K2).update(VF_K3).digest();
  return createHash("sha256").update(h1).update(header).digest();
}
function vfDecJson(b64: string): any {
  const raw    = Buffer.from(b64, "base64");
  const header = raw.subarray(0, 16);
  const iv     = raw.subarray(16, 28);
  const tag    = raw.subarray(raw.length - 16);
  const enc    = raw.subarray(28, raw.length - 16);
  const d = createDecipheriv("aes-256-gcm", vfDeriveKey(header), iv);
  d.setAuthTag(tag);
  const plain = Buffer.concat([d.update(enc), d.final()]);
  return JSON.parse(plain.subarray(8).toString("utf8"));
}
function vfGetProbe(): VFServerRow[] {
  if (_vfProbeCache) return _vfProbeCache;
  try {
    const json = vfDecJson(VF_PROBE_B64);
    const list: any[] = Array.isArray(json) ? json : (json.servers || []);
    _vfProbeCache = list.map((row: any, i: number) => ({
      name:        row.name        || row.server || `Server ${i + 1}`,
      data:        String(row.data ?? row.id ?? ""),
      description: row.description || "",
      image:       row.image       || "",
    })).filter((r: VFServerRow) => r.data);
  } catch { _vfProbeCache = []; }
  return _vfProbeCache!;
}
async function vfPostStream(data: string, page: string): Promise<string | null> {
  const path = `${VF_PROBE_PREFIX}/${VF_STREAM_PFX}/${data}`.replace(/\/+/g, "/").replace(/^\//, "");
  try {
    const res = await fetch(`${VF_ORIGIN}/${path}`, {
      method : "POST",
      headers: { "User-Agent": VF_UA_VF, "Origin": VF_ORIGIN, "Referer": `${VF_ORIGIN}${page}` },
      signal : AbortSignal.timeout(5_000),
    });
    const text = (await res.text()).trim();
    return (!res.ok || !text || text.startsWith("{")) ? null : text;
  } catch { return null; }
}
async function getVidFastAnimeSources(title: string, english: string | null, ep: number, anilistId?: number): Promise<UnifiedSource[]> {
  const tmdbId = await fetchAnimeTmdbId(english, title, anilistId);
  if (!tmdbId) return [];
  const page    = `/tv/${tmdbId}/1/${ep}`;
  const servers = vfGetProbe();
  if (!servers.length) return [];
  const results: UnifiedSource[] = [];
  const seenVF  = new Set<string>();
  await Promise.allSettled(
    servers.map(async (srv) => {
      const b64 = await vfPostStream(srv.data, page);
      if (!b64) return;
      let url: string;
      try { const j = vfDecJson(b64); url = j.url; if (!url) return; } catch { return; }
      if (seenVF.has(url)) return;
      seenVF.add(url);
      const proxied = `/api/anime/hls-proxy?url=${encodeURIComponent(url)}&ref=${encodeURIComponent(VF_ORIGIN + "/")}`;
      results.push({ name: `VidFast · ${srv.name}`, url: proxied, quality: "HD", qualityRank: 10, site: "vidfast", directUrl: proxied, directType: "hls" });
    }),
  );
  return results;
}

// ════════════════════════════════════════════════════════════════════
//  VidSrc.cc + SuperEmbed — TMDB-native embed providers already proven to
//  work for animation (see animation.ts "vidsrc_cc" / "superembed" blocks).
//  Anime titles usually also exist on TMDB as TV shows, so the exact same
//  extraction logic applies here — no new decryption needed, just reused.
//  Both require cfProxy (VPS-local curl_cffi service) since vidsrc.cc/
//  superembed.stream block plain datacenter-IP fetches.
// ════════════════════════════════════════════════════════════════════
async function getVidsrcCcAnimeSources(title: string, english: string | null, ep: number, anilistId?: number): Promise<UnifiedSource[]> {
  const tmdbId = await fetchAnimeTmdbId(english, title, anilistId);
  if (!tmdbId) return [];
  const sources: UnifiedSource[] = [];
  try {
    const embedUrl = `https://vidsrc.cc/v2/embed/tv/${tmdbId}/1/${ep}`;
    let html = "";
    try { html = await cfProxyGet(embedUrl); } catch { return []; }
    if (!html || html.length < 100) return [];

    const dataId = html.match(/data-id=["']([^"']+)["']/)?.[1]
                || html.match(/\/e\/([a-zA-Z0-9]{6,})/)?.[1];
    if (!dataId) return [];

    const srcUrl = `https://vidsrc.cc/v2/sources?id=${dataId}`;
    let srcData: { sources?: Array<{ url?: string; label?: string }> } = {};
    try {
      const srcHtml = await cfProxyGet(srcUrl);
      srcData = JSON.parse(srcHtml);
    } catch { return []; }

    for (const src of (srcData.sources || [])) {
      if (!src?.url) continue;
      const isHls = src.url.includes(".m3u8");
      const proxied = isHls
        ? `/api/anime/hls-proxy?url=${encodeURIComponent(src.url)}&ref=${encodeURIComponent("https://vidsrc.cc/")}`
        : `/api/anime/video-proxy?url=${encodeURIComponent(src.url)}&ref=${encodeURIComponent("https://vidsrc.cc/")}`;
      sources.push({
        name: `VidSrc · ${src.label || "HD"}`, url: src.url, quality: src.label || "HD", qualityRank: 12,
        site: "vidsrc_cc_anim",
        directUrl: proxied,
        directType: isHls ? "hls" : "mp4",
      });
    }
  } catch { /* silent */ }
  return sources;
}

async function getSuperEmbedAnimeSources(title: string, english: string | null, ep: number, anilistId?: number): Promise<UnifiedSource[]> {
  const tmdbId = await fetchAnimeTmdbId(english, title, anilistId);
  if (!tmdbId) return [];
  try {
    const embedUrl = `https://superembed.stream/embed/tv?tmdb=${tmdbId}&season=1&episode=${ep}`;
    let html = "";
    try {
      html = await cfProxyGet(embedUrl);
    } catch {
      const r = await fetch(embedUrl, {
        headers: { "User-Agent": BROWSER_UA, Referer: "https://superembed.stream/" },
        signal: AbortSignal.timeout(12_000),
      });
      if (!r.ok) return [];
      html = await r.text();
    }
    if (!html || html.length < 100) return [];

    const hlsMatch = html.match(/source\s*[:=]\s*["']([^"']+\.m3u8[^"']*)/i)
                  || html.match(/file\s*:\s*["']([^"']+\.m3u8[^"']*)/i)
                  || html.match(/playlist\s*[:=]\s*["']([^"']+\.m3u8[^"']*)/i)
                  || html.match(/["'](https?:\/\/[^"']+\.m3u8[^"']*)/);
    if (!hlsMatch?.[1]) return [];
    const hlsUrl = hlsMatch[1];
    const proxied = `/api/anime/hls-proxy?url=${encodeURIComponent(hlsUrl)}&ref=${encodeURIComponent("https://superembed.stream/")}`;
    return [{
      name: "SuperEmbed · HLS", url: hlsUrl, quality: "HD", qualityRank: 12,
      site: "superembed_anim",
      directUrl: proxied, directType: "hls",
    }];
  } catch { return []; }
}

// ════════════════════════════════════════════════════════════════════
//  DULO.TV — multi-provider aggregator (TMDB-native HLS, anime TV)
//  API key: WDNUNBUB3HR983Y9ISBADK4O82
//  Confirmed working providers: vidrock, purstream (tested 2026-07-03)
//  Session cookie expires every 8h → cached in module scope
// ════════════════════════════════════════════════════════════════════
const DULO_BASE    = "https://dulo.tv";
const DULO_API_KEY = process.env.DULO_API_KEY || "";
const DULO_HDRS    = {
  "X-API-Key":     DULO_API_KEY,
  "Authorization": `Bearer ${DULO_API_KEY}`,
  "User-Agent":    BROWSER_UA,
  "Origin":        DULO_BASE,
  "Referer":       `${DULO_BASE}/`,
};

let _duloCookie     = "";
let _duloCookieAt   = 0;
const DULO_SESS_TTL = 7 * 3_600_000; // 7h (server TTL is 8h)

async function getDuloSession(): Promise<string> {
  if (_duloCookie && Date.now() - _duloCookieAt < DULO_SESS_TTL) return _duloCookie;
  try {
    // Dulo.tv محمية بـ Cloudflare — نجلب الـ session عبر Hopx (IP سكني) للحصول على cf_clearance
    const sessionUrl = `${DULO_BASE}/api/session`;
    const hopxR = await hopxProxyGet(sessionUrl, `${DULO_BASE}/`, 15_000);
    // hopxProxyGet يُرجع body فقط — نحتاج headers؛ نجرب plain fetch أيضاً
    const r = await fetch(sessionUrl, {
      headers: DULO_HDRS,
      signal:  AbortSignal.timeout(8_000),
    });
    const raw = r.headers.get("set-cookie") || "";
    const cookie = raw.split(";")[0].trim();
    if (cookie) { _duloCookie = cookie; _duloCookieAt = Date.now(); }
  } catch { /* use existing */ }
  return _duloCookie;
}

// Anime TV providers confirmed working from VPS (2026-07-03)
const DULO_ANIME_PROVIDERS = ["vidrock", "purstream"];

async function getDuloAnimeSources(title: string, english: string | null, ep: number, anilistId?: number): Promise<UnifiedSource[]> {
  const tmdbId = await fetchAnimeTmdbId(english, title, anilistId);
  if (!tmdbId) return [];

  const cookie  = await getDuloSession();
  const sources: UnifiedSource[] = [];

  const DULO_PROBE_PORT = parseInt(String(process.env.PORT || 5000), 10);
  await Promise.allSettled(DULO_ANIME_PROVIDERS.map(async (prov) => {
    try {
      const url = `${DULO_BASE}/api/sources/call?type=tv&provider=${prov}&tmdb=${tmdbId}&season=1&episode=${ep}`;
      // Cloudflare يحجب VPS على هذا endpoint — نمرّ عبر Hopx (IP سكني)
      const hopxResp = await hopxProxyGet(url, `${DULO_BASE}/`, 18_000);
      const r = hopxResp ?? await fetch(url, {
        headers: { ...DULO_HDRS, ...(cookie ? { Cookie: cookie } : {}) },
        signal:  AbortSignal.timeout(14_000),
      });
      if (!r.ok) return;
      const data = await r.json() as { sources?: Array<{ url: string; type?: string; title?: string }> };
      for (const src of (data.sources ?? [])) {
        if (!src.url) continue;
        const isHls = (src.type || "").toLowerCase() === "hls" || src.url.includes(".m3u8");
        if (!isHls) continue; // skip non-HLS (mp4 usually needs special auth headers)
        const proxied = `/api/anime/hls-proxy?url=${encodeURIComponent(src.url)}&ref=${encodeURIComponent(DULO_BASE + "/")}`;
        const label = `Dulo · ${prov}${src.title ? " · " + src.title : ""}`;
        // كل المصادر تمر عبر hls-proxy → CF Worker يُضيف Referer
        sources.push({
          name: label, url: proxied, quality: "HD", qualityRank: 11,
          site: "dulo_anim", directUrl: proxied, directType: "hls",
        });
      }
    } catch { /* silent per provider */ }
  }));

  return sources;
}

// ════════════════════════════════════════════════════════════════════
//  CineSrc (cinesrc.st, TMDB-native, 15 providers, multi-quality HLS)
//  يعمل كـ microservice على VPS (CINESRC_BASE=http://localhost:13004)
// ════════════════════════════════════════════════════════════════════
async function getCineSrcAnimeSources(title: string, english: string | null, ep: number, anilistId?: number): Promise<UnifiedSource[]> {
  const CINESRC_BASE = process.env.CINESRC_BASE;
  if (!CINESRC_BASE) return [];
  const tmdbId = await fetchAnimeTmdbId(english, title, anilistId);
  if (!tmdbId) return [];
  const CS_ORIGIN = "https://cinesrc.st";

  try {
    const catRes = await fetch(
      `${CINESRC_BASE}/api/catalog?id=${tmdbId}&type=tv&season=1&episode=${ep}`,
      { signal: AbortSignal.timeout(10_000) },
    );
    if (!catRes.ok) return [];
    const catalog: any = await catRes.json();
    const providers: Array<{ id: string; name: string }> = Array.isArray(catalog.providers) ? catalog.providers : [];
    if (!providers.length) return [];

    const sources: UnifiedSource[] = [];
    const seenCS = new Set<string>();
    await Promise.allSettled(
      providers.slice(0, 8).map(async (p) => {
        try {
          const r = await fetch(
            `${CINESRC_BASE}/api/stream/provider?id=${tmdbId}&type=tv&season=1&episode=${ep}&provider=${p.id}`,
            { signal: AbortSignal.timeout(30_000) },
          );
          if (!r.ok) return;
          const data: any = await r.json();
          if (!data.ok || !data.url || seenCS.has(data.url)) return;
          seenCS.add(data.url);
          const proxied = `/api/anime/hls-proxy?url=${encodeURIComponent(data.url)}&ref=${encodeURIComponent(CS_ORIGIN + "/")}`;
          sources.push({
            name: `CineSrc · ${p.name}`,
            url: proxied,
            quality: "HD",
            qualityRank: 12,
            site: "cinesrc_anim",
            directUrl: proxied,
            directType: "hls",
          });
        } catch { /* silent */ }
      }),
    );
    return sources;
  } catch { return []; }
}

// ════════════════════════════════════════════════════════════════════
//  MovieBox (h5-api.aoneroom.com) — Direct MP4, صوت خام, بدون ترجمة مدمجة
//  المصدر: https://github.com/Simatwa/moviebox-api
//  Auth: JWT عبر search-suggest (صالح 90 يوم) + cookies
//  Search → POST /wefeed-h5api-bff/subject/search
//  Download → GET /wefeed-h5api-bff/subject/download
// ════════════════════════════════════════════════════════════════════

const MBX_API    = "https://h5-api.aoneroom.com";
const MBX_REF    = "https://videodownloader.site/";
const MBX_UA     = "Mozilla/5.0 (X11; Linux x86_64; rv:137.0) Gecko/20100101 Firefox/137.0";
const MBX_SUGGEST  = `${MBX_API}/wefeed-h5api-bff/subject/search-suggest`;
const MBX_SEARCH   = `${MBX_API}/wefeed-h5api-bff/subject/search`;
const MBX_DOWNLOAD = `${MBX_API}/wefeed-h5api-bff/subject/download`;
const MBX_TOKEN_TTL = 7 * 24 * 3_600_000; // تجديد كل 7 أيام (صالح 90 يوماً)

// أنماط المدبلج — نستبعد النتائج التي تحتوي عليها (مع أو بدون أقواس)
const MBX_DUBBED_RE = /(?:\[\s*|\b)(?:hindi|arabic|tamil|telugu|spanish|french|portuguese|korean|turkish|urdu|norwegian|italian|german|dual[\s-]?audio|dubbed|dub)(?:\s*\]|\b)/i;

interface MbxAuth { token: string; cookies: string; fetchedAt: number; }
let _mbxAuth: MbxAuth | null = null;
let _mbxAuthPending: Promise<{ token: string; cookies: string } | null> | null = null;

async function getMbxAuth(): Promise<{ token: string; cookies: string } | null> {
  const now = Date.now();
  if (_mbxAuth && now - _mbxAuth.fetchedAt < MBX_TOKEN_TTL) {
    return { token: _mbxAuth.token, cookies: _mbxAuth.cookies };
  }
  // حارس: تجنّب إرسال طلبات auth متعددة في آنٍ واحد (race condition)
  if (_mbxAuthPending) return _mbxAuthPending;
  _mbxAuthPending = (async () => {
    try {
      const r = await fetch(MBX_SUGGEST, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "User-Agent": MBX_UA,
          "Referer": MBX_REF,
        },
        body: JSON.stringify({ keyword: "avatar", perPage: 0 }),
        signal: AbortSignal.timeout(12_000),
      });
      if (!r.ok) return null;
      const xUser = r.headers.get("x-user");
      if (!xUser) return null;
      const userInfo = JSON.parse(xUser);
      const setCookies = r.headers.getSetCookie?.() ?? [];
      const cookies = setCookies.map((c: string) => c.split(";")[0]).filter(Boolean).join("; ");
      _mbxAuth = { token: userInfo.token, cookies, fetchedAt: Date.now() };
      return { token: userInfo.token, cookies };
    } catch { return null; }
    finally { _mbxAuthPending = null; }
  })();
  return _mbxAuthPending;
}

async function getMovieBoxAnimeSources(
  title: string,
  english: string | null,
  ep: number,
  isMovie: boolean,
): Promise<UnifiedSource[]> {
  const auth = await getMbxAuth();
  if (!auth) return [];

  const { token, cookies } = auth;
  const hdrs: Record<string, string> = {
    "Accept": "application/json",
    "User-Agent": MBX_UA,
    "Referer": MBX_REF,
    "Authorization": `Bearer ${token}`,
    "Cookie": cookies,
  };

  // استخرج رقم الموسم من العنوان (Season 2 / الموسم الثاني ...)
  const seasonNum = extractSeasonNum(english || "") ?? extractSeasonNum(title) ?? 1;
  const query = english || title;

  try {
    // ── 1. بحث ──
    const sr = await fetch(MBX_SEARCH, {
      method: "POST",
      headers: { ...hdrs, "Content-Type": "application/json" },
      body: JSON.stringify({ keyword: query, page: 1, perPage: 12, subjectType: 0 }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!sr.ok) return [];
    const sData: any = await sr.json();
    const items: any[] = sData?.data?.items || [];
    if (!items.length) return [];

    // بناء قائمة مرشحين مرتّبة: الأصلي (non-dubbed + نوع صحيح) أولاً، ثم fallback
    const qLow = query.toLowerCase();
    const expectedType = isMovie ? 1 : 2;

    function rankMbx(list: any[]): any[] {
      return [...list].sort((a: any, b: any) => {
        const aHit = (a.title || "").toLowerCase().includes(qLow) ? 1 : 0;
        const bHit = (b.title || "").toLowerCase().includes(qLow) ? 1 : 0;
        return bHit - aHit;
      });
    }
    const isDub = (it: any) => MBX_DUBBED_RE.test(it.title || "");
    const isTyped = (it: any) => it.subjectType === expectedType;

    const mp1 = rankMbx(items.filter((it: any) => !isDub(it) && isTyped(it)));
    const mp2 = rankMbx(items.filter((it: any) => !isDub(it) && !mp1.includes(it)));
    const mp3 = rankMbx(items.filter((it: any) => isDub(it)));
    const orderedCandidates = [...mp1, ...mp2, ...mp3];

    // ── 2. روابط التحميل — جرّب كل candidate حتى تجد streams فعلية ──
    const se = isMovie ? 0 : seasonNum;
    const epParam = isMovie ? 0 : ep;

    let downloads: any[] = [];
    for (const candidate of orderedCandidates.slice(0, 4)) {
      if (!candidate?.subjectId || !candidate?.detailPath) continue;
      try {
        const dr = await fetch(
          `${MBX_DOWNLOAD}?subjectId=${encodeURIComponent(candidate.subjectId)}&se=${se}&ep=${epParam}&detailPath=${encodeURIComponent(candidate.detailPath)}`,
          { headers: hdrs, signal: AbortSignal.timeout(10_000) },
        );
        if (!dr.ok) continue;
        const dData: any = await dr.json();
        const dls: any[] = (dData?.data?.downloads || []).filter((d: any) => d.url && Number(d.resolution) > 0);
        if (dls.length) { downloads = dls; break; }
      } catch { continue; }
    }
    if (!downloads.length) return [];

    // رتّب تنازلياً حسب الدقة
    downloads.sort((a: any, b: any) => (b.resolution || 0) - (a.resolution || 0));

    const sources: UnifiedSource[] = [];
    for (const dl of downloads.slice(0, 3)) {
      const res = Number(dl.resolution) || 0;
      if (!dl.url || res <= 0) continue;
      const qualityRank = res >= 1080 ? 14 : res >= 720 ? 13 : 11;
      const qualityLabel = res >= 1080 ? "FHD" : res >= 720 ? "HD" : "SD";
      sources.push({
        name: `MovieBox · ${res}p`,
        url: `/api/anime/video-proxy?url=${encodeURIComponent(String(dl.url))}&ref=${encodeURIComponent(MBX_REF)}`,
        quality: qualityLabel,
        qualityRank,
        site: "moviebox",
        directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(String(dl.url))}&ref=${encodeURIComponent(MBX_REF)}`,
        directType: "mp4",
        // CF Worker يُضيف Referer تلقائياً — لا حاجة لحقل headers
        // ملاحظة: لا subtitleUrl — صوت خام بدون ترجمة مدمجة
      });
    }
    return sources;
  } catch { return []; }
}


//  FASELHD-DB — GitHub JSON catalog + Orkestr relay for pages
//  Repo: github.com/Ahmd3301/faselhd-db (auto-updated, 1864+ anime)
//  Base: www.fasel-hd.cam — CF-protected (403 from Replit direct)
//  Access: Orkestr EU relay (200 OK, HTML 107KB+)
//  Catalog: GitHub raw JSON (no auth, no CF, instant)
//  Video: download links from episode page → parseVideoUrl via Orkestr
// ════════════════════════════════════════════════════════════════════

const FASELHD_DB_RAW  = "https://raw.githubusercontent.com/Ahmd3301/faselhd-db/main/output";
const FASELHD_DB_BASE = "https://www.fasel-hd.cam";

// In-memory cache for GitHub JSON sections (30-min TTL)
const _faselhdDbCache = new Map<string, { ts: number; items: any[] }>();
const FASELHD_DB_TTL  = 30 * 60_000;
const _faselhdDbPending = new Map<string, Promise<any[]>>();

async function faselhdDbFetchSection(section: string): Promise<any[]> {
  const now    = Date.now();
  const cached = _faselhdDbCache.get(section);
  if (cached && now - cached.ts < FASELHD_DB_TTL) return cached.items;

  // Deduplicate concurrent fetches for the same section
  const pending = _faselhdDbPending.get(section);
  if (pending) return pending;

  const promise: Promise<any[]> = (async () => {
    try {
      const r = await fetch(`${FASELHD_DB_RAW}/${section}.json`, {
        headers: { "User-Agent": "NovaBot/1.0", Accept: "application/json" },
        signal:  AbortSignal.timeout(25_000),
      });
      if (!r.ok) return cached?.items ?? [];
      const data = await r.json() as { items: any[] };
      const items = data.items ?? [];
      _faselhdDbCache.set(section, { ts: Date.now(), items });
      console.log(`[FaselhdDB] cached ${items.length} items for section "${section}"`);
      return items;
    } catch (e: any) {
      console.warn(`[FaselhdDB] fetch ${section} failed:`, e?.message);
      return cached?.items ?? [];
    } finally {
      _faselhdDbPending.delete(section);
    }
  })();
  _faselhdDbPending.set(section, promise);
  return promise;
}

/**
 * Strip common Arabic prefixes and season suffixes from FaselHD item names
 * so they can be compared to AniList romaji/english titles.
 * "انمي Naruto: Shippuuden الموسم الثالث" → "Naruto: Shippuuden"
 */
function faselhdStripName(name: string): string {
  return name
    .replace(/^(?:انمي|أنمي|اونا|فيلم|أنمى)\s+/u, "")
    .replace(/\s+(?:الموسم|الجزء)\s+\S+.*$/u, "")
    .trim();
}

async function getFaselhdDbSources(
  title: string, english: string | null, ep: number, isMovie?: boolean,
): Promise<UnifiedSource[]> {
  const out: UnifiedSource[] = [];
  try {
    if (availabilityOnly && catalogHint?.servers?.length) {
      const availabilityRows: UnifiedSource[] = catalogHint.servers.map(s => ({
        name: `AnimeSlayer · ${s.server_name || s.server_key || "سيرفر"}`,
        url: s.page_url,
        quality: s.quality || "720p",
        qualityRank: catalogQualityRank(s.quality),
        site: "anslayer",
        verified: true,
      }));
      _anslayerCacheMap.set(ck, { sources: availabilityRows, ts: Date.now() });
      return availabilityRows;
    }
    if (!availabilityOnly && catalogHint?.servers?.length) {
      const catalogSources = await getCatalogPageSources(
        "anslayer",
        catalogHint,
        9000,
        { requestedQuality, firstPlayable: Boolean(requestedQuality) },
      );
      if (catalogSources.length) {
        _anslayerCacheMap.set(ck, { sources: catalogSources, ts: Date.now() });
        return catalogSources;
      }
    }
    // 1. Determine which GitHub JSON sections to search
    const sections = isMovie ? ["anime-movies"] : ["anime"];

    // 2. Fetch (cached) GitHub JSON
    const allItems: any[] = [];
    for (const sec of sections) {
      const items = await faselhdDbFetchSection(sec);
      allItems.push(...items);
    }
    if (!allItems.length) return out;

    // 3. Title-match: romaji / english vs item name (after stripping Arabic prefix)
    const q1 = normalize(english || title || "");
    const q2 = normalize(title || "");
    const scored = allItems.map(item => {
      const clean  = faselhdStripName(item.name || "");
      const slug   = (item.slug || "").replace(/-/g, " ");
      const sc = Math.max(
        similarity(q1, normalize(clean)),
        similarity(q2, normalize(clean)),
        asciiSimilarity(slug, q1),
        asciiSimilarity(slug, q2),
      );
      return { ...item, _sc: sc };
    })
    .filter(x => x._sc > 0.42)
    .sort((a, b) => b._sc - a._sc);

    if (!scored.length) return out;
    const best = scored[0];
    console.log(`[FaselhdDB] best match: "${best.name}" (score ${best._sc.toFixed(2)}) → ${best.link}`);

    // 4. Fetch series/movie page — cfProxy → direct fetch → hopx (fasel-hd.cam محجوب من VPS أحياناً)
    let pageHtml = await cfProxyGet(best.link, `${FASELHD_DB_BASE}/`, 22_000);
    if (!pageHtml || pageHtml.length < 1000 || isCloudflareBlock(pageHtml)) {
      try {
        const dr = await fetch(best.link, {
          headers: { "User-Agent": BROWSER_UA, "Referer": FASELHD_DB_BASE + "/" },
          signal: AbortSignal.timeout(15_000),
        });
        if (dr.ok) { const t = await dr.text(); if (!isCloudflareBlock(t)) pageHtml = t; }
      } catch { /* silent */ }
    }
    if (!pageHtml || pageHtml.length < 1000 || isCloudflareBlock(pageHtml)) {
      pageHtml = await hopxProxyGet(best.link, `${FASELHD_DB_BASE}/`, 20_000).catch(() => null);
    }
    if (!pageHtml || pageHtml.length < 1000) return out;
    if (isCloudflareBlock(pageHtml)) return out;

    let epHtml: string | null;
    // يُستخدم كـ url1 في chain-fetch لتأسيس session cookies قبل جلب player URL
    let epPageUrl: string = best.link;

    if (isMovie) {
      // Movie: the series page IS the content page
      epHtml = pageHtml;
    } else {
      // 5a. Parse epAll div for episode links
      //     Pattern: href="https://www.fasel-hd.cam/anime-episodes/slug-الحلقة-ID">الحلقة N</a>
      const epLinks: Array<{ url: string; num: number }> = [];
      const epRe = /href="(https:\/\/www\.fasel-hd\.cam\/anime-episodes\/[^"]+)"[^>]*>\s*الحلقة\s*(\d+)/g;
      let m: RegExpExecArray | null;
      while ((m = epRe.exec(pageHtml)) !== null) {
        epLinks.push({ url: m[1], num: parseInt(m[2]) });
      }

      if (!epLinks.length) {
        console.warn(`[FaselhdDB] no episode links found on ${best.link}`);
        return out;
      }

      const target = epLinks.find(e => e.num === ep);
      if (!target) {
        console.warn(`[FaselhdDB] ep ${ep} not found (found: ${epLinks.map(e=>e.num).join(",")})`);
        return out;
      }

      // 5b. Fetch episode page — cfProxy أولاً، ثم direct fetch
      epPageUrl = target.url; // نحفظه لاستخدامه في chain-fetch لاحقاً
      epHtml = await cfProxyGet(target.url, best.link, 22_000);
      if (!epHtml || epHtml.length < 1000 || isCloudflareBlock(epHtml)) {
        try {
          const er = await fetch(target.url, {
            headers: { "User-Agent": BROWSER_UA, "Referer": best.link },
            signal: AbortSignal.timeout(15_000),
          });
          if (er.ok) { const t = await er.text(); if (!isCloudflareBlock(t)) epHtml = t; }
        } catch { /* silent */ }
      }
      if (!epHtml || epHtml.length < 1000 || isCloudflareBlock(epHtml)) {
        epHtml = await hopxProxyGet(target.url, best.link, 20_000).catch(() => null);
      }
      if (!epHtml || epHtml.length < 1000) return out;
    }

    // 6. Extract all download link hrefs from the episode page
    const dlLinks: string[] = [];
    const dlRe = /class="downloadLinks[^"]*"[\s\S]*?<a\s+href="([^"]{10,})"[^>]*>/g;
    let dlM: RegExpExecArray | null;
    while ((dlM = dlRe.exec(epHtml!)) !== null) {
      dlLinks.push(dlM[1]);
    }

    // 7. Also try video_player token URLs via Orkestr
    const playerTokens: string[] = [];
    const tokenRe = /video_player\?player_token=([^"'&\s]{20,})/g;
    let tkM: RegExpExecArray | null;
    while ((tkM = tokenRe.exec(epHtml!)) !== null) {
      playerTokens.push(`${FASELHD_DB_BASE}/video_player?player_token=${tkM[1]}`);
    }

    // 8. Try download links: fetch via CF proxy → parse for direct video
    const dlAttempts = dlLinks.slice(0, 4).map(async (dlUrl): Promise<UnifiedSource | null> => {
      try {
        const dlHtml = await cfProxyGet(dlUrl, best.link, 12_000);
        if (!dlHtml || dlHtml.length < 100) return null;
        const video = parseVideoUrl(dlHtml);
        if (!video || !video.url.startsWith("http")) return null;
        const faRef = encodeURIComponent(dlUrl);
        const directUrl = video.type === "hls"
          ? `/api/anime/hls-proxy?url=${encodeURIComponent(video.url)}&ref=${faRef}`
          : `/api/anime/video-proxy?url=${encodeURIComponent(video.url)}&ref=${faRef}`;
        return {
          name: `FaselHD · ${isMovie ? "فيلم" : `ح${ep}`} · HD`,
          url:  video.url,
          quality: "HD",
          qualityRank: 10,
          site: "faselhd_db",
          directUrl,
          directType: video.type,
        };
      } catch { return null; }
    });

    // 9. Try video_player token pages:
    //    الأولوية: hopxBrowserExtract (Playwright — ينفّذ JS ويعترض طلبات .m3u8)
    //    fallback:  cfProxyChainFetch + parseVideoUrl (إذا browser غير متاح)
    const playerAttempts = playerTokens.slice(0, 2).map(async (pUrl): Promise<UnifiedSource | null> => {
      try {
        // ① محاولة المتصفح الكامل (Playwright داخل Hopx sandbox)
        const browserVideo = await hopxBrowserExtract(pUrl, FASELHD_DB_BASE + "/", 22_000);
        if (browserVideo?.url.startsWith("http")) {
          const faRef = encodeURIComponent(pUrl);
          const directUrl = browserVideo.type === "hls"
            ? `/api/anime/hls-proxy?url=${encodeURIComponent(browserVideo.url)}&ref=${faRef}`
            : `/api/anime/video-proxy?url=${encodeURIComponent(browserVideo.url)}&ref=${faRef}`;
          console.log(`[FaselhdDB] browser-extract → ${browserVideo.url.slice(0, 80)}`);
          return {
            name: `FaselHD · ${isMovie ? "فيلم" : `ح${ep}`} · JW`,
            url:  browserVideo.url,
            quality: "HD",
            qualityRank: 9,
            site: "faselhd_db",
            directUrl,
            directType: browserVideo.type,
          };
        }

        // ② fallback: chain-fetch + parseVideoUrl (static HTML)
        let pHtml = await cfProxyChainFetch(epPageUrl, pUrl, best.link, 18_000);
        if (!pHtml || pHtml.length < 100 || (pHtml.includes("Token Expired") && pHtml.length < 50)) {
          pHtml = await cfProxyGet(pUrl, best.link, 15_000);
        }
        if (!pHtml || pHtml.length < 100) return null;
        if (pHtml.trim() === "Token Expired!" || pHtml.length < 20) return null;
        const video = parseVideoUrl(pHtml);
        if (!video || !video.url.startsWith("http")) return null;
        const faRef = encodeURIComponent(pUrl);
        const directUrl = video.type === "hls"
          ? `/api/anime/hls-proxy?url=${encodeURIComponent(video.url)}&ref=${faRef}`
          : `/api/anime/video-proxy?url=${encodeURIComponent(video.url)}&ref=${faRef}`;
        return {
          name: `FaselHD · ${isMovie ? "فيلم" : `ح${ep}`} · JW`,
          url:  video.url,
          quality: "HD",
          qualityRank: 9,
          site: "faselhd_db",
          directUrl,
          directType: video.type,
        };
      } catch { return null; }
    });

    const settled = await Promise.allSettled([...dlAttempts, ...playerAttempts]);
    for (const r of settled) {
      if (r.status === "fulfilled" && r.value) out.push(r.value);
    }

    // Fallback: إذا لم ينجح أي extraction، أضف player token URL + download link مباشرة
    if (out.length === 0) {
      // Player token iframes — embed في المتصفح
      for (const pUrl of playerTokens.slice(0, 2)) {
        out.push({
          name: `FaselHD · ${isMovie ? "فيلم" : `ح${ep}`} · Player`,
          url: pUrl,
          quality: "HD",
          qualityRank: 8,
          site: "faselhd_db",
          isEmbed: true, // صفحة iframe (video_player?player_token=) — ليست ملف فيديو مباشر
        });
      }
      // Download links — T7meel
      for (const dlUrl of dlLinks.slice(0, 1)) {
        out.push({
          name: `FaselHD · ${isMovie ? "فيلم" : `ح${ep}`} · تحميل`,
          url: dlUrl,
          quality: "HD",
          qualityRank: 6,
          site: "faselhd_db",
          isEmbed: true, // صفحة تحميل وسيطة — ليست ملف فيديو مباشر
        });
      }
    }

  } catch (e: any) {
    console.warn("[FaselhdDB]", e?.message);
  }
  return out;
}

// Pre-warm the anime section cache on startup (non-blocking)
setImmediate(() => {
  faselhdDbFetchSection("anime").catch(() => {});
});

// ════════════════════════════════════════════════════════════════════
//  ANIZONE (anizone.to) — صوت ياباني + ترجمة عربية/إنجليزية ناعمة
//  API REST مباشر — لا scraping HTML ثقيل
//  Search → GET /search?keyword=   Episodes → GET /api/anime/{id}/episodes
//  Stream  → GET /api/episode/{epId}/sources
// ════════════════════════════════════════════════════════════════════
const ANIZONE_BASE = "https://anizone.to";
const anizoneSlugCache = new Map<string, { id: string | null; ts: number }>();
const ANIZONE_SLUG_TTL = 12 * 3_600_000;

async function searchAniZone(
  query: string,
): Promise<Array<{ id: string; title: string }>> {
  const r = await fetch(
    `${ANIZONE_BASE}/search?keyword=${encodeURIComponent(query)}`,
    {
      headers: { "User-Agent": BROWSER_UA, Referer: ANIZONE_BASE + "/" },
      signal: AbortSignal.timeout(12000),
    },
  );
  if (!r.ok) return [];
  const html = await r.text();
  const results: Array<{ id: string; title: string }> = [];
  const seen = new Set<string>();
  // Match anime cards: href="/anime/<slug>"
  for (const m of html.matchAll(
    /href=["']\/anime\/([^"'/?#]+)["'][^>]*>[\s\S]{0,300}?<[^>]+class=["'][^"']*(?:title|name)[^"']*["'][^>]*>([\s\S]*?)<\//gi,
  )) {
    const id = m[1].trim();
    const title = m[2].replace(/<[^>]+>/g, "").trim();
    if (id && title && !seen.has(id)) {
      seen.add(id);
      results.push({ id, title });
    }
  }
  // Fallback: any href="/anime/<slug>" + nearby text
  if (!results.length) {
    for (const m of html.matchAll(/href=["']\/anime\/([^"'/?#]+)["']/gi)) {
      const id = m[1].trim();
      if (!seen.has(id)) { seen.add(id); results.push({ id, title: id.replace(/-/g, " ") }); }
    }
  }
  return results;
}

async function getAniZoneSources(
  title: string,
  english: string | null,
  ep: number,
): Promise<UnifiedSource[]> {
  return []; // anizone.to: /search endpoint → 404, /livewire/update → 404 (2026-07)
  try {
    const ck = `anizone:${(english || title).toLowerCase()}`;
    const cached = anizoneSlugCache.get(ck);
    let animeId: string | null = null;
    if (cached && Date.now() - cached.ts < ANIZONE_SLUG_TTL) {
      animeId = cached.id;
    } else {
      const queries = [...new Set([english, title].filter(Boolean) as string[])];
      for (const q of queries) {
        const results = await searchAniZone(q);
        if (!results.length) continue;
        let bestId: string | null = null;
        let bestSc = 0;
        for (const r of results) {
          const sc = Math.max(
            similarity(r.title.toLowerCase(), title.toLowerCase()),
            english ? similarity(r.title.toLowerCase(), english.toLowerCase()) : 0,
            asciiSimilarity(r.id, title),
            english ? asciiSimilarity(r.id, english) : 0,
          );
          if (sc > bestSc) { bestSc = sc; bestId = r.id; }
        }
        if (bestId && bestSc >= 0.3) { animeId = bestId; break; }
      }
      anizoneSlugCache.set(ck, { id: animeId, ts: Date.now() });
    }
    if (!animeId) return [];

    // جلب قائمة الحلقات
    const epR = await fetch(`${ANIZONE_BASE}/api/anime/${animeId}/episodes`, {
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: `${ANIZONE_BASE}/anime/${animeId}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!epR.ok) return [];
    const epData = (await epR.json()) as {
      episodes?: Array<{ number?: number; id?: string; slug?: string }>;
      data?: Array<{ number?: number; id?: string; slug?: string }>;
    };
    const epList = epData.episodes ?? epData.data ?? [];
    const epEntry = epList.find(
      e => Number(e.number) === ep || Number(e.slug) === ep,
    );
    if (!epEntry?.id) return [];

    // جلب مصادر الحلقة
    const srcR = await fetch(
      `${ANIZONE_BASE}/api/episode/${epEntry.id}/sources`,
      {
        headers: {
          "User-Agent": BROWSER_UA,
          Referer: `${ANIZONE_BASE}/anime/${animeId}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!srcR.ok) return [];
    const srcData = (await srcR.json()) as {
      sources?: Array<{ file: string; label?: string; type?: string }>;
      subtitles?: Array<{ file: string; label?: string; kind?: string }>;
    };
    if (!srcData.sources?.length) return [];

    // ترجمة: أولوية للعربية، ثم الإنجليزية مع translate-vtt
    const arSub = srcData.subtitles?.find(
      s => (s.label || "").toLowerCase().includes("arab") ||
           (s.label || "").toLowerCase() === "ar",
    );
    const enSub = srcData.subtitles?.find(
      s => (s.label || "").toLowerCase().includes("engl") ||
           (s.label || "").toLowerCase() === "en",
    );
    const rawSubFile = arSub?.file ?? enSub?.file;
    const subtitleUrl = rawSubFile
      ? arSub
        ? rawSubFile
        : `/api/anime/translate-vtt?url=${encodeURIComponent(rawSubFile)}&from=en&to=ar`
      : undefined;

    const sources: UnifiedSource[] = [];
    for (const src of srcData.sources) {
      if (!src.file?.startsWith("http")) continue;
      const isHls = src.type === "hls" || src.file.includes(".m3u8");
      const proxied = isHls
        ? `/api/anime/hls-proxy?url=${encodeURIComponent(src.file)}&ref=${encodeURIComponent(ANIZONE_BASE + "/")}`
        : `/api/anime/video-proxy?url=${encodeURIComponent(src.file)}&ref=${encodeURIComponent(ANIZONE_BASE + "/")}`;
      sources.push({
        name: `AniZone · ${src.label || "HD"} · ياباني مترجم`,
        url: src.file,
        quality: src.label || "1080p",
        qualityRank: 9,
        site: "anizone",
        directUrl: proxied,
        directType: isHls ? "hls" : "mp4",
        subtitleUrl,
        corsOk: false,
      } as UnifiedSource);
    }
    console.log(`[AniZone] "${english || title}" ep${ep} → ${sources.length} sources`);
    return sources;
  } catch (e: any) {
    console.warn("[AniZone]", e?.message);
    return [];
  }
}

// ════════════════════════════════════════════════════════════════════
//  2DHIVE (2dhive.com) — صوت ياباني خام، بدون ترجمة مدمجة
//  WordPress AJAX: action=z_ajax_search | action=get_player_links
//  Embeds → FileMoon / StreamWish → parseFilemoon / parseStreamwish
// ════════════════════════════════════════════════════════════════════
const DHIVE_BASE = "https://2dhive.com";
const dhiveSlugCache = new Map<string, { slug: string | null; ts: number }>();
const DHIVE_SLUG_TTL = 12 * 3_600_000;

async function search2Dhive(
  term: string,
): Promise<Array<{ slug: string; title: string }>> {
  const body = new URLSearchParams({ action: "z_ajax_search", term });
  const r = await fetch(`${DHIVE_BASE}/wp-admin/admin-ajax.php`, {
    method: "POST",
    headers: {
      "User-Agent": BROWSER_UA,
      Referer: DHIVE_BASE + "/",
      "X-Requested-With": "XMLHttpRequest",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) return [];
  let data: any;
  try { data = await r.json(); } catch { return []; }
  if (!Array.isArray(data)) return [];
  return data
    .filter((d: any) => d.slug || d.url || d.link)
    .map((d: any) => ({
      slug:
        d.slug ||
        String(d.url || d.link || "")
          .split("/")
          .filter(Boolean)
          .pop() ||
        "",
      title: String(d.title || d.name || d.slug || ""),
    }))
    .filter(d => d.slug);
}

async function get2DhiveSources(
  title: string,
  english: string | null,
  ep: number,
): Promise<UnifiedSource[]> {
  return []; // 2dhive: wp-admin/admin-ajax.php → 404 (site restructured 2026-07)
  try {
    const ck = `2dhive:${(english || title).toLowerCase()}`;
    const cached = dhiveSlugCache.get(ck);
    let slug: string | null = null;
    if (cached && Date.now() - cached.ts < DHIVE_SLUG_TTL) {
      slug = cached.slug;
    } else {
      const queries = [...new Set([english, title].filter(Boolean) as string[])];
      for (const q of queries) {
        const results = await search2Dhive(q);
        if (!results.length) continue;
        let best: string | null = null;
        let bestSc = 0;
        for (const r of results) {
          const sc = Math.max(
            similarity(r.title.toLowerCase(), title.toLowerCase()),
            english ? similarity(r.title.toLowerCase(), english.toLowerCase()) : 0,
            asciiSimilarity(r.slug, title),
            english ? asciiSimilarity(r.slug, english) : 0,
          );
          if (sc > bestSc) { bestSc = sc; best = r.slug; }
        }
        if (best && bestSc >= 0.28) { slug = best; break; }
      }
      dhiveSlugCache.set(ck, { slug, ts: Date.now() });
    }
    if (!slug) return [];

    // محاولة تحديد رابط الحلقة بصيغ مختلفة
    const epPad = String(ep).padStart(2, "0");
    const variants = [
      `${slug}-episode-${epPad}`,
      `${slug}-episode-${ep}`,
      `${slug}-ep-${ep}`,
      `${slug}-${epPad}`,
    ];

    let postId: string | null = null;
    let epPageUrl = "";
    for (const v of variants) {
      const url = `${DHIVE_BASE}/episode/${v}/`;
      try {
        const r = await fetch(url, {
          headers: { "User-Agent": BROWSER_UA, Referer: DHIVE_BASE + "/" },
          signal: AbortSignal.timeout(8000),
          redirect: "follow",
        });
        if (!r.ok) continue;
        const html = await r.text();
        const idM =
          html.match(/['"](post_id|postID)['"]\s*[:=,]\s*['"]?(\d+)/i) ??
          html.match(/<article\b[^>]+id=["']post-(\d+)["']/i) ??
          html.match(/"post"\s*:\s*\{\s*"id"\s*:\s*(\d+)/i) ??
          html.match(/data-(?:postid|post-id|id)=["'](\d+)["']/i);
        if (idM) {
          postId = idM[idM.length - 1]; // آخر capture group هو الـ ID
          epPageUrl = r.url; // قد يكون redirect
          break;
        }
      } catch { /* جرّب الصيغة التالية */ }
    }
    if (!postId) return [];

    // طلب روابط التشغيل
    const lBody = new URLSearchParams({ action: "get_player_links", episode_id: postId });
    const lr = await fetch(`${DHIVE_BASE}/wp-admin/admin-ajax.php`, {
      method: "POST",
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: epPageUrl || DHIVE_BASE + "/",
        "X-Requested-With": "XMLHttpRequest",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: lBody.toString(),
      signal: AbortSignal.timeout(10000),
    });
    if (!lr.ok) return [];
    let ldata: any;
    try { ldata = await lr.json(); } catch { return []; }

    const embedUrls: string[] = [];
    if (ldata?.servers && typeof ldata.servers === "object") {
      for (const v of Object.values(ldata.servers)) {
        if (typeof v === "string" && v.startsWith("http")) embedUrls.push(v);
      }
    } else if (Array.isArray(ldata)) {
      for (const item of ldata) {
        if (typeof item === "string" && item.startsWith("http")) embedUrls.push(item);
        else if (item?.url && typeof item.url === "string") embedUrls.push(item.url);
        else if (item?.link && typeof item.link === "string") embedUrls.push(item.link);
      }
    } else if (typeof ldata === "object" && ldata !== null) {
      for (const v of Object.values(ldata)) {
        if (typeof v === "string" && v.startsWith("http")) embedUrls.push(v);
      }
    }

    if (!embedUrls.length) return [];

    // نُعيد المواقع كـ embed للاستخراج عبر extractAndCollect
    const sources: UnifiedSource[] = embedUrls.slice(0, 4).map((u, i) => ({
      name: `2Dhive · سيرفر ${i + 1} · ياباني خام`,
      url: u,
      quality: "HD",
      qualityRank: 8,
      site: "2dhive",
      corsOk: false,
    }));
    console.log(`[2Dhive] "${english || title}" ep${ep} → ${sources.length} servers`);
    return sources;
  } catch (e: any) {
    console.warn("[2Dhive]", e?.message);
    return [];
  }
}

// ════════════════════════════════════════════════════════════════════
//  ANI.PM — أفضل مصدر ياباني جديد (37 مصدر/حلقة، HLS + MP4 + VTT)
//  يعمل مباشرةً من VPS وReplit بدون proxy
//  API: GET https://ani.pm/api/anime/src/servers?title=...&ep=...&anilistId=...
//  HLS: /api/anime/src/hls?t=TOKEN  |  VTT: /api/anime/src/vtt?t=TOKEN
// ════════════════════════════════════════════════════════════════════
const ANI_PM_BASE = "https://ani.pm";
const aniPmCache = new Map<string, { sources: UnifiedSource[]; ts: number }>();
const ANI_PM_TTL = 6 * 3_600_000;

async function getAniPmSources(
  title: string, english: string | null, ep: number, anilistId?: number,
): Promise<UnifiedSource[]> {
  const ck = `anipm:${(english || title).toLowerCase()}:${ep}:${anilistId ?? ""}`;
  const hit = aniPmCache.get(ck);
  if (hit && Date.now() - hit.ts < ANI_PM_TTL) return hit.sources;

  const out: UnifiedSource[] = [];
  try {
    const params = new URLSearchParams({ title: english || title, ep: String(ep) });
    if (anilistId) params.set("anilistId", String(anilistId));

    const r = await fetch(`${ANI_PM_BASE}/api/anime/src/servers?${params}`, {
      headers: {
        "User-Agent": BROWSER_UA,
        "Referer": ANI_PM_BASE + "/",
        "Accept": "application/json",
      },
      signal: AbortSignal.timeout(14_000),
    });
    if (!r || !r.ok) return out;
    const raw = await r.json();
    if (!raw || typeof raw !== "object") return out;

    // تنسيق جديد (2026-07): { sub: [...], dub: [...] }
    // تنسيق قديم: { sources: [...] }
    type AniPmEntry = {
      url?: string; provider?: string; name?: string; kind?: string;
      priority?: number; subtitle?: string; resolvable?: boolean; slow?: boolean;
    };
    const rawAny = raw as Record<string, unknown>;
    let subList: AniPmEntry[] = [];
    let dubList: AniPmEntry[] = [];

    if (Array.isArray(rawAny.sub)) {
      // تنسيق جديد
      subList = rawAny.sub as AniPmEntry[];
      dubList = Array.isArray(rawAny.dub) ? rawAny.dub as AniPmEntry[] : [];
    } else if (Array.isArray((rawAny as any).sources)) {
      // تنسيق قديم للتوافقية
      subList = (rawAny as any).sources as AniPmEntry[];
    }

    // ── فلترة صارمة: نستبعد أي مصدر "embed" (يحتاج iframe/صفحة خارجية —
    // هذا هو مصدر مشكلة "ifrom" التي اشتكى منها المستخدم) ونُبقي فقط
    // hls/file (روابط فيديو مباشرة نقدر نبثّها/نبروكسيها بأنفسنا).
    // كمان نحدد سقف 5 سيرفرات كحد أقصى إجمالاً (sub+dub) — أفضلها فقط
    // حسب priority اللي يرجعه ani.pm نفسه.
    const MAX_ANIPM_SOURCES = 5;

    // نستخدم فقط dubList (مدبلج) ونتجاهل subList (ياباني + ترجمة إنجليزية مدمجة)
    // لأن المنصة عربية ومصادر "sub" تعرض نصاً إنجليزياً على الشاشة.
    type Candidate = { src: AniPmEntry; isDub: boolean };
    const candidates: Candidate[] = [];
    for (const src of dubList) {
      if (!src.url) continue;
      if (src.kind === "embed") continue;
      candidates.push({ src, isDub: true });
    }

    // الأعلى priority أولاً (ani.pm يرتّب المصادر المباشرة بـ priority 100+)
    candidates.sort((a, b) => (b.src.priority ?? 0) - (a.src.priority ?? 0));

    for (const { src, isDub } of candidates.slice(0, MAX_ANIPM_SOURCES)) {
      const absUrl = src.url!.startsWith("http") ? src.url! : `${ANI_PM_BASE}${src.url}`;
      const isHls = absUrl.includes(".m3u8") || src.kind === "hls" || src.url!.includes("/hls");
      const providerName = src.provider || src.name || (isDub ? "Dub" : "Sub");
      const label = `AniPm · ${providerName}${isDub ? " [مدبلج]" : ""}`;

      const directUrl = isHls
        ? `/api/anime/hls-proxy?url=${encodeURIComponent(absUrl)}&ref=${encodeURIComponent(ANI_PM_BASE + "/")}`
        : absUrl;

      out.push({
        name: label,
        url:  absUrl,
        quality:     "HD",
        qualityRank: 11,
        site:        "anipm",
        directUrl,
        directType:  isHls ? "hls" : "mp4",
        corsOk:      false,
      });
    }

    console.log(`[AniPm] "${english || title}" ep${ep} → ${out.length}/${MAX_ANIPM_SOURCES} direct sources (candidates sub:${subList.length} dub:${dubList.length}, embed-filtered)`);
    aniPmCache.set(ck, { sources: out, ts: Date.now() });
  } catch (e: any) {
    console.warn("[AniPm]", e?.message);
  }
  return out;
}

// ════════════════════════════════════════════════════════════════════
//  NEKOWATCH (nekowatch.xyz) — ANIME ONLY (AniList ID)
//  API: /api/anime/watch/anineko/{anilistId}/sub/anineko-{ep}
//  Returns HLS streams from vivibebe.site CDN
//  Filter: isActive=true AND type=hls
//  Referer: https://nekowatch.xyz
// ════════════════════════════════════════════════════════════════════
const NEKOWATCH_BASE = "https://nekowatch.xyz";
const _nekoCacheMap = new Map<string, { sources: UnifiedSource[]; ts: number }>();
const NEKO_TTL = 4 * 3_600_000;

async function getNekowatchSources(
  _title: string, _english: string | null, ep: number, anilistId?: number,
): Promise<UnifiedSource[]> {
  if (!anilistId) return [];
  const ck = `nekowatch:${anilistId}:${ep}`;
  const hit = _nekoCacheMap.get(ck);
  if (hit && Date.now() - hit.ts < NEKO_TTL) return hit.sources;

  const out: UnifiedSource[] = [];
  try {
    const url = `${NEKOWATCH_BASE}/api/anime/watch/anineko/${anilistId}/sub/anineko-${ep}`;
    const r = await fetch(url, {
      headers: {
        "User-Agent": BROWSER_UA,
        "Referer":    NEKOWATCH_BASE + "/",
        "Accept":     "application/json",
      },
      signal: AbortSignal.timeout(14_000),
    });
    if (!r.ok) { console.warn(`[Nekowatch] HTTP ${r.status}`); return out; }
    const data: any = await r.json();
    const streams: any[] = Array.isArray(data?.streams) ? data.streams : [];
    const active = streams.filter((s: any) => s.isActive && s.type === "hls" && typeof s.url === "string" && s.url.startsWith("http"));
    for (const stream of active.slice(0, 3)) {
      out.push({
        name:        "Nekowatch · ياباني مترجم",
        url:         stream.url,
        quality:     "HD",
        qualityRank: 10,
        site:        "nekowatch",
        directUrl:   `/api/anime/hls-proxy?url=${encodeURIComponent(stream.url)}&ref=${encodeURIComponent(NEKOWATCH_BASE + "/")}`,
        directType:  "hls",
        corsOk:      false,
      });
    }
    console.log(`[Nekowatch] anilist:${anilistId} ep${ep} → ${out.length} active HLS streams`);
    if (out.length) _nekoCacheMap.set(ck, { sources: out, ts: Date.now() });
  } catch (e: any) {
    console.warn("[Nekowatch]", e?.message);
  }
  return out;
}

// ════════════════════════════════════════════════════════════════════
//  XYRA (api.xyra.stream) — ANIME + ANIMATION (TMDB ID, freekey)
//  Endpoint: /v1/streamhub/streams?api_key=freekey&tmdb_id=&type=series&season=1&episode=
//  Returns pre-sorted streams (4K first), some with headers field
//  skipProxy=true — streams are direct CDN (MP4 / HLS)
// ════════════════════════════════════════════════════════════════════
const XYRA_API = "https://api.xyra.stream/v1/streamhub/streams";

async function getXyraAnimeSources(
  title: string, english: string | null, ep: number, anilistId?: number,
): Promise<UnifiedSource[]> {
  const tmdbId = await fetchAnimeTmdbId(english, title, anilistId);
  if (!tmdbId) return [];
  const out: UnifiedSource[] = [];
  try {
    const url = `${XYRA_API}?api_key=freekey&tmdb_id=${tmdbId}&type=series&season=1&episode=${ep}`;
    const r = await fetch(url, {
      headers: { "User-Agent": BROWSER_UA, "Accept": "application/json" },
      signal: AbortSignal.timeout(14_000),
    });
    if (!r.ok) { console.warn(`[Xyra] HTTP ${r.status}`); return out; }
    const data: any = await r.json();
    const streams: any[] = Array.isArray(data?.streams) ? data.streams : [];
    for (const s of streams.slice(0, 5)) {
      if (typeof s.url !== "string") continue;
      // Strict https?:// validation — reject anything else
      let validUrl: URL;
      try { validUrl = new URL(s.url); } catch { continue; }
      if (validUrl.protocol !== "https:" && validUrl.protocol !== "http:") continue;
      const isHls  = s.url.includes(".m3u8");
      const hdrs   = s.headers && typeof s.headers === "object" ? s.headers as Record<string, string> : {};
      // Default referer fallback — mirrors animation.ts behaviour
      const referer = hdrs["Referer"] || hdrs["referer"] || "https://xyra.stream/";
      const label  = `Xyra · ${s.name || s.provider || "HD"} · ${s.quality || "HD"}`;
      const directUrl = isHls
        ? `/api/anime/hls-proxy?url=${encodeURIComponent(s.url)}&ref=${encodeURIComponent(referer)}`
        : `/api/anime/video-proxy?url=${encodeURIComponent(s.url)}&ref=${encodeURIComponent(referer)}`;
      out.push({
        name:        label,
        url:         s.url,
        quality:     String(s.quality || "HD"),
        qualityRank: 12,
        site:        "xyra_anim",
        directUrl,
        directType:  isHls ? "hls" : "mp4",
        headers:     { Referer: referer },
        corsOk:      false,
      });
    }
    console.log(`[Xyra] tmdb:${tmdbId} ep${ep} → ${out.length} streams`);
  } catch (e: any) {
    console.warn("[Xyra]", e?.message);
  }
  return out;
}


// ════════════════════════════════════════════════════════════════════
//  XPASS (play.xpass.top) — ANIME + ANIMATION (TMDB ID)
//  TV:    /e/tv/{tmdbId}/{season}/{episode} → backups[] → playlist.json → HLS
//  Movie: /e/movie/{tmdbId} → backups[] → playlist.json → HLS
//  CDN:   tik.1x2.space / vip.1x2.space / ps1.1x2.space (MEG)
//  Skip:  VXR (returns /video/error)
// ════════════════════════════════════════════════════════════════════
const XPASS_BASE = "https://play.xpass.top";
const _xpassCache = new Map<string, { sources: UnifiedSource[]; ts: number }>();
const XPASS_TTL = 8 * 60_000; // 8 دقائق — الـ signed token على ps1/vip.1x2.space ينتهي بسرعة

async function getXpassAnimeSources(
  title: string, english: string | null, ep: number, anilistId?: number, isMovie = false,
): Promise<UnifiedSource[]> {
  const tmdbId = await fetchAnimeTmdbId(english, title, anilistId);
  if (!tmdbId) return [];
  const ck = `xpass:${tmdbId}:${ep}:${isMovie}`;
  const hit = _xpassCache.get(ck);
  if (hit && Date.now() - hit.ts < XPASS_TTL) return hit.sources;

  const out: UnifiedSource[] = [];
  try {
    // MEG CDN: direct predictable URL, no embed page needed (bypasses bot detection)
    const XBASE = XPASS_BASE;
    const XREF  = `${XBASE}/`;
    // جلب VIP token من /data endpoint (مع MEG كاحتياطي بدون token)
    let vipPath: string | null = null;
    try {
      const dataPath = isMovie ? `/data/movie/${tmdbId}` : `/data/tv/${tmdbId}/1/${ep}`;
      const dataR = await fetch(`${XBASE}${dataPath}`, {
        headers: { "User-Agent": BROWSER_UA, "Referer": XREF },
        signal: AbortSignal.timeout(6_000),
      });
      if (dataR.ok) {
        const dataArr: any[] = await dataR.json();
        const vipEntry = dataArr.find((e: any) => e.name?.includes("VIP"));
        if (vipEntry?.url) vipPath = vipEntry.url;
      }
    } catch { /* fallthrough to MEG only */ }

    const megUrls: string[] = isMovie
      ? [
          ...(vipPath ? [`${XBASE}${vipPath}`] : []),
          `${XBASE}/meg/movie/${tmdbId}/1/playlist.json`,
          `${XBASE}/meg/movie/${tmdbId}/2/playlist.json`,
        ]
      : [
          ...(vipPath ? [`${XBASE}${vipPath}`] : []),
          `${XBASE}/meg/tv/${tmdbId}/1/${ep}/1/playlist.json`,
          `${XBASE}/meg/tv/${tmdbId}/1/${ep}/2/playlist.json`,
        ];

    // Helper: جلب playlist.json — direct أولاً ثم Hopx fallback
    async function fetchXpassPlaylist(pUrl: string): Promise<any[] | null> {
      // محاولة مباشرة
      try {
        const pr = await fetch(pUrl, {
          headers: { "User-Agent": BROWSER_UA, "Referer": XREF },
          signal: AbortSignal.timeout(8_000),
        });
        if (pr.ok) {
          const pj: any = await pr.json();
          const srcs: any[] = pj?.playlist?.[0]?.sources ?? [];
          if (srcs.length) return srcs;
        }
      } catch { /* fallthrough */ }
      // fallback: Hopx proxy (IP سكني يتجاوز حجب CDN)
      const html = await hopxProxyGet(pUrl, XREF, 12_000);
      if (!html) return null;
      try {
        const pj: any = JSON.parse(html);
        return pj?.playlist?.[0]?.sources ?? null;
      } catch { return null; }
    }

    const results = await Promise.allSettled(megUrls.map(fetchXpassPlaylist));

    for (const res of results) {
      if (res.status !== "fulfilled" || !res.value) continue;
      const srcs = res.value;
      for (const s of srcs) {
        if (typeof s?.file !== "string" || !s.file.startsWith("http")) continue;
        const isHls = s.file.includes(".m3u8") || s.type === "hls";
        const proxyUrl = isHls ? `/api/anime/hls-proxy?url=${encodeURIComponent(s.file)}&ref=${encodeURIComponent(XREF)}` : undefined;
        out.push({
          name:        "XPass · FHD",
          url:         s.file,
          quality:     "FHD",
          qualityRank: 12,
          site:        "xpass_anim",
          directUrl:   s.file,
          directType:  isHls ? "hls" : "mp4",
          ...(proxyUrl ? { proxyUrl } : {}),
          headers:     { Referer: XREF },
          // corsOk: mobile plays directUrl with residential IP (ps1/vip.1x2.space blocks VPS datacenter IPs)
          corsOk:      true,
        });
        if (out.length >= 3) break;
      }
      if (out.length >= 3) break;
    }
    console.log(`[Xpass] tmdb:${tmdbId} ep${ep} → ${out.length} sources`);
    if (out.length) _xpassCache.set(ck, { sources: out, ts: Date.now() });
  } catch (e: any) {
    console.warn("[Xpass]", e?.message);
  }
  return out;
}

// ════════════════════════════════════════════════════════════════════
//  VaPlayer (streamdata.vaplayer.ru) — TMDB-native, direct HLS
//  TV:    /api.php?tmdb={id}&type=tv&season=1&episode={e}
//  Movie: /api.php?tmdb={id}&type=movie
//  Returns: { status_code: "200", data: { stream_urls: ["https://...master.m3u8"] } }
//  CDN:   scalableimpactgroup.site / futurefocuse... (variable per request)
// ════════════════════════════════════════════════════════════════════
const VAPLAYER_BASE = "https://streamdata.vaplayer.ru";
const _vaplayerCache = new Map<string, { sources: UnifiedSource[]; ts: number }>();
const VAPLAYER_TTL = 4 * 3_600_000;

async function getVaplayerAnimeSources(
  title: string, english: string | null, ep: number, anilistId?: number, isMovie = false,
): Promise<UnifiedSource[]> {
  const tmdbId = await fetchAnimeTmdbId(english, title, anilistId);
  if (!tmdbId) return [];
  const ck = `vaplayer:${tmdbId}:${ep}:${isMovie}`;
  const hit = _vaplayerCache.get(ck);
  if (hit && Date.now() - hit.ts < VAPLAYER_TTL) return hit.sources;

  const out: UnifiedSource[] = [];
  try {
    const params = new URLSearchParams({ tmdb: String(tmdbId), type: isMovie ? "movie" : "tv" });
    if (!isMovie) { params.set("season", "1"); params.set("episode", String(ep)); }
    const apiUrl = `${VAPLAYER_BASE}/api.php?${params}`;
    const r = await fetch(apiUrl, {
      headers: { "User-Agent": BROWSER_UA, "Referer": "https://nextgencloudfabric.com/" },
      signal: AbortSignal.timeout(14_000),
    });
    if (!r.ok) { console.warn(`[VaPlayer] API ${r.status}`); return []; }
    const data: any = await r.json();
    if (data?.status_code !== "200") { console.warn("[VaPlayer] status", data?.status_code); return []; }
    const urls: string[] = data?.data?.stream_urls ?? [];
    for (const fileUrl of urls.slice(0, 3)) {
      if (!fileUrl || !fileUrl.startsWith("http")) continue;
      const isHls = fileUrl.includes(".m3u8");
      out.push({
        name:        "VaPlayer",
        url:         fileUrl,
        quality:     "FHD",
        qualityRank: 12,
        site:        "vaplayer_anim",
        directUrl:   fileUrl,
        directType:  isHls ? "hls" : "mp4",
        corsOk:      true,
      });
      if (out.length >= 2) break;
    }
    console.log(`[VaPlayer] tmdb:${tmdbId} ep${ep} → ${out.length} sources`);
    if (out.length) _vaplayerCache.set(ck, { sources: out, ts: Date.now() });
  } catch (e: any) {
    console.warn("[VaPlayer]", e?.message);
  }
  return out;
}

// ════════════════════════════════════════════════════════════════════
//  AnimeSlayer — cracked auth (Client-Id/Client-Secret from APK RE)
//  API: https://anslayer.com/anime/public/{path}?json={params}
// ════════════════════════════════════════════════════════════════════
const ANSLAYER_BASE   = "https://anslayer.com/anime/public";
const ANSLAYER_CID    = "android-app2";
const ANSLAYER_CSEC   = "7befba6263cc14c90d2f1d6da2c5cf9b251bfbbd";
const _anslayerCacheMap = new Map<string, { sources: UnifiedSource[]; ts: number }>();
const _anslayerInFlight = new Map<string, Promise<UnifiedSource[]>>();
type AnslayerSourceListener = (source: UnifiedSource) => void | Promise<void>;
const _anslayerProgressListeners = new Map<string, Set<AnslayerSourceListener>>();
const ANSLAYER_TTL     = 4 * 3_600_000;
const ANSLAYER_AVAILABILITY_TTL = 2 * 60_000;

async function mapAnslayerLinks(
  links: string[],
  work: (link: string) => Promise<UnifiedSource | null>,
  onSource?: AnslayerSourceListener,
  requestedQuality?: ProviderQualityTier | null,
): Promise<Array<UnifiedSource | null>> {
  const results: Array<UnifiedSource | null> = new Array(links.length);
  let cursor = 0;
  const worker = async () => {
    while (true) {
      if (requestedQuality && results.some(Boolean)) return;
      const index = cursor++;
      if (index >= links.length) return;
      let source: UnifiedSource | null = null;
      try {
        source = await work(links[index]);
      } catch {
        source = null;
      }
      if (source && requestedQuality && providerQualityTier(`${source.quality || ""} ${source.name || ""}`) !== requestedQuality) {
        source = null;
      }
      results[index] = source;
      if (source && onSource) {
        try { await onSource(source); } catch { /* streaming must not fail extraction */ }
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(2, links.length) }, () => worker()),
  );
  return results;
}

async function anslayerGet(path: string, params: Record<string, any>): Promise<any | null> {
  try {
    const json = encodeURIComponent(JSON.stringify(params));
    const url = `${ANSLAYER_BASE}/${path}?json=${json}`;
    const r = await fetch(url, {
      headers: {
        "Client-Id":     ANSLAYER_CID,
        "Client-Secret": ANSLAYER_CSEC,
        "User-Agent":    "okhttp/4.9.3",
        "Accept":        "application/json",
      },
      signal: AbortSignal.timeout(7_000),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

async function getAnimeSlayerSourcesUncached(
  title: string,
  english: string | null,
  ep: number,
  directAnimeId?: number,
  titleAr?: string | null,
  catalogHint?: CatalogEpisodeHint | null,
  onSource?: AnslayerSourceListener,
  availabilityOnly = false,
  requestedQuality?: ProviderQualityTier | null,
): Promise<UnifiedSource[]> {
  const ck = `${availabilityOnly ? "availability:" : ""}${directAnimeId
    ? `anslayer:id:${directAnimeId}:${ep}`
    : `anslayer:${normalize(english || title).replace(/\s+/g, "-")}:${ep}`}${requestedQuality ? `:quality:${requestedQuality}` : ""}`;
  const hit = _anslayerCacheMap.get(ck);
  const cacheTtl = availabilityOnly ? ANSLAYER_AVAILABILITY_TTL : ANSLAYER_TTL;
  if (hit && Date.now() - hit.ts < cacheTtl) {
    if (onSource) {
      for (const source of hit.sources) {
        try { await onSource(source); } catch { /* streaming must not fail cache reads */ }
      }
    }
    return hit.sources;
  }

  const out: UnifiedSource[] = [];
  try {
    // Keep the catalog ID for matching, but don't trust saved server URLs here:
    // AnimeSlayer periodically replaces its external player links. Resolve the
    // selected episode through its current API instead.
    // ── 1) معرّف مباشر (من كتالوج anslayer نفسه — يُستخدم لقسم "أحدث الحلقات" على
    //      الواجهة الرئيسية) أو بحث + أفضل تطابق بالاسم ──
    let best: { score: number; id: number; name: string } | null = directAnimeId
      ? { score: 1, id: directAnimeId, name: title || english || "" }
      : null;
    if (!best) {
      // نُقدِّم الاسم العربي أولاً إن توفَّر — AS يخزِّن أسماء عربية فيطابق مباشرةً
      const queries = [...new Set([titleAr, english, title].filter(Boolean) as string[])];
      const searchResults = await Promise.allSettled(
        queries.slice(0, 6).map(q =>
          anslayerGet("animes/get-published-animes", { list_type: "filter", anime_name: q, page: 1 }),
        ),
      );
      for (let queryIndex = 0; queryIndex < searchResults.length; queryIndex++) {
        const q = queries[queryIndex];
        const result = searchResults[queryIndex];
        const data = result.status === "fulfilled" ? result.value : null;
        const list: any[] = data?.response?.data || [];
        // AnimeSlayer يعرض أسماء عربية — similarity() بين لاتيني وعربي = 0 دائماً.
        // الحل: نستخدم asciiSimilarity على الـ slug الضمني + نقبل أول نتيجة إذا كانت ≤8
        // (API البحث هو المرشِّح الحقيقي، لذا نثق بنتائجه المحددة).
        let firstCandidate: { score: number; id: number; name: string } | null = null;
        for (const item of list) {
          const nameStr = String(item.anime_name || "");
          const nameEn  = String(item.anime_name_en || item.anime_name_english || "");
          const s = Math.max(
            similarity(q, nameStr),
            nameEn ? similarity(q, nameEn) : 0,
            asciiSimilarity(q, nameStr),
            asciiSimilarity(q, nameEn),
          );
          if (s > 0.30 && (!best || s > best.score)) {
            best = { score: s, id: parseInt(item.anime_id, 10), name: item.anime_name };
          }
          if (!firstCandidate) {
            firstCandidate = { score: s, id: parseInt(item.anime_id, 10), name: item.anime_name };
          }
        }
        // إذا فشل شرط التشابه (أسماء عربية مقابل عنوان لاتيني) — نأخذ أول نتيجة
        // بشرط أن البحث أعاد نتائج محددة (≤8) دلالةً على دقة البحث
        if (!best && firstCandidate && list.length <= 8) {
          best = firstCandidate;
        }
      }
    }
    if (!best) return out;

    // ── 2) قائمة الحلقات ──
    const epData = await anslayerGet("episodes/get-episodes", { anime_id: best.id });
    const episodes: any[] = epData?.response?.data || [];
    const epItem = episodes.find((e: any) => parseInt(e.episode_number, 10) === ep);
    if (!epItem) return out;

    const urls: any[] = Array.isArray(epItem.episode_urls) ? epItem.episode_urls : [];
    const muiltUrl = urls.find((u: any) => u.episode_server_name === "muilt")?.episode_url;
    if (!muiltUrl) return out;
    if (availabilityOnly) {
      // Confirm this exact episode without resolving external players;
      // fetch-source resolves the links only after the user selects the source.
      const availabilityRows: UnifiedSource[] = [{
        name: "AnimeSlayer · الحلقة موجودة",
        url: "",
        quality: "720p",
        qualityRank: 9,
        site: "anslayer",
        verified: true,
      }];
      _anslayerCacheMap.set(ck, { sources: availabilityRows, ts: Date.now() });
      return availabilityRows;
    }

    // ── 3) روابط المشغلات الخارجية ──
    const r = await fetchSourceWithRetry(muiltUrl, {
      headers: { "User-Agent": "okhttp/4.9.3" },
    }, 7_000, 2);
    if (!r || !r.ok) return out;
    const embedLinks: string[] = await r.json().catch(() => []);
    if (!Array.isArray(embedLinks)) return out;

    // Resolve at most two embeds at once and publish each completed source so
    // progressive playback does not wait for the remaining servers.
    const linkResults = await mapAnslayerLinks(
      embedLinks,
      async (link): Promise<UnifiedSource | null> => {
        if (typeof link !== "string" || !link.startsWith("http")) return null;
        if (link.includes("drive.google.com")) return null;
        try {
          if (link.includes("mediafire.com")) {
            const direct = await Promise.race([
              extractMediafireDirect(link),
              new Promise<null>(r => setTimeout(() => r(null), 9_000)),
            ]);
            if (!direct) return null;
            // MediaFire is blocked by the global dead-host filter because its
            // page URLs are not playable.  This is different for AnimeSlayer:
            // extractMediafireDirect() returns the actual CDN file URL.  Keep
            // the page blocked globally, but expose the extracted file through
            // our proxy so web and mobile both retain the required Referer.
            const mediaRef = "https://www.mediafire.com/";
            const lowerDirect = direct.toLowerCase();
            const quality = /(?:2160|1440|1080)(?:p)?(?:[._-]|$)/i.test(lowerDirect) || /(?:uhd|fhd)(?:[._-]|$)/i.test(lowerDirect)
              ? "FHD"
              : /(?:720|hd)(?:p)?(?:[._-]|$)/i.test(lowerDirect)
                ? "HD"
                : /(?:480|sd)(?:p)?(?:[._-]|$)/i.test(lowerDirect)
                  ? "SD"
                  : "HD";
            const qualityRank = quality === "FHD" ? 12 : quality === "HD" ? 10 : 7;
            const proxied = `/api/anime/video-proxy?url=${encodeURIComponent(direct)}&ref=${encodeURIComponent(mediaRef)}`;
            return {
              name: `AnimeSlayer · MediaFire · ${quality}`, url: link, quality, qualityRank,
              site: "anslayer", directUrl: proxied, directType: "mp4",
              headers: { Referer: mediaRef, Origin: "https://www.mediafire.com" },
            };
          }
          if (link.includes("ok.ru")) {
            const oid = link.match(/ok\.ru\/video\/(\d+)/)?.[1] || link.match(/ok\.ru\/videoembed\/(\d+)/)?.[1];
            if (!oid) return null;
            const vids = await Promise.race([
              extractOkRuVideo(oid),
              new Promise<[]>(r => setTimeout(() => r([]), 9_000)),
            ]);
            const hlsMaster = vids.find(v => v.type === "hls" && v.name === "auto");
            const bestMp4   = vids.filter(v => v.type !== "hls")
              .sort((a, b) => (parseInt(b.name) || 0) - (parseInt(a.name) || 0))[0];
            if (hlsMaster) return {
              name: "AnimeSlayer · OK.ru", url: link, quality: "FHD", qualityRank: 11,
              site: "anslayer",
              directUrl: `/api/anime/hls-proxy?url=${encodeURIComponent(hlsMaster.url)}&ref=${encodeURIComponent("https://ok.ru/")}`,
              directType: "hls",
            };
            if (bestMp4) {
              const h = parseInt(bestMp4.name || "0", 10);
              const okQ = h >= 1080 ? "FHD" : h >= 720 ? "HD" : h >= 480 ? "SD" : bestMp4.name || "HD";
              return {
                name: "AnimeSlayer · OK.ru", url: link, quality: okQ, qualityRank: 10,
                site: "anslayer",
                directUrl: `/api/anime/video-proxy?url=${encodeURIComponent(bestMp4.url)}&ref=${encodeURIComponent("https://ok.ru/")}`,
                directType: "mp4",
              };
            }
            return null;
          }
          // mixdrop / streamtape / filemoon / streamwish-family → extractVideoDeep
          const extracted = await Promise.race([
            extractVideoDeep(link, link),
            new Promise<null>(r => setTimeout(() => r(null), 9_000)),
          ]);
          if (!extracted?.url) return null;
          const host = link.includes("mixdrop") ? "MixDrop"
            : link.includes("streamtape") ? "Streamtape"
            : link.includes("filemoon")    ? "FileMoon"
            : "External";
          return {
            name: `AnimeSlayer · ${host}`, url: link, quality: "FHD", qualityRank: 10,
            site: "anslayer",
            directUrl: extracted.type === "hls"
              ? `/api/anime/hls-proxy?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(link)}`
              : `/api/anime/video-proxy?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(link)}`,
            directType: extracted.type,
          };
        } catch { return null; }
      },
      onSource,
      requestedQuality,
    );
    for (const source of linkResults) if (source) out.push(source);

    console.log(`[AnimeSlayer] "${best.name}" ep${ep} → ${out.length} sources`);
    if (out.length) _anslayerCacheMap.set(ck, { sources: out, ts: Date.now() });
  } catch (e: any) {
    console.warn("[AnimeSlayer]", e?.message);
  }
  return out;
}

/**
 * Deduplicate concurrent SA requests. The source picker can ask for the same
 * episode from the stream endpoint and the on-demand endpoint at nearly the
 * same time; only one upstream search/extraction should run.
 */
async function getAnimeSlayerSources(
  title: string,
  english: string | null,
  ep: number,
  directAnimeId?: number,
  titleAr?: string | null,
  catalogHint?: CatalogEpisodeHint | null,
  onSource?: AnslayerSourceListener,
  availabilityOnly = false,
  requestedQuality?: ProviderQualityTier | null,
): Promise<UnifiedSource[]> {
  const key = `${availabilityOnly ? "availability:" : ""}${catalogHint?.providerTitleId
    ? `anslayer:catalog:${catalogHint.providerTitleId}:${ep}`
    : directAnimeId
    ? `anslayer:id:${directAnimeId}:${ep}`
    : `anslayer:${normalize(english || title).replace(/\s+/g, "-")}:${ep}`}${requestedQuality ? `:quality:${requestedQuality}` : ""}`;
  if (onSource) {
    const listeners = _anslayerProgressListeners.get(key) || new Set<AnslayerSourceListener>();
    listeners.add(onSource);
    _anslayerProgressListeners.set(key, listeners);
  }
  const active = _anslayerInFlight.get(key);
  if (active) {
    try {
      return await active;
    } finally {
      if (onSource) {
        const listeners = _anslayerProgressListeners.get(key);
        listeners?.delete(onSource);
        if (!listeners?.size) _anslayerProgressListeners.delete(key);
      }
    }
  }
  const promise = getAnimeSlayerSourcesUncached(
    title,
    english,
    ep,
    directAnimeId,
    titleAr,
    catalogHint,
    async source => {
      const listeners = [...(_anslayerProgressListeners.get(key) || [])];
      await Promise.all(listeners.map(listener =>
        Promise.resolve().then(() => listener(source)).catch(() => {}),
      ));
    },
    availabilityOnly,
    requestedQuality,
  );
  _anslayerInFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    if (_anslayerInFlight.get(key) === promise) _anslayerInFlight.delete(key);
    if (onSource) {
      const listeners = _anslayerProgressListeners.get(key);
      listeners?.delete(onSource);
      if (!listeners?.size) _anslayerProgressListeners.delete(key);
    }
  }
}

// notorrent (NO / addon-osvh.onrender.com): أُزيل كلياً بطلب المستخدم 2026-07-09

const SANIME_API = SANIME_API_PREFIX;
const SANIME_UA = SANIME_USER_AGENT;
const _sanimeCacheMap = new Map<string, { sources: UnifiedSource[]; ts: number }>();
const SANIME_TTL  = 4 * 3_600_000;

// يستخرج رقم الموسم من العنوان (Season 4 / 4th Season / S4) — الافتراضي 1
function sanimeSeasonNum(s: string | null | undefined): number {
  if (!s) return 1;
  let m = s.match(/season\s*(\d+)/i);
  if (m) return parseInt(m[1], 10);
  m = s.match(/(\d+)(?:st|nd|rd|th)\s*season/i);
  if (m) return parseInt(m[1], 10);
  m = s.match(/\bs(\d+)\b/i);
  if (m) return parseInt(m[1], 10);
  return 1;
}

async function getSAnimeSourcesUncached(
  title: string,
  english: string | null,
  ep: number,
  variants: string[] = [],
  availabilityOnly = false,
  catalogHint?: CatalogEpisodeHint | null,
  signal?: AbortSignal,
): Promise<UnifiedSource[]> {
  const ck = `sanime-v3:${catalogHint?.providerTitleId || normalize(english || title).replace(/\s+/g, "-")}:${ep}:${availabilityOnly ? "avail" : "play"}`;
  const hit = _sanimeCacheMap.get(ck);
  if (hit && Date.now() - hit.ts < SANIME_TTL) return hit.sources;

  const out: UnifiedSource[] = [];
  try {
    const queries = titleQueries(title, english, variants);
    const allResults: any[] = [];
    const seenIds = new Set<string>();
    if (catalogHint?.providerTitleId) {
      allResults.push({ id: catalogHint.providerTitleId, name: catalogHint.title.title });
    } else {
      const searchResults = await Promise.allSettled(
        queries.slice(0, 6).map(q =>
          fetchSourceWithRetry(`${SANIME_API}search&name=${encodeURIComponent(q)}`, {
            headers: { "User-Agent": SANIME_UA, "Accept": "application/json" },
          }, 6_000, 1, signal),
        ),
      );
      for (const result of searchResults) {
        if (result.status !== "fulfilled" || !result.value) continue;
        const batch: any[] = await result.value.json().catch(() => []);
        if (!Array.isArray(batch)) continue;
        for (const r of batch) {
          const rid = String(r.id ?? "");
          if (rid && !seenIds.has(rid)) { seenIds.add(rid); allResults.push(r); }
        }
      }
    }
    if (allResults.length === 0) return out;

    const targetSeason = sanimeSeasonNum(english) !== 1 ? sanimeSeasonNum(english) : sanimeSeasonNum(title);
    let bestId: string | null = null;
    let bestScore = 0;
    for (const r of allResults) {
      const label = String(r.name ?? r.title ?? "");
      let score = Math.max(
        similarity(label, title),
        english ? similarity(label, english) : 0,
        slugSimilarity(label, title),
        english ? slugSimilarity(label, english) : 0,
        ...variants.map(variant => similarity(label, variant)),
        ...variants.map(variant => asciiSimilarity(label, variant)),
        ...variants.map(variant => slugSimilarity(label, variant)),
      );
      const labelSeason = sanimeSeasonNum(label);
      if (score > 0.50) {
        score += labelSeason === targetSeason ? 0.10 : -0.05;
      } else {
        score += labelSeason === targetSeason ? 0.15 : -0.20;
      }
      if (score > bestScore) { bestScore = score; bestId = String(r.id); }
    }
    if (!bestId || bestScore < 0.30) {
      console.log(`[SAnime] no match for "${english || title}" (best=${bestScore.toFixed(2)}, targetSeason=${targetSeason})`);
      return out;
    }

    const infoRes = await fetchSourceWithRetry(`${SANIME_API}info&id=${bestId}`, {
      headers: { "User-Agent": SANIME_UA, "Accept": "application/json" },
    }, availabilityOnly ? 8_000 : 9_000, 2, signal);
    if (!infoRes) { console.warn("[SAnime] info request failed"); return out; }
    let info: any = await infoRes.json().catch(() => null);
    if (!info?.ep) return out;

    let allEps: any[] = (Array.isArray(info.ep) ? info.ep : []).flat();
    let epObj = allEps.find((e: any) =>
      Number(e.epName) === ep || String(e.epName) === String(ep),
    );
    if (!epObj && catalogHint?.providerTitleId) {
      const fallbackSearch = await Promise.allSettled(
        queries.slice(0, 6).map(q =>
          fetchSourceWithRetry(`${SANIME_API}search&name=${encodeURIComponent(q)}`, {
            headers: { "User-Agent": SANIME_UA, "Accept": "application/json" },
          }, 6_000, 1, signal),
        ),
      );
      let retryBestId: string | null = null;
      let retryBestScore = 0;
      for (const resItem of fallbackSearch) {
        if (resItem.status !== "fulfilled" || !resItem.value) continue;
        const batch: any[] = await resItem.value.json().catch(() => []);
        if (!Array.isArray(batch)) continue;
        for (const r of batch) {
          const rid = String(r.id ?? "");
          if (!rid || rid === bestId) continue;
          const label = String(r.name ?? r.title ?? "");
          let sc = Math.max(
            similarity(label, title),
            english ? similarity(label, english) : 0,
            slugSimilarity(label, title),
            english ? slugSimilarity(label, english) : 0,
            ...variants.map(v => similarity(label, v)),
            ...variants.map(v => asciiSimilarity(label, v)),
            ...variants.map(v => slugSimilarity(label, v)),
          );
          const lSeason = sanimeSeasonNum(label);
          sc += sc > 0.50 ? (lSeason === targetSeason ? 0.10 : -0.05) : (lSeason === targetSeason ? 0.15 : -0.20);
          if (sc > retryBestScore) { retryBestScore = sc; retryBestId = rid; }
        }
      }
      if (retryBestId && retryBestScore >= 0.30) {
        const retryInfoRes = await fetchSourceWithRetry(`${SANIME_API}info&id=${retryBestId}`, {
          headers: { "User-Agent": SANIME_UA, "Accept": "application/json" },
        }, 8_000, 1, signal);
        const retryInfo: any = retryInfoRes ? await retryInfoRes.json().catch(() => null) : null;
        const retryEps: any[] = (Array.isArray(retryInfo?.ep) ? retryInfo.ep : []).flat();
        const retryEp = retryEps.find((e: any) => Number(e.epName) === ep || String(e.epName) === String(ep));
        if (retryEp) {
          bestId = retryBestId;
          bestScore = retryBestScore;
          info = retryInfo;
          allEps = retryEps;
          epObj = retryEp;
        }
      }
    }
    if (!epObj) {
      console.log(`[SAnime] ep${ep} not found in ${allEps.length} eps for id=${bestId}`);
      return out;
    }

    if (availabilityOnly) {
      return [
        { name: "SAnime · FHD", url: "", quality: "FHD", qualityRank: 14, site: "sanime", verified: true } as UnifiedSource,
        { name: "SAnime · HD", url: "", quality: "HD", qualityRank: 9, site: "sanime", verified: true } as UnifiedSource,
      ];
    }

    const SANIME_REF = "https://app.sanime.net/";
    const isSAnimeMediaUrl = (value: unknown): value is string => {
      if (typeof value !== "string" || !/^https:\/\//i.test(value)) return false;
      try {
        const parsed = new URL(value);
        return parsed.hostname === "server.sanime.net"
          && /\/Video\d*\//i.test(parsed.pathname)
          && /\.mp4$/i.test(parsed.pathname);
      } catch { return false; }
    };

    let directHD = "";
    let directSD = "";
    try {
      const episodePayload = Buffer.from(JSON.stringify(epObj), "utf8").toString("base64");
      const openRes = await fetchSourceWithRetry(
        `${SANIME_API}openAnd&id=${encodeURIComponent(episodePayload)}`,
        { headers: { "User-Agent": SANIME_UA, "Accept": "application/json" } },
        8_000,
        2,
        signal,
      );
      const opened = openRes?.ok ? await openRes.json().catch(() => null) as any : null;
      if (isSAnimeMediaUrl(opened?.hd)) directHD = opened.hd;
      if (isSAnimeMediaUrl(opened?.sd)) directSD = opened.sd;
    } catch {}

    if (!directHD) directHD = `https://server.sanime.net/Video/${bestId}/${ep}.mp4`;
    if (!directSD) directSD = `https://server.sanime.net/Video/${bestId}/${ep}SD.mp4`;

    const sanimeProxyParams = `&ua=${encodeURIComponent(SANIME_UA)}`;
    const proxiedHD = `/api/anime/video-proxy?url=${encodeURIComponent(directHD)}&ref=${encodeURIComponent(SANIME_REF)}${sanimeProxyParams}`;
    const proxiedSD = `/api/anime/video-proxy?url=${encodeURIComponent(directSD)}&ref=${encodeURIComponent(SANIME_REF)}${sanimeProxyParams}`;

    out.push({
      name: "SAnime · FHD", url: directHD, quality: "FHD", qualityRank: 14,
      site: "sanime", directUrl: proxiedHD, directType: "mp4",
      headers: { Referer: SANIME_REF, "User-Agent": SANIME_UA }, corsOk: false,
    });
    out.push({
      name: "SAnime · HD", url: directSD, quality: "HD", qualityRank: 9,
      site: "sanime", directUrl: proxiedSD, directType: "mp4",
      headers: { Referer: SANIME_REF, "User-Agent": SANIME_UA }, corsOk: false,
    });

    console.log(`[SAnime] id=${bestId} ep${ep} → ${out.length} sources (match=${bestScore.toFixed(2)}, hd=${directHD})`);
    if (out.length) _sanimeCacheMap.set(ck, { sources: out, ts: Date.now() });
  } catch (e: any) {
    console.warn("[SAnime]", e?.message);
  }
  return out;
}

/** Share one upstream SA lookup between stream, picker and download requests. */
async function getSAnimeSources(
  title: string,
  english: string | null,
  ep: number,
  variants: string[] = [],
  availabilityOnly = false,
  catalogHint?: CatalogEpisodeHint | null,
  signal?: AbortSignal,
): Promise<UnifiedSource[]> {
  return getSAnimeSourcesUncached(title, english, ep, variants, availabilityOnly, catalogHint, signal);
}

// ════════════════════════════════════════════════════════════════════
//  APPS-ANIME.COM scraper  (Arabic anime — مدبلج عربي)
//
//  Infrastructure:
//    apps-anime.com         ← SSR Node.js (Cloudflare)
//    apps-player.com/...API/ ← PHP API (authenticated — skip)
//    AgentsAndCookies/getData.php ← OPEN — returns OK.ru cookies
//
//  Flow:
//    1. GET apps-anime.com/search?q={title} → /anime/{slug}-{id}
//    2. GET /anime/{slug}-{id} → episode link list
//    3. GET /episode/{slug}-{id}-{ep} → ok.ru/video/{id} IDs
//    4. extractOkRuVideo(id) → direct MP4 URLs (with cookies)
// ════════════════════════════════════════════════════════════════════

const APPS_ANIME_BASE = "https://apps-anime.com";
const APPS_ANIME_API_BASE = "https://apps-player.com/Anime_Cartoon_Full/API/";

// OK.ru credentials cache (7h TTL — endpoint is open, no auth needed)
interface OkRuCreds { cookie: string; agent: string; ts: number }
let _okRuCredsCache: OkRuCreds | null = null;
const OKRU_CREDS_TTL = 7 * 60 * 60_000;

async function getOkRuCreds(): Promise<{ cookie: string; agent: string } | null> {
  const now = Date.now();
  if (_okRuCredsCache && now - _okRuCredsCache.ts < OKRU_CREDS_TTL) {
    return { cookie: _okRuCredsCache.cookie, agent: _okRuCredsCache.agent };
  }
  try {
    const r = await fetch(`${APPS_ANIME_API_BASE}AgentsAndCookies/getData.php`, {
      headers: { "User-Agent": BROWSER_UA, Accept: "application/json, */*" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const data = await r.json() as { oKru_Agent?: string; okRu_Cookie?: string };
    if (!data.okRu_Cookie) return null;
    _okRuCredsCache = {
      cookie: data.okRu_Cookie,
      agent:  data.oKru_Agent || BROWSER_UA,
      ts: now,
    };
    console.log("[AppsAnime] OK.ru cookies refreshed ✓");
    return { cookie: _okRuCredsCache.cookie, agent: _okRuCredsCache.agent };
  } catch (e: any) {
    console.warn("[AppsAnime] getOkRuCreds failed:", e?.message);
    return null;
  }
}

// Rank a CDN host the way ok.ru-direct-resolver does: okcdn.ru first, then
// generic hosts, then vkuser.net mirrors last (historically least reliable).
function okRuHostRank(host: string): number {
  if (host.includes("okcdn.ru")) return 0;
  if (host.includes("vkuser.net")) return 2;
  return 1;
}

// Try opening an HLS master playlist across every known mirror host in
// parallel and keep whichever responds first with a valid #EXTM3U body.
// This is the ok.ru-direct-resolver technique: a single primary host can be
// geo/IP-blocked while a mirror still works, so racing them beats picking one.
async function okRuOpenHlsMaster(
  masterUrl: string,
  mirrorHosts: string[],
  hdrs: Record<string, string>,
): Promise<{ url: string; body: string } | null> {
  let primaryHost = "";
  try { primaryHost = new URL(masterUrl).host; } catch { return null; }

  const hosts = Array.from(new Set([primaryHost, ...mirrorHosts]))
    .sort((a, b) => okRuHostRank(a) - okRuHostRank(b));

  const attempts = hosts.map(async (host) => {
    let candidate = masterUrl;
    try {
      const u = new URL(masterUrl);
      u.host = host;
      candidate = u.toString();
    } catch { /* keep original */ }
    const r = await fetch(candidate, {
      headers: hdrs,
      signal: AbortSignal.timeout(4000),
      redirect: "follow",
    });
    if (!r.ok) throw new Error(`${host} -> ${r.status}`);
    const body = await r.text();
    if (!body.startsWith("#EXTM3U")) throw new Error(`${host} -> not m3u8`);
    return { url: candidate, body };
  });

  try {
    return await Promise.any(attempts);
  } catch {
    return null;
  }
}

// Parse #EXT-X-STREAM-INF lines into per-quality variant entries.
function okRuQualitiesFromMaster(masterUrl: string, body: string): Array<{ name: string; url: string }> {
  const lines = body.split(/\r?\n/);
  const out: Array<{ name: string; url: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith("#EXT-X-STREAM-INF")) continue;
    const next = lines[i + 1]?.trim();
    if (!next || next.startsWith("#")) continue;
    const res = line.match(/RESOLUTION=\d+x(\d+)/)?.[1];
    const variantUrl = /^https?:\/\//.test(next) ? next : new URL(next, masterUrl).toString();
    out.push({ name: res ? `${res}p` : "auto", url: variantUrl });
  }
  return out;
}

// Extract OK.ru video direct URLs using cookies from the open endpoint.
// Returns MP4 entries (as before) plus, when available, an HLS master
// playlist entry (type "hls") found by racing mirror CDN hosts — mirrors the
// approach from https://github.com/sharoon7171/ok.ru-direct-resolver.
async function extractOkRuVideo(
  videoId: string,
): Promise<Array<{ name: string; url: string; type?: "mp4" | "hls" }>> {
  const creds = await getOkRuCreds();
  const embedUrl = `https://ok.ru/videoembed/${videoId}`;
  const hdrs: Record<string, string> = {
    "User-Agent":      creds?.agent || BROWSER_UA,
    Referer:           "https://ok.ru/",
    Origin:            "https://ok.ru",
    Accept:            "text/html,application/xhtml+xml,*/*;q=0.9",
    "Accept-Language": "ar,en;q=0.9",
  };
  if (creds?.cookie) hdrs["Cookie"] = creds.cookie;

  try {
    const r = await fetch(embedUrl, {
      headers: hdrs,
      signal: AbortSignal.timeout(12000),
      redirect: "follow",
    });
    if (!r.ok) return [];
    const html = await r.text();

    // data-options attribute contains JSON with flashvars.metadata.videos
    const m = html.match(/data-options=["']([^"']{20,})["']/);
    if (!m) return [];
    const raw = m[1]
      .replace(/&quot;/g, '"')
      .replace(/&#34;/g, '"')
      .replace(/&amp;/g, "&");
    let options: { flashvars?: { metadata?: string } };
    try { options = JSON.parse(raw); } catch { return []; }

    let metadata: {
      videos?: Array<{ name: string; url: string }>;
      hlsManifestUrl?: string;
      ondemandHls?: string;
      failoverHosts?: string[];
    } = {};
    try {
      metadata = JSON.parse(options.flashvars?.metadata || "{}");
    } catch { return []; }

    const mp4s = (metadata.videos || []).filter(v => v.url?.startsWith("http"));
    const results: Array<{ name: string; url: string; type?: "mp4" | "hls" }> =
      mp4s.map(v => ({ ...v, type: "mp4" as const }));

    const masterUrl = metadata.hlsManifestUrl || metadata.ondemandHls;
    if (masterUrl) {
      const mirrorHosts: string[] = [];
      for (const v of metadata.videos || []) {
        try { mirrorHosts.push(new URL(v.url).host); } catch { /* skip */ }
      }
      for (const h of metadata.failoverHosts || []) mirrorHosts.push(h);

      const master = await okRuOpenHlsMaster(masterUrl, mirrorHosts, hdrs);
      if (master) {
        // Master playlist itself (adaptive — let the HLS player pick quality)
        results.push({ name: "auto", url: master.url, type: "hls" });
        // Individual quality variants, in case a caller wants one directly
        for (const q of okRuQualitiesFromMaster(master.url, master.body)) {
          results.push({ ...q, type: "hls" });
        }
      }
    }

    return results;
  } catch { return []; }
}

const appsAnimeSrcCache = new Map<string, { sources: UnifiedSource[]; ts: number }>();

async function getAppsAnimeSources(
  title: string,
  english: string | null,
  ep: number,
): Promise<UnifiedSource[]> {
  const ck = `appsanim:${(title + "|" + (english || "")).toLowerCase()}:${ep}`;
  const hit = appsAnimeSrcCache.get(ck);
  if (hit && Date.now() - hit.ts < SRC_TTL) return hit.sources;

  // Helper: fetch with cfProxy fallback then plain fetch (always checks for CF block)
  async function fetchHtml(url: string, ref: string, ms = 14000): Promise<string | null> {
    let h = await cfProxyGet(url, ref, ms);
    if (h && h.length > 200 && !isCloudflareBlock(h)) return h;
    try {
      const r = await fetch(url, {
        headers: { ...BASE_HDRS, Referer: ref },
        signal: AbortSignal.timeout(Math.min(ms, 12000)),
        redirect: "follow",
      });
      if (r.ok) {
        const t = await r.text();
        if (t.length > 200 && !isCloudflareBlock(t)) return t;
      }
    } catch { /* fall through */ }
    return null;
  }

  try {
    // 1. Search — prefer English title for better match; Arabic title as fallback
    const queries = [english, title].filter(Boolean) as string[];
    let animeUrl: string | null = null;

    for (const q of queries) {
      const searchUrl = `${APPS_ANIME_BASE}/search?q=${encodeURIComponent(q)}`;
      const searchHtml = await fetchHtml(searchUrl, `${APPS_ANIME_BASE}/`);
      if (!searchHtml) continue;

      // Collect all /anime/{slug} links then pick best similarity match
      const candidates: Array<{ url: string; slug: string }> = [];
      for (const m of searchHtml.matchAll(/href=["'](\/anime\/[^"'?#]+)["']/g)) {
        const path = m[1];
        if (path.includes("/page/") || path.includes("/category/")) continue;
        candidates.push({ url: `${APPS_ANIME_BASE}${path}`, slug: path });
      }

      // Score each candidate against title/english using existing similarity()
      const queries2 = [english, title].filter(Boolean) as string[];
      let bestScore = 0;
      for (const c of candidates) {
        // Slug often contains romanized title; strip the 8-char ID suffix
        const slugText = decodeURIComponent(c.slug.replace(/^\/anime\//, "").replace(/-[A-Za-z0-9]{8}$/, "")).replace(/-/g, " ");
        const score = Math.max(...queries2.map(q2 => similarity(slugText, q2)));
        if (score > bestScore) { bestScore = score; animeUrl = c.url; }
      }
      // Require at least a weak match (0.3) to avoid totally wrong series
      if (bestScore < 0.3) animeUrl = null;
      if (animeUrl) break;
    }
    if (!animeUrl) return [];

    // 2. Fetch anime page → episode list
    const animeHtml = await fetchHtml(animeUrl, `${APPS_ANIME_BASE}/search?q=`);
    if (!animeHtml) return [];

    const epLinks: string[] = [];
    for (const m of animeHtml.matchAll(/href=["'](\/episode\/[^"'?#]+)["']/g)) {
      const u = `${APPS_ANIME_BASE}${m[1]}`;
      if (!epLinks.includes(u)) epLinks.push(u);
    }
    if (!epLinks.length) return [];

    // Extract episode number from slug deterministically — no unsafe index fallback
    function extractEpNum(u: string): number | null {
      const seg = decodeURIComponent(u.split("/").pop() || "");
      // Pattern: ends with -{N} where N is the episode number
      const m2 = seg.match(/-(\d+)$/);
      return m2 ? parseInt(m2[1], 10) : null;
    }

    const targetEpUrl = epLinks.find(u => extractEpNum(u) === ep) ?? null;
    if (!targetEpUrl) {
      console.warn(`[AppsAnime] ep ${ep} not found in list (found: ${epLinks.map(u => extractEpNum(u)).join(",")})`);
      return [];
    }

    // 3. Fetch episode page → OK.ru video IDs
    const epHtml = await fetchHtml(targetEpUrl, animeUrl);
    if (!epHtml) return [];

    const okIds: string[] = [];
    for (const m of epHtml.matchAll(/ok\.ru\/(?:video|videoembed)\/(\d+)/g)) {
      if (!okIds.includes(m[1])) okIds.push(m[1]);
    }
    if (!okIds.length) return [];

    // 4. Extract direct video URLs for each ID (max 3 concurrent)
    const sources: UnifiedSource[] = [];
    await Promise.allSettled(okIds.slice(0, 3).map(async (id) => {
      const videos = await extractOkRuVideo(id);
      for (const v of videos) {
        if (v.type === "hls") continue; // this caller only builds mp4 video-proxy URLs
        const embedUrl = `https://ok.ru/videoembed/${id}`;
        const name = v.name || "";
        const qual =
          name.includes("1080") ? "FHD" :
          name.includes("720")  ? "HD"  :
          name.includes("480")  ? "SD"  : "SD";
        const rank =
          name.includes("1080") ? 22 :
          name.includes("720")  ? 16 :
          name.includes("480")  ? 8  : 5;
        sources.push({
          name:        `أبس أنمي · ${name || "OK.ru"}`,
          url:         embedUrl,
          quality:     qual,
          qualityRank: rank,
          site:        "appsanime",
          directUrl:   `/api/anime/video-proxy?url=${encodeURIComponent(v.url)}&ref=${encodeURIComponent(embedUrl)}`,
          directType:  "mp4",
        });
      }
    }));

    console.log(`[AppsAnime] "${english || title}" ep${ep} → ${sources.length} sources`);
    if (sources.length) appsAnimeSrcCache.set(ck, { sources, ts: Date.now() });
    return sources;
  } catch (e: any) {
    console.warn("[AppsAnime]", e?.message);
    return [];
  }
}

// ── Availability-only quality classifier ─────────────────────────────
// Never expose a playable URL during the picker availability pass.
// Prefer explicit quality labels over provider-specific numeric ranks:
// several providers use rank 11 for both FHD and HD.
function sourceCheckQuality(s: any): { quality: "1080p" | "720p" | "480p" | "360p" | "unknown"; qualityRank: number } {
  return classifySourceQuality(s);
}

// ════════════════════════════════════════════════════════════════════
//  sources-stream  SSE endpoint — runs all scrapers in parallel
//  Streams sources as found (keeps proxy alive), sends [DONE] at end
//  Clients can render availability rows as they arrive; check rows contain no
//  playable URL and fetch-source remains the click-time playback authority.
// ════════════════════════════════════════════════════════════════════
router.get("/anime/sources-stream", scraperQueueMiddleware, async (req, res) => {
  const title     = ((req.query.title   as string) || "").trim();
  const english   = ((req.query.english as string) || "").trim() || null;
  const ep        = parseInt((req.query.ep    as string) || "1");
  let anilistId = parseInt((req.query.anilistId as string) || (req.query.anime as string) || "0") || undefined;
  const anslayerId = parseInt((req.query.anslayerId as string) || "0") || undefined;
  const awAnimeId = String(req.query.awAnimeId || "").trim() || undefined;
  const anifoxId = String(req.query.anifoxId || "").trim() || undefined;
  // Latest-episode links may carry the AnimeSlayer id in `anime` while also
  // forwarding it as `anilistId`. Do not pass that catalog id to AniList-based
  // providers; let the title resolver find a verified AniList id instead.
  if (anilistId && anslayerId && anilistId === anslayerId) anilistId = undefined;
  // Latest-episode links may carry the AnimeSlayer id in `anime` while also
  // forwarding it as `anilistId`. Treat that equal pair as unresolved rather
  // than sending an AnimeSlayer id to AniList-based providers.
  if (anilistId && anslayerId && anilistId === anslayerId) anilistId = undefined;
  const format    = ((req.query.format  as string) || "").trim().toUpperCase();
  const isMovie   = format === "MOVIE" || format === "MOVIE_SHORT";
  const checkOnly = String(req.query.mode || "").toLowerCase() === "check";
  const fromLatest = String(req.query.fromLatest || "") === "1";
  const latestSource = String(req.query.latestSource || "").trim().toLowerCase();
  const sourceCheckTrace = readPlaybackTrace(req.query.trace);
  const sourceCheckStartedAt = Date.now();
  tracePlayback(
    sourceCheckTrace,
    "sources-stream",
    checkOnly ? "check_request" : "request",
    "availability",
  );

  // Multi-criteria matching context (enriched from client)
  const reqYear     = parseInt((req.query.year     as string) || "0") || null;
  const reqNative   = ((req.query.native   as string) || "").trim() || null;
  const reqTotalEps = parseInt((req.query.episodes as string) || "0") || null;
  const titleAr     = ((req.query.titleAr  as string) || "").trim() || null;
  let titleVariants: string[] = [];
  try {
    const rawTitles = req.query.titles as string;
    const parsed = rawTitles ? JSON.parse(rawTitles) : [];
    if (Array.isArray(parsed)) {
      titleVariants = parsed.filter((value): value is string =>
        typeof value === "string" && value.trim().length > 0
      ).map(value => value.trim()).slice(0, 20);
    }
  } catch { /* malformed optional title list — keep the primary fields */ }
  const requestedSeason = Number.parseInt(String(req.query.season || ""), 10);
  const seasonNum = Number.isInteger(requestedSeason) && requestedSeason > 0
    ? requestedSeason
    : extractSeasonNum(title) ?? extractSeasonNum(english || "") ?? null;

  const matchCtx: MatchCtx = {
    romaji: title, english, native: reqNative,
    year: reqYear, totalEps: reqTotalEps,
    seasonNum, isMovie, scraper: "",
  };

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  // globalSeen: cross-scraper dedup used ONLY in sendSrc (not shared with extractAndCollect)
  const globalSeen = new Set<string>();
  // Availability rows are streamed as verified sources arrive. Keep the
  // aggregate count so the picker can show the real number of mirrors per
  // provider/quality instead of a guessed server card.
  const checkRows = new Map<string, { count: number; site: string; quality: string; qualityRank: number; name: string; label?: string }>();
  // Avoid inflating serverCount when a provider repeats the same mirror URL.
  const checkSeen = new Set<string>();
  const checkTracedSites = new Set<string>();
  let checkFirstRowLogged = false;
  let closed = false;
  let availabilityDeadlineReached = false;
  const availabilityProviderTimeouts = new Set<string>();
  const activeAvailabilityControllers = new Set<AbortController>();
  const abortActiveAvailabilityRequests = () => {
    for (const controller of activeAvailabilityControllers) controller.abort();
  };
  // A GET request can emit req.close as soon as its request body is complete,
  // while this SSE response is still streaming. Only treat an unfinished
  // response close as a client disconnect; otherwise later providers are
  // incorrectly suppressed after the first fast scraper returns.
  res.on("close", () => {
    if (!res.writableEnded) {
      closed = true;
      abortActiveAvailabilityRequests();
    }
  });

  // Catalog lookups run once per request and are shared by both phases:
  // availability can advertise a known page immediately, while extraction
  // receives the provider's stable id and skips its title-wide search.
  const catalogLookupInput = {
    title,
    english,
    titleAr,
    variants: titleVariants,
    episode: ep,
    season: seasonNum,
    providerTitleId: anslayerId,
    providerTitleIds: { anifox: anifoxId },
  };
  const catalogHintFor = (provider: "animeify" | "anslayer" | "sanime" | "anifox") =>
    getSourceCatalogHint(provider, {
      ...catalogLookupInput,
      providerTitleId:
        provider === "anslayer"
          ? anslayerId
          : provider === "anifox"
            ? anifoxId
            : undefined,
    }).catch(() => null);

  async function useCatalogAvailability(
    provider: "animeify" | "anslayer" | "sanime" | "anifox",
    fallback: (hint: CatalogEpisodeHint | null) => Promise<unknown>,
    allowCatalogServers = true,
  ): Promise<void> {
    if (TEMPORARILY_DISABLED_SOURCE_SITES.has(provider)) return;
    const cacheSite = provider === "sanime" ? "sanime-v2"
      : provider === "anslayer" ? "anslayer-v2"
      : provider;
    const cacheAnimeIdentity = anilistId || anslayerId || `${reqYear || ""}:${reqTotalEps || ""}`;
    const providerCacheKey = makeSourceCacheKey(cacheSite, title, ep, cacheAnimeIdentity);
    const availabilityHit = getSourceAvailabilityCache<UnifiedSource>(providerCacheKey);
    if (availabilityHit?.length) {
      await emitAvailability(availabilityHit);
      return;
    }

    const hint = await Promise.race([
      catalogHintFor(provider),
      new Promise<CatalogEpisodeHint | null>(resolve => setTimeout(() => resolve(null), 2200)),
    ]);
    if (allowCatalogServers && hint?.servers.length) {
      for (const server of hint.servers) {
        sendCheckSrc({
          name: `${provider} · ${server.server_name || server.server_key || "server"}`,
          url: server.page_url,
          quality: server.quality || "HD",
          qualityRank: catalogQualityRank(server.quality),
          site: provider,
          verified: true,
        } as UnifiedSource);
      }
      return;
    }
    await fallback(hint);
  }

  const needsAniListResolution = Boolean(
    !closed &&
    title &&
    (!anilistId || anilistId <= 0 || (fromLatest && latestSource === "anslayer"))
  );
  const aniListIdResolution = needsAniListResolution
    ? Promise.race([
        resolveAniListIdForSource(title, english, titleVariants, titleAr),
        new Promise<number | undefined>(resolve => setTimeout(() => resolve(anilistId), 2500)),
      ]).then(resolvedByTitle => {
        if (resolvedByTitle) anilistId = resolvedByTitle;
        tracePlayback(
          sourceCheckTrace,
          "sources-stream",
          "anilist_resolution",
          "anilist",
          Date.now() - sourceCheckStartedAt,
          `found=${Boolean(resolvedByTitle)}`,
        );
        return anilistId;
      }).catch(() => anilistId)
    : Promise.resolve(anilistId);
  if (!checkOnly && needsAniListResolution) {
    anilistId = await aniListIdResolution;
  }

  // Keepalive: send SSE comment every 5 s to prevent proxy timeout
  const keepalive = setInterval(() => {
    if (!closed) res.write(": keepalive\n\n");
  }, 5000);

  function sendCheckSrc(s: UnifiedSource) {
    if (closed || availabilityDeadlineReached) return;
    const site = String((s as any).site || "").trim();
    if (!site || TEMPORARILY_DISABLED_SOURCE_SITES.has(site.toLowerCase())) return;
    const q = sourceCheckQuality(s);
    if (q.quality === "unknown") return;
    const mirrorKey = `${site}|${s.directUrl || s.url || s.name || s.label || ""}|${q.quality}`;
    if (checkSeen.has(mirrorKey)) return;
    checkSeen.add(mirrorKey);
    // One metadata-only row per provider/quality. `available` means the
    // provider reports an episode/page candidate, not that playback was tested.
    // The playable URL remains server-side in check mode.
    const key = `${site}|${q.quality}`;
    const previous = checkRows.get(key);
    const row = {
      site,
      name: (s as any).name || (s as any).label || site,
      label: (s as any).label,
      quality: q.quality,
      qualityRank: Math.max(q.qualityRank, previous?.qualityRank || 0),
      available: true,
      verified: false,
      availabilityOnly: true,
      playable: false,
      serverCount: (previous?.count || 0) + 1,
      checkOnly: true,
    };
    checkRows.set(key, { ...row, count: row.serverCount });
    res.write(`data: ${JSON.stringify(row)}\n\n`);
    (res as any).flush?.();
    if (!checkFirstRowLogged) {
      checkFirstRowLogged = true;
      tracePlayback(
        sourceCheckTrace,
        "sources-stream",
        "first_row",
        site,
        Date.now() - sourceCheckStartedAt,
        `quality=${q.quality}`,
      );
    }
    if (!checkTracedSites.has(site)) {
      checkTracedSites.add(site);
      tracePlayback(
        sourceCheckTrace,
        "sources-stream",
        "provider_first_row",
        site,
        Date.now() - sourceCheckStartedAt,
        `quality=${q.quality}`,
      );
    }
  }

  // Availability mode may inspect bounded HLS manifests and child playlists.
  // It never requests media segments or downloads video.
  const availabilityJobs = new Set<Promise<void>>();
  const AVAILABILITY_MANIFEST_TIMEOUT_MS = 2500;

  function getAvailabilityManifestTarget(s: UnifiedSource): { url: string; referer: string } | null {
    const raw = String(s.directUrl || s.url || "");
    if (!raw) return null;
    let target = raw;
    let referer = s.headers?.Referer || s.headers?.referer || "";
    if (raw.startsWith("/api/")) {
      try {
        const parsed = new URL(`http://availability.local${raw}`);
        target = parsed.searchParams.get("url") || "";
        const proxyReferer = parsed.searchParams.get("ref") || "";
        if (proxyReferer) referer = isEncrypted(proxyReferer) ? decryptParam(proxyReferer) : proxyReferer;
        if (isEncrypted(target)) target = decryptParam(target);
      } catch { return null; }
    }
    if (!/^https?:\/\//i.test(target) || !/\.m3u8(?:[?#]|$)/i.test(target)) return null;
    if (!referer && /^https?:\/\//i.test(s.url || "")) referer = s.url;
    return { url: target, referer };
  }

  async function readAvailabilityManifest(target: { url: string; referer: string }) {
    return inspectHlsAvailability(target.url, target.referer, {
      timeoutMs: AVAILABILITY_MANIFEST_TIMEOUT_MS,
    });
  }

  async function emitAvailability(srcs: UnifiedSource[]): Promise<UnifiedSource[]> {
    const emittedRows: UnifiedSource[] = [];
    let cursor = 0;
    const worker = async () => {
      while (cursor < srcs.length) {
        const source = srcs[cursor++];
        const site = String((source as any).site || "");
        // Only inspect remote HLS manifests during check mode for anineko (multi-quality master).
        if (site === "anineko") {
          const target = getAvailabilityManifestTarget(source);
          if (target) {
            const inspection = await readAvailabilityManifest(target);
            if (inspection.state === "dead") continue;
            if (inspection.isMaster) {
              const variants = inspection.variants.filter(variant => variant.state !== "dead");
              if (!variants.length) continue;
              for (const variant of variants) {
                const row = {
                  ...source,
                  quality: variant.quality,
                  qualityRank: variant.qualityRank,
                  label: `${site || "Source"} · ${variant.quality}`,
                };
                emittedRows.push(row);
                sendCheckSrc(row);
              }
              continue;
            }
          }
        }
        emittedRows.push(source);
        sendCheckSrc(source);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(4, srcs.length) }, () => worker()),
    );
    return emittedRows;
  }

  function scheduleAvailability(srcs: UnifiedSource[]): void {
    const job = emitAvailability(srcs);
    availabilityJobs.add(job);
    void job.finally(() => availabilityJobs.delete(job));
  }

  function sendSrc(s: UnifiedSource) {
    if (closed) return;
    if (checkOnly) { sendCheckSrc(s); return; }
    if (!s.directUrl && !s.isEmbed) return;
    // iframe policy: only mega.nz and vidmoly allowed as sandboxed embed
    if (s.isEmbed) {
      const eu = (s.directUrl || s.url).toLowerCase();
      if (!eu.includes("mega.nz") && !eu.includes("mega.co.nz") && !VIDMOLY_HOSTS.some(h => eu.includes(h)) && !HIDDEN_RESOLVE_EMBED_HOSTS.some(h => eu.includes(h)) && !HIDDEN_RESOLVE_EMBED_SITES.includes(s.site || "")) return;
    }
    const checkUrl = s.directUrl || s.url;
    const isOwnProxy = checkUrl.startsWith("/api/");
    if (!s.isEmbed && !isOwnProxy && DEAD_FILE_HOSTS.some(h => checkUrl.toLowerCase().includes(h))) return;
    const key = checkUrl.includes("workers.dev")
      ? "cdn:" + checkUrl.replace(/^https?:\/\/[^/]+/, "")
      : checkUrl;
    if (globalSeen.has(key)) return;
    globalSeen.add(key);

    /* استخراج Referer/Origin من رابط الـ proxy (ref= param) وتضمينهم في الاستجابة.
       هذا يتيح للعميل (ExoPlayer/AVPlayer) إرسال الـ headers الصحيحة مباشرةً للـ CDN
       حتى لو لم يكن هناك proxy يمر عبر الخادم. */
    let derivedHeaders = s.headers;
    if (!derivedHeaders && s.directUrl) {
      try {
        const proxyUrl = s.directUrl.startsWith("/") ? `http://x.com${s.directUrl}` : s.directUrl;
        const pu = new URL(proxyUrl);
        const ref = pu.searchParams.get("ref");
        if (ref) {
          let origin = "";
          try { origin = new URL(ref).origin; } catch {}
          derivedHeaders = origin ? { Referer: ref, Origin: origin } : { Referer: ref };
        }
      } catch { /* ignore */ }
    }

    // corsOk=true (e.g. kawaii CDN): نُرسل directUrl خاماً بدون تشفير حتى يتعرّف عليه RiftPlayer
    // ويُطبّق referrerPolicy="no-referrer" الصحيح — التشفير يُعيق الكشف ويُفشل التشغيل صامتاً
    const toSend: UnifiedSource = {
      ...s,
      directUrl: s.directUrl
        ? (s.corsOk ? s.directUrl : encryptProxyUrl(s.directUrl))
        : s.directUrl,
      ...(derivedHeaders ? { headers: derivedHeaders } : {}),
    };
    res.write(`data: ${JSON.stringify(toSend)}\n\n`);
  }

  function rememberAvailabilityRows(cacheKey: string, site: string, sources: UnifiedSource[]): void {
    const seen = new Set<string>();
    const rows: UnifiedSource[] = [];
    for (const source of sources) {
      const normalized = sourceCheckQuality(source);
      if (normalized.quality === "unknown") continue;
      const provider = String(source.site || site);
      const key = `${provider}|${normalized.quality}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        name: source.name || `${provider} · ${normalized.quality}`,
        url: "",
        quality: normalized.quality,
        qualityRank: normalized.qualityRank,
        site: provider,
        verified: true,
      });
    }
    setSourceAvailabilityCache(cacheKey, rows);
  }

  // The normal playback stream keeps its existing 45s ceiling. Availability
  // gets a queue-derived deadline below and must report partial scans clearly.
  let forceClose: ReturnType<typeof setTimeout> | undefined;
  const scheduleForceClose = (timeoutMs: number) => {
    if (forceClose) clearTimeout(forceClose);
    forceClose = setTimeout(() => {
      if (closed) return;
      if (checkOnly) {
        availabilityDeadlineReached = true;
        abortActiveAvailabilityRequests();
        res.write("data: [INCOMPLETE]\n\n");
      }
      clearInterval(keepalive);
      closed = true;
      res.write("data: [DONE]\n\n");
      res.end();
    }, timeoutMs);
  };
  scheduleForceClose(checkOnly ? 95_000 : 45_000);

  try {
    const SCRAPER_MS = checkOnly ? 11000 : 14000;
    const EXTRACT_MS = checkOnly ? 5000 : 12000;
    const race = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<T>(resolve => {
        timer = setTimeout(() => resolve(fallback), ms);
      });
      return Promise.race([p, deadline]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    };
    async function scrapeAvailabilityWithDeadline(
      site: string,
      scrape: (signal: AbortSignal) => Promise<UnifiedSource[]>,
      timeoutMs: number,
    ): Promise<UnifiedSource[]> {
      const controller = new AbortController();
      activeAvailabilityControllers.add(controller);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      const aborted = new Promise<UnifiedSource[]>(resolve => {
        controller.signal.addEventListener("abort", () => resolve([]), { once: true });
      });
      try {
        const work = Promise.resolve().then(() => scrape(controller.signal));
        const deadline = new Promise<UnifiedSource[]>(resolve => {
          timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
            resolve([]);
          }, timeoutMs);
        });
        const result = await Promise.race([work, aborted, deadline]);
        if (timedOut) {
          availabilityProviderTimeouts.add(site);
          logger.warn(
            { provider: site, timeout_ms: timeoutMs },
            "source availability provider timed out",
          );
          tracePlayback(
            sourceCheckTrace,
            "sources-stream",
            "provider_deadline",
            site,
            Date.now() - sourceCheckStartedAt,
            `timeout_ms=${timeoutMs}`,
          );
        }
        return result;
      } finally {
        if (timer) clearTimeout(timer);
        if (!controller.signal.aborted) controller.abort();
        activeAvailabilityControllers.delete(controller);
      }
    }

    // ── مساعد: probe سريع للمصادر عبر proxy الداخلي ──
    const PORT_NUM = parseInt(String(process.env.PORT || 5000), 10);
    async function probeOwnProxy(s: UnifiedSource): Promise<boolean> {
      const cu = s.directUrl || s.url;
      if (!cu.startsWith("/api/")) return true; // روابط خارجية: نثق بها
      // hls-proxy/seg-proxy: لا نختبرها (مانيفيست HLS معقد) — نثق بها
      if (cu.includes("/hls-proxy") || cu.includes("/seg-proxy")) return true;
      // video-proxy: اختبر رابط الهدف الفعلي — HEAD أولاً ثم GET-Range كـ fallback
      // بعض CDNs ترفض HEAD بـ 403/405 لكن تعمل مع GET — لا نحذف المصدر عند فشل HEAD
      if (cu.includes("/video-proxy")) {
        try {
          const params = new URL("http://x" + cu).searchParams;
          let targetUrl = params.get("url") || "";
          const ref = params.get("ref") || "";
          if (!targetUrl) return false;
          if (isEncrypted(targetUrl)) targetUrl = decryptParam(targetUrl);
          if (!targetUrl.startsWith("http")) return false;
          const commonHdrs = {
            Referer: ref && isEncrypted(ref) ? decryptParam(ref) : (ref || ""),
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          };
          const headRes = await fetch(targetUrl, {
            method: "HEAD", headers: commonHdrs, redirect: "follow",
            signal: AbortSignal.timeout(4_000),
          });
          if (headRes.ok) return true;
          // HEAD أعاد 403/405/501 — قد يكون CDN لا يدعم HEAD (false negative)
          // جرّب GET-Range للتأكد
          if (headRes.status === 403 || headRes.status === 405 || headRes.status === 501) {
            const getRes = await fetch(targetUrl, {
              method: "GET", headers: { ...commonHdrs, Range: "bytes=0-0" }, redirect: "follow",
              signal: AbortSignal.timeout(5_000),
            });
            // 200/206 = حي؛ 416 = CDN يعمل لكن رفض range (يعني الرابط حي)
            return getRes.status === 200 || getRes.status === 206 || getRes.status === 416;
          }
          return false;
        } catch { return false; }
      }
      const localUrl = `http://127.0.0.1:${PORT_NUM}${cu}`;
      try {
        const pr = await fetch(localUrl, { signal: AbortSignal.timeout(3_000) });
        return pr.ok;
      } catch { return false; }
    }

    async function probeHttpResource(url: string, referer?: string): Promise<boolean> {
      if (!/^https?:\/\//i.test(url)) return false;
      const headers: Record<string, string> = {
        "User-Agent": BROWSER_UA,
        Accept: "*/*",
        ...(referer ? { Referer: referer } : {}),
      };
      try {
        const head = await fetch(url, { method: "HEAD", headers, redirect: "follow", signal: AbortSignal.timeout(4_000) });
        if (head.ok) return true;
        if (![403, 405, 416, 429, 501].includes(head.status)) return false;
      } catch {}
      try {
        const ranged = await fetch(url, { method: "GET", headers: { ...headers, Range: "bytes=0-1" }, redirect: "follow", signal: AbortSignal.timeout(5_000) });
        return ranged.status === 200 || ranged.status === 206 || ranged.status === 416;
      } catch { return false; }
    }

    async function probeVerifiedSource(s: UnifiedSource): Promise<boolean> {
      const raw = s.directUrl || s.url;
      if (!raw) return false;
      const referer = s.headers?.Referer || s.url || "https://anime-nova.local/";
      try {
        if (raw.startsWith("/api/")) {
          if (raw.includes("/hls-proxy")) {
            const params = new URL("http://x" + raw).searchParams;
            let target = params.get("url") || "";
            if (isEncrypted(target)) target = decryptParam(target);
            const ref = params.get("ref") || referer;
            const rawMk = params.get("mk") || "";
            const mk = rawMk ? (isEncrypted(rawMk) ? decryptParam(rawMk) : rawMk) : undefined;
            if (!target.startsWith("http")) return false;
            return await Promise.race([
              probeHlsManifest(target, isEncrypted(ref) ? decryptParam(ref) : ref, mk),
              new Promise<boolean>(resolve => setTimeout(() => resolve(false), 7_000)),
            ]);
          }
          return await probeOwnProxy(s);
        }
        if (/(?:\.m3u8(?:[?#]|$)|\/hls(?:\/|$)|\/playlist(?:\/|$))/i.test(raw)) {
          return await Promise.race([
            probeHlsManifest(raw, referer),
            new Promise<boolean>(resolve => setTimeout(() => resolve(false), 7_000)),
          ]);
        }
        return await probeHttpResource(raw, referer);
      } catch { return false; }
    }

    async function verifyPlayableSources(srcs: UnifiedSource[]): Promise<UnifiedSource[]> {
      const candidates = srcs.slice(0, 8);
      const results = await Promise.allSettled(
        candidates.map(async s => ({
          s,
          ok: await Promise.race([
            probeVerifiedSource(s),
            new Promise<boolean>(resolve => setTimeout(() => resolve(false), 3800)),
          ]),
        }))
      );
      return results
        .filter((r): r is PromiseFulfilledResult<{ s: UnifiedSource; ok: boolean }> => r.status === "fulfilled")
        .filter(r => r.value.ok)
        .map(r => r.value.s);
    }

    async function probeAndFilter(srcs: UnifiedSource[]): Promise<UnifiedSource[]> {
      return verifyPlayableSources(srcs);
    }

    // مواقع ذات CDN token قصير الأجل — بياناتها Stale = منتهية الصلاحية حتماً
    // لا يجب تقديمها للمستخدم (يرى المصدر لكن البث يفشل بـ 403)
    const SHORT_TTL_NO_STALE = new Set([
      "animewitcher", "animeify",       // Streamtape/MediaFire ~45min
      "moviebox", "moviebox_anim",      // &t= signed URLs ~10min
      "vidlink_encdec", "vidlink_anim", // stormvv URLs ~45min
      "xpass_anim",                     // XPass token ~8min
      "anineko", "anikoto",             // vibeplayer.site tokens expire in ~1-2h
      "kawaii",                         // cdn.momentoai.dev signed URLs (md5+expires) — نتجنب الـ cache القديم الذي يحتوي proxy URLs لا تعمل
    ]);

    // ── مساعد: كاشط بـ cache + extractAndCollect ──
    async function scrapeCached(
      site: string,
      scrape: (signal?: AbortSignal) => Promise<UnifiedSource[]>,
      useExtract = true,
      timeoutMs = SCRAPER_MS,
    ) {
      if (!title || closed) return;
      if (TEMPORARILY_DISABLED_SOURCE_SITES.has(site)) return;
      const effectiveTimeoutMs = checkOnly
        ? sourceAvailabilityTimeoutMs(site, timeoutMs)
        : timeoutMs;
      // Provider URL formats changed for AniNeko, SAnime, and AnimeSlayer.
      // Version their cache keys so stale provider URLs cannot
      // survive a deploy and get advertised again to web/mobile clients.
      const cacheSite = site === "anineko" ? "anineko-v2"
        : site === "sanime" ? "sanime-v2"
        : site === "anslayer" ? "anslayer-v2"
        : site === "anime4up2" ? "anime4up2-v2"
        : site === "anime4up2_hard" ? "anime4up2_hard-v2"
        : site === "reflix" ? (checkOnly ? "reflix-avail-v3" : "reflix-v3")
        : site === "megaplay" ? (checkOnly ? "megaplay-avail-v2" : "megaplay")
        : site;
      // AnimeWitcher latest cards carry the provider's own catalog id. Keep
      // their availability/source caches separate from title/AniList lookups;
      // otherwise an older row for the same episode can hide a newly imported
      // AW entry.
      const cacheAnimeIdentity = site === "animewitcher" && awAnimeId
        ? `aw:${awAnimeId}`
        : anilistId || anslayerId || `${reqYear || ""}:${reqTotalEps || ""}`;
      const cKey = makeSourceCacheKey(cacheSite, title, ep, cacheAnimeIdentity);
      const forceLatestAwCheck =
        checkOnly && fromLatest && latestSource === "animewitcher" && site === "animewitcher";
      const providerCheckStartedAt = Date.now();
      if (checkOnly && !forceLatestAwCheck) {
        const availabilityHit = getSourceAvailabilityCache<UnifiedSource>(cKey);
        if (availabilityHit) {
          tracePlayback(
            sourceCheckTrace,
            "sources-stream",
            "positive_cache_hit",
            site,
            Date.now() - providerCheckStartedAt,
            `rows=${availabilityHit.length}`,
          );
          await emitAvailability(availabilityHit);
          return;
        }
      }
      const hit  = await getFromSourceCache(cKey);
      if (checkOnly) {
        tracePlayback(
          sourceCheckTrace,
          "sources-stream",
          hit && !hit.stale ? "cache_hit" : "cache_miss",
          site,
          Date.now() - providerCheckStartedAt,
          `stale=${Boolean(hit?.stale)}`,
        );
      }
      // Keep the picker populated from an unexpired Kawaii row during a
      // provider outage; playback still refreshes the signed URL on click.
      if (site === "kawaii" && checkOnly && isUsableKawaiiCache(hit)) {
        rememberAvailabilityRows(cKey, site, await emitAvailability(hit.sources));
        return;
      }
      // Reanime URLs are paired with a per-embed manifest key and cannot use
      // source-cache rows created before that key was propagated to hls-proxy.
      // Kawaii cache is episode-keyed and is used only while its signed URL
      // still has a safe expiry window.
      const useKawaiiCacheForAvailability =
        checkOnly && site === "kawaii" && isUsableKawaiiCache(hit);
      const usableCheckCache = checkOnly
        && Boolean(hit)
        && !hit?.stale
        && !shouldRefreshCache(hit!.expiresAt);
      // The availability scan only emits metadata, so a fresh episode-scoped
      // cache entry is safe to reuse. Stale or near-expiry links still trigger
      // a live metadata refresh; no availability row is treated as playable.
      const forceFresh = checkOnly
        && (forceLatestAwCheck || !usableCheckCache)
        && !useKawaiiCacheForAvailability;

      if (hit && !forceFresh) {
        const isStaleOrNearExpiry = hit.stale || shouldRefreshCache(hit.expiresAt);

        // مواقع ذات CDN token قصير: لا تُقدَّم بيانات قديمة — كشط مباشر
        if (isStaleOrNearExpiry && SHORT_TTL_NO_STALE.has(site) && !checkOnly) {
          // سقوط مباشر للكشط الحي (لا نُرجع شيئاً من الكاش القديم)
        } else {
          // Availability must be fast and must not hide a provider because a CDN
          // rejected a probe. The click-time fetch/playback path remains the final
          // verifier, while this pass only discovers active provider rows.
          if (checkOnly) {
            // Await only the tiny metadata write so this provider's rows are
            // guaranteed to reach SSE before the provider promise resolves.
            // This is still fully parallel across providers and never probes
            // a CDN, manifest, MP4, or segment.
            rememberAvailabilityRows(cKey, site, await emitAvailability(hit.sources));
            return;
          }
          hit.sources.forEach(sendSrc);

          // تجديد خلفي إذا اقترب الانتهاء أو انتهى فعلاً (stale-while-revalidate)
          if (isStaleOrNearExpiry) {
            setImmediate(async () => {
              try {
                const srcs = await getOrCreateSourceFlight(
                  `${cKey}:refresh`,
                  () => race(scrape(), effectiveTimeoutMs, []),
                );
                if (!srcs.length) return;
                if (useExtract) {
                  const buf: UnifiedSource[] = [];
                  await extractAndCollect(srcs, buf, new Set<string>(), EXTRACT_MS);
                  if (buf.length) {
                    await setSourceCache(cKey, site, buf);
                    if (!closed) buf.forEach(s => sendSrc(s));
                  }
                } else {
                  const alive = await probeAndFilter(srcs);
                  if (alive.length) {
                    await setSourceCache(cKey, site, alive);
                    if (!closed) alive.forEach(s => sendSrc(s));
                  }
                }
              } catch {}
            });
          }
          return; // لا حاجة للانتظار
        }
      }

      // ❌ لا يوجد cache → اكشط
      const srcs = checkOnly
        ? await scrapeAvailabilityWithDeadline(site, signal => scrape(signal), effectiveTimeoutMs)
        : await getOrCreateSourceFlight(
            `${cKey}:live`,
            () => race(scrape(), effectiveTimeoutMs, []),
          );
      if (checkOnly) {
        tracePlayback(
          sourceCheckTrace,
          "sources-stream",
          "provider_complete",
          site,
          Date.now() - providerCheckStartedAt,
          `candidates=${srcs.length}`,
        );
      }
      if (!srcs.length) {
        if (site === "kawaii" && isUsableKawaiiCache(hit)) {
          const fallbackSources = rebuildKawaiiCachedSources(hit.sources);
          if (checkOnly) {
            rememberAvailabilityRows(cKey, site, await emitAvailability(fallbackSources));
          }
          else if (!closed) fallbackSources.forEach(sendSrc);
        }
        return;
      }

      // In check mode, verify a small bounded sample before advertising a row.
      // Clicking a row still performs the complete fetch-source/playback check.
      if (checkOnly) {
        // Advertise metadata immediately. Awaiting this only guarantees the
        // SSE rows are written before this provider resolves; all providers
        // remain concurrent in the Promise.allSettled wave above.
        rememberAvailabilityRows(cKey, site, await emitAvailability(srcs));
        return;
      }

      if (useExtract) {
        const buf: UnifiedSource[] = [];
        await extractAndCollect(srcs, buf, new Set<string>(), EXTRACT_MS);
        if (!closed) buf.forEach(s => sendSrc(s));
        if (buf.length) await setSourceCache(cKey, site, buf);
      } else {
        // إرسال فوري بدون انتظار الـ probe — يظهر في الواجهة فوراً
        if (!closed) srcs.forEach(s => sendSrc(s));
        // Probe في الخلفية لبناء cache دقيق فقط
        probeAndFilter(srcs).then(async alive => {
          if (alive.length) await setSourceCache(cKey, site, alive);
        }).catch(() => {});
      }
    }

    // Bounded provider queue: every visible source is queried, but only a
    // few upstream requests run at once so one visitor cannot exhaust RAM.
    async function runSourceQueue(
      jobs: Array<{ site: string; timeoutMs: number; run: () => Promise<unknown> }>,
      concurrency = 4,
    ): Promise<void> {
      let cursor = 0;
      async function worker(): Promise<void> {
        while (!closed && !availabilityDeadlineReached) {
          const index = cursor++;
          if (index >= jobs.length) return;
          try {
            const job = jobs[index];
            const jobTimeoutMs = job.timeoutMs;
            const completed = await race(
              Promise.resolve().then(() => job.run()).then(() => true),
              jobTimeoutMs,
              false,
            );
            if (!completed) {
              availabilityProviderTimeouts.add(job.site);
              logger.warn(
                { provider: job.site, timeout_ms: jobTimeoutMs },
                "source availability provider job timed out",
              );
              tracePlayback(
                sourceCheckTrace,
                "sources-stream",
                "provider_job_deadline",
                job.site,
                Date.now() - sourceCheckStartedAt,
                `timeout_ms=${jobTimeoutMs}`,
              );
            }
          } catch (error: any) {
            availabilityProviderTimeouts.add(jobs[index].site);
            logger.warn(
              { provider: jobs[index].site, errorName: error instanceof Error ? error.name : "unknown" },
              "availability provider failed",
            );
          }
        }
      }
      const workers = Math.min(concurrency, jobs.length);
      await Promise.all(Array.from({ length: workers }, () => worker()));
    }

    // Availability scan: ask every provider shown in the picker through a
    // bounded queue. Most providers only check their episode page/API.
    // AniNeko additionally reads its HLS quality metadata so its picker rows
    // reflect real tiers rather than the page's generic "HD" label.
    if (checkOnly) {
      const providerJobs = orderAvailabilityJobs([
        {
          site: "nova_tg",
          timeoutMs: 2_500,
          run: () => scrapeCached("nova_tg", async () =>
            getTelegramAnimeSources({ anilistId: await aniListIdResolution, title, english, titleAr, episode: ep, season: seasonNum, audioMode: "all" }), false, 2500),
        },
        {
          site: "kawaii",
          timeoutMs: sourceAvailabilityJobTimeoutMs("kawaii", 10_000),
          run: () => scrapeCached("kawaii", async signal =>
            getKawaiiAnimeSources(title, english, ep, await aniListIdResolution, true, signal), false, 10000),
        },
        {
          site: "megaplay",
          timeoutMs: sourceAvailabilityJobTimeoutMs("megaplay", 5_000),
          run: () => scrapeCached("megaplay", async signal =>
            getMegaPlayAnimeSources(title, english, ep, await aniListIdResolution, true, signal), false, 5000),
        },
        {
          site: "animewitcher",
          timeoutMs: sourceAvailabilityJobTimeoutMs("animewitcher", 20_000),
          run: () => scrapeCached("animewitcher", async signal =>
            getAnimeWitcherSources(title, english, ep, await aniListIdResolution, titleVariants, true, signal, undefined, awAnimeId), false, 20000),
        },
        {
          site: "sanime",
          timeoutMs: sourceAvailabilityJobTimeoutMs("sanime", 4_000),
          run: () => useCatalogAvailability("sanime", hint => scrapeCached("sanime", signal =>
            getSAnimeSources(title, english, ep, titleVariants, true, hint, signal),
          false, 4000), false),
        },
        {
          site: "anslayer",
          timeoutMs: sourceAvailabilityJobTimeoutMs("anslayer", 15_000),
          run: () => useCatalogAvailability("anslayer", async hint => {
            const validAnslayerId = anslayerId && anslayerId !== anilistId && anslayerId < 15000 ? anslayerId : undefined;
            const directId = Number(hint?.providerTitleId || validAnslayerId || 0) || undefined;
            if (fromLatest && latestSource === "anslayer") {
              const availabilityWrites: Promise<UnifiedSource[]>[] = [];
              const onSource: AnslayerSourceListener = source => {
                availabilityWrites.push(emitAvailability([source]));
              };
              const resolved = await getAnimeSlayerSources(
                title, english, ep, directId, titleAr, hint, onSource, false,
              );
              availabilityWrites.push(emitAvailability(resolved));
              await Promise.all(availabilityWrites);
              return resolved;
            }
            return scrapeCached("anslayer", async () => getAnimeSlayerSources(
              title, english, ep, directId, titleAr, hint, undefined, true,
            ), false, 15_000);
          }, true),
        },
        {
          site: "animeify",
          timeoutMs: sourceAvailabilityJobTimeoutMs("animeify", 4_000),
          run: () => useCatalogAvailability("animeify", hint => scrapeCached("animeify", async () => getAnimeifySources(
            title, english, ep, titleVariants, true, hint,
          ), false, 4000)),
        },
        {
          site: "anifox",
          timeoutMs: sourceAvailabilityJobTimeoutMs("anifox", 18_000),
          run: () => useCatalogAvailability("anifox", async hint => scrapeCached("anifox", async () => {
            const lookupId = hint?.providerTitleId ? anilistId : await aniListIdResolution;
            return getAnifoxSources(title, english, ep, titleVariants, lookupId, true, hint);
          }, false, 18_000)),
        },
        {
          site: "animedar",
          timeoutMs: sourceAvailabilityJobTimeoutMs("animedar", 7_000),
          run: () => scrapeCached("animedar", async () =>
            getAnimadarSources(title, english, ep, isMovie, matchCtx, await aniListIdResolution), false, 7_000),
        },
        {
          site: "anime4up2_hard",
          timeoutMs: sourceAvailabilityJobTimeoutMs("anime4up2_hard", 8_000),
          run: () => scrapeCached("anime4up2_hard", async () =>
            getAnime4up2HardsubSources(title, english, ep, true), false, 8_000),
        },
        {
          site: "anime4up2",
          timeoutMs: sourceAvailabilityJobTimeoutMs("anime4up2", 7_000),
          run: () => scrapeCached("anime4up2", async () =>
            getAnime4up2Sources(title, english, ep, await aniListIdResolution), false, 7_000),
        },
        {
          site: "anineko",
          timeoutMs: sourceAvailabilityJobTimeoutMs("anineko", 25_000),
          run: () => scrapeCached("anineko", () => getAninekoSources(title, english, ep, titleVariants, true), false, 25000),
        },
        {
          site: "animekai",
          timeoutMs: sourceAvailabilityJobTimeoutMs("animekai", 5_000),
          run: () => scrapeCached("animekai", async () =>
            getAnimeKaiSources(title, english, ep, await aniListIdResolution, true), false, 5000),
        },
        {
          site: "reflix",
          timeoutMs: sourceAvailabilityJobTimeoutMs("reflix", 6_000),
          run: () => scrapeCached("reflix", async signal =>
            getReanímeSources(title, english, ep, await aniListIdResolution, true, signal, "sub"), false, 6000),
        },
      ].filter(job => !TEMPORARILY_DISABLED_SOURCE_SITES.has(job.site)));
      const scanDeadlineMs = sourceAvailabilityScanTimeoutMs(
        providerJobs,
        SOURCE_AVAILABILITY_CONCURRENCY,
      );
      scheduleForceClose(scanDeadlineMs + 8_000);
      // Smart Early Stop: once healthy servers have appeared, don't keep the server & spinner
      // hanging for 40-60s waiting on slow/stalled providers.
      const HARDSUB_CHECK_SITES = new Set(["animewitcher"]);
      let earlyStopDone = false;
      let earlyStopResolve: ((v: boolean) => void) | null = null;
      const earlyStopPromise = new Promise<boolean>(resolve => { earlyStopResolve = resolve; });
      let firstRowAt = 0;
      const earlyStopPoll = setInterval(() => {
        if (closed || earlyStopDone) return;
        const count = checkTracedSites.size;
        if (count > 0 && !firstRowAt) firstRowAt = Date.now();
        const now = Date.now();
        const elapsedSinceFirst = firstRowAt ? now - firstRowAt : 0;
        const totalElapsedMs = now - sourceCheckStartedAt;
        let hardsubCount = 0;
        for (const s of checkTracedSites) {
          if (HARDSUB_CHECK_SITES.has(s)) hardsubCount++;
        }
        if (
          evaluateAvailabilityEarlyStop({
            siteCount: count,
            hardsubCount,
            elapsedSinceFirstMs: elapsedSinceFirst,
            totalElapsedMs,
          })
        ) {
          earlyStopDone = true;
          clearInterval(earlyStopPoll);
          earlyStopResolve?.(true);
        }
      }, 300);
      const providerQueueFinished = await Promise.race([
        race(
          runSourceQueue(providerJobs, SOURCE_AVAILABILITY_CONCURRENCY).then(() => true),
          scanDeadlineMs,
          false,
        ),
        earlyStopPromise,
      ]);
      clearInterval(earlyStopPoll);
      if (!providerQueueFinished || earlyStopDone) {
        availabilityDeadlineReached = true;
        if (!providerQueueFinished) {
          logger.warn({ timeout_ms: scanDeadlineMs }, "source availability scan hit its overall deadline");
        }
      }
      abortActiveAvailabilityRequests();
      if (availabilityJobs.size) {
        await race(Promise.allSettled([...availabilityJobs]), 1_500, undefined);
      }
      tracePlayback(
        sourceCheckTrace,
        "sources-stream",
        "check_done",
        "sources",
        Date.now() - sourceCheckStartedAt,
        `providers=${checkTracedSites.size};early_stop=${earlyStopDone};timed_out=${availabilityProviderTimeouts.size};timed_out_sites=${[...availabilityProviderTimeouts].join(",") || "none"}`,
      );
      clearInterval(keepalive);
      if (forceClose) clearTimeout(forceClose);
      if (!closed) {
        const emitIncomplete = shouldEmitIncompleteScan({
          providerQueueFinished,
          earlyStopped: earlyStopDone,
          timedOutCount: availabilityProviderTimeouts.size,
          foundSiteCount: checkTracedSites.size,
        });
        if (emitIncomplete) {
          res.write("data: [INCOMPLETE]\n\n");
        }
        closed = true;
        res.write("data: [DONE]\n\n");
        res.end();
      }
      return;
    }

    // جميع الكاشطات تعمل بالتوازي
    await Promise.allSettled([
      scrapeCached("nova_tg", () => getTelegramAnimeSources({ anilistId, title, english, titleAr, episode: ep, season: seasonNum, audioMode: "all" }), false, 2500),
      // ── مصادر عربية مدبلجة / مترجمة ──────────────────────────────
      // shahiid/animelek: معطّلة بطلب المستخدم 2026-07-14 (قسم الأنمي فقط)
      // scrapeCached("shahiid",      () => getShahiidSources(title, english, ep, isMovie, matchCtx)),
      // scrapeCached("animelek",     () => getAnimelekSources(title, english, ep, isMovie, matchCtx)),
      scrapeCached("animedar",     () => getAnimadarSources(title, english, ep, isMovie, matchCtx, anilistId)),
      // okanime: معطّل بطلب المستخدم
      // scrapeCached("okanime",      () => getOkAnimeSources(title, english, ep, isMovie, matchCtx), true, 22_000),
      // mitanime: محذوف بطلب المستخدم 2026-07-27
      scrapeCached("animeify",     () => catalogHintFor("animeify").then((hint) =>
        getAnimeifySources(title, english, ep, titleVariants, false, hint)),  false, 18000),
      scrapeCached("animeday",     () => getAnimeDaySources(title, english, ep),    true, 18000),
      // scrapeCached("seepanel",  () => getSeepanelSources(title, english, ep, isMovie)), // DEAD: panel.seepanel.top/api returns 404 (2026-06)
      scrapeCached("arabseed",     () => getArabSeedSources(title, english, ep, isMovie)),
      scrapeCached("mycima",       () => getMyCimaSources(title, english, ep, isMovie)),
      // egybest: مُستبعد بطلب المستخدم 2026-07-13 — منطق الاستخراج نفسه مؤكَّد يعمل
      // (بحث WP-JSON + data-embed-url) لكن جودة/أولوية النتائج غير مرضية حالياً؛
      // محفوظ بالذاكرة (egybest-exclusion-2026-07-13.md) لإعادة النظر لاحقاً.
      // scrapeCached("egybest",   () => getEgyBestSources(title, english, ep, isMovie)),
      // moviz_time: معطّل بطلب المستخدم 2026-07-14 (قسم الأنمي فقط)
      // scrapeCached("moviz_time",   () => getMovizTimeSources(title, english, ep, isMovie), false, 20000),
      scrapeCached("topcinemaa",   () => getTopCimaaSources(title, english, ep, isMovie)),
      // ── ياباني مترجم (AniList ID) ─────────────────────────────────
      scrapeCached("kawaii",       () => getKawaiiAnimeSources(title, english, ep, anilistId), false, 14000),
      scrapeCached("megaplay",     () => getMegaPlayAnimeSources(title, english, ep, anilistId), false, 18000),
      scrapeCached("reflix",       () => getReanímeSources(title, english, ep, anilistId), false, 16000),
      // AnimeKai, AniNeko, and GogoAnime are disabled by policy.
      // FX and Anime4Up need availability rows before the picker can show them.
      scrapeCached("anifox",       () => catalogHintFor("anifox").then((hint) =>
        getAnifoxSources(title, english, ep, titleVariants, anilistId, false, hint)), false, 12000),
      scrapeCached("anime4up2",    () => getAnime4up2Sources(title, english, ep, anilistId), false, 12000),
      scrapeCached("anikototv",    () => getAnikototvSources(title, english, ep),               false, 22000),
      // anikuro: محذوف
      // anivault: محذوف — ترجمة إنجليزية مدمجة في الـ stream
      // hianime: معطّل بطلب المستخدم 2026-07-30 — تفوّت حلقات
      // animex: محذوف
      // animepahe: mirurotvapi + owocdn AES-128 HLS — 18ث timeout — ثقيل
      scrapeCached("anipm",        () => getAniPmSources(title, english, ep, anilistId),        false, 20000),
      scrapeCached("anizone",      () => getAniZoneSources(title, english, ep),                 false, 18000),
      // 2dhive (2D): removed with the failed provider set shown in the client.
      scrapeCached("animewitcher", () => getAnimeWitcherSources(title, english, ep, anilistId, titleVariants, false, undefined, undefined, awAnimeId), false, 38000),
      // ── مدبلج عربي/كرتون (WordPress REST) ───────────────────────────
      scrapeCached("stardima",     () => getStardimaSources(title, english, ep, isMovie),      false, 20000),
      // ── ياباني مترجم (بدون ID) ────────────────────────────────────
      // ── StarCima — محذوف من قسم الأنمي (يرسل صوتاً هندياً بسبب TMDB ID خاطئ) ──
      // scrapeCached("starcima_anim", () => getStarCimaAnimeSources(title, english, ep), false),
      // ── مصادر إنجليزية + ترجمة عربية (تظهر في قسم منفصل بالأسفل) ─────────────────
      // videasy_anim: نُقل بالكامل إلى قسم الأنيميشن بطلب المستخدم 2026-07-15
      // (استخدم getVideasyAnimationSources في animation.ts بدلاً منه)
      // vidlink_anim: معطّل — enc-dec.app/api/enc-vidlink معلَّق منذ 2026-07-08
      // mxplayer: معطّل — خدمة mxplayer_service.py (المنفذ 8002) غير مُشغَّلة
      // lordflix_anim: محذوف (Cloudflare browser-challenge)
      // scrapeCached("vyla_anim", () => getVylaAnimeSources(title, english, ep, anilistId), false), // DEAD: missourimonster-vyla.hf.space returns 404 (2026-06)
      scrapeCached("vidfast",       () => getVidFastAnimeSources(title, english, ep, anilistId),  false, 22000),
      // vidsrc_cc_anim / superembed_anim: TMDB-native embeds already proven for animation,
      // reused here for anime (2026-07-12) — see getVidsrcCcAnimeSources/getSuperEmbedAnimeSources
      scrapeCached("vidsrc_cc_anim", () => getVidsrcCcAnimeSources(title, english, ep, anilistId),  false, 20000),
      scrapeCached("superembed_anim", () => getSuperEmbedAnimeSources(title, english, ep, anilistId), false, 20000),
      scrapeCached("dulo_anim",    () => getDuloAnimeSources(title, english, ep, anilistId),      false, 18000),
      scrapeCached("cinesrc_anim", () => getCineSrcAnimeSources(title, english, ep, anilistId),   false, 35000),
      // ── FaselHD-DB — GitHub JSON catalog + Orkestr relay (fasel-hd.cam) ─────
      // faselhd_db: معطّلة بطلب المستخدم 2026-07-14 (قسم الأنمي فقط)
      // scrapeCached("faselhd_db", () => getFaselhdDbSources(title, english, ep, isMovie), false, 28000),
      // witanime: معطّل بطلب المستخدم
      // scrapeCached("witanime",  () => getWitanimeSources(title, english, ep),   false, 50000),
      // anime3rb: حُذف 2026-07-28 — hound browser dependency
      // scrapeCached("anime3rb", () => getAnime3rbSources(title, english, ep), false, 38000),
      // akoam: حُذف 2026-07-28 — كان يستخدم hopxBrowserExtract (browser) على كل طلب
      // ── MovieBox — MP4 مباشر، صوت خام، بدون ترجمة مدمجة ─────────────────────
      scrapeCached("moviebox",  () => getMovieBoxAnimeSources(title, english, ep, isMovie), false, 18000),
      // ── أبس أنمي — معطّل مؤقتاً (OK.ru يحجب datacenter IPs) ────────────────────
      // scrapeCached("appsanime", () => getAppsAnimeSources(title, english, ep), false, 20000),
      // ── معطّلة / محذوفة ────────────────────────────────────────────
      // toonstream:   للأنيميشن فقط، غير مناسب للأنمي
      // witanime:     مُعاد تفعيله 2026-07 — CycleTLS + cfProxy chain
      // anime3rb:     مُعاد تفعيله 2026-07 — CycleTLS + cfProxy chain
      // animetime CDN (vidhls.com) يعمل لبعض الأنمي (200) — مُعاد تفعيله 2026-07-01
      // animehub:     ترجمة إنجليزية مدمجة في الفيديو
      // animegg:      معطّل بطلب المستخدم
      // allmanga: معطّل 2026-07-17 — AA_CRYPTO_MISSING على endpoint الحلقات (AllAnime أضافت anti-scraping)
      // scrapeCached("allmanga", () => getAllMangaSources(title, english, ep, anilistId), false, 18000),
      // animepahe:    mirurotvapi + owocdn AES-128 HLS — 18ث timeout — ثقيل جداً في التشغيل
      // ── مصادر جديدة يوليو 2026 ────────────────────────────────────────────
      scrapeCached("nekowatch",  () => getNekowatchSources(title, english, ep, anilistId),  false, 18000),
      // xpass_anim: محذوف — CDN يحجب VPS/CF IPs (2026-07-15)
      // vaplayer_anim: محذوف من الأنمي — يُبقى فقط في الأنيميشن (2026-07-15)
      // xyra_anim: معطّل مؤقتاً — api.xyra.stream يرجع 502 (Cloudflare) لكل الطلبات منذ 2026-07-09
      // scrapeCached("xyra_anim",  () => getXyraAnimeSources(title, english, ep, anilistId),  false, 18000),
      scrapeCached("sanime",     () => catalogHintFor("sanime").then((hint) =>
        getSAnimeSources(title, english, ep, titleVariants, false, hint)), false, 25000),
       scrapeCached("anslayer",   () => catalogHintFor("anslayer").then((hint) =>
         getAnimeSlayerSources(
           title,
           english,
           ep,
           Number(hint?.providerTitleId || anslayerId || 0) || undefined,
           titleAr,
           hint,
         )), false, 45000),
      // animetime / notorrent: أُزيلت كلياً بطلب المستخدم (2026-07-09)
    ]);

  } catch (e: any) {
    console.error("sources-stream error:", e?.message ?? e);
  }

  if (checkOnly && availabilityJobs.size) {
    await Promise.allSettled([...availabilityJobs]);
  }
  clearInterval(keepalive);
  if (forceClose) clearTimeout(forceClose);
  if (!closed) { closed = true; res.write("data: [DONE]\n\n"); res.end(); }
});


// ════════════════════════════════════════════════════════════════════
//  fetch-source  GET /api/anime/fetch-source?site=&title=&english=&ep=
//  Runs ONE scraper on-demand and returns its sources as JSON.
//  Used by the two-phase picker: all scrapers shown immediately,
//  video URL fetched only when user taps a specific source row.
// ════════════════════════════════════════════════════════════════════
router.get("/anime/fetch-source", scraperQueueMiddleware, async (req, res) => {
  const requestedSite = ((req.query.site as string) || "").trim().toLowerCase();
  const sourceTrace = readPlaybackTrace(req.query.trace);
  const sourceTraceSite = /^[a-z0-9_-]{1,32}$/i.test(requestedSite) ? requestedSite : "unknown";
  const sourceTraceStartedAt = Date.now();
  tracePlayback(sourceTrace, "source-lookup", "request", sourceTraceSite);
  traceProxyResponse(res, sourceTrace, "source-lookup", sourceTraceSite, sourceTraceStartedAt);
  const DISABLED_SOURCE_SITES = new Set<string>([
    "consumet_reanime",
    "hianime",
    ...TEMPORARILY_DISABLED_SOURCE_SITES,
  ]);
  if (DISABLED_SOURCE_SITES.has(requestedSite)) {
    res.json({ sources: [], disabled: true });
    return;
  }
  const site = requestedSite;
  const title     = ((req.query.title   as string) || "").trim();
  const english   = ((req.query.english as string) || "").trim() || null;
  const ep        = parseInt((req.query.ep    as string) || "1");
  let anilistId = parseInt((req.query.anilistId as string) || (req.query.anime as string) || "0") || undefined;
  const format    = ((req.query.format  as string) || "").trim().toUpperCase();
  const isMovieParam = (req.query.isMovie as string) === "true";
  const isMovie   = format === "MOVIE" || format === "MOVIE_SHORT" || isMovieParam;
  const anslayerId = parseInt((req.query.anslayerId as string) || "0") || undefined;
  const awAnimeId = String(req.query.awAnimeId || "").trim() || undefined;
  const anifoxId = String(req.query.anifoxId || "").trim() || undefined;
  const titleAr    = ((req.query.titleAr as string) || "").trim() || null;
  let titleVariants: string[] = [];
  try {
    const rawTitles = req.query.titles as string;
    const parsed = rawTitles ? JSON.parse(rawTitles) : [];
    if (Array.isArray(parsed)) {
      titleVariants = parsed.filter((value): value is string =>
        typeof value === "string" && value.trim().length > 0
      ).map(value => value.trim()).slice(0, 20);
    }
  } catch { /* malformed optional title list — keep the primary fields */ }

  /* The picker requests one tier at a time. Keep provider/cache data intact,
     but serialize only the requested tier back to the client. */
  const requestedQuality = (() => {
    const q = String(req.query.quality || '').trim().toLowerCase();
    if (q === '1080p' || q === 'fhd' || q === '1080') return '1080p' as const;
    if (q === '720p' || q === 'hd' || q === '720') return '720p' as const;
    if (q === '480p' || q === '480') return '480p' as const;
    if (q === '360p' || q === 'sd' || q === '360') return '360p' as const;
    return null;
  })();
  const progressive = String(req.query.progressive || "") === "1";
  const forDownload = String(req.query.forDownload || "") === "1";
  const isMobileClient = (req.headers["x-nova-client"] || "").toString().includes("mobile");
  const directMode = getDirectModeFlags(req);
  if (directMode.directOnly) {
    res.setHeader("X-Nova-Direct-Active", "1");
    console.info(`[direct-${directMode.appVersion}] route=fetch-source site=${sourceTraceSite} ep=${ep} clientExtract=${directMode.clientExtract ? 1 : 0}`);
  }
  const excludedCandidateKeys = (() => {
    try {
      const raw = req.query.exclude;
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      return new Set(
        (Array.isArray(parsed) ? parsed : [])
          .filter((value): value is string => typeof value === "string" && /^[a-f0-9]{20}$/i.test(value))
          .slice(0, 12),
      );
    } catch { return new Set<string>(); }
  })();
  const matchesRequestedQuality = (source: UnifiedSource): boolean => {
    if (!requestedQuality) return true;
    const detected = sourceCheckQuality(source).quality;
    return detected === requestedQuality;
  };
  const filterRequestedQuality = <T extends { quality?: string; qualityRank?: number; name?: string; label?: string; url?: string; directUrl?: string }>(rows: T[]): T[] => {
    if (!requestedQuality) return rows;
    // Never silently return another tier. 480p is represented as its own
    // picker choice on mobile; an unavailable exact tier stays unavailable.
    return rows.filter((s) => sourceCheckQuality(s).quality === requestedQuality);
  };
  const stripAnimeSlayerSubtitles = <T extends { subtitleUrl?: string }>(rows: T[]): T[] =>
    site === "anslayer" ? rows.map(({ subtitleUrl: _subtitleUrl, ...source }) => source as T) : rows;

  let progressiveStarted = false;
  let progressiveFinished = false;
  let progressiveSent = 0;
  const progressiveSeen = new Set<string>();
  const progressiveStartedAt = Date.now();
  const startProgressiveResponse = () => {
    if (!progressive || progressiveStarted || res.headersSent) return;
    progressiveStarted = true;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
  };
  const progressiveCandidateKey = (source: UnifiedSource): string => {
    if (source.candidateKey && /^[a-f0-9]{20}$/i.test(source.candidateKey)) return source.candidateKey;
    const sourceSite = String(source.site || site);
    const quality = sourceCheckQuality(source).quality;
    const rawUrl = String((source as UnifiedSource & { rawUrl?: string }).rawUrl || source.directUrl || source.url || "");
    let urlIdentity = rawUrl.split("#", 1)[0];
    try {
      let parsed = new URL(rawUrl, "http://nova.local");
      if (parsed.pathname.includes("/hls-proxy") || parsed.pathname.includes("/video-proxy")) {
        const nested = parsed.searchParams.get("url");
        if (nested) parsed = new URL(nested);
      }
      const volatileParam = /^(?:access_token|auth_token|token|sig(?:nature)?|expires?|exp|timestamp|ts|nonce|rnd|policy)$/i;
      const stableQuery = [...parsed.searchParams.entries()]
        .filter(([key]) => !volatileParam.test(key))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => `${key}=${value}`)
        .join("&");
      urlIdentity = `${parsed.hostname.toLowerCase()}${parsed.pathname}${stableQuery ? `?${stableQuery}` : ""}`;
    } catch { /* retain a fragment-free URL string when provider URLs are unusual */ }
    const label = String(source.name || "").trim().toLowerCase().replace(/\s+/g, " ");
    return createHash("sha256").update(`${sourceSite}|${quality}|${label}|${urlIdentity}`).digest("hex").slice(0, 20);
  };
  let resolvedEpisodeSkip: SkipTimes = { intro: null, outro: null };
  const applyEpisodeSkip = (source: UnifiedSource): UnifiedSource => {
    const skipIntro = normalizeSkipInterval(source.skipIntro)
      || normalizeSkipInterval((source as any).intro)
      || resolvedEpisodeSkip.intro
      || undefined;
    const skipOutro = normalizeSkipInterval(source.skipOutro)
      || normalizeSkipInterval((source as any).outro)
      || resolvedEpisodeSkip.outro
      || undefined;
    return {
      ...source,
      ...(skipIntro ? { skipIntro, intro: skipIntro } : {}),
      ...(skipOutro ? { skipOutro, outro: skipOutro } : {}),
    };
  };

  const encodeProgressiveSource = (source: UnifiedSource): UnifiedSource => {
    source = applyEpisodeSkip(source);
    const classified = sourceCheckQuality(source);
    let derivedHeaders = source.headers;
    if (!derivedHeaders && source.directUrl) {
      try {
        const proxyUrl = source.directUrl.startsWith("/") ? `http://x.com${source.directUrl}` : source.directUrl;
        const ref = new URL(proxyUrl).searchParams.get("ref");
        if (ref && !isEncrypted(ref)) {
          let origin = "";
          try { origin = new URL(ref).origin; } catch {}
          derivedHeaders = origin ? { Referer: ref, Origin: origin } : { Referer: ref };
        }
      } catch { /* no provider referrer to forward */ }
    }
    const normalized = {
      ...source,
      site: source.site || site,
      quality: source.quality || classified.quality,
      qualityRank: source.qualityRank || classified.qualityRank,
      ...(derivedHeaders ? { headers: derivedHeaders } : {}),
    };
    if (directMode.directOnly) {
      return toDirectAnimeSource(normalized, directMode.clientExtract);
    }
    const wrapped = isMobileClient ? wrapForMobile(normalized) : normalized;
    return {
      ...wrapped,
      directUrl: wrapped.directUrl
        ? (wrapped.corsOk ? wrapped.directUrl : encryptProxyUrl(wrapped.directUrl))
        : wrapped.directUrl,
    };
  };
  const sendProgressiveCandidate = (source: UnifiedSource) => {
    if (!progressive || progressiveFinished || progressiveSent >= 2 || res.destroyed) return;
    if (source.isEmbed && (isMobileClient || site === "anime4up2" || site === "anime4up2_hard" || site === "animedar" || source.site === "anime4up2" || source.site === "anime4up2_hard" || source.site === "animedar")) return;
    if (isMobileClient && /mega\.nz|mega\.co\.nz|mp4upload/i.test(String(source.directUrl || source.url || ""))) return;
    if (!matchesRequestedQuality(source)) return;
    const candidateKey = progressiveCandidateKey(source);
    if (excludedCandidateKeys.has(candidateKey) || progressiveSeen.has(candidateKey)) return;
    progressiveSeen.add(candidateKey);
    startProgressiveResponse();
    const kind = progressiveSent === 0 ? "primary" : "backup";
    progressiveSent++;
    if (kind === "primary") {
      console.info(
        `[playback-trace] id=${sourceTrace || "none"} route=fetch-source stage=first_candidate site=${sourceTraceSite} elapsed_ms=${Date.now() - progressiveStartedAt} quality=${sourceCheckQuality(source).quality}`,
      );
    } else {
      console.info(
        `[playback-trace] id=${sourceTrace || "none"} route=fetch-source stage=backup_candidate site=${sourceTraceSite} elapsed_ms=${Date.now() - progressiveStartedAt} quality=${sourceCheckQuality(source).quality}`,
      );
    }
    res.write(`event: source\ndata: ${JSON.stringify({
      kind,
      candidateKey,
      source: encodeProgressiveSource(source),
    })}\n\n`);
    (res as any).flush?.();
  };
  const sendProgressiveRejected = (source: UnifiedSource) => {
    if (!progressive || progressiveFinished || res.destroyed) return;
    const candidateKey = progressiveCandidateKey(source);
    if (excludedCandidateKeys.has(candidateKey) || progressiveSeen.has(candidateKey)) return;
    progressiveSeen.add(candidateKey);
    startProgressiveResponse();
    res.write(`event: rejected\ndata: ${JSON.stringify({ candidateKey })}\n\n`);
    (res as any).flush?.();
  };
  const finishProgressiveResponse = (error?: string) => {
    if (!progressive || progressiveFinished || res.destroyed) return;
    startProgressiveResponse();
    progressiveFinished = true;
    if (error && progressiveSent === 0) {
      res.write(`event: error\ndata: ${JSON.stringify({ error })}\n\n`);
    }
    res.write(`event: done\ndata: ${JSON.stringify({ count: progressiveSent })}\n\n`);
    res.end();
  };
  const sendProgressiveBatch = async (rows: UnifiedSource[]) => {
    if (!progressive) return;
    await Promise.race([skipWarmupPromise, new Promise(r => setTimeout(r, 200))]);
    if (progressiveSent > 0) {
      finishProgressiveResponse();
      return;
    }
    const ordered = filterRequestedQuality(rows)
      .filter(matchesRequestedQuality)
      .filter(source => !excludedCandidateKeys.has(progressiveCandidateKey(source)))
      .filter(source => !progressiveSeen.has(progressiveCandidateKey(source)))
      .sort((a, b) => (b.qualityRank || sourceCheckQuality(b).qualityRank) - (a.qualityRank || sourceCheckQuality(a).qualityRank))
      .slice(0, 2);
    await Promise.all(ordered.map(async source => {
      const candidate = source.candidateKey
        ? source
        : { ...source, candidateKey: progressiveCandidateKey(source) };
      if (await verifyProgressiveLinkTraced(candidate)) sendProgressiveCandidate(candidate);
      else sendProgressiveRejected(candidate);
    }));
    finishProgressiveResponse(progressiveSent ? undefined : "no_valid_source");
  };

  if (!site || !title) {
    res.status(400).json({ error: "site and title required", sources: [] });
    return;
  }
  if (progressive) startProgressiveResponse();

  const idResolutionStartedAt = Date.now();
  const needsFetchIdResolution = Boolean(
    title &&
    site !== "anslayer" &&
    (!anilistId || anilistId <= 0 || (String(req.query.fromLatest || "") === "1" && String(req.query.latestSource || "").trim().toLowerCase() === "anslayer"))
  );
  try {
    if (needsFetchIdResolution) {
      const resolvedByTitle = await Promise.race([
        resolveAniListIdForSource(title, english, titleVariants, titleAr),
        new Promise<number | undefined>(resolve => setTimeout(() => resolve(undefined), 2500)),
      ]);
      if (resolvedByTitle) anilistId = resolvedByTitle;
    }
  } catch (error: any) {
    console.warn(`[fetch-source] AniList resolution failed for ${site}:`, error?.message ?? error);
  }
  if (needsFetchIdResolution) {
    console.info(
      `[playback-trace] id=${sourceTrace || "none"} route=fetch-source stage=id_resolution site=${sourceTraceSite} elapsed_ms=${Date.now() - idResolutionStartedAt} has_id=${Boolean(anilistId)}`,
    );
  }
  const skipWarmupPromise = (!isMovie && ep > 0)
    ? (async () => {
        try {
          let resolvedId = anilistId && anilistId > 0 ? anilistId : undefined;
          if ((!resolvedId || site === "anslayer") && title) {
            const byTitle = await Promise.race([
              resolveAniListIdForSource(title, english, titleVariants, titleAr),
              new Promise<number | undefined>(r => setTimeout(() => r(undefined), 1800)),
            ]);
            if (byTitle) resolvedId = byTitle;
          }
          if (!resolvedId) return;
          const malId = await Promise.race([
            fetchAniZipMappings(0, resolvedId).then(z => Number(z?.mappings?.mal_id || 0) || null).catch(() => null),
            getMalIdForAniList(resolvedId).catch(() => null),
          ]);
          const cacheKey = malId ? `mal:${malId}:${ep}` : `al:${resolvedId}:${ep}`;
          const entry = await Promise.race([
            getCachedSkipTimes(cacheKey, resolvedId, malId, ep, { intro: true, outro: true }),
            new Promise<null>(r => setTimeout(() => r(null), 1800)),
          ]);
          if (entry?.value) resolvedEpisodeSkip = entry.value;
        } catch {}
      })()
    : Promise.resolve();

  // ── تقييد مؤقت (بطلب المستخدم 2026-07-13): تعطيل كل مصادر قسم الأنمي ما عدا
  //    كواي(kawaii) / أنمي سلاير(anslayer) / AniKoto(anikoto) /
  //    HiAnime(hianime) / AnimeWitcher(animewitcher) / أنمي فاي(animeify) —
  //    السكرابر لا يمر بأي موقع آخر إطلاقاً، نفس نظام قسم الأنيميشن (ANIM_SOURCE_ALLOWLIST).
  //    لإعادة التفعيل: احذف/عدّل ANIME_SOURCE_ALLOWLIST بالأسفل. ─────────────────
  const ANIME_SOURCE_ALLOWLIST: Set<string> | null = new Set([
    "kawaii",
    "megaplay",        // ⚡ الأسرع — DB-cached (50ms) ✅
    "nova_tg",         // ⚡ قناة تيليجرام الخاصة (مباشر)
    "nova_tg_dub",     // 🇬🇧 قناة تيليجرام الخاصة (دبلجة إنجليزية)
    "megaplay_dub",    // 🇬🇧 MegaPlay English Dub + ترجمة عربية
    "anineko",       // 🎌 HLS متعدد الجودات — full VPS manifest + segment proxy
    "animewitcher",  // 🗄️ DB-first aw_links (142k) → Algolia fallback ✅
    "anifox",        // 📦 12 مصدر — Archive/MediaFire/MP4Upload/Uqload ✅
    "sanime",        // 🎌 MP4 مباشر عربي مدبلج ✅
    "anslayer",      // ⚡ بحث متوازٍ + dedupe للطلبات + cache
    "animeify",      // 🎬 أنمي فاي — MEGA/Streamtape/MediaFire ✅ (مُعاد تفعيله)
    "anime4up2_hard", // 🎌 أنمي فور أب — ترجمة مدمجة (AD 1)
    "anime4up2",     // 🎌 أنمي فور أب — ترجمة خارجية (AD 2)
    "reflix",        // 🎌 ReAnime (FlixCloud HLS + ترجمة Kawaii)
    "reflix_dub",    // 🇺🇸 ReAnime English Dub (FlixCloud HLS EN audio)
    "reanime",
    "animekai",      // 🎌 AnimeKai direct scraper — HLS/MP4
    ...ANIVEXA_SOURCES.map(source => source.site),
    ...CONSUMET_SOURCES.map(source => source.site),
    // "anipub":     معطّل
    // ── مُعطَّلة سابقاً ─────────────────────────────────────────────────────
    // "akoam": حُذف 2026-07-28 — كان يستخدم hopxBrowserExtract على كل طلب
    // "allmanga": معطّل 2026-07-17 — AA_CRYPTO_MISSING
  ]);
  // الطلبات الداخلية (x-internal:1) تتجاوز القائمة لتسمح لـ animation.ts باستدعاء moviz_time وغيره
  const DISABLED_ANIME_SOURCES = new Set([
  "mycima", "topcinemaa", "arabseed", "animeday", "ristoanime",
  "okanime", "animelek", "shahiid", "faselhd_db", "akwam",
  "vidfast", "animepahe", "anipm", "vidlink_anim", "dulo_anim", "animetime",
  "anivexa_anikoto", "anivexa_animegg", "anivexa_anidbapp",
  "anivexa_2dhive", "anivexa_anibd", "anivexa_senshi", "anivexa_kaa", "anivexa_mkissa",
  "animedar",
]);
  const isInternalCall = isTrustedInternalRequest(req);
  // Reject retired provider ids before any provider adapter or cache lookup.
  // This keeps old clients and stale cache rows from reintroducing them.
  if (DISABLED_ANIME_SOURCES.has(site)) {
    if (progressive) finishProgressiveResponse("provider_disabled");
    else res.json({ sources: [] });
    return;
  }
  if (isAnivexaSite(site)) {
    let sources: UnifiedSource[] = [];
    try {
      sources = stripAnimeSlayerSubtitles(filterRequestedQuality(await getAnivexaSources(site, anilistId, ep, title, english, titleVariants)));
    } catch (error: any) {
      if (progressive) { finishProgressiveResponse("provider_failed"); return; }
      throw error;
    }
    if (progressive) { await sendProgressiveBatch(sources); return; }
    const encSources = sources.map(source => {
      const wrapped = isMobileClient ? wrapForMobile(source) : source;
      return {
        ...wrapped,
        directUrl: wrapped.directUrl
          ? (wrapped.corsOk ? wrapped.directUrl : encryptProxyUrl(wrapped.directUrl))
          : wrapped.directUrl,
      };
    });
    await Promise.race([skipWarmupPromise, new Promise(r => setTimeout(r, 200))]);
    res.json({ sources: encSources.map(applyEpisodeSkip) });
    return;
  }
  if (isConsumetSite(site)) {
    let sources: UnifiedSource[] = [];
    try {
      sources = stripAnimeSlayerSubtitles(filterRequestedQuality(await getConsumetSources(site, title, english, ep, titleVariants, anilistId)));
    } catch (error: any) {
      if (progressive) { finishProgressiveResponse("provider_failed"); return; }
      throw error;
    }
    if (progressive) { await sendProgressiveBatch(sources); return; }
    const encSources = sources.map(source => {
      const wrapped = isMobileClient ? wrapForMobile(source) : source;
      return {
        ...wrapped,
        directUrl: wrapped.directUrl
          ? (wrapped.corsOk ? wrapped.directUrl : encryptProxyUrl(wrapped.directUrl))
          : wrapped.directUrl,
      };
    });
    res.json({ sources: encSources });
    return;
  }
  if (ANIME_SOURCE_ALLOWLIST && !ANIME_SOURCE_ALLOWLIST.has(site) && !isInternalCall) {
    if (progressive) { await sendProgressiveBatch([]); return; }
    res.json({ sources: [] });
    return;
  }

  // ── فحص الكاش أولاً ─────────────────────────────────────────────
  // مواقع ذات tokens/URLs قصيرة الأجل — لا نقدّم بياناتها إذا كانت قديمة
  const SHORT_TTL_FETCH_SITES = new Set(["anineko", "animewitcher", "animeify", "kawaii", "anime4up2", "anime4up2_hard"]);
  // Shirayuki returns short-lived CDN URLs; never serve its cached rows.
  const FORCE_LIVE_FETCH_SITES = new Set([
    "shirayuki_anikoto",
    "shirayuki_animix",
    "anineko", // discard stale ViviBebe rows and prefer live AN media hosts
    // Kawaii links are episode-specific signed URLs and the catalog changes
    // while an episode is still being added. Always ask Kawaii for a fresh URL.
    "kawaii",
    "reflix",
    "reflix_dub",
    "reanime", // FlixCloud HLS URLs are signed and must be fetched live
    "anivexa_re",
  ]);
  const cacheAnimeIdentity = site === "animewitcher" && awAnimeId
    ? `aw:${awAnimeId}`
    : anilistId || anslayerId;
  const cacheSite = site === "sanime" ? "sanime-v3"
    : site === "anslayer" ? "anslayer-v2"
    : site === "animewitcher" ? "animewitcher-v2"
    : site === "anime4up2" ? "anime4up2-v2"
    : site === "anime4up2_hard" ? (forDownload ? "anime4up2_hard-dl-v1" : "anime4up2_hard-v2")
    : site;
  const cKey = makeSourceCacheKey(cacheSite, title, ep, cacheAnimeIdentity);
  let cached: Awaited<ReturnType<typeof getFromSourceCache>> = null;
  if (!FORCE_LIVE_FETCH_SITES.has(site)) {
    try {
      cached = await getFromSourceCache(cKey);
    } catch (error: any) {
      console.warn(`[fetch-source] cache read failed for ${site}:`, error?.message ?? error);
    }
  }
  if (cached && site === "anifox") {
    const liveSources = await filterAnifoxCachedSources(cached.sources);
    if (!liveSources.length) {
      cached = null;
    } else if (liveSources.length !== cached.sources.length) {
      cached = { ...cached, sources: liveSources };
      setSourceCache(cKey, site, liveSources).catch(() => {});
    }
  }
  const SHORT_TTL_MAX_AGE_MS = 90 * 60_000; // 90 دقيقة — قبل انتهاء tokens
  // للمواقع قصيرة الـ TTL: إذا بقي للكاش أقل من 90 دقيقة أو انتهى → اكشط مباشرةً
  const skipCacheForShortTtl = cached !== null && SHORT_TTL_FETCH_SITES.has(site) &&
    (cached.stale === true || (cached.expiresAt - Date.now()) < SHORT_TTL_MAX_AGE_MS);
  if (cached && !FORCE_LIVE_FETCH_SITES.has(site) &&
      !shouldRefreshCache(cached.expiresAt) && !skipCacheForShortTtl) {
    if (progressive) {
      const untriedCacheRows = stripAnimeSlayerSubtitles(filterRequestedQuality(cached.sources))
        .filter(source => !excludedCandidateKeys.has(progressiveCandidateKey(source)));
      if (untriedCacheRows.length) {
        console.info(
          `[playback-trace] id=${sourceTrace || "none"} route=fetch-source stage=cache_hit site=${sourceTraceSite} elapsed_ms=${Date.now() - sourceTraceStartedAt}`,
        );
        await sendProgressiveBatch(untriedCacheRows);
        return;
      }
    } else {
     const enc = stripAnimeSlayerSubtitles(filterRequestedQuality(cached.sources)).map((s: UnifiedSource) => {
      // Cached Kawaii URLs can outlive a provider rotation. When the cached
      // raw URL points to Mewstream, rebuild the proxy URL and force the
      // provider's required Megaplay Referer instead of reusing a stale
      // Kawaii-page Referer from the old cache entry.
      const cacheSource = (() => {
        if (site !== "kawaii") return s;
        const raw = String((s as UnifiedSource & { rawUrl?: string }).rawUrl || "");
        let host = "";
        try { host = new URL(raw).hostname.toLowerCase(); } catch {}
        const isMegaplayHost =
          host === "mewstream.buzz" ||
          host.endsWith(".mewstream.buzz") ||
          host === "nexabloom.top" ||
          host.endsWith(".nexabloom.top");
        const isKrussHost = host === "krussdomi.com" || host.endsWith(".krussdomi.com");
        if (!isMegaplayHost && !isKrussHost) return s;
        const ref = isKrussHost ? "https://krussdomi.com/" : "https://megaplay.buzz/";
        const origin = isKrussHost ? "https://krussdomi.com" : "https://megaplay.buzz";
        const isHls = s.directType === "hls" || /\.m3u8/i.test(raw) || String(s.directUrl || "").includes("/hls-proxy");
        const proxyPath = isHls
          ? `/api/anime/hls-proxy?url=${encodeURIComponent(raw)}&ref=${encodeURIComponent(ref)}`
          : `/api/anime/video-proxy?url=${encodeURIComponent(raw)}&ref=${encodeURIComponent(ref)}`;
        return {
          ...s,
          url: proxyPath,
          directUrl: proxyPath,
          headers: { ...(s.headers || {}), Referer: ref, Origin: origin },
        };
      })();
      /* استخراج headers (Referer/Origin) من رابط الـ proxy قبل التشفير.
         يحتاجها ExoPlayer/AVPlayer لإرسال Referer مع طلبات الـ segments مباشرةً للـ CDN.
         إذا كان ref مشفَّراً (hex AES) فهو رابط proxy داخلي — لا نُرسله كـ Referer. */
      let derivedHeaders = cacheSource.headers;
      if (!derivedHeaders && cacheSource.directUrl) {
        try {
          const pu = new URL(cacheSource.directUrl.startsWith("/") ? `http://x.com${cacheSource.directUrl}` : cacheSource.directUrl);
          const ref = pu.searchParams.get("ref");
          if (ref && !isEncrypted(ref)) {
            let origin = "";
            try { origin = new URL(ref).origin; } catch {}
            derivedHeaders = origin ? { Referer: ref, Origin: origin } : { Referer: ref };
          }
        } catch { /* ignore */ }
      }
      const mobileClient = (req.headers["x-nova-client"] || "").toString().includes("mobile");
      const finalS = mobileClient ? wrapForMobile(cacheSource) : cacheSource;
      // corsOk=true: لا تشفير على directUrl — RiftPlayer يحتاج URL الخام لكشف CDN وإخفاء الـ Referer
      const encDirectUrl = finalS.directUrl
        ? (finalS.corsOk ? finalS.directUrl : encryptProxyUrl(finalS.directUrl))
        : finalS.directUrl;
      return {
        ...finalS,
        ...(derivedHeaders ? { headers: derivedHeaders } : {}),
        directUrl: encDirectUrl,
      };
    });
    await Promise.race([skipWarmupPromise, new Promise(r => setTimeout(r, 200))]);
    res.json({ sources: enc.map(applyEpisodeSkip), fromCache: true });
    return;
    }
  }

  const SCRAPER_MS = 12000;  // لا تقطع المصادر العربية البطيئة أثناء البحث
  const EXTRACT_MS = 9000;   // هامش كافٍ لاستخراج روابط AF/المصادر المماثلة
  const race = <T>(p: Promise<T>, ms: number, fallback: T) =>
    Promise.race([p, new Promise<T>(r => setTimeout(() => r(fallback), ms))]);

  const catalogProvider = (["animeify", "anslayer", "sanime", "anifox"] as string[]).includes(site)
    ? site as "animeify" | "anslayer" | "sanime" | "anifox"
    : null;
  const catalogHintStartedAt = Date.now();
  const catalogHint = catalogProvider
    ? await race(getSourceCatalogHint(catalogProvider, {
        title,
        english,
        titleAr,
        variants: titleVariants,
        episode: ep,
        season: Number.parseInt(String(req.query.season || ""), 10) ||
          (extractSeasonNum(title) ?? extractSeasonNum(english || "") ?? null),
        providerTitleId: catalogProvider === "anslayer"
          ? anslayerId
          : catalogProvider === "anifox"
            ? anifoxId
            : undefined,
      }), 500, null).catch(() => null)
    : null;
  if (catalogProvider) {
    console.info(
      `[playback-trace] id=${sourceTrace || "none"} route=fetch-source stage=catalog_hint site=${sourceTraceSite} elapsed_ms=${Date.now() - catalogHintStartedAt} hit=${Boolean(catalogHint)}`,
    );
  }

  const seen    = new Set<string>();
  const sources: UnifiedSource[] = [];
  let publishProgressSource: ((source: UnifiedSource) => void) | null = null;

  async function verifyProgressiveCandidate(source: UnifiedSource): Promise<boolean> {
    const rawUrl = String(source.directUrl || source.url || "");
    if (source.directType !== "hls" && !/(?:\.m3u8(?:[?#]|$)|\/hls-proxy\?)/i.test(rawUrl)) return true;
    let manifestUrl = rawUrl;
    let referer = String(source.headers?.Referer || source.url || rawUrl);
    let manifestKey = String((source as UnifiedSource & { manifestKey?: string }).manifestKey || "") || undefined;
    try {
      if (rawUrl.startsWith("/api/")) {
        const params = new URL(`http://nova.local${rawUrl}`).searchParams;
        manifestUrl = params.get("url") || rawUrl;
        if (isEncrypted(manifestUrl)) manifestUrl = decryptParam(manifestUrl);
        referer = params.get("ref") || referer;
        if (isEncrypted(referer)) referer = decryptParam(referer);
        const mkParam = params.get("mk");
        if (!manifestKey && mkParam) {
          manifestKey = isEncrypted(mkParam) ? decryptParam(mkParam) : mkParam;
        }
      }
      return await Promise.race([
        probeHlsManifest(manifestUrl, referer, manifestKey),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 3_800)),
      ]);
    } catch {
      return false;
    }
  }

  async function verifyProgressiveLink(source: UnifiedSource): Promise<boolean> {
    if (source.isEmbed) return true;
    const rawUrl = String(source.directUrl || source.url || "");
    if (!rawUrl) return false;
    if (source.directType === "hls" || /(?:\.m3u8(?:[?#]|$)|\/hls-proxy\?)/i.test(rawUrl)) {
      return verifyProgressiveCandidate(source);
    }
    if (source.site === "anslayer") {
      let targetUrl = rawUrl;
      let referer = String(source.headers?.Referer || source.url || "");
      try {
        const parsed = new URL(rawUrl, "http://nova.local");
        if (parsed.pathname.endsWith("/video-proxy")) {
          targetUrl = parsed.searchParams.get("url") || "";
          referer = parsed.searchParams.get("ref") || referer;
        }
        if (isEncrypted(targetUrl)) targetUrl = decryptParam(targetUrl);
        if (isEncrypted(referer)) referer = decryptParam(referer);
      } catch {
        return false;
      }
      return probeAnslayerDirectUrl(targetUrl, referer);
    }
    return probeDirectUrl(rawUrl, source.url);
  }

  async function verifyProgressiveLinkTraced(source: UnifiedSource, stage = "candidate_verify"): Promise<boolean> {
    const startedAt = Date.now();
    const valid = await verifyProgressiveLink(source);
    tracePlayback(
      sourceTrace,
      "fetch-source",
      stage,
      sourceTraceSite,
      Date.now() - startedAt,
      `valid=${valid} quality=${sourceCheckQuality(source).quality}`,
    );
    return valid;
  }

  function collectSrc(s: UnifiedSource) {
    if (!s.directUrl && !s.isEmbed) return;
    if (s.isEmbed) {
      const eu = (s.directUrl || s.url).toLowerCase();
      if (!eu.includes("mega.nz") && !eu.includes("mega.co.nz") && !VIDMOLY_HOSTS.some(h => eu.includes(h)) && !HIDDEN_RESOLVE_EMBED_HOSTS.some(h => eu.includes(h)) && !HIDDEN_RESOLVE_EMBED_SITES.includes(s.site || "")) return;
    }
    const checkUrl = s.directUrl || s.url;
    const isOwnProxy = checkUrl.startsWith("/api/");
    if (!s.isEmbed && !isOwnProxy && DEAD_FILE_HOSTS.some(h => checkUrl.toLowerCase().includes(h))) return;
    const key = checkUrl.includes("workers.dev")
      ? "cdn:" + checkUrl.replace(/^https?:\/\/[^/]+/, "")
      : checkUrl;
    if (seen.has(key)) return;
    seen.add(key);
    if (progressive && !s.candidateKey) {
      s = { ...s, candidateKey: progressiveCandidateKey(s) };
    }
    sources.push(s);
  }

  async function runExtract(rawSrcs: UnifiedSource[]) {
    if (!rawSrcs.length) return;
    if (progressive) {
      const extractionStartedAt = Date.now();
      const candidates = rawSrcs
        .filter(matchesRequestedQuality)
        .filter(source => !excludedCandidateKeys.has(progressiveCandidateKey(source)))
        .sort((a, b) => (b.qualityRank || sourceCheckQuality(b).qualityRank) - (a.qualityRank || sourceCheckQuality(a).qualityRank))
        .slice(0, 2)
        .map(source => ({ ...source, candidateKey: progressiveCandidateKey(source) }));
      await extractAndCollect(candidates, sources, seen, EXTRACT_MS, {
        concurrency: 2,
        maxResults: 2,
        accept: (isMobileClient || site === "anime4up2" || site === "anime4up2_hard" || site === "animedar")
          ? (source => !source.isEmbed && !/mega\.nz|mega\.co\.nz|mp4upload/i.test(String(source.directUrl || source.url || "")))
          : undefined,
        onSource: source => publishProgressSource?.(source),
        validate: async source => {
          const startedAt = Date.now();
          const valid = await verifyProgressiveLink(source);
          tracePlayback(
            sourceTrace,
            "fetch-source",
            "extract_validate",
            sourceTraceSite,
            Date.now() - startedAt,
            `valid=${valid} quality=${sourceCheckQuality(source).quality}`,
          );
          return valid;
        },
      });
      const accepted = new Set(sources.map(progressiveCandidateKey));
      candidates.forEach(source => {
        if (!accepted.has(progressiveCandidateKey(source))) sendProgressiveRejected(source);
      });
      console.info(
        `[playback-trace] id=${sourceTrace || "none"} route=fetch-source stage=progressive_extract site=${sourceTraceSite} elapsed_ms=${Date.now() - extractionStartedAt} raw_servers=${rawSrcs.length} accepted=${sources.length}`,
      );
      return;
    }
    const buf: UnifiedSource[] = [];
    await extractAndCollect(rawSrcs, buf, new Set<string>(), EXTRACT_MS);
    buf.forEach(collectSrc);
  }

  // scrapers that use probe-only (no deep extraction)
  const probeOnly = new Set(["animeify","kawaii","anikoto","anikototv","animewitcher","anizone","stardima"]);

  // One flight per provider + anime + episode. Different episodes and different
  // providers remain independent; only identical concurrent requests coalesce.
  try {
  const pipelineStartedAt = Date.now();
  tracePlayback(sourceTrace, "fetch-source", "provider_start", sourceTraceSite, 0, `progressive=${progressive}`);
  const progressiveFlightKey = `${cKey}:fetch-progressive:${requestedQuality || "any"}:${[...excludedCandidateKeys].sort().join(",")}`;
  const flightKey = progressive ? progressiveFlightKey : `${cKey}:fetch`;
  const sharedSources = await getOrCreateSourceFlight(flightKey, async (publish) => {
    publishProgressSource = publish || null;
    try {
    switch (site) {
      // shahiid/animelek: معطّلة بطلب المستخدم 2026-07-14 (قسم الأنمي فقط)
      // case "shahiid":      await runExtract(await race(getShahiidSources(title, english, ep, isMovie),    SCRAPER_MS, [])); break;
      // case "animelek":     await runExtract(await race(getAnimelekSources(title, english, ep, isMovie),   SCRAPER_MS, [])); break;
      case "animedar": {
        const adarRaw = await race(getAnimadarSources(title, english, ep, isMovie, undefined, anilistId), 8_000, []);
        const adarDirect = adarRaw.filter(s => Boolean(s.directUrl && !s.isEmbed));
        const adarEmbeds = adarRaw.filter(s => !s.directUrl || s.isEmbed);
        adarDirect.forEach(collectSrc);
        if (adarEmbeds.length) {
          await runExtract(adarEmbeds);
          for (let i = sources.length - 1; i >= 0; i--) {
            if (sources[i].site === "animedar" && (sources[i].isEmbed || /mega\.nz|mega\.co\.nz/i.test(sources[i].directUrl || sources[i].url))) {
              sources.splice(i, 1);
            }
          }
        }
        break;
      }
      case "anime4up2_hard": {
        const a4uHardRaw = await race(getAnime4up2HardsubSources(title, english, ep, false, forDownload), 14_000, []);
        const a4uHardDirect = a4uHardRaw.filter(s => Boolean(s.directUrl && !s.isEmbed));
        const a4uHardEmbeds = a4uHardRaw.filter(s => !s.directUrl || s.isEmbed);
        a4uHardDirect.forEach(collectSrc);
        if (!a4uHardDirect.length && a4uHardEmbeds.length) {
          await runExtract(a4uHardEmbeds);
          for (let i = sources.length - 1; i >= 0; i--) {
            if (sources[i].site === "anime4up2_hard" && (sources[i].isEmbed || /mega\.nz|mega\.co\.nz|mp4upload/i.test(sources[i].directUrl || sources[i].url))) {
              sources.splice(i, 1);
            }
          }
        }
        break;
      }
      case "anime4up2": {
        const a4uRaw = await race(getAnime4up2Sources(title, english, ep, anilistId), 8_000, []);
        const a4uDirect = a4uRaw.filter(s => Boolean(s.directUrl && !s.isEmbed));
        const a4uEmbeds = a4uRaw.filter(s => !s.directUrl || s.isEmbed);
        a4uDirect.forEach(collectSrc);
        if (a4uEmbeds.length) {
          await runExtract(a4uEmbeds);
          for (let i = sources.length - 1; i >= 0; i--) {
            if (sources[i].site === "anime4up2" && (sources[i].isEmbed || /mega\.nz|mega\.co\.nz/i.test(sources[i].directUrl || sources[i].url))) {
              sources.splice(i, 1);
            }
          }
        }
        break;
      }
      // case "okanime": معطّل بطلب المستخدم
      // case "mitanime": محذوف بطلب المستخدم 2026-07-27
      case "animeify":    (await race(getAnimeifySources(title, english, ep, titleVariants, false, catalogHint, requestedQuality),  18000, [])).forEach(collectSrc); break;
      case "animeday":     await runExtract(await race(getAnimeDaySources(title, english, ep),   SCRAPER_MS, [])); break;
      // case "seepanel": DEAD
      case "arabseed":     await runExtract(await race(getArabSeedSources(title, english, ep),   SCRAPER_MS, [])); break;
      case "mycima":       await runExtract(await race(getMyCimaSources(title, english, ep, isMovie), 30000, [])); break;
      case "egybest":      await runExtract(await race(getEgyBestSources(title, english, ep, isMovie), 30000, [])); break;
      // moviz_time: معطّل بطلب المستخدم 2026-07-14 (قسم الأنمي فقط)
      // case "moviz_time":  (await race(getMovizTimeSources(title, english, ep, isMovie), 20000, [])).forEach(collectSrc); break;
      case "topcinemaa":   await runExtract(await race(getTopCimaaSources(title, english, ep, isMovie), SCRAPER_MS, [])); break;
      case "kawaii":      (await getOrCreateSourceFlight(
        `${cKey}:live`,
        () => race(getKawaiiAnimeSources(title, english, ep, anilistId), 15_000, []),
      )).forEach(collectSrc); break;
      case "megaplay":    (await race(getMegaPlayAnimeSources(title, english, ep, anilistId, false, undefined, "sub"), 32_000, [])).forEach(collectSrc); break;
      case "nova_tg":     (await race(getTelegramAnimeSources({ anilistId, title, english, titleAr, episode: ep, audioMode: "sub" }), 4_000, [])).forEach(collectSrc); break;
      case "nova_tg_dub": (await race(getTelegramAnimeSources({ anilistId, title, english, titleAr, episode: ep, audioMode: "dub" }), 4_000, [])).forEach(collectSrc); break;
      case "megaplay_dub": (await race(getMegaPlayAnimeSources(title, english, ep, anilistId, false, undefined, "dub"), 32_000, [])).forEach(collectSrc); break;
      case "reflix":
      case "reanime":     (await race(getReanímeSources(title, english, ep, anilistId, false, undefined, "sub"), 20_000, [])).forEach(collectSrc); break;
      case "reflix_dub":  (await race(getReanímeSources(title, english, ep, anilistId, false, undefined, "dub"), 20_000, [])).forEach(collectSrc); break;
      case "anineko":     (await race(getAninekoSources(title, english, ep, titleVariants), 40_000, [])).forEach(collectSrc); break;
      case "anikototv":   (await race(getAnikototvSources(title, english, ep),              25000, [])).forEach(collectSrc); break;
      case "animekai":    (await race(getAnimeKaiSources(title, english, ep, anilistId),  30000, [])).forEach(collectSrc); break;
      // anikuro: محذوف
      // anivault: محذوف
      // case "hianime": معطّل بطلب المستخدم 2026-07-30
      case "animewitcher":(await race(getAnimeWitcherSources(title, english, ep, anilistId, titleVariants, false, undefined, requestedQuality, awAnimeId),38000, [])).forEach(collectSrc); break;
      case "stardima":    (await race(getStardimaSources(title, english, ep, isMovie),       20000, [])).forEach(collectSrc); break;
      case "anipm":         (await race(getAniPmSources(title, english, ep, anilistId),       20_000,     [])).forEach(collectSrc); break;
      case "anizone":       (await race(getAniZoneSources(title, english, ep),               18_000,     [])).forEach(collectSrc); break;
      case "2dhive":        await runExtract(await race(get2DhiveSources(title, english, ep), 20_000, [])); break;
      // ── TMDB-native (StarCima محذوف من الأنمي — مصادر إنجليزية) ─────────────────────
      // case "starcima_anim": محذوف — يرسل صوتاً هندياً في قسم الأنمي
      // videasy_anim: نُقل بالكامل إلى قسم الأنيميشن بطلب المستخدم 2026-07-15
      // vidlink_anim / mxplayer / ristoanime: معطّلة — أُزيلت من دورة السكرابر (لا تعمل)
      // lordflix_anim: محذوف
      // case "vyla_anim": DEAD
      case "vidfast":       (await race(getVidFastAnimeSources(title, english, ep, anilistId), 20_000, [])).forEach(collectSrc); break;
      case "dulo_anim":    (await race(getDuloAnimeSources(title, english, ep, anilistId),     18_000, [])).forEach(collectSrc); break;
      case "cinesrc_anim": (await race(getCineSrcAnimeSources(title, english, ep, anilistId), 35_000, [])).forEach(collectSrc); break;
      // faselhd_db: معطّلة بطلب المستخدم 2026-07-14 (قسم الأنمي فقط)
      // case "faselhd_db":   await runExtract(await race(getFaselhdDbSources(title, english, ep, isMovie), 28_000, [])); break;
      // case "witanime": معطّل بطلب المستخدم
      // case "akoam": حُذف 2026-07-28 — browser (hopxBrowserExtract) على كل طلب
      case "moviebox":     (await race(getMovieBoxAnimeSources(title, english, ep, isMovie), 18_000, [])).forEach(collectSrc); break;
      case "anipub":     (await race(getAniPubSources(title, english, ep),  20_000, [])).forEach(collectSrc); break;
      // case "appsanime": disabled — OK.ru blocks datacenter IPs server-side
      case "nekowatch":    (await race(getNekowatchSources(title, english, ep, anilistId), 18_000, [])).forEach(collectSrc); break;
      // case "xpass_anim": محذوف 2026-07-15
      // case "vaplayer_anim": محذوف من الأنمي 2026-07-15
      // xyra_anim: معطّل مؤقتاً — api.xyra.stream يرجع 502 دائماً (عطل من طرفهم)
      // case "xyra_anim":    (await race(getXyraAnimeSources(title, english, ep, anilistId), 18_000, [])).forEach(collectSrc); break;
      case "sanime":       (await race(getSAnimeSources(title, english, ep, titleVariants, false, catalogHint),               25_000, [])).forEach(collectSrc); break;
      case "anifox":       (await race(getAnifoxSources(title, english, ep, titleVariants, anilistId, false, catalogHint),    30_000, [])).forEach(collectSrc); break;
      case "anslayer":     (await race(getAnimeSlayerSources(
        title,
        english,
        ep,
        Number(catalogHint?.providerTitleId || anslayerId || 0) || undefined,
        titleAr,
        catalogHint,
        progressive
          ? async source => {
              if (progressiveSent >= 2 || excludedCandidateKeys.has(progressiveCandidateKey(source))) return;
              await runExtract([source]);
            }
          : undefined,
        false,
        requestedQuality,
      ), 45_000, [])).forEach(collectSrc); break;
      case "ristoanime":   (await race(getRistoAnimeSources(title, english, ep),          22_000, [])).forEach(collectSrc); break;
      // case "allmanga": معطّل 2026-07-17
      // case "nflixmovies_anim": حُذف 2026-07-30 — 0 مصادر (ميت)
      // case "vidbolt_anim": معطّل 2026-07-30 — كود محفوظ، 10 مصادر HLS عند الحاجة
      default: break;
    }

    tracePlayback(
      sourceTrace,
      "fetch-source",
      "candidate_pool_ready",
      sourceTraceSite,
      Date.now() - pipelineStartedAt,
      `candidates=${sources.length}`,
    );
    if (progressive) {
      await Promise.race([skipWarmupPromise, new Promise(r => setTimeout(r, 200))]);
      const directCandidates = [...sources]
        .filter(matchesRequestedQuality)
        .filter(source => !excludedCandidateKeys.has(progressiveCandidateKey(source)))
        .sort((a, b) => (b.qualityRank || sourceCheckQuality(b).qualityRank) - (a.qualityRank || sourceCheckQuality(a).qualityRank))
        .slice(0, 2);
      await Promise.all(directCandidates.map(async source => {
        if ((source as any).verified || await verifyProgressiveLinkTraced(source)) publishProgressSource?.(source);
        else sendProgressiveRejected(source);
      }));
    }

    // ── حفظ في الكاش بعد الكشط ──────────────────────────────────
    if (sources.length && !(
      requestedQuality &&
      ["animeify", "animewitcher", "anslayer"].includes(site)
    )) {
      setSourceCache(cKey, site, sources).catch(() => {});
    }

    return sources;
    } catch (e: any) {
      console.warn(`[fetch-source] shared extraction failed for ${site}:`, e?.message ?? e);
      return [];
    }
  }, progressive ? sendProgressiveCandidate : undefined);
    console.info(
      `[playback-trace] id=${sourceTrace || "none"} route=fetch-source stage=provider_extraction_complete site=${sourceTraceSite} elapsed_ms=${Date.now() - pipelineStartedAt} accepted=${sharedSources.length} progressive=${progressive}`,
    );

    if (site === "kawaii" && !sharedSources.length && !cached) {
      cached = await getFromSourceCache(cKey).catch(() => null);
    }
    const fallbackKawaiiCache = site === "kawaii" && !sharedSources.length && isUsableKawaiiCache(cached)
      ? rebuildKawaiiCachedSources(cached.sources)
      : [];
    if (fallbackKawaiiCache.length) {
      console.warn("[fetch-source] Kawaii live lookup failed; using its unexpired source cache");
    }
    const responseSources = fallbackKawaiiCache.length ? fallbackKawaiiCache : sharedSources;
    if (progressive) {
      await sendProgressiveBatch(stripAnimeSlayerSubtitles(filterRequestedQuality(responseSources)));
      return;
    }
    const encSources = stripAnimeSlayerSubtitles(filterRequestedQuality(responseSources)).map(s => {
      /* استخراج headers (Referer/Origin) قبل تشفير directUrl —
         يحتاجها ExoPlayer/AVPlayer للـ CDN segments مباشرةً.
         إذا كان ref مشفَّراً (hex AES) فهو رابط proxy داخلي — لا نُرسله كـ Referer. */
      let derivedHeaders = s.headers;
      if (!derivedHeaders && s.directUrl) {
        try {
          const pu = new URL(s.directUrl.startsWith("/") ? `http://x.com${s.directUrl}` : s.directUrl);
          const ref = pu.searchParams.get("ref");
          if (ref && !isEncrypted(ref)) {
            let origin = "";
            try { origin = new URL(ref).origin; } catch {}
            derivedHeaders = origin ? { Referer: ref, Origin: origin } : { Referer: ref };
          }
        } catch { /* ignore */ }
      }
      // Existing mobile clients normalize Kawaii MP4 links back to
      // video-proxy. Mark only those requests so the server can hand the
      // signed URL through to the device instead of relaying every byte.
      if (isMobileClient && s.site === "kawaii" && s.directType === "mp4") {
        derivedHeaders = {
          ...(derivedHeaders || {}),
          "X-Nova-Kawaii-Direct": "1",
        };
      }
      if (directMode.directOnly) {
        return toDirectAnimeSource({ ...s, headers: derivedHeaders || s.headers }, directMode.clientExtract);
      }
      const wrapped = isMobileClient ? wrapForMobile({ ...s, headers: derivedHeaders || s.headers }) : s;
      // corsOk=true: لا تشفير على directUrl — RiftPlayer يحتاج URL الخام لكشف kawaii CDN
      const encDirectUrl = wrapped.directUrl
        ? (wrapped.corsOk ? wrapped.directUrl : encryptProxyUrl(wrapped.directUrl))
        : wrapped.directUrl;
      return {
        ...wrapped,
        ...(derivedHeaders ? { headers: derivedHeaders } : {}),
        directUrl: encDirectUrl,
      };
    });
    res.json({ sources: encSources });
  } catch (e: any) {
    if (progressive && res.headersSent) {
      console.warn(`[fetch-source] progressive stream failed for ${site}:`, e?.message ?? e);
      finishProgressiveResponse("fetch_failed");
    } else {
      res.status(500).json({ error: e?.message ?? String(e), sources: [] });
    }
  }
});


// ════════════════════════════════════════════════════════════════════
//  Check Arabic availability  GET /api/anime/check-arabic?t[]=title1&t[]=title2
// ════════════════════════════════════════════════════════════════════
const _arabicCheckCache = new Map<string, { time: number; ok: boolean }>();
const ARABIC_CACHE_TTL = 12 * 3600 * 1000; // 12h

router.get("/anime/check-arabic", async (req, res) => {
  // فحص حقيقي لتوفر الأنمي في المصادر العربية.
  // animelek.top معطّل/محجوب (timeout كامل من VPS والـ Replit) لذا استبدلناه
  // بـ FaselHD-DB (كتالوج GitHub JSON مباشر + مصدر موثوق مُختبر عملياً).
  // Handle both t=x&t=y and t[]=x&t[]=y patterns
  const q = req.query as Record<string, unknown>;
  const raw = q["t"] ?? q["t[]"];
  const titles: string[] = Array.isArray(raw)
    ? (raw as string[])
    : typeof raw === "string" && raw
    ? [raw]
    : [];

  if (!titles.length) { res.json({ available: [] }); return; }

  const cacheKey = "arabic-check-" + titles.join("|");
  const cached = _arabicCheckCache.get(cacheKey);
  if (cached && Date.now() - cached.time < ARABIC_CACHE_TTL) {
    res.json({ available: cached.ok ? titles : [] });
    return;
  }

  try {
    const [animeItems, movieItems] = await Promise.all([
      faselhdDbFetchSection("anime"),
      faselhdDbFetchSection("anime-movies"),
    ]);
    const allItems = [...animeItems, ...movieItems];

    const available: string[] = [];
    if (allItems.length) {
      for (const title of titles) {
        const q1 = normalize(title || "");
        const best = allItems.reduce((max, item) => {
          const clean = faselhdStripName(item.name || "");
          const slug  = (item.slug || "").replace(/-/g, " ");
          const sc = Math.max(
            similarity(q1, normalize(clean)),
            asciiSimilarity(slug, q1),
          );
          return sc > max ? sc : max;
        }, 0);
        if (best > 0.42) available.push(title);
      }
    }

    _arabicCheckCache.set(cacheKey, { time: Date.now(), ok: available.length > 0 });
    res.json({ available });
  } catch {
    res.json({ available: [] });
  }
});

// ════════════════════════════════════════════════════════════════════
//  AnimeSlayer latest episodes  GET /api/anime/anslayer-latest
//  يُستخدم في قسم "أحدث الحلقات" على الواجهة الرئيسية — كتالوج anslayer
//  الخاص به مباشرةً (anime_id + latest_episode_name + cover). نُرجع
//  معرّف AnimeSlayer وAniList منفصلين: الرابط العام وباقي المصادر يحتاجان
//  AniList، بينما مصدر AS نفسه يحتاج معرّف AnimeSlayer.
// ════════════════════════════════════════════════════════════════════
let _anslayerLatestCache: any[] | null = null;
let _anslayerLatestTs = 0;
let _anslayerLatestInflight: Promise<any[]> | null = null;
const ANSLAYER_LATEST_TTL = 2 * 60_000; // 2 دقيقة — المصدر يتغير بعد نشر الحلقة بسرعة
const ANSLAYER_LATEST_CACHE_PATH = "/opt/nova-cache/anslayer-latest.json";
const ANSLAYER_LATEST_DISK_MAX_AGE = 24 * 60 * 60_000;

function readAnslayerLatestDiskCache(): any[] | null {
  try {
    const cached = JSON.parse(readFileSync(ANSLAYER_LATEST_CACHE_PATH, "utf8"));
    const age = Date.now() - Number(cached?.ts);
    if (!Array.isArray(cached?.items) || cached.items.length === 0 || age < 0 || age > ANSLAYER_LATEST_DISK_MAX_AGE) return null;
    return cached.items;
  } catch {
    return null;
  }
}

function writeAnslayerLatestDiskCache(items: any[]): void {
  try {
    mkdirSync("/opt/nova-cache", { recursive: true });
    const tempPath = `${ANSLAYER_LATEST_CACHE_PATH}.${process.pid}.tmp`;
    writeFileSync(tempPath, JSON.stringify({ ts: Date.now(), items }), "utf8");
    renameSync(tempPath, ANSLAYER_LATEST_CACHE_PATH);
  } catch {
    // Disk cache is best-effort; the live feed must remain available without it.
  }
}

const _latestFallbackResolvedAniListCache = new Map<string, number>();
let _lastAnimeifyFallbackItems: any[] = [];
let _lastSanimeFallbackItems: any[] = [];
let _lastA4upFallbackItems: any[] = [];

async function fetchLiveFallbackLatestEpisodes(): Promise<any[]> {
  type LatestCandidate = {
    sourceId: number;
    malId?: number;
    name: string;
    english?: string;
    titleAr?: string;
    synonyms?: string[];
    episode: number;
    cover: string;
    year: string;
    updatedAt: string | null;
    origin?: "animeify" | "sanime" | "a4up";
  };

  const animeifyItems: LatestCandidate[] = [];
  const sanimeItems: LatestCandidate[] = [];
  const a4upItems: LatestCandidate[] = [];

  const tasks = [
    (async () => {
      try {
        const creds = await getAnimeifyCreds();
        if (!creds) return;
        const response = await animeifyPost(
          creds.base,
          creds.token,
          "episodes/load_latest_episodes.php",
          new URLSearchParams({ UserId: "0", Language: "AR", From: "0" }),
        );
        if (!response?.ok) return;
        const rows = await response.json() as any[];
        if (!Array.isArray(rows)) return;
        for (const row of rows) {
          const anime = row?.Anime || {};
          const episodeData = row?.Episode || {};
          const episode = parseInt(String(episodeData.Episode || episodeData.EpisodeNumber || ""), 10);
          const name = String(anime.EN_Title || "").trim();
          if (!name || !Number.isFinite(episode) || episode <= 0) continue;
          const malId = parseInt(String(anime.MalId || "0"), 10);
          const thumbnail = String(anime.Thumbnail || "").trim();
          const titleAr = [anime.AR_Title, anime.Tags]
            .map((value) => String(value || "").trim())
            .find((value) => /[\u0600-\u06FF]/.test(value))
            ?.split(",")[0]?.trim() || "";
          const year = String(anime.Aired || anime.Premiered || "").match(/\b(19\d{2}|20\d{2})\b/)?.[1] || "";
          animeifyItems.push({
            sourceId: malId > 0 ? malId : Math.abs(createHash("md5").update(name).digest().readInt32BE(0)) || 1,
            malId: malId > 0 ? malId : undefined,
            name,
            english: name,
            titleAr,
            synonyms: String(anime.Synonyms || "").split(",").map((value) => value.trim()).filter(Boolean),
            episode,
            cover: thumbnail
              ? (thumbnail.startsWith("http") ? thumbnail : `https://animeify.net/animeify/files/thumbnails/${thumbnail}`)
              : "",
            year,
            updatedAt: episodeData.Released || episodeData.AddedAt || null,
            origin: "animeify",
          });
        }
        if (animeifyItems.length > 0) _lastAnimeifyFallbackItems = animeifyItems;
      } catch {}
    })(),
    (async () => {
      try {
        const response = await fetch(`${SANIME_API}latest`, {
          headers: { "User-Agent": SANIME_UA, Accept: "application/json" },
          signal: AbortSignal.timeout(6500),
        });
        if (!response.ok) return;
        const payload = await response.json() as any;
        const rows: any[] = Array.isArray(payload?.latest) ? payload.latest : (Array.isArray(payload) ? payload : []);
        for (const row of rows.slice(0, 28)) {
          const name = String(row?.name || row?.title || "").trim();
          const match = String(row?.epName || row?.episode || "").match(/(\d+)/);
          const episode = match ? parseInt(match[1], 10) : NaN;
          if (!name || !Number.isFinite(episode) || episode <= 0) continue;
          sanimeItems.push({
            sourceId: parseInt(String(row?.id || "0"), 10) || Math.abs(createHash("md5").update(name).digest().readInt32BE(0)) || 1,
            name,
            english: name,
            episode,
            cover: String(row?.image || row?.poster || "").trim(),
            year: String(row?.year || "").trim(),
            updatedAt: row?.date || null,
            origin: "sanime",
          });
        }
        if (sanimeItems.length > 0) _lastSanimeFallbackItems = sanimeItems;
      } catch {}
    })(),
    (async () => {
      try {
        const html = await a4up2Fetch(`${A4UP2_BASE}/episode/`, 6500);
        const cardRe = /<img[^>]+src="([^"]+)"[^>]+alt="([^"]*?)\s+الحلقة\s+(\d+)[^"]*"/gi;
        for (const match of html.matchAll(cardRe)) {
          const name = match[2].trim();
          const episode = parseInt(match[3], 10);
          if (!name || !Number.isFinite(episode) || episode <= 0) continue;
          a4upItems.push({
            sourceId: Math.abs(createHash("md5").update(name).digest().readInt32BE(0)) || 1,
            name,
            english: name,
            episode,
            cover: match[1].trim(),
            year: "",
            updatedAt: null,
            origin: "a4up",
          });
        }
        if (a4upItems.length > 0) _lastA4upFallbackItems = a4upItems;
      } catch {}
    })(),
  ];
  await Promise.allSettled(tasks);

  const effAnimeify: LatestCandidate[] = animeifyItems.length > 0 ? animeifyItems : _lastAnimeifyFallbackItems;
  const effSanime: LatestCandidate[] = sanimeItems.length > 0 ? sanimeItems : _lastSanimeFallbackItems;
  const effA4up: LatestCandidate[] = a4upItems.length > 0 ? a4upItems : _lastA4upFallbackItems;

  // Deterministic merge: put today's SAnime releases first, then interleave Animeify, SAnime, and A4up
  // so the order never flips based on which HTTP server responded faster.
  const todayIso = new Date().toISOString().slice(0, 10);
  const collected: LatestCandidate[] = [];
  for (const s of effSanime) {
    if (s.updatedAt === todayIso) collected.push(s);
  }
  const maxLen = Math.max(effAnimeify.length, effSanime.length, effA4up.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < effAnimeify.length) collected.push(effAnimeify[i]);
    if (i < effSanime.length && effSanime[i].updatedAt !== todayIso) collected.push(effSanime[i]);
    if (i < effA4up.length) collected.push(effA4up[i]);
  }

  if (!collected.length) return [];

  const deduped = new Map<string, LatestCandidate>();
  for (const item of collected) {
    const key = normalizeAniTitle(item.name);
    const existing = deduped.get(key);
    if (!existing || item.episode > existing.episode) {
      deduped.set(key, existing ? {
        ...item,
        titleAr: item.titleAr || existing.titleAr,
        synonyms: Array.from(new Set([...(existing.synonyms || []), ...(item.synonyms || [])])),
      } : item);
    }
  }

  const selected = Array.from(deduped.values()).slice(0, 35);
  const resolvedRows = await Promise.all(selected.map(async (item, index) => {
    const normKey = normalizeAniTitle(item.name);
    let animeId: number | undefined = _latestFallbackResolvedAniListCache.get(normKey);
    if (!animeId && index < 25) {
      animeId = await Promise.race([
        resolveAniListIdForSource(item.name, item.english || null, item.synonyms || [], item.titleAr || null),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2200)),
      ]);
      if (animeId && animeId > 0) {
        _latestFallbackResolvedAniListCache.set(normKey, animeId);
      }
    }
    const meta = animeId ? getCachedAniListSourceMeta(animeId) : undefined;
    const existingAr = item.titleAr || (/[\u0600-\u06FF]/.test(item.name) ? item.name : "");
    const titleAr = existingAr || await getArabicAnimeTitleById(animeId || 0, {
      english: meta?.english || item.english || item.name,
      romaji: meta?.romaji || item.name,
      native: meta?.native || "",
      synonyms: item.synonyms || [],
    });
    return {
      anslayerId: item.sourceId,
      sourceId: item.sourceId,
      animeId: animeId || null,
      anilistId: animeId || null,
      malId: item.malId || null,
      name: meta?.english || meta?.romaji || item.name,
      romaji: meta?.romaji || item.name,
      english: meta?.english || item.english || item.name,
      native: meta?.native || "",
      title_ar: titleAr,
      titleAr,
      titleVariants: Array.from(new Set([meta?.romaji, meta?.english, item.name, ...(item.synonyms || []), titleAr].filter(Boolean))),
      episode: item.episode,
      cover: item.cover,
      year: item.year,
      updatedAt: item.updatedAt,
    };
  }));

  // Final deduplication by resolved animeId (merges English Animeify row + Romaji SAnime row of the same anime)
  const finalById = new Map<string, any>();
  for (const row of resolvedRows) {
    const k = row.animeId ? `ani:${row.animeId}` : `title:${normalizeAniTitle(row.name)}`;
    const prev = finalById.get(k);
    if (!prev) {
      finalById.set(k, row);
    } else {
      const pick = row.episode > prev.episode ? row : prev;
      finalById.set(k, {
        ...pick,
        titleAr: pick.titleAr || prev.titleAr || "",
        title_ar: pick.title_ar || prev.title_ar || "",
        titleVariants: Array.from(new Set([...(prev.titleVariants || []), ...(row.titleVariants || [])])),
      });
    }
  }
  return Array.from(finalById.values());
}

async function fetchAnslayerBaseLatestItems(): Promise<any[]> {
  try {
    const data = await anslayerGet("animes/get-published-animes", { list_type: "latest_updated_episode_new", page: 1 });
    const candidates = [
      data?.response?.data,
      data?.response?.data?.items,
      data?.data?.items,
      data?.items,
      data?.data,
    ];
    const list: any[] =
      candidates.find((value) => Array.isArray(value) && value.length > 0) ||
      candidates.find(Array.isArray) ||
      [];
    if (list.length === 0) {
      return await fetchLiveFallbackLatestEpisodes();
    }
    const rawItems = list.map((item: any) => {
      const epMatch = String(item.latest_episode_name || "").match(/(\d+)/);
      /* Preserve an AniList id supplied by AnimeSlayer. Its anime_id is a
         different namespace, and KW requires the AniList id. */
      const upstreamAniListId = [
        item.anilist_id, item.anilistId, item.anilistID, item.anime_anilist_id,
        item.anime?.anilist_id, item.anime?.anilistId,
      ].map((value) => Number(value))
        .find((value) => Number.isInteger(value) && value > 0);
      return {
        anslayerId: parseInt(item.anime_id, 10),
        anilistId: upstreamAniListId,
        name: item.anime_name || "",
        episode: epMatch ? parseInt(epMatch[1], 10) : null,
        cover: item.anime_cover_image_url || "",
        year: item.anime_release_year || "",
        updatedAt: item.latest_episode_at || item.latest_episode_date ||
          item.updated_at || item.updatedAt || null,
      };
    }).filter((it: any) => it.anslayerId && it.episode);

    const items = (await Promise.all(rawItems.map(async (item: any) => {
      const directAr = /[\u0600-\u06FF]/.test(item.name) ? item.name : "";
      const titleAr = directAr || await getArabicAnimeTitleById(item.anilistId || 0, {
        english: item.name,
        romaji: item.name,
        synonyms: [],
      });
      return {
        ...item,
        animeId: item.anilistId || null,
        anilistId: item.anilistId || null,
        title_ar: titleAr,
        titleAr,
        titleVariants: [item.name].filter(Boolean),
        romaji: item.name,
        english: "",
        native: "",
      };
    }))).filter((item: any) => (item.animeId || item.anslayerId) && item.episode);

    if (items.length > 0) return items;
  } catch (e: any) {
    console.warn("[AnimeSlayer] latest feed request failed:", e?.message || String(e));
  }
  return await fetchLiveFallbackLatestEpisodes().catch(() => []);
}

const ANSLAYER_LATEST_REFRESH_DEADLINE_MS = 25_000;

function refreshAnslayerLatest(): Promise<any[]> {
  if (_anslayerLatestInflight) return _anslayerLatestInflight;
  const work = (async () => {
    const [baseRes, riftRes] = await Promise.allSettled([
      fetchAnslayerBaseLatestItems(),
      fetchAnimeRiftLatestEpisodes(),
    ]);
    const baseItems = baseRes.status === "fulfilled" && Array.isArray(baseRes.value) ? baseRes.value : [];
    const riftItems = riftRes.status === "fulfilled" && Array.isArray(riftRes.value) ? riftRes.value : [];
    return mergeLatestEpisodesWithAnimeRift(baseItems, riftItems);
  })();
  // Hard deadline: a hung upstream await must never pin the inflight promise
  // (and every later request) forever. On deadline we keep serving stale and
  // clear inflight so the next request can retry the refresh.
  _anslayerLatestInflight = Promise.race([
    work,
    new Promise<any[]>((resolve) => setTimeout(() => resolve([]), ANSLAYER_LATEST_REFRESH_DEADLINE_MS)),
  ]).then((items) => {
    if (items.length > 0) {
      _anslayerLatestCache = items;
      _anslayerLatestTs = Date.now();
      writeAnslayerLatestDiskCache(items);
    }
    return items;
  }).catch((e: any) => {
    console.warn("[Latest] latest feed refresh failed:", e?.message || String(e));
    return [] as any[];
  }).finally(() => {
    _anslayerLatestInflight = null;
  });
  return _anslayerLatestInflight;
}

router.get("/anime/anslayer-latest", async (req, res) => {
  try {
    if (!_anslayerLatestCache) {
      _anslayerLatestCache = readAnslayerLatestDiskCache();
      if (_anslayerLatestCache) _anslayerLatestTs = 0;
    }
    res.setHeader("Cache-Control", "no-store");
    // Stale-while-revalidate: any cached feed (memory or disk, up to 24h)
    // is served immediately; refresh runs in background. The homepage must
    // never sit on skeletons waiting for upstream sources.
    if (_anslayerLatestCache?.length) {
      const stale = Date.now() - _anslayerLatestTs >= ANSLAYER_LATEST_TTL;
      if (stale) void refreshAnslayerLatest();
      res.json({ items: _anslayerLatestCache, stale });
      return;
    }
    const items = await refreshAnslayerLatest();
    if (items.length === 0) {
      res.status(503).json({ items: [], error: "Latest episodes feed unavailable" });
      return;
    }
    res.json({ items });
  } catch (e: any) {
    console.warn("[Latest] latest feed request failed:", e?.message || String(e));
    res.setHeader("Cache-Control", "no-store");
    if (_anslayerLatestCache?.length) {
      res.json({ items: _anslayerLatestCache, stale: true });
      return;
    }
    res.status(503).json({ items: [], error: "Latest episodes feed unavailable" });
  }
});

// ════════════════════════════════════════════════════════════════════
//  AW Latest  GET /api/anime/aw-latest
//  أحدث الحلقات من aw_links (قاعدة AnimeWitcher) — 30 أنمي مرتبة بآخر import
// ════════════════════════════════════════════════════════════════════
let _awLatestCache: any[] | null = null;
let _awLatestTs = 0;
const AW_LATEST_TTL = 5 * 60_000; // 5 دقائق

router.get("/anime/aw-latest", async (req, res) => {
  try {
    if (_awLatestCache && Date.now() - _awLatestTs < AW_LATEST_TTL) {
      res.json({ items: _awLatestCache });
      return;
    }
    // اقرأ نافذة أكبر من aw_links لأن AnimeWitcher يخزن عدة صفوف للحلقة
    // (سيرفر/جودة). ثم اختر أحدث حلقة فعلية لكل أنمي، لا أول صف مستورد فقط.
    const rows = await sbSelect<AwLinkRow>("aw_links", {
      "order": "imported_at.desc",
    }, { limit: 2000, select: "anime_id,anime_name,anilist_id,ep_number,imported_at" });

    const latestByAnime = new Map<string, AwLinkRow>();
    for (const row of rows) {
      const previous = latestByAnime.get(row.anime_id);
      const rowEp = Number(row.ep_number) || 0;
      const previousEp = Number(previous?.ep_number) || 0;
      const rowTime = new Date(row.imported_at).getTime();
      const previousTime = previous ? new Date(previous.imported_at).getTime() : 0;
      if (!previous || rowEp > previousEp || (rowEp === previousEp && rowTime > previousTime)) {
        latestByAnime.set(row.anime_id, row);
      }
    }

    const candidates = Array.from(latestByAnime.values())
      .sort((a, b) => new Date(b.imported_at).getTime() - new Date(a.imported_at).getTime())
      .slice(0, 40);
    const items = (await Promise.all(candidates.map(async r => {
      let anilistId = r.anilist_id || undefined;
      if (!anilistId) anilistId = await resolveAniListIdForSource(r.anime_name || r.anime_id, null, [], null);
      const meta = anilistId ? getCachedAniListSourceMeta(anilistId) : undefined;
      const titleAr = await getArabicAnimeTitleById(anilistId || 0, { english: meta?.english || r.anime_name || r.anime_id, romaji: meta?.romaji || r.anime_name || r.anime_id });
      return {
        animeId: anilistId || null,
        anilistId: anilistId || null,
        awAnimeId: String(r.anime_id || ""),
        name: r.anime_name || r.anime_id,
        episode: Number(r.ep_number) || null,
        cover: anilistId ? `https://img.anili.st/media/${anilistId}` : "",
        updatedAt: r.imported_at || null,
        title_ar: titleAr,
        titleAr,
        titleVariants: meta?.titles || [r.anime_name || r.anime_id].filter(Boolean),
        romaji: meta?.romaji || r.anime_name || r.anime_id,
        english: meta?.english || "",
        native: meta?.native || "",
        source: "animewitcher",
      };
    }))).filter(item => item.name && item.episode).slice(0, 30);

    _awLatestCache = items;
    _awLatestTs    = Date.now();
    res.json({ items });
  } catch (e: any) {
    res.json({ items: _awLatestCache || [], error: e?.message });
  }
});

// ── ANIFOX latest episodes ────────────────────────────────────────────────
// Uses the imported ANIFOX catalog so the homepage does not fan out thousands
// of provider requests just to discover recently added episodes.
let _anifoxLatestCache: any[] | null = null;
let _anifoxLatestTs = 0;
const ANIFOX_LATEST_TTL = 3 * 60_000;
const ANIFOX_LATEST_STALE_TTL = 6 * 60 * 60_000;

router.get("/anime/anifox-latest", async (_req, res) => {
  try {
    if (_anifoxLatestCache && Date.now() - _anifoxLatestTs < ANIFOX_LATEST_TTL) {
      res.setHeader("Cache-Control", "no-store");
      return void res.json({ items: _anifoxLatestCache });
    }

    // Supabase REST caps row responses at 1,000; read a bounded recent window
    // in pages, then keep only the newest episode for each ANIFOX title.
    const pageOffsets = [0, 1000, 2000];
    const pages = await Promise.all(pageOffsets.map((offset) =>
      sbSelect<any>("source_catalog_episodes", {
        provider: "eq.anifox",
        order: "first_seen_at.desc",
      }, {
        limit: 1000,
        offset,
        select: "id,title_id,provider_episode_id,season_number,episode_number,episode_label,title,air_date,episode_status,first_seen_at,provider_metadata",
        strict: true,
      }),
    ));
    const episodes = pages.flat();
    const latestByTitle = new Map<string, any>();
    for (const episode of episodes) {
      const titleId = String(episode.title_id || "");
      const episodeNumber = Number(episode.episode_number);
      const seasonNumber = Number(episode.season_number) || 1;
      if (!titleId || !Number.isFinite(episodeNumber) || episodeNumber <= 0) continue;
      if (["dead", "unsupported", "failed"].includes(String(episode.episode_status || "").toLowerCase())) continue;
      const previous = latestByTitle.get(titleId);
      if (
        !previous ||
        seasonNumber > (Number(previous.season_number) || 1) ||
        (seasonNumber === (Number(previous.season_number) || 1) &&
          episodeNumber > Number(previous.episode_number))
      ) {
        latestByTitle.set(titleId, episode);
      }
    }

    const catalogTime = (episode: any) => {
      const timestamp = Date.parse(String(episode.first_seen_at || episode.air_date || ""));
      return Number.isFinite(timestamp) ? timestamp : 0;
    };
    const candidates = [...latestByTitle.values()]
      .sort((a, b) => catalogTime(b) - catalogTime(a))
      .slice(0, 120);
    const titleIds = [...new Set(candidates.map((item) => String(item.title_id)))];
    const titleRows = titleIds.length
      ? await sbSelect<any>("source_catalog_titles", {
          provider: "eq.anifox",
          id: `in.(${titleIds.join(",")})`,
        }, {
          limit: titleIds.length,
          select: "id,provider_title_id,title,title_en,title_ar,title_native,media_type,release_year,poster_url",
          strict: true,
        })
      : [];
    const titlesById = new Map(titleRows.map((title) => [String(title.id), title]));
    const items = candidates.flatMap((episode) => {
      const title = titlesById.get(String(episode.title_id));
      if (!title) return [];
      const mediaType = String(title.media_type || "").toLowerCase();
      if (mediaType.includes("movie") || mediaType.includes("film")) return [];
      const providerTitleId = String(title.provider_title_id || "").trim();
      const name = String(title.title_en || title.title || "").trim();
      const episodeNumber = Number(episode.episode_number);
      if (!providerTitleId || !name || !Number.isFinite(episodeNumber) || episodeNumber <= 0) return [];
      return [{
        source: "anifox",
        providerTitleId,
        anifoxId: providerTitleId,
        name,
        romaji: String(title.title || name),
        english: String(title.title_en || ""),
        native: String(title.title_native || ""),
        titleAr: String(title.title_ar || ""),
        title_ar: String(title.title_ar || ""),
        titleVariants: [...new Set([title.title, title.title_en, title.title_native]
          .map((value) => String(value || "").trim()).filter(Boolean))],
        episode: episodeNumber,
        season: Number(episode.season_number) || 1,
        cover: String(title.poster_url || ""),
        year: title.release_year ? String(title.release_year) : "",
        updatedAt: episode.first_seen_at || episode.air_date || null,
      }];
    }).slice(0, 40);

    if (!items.length) {
      if (_anifoxLatestCache?.length && Date.now() - _anifoxLatestTs < ANIFOX_LATEST_STALE_TTL) {
        res.setHeader("Cache-Control", "no-store");
        return void res.json({ items: _anifoxLatestCache, stale: true });
      }
      res.setHeader("Cache-Control", "no-store");
      return void res.status(503).json({ items: [], error: "ANIFOX latest catalog is unavailable" });
    }

    _anifoxLatestCache = items;
    _anifoxLatestTs = Date.now();
    res.setHeader("Cache-Control", "no-store");
    return void res.json({ items });
  } catch (error: any) {
    console.warn("[ANIFOX] latest feed request failed:", error?.message || String(error));
    res.setHeader("Cache-Control", "no-store");
    if (_anifoxLatestCache?.length && Date.now() - _anifoxLatestTs < ANIFOX_LATEST_STALE_TTL) {
      return void res.json({ items: _anifoxLatestCache, stale: true });
    }
    return void res.status(503).json({ items: [], error: "ANIFOX latest catalog is unavailable" });
  }
});

// ════════════════════════════════════════════════════════════════════
//  Arabic Dub Check  GET /api/anime/arabic-dub-check?malId=
//  Source: MyDubList (Joelis57) — 321 confirmed Arabic-dubbed anime
//  Returns { isDubbed: boolean, confidence: string|null }
// ════════════════════════════════════════════════════════════════════
const MYDUBLIST_URL =
  "https://raw.githubusercontent.com/Joelis57/MyDubList/main/dubs/dubbed_arabic.json";
let _mydubCache: Record<string, string> | null = null;
let _mydubCacheTs = 0;
const MYDUB_TTL = 24 * 3_600_000;

async function fetchMyDubList(): Promise<Record<string, string>> {
  if (_mydubCache && Date.now() - _mydubCacheTs < MYDUB_TTL) return _mydubCache;
  try {
    const r = await fetch(MYDUBLIST_URL, {
      headers: { "User-Agent": "NovaApp/1.0" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return _mydubCache ?? {};
    const data = await r.json() as any;
    // شكل البيانات: { "mal_id": "confidence", ... }
    // أو مصفوفة: [{ mal_id, confidence }, ...]
    const out: Record<string, string> = {};
    if (Array.isArray(data)) {
      for (const entry of data) {
        const id = String(entry.mal_id ?? entry.malId ?? "");
        const conf = String(entry.confidence ?? entry.level ?? "");
        if (id) out[id] = conf;
      }
    } else if (typeof data === "object") {
      for (const [k, v] of Object.entries(data)) {
        out[k] = String(v);
      }
    }
    _mydubCache = out;
    _mydubCacheTs = Date.now();
    return out;
  } catch { return _mydubCache ?? {}; }
}

router.get("/anime/arabic-dub-check", async (req, res) => {
  const malId = String(req.query.malId || req.query.mal_id || "").trim();
  if (!malId) { res.json({ isDubbed: false, confidence: null }); return; }
  try {
    const list = await fetchMyDubList();
    const conf = list[malId] ?? null;
    res.json({ isDubbed: conf !== null, confidence: conf });
  } catch {
    res.json({ isDubbed: false, confidence: null });
  }
});

// ════════════════════════════════════════════════════════════════════
//  Trailer  GET /api/anime/trailer?tmdbId=&lang=ar
//  Source: trailerdb (mhadifilms) — 330k+ trailers mapped to TMDB
//  Returns { youtubeId: string|null, url: string|null }
// ════════════════════════════════════════════════════════════════════
const trailerCache = new Map<string, { ts: number; youtubeId: string | null }>();
const TRAILER_TTL = 48 * 3_600_000;

router.get("/anime/trailer", async (req, res) => {
  const tmdbId = String(req.query.tmdbId || req.query.tmdb_id || "").trim();
  const lang   = String(req.query.lang || "ar").trim();
  if (!tmdbId) { res.json({ youtubeId: null, url: null }); return; }

  const ck = `${tmdbId}:${lang}`;
  const hit = trailerCache.get(ck);
  if (hit && Date.now() - hit.ts < TRAILER_TTL) {
    const id = hit.youtubeId;
    res.json({ youtubeId: id, url: id ? `https://www.youtube.com/watch?v=${id}` : null });
    return;
  }

  try {
    const sql = `SELECT youtube_id FROM trailers WHERE tmdb_id=${encodeURIComponent(tmdbId)} AND language='${encodeURIComponent(lang)}' LIMIT 1`;
    const r = await fetch(
      `https://trailerdb.workers.dev/query?sql=${encodeURIComponent(sql)}`,
      { headers: { "User-Agent": "NovaApp/1.0" }, signal: AbortSignal.timeout(8000) },
    );
    let youtubeId: string | null = null;
    if (r.ok) {
      const data = await r.json() as any;
      youtubeId = data?.results?.[0]?.youtube_id ?? data?.[0]?.youtube_id ?? null;
    }
    // Fallback: English trailer if no Arabic
    if (!youtubeId && lang !== "en") {
      const sqlEn = `SELECT youtube_id FROM trailers WHERE tmdb_id=${encodeURIComponent(tmdbId)} AND language='en' LIMIT 1`;
      const r2 = await fetch(
        `https://trailerdb.workers.dev/query?sql=${encodeURIComponent(sqlEn)}`,
        { headers: { "User-Agent": "NovaApp/1.0" }, signal: AbortSignal.timeout(6000) },
      );
      if (r2.ok) {
        const d2 = await r2.json() as any;
        youtubeId = d2?.results?.[0]?.youtube_id ?? d2?.[0]?.youtube_id ?? null;
      }
    }
    trailerCache.set(ck, { ts: Date.now(), youtubeId });
    res.json({ youtubeId, url: youtubeId ? `https://www.youtube.com/watch?v=${youtubeId}` : null });
  } catch {
    res.json({ youtubeId: null, url: null });
  }
});

// ════════════════════════════════════════════════════════════════════
//  ID Map  GET /api/anime/id-map?anilistId=
//  Source: anime-mapper (subhajeetch-fl) — 30k+ anime, all ID mappings
//  Returns { malId, anilistId, tmdbId, tvdbId, anidbId, kitsuId, ... }
// ════════════════════════════════════════════════════════════════════
const idMapCache = new Map<string, { ts: number; data: any }>();
const IDMAP_TTL  = 72 * 3_600_000;

router.get("/anime/id-map", async (req, res) => {
  const anilistId = String(req.query.anilistId || req.query.anilist_id || "").trim();
  if (!anilistId) { res.json({}); return; }

  const hit = idMapCache.get(anilistId);
  if (hit && Date.now() - hit.ts < IDMAP_TTL) { res.json(hit.data); return; }

  try {
    const r = await fetch(
      `https://cdn.jsdelivr.net/gh/subhajeetch-fl/anime-mapper@main/data/anime/000/${anilistId}.json`,
      { headers: { "User-Agent": "NovaApp/1.0" }, signal: AbortSignal.timeout(8000) },
    );
    if (!r.ok) { res.json({}); return; }
    const data = await r.json() as any;
    const normalized = {
      anilistId:  data.anilist_id   ?? data.anilistId   ?? Number(anilistId),
      malId:      data.mal_id       ?? data.malId       ?? null,
      tmdbId:     data.tmdb_id      ?? data.tmdbId      ?? null,
      tvdbId:     data.tvdb_id      ?? data.tvdbId      ?? null,
      anidbId:    data.anidb_id     ?? data.anidbId     ?? null,
      kitsuId:    data.kitsu_id     ?? data.kitsuId     ?? null,
      traktId:    data.trakt_id     ?? data.traktId     ?? null,
      episodes:   data.episodes     ?? null,
    };
    idMapCache.set(anilistId, { ts: Date.now(), data: normalized });
    res.json(normalized);
  } catch {
    res.json({});
  }
});

// ════════════════════════════════════════════════════════════════════
//  Probe  GET /api/anime/probe?url=
// ════════════════════════════════════════════════════════════════════
router.get("/anime/probe", async (req, res) => {
  const rawUrl = ((req.query.url as string) || "").trim();
  if (!rawUrl) { res.status(400).json({ ok: false }); return; }
  let url: string;
  try { url = decodeURIComponent(rawUrl); } catch { url = rawUrl; }
  if (!(await isSafeExternalUrlResolved(url))) { res.status(400).json({ ok: false, error: "unsafe url" }); return; }
  try {
    const r = await fetchExternalSafely(url, {
      method: "HEAD",
      headers: { "User-Agent": BROWSER_UA, Accept: "*/*" },
      signal: AbortSignal.timeout(8000),
    });
    res.json({ ok: r.ok || r.status === 206, status: r.status, contentType: r.headers.get("content-type") });
  } catch (e: any) {
    res.json({ ok: false, error: e?.message });
  }
});

const STARDIMA_ERROR_MESSAGES: Record<string, string> = {
  expired: "انتهت صلاحية رابط هذا الخادم أو لم يعد موجودًا. اختر خادمًا آخر.",
  dead: "رابط هذا الخادم لم يعد موجودًا. اختر خادمًا آخر.",
  blocked: "المصدر يحجب طلب التشغيل حاليًا. جرّب خادمًا آخر أو أعد المحاولة لاحقًا.",
  unsupported: "هذا الخادم يعرض صفحة خارجية أو صيغة لا يدعمها المشغل الداخلي.",
  unreachable: "تعذر التحقق من الوسائط الآن. لم يُسجّل هذا الخادم على أنه صالح.",
};

function catalogMetadata(value: unknown): Record<string, any> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return { ...(value as Record<string, any>) };
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {}
  }
  return {};
}

function statusForStardimaHealth(state: string): string {
  if (state === "verified") return "media_verified";
  if (state === "dead" || state === "expired") return "dead";
  if (state === "unsupported") return "unsupported";
  return "link_found";
}

async function saveStardimaHealth(
  server: any,
  pageUrl: string,
  health: Record<string, unknown>,
): Promise<boolean> {
  const checkedAt = String(health.checked_at || new Date().toISOString());
  const metadata = {
    ...catalogMetadata(server.provider_metadata),
    page_url: pageUrl,
    health,
  };
  await sbPatch("source_catalog_servers", { id: `eq.${server.id}` }, {
    availability_status: statusForStardimaHealth(String(health.state || "")),
    last_checked_at: checkedAt,
    provider_metadata: metadata,
  });
  const updated = await sbSelect<any>("source_catalog_servers", {
    id: `eq.${server.id}`,
    provider: "eq.stardima_catalog",
  }, {
    limit: 1,
    select: "id,availability_status,last_checked_at,provider_metadata",
    strict: true,
  });
  const persisted = updated[0];
  return Boolean(
    persisted &&
    String(persisted.availability_status) === statusForStardimaHealth(String(health.state || "")) &&
    catalogMetadata(persisted.provider_metadata).health?.checked_at === checkedAt,
  );
}

router.post("/anime/stardima/resolve", async (req: Request, res) => {
  const serverId = Number(req.body?.serverId);
  if (!Number.isSafeInteger(serverId) || serverId <= 0) {
    return void res.status(400).json({ error: "معرّف الخادم غير صالح." });
  }
  const requestIp = String(req.ip || req.socket.remoteAddress || "unknown");
  if (!checkRateLimit(`stardima-resolve:${requestIp}`, 12, 60_000)) {
    return void res.status(429).json({ error: "طلبات فحص كثيرة. انتظر قليلًا ثم أعد المحاولة." });
  }

  try {
    const rows = await sbSelect<any>("source_catalog_servers", {
      id: `eq.${serverId}`,
      provider: "eq.stardima_catalog",
    }, {
      limit: 1,
      select: "id,episode_id,provider,server_key,server_name,quality,language,source_kind,source_host,availability_status,last_checked_at,provider_metadata",
      strict: true,
    });
    const server = rows[0];
    if (!server) return void res.status(404).json({ error: "خادم StarDima غير موجود في الكتالوج." });

    const oldMetadata = catalogMetadata(server.provider_metadata);
    const pageUrl = String(oldMetadata.page_url || "").trim();
    if (oldMetadata.health?.state === "source_removed") {
      return void res.status(410).json({
        error: "أزال StarDima هذا الخادم من قائمة الحلقة. حدّث القائمة واختر خادمًا آخر.",
        state: "source_removed",
      });
    }
    const fail = async (state: string, reason: string, status: number | null = null, finalUrl: string | null = null) => {
      const checkedAt = new Date().toISOString();
      const health = {
        state,
        reason,
        checked_at: checkedAt,
        ...(status != null ? { http_status: status } : {}),
        ...(finalUrl && isSafeExternalUrl(finalUrl) ? { final_host: new URL(finalUrl).hostname } : {}),
      };
      const persisted = await saveStardimaHealth(server, pageUrl, health);
      if (!persisted) {
        logger.warn({ serverId, state }, "stardima health state could not be persisted");
        return void res.status(503).json({
          error: "تعذر حفظ نتيجة فحص الخادم. لم يبدأ التشغيل.",
          state,
        });
      }
      const httpStatus = state === "blocked" || state === "unreachable" ? 502 : 422;
      return void res.status(httpStatus).json({
        error: STARDIMA_ERROR_MESSAGES[state] || STARDIMA_ERROR_MESSAGES.unreachable,
        state,
        reason,
      });
    };

    if (!pageUrl || !isSafeExternalUrl(pageUrl)) {
      return await fail("unsupported", "unsafe_or_missing_catalog_url");
    }
    const page = new URL(pageUrl);
    if (server.source_host && String(server.source_host).toLowerCase() !== page.hostname.toLowerCase()) {
      return await fail("unsupported", "catalog_host_mismatch");
    }

    const directType = stardimaPlayableType(pageUrl);
    const directReference = String(server.source_kind || "") === "direct_media" || Boolean(directType);
    let extracted: { url: string; type: "hls" | "mp4" } | null = directReference
      ? { url: pageUrl, type: directType || "mp4" }
      : null;

    if (!directReference) {
      if (!isAllowedStardimaPageUrl(pageUrl)) {
        return await fail("unsupported", "page_host_not_approved");
      }
      try {
        extracted = await extractVideoDeep(pageUrl, pageUrl, { safeExternal: true });
      } catch {
        extracted = null;
      }
    }
    if (!extracted?.url) {
      return await fail("unsupported", "no_extractable_media");
    }

    let extractedUrl = "";
    try {
      extractedUrl = new URL(extracted.url, pageUrl).href;
    } catch {}
    if (!extractedUrl || !isSafeExternalUrl(extractedUrl)) {
      return await fail("blocked", "unsafe_extracted_media_url");
    }

    const probe = await probeStardimaMediaUrl(extractedUrl, {
      referer: pageUrl,
      safeUrl: isSafeExternalUrl,
      maxBytes: 2048,
      timeoutMs: 4500,
    });
    if (!probe.ok || !probe.finalUrl || !probe.type) {
      const state = probe.state === "expired" || probe.state === "dead"
        ? probe.state
        : probe.state === "blocked" || probe.state === "unreachable"
          ? probe.state
          : "unsupported";
      return await fail(state, probe.reason || "media_probe_failed", probe.status, probe.finalUrl);
    }

    const checkedAt = new Date().toISOString();
    const health = {
      state: "verified",
      reason: null,
      checked_at: checkedAt,
      http_status: probe.status,
      media_type: probe.type,
      content_type: probe.contentType || null,
      final_host: new URL(probe.finalUrl).hostname,
    };
    if (!await saveStardimaHealth(server, pageUrl, health)) {
      logger.warn({ serverId }, "verified StarDima link could not persist its health state");
      return void res.status(503).json({
        error: "تم العثور على وسيط لكن تعذر حفظ نتيجة فحصه. لم يبدأ التشغيل.",
        state: "unreachable",
      });
    }

    res.setHeader("Cache-Control", "no-store");
    return void res.json({
      directUrl: probe.finalUrl,
      type: probe.type,
      quality: String(server.quality || "").trim() || null,
      serverName: String(server.server_name || server.source_host || "StarDima"),
      sourceHost: String(server.source_host || page.hostname),
      headers: { Referer: pageUrl, Origin: page.origin },
      health: { state: "verified", checkedAt },
    });
  } catch (error: any) {
    logger.warn({ serverId, error: String(error?.message || error).slice(0, 160) }, "StarDima link resolution failed");
    return void res.status(503).json({
      error: "تعذر فحص رابط StarDima الآن. أعد المحاولة أو اختر خادمًا آخر.",
      state: "unreachable",
    });
  }
});


// ════════════════════════════════════════════════════════════════════
//  Extract Video  GET /api/anime/extract-video?url=
// ════════════════════════════════════════════════════════════════════
router.get("/anime/extract-video", async (req, res) => {
  const rawUrl = ((req.query.url as string) || "").trim();
  if (!rawUrl) { res.status(400).json({ error: "url required" }); return; }
  let url: string;
  try { url = decodeURIComponent(rawUrl); } catch { url = rawUrl; }
  if (!(await isSafeExternalUrlResolved(url))) { res.status(400).json({ error: "unsafe url" }); return; }
  try {
    const result = await extractVideoDeep(url, url);
    if (result) {
      res.json({ directUrl: result.url, type: result.type });
    } else {
      res.status(404).json({ error: "no video found" });
    }
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? String(e) });
  }
});


// ════════════════════════════════════════════════════════════════════
//  Subtitles  GET /api/anime/subtitles?title=&ep=&season=
//  Returns { lang: string|null, content: string|null }
//  Uses SUBDL_API_KEY env var (free key from subdl.com)
//  Falls back gracefully to null when no key or no subtitles found
// ════════════════════════════════════════════════════════════════════
const subCache = new Map<string, { lang: string | null; content: string | null; ts: number }>();
const SUB_TTL  = 24 * 3_600_000;

router.get("/anime/subtitles", async (req, res) => {
  const title  = ((req.query.title  as string) || "").trim();
  const ep     = parseInt((req.query.ep     as string) || "1");
  const season = parseInt((req.query.season as string) || "1");
  if (!title) { res.json({ lang: null, content: null }); return; }

  const ck = `sub:${title.toLowerCase()}:${season}:${ep}`;
  const cached = subCache.get(ck);
  if (cached && Date.now() - cached.ts < SUB_TTL) {
    res.json({ lang: cached.lang, content: cached.content }); return;
  }

  const apiKey = (process.env.SUBDL_API_KEY || "").trim();
  if (apiKey) {
    try {
      const searchUrl = `https://api.subdl.com/api/v1/subtitles?api_key=${apiKey}&film_name=${encodeURIComponent(title)}&season_number=${season}&episode_number=${ep}&languages=AR&subs_per_page=5`;
      const r = await fetch(searchUrl, {
        headers: { "User-Agent": BROWSER_UA },
        signal: AbortSignal.timeout(10000),
      });
      if (r.ok) {
        const data = await r.json() as any;
        const subs: any[] = (data.subtitles || []).filter((s: any) => s.url);
        if (subs.length) {
          const dlPath = subs[0].url as string;
          const dlUrl = dlPath.startsWith("http") ? dlPath : `https://dl.subdl.com${dlPath}`;
          const sr = await fetch(dlUrl, {
            headers: { "User-Agent": BROWSER_UA },
            signal: AbortSignal.timeout(15000),
          });
          if (sr.ok) {
            const ct = sr.headers.get("content-type") || "";
            if (!ct.includes("zip") && !dlUrl.endsWith(".zip")) {
              const content = await sr.text();
              if (content.includes("-->")) {
                subCache.set(ck, { lang: "ara", content, ts: Date.now() });
                res.json({ lang: "ara", content }); return;
              }
            }
          }
        }
      }
    } catch {}
  }

  subCache.set(ck, { lang: null, content: null, ts: Date.now() });
  res.json({ lang: null, content: null });
});


// ════════════════════════════════════════════════════════════════════
//  anime/subtitle-tracks  GET /api/anime/subtitle-tracks
//  Returns an array of subtitle tracks for an anime episode.
//  Sources: wyzie.ru (IMDB ID via AniList→Jikan) + SubDL (title search)
//  Auto-adds "عربي مُترجم" track when English found but no Arabic.
// ════════════════════════════════════════════════════════════════════
const animeTracksCache = new Map<string, { tracks: any[]; ts: number }>();
const ANIME_TRACKS_TTL = 28 * 60 * 1000; // 28 min
const _subtitleIdMapCache = new Map<string, { imdbId: string; malId: string; romaji: string; englishTitle: string; ts: number }>();


// ── Kitsunekko mirror (GitHub contents API) ─────────────────────────────
// Code search now requires auth (401); the contents API works unauthenticated
// but is capped at 60 req/h per IP, so directory listings are cached 7 days
// (negative results 1 day) and the lookup only runs when no other subtitle
// source produced anything. Kill switch: KITSUNEKKO_DISABLED=1.
const _kitsuListCache = new Map<string, { files: string[] | null; ts: number }>();
const KITSU_OK_TTL = 7 * 24 * 3600_000;
const KITSU_MISS_TTL = 24 * 3600_000;

function kitsuTitleVariants(...titles: string[]): string[] {
  const out: string[] = [];
  const push = (v: string) => { const t = v.trim(); if (t && !out.includes(t)) out.push(t); };
  for (const raw of titles) {
    if (!raw) continue;
    push(raw);
    push(raw.replace(/Yo-kai/gi, "Youkai"));
    push(raw.replace(/Youkai/gi, "Yo-kai"));
    push(raw.split(":")[0]);
    push(raw.replace(/[!?.,'"]/g, ""));
    push(raw.replace(/-/g, " "));
    push(raw.replace(/\s+/g, " ").trim());
  }
  return out.slice(0, 8);
}

async function kitsuListDir(category: string, dir: string): Promise<string[] | null> {
  const key = `${category}/${dir}`;
  const hit = _kitsuListCache.get(key);
  if (hit && Date.now() - hit.ts < (hit.files ? KITSU_OK_TTL : KITSU_MISS_TTL)) return hit.files;
  let files: string[] | null = null;
  try {
    const url = `https://api.github.com/repos/Ajatt-Tools/kitsunekko-mirror/contents/subtitles/${category}/${encodeURIComponent(dir)}`;
    const r = await fetch(url, {
      headers: { "User-Agent": BROWSER_UA, "Accept": "application/vnd.github+json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (r.ok) {
      const data = await r.json() as any[];
      files = (Array.isArray(data) ? data : [])
        .filter((f: any) => f?.type === "file" && /\.(srt|ass|vtt|ssa)$/i.test(f.name || ""))
        .map((f: any) => String(f.name));
      if (!files.length) files = null;
    }
  } catch { /* network / rate limit: treat as miss, cached briefly */ }
  _kitsuListCache.set(key, { files, ts: Date.now() });
  return files;
}

/** Pick the subtitle file for an episode; returns name + combined-range part info. */
function kitsuPickEpisode(files: string[], ep: number, season: number):
  { name: string; part: number; parts: number } | null {
  const clean = files.filter(n => !/\[ch[st]\]|[一-鿿]/.test(n));
  const pad = (n: number) => String(n).padStart(2, "0");
  // Exact SxxExx first
  const sxe = new RegExp(`S0*${season}E0*${ep}(?![0-9])`, "i");
  let hit = clean.find(n => sxe.test(n));
  if (hit) return { name: hit, part: 1, parts: 1 };
  // E### / EP### (not part of a range)
  const ePat = new RegExp(`(?<![0-9])E(?:P)?0*${ep}(?![0-9])`, "i");
  hit = clean.find(n => ePat.test(n) && !/\d+\s*-\s*\d+/.test(n));
  if (hit) return { name: hit, part: 1, parts: 1 };
  // Bare number token, e.g. "Youkai Watch 192.srt" / "Title - 12 [TV].srt"
  const bare = new RegExp(`(?<![0-9])0*${ep}(?![0-9])`);
  hit = clean.find(n => bare.test(n.replace(/\.(srt|ass|vtt|ssa)$/i, "")) && !/\d+\s*-\s*\d+/.test(n)
    && !/S\d+E\d+/i.test(n));
  if (hit) return { name: hit, part: 1, parts: 1 };
  // Combined range file, e.g. "Youkai Watch 099-101.srt"
  for (const n of clean) {
    const m = n.match(/(?<![0-9])0*(\d{1,4})\s*-\s*0*(\d{1,4})(?![0-9])/);
    if (m) {
      const a = parseInt(m[1], 10), b = parseInt(m[2], 10);
      if (b > a && b - a <= 12 && ep >= a && ep <= b) {
        return { name: n, part: ep - a + 1, parts: b - a + 1 };
      }
    }
  }
  return null;
}

async function kitsuFindEpisode(titles: string[], ep: number, season: number):
  Promise<{ rawUrl: string; part: number; parts: number } | null> {
  for (const category of ["anime_tv", "anime_movie"]) {
    for (const dir of kitsuTitleVariants(...titles)) {
      const files = await kitsuListDir(category, dir);
      if (!files) continue;
      const picked = kitsuPickEpisode(files, ep, season);
      if (picked) {
        const path = `subtitles/${category}/${dir}/${picked.name}`;
        return {
          rawUrl: `https://raw.githubusercontent.com/Ajatt-Tools/kitsunekko-mirror/main/${path.split("/").map(encodeURIComponent).join("/")}`,
          part: picked.part, parts: picked.parts,
        };
      }
      // Directory exists but episode absent: other variants of the same
      // title rarely help, yet a sibling dir (e.g. "Youkai Watch!") might.
    }
  }
  return null;
}

router.get("/anime/subtitle-tracks", async (req, res) => {
  const anilistId = String(req.query.anilistId || "").trim();
  const ep        = Math.max(1, parseInt(String(req.query.ep     || "1"), 10) || 1);
  const season    = Math.max(1, parseInt(String(req.query.season || "1"), 10) || 1);
  const title     = String(req.query.title   || "").trim();
  const english   = String(req.query.english || title).trim();
  const malIdQ    = String(req.query.malId   || "").trim();

  if (!anilistId && !title) { res.json({ tracks: [] }); return; }

  const ck = `anitrack:${anilistId}:${season}:${ep}`;
  const hit = animeTracksCache.get(ck);
  if (hit && Date.now() - hit.ts < ANIME_TRACKS_TTL) { res.json({ tracks: hit.tracks }); return; }

  type Track = { id: string; lang: string; label: string; url: string };

  // ── Step 1: Resolve IMDB ID via AniList + Jikan ──────────────────
  let imdbId = "";
  let malId  = malIdQ;
  let romajiTitle = "";
  let englishTitle = "";
  const idMapHit = anilistId ? _subtitleIdMapCache.get(anilistId) : undefined;
  if (idMapHit && Date.now() - idMapHit.ts < 24 * 3600_000) {
    imdbId = idMapHit.imdbId;
    if (!malId) malId = idMapHit.malId;
    romajiTitle = idMapHit.romaji || "";
    englishTitle = idMapHit.englishTitle || "";
  }

  if (anilistId && !idMapHit) {
    try {
      const alR = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          query: `query($id:Int){Media(id:$id,type:ANIME){idMal title{romaji english} externalLinks{site url}}}`,
          variables: { id: parseInt(anilistId) },
        }),
        signal: AbortSignal.timeout(3_000),
      });
      if (alR.ok) {
        const alData = await alR.json() as any;
        const media  = alData?.data?.Media;
        if (!malId) malId = String(media?.idMal || "");
        romajiTitle = String(media?.title?.romaji || "");
        englishTitle = String(media?.title?.english || "");
        const imdbLink = (media?.externalLinks || []).find(
          (l: any) => l.site === "Internet Movie Database" || (l.url || "").includes("imdb.com"),
        );
        if (imdbLink?.url) {
          const m = imdbLink.url.match(/tt(\d+)/);
          if (m) imdbId = `tt${m[1]}`;
        }
      }
    } catch { /* ignore */ }
  }

  if (!imdbId && malId) {
    try {
      const jikanR = await fetch(
        `https://api.jikan.moe/v4/anime/${malId}/external`,
        { headers: { "User-Agent": BROWSER_UA }, signal: AbortSignal.timeout(2_500) },
      );
      if (jikanR.ok) {
        const jData = await jikanR.json() as any;
        const imdbEntry = (jData.data || []).find(
          (e: any) => e.name === "Internet Movie Database" || (e.url || "").includes("imdb.com"),
        );
        if (imdbEntry?.url) {
          const m = imdbEntry.url.match(/tt(\d+)/);
          if (m) imdbId = `tt${m[1]}`;
        }
      }
    } catch { /* ignore */ }
  }

  if (anilistId) _subtitleIdMapCache.set(anilistId, { imdbId, malId, romaji: romajiTitle, englishTitle, ts: Date.now() });

  // ── Step 2: wyzie.ru (Arabic + English) by IMDB ID ───────────────
  const wyzieItems: Track[] = [];
  if (imdbId) {
    await Promise.allSettled(["ar", "en"].map(async lang => {
      try {
        const q = `https://sub.wyzie.ru/search?id=${imdbId}&language=${lang}&season=${season}&episode=${ep}`;
        const r = await fetch(q, {
          headers: { "User-Agent": BROWSER_UA, Accept: "application/json" },
          signal: AbortSignal.timeout(8_000),
        });
        if (!r.ok) return;
        const data  = await r.json() as any;
        const items: any[] = Array.isArray(data) ? data : (data?.data ?? []);
        items.slice(0, 3).forEach((item: any, i: number) => {
          if (!item.url) return;
          const sfx = i > 0 ? ` ${i + 1}` : "";
          wyzieItems.push({
            id: `${lang}-wyzie-${i}`,
            lang,
            label: lang === "ar" ? `عربي · Wyzie${sfx}` : `إنجليزي · Wyzie${sfx}`,
            url: item.url,
          });
        });
      } catch { /* ignore */ }
    }));
  }

  // ── Step 3: SubDL (Arabic + English) by title ────────────────────
  const subdlItems: Track[] = [];
  const sdKey        = (process.env.SUBDL_API_KEY || "").trim();
  const searchTitle  = english || title;
  if (sdKey && searchTitle) {
    await Promise.allSettled(["AR", "EN"].map(async lang => {
      try {
        const sdUrl = `https://api.subdl.com/api/v1/subtitles?api_key=${sdKey}&film_name=${encodeURIComponent(searchTitle)}&season_number=${season}&episode_number=${ep}&languages=${lang}&subs_per_page=3`;
        const sdR = await fetch(sdUrl, {
          headers: { "User-Agent": BROWSER_UA },
          signal: AbortSignal.timeout(10_000),
        });
        if (!sdR.ok) return;
        const sdData = await sdR.json() as any;
        const subs: any[] = (sdData.subtitles || []).filter((s: any) => s.url);
        subs.slice(0, 2).forEach((sub: any, i: number) => {
          const dlPath = sub.url as string;
          const dlUrl  = dlPath.startsWith("http") ? dlPath : `https://dl.subdl.com${dlPath}`;
          const lc     = lang === "AR" ? "ar" : "en";
          const sfx    = i > 0 ? ` ${i + 1}` : "";
          subdlItems.push({
            id: `${lc}-subdl-${i}`,
            lang: lc,
            label: lc === "ar" ? `عربي · SubDL${sfx}` : `إنجليزي · SubDL${sfx}`,
            url: dlUrl,
          });
        });
      } catch { /* ignore */ }
    }));
  }

  // ── Step 3.5: AniKoto (megaplay.buzz) — English VTT via AniList ID ──────────
  const anikotoItems: Track[] = [];
  if (anilistId) {
    try {
      const megaBase = "https://megaplay.buzz";
      const megaRef = "https://hianimes.re/";
      const embedUrl = `${megaBase}/stream/ani/${anilistId}/${ep}/sub`;
      const html = await fetch(embedUrl, {
        headers: { "User-Agent": BROWSER_UA, "Referer": megaRef, "Accept-Language": "en-US,en;q=0.9" },
        signal: AbortSignal.timeout(10_000),
      }).then(r => r.ok ? r.text() : "").catch(() => "");
      const fileId = html.match(/data-id="([^"]+)"/)?.[1];
      if (fileId) {
        const origin = new URL(embedUrl).origin;
        const sourcesData = await fetch(`${origin}/stream/getSources?id=${fileId}`, {
          headers: { "User-Agent": BROWSER_UA, "Referer": `${origin}/`, "X-Requested-With": "XMLHttpRequest", "Accept": "application/json" },
          signal: AbortSignal.timeout(8_000),
        }).then(r => r.ok ? r.json() : null).catch(() => null) as {
          tracks?: Array<{ file: string; label?: string; kind?: string }>;
        } | null;
        if (sourcesData?.tracks) {
          for (const t of sourcesData.tracks) {
            if (!t.file || t.kind === "thumbnails") continue;
            const label = t.label || "";
            const langMap: Array<[RegExp, string, string]> = [
              [/(arabic|arab|\bar\b)/i, "ar", "عربي"],
              [/(english|eng)/i, "en", "إنجليزي"],
              [/(japanese|\bjpn?\b)/i, "ja", "ياباني"],
              [/(spanish|español)/i, "es", "إسباني"],
              [/(french|français)/i, "fr", "فرنسي"],
              [/(portuguese|português)/i, "pt", "برتغالي"],
              [/(german|deutsch)/i, "de", "ألماني"],
              [/(italian|italiano)/i, "it", "إيطالي"],
              [/(korean)/i, "ko", "كوري"],
              [/(indonesian)/i, "id", "إندونيسي"],
              [/(vietnamese)/i, "vi", "فيتنامي"],
              [/(thai)/i, "th", "تايلاندي"],
            ];
            const found = langMap.find(([re]) => re.test(label));
            if (!found) continue;
            const lang = found[1];
            const isAr = lang === "ar";
            const proxyUrl = `/api/anime/proxy-text?url=${encodeURIComponent(t.file)}&ref=${encodeURIComponent(origin + "/")}`;
            anikotoItems.push({
              id: `${lang}-anikoto-${anikotoItems.length}`,
              lang,
              label: `${found[2]} · AniKoto`,
              url: proxyUrl,
            });
          }
        }
      }
    } catch { /* silent */ }
  }

  // ── Step 3.6: Jimaku (jimaku.cc) — Japanese anime subtitles, requires JIMAKU_API_KEY ──
  const jimakuItems: Track[] = [];
  const jimakuKey = (process.env.JIMAKU_API_KEY || "").trim();
  if (jimakuKey && anilistId) {
    try {
      const searchUrl = `https://jimaku.cc/api/entries/search?anilist_id=${encodeURIComponent(anilistId)}`;
      const searchR = await fetch(searchUrl, {
        headers: {
          "User-Agent": BROWSER_UA,
          "Authorization": `Bearer ${jimakuKey}`,
          "Accept": "application/json",
        },
        signal: AbortSignal.timeout(8_000),
      });
      if (searchR.ok) {
        const entries: any[] = await searchR.json();
        const entry = Array.isArray(entries) ? entries[0] : null;
        if (entry?.id) {
          const filesUrl = `https://jimaku.cc/api/entries/${entry.id}/files?episode=${ep}`;
          const filesR = await fetch(filesUrl, {
            headers: {
              "User-Agent": BROWSER_UA,
              "Authorization": `Bearer ${jimakuKey}`,
              "Accept": "application/json",
            },
            signal: AbortSignal.timeout(8_000),
          });
          if (filesR.ok) {
            const files: any[] = await filesR.json();
            const subFiles = Array.isArray(files) ? files.filter((f: any) =>
              f.url && /\.(srt|ass|vtt|ssa)$/i.test(f.name || ""),
            ) : [];
            subFiles.slice(0, 2).forEach((f: any, i: number) => {
              const sfx = i > 0 ? ` ${i + 1}` : "";
              // Detect Arabic subs by filename hint
              const isAr = /(arabic|ar[_.\-]|عربي)/i.test(f.name || "");
              const isEn = /(english|eng[_\.\-])/i.test(f.name || "");
              const langCode = isAr ? "ar" : isEn ? "en" : "ja";
              const proxyUrl = `/api/anime/proxy-text?url=${encodeURIComponent(f.url)}`;
              jimakuItems.push({
                id: `${langCode}-jimaku-${i}`,
                lang: langCode,
                label: `${isAr ? "عربي" : isEn ? "إنجليزي" : "ياباني"} · Jimaku${sfx}`,
                url: proxyUrl,
              });
            });
          }
        }
      }
    } catch { /* silent — API key may be invalid or network error */ }
  }

  // ── Step 3.8: Kitsunekko Mirror (GitHub contents API) — ياباني → عربي ──
  // Last resort only: runs when no earlier source gave any track, so it can
  // never displace Arabic/English and rarely spends the 60 req/h GitHub cap.
  const kitsunekkoItems: Track[] = [];
  const earlierCount = wyzieItems.length + subdlItems.length + anikotoItems.length + jimakuItems.length;
  if (!earlierCount && process.env.KITSUNEKKO_DISABLED !== "1") {
    try {
      const found = await kitsuFindEpisode(
        [romajiTitle, englishTitle, english, title], ep, season,
      );
      if (found) {
        const partQ = found.parts > 1 ? `&part=${found.part}&parts=${found.parts}` : "";
        kitsunekkoItems.push({
          id: "ar-kitsunekko",
          lang: "ar-auto",
          label: "عربي مُترجم · Kitsunekko",
          url: `/api/anime/translate-vtt?url=${encodeURIComponent(found.rawUrl)}&from=ja&to=ar&align=tv${partQ}`,
        });
      }
    } catch { /* silent — GitHub rate limit or network */ }
  }

  // ── Step 4: Merge + auto-translate fallback ──────────────────────
  const all: Track[] = [...wyzieItems, ...subdlItems, ...anikotoItems, ...jimakuItems, ...kitsunekkoItems];
  const hasAr  = all.some(t => t.lang === "ar");
  const hasAuto = all.some(t => t.lang === "ar-auto");
  const firstSrc = all.find(t => t.lang === "en")
    || all.find(t => t.lang !== "ar" && t.lang !== "ar-auto");

  // Add auto-translate track when no Arabic but a translatable track exists
  if (!hasAr && !hasAuto && firstSrc) {
    all.unshift({
      id: "ar-auto",
      lang: "ar-auto",
      label: "عربي مُترجم",
      url: `/api/anime/translate-vtt?url=${encodeURIComponent(firstSrc.url)}&from=${encodeURIComponent(firstSrc.lang)}&to=ar`,
    });
  }

  // Sort Arabic first, then auto-translate, then English
  all.sort((a, b) => {
    const rank = (t: Track) => t.lang === "ar" ? 0 : t.lang === "ar-auto" ? 1 : 2;
    return rank(a) - rank(b);
  });

  // Deduplicate by URL
  const seen   = new Set<string>();
  const tracks = all.filter(t => { if (seen.has(t.url)) return false; seen.add(t.url); return true; });

  animeTracksCache.set(ck, { tracks, ts: Date.now() });
  res.setHeader("Cache-Control", "no-store");
  res.json({ tracks });
});


const AR_TITLE_ALIASES: Record<string, string> = {
  "one piece": "ون بيس", "naruto": "ناروتو", "naruto: shippuden": "ناروتو شيبودن",
  "bleach": "بليتش", "dragon ball": "دراغون بول", "dragon ball z": "دراغون بول زد",
  "attack on titan": "هجوم العمالقة", "demon slayer": "قاتل الشياطين",
  "jujutsu kaisen": "جوجوتسو كايسن", "my hero academia": "أكاديمية بطلي",
  "hunter x hunter": "القناص", "fullmetal alchemist: brotherhood": "فل ميتال ألكيميست: براذرهود",
  "death note": "مذكرة الموت", "sword art online": "سورد آرت أونلاين",
  "solo leveling": "سولو ليفلينج", "one punch man": "الرجل ذو اللكمة الواحدة",
};

const AR_SEARCH_ALIASES: Record<string, string> = {
  "ناروتو": "Naruto", "ناروتو شيبودن": "Naruto: Shippuden", "ون بيس": "One Piece",
  "بليتش": "Bleach", "دراغون بول": "Dragon Ball", "هجوم العمالقة": "Attack on Titan",
  "قاتل الشياطين": "Demon Slayer", "ديمون سلاير": "Demon Slayer", "جوجوتسو كايسن": "Jujutsu Kaisen",
  "القناص": "Hunter x Hunter", "هانتر": "Hunter x Hunter", "هنتر": "Hunter x Hunter",
  "أكاديمية بطلي": "My Hero Academia", "فيري تيل": "Fairy Tail", "مذكرة الموت": "Death Note",
  "سورد آرت أونلاين": "Sword Art Online", "سولو ليفلينج": "Solo Leveling", "الرجل ذو اللكمة الواحدة": "One Punch Man",
};

function polishArabicTranslation(value: string, kind: string): string {
  let out = String(value || "")
    .replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#039;/gi, "'")
    .replace(/\s+/g, " ").replace(/\s+([،؛.!؟])/g, "$1").trim();
  // EpisodeList batches titles with this separator. Polish each item separately
  // so an alias/prefix fix cannot corrupt the neighbouring title.
  if (kind === "title" && /\n\s*§§§\s*\n/.test(out)) {
    return out.split(/\n\s*§§§\s*\n/).map(part => polishArabicTranslation(part, kind)).join("\n§§§\n");
  }
  if (kind === "title") {
    const alias = AR_TITLE_ALIASES[out.toLowerCase()];
    if (alias) return alias;
    out = out
      .replace(/^(?:episode|ep\.?|الحلقة)\s*\d*\s*[-:–.)]\s*/i, "")
      .replace(/^الحلقة\s+\d+\s*[-:–]\s*/, "")
      .trim();
  }
  // Editorial fixes for recurring literal machine-translation phrasing.
  return out
    .replace(/تتبع القصة/gi, "تدور أحداث القصة حول")
    .replace(/في هذا الأنمي،/gi, "تدور الأحداث في هذا الأنمي حول")
    .replace(/طالب في المدرسة الثانوية/gi, "طالب في المرحلة الثانوية")
    .replace(/طالبة في المدرسة الثانوية/gi, "طالبة في المرحلة الثانوية")
    .replace(/يتمحور حول/gi, "تدور أحداثه حول")
    .replace(/الشخصية الرئيسية هي/gi, "تتمحور القصة حول")
    .replace(/اللعنة عليك/g, "تباً لك")
    .replace(/ما الذي بحق الجحيم/g, "ماذا بحق الجحيم")
    .replace(/لا أستطيع أن أصدق/g, "لا أصدق")
    .replace(/\?/g, "؟")
    .replace(/\s+([،؛.!؟])/g, "$1")
    .trim();
}

router.get("/anime/translate", async (req, res) => {
  const text = ((req.query.text as string) || "").trim();
  const from = ((req.query.from as string) || "en").trim().toLowerCase();
  const to   = ((req.query.to   as string) || "ar").trim().toLowerCase();
  const kind = ((req.query.kind as string) || "subtitle").trim().toLowerCase();
  if (!text) { res.json({ translated: "" }); return; }

  const normalizedArabic = text.normalize("NFKC")
    .replace(/[ًٌٍَُِّْـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").trim();
  if (from === "ar" && to === "en") {
    const alias = AR_SEARCH_ALIASES[text] || AR_SEARCH_ALIASES[normalizedArabic];
    if (alias) { res.setHeader("Cache-Control", "public, max-age=86400"); return res.json({ translated: alias, cached: true }); }
  }
  const directAlias = to === "ar" && kind === "title" ? AR_TITLE_ALIASES[text.toLowerCase()] : undefined;
  if (directAlias) { res.setHeader("Cache-Control", "public, max-age=86400"); return res.json({ translated: directAlias, cached: true }); }

  const cacheKey = `${kind}:${from}:${to}:${text.substring(0, 600)}`;
  if (translateCache.has(cacheKey)) return res.json({ translated: translateCache.get(cacheKey), cached: true });
  const cached = await pgTranslateGet(cacheKey);
  if (cached !== null) {
    translateCache.set(cacheKey, cached);
    return res.json({ translated: cached, cached: true });
  }

  const parts = kind === "title" ? text.split(/\n\s*§§§\s*\n/) : [text];
  let translatedParts: string[] = [];
  try { translatedParts = await translateBatchFree(parts, from, to); }
  catch { translatedParts = parts.slice(); }

  await Promise.allSettled(translatedParts.map(async (value, i) => {
    if (from === to || !value || value !== parts[i]) return;
    try {
      const mm = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(parts[i].slice(0, 500))}&langpair=${from}|${to}`;
      const mr = await fetch(mm, { signal: AbortSignal.timeout(5_000), headers: { "User-Agent": BROWSER_UA } });
      if (mr.ok) {
        const mt = String((await mr.json() as any)?.responseData?.translatedText || "").trim();
        if (mt) translatedParts[i] = mt;
      }
    } catch {}
  }));

  const translated = polishArabicTranslation(
    translatedParts.map((value, i) => polishArabicTranslation(value || parts[i], kind)).join("\n§§§\n"),
    kind,
  );
  translateCache.set(cacheKey, translated);
  await pgTranslateSave(cacheKey, translated, from, to);
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.json({ translated });
});


// ════════════════════════════════════════════════════════════════════
// ════════════════════════════════════════════════════════════════════
//  proxy-text  GET /api/anime/proxy-text?url=&ref=
//  Fetch a subtitle/text file server-side so browser CORS and provider
//  Referer restrictions do not prevent VTT loading.
// ════════════════════════════════════════════════════════════════════
router.get("/anime/proxy-text", async (req, res) => {
  const rawUrl = String(req.query.url || "").trim();
  const ref = String(req.query.ref || "").trim();
  let url = rawUrl;
  try { url = decodeURIComponent(rawUrl); } catch { /* Express already decoded it */ }
  if (!(await isSafeExternalUrlResolved(url))) {
    res.status(400).json({ error: "invalid external url" });
    return;
  }
  try {
    const extraHdrs: Record<string, string> = {
      Accept: "text/vtt,text/plain,application/x-subrip,*/*",
    };
    if (ref && isSafeExternalUrl(ref)) {
      extraHdrs.Referer = ref;
      try { extraHdrs.Origin = new URL(ref).origin; } catch { /* optional */ }
    }
    const text = await cfGet(url, extraHdrs);
    if (!text || text.length > 5 * 1024 * 1024) {
      res.status(502).json({ error: "subtitle upstream failed" });
      return;
    }
    res.setHeader("Content-Type", "text/vtt; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.send(text);
  } catch {
    res.status(502).json({ error: "subtitle proxy failed" });
  }
});

//  scan-gif  GET /api/anime/scan-gif?i=0
//  Android WebView لا يستطيع دائماً جلب GIFDB/Giphy مباشرة بسبب redirect أو
//  سياسات CDN. هذه قائمة ثابتة (وليست proxy مفتوحاً) لتمرير صورة الفحص من VPS.
const SERVER_SCAN_GIF_URLS = [
  "https://gifdb.com/images/branded/high/satoru-gojo-vs-ryomen-sukuna-gif-tt4cnmnevgpxt99u.gif",
  "https://media.giphy.com/media/unGpfM6wCE_2IKotc/giphy.gif",
] as const;
const MAX_SCAN_GIF_BYTES = 8 * 1024 * 1024;
const scanGifCache = new Map<number, { body: Buffer; contentType: string; expiresAt: number }>();
router.get("/anime/scan-gif", async (req, res) => {
  const index = Math.max(0, Math.min(SERVER_SCAN_GIF_URLS.length - 1, Number(req.query.i) || 0));
  try {
    const cached = scanGifCache.get(index);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader("Content-Type", cached.contentType);
      res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
      res.setHeader("X-Nova-Gif-Cache", "hit");
      res.send(cached.body);
      return;
    }
    const upstream = await fetch(SERVER_SCAN_GIF_URLS[index], {
      headers: { Accept: "image/gif,image/*;q=0.9,*/*;q=0.1", "User-Agent": BROWSER_UA },
      redirect: "follow",
      signal: AbortSignal.timeout(8_000),
    });
    if (!upstream.ok) {
      res.status(502).json({ error: "gif upstream failed" });
      return;
    }
    const declaredLength = Number(upstream.headers.get("content-length") || 0);
    if (declaredLength > MAX_SCAN_GIF_BYTES) {
      res.status(413).json({ error: "gif upstream is too large" });
      return;
    }
    const contentType = upstream.headers.get("content-type") || "image/gif";
    const body = Buffer.from(await upstream.arrayBuffer());
    if (body.byteLength > MAX_SCAN_GIF_BYTES) {
      res.status(413).json({ error: "gif upstream is too large" });
      return;
    }
    scanGifCache.set(index, { body, contentType: contentType.includes("image/") ? contentType : "image/gif", expiresAt: Date.now() + 24 * 60 * 60 * 1000 });
    res.setHeader("Content-Type", contentType.includes("image/") ? contentType : "image/gif");
    res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
    res.setHeader("X-Nova-Gif-Cache", "miss");
    res.send(body);
  } catch (error: any) {
    res.status(502).json({ error: error?.message || "gif proxy failed" });
  }
});

//  translate-vtt  GET /api/anime/translate-vtt?url=&from=en&to=ar
//  Fetches a VTT/SRT subtitle file and returns translated cue array
// ════════════════════════════════════════════════════════════════════

/**
 * Shift a VTT timestamp string by subtracting `offsetSec` seconds.
 * Handles both HH:MM:SS.mmm and MM:SS.mmm formats.
 * Used to correct X-TIMESTAMP-MAP offsets in HLS-native VTT files.
 */
function shiftVttTimestamp(timeStr: string, offsetSec: number): string {
  const toSec = (s: string): number => {
    const m3 = s.match(/^(\d+):(\d{2}):(\d{2})[,.](\d{1,3})/);
    if (m3) return parseInt(m3[1])*3600 + parseInt(m3[2])*60 + parseInt(m3[3]) + parseInt(m3[4].padEnd(3,"0"))/1000;
    const m2 = s.match(/^(\d+):(\d{2})[,.](\d{1,3})/);
    if (m2) return parseInt(m2[1])*60 + parseInt(m2[2]) + parseInt(m2[3].padEnd(3,"0"))/1000;
    return 0;
  };
  const clamped = Math.max(0, toSec(timeStr) - offsetSec);
  const h  = Math.floor(clamped / 3600);
  const m  = Math.floor((clamped % 3600) / 60);
  const s  = clamped % 60;
  const ms = Math.round((s % 1) * 1000);
  const ss = Math.floor(s);
  return `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}:${String(ss).padStart(2,"0")}.${String(ms).padStart(3,"0")}`;
}

/** Parse a VTT or SRT file into timing + plain-text pairs.
 *  Handles X-TIMESTAMP-MAP header (HLS-native VTT, e.g. Videasy cc.boopigcdn.com):
 *    X-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000
 *  → offset = 900000/90000 = 10 s → subtract from every cue to fix late-subtitle bug. */
function parseVttCues(text: string): Array<{ timing: string; rawText: string }> {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  // ── X-TIMESTAMP-MAP: subtract MPEG-TS base offset so VOD cues start at media-time 0 ──
  let tsOffset = 0;
  const tsMapM = normalized.match(/X-TIMESTAMP-MAP=MPEGTS:(\d+),LOCAL:([\d:.]+)/i);
  if (tsMapM) {
    const mpegts = parseInt(tsMapM[1], 10) / 90000; // 90 kHz clock → seconds
    const lStr = tsMapM[2].trim();
    const lm3 = lStr.match(/^(\d+):(\d{2}):(\d{2})[,.](\d{1,3})/);
    const lm2 = lStr.match(/^(\d+):(\d{2})[,.](\d{1,3})/);
    const local = lm3
      ? parseInt(lm3[1])*3600 + parseInt(lm3[2])*60 + parseInt(lm3[3]) + parseInt(lm3[4].padEnd(3,"0"))/1000
      : lm2 ? parseInt(lm2[1])*60 + parseInt(lm2[2]) + parseInt(lm2[3].padEnd(3,"0"))/1000 : 0;
    tsOffset = Math.max(0, mpegts - local); // e.g. 900000/90000 - 0 = 10.0 s
  }

  const blocks = normalized.split(/\n{2,}/);
  const cues: Array<{ timing: string; rawText: string }> = [];
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed || /^WEBVTT|^NOTE|^STYLE/.test(trimmed)) continue;
    const lines = trimmed.split("\n");
    const timingIdx = lines.findIndex(l => l.includes("-->"));
    if (timingIdx === -1) continue;
    // Keep only the timestamp part (drop VTT cue settings like "align:start")
    const timingFull = lines[timingIdx];
    const rawParts = timingFull.split("-->").map(s => s.trim().split(/\s/)[0]);
    // Apply X-TIMESTAMP-MAP correction to each timestamp
    const timing = tsOffset > 0
      ? rawParts.map(p => shiftVttTimestamp(p, tsOffset)).join(" --> ")
      : rawParts.join(" --> ");
    const rawText = lines
      .slice(timingIdx + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")    // strip HTML/VTT tags
      .replace(/\{[^}]+\}/g, "")  // strip ASS/SSA tags
      .trim();
    if (!rawText) continue;
    cues.push({ timing, rawText });
  }
  return cues;
}


function vttTimeToSec(t: string): number {
  const m = t.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/);
  if (!m) return 0;
  return parseInt(m[1] || "0") * 3600 + parseInt(m[2]) * 60 + parseInt(m[3])
    + parseInt(m[4].padEnd(3, "0")) / 1000;
}
function secToVttTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  const ss = Math.floor(s);
  const ms = Math.round((s - ss) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

/**
 * Align TV-broadcast subtitle timing (Kitsunekko) to the web episode.
 * Broadcast files run ~29-31 min: pre-roll before the first cue, an OP gap,
 * then CM (commercial) gaps the web version does not have. Validated on
 * Youkai Watch ep64 against the AniKoto English reference: segment starts
 * land within ~1s (seg2 494 vs 493, seg3 959 vs 958, seg3 end 1267 vs 1265).
 * Only applies when the file is clearly broadcast-length (>26 min); shorter
 * files pass through untouched. Combined multi-episode files are sliced by
 * equal time share first (part/parts).
 */
function alignTvBroadcastCues(
  cues: Array<{ timing: string; rawText: string }>,
  part = 1, parts = 1,
): Array<{ timing: string; rawText: string }> {
  if (!cues.length) return cues;
  let rows = cues.map(c => {
    const [a, b] = c.timing.split("-->").map(x => x.trim());
    return { start: vttTimeToSec(a || ""), end: vttTimeToSec(b || ""), rawText: c.rawText };
  }).filter(r => r.end > r.start);
  if (!rows.length) return cues;

  if (parts > 1 && part >= 1 && part <= parts) {
    const total = rows[rows.length - 1].end;
    const lo = total * (part - 1) / parts;
    const hi = total * part / parts;
    const sliced = rows.filter(r => r.start >= lo - 5 && r.start < hi);
    if (sliced.length >= 20) {
      const base = sliced[0].start;
      rows = sliced.map(r => ({ ...r, start: r.start - base + 30, end: r.end - base + 30 }));
    }
  }

  if (rows[rows.length - 1].end < 1560) {
    return rows.map(r => ({ timing: `${secToVttTime(r.start)} --> ${secToVttTime(r.end)}`, rawText: r.rawText }));
  }

  const shift = Math.min(45, Math.max(0, rows[0].start - 6));
  const gapAt = new Map<number, number>();
  for (let i = 0; i < rows.length - 1; i++) {
    const gap = rows[i + 1].start - rows[i].end;
    if (gap > 45) gapAt.set(i, gap);
  }
  const offsets: number[] = [];
  let off = -shift;
  let gapIdx = 0;
  for (let i = 0; i < rows.length; i++) {
    offsets.push(off);
    const gap = gapAt.get(i);
    if (gap !== undefined) {
      // First big gap is the OP (kept); later ones are CM breaks the web
      // version replaces with a short eyecatch (~15s).
      if (gapIdx > 0) off -= gap - 15;
      gapIdx++;
    }
  }
  const out = rows.map((r, i) => ({ start: r.start + offsets[i], end: r.end + offsets[i], rawText: r.rawText }));

  // Pre-OP segment in broadcast includes sponsor/recap padding; compress it
  // linearly so it ends ~120s (OP length) before the next segment starts.
  const firstGap = [...gapAt.keys()][0];
  if (firstGap !== undefined && firstGap > 0) {
    const seg2Start = out[firstGap + 1].start;
    const start = out[0].start;
    const end = out[firstGap].end;
    const targetEnd = seg2Start - 120;
    if (end > targetEnd && end > start) {
      const f = (targetEnd - start) / (end - start);
      if (f > 0.8 && f < 1) {
        for (let j = 0; j <= firstGap; j++) {
          out[j] = {
            start: start + (out[j].start - start) * f,
            end: start + (out[j].end - start) * f,
            rawText: out[j].rawText,
          };
        }
      }
    }
  }
  return out.map(r => ({ timing: `${secToVttTime(r.start)} --> ${secToVttTime(r.end)}`, rawText: r.rawText }));
}

/** Stable single-text fallback used for descriptions and episode titles.
 * LibreTranslate now requires a key on the public endpoint and MyMemory has
 * a very small daily quota, so Google\'s public translation endpoint is the
 * first fallback. It does not require credentials and preserves proper names
 * much better when titles are translated one at a time. */
function cleanCueForTranslation(raw: string): string {
  return String(raw || "")
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/<\/?[^>]+>/g, "")
    .replace(/\\[Nn]/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Fast, zero-429 batch Google Translate via clients5 multi-q POST (verified exact 1:1 array output). */
async function translateGoogleClients5Batch(
  texts: string[],
  from: string,
  to: string,
): Promise<string[] | null> {
  if (!texts.length) return [];
  try {
    const params = new URLSearchParams();
    for (const t of texts) params.append("q", t.slice(0, 4000));
    const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(from)}&tl=${encodeURIComponent(to)}`;
    const r = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        "User-Agent": BROWSER_UA,
        Accept: "application/json",
      },
      body: params.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return null;
    const data = await r.json() as any;
    if (!Array.isArray(data) || data.length !== texts.length) return null;
    return data.map((item: any, idx: number) => {
      if (typeof item === "string") return item.trim() || texts[idx];
      if (Array.isArray(item) && typeof item[0] === "string") return item[0].trim() || texts[idx];
      return texts[idx];
    });
  } catch {
    return null;
  }
}

async function translateGoogleSingle(text: string, from: string, to: string): Promise<string | null> {
  const value = text.trim();
  if (!value || from === to) return value;
  const input = value.slice(0, 5000);

  // Provider 1 (Primary): clients5.google.com — fast, reliable, no 429 on VPS.
  const c5 = await translateGoogleClients5Batch([input], from, to);
  if (c5?.[0] && c5[0] !== input) return c5[0];

  // Provider 2: node-google-translator.
  try {
    const result = await nodeGoogleTranslate(input, {
      from, to, fetchOptions: { signal: AbortSignal.timeout(7000) },
    } as any);
    const translated = String((result as any)?.text || '').trim();
    if (translated && translated !== input) return translated;
  } catch {}

  // Provider 3: googletrans.
  try {
    const result = await googletransTranslate(input, {
      from, to, signal: AbortSignal.timeout(7000),
    } as any);
    const translated = String((result as any)?.text || '').trim();
    if (translated && translated !== input) return translated;
  } catch {}

  // Provider 4: direct gtx endpoint.
  try {
    const endpoint = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(from)}&tl=${encodeURIComponent(to)}&dt=t&q=${encodeURIComponent(input)}`;
    const response = await fetch(endpoint, {
      headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return null;
    const data = await response.json() as any;
    const translated = Array.isArray(data?.[0])
      ? data[0].map((part: any) => Array.isArray(part) ? String(part[0] || '') : '').join('').trim()
      : '';
    return translated || null;
  } catch {
    return null;
  }
}

function splitTranslatedProportional(translated: string, weights: number[]): string[] {
  const words = translated.trim().split(/\s+/).filter(Boolean);
  if (weights.length <= 1 || words.length <= weights.length) {
    const out = new Array(weights.length).fill("");
    out[0] = translated.trim();
    return out;
  }
  const totalWeight = weights.reduce((a, b) => a + Math.max(1, b), 0);
  const out: string[] = [];
  let cursor = 0;
  for (let i = 0; i < weights.length; i++) {
    if (i === weights.length - 1) {
      out.push(words.slice(cursor).join(" "));
    } else {
      const remainingParts = weights.length - i - 1;
      const target = Math.max(1, Math.round((Math.max(1, weights[i]) / totalWeight) * words.length));
      const end = Math.min(words.length - remainingParts, cursor + target);
      out.push(words.slice(cursor, end).join(" "));
      cursor = end;
    }
  }
  return out;
}

/**
 * Context-aware free Google batch translation:
 * 1. Cleans VTT/ASS tags and intra-cue newlines.
 * 2. Stitches split sentences across adjacent cues so Google translates complete clauses
 *    with proper Arabic grammar and gender agreement, then splits proportionally back.
 * 3. Sends 16-item POST batches to clients5.google.com (100% free, zero 429, no MyMemory).
 */
async function translateBatchFree(texts: string[], from: string, to: string): Promise<string[]> {
  if (!texts.length || from === to) return [...texts];
  const cleaned = texts.map(t => cleanCueForTranslation(t));
  const results = [...cleaned];

  type Group = { indices: number[]; weights: number[]; text: string };
  const groups: Group[] = [];
  const enableStitch = cleaned.length >= 3 && from === "en";
  let i = 0;
  while (i < cleaned.length) {
    const cur = cleaned[i];
    if (!cur) {
      groups.push({ indices: [i], weights: [1], text: "" });
      i++;
      continue;
    }
    const indices = [i];
    const weights = [cur.length];
    let combined = cur;
    if (enableStitch) {
      while (
        indices.length < 2 &&
        i + 1 < cleaned.length &&
        cleaned[i + 1] &&
        combined.length + cleaned[i + 1].length <= 210 &&
        !/[.!?؟…"”\])]$/.test(combined) &&
        !/^[-–—\[\(♪♫]/.test(combined) &&
        !/^[-–—\[\(♪♫]/.test(cleaned[i + 1]) &&
        /^[a-z0-9,'"]/.test(cleaned[i + 1])
      ) {
        i++;
        combined = combined + " " + cleaned[i];
        indices.push(i);
        weights.push(cleaned[i].length);
      }
    }
    groups.push({ indices, weights, text: combined });
    i++;
  }

  const nonEmptyGroups = groups.filter(g => g.text.length > 0);
  const BATCH_SIZE = 16;
  const PARALLEL = 4;

  const batches: Group[][] = [];
  for (let b = 0; b < nonEmptyGroups.length; b += BATCH_SIZE) {
    batches.push(nonEmptyGroups.slice(b, b + BATCH_SIZE));
  }

  for (let b = 0; b < batches.length; b += PARALLEL) {
    const wave = batches.slice(b, b + PARALLEL);
    await Promise.allSettled(wave.map(async batch => {
      const inputs = batch.map(g => g.text);
      let translatedList = await translateGoogleClients5Batch(inputs, from, to);

      if (!translatedList) {
        translatedList = await Promise.all(inputs.map(async txt => {
          const g = await translateGoogleSingle(txt, from, to);
          if (g) return g;
          try {
            const mm = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(txt.slice(0, 500))}&langpair=${from}|${to}`;
            const r = await fetch(mm, { signal: AbortSignal.timeout(5000) });
            const d = r.ok ? await r.json() as any : null;
            const cand = String(d?.responseData?.translatedText || "").trim();
            return cand && !/^MYMEMORY WARNING/i.test(cand) ? cand : txt;
          } catch {
            return txt;
          }
        }));
      }

      batch.forEach((grp, idx) => {
        const rawTr = translatedList![idx] || grp.text;
        const polished = to === "ar" ? polishArabicTranslation(rawTr, "subtitle") : rawTr;
        if (grp.indices.length === 1) {
          results[grp.indices[0]] = polished;
        } else {
          const splitParts = splitTranslatedProportional(polished, grp.weights);
          grp.indices.forEach((origIdx, partIdx) => {
            results[origIdx] = splitParts[partIdx] || polished;
          });
        }
      });
    }));
  }

  return results;
}

async function fetchSubtitleBody(url: string): Promise<{ ok: boolean; status: number; text: string }> {
  try {
    const parsed = new URL(url);
    // Avoid an HTTP loop when translate-vtt receives the app's own
    // proxy-text URL. Fetch the CDN target directly with the provider
    // Referer that proxy-text would have used.
    if (parsed.pathname.endsWith("/api/anime/proxy-text")) {
      const target = parsed.searchParams.get("url") || "";
      const ref = parsed.searchParams.get("ref") || "";
      if (target.startsWith("http")) {
        const headers: Record<string, string> = {
          ...BASE_HDRS,
          Accept: "text/vtt,text/plain,*/*",
        };
        if (ref) {
          headers.Referer = ref;
          try { headers.Origin = new URL(ref).origin; } catch { /* optional */ }
        }
        const response = await fetch(target, { headers, signal: AbortSignal.timeout(12000) });
        return { ok: response.ok, status: response.status, text: await response.text() };
      }
    }
    const response = await fetch(url, {
      headers: {
        ...BASE_HDRS,
        Accept: "text/vtt,text/plain,*/*",
        Referer: (() => { try { return new URL(url).origin + "/"; } catch { return url; } })(),
        Origin: (() => { try { return new URL(url).origin; } catch { return ""; } })(),
      },
      signal: AbortSignal.timeout(12000),
    });
    return { ok: response.ok, status: response.status, text: await response.text() };
  } catch {
    return { ok: false, status: 502, text: "" };
  }
}

router.get("/anime/translate-vtt", async (req, res) => {
  const rawUrl = ((req.query.url  as string) || "").trim();
  const from   = ((req.query.from as string) || "en").trim();
  const to     = ((req.query.to   as string) || "ar").trim();
  const align  = ((req.query.align as string) || "").trim();
  const part   = Math.max(1, parseInt(String(req.query.part || "1"), 10) || 1);
  const parts  = Math.max(1, parseInt(String(req.query.parts || "1"), 10) || 1);
  if (!rawUrl) { res.status(400).json({ error: "url required" }); return; }

  // دعم URLs نسبية مثل /api/anime/proxy-text?... (تُحوَّل لـ localhost)
  const PORT = process.env.PORT || 5000;
  const url = rawUrl.startsWith("/") ? `http://localhost:${PORT}${rawUrl}` : rawUrl;

  const cacheKey = `v2:${from}→${to}:${align}:${part}/${parts}:${rawUrl}`;

  // L1 + L2 (Supabase): إذا وُجدت ترجمة مُخزَّنة → أرجعها فوراً
  const cached = await getSubtitleCache(cacheKey);
  if (cached) {
    res.json({ cues: cached, cached: true }); return;
  }

  try {
    const r = await fetchSubtitleBody(url);
    if (!r.ok) { res.status(502).json({ error: `Subtitle fetch failed: ${r.status}` }); return; }
    const vttText = r.text;
    const parsed = parseVttCues(vttText);
    const cues = align === "tv" ? alignTvBroadcastCues(parsed, part, parts) : parsed;
    if (!cues.length) { res.json({ cues: [] }); return; }

    // إذا كانت اللغة المصدر = الهدف → لا داعي للترجمة
    if (from === to) {
      const result = cues.map(c => ({ timing: c.timing, text: c.rawText }));
      void setSubtitleCache(cacheKey, result); // حفظ في L1 + Supabase
      res.json({ cues: result }); return;
    }

    const translatedTexts = await translateBatchFree(cues.map(c => c.rawText), from, to);

    const result = cues.map((c, i) => ({
      timing: c.timing,
      text: translatedTexts[i] ?? c.rawText,
    }));

    // حفظ في L1 + L2 Supabase (fire-and-forget لا يؤخر الاستجابة)
    void setSubtitleCache(cacheKey, result);

    res.json({ cues: result });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "Translation failed" });
  }
});


// ════════════════════════════════════════════════════════════════════
//  translate-vtt-stream  GET /api/anime/translate-vtt-stream?url=&from=en&to=ar
//  SSE streaming version — sends translated cues chunk by chunk.
//  First batch arrives in ~3 s; background continues until all done.
//  Cache hit → instant single-chunk response.
// ════════════════════════════════════════════════════════════════════
router.get("/anime/translate-vtt-stream", async (req, res) => {
  const rawUrl = ((req.query.url  as string) || "").trim();
  const from   = ((req.query.from as string) || "en").trim();
  const to     = ((req.query.to   as string) || "ar").trim();
  const align  = ((req.query.align as string) || "").trim();
  const part   = Math.max(1, parseInt(String(req.query.part || "1"), 10) || 1);
  const parts  = Math.max(1, parseInt(String(req.query.parts || "1"), 10) || 1);
  if (!rawUrl) { res.status(400).end(); return; }

  const PORT = process.env.PORT || 5000;
  const url  = rawUrl.startsWith("/") ? `http://localhost:${PORT}${rawUrl}` : rawUrl;
  const cacheKey = `v2:${from}→${to}:${align}:${part}/${parts}:${rawUrl}`;

  res.setHeader("Content-Type",  "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection",    "keep-alive");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.flushHeaders();

  const send = (data: object) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(data)}\n\n`); };
  const ka   = setInterval(() => { if (!res.writableEnded) res.write(": keepalive\n\n"); }, 5000);

  const finish = (totalCues: number) => {
    clearInterval(ka);
    send({ type: "done", totalCues });
    if (!res.writableEnded) res.end();
  };
  req.on("close", () => clearInterval(ka));

  try {
    // ── Cache hit: instant full response ──
    const cached = await getSubtitleCache(cacheKey);
    if (cached) {
      send({ type: "chunk", cues: cached, index: 0, total: 1, cached: true });
      finish(cached.length);
      return;
    }

    // ── Fetch source VTT/SRT ──
    const r = await fetchSubtitleBody(url);
    if (!r.ok) { send({ type: "error", message: `Fetch failed: ${r.status}` }); finish(0); return; }
    const vttText = r.text;
    const parsedCues = parseVttCues(vttText);
    const cues    = align === "tv" ? alignTvBroadcastCues(parsedCues, part, parts) : parsedCues;
    if (!cues.length) { finish(0); return; }

    // ── No translation needed ──
    if (from === to) {
      const result = cues.map(c => ({ timing: c.timing, text: c.rawText }));
      void setSubtitleCache(cacheKey, result);
      send({ type: "chunk", cues: result, index: 0, total: 1 });
      finish(result.length);
      return;
    }

    const CHUNK    = 25;
    const PARALLEL = 10;
    // Split all cues into chunks of CHUNK
    const allChunks: Array<{ timing: string; rawText: string }[]> = [];
    for (let i = 0; i < cues.length; i += CHUNK) allChunks.push(cues.slice(i, i + CHUNK));
    const totalChunks = allChunks.length;

    // Full accumulator for cache save at the end
    const fullResult: { timing: string; text: string }[] = new Array(cues.length).fill(null as any);
    let sentIndex = 0;

    // Translate a single chunk and stream it immediately when done
    const translateChunk = async (chunk: { timing: string; rawText: string }[], chunkIdx: number) => {
      if (res.writableEnded) return;
      const cueStart = chunkIdx * CHUNK;
      const cleaned  = chunk.map(t => t.rawText.replace(/\|\|\|/g, "").trim());
      let translated: string[] = cleaned; // fallback = original

      try {
        translated = await translateBatchFree(cleaned, from, to);
      } catch {
        // The shared helper already falls back per cue; keep the raw cue if
        // both open translation services are unavailable.
      }

      const chunkCues = chunk.map((c, j) => {
        const row = { timing: c.timing, text: translated[j] ?? c.rawText };
        fullResult[cueStart + j] = row;
        return row;
      });

      // Stream this chunk immediately as soon as it's ready
      if (chunkCues.length > 0 && !res.writableEnded) {
        send({ type: "chunk", cues: chunkCues, index: sentIndex++, total: totalChunks });
      }
    };

    // Run PARALLEL chunks at a time, streaming each chunk the moment it finishes
    for (let roundStart = 0; roundStart < allChunks.length && !res.writableEnded; roundStart += PARALLEL) {
      const group = allChunks.slice(roundStart, roundStart + PARALLEL);
      await Promise.allSettled(
        group.map((chunk, pi) => translateChunk(chunk, roundStart + pi))
      );
    }

    // Save complete translation to L1+L2 cache (fire-and-forget)
    const finalCues = fullResult.filter(Boolean);
    if (finalCues.length > 0) void setSubtitleCache(cacheKey, finalCues);
    finish(finalCues.length);

  } catch (e: any) {
    send({ type: "error", message: e?.message || "Translation failed" });
    clearInterval(ka);
    if (!res.writableEnded) res.end();
  }
});


// ════════════════════════════════════════════════════════════════════
//  Test Embed  GET /api/anime/test-embed?url=ENCODED_URL
// ════════════════════════════════════════════════════════════════════
router.get("/anime/test-embed", async (req, res) => {
  const rawUrl = ((req.query.url as string) || "").trim();
  if (!rawUrl) { res.status(400).json({ working: false, reason: "no url" }); return; }
  let targetUrl: string;
  try { targetUrl = decodeURIComponent(rawUrl); } catch { targetUrl = rawUrl; }
  try { new URL(targetUrl); } catch { res.status(400).json({ working: false, reason: "invalid url" }); return; }
  if (!(await isSafeExternalUrlResolved(targetUrl))) { res.status(400).json({ working: false, reason: "unsafe url" }); return; }
  try {
    const r = await fetchExternalSafely(targetUrl, {
      method: "GET",
      headers: { "User-Agent": BROWSER_UA, Accept: "text/html,*/*", Referer: targetUrl },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) { res.json({ working: false, reason: `HTTP ${r.status}` }); return; }
    const text = await r.text();
    if (isCloudflareBlock(text)) { res.json({ working: false, reason: "cloudflare" }); return; }
    const hasVideo = /<video/i.test(text) || /\.m3u8/i.test(text) || /jwplayer|plyr|playerjs|flowplayer|vidplayer/i.test(text)
      || /source.*mp4|file.*mp4|url.*mp4/i.test(text) || /videoUrl|video_url|fileUrl|streamUrl/i.test(text);
    const has404 = /404|not found|page not found/i.test(text.slice(0, 2000));
    if (has404 && !hasVideo) { res.json({ working: false, reason: "404" }); return; }
    res.json({ working: hasVideo, reason: hasVideo ? "ok" : "no-video" });
  } catch (e: any) { res.json({ working: false, reason: e.message }); }
});


// ════════════════════════════════════════════════════════════════════
//  Embed Proxy  GET /api/anime/proxy-embed?url=ENCODED_URL
// ════════════════════════════════════════════════════════════════════
router.get("/anime/proxy-embed", async (_req, res) => {
  // Disabled: arbitrary same-origin HTML proxying creates same-origin script execution and internal network risks.
  res.status(410).json({ error: "proxy-embed has been disabled for security" });
  return;
});


// ════════════════════════════════════════════════════════════════════
//  HLS / Segment Proxy — bypasses CORS on CDN video streams
// ════════════════════════════════════════════════════════════════════
const HLS_PROXY_HDRS = (ref: string, origin?: string) => ({
  "User-Agent": BROWSER_UA,
  ...(ref ? { Referer: ref } : {}),
  ...(origin && !ref.includes("kwik.cx") ? { Origin: origin } : {}),
  Accept: "*/*",
  "Accept-Language": "ar,en;q=0.9",
  "Connection": "keep-alive",
});

// جميع الطلبات (ويب + موبايل) تمر عبر VPS مباشرة

// ── تحويل URL نسبي → مطلق ────────────────────────────────────────────────────
function toAbsoluteUrl(raw: string, base: string): string {
  try { return new URL(raw).href; } catch {}
  try { return new URL(raw, base).href; } catch {}
  const dir = base.split("?")[0].replace(/[^/]+$/, "");
  return raw.startsWith("/") ? (new URL(base).origin + raw) : dir + raw;
}

function safeHost(raw: string): string {
  try { return new URL(raw).hostname; } catch { return "invalid"; }
}

const PLAYBACK_TRACE_ID = /^[a-z0-9_-]{8,36}$/i;
const FIRST_SEGMENT_TRACE_SEEN = new Map<string, number>();

function readPlaybackTrace(value: unknown): string {
  const trace = typeof value === "string" ? value : "";
  return PLAYBACK_TRACE_ID.test(trace) ? trace : "";
}

function tracePlayback(
  trace: string,
  route: string,
  stage: string,
  host: string,
  elapsedMs?: number,
  detail = "",
): void {
  if (!trace) return;
  const elapsed = elapsedMs === undefined ? "" : ` elapsed_ms=${Math.max(0, elapsedMs)}`;
  const safeDetail = detail ? ` ${detail.replace(/[^a-zA-Z0-9_=-]/g, "").slice(0, 80)}` : "";
  console.info(`[playback-trace] id=${trace} route=${route} stage=${stage} host=${host}${elapsed}${safeDetail}`);
}

function traceProxyResponse(
  res: import("express").Response,
  trace: string,
  route: string,
  host: string,
  startedAt: number,
  firstSegmentOnly = false,
): void {
  if (!trace) return;
  let logged = false;
  const log = (stage: string) => {
    if (logged) return;
    logged = true;
    const elapsed = Date.now() - startedAt;
    const status = res.statusCode;
    if (firstSegmentOnly && status < 400) {
      const previous = FIRST_SEGMENT_TRACE_SEEN.get(trace);
      if (previous && Date.now() - previous < 30 * 60_000 && elapsed < 1500) return;
      FIRST_SEGMENT_TRACE_SEEN.set(trace, Date.now());
      if (FIRST_SEGMENT_TRACE_SEEN.size > 2048) {
        const cutoff = Date.now() - 30 * 60_000;
        for (const [key, at] of FIRST_SEGMENT_TRACE_SEEN) {
          if (at < cutoff) FIRST_SEGMENT_TRACE_SEEN.delete(key);
        }
        while (FIRST_SEGMENT_TRACE_SEEN.size > 2048) {
          const oldest = FIRST_SEGMENT_TRACE_SEEN.keys().next().value;
          if (!oldest) break;
          FIRST_SEGMENT_TRACE_SEEN.delete(oldest);
        }
      }
    }
    tracePlayback(trace, route, stage, host, elapsed, `status=${status}`);
  };
  res.once("finish", () => log("response"));
  res.once("close", () => {
    if (!res.writableFinished) log("client_closed");
  });
}

// ── Hopx / MediaFlow remain disabled; CF Worker is a last-resort media fallback ──
const _mfOk    = false; // معطّل
const _hopxOk  = false; // معطّل

// ── Hopx remains disabled ─────────────────────────────────────────────────────
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function fetchViaHopx(_url: string, _ref: string, _t?: number): Promise<Response | null> { return null; }

// ── عنوان VPS الإنتاجي (للروابط المطلقة في M3U8) ────────────────────────────
// ExoPlayer يحتاج روابط مطلقة حين تكون manifest URL معقدة (proxy URL مع query params)
const NOVA_PUBLIC_URL = (process.env.NOVA_PUBLIC_URL || "https://anime-nova.top").replace(/\/$/, "");

// ── بناء رابط seg-proxy مطلق ─────────────────────────────────────────────────
function toVpsSegProxy(absUrl: string, ref: string, trace = "", noRef = false): string {
  const traceParam = trace ? `&trace=${encodeURIComponent(trace)}` : "";
  if (noRef) {
    return `${NOVA_PUBLIC_URL}/api/anime/seg-proxy?url=${encryptParam(absUrl)}&noref=1${traceParam}`;
  }
  return `${NOVA_PUBLIC_URL}/api/anime/seg-proxy?url=${encryptParam(absUrl)}&ref=${encryptParam(ref || absUrl)}${traceParam}`;
}

function toVpsHlsProxy(absUrl: string, ref: string, manifestKey = "", trace = "", directSegments = false, noRef = false): string {
  const params = new URLSearchParams({
    url: encryptParam(absUrl),
  });
  if (noRef) {
    params.set("noref", "1");
  } else {
    params.set("ref", encryptParam(ref || absUrl));
  }
  if (manifestKey) params.set("mk", encryptParam(manifestKey));
  if (trace) params.set("trace", trace);
  if (directSegments) params.set("directSegs", "1");
  params.set("child", "1");
  return `${NOVA_PUBLIC_URL}/api/anime/hls-proxy?${params.toString()}`;
}

// FlixCloud manifests and media are requested server-side; the VPS may use its
// configured server-side fetch path, but the client must never receive a CDN redirect.
function isClientRoutedFlixMedia(absUrl: string, ref = ""): boolean {
  try {
    if (ref && /(?:^|\/|\.)flixcloud\.cc(?:\/|$)/i.test(ref)) return true;
    const host = new URL(absUrl).hostname.toLowerCase();
    return (
      host === "flixcloud.cc" ||
      host.endsWith(".flixcloud.cc") ||
      host.includes("flixcloud") ||
      host.endsWith(".stronghole.site") ||
      host.includes("stronghole") ||
      host.endsWith(".rundowncdn.top") ||
      host.includes("rundowncdn") ||
      host.endsWith(".aerocdn.top") ||
      host.includes("aerocdn") ||
      host.endsWith(".plasmacdn.top") ||
      host.includes("plasmacdn") ||
      host.endsWith(".chronoscdn.top") ||
      host.includes("chronoscdn") ||
      host.endsWith(".sirencdn.top") ||
      host.includes("sirencdn")
    );
  } catch {
    return false;
  }
}

const DIRECT_HLS_SEG_BLOCKED_HOSTS = [
  "pegasus.5387692.xyz",
  "foupix.com",
  "sanime.net",
  "carateen.tv",
  "arabic-toons.com",
  "stardima.com.im",
  "hyperwatching.com",
  "hyperwatching.net",
  "hyperwatching.xyz",
  "enc-dec.app",
  "reanime.net",
  "anivexa.com",
];

function canServeHlsSegmentsDirectly(absUrl: string, ref = ""): boolean {
  if (isClientRoutedFlixMedia(absUrl, ref)) return false;
  try {
    const parsed = new URL(absUrl);
    const host = parsed.hostname.toLowerCase();
    for (const blocked of DIRECT_HLS_SEG_BLOCKED_HOSTS) {
      if (host === blocked || host.endsWith(`.${blocked}`)) return false;
    }
    const ipParam = parsed.searchParams.get("i") || parsed.searchParams.get("ip") || "";
    if (/^(?:\d{1,3}\.){1,3}\d{1,3}$/.test(ipParam)) return false;
    const lowRef = String(ref || "").toLowerCase();
    if (/flixcloud\.cc|enc-dec\.app|reanime|anivexa|hyperwatching|carateen|arabic-toons|stardima/.test(lowRef)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function toVpsSegmentOrClient(absUrl: string, ref: string, trace = "", noRef = false): string {
  // Always start same-origin through the VPS. The segment route tries the
  // curl_cffi stream proxy and fails closed if server-side fetching is blocked.
  // Sending StrongHole directly from the manifest loses the FlixCloud Referer
  // and makes the source appear available while playback stays black.
  return toVpsSegProxy(absUrl, ref, trace, noRef);
}

function hlsRefererForTarget(absUrl: string, fallbackRef: string, baseUrl = ""): string {
  try {
    const host = new URL(absUrl).hostname.toLowerCase();
    let baseHost = "";
    if (baseUrl) {
      try { baseHost = new URL(baseUrl).hostname.toLowerCase(); } catch {}
    }
    if (host === "enc-dec.app" || host.endsWith(".enc-dec.app")) return "https://enc-dec.app/";
    if (
      host === "krussdomi.com" ||
      host.endsWith(".krussdomi.com") ||
      baseHost === "krussdomi.com" ||
      baseHost.endsWith(".krussdomi.com")
    ) return "https://krussdomi.com/";
    if (
      host === "mewstream.buzz" ||
      host.endsWith(".mewstream.buzz") ||
      host === "nexabloom.top" ||
      host.endsWith(".nexabloom.top") ||
      baseHost === "mewstream.buzz" ||
      baseHost.endsWith(".mewstream.buzz") ||
      baseHost === "nexabloom.top" ||
      baseHost.endsWith(".nexabloom.top")
    ) return "https://megaplay.buzz/";
    if (
      /(?:^|\/)enc-dec\.app(?:\/|$)/i.test(fallbackRef) ||
      /flixcloud\.cc/i.test(fallbackRef) ||
      host.endsWith(".aerocdn.top") ||
      host.includes("aerocdn") ||
      host.endsWith(".plasmacdn.top") ||
      host.includes("plasmacdn") ||
      host.endsWith(".chronoscdn.top") ||
      host.includes("chronoscdn") ||
      host.endsWith(".stronghole.site") ||
      host.endsWith(".rundowncdn.top") ||
      host.endsWith(".sirencdn.top") ||
      host.includes("sirencdn")
    ) return "https://flixcloud.cc/";
  } catch {}
  return fallbackRef;
}

// ── إعادة كتابة M3U8 بروابط مطلقة عبر VPS seg-proxy ─────────────────────────
// يستخدم السياق (EXT-X-STREAM-INF) لتحديد هل السطر playlist أم segment
// جميع الروابط مطلقة (https://...) لضمان صحة تفسير ExoPlayer
function rewriteM3u8ForVPS(
  manifest: string,
  baseUrl: string,
  ref: string,
  manifestKey = "",
  trace = "",
  preferredAudio = "",
  directSegments = false,
  noRef = false,
  preferredQuality = "",
): string {
  const qualityFiltered = preferredQuality ? selectHlsVariantForQuality(manifest, preferredQuality) : manifest;
  const normalizedManifest = preferredAudio ? selectHlsPreferredAudio(qualityFiltered, preferredAudio) : qualityFiltered;
  const allowSegsDirect = Boolean(directSegments && canServeHlsSegmentsDirectly(baseUrl, ref));
  const lines = normalizedManifest.split("\n");
  const out: string[] = [];
  let nextIsPlaylist = false;

  for (const line of lines) {
    const t = line.trim();
    if (!t) { out.push(line); nextIsPlaylist = false; continue; }

    // السطر التالي variant playlist (جودات متعددة)
    if (t.startsWith("#EXT-X-STREAM-INF") || t.startsWith("#EXT-X-I-FRAME-STREAM-INF")) {
      nextIsPlaylist = true; out.push(line); continue;
    }

    // Tags التي تحتوي URI
    if ((t.startsWith("#EXT-X-KEY") || t.startsWith("#EXT-X-MEDIA") || t.startsWith("#EXT-X-MAP")) && t.includes('URI="')) {
      const rewritten = t.replace(/URI="([^"]+)"/g, (_, uri) => {
        const abs = toAbsoluteUrl(uri, baseUrl);
        const targetRef = hlsRefererForTarget(abs, ref, baseUrl);
        const segDirectOk = allowSegsDirect && canServeHlsSegmentsDirectly(abs, targetRef);
        // EXT-X-MEDIA قد تشير لـ playlist (صوت/ترجمة بديلة)
        if (t.startsWith("#EXT-X-MEDIA") && /\.m3u8/i.test(uri)) {
            return `URI="${toVpsHlsProxy(abs, targetRef, manifestKey, trace, segDirectOk, noRef)}"`;
        }
        if (segDirectOk && t.startsWith("#EXT-X-MAP")) {
          return `URI="${abs}"`;
        }
        return `URI="${toVpsSegmentOrClient(abs, targetRef, trace, noRef)}"`;
      });
      out.push(rewritten); continue;
    }

    if (t.startsWith("#")) { out.push(line); continue; }

    // سطر URL: variant playlist أو segment
    const abs = toAbsoluteUrl(t, baseUrl);
    const targetRef = hlsRefererForTarget(abs, ref, baseUrl);
    const segDirectOk = allowSegsDirect && canServeHlsSegmentsDirectly(abs, targetRef);
    if (nextIsPlaylist || /\.m3u8(\?|#|$)/i.test(t)) {
      out.push(toVpsHlsProxy(abs, targetRef, manifestKey, trace, segDirectOk, noRef));
    } else if (segDirectOk) {
      out.push(abs);
    } else {
      out.push(toVpsSegmentOrClient(abs, targetRef, trace, noRef));
    }
    nextIsPlaylist = false;
  }

  return out.join("\n");
}

/** ردود الـCDN الخاطئة لا يجب أن تصل إلى ExoPlayer كأنها media.
 * بعض مزوّدي AN يعيدون HTML/JSON مع status=200 أو يضعون fMP4 داخل
 * Content-Type عام. نقرأ segment الصغير مرة واحدة ونصنّفه من magic bytes. */
function mediaMagic(raw: Buffer): "ts" | "mp4" | "unknown" {
  if (raw.length >= 1 && raw[0] === 0x47) {
    // MPEG-TS packets are 188 bytes apart. A single sync byte is enough
    // for short segments; the second check avoids classifying HTML by chance.
    if (raw.length < 188 || raw[188] === 0x47) return "ts";
  }
  const scanLimit = Math.min(raw.length - 4, 4096);
  for (let i = 0; i <= scanLimit; i++) {
    if (raw.subarray(i, i + 4).toString("ascii") === "ftyp") return "mp4";
  }
  return "unknown";
}

function isHtmlOrJsonBody(raw: Buffer): boolean {
  const prefix = raw.subarray(0, 512).toString("utf8").replace(/^\uFEFF/, "").trimStart().toLowerCase();
  return prefix.startsWith("<!doctype") || prefix.startsWith("<html") ||
    prefix.startsWith("<head") || prefix.startsWith("{") || prefix.startsWith("[");
}

function isValidMp4File(filePath: string): boolean {
  try {
    const head = readFileSync(filePath).subarray(0, 4096);
    return mediaMagic(head) === "mp4";
  } catch {
    return false;
  }
}

// ── VPS-side HLS manifest proxy ─────────────────────────────────────────────
// طبقات الجلب (بالتوازي حيث أمكن):
//  1. VPS direct + Hopx معاً بالتوازي — أيهما يرجع M3U8 أولاً يُستخدم
//  2. CF Worker fallback — نفس آلية segments، يتجاوز حجب CDN لـ datacenter IPs
// الروابط في الـ manifest مطلقة (https://...) — ExoPlayer لا يُخطئ تفسيرها
async function serveHlsVPS(
  url: string, ref: string,
  manifestKey: string,
  trace: string,
  traceRoute: string,
  res: import("express").Response,
  preferredAudio = "",
  directSegments = false,
  noRef = false,
  preferredQuality = "",
  exposeSegReferer = false,
): Promise<void> {
  const requestStartedAt = Date.now();
  mediaMetrics.activeManifests++;
  mediaMetrics.manifestRequests++;
  const effectiveRef = noRef ? "" : hlsRefererForTarget(url, ref);
  const hdrs: Record<string, string> = { ...BASE_HDRS, Accept: "*/*" };
  if (noRef) {
    delete hdrs["Accept-Language"];
  } else if (effectiveRef) {
    hdrs.Referer = effectiveRef;
    try { hdrs.Origin = new URL(effectiveRef).origin; } catch {}
  }
  const key = hlsCacheKey(url, noRef ? "__noref__" : effectiveRef, manifestKey);

  const allowDirectSegs = Boolean(directSegments && canServeHlsSegmentsDirectly(url, effectiveRef));

  // مساعد: إرسال manifest مُعاد كتابته للعميل
  function sendManifest(body: string): void {
    if (res.headersSent) return;
    const rewritten = rewriteM3u8ForVPS(body, url, effectiveRef, manifestKey, trace, preferredAudio, allowDirectSegs, noRef, preferredQuality);
    const hasVpsSegs = rewritten.includes("/api/anime/seg-proxy");
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("X-Nova-Direct-Segs", allowDirectSegs && !hasVpsSegs ? "1" : "0");
    if (allowDirectSegs && exposeSegReferer && effectiveRef) {
      res.setHeader("X-Nova-Seg-Referer", Buffer.from(effectiveRef, "utf8").toString("base64"));
    }
    res.setHeader("Cache-Control", "public, max-age=2, stale-while-revalidate=2");
    res.send(rewritten);
  }

  function isValidManifest(body: string): boolean {
    return body.includes("#EXTM3U") || body.includes("#EXT-X-");
  }

  const cached = HLS_MANIFEST_CACHE.get(key);
  if (cached) {
    if (cached.expiresAt > Date.now()) {
      tracePlayback(trace, traceRoute, "cache_hit", safeHost(url), Date.now() - requestStartedAt);
      sendManifest(cached.body);
      mediaMetrics.activeManifests--;
      return;
    }
    HLS_MANIFEST_CACHE.delete(key);
  }

  // Coalesce a burst of players starting the same episode. Only one upstream
  // request is made; every waiting player receives the same small manifest.
  let fetchPromise = HLS_MANIFEST_INFLIGHT.get(key);
  if (!fetchPromise) {
    // ── 1. VPS direct ─────────────────────────────────────────────────────────
    const fetchDirect = async (): Promise<string | null> => {
      const fetchStartedAt = Date.now();
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await fetchExternalSafely(url, { headers: hdrs, signal: AbortSignal.timeout(8000) });
          if (r.ok) {
            const body = decodeEncryptedHlsPlaylist(await r.text(), manifestKey);
            if (isValidManifest(body)) {
              tracePlayback(trace, traceRoute, "upstream_manifest", safeHost(url), Date.now() - fetchStartedAt, `status=${r.status}`);
              return body;
            }
            console.warn(`[hls-proxy] invalid manifest host=${safeHost(url)} status=${r.status} bytes=${body.length}`);
          } else {
            console.warn(`[hls-proxy] upstream rejected host=${safeHost(url)} status=${r.status} attempt=${attempt + 1}`);
          }
          if (![403, 429, 502, 503, 504].includes(r.status)) break;
          if (attempt < 1) await new Promise(r2 => setTimeout(r2, 300));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.warn(`[hls-proxy] upstream fetch failed host=${safeHost(url)} attempt=${attempt + 1}: ${message}`);
          if (attempt < 1) await new Promise(r2 => setTimeout(r2, 300));
          else break;
        }
      }
      return null;
    };

    // ── 2. Hopx parallel ─────────────────────────────────────────────────────
    const fetchHopx = async (): Promise<string | null> => {
      if (!_hopxOk) return null;
      try {
        const r = await fetchViaHopx(url, ref, 12000);
        if (!r) return null;
        const body = decodeEncryptedHlsPlaylist(await r.text(), manifestKey);
        return isValidManifest(body) ? body : null;
      } catch { return null; }
    };

    // VPS مباشر فقط — Hopx / MediaFlow / CF Worker جميعها معطّلة
    fetchPromise = fetchDirect().then((body) => {
      if (body) putHlsManifestCache(key, body, url);
      return body;
    }).finally(() => {
      HLS_MANIFEST_INFLIGHT.delete(key);
    });
    HLS_MANIFEST_INFLIGHT.set(key, fetchPromise);
  }

  try {
    const body = await fetchPromise;
    if (body) sendManifest(body);
    else if (!res.headersSent) {
      const workerUrl = buildCfWorkerUrl(url, ref);
      if (workerUrl) {
        tracePlayback(trace, traceRoute, "cf_worker_redirect", safeHost(url), Date.now() - requestStartedAt);
        res.setHeader("Cache-Control", "no-store");
        res.status(307).setHeader("Location", workerUrl).end();
      } else {
        mediaMetrics.upstreamErrors++;
        res.status(502).send("upstream error");
      }
    }
  } finally {
    mediaMetrics.activeManifests--;
  }
}

function parseKawaiiRange(value: string | null | undefined): { start: number; end: number } | null {
  const match = value?.match(/^bytes\s+(\d+)-(\d+)\/(?:\d+|\*)$/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && end >= start ? { start, end } : null;
}

async function serveKawaiiMediaVPS(
  url: string,
  headers: Record<string, string>,
  req: import("express").Request,
  res: import("express").Response,
  fetchWithFallback?: (
    url: string,
    headers: Record<string, string>,
    controller: AbortController,
  ) => Promise<Response>,
): Promise<void> {
  const trace = readPlaybackTrace(req.query.trace);
  const requestStartedAt = Date.now();
  const clientRange = typeof req.headers.range === "string" ? req.headers.range : undefined;
  const requested = clientRange?.match(/^bytes=(\d+)-(\d*)$/i);
  const requestedStart = requested ? Number(requested[1]) : 0;
  let requestedEnd = requested?.[2] ? Number(requested[2]) : null;
  let streamStart = requestedStart;
  let expectedBytes: number | null = null;
  let bytesSent = 0;
  let canResume = false;
  let responseStarted = false;
  const maxAttempts = 4;

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Expose-Headers", "Content-Length,Content-Range,Content-Type");

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (req.aborted || res.destroyed || res.writableEnded) return;
    const requestHeaders = { ...headers };
    if (bytesSent > 0) {
      const resumeAt = streamStart + bytesSent;
      if (requestedEnd !== null && resumeAt > requestedEnd) {
        res.end();
        return;
      }
      requestHeaders.Range = `bytes=${resumeAt}-${requestedEnd ?? ""}`;
    }

    const controller = new AbortController();
    const abort = () => controller.abort();
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(abort, 20_000);
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    req.once("aborted", abort);
    res.once("close", abort);
    const detach = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      req.removeListener("aborted", abort);
      res.removeListener("close", abort);
    };

    try {
      const upstream = fetchWithFallback
        ? await fetchWithFallback(url, requestHeaders, controller)
        : await fetchExternalSafely(url, { headers: requestHeaders, signal: controller.signal });
      tracePlayback(
        trace,
        "video",
        "upstream_headers",
        safeHost(url),
        Date.now() - requestStartedAt,
        `status=${upstream.status} attempt=${attempt + 1}`,
      );
      if (timer) clearTimeout(timer);
      timer = null;

      if (!upstream.ok && upstream.status !== 206) {
        await upstream.body?.cancel().catch(() => {});
        detach();
        const retryable = upstream.status === 408 || upstream.status === 429 || upstream.status >= 500;
        if (retryable && bytesSent === 0 && attempt + 1 < maxAttempts) {
          await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
          continue;
        }
        if (!res.headersSent) res.status(upstream.status).end();
        return;
      }

      const contentRange = parseKawaiiRange(upstream.headers.get("content-range"));
      if (!responseStarted) {
        if (requested && upstream.status === 206 && contentRange && contentRange.start !== requestedStart) {
          await upstream.body?.cancel().catch(() => {});
          detach();
          res.status(502).send("Kawaii returned an unexpected byte range");
          return;
        }
        streamStart = contentRange?.start ?? (upstream.status === 206 ? requestedStart : 0);
        if (upstream.status !== 206) requestedEnd = null;
        const lengthHeader = upstream.headers.get("content-length");
        const length = lengthHeader === null ? NaN : Number(lengthHeader);
        expectedBytes = Number.isSafeInteger(length) && length >= 0
          ? length
          : contentRange ? contentRange.end - contentRange.start + 1 : null;
        canResume = (upstream.headers.get("accept-ranges") || "").toLowerCase().includes("bytes")
          || (upstream.status === 206 && contentRange !== null);

        const mp4Url = /\.mp4(?:[?#]|$)/i.test(url) || /\/video\/[^/?#]+(?:[?#]|$)/i.test(url);
        let contentType = upstream.headers.get("content-type") || (mp4Url ? "video/mp4" : "video/MP2T");
        if ((contentType === "application/octet-stream" || contentType === "binary/octet-stream") && mp4Url) {
          contentType = "video/mp4";
        }
        res.setHeader("Content-Type", contentType);
        for (const [sourceName, outputName] of [
          ["accept-ranges", "Accept-Ranges"],
          ["content-length", "Content-Length"],
          ["content-range", "Content-Range"],
          ["etag", "ETag"],
        ] as const) {
          const value = upstream.headers.get(sourceName);
          if (value) res.setHeader(outputName, value);
        }
        res.status(upstream.status);
        responseStarted = true;
      } else if (
        upstream.status !== 206 ||
        !contentRange ||
        contentRange.start !== streamStart + bytesSent
      ) {
        await upstream.body?.cancel().catch(() => {});
        detach();
        mediaMetrics.upstreamErrors++;
        res.destroy(new Error("Kawaii CDN did not honor the resume byte range"));
        return;
      }

      if (!upstream.body) {
        detach();
        if (expectedBytes === null || bytesSent >= expectedBytes) {
          res.end();
          return;
        }
        throw new Error("Kawaii response ended before its declared length");
      }

      reader = upstream.body.getReader();
      let ended = false;
      while (true) {
        let idleTimer: ReturnType<typeof setTimeout> | null = null;
        const result = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            idleTimer = setTimeout(() => {
              controller.abort();
              reject(new Error("Kawaii upstream stalled"));
            }, 25_000);
          }),
        ]).finally(() => {
          if (idleTimer) clearTimeout(idleTimer);
        });
        if (result.done) {
          ended = true;
          break;
        }
        if (!result.value?.byteLength) continue;
        if (!res.write(result.value)) {
          const drained = await new Promise<boolean>(resolve => {
            const onDrain = () => { cleanup(); resolve(true); };
            const onClose = () => { cleanup(); resolve(false); };
            const cleanup = () => {
              res.removeListener("drain", onDrain);
              res.removeListener("close", onClose);
            };
            res.once("drain", onDrain);
            res.once("close", onClose);
          });
          if (!drained) {
            controller.abort();
            detach();
            await reader.cancel().catch(() => {});
            return;
          }
        }
        bytesSent += result.value.byteLength;
      }

      detach();
      reader.releaseLock();
      reader = null;
      if (ended && (expectedBytes === null || bytesSent >= expectedBytes)) {
        res.end();
        return;
      }
      throw new Error("Kawaii stream ended before the declared length");
    } catch (error) {
      detach();
      if (reader) {
        await reader.cancel().catch(() => {});
        try { reader.releaseLock(); } catch {}
        reader = null;
      }
      if (req.aborted || res.destroyed || res.writableEnded) return;

      mediaMetrics.upstreamErrors++;
      if (bytesSent === 0 && !res.headersSent && responseStarted) {
        responseStarted = false;
        expectedBytes = null;
        canResume = false;
        streamStart = requestedStart;
        requestedEnd = requested?.[2] ? Number(requested[2]) : null;
        for (const header of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "ETag"]) {
          res.removeHeader(header);
        }
      }
      if ((bytesSent === 0 || canResume) && attempt + 1 < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
      if (!responseStarted) res.status(502).send("Kawaii media fetch failed");
      else res.destroy(error instanceof Error ? error : new Error(String(error)));
      return;
    }
  }

  if (!res.destroyed && !res.writableEnded) {
    if (!responseStarted) res.status(502).send("Kawaii media fetch failed");
    else res.destroy(new Error("Kawaii media retry limit reached"));
  }
}

// ── VPS-side segment/video proxy (يُستخدم عند سقوط CF Worker) ─────────────────
async function serveMediaVPS(
  url: string, ref: string,
  req: import("express").Request,
  res: import("express").Response,
  options?: { isDownload?: boolean },
): Promise<void> {
  const trace = readPlaybackTrace(req.query.trace);
  const upstreamStartedAt = Date.now();
  mediaMetrics.activeMedia++;
  mediaMetrics.mediaRequests++;
  sampleMediaCpu();
  // Keep media responses byte-for-byte and let the client control buffering.
  // Compression adds latency and can interfere with Range-based resume.
  const hdrs: Record<string, string> = {
    ...BASE_HDRS,
    Accept: "*/*",
    "Accept-Encoding": "identity",
  };
  // SAnime's CDN uses this UA as a lightweight access key.  It is accepted
  // only through the explicit proxy query parameter and never from a client
  // supplied arbitrary header.
  if (String(req.query.ua || "") === "IBRAHIMSEVEN") {
    hdrs["User-Agent"] = "IBRAHIMSEVEN";
  }
  // بعض CDNs مثل stormvv.vodvidl.site تُضمِّن headers مطلوبة في ?headers={...}
  // نستخرجها ونُضيفها للطلب، ونحذفها من URL الفعلي قبل الإرسال
  try {
    const pu = new URL(url);
    const embeddedHeaders = pu.searchParams.get("headers");
    if (embeddedHeaders) {
      const parsed = JSON.parse(embeddedHeaders) as Record<string, string>;
      for (const [k, v] of Object.entries(parsed)) {
        if (k && v && typeof v === "string") hdrs[k] = v;
      }
      pu.searchParams.delete("headers");
      url = pu.toString();
    }
  } catch { /* URL parse failed — continue with original */ }
  const noRef = String(req.query.noref || "").trim() === "1";
  if (noRef) {
    delete hdrs["Accept-Language"];
  } else if (ref) {
    hdrs.Referer = ref;
    try { hdrs.Origin = new URL(ref).origin; } catch {}
  }
  const range = req.headers.range;
  if (range) hdrs.Range = range;
  if (req.headers["if-range"]) hdrs["If-Range"] = String(req.headers["if-range"]);
  if (req.headers["if-none-match"]) hdrs["If-None-Match"] = String(req.headers["if-none-match"]);
  if (req.headers["if-modified-since"]) hdrs["If-Modified-Since"] = String(req.headers["if-modified-since"]);
  const upstreamAbort = new AbortController();
  /* The timeout is only for establishing the upstream response. Applying
     AbortSignal.timeout() directly to fetch also aborts a healthy MP4 body
     after 20s, which looks like a playback freeze until the next seek. */
  const connectTimeout = setTimeout(() => upstreamAbort.abort(), 35000);
  const abortUpstream = () => upstreamAbort.abort();
  res.once("close", abortUpstream);
  try {
    if (isTrustedKawaiiCdnUrl(url) && !kawaiiMediaIsHls(url)) {
      clearTimeout(connectTimeout);
      await serveKawaiiMediaVPS(url, hdrs, req, res);
      return;
    }
    const uaHeader = String(req.headers["user-agent"] || "");
    const isThrottledMp4Host = /(?:^|\.)mxcontent\.net$/i.test((() => { try { return new URL(url).hostname; } catch { return ""; } })());
    const isDownloadReq = Boolean(
      isThrottledMp4Host ||
      options?.isDownload ||
      String(req.query.dl || "") === "1" ||
      String(req.query.download || "") === "1" ||
      req.headers["x-download-token"] ||
      req.query.dlToken ||
      !req.headers.range ||
      /DownloadManager|NovaAnime/i.test(uaHeader)
    );
    const isM3u8Target = /\.m3u8(?:[?#]|$)/i.test(url);
    if (isDownloadReq && !isM3u8Target && !isClientRoutedFlixMedia(url)) {
      clearTimeout(connectTimeout);
      res.removeListener("close", abortUpstream);
      await streamMultiRangeMediaVPS({
        url,
        upstreamHeaders: hdrs,
        req,
        res,
        isDownload: Boolean(options?.isDownload || String(req.query.dl || "") === "1"),
        fallbackCfFetch: (rng, sig) => cfProxyStreamFetch(url, ref, rng, sig),
        onUpstreamCheck: async (r0, currentUrl, currentHdrs, sig) => {
          if (r0.status !== 404) return null;
          const saMatch = currentUrl.match(/^https:\/\/server\.sanime\.net\/(Video\d*(?:\/latest)?)\/([^/]+)\/(\d+(?:SD)?\.mp4)$/i);
          if (!saMatch) return null;
          const [, currentPrefix, saId, saFile] = saMatch;
          for (const prefix of ["Video", "Video2", "Video4", "Video2/latest", "Video3"]) {
            if (prefix.toLowerCase() === currentPrefix.toLowerCase()) continue;
            const altUrl = `https://server.sanime.net/${prefix}/${saId}/${saFile}`;
            try {
              const altResp = await fetchExternalSafely(altUrl, { headers: currentHdrs, signal: sig });
              if (altResp.ok || altResp.status === 206) {
                return { url: altUrl, response: altResp };
              }
            } catch {}
          }
          return null;
        },
      });
      return;
    }
    const rangeStr = req.headers.range ? String(req.headers.range) : undefined;
    const isTransientMediaStatus = (status: number) =>
      status === 429 || status === 500 || status === 502 || status === 503 || status === 504 || status === 520 || status === 522 || status === 524;
    const fetchOnceMedia = async (preferCf: boolean): Promise<Response> => {
      if (preferCf || isClientRoutedFlixMedia(url)) {
        const cfResp = await cfProxyStreamFetch(url, ref, rangeStr, upstreamAbort.signal);
        if (cfResp?.ok || cfResp?.status === 206) return cfResp;
        try { await cfResp?.body?.cancel(); } catch {}
      }
      return await fetchExternalSafely(url, { headers: hdrs, signal: upstreamAbort.signal });
    };
    let r: Response;
    try {
      r = await fetchOnceMedia(false);
      if ((isTransientMediaStatus(r.status) || r.status === 403) && !upstreamAbort.signal.aborted) {
        try { await r.body?.cancel(); } catch {}
        await new Promise(resolve => setTimeout(resolve, 250));
        r = await fetchOnceMedia(true);
      }
    } catch (firstErr) {
      if (upstreamAbort.signal.aborted) throw firstErr;
      await new Promise(resolve => setTimeout(resolve, 250));
      r = await fetchOnceMedia(true);
    }
    if (r.status === 404) {
      const saMatch = url.match(/^https:\/\/server\.sanime\.net\/(Video\d*(?:\/latest)?)\/([^/]+)\/(\d+(?:SD)?\.mp4)$/i);
      if (saMatch) {
        const [, currentPrefix, saId, saFile] = saMatch;
        for (const prefix of ["Video", "Video2", "Video4", "Video2/latest", "Video3"]) {
          if (prefix.toLowerCase() === currentPrefix.toLowerCase()) continue;
          const altUrl = `https://server.sanime.net/${prefix}/${saId}/${saFile}`;
          try {
            const altResp = await fetchExternalSafely(altUrl, { headers: hdrs, signal: upstreamAbort.signal });
            if (altResp.ok || altResp.status === 206) {
              url = altUrl;
              r = altResp;
              break;
            }
          } catch {}
        }
      }
    }
    clearTimeout(connectTimeout);
    tracePlayback(trace, "video", "upstream_headers", safeHost(url), Date.now() - upstreamStartedAt, `status=${r.status}`);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Expose-Headers", "Content-Length,Content-Range,Content-Type");
    let ct = r.headers.get("content-type") || "video/MP2T";
    // بعض CDNs (مثل Akwam) ترجع Content-Type عام (octet-stream/binary) لملفات MP4،
    // ما يمنع بعض المشغّلات (متصفح/ExoPlayer) من التعرّف على نوع الفيديو
    if ((ct === "application/octet-stream" || ct === "binary/octet-stream") &&
        (/\.mp4(\?|$)/i.test(url) || /pyramid\.surf|buzzheavier|buzzheav\.com/i.test(url))) {
      ct = "video/mp4";
    }
    res.setHeader("Content-Type", ct);
    const acceptRanges = r.headers.get("accept-ranges");
    if (acceptRanges) res.setHeader("Accept-Ranges", acceptRanges);
    const cl = r.headers.get("content-length");
    if (cl) res.setHeader("Content-Length", cl);
    if (r.status === 206) {
      const cr = r.headers.get("content-range");
      if (cr) res.setHeader("Content-Range", cr);
      res.status(206);
    } else {
      res.status(r.ok ? 200 : r.status);
      if (!r.ok) mediaMetrics.upstreamErrors++;
    }
    // Stream directly — لا نبفّر في الذاكرة (مهم للـ MP4 الكبيرة)
    await pipeWebMediaBody(r.body, res);
  } catch (error) {
    mediaMetrics.upstreamErrors++;
    if (!req.aborted && !res.destroyed) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[media-proxy] relay failed host=${safeHost(url)} error=${message.slice(0, 180)}`);
    }
    if (!res.headersSent) res.status(502).send("media fetch failed");
  } finally {
    clearTimeout(connectTimeout);
    res.removeListener("close", abortUpstream);
    mediaMetrics.activeMedia--;
    sampleMediaCpu();
  }
}

// ── hls-proxy: VPS يجلب M3U8 ويُعيد كتابة الـ segments عبر seg-proxy ──────────
router.get("/anime/hls-proxy", async (req, res) => {
  const rawUrl = (req.query.url as string || "").trim();
  let ref      = (req.query.ref as string || "").trim();
  let manifestKey = (req.query.mk as string || "").trim();
  if (!rawUrl) { res.status(400).send("url required"); return; }
  let url: string;
  try { url = decodeURIComponent(rawUrl); } catch { url = rawUrl; }
  if (isEncrypted(url)) url = decryptParam(url);
  if (ref && isEncrypted(ref)) ref = decryptParam(ref);
  if (manifestKey && isEncrypted(manifestKey)) manifestKey = decryptParam(manifestKey);
  if (!(await isSafeExternalUrlResolved(url))) { res.status(400).send("invalid external url"); return; }
  // First-party signed Telegram stream URLs must never self-loop through video-proxy
  try {
    const parsedSelf = new URL(url);
    const appDomain = (process.env.APP_DOMAIN || "anime-nova.top").toLowerCase();
    if (
      (parsedSelf.hostname.toLowerCase() === appDomain || parsedSelf.hostname.toLowerCase() === "anime-nova.top" || parsedSelf.hostname.toLowerCase() === "anime-nova.top" || parsedSelf.hostname === "127.0.0.1" || parsedSelf.hostname === "localhost") &&
      parsedSelf.pathname.startsWith("/api/tg-media/stream/")
    ) {
      res.setHeader("Cache-Control", "no-store");
      res.status(307).setHeader("Location", parsedSelf.pathname + parsedSelf.search).end();
      return;
    }
  } catch {}
  const trace = readPlaybackTrace(req.query.trace);
  const traceRoute = req.query.child === "1" ? "child-playlist" : "hls-manifest";
  const startedAt = Date.now();
  tracePlayback(trace, traceRoute, "request", safeHost(url));
  traceProxyResponse(res, trace, traceRoute, safeHost(url), startedAt);

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type, X-App-Token, X-Download-Token, X-Nova-Client, X-Nova-Package, X-Nova-Version");
  res.setHeader("Access-Control-Expose-Headers", "Accept-Ranges, Content-Length, Content-Range, Content-Type, X-Nova-Direct-Segs, X-Nova-Seg-Referer");

  const preferredAudio = String(req.query.audio || "").trim().toLowerCase();
  const preferredQuality = normalizeTargetHlsQuality(req.query.q);
  // directSegs exposes raw upstream segment URLs: token/encrypted only,
  // never the transitional IP grace. Otherwise segments stay proxied.
  const strongAuth = mediaAuthorizationKind(req as any, { allowGrace: false }) !== null;
  const directSegments = strongAuth && String(req.query.directSegs || "").trim() === "1";
  const noRef = String(req.query.noref || "").trim() === "1";
  const exposeSegReferer = strongAuth;
  await serveHlsVPS(url, noRef ? "" : ref, manifestKey, trace, traceRoute, res, preferredAudio, directSegments, noRef, preferredQuality, exposeSegReferer);
});

// ── video-proxy: VPS يبث الفيديو مع Referer الصحيح ─────────────────────────
router.get("/anime/video-proxy", async (req, res) => {
  const rawUrl = (req.query.url as string || "").trim();
  let ref      = (req.query.ref as string || "").trim();
  if (!rawUrl) { res.status(400).send("url required"); return; }
  let url: string;
  try { url = decodeURIComponent(rawUrl); } catch { url = rawUrl; }
  if (isEncrypted(url)) url = decryptParam(url);
  if (ref && isEncrypted(ref)) ref = decryptParam(ref);
  if (!(await isSafeExternalUrlResolved(url))) { res.status(400).send("invalid external url"); return; }
  const trace = readPlaybackTrace(req.query.trace);
  const startedAt = Date.now();
  tracePlayback(trace, "video", "request", safeHost(url));
  traceProxyResponse(res, trace, "video", safeHost(url), startedAt);

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "Accept-Ranges, Content-Length, Content-Range, Content-Type");

  if (
    req.headers["x-nova-kawaii-direct"] === "1" &&
    isTrustedKawaiiCdnUrl(url) &&
    !kawaiiMediaIsHls(url)
  ) {
    tracePlayback(trace, "video", "client_kawaii_redirect", safeHost(url), Date.now() - startedAt);
    res.setHeader("Cache-Control", "no-store");
    res.status(307).setHeader("Location", url).end();
    return;
  }

  await serveMediaVPS(url, ref, req, res);
});

// Lightweight JSON endpoint for the VPS operator. It reports process-level
// pressure and active proxy work without inspecting or storing media bytes.
router.get("/anime/hls-proxy/metrics", (req, res) => {
  const relaySecret = req.headers["x-admin-secret"] as string | undefined;
  if (!isWebAdmin(req) && !isTrustedInternalRequest(req) && !checkAppSecret(relaySecret)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  sampleMediaCpu();
  const memory = process.memoryUsage();
  res.setHeader("Cache-Control", "no-store");
  res.json({
    uptimeSec: Math.round(process.uptime()),
    activeMedia: mediaMetrics.activeMedia,
    activeManifests: mediaMetrics.activeManifests,
    mediaRequests: mediaMetrics.mediaRequests,
    manifestRequests: mediaMetrics.manifestRequests,
    upstreamErrors: mediaMetrics.upstreamErrors,
    manifestCacheEntries: HLS_MANIFEST_CACHE.size,
    manifestInflight: HLS_MANIFEST_INFLIGHT.size,
    cpuPercent: Number(mediaMetrics.cpuPercent.toFixed(1)),
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    externalBytes: memory.external,
  });
});

// ── download-mp4: تحويل HLS إلى MP4 للتنزيل دون اتصال ───────────────────────
// هذا المسار مخصص للمصادر التي تحتاج ملفاً حقيقياً قابلاً للتشغيل دون اتصال.
// الترجمة لا تُحرق داخل الفيديو: تطبيق الموبايل ينزل VTT كملف جانبي محلي
// ويشغله مع الفيديو دون إنترنت.
function localApiUrl(raw: string, allowedPaths: string[], req: Request): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw, `http://${req.headers.host || "localhost"}`);
    if (!allowedPaths.some(path => parsed.pathname === path)) return null;
    const appDomain = process.env.APP_DOMAIN || "";
    const publicHost = (() => {
      try { return new URL(NOVA_PUBLIC_URL).hostname; } catch { return ""; }
    })();
    const requestHost = (req.hostname || "").split(":")[0];
    const allowedHosts = new Set(["localhost", "127.0.0.1", "::1", appDomain, publicHost, requestHost].filter(Boolean));
    if (!allowedHosts.has(parsed.hostname)) return null;
    const port = process.env.PORT || "5000";
    return `http://127.0.0.1:${port}${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

function trustedKawaiiMediaUrl(raw: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return isTrustedKawaiiCdnUrl(parsed.toString()) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function kawaiiMediaIsHls(url: string): boolean {
  return /\.m3u8(?:[?#]|$)/i.test(url)
    || /\/(?:hls|playlist)(?:\/|$)/i.test(url)
    || /\/api\/anime\/hls-proxy(?:[/?#]|$)/i.test(url);
}

function kawaiiReferrer(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === "krussdomi.com" || host.endsWith(".krussdomi.com")) {
      return "https://krussdomi.com/";
    }
    if (
      host === "mewstream.buzz" ||
      host.endsWith(".mewstream.buzz") ||
      host === "nexabloom.top" ||
      host.endsWith(".nexabloom.top")
    ) {
      return "https://megaplay.buzz/";
    }
    return KAWAII_BASE + "/";
  } catch {
    return KAWAII_BASE + "/";
  }
}

function proxyTargetFromLocalUrl(sourceUrl: string): { url: string; ref: string; isHls: boolean } | null {
  try {
    const parsed = new URL(sourceUrl);
    const rawTarget = parsed.searchParams.get("url") || "";
    const rawRef = parsed.searchParams.get("ref") || "";
    const url = isEncrypted(rawTarget) ? decryptParam(rawTarget) : rawTarget;
    const ref = isEncrypted(rawRef) ? decryptParam(rawRef) : rawRef;
    if (!isTrustedKawaiiCdnUrl(url)) return null;
    return {
      url,
      ref,
      isHls: parsed.pathname === "/api/anime/hls-proxy",
    };
  } catch {
    return null;
  }
}

async function streamKawaiiMp4(
  sourceUrl: string,
  req: Request,
  res: Response,
): Promise<boolean> {
  const target = proxyTargetFromLocalUrl(sourceUrl);
  res.setHeader("Content-Disposition", `attachment; filename="nova-episode.mp4"`);
  if (target && !target.isHls) {
    await serveMediaVPS(target.url, target.ref, req, res);
    return res.headersSent;
  }

  // Some valid Kawaii URLs are rejected by the rotating CDN allow-list even
  // though the local video proxy can fetch them. Reuse that already-verified
  // route instead of falling back to a slow ffmpeg conversion of an MP4.
  try {
    const parsed = new URL(sourceUrl);
    if (parsed.pathname !== "/api/anime/video-proxy") return false;
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once("close", abort);
    try {
      const headers: Record<string, string> = {};
      if (req.headers.range) headers.Range = String(req.headers.range);
      if (req.headers["if-range"]) headers["If-Range"] = String(req.headers["if-range"]);
      const upstream = await fetch(sourceUrl, { headers, signal: controller.signal });
      for (const name of ["content-type", "content-length", "content-range", "accept-ranges"]) {
        const value = upstream.headers.get(name);
        if (value) res.setHeader(name, value);
      }
      res.status(upstream.status);
      await pipeWebMediaBody(upstream.body, res);
      return true;
    } finally {
      res.removeListener("close", abort);
    }
  } catch {
    if (!res.headersSent) return false;
    return true;
  }
}

/* A local video-proxy URL is already a resumable MP4 stream. Keep this path
   provider-agnostic: AK/AN/MP also need their proxy response headers and
   Range requests preserved, but the old helper only handled Kawaii's raw CDN
   allow-list. */
async function streamLocalVideoProxy(
  sourceUrl: string,
  req: Request,
  res: Response,
): Promise<boolean> {
  try {
    const parsed = new URL(sourceUrl);
    if (parsed.pathname === "/api/anime/video-proxy") {
      let targetUrl = (parsed.searchParams.get("url") || "").trim();
      let targetRef = (parsed.searchParams.get("ref") || "").trim();
      if (isEncrypted(targetUrl)) targetUrl = decryptParam(targetUrl);
      if (targetRef && isEncrypted(targetRef)) targetRef = decryptParam(targetRef);
      if (isSafeExternalUrl(targetUrl)) {
        const ua = parsed.searchParams.get("ua");
        if (ua && !req.query.ua) (req.query as Record<string, string>).ua = ua;
        await serveMediaVPS(targetUrl, targetRef, req as any, res as any, { isDownload: true });
        return true;
      }
    }
  } catch {}
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const headers: Record<string, string> = {
      Accept: "video/mp4,video/*;q=0.9,*/*;q=0.1",
    };
    if (req.headers.range) headers.Range = String(req.headers.range);
    if (req.headers["if-range"]) headers["If-Range"] = String(req.headers["if-range"]);
    const upstream = await fetch(sourceUrl, { headers, signal: controller.signal });
    for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "etag"]) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    res.setHeader("Content-Disposition", `attachment; filename="nova-episode.mp4"`);
    res.status(upstream.status);
    await pipeWebMediaBody(upstream.body, res);
    return true;
  } catch {
    return res.headersSent || res.destroyed;
  } finally {
    res.removeListener("close", abort);
  }
}

function cuesToVtt(body: string): string {
  try {
    const payload = JSON.parse(body) as { cues?: Array<{ timing?: string; text?: string }> };
    if (Array.isArray(payload.cues)) {
      return [
        "WEBVTT",
        "",
        ...payload.cues.flatMap((cue, index) => [
          String(index + 1),
          cue.timing || "00:00:00.000 --> 00:00:01.000",
          cue.text || "",
          "",
        ]),
      ].join("\n");
    }
  } catch {
    // Direct VTT/SRT responses are handled unchanged below.
  }
  return body;
}


const PEGASUS_CACHE_DIR = "/tmp/nova-pegasus-cache";
const PEGASUS_MP4_INFLIGHT = new Map<string, Promise<string>>();

function extractPegasusHlsUrl(raw: string): string | null {
  if (!raw) return null;
  let candidate = raw.trim();
  for (let depth = 0; depth < 3; depth++) {
    try {
      const parsed = new URL(candidate, "http://localhost");
      const nested = parsed.searchParams.get("url");
      if (nested) {
        try {
          candidate = decodeURIComponent(nested);
        } catch {
          candidate = nested;
        }
        continue;
      }
    } catch {}
    break;
  }
  try {
    const u = new URL(candidate);
    if (
      (u.protocol === "https:" || u.protocol === "http:") &&
      (u.hostname === "pegasus.5387692.xyz" || u.hostname.endsWith(".5387692.xyz"))
    ) {
      return u.href;
    }
  } catch {}
  return null;
}

function prunePegasusCache(): void {
  try {
    mkdirSync(PEGASUS_CACHE_DIR, { recursive: true, mode: 0o700 });
    const now = Date.now();
    const entries = readdirSync(PEGASUS_CACHE_DIR)
      .filter(f => f.endsWith(".mp4"))
      .map(f => {
        const full = pathJoin(PEGASUS_CACHE_DIR, f);
        try {
          const st = statSync(full);
          return { full, mtimeMs: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((x): x is { full: string; mtimeMs: number } => Boolean(x))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (let i = 0; i < entries.length; i++) {
      if (i >= 6 || now - entries[i].mtimeMs > 30 * 60 * 1000) {
        try { rmSync(entries[i].full, { force: true }); } catch {}
      }
    }
  } catch {}
}

async function preparePegasusMp4(pegasusUrl: string): Promise<string> {
  prunePegasusCache();
  const cacheKey = createHash("sha1").update(pegasusUrl).digest("hex");
  const finalMp4Path = pathJoin(PEGASUS_CACHE_DIR, `${cacheKey}.mp4`);
  try {
    if (existsSync(finalMp4Path) && statSync(finalMp4Path).size > 65536) {
      return finalMp4Path;
    }
  } catch {}

  const existingJob = PEGASUS_MP4_INFLIGHT.get(cacheKey);
  if (existingJob) return existingJob;

  const job = (async () => {
    const hdrs: Record<string, string> = {
      "Referer": "https://carateen.tv/",
      "Origin": "https://carateen.tv",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      "Accept": "*/*",
    };

    const masterResp = await fetch(pegasusUrl, { headers: hdrs, signal: AbortSignal.timeout(15000) });
    if (!masterResp.ok) {
      throw new Error(`Pegasus manifest HTTP ${masterResp.status}`);
    }
    const masterText = await masterResp.text();
    let variantUrl = pegasusUrl;
    let segs: string[] = [];

    if (masterText.includes("#EXT-X-STREAM-INF")) {
      const variants: Array<{ bw: number; height: number; name: string; url: string }> = [];
      const lines = masterText.split("\n").map(l => l.trim());
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith("#EXT-X-STREAM-INF")) {
          const bw = Number((lines[i].match(/BANDWIDTH=(\d+)/i) || [])[1] || 0);
          const name = (lines[i].match(/NAME="([^"]+)"/i) || [])[1] || "";
          const resHeight = Number((lines[i].match(/RESOLUTION=\d+x(\d+)/i) || [])[1] || 0);
          const height = parseInt(name, 10) || resHeight || 0;
          const next = lines[i + 1];
          if (next && !next.startsWith("#")) {
            variants.push({ bw, height, name, url: new URL(next, pegasusUrl).href });
          }
        }
      }
      variants.sort((a, b) => (b.height - a.height) || (b.bw - a.bw));
      const preferred =
        variants.find(v => v.height >= 360 && v.height <= 540) ||
        variants.find(v => v.height >= 480 && v.height <= 768) ||
        variants.find(v => v.height > 0 && v.height <= 768) ||
        variants[0];
      if (preferred) variantUrl = preferred.url;

      const varResp = await fetch(variantUrl, { headers: hdrs, signal: AbortSignal.timeout(15000) });
      if (!varResp.ok) throw new Error(`Pegasus variant HTTP ${varResp.status}`);
      const varText = await varResp.text();
      segs = varText.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#")).map(l => new URL(l, variantUrl).href);

      // For long movies (> 380 segments), step down to 480p/270p so download+remux finishes in < 15s
      if (segs.length > 380 && variants.length > 1) {
        const lighter =
          (segs.length > 800 ? variants.find(v => v.height > 0 && v.height <= 360) : null) ||
          variants.find(v => v.height > 0 && v.height <= 480) ||
          variants[variants.length - 1];
        if (lighter && lighter.url !== variantUrl) {
          const lightResp = await fetch(lighter.url, { headers: hdrs, signal: AbortSignal.timeout(15000) });
          if (lightResp.ok) {
            const lightText = await lightResp.text();
            const lightSegs = lightText.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#")).map(l => new URL(l, lighter.url).href);
            if (lightSegs.length > 0) {
              variantUrl = lighter.url;
              segs = lightSegs;
            }
          }
        }
      }
    } else {
      segs = masterText.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#")).map(l => new URL(l, pegasusUrl).href);
    }

    if (segs.length === 0) {
      throw new Error("Pegasus playlist contained no segments");
    }

    const buffers = new Array<Buffer>(segs.length);
    let nextIdx = 0;
    let failedSegs = 0;
    // Lower concurrency from 48 to 12 so pegasus.5387692.xyz does not rate-limit with HTTP 502
    const concurrency = Math.min(12, segs.length);
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (true) {
          const i = nextIdx++;
          if (i >= segs.length) break;
          let lastErr: unknown;
          for (let attempt = 0; attempt < 6; attempt++) {
            try {
              if (attempt > 0) {
                await new Promise(res => setTimeout(res, 350 * attempt));
              }
              const r = await fetch(segs[i], { headers: hdrs, signal: AbortSignal.timeout(20000) });
              if (!r.ok) throw new Error(`segment ${i} HTTP ${r.status}`);
              const ab = await r.arrayBuffer();
              if (ab.byteLength === 0) throw new Error(`segment ${i} empty`);
              buffers[i] = Buffer.from(ab);
              lastErr = null;
              break;
            } catch (e) {
              lastErr = e;
            }
          }
          if (lastErr) {
            failedSegs++;
            console.warn(`[pegasus-mp4] segment ${i}/${segs.length} failed after 6 attempts:`, (lastErr as any)?.message || lastErr);
            if (failedSegs > Math.max(3, Math.ceil(segs.length * 0.03))) {
              throw lastErr;
            }
          }
        }
      }),
    );

    const shmDir = existsSync("/dev/shm") ? "/dev/shm" : PEGASUS_CACHE_DIR;
    const uniqueSuffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const tempTsPath = pathJoin(shmDir, `pegasus-${cacheKey}-${uniqueSuffix}.ts`);
    const tempMp4Path = pathJoin(PEGASUS_CACHE_DIR, `${cacheKey}-${uniqueSuffix}.mp4`);

    try {
      const fd = openSync(tempTsPath, "w");
      try {
        for (const buf of buffers) {
          if (buf && buf.length > 0) writeSync(fd, buf);
        }
      } finally {
        closeSync(fd);
      }

      const runRemux = (extraArgs: string[]) => new Promise<void>((resolve, reject) => {
        const child = spawn("/usr/bin/ffmpeg", [
          "-hide_banner", "-loglevel", "error", "-y",
          "-i", tempTsPath,
          "-map", "0:v:0",
          "-map", "0:a:0?",
          ...extraArgs,
          tempMp4Path,
        ], { stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => {
          stderr = (stderr + chunk.toString()).slice(-3000);
        });
        child.once("error", reject);
        child.once("close", code => {
          if (code === 0) resolve();
          else reject(new Error(`ffmpeg exited ${code}: ${stderr}`));
        });
      });

      try {
        await runRemux(["-c", "copy", "-bsf:a", "aac_adtstoasc"]);
      } catch {
        rmSync(tempMp4Path, { force: true });
        await runRemux(["-c:v", "copy", "-c:a", "aac", "-b:a", "128k"]);
      }

      const finalSize = statSync(tempMp4Path).size;
      if (finalSize <= 0) throw new Error("empty pegasus mp4");
      renameSync(tempMp4Path, finalMp4Path);
      return finalMp4Path;
    } finally {
      try { rmSync(tempTsPath, { force: true }); } catch {}
      try { rmSync(tempMp4Path, { force: true }); } catch {}
    }
  })();

  PEGASUS_MP4_INFLIGHT.set(cacheKey, job);
  try {
    return await job;
  } finally {
    PEGASUS_MP4_INFLIGHT.delete(cacheKey);
  }
}

router.get("/anime/download-mp4", async (req, res) => {
  const site = String(req.query.site || "").trim().toLowerCase();
  const rawRequestedUrl = String(req.query.url || "");
  const pegasusDirectUrl = extractPegasusHlsUrl(rawRequestedUrl);
  if (pegasusDirectUrl) {
    try {
      const mp4FilePath = await preparePegasusMp4(pegasusDirectUrl);
      const size = statSync(mp4FilePath).size;
      if (size <= 0) throw new Error("empty converted video");
      const range = String(req.headers.range || "").trim();
      let streamStart = 0;
      let streamEnd = size - 1;
      let statusCode = 200;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
        if (!match || (!match[1] && !match[2])) {
          res.status(416).setHeader("Content-Range", `bytes */${size}`).end();
          return;
        }
        if (match[1]) {
          streamStart = Number(match[1]);
          streamEnd = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
        } else {
          const suffixLength = Number(match[2]);
          streamStart = Math.max(0, size - suffixLength);
          streamEnd = size - 1;
        }
        if (
          !Number.isSafeInteger(streamStart) ||
          !Number.isSafeInteger(streamEnd) ||
          streamStart < 0 ||
          streamStart >= size ||
          streamStart > streamEnd
        ) {
          res.status(416).setHeader("Content-Range", `bytes */${size}`).end();
          return;
        }
        statusCode = 206;
      }
      res.status(statusCode);
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Length", String(streamEnd - streamStart + 1));
      if (statusCode === 206) {
        res.setHeader("Content-Range", `bytes ${streamStart}-${streamEnd}/${size}`);
      }
      res.setHeader("Content-Disposition", `attachment; filename="nova-episode.mp4"`);
      await pipeline(createReadStream(mp4FilePath, { start: streamStart, end: streamEnd }), res);
    } catch (error: any) {
      if (!res.headersSent && !res.destroyed) {
        res.status(502).send(`video conversion failed: ${error?.message || "unknown error"}`);
      }
    }
    return;
  }
  /* Download and playback providers are intentionally separate. Keep this
     allowlist server-side as the final guard: clients and old cached picker
     rows must not be able to turn a playback-only source into a download. */
  const DOWNLOAD_SOURCE_SITES = new Set([
    "nova_tg",        // NOVA VIP
    "nova_tg_dub",    // NOVA VIP (EN)
    "nova_vip",       // NOVA VIP
    "tg",             // NOVA VIP
    "anime4up2_hard", // AD 1
    "animewitcher", // AW
    "sanime",       // SA
    "anslayer",     // AS
    "animeify",     // AF — direct MediaFire/FileMoon sources are downloadable
    "anifox",       // FX
    // External-subtitle HLS download servers (phone-first; this endpoint
    // is only their conversion fallback, so they must be allowlisted or
    // every phone-HLS failure dies here with 403).
    "kawaii",         // KW
    "megaplay",       // MP
    "megaplay_dub",
    "reflix",         // RE
    "reflix_dub",
    "reanime",
    "animerift_cr2",  // AX
    "animerift_bbz",  // NV
    "animerift_cr2_dub",
    "anime4up2",      // AD 2
    "donghua_ax",     // DX 1
    "donghua_ak",     // DX 2
    "donghua_ds",     // DX 3
    "stardima",       // cartoon catalog (phone-first, conversion fallback)
    // Dubbed Spacetoon & Carateen sources
    "sp",
    "spacetoon",
    "carateen",
    "ct",
    "sd2",
    "dubbed",
    "dubbed_sp_1080",
    "dubbed_sp_720",
    "dubbed_direct_720",
    "dubbed_ct_1080",
    "dubbed_ct_720",
    "dubbed_at_1080",
    "dubbed_at_720",
  ]);
  const isDubbedSite = site.startsWith("dubbed") || site.startsWith("sd2") || site === "sp" || site === "spacetoon" || site === "carateen" || site === "ct";
  if (!site || (!DOWNLOAD_SOURCE_SITES.has(site) && !isDubbedSite)) {
    res.status(403).send("downloads are available only from approved sources");
    return;
  }

  const requestedUrl = String(req.query.url || "");
  // Direct first-party NOVA VIP (Telegram) MP4 download — instant streaming with Range, no ffmpeg conversion
  try {
    const parsedTg = requestedUrl.startsWith("/")
      ? new URL(requestedUrl, "http://127.0.0.1")
      : new URL(requestedUrl);
    const mTg = parsedTg.pathname.match(/^\/api\/tg-media\/stream\/(\d+)$/);
    if (mTg) {
      const tgEpId = Number.parseInt(mTg[1], 10);
      const exp = String(parsedTg.searchParams.get("exp") || "");
      const sig = String(parsedTg.searchParams.get("sig") || "");
      if (!verifyTgStreamToken(tgEpId, exp, sig, getStreamSigningSecret())) {
        res.status(401).send("invalid or expired stream signature");
        return;
      }
      const ep = await getTelegramEpisodeById(tgEpId);
      if (!ep) { res.status(404).send("episode not found"); return; }
      const totalSize = await getEpisodeFileSizeFallback(ep);
      if (!totalSize || totalSize <= 0) { res.status(502).send("unable to determine file size"); return; }
      const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : undefined;
      const range = parseHttpByteRange(rangeHeader, totalSize);
      if (!range) { res.setHeader("Content-Range", `bytes */${totalSize}`); res.status(416).end(); return; }
      const mime = ep.mime_type && ep.mime_type.startsWith("video/") ? ep.mime_type : "video/mp4";
      res.setHeader("Content-Type", mime);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Length", String(range.chunkLength));
      res.setHeader("Content-Disposition", `attachment; filename="nova-episode-${tgEpId}.mp4"`);
      if (range.isPartial) {
        res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${totalSize}`);
        res.status(206);
      } else {
        res.status(200);
      }
      await streamTelegramEpisodeRange(ep, range, req, res);
      return;
    }
  } catch (tgDlErr: any) {
    if (!res.headersSent) { res.status(502).send("telegram download failed"); }
    return;
  }
  let sourceUrl = localApiUrl(
    requestedUrl,
    ["/api/anime/hls-proxy", "/api/anime/video-proxy"],
    req,
  );
  const rawKawaiiUrl = site === "kawaii" && !sourceUrl
    ? trustedKawaiiMediaUrl(requestedUrl)
    : null;
  const isPegasusMediaUrl = !sourceUrl && (
    requestedUrl.includes("pegasus.5387692.xyz") ||
    requestedUrl.includes(".5387692.xyz") ||
    requestedUrl.includes("carateen.tv")
  );
  if (!sourceUrl && !rawKawaiiUrl && !isPegasusMediaUrl) {
    res.status(400).send("invalid proxied media url");
    return;
  }
  if (!sourceUrl && isPegasusMediaUrl) {
    const port = process.env.PORT || "5000";
    sourceUrl = `http://127.0.0.1:${port}/api/anime/hls-proxy?url=${encodeURIComponent(requestedUrl)}&ref=${encodeURIComponent("https://carateen.tv/")}`;
  }

  /* A raw signed KW URL is valid input for this endpoint. HLS must go through
     the local proxy so ffmpeg receives the provider Referer on the manifest
     and every segment; MP4 can be streamed directly when no sidecar is being
     requested. */
  if (!sourceUrl && rawKawaiiUrl) {
    const ref = kawaiiReferrer(rawKawaiiUrl);
    const path = kawaiiMediaIsHls(rawKawaiiUrl)
      ? "/api/anime/hls-proxy"
      : "/api/anime/video-proxy";
    const port = process.env.PORT || "5000";
    sourceUrl = `http://127.0.0.1:${port}${path}?url=${encodeURIComponent(rawKawaiiUrl)}&ref=${encodeURIComponent(ref)}`;
  }

  try {
    if (sourceUrl && !kawaiiMediaIsHls(sourceUrl)) {
      try {
        const sourcePath = new URL(sourceUrl).pathname;
        if (sourcePath === "/api/anime/video-proxy" && await streamLocalVideoProxy(sourceUrl, req, res)) {
          return;
        }
      } catch {}
    }

    if (site === "kawaii" && rawKawaiiUrl && !kawaiiMediaIsHls(rawKawaiiUrl)) {
      res.setHeader("Content-Disposition", `attachment; filename="nova-episode.mp4"`);
      await serveMediaVPS(rawKawaiiUrl, kawaiiReferrer(rawKawaiiUrl), req, res, { isDownload: true });
      return;
    }

    if (!sourceUrl) {
      res.status(400).send("invalid media url");
      return;
    }

    const outputPath = await prepareCachedHlsMp4(sourceUrl, site);
    const size = statSync(outputPath).size;
    if (size <= 0) throw new Error("empty converted video");
    const range = String(req.headers.range || "").trim();
    let streamStart = 0;
    let streamEnd = size - 1;
    let statusCode = 200;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
      if (!match || (!match[1] && !match[2])) {
        res.status(416).setHeader("Content-Range", `bytes */${size}`).end();
        return;
      }
      if (match[1]) {
        streamStart = Number(match[1]);
        streamEnd = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      } else {
        const suffixLength = Number(match[2]);
        streamStart = Math.max(0, size - suffixLength);
        streamEnd = size - 1;
      }
      if (!Number.isSafeInteger(streamStart) || !Number.isSafeInteger(streamEnd)
          || streamStart < 0 || streamStart >= size || streamStart > streamEnd) {
        res.status(416).setHeader("Content-Range", `bytes */${size}`).end();
        return;
      }
      statusCode = 206;
    }
    res.status(statusCode);
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Length", String(streamEnd - streamStart + 1));
    if (statusCode === 206) {
      res.setHeader("Content-Range", `bytes ${streamStart}-${streamEnd}/${size}`);
    }
    res.setHeader("Content-Disposition", `attachment; filename="nova-episode.mp4"`);
    await pipeline(createReadStream(outputPath, { start: streamStart, end: streamEnd }), res);
  } catch (error: any) {
    if (!res.headersSent && !res.destroyed) {
      res.status(502).send(`video conversion failed: ${error?.message || "unknown error"}`);
    }
  }
});

const HLS_DL_CACHE_DIR = "/tmp/nova-hls-dl-cache";
const HLS_DL_CACHE_TTL_MS = 10 * 60_000;
const HLS_DL_MAX_CACHE_FILES = 4;
const MAX_CONCURRENT_HLS_DL = 2;
const HLS_DL_INFLIGHT = new Map<string, Promise<string>>();
let activeHlsConversions = 0;
const hlsConversionWaiters: Array<() => void> = [];

async function withHlsConversionSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeHlsConversions >= MAX_CONCURRENT_HLS_DL) {
    await new Promise<void>((resolve) => hlsConversionWaiters.push(resolve));
  }
  activeHlsConversions += 1;
  try {
    return await fn();
  } finally {
    activeHlsConversions -= 1;
    const next = hlsConversionWaiters.shift();
    if (next) next();
  }
}

function pruneHlsDownloadCache(): void {
  try {
    if (!existsSync(HLS_DL_CACHE_DIR)) return;
    const now = Date.now();
    const entries = readdirSync(HLS_DL_CACHE_DIR)
      .filter((name) => name.endsWith(".mp4"))
      .map((name) => {
        const full = `${HLS_DL_CACHE_DIR}/${name}`;
        try {
          const st = statSync(full);
          return { full, mtimeMs: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((x): x is { full: string; mtimeMs: number } => Boolean(x))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < entries.length; i++) {
      if (i >= HLS_DL_MAX_CACHE_FILES || now - entries[i].mtimeMs > HLS_DL_CACHE_TTL_MS) {
        try { rmSync(entries[i].full, { force: true }); } catch {}
      }
    }
  } catch {}
}

function rewriteToLocalLoopbackApi(rawUrl: string, port: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname.startsWith("/api/anime/") || parsed.pathname.startsWith("/api/animation/")) {
      return `http://127.0.0.1:${port}${parsed.pathname}${parsed.search}`;
    }
  } catch {}
  return rawUrl;
}

async function runFfmpegToFile(args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("/usr/bin/ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${stderr}`));
    });
  });
}

async function remuxInputToFaststartMp4(inputTarget: string, outputPath: string): Promise<void> {
  const inputArgs = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-rw_timeout", "120000000",
    "-protocol_whitelist", "file,http,https,tcp,tls,crypto",
    "-allowed_extensions", "ALL",
    "-i", inputTarget,
    "-map", "0:v:0",
    "-map", "0:a:0?",
  ];
  try {
    await runFfmpegToFile([
      ...inputArgs,
      "-c", "copy",
      "-bsf:a", "aac_adtstoasc",
      "-movflags", "+faststart",
      outputPath,
    ]);
  } catch {
    try {
      rmSync(outputPath, { force: true });
      await runFfmpegToFile([
        ...inputArgs,
        "-c", "copy",
        "-movflags", "+faststart",
        outputPath,
      ]);
    } catch (copyErr) {
      const message = copyErr instanceof Error ? copyErr.message : String(copyErr);
      if (!/could not write header|could not find tag for codec|codec .* not currently supported in container|unsupported codec|malformed aac|aac_adtstoasc|operation not permitted/i.test(message)) {
        throw copyErr;
      }
      rmSync(outputPath, { force: true });
      await runFfmpegToFile([
        ...inputArgs,
        "-threads", "1",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "23",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        outputPath,
      ]);
    }
  }
}

async function fetchBufferWithRetry(url: string, retries = 2, timeoutMs = 20_000): Promise<Buffer> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const r = await fetch(url, {
        headers: { "x-internal": "1", "User-Agent": "AnimeNova-Downloader/1.0" },
        signal: controller.signal,
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const ab = await r.arrayBuffer();
      if (ab.byteLength === 0) throw new Error("empty segment");
      return Buffer.from(ab);
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await new Promise((res) => setTimeout(res, 250 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || "segment fetch failed"));
}

function unwrapHlsProxyInput(rawSourceUrl: string): { manifestUrl: string; referer: string; isDirectExternal: boolean } {
  try {
    const parsed = new URL(rawSourceUrl);
    if (parsed.pathname === "/api/anime/hls-proxy" || parsed.pathname === "/api/animation/hls-proxy") {
      let u = (parsed.searchParams.get("url") || "").trim();
      let ref = (parsed.searchParams.get("ref") || "").trim();
      if (isEncrypted(u)) u = decryptParam(u);
      if (ref && isEncrypted(ref)) ref = decryptParam(ref);
      if (isSafeExternalUrl(u)) {
        return { manifestUrl: u, referer: ref, isDirectExternal: true };
      }
    }
  } catch {}
  return { manifestUrl: rawSourceUrl, referer: "", isDirectExternal: false };
}

function buildUpstreamHlsHeaders(url: string, referer: string): Record<string, string> {
  const hdrs: Record<string, string> = { ...BASE_HDRS, Accept: "*/*", "Accept-Encoding": "identity" };
  if (referer) {
    hdrs.Referer = referer;
    if (!isClientRoutedFlixMedia(url, referer)) {
      try { hdrs.Origin = new URL(referer).origin; } catch {}
    }
  }
  return hdrs;
}

async function fetchDirectHlsBytes(
  url: string,
  referer: string,
  timeoutMs: number,
  rangeHeader?: string,
): Promise<{ status: number; headers: Headers; buf: Buffer }> {
  const hdrs = buildUpstreamHlsHeaders(url, referer);
  if (rangeHeader) hdrs.Range = rangeHeader;
  const ac = new AbortController();
  const tid = setTimeout(() => ac.abort(new Error("hls_dl_timeout")), timeoutMs);
  try {
    const forceCf = isClientRoutedFlixMedia(url, referer);
    let r = forceCf
      ? await cfProxyStreamFetch(url, referer, rangeHeader, ac.signal)
      : await fetch(url, { headers: hdrs, signal: ac.signal, redirect: "follow" });
    if ((!r || (!r.ok && r.status !== 206)) && !forceCf) {
      try { await r?.body?.cancel(); } catch {}
      const cfR = await cfProxyStreamFetch(url, referer, rangeHeader, ac.signal);
      if (cfR && (cfR.ok || cfR.status === 206)) r = cfR;
    }
    if (!r) throw new Error("empty upstream response");
    if (!r.ok && r.status !== 206) {
      try { await r.body?.cancel(); } catch {}
      throw new Error(`HTTP ${r.status}`);
    }
    const buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, headers: r.headers, buf };
  } finally {
    clearTimeout(tid);
  }
}

async function unwrapHlsSegmentBuffer(raw: Buffer, referer: string): Promise<Buffer> {
  const hasPng = raw.length >= 8 && raw.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const hasWebp = raw.length >= 12 && raw.toString("ascii", 0, 4) === "RIFF" && raw.toString("ascii", 8, 12) === "WEBP";
  if (!hasPng && !hasWebp) return raw;
  const isReanime = /reanime|anivexa/i.test(referer) || hasWebp;
  if (isReanime) {
    try {
      const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
      const decoded = await decodeReanimeImageSegment(ab);
      if (decoded && decoded.length > 0) return decoded;
    } catch {}
  }
  return stripPngWrapper(raw) || stripImageMediaWrapper(raw) || raw;
}

async function fetchHlsSegmentWithMultiRange(
  segUrl: string,
  referer: string,
  chunkSize = 256 * 1024,
  chunkWorkers = 4,
): Promise<{ buf: Buffer; supportsMultiRange: boolean }> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 300 * attempt));
    try {
      const first = await fetchDirectHlsBytes(segUrl, referer, 30_000, `bytes=0-${chunkSize - 1}`);
      const cr = first.headers.get("content-range") || "";
      const crMatch = /^bytes\s+0-(\d+)\/(\d+)$/i.exec(cr.trim());
      const total = crMatch ? Number(crMatch[2]) : 0;
      if (first.status !== 206 || !crMatch || total <= chunkSize) {
        if (first.status === 206 && total > first.buf.length) {
          const full = await fetchDirectHlsBytes(segUrl, referer, 45_000);
          return { buf: await unwrapHlsSegmentBuffer(full.buf, referer), supportsMultiRange: false };
        }
        return { buf: await unwrapHlsSegmentBuffer(first.buf, referer), supportsMultiRange: false };
      }
      const ranges: Array<[number, number]> = [];
      for (let s = first.buf.length; s < total; s += chunkSize) {
        ranges.push([s, Math.min(total - 1, s + chunkSize - 1)]);
      }
      const parts = new Array<Buffer>(ranges.length);
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(chunkWorkers, ranges.length) }, async () => {
          while (true) {
            const idx = next++;
            if (idx >= ranges.length) break;
            const [s, e] = ranges[idx];
            let chunkErr: unknown = null;
            for (let ca = 0; ca < 3; ca++) {
              try {
                if (ca > 0) await new Promise((r) => setTimeout(r, 250 * ca));
                const part = await fetchDirectHlsBytes(segUrl, referer, 30_000, `bytes=${s}-${e}`);
                parts[idx] = part.buf;
                chunkErr = null;
                break;
              } catch (ce) {
                chunkErr = ce;
              }
            }
            if (chunkErr) throw chunkErr;
          }
        }),
      );
      const assembled = Buffer.concat([first.buf, ...parts]);
      return { buf: await unwrapHlsSegmentBuffer(assembled, referer), supportsMultiRange: total >= 300 * 1024 };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || "segment failed"));
}

async function prepareCachedHlsMp4(sourceUrl: string, site: string): Promise<string> {
  mkdirSync(HLS_DL_CACHE_DIR, { recursive: true, mode: 0o700 });
  pruneHlsDownloadCache();
  const cacheKey = createHash("sha1").update(`${site}|${sourceUrl}`).digest("hex");
  const cachedPath = `${HLS_DL_CACHE_DIR}/${cacheKey}.mp4`;
  try {
    if (existsSync(cachedPath)) {
      const st = statSync(cachedPath);
      if (st.size > 0 && Date.now() - st.mtimeMs < HLS_DL_CACHE_TTL_MS) {
        return cachedPath;
      }
    }
  } catch {}
  const existing = HLS_DL_INFLIGHT.get(cacheKey);
  if (existing) return existing;

  const job = withHlsConversionSlot(async () => {
    try {
      if (existsSync(cachedPath)) {
        const st = statSync(cachedPath);
        if (st.size > 0 && Date.now() - st.mtimeMs < HLS_DL_CACHE_TTL_MS) {
          return cachedPath;
        }
      }
    } catch {}
    const port = process.env.PORT || "5000";
    const tempRoot = `/tmp/nova-download-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const tempMp4 = `${tempRoot}/episode.mp4`;
    mkdirSync(tempRoot, { recursive: true, mode: 0o700 });
    try {
      const localSourceUrl = rewriteToLocalLoopbackApi(sourceUrl, port);
      const unwrapped = unwrapHlsProxyInput(localSourceUrl);
      let usedParallel = false;
      try {
        let playlistUrl = unwrapped.manifestUrl;
        const ref = unwrapped.referer;
        const fetchManifestText = async (u: string): Promise<string> => {
          if (unwrapped.isDirectExternal) {
            return (await fetchDirectHlsBytes(u, ref, 15_000)).buf.toString("utf-8");
          }
          return (await fetchBufferWithRetry(rewriteToLocalLoopbackApi(u, port), 1, 15_000)).toString("utf-8");
        };

        let playlistText = await fetchManifestText(playlistUrl);
        const hasSeparateAudio = playlistText.split(/\r?\n/).some((l) => {
          const t = l.trim();
          return t.startsWith("#EXT-X-MEDIA:") && /TYPE=AUDIO/i.test(t) && /URI="/i.test(t);
        });
        if (hasSeparateAudio) {
          throw new Error("separate_audio_rendition");
        }
        if (playlistText.includes("#EXT-X-STREAM-INF")) {
          const lines = playlistText.split(/\r?\n/);
          let bestBw = -1;
          let bestUri = "";
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (line.startsWith("#EXT-X-STREAM-INF")) {
              const bwMatch = /BANDWIDTH=(\d+)/i.exec(line);
              const bw = bwMatch ? parseInt(bwMatch[1], 10) : 0;
              for (let j = i + 1; j < lines.length; j++) {
                const next = lines[j].trim();
                if (!next || next.startsWith("#")) continue;
                if (bw >= bestBw) {
                  bestBw = bw;
                  bestUri = next;
                }
                break;
              }
            }
          }
          if (bestUri) {
            playlistUrl = new URL(bestUri, playlistUrl).toString();
            playlistText = await fetchManifestText(playlistUrl);
          }
        }
        const isSupportedVod =
          playlistText.includes("#EXTINF:") &&
          !playlistText.includes("#EXT-X-KEY");
        if (isSupportedVod) {
          const lines = playlistText.split(/\r?\n/);
          const segTasks: Array<{ idx: number; url: string; file: string }> = [];
          const outLines: string[] = [];
          let segCounter = 0;
          let mapCounter = 0;
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            if (line.startsWith("#EXT-X-MAP:")) {
              const uriM = /URI="([^"]+)"/i.exec(line);
              if (uriM?.[1]) {
                const mapUrl = new URL(uriM[1], playlistUrl).toString();
                const mapFile = `init_${mapCounter++}.mp4`;
                segTasks.push({ idx: -1, url: mapUrl, file: `${tempRoot}/${mapFile}` });
                outLines.push(line.replace(uriM[1], mapFile));
                continue;
              }
            }
            if (line.startsWith("#")) {
              outLines.push(line);
              continue;
            }
            const resolved = new URL(line, playlistUrl).toString();
            const fileName = `s_${String(segCounter).padStart(5, "0")}.ts`;
            segTasks.push({ idx: segCounter, url: resolved, file: `${tempRoot}/${fileName}` });
            outLines.push(fileName);
            segCounter += 1;
          }
          if (segTasks.length >= 2 && segTasks.length <= 2500) {
            let useMultiRangePerSeg = false;
            let startTaskIdx = 0;
            if (unwrapped.isDirectExternal && !isClientRoutedFlixMedia(segTasks[0].url, ref)) {
              try {
                const probe = await fetchHlsSegmentWithMultiRange(segTasks[0].url, ref, 256 * 1024, 4);
                if (probe.buf.length > 0) {
                  writeFileSync(segTasks[0].file, probe.buf);
                  useMultiRangePerSeg = probe.supportsMultiRange;
                  startTaskIdx = 1;
                }
              } catch {}
            }
            const CONCURRENCY = useMultiRangePerSeg ? 2 : 16;
            let cursor = startTaskIdx;
            let failed = 0;
            const workers = Array.from({ length: Math.min(CONCURRENCY, Math.max(1, segTasks.length - startTaskIdx)) }, async () => {
              while (true) {
                const myIdx = cursor++;
                if (myIdx >= segTasks.length) break;
                const t = segTasks[myIdx];
                try {
                  if (unwrapped.isDirectExternal) {
                    if (useMultiRangePerSeg && t.idx >= 0) {
                      const segRes = await fetchHlsSegmentWithMultiRange(t.url, ref, 256 * 1024, 4);
                      writeFileSync(t.file, segRes.buf);
                    } else {
                      let segErr: unknown = null;
                      for (let a = 0; a < 3; a++) {
                        try {
                          if (a > 0) await new Promise((r) => setTimeout(r, 300 * a));
                          const raw = (await fetchDirectHlsBytes(t.url, ref, 35_000)).buf;
                          const clean = t.idx >= 0 ? await unwrapHlsSegmentBuffer(raw, ref) : raw;
                          writeFileSync(t.file, clean);
                          segErr = null;
                          break;
                        } catch (e) { segErr = e; }
                      }
                      if (segErr) throw segErr;
                    }
                  } else {
                    const buf = await fetchBufferWithRetry(rewriteToLocalLoopbackApi(t.url, port), 2, 35_000);
                    writeFileSync(t.file, buf);
                  }
                } catch {
                  failed += 1;
                  if (failed > 3) throw new Error("too many failed HLS segments");
                }
              }
            });
            await Promise.all(workers);
            if (failed === 0) {
              const localPlaylistPath = `${tempRoot}/local.m3u8`;
              writeFileSync(localPlaylistPath, outLines.join("\n") + "\n", "utf-8");
              await remuxInputToFaststartMp4(localPlaylistPath, tempMp4);
              usedParallel = true;
            }
          }
        }
      } catch (parErr) {
        logger.warn({ site, err: parErr instanceof Error ? parErr.message : String(parErr) }, "[download-mp4] parallel HLS download failed, falling back to ffmpeg");
      }
      if (!usedParallel) {
        rmSync(tempMp4, { force: true });
        await remuxInputToFaststartMp4(localSourceUrl, tempMp4);
      }
      const sz = statSync(tempMp4).size;
      if (sz <= 0) throw new Error("empty converted video");
      renameSync(tempMp4, cachedPath);
      pruneHlsDownloadCache();
      return cachedPath;
    } finally {
      try { rmSync(tempRoot, { recursive: true, force: true }); } catch {}
    }
  });
  HLS_DL_INFLIGHT.set(cacheKey, job);
  try {
    return await job;
  } finally {
    HLS_DL_INFLIGHT.delete(cacheKey);
  }
}

// ── seg-proxy: VPS يجلب الـ segment مع Referer الصحيح ───────────────────────
// بعض CDNs (anineko, cdn.1shows.app وغيرها) تحزم الـ TS segments داخل PNG
// نكشف PNG-wrapping تلقائياً من أول 4 بايت ونجد أول MPEG-TS sync byte (0x47)
// لا نعتمد على قائمة CDNs ثابتة — أي CDN يُرجع image/* أو application/octet-stream
// وأول 4 بايته هي PNG magic سيُعالَج تلقائياً.

/** يكشف PNG-wrapped MPEG-TS ويُرجع المخزن المؤقت بعد إزالة غلاف PNG */
function stripPngWrapper(raw: ArrayBuffer | Buffer): Buffer | null {
  const buf = Buffer.from(raw);
  // PNG magic: 89 50 4E 47 0D 0A 1A 0A
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504E47) return null;
  return findTsPayload(buf);
}

/** Some Reanime fragments are disguised as WebP (RIFF/WEBP) rather than PNG.
 * The actual MPEG-TS starts later in the image body; locate it by the
 * 188-byte packet cadence and return a clean media buffer. */
function findTsPayload(buf: Buffer): Buffer | null {
  const max = Math.min(buf.length - 376, 1024 * 1024);
  for (let i = 0; i <= max; i++) {
    if (buf[i] === 0x47 && buf[i + 188] === 0x47 && buf[i + 376] === 0x47) {
      if (i + 752 < buf.length && (buf[i + 564] !== 0x47 || buf[i + 752] !== 0x47)) {
        continue;
      }
      return buf.slice(i);
    }
  }
  return null;
}

function stripImageMediaWrapper(raw: ArrayBuffer | Buffer): Buffer | null {
  const buf = Buffer.from(raw);
  if (buf.length < 377) return null;
  const hasPng = buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47;
  const hasWebp =
    buf.length >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP";
  if (!hasPng && !hasWebp) return null;
  return findTsPayload(buf);
}

router.get("/anime/seg-proxy", async (req, res) => {
  const rawUrl = (req.query.url as string || "").trim();
  if (!rawUrl) { res.status(400).send("url required"); return; }
  let url: string;
  try { url = decodeURIComponent(rawUrl); } catch { url = rawUrl; }
  if (isEncrypted(url)) url = decryptParam(url);
  if (!(await isSafeExternalUrlResolved(url))) { res.status(400).send("invalid external url"); return; }

  let ref = (req.query.ref as string || "").trim();
  try { if (ref) ref = decodeURIComponent(ref); } catch {}
  if (ref && isEncrypted(ref)) ref = decryptParam(ref);
  const trace = readPlaybackTrace(req.query.trace);
  const startedAt = Date.now();
  tracePlayback(trace, "hls-segment", "request", safeHost(url));
  traceProxyResponse(res, trace, "hls-segment", safeHost(url), startedAt, true);

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "Accept-Ranges, Content-Length, Content-Range, Content-Type");

  const noRef = String(req.query.noref || "").trim() === "1";
  const hdrs: Record<string, string> = { ...BASE_HDRS, Accept: "*/*" };
  if (noRef) {
    delete hdrs["Accept-Language"];
  } else if (ref) {
    hdrs.Referer = ref;
    try { hdrs.Origin = new URL(ref).origin; } catch {}
  }
  if (req.headers.range) hdrs.Range = req.headers.range;
  if (req.headers["if-range"]) hdrs["If-Range"] = String(req.headers["if-range"]);

  /** مساعد داخلي: يخدم segment من response جاهز (مع دعم PNG wrapper + تصحيح Content-Type) */
  async function serveSegResponse(r: Response): Promise<boolean> {
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    const isFlix = isClientRoutedFlixMedia(url, ref);
    const reanimeFlixReferer = isFlix || /^https?:\/\/(?:www\.)?flixcloud\.cc(?:\/|$)/i.test(ref);
    const isGenericBinary = ct === "application/octet-stream" || ct === "binary/octet-stream";
    const shouldInspect =
      reanimeFlixReferer ||
      ct.startsWith("image/") ||
      isGenericBinary ||
      ct.startsWith("text/") ||
      /^(?:application\/(?:javascript|json))/.test(ct);

    if (!shouldInspect) {
      res.setHeader("Content-Type", r.headers.get("content-type") || "video/MP2T");
      for (const [sourceName, outputName] of [
        ["content-length", "Content-Length"],
        ["content-range", "Content-Range"],
        ["accept-ranges", "Accept-Ranges"],
        ["etag", "ETag"],
      ] as const) {
        const value = r.headers.get(sourceName);
        if (value) res.setHeader(outputName, value);
      }
      res.setHeader("Cache-Control", "public, max-age=60");
      res.status(r.status);
      await pipeWebMediaBody(r.body, res);
      return true;
    }

    const inspected = await inspectReadableBody(r.body, 4096);
    const prefix = inspected.prefix;
    const hasPngSignature =
      prefix.length >= 8 && prefix.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const hasWebpSignature =
      prefix.length >= 12 &&
      prefix.toString("ascii", 0, 4) === "RIFF" &&
      prefix.toString("ascii", 8, 12) === "WEBP";
    const hasImageWrapper = hasPngSignature || hasWebpSignature;
    const maxWrappedSegmentBytes = 30 * 1024 * 1024;

    if (reanimeFlixReferer && hasImageWrapper) {
      let raw: Buffer;
      try {
        raw = await collectInspectedBody(inspected, maxWrappedSegmentBytes);
      } catch {
        return false;
      }
      const rawArrayBuffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
      const decoded = await decodeReanimeImageSegment(rawArrayBuffer);
      if (decoded) {
        res.setHeader("Content-Type", "video/MP2T");
        res.setHeader("Content-Length", String(decoded.length));
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Cache-Control", "public, max-age=60");
        res.status(200).end(decoded);
        return true;
      }
      if (raw.length > 4096) {
        res.setHeader("Content-Type", "video/MP2T");
        res.setHeader("Content-Length", String(raw.length));
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Cache-Control", "public, max-age=60");
        res.status(200).end(raw);
        return true;
      }
      if (ct.startsWith("image/")) return false;
      res.setHeader("Content-Type", r.headers.get("content-type") || "video/MP2T");
      res.setHeader("Content-Length", String(raw.length));
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "public, max-age=60");
      res.status(200).end(raw);
      return true;
    }

    if (hasImageWrapper) {
      let raw: Buffer;
      try {
        raw = await collectInspectedBody(inspected, maxWrappedSegmentBytes);
      } catch {
        return false;
      }
      const stripped = stripPngWrapper(raw) || stripImageMediaWrapper(raw);
      if (stripped) {
        res.setHeader("Content-Type", "video/MP2T");
        res.setHeader("Content-Length", String(stripped.length));
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Cache-Control", "public, max-age=60");
        res.status(200).end(stripped);
        return true;
      }
      if ((reanimeFlixReferer || isFlix) && raw.length > 4096) {
        res.setHeader("Content-Type", "video/MP2T");
        res.setHeader("Content-Length", String(raw.length));
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Cache-Control", "public, max-age=60");
        res.status(200).end(raw);
        return true;
      }
      return false;
    }

    if (ct.startsWith("image/")) {
      const hasJpegSignature =
        prefix.length >= 3 && prefix[0] === 0xff && prefix[1] === 0xd8 && prefix[2] === 0xff;
      const hasGifSignature =
        prefix.length >= 6 &&
        (prefix.toString("ascii", 0, 6) === "GIF87a" || prefix.toString("ascii", 0, 6) === "GIF89a");
      if (
        hasJpegSignature ||
        hasGifSignature ||
        isHtmlOrJsonBody(prefix) ||
        (prefix.length < 4096 && !reanimeFlixReferer && !isFlix)
      ) {
        await cancelInspectedBody(inspected);
        return false;
      }
    }

    const magic = mediaMagic(prefix);
    const mislabeledText =
      ct.startsWith("text/") ||
      /^(?:application\/(?:javascript|json))/.test(ct);
    const mp4UrlHint = /\.(?:mp4|m4s)(?:[?#]|$)/i.test(url);
    const validMedia = magic === "ts" || magic === "mp4" || (isGenericBinary && mp4UrlHint);

    // HTML/JSON challenge pages often arrive with HTTP 200. Reject them before
    // forwarding so the player doesn't retry a non-media response forever.
    if ((mislabeledText || isGenericBinary) && !validMedia && isHtmlOrJsonBody(prefix)) {
      await cancelInspectedBody(inspected);
      return false;
    }

    // Sniff only a small prefix, then stream the same upstream response with
    // backpressure. Preserve Range semantics, including Content-Range on 206.
    const correctedCt = magic === "ts"
      ? "video/MP2T"
      : magic === "mp4" || (mp4UrlHint && (isGenericBinary || mislabeledText))
        ? "video/mp4"
        : ct.startsWith("image/")
          ? "video/MP2T"
          : r.headers.get("content-type") || "video/MP2T";
    res.setHeader("Content-Type", correctedCt);
    for (const [sourceName, outputName] of [
      ["content-length", "Content-Length"],
      ["content-range", "Content-Range"],
      ["accept-ranges", "Accept-Ranges"],
      ["etag", "ETag"],
    ] as const) {
      const value = r.headers.get(sourceName);
      if (value) res.setHeader(outputName, value);
    }
    res.setHeader("Cache-Control", "public, max-age=60");
    res.status(r.status);
    await pipeline(Readable.from(streamInspectedBody(inspected)), res);
    return true;
  }

  // Fail closed: never redirect an HLS segment to the device, which would
  // bypass the VPS proxy and change the network path during playback.
  async function segFallback(reason: string): Promise<void> {
    if (res.headersSent) return;
    mediaMetrics.upstreamErrors++;
    tracePlayback(trace, "hls-segment", "proxy_failed", safeHost(url), Date.now() - startedAt, `reason=${reason}`);
    res.setHeader("Cache-Control", "no-store");
    res.status(502).send("upstream segment unavailable");
  }

  // Parallel prefetch path for per-connection-throttled dubbed CDNs.
  // Range requests bypass it so seek/init semantics stay untouched.
  if (!req.headers.range && predictableSegmentUrls(url, 1).length > 0) {
    prefetchNextSegments(url, ref, hdrs);
    const cachedSeg = await fetchSegmentIntoCache(url, ref, hdrs);
    if (cachedSeg) {
      res.setHeader("Content-Type", cachedSeg.ct || "video/mp4");
      res.setHeader("Content-Length", String(cachedSeg.buf.length));
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "public, max-age=60");
      res.setHeader("X-Nova-Seg-Prefetch", "1");
      res.status(200).end(cachedSeg.buf);
      return;
    }
  }

  const upstreamAbort = new AbortController();
  const connectTimeout = setTimeout(() => upstreamAbort.abort(), 12_000);
  const abortUpstream = () => upstreamAbort.abort();
  res.once("close", abortUpstream);
  try {
    // This timeout only covers connection/headers. Do not abort the body
    // after 20s: signed CDNs can deliver a healthy segment slowly.
    // Reanime/FlixCloud fragments need the same curl_cffi fingerprint and
    // cookies as the manifest. A plain VPS fetch returns a misleading 200
    // image placeholder, so use the dedicated binary proxy first.
    const isFlix = isClientRoutedFlixMedia(url, ref);
    const flixResponse = isFlix
      ? await cfProxyStreamFetch(
          url,
          ref || "https://flixcloud.cc/",
          req.headers.range ? String(req.headers.range) : undefined,
          upstreamAbort.signal,
        )
      : null;
    if (flixResponse?.ok) {
      clearTimeout(connectTimeout);
      tracePlayback(trace, "hls-segment", "upstream_headers", safeHost(url), Date.now() - startedAt, `status=${flixResponse.status}`);
      const servedViaCf = await serveSegResponse(flixResponse);
      if (servedViaCf) return;
    }

    let r = isFlix
      ? await fetchExternalSafely(url, { headers: hdrs, signal: upstreamAbort.signal })
      : await fetchMediaUpstream(
          url,
          ref,
          hdrs,
          req.headers.range ? String(req.headers.range) : undefined,
          upstreamAbort.signal,
        );
    if (!isFlix && r.status === 403 && /(?:kaa\.lt|kawaiianime)/i.test(ref) && !upstreamAbort.signal.aborted) {
      try { await r.body?.cancel(); } catch {}
      const krussRef = "https://krussdomi.com/";
      const krussHdrs = { ...hdrs, Referer: krussRef, Origin: "https://krussdomi.com" };
      r = await fetchMediaUpstream(
        url,
        krussRef,
        krussHdrs,
        req.headers.range ? String(req.headers.range) : undefined,
        upstreamAbort.signal,
      );
    }
    clearTimeout(connectTimeout);
    tracePlayback(trace, "hls-segment", "upstream_headers", safeHost(url), Date.now() - startedAt, `status=${r.status}`);

    if (!r.ok) {
      // VPS-side upstream/CDN failures are visible as 502; never fall back to
      // direct device playback.
      if (r.status === 403 || r.status === 429 || r.status >= 500) {
        await segFallback(`upstream_${r.status}`);
        return;
      }
      if (!res.headersSent) res.status(r.status).send("upstream error");
      return;
    }

    // Invalid upstream HTML becomes a proxy error, never a client redirect.
    const served = await serveSegResponse(r);
    if (!served) await segFallback("invalid_body");
  } catch {
    await segFallback("network");
  } finally {
    clearTimeout(connectTimeout);
    res.removeListener("close", abortUpstream);
  }
});

// ══════════════════════════════════════════════════════════════════
//  ANIMEWITCHER CATALOG — قائمة أنمي ويتشر المتاحة (مع AniList IDs)
// ══════════════════════════════════════════════════════════════════
const AW_CATALOG_CACHE: { ts: number; items: any[] } = { ts: 0, items: [] };
const AW_CATALOG_TTL  = 60 * 60_000; // 1 ساعة
let   awCatalogBuilding = false;

// يبني كتالوج AW من AllAnime GraphQL (dub mode) — HF Space Algolia متوقف 2026-07
async function buildAWCatalog(): Promise<void> {
  if (awCatalogBuilding) return;
  awCatalogBuilding = true;
  try {
    const seen = new Map<string, any>();
    const POPULAR_GQL = `query($type:VaildPopularTypeEnumType!,$size:Int!,$dateRange:Int,$page:Int,$allowAdult:Boolean,$allowUnknown:Boolean){queryPopular(type:$type,size:$size,dateRange:$dateRange,page:$page,allowAdult:$allowAdult,allowUnknown:$allowUnknown){recommendations{anyCard{_id name englishName thumbnail availableEpisodes}}}}`;
    // جلب 3 صفحات من popular dubs (كل صفحة 26 أنمي)
    for (let page = 1; page <= 3; page++) {
      try {
        const data = await aaPost(POPULAR_GQL, {
          type: "anime", size: 26, dateRange: 365, page, allowAdult: false, allowUnknown: false,
        }).catch(() => null);
        const recs: any[] = data?.queryPopular?.recommendations ?? [];
        for (const r of recs) {
          const c = r?.anyCard; if (!c?._id) continue;
          if (!seen.has(c._id)) {
            seen.set(c._id, { id: c._id, name: c.name, englishName: c.englishName || "", poster: c.thumbnail || "" });
          }
        }
      } catch { /* skip */ }
      await new Promise(res => setTimeout(res, 200));
    }
    if (seen.size > 0) {
      AW_CATALOG_CACHE.items = Array.from(seen.values());
      AW_CATALOG_CACHE.ts    = Date.now();
    }
  } finally { awCatalogBuilding = false; }
}

async function fetchAWCatalog(): Promise<any[]> {
  if (Date.now() - AW_CATALOG_CACHE.ts < AW_CATALOG_TTL && AW_CATALOG_CACHE.items.length) {
    return AW_CATALOG_CACHE.items;
  }
  // ابدأ البناء في الخلفية وأرجع ما هو متاح الآن
  buildAWCatalog().catch(() => {});
  return AW_CATALOG_CACHE.items;
}

/* ─── Multi-source subtitle search ──────────────────────────────────────────
 * Sources tried in priority order:
 *   1. jimaku.cc  — Japanese fan subtitles keyed by AniList ID (public API, no auth)
 *   2. animetosho — Subtitle search by AniList ID (public API)
 * Returns array of tracks with proxy-text URLs (CORS-safe).
 */
router.get("/anime/subtitles", async (req, res) => {
  const anilistId = parseInt(String(req.query.anilistId || "0"), 10);
  const ep        = parseInt(String(req.query.ep || "1"), 10);

  interface SubTrack { url: string; label: string; lang: string; source: string; }
  const tracks: SubTrack[] = [];

  // ── 1. jimaku.cc ────────────────────────────────────────────────────────
  if (anilistId) {
    try {
      const entriesRes = await fetch(
        `https://jimaku.cc/api/entries?anilist_id=${anilistId}`,
        { headers: { "User-Agent": "NovaApp/1.0", "Accept": "application/json" },
          signal: AbortSignal.timeout(6000) }
      );
      if (entriesRes.ok) {
        const entries: any[] = (await entriesRes.json().catch(() => []));
        for (const entry of entries.slice(0, 4)) {
          try {
            const filesRes = await fetch(
              `https://jimaku.cc/api/entries/${entry.id}/files?episode=${ep}`,
              { headers: { "User-Agent": "NovaApp/1.0", "Accept": "application/json" },
                signal: AbortSignal.timeout(4000) }
            );
            if (filesRes.ok) {
              const files: any[] = (await filesRes.json().catch(() => []));
              for (const file of files.slice(0, 6)) {
                const name = String(file.name || "");
                const url  = String(file.url || "");
                if (!url) continue;
                const ext  = name.split(".").pop()?.toLowerCase() || "";
                if (!["vtt","srt","ass","ssa"].includes(ext)) continue;
                tracks.push({
                  url    : `/api/anime/proxy-text?url=${encodeURIComponent(url)}`,
                  label  : `${ext.toUpperCase()} • ${entry.english_name || entry.japanese_name || "jimaku"} (Jimaku)`,
                  lang   : "ja",
                  source : "jimaku",
                });
              }
            }
          } catch {}
          if (tracks.length >= 4) break;
        }
      }
    } catch {}
  }

  // ── 2. Animetosho — subtitle search by AniList ID ───────────────────────
  if (anilistId && tracks.length === 0) {
    try {
      const atRes = await fetch(
        `https://animetosho.org/api?lang=2&anilist_id=${anilistId}&only_subtitles=1&page=1&per_page=5&format=json`,
        { headers: { "User-Agent": "NovaApp/1.0", "Accept": "application/json" },
          signal: AbortSignal.timeout(5000) }
      );
      if (atRes.ok) {
        const atData: any = (await atRes.json().catch(() => ({})));
        const items: any[] = Array.isArray(atData) ? atData : (atData?.entries || []);
        for (const item of items.slice(0, 3)) {
          for (const file of (item.files || []).slice(0, 3)) {
            const name = String(file.name || "");
            const url  = String(file.direct_url || file.url || "");
            if (!url) continue;
            const ext  = name.split(".").pop()?.toLowerCase() || "";
            if (!["vtt","srt","ass"].includes(ext)) continue;
            tracks.push({
              url    : `/api/anime/proxy-text?url=${encodeURIComponent(url)}`,
              label  : `${ext.toUpperCase()} • ${name.slice(0, 35)} (Animetosho)`,
              lang   : "en",
              source : "animetosho",
            });
            if (tracks.length >= 4) break;
          }
          if (tracks.length >= 4) break;
        }
      }
    } catch {}
  }

  res.json({ anilistId, ep, tracks });
});

// ════════════════════════════════════════════════════════════════════
//  whisper-transcribe  POST /api/anime/whisper-transcribe
//  Transcribes audio from a video URL via the local Whisper service
//  then translates non-Arabic cues to Arabic (reuses translateBatchFree).
// ════════════════════════════════════════════════════════════════════

const _whisperSubCache = new Map<string, { cues: any[]; lang: string; lang_ar: string; ts: number }>();
const WHISPER_CACHE_TTL = 7 * 24 * 60 * 60_000; // 7 days
const WHISPER_SVC_URL   = `http://localhost:${process.env.WHISPER_PORT || 9000}`;

router.post("/anime/whisper-transcribe", async (req, res) => {
  const { url, duration = 120 } = req.body as { url?: string; duration?: number };
  if (!url) { res.status(400).json({ error: "url required" }); return; }
  if (!(await isSafeExternalUrlResolved(url))) { res.status(400).json({ error: "unsafe url" }); return; }

  const cacheKey = `w:${url.slice(0, 200)}:${duration}`;
  const hit = _whisperSubCache.get(cacheKey);
  if (hit && Date.now() - hit.ts < WHISPER_CACHE_TTL) {
    res.json({ language: hit.lang, language_ar: hit.lang_ar, cues: hit.cues, cached: true });
    return;
  }

  try {
    const svcRes = await fetch(`${WHISPER_SVC_URL}/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, duration }),
      signal: AbortSignal.timeout(200_000),
    });
    if (!svcRes.ok) {
      const err = await svcRes.json().catch(() => ({}));
      res.status(svcRes.status).json({ error: (err as any).error || "Whisper service error" });
      return;
    }
    const data = await svcRes.json() as {
      language: string; language_ar?: string;
      language_probability?: number; cues: Array<{ start: number; end: number; text: string }>;
    };

    let { language, language_ar, cues = [] } = data;

    /* Translate non-Arabic cues to Arabic using the existing translateBatchFree helper */
    if (language && language !== "ar" && cues.length > 0) {
      const texts      = cues.map(c => c.text);
      const translated = await translateBatchFree(texts, language, "ar");
      cues = cues.map((c, i) => ({ ...c, text: translated[i] || c.text }));
    }

    _whisperSubCache.set(cacheKey, {
      cues, lang: language, lang_ar: language_ar || language, ts: Date.now()
    });
    res.json({ language, language_ar: language_ar || language, cues });
  } catch (e: any) {
    const isDown = e?.cause?.code === "ECONNREFUSED" || e?.message?.includes("fetch failed");
    res.status(isDown ? 503 : 502).json({
      error: isDown
        ? "خدمة الترجمة الصوتية غير متاحة — تأكد من تشغيل Whisper Service"
        : e.message || "Whisper error",
    });
  }
});

router.get("/anime/whisper-detect", async (req, res) => {
  const url = String(req.query.url || "");
  if (!url) { res.status(400).json({ error: "url required" }); return; }
  if (!(await isSafeExternalUrlResolved(url))) { res.status(400).json({ error: "unsafe url" }); return; }
  try {
    const r = await fetch(`${WHISPER_SVC_URL}/detect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(70_000),
    });
    res.json(await r.json());
  } catch (e: any) {
    res.status(502).json({ error: e.message });
  }
});

router.get("/anime/animewitcher-catalog", async (req, res) => {
  try {
    const typeFilter = String(req.query.type || "all");
    const q          = String(req.query.q || "").toLowerCase().trim();
    const page       = Math.max(1, parseInt(String(req.query.page || "1"), 10));
    const limit      = 60;

    let items = await fetchAWCatalog();

    if (typeFilter !== "all") {
      items = items.filter(x => x.type === typeFilter);
    }
    if (q) {
      items = items.filter(x => x.name.toLowerCase().includes(q));
    }

    const total  = items.length;
    const start  = (page - 1) * limit;
    const paged  = items.slice(start, start + limit);

    res.json({ total, page, limit, has_more: start + limit < total, items: paged });
  } catch (e: any) {
    res.status(500).json({ error: e?.message });
  }
});

// ════════════════════════════════════════════════════════════════════════════
// Metadata Cache + Multi-Source Proxy (AniList → Jikan fallback + PostgreSQL cache)
// ════════════════════════════════════════════════════════════════════════════

/** حسب نوع الاستعلام نحدد مدة الـ cache (الحد الأقصى للصلاحية) */
function metaTtl(body: any): number {
  const q    = JSON.stringify(body?.query ?? "");
  const rawQ: string = body?.query ?? "";
  if (q.includes("airingSchedules"))  return 1800;      // 30 دقيقة — الجداول الزمنية
  if (body?.variables?.id || body?.variables?.ids) return 7776000; // 90 يوم — تفاصيل ومواسم الأنمي
  if (body?.variables?.search)         return 86400;     // 24 ساعة — بحث
  if (rawQ.includes("nextAiringEpisode")) return 86400; // 24 ساعة مع تحديث خلفي سريع
  if (q.includes("TRENDING_DESC"))     return 86400;     // 24 ساعة — trending
  if (q.includes("POPULARITY_DESC"))   return 2592000;   // 30 يوم — الأكثر شعبية
  if (q.includes("SCORE_DESC"))        return 2592000;   // 30 يوم — الأعلى تقييماً
  if (rawQ.includes("format: MOVIE") || rawQ.includes("format:MOVIE")) return 2592000; // 30 يوم — أفلام
  if (rawQ.match(/season:\s*[A-Z]/) || body?.variables?.season) return 2592000; // 30 يوم — موسمي
  return 2592000; // 30 يوم افتراضي
}

/** عتبة إعادة التحديث الخلفي (15 دقيقة) — يُخدَّم الكاش فوراً بدون أي تأخير ويُحدَّث في الخلفية */
const META_REFRESH_AGE = 900;

function metaHash(body: any): string {
  const rawQ = String(body?.query || "");
  const version = rawQ.includes("nextAiringEpisode") ? "|live-schedule-v2" : "";
  return createHash("sha256").update(JSON.stringify(body) + version).digest("hex").slice(0, 40);
}

interface MetaCacheResult { data: any; stale: boolean; source?: string; }

const _anilistMemCache = new Map<string, { data: any; createdAtMs: number; source?: string }>();
const ANILIST_MEM_MAX = 800;

async function metaCacheGet(key: string): Promise<MetaCacheResult | null> {
  const mem = _anilistMemCache.get(key);
  if (mem) {
    const ageSec = (Date.now() - mem.createdAtMs) / 1000;
    if (mem.source === "media-miss" && ageSec > 600) {
      _anilistMemCache.delete(key);
    } else {
      return { data: mem.data, stale: ageSec > META_REFRESH_AGE, source: mem.source };
    }
  }
  try {
    const rows = await sbSelect<{ data: any; created_at: string; ttl_seconds: number; source?: string }>(
      "anime_meta_cache",
      { cache_key: "eq." + key },
      { limit: 1, select: "data,created_at,ttl_seconds,source" }
    );
    if (!rows.length) return null;
    const { data, created_at, source } = rows[0];
    const createdAtMs = new Date(created_at).getTime() || Date.now();
    const ageSeconds = (Date.now() - createdAtMs) / 1000;
    // Serve Stale-While-Revalidate up to 180 days so users NEVER wait on a cold AniList fetch
    if (ageSeconds > 180 * 86400) return null;
    if (_anilistMemCache.size >= ANILIST_MEM_MAX) {
      const firstKey = _anilistMemCache.keys().next().value;
      if (firstKey) _anilistMemCache.delete(firstKey);
    }
    _anilistMemCache.set(key, { data, createdAtMs, source });
    const stale = ageSeconds > META_REFRESH_AGE;
    return { data, stale, source };
  } catch { return null; }
}

async function metaCacheSet(key: string, data: any, ttl: number, source: string): Promise<void> {
  if (_anilistMemCache.size >= ANILIST_MEM_MAX) {
    const firstKey = _anilistMemCache.keys().next().value;
    if (firstKey) _anilistMemCache.delete(firstKey);
  }
  _anilistMemCache.set(key, { data, createdAtMs: Date.now(), source });
  try {
    await sbUpsert(
      "anime_meta_cache",
      { cache_key: key, data, ttl_seconds: Math.max(ttl, 86400), source, created_at: new Date().toISOString() },
      "cache_key"
    );
  } catch {}
}

// ── Poster Cache — كاش البوستر والقصة بـ anilist_id مباشرة ───────────────────

/** يجلب بوستر + قصة من كاش anime_poster_cache */
async function posterCacheGet(anilistId: number): Promise<{ coverUrl: string | null; synopsis: string | null } | null> {
  try {
    const rows = await sbSelect<{ data?: unknown }>(
      "anime_meta_cache",
      { cache_key: `eq.anilist-poster:${anilistId}` },
      { limit: 1, select: "data" },
    );
    const raw = rows[0]?.data;
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!value || typeof value !== "object") return null;
    return {
      coverUrl: typeof (value as any).coverUrl === "string" ? (value as any).coverUrl : null,
      synopsis: typeof (value as any).synopsis === "string" ? (value as any).synopsis : null,
    };
  } catch { return null; }
}

/** يحفظ/يحدّث بوستر + قصة في كاش الميتاداتا المتاح في Supabase الإنتاجي */
async function posterCacheSet(anilistId: number, coverUrl: string | null, synopsis: string | null): Promise<void> {
  if (!anilistId) return;
  try {
    await sbUpsert(
      "anime_meta_cache",
      {
        cache_key: `anilist-poster:${anilistId}`,
        data: JSON.stringify({ coverUrl: coverUrl || null, synopsis: synopsis || null }),
        ttl_seconds: 30 * 24 * 60 * 60,
        source: "anilist-poster",
        updated_at: new Date().toISOString(),
      },
      "cache_key",
    );
  } catch {}
}

/** يستخرج بيانات البوستر من رد AniList GraphQL ويخزّنها */
function extractAndCachePoster(anilistResponse: any): void {
  try {
    const media = anilistResponse?.data?.Media;
    if (!media?.id) return;
    const coverUrl =
      media.coverImage?.extraLarge ||
      media.coverImage?.large ||
      (media.id ? `https://img.anili.st/media/${media.id}` : null);
    const synopsis = media.description || null;
    posterCacheSet(media.id, coverUrl, synopsis).catch(() => {});
  } catch {}
}

/**
 * فلتر الأنمي الصيني (Donghua) — العناوين اليابانية الحقيقية دائماً تحتوي
 * على حروف hiragana أو katakana. إذا كان العنوان الياباني موجوداً لكن
 * يحتوي فقط على كانجي وحروف لاتينية (بدون كانا) فغالباً هو دونغوا صيني.
 */
function isLikelyJapaneseAnime(a: any): boolean {
  const jpTitle = a.title_japanese ?? "";
  if (!jpTitle) return true; // لا معلومات → نبقيه
  // الحروف اليابانية: hiragana (3040-309F) أو katakana (30A0-30FF) أو katakana ممتد (31F0-31FF)
  if (/[\u3040-\u30FF\u31F0-\u31FF]/.test(jpTitle)) return true;
  // يحتوي فقط على كانجي/لاتيني — غالباً دونغوا صيني → نُزيله
  return false;
}

/** تحويل بيانات Jikan إلى تنسيق AniList */
function jikanToAniList(a: any): any {
  const year = a.year || a.aired?.from?.slice?.(0, 4) || null;
  return {
    id: a.mal_id,
    idMal: a.mal_id,
    idSource: "mal",
    title: { romaji: a.title, english: a.title_english, native: a.title_japanese },
    coverImage: {
      large: a.images?.jpg?.large_image_url || a.images?.jpg?.image_url || null,
      extraLarge: a.images?.jpg?.large_image_url || null,
      color: null,
    },
    bannerImage: null,
    description: a.synopsis || null,
    episodes: a.episodes || null,
    startDate: { year: year ? Number(year) : null },
    status: a.airing ? "RELEASING" : a.status === "Finished Airing" ? "FINISHED" : "NOT_YET_RELEASED",
    averageScore: a.score ? Math.round(a.score * 10) : null,
    popularity: a.popularity || null,
    genres: (a.genres || []).map((g: any) => g.name),
    season: a.season ? String(a.season).toUpperCase() : null,
    seasonYear: a.year || null,
    format: a.type === "TV" ? "TV" : a.type === "Movie" ? "MOVIE" : a.type === "OVA" ? "OVA" : (a.type || "TV"),
    countryOfOrigin: "JP",
    isAdult: Boolean(a.rating?.startsWith("Rx")),
    nextAiringEpisode: null,
    bannerImageInitialized: false,
  };
}

const JIKAN_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** يحوّل عنصر جدول Jikan إلى عنصر airingSchedule متوافق مع AniList، مع حساب أقرب موعد بث ضمن الأسبوع */
function jikanScheduleToAniList(a: any, dayIdx: number, weekStart: number, weekEnd: number): any | null {
  const bday = a.broadcast?.day ? JIKAN_DAYS.indexOf(String(a.broadcast.day).toLowerCase()) : dayIdx;
  const resolvedDay = bday >= 0 ? bday : dayIdx;
  const [bh, bm] = (a.broadcast?.time || "00:00").split(":").map((x: string) => parseInt(x) || 0);

  // نبني أقرب تاريخ ضمن نافذة [weekStart, weekEnd) يقع في نفس يوم الأسبوع، بتوقيت JST (UTC+9)
  const startDate = new Date(weekStart * 1000);
  for (let i = 0; i < 8; i++) {
    const cand = new Date(startDate.getTime() + i * 86400000);
    if (cand.getUTCDay() === resolvedDay) {
      const airingAt = Math.floor(
        Date.UTC(cand.getUTCFullYear(), cand.getUTCMonth(), cand.getUTCDate(), bh - 9, bm) / 1000
      );
      if (airingAt >= weekStart && airingAt < weekEnd) {
        const episode = a.episodes ? Math.max(1, Math.min(a.episodes, Math.ceil((Date.now() / 1000 - airingAt) / (7 * 86400)) + 1)) : 1;
        return { airingAt, episode, media: jikanToAniList(a) };
      }
    }
  }
  return null;
}

const _scheduleDayCache = new Map<string, { ts: number; data: any[] }>();

/** Jikan schedules fallback — لجدول البث الأسبوعي عندما يكون AniList معطّلاً */
async function jikanScheduleFallback(vars: any): Promise<any | null> {
  const weekStart = vars?.weekStart ?? Math.floor(Date.now() / 1000);
  const weekEnd    = vars?.weekEnd ?? (weekStart + 7 * 86400);

  // كاش داخلي بالذاكرة لكل يوم على حدة — MyAnimeList غالباً متقطّع (504)،
  // فنفصل نجاح/فشل كل يوم عن الآخر بدل تلويث الأسبوع كامل بفشل يوم واحد.
  const now = Date.now();
  const FRESH_TTL = 3 * 60 * 60_000;  // 3 ساعات — نُعيد الجلب لتحديث البيانات
  const STALE_TTL = 24 * 60 * 60_000; // 24 ساعة — نُستخدم كـ fallback عند تعطّل Jikan بالكامل

  const fetchDay = async (day: string): Promise<any[]> => {
    const cached = _scheduleDayCache.get(day);
    if (cached && now - cached.ts < FRESH_TTL) return cached.data;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(`https://api.jikan.moe/v4/schedules?filter=${day}&sfw=true&limit=25`, {
          headers: { "Accept": "application/json", "User-Agent": "AnimeNova/1.0" },
          signal: AbortSignal.timeout(9000),
        });
        if (r.ok) {
          const d = await r.json();
          const data = d.data || [];
          if (data.length) _scheduleDayCache.set(day, { ts: now, data });
          return data;
        }
      } catch {}
      if (attempt < 2) await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
    }
    // فشلت كل المحاولات — استخدم آخر نسخة ناجحة محفوظة حتى لو قديمة نسبياً
    if (cached && now - cached.ts < STALE_TTL) return cached.data;
    return [];
  };

  try {
    const results = await Promise.allSettled(JIKAN_DAYS.map(fetchDay));
    const airingSchedules: any[] = [];
    results.forEach((res, dayIdx) => {
      if (res.status !== "fulfilled") return;
      for (const a of res.value.filter(isLikelyJapaneseAnime)) {
        const sched = jikanScheduleToAniList(a, dayIdx, weekStart, weekEnd);
        if (sched) airingSchedules.push(sched);
      }
    });
    if (!airingSchedules.length) return null; // كل المصادر فشلت — دع الاستدعاء التالي يُكمل
    airingSchedules.sort((x, y) => x.airingAt - y.airingAt);
    return {
      data: {
        Page: {
          pageInfo: { hasNextPage: false },
          airingSchedules,
        },
      },
    };
  } catch { return null; }
}

/** Jikan v4 fallback — يُرجع بنية AniList متوافقة */
async function jikanFallback(body: any): Promise<any | null> {
  try {
    const q    = JSON.stringify(body?.query ?? "");
    const vars = body?.variables ?? {};

    // ── Media(id) — تفاصيل أنمي واحد ──────────────────────────────────────
    if (vars.id && (q.includes("Media(") || q.includes("Media "))) {
      // استراتيجية 1: AniList ID → ARM lookup → MAL ID → Jikan
      try {
        const armR = await fetch(
          `https://arm.haglund.dev/api/v2/ids?source=anilist&id=${vars.id}`,
          { headers: { "Accept": "application/json" }, signal: AbortSignal.timeout(3500) }
        );
        if (armR.ok) {
          const armD = await armR.json();
          const malId = armD?.myanimelist;
          if (malId) {
            const jR = await fetch(`https://api.jikan.moe/v4/anime/${malId}`, {
              headers: { "Accept": "application/json", "User-Agent": "AnimeNova/1.0" },
              signal: AbortSignal.timeout(4500),
            });
            if (jR.ok) {
              const jD = await jR.json();
              if (jD.data) return { data: { Media: jikanToAniList(jD.data) } };
            }
          }
        }
      } catch {}
      // استراتيجية 2: معاملة الـ ID مباشرة كـ MAL ID (حالة fallback-origin IDs)
      // يحدث عندما تأتي القوائم من Jikan فتصبح IDs هي MAL IDs
      try {
        const jR2 = await fetch(`https://api.jikan.moe/v4/anime/${vars.id}`, {
          headers: { "Accept": "application/json", "User-Agent": "AnimeNova/1.0" },
          signal: AbortSignal.timeout(4500),
        });
        if (jR2.ok) {
          const jD2 = await jR2.json();
          if (jD2.data) return { data: { Media: jikanToAniList(jD2.data) } };
        }
      } catch {}
      return null;
    }

    if (q.includes("airingSchedules")) return await jikanScheduleFallback(vars);

    // ── استخراج params المدمجة في query string (بدون variables) ──
    const rawQ: string = body?.query ?? "";
    const seasonInlineM = rawQ.match(/season:\s*([A-Z]+)/);
    const yearInlineM   = rawQ.match(/seasonYear:\s*(\d{4})/);
    const inlineSeason  = seasonInlineM?.[1]?.toLowerCase(); // "spring","fall","summer","winter"
    const inlineYear    = yearInlineM ? parseInt(yearInlineM[1]) : null;
    // يدعم كلاً من: genre_in: ["Isekai"] و genre: "Isekai" و genre_in: ["X","Y"]
    const inlineGenreM  = rawQ.match(/genre_in:\s*\["([^"]+)"/) || rawQ.match(/genre:\s*"([^"]+)"/);
    const inlineGenre   = inlineGenreM?.[1]; // e.g. "Isekai"
    const isMovieQ      = rawQ.includes("format: MOVIE") || rawQ.includes("format:MOVIE");
    const seasonMap: Record<string, string> = { spring: "spring", summer: "summer", fall: "fall", autumn: "fall", winter: "winter" };
    const jikanSeason   = inlineSeason ? (seasonMap[inlineSeason] ?? null) : null;
    const jikanGenreMap: Record<string, number> = {
      Isekai: 62, Action: 1, Comedy: 4, Romance: 22, Fantasy: 10,
      Horror: 14, Mystery: 7, "Sci-Fi": 24, Sports: 30, Mecha: 18,
      Drama: 8, Psychological: 40, Supernatural: 37, Thriller: 41,
    };

    let url = "";
    if (vars.search) {
      url = `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(vars.search)}&sfw=true&limit=20`;
    } else if (vars.season && vars.seasonYear) {
      url = `https://api.jikan.moe/v4/seasons/${vars.seasonYear}/${String(vars.season).toLowerCase()}?sfw=true&limit=20`;
    } else if (jikanSeason && inlineYear) {
      // استعلام موسمي مضمّن في query string — مثل SPRING 2026 / FALL 2025
      url = `https://api.jikan.moe/v4/seasons/${inlineYear}/${jikanSeason}?sfw=true&limit=20`;
    } else if (isMovieQ) {
      // استعلام أفلام أنمي
      url = "https://api.jikan.moe/v4/top/anime?type=movie&limit=20&sfw=true";
    } else if (inlineGenre && jikanGenreMap[inlineGenre]) {
      // استعلام تصنيف مضمّن — مثل Isekai
      url = `https://api.jikan.moe/v4/anime?genres=${jikanGenreMap[inlineGenre]}&sfw=true&limit=20&order_by=popularity`;
    } else if (vars.genre) {
      url = `https://api.jikan.moe/v4/anime?genres=${vars.genre}&sfw=true&limit=20`;
    } else if (q.includes("TRENDING_DESC")) {
      url = "https://api.jikan.moe/v4/top/anime?filter=airing&limit=30&sfw=true";
    } else if (q.includes("POPULARITY_DESC")) {
      url = "https://api.jikan.moe/v4/top/anime?filter=bypopularity&limit=30&sfw=true";
    } else if (q.includes("SCORE_DESC")) {
      url = "https://api.jikan.moe/v4/top/anime?limit=30&sfw=true";
    } else {
      url = "https://api.jikan.moe/v4/top/anime?filter=bypopularity&limit=30&sfw=true";
    }

    const r = await fetch(url, {
      headers: { "Accept": "application/json", "User-Agent": "AnimeNova/1.0" },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return null;
    const d = await r.json();
    // فلترة الدونغوا الصيني: نبقي فقط الأنمي الياباني
    const media = (d.data || []).filter(isLikelyJapaneseAnime).map(jikanToAniList);
    return {
      data: {
        Page: {
          media,
          pageInfo: { hasNextPage: d.pagination?.has_next_page ?? false, total: d.pagination?.items?.total ?? media.length },
        },
      },
    };
  } catch { return null; }
}

/** تحويل بيانات Kitsu إلى تنسيق AniList */
function kitsuToAniList(a: any): any {
  const attr = a.attributes ?? {};
  const poster = attr.posterImage?.large || attr.posterImage?.medium || null;
  const banner = attr.coverImage?.large || attr.coverImage?.original || null;
  const year = attr.startDate ? Number(String(attr.startDate).slice(0, 4)) : null;
  const status = attr.status === "current" ? "RELEASING"
    : attr.status === "finished" ? "FINISHED"
    : attr.status === "upcoming" ? "NOT_YET_RELEASED" : "RELEASING";
  const format = attr.subtype === "TV" ? "TV"
    : attr.subtype === "movie" ? "MOVIE"
    : attr.subtype === "OVA" ? "OVA" : (attr.subtype || "TV");
  return {
    id: parseInt(a.id) || 0,
    idMal: null,
    idSource: "kitsu",
    title: {
      romaji:  attr.titles?.en_jp || attr.canonicalTitle || "",
      english: attr.titles?.en   || attr.titles?.en_us  || null,
      native:  attr.titles?.ja_jp || null,
    },
    coverImage: { large: poster, extraLarge: poster, color: null },
    bannerImage: banner,
    description: attr.description || null,
    episodes: attr.episodeCount || null,
    startDate: { year: Number.isFinite(year) ? year : null },
    status,
    averageScore: attr.averageRating ? Math.round(parseFloat(attr.averageRating)) : null,
    popularity: attr.userCount || null,
    genres: [],
    format,
    countryOfOrigin: "JP",
    isAdult: attr.nsfw === true,
    nextAiringEpisode: null,
    season: null, seasonYear: null,
    bannerImageInitialized: false,
  };
}

/** Kitsu fallback — للـ Page queries عندما تفشل Jikan */
async function kitsuFallback(body: any): Promise<any | null> {
  try {
    const q    = JSON.stringify(body?.query ?? "");
    const rawQ: string = body?.query ?? "";
    const vars = body?.variables ?? {};

    if (q.includes("airingSchedules") || vars.id) return null;

    // استخراج params مدمجة في query string
    const seasonInlineM2 = rawQ.match(/season:\s*([A-Z]+)/);
    const yearInlineM2   = rawQ.match(/seasonYear:\s*(\d{4})/);
    const inlineSeason2  = seasonInlineM2?.[1]?.toLowerCase();
    const inlineYear2    = yearInlineM2 ? parseInt(yearInlineM2[1]) : null;
    const isMovieQ2      = rawQ.includes("format: MOVIE") || rawQ.includes("format:MOVIE");
    const inlineGenreM2  = rawQ.match(/genre_in:\s*\["([^"]+)"/) || rawQ.match(/genre:\s*"([^"]+)"/);
    const inlineGenre2   = inlineGenreM2?.[1];
    const kitsuSeasonMap: Record<string, string> = { spring: "spring", summer: "summer", fall: "fall", autumn: "fall", winter: "winter" };
    const kitsuSeason2   = inlineSeason2 ? (kitsuSeasonMap[inlineSeason2] ?? null) : null;

    let url = "";
    if (vars.search) {
      url = `https://kitsu.io/api/edge/anime?filter[text]=${encodeURIComponent(vars.search)}&page[limit]=20&filter[ageRating]=G,PG,R`;
    } else if (kitsuSeason2 && inlineYear2) {
      url = `https://kitsu.io/api/edge/anime?filter[season]=${kitsuSeason2}&filter[seasonYear]=${inlineYear2}&page[limit]=20&filter[ageRating]=G,PG,R&sort=-userCount`;
    } else if (isMovieQ2) {
      url = "https://kitsu.io/api/edge/anime?filter[subtype]=movie&page[limit]=20&filter[ageRating]=G,PG,R&sort=-averageRating";
    } else if (inlineGenre2 === "Isekai") {
      url = "https://kitsu.io/api/edge/anime?filter[categories]=isekai&page[limit]=20&filter[ageRating]=G,PG,R&sort=-userCount";
    } else if (q.includes("TRENDING_DESC")) {
      url = "https://kitsu.io/api/edge/anime?sort=-userCount&page[limit]=20&filter[ageRating]=G,PG,R";
    } else if (q.includes("SCORE_DESC")) {
      url = "https://kitsu.io/api/edge/anime?sort=-averageRating&page[limit]=20&filter[ageRating]=G,PG,R";
    } else {
      url = "https://kitsu.io/api/edge/anime?sort=-favoritesCount&page[limit]=20&filter[ageRating]=G,PG,R";
    }

    const r = await fetch(url, {
      headers: { "Accept": "application/vnd.api+json", "User-Agent": "AnimeNova/1.0" },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return null;
    const d     = await r.json();
    const media = (d.data || []).map(kitsuToAniList);
    return {
      data: {
        Page: {
          media,
          pageInfo: { hasNextPage: !!d.links?.next, total: media.length },
        },
      },
    };
  } catch { return null; }
}

/** Kitsu — يُستخدم لتعبئة bannerImage عندما تكون فارغة */
async function kitsuEnrichBannerImages(mediaList: any[]): Promise<any[]> {
  const missing = mediaList.filter(m => !m.bannerImage && m.title?.romaji);
  if (!missing.length) return mediaList;
  try {
    await Promise.allSettled(
      missing.slice(0, 14).map(async m => {
        try {
          const r = await fetch(
            `https://kitsu.io/api/edge/anime?filter[text]=${encodeURIComponent(m.title.romaji)}&page[limit]=1&fields[anime]=coverImage,posterImage`,
            { headers: { "Accept": "application/vnd.api+json" }, signal: AbortSignal.timeout(5000) }
          );
          if (!r.ok) return;
          const d = await r.json();
          const hit = d.data?.[0]?.attributes;
          if (hit?.coverImage?.original || hit?.coverImage?.large) {
            m.bannerImage = hit.coverImage.original || hit.coverImage.large;
          }
          // إذا كانت صورة الـ poster فارغة كذلك، عبِّئها من Kitsu
          if (!m.coverImage?.large && hit?.posterImage?.large) {
            m.coverImage = { large: hit.posterImage.large, extraLarge: hit.posterImage.large, color: null };
          }
        } catch {}
      })
    );
  } catch {}
  return mediaList;
}

// ── AniList GraphQL Proxy — Cache + Multi-Source ─────────────────────────────
/** 
 * يتتبع ما إذا كان AniList حالياً معطّلاً (يُعاد تعيينه عند أول نجاح).
 * يُستخدم لتخطّي الكاش المُخزَّن من AniList أثناء انقطاع الخدمة عندما
 * يكون الاستعلام Media(id) — حينئذٍ تكون IDs المُعادة هي MAL IDs من Jikan
 * وليست AniList IDs، مما يتعارض مع الكاش القديم.
 */
let _anilistDown = false;
let _anilistDownSince = 0;

// Common Arabic spellings are normalized server-side so web, mobile, and direct API
// callers all get the same precise AniList match. Unknown Arabic terms are preserved
// and can still be matched by AniList's native-title search.
const SEARCH_ARABIC_ALIASES: Record<string, string> = {
  "ناروتو": "Naruto",
  "هانتر": "Hunter x Hunter",
  "هنتر": "Hunter x Hunter",
  "هانتر إكس هانتر": "Hunter x Hunter",
  "ون بيس": "One Piece",
  "ون بيسي": "One Piece",
  "دراغون بول": "Dragon Ball",
  "دراجون بول": "Dragon Ball",
  "ديمون سلاير": "Demon Slayer",
  "قاتل الشياطين": "Demon Slayer",
  "هجوم العمالقة": "Attack on Titan",
  "بوكو نو هيرو": "My Hero Academia",
  "أكاديمية بطلي": "My Hero Academia",
  "بليتش": "Bleach",
  "جوجوتسو كايسن": "Jujutsu Kaisen",
  "جوجوتسو": "Jujutsu Kaisen",
  "سولو ليفلينج": "Solo Leveling",
  "بلاك كلوفر": "Black Clover",
  "فيري تيل": "Fairy Tail",
  "توكيو غول": "Tokyo Ghoul",
  "ريزيرو": "Re:Zero",
  "سورد آرت أونلاين": "Sword Art Online",
  "فول ميتال": "Fullmetal Alchemist",
};

function normalizeAnimeSearchTerm(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return raw;
  const exact = SEARCH_ARABIC_ALIASES[raw];
  if (exact) return exact;
  const folded = raw
    .replace(/[إأآٱ]/g, "ا")
    .replace(/[ى]/g, "ي")
    .replace(/[ة]/g, "ه")
    .replace(/ـ/g, "")
    .replace(/\s+/g, " ")
    .trim();
  for (const [arabic, english] of Object.entries(SEARCH_ARABIC_ALIASES)) {
    const foldedAlias = arabic
      .replace(/[إأآٱ]/g, "ا")
      .replace(/[ى]/g, "ي")
      .replace(/[ة]/g, "ه")
      .replace(/ـ/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (folded === foldedAlias) return english;
  }
  return raw;
}

function normalizeAnilistRequest(input: any): any {
  const search = input?.variables?.search;
  if (typeof search !== "string" || !search.trim()) return input;
  return {
    ...input,
    variables: { ...input.variables, search: normalizeAnimeSearchTerm(search) },
  };
}

/** يجلب من AniList مباشرة ويحدّث الكاش — يُستخدم للتحديث الخلفي */
async function anilistFetchAndCache(body: any, cacheKey: string, ttl: number): Promise<any | null> {
  try {
    const r = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Origin": "https://anilist.co",
        "Referer": "https://anilist.co/",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9,ar;q=0.8",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(7000),
    });
    if (!r.ok) return null;
    const data = await r.json() as any;
    if (data?.errors?.length) return null;
    const isMediaIdMiss = Boolean(body?.variables?.id) && !data?.data?.Media;
    _anilistDown = false;
    _anilistDownSince = 0;
    if (!isMediaIdMiss) {
      metaCacheSet(cacheKey, data, ttl, "anilist").catch(() => {});
    }
    cacheAnimeSlugsFromAniListResponse(data);
    // خزّن البوستر+القصة في poster cache إذا كانت استجابة Media فردية
    if (data?.data?.Media) extractAndCachePoster(data);
    return data;
  } catch { return null; }
}


function singleMediaSearchVariants(search: string): string[] {
  const variants = new Set<string>();
  const add = (v: string) => { const t = v.replace(/\s+/g, " ").trim(); if (t) variants.add(t); };
  add(search);
  // Source catalogs insert ordinals AniList does not use:
  // "Youkai Watch Movie 1: ..." -> "Youkai Watch Movie: ..." (measured miss vs hit).
  add(search.replace(/\bMovie\s+\d+\s*:/i, "Movie:"));
  add(search.replace(/\bMovie\s+\d+\b/i, "Movie"));
  add(search.replace(/\bYo-kai\b/gi, "Youkai"));
  add(search.replace(/\bYoukai\b/gi, "Yo-kai"));
  add(search.replace(/\s*\(TV\)\s*$/i, ""));
  return [...variants].slice(0, 5);
}

async function attachArabicTitlesBounded(data: any): Promise<any> {
  // Arabic titles are decoration; they must never hold a detail screen.
  return Promise.race([
    attachArabicTitles(data),
    new Promise((resolve) => setTimeout(() => resolve(data), 2000)),
  ]);
}

async function handleAnilistRequest(req: Request, res: Response) {
  const body        = normalizeAnilistRequest(req.body);
  const cacheKey    = metaHash(body);
  const ttl         = metaTtl(body);
  const isIdQuery   = !!body?.variables?.id;
  const queryText = String(body?.query || "");
  const isSingleMediaQuery = /Media\s*\(/.test(queryText) && !/Page\s*\(/.test(queryText)
    && (!!body?.variables?.id || typeof body?.variables?.search === "string");

  // 1️⃣ PostgreSQL cache — أسرع مصدر
  // استثناء: استعلامات Media(id) أثناء انقطاع AniList — الكاش قد يحتوي على
  // بيانات Jikan بـ MAL IDs، فنتخطاه حتى تعود AniList للعمل
  if (true) {
    const cached = await metaCacheGet(cacheKey);
    const isPoisonedIdNull = (isIdQuery || isSingleMediaQuery) && !cached?.data?.data?.Media;
    if (cached && !isPoisonedIdNull) {
      // ✅ Stale-While-Revalidate: إذا تجاوز الكاش 30 يوم → أرسله فوراً وحدّث خلفياً
      if (cached.stale && !_anilistDown) {
        anilistFetchAndCache(body, cacheKey, ttl).catch(() => {});
      }
      res.setHeader("Cache-Control", "public, max-age=300");
      res.setHeader("X-Meta-Source", cached.stale ? "cache-stale" : "cache");
      return res.json(await attachArabicTitlesBounded(cached.data));
    }
  }

  // 2️⃣ AniList GraphQL — المصدر الأساسي
  let freshData = await anilistFetchAndCache(body, cacheKey, ttl);
  if (!freshData?.data?.Media && isSingleMediaQuery && typeof body?.variables?.search === "string") {
    for (const variant of singleMediaSearchVariants(body.variables.search).slice(1)) {
      const variantBody = { ...body, variables: { ...body.variables, search: variant } };
      const variantData = await anilistFetchAndCache(variantBody, metaHash(variantBody), ttl);
      if (variantData?.data?.Media) { freshData = variantData; break; }
    }
    if (freshData?.data?.Media) {
      metaCacheSet(cacheKey, freshData, ttl, "anilist-variant").catch(() => {});
    }
  }
  if (freshData?.data?.Media || (freshData && !isSingleMediaQuery)) {
    res.setHeader("Cache-Control", "public, max-age=60");
    res.setHeader("X-Meta-Source", "anilist");
    return res.json(await attachArabicTitlesBounded(freshData));
  }

  // AniList فشلت — سجّل ذلك
  _anilistDown = true;
  _anilistDownSince = _anilistDownSince || Date.now();

  // 3️⃣ Jikan (MyAnimeList) fallback
  const jikanData = isSingleMediaQuery && !isIdQuery ? null : await Promise.race([
    jikanFallback(body),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), isSingleMediaQuery ? 4000 : 12000)),
  ]);
  if (jikanData) {
    if (jikanData.data?.Page?.media) {
      jikanData.data.Page.media = await kitsuEnrichBannerImages(jikanData.data.Page.media);
    }
    // ⚠️ استعلامات Media(id): لا نُخزّن في الكاش — IDs ستكون MAL IDs وتُفسد
    // استعلامات الأنمي الفردية بعد عودة AniList للعمل.
    // استعلامات Page: نُخزّن بـ TTL قصير (10 دق) لتجنّب ضرب Jikan في كل طلب.
    if (!isIdQuery) {
      metaCacheSet(cacheKey, jikanData, 600, "jikan").catch(() => {});
    }
    res.setHeader("Cache-Control", "public, max-age=60");
    res.setHeader("X-Meta-Source", "jikan");
    return res.json(await attachArabicTitlesBounded(jikanData));
  }

  // 4️⃣ Kitsu fallback — بديل ثالث لـ Page queries
  // Kitsu/Jikan search fallbacks return Page shapes; a Media detail caller
  // cannot use them, and waiting ~10s for one caused detail spinners.
  const kitsuData = isSingleMediaQuery ? null : await kitsuFallback(body);
  if (kitsuData) {
    if (!isIdQuery) {
      metaCacheSet(cacheKey, kitsuData, 600, "kitsu").catch(() => {});
    }
    res.setHeader("Cache-Control", "public, max-age=60");
    res.setHeader("X-Meta-Source", "kitsu");
    return res.json(await attachArabicTitlesBounded(kitsuData));
  }

  // 5️⃣ كل المصادر فشلت — هيكل فارغ بدل خطأ
  if (isSingleMediaQuery) {
    _anilistMemCache.set(cacheKey, { data: { data: { Media: null } }, createdAtMs: Date.now(), source: "media-miss" });
    return res.json({ data: { Media: null } });
  }
  return res.json({ data: { Page: { media: [], pageInfo: { hasNextPage: false, total: 0 } }, Media: null } });
}

// Exact Arabic-title lookup. The returned IDs are AniList IDs, not fuzzy
// title matches, so similarly named seasons cannot be substituted.
router.get("/anime/title-ar/search", async (req, res): Promise<void> => {
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (query.length > 120) {
    res.status(400).json({ error: "استعلام العنوان العربي طويل جداً" });
    return;
  }
  res.setHeader("Cache-Control", "public, max-age=300");
  res.json({ items: await findArabicAnimeTitles(query) });
});

// Keep both contracts alive: older mobile builds used /api/anime/anilist,
// while the canonical endpoint is /api/anilist. The compatibility route is
// intentionally handled by the exact same cache/fallback pipeline.
router.post("/anilist", handleAnilistRequest);
router.post("/anime/anilist", handleAnilistRequest);

// ── Source-owned metadata ───────────────────────────────────────────────────
// During an AniList outage the search fallback returns MAL/Kitsu IDs. Those
// IDs must never be sent back through Media(id), because AniList and the
// fallback providers do not share an ID namespace.
router.get("/anime/meta-by-id", async (req, res) => {
  const id = String(req.query.id || "").trim();
  const source = String(req.query.source || "").trim().toLowerCase();
  if (!id || !/^\d+$/.test(id) || !["mal", "kitsu"].includes(source)) {
    return res.status(400).json({ error: "id/source غير صالحين" });
  }

  try {
    if (source === "mal") {
      const response = await fetch(`https://api.jikan.moe/v4/anime/${id}/full`, {
        headers: { Accept: "application/json", "User-Agent": "AnimeNova/1.0" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return res.status(502).json({ error: `Jikan ${response.status}` });
      const payload = await response.json() as any;
      if (!payload?.data) return res.status(404).json({ error: "الأنمي غير موجود" });
      return res.json({ data: { Media: jikanToAniList(payload.data) } });
    }

    const response = await fetch(`https://kitsu.io/api/edge/anime/${encodeURIComponent(id)}`, {
      headers: { Accept: "application/vnd.api+json", "User-Agent": "AnimeNova/1.0" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return res.status(502).json({ error: `Kitsu ${response.status}` });
    const payload = await response.json() as any;
    if (!payload?.data) return res.status(404).json({ error: "الأنمي غير موجود" });
    return res.json({ data: { Media: kitsuToAniList(payload.data) } });
  } catch (error: any) {
    return res.status(502).json({ error: error?.name === "TimeoutError" ? "مصدر البيانات لم يستجب" : "تعذر جلب البيانات" });
  }
});

// ── Poster endpoint — جلب بوستر+قصة بـ AniList ID ─────────────────────────
router.get("/anime/poster/:id", async (req, res) => {
  const anilistId = parseInt(req.params.id, 10);
  if (!anilistId || isNaN(anilistId)) return res.status(400).json({ error: "id غير صالح" });

  // 1️⃣ من الكاش أولاً
  const cached = await posterCacheGet(anilistId);
  if (cached?.coverUrl) {
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.json({ coverUrl: cached.coverUrl, synopsis: cached.synopsis, source: "cache" });
  }

  // 2️⃣ جلب من AniList وتخزين
  try {
    const body = {
      query: `query($id:Int){Media(id:$id,type:ANIME){id coverImage{extraLarge large}description(asHtml:false)}}`,
      variables: { id: anilistId },
    };
    const r = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) {
      const data = await r.json() as any;
      const media = data?.data?.Media;
      if (media) {
        const coverUrl = media.coverImage?.extraLarge || media.coverImage?.large || `https://img.anili.st/media/${anilistId}`;
        const synopsis = media.description || null;
        posterCacheSet(anilistId, coverUrl, synopsis).catch(() => {});
        res.setHeader("Cache-Control", "public, max-age=3600");
        return res.json({ coverUrl, synopsis, source: "anilist" });
      }
    }
  } catch {}

  // 3️⃣ fallback — img.anili.st مباشرة
  const fallbackUrl = `https://img.anili.st/media/${anilistId}`;
  res.setHeader("Cache-Control", "public, max-age=300");
  return res.json({ coverUrl: fallbackUrl, synopsis: null, source: "fallback" });
});

// ── بناء كتالوج AnimeWitcher في الخلفية عند إقلاع السيرفر ──
buildAWCatalog().catch(() => {});

// ══════════════════════════════════════════════════════════════════════════
//  NEW EPISODES — حلقات جديدة مؤكدة التوفر في AnimeWitcher (للقسم الإخباري)
// ══════════════════════════════════════════════════════════════════════════

const _awNewEpsCache: { ts: number; items: any[] } = { ts: 0, items: [] };
const _awNewEpsTTL = 15 * 60_000; // 15 دقيقة cache

router.get("/anime/new-episodes", async (req, res) => {
  // أرجع من الـ cache إذا كان حديثاً
  if (Date.now() - _awNewEpsCache.ts < _awNewEpsTTL && _awNewEpsCache.items.length) {
    res.setHeader("Cache-Control", "public, max-age=300");
    return res.json(_awNewEpsCache.items);
  }

  try {
    // 1️⃣ جلب جدول البث من AniList (آخر 36 ساعة)
    const now  = Math.floor(Date.now() / 1000);
    const from = now - 36 * 3600;

    const anilistRes = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      },
      body: JSON.stringify({
        query: `query($greater: Int, $lesser: Int) {
          Page(perPage: 50) {
            airingSchedules(
              airingAt_greater: $greater
              airingAt_lesser: $lesser
              sort: [TIME_DESC]
            ) {
              episode airingAt
              media {
                id type isAdult format
                title { romaji english native }
                coverImage { extraLarge large }
                popularity genres averageScore
              }
            }
          }
        }`,
        variables: { greater: from, lesser: now },
      }),
      signal: AbortSignal.timeout(12_000),
    });

    const anilistData = await anilistRes.json() as any;
    const schedules: any[] = (anilistData?.data?.Page?.airingSchedules || [])
      .filter((s: any) => s.media?.type === "ANIME" && !s.media?.isAdult);

    // إزالة التكرار — نبقي الحلقة الأحدث لكل أنمي
    const byId = new Map<number, any>();
    for (const s of schedules) {
      const existing = byId.get(s.media.id);
      if (!existing || s.episode > existing.episode) byId.set(s.media.id, s);
    }
    const unique = Array.from(byId.values()).slice(0, 20);

    // 2️⃣ بناء قائمة AniList مباشرة (بدون انتظار AnimeWitcher)
    const anilistItems = unique.map((sched: any) => ({
      anilistId:    sched.media.id,
      title:        sched.media.title?.romaji || sched.media.title?.english || "",
      english:      sched.media.title?.english || "",
      native:       sched.media.title?.native || "",
      episode:      sched.episode,
      airingAt:     sched.airingAt,
      poster:       sched.media.coverImage?.extraLarge || sched.media.coverImage?.large || null,
      anilistPoster: sched.media.coverImage?.extraLarge || sched.media.coverImage?.large || null,
      format:       sched.media.format || "TV",
      popularity:   sched.media.popularity || 0,
      averageScore: sched.media.averageScore || null,
      genres:       (sched.media.genres || []).slice(0, 3),
    })).filter(x => x.title).sort((a: any, b: any) => b.airingAt - a.airingAt);

    // 3️⃣ التحقق من AnimeWitcher بشكل متوازٍ مع timeout قصير (اختياري — fallback لـ AniList)
    const awTimeout = AbortSignal.timeout(6_000);
    const awResults = await Promise.allSettled(unique.slice(0, 10).map(async (sched: any) => {
      const title = sched.media.title?.romaji || sched.media.title?.english || "";
      const ep    = sched.episode;
      if (!title) return null;
      try {
        const sr = await fetch(
          `${AW_HF_BASE}/api/search?q=${encodeURIComponent(title)}`,
          { headers: { "User-Agent": "NovaBot/1.0", Accept: "application/json" }, signal: awTimeout }
        );
        if (!sr.ok) return null;
        const raw = await sr.json().catch(() => null);
        const hits: any[] = raw?.hits ?? (Array.isArray(raw) ? raw : []);
        if (!hits.length) return null;
        const hit = hits[0];
        const animeId = hit?.id || hit?.anime_id || "";
        if (!animeId) return null;
        return { anilistId: sched.media.id, awPoster: hit?.poster || hit?.cover || null };
      } catch { return null; }
    }));

    // دمج بوستر AW مع بيانات AniList إذا توفّر
    const awMap = new Map<number, string>();
    awResults.forEach(r => {
      if (r.status === "fulfilled" && r.value) {
        const { anilistId, awPoster } = r.value;
        if (awPoster) awMap.set(anilistId, awPoster);
      }
    });
    const confirmedWithPosters = anilistItems.map((item: any) => ({
      ...item,
      poster: awMap.get(item.anilistId) || item.poster,
    }));
    const confirmed = await Promise.all(confirmedWithPosters.map(async (item: any) => {
      const titleAr = await getArabicAnimeTitleById(Number(item.anilistId), { english: item.english || item.title || item.romaji, romaji: item.romaji || item.title });
      return {
        ...item,
        title_ar: titleAr,
        titleAr,
      };
    }));

    if (confirmed.length > 0) {
      _awNewEpsCache.ts    = Date.now();
      _awNewEpsCache.items = confirmed;
    }

    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(confirmed.length > 0 ? confirmed : _awNewEpsCache.items);
  } catch (e: any) {
    console.warn("[new-episodes] error:", e.message);
    res.setHeader("Cache-Control", "public, max-age=60");
    res.json(_awNewEpsCache.items);
  }
});

// ════════════════════════════════════════════════════════════════════
//  /api/cfproxy/:endpoint — يعيد توجيه الطلبات لـ cf_proxy.py المحلي
//  يُستخدم من Replit عبر NOVA_PROXY_BASE=https://anime-nova.top
//  مثال: GET /api/cfproxy/fetch?url=https://...
// ════════════════════════════════════════════════════════════════════
const ALLOWED_CFPROXY_ENDPOINTS = new Set(["health", "fetch", "fetch-json", "stream", "chain-fetch"]);

router.get("/cfproxy/:endpoint", async (req: Request, res: Response) => {
  const secret = (req.headers["x-cf-proxy-secret"] || req.headers["x-relay-secret"]) as string | undefined;
  if (!isTrustedInternalRequest(req) && !checkAppSecret(secret) && !isWebAdmin(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const endpoint = String(req.params.endpoint || "").trim();
  if (!ALLOWED_CFPROXY_ENDPOINTS.has(endpoint)) {
    res.status(400).json({ error: "Invalid cfproxy endpoint" });
    return;
  }
  for (const key of ["url", "url1", "url2"]) {
    const val = typeof req.query[key] === "string" ? String(req.query[key]).trim() : "";
    if (val && !isSafeExternalUrl(val)) {
      res.status(400).json({ error: "Invalid external target URL" });
      return;
    }
  }
  const query = new URLSearchParams(req.query as Record<string, string>).toString();
  const localBase = `http://127.0.0.1:${process.env.CF_PROXY_PORT || "8000"}`;
  try {
    const r = await fetch(`${localBase}/${endpoint}${query ? `?${query}` : ""}`, {
      signal: AbortSignal.timeout(38_000),
    });
    const body = await r.text();
    res.status(r.status).set("Content-Type", "text/plain; charset=utf-8").send(body);
  } catch {
    res.status(502).json({ error: "cfproxy upstream error" });
  }
});

// ════════════════════════════════════════════════════════════════════
//  AW Auto-Sync Scheduler — يحدّث aw_links بالحلقات الجديدة كل ساعتين
//  يفحص 30 أنمي الأكثر نشاطاً (آخر imported_at) ويضيف حلقات جديدة
// ════════════════════════════════════════════════════════════════════

/** يزامن أنمي واحد: يجلب حلقاته من Firestore ويحفظ الجديدة في DB */
async function awSyncAnime(
  animeId: string, animeName: string, anilistId: number | null,
): Promise<number> {
  try {
    // آخر ep_number في DB لهذا الأنمي
    const existing = await sbSelect<{ ep_number: number }>("aw_links", {
      "anime_id": `eq.${animeId}`,
      "order":    "ep_number.desc",
    }, { limit: 1, select: "ep_number" });
    const lastInDb = existing[0]?.ep_number ?? 0;

    // جلب قائمة الحلقات من Firestore
    const episodes = await awFetchEpisodes(animeId);
    const newEps   = episodes.filter(e => Math.round(e.num) > lastInDb);
    if (!newEps.length) return 0;

    let added = 0;
    for (const ep of newEps) {
      const epNum    = Math.round(ep.num);
      const servers  = await awFetchServers(animeId, ep.id);
      if (!servers.length) continue;
      await awDbSaveLinks(animeId, animeName, anilistId ?? undefined, epNum, ep.id, servers);
      added++;
      await new Promise(r => setTimeout(r, 300)); // rate limit خفيف
    }
    return added;
  } catch (e: any) {
    console.warn(`[AW-SYNC] ${animeId}:`, e?.message);
    return 0;
  }
}

let _awSyncRunning = false;

async function awAutoSync(): Promise<void> {
  if (_awSyncRunning) return;
  _awSyncRunning = true;
  const start = Date.now();
  try {
    console.log("[AW-SYNC] بدء التزامن التلقائي...");

    // الأنمي الأكثر نشاطاً (آخر 200 صف من aw_links → أحدث 30 أنمي فريد)
    const recent = await sbSelect<{ anime_id: string; anime_name: string; anilist_id: number | null }>(
      "aw_links",
      { "order": "imported_at.desc" },
      { limit: 200, select: "anime_id,anime_name,anilist_id" },
    );
    const seen   = new Set<string>();
    const toSync: typeof recent = [];
    for (const r of recent) {
      if (!seen.has(r.anime_id)) { seen.add(r.anime_id); toSync.push(r); }
      if (toSync.length >= 30) break;
    }

    let totalAdded = 0;
    for (const item of toSync) {
      const added = await awSyncAnime(item.anime_id, item.anime_name, item.anilist_id);
      if (added > 0) {
        console.log(`[AW-SYNC] ${item.anime_name}: +${added} حلقة جديدة`);
        totalAdded += added;
      }
      await new Promise(r => setTimeout(r, 500));
    }
    console.log(`[AW-SYNC] انتهى في ${((Date.now()-start)/1000).toFixed(1)}s — +${totalAdded} حلقة إجمالاً`);
  } catch (e: any) {
    console.warn("[AW-SYNC] خطأ:", e?.message);
  } finally {
    _awSyncRunning = false;
  }
}

// بدء التزامن بعد 3 دقائق من تشغيل السيرفر، ثم كل ساعتين
setTimeout(() => awAutoSync().catch(() => {}), 3 * 60_000);
setInterval(() => awAutoSync().catch(() => {}), 2 * 60 * 60_000);


// ── Jikan episode catalog ────────────────────────────────────────────────
// AniList can lag by one episode while a seasonal show is airing. Keep the
// page list and the current total from Jikan in a short server-side cache so
// the episode screen stays current without hammering the upstream API.
const _jikanEpisodeCache = new Map<string, { ts: number; payload: any }>();
const JIKAN_EPISODE_CACHE_TTL = 10 * 60_000;
let _anslayerResolvedLatestCache: any[] | null = null;
let _anslayerResolvedLatestTs = 0;

async function getAnsLayerLatestEpisode(anilistId: number): Promise<number> {
  try {
    let items = _anslayerResolvedLatestCache;
    if (!items || Date.now() - _anslayerResolvedLatestTs >= ANSLAYER_LATEST_TTL) {
      const data = await anslayerGet("animes/get-published-animes", {
        list_type: "latest_updated_episode_new",
        page: 1,
      });
      const list: any[] = data?.response?.data || [];
      const rawItems = list.map((item: any) => {
        const epMatch = String(item.latest_episode_name || "").match(/(\d+)/);
        return {
          anslayerId: parseInt(item.anime_id, 10),
          name: item.anime_name || "",
          episode: epMatch ? parseInt(epMatch[1], 10) : null,
          cover: item.anime_cover_image_url || "",
          year: item.anime_release_year || "",
        };
      }).filter((item: any) => item.anslayerId && item.episode);

      items = (await Promise.all(rawItems.map(async (item: any) => {
        const resolvedId = await resolveAniListIdForSource(item.name, null, [], null);
        return { ...item, animeId: resolvedId };
      }))).filter((item: any) => item.animeId && item.episode);
      _anslayerResolvedLatestCache = items;
      _anslayerResolvedLatestTs = Date.now();
    }
    return Math.max(
      0,
      ...(items || [])
        .filter((item: any) => Number(item.animeId) === anilistId)
        .map((item: any) => Number(item.episode) || 0),
    );
  } catch {
    return 0;
  }
}

const _anilistAiredEpisodeCache = new Map<number, { ts: number; episode: number }>();
const ANILIST_AIRED_EPISODE_TTL = 5 * 60_000;

async function getAniListAiredEpisode(anilistId: number): Promise<number> {
  if (!Number.isFinite(anilistId) || anilistId <= 0) return 0;
  const cached = _anilistAiredEpisodeCache.get(anilistId);
  if (cached && Date.now() - cached.ts < ANILIST_AIRED_EPISODE_TTL) {
    return cached.episode;
  }

  const query = `
    query ($id: Int) {
      Media(id: $id, type: ANIME) {
        status
        episodes
        nextAiringEpisode { episode }
      }
    }
  `;
  const data = await anilistFetchAndCache(
    { query, variables: { id: anilistId } },
    `episode-airing:${anilistId}`,
    ANILIST_AIRED_EPISODE_TTL,
  );
  const media = data?.data?.Media;
  const nextEpisode = Number(media?.nextAiringEpisode?.episode || 0);
  const listedEpisodes = Number(media?.episodes || 0);
  const episode = media?.status === "RELEASING" && nextEpisode > 0
    ? Math.max(0, nextEpisode - 1)
    : listedEpisodes;

  _anilistAiredEpisodeCache.set(anilistId, { ts: Date.now(), episode });
  return episode;
}

const _aniZipMappingsCache = new Map<string, { ts: number; data: any }>();
const ANIZIP_CACHE_TTL = 30 * 60_000;

async function fetchAniZipMappings(malId: number, anilistId: number): Promise<any | null> {
  const queries: string[] = [];
  if (Number.isFinite(malId) && malId > 0) queries.push(`mal_id=${malId}`);
  if (Number.isFinite(anilistId) && anilistId > 0) queries.push(`anilist_id=${anilistId}`);
  if (!queries.length) return null;

  for (const q of queries) {
    const cached = _aniZipMappingsCache.get(q);
    if (cached && Date.now() - cached.ts < ANIZIP_CACHE_TTL) {
      if (cached.data?.episodes && Object.keys(cached.data.episodes).length > 0) {
        return cached.data;
      }
    }
    try {
      const r = await fetch(`https://api.ani.zip/mappings?${q}`, {
        headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(4500),
      });
      if (r.ok) {
        const data = await r.json() as any;
        if (data && typeof data === "object" && data.episodes && Object.keys(data.episodes).length > 0) {
          _aniZipMappingsCache.set(q, { ts: Date.now(), data });
          if (data.mappings?.mal_id) {
            _aniZipMappingsCache.set(`mal_id=${data.mappings.mal_id}`, { ts: Date.now(), data });
          }
          if (data.mappings?.anilist_id) {
            _aniZipMappingsCache.set(`anilist_id=${data.mappings.anilist_id}`, { ts: Date.now(), data });
          }
          return data;
        }
      }
    } catch {}
  }
  return null;
}

function isGenericPlaceholderEpisodeTitle(raw: string): boolean {
  const s = String(raw || "").trim();
  if (!s) return true;
  if (/^(?:Episode|Ep\.?|الحلقة)\s*\d+$/i.test(s)) return true;
  if (/^(?:TBA|TBD|N\/A|Unknown)$/i.test(s)) return true;
  return false;
}

const _aniListExplicitChapterCache = new Map<number, { ts: number; chapters: Map<number, number[]> }>();
const ANILIST_EXPLICIT_CHAPTER_TTL = 6 * 60 * 60_000;

async function fetchAniListExplicitMangaChapters(anilistId: number): Promise<Map<number, number[]>> {
  const empty = new Map<number, number[]>();
  if (!Number.isFinite(anilistId) || anilistId <= 0) return empty;
  const cached = _aniListExplicitChapterCache.get(anilistId);
  if (cached && Date.now() - cached.ts < ANILIST_EXPLICIT_CHAPTER_TTL) return cached.chapters;

  const query = `
    query ($id: Int) {
      Media(id: $id, type: ANIME) {
        source
        streamingEpisodes { title }
      }
    }
  `;
  const data = await Promise.race([
    anilistFetchAndCache(
      { query, variables: { id: anilistId } },
      `episode-explicit-chapters:${anilistId}`,
      ANILIST_EXPLICIT_CHAPTER_TTL,
    ),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
  ]).catch(() => null);

  const media = data?.data?.Media;
  const chapters = new Map<number, number[]>();
  // Only a manga-source anime can turn an explicit "Chapter N" episode title
  // into a manga-chapter label. Novel/other sources stay hidden.
  if (String(media?.source || "").toUpperCase() === "MANGA" && Array.isArray(media?.streamingEpisodes)) {
    for (const item of media.streamingEpisodes) {
      const title = String(item?.title || "").trim();
      const episodeMatch = title.match(/^Episode\s+(\d+)\s*[-–—:]\s*(.+)$/i);
      if (!episodeMatch || /\b(?:theater|theatre|special|ova|recap)\b/i.test(title)) continue;
      const episode = Number.parseInt(episodeMatch[1], 10);
      const explicit = extractExplicitMangaChapters(episodeMatch[2]);
      if (episode > 0 && explicit.length) chapters.set(episode, explicit);
    }
  }
  _aniListExplicitChapterCache.set(anilistId, { ts: media ? Date.now() : Date.now() - ANILIST_EXPLICIT_CHAPTER_TTL + 10 * 60_000, chapters });
  return chapters;
}

// ── Arc-level manga chapter ranges (general layer) ─────────────────────────
// Dataset: episodeMangaArcs.json — 643 series, episodes cumulative across
// seasons, chapters are the ARC range (not exact per-episode chapters).
// Source: kasane arc mappings (MIT), snapshot 2026-12-18, One Piece arcs
// corrected against the published arc table. Exact explicit-title chapters
// above always win; this only fills episodes that have none.
let _mangaArcsByAniListId: Map<number, number[][]> | null = null;
function loadMangaArcs(): Map<number, number[][]> {
  if (_mangaArcsByAniListId) return _mangaArcsByAniListId;
  const map = new Map<number, number[][]>();
  const candidates = [
    pathJoin(__dirname, "../data/episodeMangaArcs.json"),
    pathJoin(__dirname, "./data/episodeMangaArcs.json"),
    pathJoin(process.cwd(), "artifacts/api-server/src/data/episodeMangaArcs.json"),
    pathJoin(process.cwd(), "artifacts/api-server/dist/data/episodeMangaArcs.json"),
    pathJoin(process.cwd(), "src/data/episodeMangaArcs.json"),
    pathJoin(process.cwd(), "dist/data/episodeMangaArcs.json"),
  ];
  for (const candidate of candidates) {
    try {
      if (!existsSync(candidate)) continue;
      const parsed = JSON.parse(readFileSync(candidate, "utf8"));
      for (const [id, arcs] of Object.entries(parsed?.series || {})) {
        const numId = Number.parseInt(id, 10);
        if (numId > 0 && Array.isArray(arcs)) map.set(numId, arcs as number[][]);
      }
      if (map.size) break;
    } catch {}
  }
  _mangaArcsByAniListId = map;
  return map;
}

const _mangaArcOffsetCache = new Map<number, { ts: number; rootId: number; offset: number }>([
  // Verified season offsets (AniList PREQUEL chains checked 2026-12-18) so a
  // transient AniList 429 never hides the badge for famous sequels.
  [1735, { ts: Date.now(), rootId: 20, offset: 220 }], // Naruto Shippuden
  [20958, { ts: Date.now(), rootId: 16498, offset: 25 }], // AoT S2
  [110277, { ts: Date.now(), rootId: 16498, offset: 59 }], // AoT Final Season
  [145064, { ts: Date.now(), rootId: 113415, offset: 24 }], // Jujutsu Kaisen S2
  [129874, { ts: Date.now(), rootId: 101922, offset: 26 }], // Demon Slayer Mugen Train TV
  [142329, { ts: Date.now(), rootId: 101922, offset: 33 }], // Demon Slayer Entertainment District
]);
const MANGA_ARC_OFFSET_TTL = 24 * 60 * 60_000;

/**
 * Resolve a season entry to its dataset root + cumulative episode offset by
 * walking AniList PREQUEL relations (e.g. AoT Final Season -> ... -> S1,
 * offset 59). Returns offset -1 when no dataset series is reachable.
 */
async function resolveMangaArcRoot(anilistId: number): Promise<{ rootId: number; offset: number }> {
  const arcs = loadMangaArcs();
  if (!Number.isFinite(anilistId) || anilistId <= 0 || !arcs.size) return { rootId: 0, offset: -1 };
  if (arcs.has(anilistId)) return { rootId: anilistId, offset: 0 };
  const cached = _mangaArcOffsetCache.get(anilistId);
  if (cached && (cached.offset >= 0 || Date.now() - cached.ts < MANGA_ARC_OFFSET_TTL)) return cached;

  let result = { rootId: 0, offset: -1 };
  let currentId = anilistId;
  let offset = 0;
  const seen = new Set<number>([anilistId]);
  for (let step = 0; step < 12; step += 1) {
    const query = `
      query ($id: Int) {
        Media(id: $id, type: ANIME) {
          relations { edges { relationType node { id type format episodes } } }
        }
      }
    `;
    const data = await Promise.race([
      anilistFetchAndCache({ query, variables: { id: currentId } }, `episode-manga-arc-prequel:${currentId}`, MANGA_ARC_OFFSET_TTL),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
    ]).catch(() => null);
    const edges = Array.isArray(data?.data?.Media?.relations?.edges) ? data.data.Media.relations.edges : [];
    const prequels = edges
      .filter((e: any) => e?.relationType === "PREQUEL" && e?.node?.type === "ANIME" && Number(e?.node?.id) > 0 && !seen.has(Number(e.node.id)))
      .sort((a: any, b: any) => {
        const rank = (f: string) => (f === "TV" ? 0 : f === "TV_SHORT" || f === "ONA" ? 1 : 2);
        return rank(String(a.node.format || "")) - rank(String(b.node.format || ""))
          || Number(b.node.episodes || 0) - Number(a.node.episodes || 0);
      });
    const prequel = prequels[0]?.node;
    if (!prequel) break;
    const prequelId = Number(prequel.id);
    const prequelEpisodes = Number(prequel.episodes || 0);
    if (!Number.isFinite(prequelEpisodes) || prequelEpisodes <= 0) break;
    offset += prequelEpisodes;
    seen.add(prequelId);
    if (arcs.has(prequelId)) {
      result = { rootId: prequelId, offset };
      break;
    }
    currentId = prequelId;
  }
  _mangaArcOffsetCache.set(anilistId, {
    ts: result.offset >= 0 ? Date.now() : Date.now() - MANGA_ARC_OFFSET_TTL + 2 * 60_000,
    ...result,
  });
  return result;
}

async function applyMangaArcChapters(episodes: any[], anilistId: number): Promise<void> {
  try {
    const { rootId, offset } = await resolveMangaArcRoot(anilistId);
    if (offset < 0 || !rootId) return;
    const arcs = loadMangaArcs().get(rootId);
    if (!arcs?.length) return;
    for (const ep of episodes) {
      if (Array.isArray(ep.mangaChapters) && ep.mangaChapters.length) continue;
      const epNum = Number(ep.episode || ep.mal_id || 0);
      if (!Number.isFinite(epNum) || epNum <= 0) continue;
      const range = arcChapterRangeForEpisode(arcs, offset + epNum);
      if (range) ep.mangaArcChapters = range;
    }
  } catch {}
}

async function populateArabicEpisodeTitles(
  episodes: any[],
  malId = 0,
  anilistId = 0,
  page = 1
): Promise<void> {
  // 1. Check persistent database & disk store for this show and page first
  const storedTitles = await getPersistentArabicTitles(malId, anilistId, page).catch(() => null);
  if (storedTitles && storedTitles.size > 0) {
    for (const ep of episodes) {
      const epNum = Number(ep?.episode || ep?.mal_id || 0);
      const stored = storedTitles.get(epNum);
      if (stored && /[\u0600-\u06FF]/.test(stored)) {
        ep.title_ar = stored;
        ep.title = stored;
        ep.title_romanji = "";
      }
    }
  }

  // 2. For any remaining episodes, check individual translation dictionary
  const titlesToTranslate: Array<{ idx: number; title: string }> = [];
  for (let i = 0; i < episodes.length; i++) {
    const existingAr = String(episodes[i]?.title_ar || "").trim();
    if (existingAr && /[\u0600-\u06FF]/.test(existingAr) && !isGenericPlaceholderEpisodeTitle(existingAr)) {
      continue;
    }
    const rawTitle = String(episodes[i]?.title || episodes[i]?.title_en || episodes[i]?.title_romanji || "").trim();
    if (!rawTitle || isGenericPlaceholderEpisodeTitle(rawTitle)) continue;
    episodes[i].title_en = episodes[i].title_en || episodes[i].title || rawTitle;
    episodes[i].title_romanji = episodes[i].title_romanji || rawTitle;
    if (!/[\u0600-\u06FF]/.test(rawTitle)) {
      const cacheKey = `ar_ep:${rawTitle}`;
      const cachedAr = translateCache.get(cacheKey) || getSavedTranslation(rawTitle);
      if (cachedAr) {
        episodes[i].title_ar = cachedAr;
      } else {
        titlesToTranslate.push({ idx: i, title: rawTitle });
      }
    } else {
      episodes[i].title_ar = rawTitle;
    }
  }

  // 3. Translate only new / untranslated episode titles
  if (titlesToTranslate.length > 0) {
    const CHUNK_SIZE = 25;
    const chunks: Array<Array<{ idx: number; title: string }>> = [];
    for (let c = 0; c < titlesToTranslate.length; c += CHUNK_SIZE) {
      chunks.push(titlesToTranslate.slice(c, c + CHUNK_SIZE));
    }
    await Promise.allSettled(chunks.map(async (chunk) => {
      try {
        const joined = chunk.map(item => item.title.replace(/\r?\n/g, " ")).join("\n");
        const translatedBlock = await translateGoogleSingle(joined, "auto", "ar");
        const lines = String(translatedBlock || "").split(/\r?\n/).map(s => s.trim());
        if (lines.length === chunk.length) {
          for (let k = 0; k < chunk.length; k++) {
            const tr = lines[k];
            const { idx, title } = chunk[k];
            if (tr && /[\u0600-\u06FF]/.test(tr)) {
              episodes[idx].title_ar = tr;
              translateCache.set(`ar_ep:${title}`, tr);
            }
          }
          return;
        }
      } catch {}
      await Promise.allSettled(chunk.map(async ({ idx, title }) => {
        try {
          const tr = await translateGoogleSingle(title, "auto", "ar");
          if (tr && /[\u0600-\u06FF]/.test(tr)) {
            episodes[idx].title_ar = tr;
            translateCache.set(`ar_ep:${title}`, tr);
          }
        } catch {}
      }));
    }));
  }

  // 4. Normalize Arabic title and fallback
  for (let i = 0; i < episodes.length; i++) {
    const epNum = Number(episodes[i]?.episode || episodes[i]?.mal_id || i + 1);
    const ar = String(episodes[i]?.title_ar || "").trim();
    if (ar && /[\u0600-\u06FF]/.test(ar)) {
      episodes[i].title = ar;
      episodes[i].title_ar = ar;
      episodes[i].title_romanji = "";
    } else {
      const fallbackAr = `الحلقة ${epNum}`;
      episodes[i].title_ar = fallbackAr;
      episodes[i].title = fallbackAr;
      episodes[i].title_romanji = "";
    }
  }

  // 5. Persist the titles permanently in database & disk store for all users!
  if (malId > 0 || anilistId > 0) {
    savePersistentArabicTitles(malId, anilistId, page, episodes).catch(() => {});
  }
}

router.get("/anime/episode-titles", async (req, res) => {
  const malId = Number.parseInt(String(req.query.malId || "0"), 10);
  const anilistId = Number.parseInt(String(req.query.anilistId || "0"), 10);
  const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
  const titleParam = String(req.query.title || "").trim();
  if ((!Number.isFinite(malId) || malId <= 0) && (!Number.isFinite(anilistId) || anilistId <= 0)) {
    res.status(400).json({ episodes: [], total: 0, page });
    return;
  }

  const key = `v8:${malId || 0}:${anilistId || 0}:${page}`;
  const cached = _jikanEpisodeCache.get(key);
  if (cached && Date.now() - cached.ts < JIKAN_EPISODE_CACHE_TTL) {
    // Re-apply arc ranges on cache hits so a transient AniList failure during
    // the first fill does not hide the badge for the whole cache TTL.
    if (Array.isArray(cached.payload?.episodes)) {
      await applyMangaArcChapters(cached.payload.episodes, anilistId);
    }
    res.json(cached.payload);
    return;
  }

  let payload: any = null;

  const aniListChaptersPromise = fetchAniListExplicitMangaChapters(anilistId).catch(() => new Map<number, number[]>());

  // 1) Primary fast catalog: api.ani.zip (works reliably in <200ms with built-in Arabic/English titles & episode thumbnails)
  try {
    const aniZip = await fetchAniZipMappings(malId, anilistId);
    if (aniZip?.episodes && typeof aniZip.episodes === "object") {
      const allNumericEps: Array<{ epNum: number; raw: any }> = [];
      for (const [epKey, epVal] of Object.entries(aniZip.episodes)) {
        if (!/^\d+$/.test(epKey)) continue;
        const epNum = Number.parseInt(epKey, 10);
        if (epNum > 0 && epVal && typeof epVal === "object") {
          allNumericEps.push({ epNum, raw: epVal });
        }
      }
      allNumericEps.sort((a, b) => a.epNum - b.epNum);

      if (allNumericEps.length > 0) {
        const startEp = (page - 1) * 100 + 1;
        const endEp = page * 100;
        const pageSlice = allNumericEps.filter(item => item.epNum >= startEp && item.epNum <= endEp);

        const candidateTitles: string[] = [];
        if (titleParam) candidateTitles.push(titleParam);
        if (aniZip?.titles) {
          if (aniZip.titles.en) candidateTitles.push(aniZip.titles.en);
          if (aniZip.titles["x-jat"]) candidateTitles.push(aniZip.titles["x-jat"]);
          if (aniZip.titles.ja) candidateTitles.push(aniZip.titles.ja);
        }
        if (aniZip?.mappings?.animeplanet_id) {
          candidateTitles.push(String(aniZip.mappings.animeplanet_id).replace(/-/g, " "));
        }
        const fillerData = await getAnimeFillerData(candidateTitles, malId).catch(() => null);

        const episodes = pageSlice.map(({ epNum, raw }) => {
          const tObj = (raw?.title && typeof raw.title === "object") ? raw.title : {};
          const rawAr = typeof tObj.ar === "string" && /[\u0600-\u06FF]/.test(tObj.ar) && !isGenericPlaceholderEpisodeTitle(tObj.ar)
            ? tObj.ar.trim()
            : "";
          const rawEn = String(tObj.en || tObj["x-jat"] || tObj.ja || "").trim();
          const cleanEn = isGenericPlaceholderEpisodeTitle(rawEn) ? "" : rawEn;
          const rawRomaji = String(tObj["x-jat"] || tObj.en || tObj.ja || "").trim();
          const cleanRomaji = isGenericPlaceholderEpisodeTitle(rawRomaji) ? "" : rawRomaji;
          const img = typeof raw?.image === "string" && raw.image.startsWith("http") ? raw.image : undefined;
          const isFiller = Boolean(fillerData?.fillerEpisodes?.has(epNum) || raw?.filler);
          return {
            mal_id: epNum,
            episode_id: epNum,
            episode: epNum,
            title: cleanEn || cleanRomaji || rawAr || `Episode ${epNum}`,
            title_ar: rawAr || "",
            title_en: cleanEn || cleanRomaji || "",
            title_romanji: cleanRomaji || cleanEn || "",
            mangaChapters: extractExplicitMangaChapters(cleanEn, cleanRomaji, rawAr),
            aired: raw?.airDateUtc || raw?.airDate || null,
            filler: isFiller,
            recap: Boolean(raw?.recap),
            images: img ? { jpg: { image_url: img } } : undefined,
          };
        });

        await populateArabicEpisodeTitles(episodes, malId, anilistId, page);
        const aniListChapters = await aniListChaptersPromise;
        for (const ep of episodes) {
          if (!Array.isArray(ep.mangaChapters) || !ep.mangaChapters.length) {
            ep.mangaChapters = aniListChapters.get(Number(ep.episode || ep.mal_id || 0))
              || extractExplicitMangaChapters(ep.title_ar, ep.title_en, ep.title_romanji);
          }
        }

        await applyMangaArcChapters(episodes, anilistId);

        const now = Date.now();
        const airedEpisode = allNumericEps.reduce((max, { epNum, raw }) => {
          const airedStr = raw?.airDateUtc || raw?.airDate;
          const airedAt = airedStr ? Date.parse(String(airedStr)) : NaN;
          return epNum > 0 && Number.isFinite(airedAt) && airedAt <= now ? Math.max(max, epNum) : max;
        }, 0);
        const episodeFloor = allNumericEps[allNumericEps.length - 1]?.epNum || 0;
        const resolvedAniListId = anilistId > 0 ? anilistId : Number(aniZip?.mappings?.anilist_id || 0);
        const [latestEpisode, anilistAiredEpisode] = await Promise.all([
          resolvedAniListId > 0 ? getAnsLayerLatestEpisode(resolvedAniListId) : Promise.resolve(0),
          resolvedAniListId > 0 ? getAniListAiredEpisode(resolvedAniListId) : Promise.resolve(0),
        ]);
        const releasedTotal = Math.max(airedEpisode, latestEpisode, anilistAiredEpisode);
        const total = Math.max(
          Number(aniZip?.episodeCount || 0),
          episodeFloor,
          latestEpisode,
          anilistAiredEpisode,
        );
        payload = { episodes, total, releasedTotal, latestEpisode, anilistAiredEpisode, page };
      }
    }
  } catch {}

  // 2) Secondary fallback: Jikan (short timeout so it never stalls the request if Jikan is unreachable)
  for (let attempt = 0; attempt < 2 && !payload && malId > 0; attempt++) {
    try {
      const upstream = await fetch(
        `https://api.jikan.moe/v4/anime/${malId}/episodes?page=${page}`,
        { headers: { ...BASE_HDRS, Accept: "application/json" }, signal: AbortSignal.timeout(2500) },
      );
      if (upstream.ok) {
        const body = await upstream.json() as any;
        const candidateTitles: string[] = [];
        if (titleParam) candidateTitles.push(titleParam);
        const fillerData = await getAnimeFillerData(candidateTitles, malId).catch(() => null);

        const episodes = (Array.isArray(body?.data) ? body.data : []).map((item: any) => {
          const epNum = Number(item?.mal_id || item?.episode || 0);
          const isFiller = Boolean(fillerData?.fillerEpisodes?.has(epNum) || item?.filler === true);
          return {
            ...item,
            mangaChapters: extractExplicitMangaChapters(item?.title, item?.title_romanji, item?.title_japanese),
            filler: isFiller,
          };
        });
        if (page > 1 && episodes.length === 0 && attempt === 0) {
          await new Promise(resolve => setTimeout(resolve, 400));
          continue;
        }
        await populateArabicEpisodeTitles(episodes, malId, anilistId, page);
        const aniListChapters = await aniListChaptersPromise;
        for (const ep of episodes) {
          if (!Array.isArray(ep.mangaChapters) || !ep.mangaChapters.length) {
            ep.mangaChapters = aniListChapters.get(Number(ep.episode || ep.mal_id || 0))
              || extractExplicitMangaChapters(ep.title_ar, ep.title_en, ep.title_romanji, ep.title);
          }
        }

        await applyMangaArcChapters(episodes, anilistId);

        const paginationTotal = Number(body?.pagination?.items?.total || 0);
        const pageFloor = (page - 1) * 100 + episodes.length;
        const episodeFloor = episodes.reduce((max: number, item: any) => {
          const n = Number(item?.mal_id || item?.episode || 0);
          return Number.isFinite(n) && n > max ? n : max;
        }, 0);
        const latestEpisode = anilistId > 0
          ? await getAnsLayerLatestEpisode(anilistId)
          : 0;
        const anilistAiredEpisode = anilistId > 0
          ? await getAniListAiredEpisode(anilistId)
          : 0;
        const now = Date.now();
        const airedEpisode = episodes.reduce((max: number, item: any) => {
          const n = Number(item?.mal_id || item?.episode || 0);
          const airedValue = typeof item?.aired === "string"
            ? item.aired
            : item?.aired?.from;
          const airedAt = airedValue ? Date.parse(String(airedValue)) : NaN;
          return n > 0 && Number.isFinite(airedAt) && airedAt <= now ? Math.max(max, n) : max;
        }, 0);
        const releasedTotal = Math.max(airedEpisode, latestEpisode, anilistAiredEpisode);
        const total = Math.max(
          paginationTotal,
          pageFloor,
          episodeFloor,
          latestEpisode,
          anilistAiredEpisode,
        );
        payload = { episodes, total, releasedTotal, latestEpisode, anilistAiredEpisode, page };
        break;
      }
    } catch {}
  }

  const result = payload || { episodes: [], total: 0, latestEpisode: 0, page };
  if (payload && payload.episodes?.length) {
    _jikanEpisodeCache.set(key, { ts: Date.now(), payload });
  }
  res.json(result);
});

router.get("/anime/episode-title", async (req, res) => {
  const anilistId = Number.parseInt(String(req.query.anilistId || "0"), 10);
  const malIdParam = Number.parseInt(String(req.query.malId || "0"), 10);
  const ep = Math.max(1, Number.parseInt(String(req.query.ep || "1"), 10) || 1);
  const textParam = String(req.query.title || "").trim();

  let originalTitle = isGenericPlaceholderEpisodeTitle(textParam) ? "" : textParam;
  let titleAr = "";

  if (originalTitle && /[\u0600-\u06FF]/.test(originalTitle)) {
    titleAr = originalTitle;
  } else if (originalTitle) {
    const cacheKey = `ar_ep:${originalTitle}`;
    if (translateCache.has(cacheKey)) {
      titleAr = translateCache.get(cacheKey) || "";
    } else {
      try {
        const tr = await translateGoogleSingle(originalTitle, "auto", "ar");
        if (tr && /[\u0600-\u06FF]/.test(tr)) {
          titleAr = tr;
          translateCache.set(cacheKey, tr);
        }
      } catch {}
    }
  }

  if (!titleAr && (anilistId > 0 || malIdParam > 0)) {
    try {
      // 1) Try api.ani.zip directly by malId or anilistId (fast <200ms)
      const aniZip = await fetchAniZipMappings(malIdParam, anilistId);
      const epRaw = aniZip?.episodes?.[String(ep)];
      if (epRaw && typeof epRaw === "object") {
        const tObj = (epRaw.title && typeof epRaw.title === "object") ? epRaw.title : {};
        const rawAr = typeof tObj.ar === "string" && /[\u0600-\u06FF]/.test(tObj.ar) && !isGenericPlaceholderEpisodeTitle(tObj.ar)
          ? tObj.ar.trim()
          : "";
        const rawEn = String(tObj.en || tObj["x-jat"] || tObj.ja || "").trim();
        const cleanEn = isGenericPlaceholderEpisodeTitle(rawEn) ? "" : rawEn;
        if (!originalTitle && cleanEn) originalTitle = cleanEn;
        if (rawAr) {
          titleAr = rawAr;
        } else if (cleanEn) {
          const cacheKey = `ar_ep:${cleanEn}`;
          if (translateCache.has(cacheKey)) {
            titleAr = translateCache.get(cacheKey) || "";
          } else {
            const tr = await translateGoogleSingle(cleanEn, "auto", "ar");
            if (tr && /[\u0600-\u06FF]/.test(tr)) {
              titleAr = tr;
              translateCache.set(cacheKey, tr);
            }
          }
        }
      }

      // 2) Fallback to Jikan cache / Jikan API if ani.zip didn't have the episode
      if (!titleAr) {
        let resolvedMalId = malIdParam || Number(aniZip?.mappings?.mal_id || 0);
        if (!resolvedMalId && anilistId > 0) {
          const query = `query ($id: Int) { Media(id: $id, type: ANIME) { idMal } }`;
          const r = await fetch("https://graphql.anilist.co", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ query, variables: { id: anilistId } }),
            signal: AbortSignal.timeout(3000),
          });
          if (r.ok) {
            const data = await r.json() as any;
            resolvedMalId = Number(data?.data?.Media?.idMal || 0);
          }
        }
        if (resolvedMalId > 0) {
          const page = Math.floor((ep - 1) / 100) + 1;
          const key = `${resolvedMalId}:${anilistId || 0}:${page}`;
          let epList = _jikanEpisodeCache.get(key)?.payload?.episodes;
          if (!epList) {
            const up = await fetch(
              `https://api.jikan.moe/v4/anime/${resolvedMalId}/episodes?page=${page}`,
              { headers: { ...BASE_HDRS, Accept: "application/json" }, signal: AbortSignal.timeout(2500) },
            );
            if (up.ok) {
              const body = await up.json() as any;
              epList = Array.isArray(body?.data) ? body.data : [];
            }
          }
          const epObj = (epList || []).find((it: any) => Number(it?.mal_id || it?.episode) === ep);
          if (epObj) {
            const cand = String(epObj.title || epObj.title_romanji || "").trim();
            if (!isGenericPlaceholderEpisodeTitle(cand)) {
              originalTitle = cand;
            }
            if (epObj.title_ar) {
              titleAr = epObj.title_ar;
            } else if (originalTitle) {
              const cacheKey = `ar_ep:${originalTitle}`;
              if (translateCache.has(cacheKey)) {
                titleAr = translateCache.get(cacheKey) || "";
              } else {
                const tr = await translateGoogleSingle(originalTitle, "auto", "ar");
                if (tr && /[\u0600-\u06FF]/.test(tr)) {
                  titleAr = tr;
                  translateCache.set(cacheKey, tr);
                }
              }
            }
          }
        }
      }
    } catch {}
  }

  res.json({ episode: ep, title: originalTitle, titleAr: titleAr || "" });
});

export default router;
