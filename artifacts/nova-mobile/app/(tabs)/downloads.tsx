import React, { useState, useCallback, useEffect, useRef, useMemo } from "react";
import {
  View, Text, StyleSheet, ScrollView, TextInput, BackHandler, useWindowDimensions,
  Image, Alert, Linking, Platform, Modal, I18nManager,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import {
  DownloadedMangaChapter,
  ActiveMangaDownload,
  getDownloadedMangaChapters,
  deleteDownloadedMangaChapter,
  clearAllMangaDownloads,
  subscribeMangaDownloads,
  getActiveMangaDownloadsSnapshot,
} from "@/utils/mangaDownloadManager";
import {
  getDownloads, reconcileDiskDownloads, resolveExistingFileUri, deleteDownload, clearAllDownloads,
  formatFileSize, DownloadItem, ActiveDownload,
  subscribeActiveDownloads, getActiveDownloadsSnapshot, cancelActiveDownload,
  pauseActiveDownload, resumeActiveDownload,
  saveDownloadToGallery, GalleryPermissionError,
} from "@/utils/downloadManager";
import { RiftPlayer, PlayerSource } from "@/components/RiftPlayer";
import { useApp } from "@/context/AppContext";
import { MIN_VALID_VIDEO_BYTES } from "@/utils/downloadIntegrityLogic.mjs";
import { isPlaylistPath } from "@/utils/gallerySaveLogic.mjs";
import {
  FOLDER_FILTER_ALL,
  FOLDER_FILTER_UNCATEGORIZED,
  FOLDER_COLORS,
  emptyDownloadFoldersState,
  createDownloadFolder,
  renameDownloadFolder,
  deleteDownloadFolder,
  assignGroupToFolder,
  getFolderForGroup,
  filterDownloadGroupsByFolder,
  countGroupsPerFolder,
  type DownloadFolder,
  type DownloadFoldersState,
} from "@/utils/downloadFoldersLogic.mjs";
import { loadDownloadFolders, saveDownloadFolders } from "@/utils/downloadFoldersStorage";
import { buildDownloadGroups } from "@/utils/downloadGroupingLogic.mjs";
import * as FileSystem from "expo-file-system";
import { setTvFullScreenOverlayActive, tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { useColors } from "@/hooks/useColors";
import { resetChromeVisibility } from "@/utils/chromeScrollVisibility";
import type { ThemePalette } from "@/constants/colors";

const ROW_RTL = (I18nManager && I18nManager.isRTL) ? "row" : "row-reverse";

function useDownloadsTheme() {
  const colors = useColors();
  const s = useMemo(() => createDownloadStyles(colors), [colors]);
  return { colors, s };
}

interface DownloadGroup {
  key: string;
  legacyKeys?: string[];
  animeId: number;
  title: string;
  cover: string;
  items: DownloadItem[];
  totalSize: number;
  lastDownloadedAt: number;
}

function DownloadCoverImage({
  uri,
  animeId,
  style,
  fallbackStyle,
  iconSize = 22,
  iconColor,
}: {
  uri?: string;
  animeId?: number;
  style: any;
  fallbackStyle?: any;
  iconSize?: number;
  iconColor: string;
}) {
  const candidates = useMemo(() => {
    const vals = [
      uri ? String(uri).trim() : "",
      animeId && animeId > 0 ? `https://img.anili.st/media/${animeId}` : "",
    ];
    return [...new Set(vals.filter(Boolean))];
  }, [uri, animeId]);
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    setIdx(0);
  }, [candidates.join("|")]);

  const activeUri = candidates[idx];
  if (!activeUri) {
    return (
      <View style={[style, fallbackStyle]}>
        <Ionicons name="film" size={iconSize} color={iconColor} />
      </View>
    );
  }
  return (
    <Image
      source={{ uri: activeUri }}
      style={style}
      resizeMode="cover"
      fadeDuration={0}
      resizeMethod="resize"
      onError={() => {
        if (idx < candidates.length - 1) setIdx(idx + 1);
        else setIdx(candidates.length);
      }}
    />
  );
}

function downloadedDateLabel(timestamp: number): string {
  const days = Math.floor(Math.max(0, Date.now() - timestamp) / 86_400_000);
  if (days === 0) return "اليوم";
  if (days === 1) return "أمس";
  if (days < 7) return `قبل ${days} أيام`;
  return new Date(timestamp).toLocaleDateString("ar-SA");
}

// ── Active Download Card ──────────────────────────────────────────────────

function ActiveDownloadCard({
  item,
  onCancel,
  onPause,
  onResume,
}: {
  item: ActiveDownload;
  onCancel: () => void;
  onPause: () => void;
  onResume: () => void;
}) {
  const { colors, s } = useDownloadsTheme();
  const { tv: tvMode } = useTvMetrics();
  const isPaused = item.status === "paused";
  const isError = item.status === "error";
  const isQueued = Boolean(item.queued) && item.status === "downloading";
  const hasValidTotal = item.totalBytes >= 256 * 1024;
  const hasRealProgress = hasValidTotal || (item.segmentsTotal != null && item.segmentsTotal > 0 && (item.segmentsDone || 0) > 0);
  const isPreparing = !isError && !isPaused && !isQueued && !hasRealProgress && item.bytesWritten < 256 * 1024;
  const pct = hasRealProgress ? Math.round(item.progress * 100) : 0;
  const canPause = item.pauseSupported !== false;

  return (
    <View style={[s.activeCard, tvMode && s.tvActiveCard, isError && s.activeCardError]}>
      {/* Pause/resume + cancel controls. Pausing keeps the partial file. */}
      <View style={s.activeActions}>
        <Pressable onPress={onCancel} hitSlop={8} focusable={tvMode}
          style={({ focused }) => [s.activeAction, s.activeCancel, tvMode && tvFocusStyle(focused)]}>
          <Ionicons name="close" size={18} color={colors.textMuted} />
        </Pressable>
        {(canPause || isError) && (
          <Pressable
            onPress={isPaused || isError ? onResume : onPause}
            hitSlop={8}
            focusable={tvMode}
            style={({ focused }) => [s.activeAction, (isPaused || isError) && s.activeActionResume, tvMode && tvFocusStyle(focused)]}
            accessibilityLabel={isError ? "إعادة محاولة التنزيل" : isPaused ? "استئناف التنزيل" : "إيقاف التنزيل مؤقتاً"}
          >
            <Ionicons
              name={isError ? "refresh" : isPaused ? "play" : "pause"}
              size={18}
              color={isPaused || isError ? colors.accent : colors.textSecondary}
            />
          </Pressable>
        )}
      </View>

      {/* Info + progress */}
      <View style={s.activeInfo}>
        <View style={s.activeHeading}>
          <View style={{ flex: 1 }}>
            <Text style={s.activeTitle} numberOfLines={1}>{item.title}</Text>
            <Text style={s.activeEp} numberOfLines={1}>
              الحلقة {item.ep} · {item.quality || "جودة غير محددة"}{hasValidTotal ? ` · ${formatFileSize(item.totalBytes)}` : item.bytesWritten >= 256 * 1024 ? ` · ${formatFileSize(item.bytesWritten)}` : ""}
            </Text>
          </View>
          {/* Percentage badge */}
          <View style={[s.activePctBadge, isError && s.activePctBadgeError]}>
            <Text style={[s.activePctText, isError && { color: colors.destructive }]}>
              {isError
                ? "خطأ"
                : isPaused
                  ? "متوقف"
                  : isQueued
                    ? "بالانتظار"
                    : hasRealProgress
                      ? `${Math.max(1, pct)}%`
                      : item.bytesWritten >= 256 * 1024
                        ? formatFileSize(item.bytesWritten)
                        : "تجهيز"}
            </Text>
          </View>
        </View>

        {/* Progress bar */}
        <View style={s.progressTrack}>
          <View style={[
            s.progressFill,
            { width: `${isError ? 100 : isPreparing ? 4 : Math.max(isPaused ? pct : 2, pct)}%` as any },
            isError && { backgroundColor: colors.destructive },
          ]} />
        </View>

        <View style={s.activeProgressMeta}>
          <Text style={s.activeStatus} numberOfLines={1}>
            {isQueued
              ? "في قائمة الانتظار..."
              : item.hlsDirect && item.segmentsTotal
                ? `${item.bytesWritten > 0 ? `${formatFileSize(item.bytesWritten)}${item.totalBytes > 0 ? ` من ~${formatFileSize(item.totalBytes)}` : ""} · ` : ""}مقطع ${item.segmentsDone || 0}/${item.segmentsTotal}`
                : hasValidTotal
                  ? `${formatFileSize(item.bytesWritten)} من ${formatFileSize(item.totalBytes)}`
                  : item.bytesWritten >= 256 * 1024
                    ? `تم تنزيل ${formatFileSize(item.bytesWritten)}${isError ? "" : " · جارٍ التنزيل..."}`
                    : isError
                      ? "فشل قبل بدء التحميل"
                      : "جارٍ تجهيز الرابط..."}
          </Text>
          <Text style={s.activeStatus}>
            {isError
              ? "لم يكتمل"
              : isQueued
                ? "انتظار"
                : hasRealProgress
                  ? `${Math.max(1, pct)}%${item.speedBytesPerSec ? ` · ${formatFileSize(item.speedBytesPerSec)}/ث` : ""}`
                  : item.bytesWritten >= 256 * 1024
                    ? "جارٍ..."
                    : "تجهيز"}
          </Text>
        </View>

        <Text style={[s.activeStatus, isError && { color: colors.destructive }]}>
          {isError
            ? `${item.errorMessage || "فشل التنزيل"} — اضغط زر الإعادة للاستئناف من نفس التقدم`
              : item.statusText
              ? item.statusText
              : isPaused
              ? "متوقف مؤقتاً — اضغط ▶ للاستئناف"
                : isQueued
                  ? "بانتظار اكتمال أحد التنزيلات الحالية..."
                  : item.hlsDirect && (hasRealProgress || item.bytesWritten > 0)
                    ? "تحميل مباشر على الهاتف بدون تحويل الخادم..."
                    : item.hlsDirect
                      ? "جارٍ الاتصال بسيرفر الحلقة وجلب البيانات..."
                    : canPause
                      ? "يجري التنزيل في الخلفية..."
                      : "تنزيل نظامي — يستمر حتى بعد إغلاق التطبيق"}
        </Text>
      </View>
      <DownloadCoverImage
        uri={item.cover}
        animeId={item.animeId}
        style={s.activePoster}
        fallbackStyle={s.posterFallback}
        iconSize={20}
        iconColor={colors.accent}
      />
    </View>
  );
}

// ── Completed Download Card ───────────────────────────────────────────────

function DownloadCard({
  item,
  onPlay,
  onDelete,
  onSaveToGallery,
  savingToGallery,
}: {
  item: DownloadItem;
  onPlay: (item: DownloadItem) => void;
  onDelete: (item: DownloadItem) => void;
  onSaveToGallery: (item: DownloadItem) => void;
  savingToGallery: boolean;
}) {
  const { colors, s } = useDownloadsTheme();
  const { tv: tvMode } = useTvMetrics();
  const q = item.quality?.toLowerCase() ?? "";
  const dotColor = q.includes("1080") ? colors.accent : q.includes("720") ? colors.success : colors.textMuted;

  return (
    <View style={[s.card, tvMode && s.tvEpisodeCard, { direction: "rtl" }]}>
      {/* Poster */}
      <Pressable
        onPress={() => onPlay(item)}
        hitSlop={4}
        focusable={tvMode}
        style={({ pressed, focused }) => [
          s.posterWrap,
          tvMode && s.tvEpisodePosterWrap,
          pressed && { opacity: 0.82 },
          tvMode && tvFocusStyle(focused),
        ]}
        accessibilityRole="button"
        accessibilityLabel={`تشغيل ${item.title} الحلقة ${item.ep}`}
        testID={`download-play-poster-${item.id}`}
      >
        <View style={s.posterClip}>
          <DownloadCoverImage
            uri={item.cover}
            animeId={item.animeId}
            style={s.poster}
            fallbackStyle={s.posterFallback}
            iconSize={22}
            iconColor={colors.accent}
          />
          <LinearGradient
            colors={["transparent", "rgba(0,0,0,0.5)"]}
            style={StyleSheet.absoluteFill}
          />
          <View style={s.episodeNumberBadge}>
            <Text style={s.episodeNumberText}>EP {item.ep}</Text>
          </View>
        </View>
      </Pressable>

      {/* Info */}
      <View style={s.cardInfo}>
        <View style={s.episodeTitleRow}>
          <Text style={s.cardDate}>{downloadedDateLabel(item.downloadedAt)}</Text>
          <Text style={s.cardTitle} numberOfLines={1}>الحلقة {item.ep}</Text>
        </View>

        <View style={s.cardBadges}>
          <View style={[s.badge, { borderColor: dotColor + "55" }]}>
            <View style={[s.badgeDot, { backgroundColor: dotColor }]} />
            <Text style={[s.badgeText, { color: dotColor }]}>{item.quality || "—"}</Text>
          </View>
          <View style={s.badge}>
            <Ionicons name="folder-outline" size={9} color={colors.textMuted} />
            <Text style={s.badgeText}>{formatFileSize(item.fileSize)}</Text>
          </View>
          {item.subtitleLocalPath && (
            <View style={[s.badge, { borderColor: colors.success + "40" }]}>
              <Text style={[s.badgeText, { color: colors.success }]}>ترجمة منفصلة</Text>
            </View>
          )}
        </View>

        <View style={s.cardActions}>
          <Pressable
            onPress={() => onPlay(item)}
             focusable={tvMode}
             style={({ pressed, focused }) => [s.playButton, pressed && { opacity: 0.72 }, tvMode && tvFocusStyle(focused)]}
            accessibilityRole="button"
            accessibilityLabel={`تشغيل الحلقة ${item.ep}`}
            testID={`download-play-${item.id}`}
          >
            <Ionicons name="play" size={12} color={colors.buttonText} />
            <Text style={s.playButtonText}>تشغيل الحلقة</Text>
          </Pressable>
          {isPlaylistPath(item.localPath) ? (
            <View style={s.gallerySavedButton}>
              <Ionicons name="list-outline" size={12} color={colors.textMuted} />
              <Text style={s.gallerySavedText}>قائمة تشغيل — لا تُحفظ بالمعرض</Text>
            </View>
          ) : item.gallerySavedAt ? (
            <Pressable
              onPress={() => onSaveToGallery(item)}
              disabled={savingToGallery}
              hitSlop={5}
              focusable={tvMode}
              style={({ pressed, focused }) => [
                s.gallerySavedButton,
                pressed && { opacity: 0.72 },
                savingToGallery && { opacity: 0.55 },
                tvMode && tvFocusStyle(focused),
              ]}
              accessibilityRole="button"
              accessibilityLabel={`إعادة حفظ الحلقة ${item.ep} في معرض الجهاز`}
              testID={`download-gallery-${item.id}`}
            >
              <Ionicons name="checkmark" size={12} color={colors.success} />
              <Text style={s.gallerySavedText}>{savingToGallery ? "جارٍ الحفظ" : "محفوظ · إعادة الحفظ"}</Text>
            </Pressable>
          ) : (
            <Pressable
              onPress={() => onSaveToGallery(item)}
              disabled={savingToGallery}
              hitSlop={5}
              focusable={tvMode}
              style={({ pressed, focused }) => [
                s.galleryButton,
                pressed && { opacity: 0.72 },
                savingToGallery && { opacity: 0.55 },
                tvMode && tvFocusStyle(focused),
              ]}
              accessibilityRole="button"
              accessibilityLabel={`حفظ الحلقة ${item.ep} في معرض الجهاز`}
              testID={`download-gallery-${item.id}`}
            >
              <Ionicons name={savingToGallery ? "sync-outline" : "images-outline"} size={12} color={colors.accent} />
              <Text style={s.galleryButtonText}>{savingToGallery ? "جارٍ الحفظ" : "حفظ للمعرض"}</Text>
            </Pressable>
          )}
        </View>
      </View>

      {/* Delete button */}
      <Pressable
        onPress={() => onDelete(item)}
        hitSlop={12}
        focusable={tvMode}
        style={({ focused }) => [s.deleteBtn, tvMode && tvFocusStyle(focused)]}
        accessibilityRole="button"
        accessibilityLabel={`حذف ${item.title} الحلقة ${item.ep}`}
        testID={`download-delete-${item.id}`}
      >
        <Ionicons name="trash-outline" size={17} color={colors.destructive} />
      </Pressable>
    </View>
  );
}

function DownloadWorkCard({
  group,
  width,
  folder,
  onOpen,
  onMoveFolder,
}: {
  group: DownloadGroup;
  width: number;
  folder: DownloadFolder | null;
  onOpen: () => void;
  onMoveFolder: () => void;
}) {
  const { colors, s } = useDownloadsTheme();
  const { tv: tvMode } = useTvMetrics();
  return (
    <View style={[s.workCard, tvMode && s.tvWorkCard, { width }]}>
      <Pressable
        onPress={onOpen}
        focusable={tvMode}
        style={({ pressed, focused }) => [
          pressed && { opacity: 0.88 },
          tvMode && tvFocusStyle(focused),
        ]}
        accessibilityRole="button"
        accessibilityLabel={`عرض الحلقات المحملة من ${group.title}`}
        testID={`download-work-${group.animeId}`}
      >
        <View style={[s.workPoster, tvMode && s.tvWorkPoster]}>
          <DownloadCoverImage
            uri={group.cover}
            animeId={group.animeId}
            style={s.workPosterImage}
            fallbackStyle={s.posterFallback}
            iconSize={28}
            iconColor={colors.accent}
          />
          <LinearGradient
            colors={["rgba(0,0,0,0.18)", "rgba(0,0,0,0.08)", "rgba(0,0,0,0.88)"]}
            locations={[0, 0.46, 1]}
            style={StyleSheet.absoluteFill}
          />
          <View style={s.workPosterTop}>
            <View style={s.workSizeBadge}>
              <Text style={s.workSizeText}>{formatFileSize(group.totalSize)}</Text>
            </View>
            <View style={s.workCountBadge}>
              <Ionicons name="download" size={11} color={colors.buttonText} />
              <Text style={s.workCountText}>{group.items.length} حلقات محملة</Text>
            </View>
          </View>
          <View style={s.workPosterBottom}>
            {folder && (
              <View style={[s.workFolderBadge, { borderColor: folder.color }]}>
                <Ionicons name="folder" size={10} color={folder.color} />
                <Text style={s.workFolderBadgeText} numberOfLines={1}>{folder.name}</Text>
              </View>
            )}
            <Text style={s.workTitle} numberOfLines={2}>{group.title}</Text>
            <View style={s.workPosterMeta}>
              <Text style={s.workMetaText}>تم حفظ {group.items.length} حلقات</Text>
              <Text style={s.workOpenText}>فتح  ←</Text>
            </View>
          </View>
        </View>
      </Pressable>
      <View style={s.workFooter}>
        <Pressable
          onPress={onMoveFolder}
          focusable={tvMode}
          style={({ pressed, focused }) => [
            s.workFolderBtn,
            folder && { borderColor: folder.color },
            pressed && { opacity: 0.78 },
            tvMode && tvFocusStyle(focused),
          ]}
          accessibilityRole="button"
          accessibilityLabel={folder ? `تغيير مجلد ${group.title}` : `نقل ${group.title} إلى مجلد`}
        >
          <Ionicons
            name={folder ? "folder" : "folder-outline"}
            size={13}
            color={folder ? folder.color : colors.textSecondary}
          />
        </Pressable>
        <Pressable
          onPress={onOpen}
          style={s.workFooterMain}
          accessibilityRole="button"
          accessibilityLabel={`عرض حلقات ${group.title}`}
        >
          <Text style={s.workFooterLabel} numberOfLines={1}>عرض الحلقات ({group.items.length})</Text>
          <View style={s.workEnterButton}>
            <Text style={s.workEnterText}>دخول</Text>
          </View>
        </Pressable>
      </View>
    </View>
  );
}

// ── Local Player Overlay ──────────────────────────────────────────────────

/** يضمن أن المسار المحلي يبدأ بـ file:// كما يتوقع expo-video/isValidPlayerSourceUrl.
 *  بعض إصدارات expo-file-system القديمة تُرجع مساراً مطلقاً بدون بروتوكول. */
function toFileUri(path: string): string {
  if (!path) return path;
  if (path.startsWith("file://")) return path;
  if (path.startsWith("/")) return `file://${path}`;
  return path;
}

const LocalPlayer = React.memo(function LocalPlayer({
  item,
  onClose,
  onPlaybackError,
}: {
  item: DownloadItem;
  onClose: () => void;
  onPlaybackError?: (failedItem: DownloadItem) => void;
}) {
  const { addToHistory } = useApp();
  const addToHistoryRef = useRef(addToHistory);
  addToHistoryRef.current = addToHistory;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onPlaybackErrorRef = useRef(onPlaybackError);
  onPlaybackErrorRef.current = onPlaybackError;
  const itemRef = useRef(item);
  itemRef.current = item;
  const startedHistoryRef = useRef(false);
  const lastHistorySaveAtRef = useRef(0);
  const lastPositionRef = useRef(0);
  const lastDurationRef = useRef(0);
  const saveLocalHistory = useCallback((position: number, duration: number) => {
    const cur = itemRef.current;
    if (!cur.animeId || position <= 0) return;
    void addToHistoryRef.current({
      animeId: cur.animeId,
      ep: cur.ep,
      title: cur.title,
      english: cur.title,
      thumbnail: cur.cover,
      position: Math.max(1, Math.floor(position)),
      duration: duration > 0 ? Math.floor(duration) : undefined,
      updatedAt: Date.now(),
    }).catch(() => {});
  }, []);
  const localSources = useMemo<PlayerSource[]>(() => [{
    url: toFileUri(item.localPath),
    label: `${item.quality} · ${item.site}`,
    quality: (item.quality as any) || "720p HD",
    subtitleUrl: item.subtitleLocalPath ? toFileUri(item.subtitleLocalPath) : undefined,
    isArabic: true,
  }], [item.localPath, item.quality, item.site, item.subtitleLocalPath]);
  const handleBack = useCallback(() => {
    if (lastPositionRef.current > 0) saveLocalHistory(lastPositionRef.current, lastDurationRef.current);
    onCloseRef.current();
  }, [saveLocalHistory]);
  const handleProgress = useCallback((position: number, duration: number) => {
    lastPositionRef.current = position;
    if (duration > 0) lastDurationRef.current = duration;
    if (position > 0 && !startedHistoryRef.current) {
      startedHistoryRef.current = true;
      lastHistorySaveAtRef.current = Date.now();
      saveLocalHistory(position, duration);
    } else if (position > 3 && Date.now() - lastHistorySaveAtRef.current >= 20_000) {
      lastHistorySaveAtRef.current = Date.now();
      saveLocalHistory(position, duration);
    }
  }, [saveLocalHistory]);
  const handleError = useCallback(() => {
    if (onPlaybackErrorRef.current) onPlaybackErrorRef.current(itemRef.current);
    else onCloseRef.current();
  }, []);
  return (
    <RiftPlayer
      sources={localSources}
      initialSourceIndex={0}
      title={item.title}
      episode={item.ep}
      onBack={handleBack}
      onProgress={handleProgress}
      onError={handleError}
    />
  );
});

// ── Section Header ────────────────────────────────────────────────────────

function SectionHeader({
  icon,
  title,
  count,
  accent,
}: {
  icon: string;
  title: string;
  count: number;
  accent?: boolean;
}) {
  const { colors, s } = useDownloadsTheme();
  return (
    <View style={s.sectionHeader}>
      <Ionicons name={icon as any} size={14} color={accent ? colors.accent : colors.success} />
      <Text style={s.sectionTitle}>{title}</Text>
      {count > 0 && (
        <View style={[s.sectionBadge, accent && { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}>
          <Text style={[s.sectionBadgeText, accent && { color: colors.accent }]}>{count}</Text>
        </View>
      )}
    </View>
  );
}

// ── Main Screen ───────────────────────────────────────────────────────────

export default function DownloadsScreen() {
  const { colors, s } = useDownloadsTheme();
  const insets = useSafeAreaInsets();
  const topPad = Platform.OS === "web" ? 0 : Math.max(insets.top, 0);
  const router = useRouter();
  const { tv: tvMode } = useTvMetrics();
  const { width: windowWidth } = useWindowDimensions();
  const [downloadsTab, setDownloadsTab] = useState<"anime" | "manga">("anime");
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [activeDownloads, setActiveDownloads] = useState<ActiveDownload[]>(getActiveDownloadsSnapshot);
  const [mangaDownloads, setMangaDownloads] = useState<DownloadedMangaChapter[]>([]);
  const [activeMangaDownloads, setActiveMangaDownloads] = useState<ActiveMangaDownload[]>(getActiveMangaDownloadsSnapshot);
  const [playingItem, setPlayingItem] = useState<DownloadItem | null>(null);
  const [gallerySavingId, setGallerySavingId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
  const [foldersState, setFoldersState] = useState<DownloadFoldersState>(emptyDownloadFoldersState);
  const [selectedFolderId, setSelectedFolderId] = useState<string>(FOLDER_FILTER_ALL);
  const [folderEditor, setFolderEditor] = useState<{
    mode: "create" | "rename";
    folderId?: string;
    assignGroupKey?: string;
  } | null>(null);
  const [folderNameInput, setFolderNameInput] = useState("");
  const [folderColorInput, setFolderColorInput] = useState<string>(FOLDER_COLORS[0]!);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [moveGroupTarget, setMoveGroupTarget] = useState<DownloadGroup | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const episodeSectionOffset = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  /* اشترك في التنزيلات الجارية — يتحدث فوراً عند كل تغيير */
  const loadMangaDownloads = useCallback(async () => {
    const items = await getDownloadedMangaChapters();
    if (mountedRef.current) {
      setMangaDownloads(items);
    }
  }, []);

  useEffect(() => {
    const unsub1 = subscribeActiveDownloads(() => {
      if (mountedRef.current) setActiveDownloads(getActiveDownloadsSnapshot());
    });
    const unsub2 = subscribeMangaDownloads(() => {
      if (mountedRef.current) {
        setActiveMangaDownloads(getActiveMangaDownloadsSnapshot());
        void loadMangaDownloads();
      }
    });
    return () => {
      unsub1();
      unsub2();
    };
  }, [loadMangaDownloads]);

  const loadDownloads = useCallback(async () => {
    const [items, mangaItems, savedFolders] = await Promise.all([
      reconcileDiskDownloads(),
      getDownloadedMangaChapters(),
      loadDownloadFolders(),
    ]);
    if (mountedRef.current) {
      setDownloads(items.sort((a, b) => b.downloadedAt - a.downloadedAt));
      setMangaDownloads(mangaItems);
      setFoldersState(savedFolders);
    }
  }, []);

  const persistFolders = useCallback((next: DownloadFoldersState) => {
    setFoldersState(next);
    void saveDownloadFolders(next);
  }, []);

  const openCreateFolderModal = useCallback((assignGroupKey?: string) => {
    setFolderNameInput("");
    setFolderColorInput(FOLDER_COLORS[foldersState.folders.length % FOLDER_COLORS.length]!);
    setFolderError(null);
    setFolderEditor({ mode: "create", assignGroupKey });
  }, [foldersState.folders.length]);

  const openRenameFolderModal = useCallback((folder: DownloadFolder) => {
    setFolderNameInput(folder.name);
    setFolderColorInput(folder.color || FOLDER_COLORS[0]!);
    setFolderError(null);
    setFolderEditor({ mode: "rename", folderId: folder.id });
  }, []);

  const handleSaveFolderEditor = useCallback(() => {
    if (!folderEditor) return;
    if (folderEditor.mode === "create") {
      const res = createDownloadFolder(foldersState, folderNameInput, folderColorInput);
      if (!res.ok) {
        setFolderError(res.errorAr);
        return;
      }
      let nextState = res.state;
      if (folderEditor.assignGroupKey) {
        nextState = assignGroupToFolder(nextState, folderEditor.assignGroupKey, res.folder.id);
      }
      persistFolders(nextState);
      setFolderEditor(null);
      setMoveGroupTarget(null);
      return;
    }
    if (folderEditor.folderId) {
      const res = renameDownloadFolder(foldersState, folderEditor.folderId, folderNameInput, folderColorInput);
      if (!res.ok) {
        setFolderError(res.errorAr);
        return;
      }
      persistFolders(res.state);
      setFolderEditor(null);
    }
  }, [folderEditor, foldersState, folderNameInput, folderColorInput, persistFolders]);

  const handleDeleteFolder = useCallback((folder: DownloadFolder) => {
    Alert.alert(
      "حذف المجلد",
      `هل تريد حذف مجلد "${folder.name}"؟\nسيتم حذف المجلد فقط مع بقاء جميع الحلقات المحملة محفوظة دون حذف.`,
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "حذف المجلد",
          style: "destructive",
          onPress: () => {
            const next = deleteDownloadFolder(foldersState, folder.id);
            persistFolders(next);
            if (selectedFolderId === folder.id) setSelectedFolderId(FOLDER_FILTER_ALL);
          },
        },
      ],
    );
  }, [foldersState, persistFolders, selectedFolderId]);

  const handleAssignGroupFolder = useCallback((groupKey: string, folderId: string | null) => {
    const next = assignGroupToFolder(foldersState, groupKey, folderId);
    persistFolders(next);
    setMoveGroupTarget(null);
  }, [foldersState, persistFolders]);

  /* أعد التحميل عند العودة لهذه الشاشة */
  useFocusEffect(useCallback(() => {
    resetChromeVisibility();
    loadDownloads();
  }, [loadDownloads]));

  const downloadGroups = useMemo<DownloadGroup[]>(
    () => buildDownloadGroups(downloads),
    [downloads],
  );

  // Seamlessly migrate legacy "animeId:title" folder assignments to canonical "anime:id" keys
  useEffect(() => {
    if (!downloadGroups.length) return;
    let changed = false;
    const nextAssignments = { ...foldersState.assignments };
    for (const group of downloadGroups) {
      if (nextAssignments[group.key]) continue;
      for (const legacyKey of group.legacyKeys ?? []) {
        const folderId = nextAssignments[legacyKey];
        if (folderId) {
          nextAssignments[group.key] = folderId;
          delete nextAssignments[legacyKey];
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      persistFolders({ ...foldersState, assignments: nextAssignments });
    }
  }, [downloadGroups, foldersState, persistFolders]);

  const selectedGroup = downloadGroups.find(group => group.key === selectedGroupKey) ?? null;
  const selectedGroupFolder = selectedGroup ? getFolderForGroup(foldersState, selectedGroup.key) : null;
  const activeCustomFolder = useMemo(
    () => foldersState.folders.find(f => f.id === selectedFolderId) ?? null,
    [foldersState.folders, selectedFolderId],
  );
  const folderCounts = useMemo(
    () => countGroupsPerFolder(downloadGroups, foldersState),
    [downloadGroups, foldersState],
  );

  useEffect(() => {
    if (
      selectedFolderId !== FOLDER_FILTER_ALL &&
      selectedFolderId !== FOLDER_FILTER_UNCATEGORIZED &&
      !foldersState.folders.some(f => f.id === selectedFolderId)
    ) {
      setSelectedFolderId(FOLDER_FILTER_ALL);
    }
  }, [selectedFolderId, foldersState.folders]);

  const visibleGroups = useMemo(() => {
    const folderScoped = filterDownloadGroupsByFolder(downloadGroups, foldersState, selectedFolderId);
    const query = searchQuery.trim().toLocaleLowerCase();
    if (!query) return folderScoped;
    return folderScoped.filter(group =>
      group.title.toLocaleLowerCase().includes(query) ||
      group.items.some(item =>
        String(item.ep).includes(query) ||
        item.quality?.toLocaleLowerCase().includes(query),
      ),
    );
  }, [downloadGroups, foldersState, selectedFolderId, searchQuery]);

  const visibleActiveDownloads = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    if (!query) return activeDownloads;
    return activeDownloads.filter(item =>
      item.title.toLocaleLowerCase().includes(query) ||
      String(item.ep).includes(query) ||
      item.quality?.toLocaleLowerCase().includes(query),
    );
  }, [activeDownloads, searchQuery]);

  const totalDownloadedBytes = downloads.reduce((sum, item) => sum + (item.fileSize || 0), 0);
  const totalMangaBytes = mangaDownloads.reduce((sum, item) => sum + (item.totalBytes || 0), 0);
  const mangaGroups = useMemo(() => {
    const map = new Map<string, DownloadedMangaChapter[]>();
    for (const ch of mangaDownloads) {
      const list = map.get(ch.mangaId) ?? [];
      list.push(ch);
      map.set(ch.mangaId, list);
    }
    return [...map.entries()]
      .map(([mangaId, chapters]) => {
        const sorted = [...chapters].sort(
          (a, b) => (parseFloat(a.chapterNumber) || 0) - (parseFloat(b.chapterNumber) || 0),
        );
        const first = sorted[0]!;
        return {
          mangaId,
          source: first.source,
          title: first.mangaTitle,
          titleEn: first.mangaTitleEn,
          cover: first.localCoverUri || first.coverUrl,
          chapters: sorted,
          totalBytes: sorted.reduce((acc, c) => acc + (c.totalBytes || 0), 0),
          lastAt: sorted.reduce((acc, c) => Math.max(acc, c.downloadedAt), 0),
        };
      })
      .sort((a, b) => b.lastAt - a.lastAt);
  }, [mangaDownloads]);

  useEffect(() => {
    if (selectedGroupKey && !selectedGroup) setSelectedGroupKey(null);
  }, [selectedGroupKey, selectedGroup]);

  useEffect(() => {
    if (!selectedGroupKey) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      setSelectedGroupKey(null);
      return true;
    });
    return () => subscription.remove();
  }, [selectedGroupKey]);

  /* أعد تحميل القائمة عند اكتمال أي تنزيل (تنتقل من active → completed) */
  useEffect(() => {
    loadDownloads();
  }, [activeDownloads.length]); // eslint-disable-line

  const handleDelete = useCallback((item: DownloadItem) => {
    Alert.alert(
      "حذف التنزيل",
      `هل تريد حذف "${item.title} — حلقة ${item.ep}"؟`,
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "حذف",
          style: "destructive",
          onPress: async () => {
            await deleteDownload(item);
            loadDownloads();
          },
        },
      ]
    );
  }, [loadDownloads]);

  const handleClearAll = useCallback(() => {
    if (downloads.length === 0) return;
    Alert.alert(
      "حذف الكل",
      "هل تريد حذف جميع التنزيلات المكتملة؟",
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "حذف الكل",
          style: "destructive",
          onPress: async () => {
            await clearAllDownloads();
            loadDownloads();
          },
        },
      ]
    );
  }, [downloads.length, loadDownloads]);

  const handleCancelActive = useCallback((id: string) => {
    cancelActiveDownload(id);
  }, []);

  const handlePauseActive = useCallback((id: string) => {
    void pauseActiveDownload(id);
  }, []);

  const handleResumeActive = useCallback((id: string) => {
    resumeActiveDownload(id);
  }, []);

  const handlePlay = useCallback(async (item: DownloadItem) => {
    try {
      const resolved = await resolveExistingFileUri(item.localPath);
      if (!resolved || resolved.size < MIN_VALID_VIDEO_BYTES) {
        Alert.alert(
          "تعذر فتح الحلقة",
          "ملف الحلقة غير موجود أو لم يكتمل تنزيله على الجهاز. يمكنك حذفه وإعادة تنزيله من السيرفر.",
        );
        return;
      }
      setPlayingItem({ ...item, localPath: resolved.uri || item.localPath });
    } catch {
      Alert.alert("تعذر فتح الحلقة", "تعذر قراءة ملف الحلقة المحفوظ.");
    }
  }, []);

  const handleSaveToGallery = useCallback(async (item: DownloadItem) => {
    if (gallerySavingId) return;
    setGallerySavingId(item.id);
    try {
      const saved = await saveDownloadToGallery(item);
      await loadDownloads();
      Alert.alert(
        "تم الحفظ",
        saved.gallerySavedVia === "saf"
          ? `حُفظت نسخة في المجلد الذي اخترته باسم: ${saved.galleryExportName || item.title}`
          : saved.galleryAlbumPlaced
            ? /\.(ts|mkv)$/i.test(saved.galleryExportName || "")
              ? `حُفظت نسخة في مجلد Movies/Nova Anime باسم: ${saved.galleryExportName || item.title}\nملاحظة: صيغة هذا الملف قد لا تظهر في بعض تطبيقات المعرض، افتحه من تطبيق الملفات داخل Movies ثم Nova Anime.`
              : "أصبحت الحلقة متاحة الآن في معرض الصور والفيديوهات داخل ألبوم Nova Anime."
            : `حُفظت نسخة في مجلد DCIM على الجهاز باسم: ${saved.galleryExportName || item.title}${/\.(ts|mkv)$/i.test(saved.galleryExportName || "") ? "\nملاحظة: صيغة هذا الملف قد لا تظهر في بعض تطبيقات المعرض، افتحه من تطبيق الملفات في مجلد DCIM." : "\nستجده في المعرض أو في تطبيق الملفات داخل مجلد DCIM."}`,
      );
    } catch (error) {
      if (error instanceof GalleryPermissionError) {
        Alert.alert(
          "إذن المعرض مطلوب",
          error.canAskAgain
            ? "اسمح للتطبيق بحفظ الفيديو في معرض الجهاز."
            : "افتح إعدادات الهاتف واسمح للتطبيق بالوصول إلى الصور والفيديوهات.",
          [
            { text: "إلغاء", style: "cancel" },
            ...(!error.canAskAgain
              ? [{ text: "فتح الإعدادات", onPress: () => Linking.openSettings().catch(() => {}) }]
              : []),
          ],
        );
      } else {
        Alert.alert(
          "تعذر الحفظ في المعرض",
          error instanceof Error ? error.message : "تحقق من وجود مساحة كافية ثم حاول مرة أخرى.",
        );
      }
    } finally {
      if (mountedRef.current) setGallerySavingId(null);
    }
  }, [gallerySavingId, loadDownloads]);

  /* تشغيل محلي — Modal كاملة الشاشة حتى لا يظهر شريط التنقل السفلي */
  useEffect(() => {
    setTvFullScreenOverlayActive(playingItem !== null);
    return () => {
      setTvFullScreenOverlayActive(false);
    };
  }, [playingItem]);

  useEffect(() => {
    if (!playingItem) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      setPlayingItem(null);
      return true;
    });
    return () => sub.remove();
  }, [playingItem]);

  const handleLocalPlaybackError = useCallback((failedItem: DownloadItem) => {
    setPlayingItem(null);
    Alert.alert(
      "تعذر تشغيل الحلقة",
      "ملف الحلقة المحفوظة تالف أو غير متوافق مع المشغل. هل تريد حذفه لإعادة التنزيل من سيرفر آخر؟",
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "حذف الملف",
          style: "destructive",
          onPress: async () => {
            await deleteDownload(failedItem);
            await loadDownloads();
          },
        },
      ],
    );
  }, [loadDownloads]);

  const handleClosePlayer = useCallback(() => setPlayingItem(null), []);

  const handleHeaderBack = useCallback(() => {
    if (selectedGroupKey) {
      setSelectedGroupKey(null);
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)" as any);
  }, [router, selectedGroupKey]);

  const handleScrollToEpisodes = useCallback(() => {
    scrollRef.current?.scrollTo({ y: episodeSectionOffset.current, animated: true });
  }, []);

  const hasActive    = activeDownloads.length > 0;
  const hasCompleted = downloads.length > 0;
  const isEmpty      = !hasActive && !hasCompleted && searchQuery.trim().length === 0;
  const columnCount = tvMode ? Math.max(2, Math.min(4, Math.floor(windowWidth / 270))) : 2;
  const gridGap = tvMode ? 14 : 10;
  const gridPadding = tvMode ? 28 : 14;
  const workCardWidth = Math.floor(
    (windowWidth - gridPadding * 2 - gridGap * (columnCount - 1)) / columnCount,
  );

  return (
    <>
    {/* ── تشغيل محلي — Modal كاملة الشاشة حتى لا يظهر شريط التنقل السفلي ── */}
    {playingItem !== null && tvMode ? (
      <View style={[StyleSheet.absoluteFillObject, { zIndex: 9999, elevation: 9999, backgroundColor: "#000" }]} testID="nova-tv-modal-root">
        <LocalPlayer item={playingItem} onClose={handleClosePlayer} onPlaybackError={handleLocalPlaybackError} />
      </View>
    ) : (
      <Modal
        visible={playingItem !== null}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={handleClosePlayer}
        statusBarTranslucent
      >
        {playingItem && <LocalPlayer item={playingItem} onClose={handleClosePlayer} onPlaybackError={handleLocalPlaybackError} />}
      </Modal>
    )}

    <View style={[s.screen, { paddingTop: topPad }]}>
      <View style={[s.header, tvMode && s.tvHeader]}>
        {/* Right Section: Back Button (Far Right) + Download Icon + Title */}
        <View style={[s.headerRightSection, tvMode && s.tvHeaderRight]}>
          <Pressable
            onPress={handleHeaderBack}
            focusable={tvMode}
            style={({ focused }) => [s.headerBack, tvMode && s.tvHeaderBack, tvMode && tvFocusStyle(focused)]}
            accessibilityRole="button"
            accessibilityLabel={selectedGroup ? "العودة إلى التنزيلات" : "رجوع"}
            testID="downloads-back"
          >
            <Ionicons name="chevron-forward" size={22} color={colors.textPrimary} />
          </Pressable>
          <View style={[s.headerIcon, tvMode && s.tvHeaderIcon]}>
            <Ionicons name="download" size={19} color={colors.buttonText} />
          </View>
          <View style={s.headerInfo}>
            <Text style={[s.headerTitle, tvMode && s.tvHeaderTitle]} numberOfLines={1}>
              {selectedGroup?.title ?? "تنزيلاتي"}
            </Text>
            <Text style={[s.headerSub, tvMode && s.tvHeaderSub]} numberOfLines={1}>
              {selectedGroup
                ? `${selectedGroup.items.length} حلقات محملة · ${formatFileSize(selectedGroup.totalSize)}`
                : `${downloadGroups.length} أعمال · ${downloads.length} حلقات${activeDownloads.length ? ` · ${activeDownloads.length} نشط` : ""} · ${formatFileSize(totalDownloadedBytes)}`}
            </Text>
          </View>
        </View>

        {/* Left Section: Clear All Button */}
        {hasCompleted && !selectedGroup && (
          <Pressable
            onPress={handleClearAll}
            focusable={tvMode}
            style={({ focused }) => [s.clearBtn, tvMode && s.tvClearBtn, tvMode && tvFocusStyle(focused)]}
            accessibilityRole="button"
            accessibilityLabel="حذف جميع التنزيلات المكتملة"
          >
            <Ionicons name="trash-outline" size={14} color={colors.destructive} />
            <Text style={s.clearBtnText}>حذف الكل</Text>
          </Pressable>
        )}
      </View>

      {!selectedGroup && (
        <View
          style={{
            flexDirection: ROW_RTL,
            gap: 8,
            paddingHorizontal: 14,
            paddingTop: 10,
            paddingBottom: 6,
          }}
        >
          <Pressable
            onPress={() => setDownloadsTab("anime")}
            style={{
              flex: 1,
              flexDirection: ROW_RTL,
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
              paddingVertical: 8,
              paddingHorizontal: 8,
              overflow: "hidden",
              borderRadius: 11,
              borderWidth: 1,
              backgroundColor: downloadsTab === "anime" ? colors.accent : colors.surface,
              borderColor: downloadsTab === "anime" ? colors.accent : colors.border,
            }}
          >
            <Ionicons
              name="film-outline"
              size={14}
              color={downloadsTab === "anime" ? colors.buttonText : colors.textSecondary}
            />
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
              maxFontSizeMultiplier={1.15}
              style={{
                fontSize: 11.5,
                fontFamily: "Cairo_700Bold",
                color: downloadsTab === "anime" ? colors.buttonText : colors.textPrimary,
                flexShrink: 1,
              }}
            >
              حلقات الأنمي ({downloads.length})
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setDownloadsTab("manga")}
            style={{
              flex: 1,
              flexDirection: ROW_RTL,
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
              paddingVertical: 8,
              paddingHorizontal: 8,
              overflow: "hidden",
              borderRadius: 11,
              borderWidth: 1,
              backgroundColor: downloadsTab === "manga" ? colors.accent : colors.surface,
              borderColor: downloadsTab === "manga" ? colors.accent : colors.border,
            }}
          >
            <Ionicons
              name="book-outline"
              size={14}
              color={downloadsTab === "manga" ? colors.buttonText : colors.textSecondary}
            />
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
              maxFontSizeMultiplier={1.15}
              style={{
                fontSize: 11.5,
                fontFamily: "Cairo_700Bold",
                color: downloadsTab === "manga" ? colors.buttonText : colors.textPrimary,
                flexShrink: 1,
              }}
            >
              المانجا والمانهوا ({mangaDownloads.length})
            </Text>
          </Pressable>
        </View>
      )}

      <ScrollView
        focusable={false}
        ref={scrollRef}
        contentContainerStyle={[s.scrollContent, { paddingBottom: insets.bottom + 96 }]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        {downloadsTab === "manga" && !selectedGroup ? (
          <View style={{ paddingHorizontal: 14, paddingTop: 10, gap: 14 }}>
            {activeMangaDownloads.length > 0 && (
              <View style={{ gap: 8 }}>
                <Text style={{ fontSize: 13.5, fontFamily: "Cairo_700Bold", color: colors.textPrimary, textAlign: "right" }}>
                  جاري التحميل ({activeMangaDownloads.length})
                </Text>
                {activeMangaDownloads.map((act) => (
                  <View
                    key={act.id}
                    style={{
                      padding: 12,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.surface,
                      gap: 6,
                    }}
                  >
                    <View style={{ flexDirection: ROW_RTL, justifyContent: "space-between", alignItems: "center" }}>
                      <Text style={{ fontSize: 13, fontFamily: "Cairo_700Bold", color: colors.textPrimary }} numberOfLines={1}>
                        {act.chapterTitle}
                      </Text>
                      <Text style={{ fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.accent }}>
                        {act.progress}% ({act.downloadedPages}/{act.totalPages || "?"})
                      </Text>
                    </View>
                    <View style={{ height: 5, borderRadius: 4, backgroundColor: "rgba(245,158,11,0.18)", overflow: "hidden" }}>
                      <View style={{ width: `${act.progress}%`, height: "100%", backgroundColor: colors.accent }} />
                    </View>
                  </View>
                ))}
              </View>
            )}

            {mangaGroups.length === 0 && activeMangaDownloads.length === 0 ? (
              <View style={{ alignItems: "center", justifyContent: "center", paddingVertical: 64, gap: 10 }}>
                <Ionicons name="book-outline" size={44} color={colors.textMuted} />
                <Text style={{ fontSize: 15, fontFamily: "Cairo_700Bold", color: colors.textPrimary }}>
                  لا توجد فصول مانجا أو مانهوا محمّلة
                </Text>
                <Text style={{ fontSize: 12.5, fontFamily: "Cairo_400Regular", color: colors.textMuted, textAlign: "center", paddingHorizontal: 24 }}>
                  افتح أي مانجا أو مانهوا واضغط زر التحميل بجانب أي فصل لقراءته بسلاسة بدون إنترنت.
                </Text>
              </View>
            ) : (
              mangaGroups.map((group) => (
                <View
                  key={group.mangaId}
                  style={{
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface,
                    padding: 12,
                    gap: 10,
                  }}
                >
                  <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 10 }}>
                    {group.cover ? (
                      <Image
                        source={{ uri: group.cover }}
                        style={{ width: 52, height: 74, borderRadius: 9, backgroundColor: "#18181B" }}
                        resizeMode="cover"
                      />
                    ) : (
                      <View style={{ width: 52, height: 74, borderRadius: 9, backgroundColor: "#18181B", alignItems: "center", justifyContent: "center" }}>
                        <Ionicons name="book-outline" size={22} color={colors.accent} />
                      </View>
                    )}
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={{ fontSize: 14.5, fontFamily: "Cairo_700Bold", color: colors.textPrimary, textAlign: "right" }} numberOfLines={2}>
                        {group.title}
                      </Text>
                      <Text style={{ fontSize: 11.5, fontFamily: "Cairo_600SemiBold", color: colors.textMuted, textAlign: "right" }}>
                        {group.source === "manhwa" ? "مانهوا" : "مانجا"} · {group.chapters.length} فصول · {formatFileSize(group.totalBytes)}
                      </Text>
                    </View>
                  </View>

                  <View style={{ gap: 7 }}>
                    {group.chapters.map((ch) => (
                      <View
                        key={ch.id}
                        style={{
                          flexDirection: ROW_RTL,
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingVertical: 8,
                          paddingHorizontal: 10,
                          borderRadius: 10,
                          borderWidth: 1,
                          borderColor: colors.border,
                          backgroundColor: colors.background,
                          gap: 8,
                        }}
                      >
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 13, fontFamily: "Cairo_700Bold", color: colors.textPrimary, textAlign: "right" }} numberOfLines={1}>
                            {ch.chapterTitle}
                          </Text>
                          <Text style={{ fontSize: 11, fontFamily: "Cairo_400Regular", color: colors.textMuted, textAlign: "right" }}>
                            {ch.pageCount} صفحة · {formatFileSize(ch.totalBytes)} · بدون إنترنت ✓
                          </Text>
                        </View>
                        <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 6 }}>
                          <Pressable
                            onPress={() =>
                              router.push({
                                pathname: "/manga/[id]" as any,
                                params: {
                                  id: ch.mangaId,
                                  title: ch.mangaTitle,
                                  english: ch.mangaTitleEn,
                                  cover: ch.localCoverUri || ch.coverUrl,
                                  source: ch.source,
                                  offlineChapter: ch.chapterSlug,
                                },
                              })
                            }
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              backgroundColor: colors.accent,
                              paddingHorizontal: 10,
                              paddingVertical: 6,
                              borderRadius: 8,
                            }}
                          >
                            <Ionicons name="book" size={12} color={colors.buttonText} />
                            <Text style={{ fontSize: 11.5, fontFamily: "Cairo_700Bold", color: colors.buttonText }}>
                              قراءة
                            </Text>
                          </Pressable>
                          <Pressable
                            onPress={() => {
                              Alert.alert(
                                "حذف الفصل",
                                `حذف ${ch.chapterTitle} من التنزيلات؟`,
                                [
                                  { text: "إلغاء", style: "cancel" },
                                  {
                                    text: "حذف",
                                    style: "destructive",
                                    onPress: () => { void deleteDownloadedMangaChapter(ch.id); },
                                  },
                                ],
                              );
                            }}
                            style={{
                              padding: 6,
                              borderRadius: 8,
                              borderWidth: 1,
                              borderColor: "rgba(239,68,68,0.35)",
                              backgroundColor: "rgba(239,68,68,0.1)",
                            }}
                          >
                            <Ionicons name="trash-outline" size={14} color="#EF4444" />
                          </Pressable>
                        </View>
                      </View>
                    ))}
                  </View>
                </View>
              ))
            )}
          </View>
        ) : selectedGroup ? (
          <View style={[s.detailContent, tvMode && s.tvDetailContent]}>
            <View style={[s.detailHero, tvMode && s.tvDetailHero]}>
              <View style={s.detailInfo}>
                <View style={s.detailBadges}>
                  <View style={s.detailCountBadge}>
                    <Text style={s.detailCountText}>عدد الحلقات المحملة: {selectedGroup.items.length}</Text>
                  </View>
                  <View style={s.detailSizeBadge}>
                    <Text style={s.detailSizeText}>{formatFileSize(selectedGroup.totalSize)}</Text>
                  </View>
                </View>
                <Text style={[s.detailTitle, tvMode && s.tvDetailTitle]} numberOfLines={2}>{selectedGroup.title}</Text>
                <Text style={s.detailDescription}>
                  ملفات الحلقات محفوظة على الجهاز وجاهزة للتشغيل دون اتصال بالإنترنت.
                </Text>
                <View style={s.detailActions}>
                  <Pressable
                    onPress={() => void handlePlay(selectedGroup.items[0]!)}
                    focusable={tvMode}
                    style={({ focused }) => [s.detailPlayButton, tvMode && tvFocusStyle(focused)]}
                    accessibilityRole="button"
                    accessibilityLabel="تشغيل من البداية"
                  >
                    <Text style={s.detailPlayText}>تشغيل من البداية</Text>
                    <Ionicons name="play" size={13} color={colors.buttonText} />
                  </Pressable>
                  <Pressable
                    onPress={handleScrollToEpisodes}
                    focusable={tvMode}
                    style={({ focused }) => [s.detailListButton, tvMode && tvFocusStyle(focused)]}
                    accessibilityRole="button"
                    accessibilityLabel="عرض الحلقات المحملة"
                  >
                    <Text style={s.detailListText}>عرض الحلقات</Text>
                    <Ionicons name="chevron-forward" size={13} color={colors.textPrimary} />
                  </Pressable>
                  <Pressable
                    onPress={() => setMoveGroupTarget(selectedGroup)}
                    focusable={tvMode}
                    style={({ focused }) => [
                      s.detailListButton,
                      selectedGroupFolder && { borderColor: selectedGroupFolder.color },
                      tvMode && tvFocusStyle(focused),
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="نقل الأنمي إلى مجلد"
                  >
                    <Text style={s.detailListText} numberOfLines={1}>
                      {selectedGroupFolder ? selectedGroupFolder.name : "نقل إلى مجلد"}
                    </Text>
                    <Ionicons
                      name={selectedGroupFolder ? "folder" : "folder-outline"}
                      size={13}
                      color={selectedGroupFolder ? selectedGroupFolder.color : colors.textPrimary}
                    />
                  </Pressable>
                </View>
              </View>
              <View style={[s.detailPosterWrap, tvMode && s.tvDetailPosterWrap]}>
                <DownloadCoverImage
                  uri={selectedGroup.cover}
                  animeId={selectedGroup.animeId}
                  style={s.detailPoster}
                  fallbackStyle={s.posterFallback}
                  iconSize={25}
                  iconColor={colors.accent}
                />
                <View style={s.detailPosterCount}>
                  <Text style={s.detailPosterCountText}>{selectedGroup.items.length} حلقات</Text>
                </View>
              </View>
            </View>

            <View
              style={s.detailSectionHeader}
              onLayout={({ nativeEvent }) => { episodeSectionOffset.current = nativeEvent.layout.y; }}
            >
              <View style={s.detailSectionTitleGroup}>
                <Ionicons name="checkmark-circle" size={15} color={colors.success} />
              <Text style={[s.detailSectionTitle, tvMode && s.tvDetailSectionTitle]}>الحلقات التي تم تنزيلها ({selectedGroup.items.length})</Text>
              </View>
              <Text style={s.detailSectionHint}>اضغط على أي حلقة للتشغيل</Text>
            </View>
            {selectedGroup.items.map(item => (
              <DownloadCard
                key={item.id}
                item={item}
                onPlay={handlePlay}
                onDelete={handleDelete}
                onSaveToGallery={handleSaveToGallery}
                savingToGallery={gallerySavingId === item.id}
              />
            ))}
          </View>
        ) : (
          <View style={[s.homeContent, tvMode && s.tvHomeContent]}>
            <View style={s.searchBar}>
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="ابحث داخل تنزيلاتك..."
                placeholderTextColor={colors.textMuted}
                style={s.searchInput}
                returnKeyType="search"
                accessibilityLabel="ابحث داخل تنزيلاتك"
                testID="downloads-search"
              />
              <Ionicons name="search" size={18} color={colors.textMuted} />
            </View>

            {/* ── جاري التنزيل ── */}
            {visibleActiveDownloads.length > 0 && (
              <View style={s.activeSection}>
                <SectionHeader icon="download-outline" title="قيد التنزيل الآن" count={visibleActiveDownloads.length} accent />
                {visibleActiveDownloads.map(item => (
                  <ActiveDownloadCard
                    key={item.id}
                    item={item}
                    onCancel={() => handleCancelActive(item.id)}
                    onPause={() => handlePauseActive(item.id)}
                    onResume={() => handleResumeActive(item.id)}
                  />
                ))}
              </View>
            )}

            {hasCompleted && (
              <View style={s.completedSection}>
                {/* ── مجلدات ترتيب التنزيلات الداخلية ── */}
                <View style={s.foldersWrap}>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={s.foldersStrip}
                  >
                    <Pressable
                      onPress={() => openCreateFolderModal()}
                      focusable={tvMode}
                      style={({ pressed, focused }) => [
                        s.folderTab,
                        s.folderAddTab,
                        pressed && { opacity: 0.8 },
                        tvMode && tvFocusStyle(focused),
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel="إنشاء مجلد جديد"
                    >
                      <Ionicons name="add" size={14} color={colors.accent} />
                      <Text style={[s.folderTabText, { color: colors.accent }]}>مجلد جديد</Text>
                    </Pressable>

                    <Pressable
                      onPress={() => setSelectedFolderId(FOLDER_FILTER_ALL)}
                      focusable={tvMode}
                      style={({ pressed, focused }) => [
                        s.folderTab,
                        selectedFolderId === FOLDER_FILTER_ALL && s.folderTabActive,
                        pressed && { opacity: 0.85 },
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Text
                        style={[
                          s.folderTabText,
                          selectedFolderId === FOLDER_FILTER_ALL && s.folderTabTextActive,
                        ]}
                      >
                        الكل ({folderCounts.all})
                      </Text>
                    </Pressable>

                    {foldersState.folders.map((folder) => {
                      const activeF = selectedFolderId === folder.id;
                      const cnt = folderCounts.byFolder[folder.id] || 0;
                      return (
                        <Pressable
                          key={folder.id}
                          onPress={() => setSelectedFolderId(folder.id)}
                          onLongPress={() => openRenameFolderModal(folder)}
                          focusable={tvMode}
                          style={({ pressed, focused }) => [
                            s.folderTab,
                            activeF && { backgroundColor: folder.color, borderColor: folder.color },
                            !activeF && { borderColor: colors.border },
                            pressed && { opacity: 0.85 },
                            tvMode && tvFocusStyle(focused),
                          ]}
                        >
                          <Ionicons
                            name="folder"
                            size={13}
                            color={activeF ? "#FFFFFF" : folder.color}
                          />
                          <Text
                            style={[s.folderTabText, activeF && s.folderTabTextActive]}
                            numberOfLines={1}
                          >
                            {folder.name} ({cnt})
                          </Text>
                        </Pressable>
                      );
                    })}

                    {foldersState.folders.length > 0 && folderCounts.uncategorized > 0 && (
                      <Pressable
                        onPress={() => setSelectedFolderId(FOLDER_FILTER_UNCATEGORIZED)}
                        focusable={tvMode}
                        style={({ pressed, focused }) => [
                          s.folderTab,
                          selectedFolderId === FOLDER_FILTER_UNCATEGORIZED && s.folderTabActive,
                          pressed && { opacity: 0.85 },
                          tvMode && tvFocusStyle(focused),
                        ]}
                      >
                        <Text
                          style={[
                            s.folderTabText,
                            selectedFolderId === FOLDER_FILTER_UNCATEGORIZED && s.folderTabTextActive,
                          ]}
                        >
                          غير مصنّف ({folderCounts.uncategorized})
                        </Text>
                      </Pressable>
                    )}
                  </ScrollView>

                  {activeCustomFolder && (
                    <View style={s.activeFolderBar}>
                      <View style={s.activeFolderActions}>
                        <Pressable
                          onPress={() => handleDeleteFolder(activeCustomFolder)}
                          focusable={tvMode}
                          style={({ pressed, focused }) => [
                            s.folderActionChip,
                            s.folderDeleteChip,
                            pressed && { opacity: 0.8 },
                            tvMode && tvFocusStyle(focused),
                          ]}
                        >
                          <Ionicons name="trash-outline" size={13} color={"#EF4444"} />
                          <Text style={[s.folderActionText, { color: "#EF4444" }]}>حذف</Text>
                        </Pressable>
                        <Pressable
                          onPress={() => openRenameFolderModal(activeCustomFolder)}
                          focusable={tvMode}
                          style={({ pressed, focused }) => [
                            s.folderActionChip,
                            pressed && { opacity: 0.8 },
                            tvMode && tvFocusStyle(focused),
                          ]}
                        >
                          <Ionicons name="create-outline" size={13} color={colors.textPrimary} />
                          <Text style={s.folderActionText}>تعديل</Text>
                        </Pressable>
                      </View>
                      <View style={s.activeFolderTitleWrap}>
                        <Text style={s.activeFolderTitle} numberOfLines={1}>
                          {activeCustomFolder.name}
                        </Text>
                        <Ionicons name="folder" size={15} color={activeCustomFolder.color} />
                      </View>
                    </View>
                  )}
                </View>

                <View style={s.completedHeading}>
                  <Text style={s.sectionHint}>
                    {foldersState.folders.length > 0
                      ? "اضغط أيقونة المجلد لترتيب أي عمل"
                      : "ادخل لأي بوستر لعرض حلقاته"}
                  </Text>
                  <View style={s.completedTitleGroup}>
                    <Ionicons name="checkmark-circle" size={16} color={colors.success} />
                    <Text style={s.completedTitle}>
                      {activeCustomFolder
                        ? `${activeCustomFolder.name} (${visibleGroups.length})`
                        : selectedFolderId === FOLDER_FILTER_UNCATEGORIZED
                          ? `غير مصنّف (${visibleGroups.length})`
                          : `الأعمال المحملة (${downloadGroups.length})`}
                    </Text>
                  </View>
                </View>

                {visibleGroups.length > 0 ? (
                  <View style={[s.workGrid, tvMode && s.tvWorkGrid, { gap: gridGap }]}>
                    {visibleGroups.map(group => (
                      <DownloadWorkCard
                        key={group.key}
                        group={group}
                        width={workCardWidth}
                        folder={getFolderForGroup(foldersState, group.key)}
                        onOpen={() => {
                          setSelectedGroupKey(group.key);
                          scrollRef.current?.scrollTo({ y: 0, animated: false });
                        }}
                        onMoveFolder={() => setMoveGroupTarget(group)}
                      />
                    ))}
                  </View>
                ) : searchQuery.trim().length > 0 && visibleActiveDownloads.length === 0 ? (
                  <View style={s.searchEmpty}>
                    <Ionicons name="search-outline" size={20} color={colors.textMuted} />
                    <Text style={s.searchEmptyText}>لا توجد تنزيلات مطابقة للبحث</Text>
                  </View>
                ) : activeCustomFolder ? (
                  <View style={s.folderEmptyBox}>
                    <Ionicons name="folder-open-outline" size={26} color={activeCustomFolder.color} />
                    <Text style={s.folderEmptyTitle}>هذا المجلد فارغ حالياً</Text>
                    <Text style={s.folderEmptySub}>
                      اضغط على أيقونة المجلد أسفل أي أنمي في قسم "الكل" لنقله إلى "{activeCustomFolder.name}".
                    </Text>
                  </View>
                ) : null}
              </View>
            )}

            {searchQuery.trim().length > 0 && !hasCompleted && visibleActiveDownloads.length === 0 && (
              <View style={s.searchEmpty}>
                <Ionicons name="search-outline" size={20} color={colors.textMuted} />
                <Text style={s.searchEmptyText}>لا توجد تنزيلات مطابقة للبحث</Text>
              </View>
            )}
          </View>
        )}
      </ScrollView>

      {/* Empty state */}
      {isEmpty && !selectedGroup && (
        <View style={s.emptyWrap}>
          <View style={s.emptyIcon}>
            <Ionicons name="download-outline" size={42} color={colors.accent} />
          </View>
          <Text style={s.emptyTitle}>لا توجد تنزيلات</Text>
          <Text style={s.emptyDesc}>
            اضغط على أيقونة التنزيل بجانب المصدر في شاشة المشاهدة لتحميل الحلقة.
          </Text>
        </View>
      )}

      {/* ── نافذة نقل أنمي إلى مجلد ── */}
      <Modal
        visible={Boolean(moveGroupTarget)}
        transparent
        animationType="fade"
        onRequestClose={() => setMoveGroupTarget(null)}
      >
        <View style={s.modalOverlay}>
          <View style={s.modalCard}>
            <View style={s.modalHeader}>
              <Pressable onPress={() => setMoveGroupTarget(null)} style={s.modalCloseBtn}>
                <Ionicons name="close" size={18} color={colors.textSecondary} />
              </Pressable>
              <View style={s.modalTitleWrap}>
                <Text style={s.modalTitle}>نقل إلى مجلد</Text>
                {moveGroupTarget && (
                  <Text style={s.modalSubtitle} numberOfLines={1}>{moveGroupTarget.title}</Text>
                )}
              </View>
            </View>

            <ScrollView style={s.modalList} showsVerticalScrollIndicator={false}>
              {moveGroupTarget && foldersState.folders.map((folder) => {
                const currentFolder = getFolderForGroup(foldersState, moveGroupTarget.key);
                const isSelected = currentFolder?.id === folder.id;
                return (
                  <Pressable
                    key={folder.id}
                    onPress={() => handleAssignGroupFolder(moveGroupTarget.key, folder.id)}
                    focusable={tvMode}
                    style={({ pressed, focused }) => [
                      s.modalFolderRow,
                      isSelected && { borderColor: folder.color, backgroundColor: colors.accentSurface },
                      pressed && { opacity: 0.82 },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    {isSelected ? (
                      <Ionicons name="checkmark-circle" size={18} color={folder.color} />
                    ) : (
                      <View style={{ width: 18 }} />
                    )}
                    <View style={s.modalFolderRowRight}>
                      <Text style={s.modalFolderName} numberOfLines={1}>{folder.name}</Text>
                      <Ionicons name="folder" size={18} color={folder.color} />
                    </View>
                  </Pressable>
                );
              })}

              {moveGroupTarget && getFolderForGroup(foldersState, moveGroupTarget.key) && (
                <Pressable
                  onPress={() => handleAssignGroupFolder(moveGroupTarget.key, null)}
                  focusable={tvMode}
                  style={({ pressed, focused }) => [
                    s.modalFolderRow,
                    pressed && { opacity: 0.82 },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <View style={{ width: 18 }} />
                  <View style={s.modalFolderRowRight}>
                    <Text style={[s.modalFolderName, { color: colors.textSecondary }]}>
                      إزالة من المجلد (غير مصنّف)
                    </Text>
                    <Ionicons name="close-circle-outline" size={18} color={colors.textMuted} />
                  </View>
                </Pressable>
              )}

              {foldersState.folders.length === 0 && (
                <Text style={s.modalEmptyHint}>
                  لا توجد مجلدات بعد — أنشئ أول مجلد لترتيب أنمياتك المحملة.
                </Text>
              )}
            </ScrollView>

            <Pressable
              onPress={() => {
                const gk = moveGroupTarget?.key;
                setMoveGroupTarget(null);
                openCreateFolderModal(gk);
              }}
              focusable={tvMode}
              style={({ pressed, focused }) => [
                s.modalPrimaryBtn,
                pressed && { opacity: 0.85 },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="folder-open-outline" size={16} color={colors.buttonText} />
              <Text style={s.modalPrimaryBtnText}>إنشاء مجلد جديد</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* ── نافذة إنشاء / تعديل مجلد ── */}
      <Modal
        visible={Boolean(folderEditor)}
        transparent
        animationType="fade"
        onRequestClose={() => setFolderEditor(null)}
      >
        <View style={s.modalOverlay}>
          <View style={s.modalCard}>
            <View style={s.modalHeader}>
              <Pressable onPress={() => setFolderEditor(null)} style={s.modalCloseBtn}>
                <Ionicons name="close" size={18} color={colors.textSecondary} />
              </Pressable>
              <View style={s.modalTitleWrap}>
                <Text style={s.modalTitle}>
                  {folderEditor?.mode === "rename" ? "تعديل المجلد" : "إنشاء مجلد جديد"}
                </Text>
                <Text style={s.modalSubtitle}>رتّب أنمياتك المحملة حسب التصنيف أو الأولوية</Text>
              </View>
            </View>

            <TextInput
              value={folderNameInput}
              onChangeText={(txt) => {
                setFolderNameInput(txt);
                if (folderError) setFolderError(null);
              }}
              placeholder="مثال: أكشن، أنميات طويلة، للسفر..."
              placeholderTextColor={colors.textMuted}
              maxLength={40}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={handleSaveFolderEditor}
              style={s.modalInput}
            />

            {folderError && <Text style={s.modalErrorText}>{folderError}</Text>}

            <View style={s.colorRow}>
              {FOLDER_COLORS.map((hex) => {
                const selected = folderColorInput === hex;
                return (
                  <Pressable
                    key={hex}
                    onPress={() => setFolderColorInput(hex)}
                    style={[
                      s.colorDot,
                      { backgroundColor: hex },
                      selected && s.colorDotSelected,
                    ]}
                  >
                    {selected && <Ionicons name="checkmark" size={14} color="#FFFFFF" />}
                  </Pressable>
                );
              })}
            </View>

            <View style={s.modalFooterRow}>
              <Pressable
                onPress={() => setFolderEditor(null)}
                style={s.modalCancelBtn}
              >
                <Text style={s.modalCancelBtnText}>إلغاء</Text>
              </Pressable>
              <Pressable
                onPress={handleSaveFolderEditor}
                style={s.modalSaveBtn}
              >
                <Text style={s.modalPrimaryBtnText}>
                  {folderEditor?.mode === "rename" ? "حفظ التعديل" : "إنشاء"}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
    </>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────

const createDownloadStyles = (colors: ThemePalette) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },

  header: {
    height: 68,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerRightSection: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 12,
    flex: 1,
  },
  headerInfo: { flex: 1, minWidth: 0, alignItems: "flex-end", gap: 2 },
  headerIcon: {
    width: 40, height: 40, borderRadius: 13,
    backgroundColor: colors.accent, borderWidth: 1,
    borderColor: colors.accentBorder, alignItems: "center", justifyContent: "center",
  },
  headerBack: {
    width: 40, height: 40, borderRadius: 13, backgroundColor: colors.surfaceElevated,
    borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center",
  },
  headerTitle: { maxWidth: "100%", fontSize: 16, lineHeight: 22, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "right" },
  headerSub:   { maxWidth: "100%", fontSize: 10, lineHeight: 15, fontFamily: "Cairo_400Regular", color: colors.textMuted, textAlign: "right" },

  clearBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center", gap: 5,
    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12,
    backgroundColor: colors.destructiveSurface, borderWidth: 1,
    borderColor: colors.destructiveBorder,
  },
  clearBtnText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.destructive },
  tvHeader: { height: 74, paddingHorizontal: 24 },
  tvHeaderRight: { gap: 14 },
  tvHeaderIcon: { width: 50, height: 50, borderRadius: 16 },
  tvHeaderBack: { width: 50, height: 50, borderRadius: 16 },
  tvHeaderTitle: { fontSize: 18, lineHeight: 26 },
  tvHeaderSub: { fontSize: 12, lineHeight: 18 },
  tvClearBtn: { paddingHorizontal: 14, paddingVertical: 9 },

  /* Section header */
  sectionHeader: {
    flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2, direction: "rtl",
  },
  sectionTitle: { flex: 1, fontSize: 13, fontFamily: "Cairo_700Bold", color: colors.textPrimary },
  sectionBadge: {
    paddingHorizontal: 7, paddingVertical: 2, borderRadius: 7,
    backgroundColor: colors.success + "18", borderWidth: 1,
    borderColor: colors.success + "40",
  },
  sectionBadgeText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.success },
  sectionHint: { fontSize: 10, fontFamily: "Cairo_400Regular", color: colors.textSecondary, textAlign: "left" },

  /* Active download card */
  activeCard: {
    flexDirection: "row", alignItems: "center", gap: 9, direction: "ltr",
    backgroundColor: colors.card, borderRadius: 17,
    borderWidth: 1, borderColor: colors.border, padding: 11,
  },
  activeCardError: { borderColor: colors.destructiveBorder },
  activeCancel: {
    backgroundColor: colors.destructiveSurface, borderColor: colors.destructiveBorder,
  },
  activeActions: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0, alignSelf: "flex-end" },
  activeAction: {
    width: 34, height: 34, borderRadius: 11,
    backgroundColor: colors.accentSurface, borderWidth: 1,
    borderColor: colors.accentBorder, alignItems: "center", justifyContent: "center",
  },
  activeActionResume: { backgroundColor: colors.success + "20", borderColor: colors.success + "40" },
  activeTitle: { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "right", lineHeight: 19 },
  activeEp:    { fontSize: 9, lineHeight: 14, fontFamily: "Cairo_700Bold", color: colors.textSecondary, textAlign: "right" },
  activeInfo: { flex: 1, minWidth: 0, gap: 6, direction: "rtl" },
  activeHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 7, direction: "rtl" },
  activePoster: { width: 57, height: 84, borderRadius: 9, flexShrink: 0 },

  progressTrack: {
    height: 5, borderRadius: 3,
    backgroundColor: colors.input, overflow: "hidden",
  },
  progressFill: {
    height: 5, borderRadius: 3,
    backgroundColor: colors.accent,
  },
  activeStatus: { fontSize: 10, fontFamily: "Cairo_400Regular", color: colors.textMuted, textAlign: "right" },
  activeProgressMeta: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
  },

  activePctBadge: {
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8,
    backgroundColor: colors.accentSurface, borderWidth: 1,
    borderColor: colors.accentBorder, flexShrink: 0,
    alignSelf: "flex-start",
  },
  activePctBadgeError: { backgroundColor: colors.destructiveSurface, borderColor: colors.destructiveBorder },
  activePctText: { fontSize: 12, fontFamily: "Cairo_800ExtraBold", color: colors.accent },

  /* Completed card */
  card: {
    flexDirection: "row", alignItems: "center", gap: 9, direction: "rtl",
    backgroundColor: colors.card, borderRadius: 18,
    borderWidth: 1, borderColor: colors.border, padding: 9,
  },

  posterWrap: { width: 70, height: 82, borderRadius: 10, padding: 1.5, borderWidth: 1.5, borderColor: "transparent", flexShrink: 0, position: "relative" },
  posterClip: { width: "100%", height: "100%", borderRadius: 8, overflow: "hidden", position: "relative", backgroundColor: colors.surfaceElevated },
  poster:     { width: "100%", height: "100%" },
  posterFallback: { backgroundColor: colors.surfaceElevated, alignItems: "center", justifyContent: "center" },

  cardInfo: { flex: 1, minWidth: 0, gap: 5, paddingVertical: 2, direction: "rtl" },
  cardTitle: { flex: 1, minWidth: 0, fontSize: 14, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "right", lineHeight: 21 },
  episodeTitleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6, direction: "ltr" },
  cardBadges: { flexDirection: "row", gap: 5, flexWrap: "wrap", direction: "rtl" },
  badge: {
    flexDirection: "row", alignItems: "center", gap: 4,
    paddingHorizontal: 7, paddingVertical: 3, borderRadius: 7,
    backgroundColor: colors.surfaceElevated, borderWidth: 1,
    borderColor: colors.border,
  },
  badgeDot:  { width: 5, height: 5, borderRadius: 3 },
  badgeText: { fontSize: 9, fontFamily: "Cairo_700Bold", color: colors.textSecondary },

  cardDate: { fontSize: 9, fontFamily: "Cairo_400Regular", color: colors.textMuted, marginTop: 2 },
  cardActions: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 1, direction: "rtl" },
  playButton: {
    flexDirection: "row", alignItems: "center", gap: 5,
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: 9,
    backgroundColor: colors.accent, borderWidth: 1,
    borderColor: colors.accentBorder,
  },
  playButtonText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.buttonText },
  galleryButton: {
    flexDirection: "row", alignItems: "center", gap: 4,
    paddingHorizontal: 9, paddingVertical: 6, borderRadius: 9,
    backgroundColor: colors.accentSurface, borderWidth: 1,
    borderColor: colors.accentBorder,
  },
  galleryButtonText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.accent },
  gallerySavedButton: {
    flexDirection: "row", alignItems: "center", gap: 4,
    paddingHorizontal: 9, paddingVertical: 6, borderRadius: 9,
    backgroundColor: colors.success + "18", borderWidth: 1,
    borderColor: colors.success + "40",
  },
  gallerySavedText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.success },

  deleteBtn: {
    width: 40, height: 40, borderRadius: 12,
    backgroundColor: colors.destructiveSurface, borderWidth: 1,
    borderColor: colors.destructiveBorder, alignItems: "center", justifyContent: "center",
    flexShrink: 0,
  },

  scrollContent: { paddingHorizontal: 14, paddingTop: 12, gap: 16 },
  homeContent: { gap: 16 },
  tvHomeContent: { gap: 20 },
  detailContent: { gap: 14 },
  tvDetailContent: { gap: 18 },
  activeSection: { gap: 8 },
  completedSection: { gap: 10 },

  searchBar: {
    minHeight: 48, flexDirection: "row", alignItems: "center", gap: 9, direction: "ltr",
    paddingHorizontal: 13, borderRadius: 15, backgroundColor: colors.input,
    borderWidth: 1, borderColor: colors.border,
  },
  searchInput: {
    flex: 1, height: 40, paddingVertical: 0, includeFontPadding: false,
    textAlignVertical: "center", color: colors.textPrimary,
    fontSize: 13, fontFamily: "Cairo_400Regular", textAlign: "right",
  },
  completedHeading: {
    minHeight: 24, flexDirection: "row", alignItems: "center",
    justifyContent: "space-between", direction: "ltr",
  },
  completedTitleGroup: { flexDirection: "row", alignItems: "center", gap: 6, direction: "rtl" },
  completedTitle: { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
  workGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", direction: "rtl" },
  tvWorkGrid: { justifyContent: "flex-start" },
  workCard: {
    marginBottom: 1, overflow: "hidden", borderRadius: 16,
    backgroundColor: colors.card, borderWidth: 1.5, borderColor: colors.border,
  },
  workPoster: { width: "100%", height: 196, overflow: "hidden", position: "relative", backgroundColor: colors.surfaceElevated },
  workPosterImage: { width: "100%", height: "100%" },
  tvWorkPoster: { height: 225 },
  workPosterTop: {
    position: "absolute", top: 9, left: 9, right: 9,
    flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 5, direction: "ltr",
  },
  workSizeBadge: {
    paddingHorizontal: 8, paddingVertical: 4, borderRadius: 9,
    backgroundColor: "rgba(9,10,12,0.78)", borderWidth: 1, borderColor: "rgba(255,255,255,0.18)",
  },
  workSizeText: { color: "#FFFFFF", fontSize: 9, lineHeight: 13, fontFamily: "Cairo_800ExtraBold" },
  workCountBadge: {
    maxWidth: "76%", flexDirection: "row", alignItems: "center", gap: 4,
    paddingHorizontal: 8, paddingVertical: 4, borderRadius: 15,
    backgroundColor: colors.accent, borderWidth: 1, borderColor: colors.accentBorder,
  },
  workCountText: { color: colors.buttonText, fontSize: 8, lineHeight: 13, fontFamily: "Cairo_700Bold" },
  workPosterBottom: { position: "absolute", left: 10, right: 10, bottom: 10, gap: 3 },
  workTitle: { color: "#FFFFFF", fontSize: 12, lineHeight: 18, fontFamily: "Cairo_800ExtraBold", textAlign: "right" },
  workPosterMeta: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4, direction: "rtl" },
  workMetaText: { flex: 1, color: "rgba(255,255,255,0.84)", fontSize: 8, lineHeight: 13, fontFamily: "Cairo_400Regular", textAlign: "right" },
  workOpenText: { color: "#FFFFFF", fontSize: 9, lineHeight: 14, fontFamily: "Cairo_700Bold" },
  workFooter: {
    minHeight: 34, paddingHorizontal: 8, paddingVertical: 5,
    flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between",
    gap: 6, backgroundColor: colors.card, borderTopWidth: 1, borderTopColor: colors.border, direction: "ltr",
  },
  workFooterLabel: { flex: 1, minWidth: 0, color: colors.textPrimary, fontSize: 10, lineHeight: 15, fontFamily: "Cairo_700Bold", textAlign: "right" },
  workEnterButton: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 9, backgroundColor: colors.accent },
  workEnterText: { color: colors.buttonText, fontSize: 10, lineHeight: 14, fontFamily: "Cairo_700Bold" },
  searchEmpty: { minHeight: 76, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  searchEmptyText: { color: colors.textMuted, fontSize: 11, fontFamily: "Cairo_400Regular" },

  detailHero: {
    minHeight: 144, flexDirection: "row", alignItems: "center", gap: 9, direction: "ltr",
    padding: 10, borderRadius: 18, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border,
  },
  tvDetailHero: { minHeight: 190, padding: 18, gap: 18 },
  detailInfo: { flex: 1, minWidth: 0, alignItems: "flex-end", gap: 6, direction: "rtl" },
  detailBadges: { width: "100%", flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 },
  detailCountBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10, backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder },
  detailCountText: { color: colors.accent, fontSize: 9, lineHeight: 14, fontFamily: "Cairo_700Bold" },
  detailSizeBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border },
  detailSizeText: { color: colors.textSecondary, fontSize: 9, lineHeight: 14, fontFamily: "Cairo_700Bold" },
  detailTitle: { width: "100%", color: colors.textPrimary, fontSize: 15, lineHeight: 22, fontFamily: "Cairo_800ExtraBold", textAlign: "right" },
  detailDescription: { width: "100%", color: colors.textSecondary, fontSize: 10, lineHeight: 16, fontFamily: "Cairo_400Regular", textAlign: "right" },
  detailActions: { width: "100%", flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7, direction: "rtl", marginTop: 2 },
  detailPlayButton: { minHeight: 37, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 10, borderRadius: 12, backgroundColor: colors.accent },
  detailPlayText: { color: colors.buttonText, fontSize: 10, lineHeight: 15, fontFamily: "Cairo_700Bold" },
  detailListButton: { minHeight: 37, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, paddingHorizontal: 9, borderRadius: 12, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border },
  detailListText: { color: colors.textPrimary, fontSize: 9, lineHeight: 14, fontFamily: "Cairo_700Bold" },
  detailPosterWrap: { width: 68, height: 100, flexShrink: 0, position: "relative", borderRadius: 12, overflow: "hidden", backgroundColor: colors.surfaceElevated },
  detailPoster: { width: "100%", height: "100%" },
  detailPosterCount: { position: "absolute", left: 3, right: 3, bottom: 4, alignItems: "center", paddingVertical: 2, borderRadius: 7, backgroundColor: "rgba(9,10,12,0.78)" },
  detailPosterCountText: { color: "#FFFFFF", fontSize: 8, lineHeight: 12, fontFamily: "Cairo_700Bold" },
  detailSectionHeader: { minHeight: 32, flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", gap: 8, direction: "ltr", marginTop: 1 },
  detailSectionTitleGroup: { flexDirection: "row", alignItems: "center", gap: 6, direction: "rtl" },
  detailSectionTitle: { color: colors.textPrimary, fontSize: 12, lineHeight: 18, fontFamily: "Cairo_800ExtraBold" },
  detailSectionHint: { color: colors.textSecondary, fontSize: 9, lineHeight: 14, fontFamily: "Cairo_400Regular", textAlign: "left" },
  episodeNumberBadge: { position: "absolute", top: 4, right: 4, paddingHorizontal: 5, paddingVertical: 2, borderRadius: 6, backgroundColor: "rgba(9,10,12,0.78)" },
  episodeNumberText: { color: "#FFFFFF", fontSize: 8, lineHeight: 11, fontFamily: "Cairo_800ExtraBold" },
  tvActiveCard: { padding: 16, gap: 12 },
  tvEpisodeCard: { minHeight: 110, padding: 12, gap: 12 },
  tvEpisodePosterWrap: { width: 88, height: 100 },
  tvWorkCard: { maxWidth: 360 },
  tvDetailPosterWrap: { width: 90, height: 128 },
  tvDetailTitle: { fontSize: 19, lineHeight: 28 },
  tvDetailSectionTitle: { fontSize: 16, lineHeight: 24 },
  /* Empty */
  emptyWrap: {
    position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
    alignItems: "center", justifyContent: "center",
    paddingHorizontal: 40, gap: 14, pointerEvents: "none" as any,
  },
  emptyIcon: {
    width: 80, height: 80, borderRadius: 28,
    backgroundColor: colors.accentSurface, borderWidth: 1,
    borderColor: colors.accentBorder, alignItems: "center", justifyContent: "center",
  },
  emptyTitle: { fontSize: 17, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "center" },
  emptyDesc:  { fontSize: 13, fontFamily: "Cairo_400Regular", color: colors.textMuted, textAlign: "center", lineHeight: 20 },
  /* Custom Download Folders */
  foldersWrap: { gap: 8, marginBottom: 4 },
  foldersStrip: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    paddingVertical: 2,
  },
  folderTab: {
    minHeight: 34,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 11,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
  },
  folderAddTab: {
    backgroundColor: colors.accentSurface,
    borderColor: colors.accentBorder,
  },
  folderTabActive: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  folderTabText: {
    color: colors.textPrimary,
    fontSize: 11,
    lineHeight: 16,
    fontFamily: "Cairo_700Bold",
    maxWidth: 150,
  },
  folderTabTextActive: {
    color: "#FFFFFF",
  },
  activeFolderBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    direction: "ltr",
  },
  activeFolderTitleWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 7,
  },
  activeFolderTitle: {
    color: colors.textPrimary,
    fontSize: 12,
    lineHeight: 18,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
  },
  activeFolderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  folderActionChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 9,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  folderDeleteChip: {
    backgroundColor: "rgba(239,68,68,0.1)",
    borderColor: "rgba(239,68,68,0.32)",
  },
  folderActionText: {
    color: colors.textPrimary,
    fontSize: 10,
    lineHeight: 14,
    fontFamily: "Cairo_700Bold",
  },
  workFolderBadge: {
    alignSelf: "flex-end",
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 7,
    backgroundColor: "rgba(9,10,12,0.82)",
    borderWidth: 1,
    marginBottom: 2,
    maxWidth: "100%",
  },
  workFolderBadgeText: {
    color: "#FFFFFF",
    fontSize: 9,
    lineHeight: 13,
    fontFamily: "Cairo_700Bold",
    maxWidth: 110,
  },
  workFolderBtn: {
    width: 30,
    height: 28,
    borderRadius: 8,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  workFooterMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row-reverse",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  folderEmptyBox: {
    padding: 22,
    borderRadius: 16,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    gap: 8,
  },
  folderEmptyTitle: {
    color: colors.textPrimary,
    fontSize: 13,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "center",
  },
  folderEmptySub: {
    color: colors.textSecondary,
    fontSize: 11,
    lineHeight: 18,
    fontFamily: "Cairo_400Regular",
    textAlign: "center",
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.68)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  modalCard: {
    width: "100%",
    maxWidth: 400,
    borderRadius: 18,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    gap: 12,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    direction: "ltr",
  },
  modalCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: colors.surfaceElevated,
    alignItems: "center",
    justifyContent: "center",
  },
  modalTitleWrap: {
    flex: 1,
    alignItems: "flex-end",
    gap: 2,
  },
  modalTitle: {
    color: colors.textPrimary,
    fontSize: 15,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
  },
  modalSubtitle: {
    color: colors.textSecondary,
    fontSize: 11,
    fontFamily: "Cairo_400Regular",
    textAlign: "right",
  },
  modalList: {
    maxHeight: 260,
  },
  modalFolderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 8,
    direction: "ltr",
  },
  modalFolderRowRight: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 9,
  },
  modalFolderName: {
    color: colors.textPrimary,
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
  },
  modalEmptyHint: {
    color: colors.textMuted,
    fontSize: 12,
    lineHeight: 19,
    fontFamily: "Cairo_400Regular",
    textAlign: "center",
    paddingVertical: 14,
  },
  modalInput: {
    height: 44,
    borderRadius: 12,
    paddingHorizontal: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.textPrimary,
    fontSize: 13,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
  },
  modalErrorText: {
    color: "#EF4444",
    fontSize: 11,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
  },
  colorRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 4,
  },
  colorDot: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  colorDotSelected: {
    borderWidth: 2,
    borderColor: "#FFFFFF",
  },
  modalFooterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 4,
    direction: "ltr",
  },
  modalCancelBtn: {
    flex: 1,
    height: 42,
    borderRadius: 12,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  modalCancelBtnText: {
    color: colors.textPrimary,
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
  modalSaveBtn: {
    flex: 1,
    height: 42,
    borderRadius: 12,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  modalPrimaryBtn: {
    height: 42,
    borderRadius: 12,
    backgroundColor: colors.accent,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  modalPrimaryBtnText: {
    color: colors.buttonText,
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
});
