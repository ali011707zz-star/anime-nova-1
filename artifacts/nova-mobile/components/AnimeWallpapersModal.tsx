import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  I18nManager,
  Image,
  Modal,
  Platform,
  Share,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as FileSystem from "expo-file-system";
import * as MediaLibrary from "expo-media-library";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { TvPressable as Pressable, tvFocusStyle, useTvGridFocus, useTvListFocusScroll, useTvMetrics } from "@/utils/tv";

export type AnimeWallpaperItem = {
  id: string;
  url: string;
  thumbUrl?: string;
  title?: string;
  kind?: string;
  source?: string;
};

type Props = {
  visible: boolean;
  title: string;
  items: AnimeWallpaperItem[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onClose: () => void;
};

export function AnimeWallpapersModal({ visible, title, items, loading, error, onRetry, onClose }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [busy, setBusy] = useState<"save" | "share" | null>(null);
  const [notice, setNotice] = useState("");
  const listRef = useRef<FlatList<AnimeWallpaperItem>>(null);

  const columns = tvMode ? 5 : 3;
  const posterGridFocus = useTvGridFocus(tvMode);
  const focusScroll = useTvListFocusScroll(listRef, 0.35, { columns });
  const gap = 10;
  const cardWidth = Math.floor((width - 32 - gap * (columns - 1)) / columns);
  const cardHeight = Math.floor(cardWidth * 1.42);
  const selected = selectedIndex == null ? null : items[selectedIndex] || null;
  const bgLum = (() => { const h = colors.background.replace("#", ""); const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16); return Number.isFinite(n) ? (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 : 0; })();
  const accentBg = bgLum > 0.5 ? "#202127" : "#FFFFFF";
  const accentFg = bgLum > 0.5 ? "#FFFFFF" : "#111827";

  useEffect(() => {
    if (!visible) setSelectedIndex(null);
  }, [visible]);

  const styles = useMemo(() => StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.background },
    header: { paddingHorizontal: 16, paddingBottom: 12, flexDirection: "row", alignItems: "center", gap: 12 },
    headerText: { flex: 1, alignItems: "flex-end" },
    title: { color: colors.textPrimary, fontFamily: "Cairo_800ExtraBold", fontSize: tvMode ? 24 : 19, textAlign: "right" },
    subtitle: { color: colors.textSecondary, fontFamily: "Cairo_600SemiBold", fontSize: 12, textAlign: "right", marginTop: 2 },
    countBadge: { backgroundColor: accentBg, borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    countText: { color: accentFg, fontFamily: "Cairo_800ExtraBold", fontSize: 12 },
    iconBtn: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
    list: { flex: 1, minHeight: 0 },
    grid: { paddingHorizontal: 16, paddingBottom: Math.max(insets.bottom, 18), gap },
    row: { gap, flexDirection: I18nManager.isRTL ? "row" : "row-reverse" },
    card: { borderRadius: 14, overflow: "hidden", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
    cardImage: { width: "100%", height: "100%" },
    expand: { position: "absolute", bottom: 7, left: 7, width: 26, height: 26, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.55)" },
    state: { flex: 1, alignItems: "center", justifyContent: "center", padding: 28, gap: 12 },
    stateText: { color: colors.textSecondary, fontFamily: "Cairo_600SemiBold", fontSize: 14, textAlign: "center", lineHeight: 23 },
    retryBtn: { backgroundColor: accentBg, borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 18, paddingVertical: 10 },
    retryText: { color: accentFg, fontFamily: "Cairo_800ExtraBold", fontSize: 13 },
    viewer: { flex: 1, backgroundColor: "rgba(0,0,0,0.97)", justifyContent: "center" },
    viewerImage: { width: "100%", height: Math.min(height * 0.76, width * 1.65) },
    viewerTop: { position: "absolute", top: 0, left: 0, right: 0, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 10, zIndex: 2 },
    viewerTitle: { flex: 1, color: "#fff", fontFamily: "Cairo_700Bold", fontSize: 14, textAlign: "right" },
    viewerBtn: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(15,23,42,0.88)", borderWidth: 1, borderColor: "rgba(255,255,255,0.22)" },
    viewerActions: { position: "absolute", left: 0, right: 0, flexDirection: "row-reverse", justifyContent: "center", gap: 12, paddingHorizontal: 16 },
    actionBtn: { minWidth: 128, minHeight: 48, borderRadius: 14, paddingHorizontal: 16, flexDirection: "row-reverse", alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "rgba(255,255,255,0.35)" },
    actionBtnSecondary: { backgroundColor: "rgba(15,23,42,0.92)", borderWidth: 1, borderColor: "rgba(255,255,255,0.25)" },
    actionText: { color: "#111827", fontFamily: "Cairo_800ExtraBold", fontSize: 13 },
    actionTextSecondary: { color: "#fff" },
    notice: { position: "absolute", alignSelf: "center", backgroundColor: "rgba(15,23,42,0.94)", borderRadius: 999, paddingHorizontal: 16, paddingVertical: 9 },
    noticeText: { color: "#fff", fontFamily: "Cairo_700Bold", fontSize: 12.5 },
    navBtn: { position: "absolute", top: "48%", width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(15,23,42,0.75)", zIndex: 2 },
  }), [colors, gap, height, insets.bottom, tvMode, width, accentBg, accentFg]);

  const showNotice = (text: string) => {
    setNotice(text);
    setTimeout(() => setNotice(""), 2600);
  };

  const downloadToCache = async (item: AnimeWallpaperItem) => {
    const extMatch = item.url.match(/\.(jpe?g|png|webp)(?:[?#]|$)/i);
    const ext = (extMatch?.[1] || "jpg").toLowerCase().replace("jpeg", "jpg");
    const safeTitle = title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 48) || "anime";
    const dest = `${FileSystem.cacheDirectory}nova-wallpaper-${safeTitle}-${Date.now()}.${ext}`;
    const result = await FileSystem.downloadAsync(item.url, dest);
    if (!result?.uri || result.status < 200 || result.status >= 300) throw new Error("download_failed");
    return result.uri;
  };

  const saveSelected = async () => {
    if (!selected || busy) return;
    setBusy("save");
    try {
      const uri = await downloadToCache(selected);
      const permission = await MediaLibrary.requestPermissionsAsync(true);
      if (permission.status !== "granted" && Platform.OS !== "android") throw new Error("permission");
      await MediaLibrary.saveToLibraryAsync(uri);
      showNotice("حُفظت الخلفية في المعرض");
    } catch {
      showNotice("تعذر حفظ الخلفية، جرّب المشاركة");
    } finally {
      setBusy(null);
    }
  };

  const shareSelected = async () => {
    if (!selected || busy) return;
    setBusy("share");
    try {
      await Share.share({ title, message: `${title}\n${selected.url}`, url: selected.url });
    } catch {
      showNotice("تعذرت المشاركة الآن");
    } finally {
      setBusy(null);
    }
  };

  const move = (delta: number) => {
    if (selectedIndex == null || items.length < 2) return;
    setSelectedIndex((selectedIndex + delta + items.length) % items.length);
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={selected ? () => setSelectedIndex(null) : onClose}>
      <View style={[styles.root, { paddingTop: Math.max(insets.top, 14) }]}>
        <View style={styles.header}>
          <Pressable onPress={onClose} focusable={tvMode} hasTVPreferredFocus={tvMode} accessibilityLabel="إغلاق الخلفيات" style={({ focused }) => [styles.iconBtn, tvMode && tvFocusStyle(focused)]}>
            <Ionicons name="arrow-forward" size={21} color={colors.textPrimary} />
          </Pressable>
          <View style={styles.headerText}>
            <Text style={styles.title} numberOfLines={1}>خلفيات الأنمي</Text>
            <Text style={styles.subtitle} numberOfLines={1}>{title}</Text>
          </View>
          <View style={styles.countBadge}><Text style={styles.countText}>{items.length}</Text></View>
        </View>

        {loading ? (
          <View style={styles.state}>
            <ActivityIndicator size="large" color={colors.textPrimary} />
            <Text style={styles.stateText}>جارٍ جلب خلفيات هذا العمل...</Text>
          </View>
        ) : error || items.length === 0 ? (
          <View style={styles.state}>
            <Ionicons name="images-outline" size={46} color={colors.textMuted} />
            <Text style={styles.stateText}>لا خلفيات متاحة لهذا العمل حالياً من المصادر الرسمية.</Text>
            <Pressable onPress={onRetry} focusable={tvMode} style={({ focused }) => [styles.retryBtn, tvMode && tvFocusStyle(focused)]}>
              <Text style={styles.retryText}>إعادة المحاولة</Text>
            </Pressable>
          </View>
        ) : (
          <FlatList
            ref={listRef}
            key={`wallpapers-${columns}`}
            style={styles.list}
            data={items}
            keyExtractor={(item) => item.id}
            numColumns={columns}
            columnWrapperStyle={styles.row}
            contentContainerStyle={styles.grid}
            showsVerticalScrollIndicator={false}
            scrollEnabled
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            getItemLayout={(_, rowIndex) => {
              // numColumns: VirtualizedList indexes rows, not items.
              const rowHeight = cardHeight + gap;
              return { length: rowHeight, offset: rowHeight * rowIndex, index: rowIndex };
            }}
            onScrollToIndexFailed={({ index: row }) => {
              listRef.current?.scrollToOffset({ offset: Math.max(0, row * (cardHeight + gap)), animated: true });
            }}
            onViewableItemsChanged={focusScroll.onViewableItemsChanged}
            viewabilityConfig={focusScroll.viewabilityConfig}
            initialNumToRender={12}
            maxToRenderPerBatch={9}
            windowSize={7}
            renderItem={({ item, index }) => (
              <Pressable
                {...posterGridFocus.getProps(index, items.length, columns)}
                onPress={() => setSelectedIndex(index)}
                onFocus={() => {
                  if (!tvMode) return;
                  focusScroll.scrollToFocusedIndex(index);
                }}
                focusable={tvMode}
                accessibilityLabel={item.title || "فتح الخلفية"}
                style={({ focused, pressed }) => [styles.card, { width: cardWidth, height: cardHeight }, pressed && { opacity: 0.85, transform: [{ scale: 0.985 }] }, tvMode && tvFocusStyle(focused)]}
              >
                <Image source={{ uri: item.thumbUrl || item.url }} style={styles.cardImage} resizeMode="cover" fadeDuration={220} />
                <View pointerEvents="none" style={styles.expand}><Ionicons name="expand-outline" size={14} color="#fff" /></View>
              </Pressable>
            )}
          />
        )}
      </View>

      <Modal visible={Boolean(selected)} transparent animationType="fade" onRequestClose={() => setSelectedIndex(null)}>
        {selected ? (
          <View style={styles.viewer}>
            <View style={[styles.viewerTop, { paddingTop: Math.max(insets.top, 14) }]}>
              <Pressable onPress={() => setSelectedIndex(null)} focusable={tvMode} hasTVPreferredFocus={tvMode} accessibilityLabel="إغلاق الصورة" style={({ focused }) => [styles.viewerBtn, tvMode && tvFocusStyle(focused)]}>
                <Ionicons name="close" size={23} color="#fff" />
              </Pressable>
              <Text style={styles.viewerTitle} numberOfLines={2}>{selected.title || title}{selected.source ? ` · ${selected.source}` : ""}</Text>
            </View>
            <Image key={selected.id} source={{ uri: selected.url }} style={styles.viewerImage} resizeMode="contain" fadeDuration={260} />
            {items.length > 1 ? (
              <>
                <Pressable onPress={() => move(1)} focusable={tvMode} accessibilityLabel="الصورة التالية" style={({ focused }) => [styles.navBtn, { left: 12 }, tvMode && tvFocusStyle(focused)]}>
                  <Ionicons name="chevron-back" size={24} color="#fff" />
                </Pressable>
                <Pressable onPress={() => move(-1)} focusable={tvMode} accessibilityLabel="الصورة السابقة" style={({ focused }) => [styles.navBtn, { right: 12 }, tvMode && tvFocusStyle(focused)]}>
                  <Ionicons name="chevron-forward" size={24} color="#fff" />
                </Pressable>
              </>
            ) : null}
            <View style={[styles.viewerActions, { bottom: Math.max(insets.bottom, 18) }]}>
              <Pressable onPress={() => void saveSelected()} disabled={Boolean(busy)} focusable={tvMode} style={({ focused }) => [styles.actionBtn, tvMode && tvFocusStyle(focused), busy && { opacity: 0.65 }]}>
                {busy === "save" ? <ActivityIndicator color="#111827" /> : <Ionicons name="download-outline" size={19} color="#111827" />}
                <Text style={styles.actionText}>حفظ في المعرض</Text>
              </Pressable>
              <Pressable onPress={() => void shareSelected()} disabled={Boolean(busy)} focusable={tvMode} style={({ focused }) => [styles.actionBtn, styles.actionBtnSecondary, tvMode && tvFocusStyle(focused), busy && { opacity: 0.65 }]}>
                {busy === "share" ? <ActivityIndicator color="#fff" /> : <Ionicons name="share-social-outline" size={19} color="#fff" />}
                <Text style={[styles.actionText, styles.actionTextSecondary]}>مشاركة</Text>
              </Pressable>
            </View>
            {notice ? <View style={[styles.notice, { bottom: Math.max(insets.bottom, 18) + 64 }]}><Text style={styles.noticeText}>{notice}</Text></View> : null}
          </View>
        ) : null}
      </Modal>
    </Modal>
  );
}
