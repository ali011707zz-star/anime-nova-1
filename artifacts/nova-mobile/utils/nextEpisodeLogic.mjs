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

export function sortDubbedEpisodesAscending(items) {
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? items : [];
  return [...items].sort((a, b) => (Number(a?.number) || 0) - (Number(b?.number) || 0));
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
