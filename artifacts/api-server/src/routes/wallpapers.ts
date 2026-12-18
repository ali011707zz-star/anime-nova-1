import { Router, type Request, type Response } from "express";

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
  items: WallpaperItem[];
  sources: string[];
};

const cache = new Map<number, { at: number; payload: WallpaperPayload }>();
const TTL = 12 * 60 * 60 * 1000;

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
    .replace("hqdefault.jpg", "maxresdefault.jpg");
}

async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = 7000): Promise<any | null> {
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
      streamingEpisodes { title thumbnail site }
      characters(sort: [ROLE, RELEVANCE], page: 1, perPage: 25) {
        edges { role node { id name { full } image { large } } }
      }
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
  }, 9000);
  if (direct?.data?.Media) return direct.data.Media;
  // AniList sometimes rate-limits the VPS IP; our own cached proxy is the fallback.
  const proxied = await fetchJson("https://anime-nova.top/api/anilist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  }, 9000);
  return proxied?.data?.Media || null;
}

async function fetchMalPictures(idMal: number | null): Promise<WallpaperItem[]> {
  if (!idMal) return [];
  const json = await fetchJson(`https://api.jikan.moe/v4/anime/${idMal}/pictures`, {}, 8000);
  const rows = Array.isArray(json?.data) ? json.data : [];
  return rows.flatMap((row: any, index: number) => {
    const url = cleanUrl(row?.jpg?.large_image_url || row?.jpg?.image_url || row?.webp?.large_image_url);
    if (!url) return [];
    return [{
      id: `mal-${index}-${url}`,
      url,
      thumbUrl: cleanUrl(row?.jpg?.small_image_url || row?.jpg?.image_url) || url,
      title: "بوستر MyAnimeList",
      kind: "poster" as const,
      source: "MyAnimeList" as const,
    }];
  });
}

async function fetchKitsu(title: string, englishTitle = ""): Promise<WallpaperItem[]> {
  if (!title) return [];
  const url = `https://kitsu.io/api/edge/anime?filter[text]=${encodeURIComponent(title)}&page[limit]=5&fields[anime]=canonicalTitle,titles,posterImage,coverImage`;
  const json = await fetchJson(url, { headers: { Accept: "application/vnd.api+json" } }, 8000);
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
  if (poster) out.push({ id: `kitsu-poster-${picked.id}`, url: poster, thumbUrl: cleanUrl(attrs.posterImage?.small) || poster, title: "بوستر Kitsu", kind: "poster", source: "Kitsu" });
  if (cover) out.push({ id: `kitsu-cover-${picked.id}`, url: cover, thumbUrl: cleanUrl(attrs.coverImage?.small) || cover, title: "خلفية Kitsu", kind: "banner", source: "Kitsu" });
  return out;
}

async function fetchAniZip(animeId: number): Promise<WallpaperItem[]> {
  const json = await fetchJson(`https://api.ani.zip/mappings?anilist_id=${animeId}`, {}, 8000);
  const rows = Array.isArray(json?.images) ? json.images : [];
  return rows.flatMap((row: any, index: number) => {
    const type = String(row?.coverType || "");
    if (!/poster|fanart|banner|background/i.test(type)) return [];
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

router.get("/anime/:id/wallpapers", async (req: Request, res: Response) => {
  const animeId = Number(req.params.id || 0);
  if (!Number.isSafeInteger(animeId) || animeId <= 0) {
    return res.status(400).json({ error: "invalid_anime_id" });
  }
  const cached = cache.get(animeId);
  if (cached && Date.now() - cached.at < TTL) {
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.json(cached.payload);
  }

  const media = await fetchAniList(animeId);
  if (!media || media.isAdult) {
    if (cached) return res.json(cached.payload);
    return res.status(media ? 404 : 502).json({ error: media ? "wallpapers_unavailable" : "wallpaper_source_unavailable", count: 0, items: [] });
  }

  const title = String(media.title?.romaji || media.title?.english || media.title?.native || "").trim();
  const idMal = Number(media.idMal || 0) || null;
  const [malItems, kitsuItems, aniZipItems] = await Promise.all([
    fetchMalPictures(idMal),
    fetchKitsu(title, String(media.title?.english || "")),
    fetchAniZip(animeId),
  ]);

  const items: WallpaperItem[] = [];
  const add = (item: WallpaperItem | null) => {
    if (!item?.url) return;
    const key = item.url.replace(/[?#].*$/, "").toLowerCase();
    if (items.some((existing) => existing.url.replace(/[?#].*$/, "").toLowerCase() === key)) return;
    items.push(item);
  };

  const banner = cleanUrl(media.bannerImage);
  if (banner) add({ id: `anilist-banner-${animeId}`, url: banner, thumbUrl: banner, title: "الخلفية الرسمية", kind: "banner", source: "AniList" });
  const cover = upgradeUrl(cleanUrl(media.coverImage?.extraLarge || media.coverImage?.large));
  if (cover) add({ id: `anilist-cover-${animeId}`, url: cover, thumbUrl: cleanUrl(media.coverImage?.large) || cover, title: "البوستر الرسمي", kind: "poster", source: "AniList" });
  aniZipItems.forEach(add);
  malItems.forEach(add);
  kitsuItems.forEach(add);

  const trailer = upgradeUrl(cleanUrl(media.trailer?.thumbnail));
  if (trailer) add({ id: `anilist-trailer-${animeId}`, url: trailer, thumbUrl: cleanUrl(media.trailer?.thumbnail) || trailer, title: "صورة العرض التشويقي", kind: "trailer", source: "AniList" });

  for (const [index, episode] of (Array.isArray(media.streamingEpisodes) ? media.streamingEpisodes : []).entries()) {
    const url = cleanUrl(episode?.thumbnail);
    if (url) add({ id: `anilist-episode-${index}-${url}`, url, thumbUrl: url, title: String(episode?.title || `لقطة حلقة ${index + 1}`), kind: "episode", source: "AniList" });
  }
  for (const edge of media.characters?.edges || []) {
    const node = edge?.node;
    const url = cleanUrl(node?.image?.large);
    if (url) add({ id: `anilist-character-${node?.id || url}`, url, thumbUrl: url, title: String(node?.name?.full || "شخصية"), kind: "character", source: "AniList" });
  }

  const finalItems = items.slice(0, 60);
  const payload: WallpaperPayload = {
    animeId,
    idMal,
    title,
    count: finalItems.length,
    items: finalItems,
    sources: Array.from(new Set(finalItems.map((item) => item.source))),
  };
  cache.set(animeId, { at: Date.now(), payload });
  res.setHeader("Cache-Control", "public, max-age=3600");
  return res.json(payload);
});

export default router;
