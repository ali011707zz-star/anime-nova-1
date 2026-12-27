import React from "react";
import {
  FlatList,
  I18nManager,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useColors } from "@/hooks/useColors";
import { AnilistMedia } from "@/utils/anilist";
import { AnimeCard, getRailCardWidth, getRailSidePadding } from "./AnimeCard";
import {
  TvFocusGuideView,
  useTvHorizontalRailFocus,
  useTvListFocusScroll,
  useTvMetrics,
} from "@/utils/tv";
import { SectionHeader } from "./SectionHeader";

type Props = {
  title: string;
  items: AnilistMedia[];
  onSeeAll?: () => void;
  size?: "sm" | "md" | "lg";
  tvFocusable?: boolean;
  onSectionFocus?: () => void;
};

export const SectionRow = React.memo(function SectionRow({
  title,
  items,
  onSeeAll,
  size = "md",
  tvFocusable = true,
  onSectionFocus,
}: Props) {
  const colors = useColors();
  const { width, tv: tvMode, size: scaleSize } = useTvMetrics();
  const cardWidth = getRailCardWidth(width, tvMode ? 5 : 3);
  const sidePadding = getRailSidePadding(width);
  const railRef = React.useRef<FlatList<AnilistMedia>>(null);
  const focusScroll = useTvListFocusScroll(railRef, 0.5);
  const railFocus = useTvHorizontalRailFocus(tvMode && tvFocusable);
  const tvRailItems = React.useMemo(
    () => (tvMode ? items.slice(0, 14) : items),
    [items, tvMode],
  );

  if (!items.length) return null;

  // On TV, render a non-virtualized horizontal ScrollView with all cards mounted
  // upfront and explicit nextFocusLeft/nextFocusRight handles so native Android
  // D-pad movement is instantaneous (0ms) and never stalls waiting for FlatList batches.
  const rail = tvMode ? (
    <ScrollView
      horizontal
      focusable={false}
      removeClippedSubviews={false}
      showsHorizontalScrollIndicator={false}
      nestedScrollEnabled
      contentContainerStyle={[
        styles.scroll,
        { paddingHorizontal: sidePadding, paddingVertical: 10 },
      ]}
    >
      {tvRailItems.map((item, index) => (
        <AnimeCard
          key={String(item.id)}
          anime={item}
          size={size}
          cardWidth={cardWidth}
          tvFocusable={tvFocusable}
          hasTVPreferredFocus={false}
          tvRailFocusProps={railFocus.getProps(index, tvRailItems.length, I18nManager.isRTL)}
          onFocus={() => {
            onSectionFocus?.();
          }}
        />
      ))}
    </ScrollView>
  ) : (
    <FlatList
      ref={railRef}
      data={items}
      horizontal
      keyExtractor={(item) => String(item.id)}
      renderItem={({ item, index }) => (
        <AnimeCard
          anime={item}
          size={size}
          cardWidth={cardWidth}
          tvFocusable={tvFocusable}
          hasTVPreferredFocus={false}
          onFocus={() => {
            onSectionFocus?.();
            focusScroll.scrollToFocusedIndex(index);
          }}
        />
      )}
      onViewableItemsChanged={focusScroll.onViewableItemsChanged}
      viewabilityConfig={focusScroll.viewabilityConfig}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={[styles.scroll, { paddingHorizontal: sidePadding }]}
      nestedScrollEnabled
      initialNumToRender={4}
      maxToRenderPerBatch={2}
      updateCellsBatchingPeriod={30}
      windowSize={3}
      getItemLayout={(_, index) => ({
        length: cardWidth + 14,
        offset: sidePadding + (cardWidth + 14) * index,
        index,
      })}
      onScrollToIndexFailed={({ index }) => {
        railRef.current?.scrollToOffset({
          offset: Math.max(0, sidePadding + index * (cardWidth + 14) - sidePadding),
          animated: true,
        });
      }}
      removeClippedSubviews={false}
    />
  );

  return (
    <View style={styles.container}>
      <SectionHeader
        onSeeAll={onSeeAll}
        focusable={tvMode && tvFocusable}
        onFocus={onSectionFocus}
      >
        <View style={styles.titleRow}>
          <Text style={[styles.title, { fontSize: scaleSize(17, 25), lineHeight: scaleSize(22, 34), color: colors.text }]}>
            {title}
          </Text>
          <View style={[styles.accentBar, { backgroundColor: colors.homeAccent || "#06b6d4" }]} />
        </View>
      </SectionHeader>
      <TvFocusGuideView autoFocus={false} style={tvMode ? styles.focusGuide : undefined}>
        {rail}
      </TvFocusGuideView>
    </View>
  );
});

export function SkeletonRow() {
  const colors = useColors();
  return (
    <View style={styles.container}>
      <View style={[styles.skeletonTitle, { backgroundColor: colors.card }]} />
      <ScrollView focusable={false} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        {Array.from({ length: 5 }).map((_, i) => (
          <View key={i} style={styles.skeletonCard}>
            <View style={[styles.skeletonImg, { backgroundColor: colors.card }]} />
            <View style={[styles.skeletonText, { backgroundColor: colors.card }]} />
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginBottom: 16 },
  titleRow: { flexDirection: "row", direction: "ltr", alignItems: "center", justifyContent: "flex-end", gap: 9 },
  accentBar: { width: 3.5, height: 22, borderRadius: 2 },
  title: { fontSize: 17, fontFamily: "Cairo_700Bold", textAlign: "right" },
  focusGuide: { minHeight: 1 },
  scroll: { paddingHorizontal: 16, gap: 14 },
  skeletonTitle: { width: 140, height: 18, borderRadius: 6, marginHorizontal: 16, marginBottom: 12 },
  skeletonCard: { width: 120, gap: 6 },
  skeletonImg: { width: 120, height: 168, borderRadius: 10 },
  skeletonText: { width: 100, height: 12, borderRadius: 4 },
});
