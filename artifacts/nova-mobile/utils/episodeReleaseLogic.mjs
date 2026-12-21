/**
 * Pure logic for how many episodes the episode list may show.
 *
 * AniList's airing schedule is a floor, not a ceiling: some series (notably
 * donghua released ahead on their source platform) already have the next
 * episode watchable with Arabic subtitles while AniList still calls it
 * upcoming. The server probes those episodes against real sources and
 * reports the corroborated count as releasedTotal; the list must honour it
 * instead of hiding the episode behind the schedule. The planned total of
 * a not-yet-released series is never a released count.
 */

export function catalogTotalFromEpisodeTitles(status, payload) {
  const st = String(status || "").trim().toUpperCase();
  if (st === "RELEASING" || st === "NOT_YET_RELEASED") {
    return Math.max(
      Number(payload?.releasedTotal || 0),
      Number(payload?.latestEpisode || 0),
      Number(payload?.anilistAiredEpisode || 0),
    );
  }
  return Number(payload?.total || 0);
}

export function releasedEpisodeTotal({
  status,
  nextAiringEpisode,
  episodeCatalogTotal,
  listedEpisodes,
} = {}) {
  const st = String(status || "").trim().toUpperCase();
  const catalog = Math.max(0, Number(episodeCatalogTotal) || 0);
  const next = Number(nextAiringEpisode) || 0;
  const airedBySchedule = next > 0 ? Math.max(0, next - 1) : 0;
  if (st === "NOT_YET_RELEASED") {
    // Only server-corroborated episodes may show before the AniList date.
    return catalog;
  }
  if (st === "RELEASING") {
    return Math.max(catalog, airedBySchedule);
  }
  return Math.max(0, Number(listedEpisodes) || 0, catalog);
}
