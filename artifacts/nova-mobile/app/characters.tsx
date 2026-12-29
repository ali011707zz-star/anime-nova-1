import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getBaseUrl } from "@/utils/api";
import { useColors } from "@/hooks/useColors";
import { TvPressable as Pressable, tvFocusStyle, useTvMetrics } from "@/utils/tv";

export interface PopularCharacter {
  id: number;
  name: string;
  image: string;
  favourites: number;
  animeId: number | null;
  animeTitle: string | null;
  description: string | null;
}

const FAV_CHARS_KEY = "fav-characters";

function formatFavCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  return n.toLocaleString("en-US");
}

export default function PopularCharactersScreen() {
  const colors = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const params = useLocalSearchParams<{ selected?: string; q?: string }>();
  const topPad = Platform.OS === "web" ? 16 : insets.top;

  const numCols = tvMode ? 6 : width >= 700 ? 4 : 3;
  const gap = tvMode ? 12 : 8;
  const sidePad = 12;
  const cardWidth = Math.floor((width - sidePad * 2 - gap * (numCols - 1)) / numCols);
  const cardHeight = Math.round(cardWidth * 1.42);

  const [items, setItems] = useState<PopularCharacter[]>([]);
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initialQ = typeof params.q === "string" ? params.q.trim() : "";
  const [search, setSearch] = useState(initialQ);
  const [debouncedSearch, setDebouncedSearch] = useState(initialQ);
  const [favIds, setFavIds] = useState<Set<number>>(new Set());
  const [selected, setSelected] = useState<PopularCharacter | null>(null);
  const [commentCount, setCommentCount] = useState<number | null>(null);
  const [bioAr, setBioAr] = useState<string | null>(null);
  const [bioLoading, setBioLoading] = useState(false);
  const [showOriginalBio, setShowOriginalBio] = useState(false);
  const bioArCacheRef = useRef<Map<number, string | null>>(new Map());
  const selectedParamHandledRef = useRef<string>("");

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 320);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    AsyncStorage.getItem(FAV_CHARS_KEY)
      .then((raw) => {
        if (!raw) return;
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          setFavIds(new Set(arr.map((c: any) => Number(c?.id)).filter((id: number) => id > 0)));
        }
      })
      .catch(() => {});
  }, []);

  const fetchPage = useCallback(async (pageNum: number, q: string, replace: boolean) => {
    if (replace) setLoading(true);
    else setLoadingMore(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(pageNum),
        perPage: "24",
      });
      if (q) qs.set("search", q);
      const res = await fetch(`${getBaseUrl()}/api/discover/popular-characters?${qs}`);
      if (!res.ok) throw new Error("http");
      const data = await res.json();
      const list: PopularCharacter[] = Array.isArray(data?.characters) ? data.characters : [];
      setItems((prev) => {
        if (replace) return list;
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...list.filter((x) => !seen.has(x.id))];
      });
      setHasNext(Boolean(data?.hasNextPage));
      setPage(pageNum);
    } catch {
      setError("تعذّر تحميل الشخصيات الآن، حاول مرة أخرى.");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    void fetchPage(1, debouncedSearch, true);
  }, [debouncedSearch, fetchPage]);

  useEffect(() => {
    const rawId = String(params.selected || "").trim();
    if (!rawId || selectedParamHandledRef.current === rawId) return;
    selectedParamHandledRef.current = rawId;
    const found = items.find((c) => String(c.id) === rawId);
    router.push({
      pathname: "/character/[id]" as any,
      params: {
        id: rawId,
        ...(found?.name ? { name: found.name } : {}),
        ...(found?.image ? { image: found.image } : {}),
      },
    });
  }, [params.selected, items, router]);

  useEffect(() => {
    if (!selected) {
      setCommentCount(null);
      return;
    }
    let active = true;
    setShowOriginalBio(false);
    fetch(`${getBaseUrl()}/api/comments/count?tmdbId=${encodeURIComponent(`character-${selected.id}`)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (active && d?.counts) setCommentCount(Number(d.counts.anime || 0));
      })
      .catch(() => {});
    if (!selected.description) {
      setBioAr(null);
      setBioLoading(false);
    } else if (bioArCacheRef.current.has(selected.id)) {
      setBioAr(bioArCacheRef.current.get(selected.id) ?? null);
      setBioLoading(false);
    } else {
      setBioAr(null);
      setBioLoading(true);
      fetch(`${getBaseUrl()}/api/discover/character-bio-ar?id=${selected.id}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const translated = typeof d?.descriptionAr === "string" && d.descriptionAr.trim()
            ? d.descriptionAr.trim()
            : null;
          bioArCacheRef.current.set(selected.id, translated);
          if (active) setBioAr(translated);
        })
        .catch(() => {})
        .finally(() => {
          if (active) setBioLoading(false);
        });
    }
    return () => { active = false; };
  }, [selected]);

  const toggleFav = useCallback(async (char: PopularCharacter) => {
    try {
      const raw = await AsyncStorage.getItem(FAV_CHARS_KEY);
      const arr: any[] = raw ? JSON.parse(raw) : [];
      const exists = arr.some((c) => Number(c?.id) === char.id);
      const next = exists
        ? arr.filter((c) => Number(c?.id) !== char.id)
        : [
            {
              id: char.id,
              name: char.name,
              image: char.image,
              animeId: char.animeId || undefined,
              animeTitle: char.animeTitle || undefined,
            },
            ...arr,
          ];
      await AsyncStorage.setItem(FAV_CHARS_KEY, JSON.stringify(next));
      setFavIds(new Set(next.map((c) => Number(c?.id)).filter((id) => id > 0)));
    } catch {}
  }, []);

  const openCommentsFor = useCallback((char: PopularCharacter) => {
    setSelected(null);
    router.push({
      pathname: "/comments" as any,
      params: {
        tmdbId: `character-${char.id}`,
        type: "character",
        title: char.name,
      },
    });
  }, [router]);

  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={[styles.container, { paddingTop: topPad }]}>
      <View style={styles.header}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)" as any))}
          focusable={tvMode}
          hitSlop={8}
          style={({ focused }) => [styles.backBtn, tvMode && tvFocusStyle(focused)]}
        >
          <Ionicons name="arrow-forward" size={20} color={colors.textPrimary} />
        </Pressable>
        <Text style={styles.headerTitle} numberOfLines={1}>الشخصيات الأكثر شعبية</Text>
      </View>

      <View style={styles.searchWrap}>
        <Ionicons name="search-outline" size={16} color={colors.textMuted} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="ابحث عن شخصية..."
          placeholderTextColor={colors.textMuted}
          style={styles.searchInput}
          returnKeyType="search"
        />
        {search.length > 0 && (
          <Pressable onPress={() => setSearch("")} hitSlop={8}>
            <Ionicons name="close-circle" size={16} color={colors.textMuted} />
          </Pressable>
        )}
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.accent} />
        </View>
      ) : error && items.length === 0 ? (
        <View style={styles.center}>
          <Text style={styles.emptyText}>{error}</Text>
          <Pressable onPress={() => void fetchPage(1, debouncedSearch, true)} style={styles.retryBtn}>
            <Text style={styles.retryText}>إعادة المحاولة</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={items}
          key={`chars-grid-${numCols}`}
          numColumns={numCols}
          keyExtractor={(item) => String(item.id)}
          contentContainerStyle={{ paddingHorizontal: sidePad, paddingBottom: insets.bottom + 36, paddingTop: 6 }}
          columnWrapperStyle={{ gap, marginBottom: gap }}
          showsVerticalScrollIndicator={false}
          onEndReached={() => {
            if (!loadingMore && hasNext && !loading) {
              void fetchPage(page + 1, debouncedSearch, false);
            }
          }}
          onEndReachedThreshold={0.4}
          ListFooterComponent={
            loadingMore ? (
              <View style={{ paddingVertical: 18 }}>
                <ActivityIndicator color={colors.accent} />
              </View>
            ) : null
          }
          ListEmptyComponent={
            <View style={styles.center}>
              <Text style={styles.emptyText}>لا توجد شخصيات مطابقة للبحث</Text>
            </View>
          }
          renderItem={({ item }) => {
            const isFav = favIds.has(item.id);
            return (
              <Pressable
                onPress={() => router.push({ pathname: "/character/[id]" as any, params: { id: String(item.id), name: item.name, image: item.image, ...(item.animeId ? { animeId: String(item.animeId) } : {}), ...(item.animeTitle ? { animeTitle: item.animeTitle } : {}) } })}
                focusable={tvMode}
                style={({ focused, pressed }) => [
                  styles.card,
                  { width: cardWidth, height: cardHeight },
                  pressed && { opacity: 0.85 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Image source={{ uri: item.image }} style={StyleSheet.absoluteFill} resizeMode="cover" />
                <LinearGradient
                  colors={["transparent", "rgba(0,0,0,0.28)", "rgba(0,0,0,0.88)"]}
                  style={StyleSheet.absoluteFill}
                />
                <View style={styles.favBadge}>
                  <Ionicons name="heart" size={11} color={isFav ? "#F43F5E" : "#FB7185"} />
                  <Text style={styles.favBadgeText}>{formatFavCount(item.favourites)}</Text>
                </View>
                <Text style={styles.charName} numberOfLines={2}>
                  {item.name}
                </Text>
              </Pressable>
            );
          }}
        />
      )}

      {/* Character detail + comments modal */}
      <Modal
        visible={Boolean(selected)}
        transparent
        animationType="slide"
        onRequestClose={() => setSelected(null)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setSelected(null)} />
          {selected && (
            <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom + 16, 22) }]}>
              <View style={styles.modalHandle} />
              <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 14 }}>
                <View style={styles.modalTopRow}>
                  <Image source={{ uri: selected.image }} style={styles.modalAvatar} resizeMode="cover" />
                  <View style={{ flex: 1, gap: 6 }}>
                    <Text style={styles.modalName}>{selected.name}</Text>
                    {selected.animeTitle ? (
                      <Pressable
                        onPress={() => {
                          if (selected.animeId) {
                            setSelected(null);
                            router.push(`/anime/${selected.animeId}` as any);
                          }
                        }}
                      >
                        <Text style={styles.modalAnime} numberOfLines={2}>
                          {selected.animeTitle}
                        </Text>
                      </Pressable>
                    ) : null}
                    <View style={styles.modalStatsRow}>
                      <View style={styles.modalStatPill}>
                        <Ionicons name="heart" size={13} color="#F43F5E" />
                        <Text style={styles.modalStatText}>{formatFavCount(selected.favourites)} معجب</Text>
                      </View>
                      {commentCount !== null && (
                        <View style={styles.modalStatPill}>
                          <Ionicons name="chatbubble-outline" size={12} color={colors.homeAccent} />
                          <Text style={styles.modalStatText}>{commentCount} تعليق</Text>
                        </View>
                      )}
                    </View>
                  </View>
                </View>

                {selected.description ? (
                  <View style={{ gap: 6 }}>
                    {bioLoading ? (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <ActivityIndicator size="small" color={colors.accent} />
                        <Text style={[styles.modalStatText, { color: colors.textMuted }]}>
                          جارٍ ترجمة التعريف إلى العربية...
                        </Text>
                      </View>
                    ) : null}
                    <Text
                      style={[
                        styles.modalDesc,
                        bioAr && !showOriginalBio
                          ? { textAlign: "right", writingDirection: "rtl", fontFamily: "Cairo_600SemiBold", lineHeight: 22 }
                          : null,
                      ]}
                      numberOfLines={12}
                    >
                      {bioAr && !showOriginalBio ? bioAr : selected.description}
                    </Text>
                    {bioAr ? (
                      <Pressable
                        onPress={() => setShowOriginalBio((v) => !v)}
                        hitSlop={8}
                        style={{ alignSelf: "flex-start" }}
                      >
                        <Text style={{ color: colors.accent, fontSize: 11.5, fontFamily: "Cairo_700Bold" }}>
                          {showOriginalBio ? "عرض الترجمة العربية" : "عرض النص الأصلي"}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}

                <View style={styles.modalActions}>
                  <Pressable
                    onPress={() => openCommentsFor(selected)}
                    style={[styles.primaryActionBtn, { backgroundColor: colors.button }]}
                  >
                    <Ionicons name="chatbubbles" size={17} color={colors.buttonText} />
                    <Text style={[styles.primaryActionText, { color: colors.buttonText }]}>
                      التعليقات وإضافة تعليق
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void toggleFav(selected)}
                    style={[
                      styles.secondaryActionBtn,
                      favIds.has(selected.id) && { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
                    ]}
                  >
                    <Ionicons
                      name={favIds.has(selected.id) ? "heart" : "heart-outline"}
                      size={18}
                      color={favIds.has(selected.id) ? "#F43F5E" : colors.textPrimary}
                    />
                  </Pressable>
                </View>

                {selected.animeId ? (
                  <Pressable
                    onPress={() => {
                      const aId = selected.animeId;
                      setSelected(null);
                      router.push(`/anime/${aId}` as any);
                    }}
                    style={styles.goAnimeBtn}
                  >
                    <Ionicons name="film-outline" size={16} color={colors.textSecondary} />
                    <Text style={styles.goAnimeText}>فتح صفحة الأنمي</Text>
                  </Pressable>
                ) : null}
              </ScrollView>
            </View>
          )}
        </View>
      </Modal>
    </View>
  );
}

function createStyles(colors: ReturnType<typeof useColors>) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    backBtn: {
      width: 38,
      height: 38,
      borderRadius: 12,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
    },
    headerTitle: {
      flex: 1,
      fontSize: 18,
      fontFamily: "Cairo_800ExtraBold",
      color: colors.textPrimary,
      textAlign: "right",
    },
    searchWrap: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      marginHorizontal: 12,
      marginVertical: 10,
      paddingHorizontal: 12,
      height: 42,
      borderRadius: 12,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    searchInput: {
      flex: 1,
      color: colors.textPrimary,
      fontSize: 13.5,
      fontFamily: "Cairo_600SemiBold",
      textAlign: "right",
      paddingVertical: 0,
    },
    center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, paddingHorizontal: 24 },
    emptyText: { color: colors.textMuted, fontSize: 13.5, fontFamily: "Cairo_600SemiBold", textAlign: "center" },
    retryBtn: { backgroundColor: colors.button, paddingHorizontal: 20, paddingVertical: 10, borderRadius: 12 },
    retryText: { color: colors.buttonText, fontSize: 13, fontFamily: "Cairo_700Bold" },
    card: {
      borderRadius: 13,
      overflow: "hidden",
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      justifyContent: "flex-end",
      padding: 7,
    },
    favBadge: {
      position: "absolute",
      top: 6,
      left: 6,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      backgroundColor: "rgba(11,13,18,0.72)",
      borderRadius: 9,
      paddingHorizontal: 6,
      paddingVertical: 3,
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.14)",
    },
    favBadgeText: { color: "#FFFFFF", fontSize: 10.5, fontWeight: "700" },
    charName: {
      color: "#FFFFFF",
      fontSize: 12.5,
      fontWeight: "800",
      textAlign: "center",
      textShadowColor: "rgba(0,0,0,0.85)",
      textShadowOffset: { width: 0, height: 1 },
      textShadowRadius: 3,
    },
    modalBackdrop: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.68)",
      justifyContent: "flex-end",
    },
    modalSheet: {
      maxHeight: "76%",
      backgroundColor: colors.surface,
      borderTopLeftRadius: 22,
      borderTopRightRadius: 22,
      borderTopWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 18,
      paddingTop: 10,
    },
    modalHandle: {
      width: 40,
      height: 4,
      borderRadius: 2,
      backgroundColor: "rgba(255,255,255,0.22)",
      alignSelf: "center",
      marginBottom: 14,
    },
    modalTopRow: { flexDirection: "row-reverse", gap: 14, alignItems: "center" },
    modalAvatar: { width: 92, height: 128, borderRadius: 14, backgroundColor: colors.card },
    modalName: { color: colors.textPrimary, fontSize: 19, fontWeight: "800", textAlign: "left" },
    modalAnime: { color: colors.accent, fontSize: 12.5, fontFamily: "Cairo_700Bold", textAlign: "left" },
    modalStatsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 2 },
    modalStatPill: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingHorizontal: 9,
      paddingVertical: 4,
    },
    modalStatText: { color: colors.textSecondary, fontSize: 11.5, fontFamily: "Cairo_600SemiBold" },
    modalDesc: { color: colors.textSecondary, fontSize: 12.5, lineHeight: 19, textAlign: "left" },
    modalActions: { flexDirection: "row", gap: 10, alignItems: "center" },
    primaryActionBtn: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      height: 46,
      borderRadius: 13,
    },
    primaryActionText: { fontSize: 13.5, fontFamily: "Cairo_700Bold" },
    secondaryActionBtn: {
      width: 48,
      height: 46,
      borderRadius: 13,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
    },
    goAnimeBtn: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 7,
      height: 42,
      borderRadius: 12,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    goAnimeText: { color: colors.textSecondary, fontSize: 13, fontFamily: "Cairo_700Bold" },
  });
}
