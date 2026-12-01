import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { getArabicAnimeTitleById } from "./arabicAnimeTitles.js";
import {
  ANIME_RIFT_APP_VERSION,
  ANIME_RIFT_CLIENT_UA,
  ANIME_RIFT_GATEWAYS,
  buildRiftAniListSearchCandidates,
  formatRiftDeviceTimezone,
  normalizeRiftTitleForDedup,
  parseRiftArabicSubSources,
  parseRiftHomeContentLatest,
  pickBestAniListMatchForRift,
  type ParsedRiftHomeItem,
} from "./animeRiftLatestLogic.mjs";

const RIFT_CACHE_DIR = "/opt/nova-cache";
const RIFT_DEVICE_CACHE_PATH = `${RIFT_CACHE_DIR}/animerift-device-v2.json`;
const RIFT_LATEST_CACHE_PATH = `${RIFT_CACHE_DIR}/animerift-latest.json`;
const RIFT_LATEST_TTL_MS = 2 * 60_000;
const RIFT_DISK_MAX_AGE_MS = 24 * 60 * 60_000;
const RIFT_REQUEST_TIMEOUT_MS = 9_000;
const RIFT_MIN_GAP_MS = 220;
const ANILIST_META_TTL_MS = 12 * 60 * 60_000;
const ANILIST_MISS_TTL_MS = 10 * 60_000;
const RIFT_EP_CHECK_TTL_MS = 4 * 60_000;

interface RiftServerDeviceState {
  firebaseId: string;
  deviceId: string;
  registered: boolean;
  gatewayIndex: number;
  cooldownUntil: number;
}

interface AniListCachedEntry {
  ts: number;
  ttl: number;
  id: number | null;
  romaji: string;
  english: string;
  native: string;
  titles: string[];
}

export interface AnimeRiftLatestRow {
  anslayerId: number;
  sourceId: number;
  animeId: number | null;
  anilistId: number | null;
  animeRiftId: string;
  name: string;
  romaji: string;
  english: string;
  native: string;
  title_ar: string;
  titleAr: string;
  titleVariants: string[];
  episode: number;
  cover: string;
  year: string;
  format: string;
  updatedAt: string | null;
  source: "anslayer";
  origin: "animerift";
}

const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function randomAlnum(length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += ALNUM.charAt(Math.floor(Math.random() * ALNUM.length));
  }
  return out;
}

function syntheticRiftSourceId(riftId: string, title: string): number {
  const hash = createHash("md5").update(`animerift:${riftId || title}`).digest().readUInt32BE(0);
  // Keep in high deterministic positive range so it never collides with AnimeSlayer IDs
  return 900_000_000 + (hash % 90_000_000);
}

let deviceStateMem: RiftServerDeviceState | null = null;
let preferCfProxy = false;
let lastRiftCallAt = 0;
let riftPaceChain: Promise<unknown> = Promise.resolve();

function paceRiftRequest<T>(fn: () => Promise<T>): Promise<T> {
  const run = async () => {
    const elapsed = Date.now() - lastRiftCallAt;
    if (elapsed < RIFT_MIN_GAP_MS) {
      await new Promise((r) => setTimeout(r, RIFT_MIN_GAP_MS - elapsed));
    }
    lastRiftCallAt = Date.now();
    return fn();
  };
  const next = riftPaceChain.then(run, run);
  riftPaceChain = next.catch(() => {});
  return next;
}

function loadDeviceState(): RiftServerDeviceState {
  if (deviceStateMem) return deviceStateMem;
  try {
    const raw = readFileSync(RIFT_DEVICE_CACHE_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<RiftServerDeviceState>;
    if (parsed.firebaseId && parsed.deviceId) {
      deviceStateMem = {
        firebaseId: String(parsed.firebaseId),
        deviceId: String(parsed.deviceId),
        registered: Boolean(parsed.registered),
        gatewayIndex: parsed.gatewayIndex === 1 ? 1 : 0,
        cooldownUntil: Number(parsed.cooldownUntil) || 0,
      };
      return deviceStateMem;
    }
  } catch {}
  const firebaseId = randomAlnum(22);
  const fresh: RiftServerDeviceState = {
    firebaseId,
    deviceId: `${firebaseId}:APA91b${randomAlnum(40)}`,
    registered: false,
    gatewayIndex: 0,
    cooldownUntil: 0,
  };
  deviceStateMem = fresh;
  persistDeviceState(fresh);
  return fresh;
}

function persistDeviceState(state: RiftServerDeviceState): void {
  try {
    mkdirSync(RIFT_CACHE_DIR, { recursive: true });
    const tmp = `${RIFT_DEVICE_CACHE_PATH}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), "utf8");
    renameSync(tmp, RIFT_DEVICE_CACHE_PATH);
  } catch {}
}

function buildRiftHeaders(state: RiftServerDeviceState): Record<string, string> {
  return {
    "User-Agent": ANIME_RIFT_CLIENT_UA,
    Accept: "application/json",
    "Content-Type": "application/json; charset=UTF-8",
    "x-os": "ios",
    "x-platform": "Mobile",
    "x-device-language": "ar",
    "x-installation-source": "IS_INSTALLED_FROM_APP_STORE",
    "x-device-release-version": ANIME_RIFT_APP_VERSION,
    "x-device-os-id": "18.1",
    "x-device-timezone": formatRiftDeviceTimezone(),
    "x-firebase-app-check": "null",
    "x-firebase-id": state.firebaseId,
    "x-device-id": state.deviceId,
  };
}

function getCfProxyTargets(path: string): Array<{ url: string; extraHeaders?: Record<string, string> }> {
  const cfWorker = String(process.env.CF_WORKER_URL || "").trim().replace(/\/+$/, "");
  const cfKey = String(process.env.CF_PROXY_KEY || "").trim();
  if (!cfWorker || !cfKey) return [];
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return [
    {
      url: `${cfWorker}/rift-proxy?v=4&path=${encodeURIComponent(cleanPath)}`,
      extraHeaders: { "X-Rift-Key": cfKey },
    },
  ];
}

async function rawRiftFetch(
  url: string,
  method: "GET" | "POST",
  headers: Record<string, string>,
  body?: Record<string, unknown>,
): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(RIFT_REQUEST_TIMEOUT_MS),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text };
}

async function registerRiftDeviceIfNeeded(state: RiftServerDeviceState, force = false): Promise<boolean> {
  if (state.registered && !force) return true;
  if (Date.now() < state.cooldownUntil) return false;

  const order = state.gatewayIndex === 1 ? [1, 0] : [0, 1];
  const directTargets: Array<{ url: string; gwIndex?: number; isCf?: boolean; extraHeaders?: Record<string, string> }> = order.map((idx) => ({
    url: `${ANIME_RIFT_GATEWAYS[idx]}/auth/register/device`,
    gwIndex: idx,
  }));
  const cfTargets: Array<{ url: string; gwIndex?: number; isCf?: boolean; extraHeaders?: Record<string, string> }> = getCfProxyTargets("/auth/register/device").map((t) => ({
    ...t,
    isCf: true,
  }));
  const targets = preferCfProxy ? [...cfTargets, ...directTargets] : [...directTargets, ...cfTargets];

  let sawAccessDenied = false;
  for (const target of targets) {
    try {
      const headers = { ...buildRiftHeaders(state), ...(target.extraHeaders || {}) };
      const res = await paceRiftRequest(() =>
        rawRiftFetch(target.url, "POST", headers, {
          deviceId: state.deviceId,
          current_app_version: ANIME_RIFT_APP_VERSION,
          device_os: "ios",
          device_environment: "production",
          device_info: JSON.stringify({
            model: "iPhone 15",
            brand: "Apple",
            version: "18.1",
          }),
        }),
      );
      if (res.status >= 200 && res.status < 300) {
        state.registered = true;
        if (target.gwIndex !== undefined) state.gatewayIndex = target.gwIndex;
        if (target.isCf) preferCfProxy = true;
        persistDeviceState(state);
        return true;
      }
      if (res.status === 403 && res.text.includes("ACCESS_DENIED")) {
        sawAccessDenied = true;
      }
    } catch {}
  }

  if (sawAccessDenied) {
    state.cooldownUntil = Date.now() + 60 * 60_000;
    persistDeviceState(state);
  }
  return false;
}

async function riftGatewayRequest(
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
): Promise<any | null> {
  const state = loadDeviceState();
  if (Date.now() < state.cooldownUntil) return null;
  if (!state.registered) {
    const ok = await registerRiftDeviceIfNeeded(state);
    if (!ok) return null;
  }

  const order = state.gatewayIndex === 1 ? [1, 0] : [0, 1];
  const directTargets: Array<{ url: string; gwIndex?: number; isCf?: boolean; extraHeaders?: Record<string, string> }> = order.map((idx) => ({
    url: `${ANIME_RIFT_GATEWAYS[idx]}${path}`,
    gwIndex: idx,
  }));
  const cfTargets: Array<{ url: string; gwIndex?: number; isCf?: boolean; extraHeaders?: Record<string, string> }> = getCfProxyTargets(path).map((t) => ({
    ...t,
    isCf: true,
  }));
  const targets = preferCfProxy ? [...cfTargets, ...directTargets] : [...directTargets, ...cfTargets];

  let sawAccessDenied = false;
  let retriedReg = false;

  for (const target of targets) {
    try {
      const headers = { ...buildRiftHeaders(state), ...(target.extraHeaders || {}) };
      const res = await paceRiftRequest(() => rawRiftFetch(target.url, method, headers, body));

      if (res.status >= 200 && res.status < 300 && res.json) {
        if (target.gwIndex !== undefined && state.gatewayIndex !== target.gwIndex) {
          state.gatewayIndex = target.gwIndex;
          persistDeviceState(state);
        }
        if (target.isCf) preferCfProxy = true;
        return res.json;
      }

      if (res.status === 403) {
        if (res.text.includes("ACCESS_DENIED")) {
          sawAccessDenied = true;
          continue;
        }
        if (!retriedReg) {
          retriedReg = true;
          if (String(res.text || "").includes("DEVICE_SUSPENDED")) {
            const freshFid = randomAlnum(22);
            state.firebaseId = freshFid;
            state.deviceId = `${freshFid}:APA91b${randomAlnum(40)}`;
          }
          state.registered = false;
          const reOk = await registerRiftDeviceIfNeeded(state, true);
          if (reOk) {
            const retryRes = await paceRiftRequest(() =>
              rawRiftFetch(target.url, method, { ...buildRiftHeaders(state), ...(target.extraHeaders || {}) }, body),
            );
            if (retryRes.status >= 200 && retryRes.status < 300 && retryRes.json) {
              return retryRes.json;
            }
          }
        }
      }
    } catch {}
  }

  if (sawAccessDenied) {
    state.cooldownUntil = Date.now() + 60 * 60_000;
    persistDeviceState(state);
  }
  return null;
}

const _riftAniListCache = new Map<string, AniListCachedEntry>();

async function resolveAniListMetaForRiftItem(raw: ParsedRiftHomeItem): Promise<AniListCachedEntry | null> {
  const normKey = `${normalizeRiftTitleForDedup(raw.alternativeTitle || raw.title)}|${raw.year || ""}|${raw.format || ""}`;
  const cached = _riftAniListCache.get(normKey);
  if (cached && Date.now() - cached.ts < cached.ttl) {
    return cached;
  }

  // Fast path: AniList cover URL already embeds bx<id>
  if (raw.anilistHintId && raw.anilistHintId > 0) {
    try {
      const q = `query($id:Int){Media(id:$id,type:ANIME){id title{romaji english native userPreferred} synonyms}}`;
      const res = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ query: q, variables: { id: raw.anilistHintId } }),
        signal: AbortSignal.timeout(4_500),
      });
      if (res.ok) {
        const json = await res.json() as any;
        const m = json?.data?.Media;
        const titles = [
          m?.title?.romaji,
          m?.title?.english,
          m?.title?.native,
          m?.title?.userPreferred,
          ...(Array.isArray(m?.synonyms) ? m.synonyms : []),
          raw.title,
          raw.alternativeTitle,
        ].filter((v): v is string => typeof v === "string" && v.trim().length > 1);
        const entry: AniListCachedEntry = {
          ts: Date.now(),
          ttl: ANILIST_META_TTL_MS,
          id: raw.anilistHintId,
          romaji: String(m?.title?.romaji || raw.title),
          english: String(m?.title?.english || raw.alternativeTitle || raw.title),
          native: String(m?.title?.native || ""),
          titles: Array.from(new Set(titles)),
        };
        _riftAniListCache.set(normKey, entry);
        return entry;
      }
    } catch {}
    const hintEntry: AniListCachedEntry = {
      ts: Date.now(),
      ttl: ANILIST_META_TTL_MS,
      id: raw.anilistHintId,
      romaji: raw.title,
      english: raw.alternativeTitle || raw.title,
      native: "",
      titles: Array.from(new Set([raw.title, raw.alternativeTitle].filter(Boolean))),
    };
    _riftAniListCache.set(normKey, hintEntry);
    return hintEntry;
  }

  const queries = buildRiftAniListSearchCandidates(raw.title, raw.alternativeTitle);
  const searchQuery = `query($search:String!){Page(perPage:8){media(search:$search,type:ANIME){id seasonYear startDate{year} format title{romaji english native userPreferred} synonyms}}}`;

  for (const search of queries.slice(0, 3)) {
    try {
      const res = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Origin: "https://anilist.co",
          Referer: "https://anilist.co/",
        },
        body: JSON.stringify({ query: searchQuery, variables: { search } }),
        signal: AbortSignal.timeout(4_500),
      });
      if (!res.ok) continue;
      const json = await res.json() as any;
      const media = Array.isArray(json?.data?.Page?.media) ? json.data.Page.media : [];
      const match = pickBestAniListMatchForRift(media, queries, raw.year, raw.format);
      if (!match?.id) continue;

      const titles = [
        match?.title?.romaji,
        match?.title?.english,
        match?.title?.native,
        match?.title?.userPreferred,
        ...(Array.isArray(match?.synonyms) ? match.synonyms : []),
        raw.title,
        raw.alternativeTitle,
      ].filter((v): v is string => typeof v === "string" && v.trim().length > 1);

      const entry: AniListCachedEntry = {
        ts: Date.now(),
        ttl: ANILIST_META_TTL_MS,
        id: Number(match.id),
        romaji: String(match?.title?.romaji || raw.title),
        english: String(match?.title?.english || raw.alternativeTitle || raw.title),
        native: String(match?.title?.native || ""),
        titles: Array.from(new Set(titles)),
      };
      _riftAniListCache.set(normKey, entry);
      return entry;
    } catch {}
  }

  const missEntry: AniListCachedEntry = {
    ts: Date.now(),
    ttl: ANILIST_MISS_TTL_MS,
    id: null,
    romaji: raw.title,
    english: raw.alternativeTitle || raw.title,
    native: "",
    titles: Array.from(new Set([raw.title, raw.alternativeTitle].filter(Boolean))),
  };
  _riftAniListCache.set(normKey, missEntry);
  return missEntry;
}

let _riftLatestCache: AnimeRiftLatestRow[] | null = null;
let _riftLatestTs = 0;
let _riftLatestInflight: Promise<AnimeRiftLatestRow[]> | null = null;

function readRiftDiskCache(): AnimeRiftLatestRow[] | null {
  try {
    const parsed = JSON.parse(readFileSync(RIFT_LATEST_CACHE_PATH, "utf8"));
    const age = Date.now() - Number(parsed?.ts);
    if (!Array.isArray(parsed?.items) || parsed.items.length === 0 || age < 0 || age > RIFT_DISK_MAX_AGE_MS) {
      return null;
    }
    return parsed.items;
  } catch {
    return null;
  }
}

function writeRiftDiskCache(items: AnimeRiftLatestRow[]): void {
  try {
    mkdirSync(RIFT_CACHE_DIR, { recursive: true });
    const tmp = `${RIFT_LATEST_CACHE_PATH}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ts: Date.now(), items }), "utf8");
    renameSync(tmp, RIFT_LATEST_CACHE_PATH);
  } catch {}
}

async function runLimited<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function fetchAnimeRiftLatestEpisodes(): Promise<AnimeRiftLatestRow[]> {
  if (!_riftLatestCache) {
    _riftLatestCache = readRiftDiskCache();
    if (_riftLatestCache) _riftLatestTs = 0;
  }
  if (_riftLatestCache && Date.now() - _riftLatestTs < RIFT_LATEST_TTL_MS) {
    return _riftLatestCache;
  }
  if (_riftLatestInflight) {
    return _riftLatestInflight;
  }

  _riftLatestInflight = (async () => {
    try {
      const homeJson = await riftGatewayRequest("GET", "/library/home_content");
      const rawItems = parseRiftHomeContentLatest(homeJson);
      if (!rawItems.length) {
        return _riftLatestCache || [];
      }

      const resolved = await runLimited(rawItems.slice(0, 20), 4, async (raw): Promise<AnimeRiftLatestRow> => {
        const meta = await resolveAniListMetaForRiftItem(raw);
        const animeId = meta?.id && meta.id > 0 ? meta.id : null;
        const romaji = meta?.romaji || raw.title;
        const english = meta?.english || raw.alternativeTitle || raw.title;
        const native = meta?.native || "";
        const titleVariants = Array.from(
          new Set([
            ...(meta?.titles || []),
            raw.title,
            raw.alternativeTitle,
            romaji,
            english,
          ].filter((v): v is string => typeof v === "string" && v.trim().length > 1)),
        );

        const titleAr = await getArabicAnimeTitleById(animeId || 0, {
          english,
          romaji,
          native,
          synonyms: titleVariants,
        });
        if (titleAr && /[\u0600-\u06FF]/.test(titleAr) && !titleVariants.includes(titleAr)) {
          titleVariants.push(titleAr);
        }

        const sourceId = syntheticRiftSourceId(raw.riftId, raw.title);
        return {
          anslayerId: sourceId,
          sourceId,
          animeId,
          anilistId: animeId,
          animeRiftId: raw.riftId,
          name: english || romaji || raw.title,
          romaji,
          english,
          native,
          title_ar: titleAr,
          titleAr,
          titleVariants,
          episode: raw.episode,
          cover: animeId ? (raw.cover || `https://img.anili.st/media/${animeId}`) : raw.cover,
          year: raw.year,
          format: raw.format,
          updatedAt: raw.updatedAt,
          source: "anslayer",
          origin: "animerift",
        };
      });

      if (resolved.length > 0) {
        _riftLatestCache = resolved;
        _riftLatestTs = Date.now();
        writeRiftDiskCache(resolved);
      }
      return resolved;
    } catch (e: any) {
      console.warn("[AnimeRiftLatest] fetch failed:", e?.message || String(e));
      return _riftLatestCache || [];
    } finally {
      _riftLatestInflight = null;
    }
  })();

  return _riftLatestInflight;
}

const _riftEpisodePlayableCache = new Map<string, { ts: number; playable: boolean }>();

export async function verifyAnimeRiftEpisodeArabicSubPlayable(params: {
  animeRiftId?: string;
  title?: string;
  english?: string;
  ep: number;
}): Promise<boolean> {
  const epNum = Number(params.ep);
  if (!Number.isFinite(epNum) || epNum <= 0) return false;

  let riftId = String(params.animeRiftId || "").trim();
  if (!riftId && _riftLatestCache?.length) {
    const wantedKeys = new Set(
      [params.title, params.english]
        .map((v) => normalizeRiftTitleForDedup(v))
        .filter((v) => v.length >= 2),
    );
    const hit = _riftLatestCache.find((row) =>
      [row.name, row.romaji, row.english, ...(row.titleVariants || [])]
        .some((t) => wantedKeys.has(normalizeRiftTitleForDedup(t))),
    );
    if (hit?.animeRiftId) riftId = hit.animeRiftId;
  }
  if (!riftId) return false;

  const cacheKey = `${riftId}:${epNum}`;
  const cached = _riftEpisodePlayableCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < RIFT_EP_CHECK_TTL_MS) {
    return cached.playable;
  }

  try {
    const epsJson = await riftGatewayRequest(
      "GET",
      `/library/episodes/${encodeURIComponent(riftId)}?sort_by_latest=1&with_arcs=true&with_favorites=true`,
    );
    const episodes: any[] = Array.isArray(epsJson?.items)
      ? epsJson.items
      : Array.isArray(epsJson?.episodes)
        ? epsJson.episodes
        : Array.isArray(epsJson?.data)
          ? epsJson.data
          : [];
    const matchedEp =
      episodes.find((e) => Number(e?.episode_number ?? e?.number) === epNum) ||
      (epNum === 1 && episodes.length === 1 ? episodes[0] : null);

    if (!matchedEp?._id) {
      _riftEpisodePlayableCache.set(cacheKey, { ts: Date.now(), playable: false });
      return false;
    }

    const sourcesJson = await riftGatewayRequest("POST", "/library/episode/sources", {
      episodeId: String(matchedEp._id),
    });
    const parsed = parseRiftArabicSubSources(sourcesJson);
    _riftEpisodePlayableCache.set(cacheKey, { ts: Date.now(), playable: parsed.hasArabicSub });
    return parsed.hasArabicSub;
  } catch {
    return false;
  }
}
