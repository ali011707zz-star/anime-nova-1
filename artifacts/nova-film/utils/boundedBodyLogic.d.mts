export const BODY_CAPS: {
  html: number;
  m3u8: number;
  json: number;
  sse: number;
  subtitle: number;
  probe: number;
};
export class BoundedBodyError extends Error {
  code: string;
  constructor(code: string, message?: string);
}
export interface BoundedReadOptions {
  maxBytes?: number;
  timeoutMs?: number;
  truncate?: boolean;
}
export function readBoundedBytes(res: Response, opts?: BoundedReadOptions): Promise<Uint8Array>;
export function readBoundedText(res: Response, opts?: BoundedReadOptions): Promise<string>;
export function readBoundedJson(res: Response, opts?: BoundedReadOptions): Promise<any>;
export function createConcurrencyLimiter(max: number): {
  run<T>(fn: () => Promise<T>): Promise<T>;
  readonly running: number;
  readonly queued: number;
};
export function mapWithConcurrency<T, R>(
  items: T[],
  max: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]>;
