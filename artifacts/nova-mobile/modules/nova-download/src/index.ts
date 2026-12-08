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
  canInstallPackages(): Promise<boolean>;
  openInstallPermissionSettings(): Promise<boolean>;
  installApk(localPathOrUri: string): Promise<"launched" | "permission_required">;
  openInAdm?: (url: string, fileName: string) => Promise<boolean>;
  getAppIntegritySync?: () => AppIntegritySnapshot;
  getAppIntegrity?: () => Promise<AppIntegritySnapshot>;
  startHlsDownload?: (
    appId: string,
    title: string,
    description: string,
    destLocalPath: string,
    quality: string,
    candidatesJson: string,
    vpsBaseUrl: string,
    vpsHeadersJson: string,
    metadataJson: string,
  ) => Promise<{ started: boolean }>;
  pauseHlsDownload?: (appId: string) => Promise<boolean>;
  resumeHlsDownload?: (appId: string) => Promise<boolean>;
  cancelHlsDownload?: (appId: string) => Promise<boolean>;
  forgetHlsDownload?: (appId: string) => Promise<boolean>;
  listHlsDownloads?: () => Promise<NativeHlsRecord[]>;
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
    input.title,
    input.description,
    input.destLocalPath,
    input.quality,
    JSON.stringify(input.candidates),
    input.vpsBaseUrl,
    JSON.stringify(input.vpsHeaders),
    JSON.stringify(input.metadata),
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

export async function canInstallPackagesNative(): Promise<boolean> {
  if (!nativeModule?.canInstallPackages) return true;
  return nativeModule.canInstallPackages();
}

export async function openInstallPermissionSettingsNative(): Promise<boolean> {
  if (!nativeModule?.openInstallPermissionSettings) return false;
  return nativeModule.openInstallPermissionSettings();
}

export async function installApkNative(localPathOrUri: string): Promise<"launched" | "permission_required"> {
  if (!nativeModule?.installApk) {
    throw new Error("Native APK installer is unavailable");
  }
  return nativeModule.installApk(localPathOrUri);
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

export function getAppIntegritySyncNative(): AppIntegritySnapshot | null {
  try {
    if (typeof nativeModule?.getAppIntegritySync !== "function") return null;
    return nativeModule.getAppIntegritySync();
  } catch {
    return null;
  }
}
