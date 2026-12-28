/**
 * Nova Download Service
 *
 * Manages offline video downloads outside React screens:
 * - Phone-side direct HLS `.ts` segment downloader (concurrent chunks, 0% VPS ffmpeg)
 * - JS `DownloadResumable` for direct MP4s and Range-less streams
 * - Automatic fallback to another server for the same title on failure;
 *   video traffic stays phone-to-CDN (Telegram NOVA VIP download blocked)
 * - Android `DownloadManager` strictly for direct external progressive MP4 CDNs
 * - Max-2 concurrent download queue, safe foreground native reconciliation, and
 *   100%-complete disk-verified finalization.
 */
import { Alert, AppState, Platform } from "react-native";
import * as FileSystem from "expo-file-system";
import * as MediaLibrary from "expo-media-library";
import * as Notifications from "expo-notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import { recordSuccessfulDownload } from "./adPolicy";
import { getAuthToken, getDownloadToken } from "./secureApi";
import { getNativeIntegrityHeaders } from "./runtimeIntegrity";
import { getBaseUrl } from "./baseUrl";
import {
  collectExternalSubtitleCandidates,
  extractSubtitleTracksFromHlsManifest,
  subtitleTrackPathForVideo,
} from "./offlineSubtitleLogic.mjs";
import {
  openSequentialPartWriter,
  readFileHeadBytes,
  type SequentialPartWriter,
} from "./nextFileBridge.mjs";
import { isFirstPartyVpsUrl } from "./hybridStreamLogic.mjs";
import { computeIdleTimeoutMs, applyDirectDownloadHeaders,
} from "./downloadProbeLogic.mjs";
import {
  buildHlsManifestCandidates,
  buildRefererHeaders,
  computeHlsSegmentConcurrency,
  decodeBase64Utf8,
  parseMasterM3u8,
  parseMediaM3u8,
  selectBestHlsVariant,
} from "./hlsDownloaderLogic.mjs";
import {
  canReconcileNativeRecordWithoutCancel,
  isDubbedStreamProxyUrl,
  isHlsDownloadCandidate,
  pickQueuedEntriesToStart,
  prepareDownloadRequestUrl,
  isNovaVipDownloadSource,
  isVpsProxyWrapperUrl,
  unwrapVpsProxyUrl,
  shouldFinalizeNativeDownload,
  shouldUseNativeDownloadManager,
} from "./downloadRoutingLogic.mjs";
import {
  MIN_VALID_VIDEO_BYTES,
  detectHlsContainerExtension,
  replaceVideoExtension,
  stripFakeImagePrefixFromTsSegment,
  validateCompletedMediaFile,
} from "./downloadIntegrityLogic.mjs";
import {
  SAF_MEMORY_MAX_BYTES,
  classifyGalleryError,
  needsRenamedTempCopy,
  planGallerySave,
  sanitizeExportBaseName,
  sizeBucket,
} from "./gallerySaveLogic.mjs";
import { logCrash } from "./crashLogger";
import {
  cancelNativeHlsDownload,
  enqueueNativeDownload,
  forgetNativeDownload,
  forgetNativeHlsDownload,
  hasNativeHlsDownloader,
  isNativeDownloadAvailable,
  listNativeDownloads,
  listNativeHlsDownloads,
  pauseNativeHlsDownload,
  removeNativeDownload,
  resumeNativeHlsDownload,
  startNativeHlsDownload,
  type NativeDownloadRecord,
} from "expo-nova-download";

const DOWNLOADS_KEY = "nova-downloads-v3";
const ACTIVE_PENDING_KEY = "nova-downloads-active-v2";
const DOWNLOADS_ROOT = `${FileSystem.documentDirectory ?? ""}downloads/`;
const MAX_RETRIES = 3;
const MAX_CONCURRENT_JS_DOWNLOADS = 2;
const HLS_SEGMENT_RETRIES = 3;
const HLS_BUFFER_WINDOW_SEGMENTS = 32;
const HLS_BUFFER_MAX_BYTES = 40 * 1024 * 1024;
const NOTIFICATION_CHANNEL = "nova-downloads";
const MOBILE_CLIENT_ID = "nova-film-mobile-v1";
const MOBILE_PACKAGE_NAME =
  Constants.expoConfig?.android?.package ||
  Constants.expoConfig?.ios?.bundleIdentifier ||
  "com.nova.film";
const MOBILE_VERSION = Constants.expoConfig?.version || "1.1.0";
const DIRECT_CDN_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36";

export interface OfflineSubtitleTrack {
  lang: string;
  label: string;
  localPath: string;
}

export interface DownloadItem {
  id: string;
  animeId: number;
  ep: number;
  title: string;
  cover: string;
  site: string;
  quality: string;
  localPath: string;
  subtitleLocalPath?: string;
  subtitleTracks?: OfflineSubtitleTrack[];
  fileSize: number;
  downloadedAt: number;
  galleryAssetId?: string;
  gallerySavedAt?: number;
  gallerySavedVia?: "gallery" | "saf";
  galleryExportUri?: string;
}

export interface ActiveDownload {
  id: string;
  animeId: number;
  ep: number;
  title: string;
  cover: string;
  site: string;
  quality: string;
  progress: number;
  bytesWritten: number;
  totalBytes: number;
  retryCount: number;
  status: "downloading" | "paused" | "error";
  errorMessage?: string;
  /** Android DownloadManager jobs cannot be paused from the JS bridge. */
  pauseSupported?: boolean;
  /** True while waiting in the max-2 concurrency queue. */
  queued?: boolean;
  /** True while phone-side direct HLS segment downloading is active. */
  hlsDirect?: boolean;
  segmentsDone?: number;
  segmentsTotal?: number;
  cancelFn: () => void;
}

export interface DownloadAlternative {
  url: string;
  headers?: Record<string, string>;
  hlsManifestUrl?: string;
  mediaType?: "hls" | "mp4";
  site?: string;
  quality?: string;
}

export interface StartDownloadParams {
  animeId: number;
  ep: number;
  title: string;
  cover: string;
  site: string;
  quality: string;
  url: string;
  authToken?: string | null;
  downloadToken?: string | null;
  subtitleUrl?: string;
  englishSubtitleUrl?: string;
  subtitleTracks?: Array<{ lang: string; label?: string; url: string }>;
  /** Original/proxied HLS manifest used to download segments directly on phone & extract embedded subtitles. */
  hlsManifestUrl?: string;
  headers?: Record<string, string>;
  mediaType?: "hls" | "mp4";
  /** Same-title fallback servers (original order, same quality first).
   *  Tried automatically when this source fails/expires; the visible
   *  server list is never deleted or reordered. */
  alternatives?: DownloadAlternative[];
}

export class GalleryPermissionError extends Error {
  readonly canAskAgain: boolean;

  constructor(canAskAgain: boolean) {
    super("يلزم السماح للتطبيق بحفظ الفيديو في معرض الجهاز.");
    this.name = "GalleryPermissionError";
    this.canAskAgain = canAskAgain;
  }
}

/** Classified, user-facing Arabic failure for gallery/folder saves. */
export class GallerySaveError extends Error {
  readonly code: string;
  constructor(code: string, messageAr: string) {
    super(messageAr);
    this.name = "GallerySaveError";
    this.code = code;
  }
}

type DownloadOptions = {
  headers?: Record<string, string>;
  sessionType?: FileSystem.FileSystemSessionType;
};

type ResumeState = {
  url: string;
  fileUri: string;
  options: DownloadOptions;
  resumeData?: string;
};

type PersistedActive = Omit<ActiveDownload, "cancelFn"> & {
  url: string;
  localPath: string;
  subtitleUrl?: string;
  englishSubtitleUrl?: string;
  subtitleTracks?: Array<{ lang: string; label?: string; url: string }>;
  hlsManifestUrl?: string;
  headers?: Record<string, string>;
  mediaType?: "hls" | "mp4";
  alternatives?: DownloadAlternative[];
  resumeState?: ResumeState;
};

type RuntimeDownload = ActiveDownload & {
  params: StartDownloadParams;
  localPath: string;
  resumable?: FileSystem.DownloadResumable;
  hlsAbortController?: AbortController;
  nativeJobId?: number;
  nativeHls?: boolean;
  nativePollTimer?: ReturnType<typeof setTimeout>;
  nativeCompleteStablePolls?: number;
  resumeState?: ResumeState;
  notificationAt: number;
  notificationPromise?: Promise<void>;
  startedAt: number;
  progressTicker?: ReturnType<typeof setInterval>;
  runningWorker?: boolean;
};

const active = new Map<string, RuntimeDownload>();
const listeners = new Set<() => void>();
let notificationsReady: Promise<boolean> | null = null;
let persistQueue = Promise.resolve();
let restoreNativeInFlight: Promise<void> | null = null;
let lastProgressNotifyAt = 0;
let lastProgressPersistAt = 0;
let progressNotifyTimer: ReturnType<typeof setTimeout> | null = null;

function isPaused(entry: RuntimeDownload): boolean {
  return entry.status === "paused";
}

function variantKey(value: string | undefined): string {
  return String(value || "auto")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "auto";
}

export function makeDownloadId(
  animeId: number,
  ep: number,
  site?: string,
  quality?: string,
): string {
  const base = `${animeId}_ep${ep}`;
  return site ? `${base}_${variantKey(site)}_${variantKey(quality)}` : base;
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} كيلوبايت`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} ميجابايت`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} جيجابايت`;
}

function safePathSegment(value: string): string {
  const cleaned = (value || "anime")
    .normalize("NFKC")
    .replace(/[^\u0600-\u06FF\u0621-\u064Aa-zA-Z0-9 _-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
  return cleaned.slice(0, 80) || "anime";
}

function localPathFor(params: StartDownloadParams): string {
  const site = safePathSegment(params.site || "source").toLowerCase();
  const quality = variantKey(params.quality);
  return `${DOWNLOADS_ROOT}${safePathSegment(params.title)}/${site}/${params.ep}-${quality}.mp4`;
}

function localFileUri(path: string): string {
  if (!path) return path;
  if (path.startsWith("file://")) return path;
  return path.startsWith("/") ? `file://${path}` : path;
}

function subtitlePathForVideo(videoPath: string): string {
  return /\.(?:mp4|ts|m4v|mkv|webm)$/i.test(videoPath)
    ? videoPath.replace(/\.(?:mp4|ts|m4v|mkv|webm)$/i, ".vtt")
    : `${videoPath}.vtt`;
}

async function ensureDirectoryFor(fileUri: string): Promise<void> {
  const slash = fileUri.lastIndexOf("/");
  const directory = slash > 0 ? fileUri.slice(0, slash + 1) : DOWNLOADS_ROOT;
  const info = await FileSystem.getInfoAsync(directory);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  }
}

export async function ensureDownloadsDir(): Promise<void> {
  await ensureDirectoryFor(`${DOWNLOADS_ROOT}placeholder`);
}

export async function getDownloads(): Promise<DownloadItem[]> {
  try {
    const raw = await AsyncStorage.getItem(DOWNLOADS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed as DownloadItem[] : [];
  } catch {
    return [];
  }
}

async function saveDownloads(items: DownloadItem[]): Promise<void> {
  await AsyncStorage.setItem(DOWNLOADS_KEY, JSON.stringify(items));
}

/** Only a non-empty file is considered playable. */
export async function isDownloaded(
  animeId: number,
  ep: number,
  site?: string,
  quality?: string,
): Promise<DownloadItem | null> {
  const items = await getDownloads();
  const exactId = site ? makeDownloadId(animeId, ep, site, quality) : "";
  const item = items
    .filter((entry) => entry.animeId === animeId && entry.ep === ep)
    .filter((entry) => !exactId || entry.id === exactId)
    .sort((a, b) => b.downloadedAt - a.downloadedAt)[0];
  if (!item) return null;

  try {
    const uri = localFileUri(item.localPath);
    const info = await FileSystem.getInfoAsync(uri, { size: true });
    if (info.exists && ((info as { size?: number }).size ?? 0) >= MIN_VALID_VIDEO_BYTES) return item;
    if (uri !== item.localPath) {
      const altInfo = await FileSystem.getInfoAsync(item.localPath, { size: true });
      if (altInfo.exists && ((altInfo as { size?: number }).size ?? 0) >= MIN_VALID_VIDEO_BYTES) return item;
    }
  } catch {
    // Treat an unreadable file exactly like a missing file.
  }

  await saveDownloads(items.filter((entry) => entry.id !== item.id));
  return null;
}

async function deleteSubtitleSidecars(
  item: Pick<DownloadItem, "localPath" | "subtitleLocalPath" | "subtitleTracks">,
): Promise<void> {
  const paths = new Set<string>();
  if (item.subtitleLocalPath) paths.add(localFileUri(item.subtitleLocalPath));
  if (Array.isArray(item.subtitleTracks)) {
    for (const tr of item.subtitleTracks) {
      if (tr?.localPath) paths.add(localFileUri(tr.localPath));
    }
  }
  if (item.localPath && !item.localPath.endsWith("/index.m3u8")) {
    const uri = localFileUri(item.localPath);
    paths.add(subtitleTrackPathForVideo(uri, "ar"));
    paths.add(subtitleTrackPathForVideo(uri, "en"));
    const stem = uri.replace(/\.[^./]+$/, "");
    if (stem) paths.add(`${stem}.vtt`);
  }
  await Promise.allSettled(
    Array.from(paths).map((p) => FileSystem.deleteAsync(p, { idempotent: true })),
  );
}

export async function deleteDownload(item: DownloadItem): Promise<void> {
  const uri = localFileUri(item.localPath);
  if (uri.endsWith("/index.m3u8")) {
    const dir = uri.slice(0, -"/index.m3u8".length);
    try { await FileSystem.deleteAsync(dir, { idempotent: true }); } catch {}
  } else {
    try { await FileSystem.deleteAsync(uri, { idempotent: true }); } catch {}
    if (uri !== item.localPath) {
      try { await FileSystem.deleteAsync(item.localPath, { idempotent: true }); } catch {}
    }
  }
  try { await FileSystem.deleteAsync(`${uri}.part`, { idempotent: true }); } catch {}
  await deleteSubtitleSidecars(item);
  const items = await getDownloads();
  await saveDownloads(items.filter((entry) => entry.id !== item.id));
}

/**
 * Copies a completed app download into the device gallery, or — when the
 * gallery path is known to fail and the file is small enough — into a
 * user-chosen folder via SAF. The app-private file always remains intact.
 *
 * Verified native limits (see gallerySaveLogic.mjs): media-library copies
 * with a single transferTo (fails around 2 GiB), and expo-file-system
 * copyAsync cannot write to a SAF destination, so SAF export is a
 * memory-bound base64 write capped at SAF_MEMORY_MAX_BYTES, never a
 * streaming copy for large films.
 */
const GALLERY_LEGACY_STORAGE_BLOCKED = false;
const GALLERY_ALBUM_NAME = "NOVA FILM";
const GALLERY_APP_TAG = "nova-film";

function logGallerySaveFailure(stage: string, code: string, ext: string, sizeBytes: number): void {
  // Privacy-safe context only: app, Android API, extension, size bucket,
  // stage and classified code. Never title, path or exact size.
  try {
    logCrash({
      type: "js",
      message: `gallery-save-failed app=${GALLERY_APP_TAG} androidApi=${Platform.OS === "android" ? Platform.Version : Platform.OS} ext=${ext || "unknown"} sizeBucket=${sizeBucket(sizeBytes)} stage=${stage} code=${code}`,
      context: "gallery-save",
      isFatal: false,
    }).catch(() => {});
  } catch {}
}

function confirmSafExport(reasonCode: string): Promise<boolean> {
  const why =
    reasonCode === "legacy_android"
      ? "إصدار أندرويد في جهازك لا يسمح لهذا التطبيق بالحفظ في المعرض مباشرة."
      : reasonCode === "container_folder"
        ? "صيغة هذا الملف قد لا تظهر في معرض الجهاز."
        : "تعذّر الحفظ في المعرض.";
  return new Promise((resolve) => {
    Alert.alert(
      "الحفظ في مجلد تختاره",
      `${why} يمكن حفظ نسخة في مجلد تختاره بنفسك (مثل مجلد الأفلام أو التنزيلات) دون إذن تخزين عام. اضغط «اختيار مجلد» ثم اختر المجلد في شاشة النظام.`,
      [
        { text: "إلغاء", style: "cancel", onPress: () => resolve(false) },
        { text: "اختيار مجلد", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

async function saveViaSafFolder(
  item: DownloadItem,
  fileUri: string,
  plan: { ext: string; mime: string; code: string },
  sizeBytes: number,
): Promise<DownloadItem> {
  if (sizeBytes > SAF_MEMORY_MAX_BYTES) {
    throw new GallerySaveError(
      "too_large",
      "هذا الملف أكبر من أن يُصدَّر بأمان عبر اختيار مجلد في الإصدار الحالي. يبقى متاحًا داخل التطبيق، والحل الكامل يأتي مع تحديث التطبيق القادم (APK).",
    );
  }
  const confirmed = await confirmSafExport(plan.code);
  if (!confirmed) {
    throw new GallerySaveError("cancelled", "أُلغي الحفظ. لم يُنسخ أي ملف، وبقي الفيديو داخل التطبيق كما هو.");
  }
  let stage = "saf_pick";
  try {
    const perm = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!perm.granted || !perm.directoryUri) {
      throw new GallerySaveError("cancelled", "أُلغي اختيار المجلد، فلم يُحفظ أي ملف. بقي الفيديو داخل التطبيق كما هو.");
    }
    stage = "saf_create";
    const unique = `${(item.downloadedAt || Date.now()).toString(36)}${item.id.replace(/[^a-zA-Z0-9]/g, "").slice(-6)}`;
    const baseName = sanitizeExportBaseName(item.title, item.ep, unique);
    const destUri = await FileSystem.StorageAccessFramework.createFileAsync(
      perm.directoryUri,
      baseName,
      plan.mime,
    );
    stage = "saf_write";
    const base64 = await FileSystem.readAsStringAsync(fileUri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    await FileSystem.writeAsStringAsync(destUri, base64, {
      encoding: FileSystem.EncodingType.Base64,
    });
    stage = "saf_verify";
    try {
      const info = await FileSystem.getInfoAsync(destUri, { size: true });
      const written = (info as { size?: number }).size;
      if (info.exists && typeof written === "number" && written > 0 && written !== sizeBytes) {
        try { await FileSystem.deleteAsync(destUri, { idempotent: true }); } catch {}
        throw new GallerySaveError(
          "unknown",
          "لم يكتمل نسخ الملف إلى المجلد المختار، فحذفنا النسخة الناقصة. تحقق من المساحة وحاول مرة أخرى.",
        );
      }
    } catch (error) {
      if (error instanceof GallerySaveError) throw error;
      /* Size probe is best-effort on SAF URIs; the write itself resolved. */
    }
    const updated: DownloadItem = {
      ...item,
      galleryAssetId: undefined,
      gallerySavedAt: Date.now(),
      gallerySavedVia: "saf",
      galleryExportUri: destUri,
    };
    const items = await getDownloads();
    await saveDownloads(items.map((entry) => (entry.id === item.id ? updated : entry)));
    return updated;
  } catch (error) {
    if (error instanceof GallerySaveError) {
      if (error.code !== "cancelled") logGallerySaveFailure(stage, error.code, plan.ext, sizeBytes);
      throw error;
    }
    const classified = classifyGalleryError(
      error instanceof Error ? error.message : String(error),
      { sizeBytes, ext: plan.ext },
    );
    logGallerySaveFailure(stage, classified.code, plan.ext, sizeBytes);
    throw new GallerySaveError(classified.code, classified.messageAr);
  }
}

export async function saveDownloadToGallery(item: DownloadItem): Promise<DownloadItem> {
  if (Platform.OS === "web") {
    throw new GallerySaveError("unsupported", "حفظ الفيديو في معرض الجهاز متاح على الهاتف فقط.");
  }

  const fileUri = localFileUri(item.localPath);
  const info = await FileSystem.getInfoAsync(fileUri, { size: true });
  const size = (info as { size?: number }).size ?? 0;
  if (!info.exists || size < MIN_VALID_VIDEO_BYTES) {
    logGallerySaveFailure("validate", "missing", "", size);
    throw new GallerySaveError(
      "missing",
      "ملف الفيديو غير مكتمل أو لم يعد موجودًا على الجهاز. أعد تنزيله ثم حاول الحفظ.",
    );
  }

  // A previous save may have been deleted from the gallery since; only
  // short-circuit when the asset verifiably still exists.
  if (item.galleryAssetId) {
    try {
      const existing = await MediaLibrary.getAssetInfoAsync(item.galleryAssetId);
      if (existing && existing.id) return item;
    } catch {
      /* Stale asset id or unreadable: fall through and save again. */
    }
  }

  let headBytes: Uint8Array | null = null;
  try {
    headBytes = readFileHeadBytes(fileUri, 512);
  } catch {
    headBytes = null;
  }
  let freeBytes: number | null = null;
  try {
    const free = await (FileSystem as any).getFreeDiskStorageAsync?.();
    if (typeof free === "number" && Number.isFinite(free) && free >= 0) freeBytes = free;
  } catch {
    freeBytes = null; // Unknown free space never blocks the attempt.
  }

  const plan = (planGallerySave as any)({
    platform: Platform.OS,
    androidApiLevel: Platform.OS === "android" ? Number(Platform.Version) : null,
    sizeBytes: size,
    localPath: item.localPath,
    headBytes,
    freeBytes,
    legacyStorageBlocked: GALLERY_LEGACY_STORAGE_BLOCKED,
  });

  if (plan.action === "blocked") {
    logGallerySaveFailure("plan", plan.code, plan.ext, size);
    throw new GallerySaveError(plan.code, plan.messageAr || "تعذّر الحفظ في المعرض.");
  }
  if (plan.action === "saf") {
    return saveViaSafFolder(item, fileUri, plan, size);
  }

  const permission = await MediaLibrary.requestPermissionsAsync(true);
  if (permission.status !== "granted") {
    if (Platform.OS === "android" && size <= SAF_MEMORY_MAX_BYTES) {
      return saveViaSafFolder(item, fileUri, { ...plan, code: "permission_fallback" }, size);
    }
    logGallerySaveFailure("permission", "permission", plan.ext, size);
    throw new GalleryPermissionError(permission.canAskAgain !== false);
  }

  // If the real container differs from the stored extension (e.g. MKV
  // stored as .mp4), copy to a correctly named temp file first so the
  // gallery records the right name/MIME. The original is never renamed.
  let sourceUri = fileUri;
  let tempUri: string | null = null;
  if (needsRenamedTempCopy(plan)) {
    if (freeBytes != null && freeBytes < size * 2) {
      logGallerySaveFailure("plan", "space", plan.ext, size);
      throw new GallerySaveError(
        "space",
        `لا توجد مساحة كافية للحفظ بصيغة صحيحة: يحتاج الأمر نحو ${formatFileSize(size * 2)} مؤقتًا، والمتاح ${formatFileSize(freeBytes)}. حرّر مساحة ثم حاول مرة أخرى.`,
      );
    }
    try {
      const unique = `${Date.now().toString(36)}${item.id.replace(/[^a-zA-Z0-9]/g, "").slice(-6)}`;
      const tempName = `${sanitizeExportBaseName(item.title, item.ep, unique)}${plan.ext}`;
      tempUri = `${DOWNLOADS_ROOT}gallery-export/${tempName}`;
      await ensureDirectoryFor(tempUri);
      await FileSystem.copyAsync({ from: fileUri, to: tempUri });
      sourceUri = tempUri;
    } catch {
      tempUri = null;
      sourceUri = fileUri; // Fall back to the original name rather than fail.
    }
  }

  let asset: MediaLibrary.Asset;
  try {
    asset = await MediaLibrary.createAssetAsync(sourceUri);
  } catch (error) {
    if (tempUri) {
      try { await FileSystem.deleteAsync(tempUri, { idempotent: true }); } catch {}
    }
    if (Platform.OS === "android" && size <= SAF_MEMORY_MAX_BYTES) {
      return saveViaSafFolder(item, fileUri, { ...plan, code: "gallery_fallback" }, size);
    }
    const classified = classifyGalleryError(
      error instanceof Error ? error.message : String(error),
      { sizeBytes: size, ext: plan.ext },
    );
    logGallerySaveFailure("create_asset", classified.code, plan.ext, size);
    throw new GallerySaveError(classified.code, classified.messageAr);
  }
  if (tempUri) {
    try { await FileSystem.deleteAsync(tempUri, { idempotent: true }); } catch {}
  }

  try {
    const existingAlbum = await MediaLibrary.getAlbumAsync(GALLERY_ALBUM_NAME);
    if (existingAlbum) {
      await MediaLibrary.addAssetsToAlbumAsync([asset], existingAlbum, false);
    } else {
      await MediaLibrary.createAlbumAsync(GALLERY_ALBUM_NAME, asset, false);
    }
  } catch {
    /* Asset is already in the gallery; album placement is best-effort and
       must not turn a successful save into a reported failure. */
    logGallerySaveFailure("album", "album_failed", plan.ext, size);
  }

  const updated: DownloadItem = {
    ...item,
    galleryAssetId: asset.id,
    gallerySavedAt: Date.now(),
    gallerySavedVia: "gallery",
    galleryExportUri: undefined,
  };
  const items = await getDownloads();
  await saveDownloads(items.map((entry) => (entry.id === item.id ? updated : entry)));
  return updated;
}

export async function clearAllDownloads(): Promise<void> {
  const items = await getDownloads();
  await Promise.allSettled(items.flatMap((item) => [
    item.localPath.endsWith("/index.m3u8")
      ? FileSystem.deleteAsync(localFileUri(item.localPath.slice(0, -"/index.m3u8".length)), { idempotent: true })
      : FileSystem.deleteAsync(localFileUri(item.localPath), { idempotent: true }),
    deleteSubtitleSidecars(item),
  ]));
  await AsyncStorage.removeItem(DOWNLOADS_KEY);
}

function persistActive(): void {
  const records: PersistedActive[] = Array.from(active.values())
    // Android DownloadManager owns these jobs and restores them itself. Saving
    // them as JS resumables would make a reopened app start a duplicate task.
    .filter((entry) => entry.nativeJobId == null && !entry.nativeHls)
    .map((entry) => ({
      id: entry.id,
      animeId: entry.animeId,
      ep: entry.ep,
      title: entry.title,
      cover: entry.cover,
      site: entry.site,
      quality: entry.quality,
      progress: entry.progress,
      bytesWritten: entry.bytesWritten,
      totalBytes: entry.totalBytes,
      retryCount: entry.retryCount,
      status: entry.status,
      queued: entry.queued,
      url: entry.params.url,
      localPath: entry.localPath,
      subtitleUrl: entry.params.subtitleUrl,
      englishSubtitleUrl: entry.params.englishSubtitleUrl,
      subtitleTracks: entry.params.subtitleTracks,
      hlsManifestUrl: entry.params.hlsManifestUrl,
      headers: entry.params.headers,
      mediaType: entry.params.mediaType,
      alternatives: entry.params.alternatives,
      resumeState: entry.resumeState,
    }));
  persistQueue = persistQueue
    .catch(() => {})
    .then(() => AsyncStorage.setItem(ACTIVE_PENDING_KEY, JSON.stringify(records)))
    .catch(() => {});
}

function isAppActive(): boolean {
  return !AppState.currentState || AppState.currentState === "active";
}

function notifyListeners(): void {
  if (isAppActive()) {
    for (const listener of listeners) {
      try { listener(); } catch {}
    }
  }
  persistActive();
}

function notifyProgressListeners(): void {
  const now = Date.now();
  if (!isAppActive()) {
    if (now - lastProgressPersistAt >= 5_000) {
      lastProgressPersistAt = now;
      persistActive();
    }
    return;
  }
  const elapsed = now - lastProgressNotifyAt;
  if (elapsed >= 500) {
    lastProgressNotifyAt = now;
    for (const listener of listeners) {
      try { listener(); } catch {}
    }
    if (now - lastProgressPersistAt >= 2_500) {
      lastProgressPersistAt = now;
      persistActive();
    }
    return;
  }
  if (progressNotifyTimer) return;
  progressNotifyTimer = setTimeout(() => {
    progressNotifyTimer = null;
    if (!isAppActive()) return;
    lastProgressNotifyAt = Date.now();
    for (const listener of listeners) {
      try { listener(); } catch {}
    }
    const persistAt = Date.now();
    if (persistAt - lastProgressPersistAt >= 2_500) {
      lastProgressPersistAt = persistAt;
      persistActive();
    }
  }, Math.max(80, 500 - elapsed));
}

async function configureNotifications(): Promise<boolean> {
  if (Platform.OS === "web") return false;
  if (!notificationsReady) {
    notificationsReady = (async () => {
      try {
        Notifications.setNotificationHandler({
          handleNotification: async () => ({
            shouldShowBanner: true,
            shouldShowList: true,
            shouldPlaySound: false,
            shouldSetBadge: false,
          }),
        });
        const current = await Notifications.getPermissionsAsync();
        const permission = current.granted
          ? current
          : await Notifications.requestPermissionsAsync();
        if (!permission.granted) return false;
        if (Platform.OS === "android") {
          await Notifications.setNotificationChannelAsync(NOTIFICATION_CHANNEL, {
            name: "تنزيلات Nova",
            importance: Notifications.AndroidImportance.HIGH,
            sound: null,
            vibrationPattern: [0, 0],
            enableVibrate: false,
            showBadge: false,
          });
        }
        return true;
      } catch {
        return false;
      }
    })();
  }
  return notificationsReady;
}

async function dismissDownloadNotification(id: string): Promise<void> {
  if (!(await configureNotifications())) return;
  const identifier = `nova-download-${id}`;
  try { await Notifications.dismissNotificationAsync(identifier); } catch {}
  try { await Notifications.cancelScheduledNotificationAsync(identifier); } catch {}
}

function updateDownloadNotification(entry: RuntimeDownload, force = false): void {
  if (Platform.OS === "web") return;
  if (entry.nativeJobId != null || entry.nativeHls) return;
  const now = Date.now();
  if (!force && now - entry.notificationAt < 800) return;
  entry.notificationAt = now;
  if (entry.notificationPromise) return;

  entry.notificationPromise = (async () => {
    if (!(await configureNotifications())) return;
    const identifier = `nova-download-${entry.id}`;
    const percentage = Math.round(Math.max(0, Math.min(1, entry.progress)) * 100);
    const byteText = entry.bytesWritten > 0 && entry.totalBytes > 0
      ? `${formatFileSize(entry.bytesWritten)} من ${formatFileSize(entry.totalBytes)}`
      : entry.bytesWritten > 0
        ? formatFileSize(entry.bytesWritten)
        : "";
    try {
      await Notifications.scheduleNotificationAsync({
        identifier,
        content: ({
          title: `تنزيل الحلقة ${entry.ep}`,
          body: `${entry.title} · ${percentage}%${byteText ? ` · ${byteText}` : ""}`,
          sticky: true,
          autoDismiss: false,
          sound: false,
          color: "#8B5CF6",
          progress: {
            max: 100,
            current: percentage,
            indeterminate: entry.totalBytes <= 0 && !(entry.segmentsTotal && entry.segmentsTotal > 0),
          },
          data: { downloadId: entry.id },
        } as any),
        trigger: null,
      });
    } catch {}
  })().finally(() => {
    entry.notificationPromise = undefined;
    if (entry.status === "downloading" && !entry.queued && Date.now() - entry.notificationAt >= 800) {
      updateDownloadNotification(entry);
    }
  });
}

function completeNotification(entry: RuntimeDownload, error = false): void {
  if (Platform.OS === "web") return;
  if (entry.nativeJobId != null && !error) return;
  void (async () => {
    await dismissDownloadNotification(entry.id);
    if (await configureNotifications()) {
      try {
        await Notifications.scheduleNotificationAsync({
          identifier: `nova-download-${entry.id}`,
          content: {
            title: "Nova Anime",
            body: error
              ? `فشل تنزيل ${entry.title} — الحلقة ${entry.ep}`
              : `اكتمل تنزيل ${entry.title} — الحلقة ${entry.ep}`,
            sticky: true,
            autoDismiss: false,
            sound: !error,
            color: error ? "#EF4444" : "#34D399",
            data: { downloadId: entry.id, completed: !error },
          },
          trigger: null,
        });
      } catch {}
    }
  })();
}

export function subscribeActiveDownloads(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getActiveDownloadsSnapshot(): ActiveDownload[] {
  return Array.from(active.values()).map(({
    params: _params,
    resumable: _resumable,
    hlsAbortController: _hlsAbortController,
    resumeState: _resumeState,
    notificationAt: _notificationAt,
    notificationPromise: _notificationPromise,
    localPath: _localPath,
    progressTicker: _progressTicker,
    nativePollTimer: _nativePollTimer,
    nativeJobId: _nativeJobId,
    nativeHls: _nativeHls,
    nativeCompleteStablePolls: _nativeCompleteStablePolls,
    startedAt: _startedAt,
    runningWorker: _runningWorker,
    ...item
  }) => item);
}

export function getActiveDownload(animeId: number, ep: number): ActiveDownload | null {
  return getActiveDownloadsSnapshot().find((entry) => entry.id === makeDownloadId(animeId, ep)) ?? null;
}

export function getActiveSiteDownload(animeId: number, ep: number, site: string): ActiveDownload | null {
  return getActiveDownloadsSnapshot().find(
    (entry) => entry.animeId === animeId && entry.ep === ep && entry.site === site,
  ) ?? null;
}

async function cancelActiveDownloadAsync(id: string): Promise<void> {
  const entry = active.get(id);
  if (!entry) return;
  const hadNative = entry.nativeJobId != null;
  const hadNativeHls = Boolean(entry.nativeHls);
  entry.cancelFn();
  active.delete(id);
  if (hadNative) {
    await removeNativeDownload(id).catch(() => false);
  }
  if (hadNativeHls) {
    await cancelNativeHlsDownload(id).catch(() => false);
  }
  void dismissDownloadNotification(id);
  notifyListeners();
  dispatchQueuedDownloads();
}

export function cancelActiveDownload(id: string): void {
  const entry = active.get(id);
  if (!entry) return;
  entry.cancelFn();
  active.delete(id);
  void dismissDownloadNotification(id);
  notifyListeners();
  dispatchQueuedDownloads();
}

/** Pause without deleting the partial file. */
export async function pauseActiveDownload(id: string): Promise<void> {
  const entry = active.get(id);
  if (!entry || entry.nativeJobId != null || entry.status !== "downloading") return;

  stopProgressTicker(entry);
  if (entry.nativePollTimer) {
    clearTimeout(entry.nativePollTimer);
    entry.nativePollTimer = undefined;
  }
  entry.status = "paused";
  entry.queued = false;
  entry.runningWorker = false;
  if (entry.nativeHls) {
    notifyListeners();
    dispatchQueuedDownloads();
    await pauseNativeHlsDownload(id).catch(() => false);
    return;
  }
  entry.hlsAbortController?.abort();
  entry.hlsAbortController = undefined;
  notifyListeners();
  dispatchQueuedDownloads();
  try {
    if (entry.resumable) {
      entry.resumeState = await entry.resumable.pauseAsync();
    }
    notifyListeners();
  } catch {
    if (active.has(id) && entry.status === "paused") {
      notifyListeners();
    }
  }
}

/** Resume a paused task or re-queue it into the max-2 concurrency runner. */
export function resumeActiveDownload(id: string): void {
  const entry = active.get(id);
  if (!entry || entry.nativeJobId != null || entry.status !== "paused") return;
  entry.status = "downloading";
  entry.errorMessage = undefined;
  if (entry.nativeHls) {
    entry.queued = false;
    notifyListeners();
    void resumeNativeHlsDownload(id)
      .then(() => {
        if (active.has(entry.id) && entry.status === "downloading") {
          void pollNativeHlsDownload(entry);
        }
      })
      .catch(() => {});
    return;
  }
  entry.queued = true;
  notifyListeners();
  dispatchQueuedDownloads();
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requestHeaders(
  params: StartDownloadParams,
  targetUrl: string = params.url,
  extraHeaders?: Record<string, string>,
  isResuming = false,
): Record<string, string> {
  const isFirstParty = isFirstPartyVpsUrl(targetUrl, getBaseUrl());
  if (!isFirstParty) {
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...(params.headers || {}), ...(extraHeaders || {}) })) {
      if (v && !/^(host|content-length|x-app-token|x-download-token|x-nova-client|x-nova-package|x-nova-version|x-nova-cert|x-nova-tamper|authorization)$/i.test(k)) {
        cleanHeaders[k] = v;
      }
    }
    if (!Object.keys(cleanHeaders).some((k) => k.toLowerCase() === "user-agent")) {
      cleanHeaders["User-Agent"] = DIRECT_CDN_UA;
    }
    if (!Object.keys(cleanHeaders).some((k) => k.toLowerCase() === "accept")) {
      cleanHeaders["Accept"] = "video/mp4,video/*;q=0.9,*/*;q=0.1";
    }
    return applyDirectDownloadHeaders(targetUrl, cleanHeaders);
  }

  // Cartoon Dubbed 1 (/api/dubbed/stream -> stream.foupix.com) aborts with HTTP/2 INTERNAL_ERROR
  // when VPS multiRangeStreamer opens 14 parallel connections (triggered by dl=1, X-Download-Token,
  // missing Range header, or NovaAnime UA). Route it through the resilient single-stream proxy instead.
  if (isDubbedStreamProxyUrl(targetUrl)) {
    const headers: Record<string, string> = {
      "User-Agent": DIRECT_CDN_UA,
      "Accept": "video/mp4,video/*;q=0.9,*/*;q=0.1",
    };
    if (params.authToken) headers["X-App-Token"] = params.authToken;
    if (!isResuming) headers["Range"] = "bytes=0-";
    return headers;
  }

  const sourceHeaders = Object.fromEntries(
    Object.entries({ ...(params.headers || {}), ...(extraHeaders || {}) }).filter(
      ([key]) => !/^(origin|referer|host|content-length)$/i.test(key),
    ),
  );
  const headers: Record<string, string> = {
    ...sourceHeaders,
    "X-Nova-Client": MOBILE_CLIENT_ID,
    "X-Nova-Package": MOBILE_PACKAGE_NAME,
    "X-Nova-Version": MOBILE_VERSION,
    "User-Agent": `NovaAnime/${MOBILE_VERSION} (Expo; Mobile)`,
    "Accept": "video/mp4,video/*;q=0.9,*/*;q=0.1",
    ...getNativeIntegrityHeaders(),
  };
  if (params.authToken) headers["X-App-Token"] = params.authToken;
  if (params.downloadToken) headers["X-Download-Token"] = params.downloadToken;
  return applyDirectDownloadHeaders(targetUrl, headers);
}

function nativeFailureReason(record: NativeDownloadRecord): string {
  switch (record.reasonCode) {
    case 1006:
      return "مساحة التخزين غير كافية. حرّر مساحة ثم أعد التنزيل.";
    case 1001:
      return "تعذر إنشاء ملف التنزيل أو الكتابة إليه.";
    case 1002:
      return "الخادم رفض طلب التنزيل. أعد المحاولة من داخل التطبيق.";
    case 1004:
      return "انقطع نقل البيانات أو وصلت بيانات غير صالحة.";
    case 1005:
      return "عدد إعادة التوجيهات من الخادم كبير جداً.";
    case 1007:
      return "مجلد التنزيل غير متاح على الجهاز.";
    case 1008:
      return "تعذر استئناف التنزيل.";
    case 1009:
      return "ملف التنزيل موجود مسبقاً.";
    case 1010:
      return "التنزيل محظور من النظام.";
    case 0:
      return record.reasonMessage || "تعذر قراءة سبب فشل التنزيل.";
    default:
      return record.reasonMessage || `فشل التنزيل من Android (رمز ${record.reasonCode}).`;
  }
}

/**
 * Automatic fallback to the next server for the same title when the chosen
 * source fails or its signed link expires. Returns true when a fallback
 * was started; the entry keeps its id/site/quality slot.
 */
async function tryNextAlternative(entry: RuntimeDownload): Promise<boolean> {
  const alternatives = (entry.params.alternatives || []).filter(
    (a) => !isNovaVipDownloadSource(a),
  );
  const next = alternatives.find((a) => a?.url && a.url !== entry.params.url);
  if (!next || !active.has(entry.id) || isPaused(entry)) return false;
  const rest = alternatives.filter((a) => a !== next);
  stopProgressTicker(entry);
  if (entry.nativePollTimer) clearTimeout(entry.nativePollTimer);
  entry.nativePollTimer = undefined;
  entry.nativeJobId = undefined;
  entry.nativeHls = false;
  entry.hlsDirect = false;
  entry.resumable = undefined;
  entry.resumeState = undefined;
  entry.bytesWritten = 0;
  entry.totalBytes = 0;
  entry.progress = 0;
  entry.segmentsDone = undefined;
  entry.segmentsTotal = undefined;
  entry.retryCount = 0;
  entry.errorMessage = undefined;
  entry.status = "downloading";
  entry.params = {
    ...entry.params,
    url: next.url,
    headers: next.headers ?? entry.params.headers,
    hlsManifestUrl: next.hlsManifestUrl,
    mediaType: next.mediaType,
    alternatives: rest,
  };
  entry.localPath = localFileUri(localPathFor(entry.params));
  await FileSystem.deleteAsync(entry.localPath, { idempotent: true }).catch(() => {});
  await FileSystem.deleteAsync(`${entry.localPath}.part`, { idempotent: true }).catch(() => {});
  await FileSystem.deleteAsync(replaceVideoExtension(entry.localPath, ".ts"), { idempotent: true }).catch(() => {});
  notifyListeners();
  updateDownloadNotification(entry, true);
  const useNative = shouldUseNativeDownloadManager({
    platformOs: Platform.OS,
    hasNativeModule: isNativeDownloadAvailable(),
    url: entry.params.url,
    hlsManifestUrl: entry.params.hlsManifestUrl,
  });
  if (useNative) {
    entry.queued = false;
    entry.pauseSupported = false;
    void beginNativeDownload(entry);
  } else {
    entry.queued = true;
    entry.pauseSupported = true;
    dispatchQueuedDownloads();
  }
  return true;
}

async function failDownload(entry: RuntimeDownload, message: string): Promise<void> {
  if (await tryNextAlternative(entry)) return;
  if (!active.has(entry.id)) return;
  entry.status = "error";
  entry.errorMessage = message;
  notifyListeners();
  completeNotification(entry, true);
  dispatchQueuedDownloads();
}

function resolvePlaylistUrl(value: string, base: string): string {
  try { return new URL(value, base).toString(); } catch { return value; }
}

function parseM3u8Attributes(line: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of line.matchAll(/([A-Z0-9-]+)=("(?:[^"]|"")*"|[^,]*)/g)) {
    attrs[match[1]] = match[2].replace(/^"|"$/g, "");
  }
  return attrs;
}

function assTimeToVtt(value: string): string {
  const parts = value.trim().split(":");
  if (parts.length !== 3) return "00:00:00.000";
  const seconds = Number(parts[2].replace(",", "."));
  return `${parts[0].padStart(2, "0")}:${parts[1].padStart(2, "0")}:${Number.isFinite(seconds)
    ? seconds.toFixed(3).padStart(6, "0")
    : "00.000"}`;
}

function subtitleToVtt(url: string, body: string): string {
  const trimmed = body.replace(/^\uFEFF/, "").trim();
  if (/^WEBVTT(?:\s|$)/i.test(trimmed)) return trimmed.endsWith("\n") ? trimmed : `${trimmed}\n`;

  if (/^\s*\[script info\]/i.test(trimmed) || /^\s*dialogue:/im.test(trimmed)) {
    const cues: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (!/^dialogue:/i.test(line)) continue;
      const fields = line.replace(/^dialogue:\s*/i, "").split(",");
      if (fields.length < 10) continue;
      const start = assTimeToVtt(fields[1]);
      const end = assTimeToVtt(fields[2]);
      const text = fields.slice(9).join(",").replace(/\{[^}]*\}/g, "").replace(/\\N/g, "\n").trim();
      if (text) cues.push(`${start} --> ${end}\n${text}`);
    }
    if (cues.length) return `WEBVTT\n\n${cues.join("\n\n")}\n`;
  }

  const srt = trimmed.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  if (srt.includes("-->")) {
    const blocks = srt.split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean);
    return `WEBVTT\n\n${blocks.map((block) => block.replace(/^\d+\s*\n/, "")).join("\n\n")}\n`;
  }
  void url;
  return "";
}

async function fetchSubtitleResponse(url: string, params: StartDownloadParams): Promise<string> {
  const response = await fetch(url, {
    headers: {
      ...requestHeaders(params, url),
      Accept: "application/vnd.apple.mpegurl, text/vtt, application/x-subrip, text/plain, */*",
    },
  });
  if (!response.ok) throw new Error(`subtitle ${response.status}`);
  return response.text();
}

function nativeFileName(entry: RuntimeDownload): string {
  return `nova-${entry.id.replace(/[^a-zA-Z0-9_-]/g, "_")}.mp4`;
}

function nativeMetadata(entry: RuntimeDownload): Record<string, unknown> {
  return {
    id: entry.id,
    animeId: entry.animeId,
    ep: entry.ep,
    title: entry.title,
    cover: entry.cover,
    site: entry.site,
    quality: entry.quality,
    url: entry.params.url,
    subtitleUrl: entry.params.subtitleUrl,
    englishSubtitleUrl: entry.params.englishSubtitleUrl,
    subtitleTracks: entry.params.subtitleTracks,
    hlsManifestUrl: entry.params.hlsManifestUrl,
    headers: entry.params.headers,
    mediaType: entry.params.mediaType,
    alternatives: entry.params.alternatives,
  };
}

async function readDiskFileSize(path: string): Promise<number> {
  if (!path) return 0;
  const uri = localFileUri(path);
  const info = await FileSystem.getInfoAsync(uri, { size: true }).catch(() => null);
  if (info?.exists) return (info as { size?: number }).size ?? 0;
  const stripped = path.startsWith("file://") ? path.slice(7) : path;
  if (stripped && stripped !== uri) {
    const alt = await FileSystem.getInfoAsync(stripped, { size: true }).catch(() => null);
    if (alt?.exists) return (alt as { size?: number }).size ?? 0;
  }
  return 0;
}

async function pollNativeDownload(entry: RuntimeDownload): Promise<void> {
  if (!active.has(entry.id) || entry.nativeJobId == null) return;
  try {
    const records = await listNativeDownloads();
    const record = records.find((item) => item.appId === entry.id);
    if (!record) {
      // Check if Android auto-cleaned an already finished file before declaring error
      const existingSize = await readDiskFileSize(entry.localPath);
      if (existingSize > 512 * 1024 && (entry.totalBytes <= 0 || existingSize >= entry.totalBytes * 0.99)) {
        stopProgressTicker(entry);
        try {
          await saveCompleted(entry);
          active.delete(entry.id);
          entry.nativePollTimer = undefined;
          await forgetNativeDownload(entry.id);
          completeNotification(entry);
          notifyListeners();
          return;
        } catch {}
      }
      entry.nativePollTimer = undefined;
      entry.nativeJobId = undefined;
      await failDownload(entry, "اختفت مهمة التنزيل من Android قبل اكتمالها.");
      return;
    }

    entry.localPath = record.localPath || entry.localPath;
    entry.bytesWritten = Math.max(entry.bytesWritten, Math.max(0, record.bytesWritten || 0));
    entry.totalBytes = Math.max(entry.totalBytes, Math.max(0, record.totalBytes || 0));
    if (entry.totalBytes > 0) {
      entry.progress = Math.min(entry.bytesWritten / entry.totalBytes, 1);
    } else {
      entry.progress = Math.max(entry.progress, estimateActiveProgress(entry));
    }

    let diskBytes = 0;
    if (entry.totalBytes > 0 && entry.bytesWritten >= entry.totalBytes) {
      diskBytes = await readDiskFileSize(entry.localPath);
      if (diskBytes >= entry.totalBytes * 0.99) {
        entry.nativeCompleteStablePolls = (entry.nativeCompleteStablePolls || 0) + 1;
      } else {
        entry.nativeCompleteStablePolls = 0;
      }
    } else {
      entry.nativeCompleteStablePolls = 0;
    }

    if (
      shouldFinalizeNativeDownload({
        status: record.status,
        bytesWritten: entry.bytesWritten,
        totalBytes: entry.totalBytes,
        diskBytes,
        stablePolls: entry.nativeCompleteStablePolls,
      })
    ) {
      stopProgressTicker(entry);
      entry.status = "downloading";
      try {
        await saveCompleted(entry);
      } catch (err) {
        entry.status = "error";
        entry.errorMessage = err instanceof Error && err.message ? err.message : "الملف المحمّل تالف أو غير مكتمل.";
        entry.nativePollTimer = undefined;
        await forgetNativeDownload(entry.id);
        completeNotification(entry, true);
        notifyListeners();
        return;
      }
      active.delete(entry.id);
      entry.nativePollTimer = undefined;
      await forgetNativeDownload(entry.id);
      completeNotification(entry);
      notifyListeners();
      return;
    }

    if (record.status === "failed" || record.status === "unknown") {
      stopProgressTicker(entry);
      entry.nativePollTimer = undefined;
      entry.nativeJobId = undefined;
      await forgetNativeDownload(entry.id).catch(() => {});
      await failDownload(entry, nativeFailureReason(record));
      return;
    }

    entry.errorMessage = undefined;
    entry.status = record.status === "paused" ? "paused" : "downloading";
    notifyProgressListeners();
    updateDownloadNotification(entry);
    if (isAppActive()) {
      entry.nativePollTimer = setTimeout(() => {
        void pollNativeDownload(entry);
      }, 1200);
    } else {
      entry.nativePollTimer = undefined;
    }
  } catch {
    if (isAppActive()) {
      entry.nativePollTimer = setTimeout(() => {
        void pollNativeDownload(entry);
      }, 1800);
    } else {
      entry.nativePollTimer = undefined;
    }
  }
}

async function beginNativeDownload(entry: RuntimeDownload): Promise<void> {
  try {
    const result = await enqueueNativeDownload({
      appId: entry.id,
      url: entry.params.url,
      fileName: nativeFileName(entry),
      title: `تنزيل ${entry.title} · الحلقة ${entry.ep}`,
      description: `${entry.site} · ${entry.quality}`,
      headers: requestHeaders(entry.params),
      metadata: nativeMetadata(entry),
    });
    if (!active.has(entry.id)) {
      await removeNativeDownload(entry.id);
      return;
    }
    entry.nativeJobId = result.jobId;
    entry.localPath = result.localPath;
    entry.pauseSupported = false;
    entry.resumeState = undefined;
    entry.nativeCompleteStablePolls = 0;
    startProgressTicker(entry);
    notifyListeners();
    void pollNativeDownload(entry);
  } catch {
    if (!active.has(entry.id)) return;
    await failDownload(entry, "تعذر بدء تنزيل Android.");
  }
}

async function pollNativeHlsDownload(entry: RuntimeDownload): Promise<void> {
  if (!active.has(entry.id) || !entry.nativeHls || isPaused(entry)) return;
  try {
    const records = await listNativeHlsDownloads();
    const record = records.find((r) => r.appId === entry.id);
    if (!active.has(entry.id) || isPaused(entry)) return;
    if (!record) {
      if (isAppActive()) {
        entry.nativePollTimer = setTimeout(() => {
          void pollNativeHlsDownload(entry);
        }, 1200);
      }
      return;
    }

    if (record.localPath) entry.localPath = localFileUri(record.localPath);
    entry.bytesWritten = Math.max(entry.bytesWritten, Math.max(0, record.bytesWritten || 0));
    entry.totalBytes = Math.max(entry.totalBytes, Math.max(0, record.totalBytes || 0));
    if (record.segmentsTotal > 0) {
      entry.segmentsDone = record.segmentsDone;
      entry.segmentsTotal = record.segmentsTotal;
      entry.progress = Math.max(0.01, Math.min(record.segmentsDone / record.segmentsTotal, 0.99));
    } else {
      entry.progress = Math.max(entry.progress, 0.02);
    }

    if (record.status === "successful") {
      entry.nativePollTimer = undefined;
      entry.progress = 1;
      try {
        await saveCompleted(entry);
      } catch (err) {
        entry.status = "error";
        entry.errorMessage = err instanceof Error && err.message ? err.message : "تعذر التحقق من ملف الحلقة.";
        await forgetNativeHlsDownload(entry.id);
        completeNotification(entry, true);
        notifyListeners();
        dispatchQueuedDownloads();
        return;
      }
      active.delete(entry.id);
      await forgetNativeHlsDownload(entry.id);
      completeNotification(entry);
      notifyListeners();
      dispatchQueuedDownloads();
      return;
    }

    if (record.status === "failed") {
      entry.nativePollTimer = undefined;
      await forgetNativeHlsDownload(entry.id);
      entry.nativeHls = false;
      entry.hlsDirect = false;
      await failDownload(entry, record.reasonMessage || "تعذر تنزيل مقاطع البث لهذا السيرفر.");
      return;
    }

    if (record.status === "paused") {
      entry.nativePollTimer = undefined;
      entry.status = "paused";
      entry.queued = false;
      notifyListeners();
      dispatchQueuedDownloads();
      return;
    }

    entry.errorMessage = undefined;
    entry.status = "downloading";
    notifyProgressListeners();
    if (isAppActive()) {
      entry.nativePollTimer = setTimeout(() => {
        void pollNativeHlsDownload(entry);
      }, 700);
    } else {
      entry.nativePollTimer = undefined;
    }
  } catch {
    if (isAppActive() && active.has(entry.id) && !isPaused(entry)) {
      entry.nativePollTimer = setTimeout(() => {
        void pollNativeHlsDownload(entry);
      }, 1200);
    } else {
      entry.nativePollTimer = undefined;
    }
  }
}

async function beginNativeHlsDownload(entry: RuntimeDownload): Promise<boolean> {
  if (Platform.OS !== "android" || !hasNativeHlsDownloader()) return false;
  const base = getBaseUrl();
  const candidates = buildHlsManifestCandidates({
    manifestUrl: entry.params.hlsManifestUrl,
    fallbackUrl: entry.params.url,
    headers: entry.params.headers,
    baseUrl: base,
  });
  if (!candidates.length) return false;

  const vpsTarget = base ? `${base.replace(/\/+$/, "")}/api/anime/hls-proxy` : "https://anime-nova.top/api/anime/hls-proxy";
  const vpsHeaders = requestHeaders(entry.params, vpsTarget);

  const res = await startNativeHlsDownload({
    appId: entry.id,
    title: `${entry.title} · الحلقة ${entry.ep}`,
    description: `${entry.site} · ${entry.quality}`,
    destLocalPath: localFileUri(entry.localPath),
    quality: entry.quality,
    candidates,
    vpsBaseUrl: base || "https://anime-nova.top",
    vpsHeaders,
    metadata: nativeMetadata(entry),
  });
  if (!res?.started) return false;
  if (!active.has(entry.id) || isPaused(entry)) {
    await cancelNativeHlsDownload(entry.id).catch(() => false);
    return true;
  }

  entry.nativeHls = true;
  entry.hlsDirect = true;
  entry.pauseSupported = true;
  entry.bytesWritten = 0;
  entry.totalBytes = 0;
  entry.segmentsDone = 0;
  entry.segmentsTotal = 0;
  entry.progress = 0.02;
  notifyListeners();
  void pollNativeHlsDownload(entry);
  return true;
}

async function materializeHlsSubtitleRendition(
  subtitleUrl: string,
  params: StartDownloadParams,
): Promise<string> {
  const subtitleBody = await fetchSubtitleResponse(subtitleUrl, params);
  if (!subtitleBody.includes("#EXTM3U")) return subtitleBody;

  const segments = subtitleBody
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => resolvePlaylistUrl(line, subtitleUrl));
  if (segments.length === 0) return "";

  const chunks = await Promise.all(segments.map((segment) => fetchSubtitleResponse(segment, params)));
  const cues = chunks
    .map((chunk) => chunk.replace(/^\uFEFF?WEBVTT[^\n]*\n?/i, "").trim())
    .filter(Boolean);
  if (!cues.length) return "";
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}

async function discoverHlsSubtitles(
  manifestUrl: string,
  params: StartDownloadParams,
): Promise<Array<{ lang: string; label: string; url: string; body: string }>> {
  let currentUrl = manifestUrl;
  for (let depth = 0; depth < 3; depth += 1) {
    const body = await fetchSubtitleResponse(currentUrl, params);
    const renditions = extractSubtitleTracksFromHlsManifest(body, currentUrl);
    if (renditions.length > 0) {
      const wanted = renditions.filter((r) => r.lang === "ar" || r.lang === "en");
      const targets = wanted.length > 0 ? wanted : renditions.slice(0, 2);
      const resolved: Array<{ lang: string; label: string; url: string; body: string }> = [];
      const seenLangs = new Set<string>();
      for (const r of targets) {
        if (seenLangs.has(r.lang)) continue;
        try {
          const text = await materializeHlsSubtitleRendition(r.url, params);
          if (text) {
            seenLangs.add(r.lang);
            resolved.push({ lang: r.lang, label: r.label, url: r.url, body: text });
          }
        } catch {}
      }
      if (resolved.length > 0) return resolved;
    }

    const lines = body.replace(/\r/g, "").split("\n").map((line) => line.trim());
    const child = lines.find((line) => line && !line.startsWith("#") && /\.(?:m3u8|txt)(?:[?#]|$)/i.test(line));
    if (!child) return [];
    currentUrl = resolvePlaylistUrl(child, currentUrl);
  }
  return [];
}

function normalizeFetchedSubtitleToVtt(subtitleUrl: string, body: string): string {
  let vtt = body;
  try {
    const payload = JSON.parse(body) as {
      cues?: Array<{ timing?: string; text?: string }>;
    };
    if (Array.isArray(payload.cues)) {
      vtt = [
        "WEBVTT",
        "",
        ...payload.cues.flatMap((cue, index) => [
          String(index + 1),
          cue.timing || "00:00:00.000 --> 00:00:01.000",
          cue.text || "",
          "",
        ]),
      ].join("\n");
    }
  } catch {
    /* Direct VTT/SRT/ASS responses are already usable text. */
  }
  return subtitleToVtt(subtitleUrl, vtt);
}

async function attachSubtitleSidecar(entry: RuntimeDownload): Promise<void> {
  const hasExplicit = Boolean(
    entry.params.subtitleUrl ||
    entry.params.englishSubtitleUrl ||
    entry.params.subtitleTracks?.length,
  );
  if (!hasExplicit && !entry.params.hlsManifestUrl) return;
  try {
    const base = getBaseUrl() || undefined;
    const savedByLang = new Map<string, { lang: string; label: string; vtt: string }>();

    const candidates = collectExternalSubtitleCandidates({
      subtitleUrl: entry.params.subtitleUrl,
      englishSubtitleUrl: entry.params.englishSubtitleUrl,
      subtitleTracks: entry.params.subtitleTracks,
      baseUrl: base,
      site: entry.site,
    });

    await Promise.allSettled(
      candidates.map(async (cand) => {
        if (savedByLang.has(cand.lang)) return;
        try {
          const body = await fetchSubtitleResponse(cand.url, entry.params);
          const vtt = normalizeFetchedSubtitleToVtt(cand.url, body);
          if (vtt.includes("-->") && !savedByLang.has(cand.lang)) {
            savedByLang.set(cand.lang, { lang: cand.lang, label: cand.label, vtt });
          }
        } catch {}
      }),
    );

    if (entry.params.hlsManifestUrl && (!savedByLang.has("ar") || !savedByLang.has("en"))) {
      const discovered = await discoverHlsSubtitles(entry.params.hlsManifestUrl, entry.params).catch(() => []);
      for (const tr of discovered) {
        if (savedByLang.has(tr.lang)) continue;
        const vtt = normalizeFetchedSubtitleToVtt(tr.url, tr.body);
        if (vtt.includes("-->")) {
          savedByLang.set(tr.lang, {
            lang: tr.lang,
            label: tr.label || (tr.lang === "ar" ? "عربي" : "English"),
            vtt,
          });
        }
      }
    }

    if (savedByLang.size === 0) return;

    const videoUri = localFileUri(entry.localPath);
    const writtenTracks: OfflineSubtitleTrack[] = [];
    const ordered = Array.from(savedByLang.values()).sort((a, b) => {
      const rank = (l: string) => (l === "ar" ? 0 : l === "en" ? 1 : 2);
      return rank(a.lang) - rank(b.lang);
    });

    for (const tr of ordered) {
      const targetPath = subtitleTrackPathForVideo(videoUri, tr.lang);
      await FileSystem.writeAsStringAsync(targetPath, tr.vtt);
      writtenTracks.push({
        lang: tr.lang,
        label: tr.label || (tr.lang === "ar" ? "عربي" : tr.lang === "en" ? "English" : tr.lang),
        localPath: targetPath,
      });
    }

    const primaryTrack = writtenTracks.find((t) => t.lang === "ar") || writtenTracks[0];
    const items = await getDownloads();
    const saved = items.find((item) => item.id === entry.id);
    if (!saved) {
      await Promise.allSettled(writtenTracks.map((t) => FileSystem.deleteAsync(t.localPath, { idempotent: true })));
      return;
    }

    await saveDownloads(items.map((item) => item.id === entry.id
      ? {
          ...item,
          subtitleLocalPath: primaryTrack.localPath,
          subtitleTracks: writtenTracks,
        }
      : item));
  } catch {
    /* Subtitle retrieval is best-effort and must never delay video completion. */
  }
}

async function saveCompleted(entry: RuntimeDownload): Promise<void> {
  const normalizedLocalPath = localFileUri(entry.localPath);
  let fileSize = await readDiskFileSize(normalizedLocalPath);
  if (fileSize < MIN_VALID_VIDEO_BYTES) {
    await wait(600);
    fileSize = await readDiskFileSize(normalizedLocalPath);
  }

  const headBytes = readFileHeadBytes(normalizedLocalPath, 512);
  const expectedBytes = entry.hlsDirect ? 0 : Math.max(0, entry.totalBytes || 0);
  const validation = validateCompletedMediaFile({
    fileSize,
    expectedTotalBytes: expectedBytes,
    headBytes,
  });

  if (!validation.ok) {
    await FileSystem.deleteAsync(normalizedLocalPath, { idempotent: true }).catch(() => {});
    throw new Error(validation.messageAr);
  }

  entry.localPath = normalizedLocalPath;
  entry.bytesWritten = fileSize;
  entry.totalBytes = fileSize;
  entry.progress = 1;
  entry.queued = false;
  notifyListeners();

  const item: DownloadItem = {
    id: entry.id,
    animeId: entry.animeId,
    ep: entry.ep,
    title: entry.title,
    cover: entry.cover,
    site: entry.site,
    quality: entry.quality,
    localPath: normalizedLocalPath,
    fileSize,
    downloadedAt: Date.now(),
  };
  const existing = await getDownloads();
  await saveDownloads([...existing.filter((old) => old.id !== entry.id), item]);
  await Promise.race([
    attachSubtitleSidecar(entry).catch(() => {}),
    wait(10_000),
  ]);
  void recordSuccessfulDownload(entry.animeId, entry.ep);
}

function estimateActiveProgress(entry: RuntimeDownload): number {
  if (entry.segmentsTotal && entry.segmentsTotal > 0) {
    if (!entry.segmentsDone) return 0;
    return Math.max(0.01, Math.min(entry.segmentsDone / entry.segmentsTotal, 0.99));
  }
  if (entry.totalBytes > 0) {
    if (entry.bytesWritten <= 0) return 0;
    return Math.max(0.01, Math.min(entry.bytesWritten / entry.totalBytes, 1));
  }
  // Never fabricate a fake percentage (e.g. 25%) before real bytes or totalBytes arrive.
  return 0;
}

function stopProgressTicker(entry: RuntimeDownload): void {
  if (entry.progressTicker) {
    clearInterval(entry.progressTicker);
    entry.progressTicker = undefined;
  }
}

function startProgressTicker(entry: RuntimeDownload): void {
  stopProgressTicker(entry);
  if (!entry.startedAt) entry.startedAt = Date.now();
  entry.progressTicker = setInterval(() => {
    if (!active.has(entry.id) || entry.status !== "downloading" || entry.queued) {
      stopProgressTicker(entry);
      return;
    }
    void (async () => {
      if (!entry.hlsDirect && entry.localPath) {
        try {
          const diskBytes = await readDiskFileSize(entry.localPath);
          if (diskBytes > entry.bytesWritten) {
            entry.bytesWritten = diskBytes;
          }
        } catch {}
      }
      if (entry.totalBytes > 0) {
        entry.progress = Math.min(entry.bytesWritten / entry.totalBytes, 1);
      } else {
        entry.progress = Math.max(entry.progress, estimateActiveProgress(entry));
      }
      notifyProgressListeners();
      updateDownloadNotification(entry);
    })();
  }, 900);
}

async function fetchManifestWithMeta(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  timeoutMs = 12_000,
): Promise<{ text: string; directSegsHeader: string | null; segReferer: string }> {
  const localCtrl = new AbortController();
  const onParentAbort = () => localCtrl.abort();
  signal.addEventListener("abort", onParentAbort);
  const timer = setTimeout(() => localCtrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        ...headers,
        Accept: "application/vnd.apple.mpegurl, application/x-mpegURL, text/plain, */*",
      },
      signal: localCtrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const directSegsHeader = res.headers?.get("x-nova-direct-segs") ?? null;
    const encodedRef = res.headers?.get("x-nova-seg-referer") ?? "";
    const segReferer = encodedRef ? decodeBase64Utf8(encodedRef) : "";
    const text = await res.text();
    return { text, directSegsHeader, segReferer };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onParentAbort);
  }
}

async function fetchBinaryWithRetry(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Uint8Array> {
  let lastErr: unknown;
  const maxAttempts = Math.max(HLS_SEGMENT_RETRIES, 8);
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (signal.aborted) throw new Error("aborted");
    const idleTimeoutMs = computeIdleTimeoutMs("hls", attempt);
    const localCtrl = new AbortController();
    const onParentAbort = () => localCtrl.abort();
    signal.addEventListener("abort", onParentAbort);
    let timer = setTimeout(() => localCtrl.abort(), idleTimeoutMs);
    const resetIdle = () => {
      clearTimeout(timer);
      timer = setTimeout(() => localCtrl.abort(), idleTimeoutMs);
    };
    try {
      const res = await fetch(url, { headers, signal: localCtrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const reader = (res as any).body?.getReader?.();
      if (reader) {
        const chunks: Uint8Array[] = [];
        let received = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value?.byteLength) {
            resetIdle();
            chunks.push(value);
            received += value.byteLength;
          }
        }
        if (received === 0) throw new Error("empty segment");
        const out = new Uint8Array(received);
        let off = 0;
        for (const c of chunks) { out.set(c, off); off += c.byteLength; }
        return out;
      }
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength === 0) throw new Error("empty segment");
      return new Uint8Array(buf);
    } catch (err) {
      lastErr = err;
      if (signal.aborted) throw err;
      if (attempt < maxAttempts - 1) {
        await wait(Math.min(12_000, 600 * 2 ** attempt));
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onParentAbort);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("segment fetch failed");
}

/**
 * Downloads HLS playlists and `.ts` segments directly on the user's phone,
 * writing them sequentially to disk via `expo-file-system/next` FileHandle.
 * Returns `"completed"` if saved, `"interrupted"` if paused/cancelled, or
 * `"fallback"` if encrypted/blocked so the caller can fall back to DownloadResumable.
 */
async function downloadHlsDirectToPhone(
  entry: RuntimeDownload,
): Promise<"completed" | "interrupted" | "fallback"> {
  if (Platform.OS === "web") return "fallback";



  const base = getBaseUrl();
  const candidates = buildHlsManifestCandidates({
    manifestUrl: entry.params.hlsManifestUrl,
    fallbackUrl: entry.params.url,
    headers: entry.params.headers,
    baseUrl: base,
  });
  if (!candidates.length) return "fallback";

  const ctrl = new AbortController();
  entry.hlsAbortController = ctrl;
  const partUri = `${localFileUri(entry.localPath)}.part`;
  const finalUri = localFileUri(entry.localPath);

  for (const candidate of candidates) {
    if (!active.has(entry.id) || isPaused(entry) || ctrl.signal.aborted) {
      return "interrupted";
    }

    let handle: SequentialPartWriter | null = null;
    try {
      const hdrs = requestHeaders(entry.params, candidate.url, candidate.headers);
      let playlistUrl = candidate.url;
      const rootMeta = await fetchManifestWithMeta(playlistUrl, hdrs, ctrl.signal);
      let playlistText = rootMeta.text;
      let directSegsConfirmed = rootMeta.directSegsHeader !== "0";
      let segReferer = rootMeta.segReferer;
      if (!playlistText.includes("#EXTM3U")) continue;

      const master = parseMasterM3u8(playlistText, playlistUrl);
      if (master.isMaster) {
        const chosen = selectBestHlsVariant(master.variants, entry.quality);
        if (!chosen) continue;
        playlistUrl = chosen.uri;
        const variantHdrs = requestHeaders(entry.params, playlistUrl, candidate.headers);
        const variantMeta = await fetchManifestWithMeta(playlistUrl, variantHdrs, ctrl.signal);
        playlistText = variantMeta.text;
        if (variantMeta.directSegsHeader === "0") directSegsConfirmed = false;
        if (variantMeta.segReferer) segReferer = variantMeta.segReferer;
      }

      const media = parseMediaM3u8(playlistText, playlistUrl);
      if (!media.supported || !media.segments.length) continue;
      // AES-128 playlists are decrypted by the native Android HLS engine;
      // the JS engine cannot, so fall through to the next server instead
      // of writing encrypted segments.
      if (media.segments.some((seg: any) => seg.encryption)) continue;

      const segExtraHeaders = segReferer
        ? buildRefererHeaders(segReferer, candidate.headers)
        : candidate.headers;
      const concurrency = computeHlsSegmentConcurrency(candidate.mode, directSegsConfirmed);

      await ensureDirectoryFor(finalUri);
      const partStateUri = partUri + ".json";
      let resumedIdx = 0;
      let resumedBytes = 0;
      try {
        const savedRaw = await FileSystem.readAsStringAsync(partStateUri);
        const saved = JSON.parse(savedRaw) as { nextWriteIdx?: number; bytesWritten?: number; total?: number };
        const diskSize = await readDiskFileSize(partUri);
        if (
          saved &&
          saved.total === media.segments.length &&
          typeof saved.nextWriteIdx === "number" &&
          saved.nextWriteIdx > 0 &&
          saved.nextWriteIdx < media.segments.length &&
          typeof saved.bytesWritten === "number" &&
          saved.bytesWritten > 0 &&
          diskSize >= saved.bytesWritten
        ) {
          resumedIdx = saved.nextWriteIdx;
          resumedBytes = saved.bytesWritten;
        }
      } catch {}
      if (resumedBytes <= 0) {
        await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => {});
        await FileSystem.deleteAsync(partStateUri, { idempotent: true }).catch(() => {});
      }
      handle = openSequentialPartWriter(partUri, resumedBytes);
      if (!handle) return "fallback";

      entry.hlsDirect = true;
      entry.pauseSupported = true;
      entry.bytesWritten = resumedBytes;
      entry.segmentsDone = resumedIdx;
      entry.segmentsTotal = media.segments.length;
      entry.totalBytes = resumedIdx > 0 ? Math.round((resumedBytes / resumedIdx) * media.segments.length) : 0;
      entry.progress = resumedIdx > 0 ? Math.max(0.02, Math.min(resumedIdx / media.segments.length, 0.99)) : 0.02;
      notifyListeners();
      updateDownloadNotification(entry, true);

      let firstMediaBytes: Uint8Array | null = resumedBytes > 0 ? readFileHeadBytes(partUri, 512) : null;
      if (media.initUri && resumedBytes === 0) {
        const initHdrs = requestHeaders(entry.params, media.initUri, segExtraHeaders);
        const initBytes = await fetchBinaryWithRetry(media.initUri, initHdrs, ctrl.signal);
        firstMediaBytes = initBytes.subarray(0, Math.min(512, initBytes.byteLength));
        handle.writeBytes(initBytes);
        entry.bytesWritten += initBytes.byteLength;
      }

      const total = media.segments.length;
      const buffered = new Map<number, Uint8Array>();
      let bufferedBytes = 0;
      let nextFetchIdx = resumedIdx;
      let nextWriteIdx = resumedIdx;
      let finishedChunks = resumedIdx;
      let writeBytesTotal = entry.bytesWritten;
      let workerErr: unknown = null;
      const persistPartState = () => {
        if (nextWriteIdx <= 0 || writeBytesTotal <= 0) return;
        FileSystem.writeAsStringAsync(
          partStateUri,
          JSON.stringify({ nextWriteIdx, bytesWritten: writeBytesTotal, total }),
        ).catch(() => {});
      };

      const flushOrdered = () => {
        while (handle && buffered.has(nextWriteIdx)) {
          const bytes = buffered.get(nextWriteIdx)!;
          buffered.delete(nextWriteIdx);
          bufferedBytes = Math.max(0, bufferedBytes - bytes.byteLength);
          if (!firstMediaBytes && bytes.byteLength > 0) {
            firstMediaBytes = bytes.subarray(0, Math.min(512, bytes.byteLength));
          }
          handle.writeBytes(bytes);
          writeBytesTotal += bytes.byteLength;
          nextWriteIdx += 1;
        }
      };

      const worker = async () => {
        while (!ctrl.signal.aborted && !workerErr) {
          // Wide non-stalling out-of-order window while capping RAM under 40 MB
          while (
            !ctrl.signal.aborted &&
            !workerErr &&
            (nextFetchIdx - nextWriteIdx >= HLS_BUFFER_WINDOW_SEGMENTS ||
              bufferedBytes >= HLS_BUFFER_MAX_BYTES)
          ) {
            await wait(25);
          }
          if (ctrl.signal.aborted || workerErr) break;
          const idx = nextFetchIdx;
          if (idx >= total) break;
          nextFetchIdx += 1;

          const seg = media.segments[idx] as any;
          const rangeHeaders = seg.byteRange
            ? { ...(segExtraHeaders || {}), Range: `bytes=${seg.byteRange.offset}-${seg.byteRange.offset + seg.byteRange.length - 1}` }
            : segExtraHeaders;
          const segHdrs = requestHeaders(entry.params, seg.uri, rangeHeaders);
          const fetchedSegBytes = await fetchBinaryWithRetry(seg.uri, segHdrs, ctrl.signal);
          const rawSegBytes = seg.byteRange && fetchedSegBytes.byteLength > seg.byteRange.length &&
              seg.byteRange.offset + seg.byteRange.length <= fetchedSegBytes.byteLength
            ? fetchedSegBytes.subarray(seg.byteRange.offset, seg.byteRange.offset + seg.byteRange.length)
            : fetchedSegBytes;
          if (ctrl.signal.aborted) break;
          const segBytes = media.initUri ? rawSegBytes : stripFakeImagePrefixFromTsSegment(rawSegBytes);
          buffered.set(idx, segBytes);
          bufferedBytes += segBytes.byteLength;
          finishedChunks += 1;
          flushOrdered();

          entry.segmentsDone = finishedChunks;
          entry.bytesWritten = writeBytesTotal + bufferedBytes;
          if (finishedChunks >= 1 && finishedChunks < total) {
            entry.totalBytes = Math.max(
              entry.bytesWritten,
              Math.round((entry.bytesWritten / finishedChunks) * total),
            );
          } else if (finishedChunks >= total) {
            entry.totalBytes = entry.bytesWritten;
          }
          entry.progress = Math.max(0.01, Math.min(finishedChunks / total, 0.99));
          notifyProgressListeners();
          updateDownloadNotification(entry);
        }
      };

      const workers = Array.from(
        { length: Math.min(concurrency, total) },
        () => worker().catch((err) => {
          if (!workerErr) workerErr = err;
          ctrl.abort();
        }),
      );
      await Promise.all(workers);

      if (!active.has(entry.id) || isPaused(entry)) {
        try { handle.close(); } catch {}
        handle = null;
        persistPartState();
        return "interrupted";
      }

      if (workerErr || nextWriteIdx < total) {
        try { handle.close(); } catch {}
        handle = null;
        persistPartState();
        continue;
      }

      flushOrdered();
      try { handle.close(); } catch {}
      handle = null;

      // Save MPEG-TS HLS concatenations with .ts extension (and fMP4 with .mp4) so Android Media3 plays them cleanly
      const targetExt = detectHlsContainerExtension(firstMediaBytes, Boolean(media.initUri));
      const targetFinalUri = replaceVideoExtension(finalUri, targetExt);

      await FileSystem.deleteAsync(finalUri, { idempotent: true }).catch(() => {});
      if (targetFinalUri !== finalUri) {
        await FileSystem.deleteAsync(targetFinalUri, { idempotent: true }).catch(() => {});
      }
      await FileSystem.moveAsync({ from: partUri, to: targetFinalUri });
      await FileSystem.deleteAsync(partUri + ".json", { idempotent: true }).catch(() => {});
      entry.localPath = targetFinalUri;
      entry.totalBytes = entry.bytesWritten;
      entry.hlsAbortController = undefined;
      await saveCompleted(entry);
      active.delete(entry.id);
      completeNotification(entry);
      notifyListeners();
      return "completed";
    } catch {
      if (handle) {
        try { handle.close(); } catch {}
        handle = null;
      }
      if (!active.has(entry.id) || isPaused(entry)) {
        return "interrupted";
      }
    }
  }

  entry.hlsDirect = false;
  entry.segmentsDone = undefined;
  entry.segmentsTotal = undefined;
  entry.hlsAbortController = undefined;
  return "fallback";
}

function makeResumable(
  entry: RuntimeDownload,
  resumeState?: ResumeState,
): FileSystem.DownloadResumable {
  const state = resumeState;
  const isResuming = Boolean(state?.resumeData);
  const options: DownloadOptions = {
    ...(state?.options ?? {
      sessionType: FileSystem.FileSystemSessionType.BACKGROUND,
    }),
    headers: requestHeaders(entry.params, state?.url ?? entry.params.url, undefined, isResuming),
  };
  return FileSystem.createDownloadResumable(
    state?.url ?? entry.params.url,
    state?.fileUri ?? localFileUri(entry.localPath),
    options,
    (progress) => {
      entry.bytesWritten = Math.max(entry.bytesWritten, Math.max(0, progress.totalBytesWritten));
      entry.totalBytes = progress.totalBytesExpectedToWrite;
      entry.progress = progress.totalBytesExpectedToWrite > 0
        ? Math.min(entry.bytesWritten / progress.totalBytesExpectedToWrite, 1)
        : Math.max(entry.progress, estimateActiveProgress(entry));
      if (Platform.OS === "android") {
        entry.resumeState = {
          url: entry.params.url,
          fileUri: localFileUri(entry.localPath),
          options: {
            headers: requestHeaders(entry.params, entry.params.url, undefined, true),
            sessionType: FileSystem.FileSystemSessionType.BACKGROUND,
          },
          resumeData: String(entry.bytesWritten),
        };
      }
      notifyProgressListeners();
      updateDownloadNotification(entry);
    },
    state?.resumeData,
  );
}

async function runDownload(entry: RuntimeDownload): Promise<void> {
  let resumeState = entry.resumeState;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    if (!active.has(entry.id) || isPaused(entry)) return;
    entry.status = "downloading";
    entry.queued = false;
    entry.retryCount = attempt;
    entry.resumable = makeResumable(entry, resumeState);
    entry.resumeState = entry.resumable.savable();
    startProgressTicker(entry);
    notifyListeners();
    updateDownloadNotification(entry, true);

    try {
      const result = await entry.resumable.downloadAsync();
      stopProgressTicker(entry);
      if (!active.has(entry.id) || isPaused(entry)) return;
      if (!result || result.status < 200 || result.status >= 300) {
        const status = result?.status ?? 0;
        // On 401/403 refresh credentials & preserve on-disk partial bytes so we NEVER restart from 0%
        if (status === 401 || status === 403) {
          const [freshAuth, freshDl] = await Promise.all([getAuthToken(), getDownloadToken()]);
          entry.params = { ...entry.params, authToken: freshAuth, downloadToken: freshDl };
          const diskBytes = await readDiskFileSize(entry.localPath);
          if (diskBytes > 0) {
            entry.bytesWritten = Math.max(entry.bytesWritten, diskBytes);
            resumeState = {
              url: entry.params.url,
              fileUri: localFileUri(entry.localPath),
              options: {
                headers: requestHeaders(entry.params, entry.params.url, undefined, true),
                sessionType: FileSystem.FileSystemSessionType.BACKGROUND,
              },
              resumeData: String(entry.bytesWritten),
            };
            entry.resumeState = resumeState;
          }
        } else if (resumeState && (status === 416 || status === 400)) {
          const diskBytes = await readDiskFileSize(entry.localPath);
          if (diskBytes <= 0) {
            resumeState = undefined;
            entry.resumeState = undefined;
            entry.bytesWritten = 0;
          }
        }
        throw new Error(`HTTP ${result?.status ?? "?"}`);
      }
      await saveCompleted(entry);
      active.delete(entry.id);
      completeNotification(entry);
      notifyListeners();
      return;
    } catch (error) {
      stopProgressTicker(entry);
      if (!active.has(entry.id)) return;
      if (isPaused(entry)) return;

      const diskBytesAfterDrop = await readDiskFileSize(entry.localPath);
      if (diskBytesAfterDrop > 0) {
        entry.bytesWritten = Math.max(entry.bytesWritten, diskBytesAfterDrop);
        resumeState = {
          url: entry.params.url,
          fileUri: localFileUri(entry.localPath),
          options: {
            headers: requestHeaders(entry.params, entry.params.url, undefined, true),
            sessionType: FileSystem.FileSystemSessionType.BACKGROUND,
          },
          resumeData: String(entry.bytesWritten),
        };
        entry.resumeState = resumeState;
      } else if (!resumeState) {
        try {
          const paused = await entry.resumable.pauseAsync();
          resumeState = paused;
          entry.resumeState = paused;
        } catch {
          resumeState = entry.resumeState ?? entry.resumable.savable();
          entry.resumeState = resumeState;
        }
      }

      if (attempt >= MAX_RETRIES) {
        await failDownload(entry, error instanceof Error && error.message
          ? `فشل التنزيل: ${error.message}`
          : "فشل التنزيل بعد عدة محاولات.");
        return;
      }
      entry.retryCount = attempt + 1;
      notifyListeners();
      updateDownloadNotification(entry, true);
      await wait(Math.min(15_000, 1000 * 2 ** attempt));
    }
  }
}

async function startJsDownloadEntry(entry: RuntimeDownload): Promise<void> {
  if (!active.has(entry.id) || entry.runningWorker || isPaused(entry)) return;
  entry.runningWorker = true;
  entry.queued = false;
  entry.status = "downloading";
  notifyListeners();

  try {
    await ensureDirectoryFor(localFileUri(entry.localPath));
    await configureNotifications().catch(() => false);

    if (!active.has(entry.id) || isPaused(entry)) return;

    if (isVpsProxyWrapperUrl(entry.params.url) && !unwrapVpsProxyUrl(entry.params.url)) {
      await failDownload(entry, "هذا السيرفر لا يتيح تنزيلاً مباشراً من الهاتف. جرّب سيرفراً آخر.");
      return;
    }
    const isHls = entry.params.mediaType === "hls" || isHlsDownloadCandidate({
      url: entry.params.url,
      hlsManifestUrl: entry.params.hlsManifestUrl,
    });
    if (isHls) {
      if (Platform.OS === "android" && hasNativeHlsDownloader()) {
        const nativeStarted = await beginNativeHlsDownload(entry).catch(() => false);
        if (nativeStarted) {
          return;
        }
      }
      const outcome = await downloadHlsDirectToPhone(entry);
      if (outcome === "completed" || outcome === "interrupted") {
        return;
      }
      // Direct phone HLS failed: fall back to another server for the same
      // title (never to a VPS converter/proxy).
      await failDownload(entry, "تعذر تنزيل مقاطع البث لهذا السيرفر.");
      return;
    }

    await runDownload(entry);
  } catch {
    if (active.has(entry.id) && !isPaused(entry)) {
      await failDownload(entry, "تعذر إكمال التنزيل.");
    }
  } finally {
    entry.runningWorker = false;
    dispatchQueuedDownloads();
  }
}

function dispatchQueuedDownloads(): void {
  const ready = pickQueuedEntriesToStart(
    Array.from(active.values()),
    MAX_CONCURRENT_JS_DOWNLOADS,
  );
  for (const entry of ready) {
    if (entry.runningWorker) continue;
    void startJsDownloadEntry(entry);
  }
}

function withFastDownloadParam(rawUrl: string): string {
  return prepareDownloadRequestUrl(rawUrl);
}

function enqueueDownload(
  params: StartDownloadParams,
  resumeState?: ResumeState,
  localPath?: string,
  autoStart = true,
): void {
  const unwrapOne = (url: string, headers?: Record<string, string>) => {
    const unwrapped = unwrapVpsProxyUrl(url);
    return unwrapped
      ? { url: unwrapped.url, headers: { ...unwrapped.headers, ...(headers || {}) } }
      : { url, headers };
  };
  const primary = unwrapOne(params.url, params.headers);
  params = {
    ...params,
    url: withFastDownloadParam(primary.url),
    headers: primary.headers,
    hlsManifestUrl: params.hlsManifestUrl
      ? unwrapOne(params.hlsManifestUrl, params.headers).url
      : (primary.url !== params.url && /\.m3u8(?:[?#]|$)/i.test(primary.url) ? primary.url : params.hlsManifestUrl),
    alternatives: (params.alternatives || []).filter(
      (alt) => !isNovaVipDownloadSource(alt),
    ).map((alt) => {
      const u = unwrapOne(alt.url, alt.headers);
      return {
        ...alt,
        url: u.url,
        headers: u.headers,
        hlsManifestUrl: alt.hlsManifestUrl ? unwrapOne(alt.hlsManifestUrl, alt.headers).url : alt.hlsManifestUrl,
      };
    }),
  };
  const id = makeDownloadId(params.animeId, params.ep, params.site, params.quality);
  cancelActiveDownload(id);

  const resolvedLocalPath = localFileUri(localPath ?? localPathFor(params));
  const useNative = shouldUseNativeDownloadManager({
    platformOs: Platform.OS,
    hasNativeModule: isNativeDownloadAvailable(),
    url: params.url,
    hlsManifestUrl: params.hlsManifestUrl,
  });

  const entry: RuntimeDownload = {
    id,
    animeId: params.animeId,
    ep: params.ep,
    title: params.title,
    cover: params.cover,
    site: params.site,
    quality: params.quality,
    progress: 0,
    bytesWritten: 0,
    totalBytes: 0,
    retryCount: 0,
    status: autoStart ? "downloading" : "paused",
    pauseSupported: !useNative,
    queued: autoStart && !useNative,
    params,
    localPath: resolvedLocalPath,
    resumeState,
    notificationAt: 0,
    startedAt: Date.now(),
    cancelFn: () => {
      stopProgressTicker(entry);
      if (entry.nativePollTimer) clearTimeout(entry.nativePollTimer);
      entry.hlsAbortController?.abort();
      entry.hlsAbortController = undefined;
      if (entry.nativeJobId != null) {
        void removeNativeDownload(entry.id);
      }
      if (entry.nativeHls) {
        void cancelNativeHlsDownload(entry.id);
      }
      entry.resumable?.cancelAsync().catch(() => {});
      FileSystem.deleteAsync(localFileUri(entry.localPath), { idempotent: true }).catch(() => {});
      FileSystem.deleteAsync(`${localFileUri(entry.localPath)}.part`, { idempotent: true }).catch(() => {});
      void deleteSubtitleSidecars({ localPath: localFileUri(entry.localPath) });
    },
  };

  active.set(id, entry);
  notifyListeners();
  if (!autoStart) return;

  if (useNative) {
    entry.queued = false;
    void configureNotifications()
      .then(() => beginNativeDownload(entry))
      .catch(() => beginNativeDownload(entry));
    return;
  }

  dispatchQueuedDownloads();
}

/**
 * Starts a download outside React component lifecycles.
 */
export async function startGlobalDownload(params: StartDownloadParams): Promise<void> {
  if (isNovaVipDownloadSource(params)) {
    throw new Error("تنزيل NOVA VIP غير متاح؛ اختر سيرفراً آخر للتنزيل المباشر من الهاتف.");
  }
  await ensureDownloadsDir();
  const id = makeDownloadId(params.animeId, params.ep, params.site, params.quality);
  await cancelActiveDownloadAsync(id);
  const existing = await getDownloads();
  const existingItem = existing.find((entry) => entry.id === id);
  if (existingItem) {
    await deleteDownload(existingItem);
  }
  enqueueDownload(params);
}

/**
 * Rebuilds resumable tasks saved before an app restart.
 */
export async function restoreInterruptedDownloads(): Promise<void> {
  try {
    await restoreNativeDownloads();
    const raw = await AsyncStorage.getItem(ACTIVE_PENDING_KEY);
    if (!raw) return;
    const records = JSON.parse(raw) as PersistedActive[];
    await AsyncStorage.removeItem(ACTIVE_PENDING_KEY);
    if (!Array.isArray(records)) return;

    const completed = await getDownloads();
    const [restoredToken, restoredDownloadToken] = await Promise.all([
      getAuthToken(),
      getDownloadToken(),
    ]);
    for (const record of records) {
      if (!record?.id || completed.some((item) => item.id === record.id)) continue;
      if (!record.url || !record.localPath || isNovaVipDownloadSource(record)) continue;
      if (active.has(record.id)) continue;
      const params: StartDownloadParams = {
        animeId: record.animeId,
        ep: record.ep,
        title: record.title,
        cover: record.cover,
        site: record.site,
        quality: record.quality,
        url: record.url,
        authToken: restoredToken,
        downloadToken: restoredDownloadToken,
        subtitleUrl: record.subtitleUrl,
        englishSubtitleUrl: record.englishSubtitleUrl,
        subtitleTracks: record.subtitleTracks,
        hlsManifestUrl: record.hlsManifestUrl,
        headers: record.headers,
        mediaType: record.mediaType,
        alternatives: record.alternatives,
      };
      const isHls = isHlsDownloadCandidate({ url: record.url, hlsManifestUrl: record.hlsManifestUrl });
      const savedResumeState = !isHls && record.resumeState
        ? {
            ...record.resumeState,
            options: {
              ...record.resumeState.options,
              headers: requestHeaders(params),
            },
          }
        : undefined;
      enqueueDownload(
        params,
        savedResumeState ?? (!isHls && Platform.OS === "android" && record.bytesWritten > 0
          ? {
              url: record.url,
              fileUri: localFileUri(record.localPath),
              options: {
                headers: requestHeaders(params),
                sessionType: FileSystem.FileSystemSessionType.BACKGROUND,
              },
              resumeData: String(record.bytesWritten),
            }
          : undefined),
        record.localPath,
        record.status !== "paused",
      );
    }
  } catch {}
}

async function restoreNativeHlsDownloads(): Promise<void> {
  if (Platform.OS !== "android" || !hasNativeHlsDownloader()) return;
  const records = await listNativeHlsDownloads().catch(() => []);
  if (!records.length) return;

  const [restoredToken, restoredDownloadToken] = await Promise.all([
    getAuthToken(),
    getDownloadToken(),
  ]);

  for (const record of records) {
    let metadata: Partial<StartDownloadParams> & { id?: string; animeId?: number; ep?: number } = {};
    try {
      metadata = JSON.parse(record.metadataJson || "{}");
    } catch {
      await forgetNativeHlsDownload(record.appId);
      continue;
    }
    if (!metadata.id || !metadata.url || !metadata.animeId || !metadata.ep || isNovaVipDownloadSource(metadata)) {
      await forgetNativeHlsDownload(record.appId);
      continue;
    }
    const params: StartDownloadParams = {
      animeId: Number(metadata.animeId),
      ep: Number(metadata.ep),
      title: String(metadata.title || "عمل"),
      cover: String(metadata.cover || ""),
      site: String(metadata.site || "source"),
      quality: String(metadata.quality || "auto"),
      url: String(metadata.url),
      authToken: restoredToken,
      downloadToken: restoredDownloadToken,
      subtitleUrl: metadata.subtitleUrl ? String(metadata.subtitleUrl) : undefined,
      englishSubtitleUrl: metadata.englishSubtitleUrl ? String(metadata.englishSubtitleUrl) : undefined,
      subtitleTracks: Array.isArray(metadata.subtitleTracks) ? (metadata.subtitleTracks as Array<{ lang: string; label?: string; url: string }>) : undefined,
      hlsManifestUrl: metadata.hlsManifestUrl ? String(metadata.hlsManifestUrl) : undefined,
      headers: metadata.headers && typeof metadata.headers === "object"
        ? metadata.headers as Record<string, string>
        : undefined,
      mediaType: metadata.mediaType === "hls" || metadata.mediaType === "mp4" ? metadata.mediaType : undefined,
      alternatives: Array.isArray(metadata.alternatives) ? metadata.alternatives as DownloadAlternative[] : undefined,
    };

    const id = makeDownloadId(params.animeId, params.ep, params.site, params.quality);
    if (id !== record.appId) {
      await forgetNativeHlsDownload(record.appId);
      continue;
    }

    const existing = active.get(id);
    if (existing && existing.nativeHls) {
      existing.localPath = record.localPath ? localFileUri(record.localPath) : existing.localPath;
      existing.bytesWritten = Math.max(existing.bytesWritten, Math.max(0, record.bytesWritten || 0));
      existing.totalBytes = Math.max(existing.totalBytes, Math.max(0, record.totalBytes || 0));
      if (record.segmentsTotal > 0) {
        existing.segmentsDone = record.segmentsDone;
        existing.segmentsTotal = record.segmentsTotal;
        existing.progress = Math.max(0.01, Math.min(record.segmentsDone / record.segmentsTotal, 0.99));
      }
      if (record.status === "successful") {
        if (existing.nativePollTimer) clearTimeout(existing.nativePollTimer);
        await saveCompleted(existing).catch(() => {});
        active.delete(id);
        await forgetNativeHlsDownload(id);
        completeNotification(existing);
        notifyListeners();
      } else if (record.status === "failed") {
        if (existing.nativePollTimer) clearTimeout(existing.nativePollTimer);
        existing.status = "error";
        existing.errorMessage = record.reasonMessage || "تعذر تنزيل مقاطع البث لهذا السيرفر.";
        await forgetNativeHlsDownload(id);
        completeNotification(existing, true);
        notifyListeners();
      } else if (record.status === "running" && !existing.nativePollTimer && isAppActive()) {
        void pollNativeHlsDownload(existing);
      }
      continue;
    }

    if (record.status === "successful") {
      const restoredDone: RuntimeDownload = {
        id,
        animeId: params.animeId,
        ep: params.ep,
        title: params.title,
        cover: params.cover,
        site: params.site,
        quality: params.quality,
        progress: 1,
        bytesWritten: record.bytesWritten,
        totalBytes: record.totalBytes,
        retryCount: 0,
        status: "downloading",
        pauseSupported: true,
        hlsDirect: true,
        nativeHls: true,
        params,
        localPath: localFileUri(record.localPath || localPathFor(params)),
        notificationAt: 0,
        startedAt: Date.now(),
        cancelFn: () => { void cancelNativeHlsDownload(id); },
      };
      try {
        await saveCompleted(restoredDone);
        await forgetNativeHlsDownload(id);
      } catch {}
      continue;
    }

    if (record.status === "failed") {
      await forgetNativeHlsDownload(id);
      continue;
    }

    const isJobPaused = record.status === "paused";
    const restoredEntry: RuntimeDownload = {
      id,
      animeId: params.animeId,
      ep: params.ep,
      title: params.title,
      cover: params.cover,
      site: params.site,
      quality: params.quality,
      progress: record.segmentsTotal > 0
        ? Math.max(0.01, Math.min(record.segmentsDone / record.segmentsTotal, 0.99))
        : 0.02,
      bytesWritten: Math.max(0, record.bytesWritten || 0),
      totalBytes: Math.max(0, record.totalBytes || 0),
      segmentsDone: record.segmentsDone || 0,
      segmentsTotal: record.segmentsTotal || 0,
      retryCount: 0,
      status: isJobPaused ? "paused" : "downloading",
      pauseSupported: true,
      queued: false,
      hlsDirect: true,
      nativeHls: true,
      params,
      localPath: localFileUri(record.localPath || localPathFor(params)),
      notificationAt: 0,
      startedAt: Date.now(),
      cancelFn: () => {
        stopProgressTicker(restoredEntry);
        if (restoredEntry.nativePollTimer) clearTimeout(restoredEntry.nativePollTimer);
        void cancelNativeHlsDownload(id);
        FileSystem.deleteAsync(localFileUri(restoredEntry.localPath), { idempotent: true }).catch(() => {});
        FileSystem.deleteAsync(`${localFileUri(restoredEntry.localPath)}.part`, { idempotent: true }).catch(() => {});
      },
    };
    active.set(id, restoredEntry);
    notifyListeners();
    if (!isJobPaused) {
      await resumeNativeHlsDownload(id).catch(() => false);
      void pollNativeHlsDownload(restoredEntry);
    }
  }
}

async function restoreNativeDownloads(): Promise<void> {
  if (Platform.OS !== "android" || !isNativeDownloadAvailable()) return;
  if (restoreNativeInFlight) return restoreNativeInFlight;

  restoreNativeInFlight = (async () => {
    await restoreNativeHlsDownloads();
    const records = await listNativeDownloads();
    if (!records.length) return;

    const [restoredToken, restoredDownloadToken] = await Promise.all([
      getAuthToken(),
      getDownloadToken(),
    ]);

    for (const record of records) {
      let metadata: Partial<StartDownloadParams> & { id?: string; animeId?: number; ep?: number } = {};
      try {
        metadata = JSON.parse(record.metadataJson || "{}");
      } catch {
        await forgetNativeDownload(record.appId);
        continue;
      }
      if (!metadata.id || !metadata.url || !metadata.animeId || !metadata.ep || isNovaVipDownloadSource(metadata)) {
        await forgetNativeDownload(record.appId);
        continue;
      }

      const params: StartDownloadParams = {
        animeId: Number(metadata.animeId),
        ep: Number(metadata.ep),
        title: String(metadata.title || "عمل"),
        cover: String(metadata.cover || ""),
        site: String(metadata.site || "source"),
        quality: String(metadata.quality || "auto"),
        url: String(metadata.url),
        authToken: restoredToken,
        downloadToken: restoredDownloadToken,
        subtitleUrl: metadata.subtitleUrl ? String(metadata.subtitleUrl) : undefined,
        englishSubtitleUrl: metadata.englishSubtitleUrl ? String(metadata.englishSubtitleUrl) : undefined,
        subtitleTracks: Array.isArray(metadata.subtitleTracks) ? (metadata.subtitleTracks as Array<{ lang: string; label?: string; url: string }>) : undefined,
        hlsManifestUrl: metadata.hlsManifestUrl ? String(metadata.hlsManifestUrl) : undefined,
        headers: metadata.headers && typeof metadata.headers === "object"
          ? metadata.headers as Record<string, string>
          : undefined,
      };

      const id = makeDownloadId(params.animeId, params.ep, params.site, params.quality);
      if (id !== record.appId) {
        await forgetNativeDownload(record.appId);
        continue;
      }

      const existing = active.get(id);
      if (canReconcileNativeRecordWithoutCancel(existing, record) && existing) {
        existing.localPath = record.localPath || existing.localPath;
        existing.bytesWritten = Math.max(existing.bytesWritten, Math.max(0, record.bytesWritten || 0));
        existing.totalBytes = Math.max(existing.totalBytes, Math.max(0, record.totalBytes || 0));
        if (existing.totalBytes > 0) {
          existing.progress = Math.min(existing.bytesWritten / existing.totalBytes, 1);
        }
        const diskBytes = existing.totalBytes > 0 && existing.bytesWritten >= existing.totalBytes
          ? await readDiskFileSize(existing.localPath)
          : 0;
        if (
          shouldFinalizeNativeDownload({
            status: record.status,
            bytesWritten: existing.bytesWritten,
            totalBytes: existing.totalBytes,
            diskBytes,
            stablePolls: 1,
          })
        ) {
          stopProgressTicker(existing);
          if (existing.nativePollTimer) clearTimeout(existing.nativePollTimer);
          await saveCompleted(existing).catch(() => {});
          active.delete(id);
          await forgetNativeDownload(id);
          completeNotification(existing);
          notifyListeners();
          continue;
        }
        existing.status = record.status === "failed" || record.status === "unknown"
          ? "error"
          : record.status === "paused" ? "paused" : "downloading";
        existing.errorMessage = existing.status === "error" ? nativeFailureReason(record) : undefined;
        notifyListeners();
        if (existing.status === "downloading" && !existing.nativePollTimer && isAppActive()) {
          void pollNativeDownload(existing);
        }
        continue;
      }

      const diskBytes = record.totalBytes > 0 && record.bytesWritten >= record.totalBytes
        ? await readDiskFileSize(record.localPath)
        : 0;

      if (
        shouldFinalizeNativeDownload({
          status: record.status,
          bytesWritten: record.bytesWritten,
          totalBytes: record.totalBytes,
          diskBytes,
          stablePolls: 1,
        })
      ) {
        const restoredDone: RuntimeDownload = {
          id,
          animeId: params.animeId,
          ep: params.ep,
          title: params.title,
          cover: params.cover,
          site: params.site,
          quality: params.quality,
          progress: 1,
          bytesWritten: record.bytesWritten,
          totalBytes: record.totalBytes,
          retryCount: 0,
          status: "downloading",
          pauseSupported: false,
          params,
          localPath: localFileUri(record.localPath),
          nativeJobId: record.jobId,
          notificationAt: 0,
          startedAt: Date.now(),
          cancelFn: () => { void removeNativeDownload(id); },
        };
        try {
          await saveCompleted(restoredDone);
          await forgetNativeDownload(id);
        } catch {
          // Leave OS record visible for the next pass if not yet readable.
        }
        continue;
      }

      // Attach existing Android DownloadManager job in-place without calling enqueueDownload()
      const restoredEntry: RuntimeDownload = {
        id,
        animeId: params.animeId,
        ep: params.ep,
        title: params.title,
        cover: params.cover,
        site: params.site,
        quality: params.quality,
        progress: record.totalBytes > 0
          ? Math.min(Math.max(0, record.bytesWritten) / record.totalBytes, 1)
          : 0,
        bytesWritten: Math.max(0, record.bytesWritten || 0),
        totalBytes: Math.max(0, record.totalBytes || 0),
        retryCount: 0,
        status: record.status === "failed" || record.status === "unknown"
          ? "error"
          : record.status === "paused" ? "paused" : "downloading",
        errorMessage: record.status === "failed" || record.status === "unknown"
          ? nativeFailureReason(record)
          : undefined,
        pauseSupported: false,
        queued: false,
        params,
        localPath: localFileUri(record.localPath),
        nativeJobId: record.jobId,
        nativeCompleteStablePolls: 0,
        notificationAt: 0,
        startedAt: Date.now(),
        cancelFn: () => {
          stopProgressTicker(restoredEntry);
          if (restoredEntry.nativePollTimer) clearTimeout(restoredEntry.nativePollTimer);
          void removeNativeDownload(id);
          FileSystem.deleteAsync(localFileUri(restoredEntry.localPath), { idempotent: true }).catch(() => {});
        },
      };
      active.set(id, restoredEntry);
      notifyListeners();
      if (restoredEntry.status === "downloading") {
        startProgressTicker(restoredEntry);
        void pollNativeDownload(restoredEntry);
      }
    }
  })().finally(() => {
    restoreNativeInFlight = null;
  });

  return restoreNativeInFlight;
}

if (Platform.OS !== "web") {
  AppState.addEventListener("change", (state) => {
    persistActive();
    if (state !== "active") {
      if (progressNotifyTimer) {
        clearTimeout(progressNotifyTimer);
        progressNotifyTimer = null;
      }
      for (const entry of active.values()) {
        if (entry.nativePollTimer) {
          clearTimeout(entry.nativePollTimer);
          entry.nativePollTimer = undefined;
        }
      }
      return;
    }
    void restoreNativeDownloads();
    for (const entry of active.values()) {
      if (!entry.queued) {
        updateDownloadNotification(entry, true);
      }
      if (entry.nativeJobId != null && entry.status === "downloading") {
        if (entry.nativePollTimer) clearTimeout(entry.nativePollTimer);
        void pollNativeDownload(entry);
      }
      if (entry.nativeHls && entry.status === "downloading") {
        if (entry.nativePollTimer) clearTimeout(entry.nativePollTimer);
        void pollNativeHlsDownload(entry);
      }
    }
    notifyListeners();
  });
}
