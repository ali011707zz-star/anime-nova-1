/**
 * Pure-JS AES-256-GCM decryptor for Byse / FileMoon playback payloads.
 * Runs cleanly on Hermes (React Native Android/iOS) and Node without native crypto deps.
 */

const SBOX = new Uint8Array([
  0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
  0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
  0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
  0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
  0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
  0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
  0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
  0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
  0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
  0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
  0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
  0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
  0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
  0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
  0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
  0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16,
]);

const RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

function expandKey256(key) {
  const rk = new Uint8Array(240);
  rk.set(key.subarray(0, 32));
  let bytesGenerated = 32;
  let rconIter = 0;
  const temp = new Uint8Array(4);
  while (bytesGenerated < 240) {
    for (let i = 0; i < 4; i++) temp[i] = rk[bytesGenerated - 4 + i];
    if (bytesGenerated % 32 === 0) {
      const t = temp[0];
      temp[0] = SBOX[temp[1]] ^ RCON[rconIter++];
      temp[1] = SBOX[temp[2]];
      temp[2] = SBOX[temp[3]];
      temp[3] = SBOX[t];
    } else if (bytesGenerated % 32 === 16) {
      temp[0] = SBOX[temp[0]];
      temp[1] = SBOX[temp[1]];
      temp[2] = SBOX[temp[2]];
      temp[3] = SBOX[temp[3]];
    }
    for (let i = 0; i < 4; i++) {
      rk[bytesGenerated] = rk[bytesGenerated - 32] ^ temp[i];
      bytesGenerated++;
    }
  }
  return rk;
}

function xtime(a) {
  return ((a << 1) ^ ((a & 0x80) ? 0x1b : 0)) & 0xff;
}

function aesEncryptBlock(block, rk) {
  const s = new Uint8Array(16);
  for (let i = 0; i < 16; i++) s[i] = block[i] ^ rk[i];
  for (let round = 1; round <= 14; round++) {
    const off = round * 16;
    // SubBytes + ShiftRows
    const t0 = SBOX[s[0]], t1 = SBOX[s[5]], t2 = SBOX[s[10]], t3 = SBOX[s[15]];
    const t4 = SBOX[s[4]], t5 = SBOX[s[9]], t6 = SBOX[s[14]], t7 = SBOX[s[3]];
    const t8 = SBOX[s[8]], t9 = SBOX[s[13]], t10 = SBOX[s[2]], t11 = SBOX[s[7]];
    const t12 = SBOX[s[12]], t13 = SBOX[s[1]], t14 = SBOX[s[6]], t15 = SBOX[s[11]];

    if (round < 14) {
      const mix = (a, b, c, d, o) => {
        const tmp = a ^ b ^ c ^ d;
        s[o] = a ^ tmp ^ xtime(a ^ b) ^ rk[off + o];
        s[o + 1] = b ^ tmp ^ xtime(b ^ c) ^ rk[off + o + 1];
        s[o + 2] = c ^ tmp ^ xtime(c ^ d) ^ rk[off + o + 2];
        s[o + 3] = d ^ tmp ^ xtime(d ^ a) ^ rk[off + o + 3];
      };
      mix(t0, t1, t2, t3, 0);
      mix(t4, t5, t6, t7, 4);
      mix(t8, t9, t10, t11, 8);
      mix(t12, t13, t14, t15, 12);
    } else {
      const vals = [t0, t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11, t12, t13, t14, t15];
      for (let i = 0; i < 16; i++) s[i] = vals[i] ^ rk[off + i];
    }
  }
  return s;
}

function gfMul(x, y) {
  const z = new Uint8Array(16);
  const v = new Uint8Array(y);
  for (let i = 0; i < 16; i++) {
    for (let bit = 7; bit >= 0; bit--) {
      if ((x[i] >> bit) & 1) {
        for (let k = 0; k < 16; k++) z[k] ^= v[k];
      }
      const lsb = v[15] & 1;
      for (let k = 15; k > 0; k--) {
        v[k] = (v[k] >> 1) | ((v[k - 1] & 1) << 7);
      }
      v[0] = v[0] >> 1;
      if (lsb) v[0] ^= 0xe1;
    }
  }
  return z;
}

function ghash(h, data) {
  let y = new Uint8Array(16);
  const block = new Uint8Array(16);
  for (let off = 0; off < data.length; off += 16) {
    block.fill(0);
    const slice = data.subarray(off, Math.min(off + 16, data.length));
    block.set(slice);
    for (let i = 0; i < 16; i++) y[i] ^= block[i];
    y = gfMul(y, h);
  }
  // length block: AAD length = 0 (64-bit), ciphertext length = data.length * 8 (64-bit BE)
  block.fill(0);
  const bitLen = data.length * 8;
  block[12] = (bitLen >>> 24) & 0xff;
  block[13] = (bitLen >>> 16) & 0xff;
  block[14] = (bitLen >>> 8) & 0xff;
  block[15] = bitLen & 0xff;
  for (let i = 0; i < 16; i++) y[i] ^= block[i];
  return gfMul(y, h);
}

function inc32(counter) {
  for (let i = 15; i >= 12; i--) {
    counter[i] = (counter[i] + 1) & 0xff;
    if (counter[i] !== 0) break;
  }
}

export function decodeBase64UrlBytes(input) {
  const clean = String(input || "").replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!clean) return new Uint8Array(0);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  const out = [];
  for (let i = 0; i < padded.length; i += 4) {
    const a = alphabet.indexOf(padded[i]);
    const b = alphabet.indexOf(padded[i + 1]);
    const c = padded[i + 2] === "=" ? -1 : alphabet.indexOf(padded[i + 2]);
    const d = padded[i + 3] === "=" ? -1 : alphabet.indexOf(padded[i + 3]);
    if (a < 0 || b < 0) break;
    out.push((a << 2) | (b >> 4));
    if (c >= 0) out.push(((b & 15) << 4) | (c >> 2));
    if (d >= 0 && c >= 0) out.push(((c & 3) << 6) | d);
  }
  return new Uint8Array(out);
}

function utf8Decode(bytes) {
  try {
    if (typeof TextDecoder !== "undefined") {
      return new TextDecoder("utf-8").decode(bytes);
    }
  } catch {}
  let pct = "";
  for (let i = 0; i < bytes.length; i++) {
    pct += `%${bytes[i].toString(16).padStart(2, "0")}`;
  }
  try {
    return decodeURIComponent(pct);
  } catch {
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }
}

export function decryptAes256Gcm(keyBytes, ivBytes, ciphertextWithTag) {
  if (!keyBytes || keyBytes.length !== 32) return null;
  if (!ivBytes || ivBytes.length !== 12) return null;
  if (!ciphertextWithTag || ciphertextWithTag.length < 16) return null;

  const ctLen = ciphertextWithTag.length - 16;
  const ct = ciphertextWithTag.subarray(0, ctLen);
  const tag = ciphertextWithTag.subarray(ctLen);

  const rk = expandKey256(keyBytes);
  const h = aesEncryptBlock(new Uint8Array(16), rk);

  const j0 = new Uint8Array(16);
  j0.set(ivBytes.subarray(0, 12));
  j0[15] = 1;

  const s = ghash(h, ct);
  const eJ0 = aesEncryptBlock(j0, rk);
  let tagMismatch = 0;
  for (let i = 0; i < 16; i++) {
    tagMismatch |= (s[i] ^ eJ0[i]) ^ tag[i];
  }
  if (tagMismatch !== 0) return null;

  const pt = new Uint8Array(ctLen);
  const ctr = new Uint8Array(j0);
  for (let off = 0; off < ctLen; off += 16) {
    inc32(ctr);
    const ks = aesEncryptBlock(ctr, rk);
    const n = Math.min(16, ctLen - off);
    for (let i = 0; i < n; i++) {
      pt[off + i] = ct[off + i] ^ ks[i];
    }
  }
  return pt;
}

/**
 * Decrypts Byse `/api/videos/<code>` playback payload and picks the highest quality HLS/MP4 URL.
 */
export function decryptBysePlaybackPayload(playback) {
  if (!playback || typeof playback !== "object") return null;
  const iv = decodeBase64UrlBytes(playback.iv);
  const ct = decodeBase64UrlBytes(playback.payload);
  const rawParts = Array.isArray(playback.key_parts) ? playback.key_parts : [];
  const parts = rawParts.map((p) => decodeBase64UrlBytes(p)).filter((b) => b.length > 0);
  const parts16 = parts.filter((b) => b.length === 16);

  const candidates = [];
  if (parts16.length >= 2) {
    const a = parts16[0];
    const b = parts16[1];
    const k1 = new Uint8Array(32); k1.set(a, 0); k1.set(b, 16);
    const k2 = new Uint8Array(32); k2.set(b, 0); k2.set(a, 16);
    candidates.push(k1, k2);
  }
  if (candidates.length === 0 && parts.length === 1 && parts[0].length === 32) {
    candidates.push(parts[0]);
  }

  for (const key of candidates) {
    const pt = decryptAes256Gcm(key, iv, ct);
    if (!pt) continue;
    try {
      const parsed = JSON.parse(utf8Decode(pt));
      const sources = Array.isArray(parsed?.sources) ? parsed.sources : [];
      const sorted = [...sources]
        .filter((s) => s && typeof s.url === "string" && /^https?:\/\//i.test(s.url))
        .sort((x, y) => {
          const xHls = /mpegurl|\.m3u8/i.test(`${x.mime_type || ""} ${x.url}`) ? 1 : 0;
          const yHls = /mpegurl|\.m3u8/i.test(`${y.mime_type || ""} ${y.url}`) ? 1 : 0;
          if (yHls !== xHls) return yHls - xHls;
          return (Number(y.height) || 0) - (Number(x.height) || 0);
        });
      const best = sorted[0];
      if (best?.url) {
        const isHls = /mpegurl|\.m3u8/i.test(`${best.mime_type || ""} ${best.url}`);
        return {
          url: best.url,
          type: isHls ? "hls" : "mp4",
        };
      }
    } catch {}
  }
  return null;
}
