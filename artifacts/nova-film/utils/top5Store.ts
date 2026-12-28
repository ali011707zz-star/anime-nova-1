import AsyncStorage from "@react-native-async-storage/async-storage";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";
import { BannerPresetId, DEFAULT_BANNER_PRESET } from "@/utils/profileBannerPresets";

export const PUBLIC_PREFS_STORAGE_KEY = "film_public_profile_prefs_v1";
export const MAX_TOP5 = 5;

const ALLOWED_PRESETS: BannerPresetId[] = [
  "astral-shrine",
  "eclipse",
  "tokyo-rain",
  "sakura-moon",
  "auto",
  "custom",
];

export interface Top5WorkItem {
  id: string;
  mediaType: "film" | "drama" | "animation" | "movie" | "series";
  title: string;
  titleAr?: string;
  cover: string;
  score: number | null;
  route?: string;
}

export interface Top5CharacterItem {
  id: string;
  name: string;
  image: string;
  mediaTitle?: string;
}

export interface PublicProfilePrefs {
  isPublic: boolean;
  bio: string;
  country: string;
  birthDate: string;
  showBirthDate: boolean;
  showFavorites: boolean;
  showWatched: boolean;
  showComments: boolean;
  bannerPreset: BannerPresetId;
  bannerUrl: string;
  top5Works: Top5WorkItem[];
  top5Characters: Top5CharacterItem[];
}

export const DEFAULT_PUBLIC_PROFILE_PREFS: PublicProfilePrefs = {
  isPublic: true,
  bio: "",
  country: "",
  birthDate: "",
  showBirthDate: true,
  showFavorites: true,
  showWatched: true,
  showComments: true,
  bannerPreset: DEFAULT_BANNER_PRESET,
  bannerUrl: "",
  top5Works: [],
  top5Characters: [],
};

function cleanStr(val: unknown, maxLen: number): string {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, maxLen);
}

function normalizePrefs(raw: any): PublicProfilePrefs {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_PUBLIC_PROFILE_PREFS };
  const rawPreset = String(raw.bannerPreset || DEFAULT_BANNER_PRESET).toLowerCase() as BannerPresetId;
  const bannerUrl = typeof raw.bannerUrl === "string" ? raw.bannerUrl.trim() : "";
  let bannerPreset: BannerPresetId = ALLOWED_PRESETS.includes(rawPreset)
    ? rawPreset
    : DEFAULT_BANNER_PRESET;
  if (bannerPreset === "custom" && !bannerUrl) {
    bannerPreset = DEFAULT_BANNER_PRESET;
  }

  return {
    isPublic: raw.isPublic === undefined ? true : Boolean(raw.isPublic),
    bio: cleanStr(raw.bio, 180),
    country: cleanStr(raw.country, 48),
    birthDate: cleanStr(raw.birthDate, 24),
    showBirthDate: raw.showBirthDate === undefined ? true : Boolean(raw.showBirthDate),
    showFavorites: raw.showFavorites === undefined ? true : Boolean(raw.showFavorites),
    showWatched: raw.showWatched === undefined ? true : Boolean(raw.showWatched),
    showComments: raw.showComments === undefined ? true : Boolean(raw.showComments),
    bannerPreset,
    bannerUrl,
    top5Works: Array.isArray(raw.top5Works) ? raw.top5Works.slice(0, MAX_TOP5) : [],
    top5Characters: Array.isArray(raw.top5Characters) ? raw.top5Characters.slice(0, MAX_TOP5) : [],
  };
}

export async function loadLocalPublicPrefs(): Promise<PublicProfilePrefs> {
  try {
    const raw = await AsyncStorage.getItem(PUBLIC_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PUBLIC_PROFILE_PREFS };
    return normalizePrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PUBLIC_PROFILE_PREFS };
  }
}

export async function fetchAndSyncPublicPrefs(): Promise<PublicProfilePrefs> {
  const local = await loadLocalPublicPrefs();
  try {
    const r = await secureFetch(`${getBaseUrl()}/api/user/public-profile-prefs`);
    if (r.ok) {
      const d: any = await r.json().catch(() => null);
      if (d?.prefs) {
        const remote = normalizePrefs(d.prefs);
        const remoteHasData =
          remote.top5Works.length > 0 ||
          remote.top5Characters.length > 0 ||
          Boolean(remote.bio || remote.country || remote.birthDate || remote.bannerUrl);
        const localHasData =
          local.top5Works.length > 0 ||
          local.top5Characters.length > 0 ||
          Boolean(local.bio || local.country || local.birthDate || local.bannerUrl);
        if (!remoteHasData && localHasData) {
          await savePublicPrefs(local);
          return local;
        }
        await AsyncStorage.setItem(PUBLIC_PREFS_STORAGE_KEY, JSON.stringify(remote)).catch(() => {});
        return remote;
      }
    }
  } catch {
    // Offline or guest user — return local prefs cleanly
  }
  return local;
}

export async function savePublicPrefs(
  patch: Partial<PublicProfilePrefs>
): Promise<PublicProfilePrefs> {
  const current = await loadLocalPublicPrefs();
  const merged = normalizePrefs({ ...current, ...patch });
  try {
    await AsyncStorage.setItem(PUBLIC_PREFS_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    /* ignore */
  }
  try {
    const r = await secureFetch(`${getBaseUrl()}/api/user/public-profile-prefs`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(merged),
    });
    if (r.ok) {
      const d: any = await r.json().catch(() => null);
      if (d?.prefs) {
        const synced = normalizePrefs(d.prefs);
        await AsyncStorage.setItem(PUBLIC_PREFS_STORAGE_KEY, JSON.stringify(synced)).catch(() => {});
        return synced;
      }
    }
  } catch {
    // Guest or offline — local save still succeeded
  }
  return merged;
}
