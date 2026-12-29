import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, BackHandler, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import Constants from "expo-constants";
import { DEFAULT_CONFIG, fetchRemoteConfig, getBaseUrl, RemoteConfig } from "@/utils/api";
import { getAuthToken, onOfficialAppRequired, secureFetch, setUserAuthToken } from "@/utils/secureApi";
import { setActiveThemeIsWhite } from "@/utils/tv";
import { syncLocalMangaReadsToLeaderboard } from "@/utils/achievements";
import { resolveDubbedHistoryParams } from "@/utils/carateenEpisodeRef.mjs";
import { normalizeWatchlistStatus, resolveWatchlistStatus, WatchlistStatus } from "@/utils/watchlistStatus";
import { filterDeletedHistory, historyEpisodeKey, mergeHistorySnapshots, prependHistoryItem } from "@/utils/watchHistoryLogic.mjs";

export type Theme = "white" | "black" | "amoled" | "vivid";
export type PosterSize = "normal" | "large";

export type WatchContentKind = "anime" | "dubbed" | "aw-dubbed" | "stardima" | "animation";

export type WatchProgress = {
  animeId: number;
  ep: number;
  totalEps?: number;
  season?: number;
  contentKind?: WatchContentKind;
  contentKey?: string;
  episodeUrl?: string;
  catalogEpisodeId?: string;
  catalogMediaType?: "movie" | "series";
  episodeTitle?: string;
  seasonLabel?: string;
  titleAr?: string;
  title: string;
  english: string;
  thumbnail: string;
  position?: number;
  duration?: number;
  updatedAt: number;
};

export type FavoriteContentKind =
  | "anime"
  | "manga"
  | "dubbed-anime"
  | "dubbed"
  | "aw-dubbed"
  | "stardima";

export type FavoriteAnime = {
  id: number;
  mangaId?: string;
  source?: "manga" | "manhwa";
  contentKind?: FavoriteContentKind;
  contentKey?: string;
  routeParams?: Record<string, string>;
  title: string;
  english: string;
  titleAr?: string;
  thumbnail: string;
  episodes: number | null;
  score: number | null;
  addedAt: number;
  startYear?: number | null;
  genres?: string[];
  watchStatus?: WatchlistStatus;
};

export type CustomListItem = {
  itemId: string;
  mediaType: "anime" | "manga" | "manhwa" | "dubbed" | "film" | "animation";
  title: string;
  titleAr?: string;
  cover: string;
  score: number | null;
  route?: string;
  addedAt: number;
};

export type CustomList = {
  id: string;
  name: string;
  icon: string;
  color: string;
  createdAt: number;
  updatedAt: number;
  items: CustomListItem[];
};

const CUSTOM_LISTS_STORAGE_KEY = "nova-custom-lists-v1";

export type MobileUser = {
  email: string;
  displayName: string;
  id: string;
  username?: string;
  avatarColor?: number;
  profileImageUrl?: string | null;
};

type AppContextType = {
  theme: Theme;
  themeHydrated: boolean;
  setTheme: (t: Theme) => void;
  posterSize: PosterSize;
  setPosterSize: (size: PosterSize) => void;
  remoteConfig: RemoteConfig;
  refreshConfig: () => Promise<void>;
  watchHistory: WatchProgress[];
  addToHistory: (item: WatchProgress) => Promise<void>;
  removeFromHistory: (animeId: number) => Promise<void>;
  clearHistory: () => Promise<void>;
  favorites: FavoriteAnime[];
  toggleFavorite: (anime: FavoriteAnime) => Promise<void>;
  setFavoriteStatus: (anime: FavoriteAnime, status: WatchlistStatus) => Promise<void>;
  removeFavorite: (id: number) => Promise<void>;
  updateFavorite: (anime: FavoriteAnime) => Promise<void>;
  clearFavorites: () => Promise<void>;
  isFavorite: (id: number) => boolean;
  getFavoriteStatus: (id: number) => WatchlistStatus | undefined;
  customLists: CustomList[];
  createCustomList: (name: string, icon?: string, color?: string) => Promise<CustomList | null>;
  updateCustomList: (listId: string, patch: { name?: string; icon?: string; color?: string }) => Promise<void>;
  deleteCustomList: (listId: string) => Promise<void>;
  toggleItemInCustomList: (listId: string, item: Omit<CustomListItem, "addedAt">) => Promise<boolean>;
  removeItemFromCustomList: (listId: string, itemId: string, mediaType?: string) => Promise<void>;
  getItemCustomListIds: (itemId: string, mediaType?: string) => string[];
  currentUser: MobileUser | null;
  authReady: boolean;
  setCurrentUser: (user: MobileUser | null) => void;
  restoreAuth: () => Promise<void>;
  syncAccountNow: (force?: boolean) => Promise<boolean>;
};

const AppContext = createContext<AppContextType | null>(null);
const ThemeContext = createContext<Theme>("white");

const HISTORY_DELETED_KEY = (userId: string) => `nova-history-deleted:${userId}`;
const FAVORITES_DELETED_KEY = (userId: string) => `nova-favorites-deleted:${userId}`;
const HISTORY_CLEAR_PENDING_KEY = (userId: string) => `nova-history-clear-pending:${userId}`;
const FAVORITES_CLEAR_PENDING_KEY = (userId: string) => `nova-favorites-clear-pending:${userId}`;
const ACCOUNT_HISTORY_KEY = (userId: string) => `nova-history:account:${userId}`;
const ACCOUNT_FAVORITES_KEY = (userId: string) => `nova-favorites:account:${userId}`;
const ANONYMOUS_HISTORY_KEY = "nova-history";
const ANONYMOUS_FAVORITES_KEY = "nova-favorites";
const MAX_FAVORITES = 5000;

function asNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function getWatchContentId(kind: WatchContentKind, key: string): number {
  if (kind === "anime") {
    const numeric = Number(key);
    return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
  }
  // The production watch tables use a numeric anime_id. Keep a stable
  // positive surrogate for string-based dubbed/animation series IDs while
  // storing the real key in anime_type.
  let hash = 2166136261;
  for (const char of `${kind}:${key}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return 100_000_000 + ((hash >>> 0) % 1_900_000_000);
}

function historyKey(item: Pick<WatchProgress, "animeId" | "ep" | "season" | "contentKind" | "contentKey">): string {
  return historyEpisodeKey(item);
}

function serverAnimeType(item: WatchProgress): string {
  const kind = item.contentKind || "anime";
  if (kind === "anime") return "anime";
  const key = encodeURIComponent(item.contentKey || String(item.animeId));
  const season = encodeURIComponent(item.seasonLabel || "");
  if (kind === "animation") {
    const [mediaType, tmdbId] = String(item.contentKey || "").split(":");
    return `/animation/watch?id=${encodeURIComponent(tmdbId || "")}&type=${encodeURIComponent(mediaType === "movie" ? "movie" : "tv")}&ep=${item.ep}&season=${item.season || 1}&title=${encodeURIComponent(item.title || "")}&poster=${encodeURIComponent(item.thumbnail || "")}`;
  }
  if (kind === "stardima") {
    return `stardima:${key}:${encodeURIComponent(item.catalogEpisodeId || "")}:` +
      `${encodeURIComponent(item.catalogMediaType || "series")}:${season}:` +
      encodeURIComponent(item.episodeTitle || "");
  }
  if (kind === "dubbed") {
    const epUrlPart = encodeURIComponent(item.episodeUrl || "");
    const epIdPart = item.catalogEpisodeId ? encodeURIComponent(item.catalogEpisodeId) : "";
    const mediaPart = item.catalogMediaType === "movie" ? "movie" : "";
    const tail = epIdPart || mediaPart ? `:${epIdPart}:${mediaPart}` : "";
    return `${kind}:${key}:${epUrlPart}:${season}${tail}`;
  }
  return `${kind}:${key}:${season}`;
}

function decodeServerAnimeType(value: unknown): {
  kind: WatchContentKind;
  key: string;
  episodeUrl: string;
  catalogEpisodeId: string;
  catalogMediaType: "movie" | "series";
  episodeTitle: string;
  seasonLabel: string;
} {
  const raw = String(value ?? "anime");
  const match = /^(dubbed|aw-dubbed|stardima|animation):(.*)$/.exec(raw);
  if (!match) {
    return { kind: "anime", key: "", episodeUrl: "", catalogEpisodeId: "", catalogMediaType: "series", episodeTitle: "", seasonLabel: "" };
  }
  const parts = match[2].split(":");
  const decode = (part?: string) => {
    try { return decodeURIComponent(part || ""); } catch { return part || ""; }
  };
  const kind = match[1] as WatchContentKind;
  const mediaIndex = kind === "stardima" ? 2 : kind === "dubbed" ? 4 : -1;
  const catalogMediaType = mediaIndex >= 0 && decode(parts[mediaIndex]) === "movie" ? "movie" : "series";
  return {
    kind,
    key: decode(parts[0]),
    episodeUrl: kind === "dubbed" ? decode(parts[1]) : "",
    catalogEpisodeId: kind === "stardima" ? decode(parts[1]) : kind === "dubbed" ? decode(parts[3]) : "",
    catalogMediaType: kind === "stardima" || kind === "dubbed" ? catalogMediaType : "series",
    episodeTitle: kind === "stardima" ? decode(parts[4]) : "",
    seasonLabel: decode(kind === "dubbed" ? parts[2] : kind === "stardima" ? parts[3] : parts[1]),
  };
}

export function historyRoute(item: WatchProgress): string {
  const kind = item.contentKind || "anime";
  if (kind === "dubbed") {
    const query = new URLSearchParams(resolveDubbedHistoryParams(item));
    return `/dubbed/watch?${query.toString()}`;
  }
  if (kind === "aw-dubbed") {
    return `/aw-dubbed/watch?series=${encodeURIComponent(item.contentKey || "")}` +
      `&ep=${item.ep}` +
      `&title=${encodeURIComponent(item.title)}` +
      `&titleAr=${encodeURIComponent(item.titleAr || "")}` +
      `&season=${encodeURIComponent(item.seasonLabel || "الحلقات")}` +
      `&poster=${encodeURIComponent(item.thumbnail || "")}`;
  }
  if (kind === "stardima") {
    return `/stardima-servers?providerTitleId=${encodeURIComponent(item.contentKey || "")}` +
      `&episodeId=${encodeURIComponent(item.catalogEpisodeId || "")}` +
      `&episodeNumber=${item.ep}` +
      `&seasonNumber=${item.season || 1}` +
      `&episodeTitle=${encodeURIComponent(item.episodeTitle || (item.catalogMediaType === "movie" ? "الفيلم" : `الحلقة ${item.ep}`))}` +
      `&title=${encodeURIComponent(item.title || "StarDima")}` +
      `&mediaType=${item.catalogMediaType || "series"}` +
      `&poster=${encodeURIComponent(item.thumbnail || "")}`;
  }
  return `/watch?anime=${item.animeId}&ep=${item.ep}` +
    `&title=${encodeURIComponent(item.title)}` +
    `&english=${encodeURIComponent(item.english)}` +
    `${item.totalEps ? `&totalEps=${item.totalEps}` : ""}` +
    `${item.thumbnail ? `&cover=${encodeURIComponent(item.thumbnail)}` : ""}`;
}

function mapServerHistory(row: any): WatchProgress | null {
  const animeId = asNumber(row?.anime_id ?? row?.animeId);
  const ep = asNumber(row?.episode_number ?? row?.episode ?? row?.ep);
  if (!animeId || !ep) return null;
  const encoded = decodeServerAnimeType(row?.anime_type ?? row?.animeType);
  return {
    animeId,
    ep,
    season: asNumber(row?.season_number ?? row?.season, 1),
    contentKind: encoded.kind,
    contentKey: encoded.key || String(animeId),
    episodeUrl: encoded.episodeUrl || String(row?.episode_url ?? row?.episodeUrl ?? ""),
    catalogEpisodeId: encoded.catalogEpisodeId,
    catalogMediaType: encoded.catalogMediaType,
    episodeTitle: encoded.episodeTitle,
    seasonLabel: encoded.seasonLabel || String(row?.season_label ?? row?.seasonLabel ?? ""),
    totalEps: asNumber(row?.total_eps ?? row?.totalEps) || undefined,
    position: asNumber(row?.position) || undefined,
    duration: asNumber(row?.duration) || undefined,
    titleAr: String(row?.title_ar ?? row?.titleAr ?? ""),
    title: String(row?.anime_title ?? row?.title ?? ""),
    english: String(row?.english_title ?? row?.english ?? row?.anime_title ?? row?.title ?? ""),
    thumbnail: String(row?.anime_cover ?? row?.image ?? row?.poster ?? ""),
    updatedAt: Date.parse(row?.watched_at || row?.updated_at || "") || Date.now(),
  };
}

function serverFavoriteType(item: FavoriteAnime): string {
  if (item.mangaId) {
    return `fav:manga:${encodeURIComponent(item.source || "manga")}:${encodeURIComponent(item.mangaId)}`;
  }
  const kind = item.contentKind;
  if (!kind || kind === "anime") return "anime";
  if (kind === "dubbed-anime") {
    const slug = item.contentKey || item.routeParams?.slug || "";
    return slug ? `fav:dubbed-anime:${encodeURIComponent(slug)}` : "anime";
  }
  if (kind === "stardima") {
    const pid = item.contentKey || item.routeParams?.providerTitleId || "";
    return pid ? `fav:stardima:${encodeURIComponent(pid)}` : "anime";
  }
  if (kind === "aw-dubbed") {
    const payload = JSON.stringify({
      key: item.contentKey || item.routeParams?.key || "",
      seasons: item.routeParams?.seasons || "",
    });
    return `fav:aw-dubbed:${encodeURIComponent(payload)}`;
  }
  if (kind === "dubbed") {
    const rp = item.routeParams || {};
    const compact: Record<string, string> = {};
    for (const k of ["id", "provider", "showId", "slug", "isMovie", "languageLabel", "seasons"]) {
      if (rp[k]) compact[k] = rp[k];
    }
    if (!compact.id && item.contentKey) compact.id = item.contentKey;
    return `fav:dubbed:${encodeURIComponent(JSON.stringify(compact))}`;
  }
  return "anime";
}

function decodeServerFavoriteType(value: unknown): Partial<FavoriteAnime> {
  const raw = String(value ?? "");
  if (!raw.startsWith("fav:")) return {};
  const decode = (part?: string) => {
    try { return decodeURIComponent(part || ""); } catch { return part || ""; }
  };
  const rest = raw.slice(4);
  if (rest.startsWith("manga:")) {
    const parts = rest.slice(6).split(":");
    const src = decode(parts[0]) === "manhwa" ? "manhwa" : "manga";
    const mangaId = decode(parts.slice(1).join(":"));
    return mangaId ? { contentKind: "manga", mangaId, source: src } : {};
  }
  if (rest.startsWith("dubbed-anime:")) {
    const slug = decode(rest.slice("dubbed-anime:".length));
    return slug ? { contentKind: "dubbed-anime", contentKey: slug, routeParams: { slug } } : {};
  }
  if (rest.startsWith("stardima:")) {
    const pid = decode(rest.slice("stardima:".length));
    return pid ? { contentKind: "stardima", contentKey: pid, routeParams: { providerTitleId: pid } } : {};
  }
  if (rest.startsWith("aw-dubbed:")) {
    try {
      const parsed = JSON.parse(decode(rest.slice("aw-dubbed:".length)));
      const key = String(parsed?.key || "");
      const seasons = String(parsed?.seasons || "");
      return key ? { contentKind: "aw-dubbed", contentKey: key, routeParams: { key, ...(seasons ? { seasons } : {}) } } : {};
    } catch { return {}; }
  }
  if (rest.startsWith("dubbed:")) {
    try {
      const parsed = JSON.parse(decode(rest.slice("dubbed:".length)));
      if (parsed && typeof parsed === "object") {
        const routeParams: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "string" && v) routeParams[k] = v;
        }
        const key = routeParams.provider && routeParams.slug
          ? `${routeParams.provider}:${routeParams.slug}`
          : routeParams.provider && routeParams.showId
            ? `${routeParams.provider}:${routeParams.showId}`
            : routeParams.id || "";
        return { contentKind: "dubbed", contentKey: key, routeParams };
      }
    } catch { return {}; }
  }
  return {};
}

export type FavoriteRouteTarget = {
  pathname: string;
  params: Record<string, string>;
};

export function getFavoriteRouteTarget(item: FavoriteAnime): FavoriteRouteTarget {
  if (item.mangaId) {
    return {
      pathname: "/manga/[id]",
      params: {
        id: item.mangaId,
        title: item.title,
        english: item.english,
        cover: item.thumbnail || "",
        source: item.source || (item.mangaId.startsWith("az--") ? "manhwa" : "manga"),
      },
    };
  }
  if (item.contentKind === "dubbed-anime") {
    const slug = item.contentKey || item.routeParams?.slug || "";
    if (slug) {
      return {
        pathname: "/dubbed-anime/[slug]",
        params: {
          slug,
          title: item.titleAr || item.title,
          poster: item.thumbnail || "",
        },
      };
    }
  }
  if (item.contentKind === "dubbed") {
    const rp = item.routeParams || {};
    const params: Record<string, string> = {
      id: rp.id || item.contentKey || String(item.id),
      title: item.titleAr || item.title,
      img: rp.img || item.thumbnail || "",
    };
    if (rp.provider) params.provider = rp.provider;
    if (rp.showId) params.showId = rp.showId;
    if (rp.slug) params.slug = rp.slug;
    if (rp.seasons) params.seasons = rp.seasons;
    if (rp.isMovie) params.isMovie = rp.isMovie;
    if (rp.languageLabel) params.languageLabel = rp.languageLabel;
    return { pathname: "/dubbed/[id]", params };
  }
  if (item.contentKind === "aw-dubbed") {
    const key = item.contentKey || item.routeParams?.key || "";
    const seasons = item.routeParams?.seasons || JSON.stringify([{ label: "الحلقات", animeId: key }]);
    return {
      pathname: "/aw-dubbed/[key]",
      params: {
        key: encodeURIComponent(key),
        title: item.english || item.title,
        titleAr: item.titleAr || item.title,
        seasons: encodeURIComponent(seasons),
        poster: encodeURIComponent(item.thumbnail || ""),
      },
    };
  }
  if (item.contentKind === "stardima") {
    const providerTitleId = item.contentKey || item.routeParams?.providerTitleId || "";
    if (providerTitleId) {
      return {
        pathname: "/stardima-title",
        params: { providerTitleId },
      };
    }
  }
  return {
    pathname: "/anime/[id]",
    params: {
      id: String(item.id),
      title: item.title,
      english: item.english || item.title,
    },
  };
}

export async function resolveFavoriteRouteTarget(
  item: FavoriteAnime,
  watchHistory: WatchProgress[] = [],
): Promise<FavoriteRouteTarget & { upgraded?: FavoriteAnime }> {
  if (item.mangaId || (item.contentKind && item.contentKind !== "anime")) {
    return getFavoriteRouteTarget(item);
  }
  // Legacy dubbed-anime favorites saved before contentKind was persisted use synthetic IDs >= 100_000_000.
  const isSyntheticDubbedId = item.id >= 100_000_000 || (item.thumbnail || "").includes("/api/dubbed/");
  if (!isSyntheticDubbedId) {
    return getFavoriteRouteTarget(item);
  }

  const normalizedScore =
    typeof item.score === "number" && item.score > 0 && item.score <= 10
      ? Math.round(item.score * 10)
      : item.score;

  // 1. Fast path: recover exact slug/key from local watchHistory if present.
  const histMatch = watchHistory.find((h) => h.animeId === item.id && h.contentKey);
  if (histMatch?.contentKey) {
    if (histMatch.contentKey.startsWith("az:")) {
      const slug = histMatch.contentKey.slice(3);
      const upgraded: FavoriteAnime = {
        ...item,
        contentKind: "dubbed-anime",
        contentKey: slug,
        routeParams: { slug },
        score: normalizedScore,
      };
      return { ...getFavoriteRouteTarget(upgraded), upgraded };
    }
    if (histMatch.contentKind === "stardima") {
      const upgraded: FavoriteAnime = {
        ...item,
        contentKind: "stardima",
        contentKey: histMatch.contentKey,
        routeParams: { providerTitleId: histMatch.contentKey },
      };
      return { ...getFavoriteRouteTarget(upgraded), upgraded };
    }
    if (histMatch.contentKind === "aw-dubbed") {
      const upgraded: FavoriteAnime = {
        ...item,
        contentKind: "aw-dubbed",
        contentKey: histMatch.contentKey,
        routeParams: { key: histMatch.contentKey },
      };
      return { ...getFavoriteRouteTarget(upgraded), upgraded };
    }
  }

  // 2. Fallback: look up the dubbed anime slug on the AnimeZid catalog API and match by exact ID hash or title.
  const base = getBaseUrl().replace(/\/$/, "");
  const queries = [...new Set([item.titleAr, item.title, item.english].map((q) => (q || "").trim()).filter(Boolean))];
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const targetNorms = queries.map(norm).filter(Boolean);

  for (const q of [...queries, ""]) {
    try {
      const url = q
        ? `${base}/api/dubbed/animezid/catalog?page=1&q=${encodeURIComponent(q)}`
        : `${base}/api/dubbed/animezid/catalog?page=1&sort=newest`;
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json();
      const rows: any[] = Array.isArray(data?.results) ? data.results : [];
      const exactHash = rows.find((r) => r?.slug && getWatchContentId("dubbed", `az:${r.slug}`) === item.id);
      const titleMatch = exactHash || rows.find((r) => {
        if (!r?.slug) return false;
        const cand = norm(String(r.title || ""));
        return cand && targetNorms.some((t) => cand === t || cand.includes(t) || t.includes(cand));
      });
      if (titleMatch?.slug) {
        const slug = String(titleMatch.slug);
        const upgraded: FavoriteAnime = {
          ...item,
          contentKind: "dubbed-anime",
          contentKey: slug,
          routeParams: { slug },
          score: normalizedScore,
        };
        return { ...getFavoriteRouteTarget(upgraded), upgraded };
      }
    } catch {}
  }

  return getFavoriteRouteTarget(item);
}

function mapServerFavorite(row: any): FavoriteAnime | null {
  const id = asNumber(row?.anime_id ?? row?.animeId ?? row?.content_id);
  if (!id) return null;
  const decoded = decodeServerFavoriteType(row?.anime_type ?? row?.animeType);
  return {
    id,
    ...decoded,
    title: String(row?.anime_title ?? row?.title ?? ""),
    titleAr: row?.title_ar || row?.titleAr ? String(row?.title_ar ?? row?.titleAr) : undefined,
    english: String(row?.english_title ?? row?.english ?? row?.anime_title ?? row?.title ?? ""),
    thumbnail: String(row?.anime_cover ?? row?.image ?? row?.poster ?? ""),
    episodes: row?.episodes == null ? null : asNumber(row.episodes),
    score: row?.score == null ? null : asNumber(row.score),
    startYear: row?.start_year == null && row?.startYear == null ? undefined : asNumber(row?.start_year ?? row?.startYear),
    addedAt: Date.parse(row?.added_at || row?.created_at || "") || Date.now(),
    watchStatus: normalizeWatchlistStatus(row?.watch_status ?? row?.watchStatus),
  };
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>("white");
  const [themeHydrated, setThemeHydrated] = useState(false);
  const [posterSize, setPosterSizeState] = useState<PosterSize>("normal");
  const [remoteConfig, setRemoteConfig] = useState<RemoteConfig>(DEFAULT_CONFIG);
  const [watchHistory, setWatchHistory] = useState<WatchProgress[]>([]);
  const [favorites, setFavorites] = useState<FavoriteAnime[]>([]);
  const [customLists, setCustomLists] = useState<CustomList[]>([]);
  const [historyHydrated, setHistoryHydrated] = useState(false);
  const [favoritesHydrated, setFavoritesHydrated] = useState(false);
  const [officialAppRequired, setOfficialAppRequired] = useState(false);
  const [officialLockCode, setOfficialLockCode] = useState<string | undefined>(undefined);
  const [focusedLockBtn, setFocusedLockBtn] = useState<"app" | "apk" | "tg" | null>(null);

  useEffect(() => {
    return onOfficialAppRequired((code) => {
      setOfficialLockCode(code);
      setOfficialAppRequired(true);
    });
  }, []);
  const [currentUser, setCurrentUser] = useState<MobileUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const currentUserRef = useRef<MobileUser | null>(null);
  // "loading" prevents a user switch from persisting the previous account's
  // in-memory data into the anonymous cache before the new owner is loaded.
  const dataOwnerRef = useRef<string | null | "loading">("loading");
  const watchHistoryRef = useRef<WatchProgress[]>([]);
  const favoritesRef = useRef<FavoriteAnime[]>([]);
  const pendingHistoryKeysRef = useRef<Set<string>>(new Set());
  const pendingFavoriteIdsRef = useRef<Set<number>>(new Set());
  const pendingDeletedHistoryIdsRef = useRef<Set<number>>(new Set());
  const deletedHistoryAtRef = useRef<Map<number, number>>(new Map());
  const historyDeletedMutationRef = useRef<Promise<void>>(Promise.resolve());
  const historyClearStampRef = useRef<number>(0);
  const syncedUserIdRef = useRef<string | null>(null);
  const syncInFlightRef = useRef<Promise<boolean> | null>(null);
  const lastSyncedAtRef = useRef<number>(0);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  useEffect(() => {
    watchHistoryRef.current = watchHistory;
  }, [watchHistory]);

  useEffect(() => {
    favoritesRef.current = favorites;
  }, [favorites]);

  const restoreAuth = useCallback(async () => {
    try {
      const stored = await AsyncStorage.getItem("nova-mobile-user");
      if (stored) {
        try {
          const localUser = JSON.parse(stored) as MobileUser;
          currentUserRef.current = localUser;
          setCurrentUser(localUser);
        } catch { await AsyncStorage.removeItem("nova-mobile-user"); }
      }
      // Local account history/favorites are already the first paint. Do not
      // make Continue Watching wait for /auth/me or account sync; server
      // verification and sync continue in the background below.
      setAuthReady(true);
      const response = await secureFetch(`${getBaseUrl()}/api/auth/me`);
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          await setUserAuthToken(null);
          await AsyncStorage.removeItem("nova-mobile-user");
          setCurrentUser(null);
        }
        return;
      }
      const data = await response.json() as any;
      if (!data?.id) return;
      if (data.authToken) await setUserAuthToken(String(data.authToken));
      const next: MobileUser = {
        id: String(data.id),
        email: data.email || "",
        displayName: data.displayName || data.display_name || data.username || data.email?.split("@")[0] || "مستخدم",
        username: data.username,
        avatarColor: data.avatarColor ?? data.avatar_color ?? 0,
        profileImageUrl: data.profileImageUrl || data.profile_image_custom || data.profile_image_url || null,
      };
      await AsyncStorage.setItem("nova-mobile-user", JSON.stringify(next));
      setCurrentUser(next);
      void syncLocalMangaReadsToLeaderboard(true);
    } catch {
      // A stored user remains usable while the VPS is temporarily unavailable.
    } finally {
      setAuthReady(true);
    }
  }, []);

  useEffect(() => {
    loadAll();
    refreshConfig();
    // Pre-warm the auth token so first API call is instant
    getAuthToken().catch(() => {});
    void restoreAuth();
  }, [restoreAuth]);

  const accountUrl = useCallback((path: string) => `${getBaseUrl()}/api${path}`, []);

  const readDeletedIds = useCallback(async (key: string): Promise<number[]> => {
    try {
      const raw = await AsyncStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.map(Number).filter(Number.isFinite) : [];
    } catch {
      return [];
    }
  }, []);

  const writeDeletedIds = useCallback(async (key: string, ids: number[]) => {
    const unique = [...new Set(ids.map(Number).filter(Number.isFinite))];
    if (unique.length === 0) {
      await AsyncStorage.removeItem(key);
    } else {
      await AsyncStorage.setItem(key, JSON.stringify(unique));
    }
  }, []);

  const mutateHistoryDeletedIds = useCallback(
    async (userId: string, updater: (current: number[]) => number[]): Promise<number[]> => {
      const key = HISTORY_DELETED_KEY(userId);
      let nextIds: number[] = [];
      const run = historyDeletedMutationRef.current.then(async () => {
        const current = await readDeletedIds(key);
        nextIds = [...new Set(updater(current).map(Number).filter(Number.isFinite))];
        await writeDeletedIds(key, nextIds);
      });
      historyDeletedMutationRef.current = run.catch(() => {});
      await run;
      return nextIds;
    },
    [readDeletedIds, writeDeletedIds],
  );

  const persistHistorySnapshot = useCallback((items: WatchProgress[]) => {
    const owner = dataOwnerRef.current;
    if (owner === "loading") return;
    const storageKey = owner ? ACCOUNT_HISTORY_KEY(owner) : ANONYMOUS_HISTORY_KEY;
    void AsyncStorage.setItem(storageKey, JSON.stringify(items)).catch(() => {});
  }, []);

  const postHistory = useCallback(async (item: WatchProgress): Promise<boolean> => {
    const animeId = Number(item.animeId);
    const startedAt = Date.now();
    try {
      const response = await secureFetch(accountUrl("/user/history"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          animeId: item.animeId,
          animeTitle: item.english || item.title,
          animeCover: item.thumbnail || null,
          animeType: serverAnimeType(item),
          episodeNumber: item.ep,
          seasonNumber: item.season || 1,
          ...(item.position ? { position: Math.floor(item.position) } : {}),
          ...(item.duration ? { duration: Math.floor(item.duration) } : {}),
          ...(item.totalEps ? { totalEps: item.totalEps } : {}),
          ...(item.titleAr ? { titleAr: item.titleAr } : {}),
          ...(item.english ? { english: item.english } : {}),
        }),
      });
      // If the user deleted this anime while POST was in flight, ensure the server
      // does not keep a resurrected row.
      const deletedAt = deletedHistoryAtRef.current.get(animeId) ?? 0;
      if (response.ok && deletedAt >= startedAt) {
        void secureFetch(accountUrl(`/user/history/anime/${animeId}`), { method: "DELETE" }).catch(() => {});
        return false;
      }
      return response.ok;
    } catch {
      return false;
    }
  }, [accountUrl]);

  const postFavorite = useCallback(async (item: FavoriteAnime): Promise<boolean> => {
    try {
      const response = await secureFetch(accountUrl("/user/favorites"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          animeId: item.id,
          animeTitle: item.titleAr || item.title || item.english,
          animeCover: item.thumbnail || null,
          animeType: serverFavoriteType(item),
          ...(item.titleAr ? { titleAr: item.titleAr } : {}),
          ...(item.english ? { english: item.english } : {}),
          ...(item.episodes != null ? { episodes: item.episodes } : {}),
          ...(item.score != null ? { score: item.score } : {}),
          ...(item.startYear != null ? { startYear: item.startYear } : {}),
          ...(item.watchStatus ? { watchStatus: item.watchStatus } : {}),
        }),
      });
      return response.ok;
    } catch {
      return false;
    }
  }, [accountUrl]);

  const syncAccountData = useCallback(async (
    userId: string,
    localHistory: WatchProgress[],
    localFavorites: FavoriteAnime[],
    mode: "initial" | "refresh" = "initial",
  ): Promise<boolean> => {
    if (syncInFlightRef.current) return syncInFlightRef.current;
    const task = (async (): Promise<boolean> => {
    try {
      const syncStartedAt = Date.now();
      const [historyResponse, favoritesResponse] = await Promise.all([
        secureFetch(accountUrl("/user/history?limit=100")),
        secureFetch(accountUrl("/user/favorites")),
      ]);
      if (!historyResponse.ok || !favoritesResponse.ok) return false;

      const [historyPayload, favoritesPayload] = await Promise.all([
        historyResponse.json() as Promise<any>,
        favoritesResponse.json() as Promise<any>,
      ]);
      const [deletedHistory, deletedFavorites] = await Promise.all([
        readDeletedIds(HISTORY_DELETED_KEY(userId)),
        readDeletedIds(FAVORITES_DELETED_KEY(userId)),
      ]);
      const deletedHistorySet = new Set<number>([
        ...deletedHistory,
        ...pendingDeletedHistoryIdsRef.current,
      ]);
      deletedHistorySet.forEach((id) => pendingDeletedHistoryIdsRef.current.add(id));
      const deletedFavoritesSet = new Set(deletedFavorites);
      const [historyClearPending, favoritesClearPending] = await Promise.all([
        AsyncStorage.getItem(HISTORY_CLEAR_PENDING_KEY(userId)),
        AsyncStorage.getItem(FAVORITES_CLEAR_PENDING_KEY(userId)),
      ]);

      const remoteHistoryRows: any[] = Array.isArray(historyPayload?.history)
        ? historyPayload.history
        : [];
      const remoteFavoritesRows: any[] = Array.isArray(favoritesPayload?.favorites)
        ? favoritesPayload.favorites
        : [];
      const remoteHistory: WatchProgress[] = remoteHistoryRows
        .map(mapServerHistory)
        .filter((item): item is WatchProgress => Boolean(item));
      const remoteFavorites: FavoriteAnime[] = remoteFavoritesRows
        .map(mapServerFavorite)
        .filter((item): item is FavoriteAnime => Boolean(item));

      // A local delete wins over a stale remote row. Retry that delete before
      // clearing its tombstone, so a temporary outage cannot resurrect content.
      let historyDeletesSucceeded = true;
      const succeededDeletedHistoryIds: number[] = [];
      for (const animeId of deletedHistorySet) {
        try {
          const response = await secureFetch(accountUrl(`/user/history/anime/${animeId}`), { method: "DELETE" });
          if (response.ok) {
            succeededDeletedHistoryIds.push(animeId);
          } else {
            historyDeletesSucceeded = false;
          }
        } catch {
          historyDeletesSucceeded = false;
        }
      }
      let favoriteDeletesSucceeded = true;
      for (const animeId of deletedFavoritesSet) {
        try {
          const response = await secureFetch(accountUrl(`/user/favorites/${animeId}`), { method: "DELETE" });
          if (!response.ok) favoriteDeletesSucceeded = false;
        } catch {
          favoriteDeletesSucceeded = false;
        }
      }

      const clearStampBeforeSync = historyClearStampRef.current;
      if (historyClearPending === "1") {
        try {
          const response = await secureFetch(accountUrl("/user/history"), { method: "DELETE" });
          if (response.ok) {
            if (historyClearStampRef.current === clearStampBeforeSync) {
              await AsyncStorage.removeItem(HISTORY_CLEAR_PENDING_KEY(userId));
            }
          } else {
            historyDeletesSucceeded = false;
          }
        } catch {
          historyDeletesSucceeded = false;
        }
      }
      if (favoritesClearPending === "1") {
        try {
          const response = await secureFetch(accountUrl("/user/favorites"), { method: "DELETE" });
          if (response.ok) await AsyncStorage.removeItem(FAVORITES_CLEAR_PENDING_KEY(userId));
          else favoriteDeletesSucceeded = false;
        } catch {
          favoriteDeletesSucceeded = false;
        }
      }

      const remoteHistoryByKey = new Map<string, WatchProgress>(
        remoteHistory
          .filter(item => !deletedHistorySet.has(item.animeId))
          .map(item => [historyKey(item), item]),
      );
      const mergedHistory = new Map<string, WatchProgress>();
      if (historyClearPending !== "1") {
        remoteHistoryByKey.forEach((item, key) => mergedHistory.set(key, item));
      }
      const historyToUpload: WatchProgress[] = [];
      for (const item of localHistory) {
        if (deletedHistorySet.has(Number(item.animeId)) || pendingDeletedHistoryIdsRef.current.has(Number(item.animeId))) continue;
        const key = historyKey(item);
        const remote = historyClearPending === "1" ? undefined : remoteHistoryByKey.get(key);
        const isPendingLocal = pendingHistoryKeysRef.current.has(key);
        if (mode === "refresh" && !remote && !isPendingLocal) {
          // On live refresh after initial sync, remote deletion wins unless this device has an un-uploaded local write
          continue;
        }
        if (!remote || item.updatedAt >= remote.updatedAt) {
          mergedHistory.set(key, item);
          if (!remote || (item.updatedAt - remote.updatedAt > 10000) || historyClearPending === "1" || isPendingLocal) {
            historyToUpload.push(item);
          }
        }
      }

      const remoteFavoritesById = new Map<number, FavoriteAnime>(
        remoteFavorites
          .filter(item => !deletedFavoritesSet.has(item.id))
          .map(item => [item.id, item]),
      );
      const mergedFavorites = new Map<number, FavoriteAnime>();
      if (favoritesClearPending !== "1") {
        remoteFavoritesById.forEach((item, key) => mergedFavorites.set(key, item));
      }
      const favoritesToUpload: FavoriteAnime[] = [];
      for (const item of localFavorites) {
        if (deletedFavoritesSet.has(item.id)) continue;
        const remote = favoritesClearPending === "1" ? undefined : remoteFavoritesById.get(item.id);
        const isPendingLocal = pendingFavoriteIdsRef.current.has(item.id);
        if (mode === "refresh" && !remote && !isPendingLocal) {
          // On live refresh after initial sync, remote deletion wins unless this device has an un-uploaded local save
          continue;
        }
        const localHasRichRouting = Boolean((item.contentKind && item.contentKind !== "anime") || item.mangaId);
        const remoteMissingRichRouting = Boolean(remote && !remote.contentKind && !remote.mangaId);
        const localHasStatus = Boolean(item.watchStatus);
        const remoteMissingStatus = Boolean(remote && !remote.watchStatus);
        if (!remote || item.addedAt >= remote.addedAt || (localHasRichRouting && remoteMissingRichRouting) || (localHasStatus && remoteMissingStatus) || isPendingLocal) {
          const mergedItem: FavoriteAnime = remote && !item.watchStatus && remote.watchStatus
            ? { ...item, watchStatus: remote.watchStatus }
            : item;
          mergedFavorites.set(item.id, mergedItem);
          if (!remote || item.addedAt > remote.addedAt || favoritesClearPending === "1" || (localHasRichRouting && remoteMissingRichRouting) || (localHasStatus && remoteMissingStatus) || isPendingLocal) {
            favoritesToUpload.push(mergedItem);
          }
        }
      }

      // Upload local-only/newer rows. Failures intentionally leave local state
      // and tombstones intact; the next auth restore can retry safely.
      const runBatched = async <T,>(items: T[], fn: (item: T) => Promise<boolean>): Promise<boolean[]> => {
        const results: boolean[] = [];
        const capped = items.slice(0, 12);
        for (let i = 0; i < capped.length; i += 2) {
          const chunk = capped.slice(i, i + 2);
          const r = await Promise.all(chunk.map(fn));
          results.push(...r);
        }
        return results;
      };
      const historyUploadResults = await runBatched(historyToUpload, postHistory);
      const favoriteUploadResults = await runBatched(favoritesToUpload, postFavorite);
      const historyUploadsSucceeded = historyUploadResults.every(Boolean);
      const favoriteUploadsSucceeded = favoriteUploadResults.every(Boolean);

      const removableHistoryTombstones = succeededDeletedHistoryIds.filter(
        (id) => (deletedHistoryAtRef.current.get(id) ?? 0) <= syncStartedAt,
      );
      if (removableHistoryTombstones.length > 0) {
        const removeSet = new Set(removableHistoryTombstones);
        removableHistoryTombstones.forEach((id) => pendingDeletedHistoryIdsRef.current.delete(id));
        await mutateHistoryDeletedIds(userId, (ids) => ids.filter((id) => !removeSet.has(id)));
      }
      const uploadedHistorySlice = historyToUpload.slice(0, 12);
      uploadedHistorySlice.forEach((it, idx) => {
        if (historyUploadResults[idx]) pendingHistoryKeysRef.current.delete(historyKey(it));
      });
      if (favoriteDeletesSucceeded && favoriteUploadsSucceeded) {
        await AsyncStorage.removeItem(FAVORITES_DELETED_KEY(userId));
        favoritesToUpload.slice(0, 12).forEach((it) => pendingFavoriteIdsRef.current.delete(it.id));
      }

      // A logout or account switch may happen while the requests above are in
      // flight. Never let a previous account repopulate the new account's UI.
      if (currentUserRef.current?.id !== userId) return false;
      syncedUserIdRef.current = userId;
      lastSyncedAtRef.current = Date.now();
      // Always re-apply the latest in-flight tombstones before updating state
      // or persisting, so an anime deleted during sync can never resurrect.
      const latestDeletedIds = await readDeletedIds(HISTORY_DELETED_KEY(userId));
      const finalDeletedSet = new Set<number>([
        ...latestDeletedIds,
        ...pendingDeletedHistoryIdsRef.current,
      ]);
      const finalHistory = filterDeletedHistory(
        mergeHistorySnapshots(
          [...mergedHistory.values()],
          watchHistoryRef.current,
          pendingHistoryKeysRef.current,
        ),
        finalDeletedSet,
        false,
      );
      watchHistoryRef.current = finalHistory;
      setWatchHistory(finalHistory);
      persistHistorySnapshot(finalHistory);
      setFavorites([...mergedFavorites.values()].sort((a, b) => b.addedAt - a.addedAt).slice(0, MAX_FAVORITES));
      return historyDeletesSucceeded && favoriteDeletesSucceeded &&
        historyUploadsSucceeded && favoriteUploadsSucceeded;
    } catch {
      // Local state remains the offline source of truth.
      return false;
    } finally {
      syncInFlightRef.current = null;
    }
    })();
    syncInFlightRef.current = task;
    return task;
  }, [accountUrl, mutateHistoryDeletedIds, persistHistorySnapshot, postFavorite, postHistory, readDeletedIds]);

  const syncAccountNow = useCallback(async (force = false): Promise<boolean> => {
    const userId = currentUserRef.current?.id;
    if (!userId || dataOwnerRef.current !== userId) return false;
    const now = Date.now();
    if (!force && now - lastSyncedAtRef.current < 5000) return true;
    const mode: "initial" | "refresh" = syncedUserIdRef.current === userId ? "refresh" : "initial";
    return syncAccountData(userId, watchHistoryRef.current, favoritesRef.current, mode);
  }, [syncAccountData]);

  // Automatic cross-device sync (Phone <-> TV):
  // 1) Sync immediately whenever the app returns to foreground (AppState -> "active")
  // 2) Lightweight 30s active poll while logged in so TV & Phone stay in sync without restarting!
  useEffect(() => {
    const userId = currentUser?.id;
    if (!userId || !authReady) return;
    let appState = AppState.currentState;
    const sub = AppState.addEventListener("change", (nextState) => {
      const wasBackground = appState !== "active";
      appState = nextState;
      if (wasBackground && nextState === "active") {
        void syncAccountNow(true);
      }
    });
    const timer = setInterval(() => {
      if (AppState.currentState === "active") {
        void syncAccountNow(false);
      }
    }, 30_000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [authReady, currentUser?.id, syncAccountNow]);

  useEffect(() => {
    if (!authReady || !historyHydrated || !favoritesHydrated) return;

    let cancelled = false;
    const userId = currentUser?.id || null;
    dataOwnerRef.current = "loading";
    if (syncedUserIdRef.current !== userId) {
      syncedUserIdRef.current = null;
      pendingHistoryKeysRef.current.clear();
      pendingFavoriteIdsRef.current.clear();
      pendingDeletedHistoryIdsRef.current.clear();
      deletedHistoryAtRef.current.clear();
    }

    const parseArray = <T,>(raw: string | null): T[] => {
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    };

    if (!userId) {
      // Logout only removes the local identity. Restore the anonymous local
      // collection without touching any account rows on the backend.
      void Promise.all([
        AsyncStorage.getItem(ANONYMOUS_HISTORY_KEY),
        AsyncStorage.getItem(ANONYMOUS_FAVORITES_KEY),
      ]).then(([historyRaw, favoritesRaw]) => {
        if (cancelled || currentUserRef.current) return;
        dataOwnerRef.current = null;
        setWatchHistory(parseArray<WatchProgress>(historyRaw));
        setFavorites(parseArray<FavoriteAnime>(favoritesRaw));
      });
      return () => { cancelled = true; };
    }

    void (async () => {
      const [historyRaw, favoritesRaw, deletedHistoryIds, historyClearPending] = await Promise.all([
        AsyncStorage.getItem(ACCOUNT_HISTORY_KEY(userId)).catch(() => null),
        AsyncStorage.getItem(ACCOUNT_FAVORITES_KEY(userId)).catch(() => null),
        readDeletedIds(HISTORY_DELETED_KEY(userId)),
        AsyncStorage.getItem(HISTORY_CLEAR_PENDING_KEY(userId)).catch(() => null),
      ]);
      if (cancelled || currentUserRef.current?.id !== userId) return;

      deletedHistoryIds.forEach((id) => pendingDeletedHistoryIdsRef.current.add(id));
      const localHistory = filterDeletedHistory(
        parseArray<WatchProgress>(historyRaw),
        pendingDeletedHistoryIdsRef.current,
        historyClearPending === "1",
      );
      const localFavorites = parseArray<FavoriteAnime>(favoritesRaw);
      dataOwnerRef.current = userId;
      watchHistoryRef.current = localHistory;
      setWatchHistory(localHistory);
      setFavorites(localFavorites);

      // Supabase is authoritative for account-owned data. The account-scoped
      // cache is only an offline queue/cache and is never mixed with anonymous
      // data or another user's collection.
      await syncAccountData(userId, localHistory, localFavorites);
      if (!cancelled && currentUserRef.current?.id === userId) {
        dataOwnerRef.current = userId;
      }
    })();

    return () => { cancelled = true; };
  }, [
    authReady,
    currentUser?.id,
    favoritesHydrated,
    historyHydrated,
    readDeletedIds,
    syncAccountData,
  ]);

  /** حذف مفاتيح الكاش القديمة عند الإطلاق — يمنع امتلاء AsyncStorage (6MB Android limit) */
  const cleanOldCacheKeys = async () => {
    try {
      const keys = await AsyncStorage.getAllKeys();
      const toRemove: string[] = [];
      // progress-* keys: keep only last 30 episodes
      const progressKeys = keys.filter(k => k.startsWith("progress-"));
      if (progressKeys.length > 30) toRemove.push(...progressKeys.slice(0, progressKeys.length - 30));
      // anime-srcs-* keys: keep only last 20 episodes
      const srcKeys = keys.filter(k => k.startsWith("anime-srcs-"));
      if (srcKeys.length > 20) toRemove.push(...srcKeys.slice(0, srcKeys.length - 20));
      // anim-srcs-* keys (animation/movies): keep only last 20
      const animSrcKeys = keys.filter(k => k.startsWith("anim-srcs-"));
      if (animSrcKeys.length > 20) toRemove.push(...animSrcKeys.slice(0, animSrcKeys.length - 20));
      // sub-ar-* keys: keep only last 10 episodes
      const subKeys = keys.filter(k => k.startsWith("sub-ar-"));
      if (subKeys.length > 10) toRemove.push(...subKeys.slice(0, subKeys.length - 10));
      // desc-ar-* keys (translated descriptions): keep only last 30
      const descKeys = keys.filter(k => k.startsWith("desc-ar-"));
      if (descKeys.length > 30) toRemove.push(...descKeys.slice(0, descKeys.length - 30));
      // my-rating-* + saved-* + adult-warn-*: keep only last 50
      const ratingKeys = keys.filter(k => k.startsWith("my-rating-") || k.startsWith("saved-") || k.startsWith("adult-warn-"));
      if (ratingKeys.length > 50) toRemove.push(...ratingKeys.slice(0, ratingKeys.length - 50));
      if (toRemove.length > 0) await AsyncStorage.multiRemove(toRemove).catch(() => {});
    } catch {}
  };

  const loadAll = async () => {
    // أجّل تنظيف الكاش القديم (AsyncStorage.getAllKeys) 8 ثوانٍ حتى لا ينافس
    // الإقلاع البارد على قفل SQLite ويساعد في منع ANR على أجهزة Android TV الضعيفة
    setTimeout(() => {
      cleanOldCacheKeys().catch(() => {});
    }, 8_000);

    const storedUserRaw = await AsyncStorage.getItem("nova-mobile-user").catch(() => null);
    let storedUser: MobileUser | null = null;
    try {
      const parsedUser = storedUserRaw ? JSON.parse(storedUserRaw) : null;
      if (parsedUser?.id) storedUser = parsedUser as MobileUser;
    } catch {}
    const [themeVal, historyVal, favVal, posterSizeVal] = await Promise.all([
      AsyncStorage.getItem("nova-theme").catch(() => null),
      AsyncStorage.getItem(storedUser ? ACCOUNT_HISTORY_KEY(String(storedUser.id)) : ANONYMOUS_HISTORY_KEY).catch(() => null),
      AsyncStorage.getItem(storedUser ? ACCOUNT_FAVORITES_KEY(String(storedUser.id)) : ANONYMOUS_FAVORITES_KEY).catch(() => null),
      AsyncStorage.getItem("nova-poster-size").catch(() => null),
    ]);
    if (posterSizeVal === "large" || posterSizeVal === "normal") {
      setPosterSizeState(posterSizeVal);
    }
    if (storedUser) {
      currentUserRef.current = storedUser;
      dataOwnerRef.current = String(storedUser.id);
      setCurrentUser(storedUser);
    }
    if (themeVal) {
      const nextTheme: Theme =
        themeVal === "white" || themeVal === "light"
          ? "white"
          : themeVal === "amoled"
            ? "amoled"
            : themeVal === "vivid"
              ? "vivid"
              : "black";
      setThemeState(nextTheme);
      setActiveThemeIsWhite(nextTheme === "white");
      if (themeVal !== nextTheme) {
        await AsyncStorage.setItem("nova-theme", nextTheme).catch(() => {});
      }
    } else {
      setActiveThemeIsWhite(true);
    }
    setThemeHydrated(true);
    if (historyVal) {
      try {
        const parsed = JSON.parse(historyVal);
        if (Array.isArray(parsed)) {
          watchHistoryRef.current = parsed;
          setWatchHistory(parsed);
        } else if (!storedUser) {
          await AsyncStorage.removeItem("nova-history").catch(() => {});
        }
      } catch {
        if (!storedUser) await AsyncStorage.removeItem("nova-history").catch(() => {});
      }
    }
    if (favVal) {
      try {
        const parsed = JSON.parse(favVal);
        if (Array.isArray(parsed)) {
          favoritesRef.current = parsed;
          setFavorites(parsed);
        } else if (!storedUser) {
          await AsyncStorage.removeItem("nova-favorites").catch(() => {});
        }
      } catch {
        if (!storedUser) await AsyncStorage.removeItem("nova-favorites").catch(() => {});
      }
    }
    // Continue Watching must not wait for custom-list storage either.
    setHistoryHydrated(true);
    setFavoritesHydrated(true);
    const localListsVal = await AsyncStorage.getItem(CUSTOM_LISTS_STORAGE_KEY).catch(() => null);
    if (localListsVal) {
      try {
        const parsedLists = JSON.parse(localListsVal);
        if (Array.isArray(parsedLists)) setCustomLists(parsedLists);
      } catch {}
    }
  };

  const refreshConfig = useCallback(async () => {
    try {
      const cfg = await fetchRemoteConfig();
      if (cfg) setRemoteConfig({ ...DEFAULT_CONFIG, ...cfg });
    } catch (error) {
      if (error instanceof Error && error.message === "OFFICIAL_APP_REQUIRED") {
        setOfficialAppRequired(true);
      }
    }
  }, []);

  const setTheme = useCallback(async (t: Theme) => {
    const nextTheme: Theme =
      (t as string) === "white" || (t as string) === "light"
        ? "white"
        : (t as string) === "amoled"
          ? "amoled"
          : (t as string) === "vivid"
            ? "vivid"
            : "black";
    setThemeState(nextTheme);
    setActiveThemeIsWhite(nextTheme === "white");
    await AsyncStorage.setItem("nova-theme", nextTheme);
  }, []);

  const setPosterSize = useCallback(async (size: PosterSize) => {
    const nextSize: PosterSize = size === "large" ? "large" : "normal";
    setPosterSizeState(nextSize);
    await AsyncStorage.setItem("nova-poster-size", nextSize).catch(() => {});
  }, []);

  /*
   * Keep the state updater pure. React may invoke functional updaters more than
   * once in concurrent mode, so AsyncStorage must never be written from inside
   * this callback.
   */
  const addToHistory = useCallback(async (item: WatchProgress) => {
    const userId = currentUserRef.current?.id ?? currentUser?.id;
    const animeId = Number(item.animeId);
    pendingDeletedHistoryIdsRef.current.delete(animeId);
    deletedHistoryAtRef.current.delete(animeId);
    if (userId) {
      await mutateHistoryDeletedIds(userId, (ids) => ids.filter((id) => id !== animeId));
    }
    const nextHistory = prependHistoryItem(watchHistoryRef.current, item, 100);
    watchHistoryRef.current = nextHistory;
    setWatchHistory(nextHistory);
    // Persist immediately as well as through the state effect. Auto-next and
    // rapid back navigation can unmount before a later render/effect writes.
    persistHistorySnapshot(nextHistory);
    if (userId) {
      const hKey = historyKey(item);
      pendingHistoryKeysRef.current.add(hKey);
      void postHistory(item).then((ok) => {
        if (ok) pendingHistoryKeysRef.current.delete(hKey);
      });
    }
  }, [currentUser?.id, mutateHistoryDeletedIds, persistHistorySnapshot, postHistory]);

  /*
   * Persist after React commits the new state. This keeps storage I/O out of
   * the state updater and prevents render/update loops in React 19.
   */
  useEffect(() => {
    if (!historyHydrated) return;
    const owner = dataOwnerRef.current;
    if (owner === "loading") return;
    const key = owner ? ACCOUNT_HISTORY_KEY(owner) : ANONYMOUS_HISTORY_KEY;
    AsyncStorage.setItem(key, JSON.stringify(watchHistory)).catch(() => {});
  }, [historyHydrated, watchHistory, currentUser?.id]);

  useEffect(() => {
    if (!favoritesHydrated) return;
    const owner = dataOwnerRef.current;
    if (owner === "loading") return;
    const key = owner ? ACCOUNT_FAVORITES_KEY(owner) : ANONYMOUS_FAVORITES_KEY;
    AsyncStorage.setItem(key, JSON.stringify(favorites)).catch(() => {});
  }, [favorites, favoritesHydrated, currentUser?.id]);

  const removeFromHistory = useCallback(async (animeId: number) => {
    const targetId = Number(animeId);
    const prevHistory = watchHistoryRef.current;
    prevHistory.forEach((h) => {
      if (Number(h.animeId) === targetId) {
        pendingHistoryKeysRef.current.delete(historyKey(h));
      }
    });
    const nextHistory = prevHistory.filter((h) => Number(h.animeId) !== targetId);
    watchHistoryRef.current = nextHistory;
    setWatchHistory(nextHistory);
    persistHistorySnapshot(nextHistory);

    const userId = currentUserRef.current?.id ?? currentUser?.id;
    if (!userId) return;

    const deleteStamp = Date.now();
    deletedHistoryAtRef.current.set(targetId, deleteStamp);
    pendingDeletedHistoryIdsRef.current.add(targetId);
    await mutateHistoryDeletedIds(userId, (ids) => [...ids, targetId]);
    try {
      const response = await secureFetch(accountUrl(`/user/history/anime/${targetId}`), { method: "DELETE" });
      if (response.ok && deletedHistoryAtRef.current.get(targetId) === deleteStamp) {
        pendingDeletedHistoryIdsRef.current.delete(targetId);
        await mutateHistoryDeletedIds(userId, (ids) => ids.filter((id) => id !== targetId));
      }
    } catch {}
  }, [accountUrl, currentUser?.id, mutateHistoryDeletedIds, persistHistorySnapshot]);

  const clearHistory = useCallback(async () => {
    historyClearStampRef.current += 1;
    const clearStamp = historyClearStampRef.current;
    pendingHistoryKeysRef.current.clear();
    watchHistoryRef.current = [];
    setWatchHistory([]);
    persistHistorySnapshot([]);

    const userId = currentUserRef.current?.id ?? currentUser?.id;
    if (!userId) return;
    const pendingKey = HISTORY_CLEAR_PENDING_KEY(userId);
    await AsyncStorage.setItem(pendingKey, "1");
    try {
      const response = await secureFetch(accountUrl("/user/history"), { method: "DELETE" });
      if (response.ok && historyClearStampRef.current === clearStamp) {
        await AsyncStorage.removeItem(pendingKey);
      }
    } catch {}
  }, [accountUrl, currentUser?.id, persistHistorySnapshot]);

  const toggleFavorite = useCallback(async (anime: FavoriteAnime) => {
    const exists = favorites.some((f) => f.id === anime.id);
    setFavorites((prev) => {
      return exists ? prev.filter((f) => f.id !== anime.id) : [anime, ...prev].slice(0, MAX_FAVORITES);
    });
    const userId = currentUser?.id;
    if (!userId) return;

    const key = FAVORITES_DELETED_KEY(userId);
    const deleted = await readDeletedIds(key);
    if (exists) {
      await writeDeletedIds(key, [...deleted, anime.id]);
      try {
        const response = await secureFetch(accountUrl(`/user/favorites/${anime.id}`), { method: "DELETE" });
        if (response.ok) {
          await writeDeletedIds(key, deleted.filter(id => id !== anime.id));
        }
      } catch {}
    } else {
      if (deleted.includes(anime.id)) {
        await writeDeletedIds(key, deleted.filter(id => id !== anime.id));
      }
      pendingFavoriteIdsRef.current.add(anime.id);
      void postFavorite(anime).then((ok) => {
        if (ok) pendingFavoriteIdsRef.current.delete(anime.id);
      });
    }
  }, [accountUrl, currentUser?.id, favorites, postFavorite, readDeletedIds, writeDeletedIds]);

  const updateFavorite = useCallback(async (anime: FavoriteAnime) => {
    setFavorites((prev) => {
      const idx = prev.findIndex((f) => f.id === anime.id);
      if (idx < 0) return prev;
      const next = [...prev];
      next[idx] = { ...prev[idx], ...anime };
      return next;
    });
    const userId = currentUser?.id;
    if (userId) {
      pendingFavoriteIdsRef.current.add(anime.id);
      void postFavorite(anime).then((ok) => {
        if (ok) pendingFavoriteIdsRef.current.delete(anime.id);
      });
    }
  }, [currentUser?.id, postFavorite]);

  const clearFavorites = useCallback(async () => {
    setFavorites([]);
    const userId = currentUser?.id;
    if (!userId) return;
    const pendingKey = FAVORITES_CLEAR_PENDING_KEY(userId);
    await AsyncStorage.setItem(pendingKey, "1");
    try {
      const response = await secureFetch(accountUrl("/user/favorites"), { method: "DELETE" });
      if (response.ok) await AsyncStorage.removeItem(pendingKey);
    } catch {}
  }, [accountUrl, currentUser?.id]);

  const setFavoriteStatus = useCallback(async (anime: FavoriteAnime, status: WatchlistStatus) => {
    const now = Date.now();
    const existing = favoritesRef.current.find((f) => f.id === anime.id);
    const merged: FavoriteAnime = {
      ...(existing || {}),
      ...anime,
      watchStatus: status,
      addedAt: now,
    };
    setFavorites((prev) => {
      const rest = prev.filter((f) => f.id !== anime.id);
      return [merged, ...rest].slice(0, MAX_FAVORITES);
    });
    const userId = currentUser?.id;
    if (!userId) return;

    const key = FAVORITES_DELETED_KEY(userId);
    const deleted = await readDeletedIds(key);
    if (deleted.includes(anime.id)) {
      await writeDeletedIds(key, deleted.filter((id) => id !== anime.id));
    }
    pendingFavoriteIdsRef.current.add(anime.id);
    void postFavorite(merged).then((ok) => {
      if (ok) pendingFavoriteIdsRef.current.delete(anime.id);
    });
  }, [currentUser?.id, postFavorite, readDeletedIds, writeDeletedIds]);

  const removeFavorite = useCallback(async (id: number) => {
    setFavorites((prev) => prev.filter((f) => f.id !== id));
    const userId = currentUser?.id;
    if (!userId) return;

    const key = FAVORITES_DELETED_KEY(userId);
    const deleted = await readDeletedIds(key);
    await writeDeletedIds(key, [...deleted, id]);
    try {
      const response = await secureFetch(accountUrl(`/user/favorites/${id}`), { method: "DELETE" });
      if (response.ok) {
        await writeDeletedIds(key, deleted.filter((itemId) => itemId !== id));
      }
    } catch {}
  }, [accountUrl, currentUser?.id, readDeletedIds, writeDeletedIds]);

  const isFavorite = useCallback((id: number) => favorites.some((f) => f.id === id), [favorites]);

  const getFavoriteStatus = useCallback((id: number): WatchlistStatus | undefined => {
    const found = favorites.find((f) => f.id === id);
    if (!found) return undefined;
    return resolveWatchlistStatus(found.watchStatus);
  }, [favorites]);


  const persistCustomListsLocal = useCallback((next: CustomList[]) => {
    setCustomLists(next);
    AsyncStorage.setItem(CUSTOM_LISTS_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!authReady || !currentUser) return;
    let cancelled = false;
    (async () => {
      try {
        const base = getBaseUrl();
        const localRaw = await AsyncStorage.getItem(CUSTOM_LISTS_STORAGE_KEY).catch(() => null);
        const localParsed = localRaw ? JSON.parse(localRaw) : [];
        const hasLocal = Array.isArray(localParsed) && localParsed.length > 0;
        const resp = hasLocal
          ? await secureFetch(`${base}/api/user/lists/sync`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ lists: localParsed }),
            })
          : await secureFetch(`${base}/api/user/lists`);
        if (!cancelled && resp.ok) {
          const data = await resp.json();
          if (Array.isArray(data?.lists)) {
            persistCustomListsLocal(data.lists);
          }
        }
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [authReady, currentUser?.id, persistCustomListsLocal]);

  const createCustomList = useCallback(async (name: string, icon = "folder-outline", color = "#8B5CF6"): Promise<CustomList | null> => {
    const cleanName = name.trim().slice(0, 40);
    if (!cleanName) return null;
    const now = Date.now();
    const localNew: CustomList = {
      id: `lst_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      icon,
      color,
      createdAt: now,
      updatedAt: now,
      items: [],
    };
    if (currentUserRef.current) {
      try {
        const resp = await secureFetch(`${getBaseUrl()}/api/user/lists`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: cleanName, icon, color }),
        });
        if (resp.ok) {
          const data = await resp.json();
          if (Array.isArray(data?.lists)) {
            persistCustomListsLocal(data.lists);
            return data.list || data.lists[0] || localNew;
          }
        }
      } catch {}
    }
    setCustomLists((prev) => {
      const next = [localNew, ...prev].slice(0, 30);
      AsyncStorage.setItem(CUSTOM_LISTS_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
    return localNew;
  }, [persistCustomListsLocal]);

  const updateCustomList = useCallback(async (listId: string, patch: { name?: string; icon?: string; color?: string }) => {
    setCustomLists((prev) => {
      const next = prev.map((l) =>
        l.id === listId
          ? {
              ...l,
              name: patch.name !== undefined ? patch.name.trim().slice(0, 40) || l.name : l.name,
              icon: patch.icon ?? l.icon,
              color: patch.color ?? l.color,
              updatedAt: Date.now(),
            }
          : l,
      );
      AsyncStorage.setItem(CUSTOM_LISTS_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
    if (currentUserRef.current) {
      try {
        const resp = await secureFetch(`${getBaseUrl()}/api/user/lists/${encodeURIComponent(listId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (resp.ok) {
          const data = await resp.json();
          if (Array.isArray(data?.lists)) persistCustomListsLocal(data.lists);
        }
      } catch {}
    }
  }, [persistCustomListsLocal]);

  const deleteCustomList = useCallback(async (listId: string) => {
    setCustomLists((prev) => {
      const next = prev.filter((l) => l.id !== listId);
      AsyncStorage.setItem(CUSTOM_LISTS_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
    if (currentUserRef.current) {
      try {
        await secureFetch(`${getBaseUrl()}/api/user/lists/${encodeURIComponent(listId)}`, {
          method: "DELETE",
        });
      } catch {}
    }
  }, []);

  const toggleItemInCustomList = useCallback(async (listId: string, item: Omit<CustomListItem, "addedAt">): Promise<boolean> => {
    let added = false;
    setCustomLists((prev) => {
      const next = prev.map((l) => {
        if (l.id !== listId) return l;
        const exists = l.items.some((it) => it.itemId === item.itemId && it.mediaType === item.mediaType);
        if (exists) {
          added = false;
          return {
            ...l,
            updatedAt: Date.now(),
            items: l.items.filter((it) => !(it.itemId === item.itemId && it.mediaType === item.mediaType)),
          };
        }
        added = true;
        return {
          ...l,
          updatedAt: Date.now(),
          items: [{ ...item, addedAt: Date.now() }, ...l.items].slice(0, 250),
        };
      });
      AsyncStorage.setItem(CUSTOM_LISTS_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
    if (currentUserRef.current) {
      try {
        if (added) {
          await secureFetch(`${getBaseUrl()}/api/user/lists/${encodeURIComponent(listId)}/items`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(item),
          });
        } else {
          await secureFetch(
            `${getBaseUrl()}/api/user/lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(item.itemId)}?mediaType=${encodeURIComponent(item.mediaType)}`,
            { method: "DELETE" },
          );
        }
      } catch {}
    }
    return added;
  }, []);

  const removeItemFromCustomList = useCallback(async (listId: string, itemId: string, mediaType?: string) => {
    setCustomLists((prev) => {
      const next = prev.map((l) =>
        l.id === listId
          ? {
              ...l,
              updatedAt: Date.now(),
              items: l.items.filter((it) => !(it.itemId === itemId && (!mediaType || it.mediaType === mediaType))),
            }
          : l,
      );
      AsyncStorage.setItem(CUSTOM_LISTS_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
    if (currentUserRef.current) {
      try {
        const qs = mediaType ? `?mediaType=${encodeURIComponent(mediaType)}` : "";
        await secureFetch(
          `${getBaseUrl()}/api/user/lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}${qs}`,
          { method: "DELETE" },
        );
      } catch {}
    }
  }, []);

  const getItemCustomListIds = useCallback((itemId: string, mediaType?: string): string[] => {
    const strId = String(itemId);
    return customLists
      .filter((l) => l.items.some((it) => it.itemId === strId && (!mediaType || it.mediaType === mediaType)))
      .map((l) => l.id);
  }, [customLists]);

  const contextValue = useMemo<AppContextType>(() => ({
    theme,
    themeHydrated,
    setTheme,
    remoteConfig,
    refreshConfig,
    watchHistory,
    addToHistory,
    removeFromHistory,
    clearHistory,
    favorites,
    toggleFavorite,
    setFavoriteStatus,
    removeFavorite,
    updateFavorite,
    clearFavorites,
    isFavorite,
    getFavoriteStatus,
    customLists,
    createCustomList,
    updateCustomList,
    deleteCustomList,
    toggleItemInCustomList,
    removeItemFromCustomList,
    getItemCustomListIds,
    currentUser,
    posterSize,
    setPosterSize,
    authReady,
    setCurrentUser,
    restoreAuth,
    syncAccountNow,
  }), [
    addToHistory,
    authReady,
    clearFavorites,
    clearHistory,
    currentUser,
    favorites,
    customLists,
    createCustomList,
    updateCustomList,
    deleteCustomList,
    toggleItemInCustomList,
    removeItemFromCustomList,
    getItemCustomListIds,
    getFavoriteStatus,
    isFavorite,
    refreshConfig,
    removeFavorite,
    setFavoriteStatus,
    remoteConfig,
    removeFromHistory,
    restoreAuth,
    syncAccountNow,
    posterSize,
    setPosterSize,
    setTheme,
    theme,
    toggleFavorite,
    updateFavorite,
    themeHydrated,
    watchHistory,
  ]);

  const installedVer = String(Constants.expoConfig?.version || "1.0.10").trim();
  const remoteLatestVer = String(remoteConfig.latestVersion || remoteConfig.version || installedVer).trim();
  const isHardVersionOutdated = (() => {
    const a = installedVer.replace(/[^0-9.]/g, "").split(".").map((n) => parseInt(n, 10) || 0);
    const b = remoteLatestVer.replace(/[^0-9.]/g, "").split(".").map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(a.length, b.length, 3); i++) {
      const av = a[i] || 0;
      const bv = b[i] || 0;
      if (av !== bv) return av < bv;
    }
    return false;
  })();
  const isHardMandatoryUpdate = Boolean(isHardVersionOutdated && remoteConfig.forceUpdate === true);
  const isAppLocked = officialAppRequired || isHardMandatoryUpdate || Boolean(remoteConfig.maintenanceMode);

  useEffect(() => {
    if (!isAppLocked) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => sub.remove();
  }, [isAppLocked]);

  const officialApkDownloadUrl =
    remoteConfig.apkUrl || "https://anime-nova.top/nova.apk?v=1.0.10";

  return (
    <ThemeContext.Provider value={theme}>
    <AppContext.Provider value={contextValue}>
      {officialAppRequired || isHardMandatoryUpdate ? (
        <View style={blockedStyles.container}>
          <Text style={blockedStyles.badge}>ANIME NOVA OFFICIAL</Text>
          <Text style={blockedStyles.title}>
            {officialLockCode === "APK_TAMPERED"
              ? "تم إيقاف النسخة المعدّلة"
              : "تحديث إجباري — تم إيقاف هذه النسخة"}
          </Text>
          <Text style={blockedStyles.message}>
            {officialLockCode === "APK_TAMPERED"
              ? "هذه النسخة غير رسمية أو تم التعديل عليها خارج المصدر الرسمي. لحماية جهازك، احذفها وحمّل النسخة الرسمية الآمنة والمجانية بدون إعلانات من موقعنا الرسمي."
              : `هذه النسخة قديمة أو غير رسمية وتم إيقافها نهائياً. حمّل أحدث إصدار رسمي (v${remoteLatestVer}) من موقع انمي نوفا الرسمي للمتابعة.`}
          </Text>
          <View style={blockedStyles.tvGuideBox}>
            <Text style={blockedStyles.tvGuideTitle}>
              تنبيه هام لمستخدمي التلفاز (Android TV):
            </Text>
            <Text style={blockedStyles.tvGuideText}>
              إذا حدّثت التطبيق واستمرت هذه الرسالة، فغالباً بقيت نسخة قديمة مخزنة على التلفاز بسبب تعارض التثبيت. احذف التطبيق من إعدادات التلفاز أولاً، ثم حمّل النسخة الرسمية عبر Downloader بالكود {remoteConfig.tvDownloaderCode || "2576388"}.
            </Text>
          </View>
          <Pressable
            hasTVPreferredFocus
            onFocus={() => setFocusedLockBtn("app")}
            onBlur={() => setFocusedLockBtn((prev) => (prev === "app" ? null : prev))}
            onPress={() => Linking.openURL("https://anime-nova.top/app").catch(() => {})}
            style={[blockedStyles.primaryBtn, focusedLockBtn === "app" && blockedStyles.focusedBtn]}
          >
            <Text style={blockedStyles.primaryBtnText}>فتح صفحة التحميل الرسمية</Text>
          </Pressable>
          <Pressable
            onFocus={() => setFocusedLockBtn("apk")}
            onBlur={() => setFocusedLockBtn((prev) => (prev === "apk" ? null : prev))}
            onPress={() => Linking.openURL(officialApkDownloadUrl).catch(() => {})}
            style={[blockedStyles.secondaryBtn, focusedLockBtn === "apk" && blockedStyles.focusedBtn]}
          >
            <Text style={blockedStyles.secondaryBtnText}>تحميل التحديث مباشرة (APK)</Text>
          </Pressable>
          <Pressable
            onFocus={() => setFocusedLockBtn("tg")}
            onBlur={() => setFocusedLockBtn((prev) => (prev === "tg" ? null : prev))}
            onPress={() => Linking.openURL("https://t.me/Anime_NOVA_0").catch(() => {})}
            style={[blockedStyles.telegramBtn, focusedLockBtn === "tg" && blockedStyles.focusedBtn]}
          >
            <Text style={blockedStyles.telegramBtnText}>قناة تيليجرام الرسمية (@Anime_NOVA_0)</Text>
          </Pressable>
          <Text style={blockedStyles.tvNote}>
            لشاشات التلفاز Android TV — كود Downloader: {remoteConfig.tvDownloaderCode || "2576388"}
          </Text>
          <Text style={blockedStyles.diagNote}>
            الإصدار المثبت: v{installedVer} · رمز التحقق: {officialLockCode || (isHardMandatoryUpdate ? "OUTDATED" : "CONFIG")}
          </Text>
        </View>
      ) : remoteConfig.maintenanceMode ? (
        <View style={blockedStyles.container}>
          <Text style={blockedStyles.title}>التطبيق تحت الصيانة</Text>
          <Text style={blockedStyles.message}>
            {remoteConfig.maintenanceMessage || "سنعود قريبًا. يرجى المحاولة لاحقًا."}
          </Text>
          <Pressable
            onPress={() => Linking.openURL("https://anime-nova.top/app").catch(() => {})}
            style={blockedStyles.primaryBtn}
          >
            <Text style={blockedStyles.primaryBtnText}>الموقع الرسمي (anime-nova.top/app)</Text>
          </Pressable>
        </View>
      ) : children}
    </AppContext.Provider>
    </ThemeContext.Provider>
  );
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be inside AppProvider");
  return ctx;
}

const blockedStyles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#09090B",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
  },
  badge: {
    color: "#22D3EE",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 1.4,
    marginBottom: 10,
  },
  title: {
    color: "#F4F4F5",
    fontSize: 22,
    fontWeight: "800",
    marginBottom: 12,
    textAlign: "center",
  },
  message: {
    color: "#A1A1AA",
    fontSize: 15,
    lineHeight: 24,
    textAlign: "center",
    marginBottom: 24,
  },
  primaryBtn: {
    width: "100%",
    maxWidth: 340,
    backgroundColor: "#06B6D4",
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderRadius: 14,
    alignItems: "center",
    marginBottom: 10,
  },
  primaryBtnText: {
    color: "#09090B",
    fontSize: 15,
    fontWeight: "800",
  },
  secondaryBtn: {
    width: "100%",
    maxWidth: 340,
    backgroundColor: "#18181B",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
    paddingVertical: 13,
    paddingHorizontal: 20,
    borderRadius: 14,
    alignItems: "center",
    marginBottom: 10,
  },
  secondaryBtnText: {
    color: "#F4F4F5",
    fontSize: 14,
    fontWeight: "700",
  },
  telegramBtn: {
    width: "100%",
    maxWidth: 340,
    paddingVertical: 11,
    paddingHorizontal: 18,
    borderRadius: 12,
    alignItems: "center",
    marginBottom: 14,
  },
  telegramBtnText: {
    color: "#38BDF8",
    fontSize: 13,
    fontWeight: "700",
  },
  tvGuideBox: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: "rgba(34,211,238,0.08)",
    borderWidth: 1,
    borderColor: "rgba(34,211,238,0.28)",
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginBottom: 18,
  },
  tvGuideTitle: {
    color: "#22D3EE",
    fontSize: 13,
    fontWeight: "800",
    textAlign: "center",
    marginBottom: 4,
  },
  tvGuideText: {
    color: "#E4E4E7",
    fontSize: 12,
    lineHeight: 19,
    textAlign: "center",
  },
  focusedBtn: {
    borderWidth: 2,
    borderColor: "#FFFFFF",
    transform: [{ scale: 1.03 }],
  },
  tvNote: {
    color: "#A1A1AA",
    fontSize: 12,
    textAlign: "center",
  },
  diagNote: {
    color: "#71717A",
    fontSize: 11,
    textAlign: "center",
    marginTop: 6,
  },
});
