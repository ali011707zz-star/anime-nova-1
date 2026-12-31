export declare function clampReportedBytes(rawBytes: number, totalBytes: number): number;
export declare function resolveRestoredNativeId(recordAppId: string | undefined, computedId: string): string;
export declare function shouldResetProgressForSourceChange(params?: {
  prevSite?: string;
  nextSite?: string;
  prevQuality?: string;
  nextQuality?: string;
}): boolean;
export declare function canFinalizeStalledFileOnDisk(params?: {
  diskBytes?: number;
  totalBytes?: number;
  minValidBytes?: number;
}): boolean;
