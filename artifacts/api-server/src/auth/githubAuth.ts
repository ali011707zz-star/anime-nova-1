import type { Express, Request, Response } from "express";
import { sbSelect, sbInsert, sbPatch } from "../lib/supabaseClient.js";
import { checkRateLimit, getClientIp, issueUserToken } from "../lib/security.js";
import { authScopeFromRequest, usersTable, type AppScope } from "../lib/accountScope.js";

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
    authType:        "github" as const,
    appScope:        scope,
    authToken:       issueUserToken(String(u.id), scope).token,
    createdAt:       u.created_at,
  };
}

export function registerGithubAuthRoutes(app: Express): void {

  app.post("/api/auth/github/token", async (req: Request, res: Response) => {
    try {
      const ip = getClientIp(req);
      if (!checkRateLimit(`auth-github:${ip}`, 20, 15 * 60_000)) {
        return res.status(429).json({ error: "محاولات كثيرة، انتظر قليلاً" });
      }
      const scope = authScopeFromRequest(req);
      const { code, redirectUri } = req.body || {};
      if (!code) return res.status(400).json({ error: "code مطلوب" });

      const clientId     = process.env["GITHUB_CLIENT_ID"];
      const clientSecret = process.env["GITHUB_CLIENT_SECRET"];

      if (!clientId || !clientSecret) {
        return res.status(503).json({ error: "GitHub OAuth غير مُهيَّأ — يرجى إضافة GITHUB_CLIENT_ID وGITHUB_CLIENT_SECRET" });
      }

      const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
        method : "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri || "" }),
        signal: AbortSignal.timeout(12_000),
      });

      if (!tokenRes.ok) return res.status(502).json({ error: "فشل الاتصال بـ GitHub" });

      const tokenData = await tokenRes.json() as any;
      if (tokenData.error) {
        console.error("[github-auth] token error:", tokenData.error_description);
        return res.status(401).json({ error: `GitHub رفض الكود: ${tokenData.error_description || tokenData.error}` });
      }

      const accessToken = tokenData.access_token;
      if (!accessToken) return res.status(401).json({ error: "لم يصل access_token من GitHub" });

      const [userRes, emailRes] = await Promise.all([
        fetch("https://api.github.com/user", {
          headers: { "Authorization": `Bearer ${accessToken}`, "Accept": "application/vnd.github+json", "User-Agent": "AnimeNova/1.0" },
          signal: AbortSignal.timeout(10_000),
        }),
        fetch("https://api.github.com/user/emails", {
          headers: { "Authorization": `Bearer ${accessToken}`, "Accept": "application/vnd.github+json", "User-Agent": "AnimeNova/1.0" },
          signal: AbortSignal.timeout(10_000),
        }),
      ]);

      if (!userRes.ok) return res.status(401).json({ error: "فشل جلب بيانات المستخدم من GitHub" });

      const ghUser  = await userRes.json() as any;
      const ghEmails: Array<{ email: string; primary: boolean; verified: boolean }> =
        emailRes.ok ? await emailRes.json() : [];

      const primaryEmail =
        ghEmails.find(e => e.primary && e.verified)?.email ||
        ghEmails.find(e => e.verified)?.email ||
        null;

      if (!primaryEmail) {
        return res.status(401).json({ error: "يجب أن يحتوي حساب GitHub على بريد إلكتروني موثّق." });
      }

      const email     = primaryEmail.toLowerCase().trim();
      const avatarUrl = ghUser.avatar_url || null;
      const fullName  = ghUser.name || ghUser.login || email.split("@")[0];
      const login     = ghUser.login || "";

      const existing = await sbSelect(usersTable(scope), { email: `eq.${email}` }, { limit: 1 });
      let user: any;

      if (existing.length > 0) {
        user = existing[0];
        const patch: Record<string, any> = {};
        if (avatarUrl && user.profile_image_url !== avatarUrl) {
          patch.profile_image_url = avatarUrl;
        }
        if (!user.email_verified) {
          patch.email_verified = true;
          if (user.password_hash) patch.password_hash = null;
        }
        if (Object.keys(patch).length > 0) {
          patch.updated_at = new Date().toISOString();
          const updated = await sbPatch(usersTable(scope), { id: `eq.${user.id}` }, patch);
          if (updated) user = updated;
        }
      } else {
        const username = await generateUniqueUsername(login || fullName.split(" ")[0], scope);
        user = await sbInsert(usersTable(scope), {
          email,
          display_name:      fullName.slice(0, 50),
          username,
          email_verified:    true,
          profile_image_url: avatarUrl,
          first_name:        fullName.split(" ")[0] || null,
          last_name:         fullName.split(" ").slice(1).join(" ") || null,
        });
      }

      (req.session as any).userId  = user.id;
      (req.session as any).appScope = scope;
      if (scope === "film") {
        await sbPatch("film_users", { id: `eq.${user.id}` }, { last_seen_at: new Date().toISOString() }).catch(() => null);
      }
      req.session.cookie.maxAge    = 30 * 24 * 60 * 60 * 1000;

      return res.json(userPayload(user, scope));
    } catch (err: any) {
      console.error("[github-auth] error:", err.message);
      return res.status(500).json({ error: "حدث خطأ، حاول مرة أخرى" });
    }
  });
}
