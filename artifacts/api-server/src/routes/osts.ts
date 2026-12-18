import { Router, type Request, type Response } from "express";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const router = Router();

export type AnimeOstItem = {
  id: string;
  type: "OP" | "ED";
  sequence: number;
  title: string;
  artists: string[];
  episodes: string;
  version: number | null;
  audioUrl: string | null;
  videoUrl: string | null;
  videoUrlHd: string | null;
  resolution: number | null;
  resolutionHd: number | null;
  audioSize: number | null;
  videoSize: number | null;
  videoSizeHd: number | null;
  source: "AnimeThemes";
};

type OstPayload = {
  animeId: number;
  idMal: number | null;
  title: string;
  count: number;
  items: AnimeOstItem[];
  source: "AnimeThemes";
  sourceUrl: string;
  attribution: string;
};

// Server-only metadata cache: phones stream media directly from AnimeThemes
// and never refetch the catalog on every details-page open.
const CACHE_DIR = process.env.OST_CACHE_DIR || "/opt/nova-cache/osts";
const FRESH_MS = 7 * 24 * 60 * 60 * 1000;
const STALE_MS = 30 * 24 * 60 * 60 * 1000;
const cache = new Map<number, { at: number; payload: OstPayload }>();
const inflight = new Map<number, Promise<OstPayload | null>>();

async function readDisk(animeId: number) {
  try {
    const parsed = JSON.parse(await readFile(join(CACHE_DIR, `${animeId}.json`), "utf8"));
    // Payloads cached before videoUrlHd existed are treated as misses so
    // phones get the lighter encode without waiting out the fresh window.
    if (parsed?.payload && Number.isFinite(parsed.at) && parsed.payload.items?.every((i: any) => "videoSize" in i)) return parsed as { at: number; payload: OstPayload };
  } catch { /* cache miss */ }
  return null;
}

async function writeDisk(animeId: number, entry: { at: number; payload: OstPayload }) {
  try {
    await mkdir(CACHE_DIR, { recursive: true });
    const target = join(CACHE_DIR, `${animeId}.json`);
    const temp = `${target}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(entry), "utf8");
    await rename(temp, target);
  } catch { /* accelerator only; never break the API */ }
}

function cleanUrl(raw: unknown): string {
  const url = String(raw || "").trim();
  return /^https:\/\//i.test(url) ? url : "";
}

async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = 8000): Promise<any | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Accept: "application/json",
          "User-Agent": "AnimeNova/1.0 (+https://anime-nova.top; non-commercial, no ads/subscriptions)",
          ...(init.headers || {}),
        },
      });
      if (res.ok) return await res.json();
      if (![429, 500, 502, 503, 504].includes(res.status) || attempt === 1) return null;
    } catch {
      if (attempt === 1) return null;
    }
    await new Promise((resolve) => setTimeout(resolve, 900));
  }
  return null;
}

async function fetchAniList(animeId: number): Promise<any | null> {
  const query = `query ($id: Int) {
    Media(id: $id, type: ANIME) {
      id idMal isAdult
      title { romaji english native }
      synonyms
    }
  }`;
  const body = JSON.stringify({ query, variables: { id: animeId } });
  const direct = await fetchJson("https://graphql.anilist.co", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://anilist.co", Referer: "https://anilist.co/" },
    body,
  }, 6000);
  if (direct?.data?.Media) return direct.data.Media;
  const proxied = await fetchJson("https://anime-nova.top/api/anilist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  }, 6000);
  return proxied?.data?.Media || null;
}

// AnimeThemes' old REST host (api.animethemes.moe) is retired and answers
// 503; the live catalog is the GraphQL API on rs.animethemes.moe.
const THEME_FIELDS = `
  id slug title { romaji english }
  themes {
    id type sequence slug
    song { title { romaji native } staff { role relevance artist { name { main } } } }
    entries { episodes version nsfw videos { nodes {
      id basename link resolution size source tags lyrics nc audio { link size }
    } } }
  }`;

async function fetchGraphQL(query: string, variables: Record<string, unknown>): Promise<any | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("https://rs.animethemes.moe/graphql", {
        method: "POST",
        signal: AbortSignal.timeout(10000),
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "AnimeNova/1.0 (+https://anime-nova.top; non-commercial, no ads/subscriptions)",
        },
        body: JSON.stringify({ query, variables }),
      });
      if (res.ok) {
        const json: any = await res.json().catch(() => null);
        return json?.data || null;
      }
      if (![429, 500, 502, 503, 504].includes(res.status) || attempt === 2) return null;
      const retryAfter = Number(res.headers.get("retry-after") || 0);
      const waitMs = retryAfter > 0 ? Math.min(retryAfter * 1000, 15000) : 1200 * (attempt + 1);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    } catch {
      if (attempt === 2) return null;
      await new Promise((resolve) => setTimeout(resolve, 1200 * (attempt + 1)));
    }
  }
  return null;
}

async function fetchByExternal(site: "ANILIST" | "MAL", id: number): Promise<any | null> {
  const data = await fetchGraphQL(
    `query ($site: ResourceSite!, $id: [Int!]) {
       filterAnimeByExternalSite(site: $site, id: $id) { ${THEME_FIELDS} }
     }`,
    { site, id: [id] },
  );
  const rows = Array.isArray(data?.filterAnimeByExternalSite) ? data.filterAnimeByExternalSite : [];
  return rows[0] || null;
}

function slugify(value: unknown): string {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

async function fetchBySlug(titles: string[]): Promise<any | null> {
  const slugs = [...new Set(titles.map(slugify).filter(Boolean))].slice(0, 2);
  for (const slug of slugs) {
    const data = await fetchGraphQL(
      `query ($slug: String!) { anime(slug: $slug) { ${THEME_FIELDS} } }`,
      { slug },
    );
    if (data?.anime) return data.anime;
  }
  return null;
}

function videoScore(video: any, entry: any): number {
  const resolution = Number(video?.resolution || 0);
  const tags = String(video?.tags || "").toUpperCase();
  let score = Math.min(resolution, 1080);
  if (entry?.nsfw) score -= 5000;
  if (tags.includes("NC")) score += 120; // creditless preferred for viewing
  if (String(video?.source || "").toUpperCase() === "BD") score += 60;
  if (video?.audio?.link) score += 40;
  if (video?.lyrics) score += 10;
  return score;
}

function toItems(anime: any): AnimeOstItem[] {
  const themes = Array.isArray(anime?.themes) ? anime.themes : [];
  const items: AnimeOstItem[] = [];
  for (const theme of themes) {
    const type = String(theme?.type || "").toUpperCase();
    if (type !== "OP" && type !== "ED") continue;
    const entries = Array.isArray(theme?.entries) ? theme.entries : [];
    let best: { entry: any; video: any; score: number } | null = null;
    let bestLight: { entry: any; video: any; score: number } | null = null;
    for (const entry of entries) {
      for (const video of Array.isArray(entry?.videos?.nodes) ? entry.videos.nodes : []) {
        const score = videoScore(video, entry);
        if (!best || score > best.score) best = { entry, video, score };
        if (Number(video?.resolution || 0) <= 720 && !entry?.nsfw) {
          const size = Number(video?.size || 0) || Number.MAX_SAFE_INTEGER;
          const cur = Number(bestLight?.video?.size || 0) || Number.MAX_SAFE_INTEGER;
          if (!bestLight || size < cur) bestLight = { entry, video, score };
        }
      }
    }
    if (!best) continue;
    const light = bestLight || best;
    const audioUrl = cleanUrl(best.video?.audio?.link) || cleanUrl(light.video?.audio?.link) || null;
    const videoUrl = cleanUrl(light.video?.link) || null;
    const videoUrlHd = cleanUrl(best.video?.link) || null;
    if (!audioUrl && !videoUrl) continue;
    const staff = Array.isArray(theme?.song?.staff) ? theme.song.staff : [];
    const performers = staff.filter((row: any) => /performance/i.test(String(row?.role || "")));
    const artists = [...new Set((performers.length ? performers : staff)
      .map((row: any) => String(row?.artist?.name?.main || "").trim())
      .filter(Boolean))];
    items.push({
      id: `${type}${Number(theme?.sequence || items.length + 1)}-${best.video?.id || best.video?.basename || items.length}`,
      type,
      sequence: Number(theme?.sequence || 0),
      title: String(theme?.song?.title?.romaji || theme?.song?.title?.native || `${type}${theme?.sequence || ""}`).trim(),
      artists,
      episodes: String(best.entry?.episodes || "").trim(),
      version: Number(best.entry?.version || 0) || null,
      audioUrl,
      videoUrl,
      videoUrlHd,
      resolution: Number(light.video?.resolution || 0) || null,
      resolutionHd: Number(best.video?.resolution || 0) || null,
      audioSize: Number(best.video?.audio?.size || light.video?.audio?.size || 0) || null,
      videoSize: Number(light.video?.size || 0) || null,
      videoSizeHd: Number(best.video?.size || 0) || null,
      source: "AnimeThemes",
    });
  }
  return items.sort((a, b) =>
    a.type === b.type ? a.sequence - b.sequence : a.type === "OP" ? -1 : 1,
  );
}

async function buildPayload(animeId: number): Promise<OstPayload | null> {
  const media = await fetchAniList(animeId);
  if (!media || media.isAdult) return null;
  const title = String(media.title?.romaji || media.title?.english || media.title?.native || "").trim();
  const idMal = Number(media.idMal || 0) || null;
  const titles = [media.title?.romaji, media.title?.english, media.title?.native,
    ...(Array.isArray(media.synonyms) ? media.synonyms : [])].filter(Boolean);
  const anime = await fetchByExternal("ANILIST", animeId)
    || (idMal ? await fetchByExternal("MAL", idMal) : null)
    || await fetchBySlug(titles);
  if (!anime) return null;
  const items = toItems(anime);
  const slug = String(anime.slug || "").trim();
  return {
    animeId,
    idMal,
    title,
    count: items.length,
    items,
    source: "AnimeThemes",
    sourceUrl: slug ? `https://animethemes.moe/anime/${encodeURIComponent(slug)}` : "https://animethemes.moe",
    attribution: "الشارات من AnimeThemes",
  };
}

function refresh(animeId: number): Promise<OstPayload | null> {
  const existing = inflight.get(animeId);
  if (existing) return existing;
  const job = buildPayload(animeId)
    .then(async (payload) => {
      if (payload) {
        const entry = { at: Date.now(), payload };
        cache.set(animeId, entry);
        await writeDisk(animeId, entry);
      }
      return payload;
    })
    .catch(() => null)
    .finally(() => inflight.delete(animeId));
  inflight.set(animeId, job);
  return job;
}

router.get("/anime/:id/osts", async (req: Request, res: Response) => {
  // Immediate kill switch if AnimeThemes asks us to stop.
  if (process.env.ANIMETHEMES_DISABLED === "1") {
    return res.status(503).json({ error: "osts_disabled", count: 0, items: [] });
  }
  const animeId = Number(req.params.id || 0);
  if (!Number.isSafeInteger(animeId) || animeId <= 0) {
    return res.status(400).json({ error: "invalid_anime_id" });
  }
  const now = Date.now();
  let entry = cache.get(animeId) || null;
  if (!entry) {
    entry = await readDisk(animeId);
    if (entry) cache.set(animeId, entry);
  }
  if (entry && now - entry.at < FRESH_MS) return res.json(entry.payload);
  if (entry && now - entry.at < STALE_MS) {
    void refresh(animeId);
    return res.json(entry.payload);
  }
  const payload = await refresh(animeId);
  if (payload) return res.json(payload);
  if (entry) return res.json(entry.payload);
  return res.status(502).json({ error: "ost_source_unavailable", count: 0, items: [] });
});

export default router;
