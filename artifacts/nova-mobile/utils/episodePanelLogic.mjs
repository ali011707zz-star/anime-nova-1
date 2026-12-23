/**
 * Pure logic for the in-player episode side panel.
 * Kept separate from RiftPlayer so long catalogs, duplicate season numbers,
 * and narrow-phone widths can be tested without rendering the player.
 */

export function resolveEpisodePanelWidth({ width, tvMode = false, portrait = false } = {}) {
  const w = Number(width) || 0;
  if (w <= 0) return tvMode ? 430 : 320;
  if (tvMode) return Math.min(460, Math.max(380, Math.round(w * 0.34)));
  if (portrait) return Math.min(340, Math.max(272, Math.round(w * 0.86)));
  return Math.min(390, Math.max(300, Math.round(w * 0.46)));
}

function cleanText(value) {
  const text = String(value ?? "").trim();
  return text || undefined;
}

function normalizeItem(item, index, fallbackPosterUrl) {
  const episode = Number(item?.episode ?? item?.number ?? item?.episode_number);
  if (!Number.isFinite(episode) || episode < 1) return null;
  const id = cleanText(item?.id) || `ep-${episode}-${index}`;
  return {
    ...item,
    id,
    episode: Math.trunc(episode),
    title: cleanText(item?.title) || `الحلقة ${Math.trunc(episode)}`,
    subtitle: cleanText(item?.subtitle ?? item?.seasonLabel),
    posterUrl: cleanText(item?.posterUrl ?? item?.poster ?? item?.thumbnail) || fallbackPosterUrl,
    durationMinutes: Number(item?.durationMinutes) > 0 ? Number(item.durationMinutes) : undefined,
    durationLabel: cleanText(item?.durationLabel),
    filler: item?.filler === true,
    mixedFiller: item?.filler !== true && item?.mixedFiller === true,
    selectIndex: Number.isFinite(Number(item?.selectIndex)) ? Number(item.selectIndex) : index,
  };
}

export function buildEpisodePanelItems({
  items,
  totalEpisodes = 0,
  currentEpisode,
  currentEpisodeTitle,
  posterUrl,
} = {}) {
  const fallbackPosterUrl = cleanText(posterUrl);
  if (Array.isArray(items) && items.length > 0) {
    const seen = new Set();
    const normalized = [];
    items.forEach((item, index) => {
      const next = normalizeItem(item, index, fallbackPosterUrl);
      if (!next || seen.has(next.id)) return;
      seen.add(next.id);
      normalized.push(next);
    });
    return normalized;
  }

  const total = Math.trunc(Number(totalEpisodes) || 0);
  if (total < 2) return [];
  const current = Math.trunc(Number(currentEpisode) || 0);
  return Array.from({ length: total }, (_, index) => {
    const episode = index + 1;
    return {
      id: `ep-${episode}`,
      episode,
      title: episode === current && cleanText(currentEpisodeTitle)
        ? cleanText(currentEpisodeTitle)
        : `الحلقة ${episode}`,
      posterUrl: fallbackPosterUrl,
      selectIndex: index,
    };
  });
}

export function canShowEpisodePanel({ items, totalEpisodes = 0, hasSelectHandler = false } = {}) {
  if (!hasSelectHandler) return false;
  if (Array.isArray(items)) return items.length > 1;
  return Number(totalEpisodes) > 1;
}
