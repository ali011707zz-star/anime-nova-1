export const ANIME_RIFT_GATEWAYS = [
  "https://gateway.anime-rift.com/api/v4",
  "https://gateway.embrassme.top/api/v4",
];

export const ANIME_RIFT_CLIENT_UA = "Dart/3.10 (dart:io)";
export const ANIME_RIFT_APP_VERSION = "3.13.13";

export function formatRiftDeviceTimezone(date = new Date()) {
  return `${date.toISOString().replace("Z", "")}000`;
}

export function extractAniListIdFromImageUrl(url) {
  const m = String(url || "").match(/\/bx(\d{3,9})-/i);
  if (!m) return undefined;
  const id = Number(m[1]);
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

export function normalizeRiftTitleForDedup(value) {
  return String(value || "")
    .replace(/½/g, " 1 2 ")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function compactTitleKey(value) {
  return normalizeRiftTitleForDedup(value).replace(/\s+/g, "");
}

export function buildRiftAniListSearchCandidates(title, alternativeTitle) {
  const raw = [alternativeTitle, title]
    .filter((v) => typeof v === "string" && v.trim().length > 1)
    .map((v) => v.trim());

  const out = [];
  const seen = new Set();
  const push = (val) => {
    const clean = String(val || "").replace(/\s+/g, " ").trim();
    if (clean.length < 2) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  for (const item of raw) {
    push(item);
    if (item.includes("½")) {
      push(item.replace(/½/g, "1/2"));
    }
    const noYear = item.replace(/\(\s*(?:19|20)\d{2}\s*\)/g, " ").replace(/½/g, "1/2");
    push(noYear);
    const noSubPunct = noYear.replace(/[☆★♪♥♡!?:@#]/g, " ");
    push(noSubPunct);
  }
  return out.slice(0, 6);
}

function mapAniListFormatToRiftType(format) {
  const f = String(format || "").trim().toLowerCase();
  if (!f) return "";
  if (f === "tv" || f === "tv_short") return "tv";
  if (f === "movie") return "movie";
  if (f === "ona") return "ona";
  if (f === "ova") return "ova";
  if (f === "special") return "special";
  return f;
}

export function pickBestAniListMatchForRift(mediaList, queries, targetYear, targetFormat) {
  if (!Array.isArray(mediaList) || mediaList.length === 0) return undefined;
  const cleanQueries = (Array.isArray(queries) ? queries : [])
    .filter((v) => typeof v === "string" && v.trim().length > 1);
  if (!cleanQueries.length) return undefined;

  const queryNorms = cleanQueries.map((q) => normalizeRiftTitleForDedup(q)).filter(Boolean);
  const queryCompacts = cleanQueries.map((q) => compactTitleKey(q)).filter(Boolean);
  const wantedYear = Number(targetYear);
  const wantedType = String(targetFormat || "").trim().toLowerCase();

  let bestMedia = undefined;
  let bestScore = -Infinity;

  for (const media of mediaList) {
    const id = Number(media?.id || 0);
    if (!Number.isInteger(id) || id <= 0) continue;

    const mediaTitleStrings = [
      media?.title?.romaji,
      media?.title?.english,
      media?.title?.native,
      media?.title?.userPreferred,
      ...(Array.isArray(media?.synonyms) ? media.synonyms : []),
    ].filter((v) => typeof v === "string" && v.trim().length > 1);

    let titleScore = 0;
    for (const mTitle of mediaTitleStrings) {
      const mNorm = normalizeRiftTitleForDedup(mTitle);
      const mCompact = compactTitleKey(mTitle);
      if (!mNorm) continue;

      for (let i = 0; i < queryNorms.length; i++) {
        const qNorm = queryNorms[i];
        const qCompact = queryCompacts[i];
        if (mNorm === qNorm) {
          titleScore = Math.max(titleScore, 100);
        } else if (mCompact && qCompact && mCompact === qCompact) {
          titleScore = Math.max(titleScore, 95);
        } else if (mCompact && qCompact && mCompact.length >= 6 && qCompact.length >= 6 && (mCompact.includes(qCompact) || qCompact.includes(mCompact))) {
          const ratio = Math.min(mCompact.length, qCompact.length) / Math.max(mCompact.length, qCompact.length);
          if (ratio >= 0.65) {
            titleScore = Math.max(titleScore, Math.round(78 * ratio));
          }
        }
      }
    }

    if (titleScore < 65) continue;

    let score = titleScore;
    const mYear = Number(media?.seasonYear || media?.startDate?.year || 0);
    if (Number.isFinite(wantedYear) && wantedYear > 1950 && Number.isFinite(mYear) && mYear > 1950) {
      const diff = Math.abs(wantedYear - mYear);
      if (diff === 0) score += 30;
      else if (diff === 1) score += 10;
      else if (diff >= 3) score -= 45;
    }

    const mType = mapAniListFormatToRiftType(media?.format);
    if (wantedType && mType) {
      if (wantedType === mType) score += 12;
      else if ((wantedType === "tv" && mType === "movie") || (wantedType === "movie" && mType === "tv")) {
        score -= 40;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestMedia = media;
    }
  }

  return bestScore >= 75 ? bestMedia : undefined;
}

export function parseRiftHomeContentLatest(homeContentJson) {
  const sections = Array.isArray(homeContentJson?.sections) ? homeContentJson.sections : [];
  const latestSection =
    sections.find(
      (s) =>
        s &&
        s.filterBy === "recent_releases" &&
        !s.filterByDubReleases &&
        !s.dubLang,
    ) ||
    sections.find((s) => String(s?.sectionTitle || "").includes("الإصدارات الحديثة") && !s?.filterByDubReleases);

  const rawItems = Array.isArray(latestSection?.items)
    ? latestSection.items
    : Array.isArray(latestSection?.data)
      ? latestSection.data
      : Array.isArray(latestSection?.animes)
        ? latestSection.animes
        : [];

  const parsed = [];
  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const riftId = String(item._id || item.id || "").trim();
    const title = String(item.title || "").trim();
    const alternativeTitle = String(item.alternative_title || "").trim();
    const epNum = Number(item?.latest_episode_released?.episode_number);
    if (!riftId || (!title && !alternativeTitle) || !Number.isFinite(epNum) || epNum <= 0) {
      continue;
    }
    const mediumPicture = String(item.medium_picture || "").trim();
    const mainPicture = String(item.main_picture || "").trim();
    const cover = mediumPicture || mainPicture || "";
    const anilistHintId = extractAniListIdFromImageUrl(mediumPicture) || extractAniListIdFromImageUrl(mainPicture);
    const updatedAt = item?.latest_episode_released?.date
      ? String(item.latest_episode_released.date).trim()
      : null;

    parsed.push({
      riftId,
      title: title || alternativeTitle,
      alternativeTitle: alternativeTitle || "",
      episode: Math.floor(epNum),
      cover,
      year: item.release_year ? String(item.release_year).trim() : "",
      format: String(item.content_type || "").trim().toLowerCase(),
      updatedAt,
      anilistHintId,
    });
  }
  return parsed;
}

export function parseRiftArabicSubSources(sourcesPayload) {
  const rows = Array.isArray(sourcesPayload?.items)
    ? sourcesPayload.items
    : Array.isArray(sourcesPayload?.sources)
      ? sourcesPayload.sources
      : Array.isArray(sourcesPayload?.data)
        ? sourcesPayload.data
        : [];

  const sites = [];
  const qualities = [];
  const seenSites = new Set();
  const seenQualities = new Set();

  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const provider = String(row.provider || "").trim().toLowerCase();
    const subTitle = String(row.sub_title || "").trim().toLowerCase();
    if (subTitle !== "ar_sub") continue;

    let site = null;
    if (provider === "cr2") site = "animerift_cr2";
    else if (provider === "bkbz") site = "animerift_bbz";
    if (!site) continue;

    const rawQualities = Array.isArray(row.qualities) ? row.qualities : [];
    const validQualities = rawQualities
      .map((q) => String(q || "").trim())
      .filter((q) => q.length > 0);
    if (!validQualities.length) continue;

    if (!seenSites.has(site)) {
      seenSites.add(site);
      sites.push(site);
    }
    for (const q of validQualities) {
      if (!seenQualities.has(q)) {
        seenQualities.add(q);
        qualities.push(q);
      }
    }
  }

  return {
    hasArabicSub: sites.length > 0,
    sites,
    qualities,
  };
}

export function parseEpisodeUpdatedTimestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  const raw = String(value ?? "").trim();
  if (!raw || raw.toUpperCase() === "NEW") return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const parsed = Date.parse(`${raw}T23:59:59Z`);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isEpisodeDateStaleForNotification(
  rawUpdatedAt,
  nowMs = Date.now(),
  maxAgeMs = 36 * 60 * 60 * 1000,
) {
  const raw = String(rawUpdatedAt ?? "").trim();
  if (!raw || raw.toUpperCase() === "NEW") return false;
  const parsedMs = parseEpisodeUpdatedTimestampMs(raw);
  if (parsedMs === null) return false;
  return nowMs - parsedMs > maxAgeMs;
}

function isExactIsoTimestamp(value) {
  return typeof value === "string" && /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value);
}

function getFreshnessSortScore(item, index, totalCount, nowMs) {
  const raw = item?.updatedAt;
  const rawStr = String(raw ?? "").trim();

  // Exact ISO timestamp (Anime Rift releases or AnimeSlayer ISO timestamp)
  if (isExactIsoTimestamp(rawStr)) {
    const ms = Date.parse(rawStr);
    if (Number.isFinite(ms)) {
      // Keep tiny tie-break stability using original order
      return ms;
    }
  }

  // Date-only YYYY-MM-DD (e.g. "2026-11-28") or "NEW"
  if (rawStr.toUpperCase() === "NEW") {
    // Place just below today's exact-timestamped releases in original order
    return nowMs - 10 * 60 * 60 * 1000 - index * 1000;
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(rawStr)) {
    const startOfDay = Date.parse(`${rawStr}T00:00:00Z`);
    const todayPrefix = new Date(nowMs).toISOString().slice(0, 10);
    if (rawStr === todayPrefix) {
      return nowMs - 8 * 60 * 60 * 1000 - index * 1000;
    }
    if (Number.isFinite(startOfDay)) {
      return startOfDay - index * 1000;
    }
  }

  const parsed = parseEpisodeUpdatedTimestampMs(raw);
  if (parsed !== null) {
    return parsed;
  }

  // No timestamp: preserve relative position behind recent items
  return nowMs - 20 * 60 * 60 * 1000 - (index / Math.max(1, totalCount)) * 60_000;
}

function collectNormalizedKeysForRow(row) {
  const keys = [];
  const aniId = Number(row?.animeId || row?.anilistId || 0);
  if (Number.isInteger(aniId) && aniId > 0) {
    keys.push(`ani:${aniId}`);
  }
  const titleCandidates = [
    row?.name,
    row?.romaji,
    row?.english,
    ...(Array.isArray(row?.titleVariants) ? row.titleVariants : []),
  ];
  for (const t of titleCandidates) {
    const norm = normalizeRiftTitleForDedup(t);
    if (norm.length >= 2) keys.push(`title:${norm}`);
    const compact = norm.replace(/\s+/g, "");
    if (compact.length >= 4) keys.push(`compact:${compact}`);
  }
  return Array.from(new Set(keys));
}

function mergeTwoEpisodeRows(existing, incoming) {
  const existingEp = Number(existing?.episode || 0);
  const incomingEp = Number(incoming?.episode || 0);

  const existingMs = parseEpisodeUpdatedTimestampMs(existing?.updatedAt) || 0;
  const incomingMs = parseEpisodeUpdatedTimestampMs(incoming?.updatedAt) || 0;

  const preferIncoming =
    incomingEp > existingEp ||
    (incomingEp === existingEp && isExactIsoTimestamp(incoming?.updatedAt) && !isExactIsoTimestamp(existing?.updatedAt)) ||
    (incomingEp === existingEp && incomingMs > existingMs);

  const primary = preferIncoming ? incoming : existing;
  const secondary = preferIncoming ? existing : incoming;

  const animeId = Number(existing?.animeId || existing?.anilistId || 0) || Number(incoming?.animeId || incoming?.anilistId || 0) || null;
  const realAnslayerId =
    (existing?.origin !== "animerift" ? Number(existing?.anslayerId || 0) : 0) ||
    (incoming?.origin !== "animerift" ? Number(incoming?.anslayerId || 0) : 0) ||
    Number(existing?.anslayerId || incoming?.anslayerId || 0) ||
    null;

  const titleVariants = Array.from(
    new Set(
      [
        ...(Array.isArray(existing?.titleVariants) ? existing.titleVariants : []),
        ...(Array.isArray(incoming?.titleVariants) ? incoming.titleVariants : []),
        existing?.name,
        existing?.romaji,
        existing?.english,
        existing?.titleAr,
        incoming?.name,
        incoming?.romaji,
        incoming?.english,
        incoming?.titleAr,
      ].filter((v) => typeof v === "string" && v.trim().length > 1),
    ),
  );

  const titleAr =
    (primary?.titleAr && /[\u0600-\u06FF]/.test(primary.titleAr) ? primary.titleAr : "") ||
    (secondary?.titleAr && /[\u0600-\u06FF]/.test(secondary.titleAr) ? secondary.titleAr : "") ||
    primary?.titleAr ||
    secondary?.titleAr ||
    "";

  return {
    ...secondary,
    ...primary,
    source: "anslayer",
    origin: existing?.animeRiftId || incoming?.animeRiftId ? "merged" : (primary?.origin || secondary?.origin),
    animeId,
    anilistId: animeId,
    anslayerId: realAnslayerId,
    sourceId: realAnslayerId || primary?.sourceId || secondary?.sourceId || animeId,
    animeRiftId: existing?.animeRiftId || incoming?.animeRiftId || undefined,
    episode: Math.max(existingEp, incomingEp),
    name: primary?.name || secondary?.name || "",
    romaji: primary?.romaji || secondary?.romaji || primary?.name || "",
    english: primary?.english || secondary?.english || "",
    native: primary?.native || secondary?.native || "",
    titleAr,
    title_ar: titleAr,
    titleVariants,
    cover: primary?.cover || secondary?.cover || "",
    year: primary?.year || secondary?.year || "",
    format: primary?.format || secondary?.format || "",
    updatedAt: primary?.updatedAt || secondary?.updatedAt || null,
  };
}

export function mergeLatestEpisodesWithAnimeRift(baseItems, riftItems, nowMs = Date.now()) {
  const rows = [];
  const keyToIndex = new Map();

  const ingest = (item) => {
    if (!item || typeof item !== "object") return;
    const keys = collectNormalizedKeysForRow(item);
    let foundIdx = -1;
    for (const k of keys) {
      const idx = keyToIndex.get(k);
      if (idx !== undefined) {
        foundIdx = idx;
        break;
      }
    }

    if (foundIdx === -1) {
      const newIdx = rows.length;
      const normalizedRow = {
        ...item,
        source: "anslayer",
      };
      rows.push(normalizedRow);
      for (const k of keys) keyToIndex.set(k, newIdx);
    } else {
      const merged = mergeTwoEpisodeRows(rows[foundIdx], item);
      rows[foundIdx] = merged;
      for (const k of collectNormalizedKeysForRow(merged)) {
        keyToIndex.set(k, foundIdx);
      }
    }
  };

  for (const item of Array.isArray(baseItems) ? baseItems : []) ingest(item);
  for (const item of Array.isArray(riftItems) ? riftItems : []) ingest(item);

  return rows
    .map((row, idx) => ({
      row,
      score: getFreshnessSortScore(row, idx, rows.length, nowMs),
      idx,
    }))
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .map((entry) => entry.row);
}

export function shouldSilentlySeedOnStartup(item, idx, options = {}) {
  const {
    hasPriorHistory = true,
    nowMs = Date.now(),
    recentWindowMs = 6 * 60 * 60 * 1000,
  } = options || {};

  if (!hasPriorHistory) return true;
  if (!Number.isFinite(idx) || idx < 0 || idx >= 12) return true;

  const raw = item?.updatedAt ?? item?.updated_at ?? item?.latest_episode_date;
  if (isEpisodeDateStaleForNotification(raw, nowMs)) return true;

  const rawStr = String(raw ?? "").trim();
  if (isExactIsoTimestamp(rawStr)) {
    const parsedMs = parseEpisodeUpdatedTimestampMs(rawStr);
    if (parsedMs !== null && nowMs - parsedMs <= recentWindowMs) {
      return false;
    }
  }

  // Date-only ("2026-11-28"), "NEW", or older than recentWindowMs -> seed silently on boot
  return true;
}

export function isEligibleForRiftBackfillRecovery(
  item,
  idx,
  nowMs = Date.now(),
  maxAgeMs = 6 * 60 * 60 * 1000,
) {
  if (!item || typeof item !== "object") return false;
  if (!Number.isFinite(idx) || idx < 0 || idx >= 12) return false;
  if (!item.animeRiftId) return false;
  const ep = Number(item.episode);
  if (!Number.isFinite(ep) || ep <= 0) return false;
  const rawStr = String(item.updatedAt ?? item.updated_at ?? "").trim();
  if (!isExactIsoTimestamp(rawStr)) return false;
  const parsedMs = parseEpisodeUpdatedTimestampMs(rawStr);
  if (parsedMs === null) return false;
  const age = nowMs - parsedMs;
  return age >= -15 * 60 * 1000 && age <= maxAgeMs;
}
