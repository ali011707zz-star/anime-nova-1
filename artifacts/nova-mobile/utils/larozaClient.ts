/**
 * Zero-VPS Laroza Client for Anime Nova ("أنميشن" & "كرتون 3" tabs).
 * Runs directly on the user's phone via expo/fetch (and falls back cleanly
 * to /api/dubbed/laroza/* on Platform.OS === "web" to avoid browser CORS).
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
let _cachedExpoFetch: typeof fetch | null = null;

const _animCache = new Map<string, { ts: number; items: LarozaCatalogItem[]; hasNextPage: boolean }>();
const _c3Cache = new Map<string, { ts: number; items: LarozaCatalogItem[]; hasNextPage: boolean }>();
const _detailCache = new Map<string, { ts: number; detail: LarozaDubbedDetail }>();
const _serversCache = new Map<string, { ts: number; base: string; servers: LarozaClassifiedServer[] }>();

async function getNativeFetch(): Promise<typeof fetch> {
  if (_cachedExpoFetch) return _cachedExpoFetch;
  try {
    const mod = await import("expo/fetch");
    if (typeof mod?.fetch === "function") {
      _cachedExpoFetch = mod.fetch as unknown as typeof fetch;
      return _cachedExpoFetch;
    }
  } catch {}
  return fetch;
}

void getNativeFetch();

async function fetchTextWithTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<{ ok: boolean; status: number; finalUrl: string; text: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  outerSignal?.addEventListener("abort", onAbort, { once: true });
  try {
    const fn = await getNativeFetch();
    const res = await (fn(url, {
      method: "GET",
      headers,
      redirect: "follow",
      signal: ctrl.signal,
    } as any) as unknown as Promise<Response>);
    const text = res.ok ? await res.text() : "";
    return {
      ok: res.ok && text.length > 0,
      status: res.status,
      finalUrl: res.url || url,
      text,
    };
  } catch {
    return { ok: false, status: 0, finalUrl: url, text: "" };
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onAbort);
  }
}

async function fetchLarozaPath(
  pathWithLeadingSlash: string,
  signal?: AbortSignal,
  timeoutMs = 7000,
): Promise<{ base: string; html: string } | null> {
  if (signal?.aborted) return null;
  const bases = [_activeBase, ...LAROZA_BASES.filter((b) => b !== _activeBase)];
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
    if (res.ok && res.text.length > 120) {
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
    const res = await fetchLarozaPath(`/${pageType}.php?vid=${encodeURIComponent(currentVid)}`, signal, 6500);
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

export async function fetchLarozaAnimationPage(
  page = 1,
  filter: LarozaAnimationFilter = "all",
  searchQ = "",
  signal?: AbortSignal,
): Promise<{ items: LarozaCatalogItem[]; hasNextPage: boolean }> {
  const cleanQ = searchQ.trim();
  const cacheKey = `${filter}|p${page}|q=${cleanQ.toLowerCase()}`;
  const mem = _animCache.get(cacheKey);
  if (mem && Date.now() - mem.ts < SECTION_TTL_MS) {
    return { items: mem.items, hasNextPage: mem.hasNextPage };
  }

  if (Platform.OS === "web") {
    try {
      const base = getBaseUrl().replace(/\/+$/, "");
      const r = await fetch(
        `${base}/api/dubbed/laroza/catalog?tab=riyo_animation&filter=${encodeURIComponent(filter)}&page=${page}&q=${encodeURIComponent(cleanQ)}`,
        { signal },
      );
      if (r.ok) {
        const d = await r.json();
        const items = Array.isArray(d?.items) ? d.items : [];
        const hasNextPage = Boolean(d?.hasNextPage);
        _animCache.set(cacheKey, { ts: Date.now(), items, hasNextPage });
        return { items, hasNextPage };
      }
    } catch {}
    return { items: [], hasNextPage: false };
  }

  let items: LarozaCatalogItem[] = [];
  let hasNextPage = false;

  if (cleanQ.length >= 2) {
    const sr = await fetchLarozaPath(
      `/search.php?keywords=${encodeURIComponent(cleanQ)}&page=${page}`,
      signal,
      7000,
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
  } else if (filter === "dubbed") {
    const r = await fetchLarozaPath(`/category.php?cat=7-aflammdblgh&page=${page}`, signal, 7000);
    if (r) {
      items = parseLarozaCategoryItems(r.html, r.base, "7-aflammdblgh").map((it) => ({
        ...it,
        isDubbed: true,
        isMovie: true,
      }));
      hasNextPage = r.html.includes(`page=${page + 1}`) || items.length >= 20;
    }
  } else if (filter === "subbed") {
    const r = await fetchLarozaPath(`/category.php?cat=anime-movies-7&page=${page}`, signal, 7000);
    if (r) {
      items = parseLarozaCategoryItems(r.html, r.base, "anime-movies-7").map((it) => ({
        ...it,
        isSubbed: !it.isDubbed,
        isMovie: true,
      }));
      hasNextPage = r.html.includes(`page=${page + 1}`) || items.length >= 20;
    }
  } else {
    const [dubRes, subRes] = await Promise.all([
      fetchLarozaPath(`/category.php?cat=7-aflammdblgh&page=${page}`, signal, 7000),
      fetchLarozaPath(`/category.php?cat=anime-movies-7&page=${page}`, signal, 7000),
    ]);
    const dubItems = dubRes
      ? parseLarozaCategoryItems(dubRes.html, dubRes.base, "7-aflammdblgh").map((it) => ({
          ...it,
          isDubbed: true,
          isMovie: true,
        }))
      : [];
    const subItems = subRes
      ? parseLarozaCategoryItems(subRes.html, subRes.base, "anime-movies-7").map((it) => ({
          ...it,
          isSubbed: !it.isDubbed,
          isMovie: true,
        }))
      : [];
    const merged: LarozaCatalogItem[] = [];
    const maxLen = Math.max(dubItems.length, subItems.length);
    for (let i = 0; i < maxLen; i += 1) {
      if (dubItems[i]) merged.push(dubItems[i]);
      if (subItems[i]) merged.push(subItems[i]);
    }
    items = dedupeLarozaItems(merged);
    hasNextPage = dubItems.length >= 20 || subItems.length >= 20;
  }

  _animCache.set(cacheKey, { ts: Date.now(), items, hasNextPage });
  if (page === 1 && !cleanQ && filter === "all" && items.length > 0) {
    AsyncStorage.setItem("nova:laroza-anim:v1", JSON.stringify(items.slice(0, 48))).catch(() => {});
  }
  return { items, hasNextPage };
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
  if (mem && Date.now() - mem.ts < SECTION_TTL_MS) {
    return { items: mem.items, hasNextPage: mem.hasNextPage };
  }

  if (Platform.OS === "web") {
    try {
      const base = getBaseUrl().replace(/\/+$/, "");
      const r = await fetch(
        `${base}/api/dubbed/laroza/catalog?tab=cartoon3&filter=${encodeURIComponent(filter)}&page=${page}&q=${encodeURIComponent(cleanQ)}`,
        { signal },
      );
      if (r.ok) {
        const d = await r.json();
        const items = Array.isArray(d?.items) ? d.items : [];
        const hasNextPage = Boolean(d?.hasNextPage);
        _c3Cache.set(cacheKey, { ts: Date.now(), items, hasNextPage });
        return { items, hasNextPage };
      }
    } catch {}
    return { items: [], hasNextPage: false };
  }

  let rawCollected: LarozaCatalogItem[] = [];
  let hasNextPage = false;

  if (cleanQ.length >= 2) {
    const sr = await fetchLarozaPath(
      `/search.php?keywords=${encodeURIComponent(cleanQ)}&page=${page}`,
      signal,
      7000,
    );
    if (sr) {
      rawCollected = parseLarozaCategoryItems(sr.html, sr.base, "cartoon3");
      hasNextPage = sr.html.includes(`page=${page + 1}`);
    }
  } else if (page === 1) {
    const [p1, p2, yk, md] = await Promise.all([
      fetchLarozaPath(`/search.php?keywords=${encodeURIComponent("كرتون")}&page=1`, signal, 7000),
      fetchLarozaPath(`/search.php?keywords=${encodeURIComponent("كرتون")}&page=2`, signal, 7000),
      fetchLarozaPath(`/search.php?keywords=${encodeURIComponent("يحيى وكنوز")}&page=1`, signal, 7000),
      fetchLarozaPath(`/search.php?keywords=${encodeURIComponent("توم وجيري")}&page=1`, signal, 7000),
    ]);
    for (const res of [p1, p2, yk, md]) {
      if (res) rawCollected.push(...parseLarozaCategoryItems(res.html, res.base, "cartoon3"));
    }
    hasNextPage = true;
  } else {
    const sp1 = page * 2 - 1;
    const sp2 = page * 2;
    const [r1, r2] = await Promise.all([
      fetchLarozaPath(`/search.php?keywords=${encodeURIComponent("كرتون")}&page=${sp1}`, signal, 7000),
      fetchLarozaPath(`/search.php?keywords=${encodeURIComponent("كرتون")}&page=${sp2}`, signal, 7000),
    ]);
    for (const res of [r1, r2]) {
      if (res) rawCollected.push(...parseLarozaCategoryItems(res.html, res.base, "cartoon3"));
    }
    hasNextPage = rawCollected.length >= 15 && page < 5;
  }

  // Group multi-episode cartoon series cleanly
  let items = dedupeLarozaItems(groupLarozaEpisodesToShows(rawCollected, ""));
  if (filter === "series") {
    items = items.filter((it) => !it.isMovie || (it.episodeCount || 0) > 1);
  } else if (filter === "movie") {
    items = items.filter((it) => it.isMovie && (it.episodeCount || 1) <= 1);
  }

  _c3Cache.set(cacheKey, { ts: Date.now(), items, hasNextPage });
  if (page === 1 && !cleanQ && filter === "all" && items.length > 0) {
    AsyncStorage.setItem("nova:laroza-cartoon3:v1", JSON.stringify(items.slice(0, 48))).catch(() => {});
  }
  return { items, hasNextPage };
}

export async function fetchLarozaDetailForDubbed(
  vid: string,
  signal?: AbortSignal,
): Promise<LarozaDubbedDetail> {
  const cached = _detailCache.get(vid);
  if (cached && Date.now() - cached.ts < DETAIL_TTL_MS) {
    return cached.detail;
  }

  if (Platform.OS === "web") {
    const base = getBaseUrl().replace(/\/+$/, "");
    const r = await fetch(`${base}/api/dubbed/laroza/detail?vid=${encodeURIComponent(vid)}`, { signal });
    if (!r.ok) throw new Error(`laroza_detail_${r.status}`);
    const d = (await r.json()) as LarozaDubbedDetail;
    _detailCache.set(vid, { ts: Date.now(), detail: d });
    return d;
  }

  const fetched = await fetchLarozaFollowingRefresh("video", vid, signal);
  if (!fetched) throw new Error("تعذر الاتصال بمصدر لاروزا");
  const parsed = parseLarozaVideoDetail(fetched.html, fetched.vid, fetched.base);
  if (!parsed) throw new Error("تعذر قراءة تفاصيل العمل");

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
        6500,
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

export async function fetchLarozaServersForDubbed(
  vid: string,
  signal?: AbortSignal,
): Promise<{ base: string; servers: LarozaClassifiedServer[] }> {
  const cached = _serversCache.get(vid);
  if (cached && Date.now() - cached.ts < SERVERS_TTL_MS) {
    return { base: cached.base, servers: cached.servers };
  }

  if (Platform.OS === "web") {
    const base = getBaseUrl().replace(/\/+$/, "");
    const r = await fetch(`${base}/api/dubbed/laroza/servers?vid=${encodeURIComponent(vid)}`, { signal });
    if (!r.ok) return { base: LAROZA_BASES[0], servers: [] };
    const d = await r.json();
    const result = {
      base: String(d?.base || LAROZA_BASES[0]),
      servers: Array.isArray(d?.servers) ? d.servers : [],
    };
    _serversCache.set(vid, { ts: Date.now(), ...result });
    return result;
  }

  const playRes = await fetchLarozaFollowingRefresh("play", vid, signal);
  if (!playRes) return { base: _activeBase, servers: [] };

  let servers = parseLarozaPlayServers(playRes.html, playRes.base);
  if (servers.length === 0) {
    const videoRes = await fetchLarozaFollowingRefresh("video", playRes.vid, signal);
    if (videoRes) {
      const det = parseLarozaVideoDetail(videoRes.html, videoRes.vid, videoRes.base);
      if (det?.embedUrl) {
        servers = parseLarozaPlayServers(`<iframe src="${det.embedUrl}"></iframe>`, videoRes.base);
      }
    }
  }
  const result = { base: playRes.base, servers: servers.slice(0, 14) };
  _serversCache.set(vid, { ts: Date.now(), ...result });
  return result;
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

  if (Platform.OS === "web") {
    try {
      const base = getBaseUrl().replace(/\/+$/, "");
      const qs = new URLSearchParams({
        embedUrl: srv.embedUrl,
        mode: srv.mode,
        site: srv.site,
      });
      const r = await fetch(`${base}/api/dubbed/laroza/resolve?${qs.toString()}`, { signal });
      if (!r.ok) return null;
      const d = await r.json();
      if (!d?.url) return null;
      const rawUrl = String(d.url);
      const absUrl = rawUrl.startsWith("/") ? `${base}${rawUrl}` : rawUrl;
      return {
        url: absUrl,
        contentType: d.contentType === "hls" ? "hls" : "progressive",
        rawUrl: absUrl,
        headers: d.headers,
        deliveryMode: "vps-relay",
        serverId: srv.embedUrl,
      };
    } catch {
      return null;
    }
  }

  const refererForPlay = `${larozaBase || _activeBase}/`;

  if (srv.mode === "byse" || srv.mode === "voe" || srv.mode === "okru" || srv.mode === "vk") {
    const ext = await extractDirectStreamOnPhone(
      {
        embedUrl: srv.embedUrl,
        referer: srv.mode === "okru" ? "https://ok.ru/" : srv.mode === "vk" ? "https://vk.com/" : refererForPlay,
        hostKind: srv.mode === "okru" ? "okru" : "standard",
      },
      signal,
      7000,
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
    return null;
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
      6000,
      signal,
    );
    if (!res.ok) continue;
    const streams = extractMediaStreamsFromHostHtml(res.text, res.finalUrl || candidateUrl);
    if (streams.length > 0) {
      const best =
        streams.find((s) => s.type === "hls") ||
        streams.find((s) => s.type === "mp4") ||
        streams[0];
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
  return null;
}
