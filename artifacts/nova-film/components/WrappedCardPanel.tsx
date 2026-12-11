import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  Image,
  Platform,
  Share,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import ViewShot from "react-native-view-shot";
import * as MediaLibrary from "expo-media-library";
import { useApp } from "@/context/AppContext";
import { useColors } from "@/hooks/useColors";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { computeNovaWrapped, WrappedPeriod } from "@/utils/wrappedLogic";
import {
  loadAllFilmPlaybackProgress,
  loadFavoriteFilms,
  type FilmPlaybackRecord,
  type FilmSummary,
} from "@/utils/filmCatalog";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

interface Props {
  displayName?: string | null;
  username?: string | null;
  avatarUrl?: string | null;
}

export function WrappedCardPanel({ displayName, username, avatarUrl }: Props) {
  const colors = useColors();
  const { tv: tvMode } = useTvMetrics();
  const { watchHistory, favorites, currentUser } = useApp();
  const [period, setPeriod] = useState<WrappedPeriod>("month");
  const [playbackRecords, setPlaybackRecords] = useState<FilmPlaybackRecord[]>([]);
  const [filmFavorites, setFilmFavorites] = useState<FilmSummary[]>([]);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const shotRef = useRef<any>(null);

  useEffect(() => {
    let mounted = true;
    Promise.all([
      loadAllFilmPlaybackProgress().catch(() => [] as FilmPlaybackRecord[]),
      loadFavoriteFilms().catch(() => [] as FilmSummary[]),
    ]).then(([records, favs]) => {
      if (!mounted) return;
      setPlaybackRecords(records);
      setFilmFavorites(favs);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const summary = useMemo(
    () =>
      computeNovaWrapped({
        // Film playback records + StarDima/animation history, film favorites.
        watchHistory: [
          ...playbackRecords.map((r) => ({
            animeId: r.titleId || r.filmId,
            contentKey: `${r.tmdbType}:${r.titleId || r.filmId}`,
            contentKind: r.kind === "animation" ? "animation" : "film",
            ep: r.episodeNumber || 1,
            title: r.title,
            titleAr: r.titleSnapshot?.titleAr,
            english: r.englishTitle,
            thumbnail: r.poster || r.titleSnapshot?.posterUrl || "",
            updatedAt: r.updatedAt,
          })),
          ...watchHistory.filter(
            (h) => h.contentKind === "stardima" || h.contentKind === "animation" || h.contentKind === "film",
          ),
        ],
        favorites: [
          ...filmFavorites.map((f) => ({
            id: f.id,
            title: f.titleEn,
            titleAr: f.titleAr,
            english: f.titleEn,
            thumbnail: f.posterUrl || "",
            genres: f.genres,
            mediaType: f.mediaType,
            tmdbType: f.tmdbType,
            watchStatus: f.watchStatus,
            addedAt: 0,
          })),
          ...favorites,
        ],
        moviesWatched: playbackRecords.filter((r) => r.tmdbType === "movie").length,
        period,
      }),
    [watchHistory, favorites, playbackRecords, filmFavorites, period]
  );

  const effectiveName = displayName || currentUser?.displayName || "متابع نوفا فيلم";
  const effectiveHandle = username
    ? `@${String(username).replace(/^@/, "")}`
    : currentUser?.username
      ? `@${String(currentUser.username).replace(/^@/, "")}`
      : "NOVA FILM";

  const showToast = (msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(null), 2600);
  };

  const handleSaveCard = async () => {
    if (saving || !shotRef.current) return;
    setSaving(true);
    try {
      const uri = await shotRef.current.capture?.();
      if (!uri) throw new Error("capture_failed");
      if (Platform.OS !== "web") {
        const perm = await MediaLibrary.requestPermissionsAsync();
        if (perm.granted) {
          await MediaLibrary.saveToLibraryAsync(uri);
          showToast("تم حفظ بطاقة ملخصك في المعرض ✓");
          setSaving(false);
          return;
        }
      }
      await Share.share({
        message: `${summary.periodLabel} — ${summary.personaTitle} | ${summary.episodesWatched} حلقة • ${summary.uniqueWorksCount} عمل • NOVA FILM`,
        url: uri,
      });
      showToast("جاهز للمشاركة ✓");
    } catch {
      try {
        await Share.share({
          message: `${summary.periodLabel} على NOVA FILM ✨\nاللقب: ${summary.personaTitle}\nالحلقات: ${summary.episodesWatched} • الأعمال: ${summary.uniqueWorksCount} • أطول سلسلة: ${summary.longestStreakDays} يوم`,
        });
      } catch {
        showToast("تعذّر حفظ البطاقة");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={{ gap: 12 }}>
      {/* Period Toggle */}
      <View
        style={[
          st.toggleRow,
          { backgroundColor: colors.surface, borderColor: colors.border },
        ]}
      >
        {(
          [
            { id: "month" as const, label: "ملخص هذا الشهر", icon: "calendar-outline" as const },
            { id: "all" as const, label: "رحلتي الكاملة", icon: "planet-outline" as const },
          ]
        ).map((item) => {
          const active = period === item.id;
          return (
            <Pressable
              key={item.id}
              onPress={() => setPeriod(item.id)}
              focusable={tvMode}
              style={({ focused }) => [
                st.toggleBtn,
                active && { backgroundColor: colors.accent },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons
                name={item.icon}
                size={14}
                color={active ? "#ffffff" : colors.textSecondary}
              />
              <Text
                style={[
                  st.toggleText,
                  { color: active ? "#ffffff" : colors.textSecondary },
                ]}
              >
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Capturable Wrapped Card */}
      <ViewShot ref={shotRef} options={{ format: "png", quality: 0.96 }}>
        <LinearGradient
          colors={["#09111f", "#0f1e36", "#161130"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={st.card}
        >
          {/* Decorative Ambient Glow */}
          <View style={st.glowTopRight} />
          <View style={st.glowBottomLeft} />

          {/* Card Header */}
          <View style={st.cardHeader}>
            <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 10, flex: 1 }}>
              {avatarUrl ? (
                <Image source={{ uri: avatarUrl }} style={st.avatar} />
              ) : (
                <LinearGradient colors={["#0ea5e9", "#6366f1"]} style={st.avatar}>
                  <Text style={st.avatarLetter}>
                    {effectiveName.charAt(0).toUpperCase()}
                  </Text>
                </LinearGradient>
              )}
              <View style={{ flex: 1, alignItems: "flex-end" }}>
                <Text style={st.userName} numberOfLines={1}>
                  {effectiveName}
                </Text>
                <Text style={st.userHandle} numberOfLines={1}>
                  {effectiveHandle}
                </Text>
              </View>
            </View>
            <View style={st.brandTag}>
              <Ionicons name="sparkles" size={11} color="#38bdf8" />
              <Text style={st.brandTagText}>NOVA WRAPPED</Text>
            </View>
          </View>

          {/* Persona Banner */}
          <View style={st.personaBox}>
            <Text style={st.periodLabel}>{summary.periodLabel}</Text>
            <Text style={st.personaTitle}>{summary.personaTitle}</Text>
            <Text style={st.personaSubtitle}>{summary.personaSubtitle}</Text>
          </View>

          {/* 4 Main Stat Tiles */}
          <View style={st.statsGrid}>
            <View style={st.statTile}>
              <Ionicons name="play-circle" size={18} color="#38bdf8" />
              <Text style={st.statNum}>{summary.episodesWatched}</Text>
              <Text style={st.statLabel}>حلقة مشاهدة</Text>
            </View>
            <View style={st.statTile}>
              <Ionicons name="tv" size={18} color="#a855f7" />
              <Text style={st.statNum}>{summary.uniqueWorksCount}</Text>
              <Text style={st.statLabel}>عمل تابعته</Text>
            </View>
            <View style={st.statTile}>
              <Ionicons name="time" size={18} color="#34d399" />
              <Text style={st.statNum}>{summary.estimatedHours}</Text>
              <Text style={st.statLabel}>ساعة تقريباً</Text>
            </View>
            <View style={st.statTile}>
              <Ionicons name="flame" size={18} color="#fb923c" />
              <Text style={st.statNum}>{summary.longestStreakDays}</Text>
              <Text style={st.statLabel}>أطول سلسلة (يوم)</Text>
            </View>
          </View>

          {/* Secondary Strip */}
          <View style={st.miniStrip}>
            <View style={st.miniChip}>
              <Ionicons name="book-outline" size={13} color="#c084fc" />
              <Text style={st.miniChipText}>أفلام: {summary.moviesCount}</Text>
            </View>
            <View style={st.miniChip}>
              <Ionicons name="checkmark-done-circle-outline" size={13} color="#34d399" />
              <Text style={st.miniChipText}>أعمال مكتملة: {summary.completedCount}</Text>
            </View>
            <View style={st.miniChip}>
              <Ionicons name="heart-outline" size={13} color="#fb7185" />
              <Text style={st.miniChipText}>المفضلة: {summary.favoritesCount}</Text>
            </View>
          </View>

          {/* Top Genres Bars */}
          {summary.topGenres.length > 0 ? (
            <View style={st.sectionBlock}>
              <Text style={st.sectionTitle}>أكثر التصنيفات التي تفضلها</Text>
              <View style={{ gap: 8 }}>
                {summary.topGenres.map((g, idx) => {
                  const barColors = ["#38bdf8", "#a855f7", "#34d399", "#fb923c"];
                  const barColor = barColors[idx % barColors.length];
                  return (
                    <View key={g.key} style={{ gap: 4 }}>
                      <View style={{ flexDirection: ROW_RTL, justifyContent: "space-between" }}>
                        <Text style={st.genreName}>{g.label}</Text>
                        <Text style={[st.genrePct, { color: barColor }]}>{g.percent}%</Text>
                      </View>
                      <View style={st.barTrack}>
                        <View
                          style={[
                            st.barFill,
                            { width: `${Math.min(100, Math.max(12, g.percent))}%`, backgroundColor: barColor },
                          ]}
                        />
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}

          {/* Top Works Poster Strip */}
          {summary.topWorks.length > 0 ? (
            <View style={st.sectionBlock}>
              <Text style={st.sectionTitle}>أبرز أعمالك</Text>
              <View style={st.postersRow}>
                {summary.topWorks.slice(0, 4).map((w) => (
                  <View key={`${w.mediaType}:${w.id}`} style={st.posterCard}>
                    {w.cover ? (
                      <Image source={{ uri: w.cover }} style={st.posterImg} />
                    ) : (
                      <View style={[st.posterImg, { backgroundColor: "#1e293b", alignItems: "center", justifyContent: "center" }]}>
                        <Ionicons name="film-outline" size={18} color="#64748b" />
                      </View>
                    )}
                    <View style={st.posterMetric}>
                      <Text style={st.posterMetricText}>{w.metricLabel}</Text>
                    </View>
                    <Text style={st.posterTitle} numberOfLines={1}>
                      {w.title}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          ) : (
            <View style={st.emptyBanner}>
              <Ionicons name="sparkles-outline" size={18} color="#38bdf8" />
              <Text style={st.emptyText}>
                شاهد حلقات أو أضف أعمالاً لمفضلتك لتمتلئ بطاقة ملخصك تلقائياً!
              </Text>
            </View>
          )}

          {/* Footer Watermark */}
          <View style={st.cardFooter}>
            <Text style={st.footerText}>anime-nova.top</Text>
            <Text style={st.footerText}>NOVA FILM</Text>
          </View>
        </LinearGradient>
      </ViewShot>

      {/* Action Button (phone/tablet only — gallery save/share not suited for TV) */}
      {!tvMode && (
      <Pressable
        onPress={handleSaveCard}
        disabled={saving}
        style={[st.saveBtn, { backgroundColor: colors.accent }]}
      >
        {saving ? (
          <ActivityIndicator size="small" color="#ffffff" />
        ) : (
          <Ionicons name="download-outline" size={17} color="#ffffff" />
        )}
        <Text style={st.saveBtnText}>
          {saving ? "جارٍ تجهيز البطاقة..." : "حفظ / مشاركة بطاقة ملخصي"}
        </Text>
      </Pressable>
      )}

      {statusMsg ? (
        <Text style={[st.toastText, { color: colors.accent }]}>{statusMsg}</Text>
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  toggleRow: {
    flexDirection: ROW_RTL,
    borderRadius: 14,
    borderWidth: 1,
    padding: 4,
    gap: 6,
  },
  toggleBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 9,
    borderRadius: 10,
  },
  toggleText: {
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
  },
  card: {
    borderRadius: 22,
    padding: 18,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(56,189,248,0.22)",
    gap: 14,
  },
  glowTopRight: {
    position: "absolute",
    top: -40,
    right: -40,
    width: 150,
    height: 150,
    borderRadius: 75,
    backgroundColor: "rgba(14,165,233,0.16)",
  },
  glowBottomLeft: {
    position: "absolute",
    bottom: -45,
    left: -35,
    width: 160,
    height: 160,
    borderRadius: 80,
    backgroundColor: "rgba(168,85,247,0.16)",
  },
  cardHeader: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: "rgba(56,189,248,0.5)",
  },
  avatarLetter: {
    color: "#ffffff",
    fontSize: 18,
    fontFamily: "Cairo_800ExtraBold",
  },
  userName: {
    color: "#f8fafc",
    fontSize: 14.5,
    fontFamily: "Cairo_800ExtraBold",
  },
  userHandle: {
    color: "#94a3b8",
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
  },
  brandTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: "rgba(14,165,233,0.16)",
    borderWidth: 1,
    borderColor: "rgba(56,189,248,0.32)",
  },
  brandTagText: {
    color: "#7dd3fc",
    fontSize: 9.5,
    fontWeight: "800",
    letterSpacing: 0.7,
  },
  personaBox: {
    backgroundColor: "rgba(255,255,255,0.05)",
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
    alignItems: "flex-end",
  },
  periodLabel: {
    color: "#38bdf8",
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
  },
  personaTitle: {
    color: "#ffffff",
    fontSize: 22,
    fontFamily: "Cairo_800ExtraBold",
    marginTop: 2,
    textAlign: "right",
  },
  personaSubtitle: {
    color: "#cbd5e1",
    fontSize: 12,
    fontFamily: "Cairo_600SemiBold",
    marginTop: 3,
    textAlign: "right",
  },
  statsGrid: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    gap: 8,
  },
  statTile: {
    width: "48.3%",
    backgroundColor: "rgba(15,23,42,0.72)",
    borderRadius: 14,
    paddingVertical: 11,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
    alignItems: "center",
    gap: 2,
  },
  statNum: {
    color: "#ffffff",
    fontSize: 21,
    fontFamily: "Cairo_800ExtraBold",
  },
  statLabel: {
    color: "#94a3b8",
    fontSize: 11,
    fontFamily: "Cairo_600SemiBold",
  },
  miniStrip: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    gap: 6,
    justifyContent: "flex-end",
  },
  miniChip: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 5,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  miniChipText: {
    color: "#e2e8f0",
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
  },
  sectionBlock: {
    gap: 8,
  },
  sectionTitle: {
    color: "#f1f5f9",
    fontSize: 13,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
  },
  genreName: {
    color: "#e2e8f0",
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
  },
  genrePct: {
    fontSize: 11.5,
    fontFamily: "Cairo_800ExtraBold",
  },
  barTrack: {
    height: 7,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.09)",
    overflow: "hidden",
  },
  barFill: {
    height: "100%",
    borderRadius: 999,
  },
  postersRow: {
    flexDirection: ROW_RTL,
    gap: 8,
  },
  posterCard: {
    flex: 1,
    gap: 4,
  },
  posterImg: {
    width: "100%",
    aspectRatio: 0.72,
    borderRadius: 10,
    backgroundColor: "#1e293b",
  },
  posterMetric: {
    position: "absolute",
    top: 5,
    left: 5,
    backgroundColor: "rgba(2,6,23,0.82)",
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  posterMetricText: {
    color: "#38bdf8",
    fontSize: 9,
    fontFamily: "Cairo_800ExtraBold",
  },
  posterTitle: {
    color: "#e2e8f0",
    fontSize: 10,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
  },
  emptyBanner: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    backgroundColor: "rgba(56,189,248,0.1)",
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: "rgba(56,189,248,0.2)",
  },
  emptyText: {
    flex: 1,
    color: "#cbd5e1",
    fontSize: 12,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
  },
  cardFooter: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.08)",
  },
  footerText: {
    color: "#64748b",
    fontSize: 10,
    fontWeight: "700",
  },
  saveBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: 14,
  },
  saveBtnText: {
    color: "#ffffff",
    fontSize: 14,
    fontFamily: "Cairo_800ExtraBold",
  },
  toastText: {
    textAlign: "center",
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
  },
});
