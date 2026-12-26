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
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";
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

  // Local candidate works from favorites + watch history
  const localCandidates = useMemo<Top5WorkItem[]>(() => {
    const map = new Map<string, Top5WorkItem>();
    for (const f of favorites || []) {
      const isManga = f.contentKind === "manga" || Boolean(f.mangaId);
      const id = String(isManga ? f.mangaId || f.id : f.id);
      const mediaType: Top5WorkItem["mediaType"] = isManga
        ? "manga"
        : f.contentKind && f.contentKind !== "anime"
          ? "dubbed"
          : "anime";
      const key = `${mediaType}:${id}`;
      if (!map.has(key)) {
        map.set(key, {
          id,
          mediaType,
          title: f.english || f.title || "عمل مفضل",
          titleAr: f.titleAr || undefined,
          cover: f.thumbnail || "",
          score: f.score ?? null,
        });
      }
    }
    for (const h of watchHistory || []) {
      const id = String(h.animeId || "");
      if (!id || id === "0") continue;
      const mediaType: Top5WorkItem["mediaType"] =
        h.contentKind && h.contentKind !== "anime" ? "dubbed" : "anime";
      const key = `${mediaType}:${id}`;
      if (!map.has(key)) {
        map.set(key, {
          id,
          mediaType,
          title: h.english || h.title || "عمل أنمي",
          titleAr: h.titleAr || undefined,
          cover: h.thumbnail || "",
          score: null,
        });
      }
    }
    return Array.from(map.values());
  }, [favorites, watchHistory]);

  const filteredLocalWorks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return localCandidates.slice(0, 24);
    return localCandidates.filter(
      (w) =>
        w.title.toLowerCase().includes(q) ||
        (w.titleAr || "").toLowerCase().includes(q)
    );
  }, [localCandidates, searchQuery]);

  // Remote search (AniList anime or characters)
  useEffect(() => {
    if (!pickerMode) return;
    const q = searchQuery.trim();
    if (q.length < 2) {
      setRemoteWorks([]);
      setRemoteChars([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        if (pickerMode === "character") {
          const r = await secureFetch(
            `${getBaseUrl()}/api/discover/characters?q=${encodeURIComponent(q)}`
          );
          if (r.ok) {
            const d: any = await r.json();
            setRemoteChars(Array.isArray(d?.characters) ? d.characters : []);
          }
        } else {
          const r = await secureFetch(`${getBaseUrl()}/api/anilist`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              query: `query ($search: String) { Page(page: 1, perPage: 12) { media(search: $search, type: ANIME, sort: POPULARITY_DESC) { id title { english romaji } coverImage { extraLarge large medium } averageScore } } }`,
              variables: { search: q },
            }),
          });
          if (r.ok) {
            const d: any = await r.json();
            const list = d?.data?.Page?.media || [];
            setRemoteWorks(
              list.map((m: any) => ({
                id: String(m.id),
                mediaType: "anime" as const,
                title: m.title?.english || m.title?.romaji || "",
                cover: m.coverImage?.extraLarge || m.coverImage?.large || m.coverImage?.medium || "",
                score: m.averageScore ?? null,
              }))
            );
          }
        }
      } catch {
        /* ignore */
      } finally {
        setSearching(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [pickerMode, searchQuery]);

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
          <Ionicons name="star" size={18} color="#D4AF37" />
          <Text style={[st.infoTitle, { color: colors.textPrimary }]}>
            رف المفضلات الخمس (Top 5)
          </Text>
          {saving ? <ActivityIndicator size="small" color={colors.accent} /> : null}
        </View>
        <Text style={[st.infoSub, { color: colors.textSecondary }]}>
          ثبّت أفضل 5 أعمال وأفضل 5 شخصيات تعبّر عن ذوقك — وتظهر أيضاً في ملفك العام للآخرين.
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
                  if (w.mediaType === "manga" || w.mediaType === "manhwa") {
                    router.push(`/manga/${encodeURIComponent(w.id)}` as any);
                  } else {
                    router.push(`/anime/${w.id}` as any);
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
            أفضل 5 شخصيات ({prefs.top5Characters.length}/{MAX_TOP5})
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
              <Text style={[st.addPillText, { color: colors.accent }]}>إضافة شخصية</Text>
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
                شخصية #{prefs.top5Characters.length + 1}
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
                {pickerMode === "character" ? "ابحث عن شخصية لإضافتها" : "اختر عملاً لرفك المفضل"}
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
                    ? "اكتب اسم الشخصية (مثل: Luffy أو Levi أو Gojo)..."
                    : "ابحث في مكتبتك أو أي أنمي بالإنجليزية..."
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
                      اكتب اسم الشخصية بالإنجليزية مثل: Eren, Naruto, Killua, Gojo, Luffy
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
    borderColor: "rgba(255,255,255,0.4)",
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
    color: "#D4AF37",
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
