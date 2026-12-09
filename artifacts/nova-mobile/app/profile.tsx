import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as ImagePicker from "expo-image-picker";
import { AchievementsPanel } from "@/components/AchievementsPanel";
import { SavedClipsAlbumPanel } from "@/components/SavedClipsAlbumPanel";
import { WrappedCardPanel } from "@/components/WrappedCardPanel";
import { Top5ShelfPanel } from "@/components/Top5ShelfPanel";
import { ProfileShowcaseHeader } from "@/components/ProfileShowcaseHeader";
import { useColors } from "@/hooks/useColors";
import {
  fetchAndSyncPublicPrefs,
  type PublicProfilePrefs,
  savePublicPrefs,
} from "@/utils/top5Store";
import { loadAutoAchievementState } from "@/utils/achievements";
import {
  type BannerPresetId,
  DEFAULT_BANNER_PRESET,
  PROFILE_BANNER_PRESETS,
  resolveProfileBannerSource,
} from "@/utils/profileBannerPresets";
import { computeLocalProfileWatchStats } from "@/utils/profileWatchStats";
import { getPosterResizeMethod, upgradePosterUrl } from "@/utils/posterQualityLogic.mjs";
import { resolveFavoriteRouteTarget, useApp } from "@/context/AppContext";
import { getBaseUrl } from "@/utils/api";
import { secureFetch, setUserAuthToken } from "@/utils/secureApi";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";

const AUTH_KEY = "nova-mobile-user";
const PROFILE_OVERRIDE_KEY = "nova-profile-override";
const USER_COMMENTS_KEY = "nova-user-comments-log";
const MANGA_WORKS_READ_KEY = "nova-manga-works-read-set-v1";
const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

const AVATAR_COLORS: [string, string][] = [
  ["#7c3aed", "#4c1d95"],
  ["#2563eb", "#1e3a8a"],
  ["#db2777", "#831843"],
  ["#059669", "#064e3b"],
  ["#ea580c", "#78350f"],
  ["#dc2626", "#7f1d1d"],
  ["#0891b2", "#164e63"],
  ["#6d28d9", "#2e1065"],
];

const QUICK_COUNTRIES = [
  "السعودية",
  "مصر",
  "العراق",
  "الأردن",
  "المغرب",
  "الجزائر",
  "الإمارات",
  "الكويت",
];

export type UserCommentEntry = {
  id: string;
  animeId: number;
  animeTitle: string;
  animeCover: string;
  episode?: number | null;
  isAnimeDetail?: boolean;
  timeAgo: string;
  text: string;
};

type MobileUser = {
  id: string;
  email: string;
  displayName: string;
  username?: string;
  avatarColor?: number;
  profileImageUrl?: string | null;
};

type ProfileTab =
  | "favorites"
  | "top5"
  | "achievements"
  | "wrapped"
  | "comments"
  | "clips";

function resolveInitialTab(tab?: string): ProfileTab {
  if (tab === "achievements") return "achievements";
  if (tab === "clips") return "clips";
  if (tab === "wrapped") return "wrapped";
  if (tab === "top5") return "top5";
  if (tab === "comments") return "comments";
  return "favorites";
}

export default function ProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { tv: tvMode } = useTvMetrics();
  const base = getBaseUrl();
  const topPad =
    Platform.OS === "web" ? 0 : Math.max(insets.top, Platform.OS === "android" ? 24 : 44);

  const {
    favorites,
    watchHistory,
    toggleFavorite,
    updateFavorite,
    currentUser: globalUser,
    setCurrentUser: setGlobalUser,
  } = useApp();

  const routeParams = useLocalSearchParams<{ tab?: string }>();
  const [activeTab, setActiveTab] = useState<ProfileTab>(() => resolveInitialTab(routeParams.tab));
  const [equippedBadge, setEquippedBadge] = useState<string | null>(null);
  const [mangaWorksReadIds, setMangaWorksReadIds] = useState<string[]>([]);

  const [prefs, setPrefs] = useState<PublicProfilePrefs>({
    isPublic: true,
    bio: "",
    country: "",
    birthDate: "",
    showBirthDate: true,
    bannerPreset: DEFAULT_BANNER_PRESET,
    bannerUrl: "",
    top5Works: [],
    top5Characters: [],
  });

  const [user, setUser] = useState<MobileUser | null>(globalUser || null);
  const [editOpen, setEditOpen] = useState(
    routeParams.tab === "username" || routeParams.tab === "avatar"
  );

  // Edit modal form states
  const [displayName, setDisplayName] = useState(globalUser?.displayName || "");
  const [usernameInput, setUsernameInput] = useState(
    globalUser?.username ? `@${globalUser.username.replace(/^@/, "")}` : ""
  );
  const [bioInput, setBioInput] = useState("");
  const [countryInput, setCountryInput] = useState("");
  const [birthDateInput, setBirthDateInput] = useState("");
  const [showBirthDateInput, setShowBirthDateInput] = useState(true);
  const [isPublicInput, setIsPublicInput] = useState(true);
  const [bannerPresetInput, setBannerPresetInput] = useState<BannerPresetId>(DEFAULT_BANNER_PRESET);
  const [bannerUrlInput, setBannerUrlInput] = useState("");

  const [saving, setSaving] = useState(false);
  const [uploadingImg, setUploadingImg] = useState(false);
  const [uploadingBanner, setUploadingBanner] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [userComments, setUserComments] = useState<UserCommentEntry[]>([]);

  useEffect(() => {
    if (routeParams.tab === "username" || routeParams.tab === "avatar") {
      setEditOpen(true);
    } else if (routeParams.tab) {
      setActiveTab(resolveInitialTab(routeParams.tab));
    }
  }, [routeParams.tab]);

  useEffect(() => {
    loadAutoAchievementState(watchHistory, favorites)
      .then((res) => setEquippedBadge(res.activeBadgeTitle))
      .catch(() => {});
  }, [watchHistory, favorites]);

  useEffect(() => {
    AsyncStorage.getItem(MANGA_WORKS_READ_KEY)
      .then((raw) => {
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setMangaWorksReadIds(parsed.map(String));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let isMounted = true;
    (async () => {
      let storedUser: MobileUser | null = null;
      let overrideData: Partial<MobileUser> = {};
      try {
        const [rawAuth, rawOverride, rawComments] = await Promise.all([
          AsyncStorage.getItem(AUTH_KEY),
          AsyncStorage.getItem(PROFILE_OVERRIDE_KEY),
          AsyncStorage.getItem(USER_COMMENTS_KEY),
        ]);
        if (rawAuth) storedUser = JSON.parse(rawAuth);
        if (rawOverride) overrideData = JSON.parse(rawOverride);
        if (rawComments) {
          const parsed = JSON.parse(rawComments);
          if (Array.isArray(parsed) && isMounted) {
            setUserComments(
              parsed.filter((c: any) => c && !["c-1", "c-2", "c-3"].includes(String(c.id)))
            );
          }
        }
      } catch {}

      const initialBase = storedUser || globalUser;
      if (initialBase && isMounted) {
        const fallbackUsername =
          overrideData.username ||
          initialBase.username ||
          initialBase.email?.split("@")[0]?.replace(/[^a-zA-Z0-9_]/g, "_") ||
          "user";
        const merged: MobileUser = {
          ...initialBase,
          ...overrideData,
          displayName: overrideData.displayName || initialBase.displayName || "مستخدم",
          username: fallbackUsername,
          profileImageUrl:
            overrideData.profileImageUrl !== undefined
              ? overrideData.profileImageUrl
              : (initialBase.profileImageUrl ?? null),
        };
        setUser(merged);
        setDisplayName(merged.displayName || "");
        setUsernameInput(`@${String(fallbackUsername).replace(/^@/, "")}`);
      }

      try {
        const r = await secureFetch(`${base}/api/auth/me`);
        if (r.ok && isMounted) {
          const d: any = await r.json();
          if (d && d.id) {
            setUser((prev) => {
              const baseObj: Partial<MobileUser> = prev ||
                initialBase || {
                  id: String(d.id),
                  email: d.email || "",
                  displayName: "مستخدم",
                };
              const nextUsername =
                overrideData.username ||
                baseObj.username ||
                d.username ||
                d.email?.split("@")[0]?.replace(/[^a-zA-Z0-9_]/g, "_") ||
                "user";
              const next: MobileUser = {
                ...baseObj,
                id: String(d.id),
                email: d.email || baseObj.email || "",
                displayName:
                  overrideData.displayName ||
                  baseObj.displayName ||
                  d.displayName ||
                  d.display_name ||
                  "مستخدم",
                username: nextUsername,
                avatarColor: overrideData.avatarColor ?? baseObj.avatarColor ?? d.avatarColor ?? 0,
                profileImageUrl:
                  overrideData.profileImageUrl !== undefined
                    ? overrideData.profileImageUrl
                    : baseObj.profileImageUrl || d.profileImageUrl || d.profile_image_custom || null,
              };
              setDisplayName(next.displayName || "");
              setUsernameInput(`@${String(nextUsername).replace(/^@/, "")}`);
              return next;
            });
          }
        }
      } catch {}
    })();
    return () => {
      isMounted = false;
    };
  }, [base]);

  const applyPrefsToForm = useCallback((p: PublicProfilePrefs) => {
    setPrefs(p);
    setBioInput(p.bio || "");
    setCountryInput(p.country || "");
    setBirthDateInput(p.birthDate || "");
    setShowBirthDateInput(p.showBirthDate);
    setIsPublicInput(p.isPublic);
    setBannerPresetInput(p.bannerPreset);
    setBannerUrlInput(p.bannerUrl || "");
  }, []);

  useEffect(() => {
    fetchAndSyncPublicPrefs()
      .then((p) => applyPrefsToForm(p))
      .catch(() => {});
  }, [user?.id, applyPrefsToForm]);

  const showMsg = useCallback((msg: string, ok: boolean) => {
    if (ok) {
      setSuccess(msg);
      setError("");
      setTimeout(() => setSuccess(""), 2600);
    } else {
      setError(msg);
      setSuccess("");
    }
  }, []);

  const persistUserUpdate = async (updated: MobileUser) => {
    await Promise.all([
      AsyncStorage.setItem(AUTH_KEY, JSON.stringify(updated)),
      AsyncStorage.setItem(
        PROFILE_OVERRIDE_KEY,
        JSON.stringify({
          displayName: updated.displayName,
          username: updated.username,
          avatarColor: updated.avatarColor,
          profileImageUrl: updated.profileImageUrl ?? null,
        })
      ),
    ]);
    setUser(updated);
    setGlobalUser(updated);
  };

  const openEditModal = () => {
    if (!user) {
      router.push("/settings" as any);
      return;
    }
    setError("");
    setSuccess("");
    setDisplayName(user.displayName || "");
    setUsernameInput(user.username ? `@${user.username.replace(/^@/, "")}` : "@user");
    setBioInput(prefs.bio || "");
    setCountryInput(prefs.country || "");
    setBirthDateInput(prefs.birthDate || "");
    setShowBirthDateInput(prefs.showBirthDate);
    setIsPublicInput(prefs.isPublic);
    setBannerPresetInput(prefs.bannerPreset);
    setBannerUrlInput(prefs.bannerUrl || "");
    setEditOpen(true);
  };

  const handleSaveProfileChanges = async () => {
    if (!user) return;
    if (!displayName.trim()) {
      showMsg("الاسم الظاهر مطلوب", false);
      return;
    }
    const cleanUsername = usernameInput.trim().replace(/^@/, "") || "user";
    setSaving(true);
    setError("");
    setSuccess("");

    try {
      const updatedUser: MobileUser = {
        ...user,
        displayName: displayName.trim(),
        username: cleanUsername,
      };
      await persistUserUpdate(updatedUser);
      setUsernameInput(`@${cleanUsername}`);

      try {
        const resp = await secureFetch(`${base}/api/auth/profile`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            displayName: displayName.trim(),
            username: cleanUsername,
          }),
        });
        if (!resp.ok) {
          const errJson: any = await resp.json().catch(() => null);
          if (errJson?.error) {
            showMsg(String(errJson.error), false);
            setSaving(false);
            return;
          }
        }
      } catch {}

      const nextPrefs = await savePublicPrefs({
        bio: bioInput.trim().slice(0, 180),
        country: countryInput.trim().slice(0, 48),
        birthDate: birthDateInput.trim().slice(0, 24),
        showBirthDate: showBirthDateInput,
        isPublic: isPublicInput,
        bannerPreset: bannerPresetInput,
        bannerUrl: bannerUrlInput.trim(),
      });
      applyPrefsToForm(nextPrefs);
      showMsg("تم حفظ التعديلات بنجاح ✓", true);
    } catch {
      showMsg("حدث خطأ أثناء حفظ التعديلات", false);
    } finally {
      setSaving(false);
    }
  };

  const handleSelectAvatar = async (avatarUrl: string | null) => {
    if (!user) return;
    setUploadingImg(true);
    try {
      const updated: MobileUser = { ...user, profileImageUrl: avatarUrl };
      await persistUserUpdate(updated);
      try {
        await secureFetch(`${base}/api/auth/profile`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ profileImageCustom: avatarUrl }),
        });
      } catch {}
      showMsg(avatarUrl ? "تم تحديث صورة البروفايل ✓" : "تمت إزالة الصورة ✓", true);
    } catch {
      showMsg("تعذّر تحديث الصورة", false);
    } finally {
      setUploadingImg(false);
    }
  };

  const handleSelectColor = async (idx: number) => {
    if (!user) return;
    const updated: MobileUser = { ...user, avatarColor: idx };
    await persistUserUpdate(updated);
    try {
      await secureFetch(`${base}/api/auth/profile`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ avatarColor: idx }),
      });
    } catch {}
    showMsg("تم تحديث لون الأفاتار ✓", true);
  };

  const handlePickAvatar = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        showMsg("الرجاء السماح بالوصول للصور", false);
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.55,
        base64: true,
      });
      if (result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      const dataUrl = asset.base64 ? `data:image/jpeg;base64,${asset.base64}` : asset.uri;
      if (!dataUrl) {
        showMsg("تعذّر تحميل الصورة", false);
        return;
      }
      if (dataUrl.startsWith("data:") && dataUrl.length > 740_000) {
        showMsg("حجم الصورة كبير جداً، اختر صورة أصغر", false);
        return;
      }
      await handleSelectAvatar(dataUrl);
    } catch {
      showMsg("تعذّر رفع الصورة", false);
    }
  };

  const handleSelectBannerPreset = async (presetId: BannerPresetId) => {
    setBannerPresetInput(presetId);
    setUploadingBanner(true);
    try {
      const nextPrefs = await savePublicPrefs({
        bannerPreset: presetId,
        bannerUrl: presetId === "custom" ? bannerUrlInput : prefs.bannerUrl,
      });
      applyPrefsToForm(nextPrefs);
      showMsg("تم تغيير خلفية البروفايل ✓", true);
    } catch {
      showMsg("تعذّر تحديث الخلفية", false);
    } finally {
      setUploadingBanner(false);
    }
  };

  const handlePickCustomBanner = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        showMsg("الرجاء السماح بالوصول للصور", false);
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: true,
        aspect: [16, 9],
        quality: 0.5,
        base64: true,
      });
      if (result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      const dataUrl = asset.base64 ? `data:image/jpeg;base64,${asset.base64}` : asset.uri;
      if (!dataUrl) {
        showMsg("تعذّر قراءة الصورة المختارة", false);
        return;
      }
      if (dataUrl.startsWith("data:") && dataUrl.length > 740_000) {
        showMsg("حجم صورة الخلفية كبير، يرجى اختيار صورة أو قص مساحة أصغر", false);
        return;
      }
      setUploadingBanner(true);
      const nextPrefs = await savePublicPrefs({
        bannerPreset: "custom",
        bannerUrl: dataUrl,
      });
      applyPrefsToForm(nextPrefs);
      setBannerPresetInput("custom");
      setBannerUrlInput(nextPrefs.bannerUrl);
      showMsg("تم تثبيت صورة الخلفية المخصصة ✓", true);
    } catch {
      showMsg("تعذّر رفع صورة الخلفية", false);
    } finally {
      setUploadingBanner(false);
    }
  };

  const handleLogout = async () => {
    setEditOpen(false);
    await setUserAuthToken(null);
    await Promise.all([
      AsyncStorage.removeItem(AUTH_KEY),
      AsyncStorage.removeItem(PROFILE_OVERRIDE_KEY),
    ]);
    setGlobalUser(null);
    setUser(null);
    try {
      await secureFetch(`${base}/api/auth/signout`, { method: "POST" });
    } catch {}
    router.replace("/settings" as any);
  };

  const handleDeleteComment = async (commentId: string) => {
    const next = userComments.filter((c) => c.id !== commentId);
    setUserComments(next);
    await AsyncStorage.setItem(USER_COMMENTS_KEY, JSON.stringify(next));
  };

  const handleRemoveFavoriteItem = async (id: number) => {
    const existing = favorites.find((f) => f.id === id);
    if (existing) {
      await toggleFavorite(existing);
    }
  };

  const localStats = useMemo(
    () =>
      computeLocalProfileWatchStats({
        watchHistory,
        favorites,
        mangaWorksReadIds,
      }),
    [watchHistory, favorites, mangaWorksReadIds]
  );

  const realFavorites = useMemo(
    () =>
      favorites.map((f) => ({
        id: f.id,
        raw: f,
        title: f.titleAr || f.title,
        titleEn: f.english || f.title,
        coverImage: f.thumbnail,
        score: f.score ? Number((f.score > 10 ? f.score / 10 : f.score).toFixed(1)) : null,
        episodes: f.episodes || null,
      })),
    [favorites]
  );

  const fallbackFavoriteCover = useMemo(() => {
    return (
      prefs.top5Works[0]?.cover ||
      favorites[0]?.thumbnail ||
      watchHistory[0]?.thumbnail ||
      null
    );
  }, [prefs.top5Works, favorites, watchHistory]);

  const activeBannerSource = useMemo(
    () =>
      resolveProfileBannerSource({
        bannerPreset: prefs.bannerPreset,
        bannerUrl: prefs.bannerUrl,
        fallbackCover: fallbackFavoriteCover,
      }),
    [prefs.bannerPreset, prefs.bannerUrl, fallbackFavoriteCover]
  );

  const editPreviewBannerSource = useMemo(
    () =>
      resolveProfileBannerSource({
        bannerPreset: bannerPresetInput,
        bannerUrl: bannerUrlInput,
        fallbackCover: fallbackFavoriteCover,
      }),
    [bannerPresetInput, bannerUrlInput, fallbackFavoriteCover]
  );

  const colorIdx = Math.min((user?.avatarColor ?? 0) % AVATAR_COLORS.length, AVATAR_COLORS.length - 1);
  const avatarGradient = AVATAR_COLORS[colorIdx];
  const letter = (user?.displayName || user?.email || "ن").charAt(0).toUpperCase();
  const cleanUserHandle = user ? `@${(user.username || "user").replace(/^@/, "")}` : "";

  const tabs: { id: ProfileTab; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
    { id: "favorites", label: `المفضلة (${realFavorites.length})`, icon: "heart-outline" },
    { id: "top5", label: "أفضل 5", icon: "star-outline" },
    { id: "achievements", label: "الإنجازات", icon: "trophy-outline" },
    { id: "wrapped", label: "ملخصي", icon: "sparkles-outline" },
    ...(user ? [{ id: "comments" as const, label: `التعليقات (${userComments.length})`, icon: "chatbubble-outline" as const }] : []),
    ...(!tvMode ? [{ id: "clips" as const, label: "ألبومي", icon: "images-outline" as const }] : []),
  ];

  const handleGoBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/settings" as any);
    }
  };

  return (
    <View style={[s.container, { backgroundColor: colors.background }]}>
      <ScrollView
        focusable={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom + 48, 60) }}
        keyboardShouldPersistTaps="handled"
      >
        <ProfileShowcaseHeader
          topInset={topPad}
          onBack={handleGoBack}
          onEditPress={user ? openEditModal : undefined}
          bannerSource={activeBannerSource}
          avatarUrl={user?.profileImageUrl}
          fallbackGradient={avatarGradient}
          displayName={user?.displayName || "متابع نوفا"}
          username={user?.username}
          rankTitle={equippedBadge}
          bio={prefs.bio}
          country={prefs.country}
          birthDate={prefs.birthDate}
          isOwnProfile={Boolean(user)}
          showPrivateStats={true}
          watchTime={localStats.watchTime}
          episodesWatched={localStats.episodesWatched}
          moviesWatched={localStats.moviesWatched}
          mangaCount={localStats.mangaCount}
          tvMode={tvMode}
        />

        {/* Guest Sign-In Prompt */}
        {!user ? (
          <View style={s.guestBannerWrap}>
            <View style={[s.guestCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={{ flex: 1, alignItems: "flex-end" }}>
                <Text style={[s.guestTitle, { color: colors.textPrimary }]}>
                  أنت تتصفح كضيف حالياً
                </Text>
                <Text style={[s.guestSub, { color: colors.textMuted }]}>
                  سجّل الدخول لتخصيص خلفيتك ونبذتك ومزامنة مفضلاتك ومشاهداتك سحابياً
                </Text>
              </View>
              <Pressable
                onPress={() => router.push("/settings" as any)}
                style={[s.guestLoginBtn, { backgroundColor: colors.button }]}
              >
                <Text style={s.guestLoginBtnText}>تسجيل الدخول</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* Clean Horizontal Underline Tabs */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[s.tabBarScroll, { borderBottomColor: colors.border }]}
          style={{ marginTop: 18 }}
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <Pressable
                key={tab.id}
                onPress={() => setActiveTab(tab.id)}
                focusable={tvMode}
                style={({ focused }) => [
                  s.tabItemBtn,
                  active && { borderBottomColor: colors.accent, borderBottomWidth: 2.5 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons
                  name={tab.icon}
                  size={15}
                  color={active ? colors.accent : colors.textMuted}
                />
                <Text
                  numberOfLines={1}
                  style={[
                    s.tabItemText,
                    { color: active ? colors.accent : colors.textSecondary },
                  ]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Tab Body */}
        <View style={s.tabBody}>
          {/* ── المفضلة (Default Landing Section, Grid Matching Screenshots) ── */}
          {activeTab === "favorites" ? (
            realFavorites.length === 0 ? (
              <View style={[s.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Ionicons name="heart-outline" size={34} color={colors.textMuted} />
                <Text style={[s.emptyTitle, { color: colors.textPrimary }]}>
                  لا توجد أعمال مضافة للمفضلة حالياً
                </Text>
                <Text style={[s.emptySub, { color: colors.textMuted }]}>
                  أضف أي أنمي أو فيلم أو مانجا إلى المفضلة ليظهر هنا تلقائياً
                </Text>
              </View>
            ) : (
              <View style={s.grid}>
                {realFavorites.map((item) => (
                  <Pressable
                    key={item.id}
                    onPress={() => {
                      void resolveFavoriteRouteTarget(item.raw, watchHistory).then((target) => {
                        if (target.upgraded) void updateFavorite(target.upgraded);
                        router.push({ pathname: target.pathname as any, params: target.params });
                      });
                    }}
                    focusable={tvMode}
                    style={({ focused }) => [
                      s.gridCard,
                      tvMode && { width: "18.5%", borderRadius: 12, padding: 3 },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    <View style={[s.gridPosterWrap, { backgroundColor: colors.surfaceElevated }]}>
                      {item.coverImage ? (
                        <Image
                          source={{ uri: upgradePosterUrl(item.coverImage, { tvMode }) }}
                          style={s.gridPoster}
                          resizeMethod={getPosterResizeMethod(tvMode)}
                        />
                      ) : (
                        <View style={[s.gridPoster, { alignItems: "center", justifyContent: "center" }]}>
                          <Ionicons name="film-outline" size={22} color={colors.textMuted} />
                        </View>
                      )}
                      <LinearGradient
                        colors={["transparent", "rgba(2,6,23,0.92)"]}
                        style={s.posterGrad}
                      />

                      {item.score ? (
                        <View style={s.scoreBadge}>
                          <Ionicons name="star" size={10} color="#fbbf24" />
                          <Text style={s.scoreBadgeText}>{item.score}</Text>
                        </View>
                      ) : null}

                      <Pressable
                        onPress={(e: any) => {
                          e?.stopPropagation?.();
                          void handleRemoveFavoriteItem(item.id);
                        }}
                        accessibilityLabel="إزالة من المفضلة"
                        style={s.favTrashOverlay}
                      >
                        <Ionicons name="trash-outline" size={13} color="#fca5a5" />
                      </Pressable>

                      <Text style={s.posterOverlayName} numberOfLines={2}>
                        {item.title}
                      </Text>
                    </View>
                  </Pressable>
                ))}
              </View>
            )
          ) : null}

          {/* ── أفضل 5 ── */}
          {activeTab === "top5" ? <Top5ShelfPanel /> : null}

          {/* ── الإنجازات ولوحة الشرف ── */}
          {activeTab === "achievements" ? (
            <View>
              <Pressable
                onPress={() => router.push("/leaderboard" as any)}
                focusable={tvMode}
                style={({ pressed, focused }) => [
                  s.leaderboardBanner,
                  pressed && { opacity: 0.82 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 10 }}>
                  <Ionicons name="trophy" size={20} color="#FACC15" />
                  <View style={{ alignItems: "flex-end" }}>
                    <Text style={s.leaderboardTitle}>ترتيبي في لوحة الشرف 🏆</Text>
                    <Text style={s.leaderboardSub}>شاهد أبرز المستخدمين ونجوم الأسبوع</Text>
                  </View>
                </View>
                <Ionicons name="chevron-back" size={18} color="#FACC15" />
              </Pressable>
              <AchievementsPanel onBadgeChanged={setEquippedBadge} />
            </View>
          ) : null}

          {/* ── ملخصي ── */}
          {activeTab === "wrapped" ? <WrappedCardPanel /> : null}

          {/* ── تعليقاتك ── */}
          {activeTab === "comments" ? (
            <View style={[s.panelCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={s.sectionTopRow}>
                <Text style={[s.sectionMainTitle, { color: colors.textPrimary }]}>
                  سجل تعليقاتك في الحلقات ({userComments.length})
                </Text>
                <Text style={[s.commentHandleText, { color: colors.accent }]}>
                  {cleanUserHandle}
                </Text>
              </View>

              {userComments.length === 0 ? (
                <View style={s.emptyInline}>
                  <Ionicons name="chatbubble-ellipses-outline" size={34} color={colors.textMuted} />
                  <Text style={[s.emptyTitle, { color: colors.textPrimary }]}>
                    لم تقم بإضافة أي تعليقات بعد
                  </Text>
                  <Text style={[s.emptySub, { color: colors.textMuted }]}>
                    ستظهر تعليقاتك على الحلقات هنا عند مشاركتك في النقاشات
                  </Text>
                </View>
              ) : (
                <View style={{ gap: 12 }}>
                  {userComments.map((c) => (
                    <View
                      key={c.id}
                      style={[
                        s.commentItemCard,
                        { backgroundColor: colors.surface, borderColor: colors.border },
                      ]}
                    >
                      <View style={s.commentTopBar}>
                        <View style={s.commentRightMeta}>
                          {c.animeCover ? (
                            <Image source={{ uri: c.animeCover }} style={s.commentPoster} />
                          ) : null}
                          <View style={s.favMetaCol}>
                            <Text numberOfLines={1} style={[s.favTitle, { color: colors.textPrimary }]}>
                              {c.animeTitle}
                            </Text>
                            <Text style={[s.commentEpLine, { color: colors.textMuted }]}>
                              {c.episode && c.episode > 0 && !c.isAnimeDetail ? (
                                <Text style={{ color: "#38bdf8", fontFamily: "Cairo_700Bold" }}>
                                  الحلقة {c.episode}
                                </Text>
                              ) : (
                                <Text style={{ color: "#a855f7", fontFamily: "Cairo_700Bold" }}>
                                  صفحة وتفاصيل العمل
                                </Text>
                              )}
                              {"  •  "}
                              {c.timeAgo}
                            </Text>
                          </View>
                        </View>

                        <View style={s.favActionsLeft}>
                          <Pressable
                            onPress={() => {
                              if (c.episode && c.episode > 0 && !c.isAnimeDetail) {
                                router.push(
                                  `/comments?animeId=${c.animeId}&ep=${c.episode}&title=${encodeURIComponent(c.animeTitle)}&commentId=${c.id}&highlightId=${c.id}` as any
                                );
                              } else {
                                router.push(
                                  `/comments?animeId=${c.animeId}&title=${encodeURIComponent(c.animeTitle)}&commentId=${c.id}&highlightId=${c.id}` as any
                                );
                              }
                            }}
                            style={s.openItemBtn}
                          >
                            <Text style={s.openItemBtnText}>فتح المناقشة</Text>
                          </Pressable>
                          <Pressable
                            onPress={() => handleDeleteComment(c.id)}
                            style={s.deleteTrashBtn}
                          >
                            <Ionicons name="trash-outline" size={16} color="#f87171" />
                          </Pressable>
                        </View>
                      </View>
                      <Text style={[s.commentBodyText, { color: colors.textSecondary }]}>
                        {c.text}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
            </View>
          ) : null}

          {/* ── ألبوم اللقطات ── */}
          {activeTab === "clips" ? <SavedClipsAlbumPanel /> : null}
        </View>
      </ScrollView>

      {/* ══════════════════════════════════════════════════════════════
          EDIT PROFILE MODAL (Banner + Avatar + Bio + Country + BirthDate + Privacy)
      ══════════════════════════════════════════════════════════════ */}
      <Modal
        visible={editOpen}
        animationType="slide"
        onRequestClose={() => setEditOpen(false)}
      >
        <View style={[s.container, { backgroundColor: colors.background }]}>
          <View
            style={[
              s.modalHeader,
              {
                paddingTop: topPad + 8,
                backgroundColor: colors.surface,
                borderBottomColor: colors.border,
              },
            ]}
          >
            <Pressable
              onPress={() => setEditOpen(false)}
              style={[s.modalCloseBtn, { backgroundColor: colors.surfaceElevated }]}
            >
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </Pressable>
            <Text style={[s.modalTitle, { color: colors.textPrimary }]}>
              تعديل الملف الشخصي
            </Text>
            <Pressable
              onPress={handleSaveProfileChanges}
              disabled={saving}
              style={[s.modalSavePill, { backgroundColor: colors.button }]}
            >
              {saving ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Text style={s.modalSaveText}>حفظ</Text>
              )}
            </Pressable>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ padding: 16, paddingBottom: Math.max(insets.bottom + 36, 48), gap: 16 }}
            keyboardShouldPersistTaps="handled"
          >
            {!!error && (
              <View style={[s.msgBox, { backgroundColor: "rgba(239,68,68,0.12)", borderColor: "rgba(239,68,68,0.3)" }]}>
                <Ionicons name="alert-circle" size={16} color="#f87171" />
                <Text style={[s.msgText, { color: "#fca5a5" }]}>{error}</Text>
              </View>
            )}
            {!!success && (
              <View style={[s.msgBox, { backgroundColor: "rgba(16,185,129,0.12)", borderColor: "rgba(16,185,129,0.3)" }]}>
                <Ionicons name="checkmark-circle" size={16} color="#34d399" />
                <Text style={[s.msgText, { color: "#6ee7b7" }]}>{success}</Text>
              </View>
            )}

            {/* ── 1. Cover Banner Customizer ── */}
            <View style={[s.panelCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={s.sectionTopRow}>
                <Text style={[s.sectionMainTitle, { color: colors.textPrimary }]}>
                  صورة الخلفية (الغلاف)
                </Text>
                <Pressable
                  onPress={handlePickCustomBanner}
                  disabled={uploadingBanner}
                  style={s.uploadSmallBtn}
                >
                  {uploadingBanner ? (
                    <ActivityIndicator size="small" color="#38bdf8" />
                  ) : (
                    <>
                      <Ionicons name="cloud-upload-outline" size={15} color="#38bdf8" />
                      <Text style={s.uploadSmallBtnText}>رفع من الجهاز</Text>
                    </>
                  )}
                </Pressable>
              </View>

              <View style={s.bannerPreviewBox}>
                <Image
                  source={
                    editPreviewBannerSource.kind === "local"
                      ? editPreviewBannerSource.source
                      : { uri: editPreviewBannerSource.uri }
                  }
                  style={StyleSheet.absoluteFill}
                  resizeMode="cover"
                />
                <LinearGradient
                  colors={["transparent", "rgba(9,10,12,0.75)"]}
                  style={StyleSheet.absoluteFill}
                />
                <Text style={s.bannerPreviewBadge}>معاينة الخلفية الحالية</Text>
              </View>

              <Text style={[s.fieldLabel, { color: colors.textSecondary, marginTop: 12 }]}>
                اختر من تصاميم ANIME NOVA الجديدة أو تلقائياً من مفضلتك:
              </Text>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 10, flexDirection: ROW_RTL }}
              >
                {PROFILE_BANNER_PRESETS.map((preset) => {
                  const selected = bannerPresetInput === preset.id;
                  return (
                    <Pressable
                      key={preset.id}
                      onPress={() => void handleSelectBannerPreset(preset.id)}
                      style={[
                        s.presetThumbWrap,
                        { borderColor: selected ? colors.accent : colors.border },
                      ]}
                    >
                      <Image source={preset.source} style={s.presetThumbImg} resizeMode="cover" />
                      <LinearGradient
                        colors={["transparent", "rgba(2,6,23,0.88)"]}
                        style={StyleSheet.absoluteFill}
                      />
                      {selected ? (
                        <View style={[s.presetCheck, { backgroundColor: colors.accent }]}>
                          <Ionicons name="checkmark" size={12} color="#fff" />
                        </View>
                      ) : null}
                      <Text numberOfLines={1} style={s.presetThumbLabel}>
                        {preset.label}
                      </Text>
                    </Pressable>
                  );
                })}

                <Pressable
                  onPress={() => void handleSelectBannerPreset("auto")}
                  style={[
                    s.presetThumbWrap,
                    {
                      borderColor: bannerPresetInput === "auto" ? colors.accent : colors.border,
                      backgroundColor: colors.surfaceElevated,
                      alignItems: "center",
                      justifyContent: "center",
                    },
                  ]}
                >
                  <Ionicons name="sparkles-outline" size={22} color={colors.accent} />
                  {bannerPresetInput === "auto" ? (
                    <View style={[s.presetCheck, { backgroundColor: colors.accent }]}>
                      <Ionicons name="checkmark" size={12} color="#fff" />
                    </View>
                  ) : null}
                  <Text numberOfLines={1} style={s.presetThumbLabel}>
                    تلقائي من المفضلة
                  </Text>
                </Pressable>
              </ScrollView>
            </View>

            {/* ── 2. Avatar Picker & Colors ── */}
            <View style={[s.panelCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[s.sectionMainTitle, { color: colors.textPrimary, marginBottom: 12 }]}>
                صورة البروفايل
              </Text>
              <View style={s.avatarCenterBox}>
                <View style={s.largeAvatarPreview}>
                  {user?.profileImageUrl ? (
                    <Image source={{ uri: user.profileImageUrl }} style={s.avatarImgFull} />
                  ) : (
                    <LinearGradient colors={avatarGradient} style={s.avatarImgFull}>
                      <Text style={s.avatarLetterBig}>{letter}</Text>
                    </LinearGradient>
                  )}
                </View>

                <View style={s.avatarActionBtnsRow}>
                  <Pressable
                    onPress={handlePickAvatar}
                    disabled={uploadingImg}
                    style={s.uploadDeviceBtn}
                  >
                    {uploadingImg ? (
                      <ActivityIndicator size="small" color="#38bdf8" />
                    ) : (
                      <>
                        <Ionicons name="image-outline" size={16} color="#38bdf8" />
                        <Text style={s.uploadDeviceBtnText}>رفع صورة من الجهاز</Text>
                      </>
                    )}
                  </Pressable>

                  {user?.profileImageUrl ? (
                    <Pressable
                      onPress={() => void handleSelectAvatar(null)}
                      disabled={uploadingImg}
                      style={s.removeAvatarBtn}
                    >
                      <Ionicons name="trash-outline" size={15} color="#f87171" />
                      <Text style={s.removeAvatarBtnText}>إزالة</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>

              <Text style={[s.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
                لون الأفاتار الافتراضي:
              </Text>
              <View style={s.colorSwatchesRow}>
                {AVATAR_COLORS.map(([c1, c2], idx) => {
                  const activeColor = colorIdx === idx && !user?.profileImageUrl;
                  return (
                    <Pressable
                      key={idx}
                      onPress={() => void handleSelectColor(idx)}
                      style={[s.colorSwatchWrap, activeColor && { borderColor: colors.accent }]}
                    >
                      <LinearGradient colors={[c1, c2]} style={s.colorSwatchCircle}>
                        {activeColor ? <Ionicons name="checkmark" size={16} color="#fff" /> : null}
                      </LinearGradient>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* ── 3. Identity, Bio, Country & Birth Date ── */}
            <View style={[s.panelCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[s.sectionMainTitle, { color: colors.textPrimary, marginBottom: 12 }]}>
                البيانات الشخصية والنبذة
              </Text>

              <Text style={[s.fieldLabel, { color: colors.textSecondary }]}>الاسم الظاهر</Text>
              <View style={[s.fieldInputWrap, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <TextInput
                  value={displayName}
                  onChangeText={(v) => {
                    setDisplayName(v);
                    setError("");
                  }}
                  placeholder="اسمك الظاهر للآخرين"
                  placeholderTextColor={colors.textMuted}
                  style={[s.fieldInput, { color: colors.textPrimary }]}
                  textAlign="right"
                />
              </View>

              <Text style={[s.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
                معرّف الحساب (@username)
              </Text>
              <View style={[s.fieldInputWrap, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <TextInput
                  value={usernameInput}
                  onChangeText={(v) => {
                    const clean = v.replace(/\s+/g, "");
                    setUsernameInput(clean.startsWith("@") ? clean : `@${clean}`);
                    setError("");
                  }}
                  placeholder="@username"
                  placeholderTextColor="#38bdf8"
                  style={[s.fieldInput, { color: "#38bdf8", textAlign: "left" }]}
                />
              </View>

              <Text style={[s.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
                نبذة تعريفية
              </Text>
              <View style={[s.fieldInputWrap, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <TextInput
                  value={bioInput}
                  onChangeText={(v) => setBioInput(v.slice(0, 180))}
                  placeholder="اكتب عبارة أو نبذة قصيرة تعبر عن ذوقك في الأنمي..."
                  placeholderTextColor={colors.textMuted}
                  multiline
                  numberOfLines={3}
                  style={[s.fieldInput, { color: colors.textPrimary, minHeight: 74, textAlignVertical: "top" }]}
                  textAlign="right"
                />
              </View>

              <Text style={[s.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
                البلد
              </Text>
              <View style={[s.fieldInputWrap, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <TextInput
                  value={countryInput}
                  onChangeText={(v) => setCountryInput(v.slice(0, 48))}
                  placeholder="مثال: السعودية، مصر، العراق..."
                  placeholderTextColor={colors.textMuted}
                  style={[s.fieldInput, { color: colors.textPrimary }]}
                  textAlign="right"
                />
              </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 6, flexDirection: ROW_RTL, marginTop: 8 }}
              >
                {QUICK_COUNTRIES.map((c) => {
                  const chosen = countryInput.trim() === c;
                  return (
                    <Pressable
                      key={c}
                      onPress={() => setCountryInput(c)}
                      style={[
                        s.quickChipBtn,
                        {
                          backgroundColor: chosen ? colors.accentSurface : colors.surface,
                          borderColor: chosen ? colors.accent : colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          s.quickChipText,
                          { color: chosen ? colors.accent : colors.textSecondary },
                        ]}
                      >
                        {c}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              <Text style={[s.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
                تاريخ الميلاد (السنة أو التاريخ)
              </Text>
              <View style={[s.fieldInputWrap, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <TextInput
                  value={birthDateInput}
                  onChangeText={(v) => setBirthDateInput(v.slice(0, 24))}
                  placeholder="مثال: 2002 أو 2004/05/12"
                  placeholderTextColor={colors.textMuted}
                  style={[s.fieldInput, { color: colors.textPrimary }]}
                  textAlign="right"
                />
              </View>

              <View style={[s.switchRow, { borderTopColor: colors.border }]}>
                <View style={{ flex: 1, alignItems: "flex-end" }}>
                  <Text style={[s.switchTitle, { color: colors.textPrimary }]}>
                    إظهار تاريخ الميلاد في الملف العام
                  </Text>
                  <Text style={[s.switchSub, { color: colors.textMuted }]}>
                    عند التعطيل يظهر «غير محدد» لباقي الأعضاء
                  </Text>
                </View>
                <Switch
                  value={showBirthDateInput}
                  onValueChange={setShowBirthDateInput}
                  trackColor={{ false: "#334155", true: colors.button }}
                  thumbColor="#ffffff"
                />
              </View>

              <View style={[s.switchRow, { borderTopColor: colors.border }]}>
                <View style={{ flex: 1, alignItems: "flex-end" }}>
                  <Text style={[s.switchTitle, { color: colors.textPrimary }]}>
                    إظهار ملفي الشخصي للآخرين
                  </Text>
                  <Text style={[s.switchSub, { color: colors.textMuted }]}>
                    يتيح للمستخدمين رؤية نبذتك ومفضلاتك ومشاهداتك عند الضغط على اسمك
                  </Text>
                </View>
                <Switch
                  value={isPublicInput}
                  onValueChange={setIsPublicInput}
                  trackColor={{ false: "#334155", true: colors.button }}
                  thumbColor="#ffffff"
                />
              </View>
            </View>

            {/* ── 4. Link TV & Account Actions ── */}
            <View style={[s.panelCard, { backgroundColor: colors.card, borderColor: colors.border, gap: 10 }]}>
              <Pressable
                testID="profile-link-new-device"
                onPress={() => {
                  setEditOpen(false);
                  router.push({ pathname: "/settings", params: { openTvLink: "1" } } as any);
                }}
                style={[s.accountActionRow, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}
              >
                <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 10, flex: 1 }}>
                  <Ionicons name="tv-outline" size={20} color={colors.accent} />
                  <View style={{ flex: 1, alignItems: "flex-end" }}>
                    <Text style={[s.switchTitle, { color: colors.textPrimary }]}>
                      ربط جهاز جديد (تلفاز أو هاتف)
                    </Text>
                    <Text style={[s.switchSub, { color: colors.textMuted }]}>
                      امسح رمز QR من الشاشة الأخرى لتسجيل الدخول فوراً
                    </Text>
                  </View>
                </View>
                <Ionicons name="chevron-back" size={18} color={colors.accent} />
              </Pressable>

              <Pressable
                onPress={handleLogout}
                style={[s.accountActionRow, { backgroundColor: colors.destructiveSurface, borderColor: colors.destructiveBorder }]}
              >
                <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 10 }}>
                  <Ionicons name="log-out-outline" size={19} color="#f87171" />
                  <Text style={{ fontSize: 13.5, fontFamily: "Cairo_800ExtraBold", color: "#fca5a5" }}>
                    تسجيل الخروج من الحساب
                  </Text>
                </View>
                <Ionicons name="chevron-back" size={17} color="#f87171" />
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  container: { flex: 1 },
  guestBannerWrap: {
    paddingHorizontal: 16,
    marginTop: 14,
  },
  guestCard: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
  },
  guestTitle: {
    fontSize: 13.5,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
  },
  guestSub: {
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    marginTop: 2,
    lineHeight: 18,
  },
  guestLoginBtn: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 12,
  },
  guestLoginBtnText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontFamily: "Cairo_800ExtraBold",
  },
  tabBarScroll: {
    flexDirection: ROW_RTL,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    gap: 6,
  },
  tabItemBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  tabItemText: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
  tabBody: {
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  emptyCard: {
    borderRadius: 20,
    borderWidth: 1,
    paddingVertical: 34,
    paddingHorizontal: 20,
    alignItems: "center",
    gap: 8,
  },
  emptyInline: {
    paddingVertical: 28,
    alignItems: "center",
    gap: 8,
  },
  emptyTitle: {
    fontSize: 13.5,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "center",
  },
  emptySub: {
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "center",
    lineHeight: 19,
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
  },
  gridPoster: {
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
  scoreBadge: {
    position: "absolute",
    top: 6,
    left: 6,
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 3,
    backgroundColor: "rgba(2,6,23,0.82)",
    borderRadius: 7,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  scoreBadgeText: {
    color: "#fbbf24",
    fontSize: 10,
    fontFamily: "Cairo_800ExtraBold",
  },
  favTrashOverlay: {
    position: "absolute",
    top: 6,
    right: 6,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: "rgba(9,10,12,0.72)",
    alignItems: "center",
    justifyContent: "center",
  },
  posterOverlayName: {
    position: "absolute",
    left: 6,
    right: 6,
    bottom: 6,
    color: "#FFFFFF",
    fontSize: 10.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
    lineHeight: 14,
  },
  leaderboardBanner: {
    flexDirection: "row-reverse",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
    marginBottom: 12,
    backgroundColor: "rgba(250, 204, 21, 0.12)",
    borderWidth: 1,
    borderColor: "rgba(250, 204, 21, 0.38)",
  },
  leaderboardTitle: {
    fontSize: 13.5,
    fontFamily: "Cairo_800ExtraBold",
    color: "#F8FAFC",
  },
  leaderboardSub: {
    fontSize: 11,
    fontFamily: "Cairo_400Regular",
    color: "#CBD5E1",
  },
  panelCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
  },
  sectionTopRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
    gap: 8,
  },
  sectionMainTitle: {
    fontSize: 14,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
  },
  commentHandleText: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
  },
  commentItemCard: {
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    gap: 10,
  },
  commentTopBar: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  commentRightMeta: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  commentPoster: {
    width: 42,
    height: 56,
    borderRadius: 9,
    backgroundColor: "#1e293b",
  },
  favMetaCol: {
    flex: 1,
    alignItems: "flex-end",
    gap: 3,
  },
  favTitle: {
    fontSize: 13.5,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
  },
  commentEpLine: {
    fontSize: 11,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
  },
  favActionsLeft: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
  },
  openItemBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 11,
    backgroundColor: "rgba(14,165,233,0.14)",
    borderWidth: 1,
    borderColor: "rgba(14,165,233,0.38)",
  },
  openItemBtnText: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
    color: "#38bdf8",
  },
  deleteTrashBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(127,29,29,0.28)",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.32)",
  },
  commentBodyText: {
    fontSize: 13,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    lineHeight: 22,
  },
  modalHeader: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
  },
  modalCloseBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  modalTitle: {
    fontSize: 16,
    fontFamily: "Cairo_800ExtraBold",
  },
  modalSavePill: {
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 16,
    minWidth: 64,
    alignItems: "center",
  },
  modalSaveText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontFamily: "Cairo_800ExtraBold",
  },
  msgBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  msgText: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
    flex: 1,
    textAlign: "right",
  },
  uploadSmallBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 11,
    backgroundColor: "rgba(14,165,233,0.14)",
    borderWidth: 1,
    borderColor: "rgba(14,165,233,0.38)",
  },
  uploadSmallBtnText: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
    color: "#38bdf8",
  },
  bannerPreviewBox: {
    width: "100%",
    height: 118,
    borderRadius: 14,
    overflow: "hidden",
    justifyContent: "flex-end",
    padding: 10,
    backgroundColor: "#090A0C",
  },
  bannerPreviewBadge: {
    color: "#E2E8F0",
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
  },
  presetThumbWrap: {
    width: 118,
    height: 70,
    borderRadius: 12,
    borderWidth: 2,
    overflow: "hidden",
    justifyContent: "flex-end",
    padding: 6,
  },
  presetThumbImg: {
    ...StyleSheet.absoluteFillObject,
  },
  presetCheck: {
    position: "absolute",
    top: 5,
    left: 5,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  presetThumbLabel: {
    color: "#FFFFFF",
    fontSize: 10.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
  },
  avatarCenterBox: {
    alignItems: "center",
    gap: 12,
  },
  largeAvatarPreview: {
    width: 88,
    height: 88,
    borderRadius: 44,
    overflow: "hidden",
    borderWidth: 3,
    borderColor: "#F8FAFC",
    backgroundColor: "#1e293b",
  },
  avatarImgFull: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  avatarLetterBig: {
    color: "#FFFFFF",
    fontSize: 34,
    fontFamily: "Cairo_800ExtraBold",
  },
  avatarActionBtnsRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  uploadDeviceBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: "rgba(14,165,233,0.16)",
    borderWidth: 1,
    borderColor: "rgba(14,165,233,0.45)",
  },
  uploadDeviceBtnText: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
    color: "#38bdf8",
  },
  removeAvatarBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: "rgba(127,29,29,0.28)",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.35)",
  },
  removeAvatarBtnText: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
    color: "#fca5a5",
  },
  colorSwatchesRow: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    gap: 10,
    justifyContent: "flex-start",
  },
  colorSwatchWrap: {
    width: 42,
    height: 42,
    borderRadius: 14,
    padding: 2,
    borderWidth: 2,
    borderColor: "transparent",
  },
  colorSwatchCircle: {
    flex: 1,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  fieldLabel: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
    marginBottom: 6,
  },
  fieldInputWrap: {
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
  },
  fieldInput: {
    fontSize: 13.5,
    fontFamily: "Cairo_700Bold",
    paddingVertical: 11,
  },
  quickChipBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
  },
  quickChipText: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
  },
  switchRow: {
    marginTop: 16,
    paddingTop: 14,
    borderTopWidth: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  switchTitle: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
  },
  switchSub: {
    fontSize: 11,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    marginTop: 2,
    lineHeight: 17,
  },
  accountActionRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
});
