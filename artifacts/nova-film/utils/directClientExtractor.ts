import { decryptBysePlaybackPayload } from "./byseDecryptLogic.mjs";
import {
  BODY_CAPS,
  getStreamingFetch,
  mapWithConcurrency,
  readBoundedJson,
  readBoundedText,
} from "./boundedBody";
import {
  buildEmbedHeaderStrategies,
  cookieHeaderFromSetCookie,
  extractMediaFireDirectUrlFromHtml,
  extractMediaFireFileKey,
  extractMediaUrlFromHtml,
  extractSingleHopRedirect,
} from "./directStreamModeLogic.mjs";

export const MOBILE_DIRECT_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36";

export const DESKTOP_DIRECT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

export interface ClientExtractDescriptor {
  embedUrl: string;
  referer: string;
  hostKind?: "okru" | "standard" | "byse" | "fireplayer";
}

export interface ExtractedPhoneStream {
  url: string;
  type: "hls" | "mp4";
  headers: Record<string, string>;
}

export interface MediaFireDirectResult {
  url: string;
  headers: Record<string, string>;
}

const VOE_MIRROR_FALLBACKS = ["https://caseyseemavoid.com"];

function buildEmbedCandidates(embedUrl: string, referer: string): string[] {
  const voeMatch = embedUrl.match(/^https?:\/\/(?:www\.)?voe\.sx\/e\/([a-z0-9_-]+)/i);
  if (voeMatch?.[1]) {
    const voeId = voeMatch[1];
    const ordered: string[] = [];
    try {
      if (referer) {
        const refOrigin = new URL(referer).origin;
        if (!/voe\.sx$/i.test(new URL(referer).hostname)) {
          const mirrorUrl = `${refOrigin}/e/${voeId}`;
          if (!ordered.includes(mirrorUrl)) ordered.push(mirrorUrl);
        }
      }
    } catch {}
    for (const mirrorOrigin of VOE_MIRROR_FALLBACKS) {
      const mirrorUrl = `${mirrorOrigin}/e/${voeId}`;
      if (!ordered.includes(mirrorUrl)) ordered.push(mirrorUrl);
    }
    if (!ordered.includes(embedUrl)) ordered.push(embedUrl);
    return ordered;
  }
  return [embedUrl];
}

async function resolveByseOnPhone(
  embedUrl: string,
  baseReferer: string,
  signal: AbortSignal,
): Promise<ExtractedPhoneStream | null> {
  let origin = "";
  let pathname = "";
  try {
    const u = new URL(embedUrl);
    origin = u.origin;
    pathname = u.pathname;
  } catch {
    return null;
  }

  const codeMatch = pathname.match(/\/(?:e|d|v|embed|w|tujl8)\/([a-z0-9_-]{6,32})/i)
    || pathname.match(/\/([a-z0-9_-]{6,32})\/?$/i);
  const code = codeMatch?.[1];
  if (!code || !origin) return null;

  const tryVideoApi = async (apiOrigin: string, refUrl: string): Promise<ExtractedPhoneStream | null> => {
    try {
      const streamingFetch = await getStreamingFetch();
      const res = await streamingFetch(`${apiOrigin}/api/videos/${encodeURIComponent(code)}`, {
        method: "GET",
        headers: {
          "User-Agent": MOBILE_DIRECT_UA,
          Accept: "application/json, */*",
          Referer: refUrl,
        },
        signal,
      });
      if (!res.ok) return null;
      const json: any = await readBoundedJson(res, { timeoutMs: 4500 });
      const dec = decryptBysePlaybackPayload(json?.playback);
      if (dec?.url) {
        return {
          url: dec.url,
          type: dec.type,
          headers: {
            "User-Agent": MOBILE_DIRECT_UA,
            Referer: `${apiOrigin}/`,
            Origin: apiOrigin,
          },
        };
      }
    } catch {}
    return null;
  };

  const directHit = await tryVideoApi(origin, embedUrl || baseReferer || `${origin}/`);
  if (directHit) return directHit;

  // Some Byse mirrors host the decrypted playback on embed_frame_url
  try {
    const streamingFetch = await getStreamingFetch();
    const detRes = await streamingFetch(`${origin}/api/videos/${encodeURIComponent(code)}/embed/details`, {
      method: "GET",
      headers: {
        "User-Agent": MOBILE_DIRECT_UA,
        Accept: "application/json, */*",
        Referer: embedUrl || `${origin}/`,
      },
      signal,
    });
    if (detRes.ok) {
      const detJson: any = await readBoundedJson(detRes, { timeoutMs: 4500 });
      const frameUrl = String(detJson?.embed_frame_url || "").trim();
      if (/^https?:\/\//i.test(frameUrl)) {
        const frameOrigin = new URL(frameUrl).origin;
        const frameHit = await tryVideoApi(frameOrigin, frameUrl);
        if (frameHit) return frameHit;
      }
    }
  } catch {}

  return null;
}

export async function resolveMediaFireDirectOnPhone(
  rawUrl: string,
  _baseUrl = "",
  signal?: AbortSignal,
): Promise<MediaFireDirectResult | null> {
  const key = extractMediaFireFileKey(rawUrl);
  if (!key) return null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4800);
  const onOuterAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onOuterAbort);

  try {
    const pageUrl = `https://www.mediafire.com/file/${key}/`;
    const streamingFetch = await getStreamingFetch();
    const res = await streamingFetch(pageUrl, {
      method: "GET",
      headers: {
        "User-Agent": DESKTOP_DIRECT_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        Referer: "https://www.mediafire.com/",
      },
      redirect: "follow",
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const html = await readBoundedText(res, { maxBytes: BODY_CAPS.html, timeoutMs: 4500 });
    const directUrl = extractMediaFireDirectUrlFromHtml(html);
    if (!directUrl) return null;
    return {
      url: directUrl,
      headers: {
        "User-Agent": DESKTOP_DIRECT_UA,
        Referer: "https://www.mediafire.com/",
        Origin: "https://www.mediafire.com",
      },
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onOuterAbort);
  }
}

async function extractDirectStreamOnPhoneInner(
  descriptor: ClientExtractDescriptor,
  signal?: AbortSignal,
  timeoutMs = 9000,
): Promise<ExtractedPhoneStream | null> {
  const embedUrl = String(descriptor?.embedUrl || "").trim();
  if (!/^https?:\/\//i.test(embedUrl)) return null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onOuterAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onOuterAbort);

  try {
    const baseReferer = String(descriptor.referer || "").trim();
    const candidates = buildEmbedCandidates(embedUrl, baseReferer);

    const tryCandidate = async (
      candidateUrl: string,
    ): Promise<ExtractedPhoneStream | null> => {
      if (ctrl.signal.aborted) return null;

      if (/mediafire\.com/i.test(candidateUrl)) {
        const mf = await resolveMediaFireDirectOnPhone(candidateUrl, "", ctrl.signal);
        if (mf?.url) return { url: mf.url, type: "mp4", headers: mf.headers };
        return null;
      }

      if (
        descriptor.hostKind === "byse" ||
        /(?:byse|filemoon|mfw09\.)/i.test(candidateUrl)
      ) {
        const byse = await resolveByseOnPhone(candidateUrl, baseReferer, ctrl.signal);
        if (byse?.url) return byse;
      }

      let origin = "";
      try { origin = new URL(candidateUrl).origin; } catch {}

      // RE pattern: retry header strategies in order (mobile UA +
      // episode Referer, then desktop UA + episode Referer, then
      // desktop UA + embed-origin Referer). Hosts that block one
      // combination with 401/403/429 often serve another; a deleted
      // or copyright-blocked video fails every strategy and stays
      // unlisted. Session cookies from the landing page are carried
      // across the JS-redirect hop as a browser would.
      const strategies = buildEmbedHeaderStrategies(
        candidateUrl, baseReferer, MOBILE_DIRECT_UA, DESKTOP_DIRECT_UA,
      );
      for (const strategy of strategies) {
        if (ctrl.signal.aborted) return null;
        const candCtrl = new AbortController();
        const candTimer = setTimeout(() => candCtrl.abort(), 4500);
        const onParentAbort = () => candCtrl.abort();
        ctrl.signal.addEventListener("abort", onParentAbort, { once: true });
        try {
          const streamingFetch = await getStreamingFetch();
          const res = await streamingFetch(candidateUrl, {
            method: "GET",
            headers: {
              "User-Agent": strategy.userAgent,
              Accept: "text/html,application/xhtml+xml,*/*",
              "Accept-Language": "en-US,en;q=0.9",
              ...(strategy.referer ? { Referer: strategy.referer } : {}),
            },
            redirect: "follow",
            signal: candCtrl.signal,
          });
          if (!res.ok) continue;

          let finalUrl = res.url || candidateUrl;
          let html = await readBoundedText(res, { maxBytes: BODY_CAPS.html, timeoutMs: 4500 });
          let found = extractMediaUrlFromHtml(html, finalUrl, descriptor.hostKind || "standard");

          if (!found?.url) {
            const hopUrl = extractSingleHopRedirect(html, finalUrl);
            if (hopUrl) {
              const setCookie = typeof (res.headers as any)?.getSetCookie === "function"
                ? (res.headers as any).getSetCookie()
                : res.headers?.get?.("set-cookie");
              const cookie = cookieHeaderFromSetCookie(setCookie);
              const res2 = await streamingFetch(hopUrl, {
                method: "GET",
                headers: {
                  "User-Agent": strategy.userAgent,
                  Accept: "text/html,application/xhtml+xml,*/*",
                  "Accept-Language": "en-US,en;q=0.9",
                  Referer: finalUrl,
                  ...(cookie ? { Cookie: cookie } : {}),
                },
                redirect: "follow",
                signal: candCtrl.signal,
              });
              if (res2.ok) {
                finalUrl = res2.url || hopUrl;
                html = await readBoundedText(res2, { maxBytes: BODY_CAPS.html, timeoutMs: 4500 });
                found = extractMediaUrlFromHtml(html, finalUrl, descriptor.hostKind || "standard");
              }
            }
          }

          if (!found?.url) continue;
          let finalOrigin = origin;
          try { finalOrigin = new URL(finalUrl).origin; } catch {}
          const playbackReferer = finalUrl || strategy.referer;
          return {
            url: found.url,
            type: found.type,
            headers: {
              // Keep the UA that extracted: signed links are often
              // bound to the extracting IP + UA (the RE lesson).
              "User-Agent": strategy.userAgent,
              ...(playbackReferer ? { Referer: playbackReferer } : {}),
              ...(finalOrigin ? { Origin: finalOrigin } : {}),
            },
          };
        } catch {
          continue;
        } finally {
          clearTimeout(candTimer);
          ctrl.signal.removeEventListener("abort", onParentAbort);
        }
      }
      return null;
    };

    if (candidates.length <= 1) {
      return candidates.length === 1 ? await tryCandidate(candidates[0]) : null;
    }
    // Mirror candidates (e.g. VOE): race at most 2 at a time (was: all
    // mirrors x header strategies at once) and take the first success.
    // Candidate order is unchanged; a queued mirror only starts if an
    // earlier one failed, and the winner aborts the rest via ctrl.
    return await new Promise<ExtractedPhoneStream | null>((resolve) => {
      let settled = 0;
      let done = false;
      void mapWithConcurrency(candidates, 2, async (candidateUrl) => {
        if (done) return null;
        const r = await tryCandidate(candidateUrl).catch(() => null);
        settled++;
        if (!done && r?.url) {
          done = true;
          resolve(r);
          ctrl.abort();
        } else if (!done && settled === candidates.length) {
          done = true;
          resolve(null);
        }
        return r;
      }).catch(() => {
        if (!done) { done = true; resolve(null); }
      });
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onOuterAbort);
  }
}

// In-flight dedup: the same embed descriptor can arrive twice in one scan
// (SSE retry/fallback); extract it once and share the result.
const directInflight = new Map<string, Promise<ExtractedPhoneStream | null>>();

export function extractDirectStreamOnPhone(
  descriptor: ClientExtractDescriptor,
  signal?: AbortSignal,
  timeoutMs = 9000,
): Promise<ExtractedPhoneStream | null> {
  const key = `${descriptor?.hostKind || "standard"}|${String(descriptor?.embedUrl || "").trim()}`;
  const existing = directInflight.get(key);
  if (existing) return existing;
  const job = extractDirectStreamOnPhoneInner(descriptor, signal, timeoutMs).finally(() => {
    if (directInflight.get(key) === job) directInflight.delete(key);
  });
  directInflight.set(key, job);
  return job;
}
