/**
 * Nova Download Service
 *
 * Manages offline video downloads outside React screens:
 * - Phone-side direct HLS `.ts` segment downloader (concurrent chunks, 0% VPS ffmpeg)
 * - JS `DownloadResumable` for VPS proxies, Range-less streams, and fallback MP4s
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
import { getAuthToken, getDownloadToken, invalidateToken, secureStreamFetch } from "./secureApi";
import { getNativeIntegrityHeaders } from "./runtimeIntegrity";
import { appendDirectStreamParams, isDirectStreamVersion } from "./directStreamModeLogic.mjs";
import { getBaseUrl } from "./baseUrl";
import {
  isAnimeRiftSite,
  resolveAnimeRiftOnPhone,
  type AnimeRiftQualityKey,
} from "./animeRiftClient";
import { resolveDonghuaSiteOnPhone, type DonghuaSiteKey } from "./donghuaClient";
import { resolveAd1OnPhone } from "./directClientExtractor";
import {
  ensureSizedFile,
  openRandomAccessWriter,
  openSequentialPartWriter,
  readFileHeadBytes,
  type SequentialPartWriter,
} from "./nextFileBridge.mjs";
import { isFirstPartyVpsUrl } from "./hybridStreamLogic.mjs";
import {
  clampReportedBytes,
  resolveRestoredNativeId,
  shouldResetProgressForSourceChange,
  canFinalizeStalledFileOnDisk,
} from "./downloadRecoveryLogic.mjs";
import { matchRecoveredTitleToExisting } from "./downloadGroupingLogic.mjs";
import {
  buildHlsManifestCandidates,
  buildRefererHeaders,
  computeHlsSegmentConcurrency,
  decodeBase64Utf8,
  decryptAes128Cbc,
  hlsMasterNeedsAudioMux,
  hlsSegmentIv,
  parseMasterM3u8,
  parseMediaM3u8,
  rankHlsVariants,
} from "./hlsDownloaderLogic.mjs";
import {
  MP4_PROBE_RANGE_BYTES,
  cappedProgress,
  checkFreeSpace,
  classifyFetchFailure,
  downloadDedupeKey,
  evaluateMp4Probe,
  findDuplicateDownload,
  isDownloadStalled,
  planStallRecovery,
  multipartDoneBytes,
  parseContentRange,
  planMp4Multipart,
  retryDelayMs,
  validateSegmentBytes,
  type Mp4ProbeResult,
  computeIdleTimeoutMs,
  shouldTriggerInPlaceLinkRefresh,
  computeAdaptiveMp4ChunkBytes,
  formatDownloadErrorAr,
  applyDirectDownloadHeaders,
  isExpiredOrRejectedDownloadReason,
  buildFreshRecoveryQueue,
} from "./downloadProbeLogic.mjs";
import {
  canReconcileNativeRecordWithoutCancel,
  isDubbedStreamProxyUrl,
  isHlsDownloadCandidate,
  pickQueuedEntriesToStart,
  prepareDownloadRequestUrl,
  shouldFinalizeNativeDownload,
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
  nativeErrorDetail,
  nativeExportRoute,
  needsRenamedTempCopy,
  planGallerySave,
  sanitizeExportBaseName,
  sizeBucket,
} from "./gallerySaveLogic.mjs";
import { logCrash } from "./crashLogger";
import {
  cancelNativeHlsDownload,
  cancelNativeMp4Download,
  forgetNativeDownload,
  forgetNativeHlsDownload,
  exportMediaToGalleryNative,
  exportMediaToSafTreeNative,
  forgetNativeMp4Download,
  hasNativeMediaExporter,
  hasNativeHlsDownloader,
  hasNativeMp4Downloader,
  isIgnoringBatteryOptimizations,
  isNativeDownloadAvailable,
  listNativeDownloads,
  listNativeHlsDownloads,
  listNativeMp4Downloads,
  pauseNativeHlsDownload,
  pauseNativeMp4Download,
  removeNativeDownload,
  requestIgnoreBatteryOptimizations,
  resumeNativeHlsDownload,
  resumeNativeMp4Download,
  startNativeHlsDownload,
  startNativeMp4Download,
  type NativeDownloadRecord,
} from "expo-nova-download";

const DOWNLOADS_KEY = "nova-downloads-v3";
const ACTIVE_PENDING_KEY = "nova-downloads-active-v2";
const DOWNLOADS_ROOT = `${FileSystem.documentDirectory ?? ""}downloads/`;
const MAX_RETRIES = 3;
// One active download at a time: each engine already parallelises
// segments/Range parts internally, so a second task only splits a 4G
// link, doubles JS/native polling and freezes the UI. Extra presses
// queue visibly as «بالانتظار» and start automatically in order.
const MAX_CONCURRENT_JS_DOWNLOADS = 1;

const JS_WRITE_SLICE_BYTES = 256 * 1024;
const yieldJsFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function writeSequentialYielding(
  writer: SequentialPartWriter,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  if (bytes.byteLength <= JS_WRITE_SLICE_BYTES) {
    writer.writeBytes(bytes);
    return;
  }
  for (let off = 0; off < bytes.byteLength; off += JS_WRITE_SLICE_BYTES) {
    if (signal?.aborted) break;
    const end = Math.min(bytes.byteLength, off + JS_WRITE_SLICE_BYTES);
    writer.writeBytes(bytes.subarray(off, end));
    if (end < bytes.byteLength) await yieldJsFrame();
  }
}

async function writeRandomAccessYielding(
  writer: { writeBytesAt: (offset: number, bytes: Uint8Array) => void },
  startOffset: number,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  if (bytes.byteLength <= JS_WRITE_SLICE_BYTES) {
    writer.writeBytesAt(startOffset, bytes);
    return;
  }
  for (let off = 0; off < bytes.byteLength; off += JS_WRITE_SLICE_BYTES) {
    if (signal?.aborted) break;
    const end = Math.min(bytes.byteLength, off + JS_WRITE_SLICE_BYTES);
    writer.writeBytesAt(startOffset + off, bytes.subarray(off, end));
    if (end < bytes.byteLength) await yieldJsFrame();
  }
}


const HLS_SEGMENT_RETRIES = 8;
const HLS_BUFFER_WINDOW_SEGMENTS = 16;
const HLS_BUFFER_MAX_BYTES = 16 * 1024 * 1024;
const NOTIFICATION_CHANNEL = "nova-downloads";
const NATIVE_HLS_NOTIFICATION_CHANNEL = "nova-hls-downloads";
const NATIVE_COMPLETE_NOTIFICATION_CHANNEL = "nova-downloads-complete";
const MOBILE_CLIENT_ID = "nova-anime-mobile-v1";
const MOBILE_PACKAGE_NAME =
  Constants.expoConfig?.android?.package ||
  Constants.expoConfig?.ios?.bundleIdentifier ||
  "com.nova.anime";
const MOBILE_VERSION = Constants.expoConfig?.version || "1.0.0";
const DIRECT_CDN_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36";
const ALT_RIFT_UA = "Dart/3.10 (dart:io)";
const DONGHUA_SITE_SET = new Set<string>(["donghua_ax", "donghua_ak", "donghua_ds"]);
function isPhoneManagedSite(site: string | undefined): boolean {
  const s = String(site || "").trim().toLowerCase();
  return isAnimeRiftSite(s) || DONGHUA_SITE_SET.has(s) || s === "anime4up2_hard";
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
  fileSize: number;
  downloadedAt: number;
  galleryAssetId?: string;
  gallerySavedAt?: number;
  gallerySavedVia?: "gallery" | "saf";
  galleryExportUri?: string;
  /** True only when the asset verifiably landed in the Nova Anime album. */
  galleryAlbumPlaced?: boolean;
  /** Display name of the exported copy, so the user can find it. */
  galleryExportName?: string;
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
  /** Measured (EMA) download speed, bytes/sec; 0 until measurable. */
  speedBytesPerSec?: number;
  /** Non-terminal status line, e.g. links are being renewed. */
  statusText?: string;
  cancelFn: () => void;
}

export interface DownloadResolveContext {
  sourceAnimeId?: string;
  title?: string;
  english?: string;
  titles?: string[];
  format?: string;
  year?: string;
  episodes?: string;
  native?: string;
  titleAr?: string;
  anslayerId?: string;
  awAnimeId?: string;
  /** Optional section tag so mid-download link refresh works across ALL dubbed & film sections too. */
  section?: "anime" | "aw-dubbed" | "animezid" | "sd2" | "arabic-toons" | "carateen" | "laroza" | "film";
  seriesSlug?: string;
  vid?: string;
  serverIndex?: number;
  watchUrl?: string;
  embedUrl?: string;
  pageUrl?: string;
  tmdbId?: number;
  mediaType?: "movie" | "tv";
  season?: number;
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
  /** Original/proxied HLS manifest used to download segments directly on phone & extract embedded subtitles. */
  hlsManifestUrl?: string;
  headers?: Record<string, string>;
  /** Alternate servers for the same episode, tried automatically on failure. */
  fallbackSources?: Array<{
    url: string;
    hlsManifestUrl?: string;
    headers?: Record<string, string>;
    site?: string;
  }>;
  /** Everything fetch-source needs to mint FRESH signed links when the
   * captured ones expire mid-download (262MB into an episode). */
  resolveContext?: DownloadResolveContext;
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
  hlsManifestUrl?: string;
  headers?: Record<string, string>;
  resumeState?: ResumeState;
  fallbackSources?: StartDownloadParams["fallbackSources"];
  resolveContext?: DownloadResolveContext;
};

type RuntimeDownload = ActiveDownload & {
  params: StartDownloadParams;
  localPath: string;
  resumable?: FileSystem.DownloadResumable;
  hlsAbortController?: AbortController;
  mp4AbortController?: AbortController;
  hlsLastErrorAr?: string;
  nativeHlsTried?: boolean;
  nativeHlsPreferProxy?: boolean;
  nativeMissingPolls?: number;
  separateAudioMux?: boolean;
  nativeMp4?: boolean;
  nativeMp4Tried?: boolean;
  lastProgressAt?: number;
  stallResumeAttempts?: number;
  lastProgressValue?: number;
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
  terminalNotified?: boolean;
  freshResolveAttempts?: number;
  freshSiteQueue?: string[];
  speedSampleBytes?: number;
  speedSampleAt?: number;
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

function safeDecodeUri(value: string): string {
  try { return decodeURI(value); } catch {
    try { return decodeURIComponent(value); } catch { return value; }
  }
}

function safeEncodeFileUri(value: string): string {
  try {
    const decoded = safeDecodeUri(value);
    return encodeURI(decoded);
  } catch {
    return value;
  }
}

function canonicalLocalPathKey(path: string): string {
  if (!path) return "";
  return safeDecodeUri(localFileUri(path)).replace(/^file:\/\/+/i, "/").replace(/\/+/g, "/");
}

function fileUriVariants(path: string): string[] {
  if (!path) return [];
  const raw = localFileUri(path);
  const decoded = localFileUri(safeDecodeUri(raw));
  const encoded = safeEncodeFileUri(decoded);
  const stripped = decoded.startsWith("file://") ? decoded.slice(7) : decoded;
  return Array.from(new Set([raw, decoded, encoded, path, stripped].filter(Boolean)));
}

export async function resolveExistingFileUri(
  path: string,
): Promise<{ uri: string; size: number } | null> {
  for (const candidate of fileUriVariants(path)) {
    try {
      const info = await FileSystem.getInfoAsync(candidate, { size: true });
      if (info.exists) {
        return {
          uri: (info as { uri?: string }).uri || candidate,
          size: (info as { size?: number }).size ?? 0,
        };
      }
    } catch {}
  }
  return null;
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

let downloadsStoreQueue: Promise<unknown> = Promise.resolve();

function mutateDownloads(
  updater: (items: DownloadItem[]) => DownloadItem[],
): Promise<DownloadItem[]> {
  const run = downloadsStoreQueue.then(async () => {
    const current = await getDownloads();
    const next = updater(current);
    await AsyncStorage.setItem(DOWNLOADS_KEY, JSON.stringify(next));
    return next;
  });
  downloadsStoreQueue = run.catch(() => {});
  return run;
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
  await mutateDownloads(() => items);
}

let lastReconcileAt = 0;

/**
 * Scans DOWNLOADS_ROOT for valid video files (.mp4/.ts) missing from AsyncStorage
 * (for example after an encoding mismatch or interrupted metadata save) and restores
 * them automatically so user downloads never vanish.
 */
export async function reconcileDiskDownloads(force = false): Promise<DownloadItem[]> {
  const now = Date.now();
  if (!force && now - lastReconcileAt < 15_000) {
    return getDownloads();
  }
  lastReconcileAt = now;
  const current = await getDownloads();
  try {
    const rootInfo = await FileSystem.getInfoAsync(DOWNLOADS_ROOT).catch(() => null);
    if (!rootInfo?.exists) return current;
    const knownPaths = new Set(current.map((item) => canonicalLocalPathKey(item.localPath)));
    const activePaths = new Set(
      [...active.values()].map((entry) => canonicalLocalPathKey(entry.localPath)),
    );
    const recovered: DownloadItem[] = [];
    const titleDirs = await FileSystem.readDirectoryAsync(DOWNLOADS_ROOT).catch(() => []);
    for (const titleEntry of titleDirs) {
      if (titleEntry.startsWith(".")) continue;
      const titleDir = `${DOWNLOADS_ROOT}${titleEntry}/`;
      const siteDirs = await FileSystem.readDirectoryAsync(titleDir).catch(() => null);
      if (!siteDirs) continue;
      for (const siteEntry of siteDirs) {
        if (siteEntry.startsWith(".")) continue;
        const siteDir = `${titleDir}${siteEntry}/`;
        const files = await FileSystem.readDirectoryAsync(siteDir).catch(() => null);
        if (!files) continue;
        for (const fileName of files) {
          if (!/\.(?:mp4|ts|m4v|mkv)$/i.test(fileName)) continue;
          if (/\.(?:part|tmp)$/i.test(fileName)) continue;
          const fileUri = `${siteDir}${fileName}`;
          const key = canonicalLocalPathKey(fileUri);
          if (knownPaths.has(key) || activePaths.has(key)) continue;
          const resolved = await resolveExistingFileUri(fileUri);
          if (!resolved || resolved.size < MIN_VALID_VIDEO_BYTES) continue;
          const m = fileName.match(/^(\d+)-([^.]+)\.(?:mp4|ts|m4v|mkv)$/i);
          const ep = m ? Math.max(1, parseInt(m[1], 10) || 1) : 1;
          const quality = m ? m[2] : "720p";
          const cleanTitle = safeDecodeUri(titleEntry).replace(/-/g, " ").trim() || "حلقة محمّلة";
          const cleanSite = safeDecodeUri(siteEntry).trim() || "source";
          const subCandidate = await resolveExistingFileUri(subtitlePathForVideo(resolved.uri));
          const recoveredId = `recovered_${variantKey(cleanTitle)}_ep${ep}_${variantKey(cleanSite)}_${variantKey(quality)}`;
          knownPaths.add(key);
          const matchedExisting = matchRecoveredTitleToExisting(current, cleanTitle);
          recovered.push({
            id: recoveredId,
            animeId: matchedExisting?.animeId ?? 0,
            ep,
            title: matchedExisting?.title || cleanTitle,
            cover: matchedExisting?.cover || "",
            site: cleanSite,
            quality,
            localPath: resolved.uri,
            subtitleLocalPath: subCandidate?.uri,
            fileSize: resolved.size,
            downloadedAt: Date.now(),
          });
        }
      }
    }
    if (recovered.length > 0) {
      return await mutateDownloads((latest) => {
        const latestKeys = new Set(latest.map((item) => canonicalLocalPathKey(item.localPath)));
        const fresh = recovered.filter((item) => !latestKeys.has(canonicalLocalPathKey(item.localPath)));
        return fresh.length > 0 ? [...latest, ...fresh] : latest;
      });
    }
  } catch {}
  return getDownloads();
}

/** Only a non-empty file is considered playable. Never destructively wipes metadata on read glitches. */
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

  const resolved = await resolveExistingFileUri(item.localPath);
  if (resolved && resolved.size >= MIN_VALID_VIDEO_BYTES) {
    return resolved.uri !== item.localPath ? { ...item, localPath: resolved.uri } : item;
  }
  return null;
}

export async function deleteDownload(item: DownloadItem): Promise<void> {
  for (const candidate of fileUriVariants(item.localPath)) {
    try { await FileSystem.deleteAsync(candidate, { idempotent: true }); } catch {}
  }
  if (item.subtitleLocalPath) {
    for (const candidate of fileUriVariants(item.subtitleLocalPath)) {
      try { await FileSystem.deleteAsync(candidate, { idempotent: true }); } catch {}
    }
  }
  await mutateDownloads((items) => items.filter((entry) => entry.id !== item.id));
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
const GALLERY_LEGACY_STORAGE_BLOCKED = true;
const GALLERY_ALBUM_NAME = "Nova Anime";
const GALLERY_APP_TAG = "anime-nova";

function logGallerySaveFailure(stage: string, code: string, ext: string, sizeBytes: number, detail = ""): void {
  // Privacy-safe context only: app, Android API, extension, size bucket,
  // stage, classified code and a native error token. Never title/path/size.
  try {
    logCrash({
      type: "js",
      message: `gallery-save-failed app=${GALLERY_APP_TAG} androidApi=${Platform.OS === "android" ? Platform.Version : Platform.OS} ext=${ext || "unknown"} sizeBucket=${sizeBucket(sizeBytes)} stage=${stage} code=${code}${detail ? ` detail=${detail}` : ""}`,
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
      galleryAlbumPlaced: false,
      galleryExportName: `${baseName}${plan.ext}`,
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

async function saveViaNativeExporter(
  item: DownloadItem,
  fileUri: string,
  plan: { ext: string; mime: string; code: string },
  sizeBytes: number,
): Promise<DownloadItem> {
  const unique = `${Date.now().toString(36)}${item.id.replace(/[^a-zA-Z0-9]/g, "").slice(-6)}`;
  const exportName = `${sanitizeExportBaseName(item.title, item.ep, unique)}${plan.ext}`;
  const route = (nativeExportRoute as any)({
    androidApiLevel: Platform.OS === "android" ? Number(Platform.Version) : null,
  });

  const persist = async (updated: DownloadItem): Promise<DownloadItem> => {
    const items = await getDownloads();
    await saveDownloads(items.map((e) => (e.id === item.id ? updated : e)));
    return updated;
  };
  const verifyWritten = (written: number) => {
    if (Number.isFinite(written) && written > 0 && written !== sizeBytes) {
      throw new Error("copy_incomplete");
    }
  };

  const tryGallery = async (): Promise<DownloadItem> => {
    const result = await exportMediaToGalleryNative({
      sourcePath: fileUri, displayName: exportName,
      mimeType: plan.mime, albumName: GALLERY_ALBUM_NAME,
    });
    verifyWritten(result.bytesWritten);
    return persist({
      ...item,
      galleryAssetId: result.uri.split("/").pop() || undefined,
      gallerySavedAt: Date.now(),
      gallerySavedVia: "gallery",
      galleryExportUri: undefined,
      galleryAlbumPlaced: true,
      galleryExportName: result.displayName || exportName,
    });
  };

  const trySafFolder = async (): Promise<DownloadItem> => {
    const confirmed = await confirmSafExport(plan.code);
    if (!confirmed) {
      throw new GallerySaveError("cancelled", "أُلغي الحفظ. لم يُنسخ أي ملف، وبقي الفيديو داخل التطبيق كما هو.");
    }
    const perm = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!perm.granted || !perm.directoryUri) {
      throw new GallerySaveError("cancelled", "أُلغي اختيار المجلد، فلم يُحفظ أي ملف. بقي الفيديو داخل التطبيق كما هو.");
    }
    const result = await exportMediaToSafTreeNative({
      sourcePath: fileUri, treeUri: perm.directoryUri,
      displayName: exportName, mimeType: plan.mime,
    });
    verifyWritten(result.bytesWritten);
    return persist({
      ...item, galleryAssetId: undefined, gallerySavedAt: Date.now(),
      gallerySavedVia: "saf", galleryExportUri: result.uri,
      galleryAlbumPlaced: false,
      galleryExportName: result.displayName || exportName,
    });
  };

  // MediaStore first on Android 10+ for every container/size: insert into
  // Movies/Nova Anime needs no storage permission there and streams.
  // Routing .ts/.mkv to the SAF picker first failed on a real Android 14
  // device (1.04 GiB .ts) with the raw native error swallowed as
  // code=unknown; SAF remains the automatic fallback, and vice versa
  // below Android 10 where MediaStore RELATIVE_PATH does not exist.
  const attempts: Array<{ stage: string; run: () => Promise<DownloadItem> }> =
    route === "gallery_first"
      ? [
          { stage: "native_gallery", run: tryGallery },
          { stage: "native_saf", run: trySafFolder },
        ]
      : [
          { stage: "native_saf", run: trySafFolder },
          { stage: "native_gallery", run: tryGallery },
        ];

  let lastError: unknown = null;
  for (const attempt of attempts) {
    try {
      return await attempt.run();
    } catch (error) {
      if (error instanceof GallerySaveError && error.code === "cancelled") throw error;
      const raw = error instanceof Error ? error.message : String(error);
      const classified = classifyGalleryError(raw, { sizeBytes, ext: plan.ext });
      logGallerySaveFailure(attempt.stage, classified.code, plan.ext, sizeBytes, (nativeErrorDetail as any)(raw));
      // A missing source or a full disk fails identically on both routes.
      if (classified.code === "missing" || classified.code === "space") {
        throw new GallerySaveError(classified.code, classified.messageAr);
      }
      lastError = error;
    }
  }
  const raw = lastError instanceof Error ? lastError.message : String(lastError || "");
  const classified = classifyGalleryError(raw, { sizeBytes, ext: plan.ext });
  throw new GallerySaveError(classified.code, classified.messageAr);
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

  // Native streaming exporter (next APK): no 2 GiB transferTo ceiling, no
  // 64 MiB SAF base64 cap, real Movies/Nova Anime album. On the current
  // APK hasNativeMediaExporter() is false and the OTA path below applies.
  if (
    Platform.OS === "android" &&
    hasNativeMediaExporter() &&
    plan.code !== "playlist" &&
    plan.code !== "space" &&
    plan.code !== "missing"
  ) {
    return saveViaNativeExporter(item, fileUri, plan, size);
  }
  if (plan.action === "blocked") {
    logGallerySaveFailure("plan", plan.code, plan.ext, size);
    throw new GallerySaveError(plan.code, plan.messageAr || "تعذّر الحفظ في المعرض.");
  }
  if (plan.action === "saf") {
    return saveViaSafFolder(item, fileUri, plan, size);
  }

  const permission = await MediaLibrary.requestPermissionsAsync(true);
  if (permission.status !== "granted" && String(Platform.OS) !== "android") {
    if (Platform.OS === "android" && size <= SAF_MEMORY_MAX_BYTES) {
      return saveViaSafFolder(item, fileUri, { ...plan, code: "permission_fallback" }, size);
    }
    logGallerySaveFailure("permission", "permission", plan.ext, size);
    throw new GalleryPermissionError(permission.canAskAgain !== false);
  }

  // If the real container differs from the stored extension (e.g. MKV
  // stored as .mp4), copy to a correctly named temp file first so the
  // gallery records the right name/MIME. The original is never renamed.
  // Always export under a findable Arabic display name (title + episode),
  // not the generic internal "ep-quality.mp4". The temp copy needs a second
  // file worth of free space on top of the gallery copy; when space is
  // tight, fall back to the original name instead of failing the save.
  let sourceUri = fileUri;
  let tempUri: string | null = null;
  let exportName = `${sanitizeExportBaseName(item.title, item.ep, "")}${plan.ext}`;
  if (freeBytes == null || freeBytes >= size * 2 || needsRenamedTempCopy(plan)) {
    try {
      const unique = `${Date.now().toString(36)}${item.id.replace(/[^a-zA-Z0-9]/g, "").slice(-6)}`;
      exportName = `${sanitizeExportBaseName(item.title, item.ep, unique)}${plan.ext}`;
      tempUri = `${DOWNLOADS_ROOT}gallery-export/${exportName}`;
      await ensureDirectoryFor(tempUri);
      await FileSystem.copyAsync({ from: fileUri, to: tempUri });
      sourceUri = tempUri;
    } catch {
      tempUri = null;
      sourceUri = fileUri; // Fall back to the original name rather than fail.
      exportName = fileUri.split("/").pop() || exportName;
    }
  } else {
    exportName = fileUri.split("/").pop() || exportName;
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

  /* Album placement through expo-media-library is legacy filesystem code:
     getAlbumAsync demands a read permission this APK does not hold for
     video, and createAlbum/addAssets move files through public-directory
     File APIs that scoped storage rejects on Android 11+. Every logged
     gallery save on Android 13-16 failed exactly there (album_failed)
     while the asset itself had already landed in DCIM, and the UI still
     claimed "inside the Nova Anime album". Stop attempting it and stop
     claiming it: the copy is in DCIM under exportName. Real album
     placement (MediaStore RELATIVE_PATH Movies/Nova Anime) needs the
     native exporter in the next APK. */
  const updated: DownloadItem = {
    ...item,
    galleryAssetId: asset.id,
    gallerySavedAt: Date.now(),
    gallerySavedVia: "gallery",
    galleryExportUri: undefined,
    galleryAlbumPlaced: false,
    galleryExportName: exportName,
  };
  const items = await getDownloads();
  await saveDownloads(items.map((entry) => (entry.id === item.id ? updated : entry)));
  return updated;
}

export async function clearAllDownloads(): Promise<void> {
  const items = await getDownloads();
  await Promise.allSettled(items.flatMap((item) => [
    FileSystem.deleteAsync(localFileUri(item.localPath), { idempotent: true }),
    item.subtitleLocalPath
      ? FileSystem.deleteAsync(localFileUri(item.subtitleLocalPath), { idempotent: true })
      : Promise.resolve(),
  ]));
  await AsyncStorage.removeItem(DOWNLOADS_KEY);
}

function persistActive(): void {
  const records: PersistedActive[] = Array.from(active.values())
    // Android DownloadManager owns these jobs and restores them itself. Saving
    // them as JS resumables would make a reopened app start a duplicate task.
    .filter((entry) => entry.nativeJobId == null && !entry.nativeHls && !entry.nativeMp4)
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
      hlsManifestUrl: entry.params.hlsManifestUrl,
      headers: entry.params.headers,
      resumeState: entry.resumeState,
      fallbackSources: entry.params.fallbackSources,
      resolveContext: entry.params.resolveContext,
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
  if (elapsed >= 1200) {
    lastProgressNotifyAt = now;
    for (const listener of listeners) {
      try { listener(); } catch {}
    }
    if (now - lastProgressPersistAt >= 4_000) {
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
  }, Math.max(80, 1000 - elapsed));
}

let nativeDownloadChannelsReady = false;
let nativeDownloadChannelsInFlight: Promise<boolean> | null = null;

/**
 * Ensure Android's native foreground-service notification channels exist BEFORE
 * starting NovaHlsForegroundService (HLS or MP4). On Android 8+, calling
 * startForeground() with a channel that hasn't been registered yet throws a
 * fatal RemoteServiceException. Creating notification channels does NOT require
 * POST_NOTIFICATIONS runtime permission, so this runs unconditionally on Android.
 */
export async function ensureNativeDownloadChannels(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  if (nativeDownloadChannelsReady) return true;
  if (!nativeDownloadChannelsInFlight) {
    nativeDownloadChannelsInFlight = (async () => {
      try {
        await Notifications.setNotificationChannelAsync(NATIVE_HLS_NOTIFICATION_CHANNEL, {
          name: "التنزيلات السريعة",
          importance: Notifications.AndroidImportance.LOW,
          sound: null,
          enableVibrate: false,
          showBadge: false,
        });
        await Notifications.setNotificationChannelAsync(NATIVE_COMPLETE_NOTIFICATION_CHANNEL, {
          name: "اكتمال التنزيلات",
          importance: Notifications.AndroidImportance.DEFAULT,
          showBadge: false,
        }).catch(() => {});
        nativeDownloadChannelsReady = true;
        return true;
      } catch {
        return false;
      } finally {
        nativeDownloadChannelsInFlight = null;
      }
    })();
  }
  return nativeDownloadChannelsInFlight;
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
        await ensureNativeDownloadChannels().catch(() => false);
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
  if (entry.nativeJobId != null || entry.nativeHls || entry.nativeMp4) return;
  const now = Date.now();
  if (!force && now - entry.notificationAt < 2_500) return;
  entry.notificationAt = now;
  if (entry.notificationPromise) return;

  entry.notificationPromise = (async () => {
    if (!(await configureNotifications())) return;
    const identifier = `nova-download-${entry.id}`;
    const percentage = Math.min(99, Math.round(Math.max(0, Math.min(1, entry.progress)) * 100));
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
  if (entry.terminalNotified) return;
  entry.terminalNotified = true;
  if (entry.nativeJobId != null && !error) return;
  // The native MP4 foreground engine posts its own terminal notification;
  // a second JS one for the same task read as duplicate «اكتمل» alerts.
  if (entry.nativeMp4) return;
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
    mp4AbortController: _mp4AbortController,
    hlsLastErrorAr: _hlsLastErrorAr,
    nativeHlsTried: _nativeHlsTried,
    nativeHlsPreferProxy: _nativeHlsPreferProxy,
    nativeMissingPolls: _nativeMissingPolls,
    nativeMp4: _nativeMp4,
    nativeMp4Tried: _nativeMp4Tried,
    lastProgressAt: _lastProgressAt,
    lastProgressValue: _lastProgressValue,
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
    freshResolveAttempts: _freshResolveAttempts,
    freshSiteQueue: _freshSiteQueue,
    speedSampleBytes: _speedSampleBytes,
    speedSampleAt: _speedSampleAt,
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
  const hadNativeMp4 = Boolean(entry.nativeMp4);
  entry.cancelFn();
  active.delete(id);
  if (hadNative) {
    await removeNativeDownload(id).catch(() => false);
  }
  if (hadNativeHls) {
    await cancelNativeHlsDownload(id).catch(() => false);
  }
  if (hadNativeMp4) {
    await cancelNativeMp4Download(id).catch(() => false);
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
  if (entry.nativeMp4) {
    notifyListeners();
    dispatchQueuedDownloads();
    await pauseNativeMp4Download(id).catch(() => false);
    return;
  }
  entry.hlsAbortController?.abort();
  entry.hlsAbortController = undefined;
  entry.mp4AbortController?.abort();
  entry.mp4AbortController = undefined;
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
  if (!entry || entry.nativeJobId != null) return;
  if (entry.status !== "paused" && entry.status !== "error") return;
  const wasError = entry.status === "error";
  const prevErrorMessage = entry.errorMessage;
  if (wasError) {
    entry.freshResolveAttempts = 0;
    entry.freshSiteQueue = undefined;
    entry.nativeHlsTried = false;
    entry.nativeHlsPreferProxy = false;
    entry.nativeMissingPolls = 0;
    entry.stallResumeAttempts = 0;
    entry.nativeMp4Tried = false;
  }
  entry.status = "downloading";
  entry.errorMessage = undefined;
  entry.statusText = undefined;
  if (wasError && isExpiredOrRejectedReason(prevErrorMessage)) {
    entry.queued = true;
    entry.nativeHls = false;
    entry.nativeMp4 = false;
    entry.resumeState = undefined;
    entry.statusText = "جارٍ تجديد رابط التحميل من السيرفر…";
    notifyListeners();
    void recoverWithFreshLinks(entry, true).then((recovered) => {
      if (!recovered && active.has(entry.id) && entry.status === "downloading" && !isPaused(entry)) {
        entry.queued = true;
        notifyListeners();
        dispatchQueuedDownloads();
      }
    });
    return;
  }
  if (entry.nativeMp4) {
    entry.queued = false;
    entry.lastProgressAt = Date.now();
    notifyListeners();
    void resumeNativeMp4Download(id)
      .then(() => {
        if (active.has(entry.id) && entry.status === "downloading") {
          void pollNativeMp4Download(entry);
        }
      })
      .catch(() => {});
    return;
  }
  if (entry.nativeHls) {
    entry.queued = false;
    entry.lastProgressAt = Date.now();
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

// Freshest first-party tokens seen this session. The anon app token lives
// ~5 minutes, far shorter than a background episode download, so every
// first-party request must be able to pick up a renewed token instead of
// the stale one captured when the user pressed download.
let freshAuthToken: string | null = null;
let freshDownloadToken: string | null = null;
let tokenRefreshInFlight: Promise<void> | null = null;

async function refreshDownloadTokens(force = false): Promise<void> {
  if (tokenRefreshInFlight) return tokenRefreshInFlight;
  tokenRefreshInFlight = (async () => {
    try {
      if (force) await invalidateToken().catch(() => {});
      const [auth, dl] = await Promise.all([
        getAuthToken().catch(() => null),
        getDownloadToken().catch(() => null),
      ]);
      if (auth) freshAuthToken = auth;
      if (dl) freshDownloadToken = dl;
    } catch {}
  })().finally(() => {
    tokenRefreshInFlight = null;
  });
  return tokenRefreshInFlight;
}

async function refreshEntryTokens(entry: RuntimeDownload, force = false): Promise<void> {
  await refreshDownloadTokens(force);
  if (freshAuthToken) entry.params = { ...entry.params, authToken: freshAuthToken };
  if (freshDownloadToken) entry.params = { ...entry.params, downloadToken: freshDownloadToken };
}

/** On a first-party 401/403, renew tokens once and patch the header bag. */
async function renewFirstPartyHeaders(
  headers: Record<string, string>,
  targetUrl: string,
): Promise<boolean> {
  if (!isFirstPartyVpsUrl(targetUrl, getBaseUrl())) return false;
  await refreshDownloadTokens(true);
  if (!freshAuthToken && !freshDownloadToken) return false;
  if (freshAuthToken) headers["X-App-Token"] = freshAuthToken;
  if (freshDownloadToken) headers["X-Download-Token"] = freshDownloadToken;
  return true;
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
      if (v && !/^(host|content-length|x-app-token|x-download-token|x-nova-client|x-nova-package|x-nova-version|x-nova-cert|x-nova-tamper|x-nova-direct-mode|authorization)$/i.test(k)) {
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
  // First-party media routes enforce the 1.0.12 release identity: without
  // X-Nova-Cert the server rejects even the official app as APK_TAMPERED
  // (observed in production logs for hls-proxy/seg-proxy). Send exactly the
  // identity secureFetch sends, plus the freshest tokens.
  const headers: Record<string, string> = {
    ...sourceHeaders,
    "X-Nova-Client": MOBILE_CLIENT_ID,
    "X-Nova-Package": MOBILE_PACKAGE_NAME,
    "X-Nova-Version": MOBILE_VERSION,
    ...(isDirectStreamVersion(MOBILE_VERSION) ? { "X-Nova-Direct-Mode": "1" } : {}),
    ...getNativeIntegrityHeaders(),
    "User-Agent": `NovaAnime/${MOBILE_VERSION} (Mobile)`,
    "Accept": "video/mp4,video/*;q=0.9,*/*;q=0.1",
  };
  const authToken = freshAuthToken || params.authToken;
  const downloadToken = freshDownloadToken || params.downloadToken;
  if (authToken) headers["X-App-Token"] = authToken;
  if (downloadToken) headers["X-Download-Token"] = downloadToken;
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
  const headers: Record<string, string> = {
    ...requestHeaders(params, url),
    Accept: "application/vnd.apple.mpegurl, text/vtt, application/x-subrip, text/plain, */*",
  };
  let response = await fetch(url, { headers });
  if ((response.status === 401 || response.status === 403) &&
      await renewFirstPartyHeaders(headers, url)) {
    response = await fetch(url, { headers });
  }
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
    hlsManifestUrl: entry.params.hlsManifestUrl,
    headers: entry.params.headers,
    fallbackSources: entry.params.fallbackSources,
    resolveContext: entry.params.resolveContext,
  };
}

async function readDiskFileSize(path: string): Promise<number> {
  if (!path) return 0;
  const resolved = await resolveExistingFileUri(path);
  return resolved ? resolved.size : 0;
}

async function pollNativeDownload(entry: RuntimeDownload): Promise<void> {
  if (!active.has(entry.id) || entry.nativeJobId == null) return;
  try {
    const records = await listNativeDownloads();
    const record = records.find((item) => item.appId === entry.id);
    if (!record) {
      // Check if Android auto-cleaned an already finished file before declaring error
      const existingSize = await readDiskFileSize(entry.localPath);
      if (existingSize >= MIN_VALID_VIDEO_BYTES && (entry.totalBytes <= 0 || existingSize >= entry.totalBytes * 0.9)) {
        stopProgressTicker(entry);
        try {
          await saveCompleted(entry);
          active.delete(entry.id);
          entry.nativePollTimer = undefined;
          await forgetNativeDownload(entry.id);
          completeNotification(entry);
          notifyListeners();
          return;
        } catch (err) {
          entry.nativePollTimer = undefined;
          entry.status = "error";
          entry.errorMessage = err instanceof Error && err.message ? err.message : "الملف المحمّل غير صالح.";
          notifyListeners();
          return;
        }
      }
      entry.nativePollTimer = undefined;
      entry.status = "error";
      entry.errorMessage = "اختفت مهمة التنزيل من Android قبل اكتمالها.";
      notifyListeners();
      return;
    }

    entry.localPath = record.localPath || entry.localPath;
    const recBytes = Math.max(0, record.bytesWritten || 0);
    const recTotal = Math.max(0, record.totalBytes || 0);
    entry.bytesWritten = Math.max(entry.bytesWritten, recBytes);
    updateDownloadSpeed(entry);
    if (recTotal >= 256 * 1024) {
      entry.totalBytes = Math.max(entry.totalBytes, recTotal);
    }
    if (entry.totalBytes > 0) {
      entry.progress = cappedProgress(entry.bytesWritten, entry.totalBytes);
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

    if (record.status === "successful") {
      // OS says done but size/disk checks rejected it (fake/protection page).
      stopProgressTicker(entry);
      entry.nativePollTimer = undefined;
      try {
        await saveCompleted(entry);
        active.delete(entry.id);
        await forgetNativeDownload(entry.id);
        completeNotification(entry);
      } catch (err) {
        entry.status = "error";
        entry.errorMessage = err instanceof Error && err.message
          ? err.message
          : "أعاد السيرفر ملفاً غير صالح بدلاً من الحلقة. جرّب سيرفراً آخر.";
        await forgetNativeDownload(entry.id);
        completeNotification(entry, true);
      }
      notifyListeners();
      return;
    }

    if (record.status === "failed" || record.status === "unknown") {
      stopProgressTicker(entry);
      entry.status = "error";
      entry.errorMessage = nativeFailureReason(record);
      entry.nativePollTimer = undefined;
      completeNotification(entry, true);
      notifyListeners();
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

async function pollNativeHlsDownload(entry: RuntimeDownload): Promise<void> {
  if (!active.has(entry.id) || !entry.nativeHls || isPaused(entry)) return;
  try {
    const records = await listNativeHlsDownloads();
    const record = records.find((r) => r.appId === entry.id);
    if (!active.has(entry.id) || isPaused(entry)) return;
    if (!record) {
      entry.nativeMissingPolls = (entry.nativeMissingPolls || 0) + 1;
      if (entry.nativeMissingPolls >= 6) {
        entry.nativePollTimer = undefined;
        entry.nativeHls = false;
        entry.hlsDirect = false;
        entry.nativeHlsTried = true;
        entry.runningWorker = false;
        entry.queued = false;
        entry.status = "downloading";
        entry.statusText = "نجرّب طريقة تنزيل بديلة...";
        notifyListeners();
        void startJsDownloadEntry(entry);
        return;
      }
      entry.nativePollTimer = setTimeout(() => {
        void pollNativeHlsDownload(entry);
      }, isAppActive() ? 1200 : 3000);
      return;
    }
    entry.nativeMissingPolls = 0;

    if (record.localPath) entry.localPath = localFileUri(record.localPath);
    const progressValue = Math.max(0, record.bytesWritten || 0) +
      Math.max(0, record.segmentsDone || 0) * 1024 * 1024;
    if (progressValue > (entry.lastProgressValue || 0)) {
      entry.lastProgressValue = progressValue;
      entry.lastProgressAt = Date.now();
      entry.stallResumeAttempts = 0;
      entry.statusText = undefined;
    }
    const hlsTotal = Math.max(0, record.totalBytes || 0);
    if (hlsTotal >= 256 * 1024) {
      entry.totalBytes = Math.max(entry.totalBytes, hlsTotal);
    }
    const hlsBytes = clampReportedBytes(record.bytesWritten || 0, entry.totalBytes);
    const hasRealSegs = (record.segmentsDone || 0) > 0 && (record.segmentsTotal || 0) > 0;
    if (hasRealSegs || hlsBytes >= 256 * 1024) {
      entry.bytesWritten = clampReportedBytes(Math.max(entry.bytesWritten, hlsBytes), entry.totalBytes);
    }
    updateDownloadSpeed(entry);
    if (record.segmentsTotal > 0) {
      entry.segmentsDone = record.segmentsDone;
      entry.segmentsTotal = record.segmentsTotal;
      entry.progress = Math.max(0.01, Math.min(record.segmentsDone / record.segmentsTotal, 0.99));
    } else {
      entry.progress = Math.max(entry.progress, 0.02);
    }

    if (record.status === "successful") {
      entry.nativePollTimer = undefined;
      entry.progress = 0.99;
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
      // Expired signed segment links: mint fresh ones and restart the
      // native engine, whose cached segments resume at the same byte
      // (262MB), instead of the JS engine restarting its own .part.
      if (isExpiredOrRejectedReason(record.reasonMessage)
          && await recoverWithFreshLinks(entry)) {
        return;
      }
      // Current APKs ship the older native HLS engine (no AES-128/byterange):
      // fall through to the JS HLS downloader once before giving up, so OTA
      // alone fixes those playlists without waiting for an APK rebuild.
      if (!entry.nativeHlsTried) {
        entry.nativeHlsTried = true;
        entry.status = "downloading";
        entry.errorMessage = undefined;
        entry.queued = true;
        entry.runningWorker = false;
        notifyListeners();
        dispatchQueuedDownloads();
        return;
      }
      if (record.reasonCode === "fallback_mp4" && entry.params.url.includes("/api/anime/download-mp4")) {
        void runDownload(entry);
        return;
      }
      if (await recoverOrFallback(entry, record.reasonMessage)) return;
      entry.status = "error";
      entry.statusText = undefined;
      entry.errorMessage = formatDownloadErrorAr(record.reasonMessage, "تعذر تنزيل مقاطع البث لهذا السيرفر.");
      completeNotification(entry, true);
      notifyListeners();
      dispatchQueuedDownloads();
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

    // Stall watchdog: no byte/segment progress for 50s (dead CDN, expired
    // links, killed worker) must not sit forever — but native CANCEL
    // deletes the workspace and .part file, which is exactly how a stall
    // used to restart the episode from zero. Pause instead (keeps every
    // cached segment), then restart the same native engine with fresh
    // candidates; it resumes from the cached segments. Only after
    // repeated stalls fall back to the JS engine, still without deleting
    // the partial files (forget drops the record, not the data).
    const stuckBeforeFirstSegment =
      Math.max(0, entry.bytesWritten || 0) < 256 * 1024 && !(entry.segmentsDone && entry.segmentsDone > 0);
    const nativeStatusStuck =
      record.status === "running" ||
      record.status === "pending" ||
      (String(record.status) === "paused" && !isPaused(entry));
    if (nativeStatusStuck &&
        isDownloadStalled({
          lastProgressAt: entry.lastProgressAt,
          now: Date.now(),
          stallMs: stuckBeforeFirstSegment ? (entry.nativeHlsPreferProxy ? 9_000 : 8_000) : 35_000,
        })) {
      entry.nativePollTimer = undefined;
      entry.lastProgressAt = Date.now();
      if (stuckBeforeFirstSegment) {
        await forgetNativeHlsDownload(entry.id).catch(() => false);
      } else {
        await pauseNativeHlsDownload(entry.id).catch(() => false);
      }
      if (!active.has(entry.id) || isPaused(entry)) return;
      const canRetrySameEngine = stuckBeforeFirstSegment
        ? !entry.nativeHlsPreferProxy
        : planStallRecovery({ attempts: entry.stallResumeAttempts || 0 }) === "resume_same_engine";
      if (canRetrySameEngine) {
        entry.stallResumeAttempts = (entry.stallResumeAttempts || 0) + 1;
        entry.lastProgressValue = 0;
        if (!stuckBeforeFirstSegment && entry.stallResumeAttempts >= 2) {
          // On repeated mid-download stalls, renew expired signed links first
          // instead of retrying the same dead CDN URL.
          await forgetNativeHlsDownload(entry.id).catch(() => false);
          entry.nativeHls = false;
          if (await recoverWithFreshLinks(entry, true).catch(() => false)) {
            return;
          }
        }
        if (stuckBeforeFirstSegment) entry.nativeHlsPreferProxy = true;
        entry.status = "downloading";
        entry.statusText = stuckBeforeFirstSegment
          ? "الاتصال المباشر بطيء… نجرّب مسار الخادم..."
          : "توقف مؤقتاً… نستأنف من نفس النقطة";
        entry.errorMessage = undefined;
        notifyListeners();
        const restarted = await beginNativeHlsDownload(entry, { preferProxy: stuckBeforeFirstSegment }).catch(() => false);
        if (restarted) return;
        // If proxy native restart failed, fall straight through to JS HLS / MP4
        // instead of resuming the stalled direct job.
      }
      await forgetNativeHlsDownload(entry.id).catch(() => false);
      entry.nativeHls = false;
      entry.hlsDirect = false;
      entry.nativeHlsTried = true;
      if (stuckBeforeFirstSegment) {
        entry.bytesWritten = 0;
        entry.totalBytes = 0;
        entry.progress = 0;
      }
      entry.status = "downloading";
      entry.statusText = "نجرّب طريقة تنزيل بديلة...";
      entry.errorMessage = undefined;
      entry.queued = false;
      entry.runningWorker = false;
      notifyListeners();
      void startJsDownloadEntry(entry);
      return;
    }

    entry.errorMessage = undefined;
    entry.status = "downloading";
    notifyProgressListeners();
    // Keep polling in the background too (slower): the foreground service
    // keeps the process alive, and completion must register in
    // "تنزيلاتي" without waiting for the user to reopen the app.
    entry.nativePollTimer = setTimeout(() => {
      void pollNativeHlsDownload(entry);
    }, isAppActive() ? 1500 : 3000);
  } catch {
    if (active.has(entry.id) && !isPaused(entry)) {
      entry.nativePollTimer = setTimeout(() => {
        void pollNativeHlsDownload(entry);
      }, isAppActive() ? 1200 : 3000);
    } else {
      entry.nativePollTimer = undefined;
    }
  }
}

function orderHlsCandidatesForEntry<T extends { mode: string }>(candidates: T[], preferProxy?: boolean): T[] {
  if (!preferProxy) return candidates;
  const proxyOnly = candidates.filter((c) => c.mode === "vps-direct-segs" || c.mode === "vps-hls-proxy");
  return proxyOnly.length ? proxyOnly : candidates;
}

async function beginNativeHlsDownload(
  entry: RuntimeDownload,
  options?: { preferProxy?: boolean },
): Promise<boolean> {
  if (Platform.OS !== "android" || !hasNativeHlsDownloader()) return false;
  const useProxyFirst = Boolean(options?.preferProxy || entry.nativeHlsPreferProxy);
  entry.statusText = useProxyFirst
    ? "الاتصال المباشر بطيء… نجرّب مسار الخادم..."
    : "جارٍ الاتصال بالسيرفر وجلب قائمة التشغيل...";
  notifyListeners();
  await refreshEntryTokens(entry);
  const base = getBaseUrl();
  const rawCandidates = buildHlsManifestCandidates({
    manifestUrl: entry.params.hlsManifestUrl,
    fallbackUrl: entry.params.url,
    headers: entry.params.headers,
    baseUrl: base,
  });
  const candidates = orderHlsCandidatesForEntry(rawCandidates, useProxyFirst);
  if (!candidates.length) return false;

  const vpsTarget = base ? `${base.replace(/\/+$/, "")}/api/anime/hls-proxy` : "https://anime-nova.top/api/anime/hls-proxy";
  const vpsHeaders = requestHeaders(entry.params, vpsTarget);

  await ensureNativeDownloadChannels().catch(() => false);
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
  if (!active.has(entry.id)) {
    await cancelNativeHlsDownload(entry.id).catch(() => false);
    return true;
  }
  if (isPaused(entry)) {
    // User paused while the engine was starting: pause keeps every
    // cached segment/chunk; cancel would delete the progress.
    await pauseNativeHlsDownload(entry.id).catch(() => false);
    return true;
  }

  entry.nativeHls = true;
  entry.hlsDirect = true;
  entry.nativeMissingPolls = 0;
  entry.lastProgressAt = Date.now();
  entry.lastProgressValue = entry.lastProgressValue || 0;
  entry.pauseSupported = true;
  // Keep prior progress visible: cached native segments resume from it.
  entry.progress = Math.max(entry.progress || 0, 0.02);
  notifyListeners();
  void pollNativeHlsDownload(entry);
  return true;
}

async function pollNativeMp4Download(entry: RuntimeDownload): Promise<void> {
  if (!active.has(entry.id) || !entry.nativeMp4 || isPaused(entry)) return;
  try {
    const records = await listNativeMp4Downloads();
    const record = records.find((r) => r.appId === entry.id);
    if (!active.has(entry.id) || isPaused(entry)) return;
    if (!record) {
      entry.nativePollTimer = setTimeout(() => {
        void pollNativeMp4Download(entry);
      }, isAppActive() ? 1200 : 3000);
      return;
    }

    if (record.localPath) entry.localPath = localFileUri(record.localPath);
    entry.totalBytes = Math.max(entry.totalBytes, Math.max(0, record.totalBytes || 0));
    const progressValue = clampReportedBytes(record.bytesWritten || 0, entry.totalBytes);
    if (progressValue > (entry.lastProgressValue || 0)) {
      entry.lastProgressValue = progressValue;
      entry.lastProgressAt = Date.now();
      entry.stallResumeAttempts = 0;
      entry.statusText = undefined;
    }
    entry.bytesWritten = clampReportedBytes(Math.max(entry.bytesWritten, progressValue), entry.totalBytes);
    updateDownloadSpeed(entry);
    if (entry.totalBytes > 0) {
      entry.progress = cappedProgress(entry.bytesWritten, entry.totalBytes);
    }

    if (record.status === "successful") {
      entry.nativePollTimer = undefined;
      entry.progress = 0.99;
      try {
        await saveCompleted(entry);
      } catch (err) {
        entry.status = "error";
        entry.errorMessage = err instanceof Error && err.message ? err.message : "تعذر التحقق من ملف الحلقة.";
        await forgetNativeMp4Download(entry.id);
        completeNotification(entry, true);
        notifyListeners();
        dispatchQueuedDownloads();
        return;
      }
      active.delete(entry.id);
      await forgetNativeMp4Download(entry.id);
      completeNotification(entry);
      notifyListeners();
      dispatchQueuedDownloads();
      return;
    }

    if (record.status === "failed") {
      entry.nativePollTimer = undefined;
      await forgetNativeMp4Download(entry.id);
      entry.nativeMp4 = false;
      // Native engine only probes with one UA/Referer — let the JS multi-UA +
      // no-Referer engine try once before falling back to the next server.
      if (record.reasonCode === "fake" && entry.nativeMp4Tried) {
        if (await recoverOrFallback(entry, record.reasonMessage)) return;
        entry.status = "error";
        entry.errorMessage = record.reasonMessage || "أعاد السيرفر ملفاً غير صالح بدلاً من الحلقة. جرّب سيرفراً آخر.";
        completeNotification(entry, true);
        notifyListeners();
        dispatchQueuedDownloads();
        return;
      }
      if (!entry.nativeMp4Tried) {
        entry.nativeMp4Tried = true;
        entry.status = "downloading";
        entry.errorMessage = undefined;
        entry.queued = true;
        entry.runningWorker = false;
        notifyListeners();
        dispatchQueuedDownloads();
        return;
      }
      if (await recoverOrFallback(entry, record.reasonMessage)) return;
      entry.status = "error";
      entry.statusText = undefined;
      entry.errorMessage = record.reasonMessage || "تعذر تنزيل الحلقة من هذا السيرفر.";
      completeNotification(entry, true);
      notifyListeners();
      dispatchQueuedDownloads();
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

    // Same no-delete stall recovery as HLS: native MP4 cancel deletes
    // .mpart/.part, so pause (keeps downloaded chunks) and restart the
    // same engine; only after repeated stalls fall back, keeping files.
    if ((record.status === "running" || record.status === "pending") &&
        isDownloadStalled({ lastProgressAt: entry.lastProgressAt, now: Date.now(), stallMs: 45_000 })) {
      entry.nativePollTimer = undefined;
      entry.lastProgressAt = Date.now();
      const diskBytes = await readDiskFileSize(entry.localPath);
      if (canFinalizeStalledFileOnDisk({ diskBytes, totalBytes: entry.totalBytes, minValidBytes: MIN_VALID_VIDEO_BYTES })) {
        try {
          await saveCompleted(entry);
          active.delete(entry.id);
          await forgetNativeMp4Download(entry.id).catch(() => false);
          completeNotification(entry);
          notifyListeners();
          dispatchQueuedDownloads();
          return;
        } catch {
          // Not yet valid on disk; continue normal recovery below.
        }
      }
      await pauseNativeMp4Download(entry.id).catch(() => false);
      if (!active.has(entry.id) || isPaused(entry)) return;
      if (planStallRecovery({ attempts: entry.stallResumeAttempts || 0 }) === "resume_same_engine") {
        entry.stallResumeAttempts = (entry.stallResumeAttempts || 0) + 1;
        entry.lastProgressValue = 0;
        if (entry.stallResumeAttempts >= 2) {
          // Signed MP4 URLs often expire mid-download; mint fresh links before retrying.
          await forgetNativeMp4Download(entry.id).catch(() => false);
          entry.nativeMp4 = false;
          if (await recoverWithFreshLinks(entry, true).catch(() => false)) {
            return;
          }
        }
        entry.status = "downloading";
        entry.statusText = "توقف مؤقتاً… نستأنف من نفس النقطة";
        entry.errorMessage = undefined;
        notifyListeners();
        const restarted = await beginNativeMp4Download(entry).catch(() => false);
        if (!restarted && active.has(entry.id) && !isPaused(entry)) {
          await resumeNativeMp4Download(entry.id).catch(() => false);
          entry.nativePollTimer = setTimeout(() => {
            void pollNativeMp4Download(entry);
          }, 1500);
        }
        return;
      }
      await forgetNativeMp4Download(entry.id).catch(() => false);
      entry.nativeMp4 = false;
      entry.nativeMp4Tried = true;
      entry.status = "downloading";
      entry.statusText = undefined;
      entry.errorMessage = undefined;
      entry.queued = true;
      entry.runningWorker = false;
      notifyListeners();
      dispatchQueuedDownloads();
      return;
    }

    entry.errorMessage = undefined;
    entry.status = "downloading";
    notifyProgressListeners();
    entry.nativePollTimer = setTimeout(() => {
      void pollNativeMp4Download(entry);
    }, isAppActive() ? 1500 : 3000);
  } catch {
    if (active.has(entry.id) && !isPaused(entry)) {
      entry.nativePollTimer = setTimeout(() => {
        void pollNativeMp4Download(entry);
      }, isAppActive() ? 1200 : 3000);
    } else {
      entry.nativePollTimer = undefined;
    }
  }
}

/**
 * Native foreground MP4 engine: parallel Range chunks straight from the CDN
 * to the phone inside a foreground service, so the download survives
 * backgrounding, screen lock and process death (boot/package-replaced
 * receivers resume it). JS multipart remains the fallback on older APKs.
 */
async function beginNativeMp4Download(entry: RuntimeDownload): Promise<boolean> {
  if (Platform.OS !== "android" || !hasNativeMp4Downloader()) return false;
  await refreshEntryTokens(entry);
  const base = getBaseUrl();
  const vpsTarget = base ? `${base.replace(/\/+$/, "")}/api/anime/video-proxy` : "https://anime-nova.top/api/anime/video-proxy";
  await ensureNativeDownloadChannels().catch(() => false);
  const res = await startNativeMp4Download({
    appId: entry.id,
    title: `${entry.title} · الحلقة ${entry.ep}`,
    description: `${entry.site} · ${entry.quality}`,
    destLocalPath: localFileUri(entry.localPath),
    url: entry.params.url,
    headers: entry.params.headers,
    vpsBaseUrl: base || "https://anime-nova.top",
    vpsHeaders: requestHeaders(entry.params, vpsTarget),
    metadata: nativeMetadata(entry),
  });
  if (!res?.started) return false;
  if (!active.has(entry.id)) {
    await cancelNativeMp4Download(entry.id).catch(() => false);
    return true;
  }
  if (isPaused(entry)) {
    // User paused while the engine was starting: pause keeps every
    // cached segment/chunk; cancel would delete the progress.
    await pauseNativeMp4Download(entry.id).catch(() => false);
    return true;
  }
  entry.nativeMp4 = true;
  entry.pauseSupported = true;
  entry.lastProgressAt = Date.now();
  entry.lastProgressValue = entry.lastProgressValue || 0;
  notifyListeners();
  void pollNativeMp4Download(entry);
  return true;
}

async function discoverHlsSubtitle(
  manifestUrl: string,
  params: StartDownloadParams,
): Promise<{ url: string; body: string } | null> {
  let currentUrl = manifestUrl;
  for (let depth = 0; depth < 3; depth += 1) {
    const body = await fetchSubtitleResponse(currentUrl, params);
    const lines = body.replace(/\r/g, "").split("\n").map((line) => line.trim());
    const rendition = lines.find((line) =>
      line.startsWith("#EXT-X-MEDIA:") && /TYPE=SUBTITLES/i.test(line) && parseM3u8Attributes(line).URI,
    );
    if (rendition) {
      const attrs = parseM3u8Attributes(rendition);
      const subtitleUrl = resolvePlaylistUrl(attrs.URI, currentUrl);
      const subtitleBody = await fetchSubtitleResponse(subtitleUrl, params);
      if (!subtitleBody.includes("#EXTM3U")) return { url: subtitleUrl, body: subtitleBody };
      const segments = subtitleBody
        .replace(/\r/g, "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"))
        .map((line) => resolvePlaylistUrl(line, subtitleUrl));
      const chunks = await Promise.all(segments.map((segment) => fetchSubtitleResponse(segment, params)));
      const cues = chunks
        .map((chunk) => chunk.replace(/^\uFEFF?WEBVTT[^\n]*\n?/i, "").trim())
        .filter(Boolean);
      if (!cues.length) return null;
      return { url: subtitleUrl, body: `WEBVTT\n\n${cues.join("\n\n")}\n` };
    }

    const child = lines.find((line) => line && !line.startsWith("#") && /\.(?:m3u8)(?:[?#]|$)/i.test(line));
    if (!child) return null;
    currentUrl = resolvePlaylistUrl(child, currentUrl);
  }
  return null;
}

async function attachSubtitleSidecar(entry: RuntimeDownload): Promise<void> {
  if (!entry.params.subtitleUrl && !entry.params.hlsManifestUrl) return;

  try {
    let subtitleUrl = entry.params.subtitleUrl;
    let body = "";
    if (subtitleUrl) {
      const lowerSub = subtitleUrl.toLowerCase();
      const alreadyArabicOrTranslated =
        lowerSub.includes("translate-vtt") ||
        lowerSub.includes("dl.opensubtitles.org") ||
        lowerSub.includes("dmcdn.net") ||
        /_ar\.(?:vtt|srt|ass)(?:[?#]|$)/i.test(lowerSub) ||
        /[?&]lang=ar(?:&|$)/i.test(lowerSub) ||
        entry.site === "anime4up2" ||
        entry.site.startsWith("donghua");
      if (!alreadyArabicOrTranslated) {
        const base = getBaseUrl();
        if (base) {
          const translatedUrl = `${base}/api/anime/translate-vtt?url=${encodeURIComponent(subtitleUrl)}&from=en&to=ar`;
          try {
            const translatedBody = await fetchSubtitleResponse(translatedUrl, entry.params);
            if (translatedBody && translatedBody.includes("timing")) {
              body = translatedBody;
            }
          } catch {
            /* Fall back to raw subtitle track if translation is unavailable */
          }
        }
      }
      if (!body) {
        body = await fetchSubtitleResponse(subtitleUrl, entry.params);
      }
    }
    else if (entry.params.hlsManifestUrl) {
      const discovered = await discoverHlsSubtitle(entry.params.hlsManifestUrl, entry.params);
      subtitleUrl = discovered?.url;
      body = discovered?.body || "";
    }
    if (!subtitleUrl || !body) return;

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
    vtt = subtitleToVtt(subtitleUrl, vtt);
    if (!vtt.includes("-->")) return;

    const subtitlePath = subtitlePathForVideo(localFileUri(entry.localPath));
    await FileSystem.writeAsStringAsync(subtitlePath, vtt);

    const items = await getDownloads();
    let found = false;
    await mutateDownloads((latest) => {
      if (!latest.some((item) => item.id === entry.id)) return latest;
      found = true;
      return latest.map((item) => item.id === entry.id
        ? { ...item, subtitleLocalPath: subtitlePath }
        : item);
    });
    if (!found) {
      await FileSystem.deleteAsync(subtitlePath, { idempotent: true }).catch(() => {});
      return;
    }
  } catch {
    /* Subtitle retrieval is best-effort and must never delay video completion. */
  }
}

async function saveCompleted(entry: RuntimeDownload): Promise<void> {
  const resolvedInitial = await resolveExistingFileUri(entry.localPath);
  let normalizedLocalPath = resolvedInitial?.uri || localFileUri(entry.localPath);
  // Legacy Android DownloadManager files land in external Downloads: move the
  // verified file into the app's own downloads folder so it is registered,
  // openable offline, and survives OS download cleanup.
  // Use canonical decoded keys so percent-encoded Arabic paths inside DOWNLOADS_ROOT
  // are NEVER misidentified as external and deleted onto themselves!
  const rootCanonical = canonicalLocalPathKey(DOWNLOADS_ROOT);
  const srcCanonical = canonicalLocalPathKey(normalizedLocalPath);
  if (!srcCanonical.startsWith(rootCanonical)) {
    const target = localFileUri(localPathFor(entry.params));
    const targetCanonical = canonicalLocalPathKey(target);
    const srcSize = resolvedInitial?.size ?? await readDiskFileSize(normalizedLocalPath);
    if (srcSize > 0 && targetCanonical !== srcCanonical) {
      await ensureDirectoryFor(target);
      await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => {});
      try {
        await FileSystem.moveAsync({ from: normalizedLocalPath, to: target });
      } catch {
        await FileSystem.copyAsync({ from: normalizedLocalPath, to: target });
        await FileSystem.deleteAsync(normalizedLocalPath, { idempotent: true }).catch(() => {});
      }
      normalizedLocalPath = target;
      entry.localPath = target;
    }
  }
  let resolvedFinal = await resolveExistingFileUri(normalizedLocalPath);
  let fileSize = resolvedFinal?.size ?? 0;
  if (fileSize < MIN_VALID_VIDEO_BYTES) {
    await wait(600);
    resolvedFinal = await resolveExistingFileUri(normalizedLocalPath);
    fileSize = resolvedFinal?.size ?? 0;
  }
  if (resolvedFinal?.uri) {
    normalizedLocalPath = resolvedFinal.uri;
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
    const err = new Error(validation.messageAr) as Error & { validationFailed?: boolean };
    err.validationFailed = true;
    throw err;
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
  await mutateDownloads((existing) => [...existing.filter((old) => old.id !== entry.id), item]);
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
    return cappedProgress(entry.bytesWritten, entry.totalBytes);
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
        entry.progress = cappedProgress(entry.bytesWritten, entry.totalBytes);
      } else {
        entry.progress = Math.max(entry.progress, estimateActiveProgress(entry));
      }
      notifyProgressListeners();
      updateDownloadNotification(entry);
    })();
  }, 1500);
}

async function fetchManifestWithMeta(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  timeoutMs = 8_000,
): Promise<{ text: string; directSegsHeader: string | null; segReferer: string; finalUrl: string }> {
  const localCtrl = new AbortController();
  let timedOut = false;
  const onParentAbort = () => localCtrl.abort();
  signal.addEventListener("abort", onParentAbort);
  let rejectTimeout: ((err: Error) => void) | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });
  const timer = setTimeout(() => {
    timedOut = true;
    localCtrl.abort();
    rejectTimeout?.(new Error("manifest_timeout"));
  }, timeoutMs);
  try {
    const reqHeaders: Record<string, string> = {
      ...headers,
      Accept: "application/vnd.apple.mpegurl, application/x-mpegURL, text/plain, */*",
    };
    let res = await Promise.race([
      fetch(url, { headers: reqHeaders, signal: localCtrl.signal }),
      timeoutPromise,
    ]);
    if ((res.status === 401 || res.status === 403) &&
        await renewFirstPartyHeaders(reqHeaders, url)) {
      res = await Promise.race([
        fetch(url, { headers: reqHeaders, signal: localCtrl.signal }),
        timeoutPromise,
      ]);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const directSegsHeader = res.headers?.get("x-nova-direct-segs") ?? null;
    const encodedRef = res.headers?.get("x-nova-seg-referer") ?? "";
    const segReferer = encodedRef ? decodeBase64Utf8(encodedRef) : "";
    const text = await Promise.race([res.text(), timeoutPromise]);
    if (timedOut) throw new Error("manifest_timeout");
    return { text, directSegsHeader, segReferer, finalUrl: res.url || url };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onParentAbort);
  }
}

class SegmentFetchError extends Error {
  kind: string;
  status: number;
  constructor(kind: string, status: number, messageAr: string) {
    super(messageAr);
    this.kind = kind;
    this.status = status;
  }
}

const MAX_SEGMENT_BYTES = 96 * 1024 * 1024;
const hlsKeyCache = new Map<string, Uint8Array>();

async function fetchHlsKey(
  keyUri: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const cached = hlsKeyCache.get(keyUri);
  if (cached) return cached;
  const res = await fetch(keyUri, { headers, signal });
  if (!res.ok) throw new SegmentFetchError("expired_or_rejected", res.status, "تعذر جلب مفتاح فك تشفير البث.");
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength !== 16) {
    throw new SegmentFetchError("bad_key", res.status, "مفتاح تشفير البث غير صالح لهذا السيرفر.");
  }
  if (hlsKeyCache.size > 32) hlsKeyCache.clear();
  hlsKeyCache.set(keyUri, buf);
  return buf;
}

async function fetchBinaryWithRetry(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  opts?: {
    byteRange?: { offset: number; length: number } | null;
    key?: { method: string; uri: string; ivHex: string | null } | null;
    sequence?: number;
    expectInit?: boolean;
    keyHeaders?: Record<string, string>;
    onBytes?: (delta: number) => void;
    maxAttempts?: number;
  },
): Promise<Uint8Array> {
  let lastErr: unknown;
  const maxAttempts = Math.max(1, opts?.maxAttempts ?? Math.max(HLS_SEGMENT_RETRIES, 6));
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (signal.aborted) throw new Error("aborted");
    const idleTimeoutMs = computeIdleTimeoutMs("hls", attempt);
    const localCtrl = new AbortController();
    let rejectIdle: ((err: Error) => void) | null = null;
    const idleTimeoutPromise = new Promise<never>((_, reject) => {
      rejectIdle = reject;
    });
    const onParentAbort = () => {
      localCtrl.abort();
      rejectIdle?.(new Error("aborted"));
    };
    signal.addEventListener("abort", onParentAbort);
    let timer = setTimeout(() => {
      localCtrl.abort();
      rejectIdle?.(new Error("segment_timeout"));
    }, idleTimeoutMs);
    const resetIdleTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        localCtrl.abort();
        rejectIdle?.(new Error("segment_timeout"));
      }, idleTimeoutMs);
    };
    try {
      const reqHeaders = applyDirectDownloadHeaders(url, headers);
      if (opts?.byteRange) {
        reqHeaders.Range = `bytes=${opts.byteRange.offset}-${opts.byteRange.offset + opts.byteRange.length - 1}`;
      }
      let res = await Promise.race([
        fetch(url, { headers: reqHeaders, signal: localCtrl.signal }),
        idleTimeoutPromise,
      ]);
      if ((res.status === 401 || res.status === 403) &&
          await renewFirstPartyHeaders(reqHeaders, url)) {
        Object.assign(headers, {
          "X-App-Token": reqHeaders["X-App-Token"],
          "X-Download-Token": reqHeaders["X-Download-Token"],
        });
        resetIdleTimer();
        res = await Promise.race([
          fetch(url, { headers: reqHeaders, signal: localCtrl.signal }),
          idleTimeoutPromise,
        ]);
      }
      if (!res.ok) {
        const cls = classifyFetchFailure({ status: res.status });
        if (!cls.retrySameUrl) {
          // Dead signed URL / phone rejected: stop hammering it; the caller
          // re-resolves a fresh manifest or moves to the next candidate.
          throw new SegmentFetchError(cls.kind, res.status, cls.messageAr);
        }
        const retryAfter = Number(res.headers?.get("retry-after")) || 0;
        lastErr = new SegmentFetchError(cls.kind, res.status, cls.messageAr);
        if (attempt < maxAttempts - 1) {
          await wait(retryDelayMs(attempt, { retryAfterSec: retryAfter }));
        }
        continue;
      }
      const declaredLen = Number(res.headers?.get("content-length")) || 0;
      if (declaredLen > MAX_SEGMENT_BYTES) {
        localCtrl.abort();
        throw new SegmentFetchError("segment_too_large", res.status, "مقطع البث كبير بشكل غير طبيعي لهذا السيرفر.");
      }
      // Stream the segment body so progress advances with bytes actually
      // arriving instead of jumping a whole segment at completion. Always race
      // against idleTimeoutPromise so Android RN arrayBuffer() can never hang.
      let buf: Uint8Array;
      const reader = (res as any).body?.getReader?.();
      if (reader) {
        const chunks: Uint8Array[] = [];
        let received = 0;
        try {
          for (;;) {
            const { value, done } = await Promise.race([reader.read(), idleTimeoutPromise]);
            if (done) break;
            if (value?.byteLength) {
              resetIdleTimer();
              chunks.push(value);
              received += value.byteLength;
              if (received > MAX_SEGMENT_BYTES) {
                localCtrl.abort();
                throw new SegmentFetchError("segment_too_large", res.status, "مقطع البث كبير بشكل غير طبيعي لهذا السيرفر.");
              }
              opts?.onBytes?.(value.byteLength);
            }
          }
        } catch (err) {
          if (received > 0) opts?.onBytes?.(-received);
          throw err;
        }
        buf = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) { buf.set(chunk, offset); offset += chunk.byteLength; }
      } else {
        resetIdleTimer();
        const ab = await Promise.race([res.arrayBuffer(), idleTimeoutPromise]);
        buf = new Uint8Array(ab);
        if (buf.byteLength) opts?.onBytes?.(buf.byteLength);
      }
      if (opts?.byteRange) {
        if (res.status === 206) {
          const cr = parseContentRange(res.headers?.get("content-range"));
          if (cr && cr.start !== opts.byteRange.offset) {
            throw new SegmentFetchError("bad_content_range", res.status, "أعاد السيرفر نطاق بيانات غير صحيح.");
          }
          if (buf.byteLength > opts.byteRange.length) buf = buf.subarray(0, opts.byteRange.length);
        } else if (buf.byteLength >= opts.byteRange.offset + opts.byteRange.length) {
          // Server ignored Range but body is small enough to slice safely.
          buf = buf.subarray(opts.byteRange.offset, opts.byteRange.offset + opts.byteRange.length);
        } else {
          throw new SegmentFetchError("range_ignored", res.status, "هذا السيرفر لا يدعم تنزيل مقاطع البث المطلوبة.");
        }
      }
      if (opts?.key?.uri) {
        const keyBytes = await fetchHlsKey(opts.key.uri, opts.keyHeaders || headers, signal);
        const decrypted = decryptAes128Cbc(buf, keyBytes, hlsSegmentIv(opts.key, opts.sequence));
        if (!decrypted) {
          throw new SegmentFetchError("decrypt_failed", res.status, "تعذر فك تشفير مقاطع البث لهذا السيرفر.");
        }
        buf = decrypted as Uint8Array<ArrayBuffer>;
      }
      const valid = validateSegmentBytes(buf, { expectInit: opts?.expectInit });
      if (!valid.ok) {
        throw new SegmentFetchError(
          "invalid_segment",
          res.status,
          "أعاد السيرفر صفحة خطأ بدلاً من مقطع البث. جرّب سيرفراً آخر.",
        );
      }
      return buf;
    } catch (err) {
      lastErr = err;
      if (signal.aborted) throw err;
      if (err instanceof SegmentFetchError && err.kind !== "server_busy") throw err;
      if (attempt < maxAttempts - 1) {
        await wait(retryDelayMs(attempt));
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onParentAbort);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("segment fetch failed");
}

async function assertFreeSpace(neededBytes: number): Promise<void> {
  try {
    const free = await (FileSystem as any).getFreeDiskStorageAsync?.();
    const check = checkFreeSpace({ freeBytes: free, neededBytes });
    if (!check.ok) {
      const err = new Error(check.messageAr) as Error & { validationFailed?: boolean };
      err.validationFailed = true;
      throw err;
    }
  } catch (err) {
    if ((err as any)?.validationFailed) throw err;
    /* free-space API unavailable: proceed, writes will fail honestly */
  }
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
  const rawCandidates = buildHlsManifestCandidates({
    manifestUrl: entry.params.hlsManifestUrl,
    fallbackUrl: entry.params.url,
    headers: entry.params.headers,
    baseUrl: base,
  });
  const candidates = orderHlsCandidatesForEntry(rawCandidates, entry.nativeHlsPreferProxy);
  if (!candidates.length) return "fallback";

  const ctrl = new AbortController();
  entry.hlsAbortController = ctrl;
  const partUri = `${localFileUri(entry.localPath)}.part`;
  const partStateUri = `${partUri}.json`;
  const finalUri = localFileUri(entry.localPath);

  // Re-resolve the manifest (fresh signed URLs) for up to 3 rounds while
  // keeping every already-written segment in .part; never restart from zero
  // because one segment or a network drop failed.
  // If 0 segments were ever fetched, stop after 1 round so a dead manifest
  // falls back promptly instead of hanging on 'تجهيز'.
  let anySegmentDownloaded = false;
  for (let round = 0; round < 4; round += 1) {
    if (round >= 1 && !anySegmentDownloaded) break;
  await refreshEntryTokens(entry);
  for (const candidate of candidates) {
    if (!active.has(entry.id) || isPaused(entry) || ctrl.signal.aborted) {
      return "interrupted";
    }
    if (!anySegmentDownloaded) {
      if (entry.bytesWritten < 256 * 1024 && !(entry.segmentsDone && entry.segmentsDone > 0)) {
        entry.bytesWritten = 0;
        entry.totalBytes = 0;
        entry.progress = 0;
      }
      entry.statusText = candidate.mode === "vps-hls-proxy"
        ? "جارٍ جلب قائمة التشغيل عبر الخادم..."
        : "جارٍ جلب قائمة التشغيل...";
      notifyListeners();
    }

    let handle: SequentialPartWriter | null = null;
    try {
      const hdrs = requestHeaders(entry.params, candidate.url, candidate.headers);
      let playlistUrl = candidate.url;
      const rootMeta = await fetchManifestWithMeta(playlistUrl, hdrs, ctrl.signal, anySegmentDownloaded ? 12_000 : 8_000);
      playlistUrl = rootMeta.finalUrl || playlistUrl;
      let playlistText = rootMeta.text;
      let directSegsConfirmed = rootMeta.directSegsHeader !== "0";
      let segReferer = rootMeta.segReferer;
      if (!playlistText.includes("#EXTM3U")) continue;

      let media = parseMediaM3u8(playlistText, playlistUrl);
      let variantBandwidth = 0;
      const master = parseMasterM3u8(playlistText, playlistUrl);
      if (hlsMasterNeedsAudioMux(master, entry.quality)) {
        entry.separateAudioMux = true;
        entry.statusText = undefined;
        return "fallback";
      }
      if (master.isMaster) {
        // Try up to 3 ranked variants within a tight budget so dead variant
        // playlists never stall the UI on "تجهيز".
        let found = false;
        const variantDeadline = Date.now() + 14_000;
        for (const variant of rankHlsVariants(master.variants, entry.quality).slice(0, 3)) {
          const remainingMs = variantDeadline - Date.now();
          if (remainingMs < 1_500 || ctrl.signal.aborted) break;
          try {
            const variantHdrs = requestHeaders(entry.params, variant.uri, candidate.headers);
            const variantMeta = await fetchManifestWithMeta(variant.uri, variantHdrs, ctrl.signal, Math.min(7_000, remainingMs));
            const resolvedVariantUrl = variantMeta.finalUrl || variant.uri;
            const parsed = parseMediaM3u8(variantMeta.text, resolvedVariantUrl);
            if (!parsed.supported || !parsed.segments.length) {
              if (parsed.reason.startsWith("encrypted_")) {
                entry.hlsLastErrorAr = "بث هذا السيرفر محمي بتشفير لا يمكن تنزيله. جرّب سيرفراً آخر.";
              }
              continue;
            }
            playlistUrl = resolvedVariantUrl;
            playlistText = variantMeta.text;
            media = parsed;
            variantBandwidth = variant.bandwidth || 0;
            if (variantMeta.directSegsHeader === "0") directSegsConfirmed = false;
            if (variantMeta.segReferer) segReferer = variantMeta.segReferer;
            found = true;
            break;
          } catch (err) {
            entry.hlsLastErrorAr = formatDownloadErrorAr(err, entry.hlsLastErrorAr || "تعذر جلب قائمة البث من هذا السيرفر.");
          }
        }
        if (!found) continue;
      }

      if (!media.supported || !media.segments.length) {
        if (media.reason.startsWith("encrypted_")) {
          entry.hlsLastErrorAr = "بث هذا السيرفر محمي بتشفير لا يمكن تنزيله. جرّب سيرفراً آخر.";
        }
        continue;
      }
      if (variantBandwidth > 0 && media.totalDurationSec > 0) {
        await assertFreeSpace(Math.ceil((variantBandwidth / 8) * media.totalDurationSec));
      } else {
        await assertFreeSpace(0);
      }

      const segExtraHeaders = segReferer
        ? buildRefererHeaders(segReferer, candidate.headers)
        : candidate.headers;
      const concurrency = computeHlsSegmentConcurrency(candidate.mode, directSegsConfirmed);

      await ensureDirectoryFor(finalUri);
      const signature = `${media.segments.length}:${Math.round(media.totalDurationSec)}:${media.initUri ? 1 : 0}`;
      let resumeWriteIdx = 0;
      let resumeBytes = 0;
      try {
        const saved = JSON.parse(await FileSystem.readAsStringAsync(partStateUri));
        const partSize = await readDiskFileSize(partUri);
        // Fresh signed manifests may differ by a segment or two; keep the
        // written prefix when the shape is essentially the same episode.
        const savedCount = Number(String(saved?.signature || "").split(":")[0]) || 0;
        const shapeClose = saved?.signature === signature
          || (savedCount > 0 && Math.abs(savedCount - media.segments.length) <= 2);
        if (shapeClose && partSize > 0 && saved.bytesWritten <= partSize) {
          resumeWriteIdx = Math.min(media.segments.length, Math.max(0, saved.nextWriteIdx || 0));
          resumeBytes = Math.max(0, saved.bytesWritten || 0);
          if (resumeWriteIdx >= media.segments.length) {
            resumeWriteIdx = Math.max(0, media.segments.length - 1);
          }
        }
      } catch {}
      if (resumeWriteIdx === 0) {
        await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => {});
        await FileSystem.deleteAsync(partStateUri, { idempotent: true }).catch(() => {});
      }
      handle = openSequentialPartWriter(partUri, resumeBytes);
      if (!handle) {
        entry.statusText = undefined;
        return "fallback";
      }

      entry.hlsDirect = true;
      entry.pauseSupported = true;
      entry.bytesWritten = resumeBytes;
      entry.segmentsDone = resumeWriteIdx;
      entry.segmentsTotal = media.segments.length;
      entry.totalBytes = 0;
      entry.progress = Math.max(0.02, resumeWriteIdx / media.segments.length);
      entry.statusText = resumeWriteIdx > 0 ? undefined : "جارٍ تحميل المقاطع الأولى...";
      notifyListeners();
      updateDownloadNotification(entry, true);

      let firstMediaBytes: Uint8Array | null = null;
      if (media.initUri && resumeWriteIdx === 0 && resumeBytes === 0) {
        const initHdrs = requestHeaders(entry.params, media.initUri, segExtraHeaders);
        const initBytes = await fetchBinaryWithRetry(media.initUri, initHdrs, ctrl.signal, {
          byteRange: media.initByteRange || null,
          expectInit: true,
          maxAttempts: 2,
        });
        firstMediaBytes = initBytes.subarray(0, Math.min(512, initBytes.byteLength));
        handle.writeBytes(initBytes);
        entry.bytesWritten += initBytes.byteLength;
        entry.statusText = undefined;
      }

      const total = media.segments.length;
      const buffered = new Map<number, Uint8Array>();
      let bufferedBytes = 0;
      let nextFetchIdx = resumeWriteIdx;
      let nextWriteIdx = resumeWriteIdx;
      let finishedChunks = resumeWriteIdx;
      let writeBytesTotal = entry.bytesWritten;
      let lastPartPersistAt = 0;
      const persistPartState = (force = false) => {
        const now = Date.now();
        if (!force && now - lastPartPersistAt < 1_500) return;
        lastPartPersistAt = now;
        void FileSystem.writeAsStringAsync(partStateUri, JSON.stringify({
          signature, nextWriteIdx, bytesWritten: writeBytesTotal,
        })).catch(() => {});
      };
      let workerErr: unknown = null;
      let inflightBytes = 0;
      const refreshHlsProgress = () => {
        entry.bytesWritten = writeBytesTotal + bufferedBytes + Math.max(0, inflightBytes);
        if (finishedChunks >= 1 && finishedChunks < total) {
          entry.totalBytes = Math.max(
            entry.bytesWritten,
            Math.round(((writeBytesTotal + bufferedBytes) / Math.max(1, finishedChunks)) * total),
          );
        } else if (finishedChunks >= total) {
          entry.totalBytes = entry.bytesWritten;
        }
        entry.progress = entry.totalBytes > 0
          ? cappedProgress(entry.bytesWritten, entry.totalBytes)
          : Math.max(0.01, Math.min(finishedChunks / total, 0.99));
        updateDownloadSpeed(entry);
        notifyProgressListeners();
        updateDownloadNotification(entry);
      };
      let flushRunning: Promise<void> | null = null;
      const flushOrdered = (): Promise<void> => {
        if (flushRunning) return flushRunning;
        flushRunning = (async () => {
          try {
            while (handle && !ctrl.signal.aborted && buffered.has(nextWriteIdx)) {
              const bytes = buffered.get(nextWriteIdx)!;
              buffered.delete(nextWriteIdx);
              bufferedBytes = Math.max(0, bufferedBytes - bytes.byteLength);
              if (!firstMediaBytes && bytes.byteLength > 0) {
                firstMediaBytes = bytes.subarray(0, Math.min(512, bytes.byteLength));
              }
              await writeSequentialYielding(handle, bytes, ctrl.signal);
              writeBytesTotal += bytes.byteLength;
              nextWriteIdx += 1;
              await yieldJsFrame();
            }
            persistPartState(false);
          } finally {
            flushRunning = null;
          }
        })();
        return flushRunning;
      };
      const candidateCtrl = new AbortController();
      const onOuterAbort = () => candidateCtrl.abort();
      ctrl.signal.addEventListener("abort", onOuterAbort);
      let consecutiveInitFails = 0;
      const worker = async () => {
        while (!ctrl.signal.aborted && !candidateCtrl.signal.aborted) {
          // Wide non-stalling out-of-order window while capping RAM under 40 MB.
          // If the write head is blocked by a failed segment, stop fetching
          // far ahead: buffered bytes would be lost on round restart anyway.
          while (
            !ctrl.signal.aborted && !candidateCtrl.signal.aborted &&
            (nextFetchIdx - nextWriteIdx >= HLS_BUFFER_WINDOW_SEGMENTS ||
              bufferedBytes >= HLS_BUFFER_MAX_BYTES ||
              (workerErr && nextFetchIdx - nextWriteIdx >= concurrency * 2))
          ) {
            if (workerErr && nextFetchIdx - nextWriteIdx >= concurrency * 2) break;
            await wait(25);
          }
          if (ctrl.signal.aborted || candidateCtrl.signal.aborted) break;
          if (workerErr && nextFetchIdx - nextWriteIdx >= concurrency * 2) break;
          const idx = nextFetchIdx;
          if (idx >= total) break;
          nextFetchIdx += 1;

          const seg = media.segments[idx];
          const segHdrs = requestHeaders(entry.params, seg.uri, segExtraHeaders);
          let segNetworkBytes = 0;
          const rawSegBytes = await fetchBinaryWithRetry(seg.uri, segHdrs, candidateCtrl.signal, {
            byteRange: seg.byteRange || null,
            key: seg.key || null,
            sequence: seg.sequence,
            keyHeaders: segHdrs,
            maxAttempts: anySegmentDownloaded ? 6 : 2,
            onBytes: (delta) => {
              segNetworkBytes += delta;
              inflightBytes += delta;
              if (inflightBytes > 0) entry.statusText = undefined;
              refreshHlsProgress();
            },
          }).finally(() => {
            inflightBytes -= segNetworkBytes;
          });
          if (ctrl.signal.aborted || candidateCtrl.signal.aborted) break;
          const segBytes = media.initUri ? rawSegBytes : stripFakeImagePrefixFromTsSegment(rawSegBytes);
          consecutiveInitFails = 0;
          buffered.set(idx, segBytes);
          bufferedBytes += segBytes.byteLength;
          finishedChunks += 1;
          flushOrdered();

          if (finishedChunks > 0) {
            anySegmentDownloaded = true;
            entry.statusText = undefined;
          }
          entry.segmentsDone = finishedChunks;
          refreshHlsProgress();
        }
      };

      const workers = Array.from(
        { length: Math.min(concurrency, total) },
        () => worker().catch((err) => {
          // One dead segment after progress started must not cancel siblings;
          // however if 0 segments ever succeeded and 3 consecutive attempts
          // fail, abort the dead candidate immediately instead of stalling.
          if (!workerErr) workerErr = err;
          if (err instanceof Error && err.message && err.message !== "aborted") {
            entry.hlsLastErrorAr = err.message;
          }
          if (!anySegmentDownloaded) {
            consecutiveInitFails += 1;
            if (consecutiveInitFails >= 3) {
              candidateCtrl.abort();
            }
          }
        }),
      );
      try {
        await Promise.all(workers);
      } finally {
        ctrl.signal.removeEventListener("abort", onOuterAbort);
      }

      if (!active.has(entry.id) || isPaused(entry)) {
        try { handle.close(); } catch {}
        handle = null;
        if (flushRunning) await flushRunning;
        persistPartState(true);
        return "interrupted";
      }

      if (workerErr || nextWriteIdx < total) {
        try { handle.close(); } catch {}
        handle = null;
        if (flushRunning) await flushRunning;
        persistPartState(true);
        // If signed CDN/manifest URLs expired mid-download (401/403/410), mint fresh links
        // IN-PLACE so the next round resumes from exact nextWriteIdx without restarting at 0%!
        const errStatus = workerErr instanceof SegmentFetchError ? workerErr.status : 0;
        const errMsg = workerErr instanceof Error ? workerErr.message : String(entry.hlsLastErrorAr || "");
        if (shouldTriggerInPlaceLinkRefresh(errStatus, errMsg)) {
          await refreshEntryTokens(entry).catch(() => {});
          const renewed = await freshResolveDownloadSource(entry, entry.site).catch(() => null);
          if (renewed) {
            entry.params = {
              ...entry.params,
              url: withFastDownloadParam(renewed.url),
              hlsManifestUrl: renewed.hlsManifestUrl || entry.params.hlsManifestUrl,
              headers: renewed.headers ?? entry.params.headers,
              site: renewed.site || entry.site,
            };
          }
        }
        // Keep .part: next round re-resolves fresh segment URLs and resumes
        // from nextWriteIdx instead of deleting all downloaded segments.
        continue;
      }

      await flushOrdered();
      persistPartState(true);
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
      await FileSystem.deleteAsync(partStateUri, { idempotent: true }).catch(() => {});
      entry.localPath = targetFinalUri;
      entry.totalBytes = entry.bytesWritten;
      entry.hlsAbortController = undefined;
      await saveCompleted(entry);
      active.delete(entry.id);
      completeNotification(entry);
      notifyListeners();
      return "completed";
    } catch (err) {
      if (handle) {
        try { handle.close(); } catch {}
        handle = null;
      }
      if (err instanceof Error && err.message && !(err as any).validationFailed) {
        entry.hlsLastErrorAr = formatDownloadErrorAr(err, entry.hlsLastErrorAr || "تعذر تنزيل مقاطع البث لهذا السيرفر.");
      }
      if ((err as any)?.validationFailed) throw err;
      // Preserve partial progress for resume / next press.
      if (!active.has(entry.id) || isPaused(entry)) {
        return "interrupted";
      }
    }
  }
  if (!active.has(entry.id) || isPaused(entry)) return "interrupted";
  await wait(600 * (round + 1));
  }

  entry.hlsDirect = false;
  entry.segmentsDone = undefined;
  entry.segmentsTotal = undefined;
  entry.hlsAbortController = undefined;
  entry.statusText = undefined;
  return "fallback";
}


/**
 * Phone-side Range probe before ANY external MP4 path. Reads at most
 * MP4_PROBE_RANGE_BYTES; if the server ignores Range (200) the body is
 * aborted unread so a probe never downloads the whole episode.
 */
async function probeMp4FromPhone(
  entry: RuntimeDownload,
  url: string,
): Promise<Mp4ProbeResult> {
  await refreshEntryTokens(entry);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const baseHeaders = requestHeaders(entry.params, url);
    const runProbeFetch = async (hdrs: Record<string, string>) => {
      const res = await fetch(url, {
        headers: {
          ...hdrs,
          Range: `bytes=0-${MP4_PROBE_RANGE_BYTES - 1}`,
        },
        signal: ctrl.signal,
      });
      const contentType = res.headers?.get("content-type");
      const contentRange = res.headers?.get("content-range");
      const contentLength = Number(res.headers?.get("content-length")) || 0;
      let headBytes: Uint8Array | null = null;
      if (res.status === 206 && contentLength > 0 && contentLength <= 1024 * 1024) {
        headBytes = new Uint8Array(await res.arrayBuffer());
      } else {
        try { await res.body?.cancel(); } catch {}
      }
      return {
        status: res.status,
        probe: evaluateMp4Probe({
          status: res.status,
          contentType,
          contentRange,
          contentLength: res.status === 200 ? contentLength : 0,
          headBytes,
        }),
      };
    };
    const first = await runProbeFetch(baseHeaders);
    if (
      first.probe.verdict !== "ok" &&
      !isFirstPartyVpsUrl(url, getBaseUrl())
    ) {
      const currentUa = Object.entries(baseHeaders).find(([k]) => k.toLowerCase() === "user-agent")?.[1] || "";
      const altUa = /dart\//i.test(currentUa) ? DIRECT_CDN_UA : ALT_RIFT_UA;
      const strippedHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(baseHeaders)) {
        const lk = k.toLowerCase();
        if (lk === "referer" || lk === "origin") continue;
        strippedHeaders[k] = v;
      }
      const attempts: Array<{ headers: Record<string, string>; persist: Record<string, string>; stripReferer: boolean }> = [
        { headers: { ...baseHeaders, "User-Agent": altUa }, persist: { ...(entry.params.headers || {}), "User-Agent": altUa }, stripReferer: false },
        { headers: { ...strippedHeaders, "User-Agent": DIRECT_CDN_UA }, persist: { ...strippedHeaders, "User-Agent": DIRECT_CDN_UA }, stripReferer: true },
        { headers: { ...strippedHeaders, "User-Agent": ALT_RIFT_UA }, persist: { ...strippedHeaders, "User-Agent": ALT_RIFT_UA }, stripReferer: true },
      ];
      for (const attempt of attempts) {
        const retry = await runProbeFetch(attempt.headers).catch(() => null);
        if (retry && retry.probe.verdict === "ok") {
          entry.params = {
            ...entry.params,
            headers: attempt.persist,
            ...(attempt.stripReferer ? { referer: undefined } : {}),
          };
          return retry.probe;
        }
      }
    }
    return first.probe;
  } catch {
    return evaluateMp4Probe({ status: 0 });
  } finally {
    clearTimeout(timer);
  }
}

type MultipartState = {
  totalBytes: number;
  chunkBytes: number;
  done: boolean[];
  updatedAt: number;
};

/**
 * Parallel Range download straight from the external CDN to the phone
 * (4-6 workers, 4 MiB chunks, per-chunk persisted state). No VPS bandwidth.
 * Returns "completed" | "interrupted" | "range_unsupported".
 */
async function downloadMp4Multipart(
  entry: RuntimeDownload,
  probe: Mp4ProbeResult,
  maxWorkers = 8,
): Promise<"completed" | "interrupted" | "range_unsupported"> {
  const finalUri = localFileUri(entry.localPath);
  const partUri = `${finalUri}.mpart`;
  const stateUri = `${partUri}.json`;
  let preferredChunkBytes = computeAdaptiveMp4ChunkBytes(probe.totalBytes, entry.retryCount || 0);
  let savedCandidate: MultipartState | null = null;
  try {
    const saved = JSON.parse(await FileSystem.readAsStringAsync(stateUri)) as MultipartState;
    const partSize = await readDiskFileSize(partUri);
    if (
      saved?.totalBytes === probe.totalBytes &&
      saved?.chunkBytes > 0 &&
      Array.isArray(saved.done) &&
      saved.done.length === Math.ceil(probe.totalBytes / saved.chunkBytes) &&
      partSize >= probe.totalBytes
    ) {
      savedCandidate = saved;
      preferredChunkBytes = saved.chunkBytes;
    }
  } catch {}
  const plan = planMp4Multipart(probe.totalBytes, { chunkBytes: preferredChunkBytes, maxWorkers });
  if (!plan.workers || !probe.rangeSupported) return "range_unsupported";
  await assertFreeSpace(probe.totalBytes);
  await ensureDirectoryFor(finalUri);

  let state: MultipartState = savedCandidate ?? {
    totalBytes: probe.totalBytes,
    chunkBytes: plan.chunkBytes,
    done: new Array(plan.chunkCount).fill(false),
    updatedAt: Date.now(),
  };
  if (!state.done.some(Boolean)) {
    await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => {});
  }
  if (!ensureSizedFile(partUri, probe.totalBytes)) return "range_unsupported";

  const ctrl = new AbortController();
  entry.mp4AbortController = ctrl;
  entry.totalBytes = probe.totalBytes;
  entry.bytesWritten = multipartDoneBytes(state.done, probe.totalBytes, plan.chunkBytes);
  entry.progress = cappedProgress(entry.bytesWritten, probe.totalBytes);
  entry.pauseSupported = true;
  notifyListeners();
  updateDownloadNotification(entry, true);

  let persistChain = Promise.resolve();
  let lastPersistAt = 0;
  const persistState = (force = false) => {
    const now = Date.now();
    if (!force && now - lastPersistAt < 1_000) return;
    lastPersistAt = now;
    state.updatedAt = now;
    const snapshot = JSON.stringify(state);
    persistChain = persistChain
      .catch(() => {})
      .then(() => FileSystem.writeAsStringAsync(stateUri, snapshot))
      .catch(() => {});
  };
  persistState();

  const pending = plan.chunks.filter((c) => !state.done[c.index]);
  let mp4InflightBytes = 0;
  const refreshMp4Progress = () => {
    entry.bytesWritten = Math.min(
      probe.totalBytes,
      multipartDoneBytes(state.done, probe.totalBytes, plan.chunkBytes) + Math.max(0, mp4InflightBytes),
    );
    entry.progress = cappedProgress(entry.bytesWritten, probe.totalBytes);
    updateDownloadSpeed(entry);
    notifyProgressListeners();
    updateDownloadNotification(entry);
  };
  let nextPos = 0;
  let rangeUnsupported = false;
  let fatalErr: unknown = null;
  let inPlaceRefreshPromise: Promise<boolean> | null = null;
  let inPlaceRefreshCount = 0;
  const refreshMp4LinkInPlace = async (): Promise<boolean> => {
    if (inPlaceRefreshPromise) return inPlaceRefreshPromise;
    if (inPlaceRefreshCount >= 3) return false;
    inPlaceRefreshCount += 1;
    inPlaceRefreshPromise = (async () => {
      try {
        await refreshEntryTokens(entry).catch(() => {});
        const renewed = await freshResolveDownloadSource(entry, entry.site).catch(() => null);
        if (renewed?.url && !isHlsDownloadCandidate({ url: renewed.url })) {
          entry.params = {
            ...entry.params,
            url: withFastDownloadParam(renewed.url),
            headers: renewed.headers ?? entry.params.headers,
          };
          return true;
        }
        return isFirstPartyVpsUrl(entry.params.url, getBaseUrl());
      } catch {
        return false;
      } finally {
        inPlaceRefreshPromise = null;
      }
    })();
    return inPlaceRefreshPromise;
  };

  const fetchChunk = async (chunk: { index: number; start: number; end: number }) => {
    const expected = chunk.end - chunk.start + 1;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (ctrl.signal.aborted) throw new Error("aborted");
      const localCtrl = new AbortController();
      const onAbort = () => localCtrl.abort();
      ctrl.signal.addEventListener("abort", onAbort);
      const idleMs = computeIdleTimeoutMs("mp4", attempt);
      let timer = setTimeout(() => localCtrl.abort(), idleMs);
      const resetIdle = () => {
        clearTimeout(timer);
        timer = setTimeout(() => localCtrl.abort(), idleMs);
      };
      try {
        const res = await fetch(entry.params.url, {
          headers: {
            ...requestHeaders(entry.params, entry.params.url),
            Range: `bytes=${chunk.start}-${chunk.end}`,
          },
          signal: localCtrl.signal,
        });
        if (res.status === 200) {
          // Host stopped honoring Range: never read a full-file body here.
          localCtrl.abort();
          rangeUnsupported = true;
          throw new SegmentFetchError("range_ignored", 200, "هذا السيرفر لا يدعم التنزيل المتوازي.");
        }
        if (shouldTriggerInPlaceLinkRefresh(res.status)) {
          const refreshed = await refreshMp4LinkInPlace();
          if (refreshed) {
            throw new SegmentFetchError("link_refreshed", res.status, "جُدد رابط التنزيل، تتم المتابعة…");
          }
        }
        if (!res.ok) {
          const cls = classifyFetchFailure({ status: res.status });
          if (!cls.retrySameUrl) throw new SegmentFetchError(cls.kind, res.status, cls.messageAr);
          throw new SegmentFetchError(cls.kind, res.status, cls.messageAr);
        }
        const cr = parseContentRange(res.headers?.get("content-range"));
        if (cr && (cr.start !== chunk.start || (cr.total > 0 && cr.total !== probe.totalBytes))) {
          throw new SegmentFetchError("bad_content_range", res.status, "أعاد السيرفر نطاق بيانات غير صحيح.");
        }
        let buf: Uint8Array;
        const reader = (res as any).body?.getReader?.();
        if (reader) {
          const chunks: Uint8Array[] = [];
          let received = 0;
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              if (value?.byteLength) {
                resetIdle();
                chunks.push(value);
                received += value.byteLength;
                mp4InflightBytes += value.byteLength;
                refreshMp4Progress();
              }
            }
          } catch (err) {
            mp4InflightBytes -= received;
            throw err;
          }
          buf = new Uint8Array(received);
          let offset = 0;
          for (const chunk of chunks) { buf.set(chunk, offset); offset += chunk.byteLength; }
        } else {
          // Non-streaming fallback: give slow connections up to 180s for a 1.5-2MB chunk
          clearTimeout(timer);
          timer = setTimeout(() => localCtrl.abort(), 180_000);
          buf = new Uint8Array(await res.arrayBuffer());
          mp4InflightBytes += buf.byteLength;
        }
        if (buf.byteLength !== expected) {
          mp4InflightBytes -= buf.byteLength;
          throw new SegmentFetchError("short_chunk", res.status, "وصل جزء ناقص من السيرفر، تتم إعادة المحاولة…");
        }
        return buf;
      } catch (err) {
        if (ctrl.signal.aborted) throw err;
        if (err instanceof SegmentFetchError && err.kind === "range_ignored") throw err;
        if (err instanceof SegmentFetchError && err.kind === "link_refreshed") {
          await wait(300);
          continue;
        }
        if (err instanceof SegmentFetchError && err.kind === "expired_or_rejected" && attempt >= 1) throw err;
        if (attempt >= 9) throw err;
        await wait(retryDelayMs(attempt));
      } finally {
        clearTimeout(timer);
        ctrl.signal.removeEventListener("abort", onAbort);
      }
    }
    throw new Error("chunk failed");
  };

  const worker = async () => {
    const writer = openRandomAccessWriter(partUri);
    if (!writer) {
      rangeUnsupported = true;
      return;
    }
    try {
      while (!ctrl.signal.aborted && !rangeUnsupported && !fatalErr) {
        const pos = nextPos;
        nextPos += 1;
        if (pos >= pending.length) break;
        const chunk = pending[pos];
        const buf = await fetchChunk(chunk);
        if (ctrl.signal.aborted) break;
        await writeRandomAccessYielding(writer, chunk.start, buf, ctrl.signal);
        mp4InflightBytes -= buf.byteLength;
        state.done[chunk.index] = true;
        persistState();
        refreshMp4Progress();
      }
    } catch (err) {
      if (!ctrl.signal.aborted && !rangeUnsupported && !fatalErr) fatalErr = err;
    } finally {
      try { writer.close(); } catch {}
    }
  };

  await Promise.all(Array.from({ length: plan.workers }, () => worker()));
  persistState(true);
  await persistChain;
  entry.mp4AbortController = undefined;

  if (!active.has(entry.id) || isPaused(entry)) return "interrupted";
  if (rangeUnsupported) return "range_unsupported";
  if (fatalErr) throw fatalErr;
  if (!state.done.every(Boolean)) {
    throw new Error("تعذر إكمال أجزاء التنزيل. أعد المحاولة وسيستأنف من حيث توقف.");
  }

  await FileSystem.deleteAsync(finalUri, { idempotent: true }).catch(() => {});
  await FileSystem.moveAsync({ from: partUri, to: finalUri });
  await FileSystem.deleteAsync(stateUri, { idempotent: true }).catch(() => {});
  entry.localPath = finalUri;
  entry.bytesWritten = probe.totalBytes;
  entry.totalBytes = probe.totalBytes;
  await saveCompleted(entry);
  active.delete(entry.id);
  completeNotification(entry);
  notifyListeners();
  return "completed";
}

/**
 * MP4 entry point. External direct MP4 is probed from the phone first:
 * fake/protection/tiny responses fail honestly (or try a fallback server)
 * and are NEVER handed to Android DownloadManager/ADM/browser, so no false
 * "completed" notification can appear. Proven files download in parallel
 * Range chunks on the phone; first-party VPS routes (incl. the documented
 * VIP/Reflix exceptions) keep the existing single-stream resumable path.
 */
async function runMp4Download(entry: RuntimeDownload): Promise<void> {
  const url = entry.params.url;
  const isVps = isFirstPartyVpsUrl(url, getBaseUrl());
  // Live FFmpeg /api/anime/download-mp4 streams have no final Content-Length until cached: keep single-stream.
  if (isVps && url.includes("/api/anime/download-mp4")) {
    await assertFreeSpace(entry.totalBytes || 0);
    await runDownload(entry);
    return;
  }
  const probe = await probeMp4FromPhone(entry, url);
  if (!active.has(entry.id) || isPaused(entry)) return;
  if (probe.verdict === "fake") {
    const err = new Error(probe.messageAr) as Error & { validationFailed?: boolean };
    err.validationFailed = true;
    throw err;
  }
  if (probe.verdict === "ok" && probe.rangeSupported) {
    const outcome = await downloadMp4Multipart(entry, probe, isVps ? 4 : 6);
    if (outcome === "completed" || outcome === "interrupted") return;
    // Range support vanished mid-flight: fall through to verifying single stream.
  } else if (probe.totalBytes > 0) {
    await assertFreeSpace(probe.totalBytes);
    entry.totalBytes = probe.totalBytes;
  }
  await runDownload(entry);
}


/** EMA speed from real byte deltas; never invents progress. */
function updateDownloadSpeed(entry: RuntimeDownload): void {
  const now = Date.now();
  const bytes = Math.max(0, entry.bytesWritten || 0);
  if (entry.speedSampleAt && bytes >= (entry.speedSampleBytes || 0)) {
    const dt = (now - entry.speedSampleAt) / 1000;
    if (dt >= 0.4) {
      const instant = (bytes - (entry.speedSampleBytes || 0)) / dt;
      entry.speedBytesPerSec = entry.speedBytesPerSec
        ? Math.round(entry.speedBytesPerSec * 0.65 + instant * 0.35)
        : Math.round(instant);
      entry.speedSampleBytes = bytes;
      entry.speedSampleAt = now;
    }
  } else {
    entry.speedSampleBytes = bytes;
    entry.speedSampleAt = now;
  }
}

function qualityHeight(value: string | undefined): number {
  const m = String(value || "").match(/(2160|1440|1080|720|480|360)/);
  return m ? Number(m[1]) : 0;
}

function absoluteDownloadUrl(value: string, base: string): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try { return new URL(raw, base).toString(); } catch { return raw; }
}

/**
 * Mint FRESH signed links for one server via fetch-source. Captured
 * download/fallback URLs are signed at press time and expire during a
 * long/queued download — re-fetching the same manifest URL (the old
 * "re-resolve" rounds) can never revive them, which is exactly how a
 * task died at 262/344MB with «انتهت صلاحية روابط البث».
 */
async function freshResolveDownloadSource(
  entry: RuntimeDownload,
  site: string,
): Promise<{ url: string; hlsManifestUrl?: string; headers?: Record<string, string>; site: string; quality?: string } | null> {
  const base = getBaseUrl();
  if (!base || !site) return null;
  const ctx = entry.params.resolveContext || {};
  const section = ctx.section;

  // Dubbed & Film section link-renewal branches so expired tokens NEVER restart from 0%
  if (section && section !== "anime") {
    const ctrlSec = new AbortController();
    const timerSec = setTimeout(() => ctrlSec.abort(), 25_000);
    try {
      const wantedH = qualityHeight(entry.quality);
      if (section === "aw-dubbed" && ctx.seriesSlug) {
        const qsSec = new URLSearchParams({ series: ctx.seriesSlug, ep: String(entry.ep) });
        appendDirectStreamParams(qsSec, isDirectStreamVersion(MOBILE_VERSION));
        const r = await secureStreamFetch(`${base}/api/aw-dubbed/watch-src?${qsSec.toString()}`, { signal: ctrlSec.signal });
        if (r.ok) {
          const data: any = await r.json().catch(() => null);
          const list = Array.isArray(data?.allSources) ? data.allSources : [];
          const picked = list.find((s: any) => !wantedH || qualityHeight(s.quality) === wantedH) || list[0];
          const chosenUrl = absoluteDownloadUrl(picked?.hlsUrl || picked?.rawUrl || data?.rawUrl || "", base);
          if (chosenUrl) return { url: chosenUrl, site };
        }
        return null;
      }
      if (section === "animezid" && ctx.vid) {
        const qsSec = new URLSearchParams({ vid: ctx.vid, serverIndex: String(ctx.serverIndex ?? 0) });
        const r = await secureStreamFetch(`${base}/api/dubbed/animezid/watch-src?${qsSec.toString()}`, { signal: ctrlSec.signal });
        if (r.ok) {
          const data: any = await r.json().catch(() => null);
          const chosenUrl = absoluteDownloadUrl(data?.hlsUrl || data?.url || data?.rawUrl || "", base);
          if (chosenUrl) {
            const isHls = isHlsDownloadCandidate({ url: chosenUrl });
            return isHls
              ? { url: `${base}/api/anime/download-mp4?site=${encodeURIComponent(site)}&url=${encodeURIComponent(chosenUrl)}`, hlsManifestUrl: chosenUrl, headers: data?.headers, site }
              : { url: chosenUrl, headers: data?.headers, site };
          }
        }
        return null;
      }
      if (section === "sd2" && ctx.watchUrl) {
        const qsSec = new URLSearchParams({ watchUrl: ctx.watchUrl });
        const r = await secureStreamFetch(`${base}/api/dubbed/sd2/resolve?${qsSec.toString()}`, { signal: ctrlSec.signal });
        if (r.ok) {
          const data: any = await r.json().catch(() => null);
          const chosenUrl = absoluteDownloadUrl(data?.hlsUrl || data?.url || "", base);
          if (chosenUrl) {
            const isHls = isHlsDownloadCandidate({ url: chosenUrl });
            return isHls
              ? { url: `${base}/api/anime/download-mp4?site=${encodeURIComponent(site)}&url=${encodeURIComponent(chosenUrl)}`, hlsManifestUrl: chosenUrl, headers: data?.headers, site }
              : { url: chosenUrl, headers: data?.headers, site };
          }
        }
        return null;
      }
      if (section === "arabic-toons" && ctx.pageUrl) {
        const qsSec = new URLSearchParams({ url: ctx.pageUrl });
        const r = await secureStreamFetch(`${base}/api/arabic-toons/watch?${qsSec.toString()}`, { signal: ctrlSec.signal });
        if (r.ok) {
          const data: any = await r.json().catch(() => null);
          const chosenUrl = absoluteDownloadUrl(data?.streamUrl || data?.url || "", base);
          if (chosenUrl) return { url: chosenUrl, headers: data?.headers, site };
        }
        return null;
      }
      if (section === "carateen" && ctx.pageUrl) {
        const qsSec = new URLSearchParams({ url: ctx.pageUrl });
        const r = await secureStreamFetch(`${base}/api/dubbed/carateen/stream?${qsSec.toString()}`, { signal: ctrlSec.signal });
        if (r.ok) {
          const data: any = await r.json().catch(() => null);
          const chosenUrl = absoluteDownloadUrl(data?.url || data?.hlsUrl || "", base);
          if (chosenUrl) {
            const isHls = isHlsDownloadCandidate({ url: chosenUrl });
            return isHls
              ? { url: `${base}/api/anime/download-mp4?site=${encodeURIComponent(site)}&url=${encodeURIComponent(chosenUrl)}`, hlsManifestUrl: chosenUrl, headers: data?.headers, site }
              : { url: chosenUrl, headers: data?.headers, site };
          }
        }
        return null;
      }
      if (section === "laroza" && ctx.embedUrl) {
        const qsSec = new URLSearchParams({ embedUrl: ctx.embedUrl });
        const r = await secureStreamFetch(`${base}/api/dubbed/laroza/resolve?${qsSec.toString()}`, { signal: ctrlSec.signal });
        if (r.ok) {
          const data: any = await r.json().catch(() => null);
          const chosenUrl = absoluteDownloadUrl(data?.url || "", base);
          if (chosenUrl) {
            const isHls = data?.contentType === "hls" || isHlsDownloadCandidate({ url: chosenUrl });
            return isHls
              ? { url: `${base}/api/anime/download-mp4?site=${encodeURIComponent(site)}&url=${encodeURIComponent(chosenUrl)}`, hlsManifestUrl: chosenUrl, headers: data?.headers, site }
              : { url: chosenUrl, headers: data?.headers, site };
          }
        }
        return null;
      }
    } catch {
      return null;
    } finally {
      clearTimeout(timerSec);
    }
    return null;
  }
  // Phone-only providers (AnimeRift AX/AX-dub/NV, Donghua, AD 1) do NOT live on VPS fetch-source.
  // Renew directly on the phone so auto-recovery and Retry work with 0% VPS load.
  const useRiftPlayMode = site.endsWith("#play");
  const useRiftAltQuality = site.endsWith("#altq");
  const cleanSite = (useRiftPlayMode || useRiftAltQuality) ? site.slice(0, -5) : site;
  if (Platform.OS !== "web" && isAnimeRiftSite(cleanSite)) {
    const h = qualityHeight(entry.quality);
    const prefQ: AnimeRiftQualityKey = h >= 1080 ? "1080p" : h >= 720 ? "720p" : h >= 480 ? "480p" : h > 0 ? "360p" : "720p";
    const freshRift = await resolveAnimeRiftOnPhone({
      site: cleanSite,
      title: ctx.title || entry.title || "",
      english: ctx.english || "",
      titles: ctx.titles || [],
      format: ctx.format || "",
      year: ctx.year || "",
      epNum: entry.ep,
      preferredQuality: prefQ,
      excludeQualities: useRiftAltQuality ? [prefQ] : undefined,
      isDownload: !useRiftPlayMode && !useRiftAltQuality,
      forceFresh: true,
    });
    if (!freshRift?.url) return null;
    const baseRiftHdrs = freshRift.headers ? { ...freshRift.headers } : {};
    if ((useRiftPlayMode || useRiftAltQuality) && !Object.keys(baseRiftHdrs).some((k) => k.toLowerCase() === "user-agent")) {
      baseRiftHdrs["User-Agent"] = ALT_RIFT_UA;
    }
    const isHlsRift = freshRift.isHls || freshRift.directType === "hls" || isHlsDownloadCandidate({ url: freshRift.url });
    if (isHlsRift) {
      const proxyUrl = `${base}/api/anime/hls-proxy?url=${encodeURIComponent(freshRift.url)}${baseRiftHdrs.Referer ? `&ref=${encodeURIComponent(baseRiftHdrs.Referer)}` : ""}`;
      return {
        url: `${base}/api/anime/download-mp4?site=${encodeURIComponent(cleanSite)}&url=${encodeURIComponent(proxyUrl)}`,
        hlsManifestUrl: freshRift.url,
        headers: Object.keys(baseRiftHdrs).length ? baseRiftHdrs : undefined,
        site: cleanSite,
        quality: freshRift.quality,
      };
    }
    return {
      url: freshRift.url,
      headers: Object.keys(baseRiftHdrs).length ? baseRiftHdrs : undefined,
      site: cleanSite,
      quality: freshRift.quality,
    };
  }
  if (Platform.OS !== "web" && DONGHUA_SITE_SET.has(cleanSite)) {
    const h = qualityHeight(entry.quality);
    const prefQ = h ? `${h}p` : undefined;
    const donghuaList = await resolveDonghuaSiteOnPhone({
      site: cleanSite as DonghuaSiteKey,
      title: ctx.title || entry.title || "",
      englishTitle: ctx.english || "",
      synonyms: ctx.titles || [],
      episode: entry.ep,
      preferredQuality: prefQ,
    }).catch(() => []);
    const picked = donghuaList.find((d) => !h || qualityHeight(d.quality) === h) || donghuaList[0];
    if (!picked?.url) return null;
    const isHlsDh = picked.isHls || isHlsDownloadCandidate({ url: picked.url });
    if (isHlsDh) {
      const proxyUrl = `${base}/api/anime/hls-proxy?url=${encodeURIComponent(picked.url)}${picked.headers?.Referer ? `&ref=${encodeURIComponent(picked.headers.Referer)}` : ""}`;
      return {
        url: `${base}/api/anime/download-mp4?site=${encodeURIComponent(cleanSite)}&url=${encodeURIComponent(proxyUrl)}`,
        hlsManifestUrl: picked.url,
        headers: picked.headers,
        site: cleanSite,
      };
    }
    return { url: picked.url, headers: picked.headers, site: cleanSite };
  }
  if (Platform.OS !== "web" && cleanSite === "anime4up2_hard") {
    const h = qualityHeight(entry.quality);
    const ad1 = await resolveAd1OnPhone({
      title: ctx.title || entry.title || "",
      english: ctx.english || "",
      epNum: entry.ep,
      preferredQuality: h ? `${h}p` : undefined,
      forDownload: true,
    }).catch(() => null);
    const picked = ad1?.primary;
    if (!picked?.url) return null;
    const isHlsAd1 = picked.directType === "hls" || isHlsDownloadCandidate({ url: picked.url });
    if (isHlsAd1) {
      const proxyUrl = `${base}/api/anime/hls-proxy?url=${encodeURIComponent(picked.url)}${picked.headers?.Referer ? `&ref=${encodeURIComponent(picked.headers.Referer)}` : ""}`;
      return {
        url: `${base}/api/anime/download-mp4?site=anime4up2_hard&url=${encodeURIComponent(proxyUrl)}`,
        hlsManifestUrl: picked.url,
        headers: picked.headers,
        site: "anime4up2_hard",
      };
    }
    return { url: picked.url, headers: picked.headers, site: "anime4up2_hard" };
  }

  const qs = new URLSearchParams({
    site,
    anime: ctx.sourceAnimeId || String(entry.animeId || 0),
    ep: String(entry.ep),
    title: ctx.title || entry.title || "",
    english: ctx.english || "",
    format: ctx.format || "",
    year: ctx.year || "",
    episodes: ctx.episodes || "",
    native: ctx.native || "",
    progressive: "1",
    forDownload: "1",
  });
  qs.set("anilistId", ctx.sourceAnimeId || String(entry.animeId || 0));
  if (ctx.titles?.length) qs.set("titles", JSON.stringify(ctx.titles));
  const wanted = qualityHeight(entry.quality);
  if (wanted) qs.set("quality", `${wanted}p`);
  if (ctx.titleAr) qs.set("titleAr", ctx.titleAr);
  if (site === "anslayer" && ctx.anslayerId) qs.set("anslayerId", ctx.anslayerId);
  if (site === "animewitcher" && ctx.awAnimeId) qs.set("awAnimeId", ctx.awAnimeId);
  appendDirectStreamParams(qs, isDirectStreamVersion(MOBILE_VERSION));

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    const res = await secureStreamFetch(`${base}/api/anime/fetch-source?${qs.toString()}`, {
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const sources: any[] = [];
    const contentType = (res.headers?.get("content-type") || "").toLowerCase();
    if (contentType.includes("text/event-stream") && (res as any).body?.getReader) {
      const reader = (res as any).body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() || "";
        for (const block of blocks) {
          let eventName = "message";
          const dataLines: string[] = [];
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          if (eventName !== "source" || !dataLines.length) continue;
          try {
            const payload = JSON.parse(dataLines.join("\n"));
            if (payload?.source) sources.push(payload.source);
          } catch {}
        }
        // First exact-quality source is enough; do not wait for the tail.
        if (sources.some((src) => qualityHeight(src.quality || src.label) === wanted)) {
          try { await reader.cancel(); } catch {}
          break;
        }
      }
    } else {
      const payload: any = await res.json().catch(() => null);
      const list = Array.isArray(payload) ? payload
        : Array.isArray(payload?.sources) ? payload.sources
        : payload?.source ? [payload.source] : [];
      sources.push(...list);
    }

    const usable = sources.filter((src) => {
      if (!src || src.isEmbed || src.clientExtract) return false;
      const candidate = [src.url, src.directUrl, src.rawUrl]
        .find((u: unknown) => typeof u === "string" && /^(https?:\/\/|\/api\/)/.test(u.trim()));
      if (!candidate) return false;
      const h = qualityHeight(src.quality || src.label);
      // Same quality only: partial segments/bytes must stay valid.
      return !wanted || !h || h === wanted;
    });
    const chosen = usable.find((src) => qualityHeight(src.quality || src.label) === wanted) || usable[0];
    if (!chosen) return null;

    const readableProxy = [chosen.url, chosen.directUrl]
      .find((u: unknown) => typeof u === "string" && /\/api\/(?:anime|animation)\/(?:hls|video)-proxy/i.test(u));
    const rawChosen = String(readableProxy || chosen.url || chosen.directUrl || chosen.rawUrl || "");
    const resolved = absoluteDownloadUrl(rawChosen, base);
    if (!resolved) return null;
    const headers = chosen.headers && typeof chosen.headers === "object"
      ? chosen.headers as Record<string, string> : undefined;
    const isHls = chosen.directType === "hls" || /\.m3u8(\?|$)|\/hls-proxy(\?|$)/i.test(resolved);
    if (isHls) {
      const proxyUrl = resolved.includes("/api/")
        ? resolved
        : `${base}/api/anime/hls-proxy?url=${encodeURIComponent(resolved)}${headers?.Referer ? `&ref=${encodeURIComponent(headers.Referer)}` : ""}`;
      const query = new URLSearchParams({ site, url: proxyUrl });
      if (entry.params.subtitleUrl) query.set("subtitleUrl", entry.params.subtitleUrl);
      return {
        url: `${base}/api/anime/download-mp4?${query.toString()}`,
        hlsManifestUrl: resolved,
        headers,
        site,
      };
    }
    return { url: resolved, headers, site };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isExpiredOrRejectedReason(reason: string | undefined): boolean {
  return isExpiredOrRejectedDownloadReason(reason);
}

/**
 * Expired/rejected links: renew the SAME server first, then fresh-resolve
 * each same-quality fallback server in turn — never the stale captured
 * fallback URLs. Partial segments/bytes stay on disk and the restarted
 * engine resumes from them. Returns false only when every fresh attempt
 * is exhausted, so the caller may then show a terminal error + retry.
 */
async function recoverWithFreshLinks(entry: RuntimeDownload, dispatch = true): Promise<boolean> {
  if (!active.has(entry.id) || isPaused(entry)) return false;
  if ((entry.freshResolveAttempts || 0) >= 6) return false;
  if (!entry.freshSiteQueue) {
    entry.freshSiteQueue = buildFreshRecoveryQueue(
      entry.site,
      (entry.params.fallbackSources || []).map((f) => f.site || ""),
    );
  }
  while (entry.freshSiteQueue.length && (entry.freshResolveAttempts || 0) < 6) {
    const site = entry.freshSiteQueue.shift()!;
    entry.freshResolveAttempts = (entry.freshResolveAttempts || 0) + 1;
    entry.status = "downloading";
    entry.errorMessage = undefined;
    entry.statusText = "انتهت صلاحية الروابط، تتم إعادة جلب روابط جديدة والاستئناف من نفس التقدم…";
    entry.queued = true;
    notifyListeners();
    const fresh = await freshResolveDownloadSource(entry, site);
    if (!active.has(entry.id) || isPaused(entry)) return false;
    if (!fresh) continue;
    const cleanSiteLower = site.replace(/#(play|altq)$/i, "").toLowerCase();
    const prevSite = entry.site;
    const prevQuality = entry.quality;
    const nextQuality = fresh.quality || entry.quality;
    const sourceChanged = shouldResetProgressForSourceChange({
      prevSite,
      nextSite: fresh.site,
      prevQuality,
      nextQuality,
    });
    entry.params = {
      ...entry.params,
      url: withFastDownloadParam(fresh.url),
      hlsManifestUrl: fresh.hlsManifestUrl,
      headers: fresh.headers,
      site: fresh.site,
      quality: nextQuality,
      fallbackSources: (entry.params.fallbackSources || [])
        .filter((f) => String(f.site || "").toLowerCase() !== cleanSiteLower),
    };
    entry.site = fresh.site;
    entry.quality = nextQuality;
    entry.lastProgressValue = 0;
    if (sourceChanged) {
      entry.totalBytes = 0;
      entry.bytesWritten = 0;
      entry.progress = 0;
      entry.segmentsDone = 0;
      entry.segmentsTotal = 0;
      entry.speedBytesPerSec = 0;
    }
    entry.status = "downloading";
    entry.errorMessage = undefined;
    entry.statusText = "جُددت الروابط، يُستأنف التنزيل من نفس التقدم…";
    entry.terminalNotified = false;
    entry.nativeHls = false;
    entry.nativeMp4 = false;
    entry.hlsDirect = false;
    // Fresh links go back to the native engine first so its cached
    // segments (e.g. 262MB) are reused instead of the JS .part restart.
    entry.nativeHlsTried = false;
    entry.nativeHlsPreferProxy = false;
    entry.nativeMissingPolls = 0;
    entry.stallResumeAttempts = 0;
    entry.nativeMp4Tried = false;
    entry.resumeState = undefined;
    entry.lastProgressAt = Date.now();
    entry.queued = true;
    if (dispatch) entry.runningWorker = false;
    notifyListeners();
    if (dispatch) dispatchQueuedDownloads();
    return true;
  }
  entry.statusText = undefined;
  return false;
}

async function recoverOrFallback(
  entry: RuntimeDownload,
  reason: string | undefined,
  dispatch = true,
): Promise<boolean> {
  if (isExpiredOrRejectedReason(reason) && await recoverWithFreshLinks(entry, dispatch)) {
    return true;
  }
  return tryNextFallbackSource(entry, dispatch);
}

/** Switch to the next alternate server for the same episode, if provided. */
function tryNextFallbackSource(entry: RuntimeDownload, dispatch = true): boolean {
  const fallbacks = entry.params.fallbackSources || [];
  if (!fallbacks.length || !active.has(entry.id) || isPaused(entry)) return false;
  const [next, ...rest] = fallbacks;
  entry.params = {
    ...entry.params,
    url: withFastDownloadParam(next.url),
    hlsManifestUrl: next.hlsManifestUrl,
    headers: next.headers ?? entry.params.headers,
    site: next.site ?? entry.params.site,
    fallbackSources: rest,
  };
  const prevSite = entry.site;
  entry.site = entry.params.site;
  entry.status = "downloading";
  entry.errorMessage = undefined;
  entry.lastProgressValue = 0;
  if (shouldResetProgressForSourceChange({ prevSite, nextSite: entry.site })) {
    // Different mirror has a different file size; keeping Server A totalBytes
    // causes "75.8 MB of 75.5 MB" display bugs and false truncation deletes.
    entry.totalBytes = 0;
    entry.bytesWritten = 0;
    entry.progress = 0;
    entry.segmentsDone = 0;
    entry.segmentsTotal = 0;
    entry.speedBytesPerSec = 0;
  }
  entry.resumeState = undefined;
  entry.terminalNotified = false;
  entry.nativeHls = false;
  entry.nativeHlsTried = false;
  entry.nativeHlsPreferProxy = false;
  entry.nativeMissingPolls = 0;
  entry.stallResumeAttempts = 0;
  entry.nativeMp4 = false;
  entry.hlsDirect = false;
  entry.lastProgressAt = Date.now();
  entry.queued = true;
  // When called from inside startJsDownloadEntry, its finally-block clears
  // runningWorker and dispatches; dispatching here too would double-start.
  if (dispatch) entry.runningWorker = false;
  notifyListeners();
  if (dispatch) dispatchQueuedDownloads();
  return true;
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
      if (progress.totalBytesWritten > 0) entry.statusText = undefined;
      entry.bytesWritten = Math.max(entry.bytesWritten, Math.max(0, progress.totalBytesWritten));
      if (progress.totalBytesExpectedToWrite >= 256 * 1024) {
        entry.totalBytes = progress.totalBytesExpectedToWrite;
      }
      entry.progress = entry.totalBytes > 0
        ? cappedProgress(entry.bytesWritten, entry.totalBytes)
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
  const isVpsRemux = entry.params.url.includes("/api/anime/download-mp4");
  const maxAttemptsForRun = isVpsRemux ? 1 : MAX_RETRIES;
  for (let attempt = 0; attempt <= maxAttemptsForRun; attempt += 1) {
    if (!active.has(entry.id) || isPaused(entry)) return;
    await refreshEntryTokens(entry);
    entry.status = "downloading";
    entry.queued = false;
    entry.retryCount = attempt;
    entry.statusText = entry.bytesWritten > 0
      ? undefined
      : isVpsRemux
        ? "جارٍ تجهيز الفيديو عبر الخادم..."
        : "جارٍ الاتصال بسيرفر الحلقة...";
    entry.resumable = makeResumable(entry, resumeState);
    entry.resumeState = entry.resumable.savable();
    startProgressTicker(entry);
    notifyListeners();
    updateDownloadNotification(entry, true);
    const startBytes = entry.bytesWritten;
    let zeroByteTimedOut = false;
    const stallBudgetMs = isVpsRemux ? 60_000 : 35_000;
    const zeroByteTimer = setTimeout(() => {
      if (entry.bytesWritten <= startBytes && active.has(entry.id) && !isPaused(entry)) {
        zeroByteTimedOut = true;
        entry.resumable?.cancelAsync().catch(() => {});
      }
    }, stallBudgetMs);
    try {
      const result = await entry.resumable.downloadAsync();
      clearTimeout(zeroByteTimer);
      stopProgressTicker(entry);
      if (zeroByteTimedOut) {
        throw new Error("تأخر السيرفر في بدء الإرسال");
      }
      if (!active.has(entry.id) || isPaused(entry)) return;
      if (!result || result.status < 200 || result.status >= 300) {
        const status = result?.status ?? 0;
        // If resuming returned 416/400/401/403 or server rejected Range, reset cleanly & retry from byte 0
        if (status === 401 || status === 403) {
          // Expired signed URL / token: refresh credentials and resume from
          // the same byte offset; the partial file is never deleted here.
          const [freshAuth, freshDl] = await Promise.all([getAuthToken(), getDownloadToken()]);
          entry.params = { ...entry.params, authToken: freshAuth, downloadToken: freshDl };
          const diskBytes = await readDiskFileSize(entry.localPath);
          if (diskBytes > 0) {
            entry.bytesWritten = Math.max(entry.bytesWritten, diskBytes);
            resumeState = {
              url: entry.params.url,
              fileUri: localFileUri(entry.localPath),
              options: { headers: requestHeaders(entry.params, entry.params.url, undefined, true), sessionType: FileSystem.FileSystemSessionType.BACKGROUND },
              resumeData: String(entry.bytesWritten),
            };
            entry.resumeState = resumeState;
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
      clearTimeout(zeroByteTimer);
      stopProgressTicker(entry);
      if (!active.has(entry.id)) return;
      if (isPaused(entry)) return;
      if (zeroByteTimedOut) {
        entry.status = "error";
        entry.statusText = undefined;
        entry.errorMessage = "تأخر السيرفر في الاستجابة، جرّب سيرفراً آخر.";
        notifyListeners();
        return;
      }
      if ((error as any)?.validationFailed) {
        // Fake/protection-page file: re-downloading it 10 times only
        // recreates the false completion. Fail honestly at once.
        entry.status = "error";
        entry.errorMessage = error instanceof Error && error.message
          ? error.message
          : "أعاد السيرفر ملفاً غير صالح بدلاً من الحلقة. جرّب سيرفراً آخر.";
        notifyListeners();
        return;
      }
      const httpMatch = error instanceof Error ? error.message.match(/^HTTP (\d+)$/) : null;
      if (
        httpMatch &&
        [401, 403, 404, 410].includes(Number(httpMatch[1])) &&
        !isFirstPartyVpsUrl(entry.params.url, getBaseUrl()) &&
        attempt >= 1
      ) {
        entry.status = "error";
        entry.errorMessage = "السيرفر رفض رابط التنزيل أو انتهت صلاحيته. جرّب سيرفراً آخر.";
        notifyListeners();
        return;
      }

      if (resumeState) {
        // Resume error (network drop / expired link): keep partial bytes and
        // resume from disk size on the next attempt after backoff.
        const diskBytes = await readDiskFileSize(entry.localPath);
        if (diskBytes > 0) {
          entry.bytesWritten = Math.max(entry.bytesWritten, diskBytes);
          resumeState = {
            url: entry.params.url,
            fileUri: localFileUri(entry.localPath),
            options: { headers: requestHeaders(entry.params, entry.params.url, undefined, true), sessionType: FileSystem.FileSystemSessionType.BACKGROUND },
            resumeData: String(entry.bytesWritten),
          };
          entry.resumeState = resumeState;
        }
      } else {
        try {
          const paused = await entry.resumable.pauseAsync();
          resumeState = paused;
          entry.resumeState = paused;
        } catch {
          resumeState = entry.resumeState ?? entry.resumable.savable();
          entry.resumeState = resumeState;
        }
      }

      const deadFirstParty =
        httpMatch &&
        [404, 410, 502, 503, 504].includes(Number(httpMatch[1])) &&
        entry.bytesWritten <= 0 &&
        attempt >= 1;
      if (deadFirstParty || attempt >= maxAttemptsForRun) {
        entry.status = "error";
        entry.statusText = undefined;
        entry.errorMessage = error instanceof Error && error.message
          ? `فشل التنزيل: ${error.message}`
          : "فشل التنزيل بعد عدة محاولات.";
        notifyListeners();
        return;
      }
      entry.retryCount = attempt + 1;
      notifyListeners();
      updateDownloadNotification(entry, true);
      await wait(Math.min(4000, 1000 * 2 ** attempt));
    }
  }
}

async function entryNeedsAudioMux(entry: RuntimeDownload): Promise<boolean> {
  if (entry.separateAudioMux) return true;
  const rawCandidates = buildHlsManifestCandidates({
    manifestUrl: entry.params.hlsManifestUrl,
    fallbackUrl: entry.params.url,
    headers: entry.params.headers,
    baseUrl: getBaseUrl(),
  });
  const candidates = orderHlsCandidatesForEntry(rawCandidates, entry.nativeHlsPreferProxy);
  if (!candidates.length) return false;
  entry.statusText = "جارٍ التحقق من رابط الحلقة...";
  notifyListeners();
  const muxDeadline = Date.now() + 3_500;
  for (const candidate of candidates.slice(0, 2)) {
    const remainingMs = muxDeadline - Date.now();
    if (remainingMs < 600 || !active.has(entry.id) || isPaused(entry)) return false;
    try {
      const ctrl = new AbortController();
      const meta = await fetchManifestWithMeta(
        candidate.url,
        requestHeaders(entry.params, candidate.url, candidate.headers),
        ctrl.signal,
        Math.min(2_200, remainingMs),
      );
      if (!meta.text.includes("#EXTM3U")) continue;
      const master = parseMasterM3u8(meta.text, candidate.url);
      if (!master.isMaster) return false;
      const needs = hlsMasterNeedsAudioMux(master, entry.quality);
      if (needs) entry.separateAudioMux = true;
      return needs;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (/HTTP (404|410)/.test(msg) && candidate.mode === "vps-hls-proxy") {
        return false;
      }
    }
  }
  return false;
}

function ensureMuxFallbackUrl(entry: RuntimeDownload): boolean {
  if (entry.params.url.includes("/api/anime/download-mp4")) return true;
  const base = getBaseUrl();
  const manifest = entry.params.hlsManifestUrl || entry.params.url;
  if (!base || !manifest) return false;
  const proxyUrl = manifest.includes("/api/")
    ? (manifest.startsWith("http") ? manifest : `${base}${manifest}`)
    : `${base}/api/anime/hls-proxy?url=${encodeURIComponent(manifest)}${entry.params.headers?.Referer ? `&ref=${encodeURIComponent(entry.params.headers.Referer)}` : ""}`;
  const query = new URLSearchParams({ site: entry.params.site, url: proxyUrl });
  if (entry.params.subtitleUrl) query.set("subtitleUrl", entry.params.subtitleUrl);
  entry.params = { ...entry.params, url: `${base}/api/anime/download-mp4?${query.toString()}` };
  return true;
}

async function startJsDownloadEntry(entry: RuntimeDownload): Promise<void> {
  if (!active.has(entry.id) || entry.runningWorker || isPaused(entry)) return;
  entry.runningWorker = true;
  entry.queued = false;
  entry.status = "downloading";
  notifyListeners();
  // Let the button press paint before extraction/probing work begins.
  await wait(50);

  try {
    await ensureDirectoryFor(localFileUri(entry.localPath));
    await configureNotifications().catch(() => false);

    if (!active.has(entry.id) || isPaused(entry)) return;

    const isHls = isHlsDownloadCandidate({
      url: entry.params.url,
      hlsManifestUrl: entry.params.hlsManifestUrl,
    });
    if (isHls) {
      if (!entry.nativeHlsTried && await entryNeedsAudioMux(entry)) {
        if (ensureMuxFallbackUrl(entry)) {
          await runDownload(entry);
          if ((entry.status as string) === "error") {
            if (!await recoverOrFallback(entry, entry.errorMessage, false)) {
              completeNotification(entry, true);
            }
          }
          return;
        }
      }
      if (Platform.OS === "android" && hasNativeHlsDownloader() && !entry.nativeHlsTried) {
        const nativeStarted = await beginNativeHlsDownload(entry).catch(() => false);
        if (nativeStarted) {
          return;
        }
      }
      const outcome = await downloadHlsDirectToPhone(entry);
      if (outcome === "completed" || outcome === "interrupted") {
        return;
      }
      // Fall back to VPS /api/anime/download-mp4 ONLY if direct/proxy HLS segments cannot run on phone
      const fallbackUrl = entry.params.url;
      if (!fallbackUrl || (!fallbackUrl.includes("/api/anime/download-mp4") && isHlsDownloadCandidate({ url: fallbackUrl }))) {
        if (active.has(entry.id) && !await recoverOrFallback(entry, entry.hlsLastErrorAr, false)) {
          entry.status = "error";
          entry.statusText = undefined;
          entry.errorMessage = formatDownloadErrorAr(
            entry.hlsLastErrorAr,
            "تعذر تنزيل مقاطع البث لهذا السيرفر. جرّب سيرفراً آخر أو أعد المحاولة.",
          );
          notifyListeners();
          completeNotification(entry, true);
        }
        return;
      }
      await runDownload(entry);
      if ((entry.status as string) === "error") {
        if (!await recoverOrFallback(entry, entry.errorMessage, false)) {
          completeNotification(entry, true);
        }
      }
      return;
    }

    if (Platform.OS === "android" && hasNativeMp4Downloader() && !entry.nativeMp4Tried) {
      const nativeStarted = await beginNativeMp4Download(entry).catch(() => false);
      if (nativeStarted) return;
    }
    await runMp4Download(entry);
    if ((entry.status as string) === "error") {
      if (!await recoverOrFallback(entry, entry.errorMessage, false)) {
        completeNotification(entry, true);
      }
    }
  } catch (err) {
    if (active.has(entry.id) && !isPaused(entry)
        && !await recoverOrFallback(entry, err instanceof Error ? err.message : undefined, false)) {
      entry.status = "error";
      entry.statusText = undefined;
      entry.errorMessage = formatDownloadErrorAr(
        err,
        "تعذر إكمال التنزيل. أعد المحاولة أو جرّب سيرفراً آخر.",
      );
      notifyListeners();
      completeNotification(entry, true);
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
  params = { ...params, url: withFastDownloadParam(params.url) };
  const id = makeDownloadId(params.animeId, params.ep, params.site, params.quality);
  if (active.has(id)) return;
  // Same work + episode + quality + server is the same download:
  // double-taps, retries and restores must never create a second task,
  // while another server explicitly pressed starts its own task.
  if (findDuplicateDownload(Array.from(active.values()), params)) return;

  const resolvedLocalPath = localFileUri(localPath ?? localPathFor(params));
  // Android DownloadManager is no longer used for new downloads: it cannot
  // be probed/validated before its OS "completed" notification, which is
  // exactly how fake protection-page files announced success. External MP4
  // now goes through the probed parallel-Range phone downloader instead.
  const useNative = false;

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
    pauseSupported: true,
    queued: autoStart,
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
      if (entry.nativeMp4) {
        void cancelNativeMp4Download(entry.id);
      }
      entry.mp4AbortController?.abort();
      entry.resumable?.cancelAsync().catch(() => {});
      FileSystem.deleteAsync(localFileUri(entry.localPath), { idempotent: true }).catch(() => {});
      FileSystem.deleteAsync(`${localFileUri(entry.localPath)}.part`, { idempotent: true }).catch(() => {});
      FileSystem.deleteAsync(`${localFileUri(entry.localPath)}.mpart`, { idempotent: true }).catch(() => {});
      FileSystem.deleteAsync(`${localFileUri(entry.localPath)}.mpart.json`, { idempotent: true }).catch(() => {});
      FileSystem.deleteAsync(`${localFileUri(entry.localPath)}.part.json`, { idempotent: true }).catch(() => {});
      FileSystem.deleteAsync(subtitlePathForVideo(localFileUri(entry.localPath)), { idempotent: true }).catch(() => {});
    },
  };

  active.set(id, entry);
  notifyListeners();
  if (!autoStart) return;
  void useNative;
  dispatchQueuedDownloads();
}

/**
 * Starts a download outside React component lifecycles.
 */
const BATTERY_PROMPT_KEY = "nova-download-battery-prompted-v1";

async function maybePromptBatteryExemption(): Promise<void> {
  if (Platform.OS !== "android" || !hasNativeMp4Downloader()) return;
  try {
    if (await isIgnoringBatteryOptimizations()) return;
    if (await AsyncStorage.getItem(BATTERY_PROMPT_KEY)) return;
    await AsyncStorage.setItem(BATTERY_PROMPT_KEY, "1");
    Alert.alert(
      "تنزيل بالخلفية دون انقطاع",
      "بعض الهواتف توقف التنزيل عند قفل الشاشة لتوفير البطارية. اسمح لـ ANIME NOVA بالعمل دون قيود بطارية ليكمل التنزيل بالخلفية.",
      [
        { text: "لاحقاً", style: "cancel" },
        {
          text: "السماح",
          onPress: () => { void requestIgnoreBatteryOptimizations(); },
        },
      ],
    );
  } catch {}
}

export type StartDownloadOutcome = "started" | "resumed" | "already_active" | "already_completed";

export async function startGlobalDownload(params: StartDownloadParams): Promise<StartDownloadOutcome> {
  await ensureDownloadsDir();
  void maybePromptBatteryExemption();
  const id = makeDownloadId(params.animeId, params.ep, params.site, params.quality);
  const activeEntry = active.get(id)
    ?? findDuplicateDownload(Array.from(active.values()), params)
    ?? undefined;
  if (activeEntry) {
    if (activeEntry.status === "paused" || activeEntry.status === "error") {
      activeEntry.params = { ...activeEntry.params, url: params.url, hlsManifestUrl: params.hlsManifestUrl ?? activeEntry.params.hlsManifestUrl, headers: params.headers ?? activeEntry.params.headers, authToken: params.authToken, downloadToken: params.downloadToken, fallbackSources: params.fallbackSources ?? activeEntry.params.fallbackSources, resolveContext: params.resolveContext ?? activeEntry.params.resolveContext };
      activeEntry.status = "paused";
      resumeActiveDownload(activeEntry.id);
      if (activeEntry.status === "paused") {
        activeEntry.status = "downloading";
        activeEntry.queued = true;
        activeEntry.runningWorker = false;
        dispatchQueuedDownloads();
      }
      return "resumed";
    }
    return "already_active";
  }
  const existing = await getDownloads();
  const existingItem = existing.find((entry) => entry.id === id)
    ?? findDuplicateDownload(existing, params);
  if (existingItem) {
    const stillThere = await isDownloaded(
      existingItem.animeId, existingItem.ep, existingItem.site, existingItem.quality,
    );
    if (stillThere) return "already_completed";
  }
  const partialPath = localPathFor(params);
  const partialBytes = await readDiskFileSize(partialPath);
  const isHlsParams = isHlsDownloadCandidate({ url: params.url, hlsManifestUrl: params.hlsManifestUrl });
  enqueueDownload(params, !isHlsParams && partialBytes > 0 ? {
    url: params.url,
    fileUri: localFileUri(partialPath),
    options: { headers: requestHeaders(params, params.url, undefined, true), sessionType: FileSystem.FileSystemSessionType.BACKGROUND },
    resumeData: String(partialBytes),
  } : undefined, partialPath);
  return "started";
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
      if (!record.url || !record.localPath) continue;
      if (active.has(record.id)) continue;
      if (findDuplicateDownload(Array.from(active.values()), record)) continue;
      if (findDuplicateDownload(completed, record)) continue;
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
        hlsManifestUrl: record.hlsManifestUrl,
        headers: record.headers,
        fallbackSources: record.fallbackSources,
        resolveContext: record.resolveContext,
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
  await ensureNativeDownloadChannels().catch(() => false);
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
    if (!metadata.id || !metadata.url || !metadata.animeId || !metadata.ep) {
      await forgetNativeHlsDownload(record.appId);
      continue;
    }
    const params: StartDownloadParams = {
      animeId: Number(metadata.animeId),
      ep: Number(metadata.ep),
      title: String(metadata.title || "أنمي"),
      cover: String(metadata.cover || ""),
      site: String(metadata.site || "source"),
      quality: String(metadata.quality || "auto"),
      url: String(metadata.url),
      authToken: restoredToken,
      downloadToken: restoredDownloadToken,
      subtitleUrl: metadata.subtitleUrl ? String(metadata.subtitleUrl) : undefined,
      hlsManifestUrl: metadata.hlsManifestUrl ? String(metadata.hlsManifestUrl) : undefined,
      headers: metadata.headers && typeof metadata.headers === "object"
        ? metadata.headers as Record<string, string>
        : undefined,
      fallbackSources: Array.isArray(metadata.fallbackSources)
        ? metadata.fallbackSources as StartDownloadParams["fallbackSources"]
        : undefined,
      resolveContext: metadata.resolveContext && typeof metadata.resolveContext === "object"
        ? metadata.resolveContext as StartDownloadParams["resolveContext"]
        : undefined,
    };

    const id = resolveRestoredNativeId(
      record.appId,
      makeDownloadId(params.animeId, params.ep, params.site, params.quality),
    );
    if (!id) {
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
        try {
          await saveCompleted(existing);
          active.delete(id);
          await forgetNativeHlsDownload(id);
          completeNotification(existing);
        } catch (err) {
          console.warn("[downloadManager] restoreNativeHls saveCompleted failed:", id, err);
        }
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
        progress: 0.99,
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
        completeNotification(restoredDone);
      } catch (err) {
        await forgetNativeHlsDownload(id);
        restoredDone.nativeHls = false;
        restoredDone.status = "error";
        restoredDone.errorMessage = err instanceof Error && err.message
          ? err.message
          : "تعذر التحقق من ملف الحلقة. اضغط إعادة المحاولة.";
        active.set(id, restoredDone);
        notifyListeners();
      }
      continue;
    }

    if (record.status === "failed") {
      await forgetNativeHlsDownload(id);
      const failedEntry: RuntimeDownload = {
        id,
        animeId: params.animeId,
        ep: params.ep,
        title: params.title,
        cover: params.cover,
        site: params.site,
        quality: params.quality,
        progress: record.segmentsTotal > 0
          ? Math.max(0.01, Math.min(record.segmentsDone / record.segmentsTotal, 0.99))
          : 0,
        bytesWritten: clampReportedBytes(record.bytesWritten || 0, record.totalBytes || 0),
        totalBytes: Math.max(0, record.totalBytes || 0),
        segmentsDone: record.segmentsDone || 0,
        segmentsTotal: record.segmentsTotal || 0,
        retryCount: 0,
        status: "error",
        errorMessage: formatDownloadErrorAr(record.reasonMessage, "تعذر إكمال تنزيل الحلقة. اضغط إعادة المحاولة."),
        pauseSupported: true,
        queued: false,
        hlsDirect: true,
        nativeHls: false,
        params,
        localPath: localFileUri(record.localPath || localPathFor(params)),
        notificationAt: 0,
        startedAt: Date.now(),
        lastProgressAt: Date.now(),
        cancelFn: () => {
          stopProgressTicker(failedEntry);
          if (failedEntry.nativePollTimer) clearTimeout(failedEntry.nativePollTimer);
          void cancelNativeHlsDownload(id);
        },
      };
      active.set(id, failedEntry);
      notifyListeners();
      if (isExpiredOrRejectedReason(record.reasonMessage) || params.fallbackSources?.length) {
        failedEntry.status = "downloading";
        failedEntry.errorMessage = undefined;
        void recoverOrFallback(failedEntry, record.reasonMessage);
      }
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


async function restoreNativeMp4Downloads(): Promise<void> {
  if (Platform.OS !== "android" || !hasNativeMp4Downloader()) return;
  const records = await listNativeMp4Downloads().catch(() => []);
  if (!records.length) return;
  const [restoredToken, restoredDownloadToken] = await Promise.all([
    getAuthToken().catch(() => null),
    getDownloadToken().catch(() => null),
  ]);
  for (const record of records) {
    let metadata: Partial<StartDownloadParams> & { id?: string } = {};
    try {
      metadata = JSON.parse(record.metadataJson || "{}");
    } catch {
      await forgetNativeMp4Download(record.appId);
      continue;
    }
    if (!metadata.id || !metadata.url || !metadata.animeId || !metadata.ep) {
      await forgetNativeMp4Download(record.appId);
      continue;
    }
    const params: StartDownloadParams = {
      animeId: Number(metadata.animeId),
      ep: Number(metadata.ep),
      title: String(metadata.title || "أنمي"),
      cover: String(metadata.cover || ""),
      site: String(metadata.site || "source"),
      quality: String(metadata.quality || "auto"),
      url: String(metadata.url),
      authToken: restoredToken,
      downloadToken: restoredDownloadToken,
      subtitleUrl: metadata.subtitleUrl ? String(metadata.subtitleUrl) : undefined,
      hlsManifestUrl: metadata.hlsManifestUrl ? String(metadata.hlsManifestUrl) : undefined,
      headers: metadata.headers && typeof metadata.headers === "object"
        ? metadata.headers as Record<string, string>
        : undefined,
      fallbackSources: Array.isArray(metadata.fallbackSources)
        ? metadata.fallbackSources as StartDownloadParams["fallbackSources"]
        : undefined,
      resolveContext: metadata.resolveContext && typeof metadata.resolveContext === "object"
        ? metadata.resolveContext as StartDownloadParams["resolveContext"]
        : undefined,
    };
    const id = resolveRestoredNativeId(
      record.appId,
      makeDownloadId(params.animeId, params.ep, params.site, params.quality),
    );
    if (!id) {
      await forgetNativeMp4Download(record.appId);
      continue;
    }
    if (active.has(id)) continue;
    const isJobPaused = record.status === "paused";
    const restoredEntry: RuntimeDownload = {
      id,
      animeId: params.animeId,
      ep: params.ep,
      title: params.title,
      cover: params.cover,
      site: params.site,
      quality: params.quality,
      progress: record.totalBytes > 0
        ? cappedProgress(Math.max(0, record.bytesWritten), record.totalBytes)
        : 0,
      bytesWritten: Math.max(0, record.bytesWritten || 0),
      totalBytes: Math.max(0, record.totalBytes || 0),
      retryCount: 0,
      status: record.status === "failed" ? "error" : isJobPaused ? "paused" : "downloading",
      errorMessage: record.status === "failed"
        ? (record.reasonMessage || "تعذر تنزيل الحلقة من هذا السيرفر.")
        : undefined,
      pauseSupported: true,
      queued: false,
      nativeMp4: record.status !== "failed",
      params,
      localPath: localFileUri(record.localPath || localPathFor(params)),
      notificationAt: 0,
      startedAt: Date.now(),
      lastProgressAt: Date.now(),
      lastProgressValue: Math.max(0, record.bytesWritten || 0),
      cancelFn: () => {
        if (restoredEntry.nativePollTimer) clearTimeout(restoredEntry.nativePollTimer);
        void cancelNativeMp4Download(id);
      },
    };
    if (record.status === "successful") {
      restoredEntry.progress = 0.99;
      try {
        await saveCompleted(restoredEntry);
        await forgetNativeMp4Download(id);
        completeNotification(restoredEntry);
      } catch (err) {
        await forgetNativeMp4Download(id);
        restoredEntry.nativeMp4 = false;
        restoredEntry.status = "error";
        restoredEntry.errorMessage = err instanceof Error && err.message
          ? err.message
          : "تعذر التحقق من ملف الحلقة. اضغط إعادة المحاولة.";
        active.set(id, restoredEntry);
        notifyListeners();
      }
      continue;
    }
    active.set(id, restoredEntry);
    notifyListeners();
    if (record.status === "failed") {
      await forgetNativeMp4Download(id);
      // Automatic next-server fallback even when the failure happened
      // while the app process was dead.
      if (params.fallbackSources?.length) {
        restoredEntry.status = "downloading";
        restoredEntry.errorMessage = undefined;
        void recoverOrFallback(restoredEntry, record.reasonMessage);
      }
      continue;
    }
    if (!isJobPaused) {
      await resumeNativeMp4Download(id).catch(() => false);
      void pollNativeMp4Download(restoredEntry);
    }
  }
}

async function restoreNativeDownloads(): Promise<void> {
  if (Platform.OS !== "android" || !isNativeDownloadAvailable()) return;
  if (restoreNativeInFlight) return restoreNativeInFlight;

  restoreNativeInFlight = (async () => {
    await restoreNativeHlsDownloads();
    await restoreNativeMp4Downloads();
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
      if (!metadata.id || !metadata.url || !metadata.animeId || !metadata.ep) {
        await forgetNativeDownload(record.appId);
        continue;
      }

      const params: StartDownloadParams = {
        animeId: Number(metadata.animeId),
        ep: Number(metadata.ep),
        title: String(metadata.title || "أنمي"),
        cover: String(metadata.cover || ""),
        site: String(metadata.site || "source"),
        quality: String(metadata.quality || "auto"),
        url: String(metadata.url),
        authToken: restoredToken,
        downloadToken: restoredDownloadToken,
        subtitleUrl: metadata.subtitleUrl ? String(metadata.subtitleUrl) : undefined,
        hlsManifestUrl: metadata.hlsManifestUrl ? String(metadata.hlsManifestUrl) : undefined,
        headers: metadata.headers && typeof metadata.headers === "object"
          ? metadata.headers as Record<string, string>
          : undefined,
      };

      const id = resolveRestoredNativeId(
        record.appId,
        makeDownloadId(params.animeId, params.ep, params.site, params.quality),
      );
      if (!id) {
        await forgetNativeDownload(record.appId);
        continue;
      }

      const existing = active.get(id);
      if (canReconcileNativeRecordWithoutCancel(existing, record) && existing) {
        existing.localPath = record.localPath || existing.localPath;
        existing.bytesWritten = Math.max(existing.bytesWritten, Math.max(0, record.bytesWritten || 0));
        existing.totalBytes = Math.max(existing.totalBytes, Math.max(0, record.totalBytes || 0));
        if (existing.totalBytes > 0) {
          existing.progress = cappedProgress(existing.bytesWritten, existing.totalBytes);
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
          progress: 0.99,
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
          ? cappedProgress(Math.max(0, record.bytesWritten), record.totalBytes)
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
      // Native poll timers keep running in the background (at a slower
      // cadence) so a foreground-service download that finishes while the
      // app is backgrounded still registers in "تنزيلاتي" and notifies.
      persistActive();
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
      if (entry.nativeMp4 && entry.status === "downloading") {
        if (entry.nativePollTimer) clearTimeout(entry.nativePollTimer);
        void pollNativeMp4Download(entry);
      }
    }
    notifyListeners();
  });
}
