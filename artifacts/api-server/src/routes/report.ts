import { Router, type Request } from "express";
import { sbInsert, sbSelect } from "../lib/supabaseClient.js";
import { getEnvOrDb } from "../lib/dbConfig.js";
import { getEmailUser } from "../auth/emailAuth.js";
import { checkRateLimit, getMobileUserId } from "../lib/security.js";

const router = Router();

const getBotToken = async () => getEnvOrDb("TELEGRAM_BOT_TOKEN", "telegram_bot_token");
const getChatId   = async () => process.env.TELEGRAM_CHAT_ID || await getEnvOrDb("TELEGRAM_CHAT_ID", "telegram_chat_id");

router.post("/api/report", async (req, res) => {
  // Rate limit: 5 تقارير/دقيقة لكل IP
  const ip =
    (req.headers["x-forwarded-for"] as string)?.split(",")[0].trim() ||
    req.socket.remoteAddress || "unknown";
  if (!checkRateLimit(`report:${ip}`, 5, 60_000)) {
    res.status(429).json({ ok: false, error: "طلبات كثيرة جداً، انتظر قليلاً" });
    return;
  }

  const {
    message: rawMessage,
    type,
    page: rawPage,
    userDisplayName: rawDisplayName,
    appVersion: rawAppVersion,
    versionCode: rawVersionCode,
    otaUpdateId: rawOtaUpdateId,
    deviceModel: rawDeviceModel,
    platform: rawPlatform,
  } = req.body as {
    message?: string;
    type?: string;
    page?: string;
    userDisplayName?: string;
    appVersion?: string;
    versionCode?: number;
    otaUpdateId?: string;
    deviceModel?: string;
    platform?: string;
  };
  const cleanField = (v: unknown, max: number) =>
    typeof v === "string" ? v.replace(/[*_`\[\]]/g, "").trim().slice(0, max) : "";
  const appVersion = cleanField(rawAppVersion, 24);
  const versionCode = Number.isSafeInteger(rawVersionCode) && Number(rawVersionCode) > 0
    ? String(rawVersionCode) : "";
  const otaUpdateId = cleanField(rawOtaUpdateId, 64);
  const deviceModel = cleanField(rawDeviceModel, 80);
  const platform = cleanField(rawPlatform, 40);
  const deviceLine = [
    appVersion ? `v${appVersion}${versionCode ? ` (${versionCode})` : ""}` : "",
    deviceModel,
    platform,
    otaUpdateId ? `OTA ${otaUpdateId.slice(0, 8)}` : "",
  ].filter(Boolean).join(" · ");

  const message = typeof rawMessage === "string" ? rawMessage.trim().slice(0, 4000) : "";
  const page = typeof rawPage === "string" ? rawPage.trim().slice(0, 500) : "";
  const userDisplayName = typeof rawDisplayName === "string"
    ? rawDisplayName.trim().slice(0, 120)
    : "";

  if (!message) {
    res.status(400).json({ ok: false, error: "الرسالة فارغة" });
    return;
  }

  // ── 1. حفظ في Supabase (اختياري — لا يوقف العملية إن فشل) ──────────────────
  try {
    await sbInsert("reports", {
      type:              type || "other",
      message,
      page:              [page, deviceLine].filter(Boolean).join(" · ").slice(0, 500) || null,
      user_display_name: userDisplayName || null,
    });
  } catch (dbErr) {
    console.warn("[report] Supabase unavailable — continuing without DB save:", (dbErr as Error)?.message);
    // لا نوقف العملية — يكفي إرسال Telegram
  }

  // ── 2. إرسال Telegram اختياري ─────────────────────────────────────────────
  const botToken = await getBotToken();
  const chatId   = await getChatId();
  if (botToken && chatId) {
    const typeLabel: Record<string, string> = {
      bug:        "🐛 خلل تقني",
      suggestion: "💡 اقتراح",
      content:    "🎬 محتوى مفقود",
      other:      "💬 أخرى",
    };

    const lines: string[] = [
      `📨 *رسالة جديدة من Anime NOVA*`,
      ``,
      `📋 *النوع:* ${typeLabel[type || "other"] ?? "💬 أخرى"}`,
      userDisplayName ? `👤 *المرسل:* ${userDisplayName}` : "",
      page           ? `📍 *الصفحة:* ${page}` : "",
      deviceLine     ? `📱 *الإصدار والجهاز:* ${deviceLine}` : "",
      ``,
      `📝 *الرسالة:*`,
      message,
      ``,
      `🕐 ${new Date().toLocaleString("ar-SA", { timeZone: "Asia/Riyadh" })}`,
    ].filter(l => l !== "");

    fetch(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id:    chatId,
          text:       lines.join("\n"),
          parse_mode: "Markdown",
        }),
        signal: AbortSignal.timeout(8_000),
      }
    ).catch(err => console.warn("[report] Telegram send failed (non-fatal):", err));
  }

  res.json({ ok: true });
});

// ── قراءة التقارير (أدمن فقط) ────────────────────────────────────────────────
router.get("/api/report/list", async (req: Request, res) => {
  const eu = await getEmailUser(req);
  if (eu?.plan !== "admin") {
    res.status(401).json({ ok: false, error: "غير مصرّح — مطلوب صلاحيات المدير" });
    return;
  }
  try {
    const rows = await sbSelect("reports", { order: "created_at.desc" }, { limit: 100 });
    res.json({ ok: true, reports: rows });
  } catch (err) {
    console.error("[report] list error:", err);
    res.status(500).json({ ok: false, error: "فشل جلب التقارير" });
  }
});


// ── طلب إضافة أنمي أو كرتون أو مانجا ────────────────────────────────────────
router.post("/api/report/request", async (req, res) => {
  const ip =
    (req.headers["x-forwarded-for"] as string)?.split(",")[0].trim() ||
    req.socket.remoteAddress || "unknown";
  const authUid = getMobileUserId(req) || (req.session as any)?.userId || (req.session as any)?.emailUserId || null;
  const rateKey = authUid ? `content_req:u:${authUid}` : `content_req:ip:${ip}`;

  // حد أقصى طلبان كل 12 ساعة لمنع الإزعاج مع إتاحة تصحيح الخطأ
  if (!checkRateLimit(rateKey, 2, 12 * 60 * 60 * 1000)) {
    res.status(429).json({
      ok: false,
      error: "لقد أرسلت طلباتك المسموحة حالياً. يمكنك إرسال طلب جديد بعد 12 ساعة.",
    });
    return;
  }

  const body = (req.body || {}) as {
    title?: string;
    category?: string;
    note?: string;
    userDisplayName?: string;
  };

  const title = typeof body.title === "string" ? body.title.trim().slice(0, 180) : "";
  const category = typeof body.category === "string" ? body.category.trim() : "anime_sub";
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
  const userDisplayName = typeof body.userDisplayName === "string" ? body.userDisplayName.trim().slice(0, 120) : "";

  if (title.length < 2) {
    res.status(400).json({ ok: false, error: "يرجى كتابة اسم الأنمي أو الكرتون بشكل واضح" });
    return;
  }

  const categoryLabels: Record<string, string> = {
    anime_sub: "🇯🇵 أنمي مترجم",
    anime_dub: "🎙️ أنمي مدبلج",
    cartoon:   "🎬 كرتون / أنيميشن",
    manga:     "📖 مانجا / مانهوا",
  };
  const catLabel = categoryLabels[category] || categoryLabels.anime_sub;
  const composedMsg = `[${catLabel}] ${title}${note ? ` — ملاحظة: ${note}` : ""}`;

  try {
    await sbInsert("reports", {
      type:              "content",
      message:           composedMsg,
      page:              `content_request:${category}`,
      user_display_name: userDisplayName || null,
    });
  } catch (dbErr) {
    console.warn("[report/request] Supabase save skipped:", (dbErr as Error)?.message);
  }

  const botToken = await getBotToken();
  const chatId   = await getChatId();
  if (botToken && chatId) {
    const safeText = (s: string) => s.replace(/[*_`\[\]]/g, "");
    const lines = [
      "🎬 *طلب عمل جديد — Anime NOVA*",
      "",
      `📂 *التصنيف:* ${catLabel}`,
      `🏷️ *الاسم:* ${safeText(title)}`,
      userDisplayName ? `👤 *المستخدم:* ${safeText(userDisplayName)}` : "",
      note ? `📝 *ملاحظة:* ${safeText(note)}` : "",
      "",
      `🕐 ${new Date().toLocaleString("ar-SA", { timeZone: "Asia/Riyadh" })}`,
    ].filter(Boolean);

    fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: lines.join("\n"),
        parse_mode: "Markdown",
      }),
      signal: AbortSignal.timeout(8_000),
    }).catch((err) => console.warn("[report/request] Telegram send failed:", err));
  }

  res.json({ ok: true });
});

export default router;
