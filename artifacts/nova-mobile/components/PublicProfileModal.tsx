import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useColors } from "@/hooks/useColors";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { getPosterResizeMethod, upgradePosterUrl } from "@/utils/posterQualityLogic.mjs";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

interface PublicWorkItem {
  id: string;
  title: string;
  titleAr?: string;
  cover: string;
  mediaType: "anime" | "manga" | "manhwa" | "dubbed";
  score?: number | null;
  lastEpisode?: number;
  watchStatus?: string;
}

interface PublicCharItem {
  id: string;
  name: string;
  image: string;
  mediaTitle?: string;
}

interface PublicProfileData {
  id: string;
  displayName: string;
  username?: string | null;
  avatarUrl?: string | null;
  isPublic: boolean;
  rankBadge?: { title: string; icon?: string };
  stats?: {
    animeCount: number;
    episodesWatched: number;
    favoritesCount: number;
    mangaCount: number;
    completedCount: number;
  };
  top5Works?: PublicWorkItem[];
  top5Characters?: PublicCharItem[];
  favorites?: PublicWorkItem[];
  watched?: PublicWorkItem[];
}

interface Props {
  visible: boolean;
  userId: string | null;
  fallbackName?: string | null;
  fallbackAvatar?: string | null;
  onClose: () => void;
}

export function PublicProfileModal({
  visible,
  userId,
  fallbackName,
  fallbackAvatar,
  onClose,
}: Props) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const colors = useColors();
  const { tv: tvMode } = useTvMetrics();
  const [loading, setLoading] = useState(false);
  const [profile, setProfile] = useState<PublicProfileData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"favorites" | "watched">("favorites");

  useEffect(() => {
    if (!visible || !userId) return;
    let mounted = true;
    setLoading(true);
    setError(null);
    setProfile(null);

    secureFetch(`${getBaseUrl()}/api/users/${encodeURIComponent(userId)}/public-profile`)
      .then(async (r) => {
        if (!r.ok) throw new Error("load_failed");
        return r.json();
      })
      .then((d: any) => {
        if (!mounted) return;
        const p: PublicProfileData | null = d?.profile || null;
        setProfile(p);
        // Smart default tab: open "watched" automatically if favorites are empty and watched has items
        const favLen = p?.favorites?.length || 0;
        const watchedLen = p?.watched?.length || 0;
        setActiveTab(favLen === 0 && watchedLen > 0 ? "watched" : "favorites");
      })
      .catch(() => {
        if (mounted) setError("تعذّر تحميل الملف الشخصي");
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [visible, userId]);

  const openWork = (item: PublicWorkItem) => {
    onClose();
    if (item.mediaType === "manga" || item.mediaType === "manhwa") {
      router.push(`/manga/${encodeURIComponent(item.id)}` as any);
    } else if (/^\d+$/.test(String(item.id))) {
      router.push(`/anime/${item.id}` as any);
    } else {
      router.push({ pathname: "/(tabs)/search", params: { q: item.titleAr || item.title } } as any);
    }
  };

  const shownName = profile?.displayName || fallbackName || "مستخدم نوفا";
  const shownAvatar = profile?.avatarUrl || fallbackAvatar || null;
  const shownHandle = profile?.username ? `@${profile.username.replace(/^@/, "")}` : null;
  const bannerCover =
    profile?.top5Works?.[0]?.cover ||
    profile?.watched?.[0]?.cover ||
    profile?.favorites?.[0]?.cover ||
    null;
  const currentList = activeTab === "favorites" ? (profile?.favorites || []) : (profile?.watched || []);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View testID="nova-tv-modal-root" nativeID="nova-tv-modal-root" style={[st.container, { backgroundColor: colors.background }]}>
        {loading ? (
          <View style={[st.center, { paddingTop: insets.top }]}>
            <Pressable
              focusable={tvMode}
              hasTVPreferredFocus={tvMode}
              onPress={onClose}
              style={({ focused }) => [st.floatingClose, { top: Math.max(insets.top + 10, 20), backgroundColor: colors.surface, borderColor: colors.border }, tvMode && tvFocusStyle(focused)]}
            >
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </Pressable>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={[st.centerText, { color: colors.textSecondary }]}>
              جارٍ تحميل الملف الشخصي...
            </Text>
          </View>
        ) : error ? (
          <View style={[st.center, { paddingTop: insets.top }]}>
            <Pressable
              focusable={tvMode}
              hasTVPreferredFocus={tvMode}
              onPress={onClose}
              style={({ focused }) => [st.floatingClose, { top: Math.max(insets.top + 10, 20), backgroundColor: colors.surface, borderColor: colors.border }, tvMode && tvFocusStyle(focused)]}
            >
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </Pressable>
            <Ionicons name="person-circle-outline" size={48} color={colors.textMuted} />
            <Text style={[st.centerText, { color: colors.textSecondary }]}>{error}</Text>
          </View>
        ) : !profile ? null : (
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom + 36, 44) }}
          >
            {/* ── Dynamic Ambient Cover Banner ── */}
            <View style={[st.bannerWrap, { height: 158 + insets.top }]}>
              {bannerCover ? (
                <Image
                  source={{ uri: bannerCover }}
                  style={StyleSheet.absoluteFill}
                  blurRadius={14}
                />
              ) : (
                <LinearGradient
                  colors={["#0c2240", "#1b143b", "#09090b"]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={StyleSheet.absoluteFill}
                />
              )}
              <LinearGradient
                colors={["rgba(9,9,11,0.22)", "rgba(9,9,11,0.62)", colors.background]}
                style={StyleSheet.absoluteFill}
              />

              {/* Floating Top Bar over Banner */}
              <View style={[st.bannerTopBar, { paddingTop: Math.max(insets.top + 8, 16) }]}>
                <Pressable onPress={onClose} focusable={tvMode} hasTVPreferredFocus={tvMode} style={({ focused }) => [st.bannerCloseBtn, tvMode && tvFocusStyle(focused)]}>
                  <Ionicons name="close" size={20} color="#ffffff" />
                </Pressable>
                <View style={st.bannerTagPill}>
                  <Ionicons name="person-outline" size={12} color="#e2e8f0" />
                  <Text style={st.bannerTagText}>الملف الشخصي</Text>
                </View>
                <View style={{ width: 38 }} />
              </View>
            </View>

            {/* ── Overlapping Avatar & Identity ── */}
            <View style={st.identityWrap}>
              <View style={[st.avatarRing, { borderColor: colors.background, backgroundColor: colors.surface }]}>
                {shownAvatar ? (
                  <Image source={{ uri: shownAvatar }} style={st.heroAvatar} />
                ) : (
                  <LinearGradient colors={["#0ea5e9", "#6366f1"]} style={st.heroAvatar}>
                    <Text style={st.heroAvatarLetter}>{shownName.charAt(0).toUpperCase()}</Text>
                  </LinearGradient>
                )}
              </View>

              <Text style={[st.heroName, { color: colors.textPrimary }]}>{shownName}</Text>
              <View style={st.metaInlineRow}>
                {shownHandle ? (
                  <Text style={[st.heroHandle, { color: colors.textMuted }]}>{shownHandle}</Text>
                ) : null}
                {profile.isPublic && profile.rankBadge?.title ? (
                  <View style={[st.rankPill, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}>
                    <Ionicons name="ribbon" size={12} color={colors.accent} />
                    <Text style={[st.rankPillText, { color: colors.accent }]}>{profile.rankBadge.title}</Text>
                  </View>
                ) : null}
              </View>
            </View>

            <View style={{ paddingHorizontal: 16, gap: 16, marginTop: 14 }}>
              {/* ── Private Profile State ── */}
              {!profile.isPublic ? (
                <View style={[st.privateBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                  <View style={[st.privateIconWrap, { backgroundColor: colors.surfaceElevated }]}>
                    <Ionicons name="lock-closed-outline" size={28} color={colors.textMuted} />
                  </View>
                  <Text style={[st.privateTitle, { color: colors.textPrimary }]}>
                    هذا الملف الشخصي خاص
                  </Text>
                  <Text style={[st.privateSub, { color: colors.textSecondary }]}>
                    فضّل هذا المستخدم إخفاء مشاهداته ومفضلاته عن الآخرين.
                  </Text>
                </View>
              ) : (
                <>
                  {/* ── Unified Glass Stat Strip ── */}
                  {profile.stats ? (
                    <View style={[st.glassStatBar, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                      {[
                        { label: "حلقة", val: profile.stats.episodesWatched, icon: "play-circle" as const, col: "#38bdf8" },
                        { label: "أنمي", val: profile.stats.animeCount, icon: "tv" as const, col: "#a855f7" },
                        { label: "مفضلة", val: profile.stats.favoritesCount, icon: "heart" as const, col: "#fb7185" },
                        { label: "مكتمل", val: profile.stats.completedCount, icon: "checkmark-done-circle" as const, col: "#34d399" },
                      ].map((item, idx) => (
                        <React.Fragment key={item.label}>
                          {idx > 0 ? <View style={[st.statDivider, { backgroundColor: colors.border }]} /> : null}
                          <View style={st.statCell}>
                            <Ionicons name={item.icon} size={15} color={item.col} />
                            <Text style={[st.statVal, { color: colors.textPrimary }]}>{item.val}</Text>
                            <Text style={[st.statLbl, { color: colors.textMuted }]}>{item.label}</Text>
                          </View>
                        </React.Fragment>
                      ))}
                    </View>
                  ) : null}

                  {/* ── Top 5 Works Shelf ── */}
                  {profile.top5Works && profile.top5Works.length > 0 ? (
                    <View style={[st.sectionCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                      <View style={st.sectionHeaderRow}>
                        <Ionicons name="star" size={14} color="#fbbf24" />
                        <Text style={[st.sectionTitle, { color: colors.textPrimary }]}>
                          أفضل 5 أعمال لديه
                        </Text>
                      </View>
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
                        {profile.top5Works.map((w, idx) => (
                          <Pressable key={`t5w:${w.id}`} onPress={() => openWork(w)} focusable={tvMode} style={({ focused }) => [st.shelfWork, tvMode && { borderRadius: 12, padding: 2 }, tvMode && tvFocusStyle(focused)]}>
                            <View style={st.shelfPosterWrap}>
                              {w.cover ? (
                                <Image source={{ uri: upgradePosterUrl(w.cover, { tvMode }) }} style={st.shelfPoster} resizeMethod={getPosterResizeMethod(tvMode)} />
                              ) : (
                                <View style={[st.shelfPoster, { backgroundColor: colors.surfaceElevated }]} />
                              )}
                              <LinearGradient
                                colors={["transparent", "rgba(2,6,23,0.92)"]}
                                style={st.posterGrad}
                              />
                              <View style={st.shelfRank}><Text style={st.shelfRankText}>#{idx + 1}</Text></View>
                              <Text style={st.posterOverlayName} numberOfLines={2}>
                                {w.titleAr || w.title}
                              </Text>
                            </View>
                          </Pressable>
                        ))}
                      </ScrollView>
                    </View>
                  ) : null}

                  {/* ── Top 5 Characters Shelf ── */}
                  {profile.top5Characters && profile.top5Characters.length > 0 ? (
                    <View style={[st.sectionCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                      <View style={st.sectionHeaderRow}>
                        <Ionicons name="sparkles" size={14} color="#38bdf8" />
                        <Text style={[st.sectionTitle, { color: colors.textPrimary }]}>
                          أفضل 5 شخصيات
                        </Text>
                      </View>
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12 }}>
                        {profile.top5Characters.map((c, idx) => (
                          <View key={`t5c:${c.id}`} style={st.shelfChar}>
                            {c.image ? (
                              <Image source={{ uri: c.image }} style={st.charImg} />
                            ) : (
                              <View style={[st.charImg, { backgroundColor: colors.surfaceElevated, alignItems: "center", justifyContent: "center" }]}>
                                <Ionicons name="person" size={22} color={colors.textMuted} />
                              </View>
                            )}
                            <View style={st.shelfRank}><Text style={st.shelfRankText}>#{idx + 1}</Text></View>
                            <Text style={[st.shelfName, { color: colors.textPrimary }]} numberOfLines={2}>
                              {c.name}
                            </Text>
                          </View>
                        ))}
                      </ScrollView>
                    </View>
                  ) : null}

                  {/* ── Clean Underline Segmented Tabs ── */}
                  <View style={[st.tabBar, { borderBottomColor: colors.border }]}>
                    <Pressable
                      onPress={() => setActiveTab("watched")}
                      focusable={tvMode}
                      style={({ focused }) => [
                        st.tabBtn,
                        activeTab === "watched" && { borderBottomColor: colors.accent, borderBottomWidth: 2.5 },
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Ionicons
                        name="time-outline"
                        size={15}
                        color={activeTab === "watched" ? colors.accent : colors.textMuted}
                      />
                      <Text
                        style={[
                          st.tabText,
                          { color: activeTab === "watched" ? colors.accent : colors.textSecondary },
                        ]}
                      >
                        شاهدها مؤخراً ({profile.watched?.length || 0})
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={() => setActiveTab("favorites")}
                      focusable={tvMode}
                      style={({ focused }) => [
                        st.tabBtn,
                        activeTab === "favorites" && { borderBottomColor: colors.accent, borderBottomWidth: 2.5 },
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Ionicons
                        name="heart-outline"
                        size={15}
                        color={activeTab === "favorites" ? colors.accent : colors.textMuted}
                      />
                      <Text
                        style={[
                          st.tabText,
                          { color: activeTab === "favorites" ? colors.accent : colors.textSecondary },
                        ]}
                      >
                        المفضلة ({profile.favorites?.length || 0})
                      </Text>
                    </Pressable>
                  </View>

                  {/* ── Works Grid ── */}
                  {currentList.length === 0 ? (
                    <View style={[st.emptyBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                      <Ionicons
                        name={activeTab === "favorites" ? "heart-dislike-outline" : "film-outline"}
                        size={28}
                        color={colors.textMuted}
                      />
                      <Text style={[st.emptyText, { color: colors.textSecondary }]}>
                        {activeTab === "favorites"
                          ? "لم يضف هذا المستخدم أعمالاً للمفضلة بعد"
                          : "لا توجد مشاهدات مسجلة حالياً"}
                      </Text>
                    </View>
                  ) : (
                    <View style={st.grid}>
                      {currentList.map((item) => (
                        <Pressable
                          key={`${activeTab}:${item.mediaType}:${item.id}`}
                          onPress={() => openWork(item)}
                          focusable={tvMode}
                          style={({ focused }) => [st.gridCard, tvMode && { width: "18.5%", borderRadius: 12, padding: 3 }, tvMode && tvFocusStyle(focused)]}
                        >
                          <View style={st.gridPosterWrap}>
                            {item.cover ? (
                              <Image source={{ uri: upgradePosterUrl(item.cover, { tvMode }) }} style={st.gridPoster} resizeMethod={getPosterResizeMethod(tvMode)} />
                            ) : (
                              <View style={[st.gridPoster, { backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" }]}>
                                <Ionicons name="film-outline" size={20} color={colors.textMuted} />
                              </View>
                            )}
                            <LinearGradient
                              colors={["transparent", "rgba(2,6,23,0.92)"]}
                              style={st.posterGrad}
                            />
                            {item.lastEpisode ? (
                              <View style={st.epTag}>
                                <Text style={st.epTagText}>ح {item.lastEpisode}</Text>
                              </View>
                            ) : item.watchStatus === "completed" ? (
                              <View style={[st.epTag, { backgroundColor: "rgba(16,185,129,0.9)" }]}>
                                <Text style={[st.epTagText, { color: "#fff" }]}>مكتمل ✓</Text>
                              </View>
                            ) : null}
                            <Text style={st.posterOverlayName} numberOfLines={2}>
                              {item.titleAr || item.title}
                            </Text>
                          </View>
                        </Pressable>
                      ))}
                    </View>
                  )}
                </>
              )}
            </View>
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const st = StyleSheet.create({
  container: { flex: 1 },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  floatingClose: {
    position: "absolute",
    left: 16,
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  centerText: {
    fontSize: 13.5,
    fontFamily: "Cairo_600SemiBold",
  },
  bannerWrap: {
    width: "100%",
    overflow: "hidden",
    justifyContent: "flex-start",
  },
  bannerTopBar: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
  },
  bannerCloseBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: "rgba(9,9,11,0.58)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.16)",
    alignItems: "center",
    justifyContent: "center",
  },
  bannerTagPill: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 5,
    backgroundColor: "rgba(9,9,11,0.55)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  bannerTagText: {
    color: "#f1f5f9",
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
  },
  identityWrap: {
    alignItems: "center",
    marginTop: -48,
    paddingHorizontal: 16,
    gap: 4,
  },
  avatarRing: {
    width: 92,
    height: 92,
    borderRadius: 46,
    borderWidth: 4,
    padding: 2,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#0ea5e9",
    shadowOpacity: 0.3,
    shadowRadius: 12,
    elevation: 6,
  },
  heroAvatar: {
    width: "100%",
    height: "100%",
    borderRadius: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  heroAvatarLetter: {
    color: "#ffffff",
    fontSize: 32,
    fontFamily: "Cairo_800ExtraBold",
  },
  heroName: {
    fontSize: 20,
    fontFamily: "Cairo_800ExtraBold",
    marginTop: 4,
  },
  metaInlineRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    justifyContent: "center",
  },
  heroHandle: {
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
  },
  rankPill: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 2.5,
  },
  rankPillText: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
  },
  privateBox: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 28,
    alignItems: "center",
    gap: 8,
  },
  privateIconWrap: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  privateTitle: {
    fontSize: 16,
    fontFamily: "Cairo_800ExtraBold",
  },
  privateSub: {
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "center",
    lineHeight: 20,
  },
  glassStatBar: {
    flexDirection: ROW_RTL,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 12,
    alignItems: "center",
  },
  statCell: {
    flex: 1,
    alignItems: "center",
    gap: 2,
  },
  statDivider: {
    width: 1,
    height: 30,
    opacity: 0.7,
  },
  statVal: {
    fontSize: 17,
    fontFamily: "Cairo_800ExtraBold",
  },
  statLbl: {
    fontSize: 10.5,
    fontFamily: "Cairo_600SemiBold",
  },
  sectionCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
    gap: 10,
  },
  sectionHeaderRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
  },
  sectionTitle: {
    fontSize: 14,
    fontFamily: "Cairo_800ExtraBold",
  },
  shelfWork: {
    width: 96,
  },
  shelfPosterWrap: {
    width: 96,
    height: 138,
    borderRadius: 12,
    overflow: "hidden",
    backgroundColor: "#1e293b",
  },
  shelfPoster: {
    width: "100%",
    height: "100%",
  },
  posterGrad: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: "54%",
  },
  posterOverlayName: {
    position: "absolute",
    left: 6,
    right: 6,
    bottom: 6,
    color: "#ffffff",
    fontSize: 10.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
    lineHeight: 14,
  },
  shelfChar: {
    width: 78,
    alignItems: "center",
    gap: 4,
  },
  charImg: {
    width: 70,
    height: 70,
    borderRadius: 35,
    borderWidth: 1.5,
    borderColor: "rgba(56,189,248,0.45)",
  },
  shelfRank: {
    position: "absolute",
    top: 5,
    right: 5,
    backgroundColor: "rgba(2,6,23,0.85)",
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  shelfRankText: {
    color: "#fbbf24",
    fontSize: 9.5,
    fontWeight: "900",
  },
  shelfName: {
    fontSize: 10.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "center",
  },
  tabBar: {
    flexDirection: ROW_RTL,
    borderBottomWidth: 1,
  },
  tabBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 11,
  },
  tabText: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
  emptyBox: {
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 28,
    paddingHorizontal: 20,
    alignItems: "center",
    gap: 8,
  },
  emptyText: {
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "center",
  },
  grid: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    gap: 10,
  },
  gridCard: {
    width: "31%",
    marginBottom: 4,
  },
  gridPosterWrap: {
    width: "100%",
    aspectRatio: 0.68,
    borderRadius: 12,
    overflow: "hidden",
    backgroundColor: "#1e293b",
  },
  gridPoster: {
    width: "100%",
    height: "100%",
  },
  epTag: {
    position: "absolute",
    top: 6,
    left: 6,
    backgroundColor: "rgba(2,6,23,0.84)",
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  epTagText: {
    color: "#38bdf8",
    fontSize: 9.5,
    fontFamily: "Cairo_800ExtraBold",
  },
});
