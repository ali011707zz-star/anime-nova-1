/**
 * Pure HLS playlist & segment-plan helpers for phone-side direct HLS downloading.
 * Zero React Native / Expo runtime imports so `node --test` verifies every branch.
 */

const VPS_ONLY_CDN_HOSTS = [
  "stream.foupix.com",
  "foupix.com",
  "pegasus.5387692.xyz",
  "sanime.net",
  "carateen.tv",
  "arabic-toons.com",
  "stardima.com.im",
  "hyperwatching.com",
  "hyperwatching.net",
  "hyperwatching.xyz",
];

function hostMatches(hostname, suffix) {
  const h = String(hostname || "").trim().toLowerCase();
  const s = String(suffix || "").trim().toLowerCase();
  return Boolean(h && s && (h === s || h.endsWith(`.${s}`)));
}

export function resolvePlaylistEntryUrl(value, baseUrl) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    return new URL(raw, baseUrl).toString();
  } catch {
    return raw;
  }
}

export function parseM3u8AttrList(attrString) {
  const attrs = {};
  const src = String(attrString || "");
  for (const match of src.matchAll(/([A-Z0-9-]+)=("(?:[^"]|"")*"|[^,]*)/g)) {
    attrs[match[1]] = match[2].replace(/^"|"$/g, "");
  }
  return attrs;
}

function parseQualityTargetHeight(quality) {
  const q = String(quality || "").toLowerCase();
  if (q.includes("2160") || q.includes("4k")) return 2160;
  if (q.includes("1080") || q.includes("fhd")) return 1080;
  if (q.includes("720") || q.includes("hd")) return 720;
  if (q.includes("480") || q.includes("sd")) return 480;
  if (q.includes("360")) return 360;
  return 0;
}

export function parseMasterM3u8(playlistText, baseUrl) {
  const lines = String(playlistText || "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim());

  const variants = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
    const attrs = parseM3u8AttrList(line.slice("#EXT-X-STREAM-INF:".length));
    let uri = "";
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j];
      if (!next) continue;
      if (next.startsWith("#")) continue;
      uri = resolvePlaylistEntryUrl(next, baseUrl);
      i = j;
      break;
    }
    if (!uri) continue;
    const bandwidth = Number(attrs.BANDWIDTH || attrs["AVERAGE-BANDWIDTH"] || 0) || 0;
    const resolution = String(attrs.RESOLUTION || "");
    const resMatch = resolution.match(/(\d+)x(\d+)/i);
    const width = resMatch ? Number(resMatch[1]) || 0 : 0;
    const height = resMatch ? Number(resMatch[2]) || 0 : 0;
    variants.push({
      uri,
      bandwidth,
      width,
      height,
      resolution,
      codecs: attrs.CODECS || "",
    });
  }

  return {
    isMaster: variants.length > 0,
    variants,
  };
}

export function selectBestHlsVariant(variants, preferredQuality = "") {
  if (!Array.isArray(variants) || variants.length === 0) return null;
  const targetHeight = parseQualityTargetHeight(preferredQuality);
  if (targetHeight > 0) {
    const exact = variants
      .filter((v) => v.height === targetHeight)
      .sort((a, b) => b.bandwidth - a.bandwidth);
    if (exact.length > 0) return exact[0];

    const withHeight = variants.filter((v) => v.height > 0);
    if (withHeight.length > 0) {
      const sorted = [...withHeight].sort((a, b) => {
        const diffA = Math.abs(a.height - targetHeight);
        const diffB = Math.abs(b.height - targetHeight);
        if (diffA !== diffB) return diffA - diffB;
        return b.bandwidth - a.bandwidth;
      });
      return sorted[0];
    }
  }
  return [...variants].sort((a, b) => {
    if (b.height !== a.height) return b.height - a.height;
    return b.bandwidth - a.bandwidth;
  })[0];
}

export function parseMediaM3u8(playlistText, baseUrl) {
  const lines = String(playlistText || "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim());

  if (!lines.some((l) => l.startsWith("#EXTM3U"))) {
    return { supported: false, reason: "not_m3u8", segments: [], isVod: false, totalDurationSec: 0 };
  }

  let hasEndList = false;
  let initUri = null;
  let encryptedMethod = null;
  let encryption = null;
  let mediaSequence = 0;
  let nextByteRange = null;
  let lastByteRangeEnd = 0;
  let nextDuration = 0;
  let totalDurationSec = 0;
  const segments = [];

  for (const line of lines) {
    if (!line) continue;
    if (line === "#EXT-X-ENDLIST") {
      hasEndList = true;
      continue;
    }
    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
      mediaSequence = Number.parseInt(line.slice("#EXT-X-MEDIA-SEQUENCE:".length), 10) || 0;
      continue;
    }
    if (line.startsWith("#EXT-X-BYTERANGE:")) {
      const m = line.slice("#EXT-X-BYTERANGE:".length).trim().match(/^(\d+)(?:@(\d+))?$/);
      if (m) {
        const length = Number(m[1]);
        const offset = m[2] != null ? Number(m[2]) : lastByteRangeEnd;
        nextByteRange = { offset, length };
        lastByteRangeEnd = offset + length;
      }
      continue;
    }
    if (line.startsWith("#EXT-X-KEY:")) {
      const attrs = parseM3u8AttrList(line.slice("#EXT-X-KEY:".length));
      const method = String(attrs.METHOD || "").trim().toUpperCase();
      if (method && method !== "NONE") {
        encryptedMethod = method;
        encryption = method === "AES-128" && attrs.URI
          ? { method, keyUri: resolvePlaylistEntryUrl(attrs.URI, baseUrl), iv: String(attrs.IV || "").trim() }
          : null;
      } else {
        encryptedMethod = null;
        encryption = null;
      }
      continue;
    }
    if (line.startsWith("#EXT-X-MAP:")) {
      const attrs = parseM3u8AttrList(line.slice("#EXT-X-MAP:".length));
      if (attrs.URI) {
        initUri = resolvePlaylistEntryUrl(attrs.URI, baseUrl);
      }
      continue;
    }
    if (line.startsWith("#EXTINF:")) {
      const dur = parseFloat(line.slice("#EXTINF:".length).split(",")[0]);
      nextDuration = Number.isFinite(dur) && dur > 0 ? dur : 0;
      continue;
    }
    if (line.startsWith("#")) continue;

    const segUrl = resolvePlaylistEntryUrl(line, baseUrl);
    if (!segUrl) continue;
    segments.push({
      uri: segUrl,
      durationSec: nextDuration,
      sequence: mediaSequence + segments.length,
      ...(nextByteRange ? { byteRange: nextByteRange } : {}),
      ...(encryption ? { encryption } : {}),
    });
    nextByteRange = null;
    totalDurationSec += nextDuration;
    nextDuration = 0;
  }

  if (encryptedMethod && encryptedMethod !== "AES-128") {
    return {
      supported: false,
      reason: `encrypted_${encryptedMethod.toLowerCase()}`,
      segments: [],
      isVod: hasEndList,
      totalDurationSec,
    };
  }
  if (encryptedMethod === "AES-128" && segments.some((s) => !s.encryption?.keyUri)) {
    return {
      supported: false,
      reason: "encrypted_aes-128_no_key",
      segments: [],
      isVod: hasEndList,
      totalDurationSec,
    };
  }
  if (segments.length === 0) {
    return {
      supported: false,
      reason: "no_segments",
      segments: [],
      isVod: hasEndList,
      totalDurationSec: 0,
    };
  }

  return {
    supported: true,
    reason: "ok",
    initUri,
    segments,
    isVod: hasEndList || segments.length >= 2,
    totalDurationSec,
  };
}

export function canPhoneFetchHlsDirectly(url) {
  const raw = String(url || "").trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return false;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "anime-nova.top" || host === "anime-nova.top") return false;
  if (parsed.pathname.startsWith("/api/")) return false;
  for (const blocked of VPS_ONLY_CDN_HOSTS) {
    if (hostMatches(host, blocked)) return false;
  }
  // Signed CDN links carrying VPS IP bindings (e.g. ?i=<server-ip>) return 403 from phone IPs.
  const ipParam = parsed.searchParams.get("i") || parsed.searchParams.get("ip") || "";
  if (/^(?:\d{1,3}\.){1,3}\d{1,3}$/.test(ipParam)) return false;
  return true;
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function decodeBase64Utf8(encoded) {
  const clean = String(encoded || "").replace(/\s+/g, "").replace(/=+$/, "");
  if (!clean) return "";
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    const idx = ch === "-" ? 62 : ch === "_" ? 63 : BASE64_ALPHABET.indexOf(ch);
    if (idx < 0) return "";
    buffer = (buffer << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  try {
    if (typeof TextDecoder !== "undefined") {
      return new TextDecoder("utf-8").decode(new Uint8Array(bytes));
    }
  } catch {}
  try {
    let pct = "";
    for (const b of bytes) pct += `%${b.toString(16).padStart(2, "0")}`;
    return decodeURIComponent(pct);
  } catch {
    return bytes.map((b) => String.fromCharCode(b)).join("");
  }
}

export function buildRefererHeaders(referer, existingHeaders) {
  const cleanRef = String(referer || "").trim();
  if (!cleanRef) return existingHeaders ? { ...existingHeaders } : {};
  let origin = "";
  try {
    origin = new URL(cleanRef).origin;
  } catch {}
  return {
    ...(existingHeaders || {}),
    Referer: cleanRef,
    ...(origin ? { Origin: origin } : {}),
  };
}

export function computeHlsSegmentConcurrency(mode, directSegsHeaderConfirmed = true) {
  if (mode === "direct" || mode === "direct-unwrapped") return 10;
  if (mode === "vps-direct-segs" && directSegsHeaderConfirmed !== false) return 10;
  return 6;
}

/**
 * Resolves candidate manifest sources for phone-side HLS download.
 * Nova Film boundary: extraction and segment traffic happen on the phone
 * only, so candidates are direct CDN manifests exclusively. A plain VPS
 * hls-proxy wrapper is unwrapped to its inner CDN URL (+Referer); an
 * encrypted/opaque proxy wrapper yields no candidate (the caller then
 * falls back to another server instead of routing video through the VPS).
 */
export function buildHlsManifestCandidates({ manifestUrl, fallbackUrl, headers, baseUrl }) {
  const candidates = [];
  const seen = new Set();
  const pushCandidate = (url, hdrs, mode) => {
    const clean = String(url || "").trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    candidates.push({ url: clean, headers: hdrs, mode });
  };
  const isHlsProxyPath = (pathname) =>
    pathname.includes("/api/anime/hls-proxy") || pathname.includes("/api/animation/hls-proxy");
  const pushFromInput = (rawUrl, hdrs) => {
    if (!rawUrl) return;
    try {
      const parsed = new URL(rawUrl, baseUrl || "https://anime-nova.top");
      if (isHlsProxyPath(parsed.pathname)) {
        const innerUrl = (parsed.searchParams.get("url") || "").trim();
        const innerRef = (parsed.searchParams.get("ref") || "").trim();
        if (/^https?:\/\//i.test(innerUrl) && canPhoneFetchHlsDirectly(innerUrl)) {
          let innerOrigin = "";
          try { if (innerRef && /^https?:\/\//i.test(innerRef)) innerOrigin = new URL(innerRef).origin; } catch {}
          pushCandidate(innerUrl, {
            ...(hdrs || {}),
            ...(innerRef && /^https?:\/\//i.test(innerRef)
              ? { Referer: innerRef, ...(innerOrigin ? { Origin: innerOrigin } : {}) }
              : {}),
          }, "direct-unwrapped");
        }
        return;
      }
      if (canPhoneFetchHlsDirectly(parsed.toString())) {
        pushCandidate(parsed.toString(), hdrs, "direct");
      }
    } catch {}
  };
  const primary = String(manifestUrl || "").trim();
  const fallback = String(fallbackUrl || "").trim();
  if (primary) pushFromInput(primary, headers);
  if (fallback && !fallback.includes("/api/anime/download-mp4")) {
    pushFromInput(fallback, undefined);
  }
  return candidates;
}
