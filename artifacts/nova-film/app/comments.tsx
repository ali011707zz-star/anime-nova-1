import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator, FlatList, KeyboardAvoidingView, Platform,
  Image, Modal, StyleSheet, Text, TextInput, View, I18nManager,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";
import { isTvDevice, tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { useColors } from "@/hooks/useColors";
import type { ThemePalette } from "@/constants/colors";
import { useApp } from "@/context/AppContext";
import { encodeCommentWithMeta, evaluateCommentSpoiler, hasVerifiedDoneMarker, isWorkCompletedByUser, stripCommentMetaMarkers } from "@/utils/commentSpoilerLogic";
import { PublicProfileModal } from "@/components/PublicProfileModal";
import { loadAutoAchievementState } from "@/utils/achievements";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";
const ALIGN_RIGHT = I18nManager.isRTL ? "flex-start" : "flex-end";
const USER_COMMENTS_KEY = "nova-user-comments-log";
const SPOILER_SHIELD_KEY = "nova-spoiler-shield-v1";

/* ── Types ── */
interface Comment {
  id: string;
  userId: string;
  username: string;
  displayName?: string | null;
  avatarUrl: string | null;
  text: string;
  likes: number;
  liked: boolean;
  createdAt: string;
  parentId: string | null;
  replyToUsername: string | null;
  episodeNumber?: number | null;
  animeId?: number | null;
  tmdbId?: string | null;
  animeType?: string;
  animeTitle?: string | null;
  replyCount?: number;
}

function timeAgo(value: string | number) {
  const raw = typeof value === "number" || /^\d+$/.test(String(value)) ? Number(value) : new Date(value).getTime();
  const timestamp = raw > 0 && raw < 10_000_000_000 ? raw * 1000 : raw;
  const diff = Math.max(0, Date.now() - timestamp);
  const s = Math.floor(diff / 1000);
  if (s < 60) return "الآن";
  const m = Math.floor(s / 60);
  if (m < 60) return `منذ ${m} ${m === 1 ? "دقيقة" : "دقائق"}`;
  const h = Math.floor(m / 60);
  if (h < 24) return `منذ ${h} ${h === 1 ? "ساعة" : "ساعات"}`;
  const d = Math.floor(h / 24);
  if (d < 30) return `منذ ${d} ${d === 1 ? "يوم" : "أيام"}`;
  return new Date(timestamp).toLocaleDateString("ar-EG");
}

function Avatar({ username, avatarUrl, size = 36 }: { username: string; avatarUrl?: string | null; size?: number }) {
  const colors = useColors();
  const s = useMemo(() => createCommentStyles(colors), [colors]);
  const [imageFailed, setImageFailed] = useState(false);
  const char = (username || "م")[0].toUpperCase();
  const hue = (username.charCodeAt(0) * 37) % 360;
  const br = size / 2;
  if (avatarUrl && !imageFailed) {
    return <Image source={{ uri: avatarUrl }} onError={() => setImageFailed(true)} style={[s.avatar, { width: size, height: size, borderRadius: br }]} />;
  }
  return (
    <View style={[s.avatar, { width: size, height: size, borderRadius: br, backgroundColor: `hsl(${hue},60%,36%)` }]}>
      <Text style={[s.avatarText, { fontSize: Math.round(size * 0.38) }]}>{char}</Text>
    </View>
  );
}

export default function CommentsPage() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const s = useMemo(() => createCommentStyles(colors), [colors]);
  const { tv: tvMode } = useTvMetrics();
  const params = useLocalSearchParams<{ animeId?: string; src?: string; tmdbId?: string; ep?: string; title?: string; type?: string; highlightId?: string; commentId?: string; mode?: string }>();

  const animeId = params.animeId ? parseInt(params.animeId) : undefined;
  /* Unlinked MAL/Kitsu id: forward src so the server guard never treats
     it as an AniList id belonging to a different work. */
  const animeIdSource = params.src === "mal" || params.src === "kitsu" ? params.src : "";
  const tmdbId  = params.tmdbId || undefined;
  const epNum   = params.ep ? parseInt(params.ep) : undefined;
  const isCommunityMode = params.mode === "community" || (!animeId && !tmdbId);
  const pageTitle = isCommunityMode
    ? "ساحة المجتمع"
    : params.title
      ? (params.ep ? `الحلقة ${params.ep} — ${params.title}` : params.title)
      : "التعليقات";

  const [comments, setComments]   = useState<Comment[]>([]);
  const [highlightId, setHighlightId] = useState<string | null>(params.highlightId || params.commentId || null);
  const [loading, setLoading]     = useState(false);
  const [posting, setPosting]     = useState(false);
  const [text, setText]           = useState("");
  const [replyTo, setReplyTo]     = useState<Comment | null>(null);
  const [postError, setPostError] = useState<string | null>(null);
  const [myUserId, setMyUserId]     = useState<string | null>(null);
  const [myUsername, setMyUsername]   = useState<string | null>(null);
  const [myDisplayName, setMyDisplayName] = useState<string | null>(null);
  const [liking, setLiking]       = useState<Set<string>>(new Set());
  const { watchHistory, favorites } = useApp();
  const [spoilerShield, setSpoilerShield] = useState(true);
  const [markAsSpoiler, setMarkAsSpoiler] = useState(false);
  const [inspectUser, setInspectUser] = useState<{ id: string; name?: string; avatar?: string | null } | null>(null);
  const isCompletedWork = useMemo(
    () => isWorkCompletedByUser({ animeId, favorites, watchHistory }),
    [animeId, favorites, watchHistory]
  );
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());
  const [activeBadge, setActiveBadge] = useState<string | null>(null);
  const [customCap, setCustomCap] = useState<number | null>(null);
  const [sortMode, setSortMode] = useState<"newest" | "oldest" | "popular" | "with_replies">(
    isCommunityMode ? "newest" : "oldest",
  );
  const [communityFilter, setCommunityFilter] = useState<"all" | "general" | "episodes">("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [reportTarget, setReportTarget] = useState<Comment | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportDoneMsg, setReportDoneMsg] = useState<string | null>(null);
  const [reportedIds, setReportedIds] = useState<Set<string>>(new Set());

  const inferredMaxEp = useMemo(() => {
    let maxEp = epNum != null && Number.isFinite(epNum) ? Math.max(0, epNum) : 0;
    if (animeId && Array.isArray(watchHistory)) {
      for (const h of watchHistory) {
        if (h.animeId === animeId && typeof h.ep === "number" && h.ep > maxEp) {
          maxEp = h.ep;
        }
      }
    }
    return maxEp;
  }, [animeId, epNum, watchHistory]);

  const effectiveCap = customCap != null ? customCap : inferredMaxEp;

  useEffect(() => {
    AsyncStorage.getItem(SPOILER_SHIELD_KEY).then((v) => {
      if (v === "0") setSpoilerShield(false);
    }).catch(() => {});
    loadAutoAchievementState(watchHistory, favorites).then((res) => {
      setActiveBadge(res.activeBadgeTitle);
    }).catch(() => {});
  }, [watchHistory, favorites]);

  const toggleSpoilerShield = () => {
    setSpoilerShield((prev) => {
      const next = !prev;
      AsyncStorage.setItem(SPOILER_SHIELD_KEY, next ? "1" : "0").catch(() => {});
      return next;
    });
  };
  const [, refreshRelativeTimes] = useState(0);
  const inputRef  = useRef<TextInput>(null);
  const listRef   = useRef<FlatList>(null);

  useEffect(() => {
    loadComments();
  }, [sortMode, communityFilter]);

  useEffect(() => {
    secureFetch(`${getBaseUrl()}/api/auth/me`).then(r => {
      if (r.ok) r.json().then((d: any) => {
        setMyUserId(d.id || null);
        setMyUsername(d.username || null);
        setMyDisplayName(d.displayName || d.display_name || null);
      });
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const timer = setInterval(() => refreshRelativeTimes(value => value + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  async function loadComments() {
    setLoading(true);
    try {
      const base = getBaseUrl();
      let url = "";
      if (isCommunityMode) {
        const ps = new URLSearchParams({
          limit: "80",
          filter: communityFilter,
          sort: sortMode === "popular" ? "popular" : "newest",
        });
        url = `${base}/api/comments/community?${ps}`;
      } else {
        const ps = new URLSearchParams({ sort: sortMode });
        if (animeId) ps.set("animeId", String(animeId));
        if (animeId && animeIdSource) ps.set("src", animeIdSource);
        if (tmdbId)  ps.set("tmdbId", tmdbId);
        if (epNum != null) ps.set("ep", String(epNum));
        url = `${base}/api/comments?${ps}`;
      }
      const r = await secureFetch(url);
      if (r.ok) {
        const d = await r.json();
        const loaded: Comment[] = d.comments || [];
        setComments(loaded);
        const targetId = params.highlightId || params.commentId;
        if (targetId) {
          setHighlightId(targetId);
          setTimeout(() => {
            const idx = loaded.findIndex(c => String(c.id) === String(targetId));
            if (idx >= 0) {
              try { listRef.current?.scrollToIndex({ index: Math.max(0, idx), animated: true }); } catch {}
            }
          }, 400);
          setTimeout(() => setHighlightId(null), 5000);
        }
      }
    } catch {}
    setLoading(false);
  }

  async function postComment() {
    if (!text.trim()) return;
    setPosting(true);
    setPostError(null);
    try {
      const finalText = encodeCommentWithMeta(text, { isSpoiler: markAsSpoiler, isVerifiedDone: isCompletedWork });
      const body: any = {
        text: finalText,
        username: myDisplayName || myUsername || "مستخدم",
        userHandle: myUsername || null,
        avatarUrl: null,
        animeType: isCommunityMode && !replyTo ? "community" : (params.type || (tmdbId ? "animation" : "anime")),
        animeTitle: isCommunityMode ? undefined : (params.title || undefined),
      };
      if (animeId) body.animeId = animeId;
      if (animeId && animeIdSource) body.src = animeIdSource;
      if (tmdbId)  body.tmdbId = tmdbId;
      if (epNum != null) body.episodeNumber = epNum;
      if (replyTo) {
        body.parentId = replyTo.parentId || replyTo.id;
        body.replyToUsername = replyTo.displayName || replyTo.username;
        if (isCommunityMode) {
          body.animeType = replyTo.animeType || "community";
          if (replyTo.animeId) body.animeId = replyTo.animeId;
          if (replyTo.tmdbId) body.tmdbId = replyTo.tmdbId;
          if (replyTo.episodeNumber != null) body.episodeNumber = replyTo.episodeNumber;
        }
      }

      const r = await secureFetch(`${getBaseUrl()}/api/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (r.ok) {
        const d = await r.json();
        if (d.comment) {
          setComments(prev => [...prev, d.comment]);
          setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 100);
          try {
            const rawLog = await AsyncStorage.getItem(USER_COMMENTS_KEY);
            const parsedLog = rawLog ? JSON.parse(rawLog) : [];
            const cleanLog = Array.isArray(parsedLog)
              ? parsedLog.filter((item: any) => item && !["c-1", "c-2", "c-3"].includes(String(item.id)))
              : [];
            const isAnimeLevel = epNum == null || epNum <= 0;
            const newEntry = {
              id: String(d.comment.id || Date.now()),
              animeId: animeId || 0,
              animeTitle: params.title || "أنمي",
              animeCover: "",
              episode: isAnimeLevel ? null : epNum,
              isAnimeDetail: isAnimeLevel,
              timeAgo: "الآن",
              text: text.trim(),
            };
            await AsyncStorage.setItem(USER_COMMENTS_KEY, JSON.stringify([newEntry, ...cleanLog]));
          } catch {}
        }
        setText(""); setMarkAsSpoiler(false); setReplyTo(null);
      } else if (r.status === 401) {
        setPostError("يلزم تسجيل حساب في التطبيق لإضافة تعليق");
      } else {
        const d = await r.json().catch(() => ({}));
        setPostError(d.error || "حدث خطأ أثناء الإرسال");
      }
    } catch { setPostError("تعذّر الاتصال بالخادم"); }
    setPosting(false);
  }

  const toggleLike = useCallback(async (c: Comment) => {
    if (liking.has(c.id)) return;
    setLiking(prev => new Set([...prev, c.id]));
    try {
      const r = await secureFetch(`${getBaseUrl()}/api/comments/${c.id}/like`, { method: "POST" });
      if (r.ok) {
        const d = await r.json();
        setComments(prev => prev.map(cm => cm.id === c.id
          ? { ...cm, liked: d.liked, likes: d.likes } : cm));
      }
    } catch {}
    setLiking(prev => { const ns = new Set(prev); ns.delete(c.id); return ns; });
  }, [liking]);

  const deleteComment = useCallback(async (c: Comment) => {
    try {
      await secureFetch(`${getBaseUrl()}/api/comments/${c.id}`, { method: "DELETE" });
      setComments(prev => prev.filter(cm => cm.id !== c.id));
    } catch {}
  }, []);

  const replies  = (parentId: string) => comments.filter(c => c.parentId === parentId);
  const topLevel = comments.filter(c => {
    if (c.parentId) return false;
    if (sortMode === "with_replies") {
      return (c.replyCount || 0) > 0 || replies(c.id).length > 0;
    }
    return true;
  });

  const submitReport = async (reason: string) => {
    if (!reportTarget || reportBusy) return;
    setReportBusy(true);
    try {
      const r = await secureFetch(`${getBaseUrl()}/api/comments/${encodeURIComponent(reportTarget.id)}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      if (r.ok) {
        setReportedIds((prev) => {
          const ns = new Set(prev);
          ns.add(reportTarget.id);
          return ns;
        });
        setReportDoneMsg("تم إرسال البلاغ للإدارة، شكراً لمساهمتك.");
        setTimeout(() => setReportDoneMsg(null), 2600);
      } else {
        setReportDoneMsg("سجّل دخولك أولاً لإرسال بلاغ.");
        setTimeout(() => setReportDoneMsg(null), 2600);
      }
    } catch {
      setReportDoneMsg("تعذّر إرسال البلاغ حالياً.");
      setTimeout(() => setReportDoneMsg(null), 2600);
    } finally {
      setReportBusy(false);
      setReportTarget(null);
    }
  };

  const renderComment = (c: Comment, isReply = false) => {
    const isHighlighted = String(c.id) === String(highlightId);
    const childReplies = isReply ? [] : replies(c.id);
    const authorName = c.displayName || c.username || "مستخدم";

    return (
      <View
        key={c.id}
        style={[
          s.commentCard,
          isReply && s.replyCard,
          isHighlighted && {
            borderColor: "rgba(255,255,255,0.28)",
            borderWidth: 1.5,
            backgroundColor: "rgba(255, 255, 255, 0.10)",
          },
        ]}
      >
        <View style={s.commentRow}>
          <Pressable
            disabled={!c.userId}
            focusable={false}
            onPress={() => c.userId && setInspectUser({ id: c.userId, name: authorName, avatar: c.avatarUrl })}
          >
            <Avatar username={authorName} avatarUrl={c.avatarUrl} size={isReply ? 30 : 38} />
          </Pressable>

          <View style={s.commentBodyCol}>
            {/* Header Row: User Info on Right, Time on Left */}
            <View style={s.commentHeaderRow}>
              <View style={s.commentUserGroup}>
                <Pressable
                  disabled={!c.userId}
                  focusable={tvMode}
                  style={({ focused }) => [tvMode && { borderRadius: 8, paddingHorizontal: 4 }, tvMode && tvFocusStyle(focused)]}
                  onPress={() => c.userId && setInspectUser({ id: c.userId, name: authorName, avatar: c.avatarUrl })}
                >
                  <Text style={s.commentUser} numberOfLines={1}>{authorName}</Text>
                </Pressable>
                {hasVerifiedDoneMarker(c.text) ? (
                  <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 3, backgroundColor: "rgba(16,185,129,0.16)", borderColor: "rgba(16,185,129,0.45)", borderWidth: 1, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1.5 }}>
                    <Ionicons name="checkmark-circle" size={10} color="#34d399" />
                    <Text style={{ color: "#34d399", fontSize: 9.5, fontFamily: "Cairo_700Bold" }}>أنهى العمل ✓</Text>
                  </View>
                ) : null}
                {c.userId && myUserId && c.userId === myUserId && activeBadge ? (
                  <View style={s.badgePill}>
                    <Ionicons name="ribbon" size={10} color={colors.accent} />
                    <Text style={s.badgePillText}>{activeBadge}</Text>
                  </View>
                ) : null}
                {c.episodeNumber != null && c.episodeNumber > 0 ? (
                  <View style={s.epTagPill}>
                    <Text style={s.epTagText}>ح {c.episodeNumber}</Text>
                  </View>
                ) : null}
                {c.username && c.displayName && c.username !== c.displayName && (
                  <Text style={s.commentHandle}>@{c.username}</Text>
                )}
                {c.replyToUsername && (
                  <View style={s.replyToBadge}>
                    <Ionicons name="return-down-back" size={11} color={colors.accent} />
                    <Text style={s.replyTag}>{c.replyToUsername}</Text>
                  </View>
                )}
              </View>
              <Text style={s.commentTime}>{timeAgo(c.createdAt)}</Text>
            </View>

            {/* Comment Text */}
            {(() => {
              const verdict = evaluateCommentSpoiler(c, {
                protectionEnabled: spoilerShield,
                userMaxEpisode: effectiveCap,
                currentUserId: myUserId,
                unitLabel: "الحلقة",
              });
              const isMasked = verdict.hidden && !revealedIds.has(c.id);
              if (isMasked) {
                return (
                  <View style={s.spoilerMaskBox}>
                    <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 6, flex: 1 }}>
                      <Ionicons name="shield-checkmark" size={14} color={colors.accent} />
                      <Text style={s.spoilerMaskText} numberOfLines={2}>
                        {verdict.reason || "تعليق محمي من الحرق"}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => setRevealedIds((prev) => new Set([...prev, c.id]))}
                      style={s.revealBtn}
                    >
                      <Text style={s.revealBtnText}>إظهار</Text>
                    </Pressable>
                  </View>
                );
              }
              return (
                <View style={s.commentTextWrap}>
                  <Text style={s.commentText}>{stripCommentMetaMarkers(c.text)}</Text>
                </View>
              );
            })()}

            {isCommunityMode && !isReply && (c.animeTitle || c.animeId || c.episodeNumber != null || c.animeType === "community") ? (
              <View style={{ flexDirection: ROW_RTL, flexWrap: "wrap", gap: 6, marginTop: 8, marginBottom: 4 }}>
                <Pressable
                  onPress={() => {
                    if (c.animeId && c.episodeNumber != null) {
                      router.push({
                        pathname: "/comments",
                        params: { animeId: String(c.animeId), ep: String(c.episodeNumber), title: c.animeTitle || "التعليقات", highlightId: c.id },
                      } as any);
                    } else if (c.animeId) {
                      router.push({ pathname: "/comments", params: { animeId: String(c.animeId), title: c.animeTitle || "التعليقات", highlightId: c.id } } as any);
                    }
                  }}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 4,
                    borderRadius: 999,
                    backgroundColor: "rgba(244,63,94,0.10)",
                    borderWidth: 1,
                    borderColor: "rgba(244,63,94,0.28)",
                  }}
                >
                  <Text style={{ color: "#fda4af", fontSize: 11.5, fontFamily: "Cairo_600SemiBold" }} numberOfLines={1}>
                    {c.animeType === "community" && !c.animeId ? "منشور عام #" : `${c.animeTitle || `عمل #${c.animeId || ""}`} #`}
                  </Text>
                </Pressable>
                {c.episodeNumber != null && c.episodeNumber > 0 ? (
                  <Pressable
                    onPress={() => {
                      if (c.animeId) {
                        router.push({
                          pathname: "/comments",
                          params: { animeId: String(c.animeId), ep: String(c.episodeNumber), title: c.animeTitle || "التعليقات", highlightId: c.id },
                        } as any);
                      }
                    }}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 4,
                      borderRadius: 999,
                      backgroundColor: "rgba(244,63,94,0.10)",
                      borderWidth: 1,
                      borderColor: "rgba(244,63,94,0.28)",
                    }}
                  >
                    <Text style={{ color: "#fda4af", fontSize: 11.5, fontFamily: "Cairo_600SemiBold" }}>
                      # الحلقة {c.episodeNumber}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            {/* Actions Row */}
            <View style={s.commentActions}>
              <Pressable
                onPress={() => toggleLike(c)}
                focusable={tvMode}
                disabled={liking.has(c.id)}
                style={({ focused }) => [
                  s.actionPill,
                  c.liked && s.actionPillLiked,
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons
                  name={c.liked ? "heart" : "heart-outline"}
                  size={13}
                  color={c.liked ? "#f43f5e" : colors.textMuted}
                />
                <Text style={[s.actionBtnText, c.liked && { color: "#f43f5e" }]}>
                  {c.likes > 0 ? String(c.likes) : "إعجاب"}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  setReplyTo(c);
                  setTimeout(() => inputRef.current?.focus(), 100);
                }}
                focusable={tvMode}
                style={({ focused }) => [s.actionPill, s.actionPillReply, tvMode && tvFocusStyle(focused)]}
              >
                <Ionicons name="chatbubble-outline" size={12} color={colors.accent} />
                <Text style={[s.actionBtnText, { color: colors.accent }]}>{(c.replyCount || childReplies.length) > 0 ? `${c.replyCount || childReplies.length} رد` : "رد"}</Text>
              </Pressable>

              {c.userId !== myUserId && (
                <Pressable
                  onPress={() => setReportTarget(c)}
                  focusable={tvMode}
                  accessibilityLabel="إبلاغ عن التعليق"
                  style={({ focused }) => [s.actionPill, tvMode && tvFocusStyle(focused)]}
                >
                  <Ionicons
                    name={reportedIds.has(c.id) ? "flag" : "flag-outline"}
                    size={13}
                    color={reportedIds.has(c.id) ? "#f43f5e" : colors.textMuted}
                  />
                </Pressable>
              )}

              {c.userId === myUserId && (
                <Pressable
                  onPress={() => deleteComment(c)}
                  focusable={tvMode}
                  style={({ focused }) => [s.actionPill, s.actionPillDelete, tvMode && tvFocusStyle(focused)]}
                >
                  <Ionicons name="trash-outline" size={13} color={colors.destructive} />
                </Pressable>
              )}
            </View>
          </View>
        </View>

        {/* Nested Replies Thread */}
        {childReplies.length > 0 && (
          <View style={s.repliesThreadWrap}>
            <View style={s.replyThreadBar} />
            <View style={s.repliesList}>
              {childReplies.map(r => renderComment(r, true))}
            </View>
          </View>
        )}
      </View>
    );
  };

  return (
    <View style={[s.container, { paddingTop: Platform.OS === "web" ? 0 : insets.top }]}>
      {/* Header */}
      <View style={s.header}>
        <Pressable
          onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)" as any)}
          focusable={tvMode}
          style={({ focused }) => [s.backBtn, tvMode && tvFocusStyle(focused)]}
        >
          <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
        </Pressable>

        <View style={s.headerCenterCol}>
          <View style={s.headerTitleRow}>
            <Ionicons name="chatbubbles" size={17} color={colors.accent} />
            <Text style={s.headerTitle} numberOfLines={1}>التعليقات</Text>
            {comments.length > 0 && (
              <View style={s.countBadge}>
                <Text style={s.countBadgeText}>{comments.length}</Text>
              </View>
            )}
          </View>
          {pageTitle !== "التعليقات" && (
            <Text style={s.headerSub} numberOfLines={1}>{pageTitle}</Text>
          )}
        </View>

        <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 6 }}>
          {isCommunityMode ? (
            <Pressable
              onPress={() => setTimeout(() => inputRef.current?.focus(), 60)}
              style={[s.refreshBtn, { backgroundColor: "rgba(244,63,94,0.16)", borderWidth: 1, borderColor: "rgba(244,63,94,0.34)" }]}
              accessibilityLabel="إضافة تعليق عام"
            >
              <Ionicons name="add" size={20} color="#fda4af" />
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => setFilterOpen(true)}
            style={s.refreshBtn}
            accessibilityLabel="ترتيب وفلترة التعليقات"
          >
            <Ionicons name="filter" size={18} color="#fda4af" />
          </Pressable>
        </View>
      </View>

      {/* Spoiler Protection + My Achievements Bar */}
      <View style={s.smartBar}>
        <View style={s.smartBarRight}>
          <Pressable onPress={toggleSpoilerShield} style={s.spoilerToggleBtn}>
            <Ionicons
              name={spoilerShield ? "shield-checkmark" : "shield-outline"}
              size={14}
              color={spoilerShield ? colors.accent : colors.textMuted}
            />
            <Text style={[s.spoilerToggleText, !spoilerShield && { color: colors.textMuted }]}>
              {spoilerShield ? "حماية الحرق" : "الحرق مفتوح"}
            </Text>
          </Pressable>
          {spoilerShield && (
            <View style={s.epStepperRow}>
              <Pressable
                onPress={() => setCustomCap(Math.max(0, effectiveCap - 1))}
                style={s.epStepBtn}
              >
                <Ionicons name="remove" size={11} color={colors.textSecondary} />
              </Pressable>
              <Text style={s.epStepLabel}>ح {effectiveCap}</Text>
              <Pressable
                onPress={() => setCustomCap(effectiveCap + 1)}
                style={s.epStepBtn}
              >
                <Ionicons name="add" size={11} color={colors.textSecondary} />
              </Pressable>
            </View>
          )}
        </View>

        <Pressable
          onPress={() => router.push("/profile?tab=achievements" as any)}
          style={s.myBadgeBtn}
        >
          <Ionicons name="trophy" size={12} color="#FACC15" />
          <Text style={s.myBadgeBtnText} numberOfLines={1}>
            {activeBadge || "إنجازاتي"}
          </Text>
        </Pressable>
      </View>

      {/* Community Filter Bar & Report Confirmation Toast */}
      {isCommunityMode ? (
        <View style={{ flexDirection: ROW_RTL, gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
          {([
            { k: "all", l: "الكل" },
            { k: "general", l: "عام" },
            { k: "episodes", l: "حلقات" },
          ] as const).map((it) => {
            const active = communityFilter === it.k;
            return (
              <Pressable
                key={it.k}
                onPress={() => setCommunityFilter(it.k)}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 6,
                  borderRadius: 999,
                  backgroundColor: active ? "#e11d48" : colors.surfaceElevated,
                  borderWidth: 1,
                  borderColor: active ? "#f43f5e" : colors.border,
                }}
              >
                <Text style={{ color: active ? "#fff" : colors.textSecondary, fontSize: 12, fontFamily: "Cairo_700Bold" }}>
                  {it.l}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {reportDoneMsg ? (
        <View style={{ marginHorizontal: 14, marginTop: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, backgroundColor: "rgba(244,63,94,0.16)", borderWidth: 1, borderColor: "rgba(244,63,94,0.38)" }}>
          <Text style={{ color: "#fecdd3", fontSize: 12.5, fontFamily: "Cairo_700Bold", textAlign: "center" }}>
            {reportDoneMsg}
          </Text>
        </View>
      ) : null}

      {/* Comments list */}
      {loading ? (
        <View style={s.center}>
          <ActivityIndicator color={colors.accent} size="large" />
          <Text style={s.loadingText}>جارٍ تحميل التعليقات...</Text>
        </View>
      ) : comments.length === 0 ? (
        <View style={s.center}>
          <Ionicons name="chatbubble-ellipses-outline" size={54} color={colors.accentBorder} />
          <Text style={s.emptyText}>لا توجد تعليقات بعد</Text>
          <Text style={s.emptySubtext}>كن أول من يشارك رأيه حول هذا العمل!</Text>
        </View>
      ) : (
        <FlatList
          ref={listRef}
          removeClippedSubviews={false}
          data={topLevel}
          keyExtractor={c => c.id}
          renderItem={({ item }) => renderComment(item)}
          contentContainerStyle={s.listContent}
          showsVerticalScrollIndicator={false}
        />
      )}

      {/* Input */}
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={[s.inputArea, { paddingBottom: insets.bottom + 10 }]}
      >
        {replyTo && (
          <View style={s.replyBanner}>
            <View style={s.replyBannerRight}>
              <Ionicons name="return-down-back" size={15} color={colors.accent} />
              <View style={{ flex: 1, alignItems: ALIGN_RIGHT }}>
                <Text style={s.replyBannerTitle}>
                  الرد على {replyTo.displayName || replyTo.username}
                </Text>
                <Text style={s.replyBannerText} numberOfLines={1}>
                  {replyTo.text}
                </Text>
              </View>
            </View>
            <Pressable onPress={() => setReplyTo(null)} style={s.replyBannerClose}>
              <Ionicons name="close" size={16} color={colors.textSecondary} />
            </Pressable>
          </View>
        )}
        {postError && (
          <View style={s.errorBanner}>
            <Ionicons name="alert-circle" size={14} color={colors.destructive} />
            <Text style={s.errorBannerText}>{postError}</Text>
            <Pressable onPress={() => setPostError(null)}>
              <Ionicons name="close" size={14} color={colors.textMuted} />
            </Pressable>
          </View>
        )}
        <View style={s.composeOptRow}>
          <Pressable
            onPress={() => setMarkAsSpoiler((v) => !v)}
            style={[
              s.spoilerComposeChip,
              markAsSpoiler && s.spoilerComposeChipActive,
            ]}
          >
            <Ionicons
              name={markAsSpoiler ? "warning" : "warning-outline"}
              size={12}
              color={markAsSpoiler ? "#D4AF37" : colors.textMuted}
            />
            <Text style={[s.spoilerComposeText, markAsSpoiler && { color: "#D4AF37" }]}>
              {markAsSpoiler ? "سيُوسَم التعليق كحرق" : "وسم التعليق كحرق"}
            </Text>
          </Pressable>
          {isCompletedWork ? (
            <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 4, backgroundColor: "rgba(16,185,129,0.14)", borderColor: "rgba(16,185,129,0.4)", borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
              <Ionicons name="checkmark-circle" size={11} color="#34d399" />
              <Text style={{ color: "#34d399", fontSize: 10.5, fontFamily: "Cairo_700Bold" }}>أنهيت العمل ✓</Text>
            </View>
          ) : null}
        </View>
        <View style={s.inputRow}>
          <Avatar username={myDisplayName || myUsername || "م"} size={38} />
          <TextInput
            ref={inputRef}
            style={[s.input, replyTo && { borderColor: colors.accentBorder }]}
            placeholder={replyTo ? `اكتب ردك على ${replyTo.displayName || replyTo.username}...` : (isCommunityMode ? "شارك رأيك مع المجتمع..." : "أضف تعليقاً...")}
            placeholderTextColor={colors.textMuted}
            value={text}
            onChangeText={t => { setText(t); setPostError(null); }}
            multiline
            maxLength={1000}
            textAlign="right"
          />
          <Pressable
            onPress={postComment}
            disabled={!text.trim() || posting}
            style={({ pressed }) => [
              s.sendBtn,
              (!text.trim() || posting) && s.sendBtnDisabled,
              pressed && { opacity: 0.85 },
            ]}
          >
            {posting ? (
              <ActivityIndicator size="small" color="#0B0C10" />
            ) : (
              <>
                <Text style={s.sendBtnLabel}>إرسال</Text>
                <Ionicons
                  name="paper-plane"
                  size={14}
                  color="#0B0C10"
                  style={{ transform: [{ scaleX: -1 }] }}
                />
              </>
            )}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
      <PublicProfileModal
        visible={inspectUser !== null}
        userId={inspectUser?.id || null}
        fallbackName={inspectUser?.name}
        fallbackAvatar={inspectUser?.avatar}
        onClose={() => setInspectUser(null)}
      />

      {/* Sort & Filter Sheet */}
      <Modal visible={filterOpen} transparent animationType="fade" onRequestClose={() => setFilterOpen(false)}>
        <Pressable
          onPress={() => setFilterOpen(false)}
          style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.68)", justifyContent: "flex-end" }}
        >
          <View style={{ backgroundColor: "#14161D", borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 18, paddingBottom: Math.max(insets.bottom + 18, 28), gap: 10, borderTopWidth: 1, borderColor: "rgba(244,63,94,0.28)" }}>
            <Text style={{ color: "#fff", fontSize: 16, fontFamily: "Cairo_800ExtraBold", textAlign: "right", marginBottom: 4 }}>
              ترتيب التعليقات
            </Text>
            {([
              { key: "newest", label: "الأحدث أولاً", icon: "time-outline" as const },
              { key: "popular", label: "الأكثر إعجاباً", icon: "heart-outline" as const },
              ...(isCommunityMode ? [] : [
                { key: "oldest", label: "الأقدم أولاً", icon: "arrow-up-outline" as const },
                { key: "with_replies", label: "التعليقات التي بها ردود", icon: "chatbubbles-outline" as const },
              ]),
            ]).map((opt) => {
              const active = sortMode === opt.key;
              return (
                <Pressable
                  key={opt.key}
                  onPress={() => {
                    setSortMode(opt.key as any);
                    setFilterOpen(false);
                  }}
                  style={{
                    flexDirection: ROW_RTL,
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                    borderRadius: 14,
                    backgroundColor: active ? "rgba(244,63,94,0.16)" : "#1C2029",
                    borderWidth: 1,
                    borderColor: active ? "#f43f5e" : "rgba(255,255,255,0.08)",
                  }}
                >
                  <Ionicons name={active ? "checkmark-circle" : opt.icon} size={18} color={active ? "#f43f5e" : "#94a3b8"} />
                  <Text style={{ color: active ? "#fecdd3" : "#e2e8f0", fontSize: 14, fontFamily: "Cairo_700Bold" }}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Pressable>
      </Modal>

      {/* Report Comment Sheet */}
      <Modal visible={reportTarget !== null} transparent animationType="fade" onRequestClose={() => setReportTarget(null)}>
        <Pressable
          onPress={() => setReportTarget(null)}
          style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.68)", justifyContent: "flex-end" }}
        >
          <View style={{ backgroundColor: "#14161D", borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 18, paddingBottom: Math.max(insets.bottom + 18, 28), gap: 10, borderTopWidth: 1, borderColor: "rgba(244,63,94,0.28)" }}>
            <Text style={{ color: "#fff", fontSize: 16, fontFamily: "Cairo_800ExtraBold", textAlign: "right" }}>
              إبلاغ عن تعليق
            </Text>
            <Text style={{ color: "#94a3b8", fontSize: 12.5, fontFamily: "Cairo_500Medium", textAlign: "right", marginBottom: 4 }}>
              اختر سبب البلاغ وسيراجعه فريق الإدارة
            </Text>
            {["إساءة أو شتم", "حرق غير مخفي", "محتوى مزعج أو إعلان", "سبب آخر"].map((reason) => (
              <Pressable
                key={reason}
                disabled={reportBusy}
                onPress={() => void submitReport(reason)}
                style={{
                  flexDirection: ROW_RTL,
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 14,
                  paddingVertical: 12,
                  borderRadius: 14,
                  backgroundColor: "#1C2029",
                  borderWidth: 1,
                  borderColor: "rgba(255,255,255,0.08)",
                }}
              >
                <Ionicons name="flag-outline" size={16} color="#f43f5e" />
                <Text style={{ color: "#e2e8f0", fontSize: 14, fontFamily: "Cairo_700Bold" }}>
                  {reason}
                </Text>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

function createCommentStyles(colors: ThemePalette) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    header: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      gap: 10,
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      backgroundColor: colors.background,
    },
    backBtn: {
      width: 38,
      height: 38,
      borderRadius: 12,
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
    },
    headerCenterCol: {
      flex: 1,
      alignItems: ALIGN_RIGHT,
      justifyContent: "center",
    },
    headerTitleRow: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 7,
    },
    headerTitle: {
      fontSize: 17,
      fontFamily: "Cairo_800ExtraBold",
      color: colors.textPrimary,
      textAlign: "right",
    },
    headerSub: {
      fontSize: 11,
      fontFamily: "Cairo_600SemiBold",
      color: colors.textMuted,
      marginTop: 1,
      textAlign: "right",
    },
    countBadge: {
      backgroundColor: colors.accentSurface,
      borderRadius: 10,
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderWidth: 1,
      borderColor: colors.accentBorder,
    },
    countBadgeText: {
      fontSize: 11,
      fontFamily: "Cairo_700Bold",
      color: colors.accent,
    },
    refreshBtn: {
      width: 38,
      height: 38,
      borderRadius: 12,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
    },
    center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, paddingHorizontal: 24 },
    loadingText: { fontSize: 13, fontFamily: "Cairo_600SemiBold", color: colors.textMuted },
    emptyText: { fontSize: 16, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
    emptySubtext: { fontSize: 12, fontFamily: "Cairo_400Regular", color: colors.textMuted, textAlign: "center" },
    listContent: { padding: 14, gap: 12, paddingBottom: 20 },
    commentCard: {
      padding: 13,
      borderRadius: 18,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    replyCard: {
      padding: 11,
      borderRadius: 14,
      backgroundColor: "rgba(255, 255, 255, 0.03)",
      borderColor: "rgba(255, 255, 255, 0.07)",
    },
    commentRow: {
      flexDirection: ROW_RTL,
      alignItems: "flex-start",
      gap: 10,
    },
    commentBodyCol: {
      flex: 1,
      alignItems: ALIGN_RIGHT,
      gap: 5,
    },
    commentHeaderRow: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      width: "100%",
      gap: 8,
    },
    commentUserGroup: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      flexWrap: "wrap",
      gap: 6,
      flex: 1,
    },
    avatar: {
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    },
    avatarText: { fontFamily: "Cairo_800ExtraBold", color: "#fff" },
    commentUser: {
      fontSize: 13,
      fontFamily: "Cairo_800ExtraBold",
      color: colors.textPrimary,
      textAlign: "right",
    },
    commentHandle: {
      fontSize: 10.5,
      color: colors.textSecondary,
      fontFamily: "Cairo_400Regular",
    },
    replyToBadge: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 3,
      paddingHorizontal: 7,
      paddingVertical: 1,
      borderRadius: 8,
      backgroundColor: colors.accentSurface,
    },
    replyTag: {
      fontSize: 10,
      color: colors.accent,
      fontFamily: "Cairo_700Bold",
    },
    commentTime: {
      fontSize: 10.5,
      color: colors.textMuted,
      fontFamily: "Cairo_400Regular",
    },
    commentTextWrap: {
      width: "100%",
      alignItems: ALIGN_RIGHT,
    },
    commentText: {
      width: "100%",
      fontSize: 13.5,
      color: colors.textPrimary,
      lineHeight: 22,
      fontFamily: "Cairo_400Regular",
      textAlign: "right",
      writingDirection: "rtl",
    },
    commentActions: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 8,
      marginTop: 4,
    },
    actionPill: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 10,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    actionPillLiked: {
      backgroundColor: "rgba(244, 63, 94, 0.12)",
      borderColor: "rgba(244, 63, 94, 0.32)",
    },
    actionPillReply: {
      backgroundColor: colors.accentSurface,
      borderColor: colors.accentBorder,
    },
    actionPillDelete: {
      backgroundColor: "rgba(239, 68, 68, 0.1)",
      borderColor: "rgba(239, 68, 68, 0.25)",
      paddingHorizontal: 8,
    },
    actionBtnText: {
      fontSize: 11,
      fontFamily: "Cairo_700Bold",
      color: colors.textSecondary,
    },
    repliesThreadWrap: {
      flexDirection: ROW_RTL,
      marginTop: 10,
      gap: 10,
      width: "100%",
    },
    replyThreadBar: {
      width: 2.5,
      borderRadius: 2,
      backgroundColor: colors.accentBorder,
      marginVertical: 4,
    },
    repliesList: {
      flex: 1,
      gap: 8,
    },
    inputArea: {
      borderTopWidth: 1,
      borderTopColor: colors.border,
      paddingHorizontal: 12,
      paddingTop: 10,
      gap: 8,
      backgroundColor: colors.surface,
    },
    replyBanner: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      backgroundColor: colors.accentSurface,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.accentBorder,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    replyBannerRight: {
      flex: 1,
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 8,
    },
    replyBannerTitle: {
      fontSize: 11,
      fontFamily: "Cairo_700Bold",
      color: colors.accent,
      textAlign: "right",
    },
    replyBannerText: {
      fontSize: 11,
      color: colors.textSecondary,
      fontFamily: "Cairo_400Regular",
      textAlign: "right",
    },
    replyBannerClose: {
      width: 26,
      height: 26,
      borderRadius: 13,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "rgba(255,255,255,0.06)",
    },
    errorBanner: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 6,
      backgroundColor: colors.destructiveSurface,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.destructiveBorder,
      padding: 8,
    },
    errorBannerText: {
      flex: 1,
      fontSize: 11,
      color: colors.destructive,
      fontFamily: "Cairo_600SemiBold",
      textAlign: "right",
    },
    inputRow: {
      flexDirection: ROW_RTL,
      alignItems: "flex-end",
      gap: 8,
    },
    input: {
      flex: 1,
      minHeight: 42,
      maxHeight: 110,
      backgroundColor: colors.input,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 13,
      paddingVertical: 9,
      fontSize: 13,
      color: colors.textPrimary,
      fontFamily: "Cairo_400Regular",
      textAlign: "right",
      writingDirection: "rtl",
    },
    sendBtn: {
      minHeight: 42,
      paddingHorizontal: 14,
      flexDirection: ROW_RTL,
      gap: 6,
      backgroundColor: "#F4F5F8",
      borderRadius: 14,
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.28)",
    },
    sendBtnLabel: {
      color: "#0B0C10",
      fontSize: 12,
      fontFamily: "Cairo_700Bold",
    },
    sendBtnDisabled: {
      opacity: 0.42,
    },
    smartBar: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      paddingHorizontal: 14,
      paddingVertical: 8,
      backgroundColor: colors.surface,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    smartBarRight: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 8,
      flexShrink: 1,
    },
    spoilerToggleBtn: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 5,
    },
    spoilerToggleText: {
      fontSize: 11.5,
      fontFamily: "Cairo_700Bold",
      color: colors.textPrimary,
    },
    epStepperRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
    },
    epStepBtn: {
      width: 22,
      height: 22,
      borderRadius: 6,
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
    },
    epStepLabel: {
      fontSize: 11,
      fontFamily: "Cairo_700Bold",
      color: colors.textSecondary,
      minWidth: 28,
      textAlign: "center",
    },
    myBadgeBtn: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 999,
      backgroundColor: "rgba(250,204,21,0.12)",
      borderWidth: 1,
      borderColor: "rgba(250,204,21,0.38)",
      maxWidth: 150,
    },
    myBadgeBtnText: {
      fontSize: 11,
      fontFamily: "Cairo_800ExtraBold",
      color: "#FDE047",
    },
    badgePill: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 3,
      paddingHorizontal: 7,
      paddingVertical: 1,
      borderRadius: 999,
      backgroundColor: colors.accentSurface,
      borderWidth: 1,
      borderColor: colors.accentBorder,
    },
    badgePillText: {
      fontSize: 9.5,
      fontFamily: "Cairo_700Bold",
      color: colors.accent,
    },
    epTagPill: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: 6,
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    },
    epTagText: {
      fontSize: 9.5,
      fontFamily: "Cairo_700Bold",
      color: colors.textMuted,
    },
    spoilerMaskBox: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: 10,
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.accentBorder,
      marginTop: 4,
      width: "100%",
    },
    spoilerMaskText: {
      fontSize: 11.5,
      fontFamily: "Cairo_700Bold",
      color: colors.textSecondary,
      textAlign: "right",
      flex: 1,
    },
    revealBtn: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 8,
      backgroundColor: colors.accentSurface,
      borderWidth: 1,
      borderColor: colors.accentBorder,
    },
    revealBtnText: {
      fontSize: 11,
      fontFamily: "Cairo_800ExtraBold",
      color: colors.accent,
    },
    composeOptRow: {
      flexDirection: ROW_RTL,
      marginBottom: 6,
    },
    spoilerComposeChip: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 999,
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    },
    spoilerComposeChipActive: {
      backgroundColor: "rgba(245,158,11,0.16)",
      borderColor: "rgba(245,158,11,0.5)",
    },
    spoilerComposeText: {
      fontSize: 10.5,
      fontFamily: "Cairo_700Bold",
      color: colors.textMuted,
    },
  });
}
