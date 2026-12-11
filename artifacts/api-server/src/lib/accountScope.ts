/**
 * accountScope.ts — فصل حسابات نوفا فيلم عن أنمي نوفا كلياً.
 * حسابات أنمي نوفا في جدول users (Supabase)، وحسابات نوفا فيلم في
 * جداول film_* (PostgreSQL المحلي). لا حساب ولا بيانات تعبر النطاقين.
 */
import { getRequestAppScope, type AppScope } from "./security.js";

export type { AppScope };

/**
 * نطاق طلب مصادقة: هيدر العميل الرسمي أولاً، ثم حقل صريح في الجسم
 * (نداءات دخول نوفا فيلم القديمة لا ترسل الهيدر). ادعاء نطاق فيلم
 * لا يفتح حساب أنمي أبداً لأن البحث يجري داخل جداول فيلم فقط.
 */
export function authScopeFromRequest(req: any): AppScope {
  if (getRequestAppScope(req) === "film") return "film";
  const bodyScope = String(req?.body?.appScope || req?.body?.app || "").trim().toLowerCase();
  if (bodyScope === "film" || bodyScope === "nova-film") return "film";
  return "anime";
}

export function usersTable(scope: AppScope): string {
  return scope === "film" ? "film_users" : "users";
}

export function pendingTable(scope: AppScope): string {
  return scope === "film" ? "film_pending_verifications" : "pending_verifications";
}

/** جدول بيانات مستخدم بنطاقه: favorites -> film_favorites في نوفا فيلم. */
export function scopedTable(scope: AppScope, base: string): string {
  return scope === "film" ? `film_${base}` : base;
}

export function separatedMessage(scope: AppScope): string {
  return scope === "film"
    ? "حسابات نوفا فيلم منفصلة عن أنمي نوفا. سجّل حساباً جديداً في نوفا فيلم بنفس البريد إن أردت."
    : "حسابات أنمي نوفا منفصلة عن نوفا فيلم. سجّل حساباً جديداً في أنمي نوفا بنفس البريد إن أردت.";
}
