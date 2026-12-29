import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  Image,
  Linking,
  Modal,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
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
import { upgradePosterUrl } from "@/utils/posterQualityLogic.mjs";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";
const FAV_CHARS_KEY = "fav-characters";

interface BioSegment {
  text: string;
  isSpoiler: boolean;
}

interface VoiceActorItem {
  id: number;
  name: string;
  nativeName: string | null;
  language: string;
  image: string;
  siteUrl: string | null;
  worksCount: number;
}

interface AnimeWorkItem {
  id: number;
  title: string;
  titleAr: string | null;
  english: string | null;
  romaji: string | null;
  cover: string;
  year: number | null;
  format: string | null;
  status: string | null;
  score: number | null;
  episodes: number | null;
  role: string;
}

interface MangaWorkItem {
  id: number;
  title: string;
  english: string | null;
  romaji: string | null;
  cover: string;
  year: number | null;
  format: string | null;
  status: string | null;
  score: number | null;
  chapters: number | null;
  role: string;
}

interface CharacterDetail {
  id: number;
  name: string;
  nativeName: string | null;
  alternatives: string[];
  image: string;
  favourites: number;
  siteUrl: string;
  age: string | null;
  gender: string | null;
  bloodType: string | null;
  dateOfBirth: { year: number | null; month: number | null; day: number | null } | null;
  descriptionSegments: BioSegment[];
  descriptionEn: string | null;
  descriptionAr: string | null;
  voiceActors: VoiceActorItem[];
  animeWorks: AnimeWorkItem[];
  mangaWorks: MangaWorkItem[];
}

const AR_MONTHS = [
  "",
  "يناير",
  "فبراير",
  "مارس",
  "أبريل",
  "مايو",
  "يونيو",
  "يوليو",
  "أغسطس",
  "سبتمبر",
  "أكتوبر",
  "نوفمبر",
  "ديسمبر",
];

function formatBirthDate(dob: CharacterDetail["dateOfBirth"]): string | null {
  if (!dob) return null;
  const parts: string[] = [];
  if (dob.day) parts.push(String(dob.day));
  if (dob.month && dob.month >= 1 && dob.month <= 12) parts.push(AR_MONTHS[dob.month]);
  if (dob.year) parts.push(String(dob.year));
  return parts.length ? parts.join(" ") : null;
}

function formatGenderAr(gender: string | null): string | null {
  if (!gender) return null;
  const g = gender.toLowerCase();
  if (g === "male") return "ذكر";
  if (g === "female") return "أنثى";
  if (g === "non-binary") return "غير ثنائي";
  return gender;
}

function formatLanguageAr(lang: string): string {
  const l = lang.toLowerCase();
  if (l.includes("japanese")) return "ياباني";
  if (l.includes("arabic")) return "عربي";
  if (l.includes("english")) return "إنجليزي";
  if (l.includes("korean")) return "كوري";
  if (l.includes("chinese")) return "صيني";
  if (l.includes("french")) return "فرنسي";
  if (l.includes("spanish")) return "إسباني";
  if (l.includes("german")) return "ألماني";
  if (l.includes("italian")) return "إيطالي";
  if (l.includes("portuguese")) return "برتغالي";
  return lang || "أخرى";
}

function formatFormatAr(format: string | null): string | null {
  switch ((format || "").toUpperCase()) {
    case "TV": return "مسلسل";
    case "TV_SHORT": return "قصير";
    case "MOVIE": return "فيلم";
    case "OVA": return "OVA";
    case "ONA": return "ONA";
    case "SPECIAL": return "خاص";
    case "MUSIC": return "موسيقي";
    case "MANGA": return "مانجا";
    case "NOVEL": return "رواية";
    case "ONE_SHOT": return "ون شوت";
    default: return format || null;
  }
}

function formatStatusAr(status: string | null): string | null {
  switch ((status || "").toUpperCase()) {
    case "FINISHED": return "مكتمل";
    case "RELEASING": return "مستمر";
    case "NOT_YET_RELEASED": return "قريباً";
    case "CANCELLED": return "ملغى";
    case "HIATUS": return "متوقف";
    default: return null;
  }
}

function formatRoleAr(role: string): string {
  const r = role.toUpperCase();
  if (r === "MAIN") return "رئيسية";
  if (r === "SUPPORTING") return "ثانوية";
  if (r === "BACKGROUND") return "خلفية";
  return "ظهور";
}

function formatCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  return n.toLocaleString("en-US");
}

export default function CharacterDetailScreen() {
  const colors = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const params = useLocalSearchParams<{
    id?: string;
    name?: string;
    image?: string;
    animeId?: string;
    animeTitle?: string;
  }>();

  const charId = Number(params.id || 0);
  const topPad = Platform.OS === "web" ? 16 : insets.top;
  const bottomPad = Math.max(insets.bottom, 20);

  const [detail, setDetail] = useState<CharacterDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [bioAr, setBioAr] = useState<string | null>(null);
  const [bioArLoading, setBioArLoading] = useState(false);
  const [showOriginalBio, setShowOriginalBio] = useState(false);
  const [revealedSpoilers, setRevealedSpoilers] = useState<Set<number>>(new Set());
  const [isFav, setIsFav] = useState(false);
  const [commentCount, setCommentCount] = useState<number | null>(null);
  const [imageZoomOpen, setImageZoomOpen] = useState(false);
  const [vaExpanded, setVaExpanded] = useState(false);
  const [mangaExpanded, setMangaExpanded] = useState(false);

  const previewName = typeof params.name === "string" ? params.name : "";
  const previewImage = typeof params.image === "string" ? params.image : "";

  const displayName = detail?.name || previewName || "شخصية";
  const displayImage = detail?.image || previewImage || "";

  // Check favourite status
  useEffect(() => {
    if (!charId) return;
    AsyncStorage.getItem(FAV_CHARS_KEY)
      .then((raw) => {
        if (!raw) return;
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          setIsFav(arr.some((c: any) => Number(c?.id) === charId));
        }
      })
      .catch(() => {});
  }, [charId]);

  // Fetch full character details + comment count + Arabic bio in parallel
  useEffect(() => {
    if (!Number.isInteger(charId) || charId <= 0) {
      setError("معرّف الشخصية غير صالح");
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setRevealedSpoilers(new Set());
    setShowOriginalBio(false);

    fetch(`${getBaseUrl()}/api/discover/character/${charId}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as CharacterDetail;
      })
      .then((data) => {
        if (cancelled) return;
        setDetail(data);
        if (data.descriptionAr) {
          setBioAr(data.descriptionAr);
        }
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setError("تعذر تحميل تفاصيل الشخصية حالياً");
        setLoading(false);
      });

    fetch(`${getBaseUrl()}/api/comments/count?tmdbId=${encodeURIComponent(`character-${charId}`)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: any) => {
        if (!cancelled && typeof d?.count === "number") setCommentCount(d.count);
      })
      .catch(() => {});

    setBioArLoading(true);
    fetch(`${getBaseUrl()}/api/discover/character-bio-ar?id=${charId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: any) => {
        if (cancelled) return;
        if (d?.descriptionAr && typeof d.descriptionAr === "string") {
          setBioAr(d.descriptionAr);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setBioArLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [charId]);

  const toggleFavorite = useCallback(async () => {
    if (!charId) return;
    try {
      const raw = await AsyncStorage.getItem(FAV_CHARS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      const arr: any[] = Array.isArray(parsed) ? parsed : [];
      const exists = arr.some((c) => Number(c?.id) === charId);
      const topAnime = detail?.animeWorks?.[0];
      const next = exists
        ? arr.filter((c) => Number(c?.id) !== charId)
        : [
            {
              id: charId,
              name: displayName,
              image: displayImage,
              animeId: topAnime?.id || (params.animeId ? Number(params.animeId) : undefined),
              animeTitle: topAnime?.title || params.animeTitle || undefined,
            },
            ...arr,
          ];
      await AsyncStorage.setItem(FAV_CHARS_KEY, JSON.stringify(next));
      setIsFav(!exists);
    } catch {}
  }, [charId, detail?.animeWorks, displayImage, displayName, params.animeId, params.animeTitle]);

  const openComments = useCallback(() => {
    if (!charId) return;
    router.push({
      pathname: "/comments" as any,
      params: {
        tmdbId: `character-${charId}`,
        type: "character",
        title: displayName,
      },
    });
  }, [charId, displayName, router]);

  const shareCharacter = useCallback(() => {
    if (!charId) return;
    const url = detail?.siteUrl || `https://anilist.co/character/${charId}`;
    void Share.share({
      message: `${displayName} — ${url}`,
    }).catch(() => {});
  }, [charId, detail?.siteUrl, displayName]);

  const openExternal = useCallback(() => {
    const url = detail?.siteUrl || `https://anilist.co/character/${charId}`;
    void Linking.openURL(url).catch(() => {});
  }, [charId, detail?.siteUrl]);

  const infoChips = useMemo(() => {
    if (!detail) return [];
    const list: Array<{ icon: keyof typeof Ionicons.glyphMap; label: string; value: string }> = [];
    const dob = formatBirthDate(detail.dateOfBirth);
    if (dob) list.push({ icon: "calendar-outline", label: "الميلاد", value: dob });
    if (detail.age) list.push({ icon: "hourglass-outline", label: "العمر", value: detail.age });
    const gender = formatGenderAr(detail.gender);
    if (gender) list.push({ icon: "person-outline", label: "الجنس", value: gender });
    if (detail.bloodType) list.push({ icon: "water-outline", label: "فصيلة الدم", value: detail.bloodType });
    return list;
  }, [detail]);

  const animeCols = tvMode ? 5 : width >= 760 ? 4 : width >= 520 ? 3 : 2;
  const animeGap = tvMode ? 14 : 10;
  const sidePad = 14;
  const animeCardWidth = Math.floor((width - sidePad * 2 - animeGap * (animeCols - 1)) / animeCols);
  const animeCardHeight = Math.round(animeCardWidth * 1.42);

  const styles = useMemo(() => createStyles(colors, tvMode), [colors, tvMode]);

  const hasBioContent = Boolean(bioAr || detail?.descriptionEn || (detail?.descriptionSegments?.length ?? 0) > 0);
  const showingArabic = Boolean(bioAr) && !showOriginalBio;

  return (
    <View style={styles.root}>
      {/* Fixed blurred ambient top backdrop */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: bottomPad + 28 }}
        showsVerticalScrollIndicator={false}
      >
        {/* ── Cinematic Hero Header ── */}
        <View style={[styles.heroWrap, { paddingTop: topPad + 10 }]}>
          {displayImage ? (
            <Image
              source={{ uri: displayImage }}
              style={StyleSheet.absoluteFill}
              resizeMode="cover"
              blurRadius={Platform.OS === "android" ? 18 : 22}
            />
          ) : null}
          <LinearGradient
            colors={[
              "rgba(7,9,14,0.52)",
              "rgba(7,9,14,0.72)",
              colors.background,
            ]}
            locations={[0, 0.55, 1]}
            style={StyleSheet.absoluteFill}
          />

          {/* Top Bar */}
          <View style={styles.topBar}>
            <Pressable
              onPress={() => (router.canGoBack() ? router.back() : router.replace("/characters" as any))}
              focusable={tvMode}
              hitSlop={10}
              style={({ focused, pressed }) => [
                styles.circleBtn,
                pressed && { opacity: 0.78 },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="arrow-forward" size={20} color="#FFFFFF" />
            </Pressable>

            <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 8 }}>
              <Pressable
                onPress={shareCharacter}
                focusable={tvMode}
                hitSlop={8}
                style={({ focused, pressed }) => [
                  styles.circleBtn,
                  pressed && { opacity: 0.78 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons name="share-social-outline" size={18} color="#FFFFFF" />
              </Pressable>
            </View>
          </View>

          {/* Character Portrait + Identity */}
          <View style={styles.heroBody}>
            <Pressable
              onPress={() => displayImage && setImageZoomOpen(true)}
              focusable={tvMode}
              style={({ focused, pressed }) => [
                styles.portraitFrame,
                pressed && { opacity: 0.92 },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              {displayImage ? (
                <Image source={{ uri: displayImage }} style={styles.portraitImg} resizeMode="cover" />
              ) : (
                <View style={[styles.portraitImg, { alignItems: "center", justifyContent: "center", backgroundColor: colors.surface }]}>
                  <Ionicons name="person" size={44} color={colors.textMuted} />
                </View>
              )}
              {displayImage ? (
                <View style={styles.zoomHint}>
                  <Ionicons name="expand-outline" size={13} color="#FFFFFF" />
                </View>
              ) : null}
            </Pressable>

            <Text style={styles.charName} numberOfLines={2}>
              {displayName}
            </Text>
            {detail?.nativeName ? (
              <Text style={styles.nativeName} numberOfLines={1}>
                {detail.nativeName}
              </Text>
            ) : null}

            {/* Favourites & Quick Counts Pill */}
            <View style={styles.statsBadgeRow}>
              <View style={styles.favCountPill}>
                <Ionicons name="heart" size={13} color="#FB7185" />
                <Text style={styles.favCountText}>{formatCount(detail?.favourites ?? 0)}</Text>
                <Text style={styles.favCountLabel}>مفضلة</Text>
              </View>
              {detail?.animeWorks?.length ? (
                <View style={styles.metaPill}>
                  <Ionicons name="tv-outline" size={13} color={colors.accent} />
                  <Text style={styles.metaPillText}>{detail.animeWorks.length} أنمي</Text>
                </View>
              ) : null}
              {detail?.voiceActors?.length ? (
                <View style={styles.metaPill}>
                  <Ionicons name="mic-outline" size={13} color="#38BDF8" />
                  <Text style={styles.metaPillText}>{detail.voiceActors.length} مؤدٍ</Text>
                </View>
              ) : null}
            </View>
          </View>
        </View>

        {/* ── Action Strip (Comments / Favourite / External) ── */}
        <View style={styles.actionStrip}>
          <Pressable
            onPress={toggleFavorite}
            focusable={tvMode}
            style={({ focused, pressed }) => [
              styles.actionBtn,
              isFav && { backgroundColor: "rgba(244,63,94,0.18)", borderColor: "rgba(244,63,94,0.55)" },
              pressed && { opacity: 0.85 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name={isFav ? "heart" : "heart-outline"} size={18} color={isFav ? "#FB7185" : colors.textPrimary} />
            <Text style={[styles.actionBtnText, isFav && { color: "#FB7185" }]}>
              {isFav ? "في المفضلة" : "أضف للمفضلة"}
            </Text>
          </Pressable>

          <Pressable
            onPress={openComments}
            focusable={tvMode}
            style={({ focused, pressed }) => [
              styles.actionBtn,
              styles.actionBtnAccent,
              pressed && { opacity: 0.85 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="chatbubbles-outline" size={18} color={colors.accent} />
            <Text style={[styles.actionBtnText, { color: colors.accent }]}>
              التعليقات{commentCount !== null && commentCount > 0 ? ` (${commentCount})` : ""}
            </Text>
          </Pressable>

          <Pressable
            onPress={openExternal}
            focusable={tvMode}
            style={({ focused, pressed }) => [
              styles.actionIconBtn,
              pressed && { opacity: 0.85 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="open-outline" size={18} color={colors.textPrimary} />
          </Pressable>
        </View>

        {/* ── Identity Chips ── */}
        {infoChips.length > 0 ? (
          <View style={styles.chipsWrap}>
            {infoChips.map((chip) => (
              <View key={chip.label} style={styles.infoChip}>
                <Ionicons name={chip.icon} size={13} color={colors.accent} />
                <Text style={styles.infoChipLabel}>{chip.label}:</Text>
                <Text style={styles.infoChipValue}>{chip.value}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {/* ── Loading / Error State ── */}
        {loading ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={styles.loadingText}>جارٍ تحميل عالم الشخصية...</Text>
          </View>
        ) : error ? (
          <View style={styles.errorCard}>
            <Ionicons name="alert-circle-outline" size={28} color="#FB7185" />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : (
          <View style={{ paddingHorizontal: sidePad, gap: 14 }}>
            {/* ── Bio Card with Arabic Auto-Translation & Spoiler Shield ── */}
            {hasBioContent ? (
              <View style={styles.card}>
                <View style={styles.cardHeaderRow}>
                  <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 7 }}>
                    <View style={[styles.sectionAccentBar, { backgroundColor: colors.accent }]} />
                    <Text style={styles.cardTitle}>نبذة عن الشخصية</Text>
                    {bioArLoading && !bioAr ? (
                      <ActivityIndicator size="small" color={colors.accent} style={{ marginHorizontal: 4 }} />
                    ) : null}
                  </View>
                  {bioAr && (detail?.descriptionEn || detail?.descriptionSegments?.length) ? (
                    <Pressable
                      onPress={() => setShowOriginalBio((v) => !v)}
                      focusable={tvMode}
                      style={({ focused }) => [styles.langToggle, tvMode && tvFocusStyle(focused)]}
                    >
                      <Ionicons name="language-outline" size={12} color={colors.accent} />
                      <Text style={styles.langToggleText}>
                        {showingArabic ? "النص الأصلي" : "العربية"}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>

                {showingArabic ? (
                  <Text style={styles.bioTextAr}>{bioAr}</Text>
                ) : detail?.descriptionSegments?.length ? (
                  <View style={{ gap: 8 }}>
                    {detail.descriptionSegments.map((seg, idx) => {
                      if (!seg.isSpoiler) {
                        return (
                          <Text key={idx} style={styles.bioTextEn}>
                            {seg.text}
                          </Text>
                        );
                      }
                      const revealed = revealedSpoilers.has(idx);
                      if (revealed) {
                        return (
                          <Pressable
                            key={idx}
                            onPress={() => {
                              setRevealedSpoilers((prev) => {
                                const n = new Set(prev);
                                n.delete(idx);
                                return n;
                              });
                            }}
                            style={styles.spoilerRevealedBox}
                          >
                            <Text style={styles.spoilerTag}>حرق مكشوف • اضغط للإخفاء</Text>
                            <Text style={styles.bioTextEn}>{seg.text}</Text>
                          </Pressable>
                        );
                      }
                      return (
                        <Pressable
                          key={idx}
                          onPress={() => {
                            setRevealedSpoilers((prev) => {
                              const n = new Set(prev);
                              n.add(idx);
                              return n;
                            });
                          }}
                          focusable={tvMode}
                          style={({ focused }) => [styles.spoilerHiddenBox, tvMode && tvFocusStyle(focused)]}
                        >
                          <Ionicons name="eye-off-outline" size={15} color="#FBBF24" />
                          <Text style={styles.spoilerHiddenText}>مقطع يحتوي على حرق — اضغط للكشف</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : detail?.descriptionEn ? (
                  <Text style={styles.bioTextEn}>{detail.descriptionEn}</Text>
                ) : null}
              </View>
            ) : null}

            {/* ── Collapsible: Voice Actors ── */}
            {detail?.voiceActors?.length ? (
              <View style={styles.card}>
                <Pressable
                  onPress={() => setVaExpanded((v) => !v)}
                  focusable={tvMode}
                  style={({ focused }) => [styles.accordionHeader, tvMode && tvFocusStyle(focused)]}
                >
                  <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 8 }}>
                    <View style={[styles.accordionIcon, { backgroundColor: "rgba(56,189,248,0.14)" }]}>
                      <Ionicons name="mic-outline" size={16} color="#38BDF8" />
                    </View>
                    <Text style={styles.cardTitle}>مؤدو الأصوات</Text>
                    <View style={styles.countChip}>
                      <Text style={styles.countChipText}>{detail.voiceActors.length}</Text>
                    </View>
                  </View>
                  <Ionicons
                    name={vaExpanded ? "chevron-up" : "chevron-down"}
                    size={18}
                    color={colors.textMuted}
                  />
                </Pressable>

                {vaExpanded ? (
                  <View style={styles.accordionList}>
                    {detail.voiceActors.map((va) => (
                      <Pressable
                        key={va.id}
                        onPress={() => va.siteUrl && Linking.openURL(va.siteUrl).catch(() => {})}
                        focusable={tvMode}
                        style={({ focused, pressed }) => [
                          styles.vaRow,
                          pressed && { opacity: 0.8 },
                          tvMode && tvFocusStyle(focused),
                        ]}
                      >
                        {va.image ? (
                          <Image source={{ uri: va.image }} style={styles.vaAvatar} resizeMode="cover" />
                        ) : (
                          <View style={[styles.vaAvatar, { alignItems: "center", justifyContent: "center", backgroundColor: colors.surface }]}>
                            <Ionicons name="person" size={18} color={colors.textMuted} />
                          </View>
                        )}
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={styles.vaName} numberOfLines={1}>{va.name}</Text>
                          {va.nativeName ? (
                            <Text style={styles.vaNative} numberOfLines={1}>{va.nativeName}</Text>
                          ) : null}
                        </View>
                        <View style={styles.vaLangBadge}>
                          <Text style={styles.vaLangText}>{formatLanguageAr(va.language)}</Text>
                        </View>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}

            {/* ── Collapsible: Manga Works ── */}
            {detail?.mangaWorks?.length ? (
              <View style={styles.card}>
                <Pressable
                  onPress={() => setMangaExpanded((v) => !v)}
                  focusable={tvMode}
                  style={({ focused }) => [styles.accordionHeader, tvMode && tvFocusStyle(focused)]}
                >
                  <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 8 }}>
                    <View style={[styles.accordionIcon, { backgroundColor: "rgba(167,139,250,0.16)" }]}>
                      <Ionicons name="book-outline" size={16} color="#A78BFA" />
                    </View>
                    <Text style={styles.cardTitle}>أعمال المانجا</Text>
                    <View style={styles.countChip}>
                      <Text style={styles.countChipText}>{detail.mangaWorks.length}</Text>
                    </View>
                  </View>
                  <Ionicons
                    name={mangaExpanded ? "chevron-up" : "chevron-down"}
                    size={18}
                    color={colors.textMuted}
                  />
                </Pressable>

                {mangaExpanded ? (
                  <View style={styles.accordionList}>
                    {detail.mangaWorks.map((m) => (
                      <Pressable
                        key={m.id}
                        onPress={() => {
                          router.push({
                            pathname: "/manga" as any,
                            params: { q: m.english || m.romaji || m.title },
                          });
                        }}
                        focusable={tvMode}
                        style={({ focused, pressed }) => [
                          styles.mangaRow,
                          pressed && { opacity: 0.8 },
                          tvMode && tvFocusStyle(focused),
                        ]}
                      >
                        {m.cover ? (
                          <Image source={{ uri: m.cover }} style={styles.mangaThumb} resizeMode="cover" />
                        ) : (
                          <View style={[styles.mangaThumb, { alignItems: "center", justifyContent: "center", backgroundColor: colors.surface }]}>
                            <Ionicons name="book" size={18} color={colors.textMuted} />
                          </View>
                        )}
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <Text style={styles.mangaTitle} numberOfLines={1}>{m.title}</Text>
                          <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            {m.year ? <Text style={styles.mangaMeta}>{m.year}</Text> : null}
                            {m.chapters ? <Text style={styles.mangaMeta}>{m.chapters} فصل</Text> : null}
                            {formatStatusAr(m.status) ? (
                              <Text style={styles.mangaMeta}>{formatStatusAr(m.status)}</Text>
                            ) : null}
                          </View>
                        </View>
                        <View style={[styles.roleBadgeSmall, m.role === "MAIN" && { backgroundColor: `${colors.accent}26`, borderColor: `${colors.accent}66` }]}>
                          <Text style={[styles.roleBadgeSmallText, m.role === "MAIN" && { color: colors.accent }]}>
                            {formatRoleAr(m.role)}
                          </Text>
                        </View>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}

            {/* ── Anime Works Grid ── */}
            {detail?.animeWorks?.length ? (
              <View style={{ marginTop: 4 }}>
                <View style={styles.worksHeader}>
                  <View style={[styles.sectionAccentBar, { backgroundColor: colors.accent }]} />
                  <Text style={styles.worksTitle}>أعمال الشخصية</Text>
                  <View style={styles.countChip}>
                    <Text style={styles.countChipText}>{detail.animeWorks.length}</Text>
                  </View>
                </View>

                <View style={[styles.animeGrid, { gap: animeGap }]}>
                  {detail.animeWorks.map((work) => {
                    const isMain = work.role === "MAIN";
                    const fmt = formatFormatAr(work.format);
                    const statusAr = formatStatusAr(work.status);
                    const titlePrimary = work.titleAr || work.title;
                    return (
                      <Pressable
                        key={work.id}
                        onPress={() => router.push(`/anime/${work.id}` as any)}
                        focusable={tvMode}
                        style={({ focused, pressed }) => [
                          styles.animeCard,
                          { width: animeCardWidth },
                          pressed && { opacity: 0.86 },
                          tvMode && tvFocusStyle(focused),
                        ]}
                      >
                        <View style={[styles.animePosterWrap, { width: animeCardWidth, height: animeCardHeight }]}>
                          {work.cover ? (
                            <Image
                              source={{ uri: upgradePosterUrl(work.cover, { tvMode }) }}
                              style={StyleSheet.absoluteFill}
                              resizeMode="cover"
                            />
                          ) : null}
                          <LinearGradient
                            colors={["rgba(0,0,0,0.45)", "transparent", "rgba(0,0,0,0.88)"]}
                            locations={[0, 0.35, 1]}
                            style={StyleSheet.absoluteFill}
                          />

                          {/* Score pill */}
                          {work.score ? (
                            <View style={styles.workScorePill}>
                              <Ionicons name="star" size={10} color="#FBBF24" />
                              <Text style={styles.workScoreText}>{(work.score / 10).toFixed(1)}</Text>
                            </View>
                          ) : null}

                          {/* Role badge */}
                          <View
                            style={[
                              styles.workRolePill,
                              isMain
                                ? { backgroundColor: colors.accent }
                                : { backgroundColor: "rgba(15,17,26,0.78)", borderWidth: 1, borderColor: "rgba(255,255,255,0.2)" },
                            ]}
                          >
                            <Text style={styles.workRoleText}>{formatRoleAr(work.role)}</Text>
                          </View>

                          {/* Bottom metadata inside poster */}
                          <View style={styles.workPosterBottom}>
                            <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                              {work.year ? (
                                <View style={styles.workTinyTag}>
                                  <Text style={styles.workTinyTagText}>{work.year}</Text>
                                </View>
                              ) : null}
                              {fmt ? (
                                <View style={styles.workTinyTag}>
                                  <Text style={styles.workTinyTagText}>{fmt}</Text>
                                </View>
                              ) : null}
                              {statusAr ? (
                                <View style={styles.workTinyTag}>
                                  <Text style={styles.workTinyTagText}>{statusAr}</Text>
                                </View>
                              ) : null}
                            </View>
                          </View>
                        </View>

                        <View style={styles.animeCardMeta}>
                          <Text style={styles.animeCardTitle} numberOfLines={2}>
                            {titlePrimary}
                          </Text>
                          {work.titleAr && work.title && work.titleAr !== work.title ? (
                            <Text style={styles.animeCardSub} numberOfLines={1}>
                              {work.title}
                            </Text>
                          ) : null}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}
          </View>
        )}
      </ScrollView>

      {/* ── Full-screen Image Zoom Modal ── */}
      <Modal
        visible={imageZoomOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setImageZoomOpen(false)}
      >
        <View style={styles.zoomOverlay}>
          <Pressable
            onPress={() => setImageZoomOpen(false)}
            style={StyleSheet.absoluteFill}
          />
          <View style={[styles.zoomTopBar, { top: topPad + 12 }]}>
            <Pressable
              onPress={() => setImageZoomOpen(false)}
              style={styles.zoomCloseBtn}
            >
              <Ionicons name="close" size={22} color="#FFFFFF" />
            </Pressable>
          </View>
          {displayImage ? (
            <Image
              source={{ uri: displayImage }}
              style={styles.zoomFullImage}
              resizeMode="contain"
            />
          ) : null}
          <Text style={styles.zoomCaption} numberOfLines={1}>{displayName}</Text>
        </View>
      </Modal>
    </View>
  );
}

function createStyles(colors: ReturnType<typeof useColors>, tvMode: boolean) {
  return StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: colors.background,
    },
    heroWrap: {
      paddingHorizontal: 16,
      paddingBottom: 18,
      alignItems: "center",
      overflow: "hidden",
    },
    topBar: {
      width: "100%",
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: 14,
    },
    circleBtn: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: "rgba(10,12,20,0.62)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.18)",
      alignItems: "center",
      justifyContent: "center",
    },
    heroBody: {
      alignItems: "center",
      width: "100%",
    },
    portraitFrame: {
      width: tvMode ? 170 : 148,
      height: tvMode ? 236 : 206,
      borderRadius: 20,
      overflow: "hidden",
      borderWidth: 2,
      borderColor: `${colors.accent}88`,
      backgroundColor: colors.surface,
      elevation: 10,
      shadowColor: colors.accent,
      shadowOpacity: 0.35,
      shadowRadius: 16,
      shadowOffset: { width: 0, height: 8 },
    },
    portraitImg: {
      width: "100%",
      height: "100%",
    },
    zoomHint: {
      position: "absolute",
      bottom: 8,
      left: 8,
      width: 26,
      height: 26,
      borderRadius: 13,
      backgroundColor: "rgba(0,0,0,0.62)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.22)",
      alignItems: "center",
      justifyContent: "center",
    },
    charName: {
      marginTop: 14,
      fontSize: tvMode ? 28 : 22,
      fontFamily: "Cairo_700Bold",
      color: "#FFFFFF",
      textAlign: "center",
      writingDirection: "ltr",
    },
    nativeName: {
      marginTop: 2,
      fontSize: tvMode ? 16 : 13,
      color: "rgba(255,255,255,0.74)",
      fontFamily: "Cairo_600SemiBold",
      textAlign: "center",
    },
    statsBadgeRow: {
      marginTop: 12,
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "center",
      flexWrap: "wrap",
      gap: 8,
    },
    favCountPill: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: "rgba(244,63,94,0.18)",
      borderWidth: 1,
      borderColor: "rgba(251,113,133,0.45)",
    },
    favCountText: {
      color: "#FFFFFF",
      fontSize: 13,
      fontWeight: "800",
    },
    favCountLabel: {
      color: "rgba(255,255,255,0.82)",
      fontSize: 11,
      fontFamily: "Cairo_600SemiBold",
    },
    metaPill: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: "rgba(15,17,26,0.72)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.16)",
    },
    metaPillText: {
      color: "rgba(255,255,255,0.92)",
      fontSize: 11,
      fontFamily: "Cairo_600SemiBold",
    },
    actionStrip: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 14,
      marginTop: 4,
      marginBottom: 12,
    },
    actionBtn: {
      flex: 1,
      height: 44,
      borderRadius: 13,
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "center",
      gap: 7,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    actionBtnAccent: {
      backgroundColor: `${colors.accent}18`,
      borderColor: `${colors.accent}55`,
    },
    actionBtnText: {
      fontSize: 13,
      fontFamily: "Cairo_700Bold",
      color: colors.textPrimary,
    },
    actionIconBtn: {
      width: 44,
      height: 44,
      borderRadius: 13,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    chipsWrap: {
      flexDirection: ROW_RTL,
      flexWrap: "wrap",
      gap: 8,
      paddingHorizontal: 14,
      marginBottom: 14,
    },
    infoChip: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 10,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    infoChipLabel: {
      fontSize: 11,
      fontFamily: "Cairo_600SemiBold",
      color: colors.textMuted,
    },
    infoChipValue: {
      fontSize: 12,
      fontFamily: "Cairo_700Bold",
      color: colors.textPrimary,
    },
    loadingWrap: {
      paddingVertical: 48,
      alignItems: "center",
      gap: 10,
    },
    loadingText: {
      fontSize: 13,
      fontFamily: "Cairo_600SemiBold",
      color: colors.textMuted,
    },
    errorCard: {
      marginHorizontal: 14,
      padding: 24,
      borderRadius: 16,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: "rgba(251,113,133,0.35)",
      alignItems: "center",
      gap: 8,
    },
    errorText: {
      fontSize: 14,
      fontFamily: "Cairo_600SemiBold",
      color: colors.textPrimary,
      textAlign: "center",
    },
    card: {
      backgroundColor: colors.card,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 14,
    },
    cardHeaderRow: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: 10,
      gap: 8,
    },
    sectionAccentBar: {
      width: 4,
      height: 18,
      borderRadius: 2,
    },
    cardTitle: {
      fontSize: 15,
      fontFamily: "Cairo_700Bold",
      color: colors.textPrimary,
    },
    langToggle: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 999,
      backgroundColor: `${colors.accent}1A`,
      borderWidth: 1,
      borderColor: `${colors.accent}44`,
    },
    langToggleText: {
      fontSize: 11,
      fontFamily: "Cairo_700Bold",
      color: colors.accent,
    },
    bioTextAr: {
      fontSize: 14,
      lineHeight: 24,
      fontFamily: "Cairo_400Regular",
      color: colors.textPrimary,
      textAlign: "right",
      writingDirection: "rtl",
    },
    bioTextEn: {
      fontSize: 13.5,
      lineHeight: 21,
      color: colors.textSecondary,
      textAlign: "left",
      writingDirection: "ltr",
    },
    spoilerHiddenBox: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingVertical: 10,
      paddingHorizontal: 12,
      borderRadius: 10,
      backgroundColor: "rgba(251,191,36,0.1)",
      borderWidth: 1,
      borderColor: "rgba(251,191,36,0.35)",
      borderStyle: "dashed",
    },
    spoilerHiddenText: {
      fontSize: 12,
      fontFamily: "Cairo_700Bold",
      color: "#FBBF24",
    },
    spoilerRevealedBox: {
      padding: 10,
      borderRadius: 10,
      backgroundColor: "rgba(251,191,36,0.06)",
      borderWidth: 1,
      borderColor: "rgba(251,191,36,0.28)",
      gap: 4,
    },
    spoilerTag: {
      fontSize: 10,
      fontFamily: "Cairo_700Bold",
      color: "#FBBF24",
      textAlign: "right",
    },
    accordionHeader: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      paddingVertical: 2,
    },
    accordionIcon: {
      width: 30,
      height: 30,
      borderRadius: 9,
      alignItems: "center",
      justifyContent: "center",
    },
    countChip: {
      paddingHorizontal: 7,
      paddingVertical: 1,
      borderRadius: 999,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    countChipText: {
      fontSize: 11,
      fontWeight: "700",
      color: colors.textMuted,
    },
    accordionList: {
      marginTop: 12,
      gap: 8,
    },
    vaRow: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 10,
      padding: 8,
      borderRadius: 12,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    vaAvatar: {
      width: 44,
      height: 44,
      borderRadius: 22,
    },
    vaName: {
      fontSize: 13,
      fontFamily: "Cairo_700Bold",
      color: colors.textPrimary,
      textAlign: "left",
      writingDirection: "ltr",
    },
    vaNative: {
      fontSize: 11,
      color: colors.textMuted,
      textAlign: "left",
      writingDirection: "ltr",
    },
    vaLangBadge: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 8,
      backgroundColor: "rgba(56,189,248,0.14)",
      borderWidth: 1,
      borderColor: "rgba(56,189,248,0.35)",
    },
    vaLangText: {
      fontSize: 11,
      fontFamily: "Cairo_700Bold",
      color: "#38BDF8",
    },
    mangaRow: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 10,
      padding: 8,
      borderRadius: 12,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    mangaThumb: {
      width: 42,
      height: 58,
      borderRadius: 8,
    },
    mangaTitle: {
      fontSize: 13,
      fontFamily: "Cairo_700Bold",
      color: colors.textPrimary,
      textAlign: "left",
      writingDirection: "ltr",
    },
    mangaMeta: {
      fontSize: 11,
      fontFamily: "Cairo_600SemiBold",
      color: colors.textMuted,
    },
    roleBadgeSmall: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 8,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    roleBadgeSmallText: {
      fontSize: 10,
      fontFamily: "Cairo_700Bold",
      color: colors.textMuted,
    },
    worksHeader: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 8,
      marginBottom: 12,
    },
    worksTitle: {
      fontSize: 17,
      fontFamily: "Cairo_700Bold",
      color: colors.textPrimary,
    },
    animeGrid: {
      flexDirection: ROW_RTL,
      flexWrap: "wrap",
    },
    animeCard: {
      borderRadius: 14,
      overflow: "hidden",
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    animePosterWrap: {
      position: "relative",
      overflow: "hidden",
      backgroundColor: colors.surface,
    },
    workScorePill: {
      position: "absolute",
      top: 7,
      left: 7,
      flexDirection: "row",
      alignItems: "center",
      gap: 3,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 7,
      backgroundColor: "rgba(10,12,20,0.78)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.14)",
    },
    workScoreText: {
      fontSize: 10,
      fontWeight: "800",
      color: "#FFFFFF",
    },
    workRolePill: {
      position: "absolute",
      top: 7,
      right: 7,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 7,
    },
    workRoleText: {
      fontSize: 10,
      fontFamily: "Cairo_700Bold",
      color: "#FFFFFF",
    },
    workPosterBottom: {
      position: "absolute",
      bottom: 6,
      right: 6,
      left: 6,
    },
    workTinyTag: {
      paddingHorizontal: 5,
      paddingVertical: 1,
      borderRadius: 5,
      backgroundColor: "rgba(10,12,20,0.75)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.16)",
    },
    workTinyTagText: {
      fontSize: 9.5,
      fontFamily: "Cairo_600SemiBold",
      color: "rgba(255,255,255,0.92)",
    },
    animeCardMeta: {
      padding: 8,
      gap: 2,
    },
    animeCardTitle: {
      fontSize: 12.5,
      lineHeight: 17,
      fontFamily: "Cairo_700Bold",
      color: colors.textPrimary,
      textAlign: "right",
    },
    animeCardSub: {
      fontSize: 10.5,
      color: colors.textMuted,
      textAlign: "left",
      writingDirection: "ltr",
    },
    zoomOverlay: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.94)",
      alignItems: "center",
      justifyContent: "center",
      padding: 16,
    },
    zoomTopBar: {
      position: "absolute",
      right: 16,
      zIndex: 10,
    },
    zoomCloseBtn: {
      width: 42,
      height: 42,
      borderRadius: 21,
      backgroundColor: "rgba(255,255,255,0.16)",
      alignItems: "center",
      justifyContent: "center",
    },
    zoomFullImage: {
      width: "96%",
      height: "78%",
    },
    zoomCaption: {
      marginTop: 12,
      fontSize: 16,
      fontFamily: "Cairo_700Bold",
      color: "#FFFFFF",
      textAlign: "center",
    },
  });
}
