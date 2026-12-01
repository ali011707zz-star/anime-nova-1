import AsyncStorage from "@react-native-async-storage/async-storage";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";

export const PUBLIC_PREFS_STORAGE_KEY = "@nova_public_profile_prefs_v1";
export const MAX_TOP5 = 5;

export interface Top5WorkItem {
  id: string;
  mediaType: "anime" | "manga" | "manhwa" | "dubbed";
  title: string;
  titleAr?: string;
  cover: string;
  score: number | null;
}

export interface Top5CharacterItem {
  id: string;
  name: string;
  image: string;
  mediaTitle?: string;
}

export interface PublicProfilePrefs {
  isPublic: boolean;
  top5Works: Top5WorkItem[];
  top5Characters: Top5CharacterItem[];
}

const DEFAULT_PREFS: PublicProfilePrefs = {
  isPublic: true,
  top5Works: [],
  top5Characters: [],
};

function normalizePrefs(raw: any): PublicProfilePrefs {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_PREFS };
  return {
    isPublic: raw.isPublic === undefined ? true : Boolean(raw.isPublic),
    top5Works: Array.isArray(raw.top5Works) ? raw.top5Works.slice(0, MAX_TOP5) : [],
    top5Characters: Array.isArray(raw.top5Characters) ? raw.top5Characters.slice(0, MAX_TOP5) : [],
  };
}

export async function loadLocalPublicPrefs(): Promise<PublicProfilePrefs> {
  try {
    const raw = await AsyncStorage.getItem(PUBLIC_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    return normalizePrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PREFS };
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
        // If remote has items or explicit privacy setting, prefer remote; if remote is empty but local has items, push local up
        const remoteHasShelf = remote.top5Works.length > 0 || remote.top5Characters.length > 0;
        const localHasShelf = local.top5Works.length > 0 || local.top5Characters.length > 0;
        if (!remoteHasShelf && localHasShelf) {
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

export async function savePublicPrefs(prefs: PublicProfilePrefs): Promise<PublicProfilePrefs> {
  const clean = normalizePrefs(prefs);
  try {
    await AsyncStorage.setItem(PUBLIC_PREFS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    /* ignore */
  }
  try {
    await secureFetch(`${getBaseUrl()}/api/user/public-profile-prefs`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(clean),
    });
  } catch {
    // Guest or offline — local save still succeeded
  }
  return clean;
}
