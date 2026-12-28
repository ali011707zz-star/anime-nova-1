import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useApp } from "@/context/AppContext";
import { useColors } from "@/hooks/useColors";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { getPosterResizeMethod, upgradePosterUrl } from "@/utils/posterQualityLogic.mjs";
import { resolveProfileBannerSource } from "@/utils/profileBannerPresets";
import { ProfileShowcaseHeader } from "@/components/ProfileShowcaseHeader";
function formatRelativeCommentTime(value: string | number): string {
  const raw = typeof value === "number" || /^\d+$/.test(String(value)) ? Number(value) : new Date(value).getTime();
  const timestamp = raw > 0 && raw < 10_000_000_000 ? raw * 1000 : raw;
  const diff = Math.max(0, Date.now() - timestamp);
  const s = Math.floor(diff / 1000);
  if (s < 60) return "الآن";
  const m = Math.floor(s / 60);
  if (m < 60) return `منذ ${m} د`;
  const h = Math.floor(m / 60);
  if (h < 24) return `منذ ${h} س`;
  const d = Math.floor(h / 24);
  if (d < 30) return `منذ ${d} ي`;
  return `منذ ${Math.floor(d / 30)} ش`;
}

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";
const CRIMSON = "#f43f5e";
const CRIMSON_DEEP = "#e11d48";
const CRIMSON_SOFT = "#fda4af";

interface PublicWorkItem {
  id: string;
  numericId?: string;
  title: string;
  titleAr?: string;
  cover: string;
  mediaType: "anime" | "manga" | "manhwa" | "dubbed" | "movie" | "series" | "animation" | "drama";
  score?: number | null;
  lastEpisode?: number;
  watchStatus?: string;
  year?: number | null;
  route?: string;
}

interface PublicCharItem {
  id: string;
  name: string;
  image: string;
  mediaTitle?: string;
}

interface PublicCommentItem {
  id: string;
  userId: string;
  username: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  animeId?: number | null;
  tmdbId?: string | null;
  animeType?: string;
  animeTitle?: string | null;
  episodeNumber?: number | null;
  text: string;
  likes: number;
  replyCount?: number;
  liked?: boolean;
  createdAt: string;
  replyToUsername?: string | null;
}

interface PublicProfileData {
  id: string;
  displayName: string;
  username?: string | null;
  avatarUrl?: string | null;
  isPublic: boolean;
  showFavorites?: boolean;
  showWatched?: boolean;
  showComments?: boolean;
  joinedAt?: string | null;
  commentsCount?: number;
  sharedCount?: number;
  sharedFavorites?: PublicWorkItem[];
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

function getMediaSubtitle(item: PublicWorkItem): string {
  const typeMap: Record<string, string> = {
    manga: "مانجا",
    manhwa: "مانهوا",
    movie: "فيلم",
    dubbed: "مدبلج",
    animation: "كرتون",
    series: "مسلسل",
    anime: "مسلسل",
  };
  const typeLabel = typeMap[item.mediaType] || "مسلسل";
  if (item.watchStatus === "completed") return `${typeLabel} · مكتمل`;
  if (item.watchStatus === "watching") return `${typeLabel} · يشاهده`;
  if (item.watchStatus === "plan_to_watch") return `${typeLabel} · لاحقاً`;
  return typeLabel;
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
  const [viewMode, setViewMode] = useState<"main" | "favorites" | "comments">("main");

  // Full Favorites search + filter
  const [favQuery, setFavQuery] = useState("");
  const [favFilter, setFavFilter] = useState<"all" | "anime" | "movie" | "manga">("all");

  // Member Comments state
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [comments, setComments] = useState<PublicCommentItem[]>([]);
  const [commentsSort, setCommentsSort] = useState<"newest" | "popular">("newest");
  const [commentsPrivate, setCommentsPrivate] = useState(false);
  const [reportedIds, setReportedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!visible || !userId) return;
    let mounted = true;
    setLoading(true);
    setError(null);
    setProfile(null);
    setActiveTab("favorites");
    setViewMode("main");
    setFavQuery("");
    setFavFilter("all");
    setComments([]);
    setCommentsSort("newest");
    setCommentsPrivate(false);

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

  const loadMemberComments = useCallback(
    async (sort: "newest" | "popular") => {
      if (!userId) return;
      setCommentsLoading(true);
      try {
        const res = await secureFetch(
          `${getBaseUrl()}/api/users/${encodeURIComponent(userId)}/comments?sort=${sort}&limit=60`,
        );
        if (res.ok) {
          const data: any = await res.json();
          setComments(Array.isArray(data?.comments) ? data.comments : []);
          setCommentsPrivate(Boolean(data?.isPrivate));
        }
      } catch {
        setComments([]);
      } finally {
        setCommentsLoading(false);
      }
    },
    [userId],
  );

  useEffect(() => {
    if (visible && viewMode === "comments") {
      void loadMemberComments(commentsSort);
    }
  }, [visible, viewMode, commentsSort, loadMemberComments]);

  const handleCloseOrBack = () => {
    if (viewMode !== "main") {
      setViewMode("main");
      return;
    }
    onClose();
  };

  const openWork = (item: PublicWorkItem) => {
    onClose();
    if (item.route) {
      router.push(item.route as any);
      return;
    }
    if (item.mediaType === "animation") {
      const [type, id] = String(item.id).split(":");
      router.push(`/animation/${type === "movie" ? "movie" : "tv"}/${id || item.id}` as any);
      return;
    }
    if (item.mediaType === "drama") {
      router.push({ pathname: "/stardima-title" as any, params: { providerTitleId: item.id } });
      return;
    }
    const [type, id] = String(item.id).split(":");
    if (/^\d+$/.test(String(id || item.id))) {
      router.push({
        pathname: "/film/[id]" as any,
        params: { id: id || item.id, type: type === "movie" ? "movie" : "tv", title: item.titleAr || item.title },
      });
    } else {
      router.push({ pathname: "/(tabs)/search", params: { q: item.titleAr || item.title } } as any);
    }
  };

  const openCommentTarget = (c: PublicCommentItem) => {
    onClose();
    if (c.animeType === "community" && !c.animeId && !c.tmdbId) {
      router.push("/comments?mode=community" as any);
      return;
    }
    if (c.animeId) {
      if (c.episodeNumber != null && c.episodeNumber > 0) {
        router.push({
          pathname: "/comments",
          params: {
            animeId: String(c.animeId),
            ep: String(c.episodeNumber),
            title: c.animeTitle || "التعليقات",
            highlightId: c.id,
          },
        } as any);
      } else {
        router.push({ pathname: "/comments", params: { animeId: String(c.animeId), title: c.animeTitle || "التعليقات", highlightId: c.id } } as any);
      }
      return;
    }
    router.push("/comments?mode=community" as any);
  };

  const reportMemberComment = async (commentId: string) => {
    if (reportedIds.has(commentId)) return;
    try {
      const res = await secureFetch(`${getBaseUrl()}/api/comments/${encodeURIComponent(commentId)}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "محتوى مخالف" }),
      });
      if (res.ok) {
        setReportedIds((prev) => {
          const ns = new Set(prev);
          ns.add(commentId);
          return ns;
        });
      }
    } catch {}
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

  const favoritesList = useMemo(() => profile?.favorites || [], [profile?.favorites]);
  const watchedList = useMemo(() => profile?.watched || [], [profile?.watched]);
  const showFavs = profile?.showFavorites !== false;
  const showWatched = profile?.showWatched !== false;
  const showComments = profile?.showComments !== false;

  const filteredFavorites = useMemo(() => {
    const q = favQuery.trim().toLowerCase();
    return favoritesList.filter((item) => {
      if (favFilter === "manga" && item.mediaType !== "manga" && item.mediaType !== "manhwa") return false;
      if (favFilter === "movie" && item.mediaType !== "movie") return false;
      if (
        favFilter === "anime" &&
        (item.mediaType === "manga" || item.mediaType === "manhwa" || item.mediaType === "movie")
      ) {
        return false;
      }
      if (!q) return true;
      return (
        String(item.title || "").toLowerCase().includes(q) ||
        String(item.titleAr || "").toLowerCase().includes(q)
      );
    });
  }, [favoritesList, favFilter, favQuery]);

  const previewList = activeTab === "favorites" ? favoritesList.slice(0, 6) : watchedList.slice(0, 6);
  const watchTime = profile?.stats?.watchTime || { months: 0, days: 0, hours: 0, totalHours: 0 };

  const renderWorkCard = (item: PublicWorkItem, keyPrefix: string, isFullGrid = false) => (
    <Pressable
      key={`${keyPrefix}:${item.mediaType}:${item.id}`}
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
        {item.lastEpisode ? (
          <View style={st.epTag}>
            <Text style={st.epTagText}>ح {item.lastEpisode}</Text>
          </View>
        ) : item.year ? (
          <View style={st.yearBadge}>
            <Text style={st.yearBadgeText}>{item.year}</Text>
          </View>
        ) : item.watchStatus === "completed" ? (
          <View style={[st.epTag, { backgroundColor: "rgba(16,185,129,0.9)" }]}>
            <Text style={[st.epTagText, { color: "#fff" }]}>مكتمل ✓</Text>
          </View>
        ) : null}
      </View>
      <Text style={[st.posterBelowName, { color: colors.textPrimary }]} numberOfLines={1}>
        {item.titleAr || item.title}
      </Text>
      <Text
        style={[
          st.posterMetaSub,
          { color: item.watchStatus === "completed" ? "#34d399" : CRIMSON_SOFT },
        ]}
        numberOfLines={1}
      >
        {getMediaSubtitle(item)}
      </Text>
    </Pressable>
  );

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={handleCloseOrBack}>
      <View
        testID="nova-tv-modal-root"
        nativeID="nova-tv-modal-root"
        style={[st.container, { backgroundColor: colors.background }]}
      >
        {loading ? (
          <View style={[st.center, { paddingTop: insets.top }]}>
            <Pressable
              onPress={onClose}
              focusable={tvMode}
              hasTVPreferredFocus={tvMode}
              style={({ focused }) => [
                st.floatingClose,
                { top: insets.top + 10, backgroundColor: colors.card, borderColor: colors.border },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </Pressable>
            <ActivityIndicator size="large" color={CRIMSON} />
            <Text style={[st.centerText, { color: colors.textSecondary }]}>جارٍ تحميل الملف...</Text>
          </View>
        ) : error || !profile ? (
          <View style={[st.center, { paddingTop: insets.top }]}>
            <Pressable
              onPress={onClose}
              focusable={tvMode}
              hasTVPreferredFocus={tvMode}
              style={({ focused }) => [
                st.floatingClose,
                { top: insets.top + 10, backgroundColor: colors.card, borderColor: colors.border },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </Pressable>
            <Ionicons name="person-circle-outline" size={48} color={colors.textMuted} />
            <Text style={[st.centerText, { color: colors.textSecondary }]}>{error || "المستخدم غير متاح"}</Text>
          </View>
        ) : viewMode === "favorites" ? (
          /* ── Full Favorites Screen (3-col + Search + Filter) ── */
          <View style={{ flex: 1 }}>
            <View
              style={[
                st.subHeader,
                {
                  paddingTop: insets.top + 10,
                  backgroundColor: colors.card,
                  borderBottomColor: colors.border,
                },
              ]}
            >
              <Pressable
                onPress={() => setViewMode("main")}
                style={st.subHeaderBtn}
                accessibilityLabel="رجوع"
              >
                <Ionicons name="arrow-forward" size={21} color={colors.textPrimary} />
              </Pressable>
              <Text style={[st.subHeaderTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                المفضلة ({favoritesList.length})
              </Text>
              <View style={st.subHeaderBtn} />
            </View>

            <View style={{ paddingHorizontal: 14, paddingTop: 12, gap: 10 }}>
              <View style={[st.searchBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Ionicons name="search" size={17} color={colors.textMuted} />
                <TextInput
                  value={favQuery}
                  onChangeText={setFavQuery}
                  placeholder="ابحث داخل مفضلة العضو..."
                  placeholderTextColor={colors.textMuted}
                  style={[st.searchInput, { color: colors.textPrimary }]}
                />
                {favQuery ? (
                  <Pressable onPress={() => setFavQuery("")}>
                    <Ionicons name="close-circle" size={17} color={colors.textMuted} />
                  </Pressable>
                ) : null}
              </View>

              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {(
                  [
                    { key: "all", label: "الكل" },
                    { key: "anime", label: "أنمي" },
                    { key: "movie", label: "أفلام" },
                    { key: "manga", label: "مانجا" },
                  ] as const
                ).map((chip) => {
                  const active = favFilter === chip.key;
                  return (
                    <Pressable
                      key={chip.key}
                      onPress={() => setFavFilter(chip.key)}
                      style={[
                        st.filterChip,
                        {
                          backgroundColor: active ? CRIMSON_DEEP : colors.card,
                          borderColor: active ? CRIMSON : colors.border,
                        },
                      ]}
                    >
                      <Text style={[st.filterChipText, { color: active ? "#fff" : colors.textSecondary }]}>
                        {chip.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{
                paddingHorizontal: 14,
                paddingTop: 14,
                paddingBottom: Math.max(insets.bottom + 24, 34),
              }}
            >
              {filteredFavorites.length === 0 ? (
                <View style={[st.emptyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <Ionicons name="search-outline" size={28} color={colors.textMuted} />
                  <Text style={[st.emptyText, { color: colors.textSecondary }]}>
                    لا توجد نتائج مطابقة
                  </Text>
                </View>
              ) : (
                <View style={st.grid}>
                  {filteredFavorites.map((item) => renderWorkCard(item, "fullfav", true))}
                </View>
              )}
            </ScrollView>
          </View>
        ) : viewMode === "comments" ? (
          /* ── Full Member Comments Screen ── */
          <View style={{ flex: 1 }}>
            <View
              style={[
                st.subHeader,
                {
                  paddingTop: insets.top + 10,
                  backgroundColor: colors.card,
                  borderBottomColor: colors.border,
                },
              ]}
            >
              <Pressable
                onPress={() => setViewMode("main")}
                style={st.subHeaderBtn}
                accessibilityLabel="رجوع"
              >
                <Ionicons name="arrow-forward" size={21} color={colors.textPrimary} />
              </Pressable>
              <Text style={[st.subHeaderTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                تعليقات {shownName}
              </Text>
              <Pressable
                onPress={() => setCommentsSort((prev) => (prev === "newest" ? "popular" : "newest"))}
                style={st.sortPillBtn}
              >
                <Ionicons name="filter" size={14} color={CRIMSON_SOFT} />
                <Text style={st.sortPillText}>
                  {commentsSort === "newest" ? "الأحدث" : "الأكثر"}
                </Text>
              </Pressable>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{
                padding: 14,
                gap: 10,
                paddingBottom: Math.max(insets.bottom + 24, 34),
              }}
            >
              {commentsLoading ? (
                <View style={[st.emptyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <ActivityIndicator color={CRIMSON} />
                  <Text style={[st.emptyText, { color: colors.textSecondary }]}>جارٍ تحميل التعليقات...</Text>
                </View>
              ) : commentsPrivate ? (
                <View style={[st.privateBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <View style={[st.privateIconWrap, { backgroundColor: "rgba(244,63,94,0.12)" }]}>
                    <Ionicons name="lock-closed" size={26} color={CRIMSON} />
                  </View>
                  <Text style={[st.privateTitle, { color: colors.textPrimary }]}>التعليقات خاصة</Text>
                  <Text style={[st.privateSub, { color: colors.textSecondary }]}>
                    أخفى صاحب الحساب قائمة تعليقاته في ملفه العام
                  </Text>
                </View>
              ) : comments.length === 0 ? (
                <View style={[st.emptyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <Ionicons name="chatbubbles-outline" size={28} color={colors.textMuted} />
                  <Text style={[st.emptyText, { color: colors.textSecondary }]}>
                    لا توجد تعليقات لهذا العضو بعد
                  </Text>
                </View>
              ) : (
                comments.map((c) => (
                  <View
                    key={c.id}
                    style={[st.commentCard, { backgroundColor: colors.card, borderColor: colors.border }]}
                  >
                    <View style={st.commentHead}>
                      <Pressable onPress={() => void reportMemberComment(c.id)} hitSlop={8}>
                        <Ionicons
                          name={reportedIds.has(c.id) ? "flag" : "flag-outline"}
                          size={15}
                          color={reportedIds.has(c.id) ? CRIMSON : colors.textMuted}
                        />
                      </Pressable>
                      <View style={st.commentAuthorWrap}>
                        <View style={{ alignItems: "flex-end" }}>
                          <Text style={[st.commentAuthor, { color: colors.textPrimary }]} numberOfLines={1}>
                            {c.displayName || c.username}
                          </Text>
                          <Text style={[st.commentTime, { color: colors.textMuted }]}>
                            {formatRelativeCommentTime(c.createdAt)}
                          </Text>
                        </View>
                        {c.avatarUrl || shownAvatar ? (
                          <Image source={{ uri: (c.avatarUrl || shownAvatar) as string }} style={st.commentAvatar} />
                        ) : (
                          <View style={[st.commentAvatar, { backgroundColor: colors.surfaceElevated, alignItems: "center", justifyContent: "center" }]}>
                            <Ionicons name="person" size={14} color={colors.textMuted} />
                          </View>
                        )}
                      </View>
                    </View>

                    <Text style={[st.commentBody, { color: colors.textPrimary }]}>{c.text}</Text>

                    {(c.animeTitle || c.animeId || c.episodeNumber != null || c.animeType === "community") ? (
                      <View style={st.commentTagsRow}>
                        <Pressable onPress={() => openCommentTarget(c)} style={st.commentTagPill}>
                          <Text style={st.commentTagText} numberOfLines={1}>
                            {c.animeType === "community" && !c.animeId
                              ? "المجتمع #"
                              : `${c.animeTitle || `عمل #${c.animeId || ""}`} #`}
                          </Text>
                        </Pressable>
                        {c.episodeNumber != null && c.episodeNumber > 0 ? (
                          <Pressable onPress={() => openCommentTarget(c)} style={st.commentTagPill}>
                            <Text style={st.commentTagText}># الحلقة {c.episodeNumber}</Text>
                          </Pressable>
                        ) : null}
                      </View>
                    ) : null}

                    <View style={[st.commentFoot, { borderTopColor: colors.border }]}>
                      <View style={st.commentStat}>
                        <Text style={[st.commentStatText, { color: colors.textSecondary }]}>
                          {c.replyCount || 0}
                        </Text>
                        <Ionicons name="chatbubble-outline" size={14} color={colors.textMuted} />
                      </View>
                      <View style={st.commentFootDivider} />
                      <View style={st.commentStat}>
                        <Text style={[st.commentStatText, { color: c.liked ? CRIMSON : colors.textSecondary }]}>
                          {c.likes || 0}
                        </Text>
                        <Ionicons
                          name={c.liked ? "heart" : "heart-outline"}
                          size={15}
                          color={c.liked ? CRIMSON : colors.textMuted}
                        />
                      </View>
                    </View>
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        ) : (
          /* ── Main Public Profile View ── */
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom + 28, 36) }}
          >
            <ProfileShowcaseHeader
              topInset={insets.top}
              onBack={onClose}
              backIcon="close"
              bannerSource={bannerSource}
              avatarUrl={shownAvatar}
              displayName={shownName}
              username={profile.username}
              rankTitle={profile.rankBadge?.title}
              bio={profile.bio}
              country={profile.country}
              birthDate={profile.birthDate}
              joinedAt={profile.joinedAt}
              isOwnProfile={false}
              showPrivateStats={profile.isPublic}
              watchTime={watchTime}
              episodesWatched={profile.stats?.episodesWatched || 0}
              moviesWatched={profile.stats?.moviesWatched || 0}
              worksCount={showFavs ? (profile.stats?.favoritesCount || favoritesList.length) : 0}
              animationCount={profile.stats?.mangaCount || 0}
              tvMode={tvMode}
            />

            <View style={{ paddingHorizontal: 16, gap: 14, marginTop: 14 }}>
              {!profile.isPublic ? (
                <View style={[st.privateBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <View style={[st.privateIconWrap, { backgroundColor: "rgba(244,63,94,0.12)" }]}>
                    <Ionicons name="lock-closed" size={28} color={CRIMSON} />
                  </View>
                  <Text style={[st.privateTitle, { color: colors.textPrimary }]}>
                    هذا الملف الشخصي خاص
                  </Text>
                  <Text style={[st.privateSub, { color: colors.textSecondary }]}>
                    اختار صاحب الحساب إخفاء قائمة مفضلاته ومشاهداته عن الآخرين
                  </Text>
                </View>
              ) : (
                <>
                  {/* ── Shared Taste Strip (Anime NOVA signature feature!) ── */}
                  {profile.sharedCount && profile.sharedCount > 0 && profile.sharedFavorites?.length ? (
                    <View style={st.sharedCard}>
                      <View style={st.sharedHeader}>
                        <Text style={st.sharedTitle}>
                          بينكما {profile.sharedCount} {profile.sharedCount === 1 ? "عمل مشترك" : "أعمال مشتركة"} في المفضلة
                        </Text>
                        <View style={st.sharedIconWrap}>
                          <Ionicons name="heart" size={14} color={CRIMSON} />
                        </View>
                      </View>
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                        {profile.sharedFavorites.map((sw) => (
                          <Pressable key={`sh:${sw.id}`} onPress={() => openWork(sw)} style={st.sharedItem}>
                            {sw.cover ? (
                              <Image source={{ uri: upgradePosterUrl(sw.cover, { tvMode }) }} style={st.sharedPoster} />
                            ) : (
                              <View style={[st.sharedPoster, { backgroundColor: colors.surfaceElevated }]} />
                            )}
                          </Pressable>
                        ))}
                      </ScrollView>
                    </View>
                  ) : null}

                  {/* ── Top 5 Works Shelf ── */}
                  {profile.top5Works && profile.top5Works.length > 0 ? (
                    <View style={[st.sectionCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                      <View style={st.sectionHeaderRow}>
                        <Ionicons name="trophy" size={14} color={CRIMSON} />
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
                              <View style={st.shelfRank}><Text style={st.shelfRankText}>#{idx + 1}</Text></View>
                            </View>
                            <Text style={[st.posterBelowName, { color: colors.textPrimary }]} numberOfLines={2}>
                              {w.titleAr || w.title}
                            </Text>
                          </Pressable>
                        ))}
                      </ScrollView>
                    </View>
                  ) : null}

                  {/* ── Top 5 Characters Shelf ── */}
                  {profile.top5Characters && profile.top5Characters.length > 0 ? (
                    <View style={[st.sectionCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                      <View style={st.sectionHeaderRow}>
                        <Ionicons name="sparkles" size={14} color={CRIMSON_SOFT} />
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

                  {/* ── Member Comments Row (respects showComments) ── */}
                  <Pressable
                    disabled={!showComments}
                    onPress={() => setViewMode("comments")}
                    style={({ pressed }) => [
                      st.commentsRowCard,
                      { backgroundColor: colors.card, borderColor: colors.border },
                      pressed && showComments && { opacity: 0.85 },
                    ]}
                  >
                    <View style={st.commentsRowLeft}>
                      {showComments ? (
                        <>
                          <Ionicons name="chevron-back" size={17} color={colors.textMuted} />
                          <View style={st.commentsCountPill}>
                            <Text style={st.commentsCountText}>{profile.commentsCount || 0}</Text>
                          </View>
                        </>
                      ) : (
                        <View style={st.lockSmallPill}>
                          <Ionicons name="lock-closed" size={13} color={CRIMSON} />
                        </View>
                      )}
                    </View>
                    <View style={st.commentsRowRight}>
                      <View style={{ alignItems: "flex-end" }}>
                        <Text style={[st.commentsRowTitle, { color: colors.textPrimary }]}>التعليقات</Text>
                        <Text style={[st.commentsRowSub, { color: colors.textMuted }]}>
                          {showComments ? "عرض تعليقات العضو والردود" : "هذه القائمة خاصة بصاحب الحساب"}
                        </Text>
                      </View>
                      <View style={[st.commentsRowIcon, { backgroundColor: "rgba(244,63,94,0.12)" }]}>
                        <Ionicons name="chatbubbles-outline" size={18} color={CRIMSON} />
                      </View>
                    </View>
                  </Pressable>

                  {/* ── Clean Segmented Cinema Pill Tabs ── */}
                  <View style={[st.tabBar, { backgroundColor: colors.card, borderColor: colors.border }]}>
                    <Pressable
                      onPress={() => setActiveTab("favorites")}
                      focusable={tvMode}
                      style={({ focused }) => [
                        st.tabBtn,
                        activeTab === "favorites" && { backgroundColor: CRIMSON_DEEP },
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Ionicons
                        name={activeTab === "favorites" ? "heart" : "heart-outline"}
                        size={15}
                        color={activeTab === "favorites" ? "#fff" : colors.textSecondary}
                      />
                      <Text
                        style={[
                          st.tabText,
                          { color: activeTab === "favorites" ? "#fff" : colors.textSecondary },
                        ]}
                      >
                        المفضلة ({showFavs ? favoritesList.length : "خاص"})
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={() => setActiveTab("watched")}
                      focusable={tvMode}
                      style={({ focused }) => [
                        st.tabBtn,
                        activeTab === "watched" && { backgroundColor: CRIMSON_DEEP },
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Ionicons
                        name={activeTab === "watched" ? "time" : "time-outline"}
                        size={15}
                        color={activeTab === "watched" ? "#fff" : colors.textSecondary}
                      />
                      <Text
                        style={[
                          st.tabText,
                          { color: activeTab === "watched" ? "#fff" : colors.textSecondary },
                        ]}
                      >
                        شاهدها مؤخراً ({showWatched ? watchedList.length : "خاص"})
                      </Text>
                    </Pressable>
                  </View>

                  {/* ── Tab Body (Private Lock Cards OR 3-Col Grid + "عرض المزيد") ── */}
                  {activeTab === "favorites" && !showFavs ? (
                    <View style={[st.privateBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                      <View style={[st.privateIconWrap, { backgroundColor: "rgba(244,63,94,0.12)" }]}>
                        <Ionicons name="lock-closed" size={26} color={CRIMSON} />
                      </View>
                      <Text style={[st.privateTitle, { color: colors.textPrimary }]}>المفضلة خاصة</Text>
                      <Text style={[st.privateSub, { color: colors.textSecondary }]}>
                        هذه القائمة خاصة بصاحب الحساب
                      </Text>
                    </View>
                  ) : activeTab === "watched" && !showWatched ? (
                    <View style={[st.privateBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                      <View style={[st.privateIconWrap, { backgroundColor: "rgba(244,63,94,0.12)" }]}>
                        <Ionicons name="lock-closed" size={26} color={CRIMSON} />
                      </View>
                      <Text style={[st.privateTitle, { color: colors.textPrimary }]}>سجل المشاهدة خاص</Text>
                      <Text style={[st.privateSub, { color: colors.textSecondary }]}>
                        هذه القائمة خاصة بصاحب الحساب
                      </Text>
                    </View>
                  ) : previewList.length === 0 ? (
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
                    <>
                      <View style={st.grid}>
                        {previewList.map((item) => renderWorkCard(item, activeTab))}
                      </View>
                      {activeTab === "favorites" && favoritesList.length > 6 ? (
                        <Pressable
                          onPress={() => setViewMode("favorites")}
                          style={[st.showMoreBtn, { borderColor: "rgba(244,63,94,0.35)", backgroundColor: "rgba(244,63,94,0.08)" }]}
                        >
                          <Ionicons name="chevron-back" size={16} color={CRIMSON_SOFT} />
                          <Text style={st.showMoreText}>
                            عرض كل المفضلة والبحث ({favoritesList.length})
                          </Text>
                        </Pressable>
                      ) : null}
                    </>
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
  subHeader: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingBottom: 12,
    borderBottomWidth: 1,
  },
  subHeaderBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  subHeaderTitle: {
    flex: 1,
    textAlign: "center",
    fontSize: 16,
    fontFamily: "Cairo_700Bold",
  },
  sortPillBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: "rgba(244,63,94,0.14)",
    borderWidth: 1,
    borderColor: "rgba(244,63,94,0.32)",
  },
  sortPillText: {
    color: CRIMSON_SOFT,
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
  },
  searchBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    height: 44,
  },
  searchInput: {
    flex: 1,
    textAlign: "right",
    fontFamily: "Cairo_600SemiBold",
    fontSize: 13.5,
  },
  filterChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  filterChipText: {
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
  },
  privateBox: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 26,
    alignItems: "center",
    gap: 8,
  },
  privateIconWrap: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  privateTitle: {
    fontSize: 15.5,
    fontFamily: "Cairo_700Bold",
  },
  privateSub: {
    fontSize: 12.5,
    fontFamily: "Cairo_500Medium",
    textAlign: "center",
  },
  sharedCard: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: "rgba(244,63,94,0.30)",
    backgroundColor: "rgba(244,63,94,0.08)",
    padding: 12,
    gap: 10,
  },
  sharedHeader: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
  sharedIconWrap: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: "rgba(244,63,94,0.18)",
    alignItems: "center",
    justifyContent: "center",
  },
  sharedTitle: {
    color: "#fecdd3",
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
  sharedItem: {
    width: 54,
    height: 76,
    borderRadius: 10,
    overflow: "hidden",
  },
  sharedPoster: {
    width: "100%",
    height: "100%",
  },
  sectionCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
    gap: 12,
  },
  sectionHeaderRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
  },
  sectionTitle: {
    fontSize: 14.5,
    fontFamily: "Cairo_700Bold",
  },
  shelfWork: {
    width: 96,
    gap: 6,
  },
  shelfPosterWrap: {
    width: 96,
    height: 134,
    borderRadius: 12,
    overflow: "hidden",
    backgroundColor: "#14161D",
  },
  shelfPoster: {
    width: "100%",
    height: "100%",
  },
  shelfRank: {
    position: "absolute",
    top: 6,
    left: 6,
    backgroundColor: "rgba(11,12,16,0.88)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "rgba(244,63,94,0.35)",
  },
  shelfRankText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontFamily: "Cairo_700Bold",
  },
  posterBelowName: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
  },
  posterMetaSub: {
    fontSize: 10,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    marginTop: -2,
  },
  shelfChar: {
    width: 78,
    alignItems: "center",
    gap: 6,
  },
  charImg: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 1.5,
    borderColor: "rgba(244,63,94,0.35)",
  },
  shelfName: {
    fontSize: 10.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "center",
  },
  commentsRowCard: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  commentsRowRight: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
  },
  commentsRowIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  commentsRowTitle: {
    fontSize: 14,
    fontFamily: "Cairo_700Bold",
  },
  commentsRowSub: {
    fontSize: 11.5,
    fontFamily: "Cairo_500Medium",
  },
  commentsRowLeft: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
  },
  commentsCountPill: {
    minWidth: 30,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: "rgba(244,63,94,0.14)",
    borderWidth: 1,
    borderColor: "rgba(244,63,94,0.3)",
    alignItems: "center",
  },
  commentsCountText: {
    color: CRIMSON_SOFT,
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
  },
  lockSmallPill: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: "rgba(244,63,94,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  tabBar: {
    flexDirection: ROW_RTL,
    borderRadius: 14,
    borderWidth: 1,
    padding: 4,
    gap: 6,
  },
  tabBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 9,
    borderRadius: 10,
  },
  tabText: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
  },
  emptyBox: {
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 28,
    paddingHorizontal: 16,
    alignItems: "center",
    gap: 8,
  },
  emptyText: {
    fontSize: 13,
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
    gap: 4,
  },
  gridPosterWrap: {
    width: "100%",
    aspectRatio: 0.68,
    borderRadius: 12,
    overflow: "hidden",
    backgroundColor: "#14161D",
  },
  gridPoster: {
    width: "100%",
    height: "100%",
  },
  epTag: {
    position: "absolute",
    bottom: 6,
    right: 6,
    backgroundColor: "rgba(11,12,16,0.88)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  epTagText: {
    color: "#FFFFFF",
    fontSize: 9.5,
    fontFamily: "Cairo_700Bold",
  },
  yearBadge: {
    position: "absolute",
    bottom: 6,
    right: 6,
    backgroundColor: "rgba(11,12,16,0.86)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
  },
  yearBadgeText: {
    color: "#f8fafc",
    fontSize: 9.5,
    fontFamily: "Cairo_700Bold",
  },
  showMoreBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 11,
    borderRadius: 14,
    borderWidth: 1,
  },
  showMoreText: {
    color: CRIMSON_SOFT,
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
  commentCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
    gap: 8,
  },
  commentHead: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
  },
  commentAuthorWrap: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
  },
  commentAvatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
  },
  commentAuthor: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
  commentTime: {
    fontSize: 10.5,
    fontFamily: "Cairo_500Medium",
  },
  commentBody: {
    fontSize: 13.5,
    lineHeight: 21,
    fontFamily: "Cairo_500Medium",
    textAlign: "right",
  },
  commentTagsRow: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    gap: 6,
  },
  commentTagPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: "rgba(244,63,94,0.10)",
    borderWidth: 1,
    borderColor: "rgba(244,63,94,0.28)",
  },
  commentTagText: {
    color: CRIMSON_SOFT,
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
  },
  commentFoot: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-around",
    borderTopWidth: 1,
    paddingTop: 8,
    marginTop: 2,
  },
  commentFootDivider: {
    width: 1,
    height: 16,
    backgroundColor: "rgba(255,255,255,0.10)",
  },
  commentStat: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
  },
  commentStatText: {
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
  },
});
