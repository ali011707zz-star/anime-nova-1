import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system";

export interface SavedMangaClip {
  id: string;
  uri: string;
  mangaId: string;
  mangaTitle: string;
  chapterLabel: string;
  note?: string;
  aspect: string;
  createdAt: number;
}

const CLIPS_KEY = "nova-saved-clips-v1";
const CLIPS_DIR = `${FileSystem.documentDirectory || ""}nova-clips/`;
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
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function saveClipFromTempUri(input: {
  tempUri: string;
  mangaId: string;
  mangaTitle: string;
  chapterLabel: string;
  note?: string;
  aspect?: string;
}): Promise<SavedMangaClip> {
  await ensureClipsDir();
  const id = `clip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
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

  const clip: SavedMangaClip = {
    id,
    uri: finalUri,
    mangaId: input.mangaId,
    mangaTitle: input.mangaTitle || "مانجا",
    chapterLabel: input.chapterLabel || "",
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
  if (target?.uri && target.uri.includes("nova-clips/")) {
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
