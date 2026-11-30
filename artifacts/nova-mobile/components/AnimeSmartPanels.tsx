import React, { useEffect, useMemo, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useColors } from "@/hooks/useColors";
import { useApp } from "@/context/AppContext";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";

interface WatchOrderStep {
  order: number;
  id: number;
  title: string;
  romaji?: string;
  cover: string;
  formatAr: string;
  year: number | null;
  episodes: number | null;
  score: number | null;
  isCurrent: boolean;
  note?: string;
}

interface WatchOrderData {
  currentId: number;
  curated: boolean;
  franchiseTitle: string;
  steps: WatchOrderStep[];
  extras: { id: number; title: string; cover: string; formatAr: string; year: number | null; relationAr: string }[];
  readOrder: { anilistId: number; title: string; cover: string; formatAr: string; chapters: number | null; year: number | null }[];
}

interface RecapData {
  hasRecap: boolean;
  seasons: { order: number; id: number; title: string; cover: string; year: number | null; episodes: number | null; synopsisAr: string }[];
  characters: { id: number; name: string; image: string }[];
}

export interface MangaBridgeData {
  found: boolean;
  exact: boolean;
  mediaKind?: string;
  manga: { id: string; title: string; cover: string; type: string } | null;
  targetChapter: number | null;
  seasonEndChapter: number | null;
  chapterNote: string;
}

export function AnimeSmartPanels({
  animeId,
  hasRelations = true,
}: {
  animeId: number;
  hasRelations?: boolean;
}) {
  const colors = useColors();
  const router = useRouter();
  const { watchHistory } = useApp();

  const [recap, setRecap] = useState<RecapData | null>(null);
  const [recapOpen, setRecapOpen] = useState(false);

  const [watchOrder, setWatchOrder] = useState<WatchOrderData | null>(null);
  const [orderTab, setOrderTab] = useState<"main" | "extras" | "read">("main");

  const [bridge, setBridge] = useState<MangaBridgeData | null>(null);

  const watchedIds = useMemo(() => {
    const set = new Set<number>();
    for (const h of watchHistory) {
      if (h?.animeId) set.add(Number(h.animeId));
    }
    return set;
  }, [watchHistory]);

  useEffect(() => {
    if (!animeId || !Number.isFinite(animeId)) return;
    let cancelled = false;
    const base = getBaseUrl();

    if (hasRelations) {
      secureFetch(`${base}/api/anime/${animeId}/watch-order`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!cancelled && d && (d.steps?.length > 1 || d.extras?.length > 0 || d.readOrder?.length > 0)) {
            setWatchOrder(d);
          }
        })
        .catch(() => {});

      secureFetch(`${base}/api/anime/${animeId}/recap`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!cancelled && d?.hasRecap) setRecap(d);
        })
        .catch(() => {});
    }

    secureFetch(`${base}/api/anime/${animeId}/manga-bridge`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.found && d?.manga?.id) setBridge(d);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [animeId, hasRelations]);

  const openBridgeManga = () => {
    if (!bridge?.manga) return;
    router.push({
      pathname: "/manga/[id]" as any,
      params: {
        id: bridge.manga.id,
        title: bridge.manga.title,
        cover: bridge.manga.cover,
        source: bridge.mediaKind === "manhwa" ? "manhwa" : "manga",
        ...(bridge.targetChapter ? { jumpChapter: String(bridge.targetChapter) } : {}),
      },
    });
  };

  if (!recap && !watchOrder && !bridge) return null;

  return (
    <View style={s.wrap}>
      {/* 1. لخّص لي ما سبق (بدون حرق) — Option A */}
      {recap?.hasRecap && (
        <View style={[s.card, { backgroundColor: colors.card, borderColor: colors.accentBorder }]}>
          <Pressable onPress={() => setRecapOpen((v) => !v)} style={s.recapHeader}>
            <Ionicons
              name={recapOpen ? "chevron-up" : "chevron-down"}
              size={19}
              color={colors.accent}
            />
            <View style={{ flex: 1, alignItems: "flex-end" }}>
              <View style={s.recapTitleRow}>
                <View style={[s.noSpoilerPill, { backgroundColor: colors.accentSurface }]}>
                  <Text style={[s.noSpoilerText, { color: colors.accent }]}>بدون حرق</Text>
                </View>
                <Text style={[s.cardTitle, { color: colors.textPrimary }]}>لخّص لي ما سبق</Text>
              </View>
              <Text style={[s.cardSub, { color: colors.textMuted }]}>
                تذكير سريع بأحداث وشخصيات المواسم السابقة ({recap.seasons.length})
              </Text>
            </View>
            <View style={[s.iconBadge, { backgroundColor: colors.accentSurface }]}>
              <Ionicons name="sparkles-outline" size={18} color={colors.accent} />
            </View>
          </Pressable>

          {recapOpen && (
            <View style={[s.recapBody, { borderTopColor: colors.border }]}>
              {recap.seasons.map((sec) => (
                <View key={sec.id} style={[s.recapSeasonBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                  <View style={s.recapSeasonTop}>
                    <Text style={[s.recapSeasonMeta, { color: colors.textMuted }]}>
                      {sec.year || ""}{sec.episodes ? ` • ${sec.episodes} حلقة` : ""}
                    </Text>
                    <Text style={[s.recapSeasonTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                      {sec.order}. {sec.title}
                    </Text>
                  </View>
                  {!!sec.synopsisAr && (
                    <Text style={[s.recapSynopsis, { color: colors.textSecondary }]}>
                      {sec.synopsisAr}
                    </Text>
                  )}
                </View>
              ))}

              {recap.characters.length > 0 && (
                <View style={{ marginTop: 4 }}>
                  <Text style={[s.charsLabel, { color: colors.textSecondary }]}>أهم الشخصيات السابقة</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.charsRow}>
                    {recap.characters.map((ch) => (
                      <View key={ch.id} style={s.charItem}>
                        {!!ch.image && <Image source={{ uri: ch.image }} style={s.charAvatar} />}
                        <Text style={[s.charName, { color: colors.textPrimary }]} numberOfLines={1}>
                          {ch.name}
                        </Text>
                      </View>
                    ))}
                  </ScrollView>
                </View>
              )}
            </View>
          )}
        </View>
      )}

      {/* 2. أكمل القصة في المانجا/المانهوا */}
      {bridge?.found && bridge.manga && (
        <Pressable
          onPress={openBridgeManga}
          style={[s.bridgeCard, { backgroundColor: colors.card, borderColor: colors.homeAccent }]}
        >
          <View style={[s.bridgeArrow, { backgroundColor: colors.homeAccent }]}>
            <Ionicons name="book-outline" size={18} color="#000" />
          </View>
          <View style={{ flex: 1, alignItems: "flex-end" }}>
            <Text style={[s.bridgeTitle, { color: colors.textPrimary }]}>
              {bridge.targetChapter
                ? `أكمل في ${bridge.mediaKind === "manhwa" ? "المانهوا" : "المانجا"} من الفصل ${bridge.targetChapter}`
                : `اقرأ ${bridge.mediaKind === "manhwa" ? "المانهوا" : "المانجا"} المقابلة داخل التطبيق`}
            </Text>
            <Text style={[s.bridgeSub, { color: colors.textSecondary }]} numberOfLines={2}>
              {bridge.chapterNote || bridge.manga.title}
            </Text>
          </View>
          {!!bridge.manga.cover && (
            <Image source={{ uri: bridge.manga.cover }} style={s.bridgeCover} />
          )}
        </Pressable>
      )}

      {/* 3. ترتيب المشاهدة والقراءة (Watch & Read Order) */}
      {watchOrder && (watchOrder.steps.length > 1 || watchOrder.extras.length > 0 || watchOrder.readOrder.length > 0) && (
        <View style={[s.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={s.orderHeader}>
            <View style={{ flex: 1, alignItems: "flex-end" }}>
              <Text style={[s.cardTitle, { color: colors.textPrimary }]}>ترتيب المشاهدة والقراءة</Text>
              <Text style={[s.cardSub, { color: colors.textMuted }]}>
                {watchOrder.curated ? "ترتيب زمني معتمد للسلسلة" : "التسلسل الزمني الصحيح للأجزاء والأفلام"}
              </Text>
            </View>
            <View style={[s.iconBadge, { backgroundColor: colors.accentSurface }]}>
              <Ionicons name="git-branch-outline" size={18} color={colors.accent} />
            </View>
          </View>

          <View style={s.tabBar}>
            <Pressable
              onPress={() => setOrderTab("main")}
              style={[s.tabBtn, { backgroundColor: orderTab === "main" ? colors.button : colors.surfaceElevated }]}
            >
              <Text style={[s.tabText, { color: orderTab === "main" ? colors.buttonText : colors.textSecondary }]}>
                المسار الرئيسي ({watchOrder.steps.length})
              </Text>
            </Pressable>
            {watchOrder.extras.length > 0 && (
              <Pressable
                onPress={() => setOrderTab("extras")}
                style={[s.tabBtn, { backgroundColor: orderTab === "extras" ? colors.button : colors.surfaceElevated }]}
              >
                <Text style={[s.tabText, { color: orderTab === "extras" ? colors.buttonText : colors.textSecondary }]}>
                  أفلام وإضافات ({watchOrder.extras.length})
                </Text>
              </Pressable>
            )}
            {watchOrder.readOrder.length > 0 && (
              <Pressable
                onPress={() => setOrderTab("read")}
                style={[s.tabBtn, { backgroundColor: orderTab === "read" ? colors.button : colors.surfaceElevated }]}
              >
                <Text style={[s.tabText, { color: orderTab === "read" ? colors.buttonText : colors.textSecondary }]}>
                  القراءة ({watchOrder.readOrder.length})
                </Text>
              </Pressable>
            )}
          </View>

          {orderTab === "main" && (
            <View style={s.timeline}>
              {watchOrder.steps.map((step) => {
                const watched = watchedIds.has(step.id);
                return (
                  <Pressable
                    key={step.id}
                    onPress={() => {
                      if (!step.isCurrent) router.push(`/anime/${step.id}` as any);
                    }}
                    style={[
                      s.stepRow,
                      {
                        backgroundColor: step.isCurrent ? colors.accentSurface : colors.surface,
                        borderColor: step.isCurrent ? colors.accent : colors.border,
                      },
                    ]}
                  >
                    <View style={{ flex: 1, alignItems: "flex-end" }}>
                      <View style={s.stepBadgeRow}>
                        {step.isCurrent && (
                          <View style={[s.hereBadge, { backgroundColor: colors.accent }]}>
                            <Text style={s.hereText}>أنت هنا</Text>
                          </View>
                        )}
                        {watched && !step.isCurrent && (
                          <View style={s.watchedBadge}>
                            <Ionicons name="checkmark-circle" size={13} color="#4ADE80" />
                            <Text style={s.watchedText}>شوهد</Text>
                          </View>
                        )}
                        <Text style={[s.stepMeta, { color: colors.textMuted }]}>
                          {step.formatAr}{step.year ? ` • ${step.year}` : ""}{step.episodes ? ` • ${step.episodes} ح` : ""}
                        </Text>
                      </View>
                      <Text style={[s.stepTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                        {step.title}
                      </Text>
                      {!!step.note && !step.isCurrent && (
                        <Text style={[s.stepNote, { color: colors.textSecondary }]} numberOfLines={1}>
                          {step.note}
                        </Text>
                      )}
                    </View>
                    {!!step.cover && <Image source={{ uri: step.cover }} style={s.stepCover} />}
                    <View style={[s.numCircle, { backgroundColor: step.isCurrent ? colors.accent : colors.surfaceElevated }]}>
                      <Text style={[s.numText, { color: step.isCurrent ? "#000" : colors.textPrimary }]}>
                        {step.order}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          )}

          {orderTab === "extras" && (
            <View style={s.timeline}>
              {watchOrder.extras.map((ex) => (
                <Pressable
                  key={ex.id}
                  onPress={() => router.push(`/anime/${ex.id}` as any)}
                  style={[s.stepRow, { backgroundColor: colors.surface, borderColor: colors.border }]}
                >
                  <View style={{ flex: 1, alignItems: "flex-end" }}>
                    <Text style={[s.stepMeta, { color: colors.accent }]}>
                      {ex.relationAr} • {ex.formatAr}{ex.year ? ` • ${ex.year}` : ""}
                    </Text>
                    <Text style={[s.stepTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                      {ex.title}
                    </Text>
                  </View>
                  {!!ex.cover && <Image source={{ uri: ex.cover }} style={s.stepCover} />}
                </Pressable>
              ))}
            </View>
          )}

          {orderTab === "read" && (
            <View style={s.timeline}>
              {watchOrder.readOrder.map((rd, idx) => (
                <Pressable
                  key={rd.anilistId}
                  onPress={() => {
                    if (bridge?.found && bridge.manga) {
                      openBridgeManga();
                    } else {
                      router.push({ pathname: "/manga" as any, params: { q: rd.title } });
                    }
                  }}
                  style={[s.stepRow, { backgroundColor: colors.surface, borderColor: colors.border }]}
                >
                  <View style={{ flex: 1, alignItems: "flex-end" }}>
                    <Text style={[s.stepMeta, { color: colors.homeAccent }]}>
                      {rd.formatAr}{rd.year ? ` • ${rd.year}` : ""}{rd.chapters ? ` • ${rd.chapters} فصل` : ""}
                    </Text>
                    <Text style={[s.stepTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                      {rd.title}
                    </Text>
                  </View>
                  {!!rd.cover && <Image source={{ uri: rd.cover }} style={s.stepCover} />}
                  <View style={[s.numCircle, { backgroundColor: colors.surfaceElevated }]}>
                    <Text style={[s.numText, { color: colors.textPrimary }]}>{idx + 1}</Text>
                  </View>
                </Pressable>
              ))}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: {
    paddingHorizontal: 16,
    marginTop: 14,
    gap: 12,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
  },
  recapHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  recapTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  noSpoilerPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  noSpoilerText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 10,
  },
  cardTitle: {
    fontFamily: "Cairo_700Bold",
    fontSize: 15,
  },
  cardSub: {
    fontFamily: "Cairo_400Regular",
    fontSize: 11.5,
  },
  iconBadge: {
    width: 36,
    height: 36,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  recapBody: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    gap: 10,
  },
  recapSeasonBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
  },
  recapSeasonTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
    marginBottom: 4,
  },
  recapSeasonTitle: {
    flex: 1,
    fontFamily: "Cairo_700Bold",
    fontSize: 13,
    textAlign: "right",
  },
  recapSeasonMeta: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 11,
  },
  recapSynopsis: {
    fontFamily: "Cairo_400Regular",
    fontSize: 12.5,
    lineHeight: 20,
    textAlign: "right",
  },
  charsLabel: {
    fontFamily: "Cairo_700Bold",
    fontSize: 12,
    textAlign: "right",
    marginBottom: 8,
  },
  charsRow: {
    flexDirection: "row-reverse",
    gap: 10,
  },
  charItem: {
    width: 66,
    alignItems: "center",
    gap: 4,
  },
  charAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: "#18181B",
  },
  charName: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 10.5,
    textAlign: "center",
  },
  bridgeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    padding: 11,
    borderRadius: 16,
    borderWidth: 1,
  },
  bridgeArrow: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  bridgeTitle: {
    fontFamily: "Cairo_700Bold",
    fontSize: 13.5,
    textAlign: "right",
  },
  bridgeSub: {
    fontFamily: "Cairo_400Regular",
    fontSize: 11.5,
    textAlign: "right",
    marginTop: 2,
  },
  bridgeCover: {
    width: 46,
    height: 64,
    borderRadius: 8,
    backgroundColor: "#18181B",
  },
  orderHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 10,
  },
  tabBar: {
    flexDirection: "row-reverse",
    gap: 7,
    marginBottom: 10,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 8,
    borderRadius: 10,
    alignItems: "center",
  },
  tabText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 11,
  },
  timeline: {
    gap: 8,
  },
  stepRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 9,
    borderRadius: 12,
    borderWidth: 1,
  },
  stepBadgeRow: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 6,
    marginBottom: 2,
  },
  hereBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
  },
  hereText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 10,
    color: "#000000",
  },
  watchedBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  watchedText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 10,
    color: "#4ADE80",
  },
  stepMeta: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 10.5,
  },
  stepTitle: {
    fontFamily: "Cairo_700Bold",
    fontSize: 13,
    textAlign: "right",
  },
  stepNote: {
    fontFamily: "Cairo_400Regular",
    fontSize: 11,
    textAlign: "right",
    marginTop: 1,
  },
  stepCover: {
    width: 40,
    height: 56,
    borderRadius: 7,
    backgroundColor: "#18181B",
  },
  numCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  numText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 12,
  },
});
