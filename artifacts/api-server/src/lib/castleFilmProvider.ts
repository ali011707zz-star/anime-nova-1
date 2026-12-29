import {
  CASTLE_APK_SIGN_KEY,
  CASTLE_CHANNEL,
  CASTLE_CLIENT_TYPE,
  CASTLE_HOSTS,
  CASTLE_LANG,
  CASTLE_PACKAGE,
  decryptCastlePayload,
  deriveCastleAesKey,
  isCastlePreviewStream,
  isSignedCastleUrl,
  pickBestCastleCandidate,
  pickOriginalCastleAudioTrack,
} from "./castleFilmLogic.mjs";

const CASTLE_UA = "okhttp/4.9.0";
const KEY_TTL_MS = 4 * 3_600_000;
const RESULT_CACHE_TTL_MS = 12 * 60_000;

interface CastleSession {
  host: string;
  aesKey: Buffer;
  fetchedAt: number;
}

export interface CastleFilmSource {
  site: string;
  serverCode: string;
  label: string;
  tier: string;
  quality: string;
  url: string;
  directUrl: string;
  isEmbed: false;
  type: "hls";
  directType: "hls";
  hardsubbed: false;
  downloadableOnPhone: true;
  headers: Record<string, string>;
  audioLanguage?: string;
}

let _session: CastleSession | null = null;
let _sessionPending: Promise<CastleSession | null> | null = null;

const _resultCache = new Map<string, { sources: CastleFilmSource[]; ts: number }>();

async function ensureCastleSession(force = false): Promise<CastleSession | null> {
  if (!force && _session && Date.now() - _session.fetchedAt < KEY_TTL_MS) {
    return _session;
  }
  if (_sessionPending) return _sessionPending;
  _sessionPending = (async () => {
    for (const host of CASTLE_HOSTS) {
      try {
        const u = `${host}/v0.1/system/getSecurityKey/1?channel=${CASTLE_CHANNEL}&clientType=${CASTLE_CLIENT_TYPE}&lang=${CASTLE_LANG}`;
        const r = await fetch(u, {
          headers: { "User-Agent": CASTLE_UA },
          signal: AbortSignal.timeout(4500),
        });
        if (!r.ok) continue;
        const j: any = await r.json();
        if (Number(j?.code) !== 200 || !j?.data) continue;
        const aesKey = deriveCastleAesKey(String(j.data));
        _session = { host, aesKey, fetchedAt: Date.now() };
        return _session;
      } catch {
        // try next host
      }
    }
    return null;
  })().finally(() => {
    _sessionPending = null;
  });
  return _sessionPending;
}

async function castleGet(
  sess: CastleSession,
  endpoint: string,
  params: Record<string, string>,
  timeoutMs = 5500,
): Promise<any | null> {
  const u = new URL(`${sess.host}/${endpoint}`);
  const all = {
    ...params,
    channel: CASTLE_CHANNEL,
    clientType: CASTLE_CLIENT_TYPE,
    lang: CASTLE_LANG,
    packageName: CASTLE_PACKAGE,
  };
  for (const [k, v] of Object.entries(all)) u.searchParams.set(k, v);
  const r = await fetch(u.toString(), {
    headers: { "User-Agent": CASTLE_UA },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) return null;
  return decryptCastlePayload(await r.text(), sess.aesKey);
}

async function castlePost(
  sess: CastleSession,
  endpoint: string,
  bodyObj: Record<string, any>,
  timeoutMs = 6000,
): Promise<any | null> {
  const u = new URL(`${sess.host}/${endpoint}`);
  u.searchParams.set("channel", CASTLE_CHANNEL);
  u.searchParams.set("clientType", CASTLE_CLIENT_TYPE);
  u.searchParams.set("lang", CASTLE_LANG);
  u.searchParams.set("packageName", CASTLE_PACKAGE);
  const r = await fetch(u.toString(), {
    method: "POST",
    headers: {
      "User-Agent": CASTLE_UA,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(bodyObj),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) return null;
  return decryptCastlePayload(await r.text(), sess.aesKey);
}

export async function resolveCastleFilmStreams(opts: {
  title: string;
  type: "movie" | "tv";
  season?: number;
  ep?: number;
  year?: number;
  origLang?: string;
  onSource?: (src: CastleFilmSource) => void;
}): Promise<CastleFilmSource[]> {
  const titleClean = String(opts.title || "")
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!titleClean || !/[A-Za-z0-9]{2,}/.test(titleClean)) return [];

  const season = Math.max(1, Number(opts.season || 1));
  const ep = Math.max(1, Number(opts.ep || 1));
  const origLang = String(opts.origLang || "").trim().toLowerCase();
  const cacheKey = `${opts.type}:${titleClean.toLowerCase()}:s${season}:e${ep}:${origLang}`;
  const cached = _resultCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < RESULT_CACHE_TTL_MS) {
    for (const src of cached.sources) opts.onSource?.(src);
    return cached.sources;
  }

  try {
    const sess = await ensureCastleSession();
    if (!sess) return [];

    const sr = await castleGet(sess, "film-api/v1.1.0/movie/searchByKeyword", {
      keyword: titleClean,
      mode: "1",
      page: "1",
      size: "12",
    });
    const rows = Array.isArray(sr?.data?.rows) ? sr.data.rows : [];
    const hit = pickBestCastleCandidate(rows, titleClean, opts.type, opts.year || 0);
    if (!hit) return [];

    let targetMovieId = hit.movieId;
    const det = await castleGet(sess, "film-api/v1.9.9/movie", { movieId: targetMovieId });
    let detailData = det?.data;
    if (!detailData || typeof detailData !== "object") return [];

    // Resolve the requested season movieId if TV show has separate season entries.
    // STRICT: if season > 1 is requested and Castle does NOT explicitly list that season,
    // abort rather than silently playing Season 1 (wrong episode!).
    if (opts.type === "tv") {
      const seasonsList = Array.isArray(detailData.seasons) ? detailData.seasons : [];
      if (seasonsList.length > 0) {
        const matchedSeason = seasonsList.find((s: any) => Number(s?.number) === season);
        if (!matchedSeason && season > 1) return [];
        const seasonMovieId = String(matchedSeason?.movieId || "").trim();
        if (seasonMovieId && seasonMovieId !== targetMovieId) {
          const sDet = await castleGet(sess, "film-api/v1.9.9/movie", { movieId: seasonMovieId });
          if (sDet?.data && typeof sDet.data === "object") {
            targetMovieId = seasonMovieId;
            detailData = sDet.data;
          } else if (season > 1) {
            return [];
          }
        }
      } else if (season > 1) {
        const detTitle = String(detailData.title || "");
        const hasSeasonInTitle = new RegExp(`(?:season|s)\s*0?${season}\b`, "i").test(detTitle);
        if (!hasSeasonInTitle) return [];
      }
    }

    const episodes: any[] = Array.isArray(detailData.episodes) ? detailData.episodes : [];
    const targetEp =
      opts.type === "tv"
        ? episodes.find((e: any) => Number(e?.number) === ep) || episodes[ep - 1]
        : episodes[0];
    if (!targetEp?.id) return [];

    const tracks: any[] = Array.isArray(targetEp.tracks) ? targetEp.tracks : [];
    const pickedTrack = tracks.length > 0 ? pickOriginalCastleAudioTrack(tracks, origLang) : null;
    // If tracks exist and none matched a non-dubbed original track, abort rather than serving a wrong-language dub.
    if (tracks.length > 0 && !pickedTrack) return [];

    const epVideos: any[] = Array.isArray(targetEp.videos) ? targetEp.videos : [];
    const free1080 = epVideos.find(
      (v: any) => Number(v?.resolution) >= 3 && v?.premiumProPermission === false,
    );
    const reqBase = {
      mode: "1",
      appMarket: "GuanWang",
      clientType: CASTLE_CLIENT_TYPE,
      woolUser: "false",
      apkSignKey: CASTLE_APK_SIGN_KEY,
      androidVersion: "13",
      movieId: targetMovieId,
      episodeId: String(targetEp.id),
      isNewUser: "true",
      packageName: CASTLE_PACKAGE,
      ...(pickedTrack?.languageId ? { languageId: pickedTrack.languageId } : {}),
    };
    const [vid, vid1080] = await Promise.all([
      castlePost(sess, "film-api/v2.0.1/movie/getVideo2", { ...reqBase, resolution: "2" }),
      free1080
        ? castlePost(sess, "film-api/v2.0.1/movie/getVideo2", { ...reqBase, resolution: String(free1080.resolution) }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const streamData = vid?.data;
    if (!streamData || isCastlePreviewStream(streamData)) return [];

    const baseUrl = String(streamData.videoUrl || "").trim();
    const out: CastleFilmSource[] = [];

    // Probe optional unsigned 1080p CDN upgrade (never rewrite signed Google-Edge-Cache URLs)
    if (!isSignedCastleUrl(baseUrl) && baseUrl.includes("/720/")) {
      const fhdUrl = baseUrl.replace("/720/", "/1080/");
      try {
        const probe = await fetch(fhdUrl, {
          method: "HEAD",
          headers: { "User-Agent": CASTLE_UA },
          signal: AbortSignal.timeout(2500),
        });
        if (probe.ok) {
          const src1080: CastleFilmSource = {
            site: "cs",
            serverCode: "CS",
            label: "السيرفر CS",
            tier: "1080p FHD",
            quality: "1080p",
            url: fhdUrl,
            directUrl: fhdUrl,
            isEmbed: false,
            type: "hls",
            directType: "hls",
            hardsubbed: false,
            downloadableOnPhone: true,
            headers: { "User-Agent": CASTLE_UA },
            audioLanguage: pickedTrack?.languageName || undefined,
          };
          out.push(src1080);
          opts.onSource?.(src1080);
        }
      } catch {
        // 1080p optional
      }
    }

    const src720: CastleFilmSource = {
      site: "cs",
      serverCode: "CS",
      label: "السيرفر CS",
      tier: "720p HD",
      quality: "720p",
      url: baseUrl,
      directUrl: baseUrl,
      isEmbed: false,
      type: "hls",
      directType: "hls",
      hardsubbed: false,
      downloadableOnPhone: true,
      headers: { "User-Agent": CASTLE_UA },
      audioLanguage: pickedTrack?.languageName || undefined,
    };
    out.push(src720);
    opts.onSource?.(src720);

    _resultCache.set(cacheKey, { sources: out, ts: Date.now() });
    if (_resultCache.size > 400) {
      const firstKey = _resultCache.keys().next().value;
      if (firstKey) _resultCache.delete(firstKey);
    }
    return out;
  } catch {
    return [];
  }
}
