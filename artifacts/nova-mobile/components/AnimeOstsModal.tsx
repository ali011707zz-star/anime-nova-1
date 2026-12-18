import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  I18nManager,
  Linking,
  Modal,
  AppState,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useVideoPlayer, VideoView } from "expo-video";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { TvPressable as Pressable, tvFocusStyle, useTvMetrics } from "@/utils/tv";

export type AnimeOstItem = {
  id: string;
  type: "OP" | "ED";
  sequence: number;
  title: string;
  artists?: string[];
  episodes?: string;
  version?: number | null;
  audioUrl?: string | null;
  videoUrl?: string | null;
  videoUrlHd?: string | null;
  resolution?: number | null;
  resolutionHd?: number | null;
  audioSize?: number | null;
  videoSize?: number | null;
  videoSizeHd?: number | null;
  source?: string;
};

type Props = {
  visible: boolean;
  title: string;
  items: AnimeOstItem[];
  loading: boolean;
  error: boolean;
  sourceUrl?: string;
  onRetry: () => void;
  onClose: () => void;
};

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function AnimeOstsModal({ visible, title, items, loading, error, sourceUrl, onRetry, onClose }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<"audio" | "video">("audio");
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playError, setPlayError] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const resumeAtRef = useRef(0);
  const playIntentRef = useRef(false);
  // Direct streaming from AnimeThemes with the SAME native player and
  // buffer profile as episode servers (expo-video/Media3 in RiftPlayer),
  // not download-first: audio buffers up to the whole ~90s theme ahead
  // (~3.6MB) while it plays, video keeps the episodes' 45s cushion.
  const player = useVideoPlayer(null, (p) => {
    p.loop = false;
    p.volume = 1;
    p.timeUpdateEventInterval = 0.5;
    // bufferOptions are set right before replace(), never in setup:
    // same native race RiftPlayer avoids on Android.
  });

  const selected = useMemo(
    () => items.find((item) => item.id === selectedId) || null,
    [items, selectedId],
  );
  // Phone video uses the lighter <=720p encode when the catalog has one;
  // TV keeps the HD encode. Audio is always the default, lightest path.
  const videoUrl = selected ? (tvMode ? selected.videoUrlHd || selected.videoUrl : selected.videoUrl || selected.videoUrlHd) : null;
  // White/light accent readable in both themes: white surface + dark ink
  // on dark themes, dark surface + white ink on the white theme.
  const bgLum = (() => { const h = colors.background.replace("#", ""); const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16); return Number.isFinite(n) ? (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 : 0; })();
  const accentBg = bgLum > 0.5 ? "#202127" : "#FFFFFF";
  const accentFg = bgLum > 0.5 ? "#FFFFFF" : "#111827";

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        playIntentRef.current = false;
        try { player.pause(); } catch { /* noop */ }
        setPlaying(false);
      }
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!visible) {
      playIntentRef.current = false;
      try { player.pause(); } catch { /* already released */ }
      setSelectedId(null);
      setPlaying(false);
      setBuffering(false);
      setPosition(0);
      setDuration(0);
      setMode("audio");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  useEffect(() => {
    const subStatus = player.addListener("statusChange", (event: any) => {
      if (event.status === "loading") setBuffering(true);
      if (event.status === "readyToPlay") {
        setBuffering(false);
        const dur = Number((player as any).duration || 0);
        if (Number.isFinite(dur) && dur > 0) setDuration(dur);
        if (resumeAtRef.current > 1) {
          try { player.currentTime = resumeAtRef.current; } catch { /* seek best-effort */ }
          resumeAtRef.current = 0;
        }
        if (playIntentRef.current) { try { player.play(); } catch { /* noop */ } }
      }
      if (event.status === "error") {
        setBuffering(false);
        setPlayError(true);
        setPlaying(false);
        playIntentRef.current = false;
      }
    });
    const subPlaying = player.addListener("playingChange", (event: any) => {
      setPlaying(Boolean(event.isPlaying));
      if (event.isPlaying) setBuffering(false);
    });
    const subTime = player.addListener("timeUpdate", (event: any) => {
      const pos = Number(event.currentTime || 0);
      if (Number.isFinite(pos)) setPosition(pos);
      const dur = Number((player as any).duration || 0);
      if (Number.isFinite(dur) && dur > 0) setDuration(dur);
    });
    const subEnd = player.addListener("playToEnd", () => {
      setPlaying(false);
      playIntentRef.current = false;
    });
    return () => { subStatus.remove(); subPlaying.remove(); subTime.remove(); subEnd.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadDirect = (item: AnimeOstItem, nextMode: "audio" | "video", resumeAt = 0) => {
    const url = nextMode === "video"
      ? (tvMode ? item.videoUrlHd || item.videoUrl : item.videoUrl || item.videoUrlHd)
      : item.audioUrl || item.videoUrl;
    if (!url) { setPlayError(true); return; }
    resumeAtRef.current = resumeAt;
    playIntentRef.current = true;
    setBuffering(true);
    setPlayError(false);
    try {
      // Episodes' profile (hybridStreamLogic.getHybridBufferProfile):
      // 45s forward cushion, waits to minimize stalling, 2.5s to start.
      // Audio is a ~90s / ~3.6MB theme, so buffering the whole song
      // ahead while it streams costs little and rides out network dips.
      player.bufferOptions = nextMode === "audio"
        ? { preferredForwardBufferDuration: 90, waitsToMinimizeStalling: true, minBufferForPlayback: 4 }
        : { preferredForwardBufferDuration: 45, waitsToMinimizeStalling: true, minBufferForPlayback: 2.5 };
      player.replace({
        uri: url,
        contentType: "progressive",
        headers: { Referer: "https://animethemes.moe/" },
        useCaching: true,
      });
      player.play();
    } catch {
      setBuffering(false);
      setPlayError(true);
    }
  };

  const choose = (item: AnimeOstItem, nextMode: "audio" | "video") => {
    setSelectedId(item.id);
    setMode(nextMode);
    setPlaying(true);
    setPosition(0);
    setDuration(0);
    loadDirect(item, nextMode, 0);
  };

  const togglePlay = () => {
    if (playing) {
      playIntentRef.current = false;
      try { player.pause(); } catch { /* noop */ }
      setPlaying(false);
    } else {
      playIntentRef.current = true;
      try { player.play(); } catch { /* noop */ }
      setPlaying(true);
    }
  };

  const seekBy = (delta: number) => {
    const target = Math.max(0, Math.min(duration || position + delta, position + delta));
    try { player.currentTime = target; } catch { /* noop */ }
    setPosition(target);
  };

  const styles = useMemo(() => StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.background, paddingTop: insets.top + 8 },
    header: { paddingHorizontal: 16, paddingBottom: 12, flexDirection: ROW_RTL, alignItems: "center", gap: 12 },
    headerText: { flex: 1, alignItems: "flex-end" },
    title: { color: colors.textPrimary, fontFamily: "Cairo_800ExtraBold", fontSize: tvMode ? 24 : 19, textAlign: "right" },
    subtitle: { color: colors.textSecondary, fontFamily: "Cairo_600SemiBold", fontSize: 12, textAlign: "right", marginTop: 2 },
    countBadge: { backgroundColor: accentBg, borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    countText: { color: accentFg, fontFamily: "Cairo_800ExtraBold", fontSize: 12 },
    iconBtn: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
    player: { marginHorizontal: 16, marginBottom: 14, borderRadius: 18, overflow: "hidden", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
    video: { width: "100%", height: Math.min(width * 0.5625, tvMode ? 420 : 240), backgroundColor: "#000" },
    audioStage: { height: 92, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceElevated },
    playerBody: { padding: 14, gap: 10 },
    songTitle: { color: colors.textPrimary, fontFamily: "Cairo_800ExtraBold", fontSize: 16, textAlign: "right" },
    meta: { color: colors.textSecondary, fontFamily: "Cairo_600SemiBold", fontSize: 12, textAlign: "right" },
    progressTrack: { height: 6, borderRadius: 999, backgroundColor: colors.border, overflow: "hidden", flexDirection: ROW_RTL },
    progressFill: { height: "100%", backgroundColor: accentBg, borderRadius: 999 },
    controls: { flexDirection: ROW_RTL, alignItems: "center", justifyContent: "space-between", gap: 10 },
    playBtn: { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center", backgroundColor: accentBg, borderWidth: 1, borderColor: colors.border },
    smallBtn: { minHeight: 40, paddingHorizontal: 12, borderRadius: 999, alignItems: "center", justifyContent: "center", backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, flexDirection: ROW_RTL, gap: 6 },
    smallBtnText: { color: colors.textPrimary, fontFamily: "Cairo_700Bold", fontSize: 12 },
    listRoot: { flex: 1, minHeight: 0 },
    list: { paddingHorizontal: 16, paddingBottom: Math.max(insets.bottom, 18), gap: 10 },
    section: { color: colors.textPrimary, fontFamily: "Cairo_800ExtraBold", fontSize: 16, textAlign: "right", marginTop: 8, marginBottom: 2 },
    row: { borderRadius: 16, padding: 13, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, flexDirection: ROW_RTL, alignItems: "center", gap: 12 },
    rowActive: { borderColor: colors.textPrimary, borderWidth: 1.5 },
    badge: { minWidth: 54, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 999, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border, alignItems: "center" },
    badgeText: { color: colors.textPrimary, fontFamily: "Cairo_800ExtraBold", fontSize: 12 },
    rowText: { flex: 1, alignItems: "flex-end", gap: 2 },
    footer: { paddingHorizontal: 16, paddingBottom: Math.max(insets.bottom, 14), alignItems: "center" },
    attribution: { color: colors.textSecondary, fontFamily: "Cairo_600SemiBold", fontSize: 12, textAlign: "center" },
    center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 },
  }), [colors, insets.bottom, insets.top, tvMode, width, accentBg, accentFg]);

  const sections = [
    { key: "OP", label: "شارات البداية", data: items.filter((i) => i.type === "OP") },
    { key: "ED", label: "شارات النهاية", data: items.filter((i) => i.type === "ED") },
  ].filter((section) => section.data.length > 0);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        <View style={styles.header}>
          <Pressable onPress={onClose} focusable={tvMode} nativeFocusOnly accessibilityLabel="رجوع"
            style={({ focused }) => [styles.iconBtn, tvMode && tvFocusStyle(focused)]}>
            <Ionicons name="arrow-forward" size={21} color={colors.textPrimary} />
          </Pressable>
          <View style={styles.headerText}>
            <Text style={styles.title}>أوستات الأنمي</Text>
            <Text style={styles.subtitle} numberOfLines={1}>{title}</Text>
          </View>
          <View style={styles.countBadge}><Text style={styles.countText}>{items.length}</Text></View>
        </View>

        {selected ? (
          <View style={styles.player}>
            {mode === "video" && videoUrl ? (
              <VideoView
                player={player}
                style={styles.video}
                contentFit="contain"
                nativeControls={false}
              />
            ) : (
              <>
                <View style={styles.audioStage}>
                  <Ionicons name="musical-notes" size={42} color={colors.textPrimary} />
                </View>
                <VideoView
                  player={player}
                  style={{ width: 1, height: 1, opacity: 0 }}
                  nativeControls={false}
                />
              </>
            )}
            <View style={styles.playerBody}>
              <Text style={styles.songTitle} numberOfLines={2}>{selected.title}</Text>
              <Text style={styles.meta}>
                {[selected.artists?.join("، "), selected.episodes ? `الحلقات ${selected.episodes}` : "", mode === "video" && (tvMode ? selected.resolutionHd || selected.resolution : selected.resolution) ? `${tvMode ? selected.resolutionHd || selected.resolution : selected.resolution}p` : ""].filter(Boolean).join(" · ")}
              </Text>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${duration > 0 ? Math.min(100, (position / duration) * 100) : 0}%` }]} />
              </View>
              <View style={styles.controls}>
                <Text style={styles.meta}>{formatTime(position)} / {formatTime(duration)}</Text>
                <Pressable onPress={() => seekBy(-10)} focusable={tvMode} nativeFocusOnly
                  style={({ focused }) => [styles.smallBtn, tvMode && tvFocusStyle(focused)]}>
                  <Text style={styles.smallBtnText}>-10</Text>
                </Pressable>
                <Pressable onPress={togglePlay} focusable={tvMode} nativeFocusOnly
                  accessibilityLabel={playing ? "إيقاف" : "تشغيل"}
                  style={({ focused }) => [styles.playBtn, tvMode && tvFocusStyle(focused)]}>
                  <Ionicons name={playing ? "pause" : "play"} size={25} color={accentFg} />
                </Pressable>
                <Pressable onPress={() => seekBy(10)} focusable={tvMode} nativeFocusOnly
                  style={({ focused }) => [styles.smallBtn, tvMode && tvFocusStyle(focused)]}>
                  <Text style={styles.smallBtnText}>+10</Text>
                </Pressable>
                {videoUrl && selected.audioUrl ? (
                  <Pressable onPress={() => { const next = mode === "audio" ? "video" : "audio"; setMode(next); setPlaying(true); if (selected) loadDirect(selected, next, position); }}
                    focusable={tvMode} nativeFocusOnly
                    style={({ focused }) => [styles.smallBtn, tvMode && tvFocusStyle(focused)]}>
                    <Ionicons name={mode === "audio" ? "videocam-outline" : "musical-note-outline"} size={16} color={colors.textPrimary} />
                    <Text style={styles.smallBtnText}>{mode === "audio" ? "فيديو" : "صوت"}</Text>
                  </Pressable>
                ) : null}
              </View>
              {buffering && playing ? <Text style={styles.meta}>جارٍ التخزين المؤقت من المصدر مباشرة… إن استمر التقطيع فالصوت أخف بكثير على شبكتك.</Text> : null}
              {playError ? <Text style={styles.meta}>تعذر تشغيل هذا المقطع الآن، جرّب الصوت أو الفيديو أو مقطعاً آخر.</Text> : null}
            </View>
          </View>
        ) : null}

        {loading && items.length === 0 ? (
          <View style={styles.center}><ActivityIndicator size="large" color={colors.textPrimary} /></View>
        ) : error && items.length === 0 ? (
          <View style={styles.center}>
            <Text style={styles.songTitle}>تعذر جلب الأوستات الآن</Text>
            <Pressable onPress={onRetry} focusable={tvMode} nativeFocusOnly
              style={({ focused }) => [styles.smallBtn, tvMode && tvFocusStyle(focused)]}>
              <Text style={styles.smallBtnText}>إعادة المحاولة</Text>
            </Pressable>
          </View>
        ) : items.length === 0 ? (
          <View style={styles.center}><Text style={styles.songTitle}>لا شارات متاحة لهذا العمل بعد</Text></View>
        ) : (
          <FlatList
            style={styles.listRoot}
            scrollEnabled
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            data={sections}
            keyExtractor={(section) => section.key}
            contentContainerStyle={styles.list}
            renderItem={({ item: section }) => (
              <View>
                <Text style={styles.section}>{section.label}</Text>
                {section.data.map((item) => (
                  <Pressable
                    key={item.id}
                    onPress={() => choose(item, "audio")}
                    focusable={tvMode}
                    nativeFocusOnly
                    accessibilityLabel={`${item.type}${item.sequence} ${item.title}`}
                    style={({ focused }) => [styles.row, selected?.id === item.id && styles.rowActive, tvMode && tvFocusStyle(focused)]}
                  >
                    <View style={styles.badge}><Text style={styles.badgeText}>{item.type}{item.sequence || ""}</Text></View>
                    <View style={styles.rowText}>
                      <Text style={styles.songTitle} numberOfLines={2}>{item.title}</Text>
                      <Text style={styles.meta} numberOfLines={2}>
                        {[item.artists?.join("، "), item.episodes ? `الحلقات ${item.episodes}` : ""].filter(Boolean).join(" · ")}
                      </Text>
                    </View>
                    {item.videoUrl ? (
                      <Pressable onPress={() => choose(item, "video")} focusable={tvMode} nativeFocusOnly
                        accessibilityLabel="مشاهدة الشارة"
                        style={({ focused }) => [styles.smallBtn, tvMode && tvFocusStyle(focused)]}>
                        <Ionicons name="videocam-outline" size={17} color={colors.textPrimary} />
                      </Pressable>
                    ) : null}
                    <Ionicons name={selected?.id === item.id && playing ? "pause-circle" : "play-circle"} size={30} color={accentBg} />
                  </Pressable>
                ))}
              </View>
            )}
          />
        )}

        <View style={styles.footer}>
          <Pressable
            onPress={() => { if (sourceUrl) void Linking.openURL(sourceUrl); }}
            focusable={tvMode}
            nativeFocusOnly
            style={({ focused }) => [tvMode && tvFocusStyle(focused)]}
          >
            <Text style={styles.attribution}>الشارات من AnimeThemes · اضغط لزيارة المصدر</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}
