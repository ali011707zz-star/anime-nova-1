export function computeServerStaggerDelay(
  index: number,
  options?: { stepMs?: number; maxStaggerItems?: number },
): number;

export function shouldAnimateServerLayout(
  prevCount: number,
  nextCount: number,
  lastAnimTs: number,
  nowTs: number,
  minGapMs?: number,
): boolean;

export interface TimedServerCache<T = any> {
  get(key: string, now?: number): T | null;
  set(key: string, value: T, now?: number): void;
  clear(): void;
  size(): number;
}

export function createTimedServerCache<T = any>(
  ttlMs?: number,
  maxEntries?: number,
): TimedServerCache<T>;
