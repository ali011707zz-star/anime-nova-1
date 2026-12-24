import AsyncStorage from "@react-native-async-storage/async-storage";

// NOVA FILM preferred playback quality. Applied only when the app itself
// picks a source (auto-next / autoplay); the visible server list order is
// never changed and no server is hidden or deleted because of this setting.
export type PlaybackQualityPref = "auto" | "1080p" | "720p" | "480p" | "360p";

const STORAGE_KEY = "film_playback_quality_pref_v1";
const VALID: PlaybackQualityPref[] = ["auto", "1080p", "720p", "480p", "360p"];

export const PLAYBACK_QUALITY_OPTIONS: Array<{ value: PlaybackQualityPref; label: string }> = [
  { value: "auto", label: "تلقائي" },
  { value: "1080p", label: "1080p" },
  { value: "720p", label: "720p" },
  { value: "480p", label: "480p" },
  { value: "360p", label: "360p" },
];

let cached: PlaybackQualityPref | null = null;
const listeners = new Set<(pref: PlaybackQualityPref) => void>();

export function normalizePlaybackQualityPref(raw: unknown): PlaybackQualityPref {
  const s = String(raw || "").trim().toLowerCase() as PlaybackQualityPref;
  return VALID.includes(s) ? s : "auto";
}

export async function getPlaybackQualityPref(): Promise<PlaybackQualityPref> {
  if (cached) return cached;
  try {
    cached = normalizePlaybackQualityPref(await AsyncStorage.getItem(STORAGE_KEY));
    return cached;
  } catch {
    return "auto";
  }
}

export function getPlaybackQualityPrefSync(): PlaybackQualityPref {
  return cached || "auto";
}

export async function setPlaybackQualityPref(pref: PlaybackQualityPref): Promise<PlaybackQualityPref> {
  cached = normalizePlaybackQualityPref(pref);
  try {
    await AsyncStorage.setItem(STORAGE_KEY, cached);
  } catch {}
  listeners.forEach((fn) => {
    try { fn(cached as PlaybackQualityPref); } catch {}
  });
  return cached;
}

export function subscribePlaybackQualityPref(listener: (pref: PlaybackQualityPref) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Bucket label ("1080p"...) for any raw quality string. */
export function qualityBucketOf(raw: unknown): "2160p" | "1080p" | "720p" | "480p" | "360p" {
  const s = String(raw || "").toLowerCase();
  if (/2160|4k|uhd/.test(s)) return "2160p";
  if (/1080|fhd/.test(s)) return "1080p";
  if (/480/.test(s)) return "480p";
  if (/360|sd/.test(s)) return "360p";
  return "720p";
}

/**
 * Pick the index of the source closest to the preferred quality without
 * reordering anything: exact bucket first (original order), then the
 * nearest lower bucket, then nearest higher. "auto" keeps index 0 choice
 * to the caller by returning -1.
 */
export function pickPreferredQualityIndex(
  qualities: Array<unknown>,
  pref: PlaybackQualityPref,
): number {
  if (pref === "auto" || !qualities.length) return -1;
  const order: Array<"2160p" | "1080p" | "720p" | "480p" | "360p"> = ["2160p", "1080p", "720p", "480p", "360p"];
  const target = order.indexOf(pref);
  const buckets = qualities.map(qualityBucketOf);
  for (let distance = 0; distance < order.length; distance += 1) {
    // Prefer not exceeding the requested quality (data saving), then above.
    const lower = order[target + distance];
    if (lower) {
      const idx = buckets.indexOf(lower);
      if (idx >= 0) return idx;
    }
    const higher = order[target - distance];
    if (distance > 0 && higher) {
      const idx = buckets.indexOf(higher);
      if (idx >= 0) return idx;
    }
  }
  return -1;
}
