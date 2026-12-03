import React, { useEffect, useMemo, useState } from "react";
import {
  I18nManager,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useColors } from "@/hooks/useColors";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { getBaseUrl } from "@/utils/baseUrl";
import { secureFetch } from "@/utils/secureApi";
import { getKnownArabicAnimeTitle } from "@/utils/arabicAnimeTitles";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

export type WatchOrderEntry = {
  order?: number;
  step?: number;
  id?: number;
  anilistId?: number;
  title: string;
  romaji?: string;
  format?: string;
  formatAr?: string;
  year?: number | null;
  episodes?: number | null;
  chapters?: number | null;
  volumes?: number | null;
  score?: number | null;
  cover?: string;
  note?: string;
  isCurrent?: boolean;
};

export type WatchOrderResponse = {
  curated: boolean;
  franchiseTitle?: string | null;
  steps: WatchOrderEntry[];
  extras: WatchOrderEntry[];
  readOrder: WatchOrderEntry[];
};

type RecapSeason = {
  order?: number;
  id: number;
  title: string;
  romaji?: string;
  year?: number | null;
  episodes?: number | null;
  cover?: string;
  synopsisAr: string;
};

type RecapCharacter = {
  id: number;
  name: string;
  image?: string;
};

type RecapResponse = {
  hasRecap: boolean;
  seasons: RecapSeason[];
  characters: RecapCharacter[];
};

type BridgeResponse = {
  found: boolean;
  mediaKind?: string;
  manga: { id: string; title: string; cover: string; type: string } | null;
  targetChapter: number | null;
  chapterNote?: string;
};

/**
 * Fetches Watch & Read Order data once for an anime page.
 * Matches server schema: { curated, franchiseTitle, steps, extras, readOrder }.
 * Returns null if standalone with no multi-part watch order, extras, or manga adaptation.
 */
export function useAnimeWatchOrder(animeId?: number | null, enabled = true) {
  const [data, setData] = useState<WatchOrderResponse | null>(null);

  useEffect(() => {
    if (!enabled || !animeId || !Number.isFinite(animeId)) {
      setData(null);
      return;
    }
    let cancelled = false;
    secureFetch(`${getBaseUrl()}/api/anime/${animeId}/watch-order`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d || typeof d !== "object") return;
        const steps: WatchOrderEntry[] = Array.isArray(d.steps)
          ? d.steps
          : Array.isArray(d.watchOrder)
            ? d.watchOrder
            : [];
        const extras: WatchOrderEntry[] = Array.isArray(d.extras)
          ? d.extras
          : Array.isArray(d.sideEntries)
            ? d.sideEntries
            : [];
        const readOrder: WatchOrderEntry[] = Array.isArray(d.readOrder) ? d.readOrder : [];

        if (steps.length >= 2 || extras.length >= 1 || readOrder.length >= 1) {
          setData({
            curated: Boolean(d.curated),
            franchiseTitle: d.franchiseTitle || null,
            steps,
            extras,
            readOrder,
          });
        } else {
          setData(null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [animeId, enabled]);

  return data;
}

/**
 * Compact 1-line smart bars rendered below Stats (only when applicable):
 *  - "لخّص لي ما سبق" (Season 2+ sequels only) -> opens a clean spoiler-free Bottom Sheet
 *  - "أكمل القصة في المانجا/المانهوا" (when matched in live catalog) -> jumps straight to reader
 */
export function AnimeQuickSmartBars({ animeId }: { animeId: number }) {
  const colors = useColors();
  const router = useRouter();
  const { tv: tvMode } = useTvMetrics();

  const [recap, setRecap] = useState<RecapResponse | null>(null);
  const [recapSheetOpen, setRecapSheetOpen] = useState(false);
  const [bridge, setBridge] = useState<BridgeResponse | null>(null);

  useEffect(() => {
    if (!animeId || !Number.isFinite(animeId)) return;
    let cancelled = false;

    secureFetch(`${getBaseUrl()}/api/anime/${animeId}/recap`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d || typeof d !== "object") return;
        const seasons: RecapSeason[] = Array.isArray(d.seasons)
          ? d.seasons
          : Array.isArray(d.previousSeasons)
            ? d.previousSeasons
            : [];
        const characters: RecapCharacter[] = Array.isArray(d.characters)
          ? d.characters
          : Array.isArray(d.mainCharacters)
            ? d.mainCharacters
            : [];
        if (d.hasRecap && (seasons.length > 0 || characters.length > 0)) {
          setRecap({ hasRecap: true, seasons, characters });
        } else {
          setRecap(null);
        }
      })
      .catch(() => {});

    secureFetch(`${getBaseUrl()}/api/anime/${animeId}/manga-bridge`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.found && d?.manga?.id) {
          setBridge(d as BridgeResponse);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [animeId]);

  const seasonsList = recap?.seasons ?? [];
  const charactersList = recap?.characters ?? [];
  const hasRecap = Boolean(recap?.hasRecap && (seasonsList.length > 0 || charactersList.length > 0));
  const hasBridge = Boolean(!tvMode && bridge?.found && bridge?.manga?.id);

  if (!hasRecap && !hasBridge) return null;

  const prevCount = seasonsList.length;

  return (
    <View style={s.barsWrap}>
      {/* 1. Slim 1-line "لخّص لي ما سبق" Trigger Bar */}
      {hasRecap && (
        <Pressable
          onPress={() => setRecapSheetOpen(true)}
          focusable={tvMode}
          style={({ focused }) => [
            s.slimBar,
            { backgroundColor: colors.card, borderColor: colors.accentBorder },
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <View style={[s.slimIcon, { backgroundColor: colors.accentSurface }]}>
            <Ionicons name="sparkles-outline" size={16} color={colors.accent} />
          </View>
          <View style={{ flex: 1, alignItems: "flex-end" }}>
            <Text style={[s.slimTitle, { color: colors.textPrimary }]} numberOfLines={1}>
              لخّص لي ما سبق — بدون حرق
            </Text>
            <Text style={[s.slimSub, { color: colors.textMuted }]} numberOfLines={1}>
              ملخص سريع لـ {prevCount === 1 ? "الموسم السابق" : `${prevCount} مواسم سابقة`} وأهم الشخصيات
            </Text>
          </View>
          <Ionicons name="chevron-back" size={17} color={colors.accent} />
        </Pressable>
      )}

      {/* 2. Slim 1-line "أكمل في المانجا / المانهوا" Bridge Bar */}
      {hasBridge && bridge?.manga && (
        <Pressable
          onPress={() =>
            router.push({
              pathname: "/manga/[id]" as any,
              params: {
                id: bridge.manga!.id,
                title: bridge.manga!.title,
                cover: bridge.manga!.cover,
                source: bridge.mediaKind === "manhwa" ? "manhwa" : "manga",
                ...(bridge.targetChapter ? { jumpChapter: String(bridge.targetChapter) } : {}),
              },
            })
          }
          style={[
            s.slimBar,
            { backgroundColor: colors.card, borderColor: "rgba(18, 184, 230, 0.35)" },
          ]}
        >
          <View style={[s.slimIcon, { backgroundColor: "rgba(18, 184, 230, 0.14)" }]}>
            <Ionicons name="book-outline" size={16} color={colors.homeAccent} />
          </View>
          <View style={{ flex: 1, alignItems: "flex-end" }}>
            <Text style={[s.slimTitle, { color: colors.textPrimary }]} numberOfLines={1}>
              أكمل القصة في {bridge.mediaKind === "manhwa" ? "المانهوا" : "المانجا"}
              {bridge.targetChapter ? ` (فصل ${bridge.targetChapter})` : ""}
            </Text>
            <Text style={[s.slimSub, { color: colors.textMuted }]} numberOfLines={1}>
              {bridge.chapterNote || bridge.manga.title}
            </Text>
          </View>
          <Ionicons name="chevron-back" size={17} color={colors.homeAccent} />
        </Pressable>
      )}

      {/* Spoiler-Free Recap Bottom Sheet */}
      {hasRecap && (
        <Modal
          visible={recapSheetOpen}
          transparent
          animationType="slide"
          onRequestClose={() => setRecapSheetOpen(false)}
        >
          <View testID="nova-tv-modal-root" nativeID="nova-tv-modal-root" style={s.modalBackdrop}>
            <Pressable focusable={false} style={StyleSheet.absoluteFill} onPress={() => setRecapSheetOpen(false)} />
            <View style={[s.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <View style={s.sheetHeader}>
                <View style={[s.slimIcon, { backgroundColor: colors.accentSurface }]}>
                  <Ionicons name="sparkles" size={17} color={colors.accent} />
                </View>
                <View style={{ flex: 1, alignItems: "flex-end" }}>
                  <Text style={[s.sheetTitle, { color: colors.textPrimary }]}>لخّص لي ما سبق</Text>
                  <Text style={[s.sheetSub, { color: colors.textMuted }]}>
                    ملخص المواسم السابقة فقط — خالٍ تماماً من حرق هذا الموسم
                  </Text>
                </View>
                <Pressable
                  focusable={tvMode}
                  hasTVPreferredFocus={tvMode}
                  onPress={() => setRecapSheetOpen(false)}
                  style={({ focused }) => [s.sheetClose, { backgroundColor: colors.surfaceElevated }, tvMode && tvFocusStyle(focused)]}
                >
                  <Ionicons name="close" size={18} color={colors.textPrimary} />
                </Pressable>
              </View>

              <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingBottom: 14 }}>
                {seasonsList.map((prev, idx) => {
                  const arPrevTitle =
                    getKnownArabicAnimeTitle(prev.id, prev.title, prev.romaji || prev.title) || prev.title;
                  return (
                    <View
                      key={`${prev.id}:${idx}`}
                      style={[s.recapCard, { backgroundColor: colors.card, borderColor: colors.border }]}
                    >
                      <View style={s.recapHead}>
                        <View style={[s.stepDot, { backgroundColor: colors.accentSurface }]}>
                          <Text style={[s.stepDotText, { color: colors.accent }]}>{prev.order ?? idx + 1}</Text>
                        </View>
                        <Text style={[s.recapSeasonTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                          {arPrevTitle}
                          {prev.year ? ` (${prev.year})` : ""}
                        </Text>
                      </View>
                      {!!prev.synopsisAr && (
                        <Text style={[s.recapSynopsis, { color: colors.textSecondary }]}>
                          {prev.synopsisAr}
                        </Text>
                      )}
                    </View>
                  );
                })}

                {charactersList.length > 0 && (
                  <View style={{ marginTop: 2 }}>
                    <Text style={[s.charsHeading, { color: colors.textPrimary }]}>أهم الشخصيات الرئيسية</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.charRow}>
                      {charactersList.map((c, idx) => (
                        <View
                          key={`${c.id}:${idx}`}
                          style={[s.charPill, { backgroundColor: colors.card, borderColor: colors.border }]}
                        >
                          {!!c.image && <Image source={{ uri: c.image }} style={s.charAvatar} />}
                          <Text style={[s.charName, { color: colors.textPrimary }]} numberOfLines={1}>
                            {c.name}
                          </Text>
                        </View>
                      ))}
                    </ScrollView>
                  </View>
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>
      )}
    </View>
  );
}

/**
 * Clean RTL vertical timeline rendered inside the dedicated "الترتيب" tab
 * right beside "الشخصيات" / "ذات صلة" / "مشابهة".
 */
export function AnimeWatchOrderTab({ data }: { data: WatchOrderResponse }) {
  const colors = useColors();
  const { tv: tvMode } = useTvMetrics();
  const router = useRouter();

  const steps = Array.isArray(data?.steps) ? data.steps : [];
  const extras = Array.isArray(data?.extras) ? data.extras : [];
  const readOrder = Array.isArray(data?.readOrder) ? data.readOrder : [];

  const availableTabs = useMemo(() => {
    const tabs: Array<{ key: "main" | "side" | "read"; label: string }> = [];
    if (steps.length > 0) {
      tabs.push({ key: "main", label: `المسار الرئيسي (${steps.length})` });
    }
    if (extras.length > 0) {
      tabs.push({ key: "side", label: `أفلام وإضافات (${extras.length})` });
    }
    if (!tvMode && readOrder.length > 0) {
      tabs.push({ key: "read", label: `المانجا والقراءة (${readOrder.length})` });
    }
    return tabs;
  }, [steps.length, extras.length, readOrder.length, tvMode]);

  const defaultTab: "main" | "side" | "read" =
    steps.length >= 2
      ? "main"
      : !tvMode && readOrder.length > 0 && steps.length <= 1
        ? "read"
        : availableTabs[0]?.key || "main";

  const [subTab, setSubTab] = useState<"main" | "side" | "read">(defaultTab);

  useEffect(() => {
    setSubTab(defaultTab);
  }, [defaultTab]);

  const entries =
    subTab === "main" ? steps : subTab === "side" ? extras : readOrder;

  const openEntry = (entry: WatchOrderEntry) => {
    if (subTab === "read") {
      router.push({ pathname: "/(tabs)/search" as any, params: { q: entry.title } });
      return;
    }
    const targetId = entry.id ?? entry.anilistId;
    if (entry.isCurrent || !targetId) return;
    router.push({ pathname: "/anime/[id]" as any, params: { id: String(targetId) } });
  };

  return (
    <View style={s.orderWrap}>
      {!!data?.franchiseTitle && (
        <Text style={[s.franchiseLabel, { color: colors.textMuted }]}>
          سلسلة {data.franchiseTitle}
        </Text>
      )}

      {/* Single-line horizontal filter pills (only shown when > 1 bucket exists) */}
      {availableTabs.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.filterRow}
          style={{ flexGrow: 0, marginBottom: 12 }}
        >
          {availableTabs.map((t) => {
            const active = subTab === t.key;
            return (
              <Pressable
                key={t.key}
                focusable={tvMode}
                onPress={() => setSubTab(t.key)}
                style={({ focused }) => [
                  s.filterPill,
                  {
                    backgroundColor: active ? colors.button : colors.card,
                    borderColor: active ? colors.button : colors.border,
                  },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Text
                  style={[s.filterPillText, { color: active ? colors.buttonText : colors.textSecondary }]}
                  numberOfLines={1}
                >
                  {t.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {/* Clean RTL vertical timeline */}
      <View style={s.timelineList}>
        {entries.map((entry, idx) => {
          const isCurrent = Boolean(entry.isCurrent);
          const isLast = idx === entries.length - 1;
          const entryId = entry.id ?? entry.anilistId ?? idx;
          const arTitle =
            subTab === "read"
              ? entry.title
              : getKnownArabicAnimeTitle(entry.id, entry.title, entry.romaji) || entry.title;
          const showNote =
            Boolean(entry.note) &&
            entry.note !== entry.title &&
            entry.note !== arTitle;

          return (
            <View key={`${subTab}:${entryId}:${idx}`} style={s.timelineRowWrap}>
              {/* Timeline rail on the RIGHT */}
              <View style={s.railCol}>
                <View
                  style={[
                    s.railBadge,
                    {
                      backgroundColor: isCurrent ? colors.button : colors.surfaceElevated,
                      borderColor: isCurrent ? colors.accent : colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      s.railBadgeText,
                      { color: isCurrent ? colors.buttonText : colors.textSecondary },
                    ]}
                  >
                    {entry.order ?? entry.step ?? idx + 1}
                  </Text>
                </View>
                {!isLast && <View style={[s.railLine, { backgroundColor: colors.border }]} />}
              </View>

              {/* Card content */}
              <Pressable
                focusable={tvMode}
                onPress={() => openEntry(entry)}
                style={({ focused }) => [
                  s.entryCard,
                  {
                    backgroundColor: isCurrent ? colors.accentSurface : colors.card,
                    borderColor: isCurrent ? colors.accent : colors.border,
                  },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                {!!entry.cover && (
                  <Image source={{ uri: entry.cover }} style={s.entryCover} resizeMode="cover" />
                )}
                <View style={{ flex: 1, alignItems: "flex-end" }}>
                  <View style={s.entryTopMeta}>
                    {isCurrent && (
                      <View style={[s.currentTag, { backgroundColor: colors.button }]}>
                        <Text style={[s.currentTagText, { color: colors.buttonText }]}>أنت هنا</Text>
                      </View>
                    )}
                    <Text style={[s.entryMetaText, { color: colors.textMuted }]} numberOfLines={1}>
                      {[
                        entry.formatAr || entry.format,
                        entry.year ? String(entry.year) : null,
                        entry.episodes
                          ? `${entry.episodes} ح`
                          : entry.chapters
                            ? `${entry.chapters} فصل`
                            : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  </View>
                  <Text style={[s.entryTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                    {arTitle}
                  </Text>
                  {showNote && (
                    <Text style={[s.entryNote, { color: colors.accent }]} numberOfLines={1}>
                      {entry.note}
                    </Text>
                  )}
                </View>
                {!isCurrent && (
                  <Ionicons name="chevron-back" size={16} color={colors.textMuted} />
                )}
              </Pressable>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  barsWrap: {
    paddingHorizontal: 16,
    marginTop: 12,
    gap: 8,
  },
  slimBar: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
  },
  slimIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  slimTitle: {
    fontFamily: "Cairo_700Bold",
    fontSize: 13,
    textAlign: "right",
  },
  slimSub: {
    fontFamily: "Cairo_400Regular",
    fontSize: 11,
    textAlign: "right",
    marginTop: 1,
  },

  /* Recap Bottom Sheet */
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.7)",
    justifyContent: "flex-end",
  },
  sheet: {
    maxHeight: "82%",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 24,
    gap: 12,
  },
  sheetHeader: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
  },
  sheetTitle: {
    fontFamily: "Cairo_700Bold",
    fontSize: 16.5,
  },
  sheetSub: {
    fontFamily: "Cairo_400Regular",
    fontSize: 11.5,
  },
  sheetClose: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  recapCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    gap: 7,
  },
  recapHead: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
  },
  stepDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  stepDotText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 12,
  },
  recapSeasonTitle: {
    flex: 1,
    fontFamily: "Cairo_700Bold",
    fontSize: 13.5,
    textAlign: "right",
  },
  recapSynopsis: {
    fontFamily: "Cairo_400Regular",
    fontSize: 12.5,
    lineHeight: 21,
    textAlign: "right",
  },
  charsHeading: {
    fontFamily: "Cairo_700Bold",
    fontSize: 13,
    textAlign: "right",
    marginBottom: 8,
  },
  charRow: {
    flexDirection: ROW_RTL,
    gap: 8,
  },
  charPill: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
  },
  charAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "#18181B",
  },
  charName: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 11.5,
    maxWidth: 120,
  },

  /* Watch Order Tab */
  orderWrap: {
    marginTop: 4,
  },
  franchiseLabel: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 12,
    textAlign: "right",
    marginBottom: 8,
  },
  filterRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    paddingVertical: 2,
  },
  filterPill: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 11,
    borderWidth: 1,
    justifyContent: "center",
  },
  filterPillText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 12,
    lineHeight: 20,
  },
  timelineList: {
    gap: 0,
  },
  timelineRowWrap: {
    flexDirection: ROW_RTL,
    alignItems: "stretch",
    gap: 10,
  },
  railCol: {
    width: 28,
    alignItems: "center",
  },
  railBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 14,
  },
  railBadgeText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 11.5,
  },
  railLine: {
    width: 2,
    flex: 1,
    marginTop: 4,
    marginBottom: -14,
    borderRadius: 1,
  },
  entryCard: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    padding: 9,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 9,
  },
  entryCover: {
    width: 44,
    height: 62,
    borderRadius: 8,
    backgroundColor: "#18181B",
  },
  entryTopMeta: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    marginBottom: 2,
  },
  currentTag: {
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: 6,
  },
  currentTagText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 10,
  },
  entryMetaText: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 11,
  },
  entryTitle: {
    fontFamily: "Cairo_700Bold",
    fontSize: 13.5,
    textAlign: "right",
  },
  entryNote: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 11,
    textAlign: "right",
    marginTop: 2,
  },
});
