import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  I18nManager,
  Platform,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SafePosterImage } from "@/components/SafePosterImage";
import type { ThemePalette } from "@/constants/colors";
import { useColors } from "@/hooks/useColors";
import { getBaseUrl } from "@/utils/api";
import {
  fetchFilmBrowse,
  getHomeSeedAnimItems,
  getMemoryAnimPage,
  loadDiskAnimPage,
  normalizeAnimGridSummary,
  prefetchAnimPosterBatch,
  prefetchAnimTabPage,
  resolveFilmImageUrl,
  setMemoryAnimPage,
  toFastGridPosterUrl,
  type AnimTabKey,
} from "@/utils/filmApi";
import { type FilmSummary } from "@/utils/filmCatalog";
import { secureFetch } from "@/utils/secureApi";
import { isTvDevice, TvPressable as Pressable, usePhoneScale } from "@/utils/tv";
import { tvFocusStyle } from "@/utils/tvFocus";

const ROW_RTL = I18nManager.isRTL ? ("row" as const) : ("row-reverse" as const);

type AnimSectionTab = AnimTabKey | "cartoon_dubbed";

type DubbedCardMeta = {
  isCarateen: boolean;
  provider?: string;
  showId?: number;
  isMovie?: boolean;
  dubbedKey?: string;
  seasons?: { label: string; arabicToonsId: string }[];
  badgeLabel?: string;
  yearLabel?: string;
};

type UnifiedAnimItem = {
  uid: string;
  title: string;
  posterUrl?: string;
  fallbackUris: string[];
  rating?: number;
  year?: string | number;
  film?: FilmSummary;
  dubbed?: DubbedCardMeta;
};

const TAB_ORDER: AnimSectionTab[] = [
  "animation_movies",
  "animation_series",
  "cartoon_dubbed",
];

const TAB_CONFIG: Record<
  AnimSectionTab,
  { label: string; subtitle: string; placeholder: string }
> = {
  animation_movies: {
    label: "أفلام أنميشن",
    subtitle: "أفلام الرسوم المتحركة العالمية",
    placeholder: "ابحث في أفلام الأنميشن...",
  },
  animation_series: {
    label: "مسلسلات أنميشن",
    subtitle: "مسلسلات الكرتون والأنميشن العالمية",
    placeholder: "ابحث في مسلسلات الأنميشن...",
  },
  cartoon_dubbed: {
    label: "كرتون وسبيستون",
    subtitle: "أعمال سبيستون والكرتون المدبلج للعربية",
    placeholder: "ابحث في الكرتون وسبيستون...",
  },
};

const CARTOON_DISK_KEY = "nova_film_anim_cartoon_p1_v1";
let _cartoonMemPage1: { items: UnifiedAnimItem[]; totalPages: number; ts: number } | null = null;
const CARTOON_MEM_TTL_MS = 15 * 60_000;

function resolveCartoonPosterUrl(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const resolved = resolveFilmImageUrl(raw);
  if (resolved) {
    try {
      const u = new URL(resolved);
      const host = u.hostname.toLowerCase();
      if (
        (host === "arabic-toons.com" || host === "www.arabic-toons.com") &&
        u.pathname.startsWith("/images/anime/")
      ) {
        const fn = u.pathname.split("/").pop();
        if (fn) {
          return `${getBaseUrl().replace(/\/$/, "")}/api/dubbed/img?f=${encodeURIComponent(fn)}`;
        }
      }
    } catch {}
    return resolved;
  }
  const fn = raw.split("?f=")[1] || raw.split(/[?#]/)[0].split("/").pop();
  return fn ? `${getBaseUrl().replace(/\/$/, "")}/api/dubbed/img?f=${encodeURIComponent(fn)}` : undefined;
}

function filmToUnified(it: FilmSummary): UnifiedAnimItem {
  const fastPoster = toFastGridPosterUrl(it.posterUrl) || it.posterUrl || it.backdropUrl || undefined;
  return {
    uid: `film-${it.tmdbType}-${it.id}`,
    title: it.titleAr || it.titleEn || "",
    posterUrl: fastPoster,
    fallbackUris: [it.posterUrl, it.backdropUrl].filter(Boolean) as string[],
    rating: it.imdbRating ? Number(it.imdbRating) : undefined,
    year: it.year ?? undefined,
    film: it,
  };
}

function normalizeArabicKey(s: string): string {
  return String(s || "")
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ")
    .trim();
}

function isLegacyCartoonEntry(raw: any): boolean {
  const hay = `${raw?.title || ""} ${raw?.key || ""} ${raw?.slug || ""}`.trim();
  const isLegacyAnimeTimeTag = /انمي/i.test(hay) && !/كرتون|ديزني|بيكسار|توم|سبونج|بن 10/i.test(hay);
  return !isLegacyAnimeTimeTag;
}

async function fetchCartoonDubbedPage(
  page: number,
  q?: string,
): Promise<{ items: UnifiedAnimItem[]; totalPages: number }> {
  const base = getBaseUrl().replace(/\/$/, "");
  const cleanQ = (q || "").trim();

  if (cleanQ) {
    const [carRes, dubRes] = await Promise.allSettled([
      secureFetch(`${base}/api/dubbed/carateen/catalog?q=${encodeURIComponent(cleanQ)}`, {
        headers: { Accept: "application/json" },
      }).then((r) => (r.ok ? r.json() : { results: [] })),
      secureFetch(`${base}/api/dubbed/search?q=${encodeURIComponent(cleanQ)}`, {
        headers: { Accept: "application/json" },
      }).then((r) => (r.ok ? r.json() : { results: [] })),
    ]);

    const out: UnifiedAnimItem[] = [];
    const seen = new Set<string>();

    const carList =
      carRes.status === "fulfilled" && Array.isArray((carRes.value as any)?.results)
        ? (carRes.value as any).results
        : [];
    for (const c of carList) {
      const title = String(c.title || "").trim();
      if (!title) continue;
      const key = `${c.provider || "sp"}:${c.id}`;
      const nKey = normalizeArabicKey(title);
      if (seen.has(key) || seen.has(nKey)) continue;
      seen.add(key);
      seen.add(nKey);
      const poster = resolveCartoonPosterUrl(c.image);
      out.push({
        uid: `car-${key}`,
        title,
        posterUrl: poster,
        fallbackUris: c.image ? [String(c.image)] : [],
        year: c.providerLabel || "سبيستون",
        dubbed: {
          isCarateen: true,
          provider: String(c.provider || "sp"),
          showId: Number(c.id),
          isMovie: Boolean(c.isMovie),
          badgeLabel: String(c.providerLabel || "سبيستون"),
          yearLabel: c.episodeCount ? `${c.episodeCount} حلقة` : c.year ? String(c.year) : undefined,
        },
      });
    }

    const dubList =
      dubRes.status === "fulfilled" && Array.isArray((dubRes.value as any)?.results)
        ? (dubRes.value as any).results
        : [];
    for (const d of dubList) {
      if (!isLegacyCartoonEntry(d)) continue;
      const title = String(d.title || "").trim();
      if (!title) continue;
      const nKey = normalizeArabicKey(title);
      if (seen.has(nKey)) continue;
      seen.add(nKey);
      const poster = resolveCartoonPosterUrl(d.poster || d.image);
      out.push({
        uid: `dub-${d.key || title}`,
        title,
        posterUrl: poster,
        fallbackUris: [d.poster, d.image].filter(Boolean) as string[],
        dubbed: {
          isCarateen: false,
          dubbedKey: String(d.key || title),
          seasons: Array.isArray(d.seasons) ? d.seasons : [],
          badgeLabel: "مدبلج",
        },
      });
    }

    return { items: out, totalPages: 1 };
  }

  // Non-search browse
  const tasks: Promise<any>[] = [
    secureFetch(`${base}/api/dubbed/catalog?page=${page}`, {
      headers: { Accept: "application/json" },
    }).then((r) => (r.ok ? r.json() : { results: [], totalPages: 1 })),
  ];
  if (page === 1) {
    tasks.unshift(
      secureFetch(`${base}/api/dubbed/carateen/catalog`, {
        headers: { Accept: "application/json" },
      }).then((r) => (r.ok ? r.json() : { results: [] })),
    );
  }

  const settled = await Promise.allSettled(tasks);
  const out: UnifiedAnimItem[] = [];
  const seen = new Set<string>();

  if (page === 1) {
    const carData = settled[0]?.status === "fulfilled" ? (settled[0].value as any) : null;
    const carList = Array.isArray(carData?.results) ? carData.results : [];
    for (const c of carList) {
      const title = String(c.title || "").trim();
      if (!title) continue;
      const key = `${c.provider || "sp"}:${c.id}`;
      const nKey = normalizeArabicKey(title);
      if (seen.has(key) || seen.has(nKey)) continue;
      seen.add(key);
      seen.add(nKey);
      const poster = resolveCartoonPosterUrl(c.image);
      out.push({
        uid: `car-${key}`,
        title,
        posterUrl: poster,
        fallbackUris: c.image ? [String(c.image)] : [],
        dubbed: {
          isCarateen: true,
          provider: String(c.provider || "sp"),
          showId: Number(c.id),
          isMovie: Boolean(c.isMovie),
          badgeLabel: String(c.providerLabel || "سبيستون"),
          yearLabel: c.episodeCount ? `${c.episodeCount} حلقة` : c.year ? String(c.year) : undefined,
        },
      });
    }
  }

  const dubRes = settled[page === 1 ? 1 : 0];
  const dubData = dubRes?.status === "fulfilled" ? (dubRes.value as any) : null;
  const dubList = Array.isArray(dubData?.results) ? dubData.results : [];
  const nextTotalPages = Math.max(1, Number(dubData?.totalPages || 1));

  for (const d of dubList) {
    if (!isLegacyCartoonEntry(d)) continue;
    const title = String(d.title || "").trim();
    if (!title) continue;
    const nKey = normalizeArabicKey(title);
    if (seen.has(nKey)) continue;
    seen.add(nKey);
    const poster = resolveCartoonPosterUrl(d.poster || d.image);
    out.push({
      uid: `dub-${d.key || title}`,
      title,
      posterUrl: poster,
      fallbackUris: [d.poster, d.image].filter(Boolean) as string[],
      dubbed: {
        isCarateen: false,
        dubbedKey: String(d.key || title),
        seasons: Array.isArray(d.seasons) ? d.seasons : [],
        badgeLabel: "مدبلج",
      },
    });
  }

  return { items: out, totalPages: nextTotalPages };
}

function getInitialSeed(
  tab: AnimSectionTab,
): { items: UnifiedAnimItem[]; totalPages: number } | null {
  if (tab === "cartoon_dubbed") {
    if (_cartoonMemPage1 && Date.now() - _cartoonMemPage1.ts <= CARTOON_MEM_TTL_MS) {
      return { items: _cartoonMemPage1.items, totalPages: _cartoonMemPage1.totalPages };
    }
    return null;
  }
  const mem = getMemoryAnimPage(tab, 1, "");
  if (mem && mem.items.length > 0) {
    return { items: mem.items.map(filmToUnified), totalPages: mem.totalPages };
  }
  const homeSeed = getHomeSeedAnimItems(tab);
  if (homeSeed.length > 0) {
    return { items: homeSeed.map(filmToUnified), totalPages: 25 };
  }
  return null;
}

function normalizeAnimTabParam(raw?: string): AnimSectionTab {
  if (raw === "series" || raw === "animation_series") return "animation_series";
  if (raw === "cartoon" || raw === "cartoon_dubbed" || raw === "dubbed" || raw === "spacetoon") {
    return "cartoon_dubbed";
  }
  return "animation_movies";
}

const AnimCard = React.memo(function AnimCard({
  item,
  cardW,
  posterH,
  colors,
  tvMode,
}: {
  item: UnifiedAnimItem;
  cardW: number;
  posterH: number;
  colors: ThemePalette;
  tvMode: boolean;
}) {
  const router = useRouter();

  const handlePress = useCallback(() => {
    if (item.dubbed) {
      if (item.dubbed.isCarateen && item.dubbed.provider && item.dubbed.showId) {
        router.push({
          pathname: "/dubbed/[id]" as any,
          params: {
            id: String(item.dubbed.showId),
            title: item.title,
            img: item.posterUrl || "",
            provider: item.dubbed.provider,
            showId: String(item.dubbed.showId),
            isMovie: item.dubbed.isMovie ? "1" : "0",
          },
        });
      } else {
        router.push({
          pathname: "/dubbed/[id]" as any,
          params: {
            id: encodeURIComponent(item.dubbed.dubbedKey || item.title),
            title: item.title,
            seasons: JSON.stringify(item.dubbed.seasons || []),
            img: item.posterUrl || "",
          },
        });
      }
      return;
    }

    if (item.film) {
      router.push({
        pathname: "/film/[id]" as any,
        params: { id: String(item.film.id), type: item.film.tmdbType },
      });
    }
  }, [item, router]);

  return (
    <Pressable
      onPress={handlePress}
      focusable={tvMode}
      style={({ pressed, focused }) => [
        {
          width: cardW,
          opacity: pressed ? 0.82 : 1,
        },
        tvMode && tvFocusStyle(focused),
      ]}
    >
      <View
        style={{
          width: cardW,
          height: posterH,
          borderRadius: 12,
          overflow: "hidden",
          backgroundColor: colors.surfaceElevated,
          borderWidth: 1,
          borderColor: colors.border,
        }}
      >
        <SafePosterImage
          uri={item.posterUrl}
          fallbackUris={item.fallbackUris}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
        />
        {item.rating ? (
          <View
            style={{
              position: "absolute",
              top: 6,
              left: 6,
              flexDirection: "row",
              alignItems: "center",
              gap: 3,
              paddingHorizontal: 6,
              paddingVertical: 2.5,
              borderRadius: 7,
              backgroundColor: "rgba(0, 0, 0, 0.74)",
            }}
            pointerEvents="none"
          >
            <Ionicons name="star" size={9.5} color="#FBBF24" />
            <Text
              style={{
                color: "#FFFFFF",
                fontSize: 10,
                fontFamily: "Cairo_700Bold",
                includeFontPadding: false,
              }}
            >
              {item.rating.toFixed(1)}
            </Text>
          </View>
        ) : item.dubbed?.badgeLabel ? (
          <View
            style={{
              position: "absolute",
              top: 6,
              right: 6,
              paddingHorizontal: 6,
              paddingVertical: 2.5,
              borderRadius: 7,
              backgroundColor: item.dubbed.isCarateen ? "#E11D48" : "#16A34A",
            }}
            pointerEvents="none"
          >
            <Text
              style={{
                color: "#FFFFFF",
                fontSize: 9,
                fontFamily: "Cairo_700Bold",
                includeFontPadding: false,
              }}
            >
              {item.dubbed.badgeLabel}
            </Text>
          </View>
        ) : null}
      </View>

      <Text
        numberOfLines={2}
        style={{
          marginTop: 5,
          color: colors.textPrimary,
          fontSize: 11.5,
          lineHeight: 16,
          fontFamily: "Cairo_700Bold",
          textAlign: "right",
          includeFontPadding: false,
        }}
      >
        {item.title}
      </Text>
      {item.year || item.dubbed?.yearLabel ? (
        <Text
          numberOfLines={1}
          style={{
            marginTop: 1,
            color: colors.textMuted,
            fontSize: 10,
            fontFamily: "Cairo_600SemiBold",
            textAlign: "right",
            includeFontPadding: false,
          }}
        >
          {item.dubbed?.yearLabel || item.year}
        </Text>
      ) : null}
    </Pressable>
  );
});

export default function AnimationsTabScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const phoneScale = usePhoneScale();
  const { width, height } = useWindowDimensions();
  const tvMode = isTvDevice(width, height);

  const initialTab = useMemo(() => normalizeAnimTabParam(params.tab), [params.tab]);
  const initialSeed = useMemo(() => getInitialSeed(initialTab), [initialTab]);

  const [activeTab, setActiveTab] = useState<AnimSectionTab>(initialTab);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [queries, setQueries] = useState<Record<AnimSectionTab, string>>({
    animation_movies: "",
    animation_series: "",
    cartoon_dubbed: "",
  });
  const [debouncedQ, setDebouncedQ] = useState<string>("");

  const [items, setItems] = useState<UnifiedAnimItem[]>(() => initialSeed?.items || []);
  const [page, setPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(() => initialSeed?.totalPages || 25);
  const [loading, setLoading] = useState<boolean>(() => !initialSeed);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);

  const listRef = useRef<FlatList<UnifiedAnimItem>>(null);
  const inputRef = useRef<TextInput>(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    if (params.tab) {
      setActiveTab(normalizeAnimTabParam(params.tab));
    }
  }, [params.tab]);

  const currentQuery = queries[activeTab] || "";
  const setCurrentQuery = useCallback(
    (val: string) => {
      setQueries((prev) => ({ ...prev, [activeTab]: val }));
    },
    [activeTab],
  );

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(currentQuery.trim());
    }, currentQuery.trim() ? 280 : 0);
    return () => clearTimeout(t);
  }, [currentQuery, activeTab]);

  const gridColumns = tvMode && width >= 700 ? 6 : 3;
  const gridWidth = Math.min(Math.max(width - 24, 280), tvMode ? 1100 : 900);
  const cardW = useMemo(
    () => Math.max(88, Math.floor((gridWidth - 10 * (gridColumns - 1)) / gridColumns)),
    [gridWidth, gridColumns],
  );
  const posterH = Math.round(cardW * 1.46);
  const rowStride = posterH + 56;

  // Hydrate disk caches for all 3 animation/cartoon tabs on mount
  useEffect(() => {
    void Promise.all([
      loadDiskAnimPage("animation_movies"),
      loadDiskAnimPage("animation_series"),
      AsyncStorage.getItem(CARTOON_DISK_KEY)
        .then((raw) => {
          if (!raw) return null;
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed?.items) && parsed.items.length > 0 && !_cartoonMemPage1) {
            _cartoonMemPage1 = {
              items: parsed.items,
              totalPages: Number(parsed.totalPages || 1),
              ts: Date.now() - (CARTOON_MEM_TTL_MS - 60_000),
            };
          }
          return null;
        })
        .catch(() => null),
    ]).then(([mDisk, sDisk]) => {
      if (mDisk?.items?.length) prefetchAnimPosterBatch(mDisk.items, 18);
      if (sDisk?.items?.length) prefetchAnimPosterBatch(sDisk.items, 15);
    });
  }, []);

  const loadPage = useCallback(
    async (
      targetPage: number,
      opts?: { replace?: boolean; isRefresh?: boolean; forceNetwork?: boolean },
    ) => {
      const myReqId = ++reqIdRef.current;

      if (activeTab === "cartoon_dubbed") {
        if (targetPage === 1 && !debouncedQ && !opts?.forceNetwork) {
          if (_cartoonMemPage1 && Date.now() - _cartoonMemPage1.ts <= CARTOON_MEM_TTL_MS && _cartoonMemPage1.items.length > 0) {
            setItems(_cartoonMemPage1.items);
            setPage(1);
            setTotalPages(_cartoonMemPage1.totalPages);
            setLoading(false);
            setRefreshing(false);
            return;
          }
        }

        let hasVisibleData = false;
        if (targetPage === 1 && !debouncedQ && !opts?.forceNetwork) {
          try {
            const raw = await AsyncStorage.getItem(CARTOON_DISK_KEY);
            if (myReqId !== reqIdRef.current) return;
            if (raw) {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed?.items) && parsed.items.length > 0) {
                hasVisibleData = true;
                setItems(parsed.items);
                setPage(1);
                setTotalPages(Number(parsed.totalPages || 1));
                setLoading(false);
              }
            }
          } catch {}
        }

        if (targetPage === 1) {
          if (opts?.isRefresh) setRefreshing(true);
          else if (!hasVisibleData) setLoading(true);
        } else {
          setLoadingMore(true);
        }

        try {
          const res = await fetchCartoonDubbedPage(targetPage, debouncedQ);
          if (myReqId !== reqIdRef.current) return;

          setPage(targetPage);
          setTotalPages(res.totalPages);

          if (targetPage === 1 || opts?.replace) {
            if (res.items.length > 0 || !hasVisibleData) {
              setItems(res.items);
            }
            if (res.items.length > 0 && !debouncedQ) {
              _cartoonMemPage1 = { items: res.items, totalPages: res.totalPages, ts: Date.now() };
              AsyncStorage.setItem(
                CARTOON_DISK_KEY,
                JSON.stringify({ items: res.items.slice(0, 60), totalPages: res.totalPages }),
              ).catch(() => {});
            }
          } else {
            setItems((prev) => {
              const seen = new Set(prev.map((x) => x.uid));
              const merged = [...prev];
              for (const it of res.items) {
                if (!seen.has(it.uid)) {
                  seen.add(it.uid);
                  merged.push(it);
                }
              }
              return merged;
            });
          }
        } catch {
          if (myReqId === reqIdRef.current && targetPage === 1 && !hasVisibleData) {
            setItems([]);
          }
        } finally {
          if (myReqId === reqIdRef.current) {
            setLoading(false);
            setRefreshing(false);
            setLoadingMore(false);
          }
        }
        return;
      }

      // animation_movies / animation_series
      const filmTab: AnimTabKey = activeTab;
      const otherTab: AnimTabKey =
        filmTab === "animation_movies" ? "animation_series" : "animation_movies";

      if (targetPage === 1 && !opts?.forceNetwork) {
        const memHit = getMemoryAnimPage(filmTab, 1, debouncedQ);
        if (memHit && memHit.items.length > 0) {
          setItems(memHit.items.map(filmToUnified));
          setPage(memHit.page);
          setTotalPages(memHit.totalPages);
          setLoading(false);
          setRefreshing(false);
          prefetchAnimPosterBatch(memHit.items, 24);
          if (!debouncedQ) void prefetchAnimTabPage(otherTab);
          return;
        }
      }

      let hasVisibleData = false;
      if (targetPage === 1 && !debouncedQ && !opts?.forceNetwork) {
        const diskHit = await loadDiskAnimPage(filmTab);
        if (myReqId !== reqIdRef.current) return;
        if (diskHit && diskHit.items.length > 0) {
          hasVisibleData = true;
          setItems(diskHit.items.map(filmToUnified));
          setPage(1);
          setTotalPages(diskHit.totalPages);
          setLoading(false);
          prefetchAnimPosterBatch(diskHit.items, 24);
        } else {
          const homeSeed = getHomeSeedAnimItems(filmTab);
          if (homeSeed.length > 0) {
            hasVisibleData = true;
            setItems(homeSeed.map(filmToUnified));
            setPage(1);
            setTotalPages(25);
            setLoading(false);
            prefetchAnimPosterBatch(homeSeed, 16);
          }
        }
      }

      if (targetPage === 1) {
        if (opts?.isRefresh) setRefreshing(true);
        else if (!hasVisibleData) setLoading(true);
      } else {
        setLoadingMore(true);
      }

      try {
        const res = await fetchFilmBrowse({
          category: filmTab,
          sort: "popularity",
          q: debouncedQ || undefined,
          page: targetPage,
        });
        if (myReqId !== reqIdRef.current) return;

        const incoming = (res.results || []).map(normalizeAnimGridSummary);
        const unifiedIncoming = incoming.map(filmToUnified);
        const nextTotalPages = res.totalPages || 1;
        setPage(res.page || targetPage);
        setTotalPages(nextTotalPages);

        if (targetPage === 1 || opts?.replace) {
          if (unifiedIncoming.length > 0 || !hasVisibleData) {
            setItems(unifiedIncoming);
          }
          if (incoming.length > 0) {
            setMemoryAnimPage(filmTab, 1, debouncedQ, incoming, nextTotalPages);
            prefetchAnimPosterBatch(incoming, 24);
          }
        } else {
          setItems((prev) => {
            const seen = new Set(prev.map((x) => x.uid));
            const merged = [...prev];
            for (const it of unifiedIncoming) {
              if (!seen.has(it.uid)) {
                seen.add(it.uid);
                merged.push(it);
              }
            }
            return merged;
          });
          prefetchAnimPosterBatch(incoming, 18);
        }

        if (targetPage === 1 && !debouncedQ) {
          void prefetchAnimTabPage(otherTab);
        }
      } catch {
        if (myReqId === reqIdRef.current && targetPage === 1 && !hasVisibleData) {
          setItems([]);
        }
      } finally {
        if (myReqId === reqIdRef.current) {
          setLoading(false);
          setRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    [activeTab, debouncedQ],
  );

  useEffect(() => {
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
    void loadPage(1, { replace: true });
  }, [loadPage]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)" as any);
    }
  }, [router]);

  const handleToggleSearch = useCallback(() => {
    setSearchOpen((prev) => {
      const next = !prev;
      if (next) {
        setTimeout(() => inputRef.current?.focus(), 80);
      } else {
        setCurrentQuery("");
      }
      return next;
    });
  }, [setCurrentQuery]);

  const handleSwitchTab = useCallback(
    (nextTab: AnimSectionTab) => {
      if (nextTab === activeTab) return;
      const seed = getInitialSeed(nextTab);
      if (seed && seed.items.length > 0) {
        setItems(seed.items);
        setPage(1);
        setTotalPages(seed.totalPages);
        setLoading(false);
      } else {
        setItems([]);
        setLoading(true);
      }
      setActiveTab(nextTab);
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
    },
    [activeTab],
  );

  const topPad = Platform.OS === "web" ? 16 : Math.max(insets.top, Platform.OS === "android" ? 28 : 44);
  const tabMeta = TAB_CONFIG[activeTab];

  return (
    <View style={[styles.container, { backgroundColor: colors.background, paddingTop: topPad }]}>
      <View
        style={[
          styles.headerSurface,
          {
            backgroundColor: colors.surface,
            borderBottomColor: colors.border,
          },
        ]}
      >
        <View style={styles.headerRow}>
          <View style={styles.headerTitleGroup}>
            <Pressable
              onPress={handleBack}
              focusable={tvMode}
              accessibilityRole="button"
              accessibilityLabel="رجوع"
              style={({ pressed, focused }) => [
                styles.iconBtn,
                {
                  backgroundColor: colors.input,
                  borderColor: colors.border,
                  opacity: pressed ? 0.78 : 1,
                },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons
                name="chevron-forward"
                size={Math.round(20 * phoneScale)}
                color={colors.textPrimary}
              />
            </Pressable>

            <View style={{ flex: 1, alignItems: "stretch", minWidth: 0 }}>
              <Text
                numberOfLines={1}
                style={{
                  color: colors.textPrimary,
                  fontSize: Math.round(17 * phoneScale),
                  fontFamily: "Cairo_800ExtraBold",
                  includeFontPadding: false,
                  textAlign: "right",
                }}
              >
                أنميشن
              </Text>
              <Text
                numberOfLines={1}
                style={{
                  color: colors.textMuted,
                  fontSize: Math.round(11 * phoneScale),
                  fontFamily: "Cairo_600SemiBold",
                  includeFontPadding: false,
                  textAlign: "right",
                }}
              >
                {tabMeta.subtitle}
              </Text>
            </View>
          </View>

          <Pressable
            onPress={handleToggleSearch}
            focusable={tvMode}
            accessibilityRole="button"
            accessibilityLabel={`بحث في ${tabMeta.label}`}
            style={({ pressed, focused }) => [
              styles.iconBtn,
              {
                backgroundColor: searchOpen ? colors.accentSurface : colors.input,
                borderColor: searchOpen ? colors.accentBorder : colors.border,
                opacity: pressed ? 0.78 : 1,
              },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons
              name={searchOpen ? "close" : "search"}
              size={Math.round(18 * phoneScale)}
              color={searchOpen ? colors.accent : colors.textPrimary}
            />
          </Pressable>
        </View>

        {/* ── 3-Way Segmented Switcher: أفلام أنميشن | مسلسلات أنميشن | كرتون وسبيستون ── */}
        <View
          style={[
            styles.segmentedBar,
            {
              backgroundColor: colors.input,
              borderColor: colors.border,
            },
          ]}
        >
          {TAB_ORDER.map((tabKey) => {
            const cfg = TAB_CONFIG[tabKey];
            const isActive = activeTab === tabKey;
            return (
              <Pressable
                key={tabKey}
                onPress={() => handleSwitchTab(tabKey)}
                focusable={tvMode}
                style={({ pressed, focused }) => [
                  styles.segmentBtn,
                  isActive && { backgroundColor: colors.primary },
                  { opacity: pressed ? 0.85 : 1 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.78}
                  style={{
                    color: isActive ? "#FFFFFF" : colors.textSecondary,
                    fontSize: Math.round(11.5 * phoneScale),
                    fontFamily: "Cairo_700Bold",
                    includeFontPadding: false,
                    textAlign: "center",
                  }}
                >
                  {cfg.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {searchOpen && (
          <View
            style={[
              styles.searchBox,
              {
                backgroundColor: colors.input,
                borderColor: colors.accentBorder,
              },
            ]}
          >
            <Ionicons name="search" size={16} color={colors.accent} />
            <TextInput
              ref={inputRef}
              value={currentQuery}
              onChangeText={setCurrentQuery}
              placeholder={tabMeta.placeholder}
              placeholderTextColor={colors.textMuted}
              returnKeyType="search"
              style={{
                flex: 1,
                color: colors.textPrimary,
                fontSize: 13.5,
                fontFamily: "Cairo_600SemiBold",
                textAlign: "right",
                paddingVertical: Platform.OS === "ios" ? 8 : 6,
                includeFontPadding: false,
              }}
            />
            {currentQuery.length > 0 ? (
              <Pressable onPress={() => setCurrentQuery("")} hitSlop={8}>
                <Ionicons name="close-circle" size={18} color={colors.textMuted} />
              </Pressable>
            ) : null}
          </View>
        )}
      </View>

      {loading && items.length === 0 ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text
            style={{
              color: colors.textMuted,
              fontFamily: "Cairo_600SemiBold",
              fontSize: 13,
              marginTop: 10,
            }}
          >
            جاري تحميل {tabMeta.label}...
          </Text>
        </View>
      ) : items.length === 0 ? (
        <View style={styles.centerBox}>
          <Ionicons name="film-outline" size={42} color={colors.textMuted} />
          <Text
            style={{
              color: colors.textPrimary,
              fontFamily: "Cairo_700Bold",
              fontSize: 15,
              marginTop: 10,
            }}
          >
            {debouncedQ ? `لا توجد نتائج لـ "${debouncedQ}"` : "لا توجد أعمال متاحة حالياً"}
          </Text>
        </View>
      ) : (
        <FlatList
          ref={listRef}
          key={`anim-grid-${gridColumns}-${activeTab}`}
          data={items}
          numColumns={gridColumns}
          keyExtractor={(item, idx) => `${activeTab}-${item.uid}-${idx}`}
          removeClippedSubviews={false}
          initialNumToRender={15}
          maxToRenderPerBatch={15}
          windowSize={9}
          getItemLayout={(_, index) => ({
            length: rowStride,
            offset: rowStride * index,
            index,
          })}
          contentContainerStyle={{
            paddingHorizontal: 12,
            paddingTop: 12,
            paddingBottom: Math.max(insets.bottom + 84, 100),
          }}
          columnWrapperStyle={{
            gap: 10,
            marginBottom: 14,
            justifyContent: "flex-start",
          }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadPage(1, { replace: true, isRefresh: true, forceNetwork: true })}
              tintColor={colors.accent}
              colors={[colors.accent]}
            />
          }
          onEndReachedThreshold={0.6}
          onEndReached={() => {
            if (!loadingMore && !loading && !debouncedQ && page < totalPages) {
              void loadPage(page + 1);
            }
          }}
          ListFooterComponent={
            loadingMore ? (
              <View style={{ paddingVertical: 18, alignItems: "center" }}>
                <ActivityIndicator size="small" color={colors.accent} />
              </View>
            ) : null
          }
          renderItem={({ item }) => (
            <AnimCard
              item={item}
              cardW={cardW}
              posterH={posterH}
              colors={colors}
              tvMode={tvMode}
            />
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerSurface: {
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 10,
    borderBottomWidth: 1,
    gap: 10,
  },
  headerRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  headerTitleGroup: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    minWidth: 0,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  segmentedBar: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    padding: 3,
    borderRadius: 12,
    borderWidth: 1,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  searchBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  centerBox: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
  },
});
