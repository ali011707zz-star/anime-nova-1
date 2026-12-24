export const DEFAULT_QUALITY_HEIGHT: number;
export const DATA_SAVER_CAP_HEIGHT: number;
export const TELEMETRY_SAMPLE_RATE: number;
export const TELEMETRY_MAX_EVENTS_PER_SESSION: number;
export function parseQualityHeight(label: unknown): number | null;
export function capHeightForConnection(
  connection?: { saveData?: boolean; type?: string; effectiveType?: string } | null,
  opts?: { dataSaver?: boolean },
): number | null;
export function pickDefaultHeight(availableHeights: number[], capHeight?: number | null): number | null;
export function downgradeHeight(currentHeight: number, availableHeights?: number[]): number | null;
export function orderFallbacksDowngradeFirst<T>(
  candidates: T[],
  opts?: {
    currentSite?: string;
    currentHeight?: number | null;
    getSite?: (item: T) => string | undefined;
    getHeight?: (item: T) => number | null;
  },
): T[];
export function shouldSampleTelemetry(randomValue: number, rate?: number): boolean;
export function buildTelemetryMessage(input?: {
  event?: string;
  section?: string;
  site?: string;
  quality?: string;
  ms?: number;
  outcome?: string;
}): string;
