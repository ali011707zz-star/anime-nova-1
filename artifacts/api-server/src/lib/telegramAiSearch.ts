import { fetchViaRemoteWorker } from "./remoteAssistantClient.js";
import { findArabicAnimeTitles } from "./arabicAnimeTitles.js";
import { searchTelegramSeriesByTitle, autoResolvePosterMetadata } from "./telegramStorage.js";
import { normalizeMediaTitle, type TgMediaSection } from "./telegramStorageLogic.mjs";
import {
  extractCandidateEpisodeLinksFromHtml,
  isSafePublicMediaUrl,
} from "./telegramAutoUploaderLogic.mjs";
import { extractBestPosterFromHtml, normalizeResolvedPosterUrl } from "./telegramPosterLogic.mjs";
import {
  getSectionHashtag,
  type AiGroundedSearchHit,
  type AiInspectedPage,
  type AiSearchIntents,
} from "./telegramAiAssistantLogic.mjs";

function internalApiBase(): string {
  const configured = process.env.NOVA_INTERNAL_API_URL?.trim().replace(/\/+$/, "");
  if (configured) return configured;
  const port = Number.parseInt(process.env.PORT || "5000", 10);
  return `http://127.0.0.1:${Number.isInteger(port) && port > 0 && port <= 65_535 ? port : 5000}`;
}

function publicApiBase(): string {
  return String(process.env.PUBLIC_SITE_URL || "https://anime-nova.top").replace(/\/+$/, "");
}

function scoreTitleMatch(query: string, candidateA: string, candidateB = ""): number {
  const q = normalizeMediaTitle(query);
  if (!q) return 0;
  const candidates = [candidateA, candidateB].map((c) => normalizeMediaTitle(c)).filter(Boolean);
  let best = 0;
  const qTokens = q.split(" ").filter((t) => t.length >= 2);
  for (const c of candidates) {
    if (c === q) return 100;
    if (c.startsWith(q) || q.startsWith(c)) best = Math.max(best, 90);
    else if (c.includes(q)) best = Math.max(best, 84);
    else if (q.includes(c) && c.length >= 3) best = Math.max(best, 76);
    if (qTokens.length > 0) {
      const cTokens = c.split(" ");
      const matched = qTokens.filter((qt) => cTokens.some((ct) => ct === qt || (qt.length >= 3 && ct.includes(qt)))).length;
      const ratio = matched / qTokens.length;
      if (ratio >= 1) best = Math.max(best, 82);
      else if (ratio >= 0.6) best = Math.max(best, Math.round(52 + ratio * 25));
    }
  }
  return best;
}

function normalizeHttpPoster(raw: unknown): string | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.startsWith("/")) {
    return `${publicApiBase()}${s}`;
  }
  const normalized = normalizeResolvedPosterUrl(s, publicApiBase());
  if (normalized && isSafePublicMediaUrl(normalized)) return normalized;
  return isSafePublicMediaUrl(s) ? s : null;
}

async function fetchJsonSafe(url: string, timeoutMs = 4500, headers: Record<string, string> = {}): Promise<any | null> {
  try {
    const r = await fetch(url, {
      headers: { Accept: "application/json", ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function searchAniListByText(query: string): Promise<Array<{
  id: number;
  titleRomaji: string;
  titleEnglish: string;
  episodes: number | null;
  year: number | null;
  posterUrl: string | null;
}>> {
  try {
    const gql = `query($search:String){Page(perPage:5){media(search:$search,type:ANIME,isAdult:false){id title{romaji english} episodes seasonYear coverImage{extraLarge large}}}}`;
    const r = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query: gql, variables: { search: query } }),
      signal: AbortSignal.timeout(4500),
    });
    if (!r.ok) return [];
    const d: any = await r.json().catch(() => null);
    const media = Array.isArray(d?.data?.Page?.media) ? d.data.Page.media : [];
    return media.map((m: any) => ({
      id: Number(m.id),
      titleRomaji: String(m.title?.romaji || "").trim(),
      titleEnglish: String(m.title?.english || m.title?.romaji || "").trim(),
      episodes: Number.isInteger(m.episodes) ? m.episodes : null,
      year: Number.isInteger(m.seasonYear) ? m.seasonYear : null,
      posterUrl: normalizeHttpPoster(m.coverImage?.extraLarge || m.coverImage?.large),
    }));
  } catch {
    return [];
  }
}

async function searchJikanByText(query: string): Promise<Array<{
  title: string;
  titleEnglish: string;
  episodes: number | null;
  year: number | null;
  posterUrl: string | null;
}>> {
  const d = await fetchJsonSafe(`https://api.jikan.moe/v4/anime?q=${encodeURIComponent(query)}&limit=4&sfw=true`, 4500);
  const rows = Array.isArray(d?.data) ? d.data : [];
  return rows.map((m: any) => ({
    title: String(m.title_english || m.title || "").trim(),
    titleEnglish: String(m.title_english || m.title || "").trim(),
    episodes: Number.isInteger(m.episodes) ? m.episodes : null,
    year: Number.isInteger(m.year) ? m.year : null,
    posterUrl: normalizeHttpPoster(m.images?.jpg?.large_image_url || m.images?.jpg?.image_url),
  }));
}

export async function inspectUrlsForBotAi(urls: string[]): Promise<AiInspectedPage[]> {
  const targetUrls = urls.slice(0, 2);
  if (targetUrls.length === 0) return [];
  const results = await Promise.all(
    targetUrls.map(async (url): Promise<AiInspectedPage | null> => {
      try {
        const res = await fetchViaRemoteWorker(url, { includeHtml: true, waitMs: 2200 });
        if (!res?.ok) return null;
        const base = res.finalUrl || url;
        let posterUrl: string | null = null;
        if (res.html) {
          const found = extractBestPosterFromHtml(res.html, base);
          posterUrl = normalizeHttpPoster(found);
        }
        let episodeLinks = Array.isArray(res.episodeLinks)
          ? res.episodeLinks
              .filter((e) => e?.url && isSafePublicMediaUrl(e.url))
              .map((e) => {
                const m = (String(e.text || "") + " " + e.url).match(/(?:حلقة|episode|ep|e)\s*[-_:]*(\d{1,4})/i);
                return { url: e.url, episodeNumber: m ? Number.parseInt(m[1], 10) : null };
              })
          : [];
        if (episodeLinks.length === 0 && res.html) {
          episodeLinks = extractCandidateEpisodeLinksFromHtml(res.html, base)
            .slice(0, 30)
            .map((e) => ({ url: e.url, episodeNumber: e.episodeNumber }));
        }
        return {
          url,
          finalUrl: base,
          title: res.title || undefined,
          posterUrl,
          episodeLinks: episodeLinks.slice(0, 25),
          mediaUrls: (res.mediaUrls || []).filter((u) => isSafePublicMediaUrl(u)).slice(0, 10),
          iframes: (res.iframes || []).filter((u) => isSafePublicMediaUrl(u)).slice(0, 6),
        };
      } catch {
        return null;
      }
    })
  );
  return results.filter((x): x is AiInspectedPage => Boolean(x));
}

export async function runGroundedBotCatalogSearch(intents: AiSearchIntents): Promise<AiGroundedSearchHit[]> {
  const queries = (intents.queries || []).slice(0, 2);
  if (queries.length === 0) return [];

  const apiBase = internalApiBase();
  const internalHeaders = { "x-internal": "1" };

  interface ScoredHit extends AiGroundedSearchHit {
    _score: number;
  }
  const scored: ScoredHit[] = [];

  for (const query of queries) {
    const qEnc = encodeURIComponent(query);
    const hasArabic = /[\u0600-\u06FF]/.test(query);

    const [
      tgRows,
      arMatches,
      spJson,
      ctJson,
      sd2Json,
      azJson,
      animJson,
    ] = await Promise.all([
      searchTelegramSeriesByTitle(query, 5).catch(() => []),
      hasArabic ? findArabicAnimeTitles(query).catch(() => []) : Promise.resolve([]),
      fetchJsonSafe(`${apiBase}/api/dubbed/carateen/catalog?q=${qEnc}`, 4500, internalHeaders),
      fetchJsonSafe(`${apiBase}/api/dubbed/search?q=${qEnc}`, 4500, internalHeaders),
      fetchJsonSafe(`${apiBase}/api/dubbed/sd2/catalog?q=${qEnc}&page=1`, 4500, internalHeaders),
      fetchJsonSafe(`${apiBase}/api/dubbed/animezid/catalog?q=${qEnc}&page=1`, 4500, internalHeaders),
      fetchJsonSafe(`${apiBase}/api/animation/search?q=${qEnc}`, 4500, internalHeaders),
    ]);

    // 1. Existing NOVA VIP series
    for (const s of tgRows) {
      const sc = scoreTitleMatch(query, s.title, s.title_en || "");
      if (sc < 55) continue;
      const resolved = normalizeHttpPoster(s.poster_url) ||
        (s.poster_file_id ? `${publicApiBase()}/api/tg-media/poster/${s.id}` : null);
      scored.push({
        _score: sc + (intents.sectionHint === s.section ? 8 : 0),
        title: s.title,
        titleEn: s.title_en,
        section: s.section,
        sourceLabel: "مكتبة NOVA VIP",
        canAutoImport: s.section === "spacetoon" || s.section === "cartoon" || s.section === "cartoon2" || s.section === "dubbed",
        posterUrl: resolved,
        existingSeriesId: s.id,
      });
    }

    // 2. Spacetoon (carateen)
    for (const item of Array.isArray(spJson?.results) ? spJson.results : []) {
      if (item?.source === "tg" || Number(item?.id) >= 9_000_000_000) continue;
      const sc = scoreTitleMatch(query, String(item?.title || ""));
      if (sc < 58) continue;
      scored.push({
        _score: sc + 6 + (intents.sectionHint === "spacetoon" ? 10 : 0),
        title: String(item.title),
        section: "spacetoon",
        sourceLabel: "مصدر سبيستون المدمج",
        canAutoImport: true,
        episodesCount: Number(item.episodeCount) || null,
        posterUrl: normalizeHttpPoster(item.image),
      });
    }

    // 3. Cartoon 1 (arabic-toons / dubbed search)
    for (const item of Array.isArray(ctJson?.results) ? ctJson.results : []) {
      if (String(item?.key || "").startsWith("tg://")) continue;
      const sc = scoreTitleMatch(query, String(item?.title || ""));
      if (sc < 58) continue;
      scored.push({
        _score: sc + 6 + (intents.sectionHint === "cartoon" ? 10 : 0),
        title: String(item.title),
        section: "cartoon",
        sourceLabel: "مصدر كرتون 1 المدمج",
        canAutoImport: true,
        posterUrl: normalizeHttpPoster(item.poster || item.image),
      });
    }

    // 4. Cartoon 2 (stardima / sd2)
    for (const item of Array.isArray(sd2Json?.results) ? sd2Json.results : []) {
      if (String(item?.slug || "").startsWith("tg-sd2-")) continue;
      const sc = scoreTitleMatch(query, String(item?.title || ""));
      if (sc < 58) continue;
      scored.push({
        _score: sc + 6 + (intents.sectionHint === "cartoon2" ? 10 : 0),
        title: String(item.title),
        section: "cartoon2",
        sourceLabel: "مصدر كرتون 2 المدمج",
        canAutoImport: true,
        year: item.year ? Number.parseInt(String(item.year), 10) || null : null,
        posterUrl: normalizeHttpPoster(item.image),
      });
    }

    // 5. Dubbed Anime (animezid)
    for (const item of Array.isArray(azJson?.results) ? azJson.results : []) {
      if (String(item?.slug || "").startsWith("tg-az-")) continue;
      const sc = scoreTitleMatch(query, String(item?.title || ""));
      if (sc < 58) continue;
      scored.push({
        _score: sc + 6 + (intents.sectionHint === "dubbed" ? 10 : 0),
        title: String(item.title),
        section: "dubbed",
        sourceLabel: "مصدر الأنمي المدبلج المدمج",
        canAutoImport: true,
        episodesCount: Number(item.episodesCount) || null,
        year: item.year ? Number.parseInt(String(item.year), 10) || null : null,
        posterUrl: normalizeHttpPoster(item.poster || item.image),
      });
    }

    // 6. Animation TMDB catalog
    for (const item of Array.isArray(animJson?.results) ? animJson.results.slice(0, 4) : []) {
      const titleAr = String(item?.title || item?.name || "").trim();
      const titleEn = String(item?.original_title || item?.original_name || "").trim();
      const sc = scoreTitleMatch(query, titleAr, titleEn);
      if (sc < 62) continue;
      const posterPath = String(item?.poster_path || "").trim();
      const posterUrl = posterPath
        ? `${publicApiBase()}/api/source-catalog/tmdb-poster/w500${posterPath.startsWith("/") ? posterPath : `/${posterPath}`}`
        : null;
      const sec: TgMediaSection =
        intents.sectionHint === "cartoon" || intents.sectionHint === "cartoon2" || intents.sectionHint === "spacetoon"
          ? intents.sectionHint
          : "animation";
      scored.push({
        _score: sc + (intents.sectionHint === "animation" ? 8 : 0),
        title: titleAr || titleEn,
        titleEn: titleEn || null,
        section: sec,
        sourceLabel: "TMDB / الأنيميشن",
        canAutoImport: false,
        year: item.release_date ? Number.parseInt(String(item.release_date).slice(0, 4), 10) || null : null,
        posterUrl,
      });
    }

    // 7. Arabic Anime dictionary -> AniList / Jikan
    const bestAr = [...arMatches]
      .map((m) => ({ m, sc: scoreTitleMatch(query, m.title_ar, m.title_english || "") }))
      .sort((a, b) => b.sc - a.sc)
      .slice(0, 2)
      .filter((x) => x.sc >= 65);

    const anilistQueries = new Set<string>();
    if (bestAr.length > 0 && bestAr[0].m.title_english) {
      anilistQueries.add(bestAr[0].m.title_english);
    }
    if (/[a-z]/i.test(query) || bestAr.length === 0) {
      anilistQueries.add(query);
    }

    const [alLists, jikanList, fallbackPoster] = await Promise.all([
      Promise.all([...anilistQueries].slice(0, 2).map((aq) => searchAniListByText(aq))),
      scored.length < 3 ? searchJikanByText(bestAr[0]?.m.title_english || query) : Promise.resolve([]),
      autoResolvePosterMetadata({
        title: query,
        titleEn: bestAr[0]?.m.title_english || null,
        section: intents.sectionHint || "anime",
        anilistId: bestAr[0]?.m.id || null,
      }).catch(() => null),
    ]);

    for (const al of alLists.flat()) {
      const arEntry = bestAr.find((x) => x.m.id === al.id)?.m;
      const sc = Math.max(
        arEntry ? scoreTitleMatch(query, arEntry.title_ar, arEntry.title_english || "") : 0,
        scoreTitleMatch(query, al.titleEnglish, al.titleRomaji)
      );
      if (sc < 60 && !arEntry) continue;
      const sec: TgMediaSection =
        intents.sectionHint && intents.sectionHint !== "anime" ? intents.sectionHint : "anime";
      scored.push({
        _score: Math.max(sc, 78) + (sec === "anime" ? 4 : 0),
        title: arEntry?.title_ar || al.titleEnglish || al.titleRomaji,
        titleEn: al.titleEnglish || al.titleRomaji,
        section: sec,
        sourceLabel: `AniList #${al.id}`,
        canAutoImport: false,
        episodesCount: al.episodes,
        year: al.year,
        posterUrl: al.posterUrl,
      });
    }

    for (const jk of jikanList) {
      const sc = scoreTitleMatch(query, jk.title, jk.titleEnglish);
      if (sc < 68) continue;
      scored.push({
        _score: sc,
        title: jk.title,
        titleEn: jk.titleEnglish,
        section: intents.sectionHint || "anime",
        sourceLabel: "MyAnimeList",
        canAutoImport: false,
        episodesCount: jk.episodes,
        year: jk.year,
        posterUrl: jk.posterUrl,
      });
    }

    if (fallbackPoster?.posterUrl) {
      // Backfill missing posters on top scored items or add fallback metadata entry
      let attached = false;
      for (const hit of scored) {
        if (!hit.posterUrl && scoreTitleMatch(query, hit.title, hit.titleEn || "") >= 62) {
          hit.posterUrl = fallbackPoster.posterUrl;
          attached = true;
        }
      }
      if (!attached && scored.length === 0) {
        scored.push({
          _score: 75,
          title: query,
          titleEn: fallbackPoster.titleEn || null,
          section: intents.sectionHint || "anime",
          sourceLabel: `كتالوج البوسترات (${fallbackPoster.source})`,
          canAutoImport: false,
          year: fallbackPoster.year || null,
          posterUrl: fallbackPoster.posterUrl,
        });
      }
    }
  }

  // Deduplicate by (section + normalized title), keeping highest score & poster
  scored.sort((a, b) => b._score - a._score);
  const out: AiGroundedSearchHit[] = [];
  const seen = new Set<string>();
  for (const item of scored) {
    const k = `${item.section}:${normalizeMediaTitle(item.title)}`;
    if (seen.has(k)) {
      const existing = out.find((x) => `${x.section}:${normalizeMediaTitle(x.title)}` === k);
      if (existing && !existing.posterUrl && item.posterUrl) existing.posterUrl = item.posterUrl;
      continue;
    }
    seen.add(k);
    const { _score, ...clean } = item;
    // Share poster across same-title hits if one source lacked a poster
    if (!clean.posterUrl) {
      const withPoster = scored.find((x) => x.posterUrl && normalizeMediaTitle(x.title) === normalizeMediaTitle(clean.title));
      if (withPoster?.posterUrl) clean.posterUrl = withPoster.posterUrl;
    }
    out.push(clean);
    if (out.length >= 8) break;
  }

  // Ensure hashtag sanity log doesn't leave unused import warning
  void getSectionHashtag;
  return out;
}
