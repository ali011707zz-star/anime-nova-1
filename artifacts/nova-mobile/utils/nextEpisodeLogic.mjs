/**
 * Pure episode-navigation helpers shared by RiftPlayer, RiftPlayerNative,
 * dubbed/watch, and stardima-player.
 */

export function canAdvanceToNextEpisode({ onNextEpisode, episode, totalEps }) {
  if (typeof onNextEpisode !== "function") return false;
  const parsedTotal = Number(totalEps);
  const parsedEp = Number(episode);
  if (Number.isFinite(parsedTotal) && parsedTotal > 0 && Number.isFinite(parsedEp) && parsedEp > 0) {
    return parsedEp < parsedTotal;
  }
  return true;
}

function dubbedEpisodeSeasonValue(item) {
  const raw = item?.seasonNumber ?? item?.season_number ?? item?.season;
  const direct = Number(raw);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const label = String(item?.seasonLabel ?? raw ?? "")
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  const match = label.match(/(\d+)/);
  if (match) return Number(match[1]) || 0;
  const ordinals = ["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع", "العاشر"];
  const idx = ordinals.findIndex((word) => label.includes(word));
  return idx >= 0 ? idx + 1 : 0;
}

export function sortDubbedEpisodesAscending(items) {
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? [...items] : [];
  return [...items].sort((a, b) =>
    dubbedEpisodeSeasonValue(a) - dubbedEpisodeSeasonValue(b) ||
    (Number(a?.number ?? a?.episode_number) || 0) - (Number(b?.number ?? b?.episode_number) || 0),
  );
}

export function resolveDubbedAdjacentEpisodes(
  episodeList,
  { episodeId = "", watchUrl = "", epUrl = "", season = "", episodeNumber = 1, totalEpsParam = "" } = {},
) {
  const list = Array.isArray(episodeList) ? episodeList : [];
  let currentEpIndex = -1;

  if (list.length > 0) {
    if (episodeId) {
      currentEpIndex = list.findIndex((item) => item?.epId === episodeId);
    }
    if (currentEpIndex < 0 && watchUrl) {
      currentEpIndex = list.findIndex((item) => item?.watchUrl === watchUrl || item?.url === watchUrl);
    }
    if (currentEpIndex < 0 && epUrl) {
      currentEpIndex = list.findIndex((item) => item?.url === epUrl);
    }
    if (currentEpIndex < 0 && season) {
      currentEpIndex = list.findIndex(
        (item) => item?.seasonLabel === season && Number(item?.number) === Number(episodeNumber),
      );
    }
    if (currentEpIndex < 0) {
      currentEpIndex = list.findIndex((item) => Number(item?.number) === Number(episodeNumber));
    }
  }

  const matchedEpRef =
    currentEpIndex >= 0
      ? list[currentEpIndex]
      : list.find((item) => Number(item?.number) === Number(episodeNumber)) || list[0] || null;

  const prevEpRef = currentEpIndex > 0 ? list[currentEpIndex - 1] : null;
  const nextEpRef = currentEpIndex >= 0 && currentEpIndex < list.length - 1 ? list[currentEpIndex + 1] : null;

  const parsedParamTotal = Number.parseInt(String(totalEpsParam || "0"), 10) || 0;
  const baseTotal = Math.max(list.length, parsedParamTotal);
  const currentNum = Math.max(1, Number(episodeNumber) || 1);
  const playerTotalEps = nextEpRef
    ? Math.max(baseTotal, currentNum + 1)
    : Math.max(baseTotal, currentNum);

  return {
    currentEpIndex,
    matchedEpRef,
    prevEpRef,
    nextEpRef,
    playerTotalEps,
  };
}

function normMatchToken(value) {
  return String(value || "").trim().toLowerCase();
}

export function pickAutoNextDubbedSlot(slots, { autoSite = "", autoQuality = "", autoLabel = "" } = {}) {
  const candidates = (Array.isArray(slots) ? slots : []).filter(
    (s) => s && s.state !== "failed" && s.state !== "checking",
  );
  if (!candidates.length) return null;

  const targetSite = normMatchToken(autoSite);
  const targetQuality = normMatchToken(autoQuality);
  const targetLabel = normMatchToken(autoLabel);

  if (targetSite && targetQuality) {
    const exact = candidates.find(
      (s) => normMatchToken(s.site) === targetSite && normMatchToken(s.quality) === targetQuality,
    );
    if (exact) return exact;
  }
  if (targetLabel && targetQuality) {
    const byLabelQ = candidates.find(
      (s) =>
        (normMatchToken(s.label) === targetLabel || normMatchToken(s.shortName) === targetLabel) &&
        normMatchToken(s.quality) === targetQuality,
    );
    if (byLabelQ) return byLabelQ;
  }
  if (targetSite) {
    const bySite = candidates.find((s) => normMatchToken(s.site) === targetSite);
    if (bySite) return bySite;
  }
  if (targetLabel) {
    const byLabel = candidates.find(
      (s) => normMatchToken(s.label) === targetLabel || normMatchToken(s.shortName) === targetLabel,
    );
    if (byLabel) return byLabel;
  }
  if (targetQuality) {
    const byQuality = candidates.find((s) => normMatchToken(s.quality) === targetQuality);
    if (byQuality) return byQuality;
  }
  return candidates[0];
}

export function pickAutoNextStardimaServer(
  servers,
  { autoServerName = "", autoQuality = "" } = {},
) {
  const candidates = (Array.isArray(servers) ? servers : []).filter(
    (s) => s && String(s.id || "").trim() && String(s.page_url || "").trim(),
  );
  if (!candidates.length) return null;

  const targetName = normMatchToken(autoServerName);
  const targetQuality = normMatchToken(autoQuality);
  const matchesName = (s) => {
    if (!targetName) return false;
    return (
      normMatchToken(s.server_name) === targetName ||
      normMatchToken(s.source_host) === targetName
    );
  };

  if (targetName && targetQuality) {
    const exact = candidates.find(
      (s) => matchesName(s) && normMatchToken(s.quality) === targetQuality,
    );
    if (exact) return exact;
  }
  if (targetName) {
    const byName = candidates.find(matchesName);
    if (byName) return byName;
  }
  if (targetQuality) {
    const byQuality = candidates.find((s) => normMatchToken(s.quality) === targetQuality);
    if (byQuality) return byQuality;
  }
  return candidates[0];
}
