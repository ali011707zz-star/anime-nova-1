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
import { resolveProfileBannerSource } from "@/utils/profileBannerPresets";
import { ProfileShowcaseHeader } from "@/components/ProfileShowcaseHeader";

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
  bio?: string;
  country?: string;
  birthDate?: string;
  bannerPreset?: string;
  bannerUrl?: string | null;
  rankBadge?: { title: string; icon?: string };
  stats?: {
    animeCount: number;
    episodesWatched: number;
    moviesWatched?: number;
    favoritesCount: number;
    mangaCount: number;
    mangaChaptersRead?: number;
    completedCount: number;
    watchTime?: {
      months: number;
      days: number;
      hours: number;
      totalHours: number;
    };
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
    setActiveTab("favorites");

    secureFetch(`${getBaseUrl()}/api/users/${encodeURIComponent(userId)}/public-profile`)
      .then(async (r) => {
        if (!r.ok) throw new Error("load_failed");
        const d: any = await r.json();
        if (mounted) setProfile(d?.profile || null);
      })
      .catch(() => {
        if (mounted) setError("تعذّر تحميل الملف الشخصي حالياً");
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
  const fallbackCover =
    profile?.top5Works?.[0]?.cover ||
    profile?.favorites?.[0]?.cover ||
    profile?.watched?.[0]?.cover ||
    null;

  const bannerSource = resolveProfileBannerSource({
    bannerPreset: profile?.bannerPreset,
    bannerUrl: profile?.bannerUrl,
    fallbackCover,
  });

  const currentList = activeTab === "favorites" ? (profile?.favorites || []) : (profile?.watched || []);
  const watchTime = profile?.stats?.watchTime || { months: 0, days: 0, hours: 0, totalHours: 0 };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View
        testID="nova-tv-modal-root"
        nativeID="nova-tv-modal-root"
        style={[st.container, { backgroundColor: colors.background }]}
      >
        {loading ? (
          <View style={[st.center, { paddingTop: insets.top }]}>
            <Pressable
              focusable={tvMode}
              hasTVPreferredFocus={tvMode}
              onPress={onClose}
              style={({ focused }) => [
                st.floatingClose,
                { top: Math.max(insets.top + 10, 20), backgroundColor: colors.surface, borderColor: colors.border },
                tvMode && tvFocusStyle(focused),
              ]}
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
              style={({ focused }) => [
                st.floatingClose,
                { top: Math.max(insets.top + 10, 20), backgroundColor: colors.surface, borderColor: colors.border },
                tvMode && tvFocusStyle(focused),
              ]}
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
            <ProfileShowcaseHeader
              topInset={insets.top}
              onBack={onClose}
              backIcon="close"
              bannerSource={bannerSource}
              avatarUrl={shownAvatar}
              displayName={shownName}
              username={profile.username}
              rankTitle={profile.isPublic ? profile.rankBadge?.title : null}
              bio={profile.bio}
              country={profile.country}
              birthDate={profile.birthDate}
              showPrivateStats={profile.isPublic}
              watchTime={watchTime}
              episodesWatched={profile.stats?.episodesWatched ?? 0}
              moviesWatched={profile.stats?.moviesWatched ?? 0}
              mangaChaptersRead={profile.stats?.mangaChaptersRead ?? 0}
              mangaCount={profile.stats?.mangaCount ?? 0}
              favoritesCount={profile.stats?.favoritesCount ?? (profile.favorites?.length || 0)}
              tvMode={tvMode}
            />

            <View style={{ paddingHorizontal: 16, gap: 16, marginTop: 18 }}>
              {!profile.isPublic ? (
                <View style={[st.privateBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <View style={[st.privateIconWrap, { backgroundColor: colors.surfaceElevated }]}>
                    <Ionicons name="lock-closed-outline" size={28} color={colors.textMuted} />
                  </View>
                  <Text style={[st.privateTitle, { color: colors.textPrimary }]}>
                    هذا الملف الشخصي خاص
                  </Text>
                  <Text style={[st.privateSub, { color: colors.textSecondary }]}>
                    فضّل هذا المستخدم إخفاء نبذته ومشاهداته ومفضلاته عن الآخرين.
                  </Text>
                </View>
              ) : (
                <>
                  {/* ── Top 5 Works Shelf ── */}
                  {profile.top5Works && profile.top5Works.length > 0 ? (
                    <View style={[st.sectionCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                      <View style={st.sectionHeaderRow}>
                        <Ionicons name="star" size={14} color="#D4AF37" />
                        <Text style={[st.sectionTitle, { color: colors.textPrimary }]}>
                          أفضل 5 أعمال
                        </Text>
                      </View>
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
                        {profile.top5Works.map((w, idx) => (
                          <Pressable
                            key={`t5w:${w.mediaType}:${w.id}`}
                            onPress={() => openWork(w)}
                            focusable={tvMode}
                            style={({ focused }) => [st.shelfWork, tvMode && tvFocusStyle(focused)]}
                          >
                            <View style={st.shelfPosterWrap}>
                              {w.cover ? (
                                <Image
                                  source={{ uri: upgradePosterUrl(w.cover, { tvMode }) }}
                                  style={st.shelfPoster}
                                  resizeMethod={getPosterResizeMethod(tvMode)}
                                />
                              ) : (
                                <View style={[st.shelfPoster, { backgroundColor: colors.surfaceElevated, alignItems: "center", justifyContent: "center" }]}>
                                  <Ionicons name="film-outline" size={22} color={colors.textMuted} />
                                </View>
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
                    <View style={[st.sectionCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                      <View style={st.sectionHeaderRow}>
                        <Ionicons name="sparkles" size={14} color="#E4E6EB" />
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

                  {/* ── Clean Segmented Cinema Pill Tabs ── */}
                  <View style={[st.tabBar, { backgroundColor: colors.card, borderColor: colors.border }]}>
                    <Pressable
                      onPress={() => setActiveTab("favorites")}
                      focusable={tvMode}
                      style={({ focused }) => [
                        st.tabBtn,
                        activeTab === "favorites" && { backgroundColor: colors.button },
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Ionicons
                        name={activeTab === "favorites" ? "heart" : "heart-outline"}
                        size={15}
                        color={activeTab === "favorites" ? colors.buttonText : colors.textSecondary}
                      />
                      <Text
                        style={[
                          st.tabText,
                          { color: activeTab === "favorites" ? colors.buttonText : colors.textSecondary },
                        ]}
                      >
                        المفضلة ({profile.favorites?.length || 0})
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={() => setActiveTab("watched")}
                      focusable={tvMode}
                      style={({ focused }) => [
                        st.tabBtn,
                        activeTab === "watched" && { backgroundColor: colors.button },
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Ionicons
                        name={activeTab === "watched" ? "time" : "time-outline"}
                        size={15}
                        color={activeTab === "watched" ? colors.buttonText : colors.textSecondary}
                      />
                      <Text
                        style={[
                          st.tabText,
                          { color: activeTab === "watched" ? colors.buttonText : colors.textSecondary },
                        ]}
                      >
                        شاهدها مؤخراً ({profile.watched?.length || 0})
                      </Text>
                    </Pressable>
                  </View>

                  {/* ── Works Grid ── */}
                  {currentList.length === 0 ? (
                    <View style={[st.emptyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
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
                          style={({ focused }) => [
                            st.gridCard,
                            tvMode && { width: "18.5%", borderRadius: 12, padding: 3 },
                            tvMode && tvFocusStyle(focused),
                          ]}
                        >
                          <View style={st.gridPosterWrap}>
                            {item.cover ? (
                              <Image
                                source={{ uri: upgradePosterUrl(item.cover, { tvMode }) }}
                                style={st.gridPoster}
                                resizeMethod={getPosterResizeMethod(tvMode)}
                              />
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
  privateBox: {
    borderRadius: 20,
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
  sectionCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  sectionHeaderRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
  },
  sectionTitle: {
    fontSize: 14.5,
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
    backgroundColor: "#14161D",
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
    borderColor: "rgba(255,255,255,0.45)",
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
    color: "#D4AF37",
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
    borderRadius: 14,
    borderWidth: 1,
    padding: 4,
    gap: 4,
  },
  tabBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: 11,
  },
  tabText: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
  emptyBox: {
    borderRadius: 18,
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
    borderRadius: 14,
    overflow: "hidden",
    backgroundColor: "#14161D",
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
    color: "#E4E6EB",
    fontSize: 9.5,
    fontFamily: "Cairo_800ExtraBold",
  },
});
