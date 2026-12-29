import type { Express, Request, Response } from "express";
import { sbSelect, sbInsert, sbPatch } from "../lib/supabaseClient.js";
import { issueUserToken, checkRateLimit, getClientIp } from "../lib/security.js";
import { authScopeFromRequest, usersTable, type AppScope } from "../lib/accountScope.js";
import { getRequestAppScope } from "../lib/security.js";

import { resolveGoogleAuthScope } from "../lib/googleClientScope.mjs";
import { approveTvSessionForUser, recordPendingTvCodeFromRequest } from "../routes/deviceLink.js";

async function generateUniqueUsername(base: string, scope: AppScope = "anime"): Promise<string> {
  const clean = base
    .replace(/[^a-zA-Z0-9_.]/g, "")
    .slice(0, 20)
    .toLowerCase() || "user";
  const rows = await sbSelect(usersTable(scope), { username: `eq.${clean}` }, { limit: 1 });
  if (!rows.length) return clean;
  const suffix = Math.floor(100 + Math.random() * 900);
  const candidate = `${clean.slice(0, 17)}${suffix}`;
  const rows2 = await sbSelect(usersTable(scope), { username: `eq.${candidate}` }, { limit: 1 });
  if (!rows2.length) return candidate;
  return `${clean.slice(0, 14)}${Date.now() % 10000}`;
}

function userPayload(u: any, scope: AppScope = "anime") {
  return {
    id:              u.id,
    email:           u.email,
    displayName:     u.display_name ?? u.displayName,
    username:        u.username,
    avatarColor:     u.avatar_color ?? 0,
    profileImageUrl: u.profile_image_custom ?? u.profile_image_url,
    authType:        "google" as const,
    createdAt:       u.created_at,
    plan:            u.plan ?? "free",
    expiresAt:       u.expires_at ?? null,
    appScope:        scope,
    authToken:       issueUserToken(String(u.id), scope).token,
  };
}

export function registerGoogleAuthRoutes(app: Express): void {
  app.use("/tv", (req: Request, _res: Response, next) => {
    if (req.query?.code) {
      recordPendingTvCodeFromRequest(req, req.query.code);
    }
    next();
  });

  app.post("/api/auth/google/token", async (req: Request, res: Response) => {
    try {
      const ip = getClientIp(req);
      if (!checkRateLimit(`auth-google:${ip}`, 20, 15 * 60_000)) {
        return res.status(429).json({ error: "محاولات كثيرة، انتظر قليلاً" });
      }
      const scope = authScopeFromRequest(req);
      const { accessToken, tvCode } = req.body || {};
      if (!accessToken || typeof accessToken !== "string")
        return res.status(400).json({ error: "accessToken مطلوب" });

      const [userRes, infoRes] = await Promise.all([
        fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
          headers: { "Authorization": `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(10_000),
        }),
        fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`, {
          signal: AbortSignal.timeout(10_000),
        }),
      ]);

      if (!userRes.ok || !infoRes.ok) {
        console.error("[google-auth] Google token verification failed:", userRes.status, infoRes.status);
        return res.status(401).json({ error: "token غير صالح، حاول مرة أخرى" });
      }

      const tokenInfo = await infoRes.json() as any;
      const tokenAud = String(tokenInfo?.aud || tokenInfo?.azp || "").trim();
      const hasExplicitScope =
        getRequestAppScope(req) === "film" ||
        Boolean(String((req.body as any)?.appScope || (req.body as any)?.app || "").trim());
      const resolvedScope = resolveGoogleAuthScope(scope, tokenAud, hasExplicitScope);
      if (!resolvedScope.ok) {
        console.warn("[google-auth] Rejected Google token with unexpected audience", {
          scope,
          hasExplicitScope,
          audPrefix: tokenAud.slice(0, 24),
        });
        return res.status(401).json({ error: "رمز Google غير صالح لهذا التطبيق" });
      }
      const effectiveScope: AppScope = resolvedScope.scope;

      const googleUser = await userRes.json() as any;
      const emailVerified = googleUser?.email_verified === true || googleUser?.email_verified === "true";

      if (!googleUser?.email || !emailVerified) {
        return res.status(401).json({ error: "يجب أن يكون بريد Google موثقاً لتسجيل الدخول" });
      }

      const email     = googleUser.email.toLowerCase().trim();
      const avatarUrl = googleUser.picture || null;
      const fullName  = googleUser.name || email.split("@")[0];

      const existing = await sbSelect(usersTable(effectiveScope), { email: `eq.${email}` }, { limit: 1 });
      let user: any;

      if (existing.length > 0) {
        user = existing[0];
        const patch: Record<string, any> = {};
        if (avatarUrl && user.profile_image_url !== avatarUrl) {
          patch.profile_image_url = avatarUrl;
        }
        // Defend against pre-account squatting: revoke unverified password when verified Google owner claims email.
        if (!user.email_verified) {
          patch.email_verified = true;
          if (user.password_hash) patch.password_hash = null;
        }
        if (Object.keys(patch).length > 0) {
          patch.updated_at = new Date().toISOString();
          const updated = await sbPatch(usersTable(effectiveScope), { id: `eq.${user.id}` }, patch);
          if (updated) user = updated;
        }
      } else {
        const username = await generateUniqueUsername(fullName.split(" ")[0], effectiveScope);
        user = await sbInsert(usersTable(effectiveScope), {
          email,
          display_name:      fullName.slice(0, 50),
          username,
          email_verified:    true,
          profile_image_url: avatarUrl,
          first_name:        fullName.split(" ")[0] || null,
          last_name:         fullName.split(" ").slice(1).join(" ") || null,
        });
      }

      (req.session as any).userId = user.id;
      (req.session as any).appScope = effectiveScope;
      if (effectiveScope === "film") {
        await sbPatch("film_users", { id: `eq.${user.id}` }, { last_seen_at: new Date().toISOString() }).catch(() => null);
      }
      req.session.cookie.maxAge   = 30 * 24 * 60 * 60 * 1000;

      // Automatically approve any pending TV login session for this user/phone
      let tvApproved = false;
      try {
        const tvResult = effectiveScope === "anime" ? await approveTvSessionForUser(String(user.id), { code: tvCode, req }) : { ok: false };
        tvApproved = tvResult.ok;
      } catch {}

      return res.json({
        ...userPayload(user, effectiveScope),
        tvApproved,
      });
    } catch (err: any) {
      console.error("[google-auth] error:", err.message);
      return res.status(500).json({ error: "حدث خطأ، حاول مرة أخرى" });
    }
  });
}
