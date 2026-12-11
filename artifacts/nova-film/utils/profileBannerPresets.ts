import type { ImageSourcePropType } from "react-native";

export type BannerPresetId =
  | "astral-shrine"
  | "eclipse"
  | "tokyo-rain"
  | "sakura-moon"
  | "auto"
  | "custom";

export interface BannerPresetMeta {
  id: Exclude<BannerPresetId, "auto" | "custom">;
  label: string;
  subtitle: string;
  source: ImageSourcePropType;
}

export const DEFAULT_BANNER_PRESET: BannerPresetId = "astral-shrine";

export const PROFILE_BANNER_PRESETS: BannerPresetMeta[] = [
  {
    id: "astral-shrine",
    label: "معبد النجوم",
    subtitle: "مجرة ليلية وفوانيس",
    source: require("@/assets/banners/astral-shrine.jpg"),
  },
  {
    id: "eclipse",
    label: "كسوف البوابة",
    subtitle: "غسق قرمزي وتوري",
    source: require("@/assets/banners/eclipse.jpg"),
  },
  {
    id: "tokyo-rain",
    label: "ليلة طوكيو",
    subtitle: "أمطار وأضواء المدينة",
    source: require("@/assets/banners/tokyo-rain.jpg"),
  },
  {
    id: "sakura-moon",
    label: "قمر الساكورا",
    subtitle: "هلال وبتلات ليلية",
    source: require("@/assets/banners/sakura-moon.jpg"),
  },
];

const PRESET_MAP = new Map<string, ImageSourcePropType>(
  PROFILE_BANNER_PRESETS.map((p) => [p.id, p.source])
);

export type ResolvedBannerSource =
  | { kind: "local"; source: ImageSourcePropType }
  | { kind: "uri"; uri: string };

export function resolveProfileBannerSource(input: {
  bannerPreset?: string | null;
  bannerUrl?: string | null;
  fallbackCover?: string | null;
}): ResolvedBannerSource {
  const preset = String(input.bannerPreset || DEFAULT_BANNER_PRESET).toLowerCase();
  const customUrl = typeof input.bannerUrl === "string" ? input.bannerUrl.trim() : "";
  const fallback = typeof input.fallbackCover === "string" ? input.fallbackCover.trim() : "";

  if (preset === "custom" && customUrl) {
    return { kind: "uri", uri: customUrl };
  }
  if (preset === "auto" && fallback) {
    return { kind: "uri", uri: fallback };
  }
  const local = PRESET_MAP.get(preset);
  if (local) {
    return { kind: "local", source: local };
  }
  if (customUrl) {
    return { kind: "uri", uri: customUrl };
  }
  return { kind: "local", source: PROFILE_BANNER_PRESETS[0].source };
}
