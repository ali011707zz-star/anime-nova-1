import React, { useMemo } from "react";
import {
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

  if (!visible || data.length < 2) return null;

  return (
    <View style={styles.root} pointerEvents="box-none">
      <Pressable
        focusable={!tvMode}
        style={styles.backdrop}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="إغلاق قائمة الحلقات"
      />
      <View
        testID={tvMode ? "nova-tv-modal-root" : undefined}
        style={[
          styles.panel,
          tvMode && styles.panelTv,
          {
            width: panelWidth,
            // RN mirrors physical edges in RTL; left is the physical right
            // edge in the app's RTL layout, matching the subtitle panel.
            left: 0,
          },
        ]}
      >
        <LinearGradient
          colors={["rgba(212,175,55,0.20)", "rgba(212,175,55,0.02)"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.header}
        >
          <View style={styles.headerTextWrap}>
            <View style={styles.headerTitleRow}>
              <View style={styles.headerIcon}>
                <Ionicons name="list" size={tvMode ? 24 : 19} color="#f5c542" />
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
            <Ionicons name="close" size={tvMode ? 26 : 20} color="#fff" />
          </Pressable>
        </LinearGradient>

        <FlatList
          data={data}
          keyExtractor={(item) => item.id}
          initialScrollIndex={currentIndex}
          getItemLayout={(_, index) => ({
            length: rowHeight + 8,
            offset: 10 + (rowHeight + 8) * index,
            index,
          })}
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            // getItemLayout normally prevents this; keep a safe fallback for
            // very long catalogs on low-memory TVs.
            void index;
            void averageItemLength;
          }}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => {
            const current = currentItemId
              ? item.id === currentItemId
              : item.episode === currentEpisode;
            const duration = formatDuration(item, current, currentDurationSeconds);
            const imageUri = item.posterUrl || posterUrl;
            return (
              <Pressable
                focusable={tvMode}
                hasTVPreferredFocus={tvMode && current}
                testID={tvMode && current ? "nova-tv-preferred-focus" : undefined}
                onPress={() => {
                  if (current) onClose();
                  else onSelect(item);
                }}
                style={({ focused }: any) => [
                  styles.row,
                  tvMode && styles.rowTv,
                  { height: rowHeight },
                  current && styles.rowCurrent,
                  focused && styles.focused,
                ]}
                accessibilityRole="button"
                accessibilityLabel={`الحلقة ${item.episode}${current ? " الحالية" : ""}`}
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
          }}
        />
      </View>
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
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 18,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(212,175,55,0.24)",
  },
  headerTextWrap: { flex: 1, minWidth: 0, gap: 5 },
  headerTitleRow: { flexDirection: "row", alignItems: "center", gap: 9 },
  headerIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(212,175,55,0.14)",
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.42)",
  },
  headerTitle: { color: "#fff", fontSize: 19, fontFamily: "Cairo_800ExtraBold" },
  headerTitleTv: { fontSize: 27 },
  countBadge: {
    minWidth: 30,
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
  headerSubtitle: { color: "rgba(255,255,255,0.58)", fontSize: 12, fontFamily: "Cairo_600SemiBold" },
  headerSubtitleTv: { fontSize: 16 },
  closeBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.08)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.16)",
  },
  closeBtnTv: { width: 54, height: 54, borderRadius: 18 },
  listContent: { padding: 10, paddingBottom: 22 },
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
  },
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
  nowText: { color: "#f5c542", fontSize: 11, fontFamily: "Cairo_800ExtraBold" },
  nowTextTv: { fontSize: 15 },
});
