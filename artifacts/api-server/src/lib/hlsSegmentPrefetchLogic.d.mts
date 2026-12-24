export function isThrottledHlsHost(rawUrl: string): boolean;
export function isThrottledHlsManifest(manifestUrl: string, referer?: string): boolean;
export function parseManifestSegmentUrls(body: string, manifestUrl: string): string[];
export function nextSegmentUrlsFromManifest(
  body: string,
  manifestUrl: string,
  currentUrl: string,
  ahead: number,
): string[];
export function predictableSegmentUrls(rawUrl: string, ahead: number): string[];
