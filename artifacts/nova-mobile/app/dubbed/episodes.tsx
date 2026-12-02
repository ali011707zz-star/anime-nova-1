import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  View,
  Text,
  FlatList,
  Image,
  TextInput,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  I18nManager,
  Platform,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TvPressable as Pressable, useTvMetrics, tvFocusStyle } from "@/utils/tv";
import {
  getDubbedEpisodesSession,
  type UnifiedDubbedEpisode,
} from "@/utils/dubbedEpisodesStore";

// Guarantees child[0] is ALWAYS on the physical RIGHT of the phone screen regardless of OS RTL flag.
const ROW_RTL = (I18nManager.isRTL ? "row" : "row-reverse") as "row" | "row-reverse";

export default function DubbedEpisodesScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { tv: tvMode } = useTvMetrics();
  const { sid } = useLocalSearchParams<{ sid?: string }>();

  const session = useMemo(() => getDubbedEpisodesSession(sid), [sid]);
  const [seasonIdx, setSeasonIdx] = useState(session?.initialSeasonIndex || 0);
  const [episodes, setEpisodes] = useState<UnifiedDubbedEpisode[]>(session?.initialEpisodes || []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [watchedKeys, setWatchedKeys] = useState<Set<string>>(new Set());

  const topPad = Platform.OS === "web" ? 8 : Math.max(insets.top, 14);
  const bottomPad = Platform.OS === "web" ? 16 : Math.max(insets.bottom, 14);
  const accent = session?.accentColor || "#06B6D4";

  useEffect(() => {
    if (!session) return;
    setSeasonIdx(session.initialSeasonIndex || 0);
    setEpisodes(session.initialEpisodes || []);
  }, [session]);

  const storageKey = session ? session.getWatchedStorageKey(seasonIdx) : "";

  useEffect(() => {
    if (!storageKey) return;
    let alive = true;
    AsyncStorage.getItem(storageKey)
      .then((raw) => {
        if (!alive) return;
        const parsed = raw ? JSON.parse(raw) : [];
        if (Array.isArray(parsed)) {
          setWatchedKeys(new Set(parsed.map((v) => String(v))));
        } else {
          setWatchedKeys(new Set());
        }
      })
      .catch(() => {
        if (alive) setWatchedKeys(new Set());
      });
    return () => {
      alive = false;
    };
  }, [storageKey]);

  const handleSelectSeason = useCallback(async (nextIdx: number) => {
    if (!session || nextIdx === seasonIdx) return;
    setSeasonIdx(nextIdx);
    setSearch("");
    if (session.loadSeasonEpisodes) {
      setLoading(true);
      setError(null);
      try {
        const list = await session.loadSeasonEpisodes(nextIdx);
        setEpisodes(list);
      } catch {
        setError("تعذر تحميل حلقات هذا الموسم");
      } finally {
        setLoading(false);
      }
    }
  }, [session, seasonIdx]);

  const toggleWatched = useCallback((ep: UnifiedDubbedEpisode) => {
    const k = String(ep.number);
    setWatchedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(k) || next.has(ep.id)) {
        next.delete(k);
        next.delete(ep.id);
      } else {
        next.add(k);
      }
      if (storageKey) {
        AsyncStorage.setItem(storageKey, JSON.stringify([...next])).catch(() => {});
      }
      return next;
    });
  }, [storageKey]);

  const handleOpenEpisode = useCallback((ep: UnifiedDubbedEpisode) => {
    if (!session) return;
    const k = String(ep.number);
    setWatchedKeys((prev) => {
      if (prev.has(k)) return prev;
      const next = new Set(prev);
      next.add(k);
      if (storageKey) {
        AsyncStorage.setItem(storageKey, JSON.stringify([...next])).catch(() => {});
      }
      return next;
    });
    session.onOpenEpisode(ep, seasonIdx);
  }, [session, seasonIdx, storageKey]);

  const filteredEpisodes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return episodes;
    return episodes.filter(
      (ep) =>
        String(ep.number).includes(q) ||
        String(ep.title || "").toLowerCase().includes(q),
    );
  }, [episodes, search]);

  if (!session) {
    return (
      <View style={styles.emptyRoot}>
        <Text style={styles.emptyText}>انتهت جلسة عرض الحلقات</Text>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)" as any))}
          focusable={tvMode}
          hasTVPreferredFocus={tvMode}
          style={({ focused }) => [styles.backFallbackBtn, tvMode && tvFocusStyle(focused)]}
        >
          <Text style={styles.backFallbackText}>العودة</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      {/* Header: Physical Top-Right Back Arrow */}
      <View style={[styles.header, { paddingTop: topPad + 6 }]}>
        <View style={styles.headerRow}>
          <Pressable
            onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)" as any))}
            focusable={tvMode}
            accessibilityRole="button"
            accessibilityLabel="رجوع"
            style={({ pressed, focused }) => [
              styles.backBtn,
              pressed && { opacity: 0.78 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="chevron-forward" size={tvMode ? 26 : 22} color="#F8FAFC" />
          </Pressable>

          <View style={styles.headerTextWrap}>
            <Text style={[styles.headerTitle, tvMode && styles.tvHeaderTitle]} numberOfLines={1}>
              {session.title}
            </Text>
            <Text style={styles.headerSub} numberOfLines={1}>
              {session.sectionBadge ? `${session.sectionBadge} · ` : ""}
              {episodes.length > 0 ? `${episodes.length} حلقة` : "قائمة الحلقات"}
            </Text>
          </View>
        </View>

        {/* Seasons Selector (if multi-season) */}
        {session.seasons.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ marginTop: 10 }}
            contentContainerStyle={{ gap: 8, flexDirection: ROW_RTL, paddingHorizontal: 2 }}
          >
            {session.seasons.map((s) => {
              const active = s.index === seasonIdx;
              return (
                <Pressable
                  key={`${s.index}-${s.label}`}
                  onPress={() => void handleSelectSeason(s.index)}
                  focusable={tvMode}
                  style={({ focused }) => [
                    styles.seasonPill,
                    active && {
                      backgroundColor: `${accent}24`,
                      borderColor: `${accent}88`,
                    },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <Text style={[styles.seasonPillText, active && { color: accent }]}>
                    {s.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {/* Quick episode search (phone/tablet only) */}
        {!tvMode && episodes.length > 12 ? (
          <View style={styles.searchBox}>
            <Ionicons name="search" size={16} color="#64748B" />
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="ابحث برقم الحلقة أو عنوانها..."
              placeholderTextColor="#64748B"
              style={styles.searchInput}
              textAlign="right"
              keyboardType="default"
            />
            {search ? (
              <Pressable onPress={() => setSearch("")} focusable={false}>
                <Ionicons name="close-circle" size={16} color="#94A3B8" />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      {loading ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={accent} />
          <Text style={styles.emptyText}>جارٍ تحميل الحلقات...</Text>
        </View>
      ) : error ? (
        <View style={styles.centerState}>
          <Ionicons name="alert-circle-outline" size={38} color="#F87171" />
          <Text style={styles.emptyText}>{error}</Text>
        </View>
      ) : (
        <FlatList
          data={filteredEpisodes}
          keyExtractor={(item, idx) => `${seasonIdx}-${item.id || item.number}-${idx}`}
          contentContainerStyle={{ padding: 14, paddingBottom: bottomPad + 24, gap: 9 }}
          showsVerticalScrollIndicator={false}
          renderItem={({ item, index }) => {
            const isWatched =
              watchedKeys.has(String(item.number)) ||
              watchedKeys.has(String(item.id)) ||
              (item.progressPercent != null && item.progressPercent >= 90);
            const thumb = item.thumbnail || session.poster;
            return (
              <Pressable
                onPress={() => handleOpenEpisode(item)}
                focusable={tvMode}
                hasTVPreferredFocus={tvMode && index === 0}
                style={({ pressed, focused }) => [
                  styles.epCard,
                  isWatched && styles.epCardWatched,
                  pressed && { opacity: 0.84 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <View style={styles.epThumbWrap}>
                  {thumb ? (
                    <Image source={{ uri: thumb }} style={styles.epThumb} resizeMode="cover" />
                  ) : (
                    <View style={[styles.epThumb, styles.epThumbFallback]}>
                      <Ionicons name="play" size={20} color="#64748B" />
                    </View>
                  )}
                  <View style={styles.epPlayOverlay}>
                    <Ionicons name="play" size={14} color="#FFFFFF" />
                  </View>
                </View>

                <View style={styles.epMeta}>
                  <View style={styles.epTopLine}>
                    <Text style={[styles.epNumText, { color: accent }]}>
                      {session.isMovie ? "الفيلم" : `الحلقة ${item.number}`}
                    </Text>
                    {isWatched ? (
                      <View style={styles.watchedPill}>
                        <Ionicons name="checkmark-circle" size={12} color="#34D399" />
                        <Text style={styles.watchedPillText}>تمت المشاهدة</Text>
                      </View>
                    ) : null}
                  </View>
                  {item.title && item.title !== `الحلقة ${item.number}` ? (
                    <Text style={styles.epTitle} numberOfLines={1}>
                      {item.title}
                    </Text>
                  ) : (
                    <Text style={styles.epHint}>اضغط لاختيار السيرفر والمشاهدة</Text>
                  )}
                </View>

                {!tvMode ? (
                  <Pressable
                    onPress={(e) => {
                      e?.stopPropagation?.();
                      toggleWatched(item);
                    }}
                    hitSlop={8}
                    style={styles.watchToggleBtn}
                    focusable={false}
                  >
                    <Ionicons
                      name={isWatched ? "eye" : "eye-outline"}
                      size={18}
                      color={isWatched ? "#34D399" : "#64748B"}
                    />
                  </Pressable>
                ) : (
                  <Ionicons name="chevron-back" size={18} color="#94A3B8" />
                )}
              </Pressable>
            );
          }}
          ListEmptyComponent={
            <View style={styles.centerState}>
              <Ionicons name="film-outline" size={40} color="#475569" />
              <Text style={styles.emptyText}>لا توجد حلقات مطابقة</Text>
            </View>
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#050811",
  },
  emptyRoot: {
    flex: 1,
    backgroundColor: "#050811",
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
  },
  emptyText: {
    fontSize: 14,
    fontFamily: "Cairo_600SemiBold",
    color: "#94A3B8",
    textAlign: "center",
  },
  backFallbackBtn: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: "rgba(56, 189, 248, 0.18)",
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.4)",
  },
  backFallbackText: {
    fontSize: 13.5,
    fontFamily: "Cairo_700Bold",
    color: "#38BDF8",
  },
  header: {
    paddingHorizontal: 14,
    paddingBottom: 12,
    backgroundColor: "#090F1E",
    borderBottomWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.14)",
  },
  headerRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 12,
  },
  backBtn: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: "rgba(15, 23, 42, 0.9)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.24)",
    alignItems: "center",
    justifyContent: "center",
  },
  headerTextWrap: {
    flex: 1,
    alignItems: "flex-end",
  },
  headerTitle: {
    fontSize: 16.5,
    fontFamily: "Cairo_800ExtraBold",
    color: "#F8FAFC",
    textAlign: "right",
  },
  tvHeaderTitle: {
    fontSize: 21,
  },
  headerSub: {
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
    color: "#94A3B8",
    marginTop: 1,
  },
  seasonPill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 11,
    backgroundColor: "rgba(15, 23, 42, 0.85)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.2)",
  },
  seasonPillText: {
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
    color: "#CBD5E1",
  },
  searchBox: {
    marginTop: 10,
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    height: 40,
    borderRadius: 12,
    backgroundColor: "rgba(2, 6, 23, 0.72)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.2)",
  },
  searchInput: {
    flex: 1,
    color: "#F8FAFC",
    fontFamily: "Cairo_600SemiBold",
    fontSize: 13,
    paddingVertical: 0,
  },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 50,
    gap: 10,
  },
  epCard: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 12,
    padding: 10,
    borderRadius: 15,
    backgroundColor: "rgba(15, 23, 42, 0.78)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.16)",
  },
  epCardWatched: {
    borderColor: "rgba(52, 211, 153, 0.34)",
    backgroundColor: "rgba(16, 185, 129, 0.08)",
  },
  epThumbWrap: {
    width: 82,
    height: 54,
    borderRadius: 10,
    overflow: "hidden",
    backgroundColor: "#0F172A",
    alignItems: "center",
    justifyContent: "center",
  },
  epThumb: {
    width: "100%",
    height: "100%",
  },
  epThumbFallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  epPlayOverlay: {
    position: "absolute",
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: "rgba(2, 6, 23, 0.7)",
    alignItems: "center",
    justifyContent: "center",
  },
  epMeta: {
    flex: 1,
    alignItems: "flex-end",
  },
  epTopLine: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
  },
  epNumText: {
    fontSize: 14,
    fontFamily: "Cairo_800ExtraBold",
  },
  watchedPill: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 1.5,
    borderRadius: 7,
    backgroundColor: "rgba(16, 185, 129, 0.16)",
  },
  watchedPillText: {
    fontSize: 10,
    fontFamily: "Cairo_700Bold",
    color: "#34D399",
  },
  epTitle: {
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
    color: "#E2E8F0",
    marginTop: 2,
    textAlign: "right",
  },
  epHint: {
    fontSize: 11,
    fontFamily: "Cairo_400Regular",
    color: "#94A3B8",
    marginTop: 2,
    textAlign: "right",
  },
  watchToggleBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: "rgba(30, 41, 59, 0.7)",
    alignItems: "center",
    justifyContent: "center",
  },
});
