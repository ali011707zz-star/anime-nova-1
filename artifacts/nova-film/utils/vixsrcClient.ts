import type { FilmServerLink, TmdbMediaType } from "./filmCatalog";
import {
  BODY_CAPS,
  getStreamingFetch,
  readBoundedJson,
  readBoundedText,
} from "./boundedBody";

const VIXSRC_ORIGIN = "https://vixsrc.to";
const VIX_UA =
  "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX = 40;
const vixCache = new Map<string, { ts: number; link: FilmServerLink | null }>();

function getCached(key: string): FilmServerLink | null | undefined {
  const hit = vixCache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.ts > CACHE_TTL_MS) {
    vixCache.delete(key);
    return undefined;
  }
  return hit.link;
}

function setCached(key: string, link: FilmServerLink | null) {
  if (vixCache.size >= CACHE_MAX) {
    const oldest = vixCache.keys().next().value;
    if (oldest) vixCache.delete(oldest);
  }
  vixCache.set(key, { ts: Date.now(), link });
}

async function fetchWithTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) throw new Error("aborted");
    outerSignal.addEventListener("abort", onOuterAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const streamingFetch = await getStreamingFetch();
    return await streamingFetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener("abort", onOuterAbort);
  }
}

/**
 * Client-side Cobalt (VixSrc) HLS resolver.
 * Executes directly on the user device IP (zero VPS proxy / zero VPS RAM or bandwidth).
 */
async function resolveVixSrcClientInner(params: {
  tmdbId: number;
  type: TmdbMediaType;
  season?: number;
  episode?: number;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<FilmServerLink | null> {
  const tmdbId = Number(params.tmdbId || 0);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return null;
  const type: TmdbMediaType = params.type === "tv" ? "tv" : "movie";
  const season = Math.max(1, Number(params.season || 1));
  const episode = Math.max(1, Number(params.episode || 1));

  const cacheKey = `${type}:${tmdbId}:s${season}:e${episode}`;
  if (!params.forceRefresh) {
    const cached = getCached(cacheKey);
    if (cached !== undefined) return cached;
  }

  try {
    const pageReferer =
      type === "tv"
        ? `${VIXSRC_ORIGIN}/tv/${tmdbId}/${season}/${episode}`
        : `${VIXSRC_ORIGIN}/movie/${tmdbId}`;
    const apiUrl =
      type === "tv"
        ? `${VIXSRC_ORIGIN}/api/tv/${tmdbId}/${season}/${episode}`
        : `${VIXSRC_ORIGIN}/api/movie/${tmdbId}`;

    // Step 1: Resolve embed path from VixSrc API
    const apiRes = await fetchWithTimeout(
      apiUrl,
      {
        "User-Agent": VIX_UA,
        Accept: "application/json, text/plain, */*",
        Referer: pageReferer,
      },
      5500,
      params.signal,
    );
    if (!apiRes.ok) {
      setCached(cacheKey, null);
      return null;
    }
    const apiJson = (await readBoundedJson(apiRes, { timeoutMs: 5000 }).catch(() => null)) as { src?: string } | null;
    const rawSrc = String(apiJson?.src || "").trim();
    if (!rawSrc) {
      setCached(cacheKey, null);
      return null;
    }
    const embedUrl = rawSrc.startsWith("http")
      ? rawSrc
      : `${VIXSRC_ORIGIN}${rawSrc.startsWith("/") ? "" : "/"}${rawSrc}`;

    // Step 2: Fetch embed HTML to extract masterPlaylist token & expires
    const embedRes = await fetchWithTimeout(
      embedUrl,
      {
        "User-Agent": VIX_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: pageReferer,
      },
      6000,
      params.signal,
    );
    if (!embedRes.ok) return null;
    const html = await readBoundedText(embedRes, { maxBytes: BODY_CAPS.html, timeoutMs: 5500 });

    // Capture full masterPlaylist block including nested params:{...} AND outer url:'...'
    const mpIdx = html.indexOf("masterPlaylist");
    const block = mpIdx >= 0 ? html.slice(mpIdx, mpIdx + 900) : html;
    const urlMatch = block.match(/url\s*:\s*['"]([^'"]+)['"]/);
    const tokenMatch = block.match(/['"]token['"]\s*:\s*['"]([^'"]+)['"]/);
    const expiresMatch = block.match(/['"]expires['"]\s*:\s*['"]([^'"]+)['"]/);
    const asnMatch = block.match(/['"]asn['"]\s*:\s*['"]([^'"]*)['"]/);
    if (!urlMatch?.[1] || !tokenMatch?.[1] || !expiresMatch?.[1]) return null;

    const basePlaylistUrl = urlMatch[1].replace(/\\\//g, "/");
    const token = tokenMatch[1];
    const expires = expiresMatch[1];
    const asn = asnMatch?.[1] || "";
    const canPlayFHD = /window\.canPlayFHD\s*=\s*true/i.test(html);
    const sep = basePlaylistUrl.includes("?") ? "&" : "?";
    const asnPart = asn ? `&asn=${encodeURIComponent(asn)}` : "";
    const fhdPart = canPlayFHD ? "&h=1" : "";
    const baseSigned = `${basePlaylistUrl}${sep}token=${encodeURIComponent(token)}&expires=${encodeURIComponent(expires)}${asnPart}${fhdPart}`;

    const playHeaders: Record<string, string> = {
      Referer: embedUrl,
      Origin: VIXSRC_ORIGIN,
      "User-Agent": VIX_UA,
    };

    // Validate playlist directly on the device IP (omit &h=1 when canPlayFHD=false to prevent 403)
    const candidateUrls = [`${baseSigned}&lang=en`, baseSigned];
    let playlistUrl = "";
    let m3u8Text = "";
    for (const candidate of candidateUrls) {
      try {
        const m3u8Res = await fetchWithTimeout(
          candidate,
          {
            ...playHeaders,
            Accept: "application/vnd.apple.mpegurl, application/x-mpegURL, */*",
          },
          5500,
          params.signal,
        );
        if (!m3u8Res.ok) continue;
        const txt = await readBoundedText(m3u8Res, { maxBytes: BODY_CAPS.m3u8, timeoutMs: 5000 });
        if (txt.includes("#EXTM3U")) {
          playlistUrl = candidate;
          m3u8Text = txt;
          break;
        }
      } catch {}
    }
    if (!playlistUrl || !m3u8Text) return null;

    // A master playlist alone does not prove a picture: segment CDNs can
    // 403 every segment while the playlist itself answers 200 (measured
    // 2026-12-23, Avengers: Age of Ultron CB: master/key/audio 200,
    // video segments 403 -> black screen with advancing subtitles).
    // Probe one real video segment with the exact playback headers.
    // Only an explicit HTTP error demotes the server; a network timeout
    // stays inconclusive and keeps the previous behaviour. The server
    // is never removed from the list either way.
    let segmentVerified: boolean | undefined = undefined;
    try {
      const resolveHlsLine = (rawLine: string, base: string): string => {
        try { return new URL(rawLine, base).toString(); } catch { return rawLine; }
      };
      const variantRaw = m3u8Text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0 && !l.startsWith("#"));
      if (variantRaw) {
        const variantLine = resolveHlsLine(variantRaw, playlistUrl);
        const variantRes = await fetchWithTimeout(
          variantLine,
          { ...playHeaders, Accept: "application/vnd.apple.mpegurl, application/x-mpegURL, */*" },
          4500,
          params.signal,
        );
        if (!variantRes.ok) {
          segmentVerified = false;
        } else {
          const variantText = await readBoundedText(variantRes, { maxBytes: 32768, timeoutMs: 4000, truncate: true });
          const segmentRaw = variantText
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l.length > 0 && !l.startsWith("#"));
          if (segmentRaw) {
            const segmentLine = resolveHlsLine(segmentRaw, variantLine);
            const segRes = await fetchWithTimeout(
              segmentLine,
              { ...playHeaders, Range: "bytes=0-16383" },
              4500,
              params.signal,
            );
            if (segRes.ok || segRes.status === 206) {
              segmentVerified = true;
              try { await (segRes as any).body?.cancel?.(); } catch {}
            } else {
              segmentVerified = false;
            }
          }
        }
      }
    } catch {
      segmentVerified = undefined;
    }
    // Never emit a server whose real video segments returned 403/404 (guaranteed black screen!).
    if (segmentVerified === false) {
      setCached(cacheKey, null);
      return null;
    }

    const link: FilmServerLink = {
      id: `cb-vixsrc-${cacheKey}`,
      name: "السيرفر CB",
      label: "السيرفر CB",
      url: playlistUrl,
      directUrl: playlistUrl,
      site: "cb",
      quality: "1080p FHD",
      qualityTier: "FHD",
      tier: "1080p FHD",
      kind: "hls",
      type: "hls",
      isEmbed: false,
      headers: playHeaders,
      note: "بث مباشر HLS فائق السرعة",
      // Recommended (front of list) only when segment bytes proved
      // reachable, or when the probe was inconclusive.
      recommended: true,
      verified: segmentVerified,
      clientSideOnly: true,
    };

    setCached(cacheKey, link);
    return link;
  } catch {
    return null;
  }
}

// In-flight dedup: filmApi and the watch screen both trigger VixSrc for
// the same title; without this they ran the whole api->embed->m3u8 chain
// twice in parallel. One shared job, same result for every caller.
const vixInflight = new Map<string, Promise<FilmServerLink | null>>();

export function resolveVixSrcClient(params: {
  tmdbId: number;
  type: TmdbMediaType;
  season?: number;
  episode?: number;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<FilmServerLink | null> {
  const key = `${params.type === "tv" ? "tv" : "movie"}:${Number(params.tmdbId || 0)}:s${Math.max(1, Number(params.season || 1))}:e${Math.max(1, Number(params.episode || 1))}`;
  const existing = vixInflight.get(key);
  if (existing && !params.forceRefresh) return existing;
  const job = resolveVixSrcClientInner(params).finally(() => {
    if (vixInflight.get(key) === job) vixInflight.delete(key);
  });
  vixInflight.set(key, job);
  return job;
}
