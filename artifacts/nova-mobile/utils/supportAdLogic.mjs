export const SUPPORT_AD_COUNT_STORAGE_KEY = "nova-support-ad-views-count-v1";
export const SUPPORT_AD_COOLDOWN_MS = 10_000;

export function parseSupportAdCount(raw) {
  const n = Number.parseInt(String(raw ?? "0"), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function canTriggerSupportAd({
  inFlight = false,
  lastCompletedAt = 0,
  now = Date.now(),
  cooldownMs = SUPPORT_AD_COOLDOWN_MS,
} = {}) {
  if (inFlight) return { ok: false, waitSec: 0 };
  const last = Number(lastCompletedAt) || 0;
  if (last > 0 && now >= last && now - last < cooldownMs) {
    const waitSec = Math.max(1, Math.ceil((cooldownMs - (now - last)) / 1000));
    return { ok: false, waitSec };
  }
  return { ok: true, waitSec: 0 };
}

export function formatSupportAdResultMessage(status) {
  switch (status) {
    case "rewarded":
      return "شكراً جزيلاً لدعمك تطبيق Anime NOVA! ❤️";
    case "closed_early":
      return "تم إغلاق الإعلان قبل اكتماله — لم يُحتسب الدعم هذه المرة.";
    case "no_fill":
      return "لا يتوفر إعلان متاح حالياً لمنطقتك، جرّب مجدداً بعد قليل.";
    case "timeout":
      return "استغرق تحميل الإعلان وقتاً طويلاً، تحقق من الإنترنت وجرّب مجدداً.";
    case "init_failed":
      return "تعذر الاتصال بخدمة الإعلانات حالياً، جرّب مجدداً لاحقاً.";
    case "unsupported":
      return "خيار دعم التطبيق بالإعلان متاح حالياً على هواتف أندرويد فقط.";
    default:
      return "تعذر عرض الإعلان حالياً، جرّب مجدداً بعد قليل.";
  }
}
