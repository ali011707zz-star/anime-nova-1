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
import Video, { type VideoRef } from "react-native-video";
import * as FileSystem from "expo-file-system";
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
  const videoRef = useRef<VideoRef>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<"audio" | "video">("audio");
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playError, setPlayError] = useState(false);
  // Smart anti-stutter: audio (~3.6MB) downloads fully to a small phone
  // cache first, then plays locally with zero network stalls. Video starts
  // from the growing local file only after a safe fraction is down, where
  // "safe" is computed from the measured download speed vs the file's
  // bitrate, so playback cannot catch up with the download frontier.
  const [localUri, setLocalUri] = useState<string | null>(null);
  const [dl, setDl] = useState<{ pct: number; mbps: number; done: boolean } | null>(null);
  const dlRef = useRef<FileSystem.DownloadResumable | null>(null);
  const dlTokenRef = useRef(0);
  const startedRef = useRef(false);

  const selected = useMemo(
    () => items.find((item) => item.id === selectedId) || null,
    [items, selectedId],
  );
  // Phone video uses the lighter <=720p encode when the catalog has one;
  // TV keeps the HD encode. Audio is always the default, lightest path.
  const videoUrl = selected ? (tvMode ? selected.videoUrlHd || selected.videoUrl : selected.videoUrl || selected.videoUrlHd) : null;
  const mediaUrl = localUri;
  const [buffering, setBuffering] = useState(false);
  const resumeAtRef = useRef(0);
  // White/light accent readable in both themes: white surface + dark ink
  // on dark themes, dark surface + white ink on the white theme.
  const bgLum = (() => { const h = colors.background.replace("#", ""); const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16); return Number.isFinite(n) ? (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 : 0; })();
  const accentBg = bgLum > 0.5 ? "#202127" : "#FFFFFF";
  const accentFg = bgLum > 0.5 ? "#FFFFFF" : "#111827";

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") setPlaying(false);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!visible) {
      dlTokenRef.current += 1;
      void dlRef.current?.pauseAsync().catch(() => {});
      dlRef.current = null;
      setLocalUri(null);
      setDl(null);
      setSelectedId(null);
      setPlaying(false);
      setPosition(0);
      setDuration(0);
      setMode("audio");
    }
  }, [visible]);

  const pruneCache = async (keepUri: string) => {
    try {
      const dir = `${FileSystem.cacheDirectory}ost-cache/`;
      const names = await FileSystem.readDirectoryAsync(dir).catch(() => [] as string[]);
      const infos: { uri: string; size: number; mtime: number }[] = [];
      for (const name of names) {
        const uri = dir + name;
        const info: any = await FileSystem.getInfoAsync(uri, { size: true }).catch(() => null);
        if (info?.exists) infos.push({ uri, size: info.size || 0, mtime: info.modificationTime || 0 });
      }
      let total = infos.reduce((sum, f) => sum + f.size, 0);
      infos.sort((a, b) => a.mtime - b.mtime);
      for (const f of infos) {
        if (total <= 120 * 1024 * 1024) break;
        if (f.uri === keepUri) continue;
        await FileSystem.deleteAsync(f.uri, { idempotent: true }).catch(() => {});
        total -= f.size;
      }
    } catch { /* cache hygiene only */ }
  };

  const startDownload = async (item: AnimeOstItem, nextMode: "audio" | "video") => {
    const url = nextMode === "video"
      ? (tvMode ? item.videoUrlHd || item.videoUrl : item.videoUrl || item.videoUrlHd)
      : item.audioUrl || item.videoUrl;
    if (!url) { setPlayError(true); return; }
    const expected = nextMode === "video"
      ? (tvMode ? item.videoSizeHd || item.videoSize : item.videoSize || item.videoSizeHd)
      : item.audioSize;
    const token = ++dlTokenRef.current;
    void dlRef.current?.pauseAsync().catch(() => {});
    dlRef.current = null;
    startedRef.current = false;
    setLocalUri(null);
    setDl({ pct: 0, mbps: 0, done: false });
    const base = (url.split("/").pop() || "ost").replace(/[^A-Za-z0-9._-]/g, "_");
    const dir = `${FileSystem.cacheDirectory}ost-cache/`;
    const dest = dir + base;
    try {
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
      const info: any = await FileSystem.getInfoAsync(dest, { size: true }).catch(() => null);
      if (info?.exists && info.size > 100000 && (!expected || info.size >= expected * 0.99)) {
        if (token !== dlTokenRef.current) return;
        setDl({ pct: 100, mbps: 0, done: true });
        startedRef.current = true;
        setLocalUri(dest);
        return;
      }
      if (info?.exists) await FileSystem.deleteAsync(dest, { idempotent: true }).catch(() => {});
      const t0 = Date.now();
      let lastBytes = 0;
      let lastAt = t0;
      let ema = 0;
      const resumable = FileSystem.createDownloadResumable(url, dest, {}, (progress) => {
        if (token !== dlTokenRef.current) return;
        const written = progress.totalBytesWritten || 0;
        const total = progress.totalBytesExpectedToWrite > 0 ? progress.totalBytesExpectedToWrite : expected || 0;
        const now = Date.now();
        if (now - lastAt >= 400 && written > lastBytes) {
          const inst = ((written - lastBytes) * 8) / ((now - lastAt) / 1000) / 1e6;
          ema = ema ? ema * 0.6 + inst * 0.4 : inst;
          lastBytes = written;
          lastAt = now;
        }
        const pct = total > 0 ? Math.min(100, (written / total) * 100) : 0;
        setDl({ pct, mbps: ema, done: false });
        if (nextMode === "video" && !startedRef.current && total > 0 && ema > 0) {
          // Theme ~90s: bitrate Mbps = size*8/90/1e6. Start only when the
          // downloaded frontier stays ahead of playback until completion.
          const bitrate = (total * 8) / 90 / 1e6;
          const needed = ema >= bitrate ? 0.2 : Math.min(0.95, 1 - ema / bitrate + 0.12);
          if (pct / 100 >= needed) {
            startedRef.current = true;
            setLocalUri(dest);
          }
        }
      });
      dlRef.current = resumable;
      const result = await resumable.downloadAsync();
      if (token !== dlTokenRef.current) return;
      if (!result?.uri) throw new Error("download_failed");
      setDl({ pct: 100, mbps: ema, done: true });
      if (!startedRef.current) {
        startedRef.current = true;
        setLocalUri(result.uri);
      }
      void pruneCache(result.uri);
    } catch {
      if (token !== dlTokenRef.current) return;
      // Last resort: plain streaming as before.
      setDl(null);
      startedRef.current = true;
      setLocalUri(url);
    }
  };

  const choose = (item: AnimeOstItem, nextMode: "audio" | "video") => {
    resumeAtRef.current = 0;
    setSelectedId(item.id);
    setMode(nextMode);
    setPlaying(true);
    setPosition(0);
    setDuration(0);
    setPlayError(false);
    void startDownload(item, nextMode);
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
            {mode === "video" && videoUrl && mediaUrl ? (
              <Video
                ref={videoRef}
                source={{ uri: mediaUrl }}
                style={styles.video}
                paused={!playing || !visible}
                resizeMode="contain"
                controls={false}
                progressUpdateInterval={500}
                preferredForwardBufferDuration={30}
                bufferConfig={{ minBufferMs: 15000, maxBufferMs: 45000, bufferForPlaybackMs: 2500, bufferForPlaybackAfterRebufferMs: 6000 }}
                onBuffer={(event) => setBuffering(Boolean(event.isBuffering))}
                onLoad={(event) => { setDuration(event.duration || 0); if (resumeAtRef.current > 1) videoRef.current?.seek(resumeAtRef.current); }}
                onProgress={(event) => setPosition(event.currentTime || 0)}
                onEnd={() => setPlaying(false)}
                onError={() => { setPlayError(true); setPlaying(false); }}
              />
            ) : (
              <>
                <View style={styles.audioStage}>
                  <Ionicons name="musical-notes" size={42} color={colors.textPrimary} />
                </View>
                {mediaUrl ? <Video
                  ref={videoRef}
                  source={{ uri: mediaUrl }}
                  style={{ width: 1, height: 1, opacity: 0 }}
                  paused={!playing || !visible}
                  controls={false}
                  progressUpdateInterval={500}
                  preferredForwardBufferDuration={15}
                  bufferConfig={{ minBufferMs: 8000, maxBufferMs: 30000, bufferForPlaybackMs: 1500, bufferForPlaybackAfterRebufferMs: 3000 }}
                  onBuffer={(event) => setBuffering(Boolean(event.isBuffering))}
                  onLoad={(event) => { setDuration(event.duration || 0); if (resumeAtRef.current > 1) videoRef.current?.seek(resumeAtRef.current); }}
                  onProgress={(event) => setPosition(event.currentTime || 0)}
                  onEnd={() => setPlaying(false)}
                  onError={() => { setPlayError(true); setPlaying(false); }}
                /> : null}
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
                <Pressable onPress={() => videoRef.current?.seek(Math.max(0, position - 10))} focusable={tvMode} nativeFocusOnly
                  style={({ focused }) => [styles.smallBtn, tvMode && tvFocusStyle(focused)]}>
                  <Text style={styles.smallBtnText}>-10</Text>
                </Pressable>
                <Pressable onPress={() => setPlaying((value) => !value)} focusable={tvMode} nativeFocusOnly
                  accessibilityLabel={playing ? "إيقاف" : "تشغيل"}
                  style={({ focused }) => [styles.playBtn, tvMode && tvFocusStyle(focused)]}>
                  <Ionicons name={playing ? "pause" : "play"} size={25} color={accentFg} />
                </Pressable>
                <Pressable onPress={() => videoRef.current?.seek(Math.min(duration || position + 10, position + 10))} focusable={tvMode} nativeFocusOnly
                  style={({ focused }) => [styles.smallBtn, tvMode && tvFocusStyle(focused)]}>
                  <Text style={styles.smallBtnText}>+10</Text>
                </Pressable>
                {videoUrl && selected.audioUrl ? (
                  <Pressable onPress={() => { resumeAtRef.current = position; const next = mode === "audio" ? "video" : "audio"; setMode(next); setPlaying(true); setPlayError(false); if (selected) void startDownload(selected, next); }}
                    focusable={tvMode} nativeFocusOnly
                    style={({ focused }) => [styles.smallBtn, tvMode && tvFocusStyle(focused)]}>
                    <Ionicons name={mode === "audio" ? "videocam-outline" : "musical-note-outline"} size={16} color={colors.textPrimary} />
                    <Text style={styles.smallBtnText}>{mode === "audio" ? "فيديو" : "صوت"}</Text>
                  </Pressable>
                ) : null}
              </View>
              {dl && !dl.done ? (
                <View>
                  <View style={styles.progressTrack}>
                    <View style={[styles.progressFill, { width: `${Math.round(dl.pct)}%` }]} />
                  </View>
                  <Text style={styles.meta}>
                    {mode === "audio"
                      ? `جارٍ تحميل الصوت كاملاً أولاً ${Math.round(dl.pct)}٪${dl.mbps ? ` · سرعتك ${dl.mbps.toFixed(1)} Mbps` : ""} ثم يشتغل بلا تقطيع`
                      : `جارٍ تحميل الفيديو ${Math.round(dl.pct)}٪${dl.mbps ? ` · سرعتك ${dl.mbps.toFixed(1)} Mbps` : ""} ويبدأ وحده عند نسبة آمنة لسرعتك`}
                  </Text>
                </View>
              ) : null}
              {buffering && playing ? <Text style={styles.meta}>جارٍ التخزين المؤقت… إن استمر التقطيع فالصوت أخف بكثير على شبكتك.</Text> : null}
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
