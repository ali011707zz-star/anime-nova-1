import { requireOptionalNativeModule } from "expo-modules-core";

export type NativeDownloadStatus =
  | "pending"
  | "running"
  | "paused"
  | "successful"
  | "failed"
  | "unknown";

export type NativeDownloadRecord = {
  appId: string;
  jobId: number;
  status: NativeDownloadStatus;
  bytesWritten: number;
  totalBytes: number;
  localPath: string;
  metadataJson: string;
  reasonCode: number;
  reasonMessage: string;
};

export type NativeHlsRecord = {
  appId: string;
  status: NativeDownloadStatus;
  bytesWritten: number;
  totalBytes: number;
  segmentsDone: number;
  segmentsTotal: number;
  localPath: string;
  metadataJson: string;
  reasonCode: string;
  reasonMessage: string;
};

type NovaDownloadModule = {
  enqueue(
    appId: string,
    url: string,
    fileName: string,
    title: string,
    description: string,
    headersJson: string,
    metadataJson: string,
  ): Promise<{ jobId: number; localPath: string }>;
  list(): Promise<NativeDownloadRecord[]>;
  remove(appId: string): Promise<boolean>;
  forget(appId: string): Promise<boolean>;
  openInAdm?: (url: string, fileName: string) => Promise<boolean>;
  openIn1dm?: (url: string, fileName: string) => Promise<boolean>;
  getAppIntegritySync?: () => AppIntegritySnapshot;
  getAppIntegrity?: () => Promise<AppIntegritySnapshot>;
  startHlsDownload?: (
    appId: string,
    payloadJson: string,
  ) => Promise<{ started: boolean }>;
  pauseHlsDownload?: (appId: string) => Promise<boolean>;
  resumeHlsDownload?: (appId: string) => Promise<boolean>;
  cancelHlsDownload?: (appId: string) => Promise<boolean>;
  forgetHlsDownload?: (appId: string) => Promise<boolean>;
  listHlsDownloads?: () => Promise<NativeHlsRecord[]>;
  startMp4Download?: (
    appId: string,
    payloadJson: string,
  ) => Promise<{ started: boolean }>;
  pauseMp4Download?: (appId: string) => Promise<boolean>;
  resumeMp4Download?: (appId: string) => Promise<boolean>;
  cancelMp4Download?: (appId: string) => Promise<boolean>;
  forgetMp4Download?: (appId: string) => Promise<boolean>;
  listMp4Downloads?: () => Promise<NativeHlsRecord[]>;
  isIgnoringBatteryOptimizations?: () => Promise<boolean>;
  exportMediaToGallery?: (
    sourcePath: string,
    displayName: string,
    mimeType: string,
    albumName: string,
  ) => Promise<{ uri: string; bytesWritten: number; displayName?: string }>;
  exportMediaToSafTree?: (
    sourcePath: string,
    treeUri: string,
    displayName: string,
    mimeType: string,
  ) => Promise<{ uri: string; bytesWritten: number; displayName?: string }>;
  requestIgnoreBatteryOptimizations?: () => Promise<boolean>;
};

export type AppIntegritySnapshot = {
  packageName: string;
  certSha256: string;
  debuggable: boolean;
  hookDetected: boolean;
};

const nativeModule = requireOptionalNativeModule<NovaDownloadModule>("NovaDownload");

export function isNativeDownloadAvailable(): boolean {
  return Boolean(nativeModule);
}

export function hasNativeHlsDownloader(): boolean {
  return typeof nativeModule?.startHlsDownload === "function";
}

export async function enqueueNativeDownload(input: {
  appId: string;
  url: string;
  fileName: string;
  title: string;
  description: string;
  headers: Record<string, string>;
  metadata: Record<string, unknown>;
}): Promise<{ jobId: number; localPath: string }> {
  if (!nativeModule) {
    throw new Error("Native Android DownloadManager is unavailable");
  }
  return nativeModule.enqueue(
    input.appId,
    input.url,
    input.fileName,
    input.title,
    input.description,
    JSON.stringify(input.headers),
    JSON.stringify(input.metadata),
  );
}

export async function listNativeDownloads(): Promise<NativeDownloadRecord[]> {
  if (!nativeModule) return [];
  return nativeModule.list();
}

export async function removeNativeDownload(appId: string): Promise<boolean> {
  if (!nativeModule) return false;
  return nativeModule.remove(appId);
}

export async function forgetNativeDownload(appId: string): Promise<boolean> {
  if (!nativeModule) return false;
  return nativeModule.forget(appId);
}

export async function startNativeHlsDownload(input: {
  appId: string;
  title: string;
  description: string;
  destLocalPath: string;
  quality: string;
  candidates: Array<{ url: string; mode: string; headers?: Record<string, string> }>;
  vpsBaseUrl: string;
  vpsHeaders: Record<string, string>;
  metadata: Record<string, unknown>;
}): Promise<{ started: boolean }> {
  if (typeof nativeModule?.startHlsDownload !== "function") {
    return { started: false };
  }
  return nativeModule.startHlsDownload(
    input.appId,
    JSON.stringify({
      title: input.title,
      description: input.description,
      destLocalPath: input.destLocalPath,
      quality: input.quality,
      candidates: input.candidates,
      vpsBaseUrl: input.vpsBaseUrl,
      vpsHeaders: input.vpsHeaders,
      metadata: input.metadata,
    }),
  );
}

export async function pauseNativeHlsDownload(appId: string): Promise<boolean> {
  if (typeof nativeModule?.pauseHlsDownload !== "function") return false;
  return nativeModule.pauseHlsDownload(appId);
}

export async function resumeNativeHlsDownload(appId: string): Promise<boolean> {
  if (typeof nativeModule?.resumeHlsDownload !== "function") return false;
  return nativeModule.resumeHlsDownload(appId);
}

export async function cancelNativeHlsDownload(appId: string): Promise<boolean> {
  if (typeof nativeModule?.cancelHlsDownload !== "function") return false;
  return nativeModule.cancelHlsDownload(appId);
}

export async function forgetNativeHlsDownload(appId: string): Promise<boolean> {
  if (typeof nativeModule?.forgetHlsDownload !== "function") return false;
  return nativeModule.forgetHlsDownload(appId);
}

export async function listNativeHlsDownloads(): Promise<NativeHlsRecord[]> {
  if (typeof nativeModule?.listHlsDownloads !== "function") return [];
  return nativeModule.listHlsDownloads();
}


export function hasNativeOpenInAdm(): boolean {
  return typeof nativeModule?.openInAdm === "function";
}

export async function openInAdmNative(url: string, fileName: string): Promise<boolean> {
  if (typeof nativeModule?.openInAdm !== "function") {
    return false;
  }
  return nativeModule.openInAdm(url, fileName);
}

export function hasNativeOpenIn1dm(): boolean {
  return typeof nativeModule?.openIn1dm === "function";
}

export async function openIn1dmNative(url: string, fileName: string): Promise<boolean> {
  if (typeof nativeModule?.openIn1dm !== "function") {
    return false;
  }
  return nativeModule.openIn1dm(url, fileName);
}

export function getAppIntegritySyncNative(): AppIntegritySnapshot | null {
  try {
    if (typeof nativeModule?.getAppIntegritySync !== "function") return null;
    return nativeModule.getAppIntegritySync();
  } catch {
    return null;
  }
}

export function hasNativeMp4Downloader(): boolean {
  return typeof nativeModule?.startMp4Download === "function";
}

export async function startNativeMp4Download(input: {
  appId: string;
  title: string;
  description: string;
  destLocalPath: string;
  url: string;
  headers?: Record<string, string>;
  vpsBaseUrl: string;
  vpsHeaders: Record<string, string>;
  metadata: Record<string, unknown>;
}): Promise<{ started: boolean }> {
  if (typeof nativeModule?.startMp4Download !== "function") {
    return { started: false };
  }
  return nativeModule.startMp4Download(
    input.appId,
    JSON.stringify({
      title: input.title,
      description: input.description,
      destLocalPath: input.destLocalPath,
      url: input.url,
      headers: input.headers || {},
      vpsBaseUrl: input.vpsBaseUrl,
      vpsHeaders: input.vpsHeaders,
      metadata: input.metadata,
    }),
  );
}

export async function pauseNativeMp4Download(appId: string): Promise<boolean> {
  if (typeof nativeModule?.pauseMp4Download !== "function") return false;
  return nativeModule.pauseMp4Download(appId);
}

export async function resumeNativeMp4Download(appId: string): Promise<boolean> {
  if (typeof nativeModule?.resumeMp4Download !== "function") return false;
  return nativeModule.resumeMp4Download(appId);
}

export async function cancelNativeMp4Download(appId: string): Promise<boolean> {
  if (typeof nativeModule?.cancelMp4Download !== "function") return false;
  return nativeModule.cancelMp4Download(appId);
}

export async function forgetNativeMp4Download(appId: string): Promise<boolean> {
  if (typeof nativeModule?.forgetMp4Download !== "function") return false;
  return nativeModule.forgetMp4Download(appId);
}

export async function listNativeMp4Downloads(): Promise<NativeHlsRecord[]> {
  if (typeof nativeModule?.listMp4Downloads !== "function") return [];
  return nativeModule.listMp4Downloads();
}

export async function isIgnoringBatteryOptimizations(): Promise<boolean> {
  if (typeof nativeModule?.isIgnoringBatteryOptimizations !== "function") return true;
  try {
    return await nativeModule.isIgnoringBatteryOptimizations();
  } catch {
    return true;
  }
}

export async function requestIgnoreBatteryOptimizations(): Promise<boolean> {
  if (typeof nativeModule?.requestIgnoreBatteryOptimizations !== "function") return false;
  try {
    return await nativeModule.requestIgnoreBatteryOptimizations();
  } catch {
    return false;
  }
}

export function hasNativeMediaExporter(): boolean {
  return typeof nativeModule?.exportMediaToGallery === "function"
    && typeof nativeModule?.exportMediaToSafTree === "function";
}

export async function exportMediaToGalleryNative(input: {
  sourcePath: string;
  displayName: string;
  mimeType: string;
  albumName: string;
}): Promise<{ uri: string; bytesWritten: number; displayName?: string }> {
  if (typeof nativeModule?.exportMediaToGallery !== "function") {
    throw new Error("native media exporter unavailable");
  }
  return nativeModule.exportMediaToGallery(
    input.sourcePath, input.displayName, input.mimeType, input.albumName,
  );
}

export async function exportMediaToSafTreeNative(input: {
  sourcePath: string;
  treeUri: string;
  displayName: string;
  mimeType: string;
}): Promise<{ uri: string; bytesWritten: number; displayName?: string }> {
  if (typeof nativeModule?.exportMediaToSafTree !== "function") {
    throw new Error("native media exporter unavailable");
  }
  return nativeModule.exportMediaToSafTree(
    input.sourcePath, input.treeUri, input.displayName, input.mimeType,
  );
}
