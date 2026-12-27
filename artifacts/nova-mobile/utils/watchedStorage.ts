import AsyncStorage from "@react-native-async-storage/async-storage";
import { appendUniqueWatchedValue, parseWatchedSeasonNumber } from "@/utils/watchHistoryLogic.mjs";

export async function markEpisodeWatchedInStorage(
  key: string,
  value: number | string,
): Promise<void> {
  if (!key) return;
  try {
    const raw = await AsyncStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    const { list, changed } = appendUniqueWatchedValue(parsed, value);
    if (!changed) return;
    await AsyncStorage.setItem(key, JSON.stringify(list));
  } catch {}
}

export async function markAnimeEpisodeWatched(
  ids: Array<string | undefined | null>,
  epNum: number,
): Promise<void> {
  if (!Number.isFinite(epNum) || epNum <= 0) return;
  const uniqueIds = Array.from(
    new Set(
      ids
        .map((id) => String(id ?? "").trim())
        .filter((id) => id.length > 0 && id !== "0"),
    ),
  );
  await Promise.all(
    uniqueIds.map((id) => markEpisodeWatchedInStorage(`watched-${id}`, epNum)),
  );
}

export async function markAwDubbedEpisodeWatched(
  favKey: string | undefined | null,
  seasonIndex: number,
  epNum: number,
): Promise<void> {
  const cleanKey = String(favKey ?? "").trim();
  if (!cleanKey || !Number.isFinite(epNum) || epNum <= 0) return;
  const sIdx = Math.max(0, Number.isFinite(seasonIndex) ? Math.floor(seasonIndex) : 0);
  await markEpisodeWatchedInStorage(`watched-awdub:${cleanKey}:s${sIdx}`, epNum);
}

export async function markDubbedEpisodeWatched(opts: {
  provider?: string;
  showId?: string;
  series?: string;
  title?: string;
  seasonLabel?: string;
  watchedBase?: string;
  episodeNumber: number;
  episodeId?: string;
}): Promise<void> {
  const epNum = Number(opts.episodeNumber);
  if (!Number.isFinite(epNum) || epNum <= 0) return;
  const seasonNum = parseWatchedSeasonNumber(opts.seasonLabel);
  const seasonIdx = Math.max(0, seasonNum - 1);
  const provider = String(opts.provider ?? "").trim();
  const showId = String(opts.showId ?? "").trim();
  const watchedBase = String(opts.watchedBase ?? "").trim();
  const series = String(opts.series ?? "").trim();
  const title = String(opts.title ?? "").trim();
  const epId = String(opts.episodeId ?? "").trim();

  const tasks: Promise<void>[] = [];
  if (provider === "az" && showId) {
    tasks.push(markEpisodeWatchedInStorage(`watched-az:${showId}:s${seasonNum}`, epNum));
  } else if (provider === "sd2" && showId) {
    tasks.push(markEpisodeWatchedInStorage(`watched-sd2:${showId}:s${seasonNum}`, epId || String(epNum)));
    tasks.push(markEpisodeWatchedInStorage(`watched-dubbed:sd2:${showId}:s${seasonIdx}`, epNum));
  } else {
    const baseKey =
      watchedBase ||
      (provider === "laroza" && showId
        ? `laroza:${showId}`
        : (provider === "sp" || provider === "carateen") && showId
          ? `${provider}:${showId}`
          : series || title);
    if (baseKey) {
      tasks.push(markEpisodeWatchedInStorage(`watched-dubbed:${baseKey}:s${seasonIdx}`, epNum));
    }
  }
  await Promise.all(tasks);
}
