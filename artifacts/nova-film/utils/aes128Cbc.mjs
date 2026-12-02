/**
 * Pure-JS AES-128-CBC + PKCS#7 decryptor + UTF-8/Base64 helpers.
 * Zero external dependencies and zero reliance on RN TextDecoder polyfills —
 * works identically on React Native (Hermes), Web, and Node.js.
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

const INV_SBOX = new Uint8Array(256);
for (let i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;

const RCON = new Uint8Array([0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);

const B64_LOOKUP = new Int16Array(128).fill(-1);
{
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < alphabet.length; i++) B64_LOOKUP[alphabet.charCodeAt(i)] = i;
}

export function base64ToBytes(b64) {
  const clean = String(b64 || "").replace(/[^A-Za-z0-9+/=]/g, "");
  if (!clean) return new Uint8Array(0);
  const len = clean.length;
  let pad = 0;
  if (clean.endsWith("==")) pad = 2;
  else if (clean.endsWith("=")) pad = 1;
  const outLen = Math.max(0, ((len * 3) >> 2) - pad);
  const out = new Uint8Array(outLen);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_LOOKUP[clean.charCodeAt(i) & 127];
    const b = B64_LOOKUP[clean.charCodeAt(i + 1) & 127];
    const c = i + 2 < len && clean[i + 2] !== "=" ? B64_LOOKUP[clean.charCodeAt(i + 2) & 127] : 0;
    const d = i + 3 < len && clean[i + 3] !== "=" ? B64_LOOKUP[clean.charCodeAt(i + 3) & 127] : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) continue;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (p < outLen) out[p++] = (triple >> 16) & 0xff;
    if (p < outLen) out[p++] = (triple >> 8) & 0xff;
    if (p < outLen) out[p++] = triple & 0xff;
  }
  return out;
}

/**
 * Pure-JS UTF-8 decoder (never calls RN's TextDecoder, which can break on
 * Uint8Array subarrays or unsupported encodings in Hermes).
 */
export function utf8BytesToString(bytes) {
  const chunks = [];
  let chunk = "";
  let i = 0;
  const len = bytes.length;
  while (i < len) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      chunk += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < len) {
      const b1 = bytes[i++];
      chunk += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < len) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      chunk += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < len) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      let cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      cp -= 0x10000;
      chunk += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
    if (chunk.length >= 4096) {
      chunks.push(chunk);
      chunk = "";
    }
  }
  if (chunk) chunks.push(chunk);
  return chunks.join("");
}

function gfMul(a, b) {
  let p = 0;
  let x = a;
  let y = b;
  for (let i = 0; i < 8; i++) {
    if (y & 1) p ^= x;
    const hi = x & 0x80;
    x = (x << 1) & 0xff;
    if (hi) x ^= 0x1b;
    y >>= 1;
  }
  return p;
}

function expandKey128(key) {
  const rk = new Uint8Array(176);
  rk.set(key.subarray(0, 16), 0);
  let bytesGenerated = 16;
  let rconIter = 1;
  const temp = new Uint8Array(4);
  while (bytesGenerated < 176) {
    temp[0] = rk[bytesGenerated - 4];
    temp[1] = rk[bytesGenerated - 3];
    temp[2] = rk[bytesGenerated - 2];
    temp[3] = rk[bytesGenerated - 1];
    if (bytesGenerated % 16 === 0) {
      const t = temp[0];
      temp[0] = SBOX[temp[1]] ^ RCON[rconIter++];
      temp[1] = SBOX[temp[2]];
      temp[2] = SBOX[temp[3]];
      temp[3] = SBOX[t];
    }
    for (let i = 0; i < 4; i++) {
      rk[bytesGenerated] = rk[bytesGenerated - 16] ^ temp[i];
      bytesGenerated++;
    }
  }
  return rk;
}

function decryptBlock128(block, rk) {
  const s = new Uint8Array(block);
  for (let i = 0; i < 16; i++) s[i] ^= rk[160 + i];

  for (let round = 9; round >= 1; round--) {
    let t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
    t = s[2]; s[2] = s[10]; s[10] = t;
    t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;

    const offset = round * 16;
    for (let i = 0; i < 16; i++) s[i] = INV_SBOX[s[i]] ^ rk[offset + i];

    for (let c = 0; c < 4; c++) {
      const idx = c * 4;
      const a0 = s[idx], a1 = s[idx + 1], a2 = s[idx + 2], a3 = s[idx + 3];
      s[idx]     = gfMul(a0, 14) ^ gfMul(a1, 11) ^ gfMul(a2, 13) ^ gfMul(a3, 9);
      s[idx + 1] = gfMul(a0, 9)  ^ gfMul(a1, 14) ^ gfMul(a2, 11) ^ gfMul(a3, 13);
      s[idx + 2] = gfMul(a0, 13) ^ gfMul(a1, 9)  ^ gfMul(a2, 14) ^ gfMul(a3, 11);
      s[idx + 3] = gfMul(a0, 11) ^ gfMul(a1, 13) ^ gfMul(a2, 9)  ^ gfMul(a3, 14);
    }
  }

  let t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
  t = s[2]; s[2] = s[10]; s[10] = t;
  t = s[6]; s[6] = s[14]; s[14] = t;
  t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;
  for (let i = 0; i < 16; i++) s[i] = INV_SBOX[s[i]] ^ rk[i];
  return s;
}

export function decryptAes128CbcPkcs7(cipherBytes, keyBytes, ivBytes) {
  if (!cipherBytes || cipherBytes.length === 0 || cipherBytes.length % 16 !== 0) {
    throw new Error("Invalid AES-CBC ciphertext length");
  }
  if (!keyBytes || keyBytes.length !== 16 || !ivBytes || ivBytes.length !== 16) {
    throw new Error("AES-128-CBC requires 16-byte key and IV");
  }
  const rk = expandKey128(keyBytes);
  const out = new Uint8Array(cipherBytes.length);
  let prev = ivBytes;
  for (let pos = 0; pos < cipherBytes.length; pos += 16) {
    const block = cipherBytes.subarray(pos, pos + 16);
    const dec = decryptBlock128(block, rk);
    for (let i = 0; i < 16; i++) out[pos + i] = dec[i] ^ prev[i];
    prev = block;
  }
  const pad = out[out.length - 1];
  if (pad < 1 || pad > 16 || pad > out.length) {
    throw new Error("Invalid PKCS#7 padding");
  }
  for (let i = out.length - pad; i < out.length; i++) {
    if (out[i] !== pad) throw new Error("Corrupted PKCS#7 padding");
  }
  // Use .slice() so the returned Uint8Array has its own exact-length ArrayBuffer
  return out.slice(0, out.length - pad);
}

const CASTLE_SUFFIX = "T!BgJB";

export function deriveCastleKey16(securityKeyB64) {
  const secBytes = base64ToBytes(securityKeyB64);
  const key = new Uint8Array(16);
  let p = 0;
  for (let i = 0; i < secBytes.length && p < 16; i++) key[p++] = secBytes[i];
  for (let i = 0; i < CASTLE_SUFFIX.length && p < 16; i++) {
    key[p++] = CASTLE_SUFFIX.charCodeAt(i) & 0xff;
  }
  return key;
}

export function decryptCastlePayload(encryptedB64, securityKeyB64) {
  const key = deriveCastleKey16(securityKeyB64);
  const cipher = base64ToBytes(encryptedB64);
  const plainBytes = decryptAes128CbcPkcs7(cipher, key, key);
  const text = utf8BytesToString(plainBytes);
  if (!text) throw new Error("Empty Castle decrypted payload");
  return text;
}
