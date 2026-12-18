/**
 * Laroza Client for Anime Nova ("أنميشن" + "كرتون 3").
 * Hybrid Zero-VPS + Instant VPS Fallback:
 * - Uses standard fetch with a hard Promise.race timeout (never hangs on Android).
 * - Tries direct phone fetch first; if slow/blocked by ISP, seamlessly uses VPS relay.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { getBaseUrl } from "./api";
import { extractDirectStreamOnPhone } from "./directClientExtractor";
import {
  type LarozaCatalogItem,
  type LarozaClassifiedServer,
  LAROZA_BASES,
  LAROZA_MOBILE_UA,
  buildPlayerUrlCandidates,
  cleanLarozaCardTitle,
  extractMediaStreamsFromHostHtml,
  groupLarozaEpisodesToShows,
  parseLarozaCategoryItems,
  parseLarozaMetaRefreshVid,
  parseLarozaPlayServers,
  parseLarozaVideoDetail,
} from "./larozaLogic.mjs";

export type LarozaAnimationFilter = "all" | "dubbed" | "subbed";
export type LarozaCartoon3Filter = "all" | "series" | "movie";

export interface LarozaDubbedEpisode {
  number: number;
  epId: string;
  url: string;
  thumbnail?: string;
  pref?: string;
}

export interface LarozaDubbedDetail {
  vid: string;
  title: string;
  poster: string;
  description: string;
  isMovie: boolean;
  episodes: LarozaDubbedEpisode[];
}

const SECTION_TTL_MS = 5 * 60_000;
const DETAIL_TTL_MS = 20 * 60_000;
const SERVERS_TTL_MS = 3 * 60_000;

let _activeBase = LAROZA_BASES[0];

const _animCache = new Map<string, { ts: number; items: LarozaCatalogItem[]; hasNextPage: boolean }>();
const _c3Cache = new Map<string, { ts: number; items: LarozaCatalogItem[]; hasNextPage: boolean }>();
const _detailCache = new Map<string, { ts: number; detail: LarozaDubbedDetail }>();
const _serversCache = new Map<string, { ts: number; base: string; servers: LarozaClassifiedServer[] }>();

async function fetchTextWithTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<{ ok: boolean; status: number; finalUrl: string; text: string }> {
  if (outerSignal?.aborted) {
    return { ok: false, status: 0, finalUrl: url, text: "" };
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  outerSignal?.addEventListener("abort", onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const reqPromise = (async () => {
      const res = await fetch(url, {
        method: "GET",
        headers,
        redirect: "follow",
        signal: ctrl.signal,
      });
      const text = res.ok ? await res.text() : "";
      return {
        ok: res.ok && text.length > 0,
        status: res.status,
        finalUrl: res.url || url,
        text,
      };
    })();
    const timeoutPromise = new Promise<{ ok: boolean; status: number; finalUrl: string; text: string }>((resolve) => {
      timer = setTimeout(() => {
        try { ctrl.abort(); } catch {}
        resolve({ ok: false, status: 0, finalUrl: url, text: "" });
      }, timeoutMs);
    });
    return await Promise.race([reqPromise, timeoutPromise]);
  } catch {
    return { ok: false, status: 0, finalUrl: url, text: "" };
  } finally {
    if (timer) clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onAbort);
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs = 8000,
  outerSignal?: AbortSignal,
): Promise<T | null> {
  const res = await fetchTextWithTimeout(
    url,
    { Accept: "application/json" },
    timeoutMs,
    outerSignal,
  );
  if (!res.ok) return null;
  try {
    return JSON.parse(res.text) as T;
  } catch {
    return null;
  }
}

async function fetchLarozaPath(
  pathWithLeadingSlash: string,
  signal?: AbortSignal,
  timeoutMs = 3200,
): Promise<{ base: string; html: string } | null> {
  if (signal?.aborted) return null;
  const bases = [_activeBase, ...LAROZA_BASES.filter((b) => b !== _activeBase)].slice(0, 2);
  for (const base of bases) {
    if (signal?.aborted) return null;
    const url = `${base}${pathWithLeadingSlash}`;
    const res = await fetchTextWithTimeout(
      url,
      {
        "User-Agent": LAROZA_MOBILE_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
        Referer: `${base}/`,
      },
      timeoutMs,
      signal,
    );
    if (res.ok && res.text.length > 200 && !/cf-browser-verification|Just a moment\.\.\./i.test(res.text)) {
      let resolvedBase = base;
      try {
        resolvedBase = new URL(res.finalUrl || url).origin;
      } catch {}
      _activeBase = resolvedBase;
      return { base: resolvedBase, html: res.text };
    }
  }
  return null;
}

async function fetchLarozaFollowingRefresh(
  pageType: "video" | "play",
  vid: string,
  signal?: AbortSignal,
): Promise<{ base: string; html: string; vid: string } | null> {
  let currentVid = String(vid || "").trim();
  for (let hop = 0; hop < 3; hop += 1) {
    if (!currentVid || signal?.aborted) return null;
    const res = await fetchLarozaPath(`/${pageType}.php?vid=${encodeURIComponent(currentVid)}`, signal, 3500);
    if (!res) return null;
    const redirectVid = parseLarozaMetaRefreshVid(res.html);
    if (redirectVid && redirectVid !== currentVid && res.html.length < 3500) {
      currentVid = redirectVid;
      continue;
    }
    return { base: res.base, html: res.html, vid: currentVid };
  }
  return null;
}

function dedupeLarozaItems(list: LarozaCatalogItem[]): LarozaCatalogItem[] {
  const out: LarozaCatalogItem[] = [];
  const seen = new Set<string>();
  for (const it of list) {
    const key = it.seriesKey ? `${it.isMovie ? "m" : "s"}:${it.seriesKey}` : it.vid;
    if (seen.has(it.vid) || seen.has(key)) continue;
    seen.add(it.vid);
    seen.add(key);
    out.push(it);
  }
  return out;
}

/**
 * Races direct phone fetch against a delayed VPS fallback so:
 * - Unblocked phones load directly (Zero-VPS)
 * - Blocked/throttled ISPs smoothly load from VPS within ~1.5s without spinning!
 */
async function raceDirectAndVpsCatalog(
  directFn: (s: AbortSignal) => Promise<{ items: LarozaCatalogItem[]; hasNextPage: boolean }>,
  vpsUrl: string,
  outerSignal?: AbortSignal,
): Promise<{ items: LarozaCatalogItem[]; hasNextPage: boolean }> {
  const raceCtrl = new AbortController();
  const onOuter = () => raceCtrl.abort();
  outerSignal?.addEventListener("abort", onOuter, { once: true });

  let directFinishedEmpty = false;
  let vpsStarted = false;
  let wakeVps: () => void = () => {};
  const wakePromise = new Promise<void>((resolve) => {
    wakeVps = resolve;
    const t = setTimeout(resolve, 1100);
    raceCtrl.signal.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });

  const vpsPromise = (async (): Promise<{ items: LarozaCatalogItem[]; hasNextPage: boolean } | null> => {
    await wakePromise;
    if (raceCtrl.signal.aborted) return null;
    vpsStarted = true;
    const d = await fetchJsonWithTimeout<{ items?: LarozaCatalogItem[]; hasNextPage?: boolean }>(
      vpsUrl,
      7000,
      raceCtrl.signal,
    );
    if (d && Array.isArray(d.items) && d.items.length > 0) {
      return { items: d.items, hasNextPage: Boolean(d.hasNextPage) };
    }
    return null;
  })();

  const directPromise = (async (): Promise<{ items: LarozaCatalogItem[]; hasNextPage: boolean } | null> => {
    try {
      const res = await directFn(raceCtrl.signal);
      if (res.items.length > 0) return res;
      directFinishedEmpty = true;
      wakeVps();
      return null;
    } catch {
      directFinishedEmpty = true;
      wakeVps();
      return null;
    }
  })();

  try {
    const first = await Promise.race([
      directPromise.then((r) => (r && r.items.length > 0 ? { tag: "direct" as const, res: r } : null)),
      vpsPromise.then((r) => (r && r.items.length > 0 ? { tag: "vps" as const, res: r } : null)),
    ]);
    if (first?.res?.items.length) {
      raceCtrl.abort();
      return first.res;
    }
    const [dRes, vRes] = await Promise.all([directPromise, vpsPromise]);
    if (dRes && dRes.items.length > 0) return dRes;
    if (vRes && vRes.items.length > 0) return vRes;
    if (directFinishedEmpty && !vpsStarted) {
      const finalVps = await fetchJsonWithTimeout<{ items?: LarozaCatalogItem[]; hasNextPage?: boolean }>(
        vpsUrl,
        7000,
        outerSignal,
      );
      if (finalVps && Array.isArray(finalVps.items)) {
        return { items: finalVps.items, hasNextPage: Boolean(finalVps.hasNextPage) };
      }
    }
    return { items: [], hasNextPage: false };
  } finally {
    outerSignal?.removeEventListener("abort", onOuter);
  }
}


// Full-catalog aggregation (mirrors the VPS route): animation is ~313
// movies and cartoon3 ~45 shows, so fetch every source page once and show
// the real total instead of a first-page count that looks truncated.
// Returns null when any page fails, so the VPS fallback wins over a
// partial direct result.
async function fetchLarozaAllPages(
  makePath: (page: number) => string,
  sectionSlug: string,
  signal: AbortSignal,
  maxPages = 40,
): Promise<LarozaCatalogItem[] | null> {
  const pages: LarozaCatalogItem[][] = [];
  for (let start = 1; start <= maxPages; start += 4) {
    const batch = await Promise.all(
      [0, 1, 2, 3].map(async (off) => {
        const page = start + off;
        if (page > maxPages) return [] as LarozaCatalogItem[];
        const r = await fetchLarozaPath(makePath(page), signal, 4000);
        if (!r) return null;
        return parseLarozaCategoryItems(r.html, r.base, sectionSlug);
      }),
    );
    let sawEmpty = false;
    for (const items of batch) {
      if (items === null) return null;
      pages.push(items);
      if (items.length === 0) { sawEmpty = true; break; }
    }
    if (sawEmpty) return pages.flat();
  }
  return pages.flat();
}

function classifyCartoon3Items(items: LarozaCatalogItem[]): LarozaCatalogItem[] {
  return items.map((it) => ({
    ...it,
    isMovie: (it.episodeCount || 1) <= 1 && /^(?:مشاهدة\s+)?فيلم(?=\s|$)/.test(String(it.title || "")),
  }));
}

export async function fetchLarozaAnimationPage(
  page = 1,
  filter: LarozaAnimationFilter = "all",
  searchQ = "",
  signal?: AbortSignal,
): Promise<{ items: LarozaCatalogItem[]; hasNextPage: boolean }> {
  const cleanQ = searchQ.trim();
  const cacheKey = `${filter}|p${page}|q=${cleanQ.toLowerCase()}`;
  const mem = _animCache.get(cacheKey);
  if (mem && Date.now() - mem.ts < SECTION_TTL_MS && mem.items.length > 0) {
    return { items: mem.items, hasNextPage: mem.hasNextPage };
  }

  const base = getBaseUrl().replace(/\/+$/, "");
  const vpsUrl = `${base}/api/dubbed/laroza/catalog?tab=riyo_animation&filter=${encodeURIComponent(filter)}&page=${page}&q=${encodeURIComponent(cleanQ)}`;

  if (Platform.OS === "web") {
    const d = await fetchJsonWithTimeout<{ items?: LarozaCatalogItem[]; hasNextPage?: boolean }>(vpsUrl, 8000, signal);
    const items = Array.isArray(d?.items) ? d.items : [];
    const hasNextPage = Boolean(d?.hasNextPage);
    if (items.length > 0) _animCache.set(cacheKey, { ts: Date.now(), items, hasNextPage });
    return { items, hasNextPage };
  }

  const result = await raceDirectAndVpsCatalog(
    async (s) => {
      let items: LarozaCatalogItem[] = [];
      let hasNextPage = false;
      if (cleanQ.length >= 2) {
        const sr = await fetchLarozaPath(
          `/search.php?keywords=${encodeURIComponent(cleanQ)}&page=${page}`,
          s,
          3200,
        );
        if (sr) {
          let parsed = parseLarozaCategoryItems(sr.html, sr.base, "7-aflammdblgh");
          if (filter === "dubbed") {
            parsed = parsed.filter((it) => it.isDubbed || !it.isSubbed);
          } else if (filter === "subbed") {
            parsed = parsed.filter((it) => it.isSubbed);
          }
          items = parsed;
          hasNextPage = sr.html.includes(`page=${page + 1}`);
        }
      } else {
        const [dubAll, subAll] = await Promise.all([
          filter !== "subbed"
            ? fetchLarozaAllPages((pg) => `/category.php?cat=7-aflammdblgh&page=${pg}`, "7-aflammdblgh", s)
            : Promise.resolve([] as LarozaCatalogItem[]),
          filter !== "dubbed"
            ? fetchLarozaAllPages((pg) => `/category.php?cat=anime-movies-7&page=${pg}`, "anime-movies-7", s)
            : Promise.resolve([] as LarozaCatalogItem[]),
        ]);
        if (!dubAll || !subAll) return { items: [], hasNextPage: false };
        const dubItems = dubAll.map((it) => ({ ...it, isDubbed: true, isMovie: true }));
        const subItems = subAll.map((it) => ({ ...it, isSubbed: !it.isDubbed, isMovie: true }));
        const merged: LarozaCatalogItem[] = [];
        const maxLen = Math.max(dubItems.length, subItems.length);
        for (let i = 0; i < maxLen; i += 1) {
          if (dubItems[i]) merged.push(dubItems[i]);
          if (subItems[i]) merged.push(subItems[i]);
        }
        items = dedupeLarozaItems(merged);
        hasNextPage = false;
      }
      return { items, hasNextPage };
    },
    vpsUrl,
    signal,
  );

  if (result.items.length > 0) {
    _animCache.set(cacheKey, { ts: Date.now(), items: result.items, hasNextPage: result.hasNextPage });
    if (page === 1 && !cleanQ && filter === "all") {
      AsyncStorage.setItem("nova:laroza-anim:v1", JSON.stringify(result.items.slice(0, 48))).catch(() => {});
    }
  }
  return result;
}

export async function fetchLarozaCartoon3Page(
  page = 1,
  filter: LarozaCartoon3Filter = "all",
  searchQ = "",
  signal?: AbortSignal,
): Promise<{ items: LarozaCatalogItem[]; hasNextPage: boolean }> {
  const cleanQ = searchQ.trim();
  const cacheKey = `${filter}|p${page}|q=${cleanQ.toLowerCase()}`;
  const mem = _c3Cache.get(cacheKey);
  if (mem && Date.now() - mem.ts < SECTION_TTL_MS && mem.items.length > 0) {
    return { items: mem.items, hasNextPage: mem.hasNextPage };
  }

  const base = getBaseUrl().replace(/\/+$/, "");
  const vpsUrl = `${base}/api/dubbed/laroza/catalog?tab=cartoon3&filter=${encodeURIComponent(filter)}&page=${page}&q=${encodeURIComponent(cleanQ)}`;

  if (Platform.OS === "web") {
    const d = await fetchJsonWithTimeout<{ items?: LarozaCatalogItem[]; hasNextPage?: boolean }>(vpsUrl, 8000, signal);
    const items = Array.isArray(d?.items) ? d.items : [];
    const hasNextPage = Boolean(d?.hasNextPage);
    if (items.length > 0) _c3Cache.set(cacheKey, { ts: Date.now(), items, hasNextPage });
    return { items, hasNextPage };
  }

  const result = await raceDirectAndVpsCatalog(
    async (s) => {
      let rawCollected: LarozaCatalogItem[] = [];
      let hasNextPage = false;
      if (cleanQ.length >= 2) {
        const sr = await fetchLarozaPath(
          `/search.php?keywords=${encodeURIComponent(cleanQ)}&page=${page}`,
          s,
          3200,
        );
        if (sr) {
          rawCollected = parseLarozaCategoryItems(sr.html, sr.base, "cartoon3");
          hasNextPage = sr.html.includes(`page=${page + 1}`);
        }
      } else {
        // Arabic cartoon series also hide under "الرسوم المتحركة" outside
        // the anime/cartoon section; keep only non-subbed items from it
        // (the search also matches live subbed titles).
        const [seriesCat, cartoonSearch, rusumSearch, rusumSearch2, tomJerry] = await Promise.all([
          fetchLarozaAllPages((pg) => `/category.php?cat=6-anime-series&page=${pg}`, "6-anime-series", s),
          fetchLarozaAllPages((pg) => `/search.php?keywords=${encodeURIComponent("كرتون")}&page=${pg}`, "cartoon3", s),
          fetchLarozaAllPages((pg) => `/search.php?keywords=${encodeURIComponent("الرسوم المتحركة")}&page=${pg}`, "cartoon3", s),
          fetchLarozaAllPages((pg) => `/search.php?keywords=${encodeURIComponent("رسوم متحركة")}&page=${pg}`, "cartoon3", s),
          fetchLarozaPath(`/search.php?keywords=${encodeURIComponent("توم وجيري")}&page=1`, s, 4000),
        ]);
        if (!seriesCat || !cartoonSearch || !rusumSearch || !rusumSearch2) return { items: [], hasNextPage: false };
        const seenVid = new Set<string>();
        const rusumItems = [...rusumSearch, ...rusumSearch2].filter(
          (it) => !it.isSubbed && !/مترجم/.test(String(it.title || "")),
        );
        for (const it of [
          ...cartoonSearch,
          ...seriesCat,
          ...rusumItems,
          ...(tomJerry ? parseLarozaCategoryItems(tomJerry.html, tomJerry.base, "cartoon3") : []),
        ]) {
          if (seenVid.has(it.vid)) continue;
          seenVid.add(it.vid);
          rawCollected.push(it);
        }
        hasNextPage = false;
      }
      let items = classifyCartoon3Items(dedupeLarozaItems(groupLarozaEpisodesToShows(rawCollected, "")));
      if (filter === "series") {
        items = items.filter((it) => !it.isMovie);
      } else if (filter === "movie") {
        items = items.filter((it) => it.isMovie);
      }
      return { items, hasNextPage };
    },
    vpsUrl,
    signal,
  );

  if (result.items.length > 0) {
    _c3Cache.set(cacheKey, { ts: Date.now(), items: result.items, hasNextPage: result.hasNextPage });
    if (page === 1 && !cleanQ && filter === "all") {
      AsyncStorage.setItem("nova:laroza-cartoon3:v1", JSON.stringify(result.items.slice(0, 48))).catch(() => {});
    }
  }
  return result;
}

export async function fetchLarozaDetailForDubbed(
  vid: string,
  signal?: AbortSignal,
): Promise<LarozaDubbedDetail> {
  const cached = _detailCache.get(vid);
  if (cached && Date.now() - cached.ts < DETAIL_TTL_MS) {
    return cached.detail;
  }

  const base = getBaseUrl().replace(/\/+$/, "");
  const vpsUrl = `${base}/api/dubbed/laroza/detail?vid=${encodeURIComponent(vid)}`;

  if (Platform.OS === "web") {
    const d = await fetchJsonWithTimeout<LarozaDubbedDetail>(vpsUrl, 8000, signal);
    if (!d) throw new Error("laroza_detail_failed");
    _detailCache.set(vid, { ts: Date.now(), detail: d });
    return d;
  }

  try {
    const fetched = await fetchLarozaFollowingRefresh("video", vid, signal);
    if (fetched) {
      const parsed = parseLarozaVideoDetail(fetched.html, fetched.vid, fetched.base);
      if (parsed) {
        const looksSeries =
          parsed.episodeNumber !== null ||
          /الحلقة|حلقة|مسلسل|كرتون/i.test(parsed.title);
        const episodes: LarozaDubbedEpisode[] = [];
        if (looksSeries) {
          const collected: Array<{ vid: string; title: string; ep: number }> = [];
          const curEp = parsed.episodeNumber && parsed.episodeNumber > 0 && parsed.episodeNumber < 9999 ? parsed.episodeNumber : 1;
          collected.push({ vid: fetched.vid, title: parsed.title, ep: curEp });
          for (const rel of parsed.related) {
            if (rel.seriesKey === parsed.seriesKey && rel.episodeNumber && rel.episodeNumber > 0) {
              collected.push({ vid: rel.vid, title: rel.title, ep: rel.episodeNumber });
            }
          }
          if (collected.length < 4 && parsed.seriesKey.length >= 2) {
            const sr = await fetchLarozaPath(
              `/search.php?keywords=${encodeURIComponent(parsed.seriesKey)}&page=1`,
              signal,
              3200,
            );
            if (sr) {
              const sItems = parseLarozaCategoryItems(sr.html, sr.base, "");
              for (const it of sItems) {
                if (it.seriesKey === parsed.seriesKey || it.seriesKey.includes(parsed.seriesKey)) {
                  const epn = it.episodeNumber && it.episodeNumber > 0 && it.episodeNumber < 9999 ? it.episodeNumber : null;
                  if (epn !== null) collected.push({ vid: it.vid, title: it.title, ep: epn });
                }
              }
            }
          }
          collected.sort((a, b) => a.ep - b.ep);
          const seenEp = new Set<number>();
          for (const entry of collected) {
            if (seenEp.has(entry.ep)) continue;
            seenEp.add(entry.ep);
            episodes.push({
              number: entry.ep,
              epId: entry.vid,
              url: `laroza://${fetched.vid}/${entry.vid}`,
              thumbnail: parsed.poster || undefined,
              pref: `الحلقة ${entry.ep}`,
            });
          }
        } else {
          episodes.push({
            number: 1,
            epId: fetched.vid,
            url: `laroza://${fetched.vid}/${fetched.vid}`,
            thumbnail: parsed.poster || undefined,
            pref: "الفيلم الكامل",
          });
        }
        const detail: LarozaDubbedDetail = {
          vid: fetched.vid,
          title: cleanLarozaCardTitle(parsed.title, looksSeries),
          poster: parsed.poster || "",
          description: parsed.description || "",
          isMovie: !looksSeries,
          episodes,
        };
        _detailCache.set(vid, { ts: Date.now(), detail });
        return detail;
      }
    }
  } catch {}

  const fallback = await fetchJsonWithTimeout<LarozaDubbedDetail>(vpsUrl, 8000, signal);
  if (!fallback) throw new Error("تعذر الاتصال بمصدر لاروزا");
  _detailCache.set(vid, { ts: Date.now(), detail: fallback });
  return fallback;
}

export async function fetchLarozaServersForDubbed(
  vid: string,
  signal?: AbortSignal,
): Promise<{ base: string; servers: LarozaClassifiedServer[] }> {
  const cached = _serversCache.get(vid);
  if (cached && Date.now() - cached.ts < SERVERS_TTL_MS && cached.servers.length > 0) {
    return { base: cached.base, servers: cached.servers };
  }

  const base = getBaseUrl().replace(/\/+$/, "");
  const vpsUrl = `${base}/api/dubbed/laroza/servers?vid=${encodeURIComponent(vid)}`;

  if (Platform.OS === "web") {
    const d = await fetchJsonWithTimeout<{ base?: string; servers?: LarozaClassifiedServer[] }>(vpsUrl, 8000, signal);
    const list = Array.isArray(d?.servers) ? d.servers : [];
    const out = { base: String(d?.base || LAROZA_BASES[0]), servers: list };
    if (out.servers.length > 0) _serversCache.set(vid, { ts: Date.now(), ...out });
    return out;
  }

  try {
    const playRes = await fetchLarozaFollowingRefresh("play", vid, signal);
    if (playRes) {
      let servers = parseLarozaPlayServers(playRes.html, playRes.base);
      if (servers.length === 0) {
        const videoRes = await fetchLarozaFollowingRefresh("video", playRes.vid, signal);
        const det = videoRes ? parseLarozaVideoDetail(videoRes.html, videoRes.vid, videoRes.base) : null;
        if (det?.embedUrl) {
          servers = parseLarozaPlayServers(`<iframe src="${det.embedUrl}"></iframe>`, videoRes!.base);
        }
      }
      if (servers.length > 0) {
        const limited = servers.slice(0, 14);
        _serversCache.set(vid, { ts: Date.now(), base: playRes.base, servers: limited });
        return { base: playRes.base, servers: limited };
      }
    }
  } catch {}

  const fallback = await fetchJsonWithTimeout<{ base?: string; servers?: LarozaClassifiedServer[] }>(vpsUrl, 8000, signal);
  const list = Array.isArray(fallback?.servers) ? fallback.servers : [];
  const out = { base: String(fallback?.base || LAROZA_BASES[0]), servers: list };
  if (out.servers.length > 0) _serversCache.set(vid, { ts: Date.now(), ...out });
  return out;
}

export async function resolveOneLarozaServerOnPhone(
  srv: LarozaClassifiedServer,
  larozaBase: string,
  signal?: AbortSignal,
): Promise<{
  url: string;
  contentType: "hls" | "progressive";
  rawUrl: string;
  headers?: Record<string, string>;
  deliveryMode: string;
  serverId?: string;
} | null> {
  if (signal?.aborted) return null;
  const base = getBaseUrl().replace(/\/+$/, "");
  const resolveViaVps = async () => {
    const qs = new URLSearchParams({
      embedUrl: srv.embedUrl,
      mode: srv.mode,
      site: srv.site,
    });
    const d = await fetchJsonWithTimeout<{ url?: string; contentType?: string; headers?: Record<string, string> }>(
      `${base}/api/dubbed/laroza/resolve?${qs.toString()}`,
      8000,
      signal,
    );
    if (!d?.url) return null;
    const rawUrl = String(d.url);
    const absUrl = rawUrl.startsWith("/") ? `${base}${rawUrl}` : rawUrl;
    return {
      url: absUrl,
      contentType: (d.contentType === "hls" ? "hls" : "progressive") as "hls" | "progressive",
      rawUrl: absUrl,
      headers: d.headers,
      deliveryMode: "vps-relay",
      serverId: srv.embedUrl,
    };
  };

  if (Platform.OS === "web") {
    return await resolveViaVps();
  }

  const refererForPlay = `${larozaBase || _activeBase}/`;
  if (srv.mode === "byse" || srv.mode === "voe" || srv.mode === "okru" || srv.mode === "vk") {
    try {
      const ext = await extractDirectStreamOnPhone(
        {
          embedUrl: srv.embedUrl,
          referer: srv.mode === "okru" ? "https://ok.ru/" : srv.mode === "vk" ? "https://vk.com/" : refererForPlay,
          hostKind: srv.mode === "okru" ? "okru" : "standard",
        },
        signal,
        5500,
      );
      if (ext?.url) {
        return {
          url: ext.url,
          contentType: ext.type === "hls" ? "hls" : "progressive",
          rawUrl: ext.url,
          headers: ext.headers,
          deliveryMode: "client-extract",
          serverId: srv.embedUrl,
        };
      }
    } catch {}
    return await resolveViaVps();
  }

  const urlCandidates = buildPlayerUrlCandidates(srv.embedUrl);
  for (const candidateUrl of urlCandidates) {
    if (signal?.aborted) return null;
    const res = await fetchTextWithTimeout(
      candidateUrl,
      {
        "User-Agent": LAROZA_MOBILE_UA,
        Referer: refererForPlay,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
      },
      4500,
      signal,
    );
    if (!res.ok) continue;
    const streams = extractMediaStreamsFromHostHtml(res.text, res.finalUrl);
    if (streams.length > 0) {
      const best = streams.find((x) => x.type === "hls") || streams[0];
      return {
        url: best.url,
        contentType: best.type === "hls" ? "hls" : "progressive",
        rawUrl: best.url,
        headers: best.headers,
        deliveryMode: "client-extract",
        serverId: srv.embedUrl,
      };
    }
  }

  return await resolveViaVps();
}
