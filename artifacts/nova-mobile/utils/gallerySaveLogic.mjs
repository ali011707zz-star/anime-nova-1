/**
 * gallerySaveLogic.mjs — pure decision logic for saving a downloaded video
 * to the device gallery / a user-chosen folder (SAF).
 *
 * Why this exists (verified against the installed native code):
 * - expo-media-library@17.0.6 createAssetAsync copies with a SINGLE
 *   FileChannel.transferTo(0, size, out) and rejects when the transferred
 *   count differs, which commonly fails above ~2 GiB.
 * - expo-file-system@18.0.12 copyAsync does NOT support a SAF (content://)
 *   destination: the file branch resolves the destination with Uri.toFile(),
 *   i.e. it treats the content URI path as a plain filesystem path.
 *   writeAsStringAsync does open a SAF output stream, but it takes the whole
 *   contents as one string and truncates, so SAF export is only safe for
 *   modest files held in memory as base64. It is NOT a streaming copy and
 *   must never be presented as a fix for large films.
 * - Anime Nova's published APK blocks WRITE_EXTERNAL_STORAGE, so on
 *   Android <= 12 (API <= 32) the media-library write permission can never
 *   be granted there; SAF needs no storage permission at all.
 */

export const GIB = 1024 * 1024 * 1024;
/** Gallery copy is expected to fail at/above this size (single transferTo). */
export const GALLERY_SAFE_MAX_BYTES = 2 * GIB - 64 * 1024 * 1024;
/** SAF export loads the file as one base64 string; keep it modest. */
export const SAF_MEMORY_MAX_BYTES = 64 * 1024 * 1024;
/** Android 13 = API 33; <= 32 needs the legacy storage write permission. */
export const LEGACY_STORAGE_MAX_API = 32;

const MIME_BY_EXT = {
  ".mp4": "video/mp4",
  ".m4v": "video/x-m4v",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".webm": "video/webm",
  ".ts": "video/mp2t",
  ".avi": "video/x-msvideo",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".m3u": "audio/x-mpegurl",
};

export function extensionOf(pathOrUri) {
  const clean = String(pathOrUri || "").split(/[?#]/)[0];
  const name = clean.slice(clean.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  return name.slice(dot).toLowerCase();
}

export function isPlaylistPath(pathOrUri) {
  const ext = extensionOf(pathOrUri);
  return ext === ".m3u8" || ext === ".m3u";
}

export function mimeForExtension(ext) {
  return MIME_BY_EXT[String(ext || "").toLowerCase()] || "video/mp4";
}

function asciiAt(bytes, start, end) {
  let out = "";
  for (let i = start; i < Math.min(bytes.length, end); i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/**
 * Detect the real container from the first bytes so a Matroska file stored
 * as ".mp4" is exported as ".mkv" (destination name only; the downloaded
 * file itself is never renamed). Returns null when unsure.
 */
export function containerExtensionFromHead(headBytes, fallbackExt = "") {
  const fallback = String(fallbackExt || "").toLowerCase();
  if (!headBytes || headBytes.length < 4) return fallback || null;
  const b = headBytes;
  // Matroska / WebM EBML header
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    return fallback === ".webm" ? ".webm" : ".mkv";
  }
  // MPEG-TS sync bytes every 188 bytes
  if (b[0] === 0x47 && (b.length < 189 || b[188] === 0x47)) return ".ts";
  // ISO-BMFF (mp4/mov/m4v)
  if (b.length >= 12) {
    const box = asciiAt(b, 4, 8);
    if (["ftyp", "styp", "moov", "mdat", "wide", "free", "moof"].includes(box)) {
      const brand = asciiAt(b, 8, 12);
      if (brand.startsWith("qt")) return ".mov";
      if (fallback === ".m4v") return ".m4v";
      return ".mp4";
    }
  }
  // AVI RIFF
  if (asciiAt(b, 0, 4) === "RIFF" && asciiAt(b, 8, 12) === "AVI ") return ".avi";
  // HLS playlist text
  if (asciiAt(b, 0, 7) === "#EXTM3U") return ".m3u8";
  return fallback || null;
}

export function formatBytesAr(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return "0 بايت";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} كيلوبايت`;
  if (n < GIB) return `${(n / (1024 * 1024)).toFixed(1)} ميجابايت`;
  return `${(n / GIB).toFixed(2)} جيجابايت`;
}

/** Coarse size bucket for privacy-safe error logging (no exact size). */
export function sizeBucket(bytes) {
  const n = Number(bytes) || 0;
  if (n < 100 * 1024 * 1024) return "lt100mb";
  if (n < 500 * 1024 * 1024) return "100-500mb";
  if (n < GIB) return "500mb-1gb";
  if (n < GALLERY_SAFE_MAX_BYTES) return "1-1.9gb";
  return "gte1.9gb";
}

/**
 * Unique, sanitized export base name (no extension). Keeps Arabic letters,
 * strips path separators and characters Android filesystems reject, and
 * appends episode + a uniqueness suffix so repeated exports never collide
 * with a generic repeated name.
 */
export function sanitizeExportBaseName(title, ep, uniqueSuffix) {
  const cleaned = String(title || "")
    .normalize("NFKC")
    .replace(/[\/\\:*?"<>|\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .slice(0, 70)
    .trim();
  const base = cleaned || "فيديو محمّل";
  const epPart = Number.isFinite(Number(ep)) && Number(ep) > 0 ? ` - حلقة ${Number(ep)}` : "";
  const suffix = String(uniqueSuffix || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 16);
  return suffix ? `${base}${epPart} (${suffix})` : `${base}${epPart}`;
}

/**
 * Decide how to save. Returns one of:
 *  { action: "gallery" | "saf" | "blocked", code, ext, mime, messageAr }
 * `legacyStorageBlocked` is true when the APK blocks
 * WRITE_EXTERNAL_STORAGE (Anime Nova), making gallery saves impossible on
 * Android <= 12 regardless of the permission prompt result.
 */
export function planGallerySave({
  platform = "android",
  androidApiLevel = null,
  sizeBytes = 0,
  localPath = "",
  headBytes = null,
  freeBytes = null,
  legacyStorageBlocked = false,
} = {}) {
  const sourceExt = extensionOf(localPath);
  const detectedExt = containerExtensionFromHead(headBytes, sourceExt);
  const ext = detectedExt || sourceExt || ".mp4";
  const mime = mimeForExtension(ext);
  const base = { ext, mime, sourceExt };

  if (isPlaylistPath(localPath) || ext === ".m3u8" || ext === ".m3u") {
    return {
      ...base,
      action: "blocked",
      code: "playlist",
      messageAr:
        "هذا التنزيل قائمة تشغيل (m3u8) وليس ملف فيديو واحدًا، فلا يمكن حفظه في المعرض. شغّله من داخل التطبيق، أو احذفه وأعد تنزيله إن توفرت نسخة ملف واحد.",
    };
  }

  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return {
      ...base,
      action: "blocked",
      code: "missing",
      messageAr: "ملف الفيديو غير مكتمل أو لم يعد موجودًا على الجهاز. أعد تنزيله ثم حاول الحفظ.",
    };
  }

  // A second full copy is written; refuse early with exact numbers when the
  // free space is known. Unknown free space never blocks the attempt.
  if (freeBytes != null && Number.isFinite(freeBytes) && freeBytes < sizeBytes) {
    return {
      ...base,
      action: "blocked",
      code: "space",
      messageAr: `لا توجد مساحة كافية للحفظ: يحتاج الحفظ نسخة ثانية بحجم ${formatBytesAr(sizeBytes)}، والمتاح على الجهاز ${formatBytesAr(freeBytes)} فقط. حرّر مساحة ثم حاول مرة أخرى.`,
    };
  }

  const api = Number(androidApiLevel);
  const legacyAndroid = platform === "android" && Number.isFinite(api) && api <= LEGACY_STORAGE_MAX_API;
  const safPossible = platform === "android" && sizeBytes <= SAF_MEMORY_MAX_BYTES;

  if (legacyAndroid && legacyStorageBlocked) {
    if (safPossible) {
      return { ...base, action: "saf", code: "legacy_android", messageAr: null };
    }
    return {
      ...base,
      action: "blocked",
      code: "legacy_android_large",
      messageAr:
        "على إصدار أندرويد في جهازك (12 أو أقدم) لا يستطيع هذا الإصدار من التطبيق الكتابة في المعرض مباشرة، والملف أكبر من أن يُصدَّر بأمان عبر اختيار مجلد. يبقى الفيديو متاحًا للمشاهدة داخل التطبيق، والحل الكامل يأتي مع تحديث التطبيق القادم (APK).",
    };
  }

  if (sizeBytes >= GALLERY_SAFE_MAX_BYTES) {
    // SAF here would load >1.9 GiB as one base64 string: never attempt it.
    return {
      ...base,
      action: "blocked",
      code: "too_large",
      messageAr: `حجم هذا الفيديو ${formatBytesAr(sizeBytes)}، وحفظ ملف بهذا الحجم في المعرض يفشل حاليًا بسبب حدّ في مكتبة الحفظ (نحو 2 جيجابايت). يبقى الفيديو متاحًا للمشاهدة داخل التطبيق، والحل الكامل يأتي مع تحديث التطبيق القادم (APK). إن توفرت جودة أصغر حجمًا فتنزيلها وحفظها يعمل عادة.`,
    };
  }

  // .ts/.mkv often never appear in gallery apps; a chosen folder with the
  // correct extension/MIME is more reliable when the file is small enough.
  if ((ext === ".ts" || ext === ".mkv") && safPossible) {
    return { ...base, action: "saf", code: "container_folder", messageAr: null };
  }

  return { ...base, action: "gallery", code: "ok", messageAr: null };
}

/**
 * Native exporter route. MediaStore insert into Movies/<album> needs no
 * storage permission on Android 10+ (API 29+), including Android 11/12
 * where the legacy media-library path is blocked, and it streams any
 * size/container. The SAF folder picker is only the fallback there:
 * routing .ts/.mkv to SAF first failed on a real Android 14 device
 * (1.04 GiB .ts, stage=native_export code=unknown, 2026-12-16) while
 * the MediaStore path was never tried.
 */
export function nativeExportRoute({ androidApiLevel = null } = {}) {
  const api = Number(androidApiLevel);
  return Number.isFinite(api) && api >= 29 ? "gallery_first" : "saf_first";
}

const NATIVE_ERROR_TOKENS = [
  "source_missing",
  "saf_create_failed",
  "saf_open_failed",
  "saf_copy_failed",
  "mediastore_insert_failed",
  "mediastore_open_failed",
  "mediastore_copy_failed",
  "gallery_export_needs_android10",
  "copy_incomplete",
];

/** Privacy-safe native error token for logging (never a path or title). */
export function nativeErrorDetail(rawMessage) {
  const msg = String(rawMessage || "");
  for (const token of NATIVE_ERROR_TOKENS) {
    if (msg.includes(token)) {
      const cls = msg.match(new RegExp(token + ":([A-Za-z0-9_]+)"));
      return cls ? `${token}:${cls[1]}` : token;
    }
  }
  const cls = msg.match(/([A-Za-z]+(?:Exception|Error))(?::|\b)/);
  return cls ? cls[1] : "unclassified";
}

/** Whether a gallery save needs a renamed temp copy first. */
export function needsRenamedTempCopy(plan) {
  return Boolean(plan && plan.sourceExt && plan.ext && plan.sourceExt !== plan.ext);
}

/**
 * Map a raw native/library failure to a classified Arabic message.
 * The raw English message is never shown on its own.
 */
export function classifyGalleryError(rawMessage, { sizeBytes = 0, ext = "" } = {}) {
  const msg = String(rawMessage || "");
  const lower = msg.toLowerCase();

  if (lower.includes("source_missing")) {
    return { code: "missing", messageAr: "ملف الفيديو غير مكتمل أو لم يعد موجودًا على الجهاز. أعد تنزيله ثم حاول الحفظ." };
  }
  if (lower.includes("copy_incomplete") || lower.includes("_copy_failed")) {
    return {
      code: "incomplete",
      messageAr: `لم يكتمل نسخ الفيديو (${formatBytesAr(sizeBytes)})، فحذفنا النسخة الناقصة. تحقق من المساحة الحرة ثم حاول مرة أخرى، وإن تكرر الخطأ جرّب مجلدًا آخر.`,
    };
  }
  if (lower.includes("saf_create_failed") || lower.includes("saf_open_failed")) {
    return {
      code: "folder",
      messageAr: "تعذّر إنشاء الملف في المجلد الذي اخترته. جرّب مجلدًا آخر مثل Movies أو Download ثم حاول مرة أخرى.",
    };
  }
  if (lower.includes("mediastore_") || lower.includes("gallery_export_needs_android10")) {
    return {
      code: "gallery",
      messageAr: "رفض معرض الجهاز إنشاء نسخة الفيديو. حاول مرة أخرى واختر مجلدًا بنفسك إن ظهر خيار اختيار المجلد.",
    };
  }

  if (/cancel|user.*(dismiss|abort)|aborted/.test(lower)) {
    return { code: "cancelled", messageAr: "أُلغي الحفظ. لم يُنسخ أي ملف، وبقي الفيديو داخل التطبيق كما هو." };
  }
  if (/permission|media_library|write_external|read_external|security|not allowed|denied/.test(lower)) {
    return {
      code: "permission",
      messageAr:
        "رفض النظام إذن الحفظ في المعرض. افتح إعدادات الهاتف > التطبيقات > هذا التطبيق > الأذونات واسمح بالصور والفيديوهات، ثم حاول مرة أخرى.",
    };
  }
  if (/no space|enospc|not enough space|insufficient.*(space|storage)|storage.*full/.test(lower)) {
    return {
      code: "space",
      messageAr: `لا توجد مساحة كافية على الجهاز لنسخ هذا الفيديو (${formatBytesAr(sizeBytes)}). حرّر مساحة تعادل حجم الملف على الأقل ثم حاول مرة أخرى.`,
    };
  }
  if (/not found|no such file|does not exist|enoent/.test(lower)) {
    return {
      code: "missing",
      messageAr: "ملف الفيديو غير مكتمل أو لم يعد موجودًا على الجهاز. أعد تنزيله ثم حاول الحفظ.",
    };
  }
  if (sizeBytes >= GALLERY_SAFE_MAX_BYTES || /transfer|too large|file too big/.test(lower)) {
    return {
      code: "too_large",
      messageAr: `تعذّر حفظ هذا الفيديو (${formatBytesAr(sizeBytes)}) في المعرض بسبب حدّ حجم مكتبة الحفظ (نحو 2 جيجابايت). يبقى متاحًا داخل التطبيق، والحل الكامل يأتي مع تحديث التطبيق القادم (APK).`,
    };
  }
  if (/mime|extension|file type|could not guess|unsupported/.test(lower)) {
    return {
      code: "format",
      messageAr: `صيغة هذا الملف (${ext || "غير معروفة"}) غير مدعومة في معرض الجهاز. يبقى الفيديو متاحًا للمشاهدة داخل التطبيق.`,
    };
  }
  return {
    code: "unknown",
    messageAr:
      "تعذّر الحفظ في المعرض لسبب غير متوقع. تحقق من وجود مساحة كافية، وأغلق التطبيق وافتحه ثم حاول مرة أخرى. إن تكرر الخطأ أخبرنا بإصدار أندرويد وحجم الملف.",
  };
}
