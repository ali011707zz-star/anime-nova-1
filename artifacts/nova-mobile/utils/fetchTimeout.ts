/**
 * fetch with a hard deadline. Detail/episode screens must never sit on a
 * spinner forever when an upstream or the network stalls: the deadline
 * aborts the request so the screen can show its honest error/retry state.
 * A parent signal (unmount) still cancels immediately.
 */
export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 10000,
): Promise<Response> {
  const controller = new AbortController();
  const parent = options.signal as AbortSignal | undefined;
  const onParentAbort = () => controller.abort();
  if (parent) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (parent) parent.removeEventListener("abort", onParentAbort);
  }
}
