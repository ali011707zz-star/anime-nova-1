import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { decryptAes256Gcm, decryptBysePlaybackPayload } from "./byseDecryptLogic.mjs";

test("decryptAes256Gcm matches Node crypto AES-256-GCM", () => {
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const plain = JSON.stringify({
    sources: [
      { url: "https://cdn.example.com/720p.mp4", height: 720, mime_type: "video/mp4" },
      { url: "https://cdn.example.com/master.m3u8", height: 1080, mime_type: "application/vnd.apple.mpegurl" },
    ],
  });
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]);
  const out = decryptAes256Gcm(new Uint8Array(key), new Uint8Array(iv), new Uint8Array(enc));
  assert.ok(out);
  assert.equal(Buffer.from(out).toString("utf8"), plain);

  // Tampered tag must fail closed
  const tampered = new Uint8Array(enc);
  tampered[tampered.length - 1] ^= 0xff;
  assert.equal(decryptAes256Gcm(new Uint8Array(key), new Uint8Array(iv), tampered), null);
});

test("decryptBysePlaybackPayload selects best HLS stream from 16-byte key_parts", () => {
  const p1 = crypto.randomBytes(16);
  const p2 = crypto.randomBytes(16);
  const key = Buffer.concat([p1, p2]);
  const iv = crypto.randomBytes(12);
  const plain = JSON.stringify({
    sources: [
      { url: "https://cdn.example.com/low.mp4", height: 480, mime_type: "video/mp4" },
      { url: "https://cdn.example.com/master.m3u8", height: 1080, mime_type: "application/vnd.apple.mpegurl" },
    ],
  });
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]);

  const b64u = (b) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const out = decryptBysePlaybackPayload({
    algorithm: "AES-256-GCM",
    iv: b64u(iv),
    payload: b64u(enc),
    key_parts: [b64u(crypto.randomBytes(24)), b64u(p1), b64u(crypto.randomBytes(24)), b64u(p2)],
  });
  assert.deepEqual(out, {
    url: "https://cdn.example.com/master.m3u8",
    type: "hls",
  });
});
