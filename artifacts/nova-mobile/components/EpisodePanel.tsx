import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Easing,
  FlatList,
  Image,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { TvPressable as Pressable } from "@/utils/tv";
import {
  buildEpisodePanelItems,
  resolveEpisodePanelWidth,
  type EpisodePanelItem,
} from "@/utils/episodePanelLogic.mjs";

export type { EpisodePanelItem };

type Props = {
  visible: boolean;
  items?: EpisodePanelItem[];
  totalEpisodes?: number;
  currentEpisode?: number;
  currentItemId?: string;
  title?: string;
  posterUrl?: string;
  currentEpisodeTitle?: string;
  currentDurationSeconds?: number;
  tvMode?: boolean;
  onClose: () => void;
  onSelect: (item: EpisodePanelItem) => void;
};

function formatDuration(item: EpisodePanelItem, current: boolean, currentDurationSeconds?: number) {
  if (item.durationLabel) return item.durationLabel;
  if (Number(item.durationMinutes) > 0) return `${Math.round(Number(item.durationMinutes))} د`;
  if (current && Number(currentDurationSeconds) > 0) {
    return `${Math.max(1, Math.round(Number(currentDurationSeconds) / 60))} د`;
  }
  return "";
}


type EpisodeRowProps = {
  item: EpisodePanelItem;
  index: number;
  current: boolean;
  duration: string;
  imageUri?: string;
  tvMode: boolean;
  rowHeight: number;
  onPressItem: (item: EpisodePanelItem, current: boolean) => void;
  onFocusItem: (index: number) => void;
};

const EpisodeRow = memo(function EpisodeRow({
  item,
  index,
  current,
  duration,
  imageUri,
  tvMode,
  rowHeight,
  onPressItem,
  onFocusItem,
}: EpisodeRowProps) {
  return (
    <Pressable
      focusable={tvMode}
      hasTVPreferredFocus={tvMode && current}
      testID={tvMode && current ? "nova-tv-preferred-focus" : undefined}
      onFocus={tvMode ? () => onFocusItem(index) : undefined}
      onPress={() => onPressItem(item, current)}
      style={({ pressed, focused }: any) => [
        styles.row,
        tvMode && styles.rowTv,
        { height: rowHeight },
        current && styles.rowCurrent,
        focused && styles.focused,
        pressed && styles.rowPressed,
      ]}
      accessibilityRole="button"
      accessibilityLabel={`الحلقة ${item.episode}${item.filler ? " فلر" : item.mixedFiller ? " فلر جزئي" : ""}${current ? " الحالية" : ""}`}
    >
      <View style={[styles.posterWrap, tvMode && styles.posterWrapTv]}>
        {imageUri ? (
          <Image source={{ uri: imageUri }} style={styles.poster} resizeMode="cover" />
        ) : (
          <View style={[styles.poster, styles.posterFallback]}>
            <Ionicons name="film-outline" size={tvMode ? 30 : 24} color="rgba(245,197,66,0.75)" />
          </View>
        )}
        <View style={styles.numberBadge}>
          <Text style={[styles.numberText, tvMode && styles.numberTextTv]}>{item.episode}</Text>
        </View>
        {current ? (
          <View style={styles.playingBadge}>
            <Ionicons name="play" size={tvMode ? 16 : 12} color="#111" />
          </View>
        ) : null}
      </View>

      <View style={styles.meta}>
        <Text
          style={[styles.episodeTitle, tvMode && styles.episodeTitleTv, current && styles.episodeTitleCurrent]}
          numberOfLines={2}
        >
          {item.title || `الحلقة ${item.episode}`}
        </Text>
        <View style={styles.metaRow}>
          {item.subtitle ? (
            <Text style={[styles.metaText, tvMode && styles.metaTextTv]} numberOfLines={1}>
              {item.subtitle}
            </Text>
          ) : null}
          {item.filler ? (
            <Text style={[styles.fillerBadge, tvMode && styles.fillerBadgeTv]}>فلر</Text>
          ) : item.mixedFiller ? (
            <Text style={[styles.mixedFillerBadge, tvMode && styles.fillerBadgeTv]}>فلر جزئي</Text>
          ) : null}
          {duration ? (
            <View style={styles.durationPill}>
              <Ionicons name="time-outline" size={tvMode ? 15 : 12} color="#f5c542" />
              <Text style={[styles.durationText, tvMode && styles.durationTextTv]}>{duration}</Text>
            </View>
          ) : null}
          {current ? <Text style={[styles.nowText, tvMode && styles.nowTextTv]}>يُشغّل الآن</Text> : null}
        </View>
      </View>

      <Ionicons
        name={current ? "checkmark-circle" : "chevron-back"}
        size={tvMode ? 28 : 21}
        color={current ? "#f5c542" : "rgba(255,255,255,0.42)"}
      />
    </Pressable>
  );
});

export function EpisodePanel({
  visible,
  items,
  totalEpisodes = 0,
  currentEpisode,
  currentItemId,
  title,
  posterUrl,
  currentEpisodeTitle,
  currentDurationSeconds,
  tvMode = false,
  onClose,
  onSelect,
}: Props) {
  const { width, height } = useWindowDimensions();
  const portrait = !tvMode && height > width;
  const panelWidth = resolveEpisodePanelWidth({ width, tvMode, portrait });
  const rowHeight = tvMode ? 108 : 88;
  const data = useMemo(
    () => buildEpisodePanelItems({
      items,
      totalEpisodes,
      currentEpisode,
      currentEpisodeTitle,
      posterUrl,
    }),
    [items, totalEpisodes, currentEpisode, currentEpisodeTitle, posterUrl],
  );
  const currentIndex = Math.max(
    0,
    data.findIndex((item) =>
      currentItemId ? item.id === currentItemId : item.episode === currentEpisode,
    ),
  );

  // Slide/fade the panel in and out instead of popping it. The panel stays
  // mounted while closing so the exit animation can finish; touches are
  // disabled as soon as `visible` flips off.
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const [rendered, setRendered] = useState(visible);
  const renderedRef = useRef(visible);
  useEffect(() => {
    if (visible) {
      renderedRef.current = true;
      setRendered(true);
      const anim = Animated.timing(progress, {
        toValue: 1,
        duration: 230,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      });
      anim.start();
      return () => anim.stop();
    }
    if (!renderedRef.current) return;
    const anim = Animated.timing(progress, {
      toValue: 0,
      duration: 180,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    });
    anim.start(({ finished }) => {
      if (finished) {
        renderedRef.current = false;
        setRendered(false);
      }
    });
    return () => anim.stop();
  }, [visible, progress]);

  const listRef = useRef<FlatList<EpisodePanelItem>>(null);
  const onFocusItem = useCallback(
    (index: number) => {
      if (!tvMode) return;
      // Keep the focused row centred so remote navigation glides instead of
      // jumping when focus reaches the edge of the visible window.
      try {
        listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
      } catch {}
    },
    [tvMode],
  );
  const onPressItem = useCallback(
    (item: EpisodePanelItem, current: boolean) => {
      if (current) onClose();
      else onSelect(item);
    },
    [onClose, onSelect],
  );
  const renderItem = useCallback(
    ({ item, index }: { item: EpisodePanelItem; index: number }) => {
      const current = currentItemId
        ? item.id === currentItemId
        : item.episode === currentEpisode;
      return (
        <EpisodeRow
          item={item}
          index={index}
          current={current}
          duration={formatDuration(item, current, currentDurationSeconds)}
          imageUri={item.posterUrl || posterUrl}
          tvMode={tvMode}
          rowHeight={rowHeight}
          onPressItem={onPressItem}
          onFocusItem={onFocusItem}
        />
      );
    },
    [currentItemId, currentEpisode, currentDurationSeconds, posterUrl, tvMode, rowHeight, onPressItem, onFocusItem],
  );

  if (!rendered || data.length < 2) return null;

  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [panelWidth + 24, 0],
  });

  return (
    <View style={styles.root} pointerEvents="box-none">
      <Animated.View style={[styles.backdrop, { opacity: progress }]}>
        <Pressable
          focusable={!tvMode}
          pointerEvents={visible ? "auto" : "none"}
          style={StyleSheet.absoluteFillObject}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="إغلاق قائمة الحلقات"
        />
      </Animated.View>
      <Animated.View
        testID={tvMode ? "nova-tv-modal-root" : undefined}
        pointerEvents={visible ? "auto" : "none"}
        style={[
          styles.panel,
          tvMode && styles.panelTv,
          {
            width: panelWidth,
            // RN mirrors physical edges in RTL; left is the physical right
            // edge in the app's RTL layout, matching the subtitle panel.
            left: 0,
            transform: [{ translateX }],
          },
        ]}
      >
        <LinearGradient
          colors={["rgba(212,175,55,0.20)", "rgba(212,175,55,0.02)"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[styles.header, tvMode && styles.headerTv]}
        >
          <View style={styles.headerTextWrap}>
            <View style={styles.headerTitleRow}>
              <View style={[styles.headerIcon, tvMode && styles.headerIconTv]}>
                <Ionicons name="list" size={tvMode ? 22 : 17} color="#f5c542" />
              </View>
              <Text style={[styles.headerTitle, tvMode && styles.headerTitleTv]}>الحلقات</Text>
              <View style={styles.countBadge}>
                <Text style={[styles.countText, tvMode && styles.countTextTv]}>{data.length}</Text>
              </View>
            </View>
            {title ? (
              <Text style={[styles.headerSubtitle, tvMode && styles.headerSubtitleTv]} numberOfLines={1}>
                {title}
              </Text>
            ) : null}
          </View>
          <Pressable
            focusable={tvMode}
            onPress={onClose}
            hitSlop={12}
            style={({ focused }: any) => [
              styles.closeBtn,
              tvMode && styles.closeBtnTv,
              focused && styles.focused,
            ]}
            accessibilityRole="button"
            accessibilityLabel="إغلاق الحلقات"
          >
            <Ionicons name="close" size={tvMode ? 24 : 18} color="#fff" />
          </Pressable>
        </LinearGradient>

        <FlatList
          ref={listRef}
          data={data}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          extraData={currentIndex}
          initialScrollIndex={Math.max(0, currentIndex - 2)}
          getItemLayout={(_, index) => ({
            length: rowHeight + 8,
            offset: 8 + (rowHeight + 8) * index,
            index,
          })}
          onScrollToIndexFailed={({ index }) => {
            try {
              listRef.current?.scrollToOffset({
                offset: Math.max(0, (rowHeight + 8) * index - rowHeight),
                animated: false,
              });
            } catch {}
          }}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          initialNumToRender={12}
          maxToRenderPerBatch={8}
          updateCellsBatchingPeriod={16}
          windowSize={7}
          removeClippedSubviews={!tvMode}
          decelerationRate="normal"
          scrollEventThrottle={16}
          overScrollMode="never"
        />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 90,
    elevation: 90,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.42)",
  },
  panel: {
    position: "absolute",
    top: 0,
    bottom: 0,
    backgroundColor: "rgba(7,7,10,0.97)",
    borderLeftWidth: 1,
    borderLeftColor: "rgba(212,175,55,0.42)",
    shadowColor: "#000",
    shadowOpacity: 0.72,
    shadowRadius: 24,
    shadowOffset: { width: -8, height: 0 },
    elevation: 30,
  },
  panelTv: {
    borderLeftWidth: 2,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 9,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(212,175,55,0.24)",
  },
  headerTv: { paddingTop: 14, paddingBottom: 11, paddingHorizontal: 18 },
  headerTextWrap: { flex: 1, minWidth: 0, gap: 3 },
  headerTitleRow: { flexDirection: "row", alignItems: "center", gap: 9 },
  headerIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(212,175,55,0.14)",
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.42)",
  },
  headerIconTv: { width: 36, height: 36, borderRadius: 12 },
  headerTitle: { color: "#fff", fontSize: 17, fontFamily: "Cairo_800ExtraBold" },
  headerTitleTv: { fontSize: 24 },
  countBadge: {
    minWidth: 26,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    alignItems: "center",
    backgroundColor: "rgba(212,175,55,0.16)",
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.38)",
  },
  countText: { color: "#f5c542", fontSize: 12, fontFamily: "Cairo_800ExtraBold" },
  countTextTv: { fontSize: 16 },
  headerSubtitle: { color: "rgba(255,255,255,0.58)", fontSize: 11, fontFamily: "Cairo_600SemiBold" },
  headerSubtitleTv: { fontSize: 15 },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.08)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.16)",
  },
  closeBtnTv: { width: 48, height: 48, borderRadius: 16 },
  listContent: { padding: 10, paddingTop: 8, paddingBottom: 22 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 16,
    backgroundColor: "rgba(255,255,255,0.045)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
    marginBottom: 8,
  },
  rowTv: { borderRadius: 20, paddingHorizontal: 14 },
  rowCurrent: {
    backgroundColor: "rgba(212,175,55,0.15)",
    borderColor: "rgba(245,197,66,0.78)",
  },
  focused: {
    borderColor: "#fff",
    borderWidth: 2,
    backgroundColor: "rgba(212,175,55,0.24)",
    transform: [{ scale: 1.015 }],
  },
  rowPressed: { opacity: 0.82, transform: [{ scale: 0.99 }] },
  posterWrap: {
    width: 54,
    height: 70,
    borderRadius: 11,
    overflow: "hidden",
    backgroundColor: "rgba(255,255,255,0.07)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
  },
  posterWrapTv: { width: 66, height: 84, borderRadius: 14 },
  poster: { width: "100%", height: "100%" },
  posterFallback: { alignItems: "center", justifyContent: "center" },
  numberBadge: {
    position: "absolute",
    top: 5,
    right: 5,
    minWidth: 24,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 999,
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.72)",
    borderWidth: 1,
    borderColor: "rgba(245,197,66,0.55)",
  },
  numberText: { color: "#fff", fontSize: 11, fontFamily: "Cairo_800ExtraBold" },
  numberTextTv: { fontSize: 14 },
  playingBadge: {
    position: "absolute",
    bottom: 5,
    left: 5,
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#f5c542",
  },
  meta: { flex: 1, minWidth: 0, gap: 7 },
  episodeTitle: {
    color: "rgba(255,255,255,0.88)",
    fontSize: 14,
    lineHeight: 20,
    fontFamily: "Cairo_700Bold",
  },
  episodeTitleTv: { fontSize: 19, lineHeight: 26 },
  episodeTitleCurrent: { color: "#fff" },
  metaRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 },
  metaText: { color: "rgba(255,255,255,0.52)", fontSize: 11, fontFamily: "Cairo_600SemiBold", maxWidth: "62%" },
  metaTextTv: { fontSize: 15 },
  durationPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: "rgba(212,175,55,0.12)",
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.30)",
  },
  durationText: { color: "#f5c542", fontSize: 11, fontFamily: "Cairo_700Bold" },
  durationTextTv: { fontSize: 14 },
  fillerBadge: {
    backgroundColor: "#df2f39",
    color: "#fff",
    fontSize: 10,
    lineHeight: 16,
    paddingHorizontal: 7,
    borderRadius: 5,
    fontFamily: "Cairo_800ExtraBold",
    overflow: "hidden",
  },
  mixedFillerBadge: {
    backgroundColor: "#d97706",
    color: "#fff",
    fontSize: 10,
    lineHeight: 16,
    paddingHorizontal: 7,
    borderRadius: 5,
    fontFamily: "Cairo_800ExtraBold",
    overflow: "hidden",
  },
  fillerBadgeTv: { fontSize: 13, lineHeight: 21, paddingHorizontal: 9 },
  nowText: { color: "#f5c542", fontSize: 11, fontFamily: "Cairo_800ExtraBold" },
  nowTextTv: { fontSize: 15 },
});
