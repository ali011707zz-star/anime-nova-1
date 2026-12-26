export declare function parseQualityRank(quality: string | undefined | null): number;
export type AwProbeState = "alive" | "dead" | "throttled" | "uncertain";
export declare function classifyAwProbeStatus(status: number, ok?: boolean): AwProbeState;
export declare function rankAndFilterAwSources<T extends { quality?: string; rawUrl?: string | null; hlsUrl?: string | null }>(
  sources: T[],
  probeByUrl?: Record<string, AwProbeState>,
): T[];
export declare function shouldRetrySegmentWithoutOrigin(status: number, url: string, referer?: string): boolean;
export declare function normalizeBareArabicToonsSeries(value: string, base?: string, allowedHosts?: string[]): string | null;
