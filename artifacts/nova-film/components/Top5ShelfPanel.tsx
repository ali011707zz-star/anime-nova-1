import React, { useEffect, useMemo, useState } from "react";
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
import { useRouter } from "expo-router";
import { useApp } from "@/context/AppContext";
import { useColors } from "@/hooks/useColors";
import { fetchFilmBrowse } from "@/utils/filmApi";
import { loadFavoriteFilms, loadSavedCast } from "@/utils/filmCatalog";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import {
  DEFAULT_PUBLIC_PROFILE_PREFS,
  fetchAndSyncPublicPrefs,
  MAX_TOP5,
  PublicProfilePrefs,
  savePublicPrefs,
  Top5CharacterItem,
  Top5WorkItem,
} from "@/utils/top5Store";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

export function Top5ShelfPanel() {
  const router = useRouter();
  const colors = useColors();
  const { tv: tvMode } = useTvMetrics();
  const { favorites, watchHistory } = useApp();
  const [prefs, setPrefs] = useState<PublicProfilePrefs>(() => ({
    ...DEFAULT_PUBLIC_PROFILE_PREFS,
  }));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Picker modal state
  const [pickerMode, setPickerMode] = useState<"work" | "character" | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [remoteWorks, setRemoteWorks] = useState<Top5WorkItem[]>([]);
  const [remoteChars, setRemoteChars] = useState<Top5CharacterItem[]>([]);
  const [filmFavorites, setFilmFavorites] = useState<Awaited<ReturnType<typeof loadFavoriteFilms>>>([]);
  const [savedCast, setSavedCast] = useState<Awaited<ReturnType<typeof loadSavedCast>>>([]);

  useEffect(() => {
    let mounted = true;
    Promise.all([loadFavoriteFilms().catch(() => []), loadSavedCast().catch(() => [])]).then(
      ([favs, cast]) => {
        if (!mounted) return;
        setFilmFavorites(favs);
        setSavedCast(cast);
      },
    );
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    fetchAndSyncPublicPrefs()
      .then((res) => {
        if (mounted) setPrefs(res);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const persist = async (next: PublicProfilePrefs) => {
    setPrefs(next);
    setSaving(true);
    try {
      await savePublicPrefs(next);
    } finally {
      setSaving(false);
    }
  };

  // Local candidate works: film favorites + film/drama/animation history.
  const localCandidates = useMemo<Top5WorkItem[]>(() => {
    const map = new Map<string, Top5WorkItem>();
    for (const f of filmFavorites || []) {
      const mediaType: Top5WorkItem["mediaType"] =
        f.mediaType === "animation" ? "animation" : f.tmdbType === "movie" ? "movie" : "series";
      const id = `${f.tmdbType}:${f.id}`;
      const key = `${mediaType}:${id}`;
      if (!map.has(key)) {
        map.set(key, {
          id,
          mediaType,
          title: f.titleEn || f.titleAr || "عمل مفضل",
          titleAr: f.titleAr || undefined,
          cover: f.posterUrl || f.backdropUrl || "",
          score: f.imdbRating ? Math.round(f.imdbRating * 10) : null,
          route: `/film/${f.id}?type=${f.tmdbType}&title=${encodeURIComponent(f.titleAr || f.titleEn || "")}`,
        });
      }
    }
    for (const f of favorites || []) {
      const id = String(f.id);
      const key = `film:${id}`;
      if (!map.has(key)) {
        map.set(key, {
          id,
          mediaType: "film",
          title: f.english || f.title || "عمل مفضل",
          titleAr: f.titleAr || undefined,
          cover: f.thumbnail || "",
          score: f.score ?? null,
        });
      }
    }
    for (const h of watchHistory || []) {
      const kind = h.contentKind || "film";
      if (kind === "anime" || kind === "dubbed" || kind === "aw-dubbed") continue;
      const mediaType: Top5WorkItem["mediaType"] =
        kind === "animation" ? "animation" : kind === "stardima" ? "drama" : "film";
      const id = String(h.contentKey || h.animeId || "");
      if (!id || id === "0") continue;
      const key = `${mediaType}:${id}`;
      if (!map.has(key)) {
        map.set(key, {
          id,
          mediaType,
          title: h.english || h.title || "عمل سينمائي",
          titleAr: h.titleAr || undefined,
          cover: h.thumbnail || "",
          score: null,
          route:
            mediaType === "drama"
              ? `/stardima-title?providerTitleId=${encodeURIComponent(id)}`
              : mediaType === "animation"
                ? `/animation/${id.split(":")[0] === "movie" ? "movie" : "tv"}/${id.split(":")[1] || id}`
                : `/film/${id.split(":")[1] || id}?type=${id.split(":")[0] === "movie" ? "movie" : "tv"}`,
        });
      }
    }
    return Array.from(map.values());
  }, [filmFavorites, favorites, watchHistory]);

  const filteredLocalWorks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return localCandidates.slice(0, 24);
    return localCandidates.filter(
      (w) =>
        w.title.toLowerCase().includes(q) ||
        (w.titleAr || "").toLowerCase().includes(q)
    );
  }, [localCandidates, searchQuery]);

  // Remote search: film catalog for works; saved cast for people.
  useEffect(() => {
    if (!pickerMode) return;
    const q = searchQuery.trim();
    if (pickerMode === "character") {
      const lower = q.toLowerCase();
      setRemoteChars(
        savedCast
          .filter(
            (c) =>
              !lower ||
              c.name.toLowerCase().includes(lower) ||
              (c.filmTitle || "").toLowerCase().includes(lower),
          )
          .slice(0, 24)
          .map((c) => ({
            id: String(c.id),
            name: c.name,
            image: c.image || c.avatar || "",
            mediaTitle: c.filmTitle || c.character || undefined,
          })),
      );
      return;
    }
    if (q.length < 2) {
      setRemoteWorks([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const data = await fetchFilmBrowse({ q, page: 1 });
        setRemoteWorks(
          (data.results || []).slice(0, 12).map((m) => ({
            id: `${m.tmdbType}:${m.id}`,
            mediaType: (m.mediaType === "animation"
              ? "animation"
              : m.tmdbType === "movie"
                ? "movie"
                : "series") as Top5WorkItem["mediaType"],
            title: m.titleEn || m.titleAr || "",
            titleAr: m.titleAr || undefined,
            cover: m.posterUrl || m.backdropUrl || "",
            score: m.imdbRating ? Math.round(m.imdbRating * 10) : null,
            route: `/film/${m.id}?type=${m.tmdbType}&title=${encodeURIComponent(m.titleAr || m.titleEn || "")}`,
          })),
        );
      } catch {
        /* ignore */
      } finally {
        setSearching(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [pickerMode, searchQuery, savedCast]);

  const addWork = (item: Top5WorkItem) => {
    if (prefs.top5Works.length >= MAX_TOP5) return;
    const exists = prefs.top5Works.some(
      (w) => w.id === item.id && w.mediaType === item.mediaType
    );
    if (exists) return;
    persist({ ...prefs, top5Works: [...prefs.top5Works, item] });
    if (prefs.top5Works.length + 1 >= MAX_TOP5) {
      setPickerMode(null);
      setSearchQuery("");
    }
  };

  const removeWork = (idx: number) => {
    persist({
      ...prefs,
      top5Works: prefs.top5Works.filter((_, i) => i !== idx),
    });
  };

  const addCharacter = (item: Top5CharacterItem) => {
    if (prefs.top5Characters.length >= MAX_TOP5) return;
    if (prefs.top5Characters.some((c) => c.id === item.id)) return;
    persist({ ...prefs, top5Characters: [...prefs.top5Characters, item] });
    if (prefs.top5Characters.length + 1 >= MAX_TOP5) {
      setPickerMode(null);
      setSearchQuery("");
    }
  };

  const removeCharacter = (idx: number) => {
    persist({
      ...prefs,
      top5Characters: prefs.top5Characters.filter((_, i) => i !== idx),
    });
  };

  if (loading) {
    return (
      <View style={{ paddingVertical: 32, alignItems: "center" }}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  return (
    <View style={{ gap: 16 }}>
      {/* Intro Banner */}
      <View
        style={[
          st.infoCard,
          { backgroundColor: colors.surface, borderColor: colors.border },
        ]}
      >
        <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 8 }}>
          <Ionicons name="star" size={18} color="#fbbf24" />
          <Text style={[st.infoTitle, { color: colors.textPrimary }]}>
            رف المفضلات الخمس (Top 5)
          </Text>
          {saving ? <ActivityIndicator size="small" color={colors.accent} /> : null}
        </View>
        <Text style={[st.infoSub, { color: colors.textSecondary }]}>
          ثبّت أفضل 5 أعمال وأفضل 5 من الطاقم تعبّر عن ذوقك — وتظهر أيضاً في ملفك العام للآخرين.
        </Text>
      </View>

      {/* Top 5 Works Shelf */}
      <View
        style={[
          st.shelfCard,
          { backgroundColor: colors.surface, borderColor: colors.border },
        ]}
      >
        <View style={st.shelfHeader}>
          <Text style={[st.shelfTitle, { color: colors.textPrimary }]}>
            أفضل 5 أعمال ({prefs.top5Works.length}/{MAX_TOP5})
          </Text>
          {prefs.top5Works.length < MAX_TOP5 ? (
            <Pressable
              onPress={() => {
                setSearchQuery("");
                setRemoteWorks([]);
                setPickerMode("work");
              }}
              focusable={tvMode} style={({ focused }) => [st.addPill, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }, tvMode && tvFocusStyle(focused)]}
            >
              <Ionicons name="add" size={14} color={colors.accent} />
              <Text style={[st.addPillText, { color: colors.accent }]}>إضافة عمل</Text>
            </Pressable>
          ) : null}
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.shelfScroll}>
          {prefs.top5Works.map((w, idx) => (
            <View key={`${w.mediaType}:${w.id}`} style={st.workCard}>
              <Pressable
                focusable={tvMode}
                style={({ focused }) => [tvMode && { borderRadius: 12 }, tvMode && tvFocusStyle(focused)]}
                onPress={() => {
                  if (w.route) {
                    router.push(w.route as any);
                  } else if (w.mediaType === "drama") {
                    router.push({ pathname: "/stardima-title" as any, params: { providerTitleId: w.id } });
                  } else if (w.mediaType === "animation") {
                    const [type, id] = String(w.id).split(":");
                    router.push(`/animation/${type === "movie" ? "movie" : "tv"}/${id || w.id}` as any);
                  } else {
                    const [type, id] = String(w.id).split(":");
                    router.push({
                      pathname: "/film/[id]" as any,
                      params: { id: id || w.id, type: type === "movie" ? "movie" : "tv", title: w.titleAr || w.title },
                    });
                  }
                }}
              >
                {w.cover ? (
                  <Image source={{ uri: w.cover }} style={st.workPoster} />
                ) : (
                  <View style={[st.workPoster, { backgroundColor: colors.surfaceElevated, alignItems: "center", justifyContent: "center" }]}>
                    <Ionicons name="film-outline" size={22} color={colors.textMuted} />
                  </View>
                )}
              </Pressable>
              <View style={st.rankBadge}>
                <Text style={st.rankText}>#{idx + 1}</Text>
              </View>
              <Pressable onPress={() => removeWork(idx)} focusable={tvMode} style={({ focused }) => [st.removeBtn, tvMode && tvFocusStyle(focused)]}>
                <Ionicons name="close" size={12} color="#ffffff" />
              </Pressable>
              <Text style={[st.itemName, { color: colors.textPrimary }]} numberOfLines={2}>
                {w.titleAr || w.title}
              </Text>
            </View>
          ))}
          {prefs.top5Works.length < MAX_TOP5 ? (
            <Pressable
              focusable={tvMode}
              onPress={() => {
                setSearchQuery("");
                setRemoteWorks([]);
                setPickerMode("work");
              }}
              style={({ focused }) => [st.emptySlot, { borderColor: colors.border, backgroundColor: colors.surfaceElevated }, tvMode && tvFocusStyle(focused)]}
            >
              <Ionicons name="add-circle-outline" size={26} color={colors.accent} />
              <Text style={[st.emptySlotText, { color: colors.textSecondary }]}>
                اختر #{prefs.top5Works.length + 1}
              </Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </View>

      {/* Top 5 Characters Shelf */}
      <View
        style={[
          st.shelfCard,
          { backgroundColor: colors.surface, borderColor: colors.border },
        ]}
      >
        <View style={st.shelfHeader}>
          <Text style={[st.shelfTitle, { color: colors.textPrimary }]}>
            أفضل 5 من الطاقم ({prefs.top5Characters.length}/{MAX_TOP5})
          </Text>
          {prefs.top5Characters.length < MAX_TOP5 ? (
            <Pressable
              focusable={tvMode}
              onPress={() => {
                setSearchQuery("");
                setRemoteChars([]);
                setPickerMode("character");
              }}
              style={({ focused }) => [st.addPill, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }, tvMode && tvFocusStyle(focused)]}
            >
              <Ionicons name="add" size={14} color={colors.accent} />
              <Text style={[st.addPillText, { color: colors.accent }]}>إضافة من الطاقم</Text>
            </Pressable>
          ) : null}
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.shelfScroll}>
          {prefs.top5Characters.map((c, idx) => (
            <View key={c.id} style={st.charCard}>
              {c.image ? (
                <Image source={{ uri: c.image }} style={st.charAvatar} />
              ) : (
                <View style={[st.charAvatar, { backgroundColor: colors.surfaceElevated, alignItems: "center", justifyContent: "center" }]}>
                  <Ionicons name="person" size={24} color={colors.textMuted} />
                </View>
              )}
              <View style={st.rankBadge}>
                <Text style={st.rankText}>#{idx + 1}</Text>
              </View>
              <Pressable onPress={() => removeCharacter(idx)} focusable={tvMode} style={({ focused }) => [st.removeBtn, tvMode && tvFocusStyle(focused)]}>
                <Ionicons name="close" size={12} color="#ffffff" />
              </Pressable>
              <Text style={[st.itemName, { color: colors.textPrimary }]} numberOfLines={2}>
                {c.name}
              </Text>
              {c.mediaTitle ? (
                <Text style={[st.charSub, { color: colors.textMuted }]} numberOfLines={1}>
                  {c.mediaTitle}
                </Text>
              ) : null}
            </View>
          ))}
          {prefs.top5Characters.length < MAX_TOP5 ? (
            <Pressable
              focusable={tvMode}
              onPress={() => {
                setSearchQuery("");
                setRemoteChars([]);
                setPickerMode("character");
              }}
              style={({ focused }) => [st.emptySlot, { height: 118, borderColor: colors.border, backgroundColor: colors.surfaceElevated }, tvMode && tvFocusStyle(focused)]}
            >
              <Ionicons name="person-add-outline" size={24} color={colors.accent} />
              <Text style={[st.emptySlotText, { color: colors.textSecondary }]}>
                طاقم #{prefs.top5Characters.length + 1}
              </Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </View>

      {/* Picker Modal */}
      <Modal
        visible={pickerMode !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setPickerMode(null)}
      >
        <View testID="nova-tv-modal-root" nativeID="nova-tv-modal-root" style={st.modalOverlay}>
          <View style={[st.modalSheet, { backgroundColor: colors.background, borderColor: colors.border }]}>
            <View style={st.modalHeader}>
              <Text style={[st.modalTitle, { color: colors.textPrimary }]}>
                {pickerMode === "character" ? "اختر من طاقمك المحفوظ" : "اختر عملاً لرفك المفضل"}
              </Text>
              <Pressable focusable={tvMode} hasTVPreferredFocus={tvMode} onPress={() => setPickerMode(null)} style={({ focused }) => [st.closeBtn, tvMode && tvFocusStyle(focused)]}>
                <Ionicons name="close" size={20} color={colors.textPrimary} />
              </Pressable>
            </View>

            <View style={[st.searchBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <Ionicons name="search" size={16} color={colors.textMuted} />
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder={
                  pickerMode === "character"
                    ? "ابحث في طاقمك المحفوظ بالاسم أو العمل..."
                    : "ابحث في مكتبتك أو كتالوج الأفلام والدراما..."
                }
                placeholderTextColor={colors.textMuted}
                style={[st.searchInput, { color: colors.textPrimary }]}
                autoFocus
              />
              {searching ? <ActivityIndicator size="small" color={colors.accent} /> : null}
            </View>

            <ScrollView contentContainerStyle={{ paddingBottom: 28, gap: 8 }}>
              {pickerMode === "work" ? (
                <>
                  {filteredLocalWorks.length > 0 ? (
                    <Text style={[st.groupLabel, { color: colors.textMuted }]}>من مفضلتك ومشاهداتك</Text>
                  ) : null}
                  {filteredLocalWorks.map((w) => {
                    const picked = prefs.top5Works.some((x) => x.id === w.id && x.mediaType === w.mediaType);
                    return (
                      <Pressable
                        key={`loc:${w.mediaType}:${w.id}`}
                        focusable={tvMode}
                        disabled={picked}
                        onPress={() => addWork(w)}
                        style={({ focused }) => [
                          st.pickRow,
                          { backgroundColor: colors.surface, borderColor: colors.border, opacity: picked ? 0.5 : 1 },
                          tvMode && tvFocusStyle(focused),
                        ]}
                      >
                        {w.cover ? <Image source={{ uri: w.cover }} style={st.pickThumb} /> : null}
                        <View style={{ flex: 1, alignItems: "flex-end" }}>
                          <Text style={[st.pickTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                            {w.titleAr || w.title}
                          </Text>
                          {w.titleAr && w.title !== w.titleAr ? (
                            <Text style={[st.pickSub, { color: colors.textMuted }]} numberOfLines={1}>
                              {w.title}
                            </Text>
                          ) : null}
                        </View>
                        <Ionicons
                          name={picked ? "checkmark-circle" : "add-circle"}
                          size={22}
                          color={picked ? "#22c55e" : colors.accent}
                        />
                      </Pressable>
                    );
                  })}

                  {remoteWorks.length > 0 ? (
                    <Text style={[st.groupLabel, { color: colors.textMuted, marginTop: 8 }]}>
                      نتائج البحث العام
                    </Text>
                  ) : null}
                  {remoteWorks.map((w) => {
                    const picked = prefs.top5Works.some((x) => x.id === w.id && x.mediaType === w.mediaType);
                    return (
                      <Pressable
                        key={`rem:${w.id}`}
                        focusable={tvMode}
                        disabled={picked}
                        onPress={() => addWork(w)}
                        style={({ focused }) => [
                          st.pickRow,
                          { backgroundColor: colors.surface, borderColor: colors.border, opacity: picked ? 0.5 : 1 },
                          tvMode && tvFocusStyle(focused),
                        ]}
                      >
                        {w.cover ? <Image source={{ uri: w.cover }} style={st.pickThumb} /> : null}
                        <View style={{ flex: 1, alignItems: "flex-end" }}>
                          <Text style={[st.pickTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                            {w.title}
                          </Text>
                        </View>
                        <Ionicons
                          name={picked ? "checkmark-circle" : "add-circle"}
                          size={22}
                          color={picked ? "#22c55e" : colors.accent}
                        />
                      </Pressable>
                    );
                  })}
                </>
              ) : (
                <>
                  {remoteChars.length === 0 && !searching ? (
                    <Text style={[st.hintText, { color: colors.textSecondary }]}>
                      لا يوجد طاقم محفوظ بعد — افتح أي عمل واحفظ ممثليه من قسم الطاقم ليظهروا هنا.
                    </Text>
                  ) : null}
                  {remoteChars.map((c) => {
                    const picked = prefs.top5Characters.some((x) => x.id === c.id);
                    return (
                      <Pressable
                        key={c.id}
                        focusable={tvMode}
                        disabled={picked}
                        onPress={() => addCharacter(c)}
                        style={({ focused }) => [
                          st.pickRow,
                          { backgroundColor: colors.surface, borderColor: colors.border, opacity: picked ? 0.5 : 1 },
                          tvMode && tvFocusStyle(focused),
                        ]}
                      >
                        {c.image ? <Image source={{ uri: c.image }} style={st.pickCharThumb} /> : null}
                        <View style={{ flex: 1, alignItems: "flex-end" }}>
                          <Text style={[st.pickTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                            {c.name}
                          </Text>
                          {c.mediaTitle ? (
                            <Text style={[st.pickSub, { color: colors.textMuted }]} numberOfLines={1}>
                              {c.mediaTitle}
                            </Text>
                          ) : null}
                        </View>
                        <Ionicons
                          name={picked ? "checkmark-circle" : "add-circle"}
                          size={22}
                          color={picked ? "#22c55e" : colors.accent}
                        />
                      </Pressable>
                    );
                  })}
                </>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const st = StyleSheet.create({
  infoCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 6,
  },
  infoTitle: {
    fontSize: 15,
    fontFamily: "Cairo_800ExtraBold",
  },
  infoSub: {
    fontSize: 12,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    lineHeight: 19,
  },
  shelfCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 12,
  },
  shelfHeader: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
  },
  shelfTitle: {
    fontSize: 14.5,
    fontFamily: "Cairo_800ExtraBold",
  },
  addPill: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  addPillText: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
  },
  shelfScroll: {
    gap: 10,
    paddingVertical: 2,
  },
  workCard: {
    width: 96,
    gap: 5,
  },
  workPoster: {
    width: 96,
    height: 136,
    borderRadius: 12,
    backgroundColor: "#1e293b",
  },
  charCard: {
    width: 92,
    alignItems: "center",
    gap: 4,
  },
  charAvatar: {
    width: 82,
    height: 82,
    borderRadius: 41,
    backgroundColor: "#1e293b",
    borderWidth: 2,
    borderColor: "rgba(56,189,248,0.4)",
  },
  rankBadge: {
    position: "absolute",
    top: 5,
    right: 5,
    backgroundColor: "rgba(2,6,23,0.86)",
    borderRadius: 7,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  rankText: {
    color: "#fbbf24",
    fontSize: 10,
    fontWeight: "900",
  },
  removeBtn: {
    position: "absolute",
    top: 5,
    left: 5,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: "rgba(239,68,68,0.9)",
    alignItems: "center",
    justifyContent: "center",
  },
  itemName: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "center",
  },
  charSub: {
    fontSize: 10,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "center",
  },
  emptySlot: {
    width: 92,
    height: 136,
    borderRadius: 12,
    borderWidth: 1.5,
    borderStyle: "dashed",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  emptySlotText: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.72)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    height: "82%",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    padding: 16,
    gap: 12,
  },
  modalHeader: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
  },
  modalTitle: {
    fontSize: 16,
    fontFamily: "Cairo_800ExtraBold",
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  searchBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    height: 44,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
  },
  groupLabel: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
    marginBottom: 2,
  },
  pickRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    padding: 9,
    borderRadius: 12,
    borderWidth: 1,
  },
  pickThumb: {
    width: 40,
    height: 56,
    borderRadius: 7,
    backgroundColor: "#1e293b",
  },
  pickCharThumb: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: "#1e293b",
  },
  pickTitle: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
  pickSub: {
    fontSize: 11,
    fontFamily: "Cairo_600SemiBold",
  },
  hintText: {
    textAlign: "center",
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
    marginTop: 24,
    lineHeight: 20,
  },
});
