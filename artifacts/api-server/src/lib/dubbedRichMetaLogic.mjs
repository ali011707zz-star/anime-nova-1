const GENRE_AR_MAP = {
  // TMDB IDs
  16: "أنيميشن",
  10759: "أكشن ومغامرة",
  28: "أكشن",
  12: "مغامرة",
  35: "كوميديا",
  10751: "عائلي",
  14: "خيال",
  10765: "خيال علمي وفانتازيا",
  878: "خيال علمي",
  18: "دراما",
  9648: "غموض",
  10762: "أطفال",
  80: "جريمة",
  10749: "رومانسي",
  53: "إثارة",
  27: "رعب",
  36: "تاريخي",
  10402: "موسيقى",
  // English names (AniList / TMDB)
  action: "أكشن",
  adventure: "مغامرة",
  animation: "أنيميشن",
  comedy: "كوميديا",
  drama: "دراما",
  family: "عائلي",
  fantasy: "خيال",
  "sci-fi": "خيال علمي",
  "science fiction": "خيال علمي",
  "sci-fi & fantasy": "خيال علمي وفانتازيا",
  "action & adventure": "أكشن ومغامرة",
  mystery: "غموض",
  kids: "أطفال",
  romance: "رومانسي",
  thriller: "إثارة",
  supernatural: "خارق للطبيعة",
  sports: "رياضي",
  "slice of life": "شريحة من الحياة",
  mecha: "ميكا",
  music: "موسيقى",
  horror: "رعب",
  crime: "جريمة",
  historical: "تاريخي",
};

const STATUS_AR_MAP = {
  "returning series": "مستمر",
  "in production": "قيد الإنتاج",
  ended: "مكتمل",
  canceled: "متوقف",
  released: "مُصدر",
  finished: "مكتمل",
  releasing: "يُعرض حالياً",
};

export function cleanTitleForLookup(raw) {
  if (!raw || typeof raw !== "string") return "";
  return raw
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/(?:مدبلج|مترجم|بالعربية|بالعربي|كامل|جديد|جميع الحلقات|اون لاين|أون لاين|اونلاين|سبيستون|كرتون|انمي|أنمي|انيميشن|أنيميشن|فيلم|مسلسل|الموسم\s*\S+|الجزء\s*\S+|ج\d+|م\d+)/gi, " ")
    .replace(/\b(?:season\s*\d+|part\s*\d+|dubbed|arabic|subbed|hd|1080p|720p)\b/gi, " ")
    .replace(/[|•·–—_:\/\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function hasArabicText(text) {
  if (!text || typeof text !== "string") return false;
  const arMatches = text.match(/[\u0600-\u06FF]/g) || [];
  const latinMatches = text.match(/[A-Za-z]/g) || [];
  if (arMatches.length < 10) return false;
  return arMatches.length >= latinMatches.length;
}

export function translateGenresToArabic(genres) {
  if (!Array.isArray(genres)) return [];
  const out = [];
  const seen = new Set();
  for (const g of genres) {
    let ar = "";
    if (typeof g === "number") {
      ar = GENRE_AR_MAP[g] || "";
    } else if (typeof g === "string") {
      const clean = g.trim();
      if (hasArabicText(clean) || /[\u0600-\u06FF]/.test(clean)) {
        ar = clean;
      } else {
        ar = GENRE_AR_MAP[clean.toLowerCase()] || "";
      }
    } else if (g && typeof g === "object") {
      const name = String(g.name || "").trim();
      if (/[\u0600-\u06FF]/.test(name)) {
        ar = name;
      } else if (g.id && GENRE_AR_MAP[g.id]) {
        ar = GENRE_AR_MAP[g.id];
      } else if (name) {
        ar = GENRE_AR_MAP[name.toLowerCase()] || "";
      }
    }
    if (ar && !seen.has(ar)) {
      seen.add(ar);
      out.push(ar);
    }
  }
  return out.slice(0, 6);
}

export function translateStatusToArabic(status) {
  if (!status || typeof status !== "string") return null;
  if (/[\u0600-\u06FF]/.test(status)) return status.trim();
  return STATUS_AR_MAP[status.trim().toLowerCase()] || null;
}

export function pickBestYoutubeTrailer(videos) {
  if (!Array.isArray(videos) || videos.length === 0) return null;
  const ytVideos = videos.filter(
    (v) => v && String(v.site || "").toLowerCase() === "youtube" && typeof v.key === "string" && v.key.trim().length >= 6,
  );
  if (ytVideos.length === 0) return null;

  const scoreVideo = (v) => {
    let score = 0;
    const type = String(v.type || "").toLowerCase();
    if (type === "trailer") score += 100;
    else if (type === "teaser") score += 70;
    else if (type === "opening credits") score += 40;
    else if (type === "clip") score += 20;
    if (v.official) score += 30;
    const iso = String(v.iso_639_1 || "").toLowerCase();
    if (iso === "ar") score += 15;
    else if (iso === "en") score += 10;
    return score;
  };

  ytVideos.sort((a, b) => scoreVideo(b) - scoreVideo(a));
  return ytVideos[0].key.trim();
}

export function normalizeCharactersList({ tmdbCast = [], anilistCharacters = [] }) {
  const out = [];
  const seen = new Set();

  // Prefer AniList character portraits when available (crisp animated character art!)
  for (const ch of anilistCharacters || []) {
    const name = String(ch?.name || "").trim();
    const img = ch?.image ? String(ch.image).trim() : null;
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({
      id: `al-${ch.id || out.length}`,
      name,
      role: ch.role === "MAIN" ? "شخصية رئيسية" : "شخصية مساعدة",
      image: img,
    });
    if (out.length >= 14) return out;
  }

  for (const c of tmdbCast || []) {
    const charName = String(
      c?.character ||
      (Array.isArray(c?.roles) && c.roles[0]?.character) ||
      c?.name ||
      ""
    ).replace(/\s*\(voice\)\s*/gi, "").trim();
    const actorName = String(c?.name || "").trim();
    const displayName = charName || actorName;
    if (!displayName || seen.has(displayName.toLowerCase())) continue;
    seen.add(displayName.toLowerCase());
    const profilePath = c?.profile_path ? `https://image.tmdb.org/t/p/w185${c.profile_path}` : null;
    out.push({
      id: `tmdb-${c?.id || out.length}`,
      name: displayName,
      role: charName && actorName && charName !== actorName ? `أداء: ${actorName}` : "شخصية",
      image: profilePath,
    });
    if (out.length >= 14) break;
  }

  return out;
}
