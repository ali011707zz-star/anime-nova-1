import type { Express, Request, Response } from "express";
import { scrypt, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { sendVerifyEmail, sendPasswordResetEmail } from "./emailService.js";
import { sbSelect, sbInsert, sbUpsert, sbDelete, sbPatch } from "../lib/supabaseClient.js";
import { persistAvatarToDiskIfDataUrl } from "../lib/avatarStorage.js";
import {
  getMobileUserId,
  getMobileUserAuth,
  getRequestAppScope,
  issueUserToken,
  checkRateLimit,
  getClientIp,
  isSafeImageDataUrl,
} from "../lib/security.js";
import { getUserEntitlement, setDbConfig } from "../lib/dbConfig.js";
import { authScopeFromRequest, usersTable, pendingTable, separatedMessage, type AppScope } from "../lib/accountScope.js";

const CODE_TTL_MS        = 10 * 60 * 1000;
const MAX_ATTEMPTS       = 5;
const RESEND_COOLDOWN_MS = 60 * 1000;

function generateCode(): string {
  return String(randomInt(100000, 1000000));
}

async function setPendingCode(email: string, code: string, type: "signup" | "reset", scope: AppScope = "anime"): Promise<void> {
  const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
  await sbUpsert(pendingTable(scope), {
    email,
    code,
    type,
    expires_at: expiresAt,
    attempts:   0,
    sent_at:    new Date().toISOString(),
  }, "email");
}

async function getPendingCode(email: string, scope: AppScope = "anime"): Promise<{ code: string; type: string; expiresAt: Date; attempts: number } | null> {
  const rows = await sbSelect(pendingTable(scope), { email: `eq.${email}` }, { limit: 1 });
  if (!rows.length) return null;
  const row = rows[0];
  return { code: row.code, type: row.type, expiresAt: new Date(row.expires_at), attempts: row.attempts };
}

async function incrementAttempts(email: string, scope: AppScope = "anime"): Promise<number> {
  const rows = await sbSelect(pendingTable(scope), { email: `eq.${email}` }, { limit: 1 });
  const current = rows[0]?.attempts ?? 0;
  const next = current + 1;
  await sbPatch(pendingTable(scope), { email: `eq.${email}` }, { attempts: next });
  return next;
}

async function deletePendingCode(email: string, scope: AppScope = "anime"): Promise<void> {
  await sbDelete(pendingTable(scope), { email: `eq.${email}` });
}

async function getSentAt(email: string, scope: AppScope = "anime"): Promise<Date | null> {
  const rows = await sbSelect(pendingTable(scope), { email: `eq.${email}` }, { limit: 1 });
  return rows[0]?.sent_at ? new Date(rows[0].sent_at) : null;
}

async function cleanupExpiredCodes(scope: AppScope = "anime"): Promise<void> {
  try {
    await sbDelete(pendingTable(scope), { expires_at: `lt.${new Date().toISOString()}` });
  } catch { /* silent */ }
}

const scryptAsync = promisify(scrypt);

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const buf  = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${buf.toString("hex")}.${salt}`;
}

async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    const [hashHex, salt] = hash.split(".");
    const buf     = (await scryptAsync(password, salt, 64)) as Buffer;
    const hashBuf = Buffer.from(hashHex, "hex");
    return timingSafeEqual(buf, hashBuf);
  } catch { return false; }
}

function sanitizeUsername(raw: string): string {
  return raw
    .replace(/^@/, "")
    .replace(/[^a-zA-Z0-9_.]/g, "")
    .slice(0, 20)
    .toLowerCase();
}

async function generateUniqueUsername(base: string, scope: AppScope = "anime"): Promise<string> {
  const clean = sanitizeUsername(base) || "user";
  const rows = await sbSelect(usersTable(scope), { username: `eq.${clean}` }, { limit: 1 });
  if (!rows.length) return clean;
  const suffix    = Math.floor(100 + Math.random() * 900);
  const candidate = `${clean.slice(0, 17)}${suffix}`;
  const rows2 = await sbSelect(usersTable(scope), { username: `eq.${candidate}` }, { limit: 1 });
  if (!rows2.length) return candidate;
  return `${clean.slice(0, 14)}${Date.now() % 10000}`;
}

function userPayload(u: any) {
  return {
    id:              u.id,
    email:           u.email,
    displayName:     u.display_name ?? u.displayName,
    username:        u.username,
    avatarColor:     u.avatar_color ?? u.avatarColor ?? 0,
    profileImageUrl: u.profile_image_custom ?? u.profileImageCustom ?? u.profile_image_url ?? u.profileImageUrl,
    authType:        "email" as const,
    createdAt:       u.created_at ?? u.createdAt,
    plan:            u.plan ?? "free",
    expiresAt:       u.expires_at ?? null,
  };
}

function authenticatedPayload(u: any, scope: AppScope = "anime") {
  return { ...userPayload(u), appScope: scope, authToken: issueUserToken(String(u.id), scope).token };
}

function sessionScope(req: Request): AppScope {
  const auth = getMobileUserAuth(req);
  if (auth) return auth.scope;
  const sess = (req.session as any)?.appScope;
  if (sess === "film" || sess === "anime") return sess;
  return getRequestAppScope(req);
}

export function registerEmailAuthRoutes(app: Express): void {

  app.post("/api/auth/send-verify-code", async (req: Request, res: Response) => {
    try {
      const ip = getClientIp(req);
      if (!checkRateLimit(`auth-code:${ip}`, 8, 15 * 60_000)) {
        return res.status(429).json({ error: "محاولات كثيرة، انتظر قليلاً ثم حاول مجدداً" });
      }
      const scope = authScopeFromRequest(req);
      await cleanupExpiredCodes(scope);
      const { email, type = "signup" } = req.body || {};
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email)))
        return res.status(400).json({ error: "بريد إلكتروني غير صالح" });

      const emailKey = String(email).toLowerCase().trim();

      const sentAt = await getSentAt(emailKey, scope);
      if (sentAt && Date.now() - sentAt.getTime() < RESEND_COOLDOWN_MS) {
        const wait = Math.ceil((RESEND_COOLDOWN_MS - (Date.now() - sentAt.getTime())) / 1000);
        return res.status(429).json({ error: `انتظر ${wait} ثانية قبل إعادة الإرسال` });
      }

      const existing = await sbSelect(usersTable(scope), { email: `eq.${emailKey}` }, { limit: 1 });

      if (type === "signup" && existing.length > 0)
        return res.status(409).json({ error: "هذا البريد الإلكتروني مسجّل مسبقاً" });
      if (type === "reset" && existing.length === 0)
        return res.status(404).json({ error: "لا يوجد حساب بهذا البريد الإلكتروني" });

      const code = generateCode();
      const result = type === "reset"
        ? await sendPasswordResetEmail(emailKey, code)
        : await sendVerifyEmail(emailKey, code);

      if (!result.ok) {
        console.error("[send-verify-code] email delivery failed:", result.error || "EMAIL_DELIVERY_FAILED");
        return res.status(502).json({
          error: "تعذر إرسال رسالة التحقق حالياً. حاول مرة أخرى لاحقاً.",
        });
      }

      // لا نحجز البريد لمدة دقيقة إذا فشل SMTP؛ احفظ الكود فقط بعد نجاح الإرسال.
      await setPendingCode(emailKey, code, type as "signup" | "reset", scope);

      // نُرجع devCode فقط في بيئة التطوير (NODE_ENV !== "production")
      // في الـ production لا يُرسَل الكود في الاستجابة أبداً لأسباب أمنية
      const devPayload: Record<string, unknown> = { sent: true };
      if (process.env.NODE_ENV !== "production") {
        devPayload.devCode = code;
      }
      return res.json(devPayload);
    } catch (err) {
      console.error("[send-verify-code]", err);
      return res.status(500).json({ error: "حدث خطأ، حاول مرة أخرى" });
    }
  });

  app.post("/api/auth/signup", async (req: Request, res: Response) => {
    try {
      const ip = getClientIp(req);
      if (!checkRateLimit(`auth-signup:${ip}`, 10, 60 * 60_000)) {
        return res.status(429).json({ error: "محاولات تسجيل كثيرة، حاول لاحقاً" });
      }
      const { email, password, displayName: rawName, verifyCode } = req.body || {};
      if (!email || !password)
        return res.status(400).json({ error: "البريد الإلكتروني وكلمة المرور مطلوبان" });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email)))
        return res.status(400).json({ error: "بريد إلكتروني غير صالح" });
      if (String(password).length < 6)
        return res.status(400).json({ error: "كلمة المرور يجب أن تكون 6 أحرف على الأقل" });

      const scope = authScopeFromRequest(req);
      const emailKey = String(email).toLowerCase().trim();

      const already = await sbSelect(usersTable(scope), { email: `eq.${emailKey}` }, { limit: 1 });
      if (already.length > 0)
        return res.status(409).json({ error: "هذا البريد الإلكتروني مسجّل مسبقاً" });

      // Verify code strictly whenever provided (mobile v1.0.10 sends it); never mark unverified emails as verified.
      let isEmailVerified = false;
      const providedCode = typeof verifyCode === "string" ? verifyCode.trim() : "";
      if (providedCode) {
        const pending = await getPendingCode(emailKey, scope);
        if (!pending || pending.type !== "signup") {
          return res.status(400).json({ error: "لم يُرسَل كود تحقق لهذا البريد" });
        }
        if (Date.now() > pending.expiresAt.getTime()) {
          await deletePendingCode(emailKey, scope);
          return res.status(400).json({ error: "انتهت صلاحية الكود، أرسل كوداً جديداً" });
        }
        const attempts = await incrementAttempts(emailKey, scope);
        if (attempts > MAX_ATTEMPTS) {
          await deletePendingCode(emailKey, scope);
          return res.status(429).json({ error: "تجاوزت عدد المحاولات، أرسل كوداً جديداً" });
        }
        const aBuf = Buffer.from(providedCode);
        const bBuf = Buffer.from(String(pending.code));
        if (aBuf.length !== bBuf.length || !timingSafeEqual(aBuf, bBuf)) {
          return res.status(400).json({ error: `الكود غير صحيح (${Math.max(0, MAX_ATTEMPTS - attempts + 1)} محاولات متبقية)` });
        }
        await deletePendingCode(emailKey, scope);
        isEmailVerified = true;
      }

      const passwordHash  = await hashPassword(String(password));
      const displayName   = typeof rawName === "string" && rawName.trim()
        ? rawName.trim().slice(0, 50)
        : emailKey.split("@")[0];
      const username = await generateUniqueUsername(emailKey.split("@")[0], scope);

      const user = await sbInsert(usersTable(scope), {
        email:          emailKey,
        password_hash:  passwordHash,
        display_name:   displayName,
        username,
        email_verified: isEmailVerified,
        first_name:     displayName.split(" ")[0] || null,
        last_name:      displayName.split(" ").slice(1).join(" ") || null,
      });

      (req.session as any).userId = user.id;
      (req.session as any).appScope = scope;
      req.session.cookie.maxAge   = 30 * 24 * 60 * 60 * 1000;

      return res.status(201).json(authenticatedPayload(user, scope));
    } catch (err: any) {
      console.error("[signup]", err);
      return res.status(500).json({ error: "حدث خطأ، حاول مرة أخرى" });
    }
  });

  app.post("/api/auth/reset-password", async (req: Request, res: Response) => {
    try {
      const ip = getClientIp(req);
      if (!checkRateLimit(`auth-reset:${ip}`, 10, 15 * 60_000)) {
        return res.status(429).json({ error: "محاولات كثيرة، انتظر قليلاً" });
      }
      const { email, verifyCode, newPassword } = req.body || {};
      if (!email || !verifyCode || !newPassword)
        return res.status(400).json({ error: "جميع الحقول مطلوبة" });
      if (String(newPassword).length < 6)
        return res.status(400).json({ error: "كلمة المرور يجب أن تكون 6 أحرف على الأقل" });

      const scope = authScopeFromRequest(req);
      const emailKey = String(email).toLowerCase().trim();
      const pending  = await getPendingCode(emailKey, scope);

      if (!pending || pending.type !== "reset")
        return res.status(400).json({ error: "لم يُرسَل كود إعادة تعيين لهذا البريد" });
      if (Date.now() > pending.expiresAt.getTime()) {
        await deletePendingCode(emailKey, scope);
        return res.status(400).json({ error: "انتهت صلاحية الكود، أرسل كوداً جديداً" });
      }
      const attempts = await incrementAttempts(emailKey, scope);
      if (attempts > MAX_ATTEMPTS) {
        await deletePendingCode(emailKey, scope);
        return res.status(429).json({ error: "تجاوزت عدد المحاولات، أرسل كوداً جديداً" });
      }
      if (String(verifyCode).trim() !== pending.code)
        return res.status(400).json({ error: `الكود غير صحيح (${MAX_ATTEMPTS - attempts + 1} محاولات متبقية)` });

      await deletePendingCode(emailKey, scope);

      const userRows = await sbSelect(usersTable(scope), { email: `eq.${emailKey}` }, { limit: 1 });
      if (!userRows.length) return res.status(404).json({ error: "المستخدم غير موجود" });

      const newHash = await hashPassword(String(newPassword));
      await sbPatch(usersTable(scope), { id: `eq.${userRows[0].id}` }, {
        password_hash: newHash,
        updated_at:    new Date().toISOString(),
      });

      return res.json({ ok: true });
    } catch (err) {
      console.error("[reset-password]", err);
      return res.status(500).json({ error: "حدث خطأ، حاول مرة أخرى" });
    }
  });

  app.post("/api/auth/signin", async (req: Request, res: Response) => {
    try {
      const ip = getClientIp(req);
      if (!checkRateLimit(`auth-signin:${ip}`, 15, 15 * 60_000)) {
        return res.status(429).json({ error: "محاولات تسجيل دخول كثيرة، انتظر 15 دقيقة" });
      }
      const { email, password } = req.body || {};
      if (!email || !password)
        return res.status(400).json({ error: "البريد الإلكتروني وكلمة المرور مطلوبان" });

      const scope = authScopeFromRequest(req);
      const emailKey = String(email).toLowerCase().trim();
      if (!checkRateLimit(`auth-signin-email:${scope}:${emailKey}`, 10, 15 * 60_000)) {
        return res.status(429).json({ error: "محاولات كثيرة لهذا الحساب، انتظر قليلاً" });
      }
      const rows = await sbSelect(usersTable(scope), { email: `eq.${emailKey}` }, { limit: 1 });
      const user = rows[0];

      if (!user || !user.password_hash) {
        const other = await sbSelect(usersTable(scope === "film" ? "anime" : "film"), { email: `eq.${emailKey}` }, { limit: 1 }).catch(() => []);
        if (other.length > 0)
          return res.status(401).json({ error: separatedMessage(scope), code: "ACCOUNT_SEPARATED" });
        return res.status(401).json({ error: "بريد إلكتروني أو كلمة مرور غير صحيحة" });
      }

      const valid = await verifyPassword(String(password), user.password_hash);
      if (!valid)
        return res.status(401).json({ error: "بريد إلكتروني أو كلمة مرور غير صحيحة" });

      (req.session as any).userId = user.id;
      (req.session as any).appScope = scope;
      req.session.cookie.maxAge   = 30 * 24 * 60 * 60 * 1000;
      if (scope === "film") {
        await sbPatch("film_users", { id: `eq.${user.id}` }, { last_seen_at: new Date().toISOString() }).catch(() => null);
      }

      return res.json(authenticatedPayload(user, scope));
    } catch (err) {
      console.error("[signin]", err);
      return res.status(500).json({ error: "حدث خطأ، حاول مرة أخرى" });
    }
  });

  app.post("/api/auth/signout", (req: Request, res: Response) => {
    req.session.destroy(() => res.json({ ok: true }));
  });

  app.get("/api/auth/me", async (req: Request, res: Response) => {
    const mobileUserId = getMobileUserId(req);
    const scope = sessionScope(req);
    const userId = mobileUserId || (req.session as any)?.userId;

    if (!userId) return res.status(401).json({ error: "غير مصرّح" });
    try {
      const rows = await sbSelect(usersTable(scope), { id: `eq.${userId}` }, { limit: 1 });
      if (!rows.length) {
        if (!mobileUserId && (req.session as any)?.userId) req.session.destroy(() => {});
        return res.status(401).json({ error: separatedMessage(scope), code: "ACCOUNT_SEPARATED" });
      }
      /* تجديد الجلسة للمتصفح عند الحاجة */
      if (!(req.session as any)?.userId) {
        (req.session as any).userId = rows[0].id;
        (req.session as any).appScope = scope;
        req.session.cookie.maxAge = 30 * 24 * 60 * 60 * 1000;
      }
      if (scope === "film") {
        await sbPatch("film_users", { id: `eq.${rows[0].id}` }, { last_seen_at: new Date().toISOString() }).catch(() => null);
      }
      const rawUserTok = Array.isArray(req.headers["x-user-token"])
        ? req.headers["x-user-token"][0]
        : String(req.headers["x-user-token"] || "");
      const payload = authenticatedPayload(rows[0], scope);
      // Keep valid linked-TV device token intact instead of overwriting with a regular user token
      if (mobileUserId && rawUserTok.startsWith("device.")) {
        payload.authToken = rawUserTok;
      }
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch {
      return res.status(500).json({ error: "خطأ في الخادم" });
    }
  });

  app.patch("/api/auth/profile", async (req: Request, res: Response) => {
    const userId = getMobileUserId(req) || (req.session as any)?.userId;
    const scope = sessionScope(req);
    if (!userId) return res.status(401).json({ error: "غير مصرّح" });
    try {
      const { displayName, username, profileImageCustom, avatarColor } = req.body || {};
      const updates: Record<string, any> = { updated_at: new Date().toISOString() };

      if (typeof displayName === "string" && displayName.trim()) {
        const dn = displayName.trim().slice(0, 50);
        updates.display_name = dn;
        updates.first_name   = dn.split(" ")[0];
        updates.last_name    = dn.split(" ").slice(1).join(" ") || null;
      }
      if (typeof username === "string") {
        const cleaned = sanitizeUsername(username);
        if (!cleaned)
          return res.status(400).json({ error: "اسم المستخدم يجب أن يحتوي على أحرف إنجليزية أو أرقام" });
        if (cleaned.length < 3)
          return res.status(400).json({ error: "اسم المستخدم يجب أن يكون 3 أحرف على الأقل" });
        const existing = await sbSelect(usersTable(scope), { username: `eq.${cleaned}` }, { limit: 1 });
        if (existing.length && existing[0].id !== userId)
          return res.status(409).json({ error: "اسم المستخدم مستخدم مسبقاً" });
        updates.username = cleaned;
      }
      if (typeof profileImageCustom === "string") {
        if (!isSafeImageDataUrl(profileImageCustom)) {
          return res.status(400).json({ error: "صيغة أو حجم الصورة غير مسموح به (JPEG/PNG/WebP/GIF فقط)" });
        }
        updates.profile_image_custom = persistAvatarToDiskIfDataUrl(profileImageCustom.trim()) || profileImageCustom.trim();
      } else if (profileImageCustom === null) {
        updates.profile_image_custom = null;
      }
      if (typeof avatarColor === "number" && avatarColor >= 0 && avatarColor <= 7) {
        updates.avatar_color = avatarColor;
      }

      const updated = await sbPatch(usersTable(scope), { id: `eq.${userId}` }, updates);
      if (!updated) return res.status(404).json({ error: "المستخدم غير موجود" });
      return res.json(userPayload(updated));
    } catch (err) {
      console.error("[profile]", err);
      return res.status(500).json({ error: "حدث خطأ، حاول مرة أخرى" });
    }
  });

  app.post("/api/auth/change-password", async (req: Request, res: Response) => {
    const userId = getMobileUserId(req) || (req.session as any)?.userId;
    const scope = sessionScope(req);
    if (!userId) return res.status(401).json({ error: "غير مصرّح" });
    const ip = getClientIp(req);
    if (!checkRateLimit(`auth-chpass:${ip}`, 10, 15 * 60_000)) {
      return res.status(429).json({ error: "محاولات كثيرة، انتظر قليلاً" });
    }
    try {
      const { currentPassword, newPassword } = req.body || {};
      if (!currentPassword || !newPassword)
        return res.status(400).json({ error: "جميع الحقول مطلوبة" });
      if (String(newPassword).length < 6)
        return res.status(400).json({ error: "كلمة المرور يجب أن تكون 6 أحرف على الأقل" });

      const rows = await sbSelect(usersTable(scope), { id: `eq.${userId}` }, { limit: 1 });
      const user = rows[0];
      if (!user?.password_hash)
        return res.status(401).json({ error: "المستخدم غير موجود" });

      const valid = await verifyPassword(String(currentPassword), user.password_hash);
      if (!valid)
        return res.status(401).json({ error: "كلمة المرور الحالية غير صحيحة" });

      const newHash = await hashPassword(String(newPassword));
      await sbPatch(usersTable(scope), { id: `eq.${userId}` }, {
        password_hash: newHash,
        updated_at:    new Date().toISOString(),
      });
      return res.json({ ok: true });
    } catch (err) {
      console.error("[change-password]", err);
      return res.status(500).json({ error: "حدث خطأ، حاول مرة أخرى" });
    }
  });

  app.delete("/api/auth/account", async (req: Request, res: Response) => {
    const userId = getMobileUserId(req) || (req.session as any)?.userId;
    const scope = sessionScope(req);
    if (!userId) return res.status(401).json({ error: "غير مصرّح" });
    try {
      await sbDelete(usersTable(scope), { id: `eq.${userId}` });
      for (const key of [`user_custom_lists:${userId}`, `film_custom_lists:${userId}`, `user_public_prefs:${userId}`, `film_public_prefs:${userId}`, `admin_entitlement:${userId}`, `film_admin_entitlement:${userId}`]) {
        await sbDelete("app_config", { key: `eq.${key}` }).catch(() => false);
      }
      req.session.destroy(() => {});
      return res.json({ ok: true });
    } catch (err) {
      console.error("[delete-account]", err);
      return res.status(500).json({ error: "حدث خطأ، حاول مرة أخرى" });
    }
  });

  app.get("/api/auth/check-username/:username", async (req: Request, res: Response) => {
    const userId  = getMobileUserId(req) || (req.session as any)?.userId;
    const scope = sessionScope(req);
    const cleaned = sanitizeUsername(String(req.params.username));
    if (!cleaned || cleaned.length < 3)
      return res.json({ available: false, reason: "قصير جداً" });
    try {
      const existing = await sbSelect(usersTable(scope), { username: `eq.${cleaned}` }, { limit: 1 });
      const available = !existing.length || existing[0].id === userId;
      return res.json({ available, username: cleaned });
    } catch {
      return res.json({ available: false });
    }
  });
}

export async function getEmailUser(req: Request): Promise<any | null> {
  const userId = (req.session as any)?.userId || (req.session as any)?.emailUserId || getMobileUserId(req);
  if (!userId) return null;
  const scope = sessionScope(req);
  if (scope !== getRequestAppScope(req) && getMobileUserAuth(req)) return null;
  try {
    const rows = await sbSelect(usersTable(scope), { id: `eq.${userId}` }, { limit: 1 });
    if (!rows.length) return null;
    const u = rows[0];
    const entitlement = await getUserEntitlement(String(u.id), scope);

    // تحقق من انتهاء صلاحية الاشتراك تلقائياً
    let plan: string = entitlement?.plan ?? u.plan ?? "free";
    const expiresAt = entitlement?.expiresAt ?? u.expires_at ?? null;
    if (plan === "premium" && expiresAt && new Date(expiresAt) < new Date()) {
      try {
        await setDbConfig(`${scope === "film" ? "film_admin_entitlement:" : "admin_entitlement:"}${u.id}`, JSON.stringify({ plan: "free", expiresAt: null }));
      } catch { /* silent */ }
      plan = "free";
    }

    return {
      id:              u.id,
      email:           u.email,
      displayName:     u.display_name,
      username:        u.username,
      avatarColor:     u.avatar_color ?? 0,
      profileImageUrl: u.profile_image_custom || u.profile_image_url,
      authType:        "email" as const,
      appScope:        scope,
      createdAt:       u.created_at,
      plan,
      expiresAt:       plan === "free" ? null : expiresAt,
    };
  } catch { return null; }
}
