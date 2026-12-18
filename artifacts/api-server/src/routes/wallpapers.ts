import { Router, type Request, type Response } from "express";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const router = Router();

type WallpaperItem = {
  id: string;
  url: string;
  thumbUrl: string;
  title: string;
  kind: "banner" | "poster" | "fanart" | "episode" | "character" | "trailer";
  source: "AniList" | "MyAnimeList" | "Kitsu" | "AniZip";
};

type WallpaperPayload = {
  animeId: number;
  idMal: number | null;
  title: string;
  count: number;
  cardImageUrl: string | null;
  items: WallpaperItem[];
  sources: string[];
};

// Server-only cache (metadata/links on disk) so phones never refetch slowly
// after an API restart and never store a large image cache themselves.
const CACHE_DIR = process.env.WALLPAPER_CACHE_DIR || "/opt/nova-cache/wallpapers";
const FRESH_MS = 24 * 60 * 60 * 1000;
const STALE_MS = 7 * 24 * 60 * 60 * 1000;
const cache = new Map<number, { at: number; payload: WallpaperPayload }>();
const inflight = new Map<number, Promise<WallpaperPayload | null>>();

async function readDisk(animeId: number) {
  try {
    const parsed = JSON.parse(await readFile(join(CACHE_DIR, `${animeId}.json`), "utf8"));
    if (parsed?.payload && Number.isFinite(parsed.at)) return parsed as { at: number; payload: WallpaperPayload };
  } catch { /* cache miss */ }
  return null;
}

async function writeDisk(animeId: number, entry: { at: number; payload: WallpaperPayload }) {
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
  if (!/^https:\/\//i.test(url)) return "";
  if (/\/default\.(?:jpe?g|png|webp)(?:[?#]|$)/i.test(url)) return "";
  return url;
}

function upgradeUrl(url: string): string {
  return url
    .replace("/cover/medium/", "/cover/large/")
    .replace("/cover/small/", "/cover/large/")
    .replace("hqdefault.jpg", "maxresdefault.jpg")
    .replace("sddefault.jpg", "maxresdefault.jpg");
}

async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = 5000): Promise<any | null> {
  try {
    const res = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: "application/json",
        "User-Agent": "AnimeNova/1.0 (+https://anime-nova.top)",
        ...(init.headers || {}),
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchAniList(animeId: number): Promise<any | null> {
  const query = `query ($id: Int) {
    Media(id: $id, type: ANIME) {
      id idMal isAdult
      title { romaji english native }
      coverImage { extraLarge large }
      bannerImage
      trailer { thumbnail }
    }
  }`;
  const body = JSON.stringify({ query, variables: { id: animeId } });
  const direct = await fetchJson("https://graphql.anilist.co", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://anilist.co",
      Referer: "https://anilist.co/",
    },
    body,
  }, 6000);
  if (direct?.data?.Media) return direct.data.Media;
  // AniList sometimes rate-limits the VPS IP; our own cached proxy is the fallback.
  const proxied = await fetchJson("https://anime-nova.top/api/anilist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  }, 6000);
  return proxied?.data?.Media || null;
}

async function fetchMalPictures(idMal: number | null): Promise<WallpaperItem[]> {
  if (!idMal) return [];
  const json = await fetchJson(`https://api.jikan.moe/v4/anime/${idMal}/pictures`, {}, 5000);
  const rows = Array.isArray(json?.data) ? json.data : [];
  return rows.flatMap((row: any, index: number) => {
    const url = cleanUrl(row?.jpg?.large_image_url || row?.jpg?.image_url || row?.webp?.large_image_url);
    if (!url) return [];
    return [{
      id: `mal-${index}-${url}`,
      url,
      thumbUrl: cleanUrl(row?.jpg?.image_url) || url,
      title: "بوستر MyAnimeList",
      kind: "poster" as const,
      source: "MyAnimeList" as const,
    }];
  });
}

async function fetchKitsu(title: string, englishTitle = ""): Promise<WallpaperItem[]> {
  if (!title) return [];
  const url = `https://kitsu.io/api/edge/anime?filter[text]=${encodeURIComponent(title)}&page[limit]=5&fields[anime]=canonicalTitle,titles,posterImage,coverImage`;
  const json = await fetchJson(url, { headers: { Accept: "application/vnd.api+json" } }, 5000);
  const rows = Array.isArray(json?.data) ? json.data : [];
  const normalize = (value: unknown) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const wantedSets = [title, englishTitle].map(normalize).filter(Boolean).map((v) => new Set(v.split(" ")));
  let picked: any = null;
  let bestScore = 0;
  for (const row of rows) {
    const names = [row?.attributes?.canonicalTitle, row?.attributes?.titles?.en, row?.attributes?.titles?.en_jp].map(normalize).filter(Boolean);
    for (const name of names) {
      const tokens = new Set(name.split(" "));
      for (const wanted of wantedSets) {
        const overlap = [...wanted].filter((token) => tokens.has(token)).length;
        const score = overlap / Math.max(wanted.size, tokens.size, 1);
        if (score > bestScore) { bestScore = score; picked = row; }
      }
    }
  }
  if (bestScore < 0.55) picked = null;
  if (!picked) return [];
  const attrs = picked.attributes || {};
  const out: WallpaperItem[] = [];
  const poster = cleanUrl(attrs.posterImage?.original || attrs.posterImage?.large);
  const cover = cleanUrl(attrs.coverImage?.original || attrs.coverImage?.large);
  if (poster) out.push({ id: `kitsu-poster-${picked.id}`, url: poster, thumbUrl: cleanUrl(attrs.posterImage?.medium || attrs.posterImage?.small) || poster, title: "بوستر Kitsu", kind: "poster", source: "Kitsu" });
  if (cover) out.push({ id: `kitsu-cover-${picked.id}`, url: cover, thumbUrl: cleanUrl(attrs.coverImage?.medium || attrs.coverImage?.small) || cover, title: "خلفية Kitsu", kind: "banner", source: "Kitsu" });
  return out;
}

async function fetchAniZip(animeId: number): Promise<WallpaperItem[]> {
  const json = await fetchJson(`https://api.ani.zip/mappings?anilist_id=${animeId}`, {}, 5000);
  const rows = Array.isArray(json?.images) ? json.images : [];
  return rows.flatMap((row: any, index: number) => {
    const type = String(row?.coverType || "");
    if (!/poster|fanart|background/i.test(type)) return []; // skip clearlogo / thin graphical banners
    const url = cleanUrl(row?.url);
    if (!url) return [];
    return [{
      id: `anizip-${index}-${url}`,
      url,
      thumbUrl: url,
      title: /fanart|background/i.test(type) ? "خلفية عريضة" : "بوستر",
      kind: /fanart|background/i.test(type) ? "fanart" as const : "poster" as const,
      source: "AniZip" as const,
    }];
  });
}

async function buildPayload(animeId: number): Promise<WallpaperPayload | null> {
  // AniZip does not depend on AniList, so fetch both at once.
  const [media, aniZipItems] = await Promise.all([fetchAniList(animeId), fetchAniZip(animeId)]);
  if (!media || media.isAdult) return null;

  const title = String(media.title?.romaji || media.title?.english || media.title?.native || "").trim();
  const idMal = Number(media.idMal || 0) || null;
  const [malItems, kitsuItems] = await Promise.all([
    fetchMalPictures(idMal),
    fetchKitsu(title, String(media.title?.english || "")),
  ]);

  const items: WallpaperItem[] = [];
  const seen = new Set<string>();
  const add = (item: WallpaperItem | null) => {
    if (!item?.url) return;
    // Canonical key: same image at another size/host path counts once.
    let key = item.url.replace(/[?#].*$/, "").toLowerCase();
    try {
      const u = new URL(item.url);
      key = u.hostname + u.pathname
        .replace(/\/(?:original|w\d+|large|medium|small)\//gi, "/")
        .replace(/\/cover\/(?:extraLarge|large|medium|small)\//gi, "/cover/")
        .toLowerCase();
    } catch { /* keep string key */ }
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };

  const banner = cleanUrl(media.bannerImage);
  if (banner) add({ id: `anilist-banner-${animeId}`, url: banner, thumbUrl: banner, title: "الخلفية الرسمية", kind: "banner", source: "AniList" });
  const cover = upgradeUrl(cleanUrl(media.coverImage?.extraLarge || media.coverImage?.large));
  if (cover) add({ id: `anilist-cover-${animeId}`, url: cover, thumbUrl: cleanUrl(media.coverImage?.large) || cover, title: "البوستر الرسمي", kind: "poster", source: "AniList" });
  aniZipItems.forEach(add);
  malItems.forEach(add);
  kitsuItems.forEach(add);

  // Weak filler (episode stills / small character art) is intentionally not
  // included; the trailer still is only a last resort for sparse works.
  const trailer = upgradeUrl(cleanUrl(media.trailer?.thumbnail));
  if (trailer && items.length < 6) add({ id: `anilist-trailer-${animeId}`, url: trailer, thumbUrl: cleanUrl(media.trailer?.thumbnail) || trailer, title: "صورة العرض التشويقي", kind: "trailer", source: "AniList" });

  const finalItems = items.slice(0, 48);
  return {
    animeId,
    idMal,
    title,
    count: finalItems.length,
    cardImageUrl: finalItems.find((item) => item.kind === "banner" || item.kind === "fanart")?.thumbUrl || finalItems[0]?.thumbUrl || banner || cover || null,
    items: finalItems,
    sources: Array.from(new Set(finalItems.map((item) => item.source))),
  };
}

function refresh(animeId: number): Promise<WallpaperPayload | null> {
  const existing = inflight.get(animeId);
  if (existing) return existing;
  const job = buildPayload(animeId)
    .then(async (payload) => {
      if (payload && payload.count > 0) {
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

router.get("/anime/:id/wallpapers", async (req: Request, res: Response) => {
  const animeId = Number(req.params.id || 0);
  if (!Number.isSafeInteger(animeId) || animeId <= 0) {
    return res.status(400).json({ error: "invalid_anime_id" });
  }
  let entry = cache.get(animeId) || await readDisk(animeId);
  if (entry) cache.set(animeId, entry);
  const age = entry ? Date.now() - entry.at : Number.POSITIVE_INFINITY;

  if (entry && age < STALE_MS) {
    if (age >= FRESH_MS) void refresh(animeId); // stale-while-revalidate
    res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
    res.setHeader("X-Wallpaper-Cache", age < FRESH_MS ? "fresh" : "stale");
    return res.json(entry.payload);
  }

  const payload = await refresh(animeId);
  if (!payload) {
    if (entry) return res.json(entry.payload);
    return res.status(502).json({ error: "wallpaper_source_unavailable", count: 0, items: [] });
  }
  res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
  res.setHeader("X-Wallpaper-Cache", "miss");
  return res.json(payload);
});

export default router;
