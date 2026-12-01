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
import { TvPressable as Pressable } from "@/utils/tv";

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
        return r.json();
      })
      .then((d: any) => {
        if (!mounted) return;
        setProfile(d?.profile || null);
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
  const currentList = activeTab === "favorites" ? (profile?.favorites || []) : (profile?.watched || []);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[st.container, { backgroundColor: colors.background, paddingTop: Math.max(insets.top, 12) }]}>
        {/* Top Bar */}
        <View style={[st.topBar, { borderBottomColor: colors.border }]}>
          <Pressable
            onPress={onClose}
            style={[st.closeBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
          >
            <Ionicons name="close" size={20} color={colors.textPrimary} />
          </Pressable>
          <Text style={[st.topBarTitle, { color: colors.textPrimary }]}>الملف الشخصي</Text>
          <View style={{ width: 38 }} />
        </View>

        {loading ? (
          <View style={st.center}>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={[st.centerText, { color: colors.textSecondary }]}>
              جارٍ تحميل الملف الشخصي...
            </Text>
          </View>
        ) : error ? (
          <View style={st.center}>
            <Ionicons name="person-circle-outline" size={44} color={colors.textMuted} />
            <Text style={[st.centerText, { color: colors.textSecondary }]}>{error}</Text>
          </View>
        ) : !profile ? null : (
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: Math.max(insets.bottom + 32, 40), gap: 16 }}>
            {/* Profile Hero Card */}
            <LinearGradient
              colors={["#0c192d", "#111827"]}
              style={[st.heroCard, { borderColor: colors.border }]}
            >
              {shownAvatar ? (
                <Image source={{ uri: shownAvatar }} style={st.heroAvatar} />
              ) : (
                <LinearGradient colors={["#0ea5e9", "#6366f1"]} style={st.heroAvatar}>
                  <Text style={st.heroAvatarLetter}>{shownName.charAt(0).toUpperCase()}</Text>
                </LinearGradient>
              )}
              <Text style={st.heroName}>{shownName}</Text>
              {shownHandle ? <Text style={st.heroHandle}>{shownHandle}</Text> : null}

              {profile.isPublic && profile.rankBadge?.title ? (
                <View style={st.rankPill}>
                  <Ionicons name="ribbon" size={12} color="#38bdf8" />
                  <Text style={st.rankPillText}>{profile.rankBadge.title}</Text>
                </View>
              ) : null}
            </LinearGradient>

            {/* Private Profile Notice */}
            {!profile.isPublic ? (
              <View style={[st.privateBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <Ionicons name="lock-closed-outline" size={34} color={colors.textMuted} />
                <Text style={[st.privateTitle, { color: colors.textPrimary }]}>
                  ملف شخصي خاص
                </Text>
                <Text style={[st.privateSub, { color: colors.textSecondary }]}>
                  اختار هذا المستخدم إخفاء تفاصيل مشاهداته ومفضلاته عن الآخرين.
                </Text>
              </View>
            ) : (
              <>
                {/* Stats Strip */}
                {profile.stats ? (
                  <View style={st.statsRow}>
                    {[
                      { label: "حلقة", val: profile.stats.episodesWatched, icon: "play-circle-outline" as const, col: "#38bdf8" },
                      { label: "أنمي", val: profile.stats.animeCount, icon: "tv-outline" as const, col: "#a855f7" },
                      { label: "مفضلة", val: profile.stats.favoritesCount, icon: "heart-outline" as const, col: "#fb7185" },
                      { label: "مكتمل", val: profile.stats.completedCount, icon: "checkmark-done-outline" as const, col: "#34d399" },
                    ].map((item) => (
                      <View
                        key={item.label}
                        style={[st.statCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
                      >
                        <Ionicons name={item.icon} size={16} color={item.col} />
                        <Text style={[st.statVal, { color: colors.textPrimary }]}>{item.val}</Text>
                        <Text style={[st.statLbl, { color: colors.textMuted }]}>{item.label}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}

                {/* Top 5 Works Shelf (if pinned) */}
                {profile.top5Works && profile.top5Works.length > 0 ? (
                  <View style={[st.sectionCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <Text style={[st.sectionTitle, { color: colors.textPrimary }]}>
                      أفضل 5 أعمال ★
                    </Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
                      {profile.top5Works.map((w, idx) => (
                        <Pressable key={`t5w:${w.id}`} onPress={() => openWork(w)} style={st.shelfWork}>
                          {w.cover ? (
                            <Image source={{ uri: w.cover }} style={st.shelfPoster} />
                          ) : (
                            <View style={[st.shelfPoster, { backgroundColor: colors.surfaceElevated }]} />
                          )}
                          <View style={st.shelfRank}><Text style={st.shelfRankText}>#{idx + 1}</Text></View>
                          <Text style={[st.shelfName, { color: colors.textPrimary }]} numberOfLines={2}>
                            {w.titleAr || w.title}
                          </Text>
                        </Pressable>
                      ))}
                    </ScrollView>
                  </View>
                ) : null}

                {/* Top 5 Characters Shelf (if pinned) */}
                {profile.top5Characters && profile.top5Characters.length > 0 ? (
                  <View style={[st.sectionCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <Text style={[st.sectionTitle, { color: colors.textPrimary }]}>
                      أفضل 5 شخصيات
                    </Text>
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

                {/* Tabs: Favorites / Watched */}
                <View style={[st.tabBar, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                  <Pressable
                    onPress={() => setActiveTab("favorites")}
                    style={[st.tabBtn, activeTab === "favorites" && { backgroundColor: colors.accent }]}
                  >
                    <Text style={[st.tabText, { color: activeTab === "favorites" ? "#fff" : colors.textSecondary }]}>
                      المفضلة ({profile.favorites?.length || 0})
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setActiveTab("watched")}
                    style={[st.tabBtn, activeTab === "watched" && { backgroundColor: colors.accent }]}
                  >
                    <Text style={[st.tabText, { color: activeTab === "watched" ? "#fff" : colors.textSecondary }]}>
                      شاهدها مؤخراً ({profile.watched?.length || 0})
                    </Text>
                  </Pressable>
                </View>

                {currentList.length === 0 ? (
                  <View style={[st.emptyBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <Text style={[st.emptyText, { color: colors.textMuted }]}>
                      {activeTab === "favorites"
                        ? "لا توجد أعمال مفضلة معروضة حالياً"
                        : "لا توجد مشاهدات مسجلة حالياً"}
                    </Text>
                  </View>
                ) : (
                  <View style={st.grid}>
                    {currentList.map((item) => (
                      <Pressable
                        key={`${activeTab}:${item.mediaType}:${item.id}`}
                        onPress={() => openWork(item)}
                        style={st.gridCard}
                      >
                        <View style={st.gridPosterWrap}>
                          {item.cover ? (
                            <Image source={{ uri: item.cover }} style={st.gridPoster} />
                          ) : (
                            <View style={[st.gridPoster, { backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" }]}>
                              <Ionicons name="film-outline" size={20} color={colors.textMuted} />
                            </View>
                          )}
                          {item.lastEpisode ? (
                            <View style={st.epTag}>
                              <Text style={st.epTagText}>ح {item.lastEpisode}</Text>
                            </View>
                          ) : item.watchStatus === "completed" ? (
                            <View style={[st.epTag, { backgroundColor: "rgba(16,185,129,0.88)" }]}>
                              <Text style={[st.epTagText, { color: "#fff" }]}>مكتمل ✓</Text>
                            </View>
                          ) : null}
                        </View>
                        <Text style={[st.gridTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                          {item.titleAr || item.title}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                )}
              </>
            )}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const st = StyleSheet.create({
  container: { flex: 1 },
  topBar: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderBottomWidth: 1,
  },
  closeBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  topBarTitle: {
    fontSize: 16,
    fontFamily: "Cairo_800ExtraBold",
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  centerText: {
    fontSize: 13.5,
    fontFamily: "Cairo_600SemiBold",
  },
  heroCard: {
    borderRadius: 20,
    borderWidth: 1,
    paddingVertical: 20,
    paddingHorizontal: 16,
    alignItems: "center",
    gap: 6,
  },
  heroAvatar: {
    width: 78,
    height: 78,
    borderRadius: 39,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "rgba(56,189,248,0.5)",
  },
  heroAvatarLetter: {
    color: "#ffffff",
    fontSize: 30,
    fontFamily: "Cairo_800ExtraBold",
  },
  heroName: {
    color: "#ffffff",
    fontSize: 19,
    fontFamily: "Cairo_800ExtraBold",
    marginTop: 4,
  },
  heroHandle: {
    color: "#94a3b8",
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
  },
  rankPill: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 5,
    marginTop: 4,
    backgroundColor: "rgba(14,165,233,0.16)",
    borderColor: "rgba(56,189,248,0.35)",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  rankPillText: {
    color: "#7dd3fc",
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
  },
  privateBox: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 26,
    alignItems: "center",
    gap: 8,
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
  statsRow: {
    flexDirection: ROW_RTL,
    gap: 8,
  },
  statCard: {
    flex: 1,
    borderRadius: 14,
    borderWidth: 1,
    paddingVertical: 10,
    alignItems: "center",
    gap: 2,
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
  sectionTitle: {
    fontSize: 14,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
  },
  shelfWork: {
    width: 86,
    gap: 4,
  },
  shelfPoster: {
    width: 86,
    height: 122,
    borderRadius: 10,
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
    top: 4,
    right: 4,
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
    borderRadius: 13,
    borderWidth: 1,
    padding: 4,
    gap: 6,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 9,
    alignItems: "center",
  },
  tabText: {
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
  },
  emptyBox: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 24,
    alignItems: "center",
  },
  emptyText: {
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
  },
  grid: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    gap: 10,
  },
  gridCard: {
    width: "31%",
    gap: 4,
    marginBottom: 6,
  },
  gridPosterWrap: {
    width: "100%",
    aspectRatio: 0.7,
    borderRadius: 11,
    overflow: "hidden",
    backgroundColor: "#1e293b",
  },
  gridPoster: {
    width: "100%",
    height: "100%",
  },
  epTag: {
    position: "absolute",
    top: 5,
    left: 5,
    backgroundColor: "rgba(2,6,23,0.82)",
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  epTagText: {
    color: "#38bdf8",
    fontSize: 9,
    fontFamily: "Cairo_800ExtraBold",
  },
  gridTitle: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
    lineHeight: 15,
  },
});
