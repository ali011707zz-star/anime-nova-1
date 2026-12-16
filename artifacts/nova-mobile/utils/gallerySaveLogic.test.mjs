import test from "node:test";
import assert from "node:assert/strict";
import {
  GIB,
  SAF_MEMORY_MAX_BYTES,
  classifyGalleryError,
  containerExtensionFromHead,
  isPlaylistPath,
  nativeErrorDetail,
  nativeExportRoute,
  needsRenamedTempCopy,
  planGallerySave,
  sanitizeExportBaseName,
  sizeBucket,
} from "./gallerySaveLogic.mjs";

const MB = 1024 * 1024;

function mp4Head() {
  const b = new Uint8Array(64);
  b.set([0, 0, 0, 0x18], 0);
  b.set([... "ftypisom"].map((c) => c.charCodeAt(0)), 4);
  return b;
}
function mkvHead() {
  const b = new Uint8Array(64);
  b.set([0x1a, 0x45, 0xdf, 0xa3], 0);
  return b;
}
function tsHead() {
  const b = new Uint8Array(188 * 2);
  b[0] = 0x47;
  b[188] = 0x47;
  return b;
}

test("Android 12 with blocked legacy storage uses SAF for a small file", () => {
  const plan = planGallerySave({
    androidApiLevel: 32, sizeBytes: 40 * MB, localPath: "file:///d/ep.mp4",
    headBytes: mp4Head(), freeBytes: 5 * GIB, legacyStorageBlocked: true,
  });
  assert.equal(plan.action, "saf");
  assert.equal(plan.code, "legacy_android");
});

test("Android 12 with blocked legacy storage blocks a large file honestly", () => {
  const plan = planGallerySave({
    androidApiLevel: 31, sizeBytes: 800 * MB, localPath: "file:///d/ep.mp4",
    headBytes: mp4Head(), freeBytes: 5 * GIB, legacyStorageBlocked: true,
  });
  assert.equal(plan.action, "blocked");
  assert.equal(plan.code, "legacy_android_large");
  assert.match(plan.messageAr, /APK/);
});

test("Android 12 without blocked legacy storage (Nova Film) uses gallery", () => {
  const plan = planGallerySave({
    androidApiLevel: 32, sizeBytes: 800 * MB, localPath: "file:///d/film.mp4",
    headBytes: mp4Head(), freeBytes: 5 * GIB, legacyStorageBlocked: false,
  });
  assert.equal(plan.action, "gallery");
});

test("Android 13 uses gallery for a normal film", () => {
  const plan = planGallerySave({
    androidApiLevel: 33, sizeBytes: 900 * MB, localPath: "file:///d/film.mp4",
    headBytes: mp4Head(), freeBytes: 5 * GIB, legacyStorageBlocked: true,
  });
  assert.equal(plan.action, "gallery");
});

test("1.9 GiB still attempts gallery, 2.1 GiB is blocked as too large", () => {
  const ok = planGallerySave({
    androidApiLevel: 34, sizeBytes: Math.floor(1.9 * GIB), localPath: "file:///d/f.mp4",
    headBytes: mp4Head(), freeBytes: 10 * GIB, legacyStorageBlocked: true,
  });
  assert.equal(ok.action, "gallery");
  const big = planGallerySave({
    androidApiLevel: 34, sizeBytes: Math.floor(2.1 * GIB), localPath: "file:///d/f.mp4",
    headBytes: mp4Head(), freeBytes: 10 * GIB, legacyStorageBlocked: true,
  });
  assert.equal(big.action, "blocked");
  assert.equal(big.code, "too_large");
  assert.match(big.messageAr, /2 جيجابايت/);
});

test("insufficient free space blocks with required and available sizes", () => {
  const plan = planGallerySave({
    androidApiLevel: 34, sizeBytes: 900 * MB, localPath: "file:///d/f.mp4",
    headBytes: mp4Head(), freeBytes: 100 * MB, legacyStorageBlocked: true,
  });
  assert.equal(plan.action, "blocked");
  assert.equal(plan.code, "space");
  assert.match(plan.messageAr, /ميجابايت/);
});

test("unknown free space never blocks", () => {
  const plan = planGallerySave({
    androidApiLevel: 34, sizeBytes: 900 * MB, localPath: "file:///d/f.mp4",
    headBytes: mp4Head(), freeBytes: null, legacyStorageBlocked: true,
  });
  assert.equal(plan.action, "gallery");
});

test("m3u8 playlist is excluded from gallery save", () => {
  assert.equal(isPlaylistPath("file:///d/abc/index.m3u8"), true);
  const plan = planGallerySave({
    androidApiLevel: 34, sizeBytes: 5 * MB, localPath: "file:///d/abc/index.m3u8",
    freeBytes: 5 * GIB, legacyStorageBlocked: true,
  });
  assert.equal(plan.action, "blocked");
  assert.equal(plan.code, "playlist");
});

test("container detection: mp4, mkv disguised as mp4, ts", () => {
  assert.equal(containerExtensionFromHead(mp4Head(), ".mp4"), ".mp4");
  assert.equal(containerExtensionFromHead(mkvHead(), ".mp4"), ".mkv");
  assert.equal(containerExtensionFromHead(tsHead(), ".mp4"), ".ts");
  const plan = planGallerySave({
    androidApiLevel: 34, sizeBytes: 900 * MB, localPath: "file:///d/f.mp4",
    headBytes: mkvHead(), freeBytes: 5 * GIB, legacyStorageBlocked: true,
  });
  assert.equal(plan.ext, ".mkv");
  assert.equal(plan.mime, "video/x-matroska");
  assert.equal(needsRenamedTempCopy(plan), true);
});

test("small ts/mkv go to a chosen folder with correct MIME", () => {
  const ts = planGallerySave({
    androidApiLevel: 34, sizeBytes: 30 * MB, localPath: "file:///d/ep.ts",
    headBytes: tsHead(), freeBytes: 5 * GIB, legacyStorageBlocked: true,
  });
  assert.equal(ts.action, "saf");
  assert.equal(ts.mime, "video/mp2t");
  const mkv = planGallerySave({
    androidApiLevel: 34, sizeBytes: 30 * MB, localPath: "file:///d/ep.mkv",
    headBytes: mkvHead(), freeBytes: 5 * GIB, legacyStorageBlocked: true,
  });
  assert.equal(mkv.action, "saf");
  assert.equal(mkv.mime, "video/x-matroska");
});

test("SAF memory cap boundary", () => {
  const atCap = planGallerySave({
    androidApiLevel: 32, sizeBytes: SAF_MEMORY_MAX_BYTES, localPath: "file:///d/ep.mp4",
    headBytes: mp4Head(), freeBytes: 5 * GIB, legacyStorageBlocked: true,
  });
  assert.equal(atCap.action, "saf");
  const overCap = planGallerySave({
    androidApiLevel: 32, sizeBytes: SAF_MEMORY_MAX_BYTES + 1, localPath: "file:///d/ep.mp4",
    headBytes: mp4Head(), freeBytes: 5 * GIB, legacyStorageBlocked: true,
  });
  assert.equal(overCap.action, "blocked");
});

test("Arabic title with symbols sanitizes to a unique safe name", () => {
  const name = sanitizeExportBaseName('فيلم: "الأسطورة" / الجزء|الأول؟', 3, "abc123");
  assert.ok(!/[\/\\:*?"<>|]/.test(name));
  assert.match(name, /فيلم/);
  assert.match(name, /حلقة 3/);
  assert.match(name, /abc123/);
  assert.equal(sanitizeExportBaseName("", 0, ""), "فيديو محمّل");
  assert.ok(sanitizeExportBaseName("أ".repeat(200), 1, "x").length <= 95);
});

test("error classification is Arabic and categorized", () => {
  assert.equal(classifyGalleryError("Missing MEDIA_LIBRARY write permission").code, "permission");
  assert.equal(classifyGalleryError("Could not save file Not enough space.").code, "space");
  assert.equal(classifyGalleryError("ENOENT: no such file").code, "missing");
  assert.equal(classifyGalleryError("Could not guess file type.").code, "format");
  assert.equal(classifyGalleryError("User cancelled the picker").code, "cancelled");
  const unknown = classifyGalleryError("Something exploded internally");
  assert.equal(unknown.code, "unknown");
  assert.ok(!/exploded/.test(unknown.messageAr));
  assert.equal(
    classifyGalleryError("Unable to copy file into external storage.", { sizeBytes: 2.1 * GIB }).code,
    "too_large",
  );
});

test("size buckets are coarse", () => {
  assert.equal(sizeBucket(10 * MB), "lt100mb");
  assert.equal(sizeBucket(2.1 * GIB), "gte1.9gb");
});

test("native exporter tries MediaStore first on Android 10+, SAF only below", () => {
  assert.equal(nativeExportRoute({ androidApiLevel: 34 }), "gallery_first");
  assert.equal(nativeExportRoute({ androidApiLevel: 31 }), "gallery_first");
  assert.equal(nativeExportRoute({ androidApiLevel: 29 }), "gallery_first");
  assert.equal(nativeExportRoute({ androidApiLevel: 28 }), "saf_first");
  assert.equal(nativeExportRoute({ androidApiLevel: null }), "saf_first");
});

test("native exporter error codes classify and log safely", () => {
  const wrap = (code) => `Calling the 'exportMediaToSafTree' function has failed\nCaused by: java.io.IOException: ${code}`;
  assert.equal(classifyGalleryError(wrap("saf_create_failed:IllegalArgumentException")).code, "folder");
  assert.equal(classifyGalleryError(wrap("mediastore_insert_failed")).code, "gallery");
  assert.equal(classifyGalleryError(wrap("source_missing")).code, "missing");
  assert.equal(classifyGalleryError(wrap("copy_incomplete"), { sizeBytes: 900 * MB }).code, "incomplete");
  assert.equal(nativeErrorDetail(wrap("saf_create_failed:IllegalArgumentException")), "saf_create_failed:IllegalArgumentException");
  assert.equal(nativeErrorDetail("java.lang.SecurityException: Permission Denial: writing x"), "SecurityException");
  assert.equal(nativeErrorDetail("something odd"), "unclassified");
});
