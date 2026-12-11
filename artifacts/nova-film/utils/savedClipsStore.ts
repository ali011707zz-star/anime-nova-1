import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system";

// NOVA FILM saved screenshot album (film_* key + film-clips dir only).
export interface SavedFilmClip {
  id: string;
  uri: string;
  workId: string;
  workTitle: string;
  episodeLabel: string;
  note?: string;
  aspect: string;
  createdAt: number;
}
// Backwards-compatible alias for the ported album panel.
export type SavedMangaClip = SavedFilmClip & {
  mangaId: string;
  mangaTitle: string;
  chapterLabel: string;
};

const CLIPS_KEY = "film_saved_clips_v1";
const CLIPS_DIR = `${FileSystem.documentDirectory || ""}film-clips/`;
const MAX_CLIPS = 100;

async function ensureClipsDir(): Promise<void> {
  if (!FileSystem.documentDirectory) return;
  const info = await FileSystem.getInfoAsync(CLIPS_DIR);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(CLIPS_DIR, { intermediates: true });
  }
}

export async function loadSavedClips(): Promise<SavedMangaClip[]> {
  try {
    const raw = await AsyncStorage.getItem(CLIPS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.map((c: any) => ({
      ...c,
      workId: String(c.workId || c.mangaId || ""),
      workTitle: String(c.workTitle || c.mangaTitle || "عمل"),
      episodeLabel: String(c.episodeLabel || c.chapterLabel || ""),
      mangaId: String(c.workId || c.mangaId || ""),
      mangaTitle: String(c.workTitle || c.mangaTitle || "عمل"),
      chapterLabel: String(c.episodeLabel || c.chapterLabel || ""),
    }));
  } catch {
    return [];
  }
}

export async function saveClipFromTempUri(input: {
  tempUri: string;
  workId?: string;
  workTitle?: string;
  episodeLabel?: string;
  // Legacy field names accepted so ported callers keep working.
  mangaId?: string;
  mangaTitle?: string;
  chapterLabel?: string;
  note?: string;
  aspect?: string;
}): Promise<SavedMangaClip> {
  await ensureClipsDir();
  const id = `film_clip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  let finalUri = input.tempUri;

  if (FileSystem.documentDirectory && input.tempUri) {
    const dest = `${CLIPS_DIR}${id}.jpg`;
    try {
      await FileSystem.copyAsync({ from: input.tempUri, to: dest });
      finalUri = dest;
    } catch {
      finalUri = input.tempUri;
    }
  }

  const workTitle = input.workTitle || input.mangaTitle || "عمل سينمائي";
  const episodeLabel = input.episodeLabel || input.chapterLabel || "";
  const workId = input.workId || input.mangaId || "";
  const clip: SavedMangaClip = {
    id,
    uri: finalUri,
    workId,
    workTitle,
    episodeLabel,
    mangaId: workId,
    mangaTitle: workTitle,
    chapterLabel: episodeLabel,
    note: input.note?.trim() || undefined,
    aspect: input.aspect || "full",
    createdAt: Date.now(),
  };

  const existing = await loadSavedClips();
  const next = [clip, ...existing].slice(0, MAX_CLIPS);
  await AsyncStorage.setItem(CLIPS_KEY, JSON.stringify(next));
  return clip;
}

export async function deleteSavedClip(id: string): Promise<SavedMangaClip[]> {
  const existing = await loadSavedClips();
  const target = existing.find((c) => c.id === id);
  if (target?.uri && target.uri.includes("film-clips/")) {
    try {
      await FileSystem.deleteAsync(target.uri, { idempotent: true });
    } catch {
      /* ignore */
    }
  }
  const next = existing.filter((c) => c.id !== id);
  await AsyncStorage.setItem(CLIPS_KEY, JSON.stringify(next));
  return next;
}
