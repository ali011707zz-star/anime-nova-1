import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { decryptAes128CbcPkcs7, decryptCastlePayload, deriveCastleKey16 } from "./aes128Cbc.mjs";

test("decryptAes128CbcPkcs7 matches Node crypto AES-128-CBC on ASCII and Arabic UTF-8", () => {
  const key = crypto.randomBytes(16);
  const iv = crypto.randomBytes(16);
  const plain = JSON.stringify({ title: "فيلم إنسبشن", ok: true, id: 27205, list: [1, 2, 3, 4, 5] });
  const cipher = crypto.createCipheriv("aes-128-cbc", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);

  const dec = decryptAes128CbcPkcs7(new Uint8Array(enc), new Uint8Array(key), new Uint8Array(iv));
  assert.equal(Buffer.from(dec).toString("utf8"), plain);
});

test("decryptCastlePayload derives key with T!BgJB suffix and decrypts multi-block JSON", () => {
  const secKeyB64 = Buffer.from("castle1234", "utf8").toString("base64");
  const key16 = Buffer.from(deriveCastleKey16(secKeyB64));
  assert.equal(key16.toString("utf8"), "castle1234T!BgJB");

  const payload = JSON.stringify({ code: 200, data: { videoUrl: "https://img1.hscow.com/index.m3u8" } });
  const cipher = crypto.createCipheriv("aes-128-cbc", key16, key16);
  const encB64 = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]).toString("base64");

  assert.equal(decryptCastlePayload(encB64, secKeyB64), payload);
});

test("deriveCastleKey16 pads short keys with zeros and truncates long keys to 16 bytes", () => {
  const shortKey = deriveCastleKey16(Buffer.from("ab").toString("base64"));
  assert.equal(shortKey.length, 16);
  assert.equal(Buffer.from(shortKey.subarray(0, 8)).toString("utf8"), "abT!BgJB");
  assert.equal(shortKey[15], 0);

  const longKey = deriveCastleKey16(Buffer.from("0123456789abcdefXYZ").toString("base64"));
  assert.equal(Buffer.from(longKey).toString("utf8"), "0123456789abcdef");
});
