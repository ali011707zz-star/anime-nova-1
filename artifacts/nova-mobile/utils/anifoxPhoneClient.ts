/**
 * Phone-direct ANIFOX (FX) provider for Anime NOVA v1.0.11 (0% VPS video load).
 *
 * - Availability check: queries ONLY lightweight catalog JSON metadata (~1KB)
 *   and reports real playable qualities without scraping any video host.
 * - On-tap resolution: extracts ONLY the tapped quality directly on the user's
 *   phone, racing the top 2 fastest supported hosts (direct MP4 -> mp4upload ->
 *   archive.org -> mediafire -> uqload) and returning primary + backup mirrors.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getBaseUrl } from "./api";
import {
  ANIFOX_SITE_KEY,
  buildAnifoxSearchQueries,
  pickBestAnifoxCatalogTitle,
  extractAvailableAnifoxQualities,
  rankAnifoxServersForQuality,
  parseMp4UploadDirectUrl,
  parseMediafireKey,
  parseMediafireDirectUrl,
  parseUqloadDirectUrl,
  type AnifoxCatalogServerRow,
  type AnifoxCatalogTitleRow,
  type AnifoxQualityKey,
  type RankedAnifoxServer,
} from "./anifoxPhoneLogic.mjs";

export { ANIFOX_SITE_KEY, type AnifoxQualityKey };

const TITLE_MAP_STORAGE_KEY = "@nova_anifox_title_map_v1";
const TITLE_MAP_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TITLE_MAP_MAX_ENTRIES = 160;
const EPISODE_CACHE_TTL_MS = 10 * 60 * 1000;
const DIRECT_URL_CACHE_TTL_MS = 12 * 60 * 1000;
const MISS_CACHE_TTL_MS = 3 * 60 * 1000;

const PHONE_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

export interface AnifoxPhoneProbeParams {
  title: string;
  english?: string;
  titles?: string[];
  format?: string;
  year?: string | number;
  epNum: number;
  signal?: AbortSignal;
}

export interface AnifoxPhoneProbeResult {
  providerTitleId: string;
  availableQualities: Partial<Record<AnifoxQualityKey, number>>;
}

export interface AnifoxPhoneResolvedSource {
  url: string;
  quality: AnifoxQualityKey;
  directType: "mp4" | "hls";
  headers?: Record<string, string>;
  name: string;
  label: string;
  hostType: string;
  embedUrl: string;
}

export interface AnifoxPhoneResolveResult {
  primary: AnifoxPhoneResolvedSource;
  fallbacks: AnifoxPhoneResolvedSource[];
}

interface StoredTitleEntry {
  providerTitleId: string | null;
  ts: number;
}

interface EpisodeCacheEntry {
  providerTitleId: string;
  servers: AnifoxCatalogServerRow[];
  ts: number;
}

interface DirectCacheEntry {
  resolved: AnifoxPhoneResolvedSource | null;
  ts: number;
}

let titleMapMemory: Record<string, StoredTitleEntry> | null = null;
const episodeServersCache = new Map<string, EpisodeCacheEntry>();
const episodeInFlight = new Map<string, Promise<EpisodeCacheEntry | null>>();
const directUrlCache = new Map<string, DirectCacheEntry>();

function combineSignals(parent?: AbortSignal, timeoutMs = 6000): { signal: AbortSignal; cleanup: () => void } {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onParentAbort = () => ctrl.abort();
  if (parent) {
    if (parent.aborted) ctrl.abort();
    else parent.addEventListener("abort", onParentAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (parent) parent.removeEventListener("abort", onParentAbort);
    },
  };
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, parentSignal?: AbortSignal): Promise<Response> {
  const { signal, cleanup } = combineSignals(parentSignal, timeoutMs);
  try {
    return await fetch(url, { ...init, signal });
  } finally {
    cleanup();
  }
}

async function loadTitleMap(): Promise<Record<string, StoredTitleEntry>> {
  if (titleMapMemory) return titleMapMemory;
  try {
    const raw = await AsyncStorage.getItem(TITLE_MAP_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    titleMapMemory = parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    titleMapMemory = {};
  }
  return titleMapMemory!;
}

async function saveTitleMapEntry(cacheKey: string, providerTitleId: string | null): Promise<void> {
  const map = await loadTitleMap();
  map[cacheKey] = { providerTitleId, ts: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > TITLE_MAP_MAX_ENTRIES) {
    keys
      .sort((a, b) => (map[a]?.ts || 0) - (map[b]?.ts || 0))
      .slice(0, keys.length - TITLE_MAP_MAX_ENTRIES)
      .forEach((k) => { delete map[k]; });
  }
  AsyncStorage.setItem(TITLE_MAP_STORAGE_KEY, JSON.stringify(map)).catch(() => {});
}

function makeTitleCacheKey(params: Pick<AnifoxPhoneProbeParams, "title" | "english" | "format" | "year">): string {
  return `${(params.title || "").toLowerCase().trim()}|${(params.english || "").toLowerCase().trim()}|${String(params.format || "").toUpperCase()}|${params.year || ""}`;
}

async function resolveAnifoxTitleId(params: AnifoxPhoneProbeParams): Promise<string | null> {
  const cacheKey = makeTitleCacheKey(params);
  const map = await loadTitleMap();
  const cached = map[cacheKey];
  if (cached) {
    const ttl = cached.providerTitleId ? TITLE_MAP_TTL_MS : MISS_CACHE_TTL_MS;
    if (Date.now() - cached.ts < ttl) return cached.providerTitleId;
  }

  const queries = buildAnifoxSearchQueries(params);
  if (!queries.length) return null;

  const base = getBaseUrl().replace(/\/+$/, "");
  const allCandidates = new Map<string, AnifoxCatalogTitleRow>();

  // Try top 2 distinct queries in parallel first (e.g. Romaji + English), fast ~400ms
  const firstBatch = queries.slice(0, 2);
  const fetchQuery = async (q: string) => {
    try {
      const res = await fetchWithTimeout(
        `${base}/api/source-catalog/titles?provider=anifox&q=${encodeURIComponent(q)}&limit=12`,
        { headers: { Accept: "application/json" } },
        5500,
        params.signal,
      );
      if (!res.ok) return;
      const json = (await res.json().catch(() => null)) as { results?: AnifoxCatalogTitleRow[] } | null;
      const rows = Array.isArray(json?.results) ? json.results : [];
      for (const r of rows) {
        if (r?.provider_title_id) allCandidates.set(String(r.provider_title_id), r);
      }
    } catch {
      /* ignore individual query failure */
    }
  };

  await Promise.all(firstBatch.map(fetchQuery));
  let picked = pickBestAnifoxCatalogTitle([...allCandidates.values()], params);

  if (!picked && queries.length > 2 && !params.signal?.aborted) {
    await Promise.all(queries.slice(2, 4).map(fetchQuery));
    picked = pickBestAnifoxCatalogTitle([...allCandidates.values()], params);
  }

  const providerTitleId = picked?.row?.provider_title_id ? String(picked.row.provider_title_id) : null;
  if (!params.signal?.aborted) {
    void saveTitleMapEntry(cacheKey, providerTitleId);
  }
  return providerTitleId;
}

async function fetchAnifoxEpisodeServers(params: AnifoxPhoneProbeParams): Promise<EpisodeCacheEntry | null> {
  const titleKey = makeTitleCacheKey(params);
  const epKey = `${titleKey}#${params.epNum}`;
  const cached = episodeServersCache.get(epKey);
  if (cached && Date.now() - cached.ts < EPISODE_CACHE_TTL_MS) return cached;

  const active = episodeInFlight.get(epKey);
  if (active) return active;

  const task = (async (): Promise<EpisodeCacheEntry | null> => {
    const providerTitleId = await resolveAnifoxTitleId(params);
    if (!providerTitleId || params.signal?.aborted) return null;

    const base = getBaseUrl().replace(/\/+$/, "");
    const res = await fetchWithTimeout(
      `${base}/api/source-catalog/lookup?provider=anifox&providerTitleId=${encodeURIComponent(providerTitleId)}&episode=${encodeURIComponent(String(params.epNum))}`,
      { headers: { Accept: "application/json" } },
      6500,
      params.signal,
    );
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as { servers?: AnifoxCatalogServerRow[] } | null;
    const servers: AnifoxCatalogServerRow[] = Array.isArray(json?.servers) ? json.servers : [];
    const entry: EpisodeCacheEntry = { providerTitleId, servers, ts: Date.now() };
    episodeServersCache.set(epKey, entry);
    return entry;
  })().catch(() => null);

  episodeInFlight.set(epKey, task);
  try {
    return await task;
  } finally {
    if (episodeInFlight.get(epKey) === task) episodeInFlight.delete(epKey);
  }
}

function isPlayableMediaResponse(res: Response): boolean {
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  return (
    (res.status === 200 || res.status === 206) &&
    !ct.includes("text/html") &&
    !ct.includes("application/json")
  );
}

async function probeDirectStream(url: string, headers: Record<string, string> | undefined, signal?: AbortSignal): Promise<boolean> {
  const reqHeaders: Record<string, string> = {
    "User-Agent": PHONE_UA,
    ...(headers || {}),
  };
  try {
    // HEAD first: zero video bytes buffered in React Native fetch memory
    const headRes = await fetchWithTimeout(
      url,
      { method: "HEAD", headers: reqHeaders, redirect: "follow" },
      4000,
      signal,
    );
    if (isPlayableMediaResponse(headRes)) return true;
    // Some hosts (e.g. certain direct MP4 CDNs) reject HEAD with 403/405/501 — fall back to tiny Range GET
    if (headRes.status !== 403 && headRes.status !== 405 && headRes.status !== 501) {
      return false;
    }
  } catch {
    if (signal?.aborted) return false;
  }

  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: { ...reqHeaders, Range: "bytes=0-1023" },
        redirect: "follow",
      },
      4500,
      signal,
    );
    const ok = isPlayableMediaResponse(res);
    try { (res as { body?: { cancel?: () => void } }).body?.cancel?.(); } catch {}
    return ok;
  } catch {
    return false;
  }
}

async function extractRankedServerOnPhone(
  server: RankedAnifoxServer,
  signal?: AbortSignal,
): Promise<AnifoxPhoneResolvedSource | null> {
  const cacheKey = `${server.url}|${server.quality}`;
  const cached = directUrlCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < DIRECT_URL_CACHE_TTL_MS) {
    return cached.resolved;
  }

  let directUrl: string | null = null;
  let directType: "mp4" | "hls" = "mp4";
  let headers: Record<string, string> | undefined;

  try {
    if (server.hostType === "direct_mp4") {
      directUrl = server.url;
      if (server.url.includes("sanime.net")) {
        headers = { Referer: "https://app.sanime.net/", "User-Agent": PHONE_UA };
      }
      if (!(await probeDirectStream(directUrl, headers, signal))) directUrl = null;
    } else if (server.hostType === "archive") {
      directUrl = server.url;
      headers = { Referer: "https://archive.org/", "User-Agent": PHONE_UA };
      if (!(await probeDirectStream(directUrl, headers, signal))) directUrl = null;
    } else if (server.hostType === "mp4upload") {
      const r = await fetchWithTimeout(
        server.url,
        { headers: { "User-Agent": PHONE_UA, Referer: "https://www.mp4upload.com/" } },
        5000,
        signal,
      );
      if (r.ok) {
        const html = await r.text();
        const mp4 = parseMp4UploadDirectUrl(html);
        if (mp4) {
          headers = { Referer: "https://www.mp4upload.com/", "User-Agent": PHONE_UA };
          if (await probeDirectStream(mp4, headers, signal)) directUrl = mp4;
        }
      }
    } else if (server.hostType === "mediafire") {
      const key = parseMediafireKey(server.url);
      if (key) {
        try {
          const apiRes = await fetchWithTimeout(
            `https://www.mediafire.com/api/1.5/file/get_links.php?quick_key=${encodeURIComponent(key)}&response_format=json`,
            { headers: { "User-Agent": PHONE_UA, Accept: "application/json" } },
            4500,
            signal,
          );
          if (apiRes.ok) {
            const j = (await apiRes.json().catch(() => null)) as { response?: { links?: Array<{ normal_download?: string; download?: string }> } } | null;
            const dl = j?.response?.links?.[0]?.normal_download || j?.response?.links?.[0]?.download;
            if (typeof dl === "string" && dl.startsWith("http") && !dl.includes("mediafire.com/file")) {
              directUrl = dl;
            }
          }
        } catch {}
      }
      if (!directUrl && !signal?.aborted) {
        const r = await fetchWithTimeout(
          server.url,
          { headers: { "User-Agent": PHONE_UA } },
          5000,
          signal,
        );
        if (r.ok) {
          directUrl = parseMediafireDirectUrl(await r.text());
        }
      }
      if (directUrl) {
        headers = { Referer: "https://www.mediafire.com/", "User-Agent": PHONE_UA };
        if (!(await probeDirectStream(directUrl, headers, signal))) directUrl = null;
      }
    } else if (server.hostType === "uqload") {
      const r = await fetchWithTimeout(
        server.url,
        { headers: { "User-Agent": PHONE_UA, Referer: "https://uqload.is/" } },
        5000,
        signal,
      );
      if (r.ok) {
        const src = parseUqloadDirectUrl(await r.text());
        if (src) {
          directType = src.toLowerCase().includes(".m3u8") ? "hls" : "mp4";
          headers = { Referer: "https://uqload.is/", "User-Agent": PHONE_UA };
          if (await probeDirectStream(src, headers, signal)) directUrl = src;
        }
      }
    }
  } catch {
    directUrl = null;
  }

  const resolved: AnifoxPhoneResolvedSource | null = directUrl
    ? {
        url: directUrl,
        quality: server.quality,
        directType,
        headers,
        name: `FX · ${server.quality}`,
        label: `FX · ${server.quality}`,
        hostType: server.hostType,
        embedUrl: server.url,
      }
    : null;

  if (!signal?.aborted) {
    directUrlCache.set(cacheKey, { resolved, ts: Date.now() });
  }
  return resolved;
}

/**
 * Stage 1 (Availability): Fast metadata-only lookup (~0.5–1.3s, 0 video scraping).
 */
export async function probeAnifoxAvailabilityOnPhone(
  params: AnifoxPhoneProbeParams,
): Promise<AnifoxPhoneProbeResult | null> {
  try {
    const entry = await fetchAnifoxEpisodeServers(params);
    if (!entry || !entry.servers.length) return null;
    const availableQualities = extractAvailableAnifoxQualities(entry.servers);
    if (Object.keys(availableQualities).length === 0) return null;
    return {
      providerTitleId: entry.providerTitleId,
      availableQualities,
    };
  } catch {
    return null;
  }
}

/**
 * Stage 3 (On-Tap Playback / Download): Resolves ONLY the tapped quality directly
 * on the phone, racing the top 2 fastest hosts in parallel for near-instant start.
 */
export async function resolveAnifoxOnPhone(
  params: AnifoxPhoneProbeParams & {
    preferredQuality?: AnifoxQualityKey;
    excludeUrls?: string[];
  },
): Promise<AnifoxPhoneResolveResult | null> {
  const entry = await fetchAnifoxEpisodeServers(params);
  if (!entry || !entry.servers.length) return null;

  const excluded = new Set(params.excludeUrls || []);
  const ranked = rankAnifoxServersForQuality(entry.servers, params.preferredQuality)
    .filter((s) => !excluded.has(s.url));
  if (!ranked.length) return null;

  const runFastWave = async (wave: RankedAnifoxServer[]): Promise<AnifoxPhoneResolvedSource[]> => {
    if (!wave.length) return [];
    return new Promise<AnifoxPhoneResolvedSource[]>((resolve) => {
      const results: AnifoxPhoneResolvedSource[] = [];
      let remaining = wave.length;
      let resolved = false;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = () => {
        if (resolved) return;
        resolved = true;
        if (graceTimer) clearTimeout(graceTimer);
        resolve(results);
      };

      for (const srv of wave) {
        extractRankedServerOnPhone(srv, params.signal)
          .catch(() => null)
          .then((item) => {
            if (item?.url && !excluded.has(item.url)) {
              results.push(item);
              // Start playback almost immediately after first working mirror; give sibling 250ms to join fallbacks
              if (!graceTimer && remaining > 1) {
                graceTimer = setTimeout(finish, 250);
              }
            }
          })
          .finally(() => {
            remaining -= 1;
            if (remaining <= 0) finish();
          });
      }
    });
  };

  // Wave 1: True fast-first race on top 2 hosts (never blocked by a slow sibling mirror)
  const working = await runFastWave(ranked.slice(0, 2));

  // Wave 2: Only if wave 1 found nothing, race next 2 backup mirrors
  if (working.length === 0 && ranked.length > 2 && !params.signal?.aborted) {
    working.push(...(await runFastWave(ranked.slice(2, 4))));
  }

  if (!working.length) return null;
  return {
    primary: working[0],
    fallbacks: working.slice(1),
  };
}
