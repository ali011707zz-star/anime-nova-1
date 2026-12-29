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
  const audioRenditions = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith("#EXT-X-MEDIA:")) {
      const attrs = parseM3u8AttrList(line.slice("#EXT-X-MEDIA:".length));
      if (String(attrs.TYPE || "").toUpperCase() === "AUDIO" && attrs.URI) {
        audioRenditions.push({
          uri: resolvePlaylistEntryUrl(attrs.URI, baseUrl),
          groupId: attrs["GROUP-ID"] || "",
          language: attrs.LANGUAGE || "",
          name: attrs.NAME || "",
          isDefault: String(attrs.DEFAULT || "").toUpperCase() === "YES",
          autoselect: String(attrs.AUTOSELECT || "").toUpperCase() === "YES",
        });
      }
      continue;
    }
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
      audioGroup: attrs.AUDIO || "",
    });
  }

  return {
    isMaster: variants.length > 0,
    variants,
    audioRenditions,
  };
}

const AUDIO_CODEC_RE = /(mp4a|ac-3|ec-3|opus|mp3|aac)/i;
const VIDEO_CODEC_RE = /(avc|hev|hvc|vp0?9|av01)/i;

/**
 * True when the chosen variant carries no audio of its own and the master
 * declares a separate TYPE=AUDIO rendition playlist. Downloading only the
 * variant segments (what both phone engines used to do) produces a silent
 * file, so such masters must go through a muxing path instead.
 */
export function hlsMasterNeedsAudioMux(master, preferredQuality = "") {
  if (!master?.isMaster || !master.audioRenditions?.length) return false;
  const ranked = rankHlsVariants(master.variants, preferredQuality);
  const variant = ranked[0];
  if (!variant) return false;
  const codecs = String(variant.codecs || "");
  if (codecs && AUDIO_CODEC_RE.test(codecs)) return false;
  if (variant.audioGroup) {
    return master.audioRenditions.some((a) => a.groupId === variant.audioGroup);
  }
  return Boolean(codecs && VIDEO_CODEC_RE.test(codecs));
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
  let initByteRange = null;
  let unsupportedMethod = null;
  let currentKey = null; // { method:"AES-128", uri, ivHex|null }
  let mediaSequence = 0;
  let nextDuration = 0;
  let totalDurationSec = 0;
  let pendingByteRange = null; // { length, offset|null }
  const lastByteEndByUri = new Map();
  const segments = [];

  const parseByteRangeValue = (raw) => {
    const m = String(raw || "").trim().match(/^(\d+)(?:@(\d+))?$/);
    if (!m) return null;
    return { length: Number(m[1]), offset: m[2] != null ? Number(m[2]) : null };
  };

  for (const line of lines) {
    if (!line) continue;
    if (line === "#EXT-X-ENDLIST") { hasEndList = true; continue; }
    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
      mediaSequence = Number(line.slice("#EXT-X-MEDIA-SEQUENCE:".length)) || 0;
      continue;
    }
    if (line.startsWith("#EXT-X-BYTERANGE:")) {
      pendingByteRange = parseByteRangeValue(line.slice("#EXT-X-BYTERANGE:".length));
      continue;
    }
    if (line.startsWith("#EXT-X-KEY:")) {
      const attrs = parseM3u8AttrList(line.slice("#EXT-X-KEY:".length));
      const method = String(attrs.METHOD || "").trim().toUpperCase();
      if (!method || method === "NONE") {
        currentKey = null;
      } else if (method === "AES-128" && attrs.URI) {
        const keyFormat = String(attrs.KEYFORMAT || "identity").toLowerCase();
        if (keyFormat !== "identity") {
          unsupportedMethod = method;
        } else {
          currentKey = {
            method,
            uri: resolvePlaylistEntryUrl(attrs.URI, baseUrl),
            ivHex: attrs.IV ? String(attrs.IV).replace(/^0x/i, "") : null,
          };
        }
      } else {
        // SAMPLE-AES / DRM key formats cannot be decrypted on-device.
        unsupportedMethod = method;
      }
      continue;
    }
    if (line.startsWith("#EXT-X-MAP:")) {
      const attrs = parseM3u8AttrList(line.slice("#EXT-X-MAP:".length));
      if (attrs.URI) {
        initUri = resolvePlaylistEntryUrl(attrs.URI, baseUrl);
        initByteRange = attrs.BYTERANGE ? parseByteRangeValue(attrs.BYTERANGE) : null;
        if (initByteRange && initByteRange.offset == null) initByteRange.offset = 0;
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
    let byteRange = null;
    if (pendingByteRange) {
      const offset = pendingByteRange.offset != null
        ? pendingByteRange.offset
        : (lastByteEndByUri.get(segUrl) || 0);
      byteRange = { offset, length: pendingByteRange.length };
      lastByteEndByUri.set(segUrl, offset + pendingByteRange.length);
      pendingByteRange = null;
    }
    segments.push({
      uri: segUrl,
      durationSec: nextDuration,
      byteRange,
      key: currentKey ? { ...currentKey } : null,
      sequence: mediaSequence + segments.length,
    });
    totalDurationSec += nextDuration;
    nextDuration = 0;
  }

  if (unsupportedMethod) {
    return {
      supported: false,
      reason: `encrypted_${unsupportedMethod.toLowerCase().replace(/-/g, "_")}`,
      segments: [], isVod: hasEndList, totalDurationSec,
    };
  }
  if (segments.length === 0) {
    return { supported: false, reason: "no_segments", segments: [], isVod: hasEndList, totalDurationSec: 0 };
  }

  return {
    supported: true,
    reason: "ok",
    initUri,
    initByteRange,
    segments,
    isVod: hasEndList || segments.length >= 2,
    totalDurationSec,
  };
}

/** Variants in preference order so a dead variant falls through to the next. */
export function rankHlsVariants(variants, preferredQuality = "") {
  if (!Array.isArray(variants) || variants.length === 0) return [];
  const usable = variants.filter((v) => {
    const codecs = String(v.codecs || "").toLowerCase();
    // Audio-only variants (mp4a without avc/hev/vp) are never the episode.
    return !(codecs && /mp4a/.test(codecs) && !/(avc|hev|hvc|vp0?9|av01)/.test(codecs));
  });
  const pool = usable.length ? usable : variants;
  const targetHeight = parseQualityTargetHeight(preferredQuality);
  return [...pool].sort((a, b) => {
    if (targetHeight > 0 && (a.height > 0 || b.height > 0)) {
      const da = a.height > 0 ? Math.abs(a.height - targetHeight) : 99999;
      const db = b.height > 0 ? Math.abs(b.height - targetHeight) : 99999;
      if (da !== db) return da - db;
    } else if (b.height !== a.height) {
      return b.height - a.height;
    }
    return b.bandwidth - a.bandwidth;
  });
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
  // JS segment fetching holds every segment in RAM and decrypts on the JS
  // thread: 8 parallel froze the UI on 4G when several tasks were pressed.
  // 4 direct / 3 proxied keeps the pipe full without starving rendering;
  // the native engine remains the primary HLS path.
  // Nova Turbo HLS: 8 parallel direct CDN segment workers / 5 proxied workers
  // keeps mobile pipes saturated like 1DM while remaining smooth on mid-range phones.
  if (mode === "direct" || mode === "direct-unwrapped") return 6;
  if (mode === "vps-direct-segs" && directSegsHeaderConfirmed !== false) return 6;
  return 4;
}

/**
 * Resolves candidate manifest sources in preference order for phone-side HLS download:
 * 1) Direct CDN manifest (0% VPS bandwidth) when URL is plain & not VPS-IP-bound.
 * 2) VPS `/api/anime/hls-proxy?directSegs=1` (manifest via VPS, `.ts` segments direct from CDN).
 * 3) Own VPS `/api/anime/hls-proxy` manifest + `/api/anime/seg-proxy` segments (full fallback).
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
        const hasPlainInnerUrl = Boolean(innerUrl && /^https?:\/\//i.test(innerUrl));
        const innerDirectAllowed = hasPlainInnerUrl ? canPhoneFetchHlsDirectly(innerUrl) : true;

        if (hasPlainInnerUrl && innerDirectAllowed) {
          let innerOrigin = "";
          try { if (innerRef) innerOrigin = new URL(innerRef).origin; } catch {}
          const directHdrs = {
            ...(hdrs || {}),
            ...(innerRef ? { Referer: innerRef, ...(innerOrigin ? { Origin: innerOrigin } : {}) } : {}),
          };
          pushCandidate(innerUrl, directHdrs, "direct-unwrapped");
        }

        if (innerDirectAllowed && parsed.searchParams.get("directSegs") !== "0") {
          const directSegUrl = new URL(parsed.toString());
          directSegUrl.searchParams.set("directSegs", "1");
          pushCandidate(directSegUrl.toString(), hdrs, "vps-direct-segs");
        }

        const proxyOnlyUrl = new URL(parsed.toString());
        proxyOnlyUrl.searchParams.delete("directSegs");
        pushCandidate(proxyOnlyUrl.toString(), hdrs, "vps-hls-proxy");
      } else if (canPhoneFetchHlsDirectly(parsed.toString())) {
        pushCandidate(parsed.toString(), hdrs, "direct");
        if (baseUrl) {
          const ref = hdrs?.Referer || hdrs?.referer || "";
          const cleanBase = baseUrl.replace(/\/+$/, "");
          const proxiedBase = ref
            ? `${cleanBase}/api/anime/hls-proxy?url=${encodeURIComponent(parsed.toString())}&ref=${encodeURIComponent(ref)}`
            : `${cleanBase}/api/anime/hls-proxy?url=${encodeURIComponent(parsed.toString())}`;
          pushCandidate(`${proxiedBase}&directSegs=1`, undefined, "vps-direct-segs");
          pushCandidate(proxiedBase, undefined, "vps-hls-proxy");
        }
      } else {
        pushCandidate(parsed.toString(), hdrs, "vps-hls-proxy");
      }
    } catch {}
  };

  const primary = String(manifestUrl || "").trim();
  const fallback = String(fallbackUrl || "").trim();

  if (primary) {
    pushFromInput(primary, headers);
  }

  if (fallback && !fallback.includes("/api/anime/download-mp4")) {
    pushFromInput(fallback, undefined);
  }

  return candidates;
}

// --- AES-128-CBC decryption for EXT-X-KEY METHOD=AES-128 segments ---
const AES_SBOX = new Uint8Array(256);
const AES_INV_SBOX = new Uint8Array(256);
(function buildAesTables() {
  const rotl = (v, n) => ((v << n) | (v >> (8 - n))) & 0xff;
  let p = 1;
  let q = 1;
  do {
    p = (p ^ ((p << 1) & 0xff) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
    q ^= (q << 1) & 0xff;
    q ^= (q << 2) & 0xff;
    q ^= (q << 4) & 0xff;
    q &= 0xff;
    q ^= q & 0x80 ? 0x09 : 0;
    AES_SBOX[p] = (q ^ rotl(q, 1) ^ rotl(q, 2) ^ rotl(q, 3) ^ rotl(q, 4) ^ 0x63) & 0xff;
  } while (p !== 1);
  AES_SBOX[0] = 0x63;
  for (let i = 0; i < 256; i += 1) AES_INV_SBOX[AES_SBOX[i]] = i;
})();

function aesGmul(a, b) {
  let r = 0;
  while (b) {
    if (b & 1) r ^= a;
    a = ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
    b >>= 1;
  }
  return r;
}

const AES_MUL = {};
for (const factor of [9, 11, 13, 14]) {
  const table = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) table[i] = aesGmul(i, factor);
  AES_MUL[factor] = table;
}

function aesExpandKey(key) {
  const w = new Uint8Array(176);
  w.set(key.subarray(0, 16));
  let rcon = 1;
  for (let i = 16; i < 176; i += 4) {
    let t0 = w[i - 4], t1 = w[i - 3], t2 = w[i - 2], t3 = w[i - 1];
    if (i % 16 === 0) {
      const tmp = t0;
      t0 = AES_SBOX[t1] ^ rcon;
      t1 = AES_SBOX[t2];
      t2 = AES_SBOX[t3];
      t3 = AES_SBOX[tmp];
      rcon = aesGmul(rcon, 2);
    }
    w[i] = w[i - 16] ^ t0;
    w[i + 1] = w[i - 15] ^ t1;
    w[i + 2] = w[i - 14] ^ t2;
    w[i + 3] = w[i - 13] ^ t3;
  }
  return w;
}

function aesDecryptBlock(block, w) {
  const s = new Uint8Array(block);
  const addRoundKey = (round) => {
    for (let i = 0; i < 16; i += 1) s[i] ^= w[round * 16 + i];
  };
  const invShiftRows = () => {
    const t = new Uint8Array(s);
    for (let r = 0; r < 4; r += 1) {
      for (let c = 0; c < 4; c += 1) {
        s[c * 4 + r] = t[(((c - r) % 4) + 4) % 4 * 4 + r];
      }
    }
  };
  const invSubBytes = () => {
    for (let i = 0; i < 16; i += 1) s[i] = AES_INV_SBOX[s[i]];
  };
  const invMixColumns = () => {
    for (let c = 0; c < 4; c += 1) {
      const i = c * 4;
      const a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
      s[i] = AES_MUL[14][a0] ^ AES_MUL[11][a1] ^ AES_MUL[13][a2] ^ AES_MUL[9][a3];
      s[i + 1] = AES_MUL[9][a0] ^ AES_MUL[14][a1] ^ AES_MUL[11][a2] ^ AES_MUL[13][a3];
      s[i + 2] = AES_MUL[13][a0] ^ AES_MUL[9][a1] ^ AES_MUL[14][a2] ^ AES_MUL[11][a3];
      s[i + 3] = AES_MUL[11][a0] ^ AES_MUL[13][a1] ^ AES_MUL[9][a2] ^ AES_MUL[14][a3];
    }
  };
  addRoundKey(10);
  for (let round = 9; round >= 1; round -= 1) {
    invShiftRows();
    invSubBytes();
    addRoundKey(round);
    invMixColumns();
  }
  invShiftRows();
  invSubBytes();
  addRoundKey(0);
  return s;
}

export function hexToBytes(hex) {
  const clean = String(hex || "").replace(/^0x/i, "").replace(/[^0-9a-f]/gi, "");
  const padded = clean.padStart(32, "0").slice(-32);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) out[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0;
  return out;
}

/** IV from EXT-X-KEY, or the media sequence number as a 128-bit big-endian IV. */
export function hlsSegmentIv(key, sequence) {
  if (key?.ivHex) return hexToBytes(key.ivHex);
  const iv = new Uint8Array(16);
  let seq = Number(sequence) || 0;
  for (let i = 15; i >= 0 && seq > 0; i -= 1) {
    iv[i] = seq & 0xff;
    seq = Math.floor(seq / 256);
  }
  return iv;
}

export function decryptAes128Cbc(data, keyBytes, ivBytes) {
  if (!data || data.length === 0 || data.length % 16 !== 0) return null;
  if (!keyBytes || keyBytes.length < 16 || !ivBytes || ivBytes.length < 16) return null;
  const w = aesExpandKey(keyBytes);
  const out = new Uint8Array(data.length);
  let prev = ivBytes.subarray(0, 16);
  for (let off = 0; off < data.length; off += 16) {
    const block = data.subarray(off, off + 16);
    const dec = aesDecryptBlock(block, w);
    for (let i = 0; i < 16; i += 1) out[off + i] = dec[i] ^ prev[i];
    prev = block;
  }
  const pad = out[out.length - 1];
  if (pad >= 1 && pad <= 16) {
    let valid = true;
    for (let i = out.length - pad; i < out.length; i += 1) {
      if (out[i] !== pad) { valid = false; break; }
    }
    if (valid) return out.subarray(0, out.length - pad);
  }
  return out;
}
