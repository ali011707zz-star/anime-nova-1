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
  resolution: number | null;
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
    if (parsed?.payload && Number.isFinite(parsed.at)) return parsed as { at: number; payload: OstPayload };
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

const INCLUDE = [
  "animethemes.animethemeentries.videos.audio",
  "animethemes.song.artists",
  "animesynonyms",
].join(",");

async function fetchByMal(idMal: number): Promise<any | null> {
  const params = new URLSearchParams({
    include: INCLUDE,
    "filter[has]": "resources",
    "filter[site]": "myanimelist",
    "filter[external_id]": String(idMal),
    "page[size]": "1",
  });
  const json = await fetchJson(`https://api.animethemes.moe/anime?${params.toString()}`);
  const rows = Array.isArray(json?.anime) ? json.anime : [];
  return rows[0] || null;
}

function normalizeTitle(value: unknown): string {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff]+/g, " ")
    .trim();
}

async function fetchByTitle(titles: string[]): Promise<any | null> {
  const wanted = new Set(titles.map(normalizeTitle).filter(Boolean));
  if (!wanted.size) return null;
  for (const title of titles.filter(Boolean).slice(0, 2)) {
    const params = new URLSearchParams({ q: title, include: INCLUDE, "page[size]": "10" });
    const json = await fetchJson(`https://api.animethemes.moe/anime?${params.toString()}`);
    const rows = Array.isArray(json?.anime) ? json.anime : [];
    const exact = rows.find((row: any) => {
      const names = [row?.name, ...(Array.isArray(row?.animesynonyms) ? row.animesynonyms.map((s: any) => s?.text || s?.name) : [])];
      return names.some((name) => wanted.has(normalizeTitle(name)));
    });
    if (exact) return exact;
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
  const themes = Array.isArray(anime?.animethemes) ? anime.animethemes : [];
  const items: AnimeOstItem[] = [];
  for (const theme of themes) {
    const type = String(theme?.type || "").toUpperCase();
    if (type !== "OP" && type !== "ED") continue;
    const entries = Array.isArray(theme?.animethemeentries) ? theme.animethemeentries : [];
    let best: { entry: any; video: any; score: number } | null = null;
    for (const entry of entries) {
      for (const video of Array.isArray(entry?.videos) ? entry.videos : []) {
        const score = videoScore(video, entry);
        if (!best || score > best.score) best = { entry, video, score };
      }
    }
    if (!best) continue;
    const audioUrl = cleanUrl(best.video?.audio?.link) || null;
    const videoUrl = cleanUrl(best.video?.link) || null;
    if (!audioUrl && !videoUrl) continue;
    const artists = (Array.isArray(theme?.song?.artists) ? theme.song.artists : [])
      .map((artist: any) => String(artist?.name || "").trim())
      .filter(Boolean);
    items.push({
      id: `${type}${Number(theme?.sequence || items.length + 1)}-${best.video?.id || best.video?.basename || items.length}`,
      type,
      sequence: Number(theme?.sequence || 0),
      title: String(theme?.song?.title || `${type}${theme?.sequence || ""}`).trim(),
      artists,
      episodes: String(best.entry?.episodes || "").trim(),
      version: Number(best.entry?.version || 0) || null,
      audioUrl,
      videoUrl,
      resolution: Number(best.video?.resolution || 0) || null,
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
  const anime = (idMal ? await fetchByMal(idMal) : null) || await fetchByTitle(titles);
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
