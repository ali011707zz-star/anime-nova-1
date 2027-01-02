import { recordDubbedRecentRelease } from "./dubbed.js";
/**
 * telegram.ts — بوت تيليجرام لـ Anime NOVA
 * يستقبل رسائل المستخدمين، يرد عليهم، ويحوّل التقارير للأدمن
 * ويرسل تنبيهات الحلقات الجديدة للقناة تلقائياً
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Router, type Request, type Response } from "express";
import { checkAppSecret } from "../lib/security.js";
import { getEmailUser } from "../auth/emailAuth.js";
import { isWebAdmin } from "./webAdmin.js";
import { sbDelete, sbInsert, sbSelect, sbUpsert } from "../lib/supabaseClient.js";
import { getEnvOrDb } from "../lib/dbConfig.js";
import { askRemoteAi, fetchRemoteAiModels, fetchViaRemoteWorker } from "../lib/remoteAssistantClient.js";
import { hasAnyAnimeEpisodeNotificationRecord, hasEpisodeNotificationRecord, saveNotification } from "./notifications.js";
import { sendNewDubbedEpisodePushDetailed, sendNewEpisodePushDetailed, sendNewMangaChapterPushDetailed, sendNewsPushDetailed, sendSubscribedAlertPush } from "./push.js";
import { detectNewEpisodesByWatermark, parseCartoonAlertKey } from "../lib/pushAlertsLogic.mjs";
import {
  getPublicSiteOrigin,
  getPublicApkUrl,
  buildTelegramEpisodeWatchUrl,
  buildTelegramDubbedWatchUrl,
  buildTelegramMangaWatchUrl,
} from "../lib/telegramLinksLogic.mjs";
import { verifyAnimeRiftEpisodeArabicSubPlayable } from "../lib/animeRiftLatest.js";
import {
  isPlaceholderPosterUrl,
  isValidRealPosterBuffer,
  pickBestKitsuPoster,
  shouldAllowTelegramUrlFallback,
} from "../lib/telegramPosterGuard.mjs";
import { scorePosterTitleMatch } from "../lib/telegramPosterLogic.mjs";
import {
  isEligibleForRiftBackfillRecovery,
  isEpisodeDateStaleForNotification,
  shouldSilentlySeedOnStartup,
} from "../lib/animeRiftLatestLogic.mjs";
import {
  formatTemplatesMessage,
  extractAuthorizedAdminIds,
  isPrivateSenderAuthorized,
  getSectionDisplayInfo,
} from "../lib/telegramStorageLogic.mjs";
import {
  handleStorageChannelPost,
  isStorageChannel,
  softDeleteTelegramEpisode,
  softDeleteTelegramChapter,
  setPendingAdminPromptMsgId,
  hasPendingAdminUpload,
  applyAdminReplyToPending,
  applyAdminCallbackToPending,
  getLatestPendingSummary,
  cancelLatestPendingUpload,
  registerBatchHooks,
  getTelegramSeriesById,
  updateTelegramSeriesPoster,
  findOrUpsertSeries,
  listTelegramSeriesMissingPoster,
  searchTelegramSeriesByTitle,
  autoFillMissingPostersBatch,
  type ChannelIngestResult,
} from "../lib/telegramStorage.js";
import {
  extractAiSearchIntents,
  buildNovaBotAiContext,
  formatAiReplyAsTelegramHtml,
  parseDirectPosterCommand,
  extractAiCommandProposals,
  sanitizeAiReplyUrls,
  parseRequestedWorks,
  classifyBotImageText,
  getSectionHashtag,
  type RequestedWork,
  type AiCommandProposal,
} from "../lib/telegramAiAssistantLogic.mjs";
import { inspectUrlsForBotAi, runGroundedBotCatalogSearch } from "../lib/telegramAiSearch.js";
import { invalidateTelegramPosterCache } from "./telegramStorage.js";
import {
  parseBatchCommand,
  parseLeechCommand,
  parseImportCommand,
  detectImplicitAutoCommand,
  classifyPhotoCaptionAction,
  formatAutomationHelpMessage,
} from "../lib/telegramAutoUploaderLogic.mjs";
import {
  registerAutoUploaderNotifier,
  startBatchSession,
  stopBatchSession,
  consumeActiveBatchCaption,
  tryAttachBatchPosterPhoto,
  enqueueLeechJob,
  resolveAndEnqueueImport,
  hasAwaitingReplacementItem,
  applyReplacementLinkToQueue,
  handleQueueCallback,
  getQueueStatusSummary,
  findQueueItemsByTitles,
  kickQueueWorker,
} from "../lib/telegramAutoUploader.js";

const router = Router();

// يقرأ من البيئة أولاً، ثم من app_config في قاعدة البيانات
let _cachedToken = "";
let _cachedTokenTs = 0;
async function getToken(): Promise<string> {
  const now = Date.now();
  if (_cachedToken && now - _cachedTokenTs < 60_000) return _cachedToken;
  _cachedToken = await getEnvOrDb("TELEGRAM_BOT_TOKEN", "telegram_bot_token");
  _cachedTokenTs = now;
  return _cachedToken;
}

const TOKEN   = () => process.env.TELEGRAM_BOT_TOKEN || _cachedToken;
const API     = () => `https://api.telegram.org/bot${TOKEN()}`;
const getSiteUrl = () => `${getPublicSiteOrigin()}/`;

function internalApiBaseUrl(): string {
  const configured = process.env.NOVA_INTERNAL_API_URL?.trim().replace(/\/+$/, "");
  if (configured) return configured;
  const port = Number.parseInt(process.env.PORT || "5000", 10);
  return `http://127.0.0.1:${Number.isInteger(port) && port > 0 && port <= 65_535 ? port : 5000}`;
}

/* ── helpers ──────────────────────────────────────────────────────────── */

function escapeTelegramHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const getApkDownloadUrl = () => getPublicApkUrl();
const TV_DOWNLOADER_CODE = "2576388";

type TelegramInlineMarkup = {
  inline_keyboard: Array<Array<{ text: string; url: string }>>;
};

type EpisodeWatchMeta = {
  romaji?: string;
  english?: string;
  anslayerId?: number;
  site?: string;
  cover?: string;
  hasRealAniListId?: boolean;
  isDonghua?: boolean;
  secondaryId?: number | string;
  titles?: string[];
};

function buildEpisodeWatchUrl(anilistId: number, ep: number, meta?: EpisodeWatchMeta): string {
  return buildTelegramEpisodeWatchUrl(anilistId, ep, meta);
}

function buildEpisodeMarkup(anilistId: number, ep: number, meta?: EpisodeWatchMeta): TelegramInlineMarkup {
  return {
    inline_keyboard: [
      [
        { text: "▶️ شاهد الحلقة الآن", url: buildEpisodeWatchUrl(anilistId, ep, meta) },
        { text: "📲 تحميل التطبيق", url: getApkDownloadUrl() },
      ],
    ],
  };
}

function buildEpisodeCaption(title: string, ep: number, anilistId = 0, meta?: EpisodeWatchMeta): string {
  const watchUrl = buildEpisodeWatchUrl(anilistId, ep, {
    ...meta,
    romaji: meta?.romaji || title,
    english: meta?.english || title,
  });
  return [
    `🍿 <b>حان وقت المتعة! حلقة جديدة من أنميك المفضل أصبحت متاحة الآن على نوفا 🔥</b>`,
    ``,
    `🎬 <b>${escapeTelegramHtml(title)}</b>`,
    `🎞️ <b>الحلقة ${escapeTelegramHtml(ep)}</b> · مترجمة بأعلى جودة وبدون إعلانات`,
    ``,
    `▶️ <b>شاهد الحلقة مباشرة:</b> <a href="${escapeTelegramHtml(watchUrl)}">اضغط هنا لفتح الحلقة ${escapeTelegramHtml(ep)}</a>`,
    ``,
    `━━━━━━━━━━━━━━━`,
    `📱 <b>تطبيق الهاتف (APK):</b> <a href="${getApkDownloadUrl()}">تحميل مباشر</a>`,
    `📺 <b>كود التلفاز (Downloader):</b> <code>${TV_DOWNLOADER_CODE}</code>`,
  ].join("\n");
}

async function sendMessageDetailed(chatId: number | string, text: string, extra: Record<string, any> = {}): Promise<{ ok: boolean; messageId?: number }> {
  const tok = await getToken();
  if (!tok) return { ok: false };
  const payload = { chat_id: chatId, text, parse_mode: "HTML", ...extra };
  const response = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8_000),
  }).catch(() => { console.warn("[telegram] sendMessage request failed"); return null; });
  if (!response) return { ok: false };
  const body = await response.json().catch(() => ({})) as any;
  if (!response.ok || body?.ok !== true) {
    console.warn("[telegram] sendMessage API error:", body?.description || response.status);
    return { ok: false };
  }
  return { ok: true, messageId: typeof body?.result?.message_id === "number" ? body.result.message_id : undefined };
}

async function sendMessage(chatId: number | string, text: string, extra: Record<string, any> = {}) {
  const res = await sendMessageDetailed(chatId, text, extra);
  return res.ok;
}

// Wire auto-uploader notifier, batch hooks, and resume any queued items on boot
registerAutoUploaderNotifier(async (chatId, htmlText, replyMarkup) => {
  await sendMessage(chatId, htmlText, replyMarkup ? { reply_markup: replyMarkup } : {});
});
registerBatchHooks({
  consumeCaption: consumeActiveBatchCaption,
  attachPoster: tryAttachBatchPosterPhoto,
});
setTimeout(() => {
  void kickQueueWorker().catch((err: any) =>
    console.warn("[tg-auto] startup queue resume warning:", err?.message || err)
  );
}, 5000);

interface TelegramPosterHint {
  anilistId?: number;
  title?: string;
  englishTitle?: string;
  type?: "ANIME" | "MANGA";
}

const anilistSearchPosterCache = new Map<string, { url: string | null; idMal: number | null; at: number }>();
const ANILIST_POSTER_SEARCH_TTL = 6 * 60 * 60 * 1000;

async function searchAniListPosterHD(title: string, type: "ANIME" | "MANGA"): Promise<{ url: string | null; idMal: number | null }> {
  const cleaned = String(title || "")
    .replace(/\((?:dub|sub|ar|arabic|مدبلج|مترجم)\)/gi, "")
    .replace(/\s+(?:season|part|cour|الموسم|الجزء)\s*\d+.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length < 2) return { url: null, idMal: null };
  const cacheKey = `${type}:${cleaned.toLowerCase()}`;
  const cached = anilistSearchPosterCache.get(cacheKey);
  if (cached && Date.now() - cached.at < ANILIST_POSTER_SEARCH_TTL) return { url: cached.url, idMal: cached.idMal };
  try {
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: "https://anilist.co",
        Referer: "https://anilist.co/",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      },
      body: JSON.stringify({
        query: `query ($search: String, $type: MediaType) { Media(search: $search, type: $type) { idMal coverImage { extraLarge large } } }`,
        variables: { search: cleaned, type },
      }),
      signal: AbortSignal.timeout(8_000),
    });
    const data = (await res.json().catch(() => ({}))) as any;
    const img = data?.data?.Media?.coverImage;
    const url = (img?.extraLarge || img?.large || null) as string | null;
    const idMal = Number(data?.data?.Media?.idMal || 0) || null;
    anilistSearchPosterCache.set(cacheKey, { url, idMal, at: Date.now() });
    return { url, idMal };
  } catch {
    return { url: null, idMal: null };
  }
}

const kitsuSearchPosterCache = new Map<string, { url: string | null; at: number }>();

async function searchKitsuPosterHD(title: string, type: "ANIME" | "MANGA"): Promise<string | null> {
  const cleaned = String(title || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\((?:dub|sub|ar|arabic|مدبلج|مترجم)\)/gi, "")
    .replace(/\s+(?:season|part|cour|الموسم|الجزء)\s*\d+.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length < 2) return null;
  const cacheKey = `${type}:${cleaned.toLowerCase()}`;
  const cached = kitsuSearchPosterCache.get(cacheKey);
  if (cached && Date.now() - cached.at < ANILIST_POSTER_SEARCH_TTL) return cached.url;
  try {
    const endpoint = type === "MANGA" ? "manga" : "anime";
    const res = await fetch(
      `https://kitsu.io/api/edge/${endpoint}?filter[text]=${encodeURIComponent(cleaned)}&page[limit]=5`,
      {
        headers: { Accept: "application/vnd.api+json", "User-Agent": "AnimeNova/1.0" },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as any;
    const url = pickBestKitsuPoster(data, title, scorePosterTitleMatch, 80);
    kitsuSearchPosterCache.set(cacheKey, { url, at: Date.now() });
    return url;
  } catch {
    return null;
  }
}

function expandHighResPosterCandidates(rawUrl: string): string[] {
  const out: string[] = [];
  const push = (u?: string | null) => {
    const s = String(u || "").trim();
    if (!s || !/^https?:\/\//i.test(s)) return;
    if (isPlaceholderPosterUrl(s)) return;
    if (!out.includes(s)) out.push(s);
  };
  let unwrapped = rawUrl.trim();
  // Unwrap local VPS proxy URLs to get direct upstream originals
  try {
    const u = new URL(unwrapped);
    if (/\/api\/(?:dubbed\/(?:animezid|carateen|sd2)\/poster|manga\/image)$/i.test(u.pathname)) {
      const inner = u.searchParams.get("url");
      if (inner && /^https?:\/\//i.test(inner)) unwrapped = inner.trim();
    }
    const localTmdb = u.pathname.match(/\/api\/source-catalog\/tmdb-poster\/(?:w\d+|original)\/([A-Za-z0-9_-]+\.(?:jpe?g|png|webp))$/i);
    if (localTmdb) {
      push(`https://image.tmdb.org/t/p/original/${localTmdb[1]}`);
      push(`https://image.tmdb.org/t/p/w780/${localTmdb[1]}`);
    }
  } catch {}

  // Upgrade direct TMDB URLs to full resolution
  const tmdbDirect = unwrapped.match(/^https?:\/\/image\.tmdb\.org\/t\/p\/(w\d+|original)\/([A-Za-z0-9_-]+\.(?:jpe?g|png|webp))(.*)$/i);
  if (tmdbDirect) {
    push(`https://image.tmdb.org/t/p/original/${tmdbDirect[2]}`);
    push(`https://image.tmdb.org/t/p/w780/${tmdbDirect[2]}`);
  }

  // Upgrade MyAnimeList CDN posters to the large variant (…l.jpg, ~424x600)
  const malDirect = unwrapped.match(/^https?:\/\/cdn\.myanimelist\.net\/images\/(anime|manga)\/(\d+)\/(\d+)(?:[lt])?\.(jpe?g|png|webp)$/i);
  if (malDirect) {
    push(`https://cdn.myanimelist.net/images/${malDirect[1]}/${malDirect[2]}/${malDirect[3]}l.${malDirect[4]}`);
  }

  // Strip WordPress / Madara thumbnail resize suffixes like -193x278.jpg or -300x430.webp
  const wpStripped = unwrapped.replace(/-\d{2,4}x\d{2,4}(?=\.(?:jpe?g|png|webp)(?:[?#]|$))/i, "");
  if (wpStripped !== unwrapped) {
    push(wpStripped);
  }

  // Upgrade AniList medium/large URLs to extraLarge when possible
  if (/s4\.anilist\.co\/file\/anilistcdn\/media\/(?:anime|manga)\/cover\/(?:small|medium)\//i.test(unwrapped)) {
    push(unwrapped.replace(/\/cover\/(?:small|medium)\//i, "/cover/large/"));
  }

  push(unwrapped);
  push(rawUrl);
  return out;
}

function inferImageReferer(targetUrl: string): string | undefined {
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    if (host.includes("mangalik")) return "https://mangalik.net/";
    if (host.includes("azorafly") || host.includes("azora")) return "https://azorafly.com/";
    if (host.includes("animezid")) return "https://animezid.org/";
    if (host.includes("carateen")) return "https://carateen.tv/";
    if (host.includes("spacetoongo")) return "https://spacetoongo.com/";
    if (host.includes("stardima")) return "https://watch-79.stardima.com.im/";
    if (host.includes("anilist")) return "https://anilist.co/";
    return `https://${host}/`;
  } catch {
    return undefined;
  }
}

interface DownloadedPoster {
  buffer: Buffer;
  contentType: string;
  url: string;
  isWebp: boolean;
  width: number;
  height: number;
}

/** Read pixel dimensions from JPEG/PNG/WebP headers without decoding. */
function parseImageDimensions(buf: Buffer): { width: number; height: number } {
  try {
    if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (buf.length >= 30 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
      const kind = buf.subarray(12, 16).toString("ascii");
      if (kind === "VP8X") {
        return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      }
      if (kind === "VP8 ") {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
      if (kind === "VP8L" && buf.length >= 25) {
        const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
        return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
      }
    }
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i += 1; continue; }
        const marker = buf[i + 1];
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
        const len = buf.readUInt16BE(i + 2);
        if (len < 2) break;
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        i += 2 + len;
      }
    }
  } catch {}
  return { width: 0, height: 0 };
}

/**
 * Rank posters by real pixels and poster-like shape, not file bytes:
 * a heavy landscape thumbnail must not beat a crisp portrait cover,
 * and AniList "extraLarge" is sometimes only a 230x325 medium file.
 */
function posterScore(c: DownloadedPoster): number {
  const pixels = c.width > 0 && c.height > 0 ? c.width * c.height : 0;
  if (!pixels) return Math.min(c.buffer.length, 60_000);
  const aspect = c.width / c.height;
  const shape = aspect >= 0.5 && aspect <= 0.9 ? 1 : aspect <= 1.1 ? 0.7 : aspect <= 1.8 ? 0.4 : 0.25;
  return pixels * shape * (c.isWebp ? 0.92 : 1) + Math.min(c.buffer.length, 200_000) / 100;
}

function posterIsCrisp(c: DownloadedPoster | null): boolean {
  return Boolean(c && !c.isWebp && c.width >= 400 && c.height >= 540);
}

const malPosterCache = new Map<string, { url: string | null; at: number }>();
const MAL_POSTER_TTL = 7 * 24 * 60 * 60 * 1000;

/**
 * MyAnimeList large cover (~424x600) as a fallback when AniList only has a
 * small cover. The MAL page og:image is the work's own poster; upgrade it
 * to the CDN large variant. Cached; any failure just keeps the old poster.
 */
async function fetchMalPosterHD(idMal: number, type: "ANIME" | "MANGA"): Promise<string | null> {
  if (!idMal || idMal <= 0) return null;
  const key = `${type}:${idMal}`;
  const cached = malPosterCache.get(key);
  if (cached && Date.now() - cached.at < MAL_POSTER_TTL) return cached.url;
  let url: string | null = null;
  try {
    const r = await fetch(`https://myanimelist.net/${type === "MANGA" ? "manga" : "anime"}/${idMal}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        Accept: "text/html",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (r.ok) {
      const html = (await r.text()).slice(0, 400_000);
      const og = html.match(/property="og:image"\s+content="(https:\/\/cdn\.myanimelist\.net\/images\/(?:anime|manga)\/[^"]+)"/i)
        || html.match(/content="(https:\/\/cdn\.myanimelist\.net\/images\/(?:anime|manga)\/[^"]+)"\s+property="og:image"/i);
      if (og) url = expandHighResPosterCandidates(og[1])[0] || og[1];
    }
  } catch {}
  malPosterCache.set(key, { url, at: Date.now() });
  return url;
}

async function fetchImageCandidate(url: string): Promise<DownloadedPoster | null> {
  if (isPlaceholderPosterUrl(url)) return null;
  try {
    const referer = inferImageReferer(url);
    const headers: Record<string, string> = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      Accept: "image/jpeg,image/png,image/webp,image/*,*/*;q=0.8",
    };
    if (referer) headers.Referer = referer;
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(12_000) });
    if (!r.ok) return null;
    const ctRaw = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const buf = Buffer.from(await r.arrayBuffer());
    const headStr = buf.subarray(0, 64).toString("utf8").trim().toLowerCase();
    if (headStr.startsWith("<!doctype") || headStr.startsWith("<html") || ctRaw.includes("text/html")) return null;
    // Detect magic bytes for JPEG / PNG / WebP
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isWebp = buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
    if (!isJpeg && !isPng && !isWebp) return null;
    const contentType = isJpeg ? "image/jpeg" : isPng ? "image/png" : "image/webp";
    const { width, height } = parseImageDimensions(buf);
    if (!isValidRealPosterBuffer({ buffer: buf, width, height, url, contentType })) return null;
    return { buffer: buf, contentType, url, isWebp, width, height };
  } catch {
    return null;
  }
}

async function resolveHighResPosterForTelegram(
  photoUrl: string,
  hint?: TelegramPosterHint,
): Promise<{ downloaded: DownloadedPoster | null; fallbackUrl: string }> {
  const candidates: string[] = [];
  const add = (u?: string | null) => {
    const s = String(u || "").trim();
    if (s && /^https?:\/\//i.test(s) && !candidates.includes(s)) candidates.push(s);
  };

  // For Anime with known AniList ID, prefer AniList extraLarge first.
  // Expand it too: extraLarge sometimes points at the medium file while a
  // real large file exists beside it.
  let hintIdMal: number | null = null;
  if (hint?.anilistId && hint.anilistId > 0) {
    const meta = await fetchAnimeNotifyMeta(hint.anilistId);
    hintIdMal = meta.idMal;
    for (const c of expandHighResPosterCandidates(meta.poster || "")) add(c);
  }

  for (const c of expandHighResPosterCandidates(photoUrl)) add(c);

  let best: DownloadedPoster | null = null;
  const pickBetter = (cand: DownloadedPoster | null) => {
    if (!cand) return;
    if (!best || posterScore(cand) > posterScore(best)) best = cand;
  };
  const tryCandidate = async (url: string | null | undefined) => {
    if (!url || candidates.includes(url)) return;
    candidates.push(url);
    pickBetter(await fetchImageCandidate(url));
  };

  for (const url of [...candidates]) {
    pickBetter(await fetchImageCandidate(url));
    if (posterIsCrisp(best)) break;
  }

  // AniList cover too small (e.g. 230x325): MyAnimeList large cover instead.
  if (!posterIsCrisp(best) && hintIdMal) {
    await tryCandidate(await fetchMalPosterHD(hintIdMal, hint?.type || "ANIME"));
  }

  // Still small/missing/WebP: AniList by title, then its MAL large cover.
  if (!posterIsCrisp(best) && hint?.type && (hint.title || hint.englishTitle)) {
    const queries = Array.from(new Set([hint.title, hint.englishTitle].filter(Boolean) as string[]));
    for (const q of queries) {
      const found = await searchAniListPosterHD(q, hint.type);
      for (const c of expandHighResPosterCandidates(found.url || "")) await tryCandidate(c);
      if (!posterIsCrisp(best) && found.idMal && found.idMal !== hintIdMal) {
        await tryCandidate(await fetchMalPosterHD(found.idMal, hint.type));
      }
      if (!posterIsCrisp(best)) {
        const kitsuUrl = await searchKitsuPosterHD(q, hint.type);
        if (kitsuUrl) await tryCandidate(kitsuUrl);
      }
      if (posterIsCrisp(best)) break;
    }
  }

  const chosen = best as DownloadedPoster | null;
  const safeFallback = chosen?.url || candidates.find((c) => !isPlaceholderPosterUrl(c)) || (!isPlaceholderPosterUrl(photoUrl) ? photoUrl : "");
  return { downloaded: chosen, fallbackUrl: safeFallback };
}

async function sendChannelPhoto(photoUrl: string, caption: string, hint?: TelegramPosterHint, replyMarkup?: TelegramInlineMarkup) {
  const channelId = process.env.TELEGRAM_CHANNEL_ID;
  const tok = await getToken();
  if (!channelId || !tok) return false;

  const { downloaded, fallbackUrl } = await resolveHighResPosterForTelegram(photoUrl, hint);

  // Primary path: upload HD binary via multipart/form-data (bypasses hotlink Referer & preserves crisp HD!)
  if (downloaded && !downloaded.isWebp) {
    try {
      const ext = downloaded.contentType === "image/png" ? "png" : "jpg";
      const form = new FormData();
      form.append("chat_id", channelId);
      form.append("caption", caption);
      form.append("parse_mode", "HTML");
      if (replyMarkup) form.append("reply_markup", JSON.stringify(replyMarkup));
      form.append("photo", new Blob([new Uint8Array(downloaded.buffer)], { type: downloaded.contentType }), `poster.${ext}`);

      const r = await fetch(`https://api.telegram.org/bot${tok}/sendPhoto`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(20_000),
      });
      const body = (await r.json().catch(() => ({}))) as any;
      if (r.ok && body?.ok === true) {
        console.log(`[telegram] 🖼️ HD photo uploaded (${downloaded.width}x${downloaded.height}, ${Math.round(downloaded.buffer.length / 1024)} KB) from ${downloaded.url.slice(0, 80)}`);
        return true;
      }
      console.warn("[telegram] sendChannelPhoto multipart error:", body?.description || r.status);
    } catch (e: any) {
      console.warn("[telegram] sendChannelPhoto multipart failed:", e?.message || String(e));
    }
  }

  // Fallback path: URL mode — STRICTLY refuse placeholders or unverified URLs
  const targetUrl = fallbackUrl || "";
  if (!shouldAllowTelegramUrlFallback({ fallbackUrl: targetUrl, downloadedValid: Boolean(downloaded) })) {
    console.warn(`[telegram] ⛔ blocked channel notification without real poster (hint=${hint?.title || hint?.englishTitle || hint?.anilistId || "?"})`);
    return false;
  }
  const r = await fetch(`https://api.telegram.org/bot${tok}/sendPhoto`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: channelId,
      photo:   targetUrl,
      caption,
      parse_mode: "HTML",
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => { console.warn("[telegram] sendChannelPhoto request failed"); return null; });
  if (!r) return false;
  const body = await r.json().catch(() => ({})) as any;
  if (!r.ok || body?.ok !== true) {
    console.warn("[telegram] sendChannelPhoto API error:", body?.description || r.status);
    return false;
  }
  return true;
}

async function fetchAnimePoster(anilistId: number): Promise<string | null> {
  try {
    const meta = await fetchAnimeNotifyMeta(anilistId);
    return meta.poster;
  } catch { return null; }
}

const _animeNotifyMetaCache = new Map<number, { poster: string | null; isDonghua: boolean; idMal: number | null; ts: number }>();
async function fetchAnimeNotifyMeta(anilistId: number): Promise<{ poster: string | null; isDonghua: boolean; idMal: number | null }> {
  if (!anilistId || anilistId <= 0) return { poster: null, isDonghua: false, idMal: null };
  const cached = _animeNotifyMetaCache.get(anilistId);
  if (cached && Date.now() - cached.ts < 6 * 3600_000) {
    return { poster: cached.poster, isDonghua: cached.isDonghua, idMal: cached.idMal };
  }
  try {
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Origin": "https://anilist.co",
        "Referer": "https://anilist.co/",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      },
      body: JSON.stringify({
        query: `query ($id: Int) { Media(id: $id) { idMal countryOfOrigin coverImage { extraLarge large } } }`,
        variables: { id: anilistId },
      }),
      signal: AbortSignal.timeout(8_000),
    });
    const data = await res.json() as any;
    const media = data?.data?.Media;
    const poster = media?.coverImage?.extraLarge ?? media?.coverImage?.large ?? null;
    const isDonghua = String(media?.countryOfOrigin || "").toUpperCase() === "CN";
    const idMal = Number(media?.idMal || 0) || null;
    _animeNotifyMetaCache.set(anilistId, { poster, isDonghua, idMal, ts: Date.now() });
    return { poster, isDonghua, idMal };
  } catch {
    return { poster: null, isDonghua: false, idMal: null };
  }
}

/* ── تتبّع التنبيهات المُرسَلة (لمنع التكرار) ──────────────────────── */
// المفتاح: "anilistId:ep" — يُحفظ في ذاكرة العملية
const notifiedEpisodes = new Set<string>();
const telegramNotifiedEpisodes = new Set<string>();
const episodeNotificationFlights = new Map<string, Promise<boolean>>();
const telegramSendFlights = new Map<string, Promise<boolean>>();

/* ── وظيفة التنبيه الرئيسية (تُستدعى من anime.ts) ──────────────────── */

export async function notifyNewEpisode(
  anilistId: number,
  title: string,
  ep: number,
  posterUrl?: string,
  meta?: EpisodeWatchMeta,
): Promise<boolean> {
  const key = `${anilistId}:${ep}`;
  if (notifiedEpisodes.has(key)) return true;
  const existingFlight = episodeNotificationFlights.get(key);
  if (existingFlight) return existingFlight;

  const flight = Promise.resolve().then(() =>
    deliverNewEpisodeNotification(anilistId, title, ep, posterUrl, meta),
  );
  episodeNotificationFlights.set(key, flight);
  try {
    return await flight;
  } finally {
    if (episodeNotificationFlights.get(key) === flight) {
      episodeNotificationFlights.delete(key);
    }
  }
}

async function deliverNewEpisodeNotification(
  anilistId: number,
  title: string,
  ep: number,
  posterUrl?: string,
  meta?: EpisodeWatchMeta,
): Promise<boolean> {
  const key = `${anilistId}:${ep}`;
  if (await wasNotified(anilistId, ep, meta?.secondaryId, meta?.titles)) {
    notifiedEpisodes.add(key);
    return true;
  }

  const realAniListId = meta?.hasRealAniListId === false ? 0 : anilistId;
  // Resolve the poster once and reuse it for the in-app record, remote push,
  // and Telegram. The remote push must receive the same image; otherwise the
  // OS can only display the small app icon while the app is closed.
  const aniMeta = realAniListId > 0 ? await fetchAnimeNotifyMeta(realAniListId) : { poster: null, isDonghua: false, idMal: null };
  const poster = posterUrl || aniMeta.poster || null;
  const isDonghua = meta?.isDonghua === true || aniMeta.isDonghua;
  const watchPath = buildEpisodeWatchUrl(anilistId, ep, {
    ...meta,
    romaji: meta?.romaji || title,
    english: meta?.english || title,
  }).replace(/^https?:\/\/[^/]+/i, "");

  // حفظ الإشعار في قاعدة البيانات (داخل التطبيق)
  await saveNotification({
    type: "anime_episode",
    title,
    body: isDonghua ? `دونغهوا · الحلقة ${ep} متاحة الآن` : `الحلقة ${ep} متاحة الآن`,
    image_url: poster ?? undefined,
    link_path: watchPath.startsWith("/") ? watchPath : `/watch?anime=${realAniListId}&anilistId=${realAniListId}&ep=${ep}&totalEps=${ep}&fromLatest=1${isDonghua ? "&isDonghua=1" : ""}`,
    anime_id: anilistId,
    episode_num: ep,
  }).catch(() => {});

  const bellResult = await sendSubscribedAlertPush({
    contentKind: isDonghua ? "donghua" : "anime",
    contentKey: String(anilistId),
    animeId: anilistId,
    title,
    titleAr: title,
    english: meta?.english || meta?.romaji || title,
    episode: ep,
    posterUrl: poster ?? undefined,
    eventKey: `anime:${anilistId}:${ep}`,
    sectionLabel: isDonghua ? "دونغهوا" : undefined,
    routeData: {
      animeId: anilistId,
      episode: ep,
      ...(isDonghua ? { isDonghua: true } : {}),
      romaji: meta?.romaji || title,
      english: meta?.english || title,
    },
  }).catch((error) => {
    console.warn(`[push] bell alert failed title=${title} episode=${ep}:`, error instanceof Error ? error.message : String(error));
    return { matchedTokens: [] as string[], summary: null };
  });

  const pushResult = await sendNewEpisodePushDetailed({
    animeId: anilistId,
    title,
    romaji: meta?.romaji || title,
    english: meta?.english || title,
    episode: ep,
    posterUrl: poster ?? undefined,
    isDonghua,
    excludeTokens: bellResult.matchedTokens.length ? new Set(bellResult.matchedTokens) : undefined,
  }).catch((error) => {
    console.warn(`[push] episode delivery failed title=${title} episode=${ep}:`, error instanceof Error ? error.message : String(error));
    return null;
  });

  const channelId = process.env.TELEGRAM_CHANNEL_ID;
  const tok = await getToken();
  const watchMeta: EpisodeWatchMeta = {
    romaji: meta?.romaji || title,
    english: meta?.english || title,
    anslayerId: meta?.anslayerId,
    site: meta?.site,
    cover: poster || meta?.cover,
    hasRealAniListId: meta?.hasRealAniListId,
    isDonghua,
  };
  const caption = buildEpisodeCaption(title, ep, anilistId, watchMeta);

  let telegramSent = true;
  if (channelId && tok) {
    telegramSent = await sendTelegramEpisodeOnce(anilistId, ep, caption, poster || undefined, watchMeta);
    if (!telegramSent) {
      console.warn(`[scheduler] ⚠️ telegram channel send failed title=${title} episode=${ep}`);
    }
  }

  // Decoupled delivery: Telegram should succeed even if no mobile push tokens are registered yet,
  // and mobile push should succeed even if Telegram channel is unconfigured.
  if (!telegramSent && !pushResult?.queueReady) {
    console.warn(`[scheduler] episode delivery failed telegram=${telegramSent} queueReady=${pushResult?.queueReady ?? false} title=${title} episode=${ep}`);
    return false;
  }

  notifiedEpisodes.add(key);
  await markNotified(anilistId, ep, meta?.secondaryId, meta?.titles);
  console.log(`[scheduler] ✅ episode delivery complete title=${title} episode=${ep} devices=${pushResult?.targets ?? 0}`);
  return true;
}

let _cachedAdminId = "";
let _cachedAdminIdTs = 0;
async function getAdminChatId(): Promise<string | null> {
  const now = Date.now();
  if (_cachedAdminId && now - _cachedAdminIdTs < 60_000) return _cachedAdminId;
  const val = await getEnvOrDb("TELEGRAM_CHAT_ID", "telegram_chat_id");
  if (val) { _cachedAdminId = val; _cachedAdminIdTs = now; }
  return val || null;
}

/* ── AniList airing schedule query ────────────────────────────────────── */

const AIRING_QUERY = `
query($greater: Int, $lesser: Int) {
  Page(perPage: 50) {
    airingSchedules(
      airingAt_greater: $greater
      airingAt_lesser: $lesser
      sort: [TIME_DESC]
    ) {
      id
      airingAt
      episode
      media {
        id
        type
        isAdult
        title { romaji english native }
        coverImage { extraLarge large }
        genres
        status
        siteUrl
      }
    }
  }
}`;

async function fetchAiringSchedules(fromTs: number, toTs: number): Promise<any[]> {
  try {
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        query: AIRING_QUERY,
        variables: { greater: fromTs, lesser: toTs },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json() as any;
    return data?.data?.Page?.airingSchedules ?? [];
  } catch (e: any) {
    console.warn("[scheduler] fetchAiringSchedules error:", e.message);
    return [];
  }
}

/* ── تحقق من DB هل أُرسل هذا التنبيه من قبل ──────────────────────────── */

function normalizeNotifTitleKey(raw: unknown): string {
  return String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, "")
    .slice(0, 48);
}

function collectEpisodeIdentityKeys(
  primaryId: number | string,
  ep: number,
  secondaryId?: number | string,
  titles?: string[],
): string[] {
  const keys = new Set<string>();
  if (primaryId) {
    keys.add(`tg_notify:${primaryId}:${ep}`);
    keys.add(`tg_channel:${primaryId}:${ep}`);
  }
  if (secondaryId && String(secondaryId) !== String(primaryId)) {
    keys.add(`tg_notify:${secondaryId}:${ep}`);
    keys.add(`tg_channel:${secondaryId}:${ep}`);
  }
  if (Array.isArray(titles)) {
    for (const t of titles) {
      const norm = normalizeNotifTitleKey(t);
      if (norm.length >= 3) {
        keys.add(`tg_title:${norm}:${ep}`);
      }
    }
  }
  return Array.from(keys);
}

async function wasNotified(
  id: number | string,
  ep: number,
  secondaryId?: number | string,
  titles?: string[],
): Promise<boolean> {
  const keys = collectEpisodeIdentityKeys(id, ep, secondaryId, titles);
  for (const k of keys) {
    if (notifiedEpisodes.has(k) || telegramNotifiedEpisodes.has(k)) return true;
  }
  try {
    for (const k of keys) {
      const rows = await sbSelect("app_config", { key: `eq.${k}` }, { limit: 1 });
      if (Array.isArray(rows) && rows.length > 0) {
        for (const allK of keys) notifiedEpisodes.add(allK);
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

async function markNotified(
  id: number | string,
  ep: number,
  secondaryId?: number | string,
  titles?: string[],
): Promise<void> {
  const keys = collectEpisodeIdentityKeys(id, ep, secondaryId, titles);
  const nowStr = String(Date.now());
  for (const k of keys) {
    notifiedEpisodes.add(k);
    telegramNotifiedEpisodes.add(k);
    try {
      await sbInsert("app_config", { key: k, value: nowStr });
    } catch { /* silent */ }
  }
}

async function clearNotified(
  id: number | string,
  ep: number,
  secondaryId?: number | string,
  titles?: string[],
): Promise<void> {
  const keys = collectEpisodeIdentityKeys(id, ep, secondaryId, titles);
  notifiedEpisodes.delete(`${id}:${ep}`);
  telegramNotifiedEpisodes.delete(`${id}:${ep}`);
  if (secondaryId) {
    notifiedEpisodes.delete(`${secondaryId}:${ep}`);
    telegramNotifiedEpisodes.delete(`${secondaryId}:${ep}`);
  }
  for (const k of keys) {
    notifiedEpisodes.delete(k);
    telegramNotifiedEpisodes.delete(k);
    try {
      await sbDelete("app_config", { key: `eq.${k}` });
    } catch { /* silent */ }
  }
}

async function sendTelegramEpisodeOnce(
  anilistId: number,
  ep: number,
  caption: string,
  poster?: string,
  meta?: EpisodeWatchMeta,
): Promise<boolean> {
  const channelId = process.env.TELEGRAM_CHANNEL_ID;
  if (!channelId || !(await getToken())) return true;

  const memoryKey = `${anilistId}:${ep}`;
  const dbKey = `tg_channel:${anilistId}:${ep}`;
  if (telegramNotifiedEpisodes.has(memoryKey) || telegramNotifiedEpisodes.has(dbKey)) return true;
  const existingFlight = telegramSendFlights.get(memoryKey);
  if (existingFlight) return existingFlight;

  const flight = Promise.resolve().then(async () => {
    const existing = await sbSelect("app_config", { key: `eq.${dbKey}` }, { limit: 1 });
    if (existing.length) {
      telegramNotifiedEpisodes.add(memoryKey);
      telegramNotifiedEpisodes.add(dbKey);
      return true;
    }

    const realAniListId = meta?.hasRealAniListId === false ? undefined : (anilistId > 0 ? anilistId : undefined);
    const hasPosterHint = Boolean(poster || realAniListId || meta?.romaji || meta?.english);
    let sent = hasPosterHint
      ? await sendChannelPhoto(poster || "", caption, {
          anilistId: realAniListId,
          title: meta?.romaji || meta?.english,
          englishTitle: meta?.english || meta?.romaji,
          type: "ANIME",
        })
      : false;
    if (!sent) {
      console.warn(`[telegram] ⛔ skipped anime channel post without real poster: ${anilistId} ep${ep}`);
      return false;
    }
    if (!sent) return false;

    telegramNotifiedEpisodes.add(memoryKey);
    telegramNotifiedEpisodes.add(dbKey);
    const saved = await sbInsert("app_config", { key: dbKey, value: String(Date.now()) });
    if (!saved) {
      const confirmed = await sbSelect("app_config", { key: `eq.${dbKey}` }, { limit: 1 });
      if (!confirmed.length) console.warn(`[telegram] episode channel marker database write failed episode=${ep}`);
    }
    console.log(`[telegram] ✅ تنبيه الحلقة أُرسل → ${anilistId} ح${ep}`);
    return true;
  });

  telegramSendFlights.set(memoryKey, flight);
  try {
    return await flight;
  } finally {
    if (telegramSendFlights.get(memoryKey) === flight) {
      telegramSendFlights.delete(memoryKey);
    }
  }
}

async function checkServerPlayableSources(animeId: number, ep: number, title: string): Promise<boolean> {
  if (!Number.isFinite(animeId) || animeId <= 0) return false;
  try {
    const params = new URLSearchParams({
      anime: String(animeId),
      ep: String(ep),
      title: title || "",
      mode: "check",
    });
    const resp = await fetch(`${internalApiBaseUrl()}/api/anime/sources-stream?${params.toString()}`, {
      headers: { Accept: "text/event-stream" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!resp.ok) return false;
    const text = await resp.text();
    return text.includes('"available":true');
  } catch {
    return false;
  }
}

async function verifyEpisodeHasValidPlayableSources(
  animeId: number,
  ep: number,
  title: string,
  extra?: { animeRiftId?: string; english?: string; hasRealAniListId?: boolean },
): Promise<boolean> {
  const effectiveAniListId = extra?.hasRealAniListId === false ? 0 : animeId;
  if (extra?.animeRiftId) {
    // Option A: check server sources & AnimeRift ar_sub in parallel; pass as soon as either confirms playable
    const serverP = checkServerPlayableSources(effectiveAniListId, ep, title);
    const riftP = verifyAnimeRiftEpisodeArabicSubPlayable({
      animeRiftId: extra.animeRiftId,
      title,
      english: extra.english,
      ep,
    });
    return await new Promise<boolean>((resolve) => {
      let remaining = 2;
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        if (ok) {
          settled = true;
          resolve(true);
          return;
        }
        remaining -= 1;
        if (remaining <= 0) {
          settled = true;
          resolve(false);
        }
      };
      serverP.then(finish, () => finish(false));
      riftP.then(finish, () => finish(false));
    });
  }

  if (await checkServerPlayableSources(effectiveAniListId, ep, title)) {
    return true;
  }
  return await verifyAnimeRiftEpisodeArabicSubPlayable({
    title,
    english: extra?.english,
    ep,
  });
}

/* ── حالة الـ scheduler ──────────────────────────────────────────────── */

let schedulerFirstRun = true;  // أول دورة: بذر الكاش بدون إرسال لتفادي إغراق Telegram
let schedulerRunning  = false;
let schedulerLastRun  = 0;
let schedulerNextRun  = 0;
let schedulerSentToday = 0;
let schedulerTimer: ReturnType<typeof setTimeout> | null = null;

const INTERVAL_MS = 10 * 60 * 1000; // كل 10 دقائق

function isStaleEpisodeDate(item: any): boolean {
  const raw = item?.updatedAt ?? item?.updated_at ?? item?.latest_episode_date;
  return isEpisodeDateStaleForNotification(raw);
}

/* ── poll the same normalized feed shown in the homepage's latest episodes ── */

async function pollAnimeSlayerDirect(): Promise<void> {
  try {
    const resp = await fetch(`${internalApiBaseUrl()}/api/anime/anslayer-latest`, {
      headers: { "User-Agent": "NovaBot/1.0", Accept: "application/json" },
      signal: AbortSignal.timeout(35_000),
    });
    if (!resp.ok) {
      console.warn(`[scheduler] latest episodes feed HTTP ${resp.status}`);
      return;
    }
    const data = await resp.json() as any;
    const list: any[] = Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data)
        ? data
        : [];

    if (!list.length) {
      console.log("[scheduler] 🔄 latest episodes feed: لا بيانات في الرد");
      return;
    }

    // عند إعادة تشغيل السيرفر، نبذر العناصر القديمة أو خارج المقدمة فقط بدون ابتلاع الحلقات الجديدة الصادرة قبل التحديث.
    if (schedulerFirstRun) {
      schedulerFirstRun = false;
      const bootRows = await sbSelect("app_config", { key: "eq.tg_scheduler_anime_bootstrapped_v2" }, { limit: 1 }).catch(() => []);
      const priorCfgRows = bootRows.length
        ? bootRows
        : await sbSelect<{ key?: string }>("app_config", {}, { select: "key", limit: 200 }).catch(() => []);
      const hasConfigHistory = priorCfgRows.some((r) => {
        const k = String(r?.key || "");
        return k.startsWith("tg_notify:") || k.startsWith("tg_channel:") || k.startsWith("tg_title:");
      });
      const hasPriorHistory = bootRows.length > 0 || hasConfigHistory || (await hasAnyAnimeEpisodeNotificationRecord());
      await sbUpsert("app_config", { key: "tg_scheduler_anime_bootstrapped_v2", value: String(Date.now()) }, "key").catch(() => {});

      // استرجاع لمرة واحدة فقط لحلقات Anime Rift الحديثة التي بُذرت بالخطأ عند إعادة تشغيل OTA قبل الإشعار.
      const backfillRows = await sbSelect("app_config", { key: "eq.tg_rift_backfill_v1" }, { limit: 1 }).catch(() => []);
      if (!backfillRows.length) {
        await sbUpsert("app_config", { key: "tg_rift_backfill_v1", value: String(Date.now()) }, "key").catch(() => {});
        let recovered = 0;
        for (let idx = 0; idx < list.length && idx < 12; idx++) {
          const item = list[idx];
          if (!isEligibleForRiftBackfillRecovery(item, idx)) continue;
          const anilistId = Number(item.animeId || item.anilistId || 0);
          const anslayerId = Number(item.anslayerId || item.sourceId || 0);
          const primaryId = anilistId || anslayerId;
          const ep = Number(item.episode);
          if (!primaryId || !ep) continue;
          const titles = [
            item.name,
            item.romaji,
            item.english,
            item.titleAr,
            ...(Array.isArray(item.titleVariants) ? item.titleVariants : []),
          ].filter(Boolean);
          const alreadySaved = await hasEpisodeNotificationRecord({
            episode: ep,
            animeId: primaryId,
            secondaryId: anslayerId !== primaryId ? anslayerId : undefined,
            titles,
          });
          if (alreadySaved) continue;
          await clearNotified(primaryId, ep, anslayerId !== primaryId ? anslayerId : undefined, titles);
          recovered++;
          if (recovered >= 4) break;
        }
        if (recovered > 0) {
          console.log(`[scheduler] 🔄 أحدث الحلقات backfill: cleared_unnotified=${recovered}`);
        }
      }

      let seeded = 0;
      for (let idx = 0; idx < list.length; idx++) {
        const item = list[idx];
        if (!shouldSilentlySeedOnStartup(item, idx, { hasPriorHistory })) continue;
        const anilistId = Number(item.animeId || item.anilistId || 0);
        const anslayerId = Number(item.anslayerId || item.sourceId || 0);
        const primaryId = anilistId || anslayerId;
        const ep = Number(item.episode);
        if (!primaryId || !ep) continue;
        const titles = [
          item.name,
          item.romaji,
          item.english,
          item.titleAr,
          ...(Array.isArray(item.titleVariants) ? item.titleVariants : []),
        ].filter(Boolean);
        await markNotified(primaryId, ep, anslayerId !== primaryId ? anslayerId : undefined, titles);
        seeded++;
      }
      console.log(`[scheduler] 🌱 أحدث الحلقات startup: seeded=${seeded} priorHistory=${hasPriorHistory}`);
    }

    let sent = 0;
    for (let idx = 0; idx < list.length; idx++) {
      const item = list[idx];
      const anilistId = Number(item.animeId || item.anilistId || 0);
      const anslayerId = Number(item.anslayerId || item.sourceId || 0);
      const primaryId = anilistId || anslayerId;
      const ep = Number(item.episode);
      if (!primaryId || !ep) continue;

      const titles = [
        item.name,
        item.romaji,
        item.english,
        item.titleAr,
        ...(Array.isArray(item.titleVariants) ? item.titleVariants : []),
      ].filter(Boolean);

      // تحقق من AniList ID + sourceId + العناوين المطبّعة لمنع أي تكرار نهائياً
      if (await wasNotified(primaryId, ep, anslayerId !== primaryId ? anslayerId : undefined, titles)) {
        continue;
      }

      // الحلقات التي تقع في ذيل القائمة (بعد أول 12 عنصر في أحدث الحلقات) أو ذات تاريخ قديم
      // يتم بذرها بصمت ولا يُرسل عنها إشعار؛ الإشعارات مقتصرة فقط على الحلقات الجديدة الظاهرة في مقدمة أحدث الحلقات.
      if (idx >= 12 || isStaleEpisodeDate(item)) {
        await markNotified(primaryId, ep, anslayerId !== primaryId ? anslayerId : undefined, titles);
        continue;
      }

      const name = item.english || item.romaji || item.name || "أنمي";
      const cover = item.cover || "";

      // فحص توفر الحلقة في سيرفرات المشاهدة أو أنمي ريفت أولاً قبل الإشعار
      const isAvail = await verifyEpisodeHasValidPlayableSources(primaryId, ep, name, {
        animeRiftId: item.animeRiftId ? String(item.animeRiftId) : undefined,
        english: item.english || item.name || name,
        hasRealAniListId: anilistId > 0,
      });
      if (!isAvail) {
        console.log(`[scheduler] ⏳ لم تتوفر بعد بسيرفرات التطبيق: ${name} ح${ep} — تخطّي الإشعار`);
        continue;
      }

      console.log(`[scheduler] 🎯 حلقة جديدة في أحدث الحلقات (#${idx + 1}): ${name} ح${ep}`);

      try {
        if (await notifyNewEpisode(primaryId, name, ep, cover || undefined, {
          romaji: item.romaji || item.name || name,
          english: item.english || item.name || name,
          anslayerId: anslayerId || undefined,
          site: item.source || undefined,
          cover: cover || undefined,
          hasRealAniListId: anilistId > 0,
          secondaryId: anslayerId !== primaryId ? anslayerId : undefined,
          titles,
        })) {
          sent++;
          schedulerSentToday++;
          await markNotified(primaryId, ep, anslayerId !== primaryId ? anslayerId : undefined, titles);
        }
      } catch (e: any) {
        console.warn(`[scheduler] notify error (${name}): ${e.message}`);
      }

      // فاصل بين الرسائل لتجنب Telegram rate-limit
      if (sent >= 6) break;
      await new Promise(r => setTimeout(r, 1_500));
    }

    if (sent > 0) {
      console.log(`[scheduler] 📨 أحدث الحلقات: أُرسل ${sent} إشعار`);
    } else {
      console.log("[scheduler] 📭 أحدث الحلقات: لا حلقات جديدة");
    }
  } catch (e: any) {
    console.warn("[scheduler] latest episodes poll error:", e.message);
  }
}


/* ── إشعارات الأقسام المدبلجة + المانجا والمانهوا (بلا تكرار نهائياً) ──── */

let dubbedSchedulerFirstRun = true;
let cartoonCatalogFirstRun = true;
let donghuaSchedulerFirstRun = true;
let mangaSchedulerFirstRun = true;
let newsSchedulerFirstRun = true;

async function shouldSilentlySeedPoller(bootKey: string): Promise<boolean> {
  try {
    const rows = await sbSelect("app_config", { key: `eq.${bootKey}` }, { limit: 1 });
    if (Array.isArray(rows) && rows.length > 0) return false;
    await sbUpsert("app_config", { key: bootKey, value: new Date().toISOString() }, "key").catch(() => {});
    return true;
  } catch {
    return false;
  }
}

async function hasAnyNotifKeys(keys: string[]): Promise<boolean> {
  for (const k of keys) {
    if (notifiedEpisodes.has(k) || telegramNotifiedEpisodes.has(k)) return true;
  }
  try {
    for (const k of keys) {
      const rows = await sbSelect("app_config", { key: `eq.${k}` }, { limit: 1 });
      if (Array.isArray(rows) && rows.length > 0) {
        for (const allK of keys) {
          notifiedEpisodes.add(allK);
          telegramNotifiedEpisodes.add(allK);
        }
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

async function markNotifKeys(keys: string[]): Promise<void> {
  const nowStr = String(Date.now());
  for (const k of keys) {
    notifiedEpisodes.add(k);
    telegramNotifiedEpisodes.add(k);
    try {
      await sbInsert("app_config", { key: k, value: nowStr });
    } catch { /* silent */ }
  }
}

function truncateStoryForTelegram(raw: unknown, maxChars = 270): string {
  const clean = String(raw || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > maxChars * 0.65 ? cut.slice(0, lastSpace) : cut).trim()}...`;
}

function buildDubbedEpisodeCaption(item: any): string {
  const kind = String(item?.dubbedKind || "");
  const sectionBadge =
    kind === "dubbed-anime"
      ? "🎙️ أنمي مدبلج"
      : kind === "aw-dubbed"
        ? "🎬 أنيميشن مدبلج"
        : "📺 كرتون مدبلج 2";
  const title = String(item?.titleAr || item?.name || "عمل مدبلج").trim();
  const isMovie = Boolean(item?.isMovie);
  const epNum = Number(item?.episode || 1);
  const epLine = isMovie
    ? "🎞️ <b>فيلم كامل</b> · دبلجة عربية عالية الجودة وبدون إعلانات"
    : `🎬 <b>الحلقة ${escapeTelegramHtml(epNum)}</b> · دبلجة عربية عالية الجودة وبدون تقطيع`;
  const watchUrl = buildTelegramDubbedWatchUrl(item);
  const watchCta = isMovie
    ? `▶️ <b>شاهد الفيلم مباشرة:</b> <a href="${escapeTelegramHtml(watchUrl)}">اضغط هنا لفتح الفيلم</a>`
    : `▶️ <b>شاهد الحلقة مباشرة:</b> <a href="${escapeTelegramHtml(watchUrl)}">اضغط هنا لفتح الحلقة ${escapeTelegramHtml(epNum)}</a>`;
  return [
    `🍿 <b>حان وقت المتعة! إصدار مدبلج جديد أصبح متاحاً الآن على نوفا 🔥</b>`,
    `🏷️ <b>${sectionBadge}</b>`,
    ``,
    `✨ <b>${escapeTelegramHtml(title)}</b>`,
    epLine,
    ``,
    watchCta,
    ``,
    `━━━━━━━━━━━━━━━`,
    `📱 <b>تطبيق الهاتف (APK):</b> <a href="${getApkDownloadUrl()}">تحميل مباشر</a>`,
    `📺 <b>كود التلفاز (Downloader):</b> <code>${TV_DOWNLOADER_CODE}</code>`,
    `🌐 <b>الموقع:</b> ${getSiteUrl()}`,
  ].join("\n");
}

function buildDubbedMarkup(item?: any): TelegramInlineMarkup {
  const watchUrl = item ? buildTelegramDubbedWatchUrl(item) : getSiteUrl();
  return {
    inline_keyboard: [
      [
        { text: "▶️ شاهد الآن", url: watchUrl },
        { text: "📲 تحميل التطبيق", url: getApkDownloadUrl() },
      ],
    ],
  };
}

function buildMangaCaption(item: any, story: string): string {
  const isManhua = item?.typeLabel === "مانها";
  const isManhwa = item?.source === "manhwa" || item?.typeLabel === "مانهوا" || isManhua;
  const typeBadge = isManhua ? "🇨🇳 مانها ملونة" : isManhwa ? "🇰🇷 مانهوا ملونة" : "🇯🇵 مانجا مترجمة";
  const titleAr = String(item?.arabicTitle || item?.title || "عمل جديد").trim();
  const titleEn = String(item?.englishTitle || "").trim();
  const chNum = Number(item?.latestChapter || 0);
  const isChapterUpdate = Number.isFinite(chNum) && chNum > 0;
  const headline = isChapterUpdate
    ? `⚡ <b>فصل جديد متاح الآن.. استعد لأحداث مشوّقة! 🔥</b>`
    : `📚 <b>عمل جديد ينضم لمكتبة نوفا الآن! 🔥</b>`;

  const lines: string[] = [
    headline,
    `<b>${typeBadge}</b>`,
    ``,
    `✨ <b>${escapeTelegramHtml(titleAr)}</b>`,
  ];
  if (titleEn && titleEn.toLowerCase() !== titleAr.toLowerCase()) {
    lines.push(`🏷️ ${escapeTelegramHtml(titleEn)}`);
  }
  if (isChapterUpdate) {
    lines.push(`📑 <b>الفصل ${escapeTelegramHtml(chNum)}</b> · متاح الآن للقراءة بجودة عالية وبدون إنترنت`);
  }
  const excerpt = truncateStoryForTelegram(story, 260);
  if (excerpt) {
    lines.push(``);
    lines.push(`📖 <b>لمحة عن القصة:</b>`);
    lines.push(`${escapeTelegramHtml(excerpt)}`);
  }
  const mangaUrl = buildTelegramMangaWatchUrl(item);
  lines.push(``);
  if (item?.id || item?.mangaId) {
    lines.push(`📖 <b>اقرأ مباشرة:</b> <a href="${escapeTelegramHtml(mangaUrl)}">اضغط هنا لفتح ${isChapterUpdate ? `الفصل ${escapeTelegramHtml(chNum)}` : "العمل"}</a>`);
  }
  lines.push(`🔒 <b>حصرياً داخل تطبيق Anime NOVA</b> (يدعم التحميل والقراءة أوفلاين!)`);
  lines.push(`━━━━━━━━━━━━━━━`);
  lines.push(`📱 <b>حمّل التطبيق الآن:</b> <a href="${getApkDownloadUrl()}">تحميل مباشر (APK)</a>`);
  lines.push(`📺 <b>كود التلفاز (Downloader):</b> <code>${TV_DOWNLOADER_CODE}</code>`);
  return lines.join("\n");
}

function buildAppOnlyMarkup(label = "📲 تحميل تطبيق Anime NOVA"): TelegramInlineMarkup {
  return {
    inline_keyboard: [[{ text: label, url: getApkDownloadUrl() }]],
  };
}

function collectDubbedKeys(item: any): string[] {
  const kind = String(item?.dubbedKind || item?.source || "dubbed").trim();
  const keyRaw = String(item?.dubbedSlug || item?.awKey || item?.sd2Slug || item?.id || "").trim().toLowerCase();
  const ep = Math.max(1, Number(item?.episode || 1) || 1);
  const keys = new Set<string>();
  if (keyRaw) keys.add(`tg_dubbed:${kind}:${keyRaw}:${ep}`);
  for (const t of [item?.titleAr, item?.name, item?.english]) {
    const norm = normalizeNotifTitleKey(t);
    if (norm.length >= 3) keys.add(`tg_dubbed_t:${kind}:${norm}:${ep}`);
  }
  return Array.from(keys);
}

function collectMangaKeys(item: any): string[] {
  const id = String(item?.id || item?.slug || "").trim().toLowerCase();
  const chNum = Number(item?.latestChapter || 0);
  const chTag = Number.isFinite(chNum) && chNum > 0 ? `ch${chNum}` : "new";
  const keys = new Set<string>();
  if (id) keys.add(`tg_manga:${id}:${chTag}`);
  for (const t of [item?.arabicTitle, item?.englishTitle, item?.title]) {
    const norm = normalizeNotifTitleKey(t);
    if (norm.length >= 3) keys.add(`tg_manga_t:${norm}:${chTag}`);
  }
  return Array.from(keys);
}

async function pollDubbedLatest(): Promise<void> {
  try {
    const resp = await fetch(`${internalApiBaseUrl()}/api/dubbed/latest-episodes?mode=all`, {
      headers: { "User-Agent": "NovaBot/1.0", Accept: "application/json" },
      signal: AbortSignal.timeout(25_000),
    });
    if (!resp.ok) return;
    const data = (await resp.json()) as any;
    const list: any[] = Array.isArray(data?.items) ? data.items : [];
    if (!list.length) return;

    // أول دورة فقط على الإطلاق (محفوظة في DB حتى لا تضيع الحلقات بعد إعادة تشغيل PM2)
    if (dubbedSchedulerFirstRun) {
      dubbedSchedulerFirstRun = false;
      if (await shouldSilentlySeedPoller("tg_boot_dubbed_v2")) {
        for (const item of list) {
          const keys = collectDubbedKeys(item);
          if (keys.length) await markNotifKeys(keys);
        }
        console.log(`[scheduler] 🌱 dubbed latest startup: seeded=${list.length}`);
        return;
      }
    }

    const channelId = process.env.TELEGRAM_CHANNEL_ID;
    const tok = await getToken().catch(() => null);

    let sent = 0;
    for (let idx = 0; idx < list.length; idx++) {
      const item = list[idx];
      const keys = collectDubbedKeys(item);
      if (!keys.length) continue;
      if (await hasAnyNotifKeys(keys)) continue;

      // أرسل فقط لأحدث العناصر في المقدمة، وبذر البقية بصمت
      // Scan top 24 interleaved latest updates across all 4 sources (AW, Azorafly, Team X, MangaTuk), capped at 5 sends per cycle
      if (idx >= 24) {
        await markNotifKeys(keys);
        continue;
      }

      const caption = buildDubbedEpisodeCaption(item);
      const rawPoster = typeof item?.cover === "string" && /^https?:\/\//i.test(item.cover) ? item.cover : "";
      const poster = isPlaceholderPosterUrl(rawPoster) ? "" : rawPoster;
      const photoSent = (channelId && tok) ? await sendChannelPhoto(poster, caption, { title: String(item?.english || item?.name || ""), englishTitle: String(item?.titleAr || ""), type: "ANIME" }) : false;
      if (!photoSent && channelId && tok) {
        console.warn(`[telegram] ⛔ skipped dubbed channel post without real poster: ${String(item?.titleAr || item?.name || "?")}`);
      }
      const delivered = photoSent;
      // سجل الحلقة المدبلجة الجديدة في قائمة أحدث الحلقات (آخر 14 يوماً) حتى تظهر للمستخدمين
      await recordDubbedRecentRelease(item).catch(() => {});
      const dubbedKindRaw = String(item?.dubbedKind || item?.source || "dubbed").trim().toLowerCase();
      const alertContentKind =
        dubbedKindRaw === "dubbed-anime"
          ? "dubbed-anime"
          : dubbedKindRaw === "aw-dubbed"
            ? "aw-dubbed"
            : "dubbed";
      const alertContentKey =
        alertContentKind === "dubbed-anime"
          ? String(item?.dubbedSlug || item?.id || "").trim()
          : alertContentKind === "aw-dubbed"
            ? String(item?.awKey || item?.awSeries || item?.id || "").trim()
            : item?.sd2Slug
              ? `sd2:${String(item.sd2Slug).trim()}`
              : String(item?.id || item?.titleAr || item?.name || "").trim();
      const epNum = Math.max(1, Number(item?.episode || 1) || 1);
      const dubbedTitle = String(item?.titleAr || item?.name || "عمل مدبلج").trim();
      const dubbedEventKey = `dubbed:${alertContentKind}:${alertContentKey || "item"}:${item?.isMovie ? "movie" : epNum}`;
      const bellPush = await sendSubscribedAlertPush({
        contentKind: alertContentKind,
        contentKey: alertContentKey,
        title: dubbedTitle,
        titleAr: dubbedTitle,
        english: String(item?.english || item?.name || ""),
        episode: epNum,
        isMovie: Boolean(item?.isMovie),
        posterUrl: poster || undefined,
        eventKey: dubbedEventKey,
        sectionLabel: String(item?.sectionLabel || "مدبلج"),
        routeData: {
          ...(item?.dubbedSlug ? { slug: String(item.dubbedSlug) } : {}),
          ...(item?.awKey ? { awKey: String(item.awKey) } : {}),
          ...(item?.awSeries ? { awSeries: String(item.awSeries) } : {}),
          ...(item?.sd2Slug ? { sd2Slug: String(item.sd2Slug) } : {}),
          ...(item?.isMovie ? { isMovie: "1" } : {}),
        },
      }).catch((err) => {
        console.warn("[push] dubbed bell push failed:", err instanceof Error ? err.message : String(err));
        return { matchedTokens: [] as string[], summary: null };
      });
      const broadcastPush = await sendNewDubbedEpisodePushDetailed({
        contentKind: alertContentKind,
        dubbedKind: dubbedKindRaw,
        contentKey: alertContentKey,
        title: dubbedTitle,
        titleAr: dubbedTitle,
        episode: epNum,
        isMovie: Boolean(item?.isMovie),
        sectionLabel: String(item?.sectionLabel || "مدبلج"),
        posterUrl: poster || undefined,
        slug: item?.dubbedSlug ? String(item.dubbedSlug) : undefined,
        awKey: item?.awKey ? String(item.awKey) : undefined,
        awSeries: item?.awSeries ? String(item.awSeries) : undefined,
        sd2Slug: item?.sd2Slug ? String(item.sd2Slug) : undefined,
        eventKey: dubbedEventKey,
        excludeTokens: bellPush.matchedTokens.length ? new Set(bellPush.matchedTokens) : undefined,
      }).catch((err) => {
        console.warn("[push] dubbed broadcast push failed:", err instanceof Error ? err.message : String(err));
        return null;
      });
      const dubbedLinkPath =
        alertContentKind === "dubbed-anime" && item?.dubbedSlug
          ? `/dubbed-anime/${encodeURIComponent(String(item.dubbedSlug))}`
          : alertContentKind === "aw-dubbed" && item?.awKey
            ? `/aw-dubbed/${encodeURIComponent(String(item.awKey))}`
            : item?.sd2Slug
              ? `/dubbed/${encodeURIComponent(String(item.sd2Slug))}?provider=sd2&slug=${encodeURIComponent(String(item.sd2Slug))}`
              : "/dubbed";
      if (delivered || bellPush.matchedTokens.length > 0 || broadcastPush?.queueReady) {
        await markNotifKeys(keys);
        sent++;
        schedulerSentToday++;
        await saveNotification({
          type: "dubbed_episode",
          title: dubbedTitle,
          body: item?.isMovie ? `${item?.sectionLabel || "مدبلج"} · فيلم متاح الآن` : `${item?.sectionLabel || "مدبلج"} · الحلقة ${epNum}`,
          image_url: poster || undefined,
          link_path: dubbedLinkPath,
          episode_num: epNum,
        }).catch(() => {});
        console.log(`[scheduler] 🎙️ أُرسل إشعار مدبلج → ${item?.sectionLabel} · ${dubbedTitle} ح${epNum} (push=${broadcastPush?.targets ?? 0}, bell=${bellPush.matchedTokens.length})`);
        await new Promise((r) => setTimeout(r, 1_500));
      }
      if (sent >= 5) break;
    }
  } catch (e: any) {
    console.warn("[scheduler] dubbed latest poll error:", e?.message || String(e));
  }
}


async function pollSubscribedCartoonAlerts(): Promise<void> {
  try {
    const [dubbedRows, dubbedAnimeRows, awDubbedRows] = await Promise.all([
      sbSelect<{ content_kind: string; content_key: string; title: string; title_ar?: string | null; poster_url?: string | null }>("mobile_episode_alerts", { content_kind: "eq.dubbed" }, { limit: 500 }),
      sbSelect<{ content_kind: string; content_key: string; title: string; title_ar?: string | null; poster_url?: string | null }>("mobile_episode_alerts", { content_kind: "eq.dubbed-anime" }, { limit: 300 }),
      sbSelect<{ content_kind: string; content_key: string; title: string; title_ar?: string | null; poster_url?: string | null }>("mobile_episode_alerts", { content_kind: "eq.aw-dubbed" }, { limit: 300 }),
    ]);

    const uniqueShows = new Map<string, {
      provider: "sp" | "carateen";
      showId: string;
      contentKey: string;
      title: string;
      titleAr: string;
      posterUrl: string;
    }>();
    const uniqueSd2 = new Map<string, { slug: string; contentKey: string; title: string; titleAr: string; posterUrl: string }>();

    for (const row of dubbedRows) {
      const parsed = parseCartoonAlertKey(row.content_key);
      if (!parsed) continue;
      if (parsed.provider === "sp" || parsed.provider === "carateen") {
        const mapKey = `${parsed.provider}:${parsed.showId}`;
        if (!uniqueShows.has(mapKey)) {
          uniqueShows.set(mapKey, {
            provider: parsed.provider,
            showId: parsed.showId,
            contentKey: mapKey,
            title: String(row.title_ar || row.title || mapKey).trim(),
            titleAr: String(row.title_ar || row.title || "").trim(),
            posterUrl: String(row.poster_url || "").trim(),
          });
        }
      } else if (parsed.provider === "sd2") {
        const mapKey = `sd2:${parsed.slug}`;
        if (!uniqueSd2.has(mapKey)) {
          uniqueSd2.set(mapKey, {
            slug: parsed.slug,
            contentKey: mapKey,
            title: String(row.title_ar || row.title || parsed.slug).trim(),
            titleAr: String(row.title_ar || row.title || "").trim(),
            posterUrl: String(row.poster_url || "").trim(),
          });
        }
      }
    }

    // 1. Subscribed sd2 (ستارديما) bell alerts
    for (const show of uniqueSd2.values()) {
      try {
        const resp = await fetch(
          `${internalApiBaseUrl()}/api/dubbed/sd2/episodes?slug=${encodeURIComponent(show.slug)}&refresh=1`,
          { headers: { "User-Agent": "NovaBot/1.0", Accept: "application/json" }, signal: AbortSignal.timeout(15_000) },
        );
        if (!resp.ok) continue;
        const json = (await resp.json().catch(() => null)) as { image?: string; episodes?: Array<{ epId?: string; number?: number; title?: string; thumbnail?: string }> } | null;
        const episodes = Array.isArray(json?.episodes) ? json.episodes : [];
        if (!episodes.length) continue;
        const wmKey = `bell_wm:dubbed:${show.contentKey}`;
        const wmRows = await sbSelect<{ value: string }>("app_config", { key: `eq.${wmKey}` }, { limit: 1 });
        let prevState: { knownIds?: string[]; maxNumber?: number; count?: number } | null = null;
        if (wmRows[0]?.value) { try { prevState = JSON.parse(wmRows[0].value); } catch { prevState = null; } }
        const diff = detectNewEpisodesByWatermark(prevState, episodes);
        await sbUpsert("app_config", { key: wmKey, value: JSON.stringify(diff.nextState) }, "key").catch(() => {});
        if (diff.isSeed || !diff.newEpisodes.length) continue;
        for (const ep of diff.newEpisodes.slice(-2)) {
          const poster = show.posterUrl || json?.image || ep.thumbnail || undefined;
          const epEventKey = `sd2:${show.slug}:${ep.epId || ep.number}`;
          const bellPush = await sendSubscribedAlertPush({
            contentKind: "dubbed",
            contentKey: show.contentKey,
            title: show.title,
            titleAr: show.titleAr || show.title,
            episode: ep.number,
            posterUrl: poster,
            eventKey: epEventKey,
            sectionLabel: "ستارديما مدبلج",
            routeData: { sd2Slug: show.slug, ...(ep.epId ? { epId: String(ep.epId) } : {}) },
          });
          await sendNewDubbedEpisodePushDetailed({
            contentKind: "dubbed",
            contentKey: show.contentKey,
            sd2Slug: show.slug,
            title: show.title,
            titleAr: show.titleAr || show.title,
            episode: ep.number,
            sectionLabel: "ستارديما مدبلج",
            posterUrl: poster,
            eventKey: epEventKey,
            excludeTokens: bellPush.matchedTokens.length ? new Set(bellPush.matchedTokens) : undefined,
          }).catch(() => null);
        }
      } catch (e: any) {
        console.warn(`[scheduler] sd2 bell check failed for ${show.contentKey}:`, e?.message || String(e));
      }
    }

    // 2. Subscribed dubbed-anime (AnimeZid) bell alerts
    const uniqueDubbedAnime = new Map<string, { slug: string; title: string; titleAr: string; posterUrl: string }>();
    for (const row of dubbedAnimeRows) {
      const slug = String(row.content_key || "").trim();
      if (!slug || uniqueDubbedAnime.has(slug)) continue;
      uniqueDubbedAnime.set(slug, {
        slug,
        title: String(row.title_ar || row.title || slug).trim(),
        titleAr: String(row.title_ar || row.title || "").trim(),
        posterUrl: String(row.poster_url || "").trim(),
      });
    }
    for (const show of uniqueDubbedAnime.values()) {
      try {
        const resp = await fetch(
          `${internalApiBaseUrl()}/api/dubbed/animezid/detail?slug=${encodeURIComponent(show.slug)}`,
          { headers: { "User-Agent": "NovaBot/1.0", Accept: "application/json" }, signal: AbortSignal.timeout(15_000) },
        );
        if (!resp.ok) continue;
        const json = (await resp.json().catch(() => null)) as { poster?: string; episodes?: Array<{ id?: string; epId?: string; number?: number; ep?: number; title?: string }> } | null;
        const rawEps = Array.isArray(json?.episodes) ? json.episodes : [];
        if (!rawEps.length) continue;
        const episodes = rawEps.map((e, i) => ({ epId: String(e.epId || e.id || e.number || e.ep || i + 1), number: Number(e.number || e.ep || i + 1), title: String(e.title || "") }));
        const wmKey = `bell_wm:dubbed-anime:${show.slug}`;
        const wmRows = await sbSelect<{ value: string }>("app_config", { key: `eq.${wmKey}` }, { limit: 1 });
        let prevState: { knownIds?: string[]; maxNumber?: number; count?: number } | null = null;
        if (wmRows[0]?.value) { try { prevState = JSON.parse(wmRows[0].value); } catch { prevState = null; } }
        const diff = detectNewEpisodesByWatermark(prevState, episodes);
        await sbUpsert("app_config", { key: wmKey, value: JSON.stringify(diff.nextState) }, "key").catch(() => {});
        if (diff.isSeed || !diff.newEpisodes.length) continue;
        for (const ep of diff.newEpisodes.slice(-2)) {
          const poster = show.posterUrl || json?.poster || undefined;
          const epEventKey = `dubbed:dubbed-anime:${show.slug}:${ep.number}`;
          const bellPush = await sendSubscribedAlertPush({
            contentKind: "dubbed-anime",
            contentKey: show.slug,
            title: show.title,
            titleAr: show.titleAr || show.title,
            episode: ep.number,
            posterUrl: poster,
            eventKey: epEventKey,
            sectionLabel: "أنمي مدبلج",
            routeData: { slug: show.slug },
          });
          await sendNewDubbedEpisodePushDetailed({
            contentKind: "dubbed-anime",
            dubbedKind: "dubbed-anime",
            contentKey: show.slug,
            dubbedSlug: show.slug,
            title: show.title,
            titleAr: show.titleAr || show.title,
            episode: ep.number,
            sectionLabel: "أنمي مدبلج",
            posterUrl: poster,
            eventKey: epEventKey,
            excludeTokens: bellPush.matchedTokens.length ? new Set(bellPush.matchedTokens) : undefined,
          }).catch(() => null);
        }
      } catch (e: any) {
        console.warn(`[scheduler] dubbed-anime bell check failed for ${show.slug}:`, e?.message || String(e));
      }
    }

    // 3. Subscribed aw-dubbed bell alerts
    const uniqueAw = new Map<string, { awKey: string; title: string; titleAr: string; posterUrl: string }>();
    for (const row of awDubbedRows) {
      const awKey = String(row.content_key || "").trim();
      if (!awKey || uniqueAw.has(awKey)) continue;
      uniqueAw.set(awKey, {
        awKey,
        title: String(row.title_ar || row.title || awKey).trim(),
        titleAr: String(row.title_ar || row.title || "").trim(),
        posterUrl: String(row.poster_url || "").trim(),
      });
    }
    for (const show of uniqueAw.values()) {
      try {
        const resp = await fetch(
          `${internalApiBaseUrl()}/api/aw-dubbed/episodes?series=${encodeURIComponent(show.awKey)}`,
          { headers: { "User-Agent": "NovaBot/1.0", Accept: "application/json" }, signal: AbortSignal.timeout(15_000) },
        );
        if (!resp.ok) continue;
        const json = (await resp.json().catch(() => null)) as { episodes?: Array<{ number?: number; ep_number?: number; title?: string }> } | null;
        const rawEps = Array.isArray(json?.episodes) ? json.episodes : [];
        if (!rawEps.length) continue;
        const episodes = rawEps.map((e, i) => {
          const num = Number(e.number ?? e.ep_number ?? i + 1);
          return { epId: String(num), number: num, title: String(e.title || "") };
        });
        const wmKey = `bell_wm:aw-dubbed:${show.awKey}`;
        const wmRows = await sbSelect<{ value: string }>("app_config", { key: `eq.${wmKey}` }, { limit: 1 });
        let prevState: { knownIds?: string[]; maxNumber?: number; count?: number } | null = null;
        if (wmRows[0]?.value) { try { prevState = JSON.parse(wmRows[0].value); } catch { prevState = null; } }
        const diff = detectNewEpisodesByWatermark(prevState, episodes);
        await sbUpsert("app_config", { key: wmKey, value: JSON.stringify(diff.nextState) }, "key").catch(() => {});
        if (diff.isSeed || !diff.newEpisodes.length) continue;
        for (const ep of diff.newEpisodes.slice(-2)) {
          const poster = show.posterUrl || undefined;
          const epEventKey = `dubbed:aw-dubbed:${show.awKey}:${ep.number}`;
          const bellPush = await sendSubscribedAlertPush({
            contentKind: "aw-dubbed",
            contentKey: show.awKey,
            title: show.title,
            titleAr: show.titleAr || show.title,
            episode: ep.number,
            posterUrl: poster,
            eventKey: epEventKey,
            sectionLabel: "أنمي مدبلج",
            routeData: { awKey: show.awKey, awSeries: show.awKey },
          });
          await sendNewDubbedEpisodePushDetailed({
            contentKind: "aw-dubbed",
            dubbedKind: "aw-dubbed",
            contentKey: show.awKey,
            awKey: show.awKey,
            awSeries: show.awKey,
            title: show.title,
            titleAr: show.titleAr || show.title,
            episode: ep.number,
            sectionLabel: "أنمي مدبلج",
            posterUrl: poster,
            eventKey: epEventKey,
            excludeTokens: bellPush.matchedTokens.length ? new Set(bellPush.matchedTokens) : undefined,
          }).catch(() => null);
        }
      } catch (e: any) {
        console.warn(`[scheduler] aw-dubbed bell check failed for ${show.awKey}:`, e?.message || String(e));
      }
    }

    if (!uniqueShows.size) return;

    for (const show of uniqueShows.values()) {
      try {
        const resp = await fetch(
          `${internalApiBaseUrl()}/api/dubbed/carateen/episodes?provider=${encodeURIComponent(show.provider)}&showId=${encodeURIComponent(show.showId)}&refresh=1`,
          { headers: { "User-Agent": "NovaBot/1.0", Accept: "application/json" }, signal: AbortSignal.timeout(15_000) },
        );
        if (!resp.ok) continue;
        const json = await resp.json().catch(() => null) as { episodes?: Array<{ epId?: string; number?: number; title?: string; thumbnail?: string }> } | null;
        const episodes = Array.isArray(json?.episodes) ? json.episodes : [];
        if (!episodes.length) continue;

        const wmKey = `bell_wm:dubbed:${show.contentKey}`;
        const wmRows = await sbSelect<{ value: string }>("app_config", { key: `eq.${wmKey}` }, { limit: 1 });
        let prevState: { knownIds?: string[]; maxNumber?: number; count?: number } | null = null;
        if (wmRows[0]?.value) {
          try { prevState = JSON.parse(wmRows[0].value); } catch { prevState = null; }
        }

        const diff = detectNewEpisodesByWatermark(prevState, episodes);
        await sbUpsert("app_config", { key: wmKey, value: JSON.stringify(diff.nextState) }, "key").catch(() => {});

        if (diff.isSeed) {
          console.log(`[scheduler] 🌱 seeded cartoon bell watermark ${show.contentKey} (${show.title}) episodes=${episodes.length}`);
          continue;
        }
        if (!diff.newEpisodes.length) continue;

        // Send alert for the latest newly added episode (max 2 per show per cycle to avoid spam)
        for (const ep of diff.newEpisodes.slice(-2)) {
          const poster = show.posterUrl || ep.thumbnail || undefined;
          const sectionLabel = show.provider === "sp" ? "سبيستون / كرتون" : "كرتون";
          const epEventKey = `cartoon:${show.contentKey}:${ep.epId || ep.number}`;
          const bellPush = await sendSubscribedAlertPush({
            contentKind: "dubbed",
            contentKey: show.contentKey,
            title: show.title,
            titleAr: show.titleAr || show.title,
            episode: ep.number,
            posterUrl: poster,
            eventKey: epEventKey,
            sectionLabel,
            routeData: {
              provider: show.provider,
              showId: show.showId,
              ...(ep.epId ? { epId: String(ep.epId) } : {}),
            },
          });
          const broadcastPush = await sendNewDubbedEpisodePushDetailed({
            contentKind: "dubbed",
            contentKey: show.contentKey,
            provider: show.provider,
            showId: show.showId,
            epId: ep.epId ? String(ep.epId) : undefined,
            title: show.title,
            titleAr: show.titleAr || show.title,
            episode: ep.number,
            sectionLabel,
            posterUrl: poster,
            eventKey: epEventKey,
            excludeTokens: bellPush.matchedTokens.length ? new Set(bellPush.matchedTokens) : undefined,
          }).catch((err) => {
            console.warn(`[push] cartoon broadcast failed ${show.contentKey}:`, err instanceof Error ? err.message : String(err));
            return null;
          });
          await saveNotification({
            type: "dubbed_episode",
            title: show.titleAr || show.title,
            body: `${sectionLabel} · الحلقة ${ep.number}`,
            image_url: poster,
            link_path: `/dubbed/${encodeURIComponent(show.showId)}?provider=${encodeURIComponent(show.provider)}&showId=${encodeURIComponent(show.showId)}`,
            episode_num: ep.number,
          }).catch(() => {});
          console.log(`[scheduler] 📺 cartoon push ${show.contentKey} ep=${ep.number} push=${broadcastPush?.targets ?? 0} bell=${bellPush.matchedTokens.length}`);
        }
      } catch (showErr: any) {
        console.warn(`[scheduler] cartoon bell check failed for ${show.contentKey}:`, showErr?.message || String(showErr));
      }
    }
  } catch (err: any) {
    console.warn("[scheduler] pollSubscribedCartoonAlerts error:", err?.message || String(err));
  }
}

async function pollCartoonCatalogLatest(): Promise<void> {
  try {
    const providers: Array<{ id: "sp" | "carateen"; label: string }> = [
      { id: "sp", label: "سبيستون / كرتون" },
      { id: "carateen", label: "كرتون" },
    ];
    const allItems: Array<{ provider: "sp" | "carateen"; label: string; item: any }> = [];
    for (const p of providers) {
      try {
        const resp = await fetch(
          `${internalApiBaseUrl()}/api/dubbed/carateen/catalog?page=1&limit=12&provider=${p.id}`,
          { headers: { "User-Agent": "NovaBot/1.0", Accept: "application/json" }, signal: AbortSignal.timeout(15_000) },
        );
        if (!resp.ok) continue;
        const json = (await resp.json().catch(() => null)) as { results?: any[] } | null;
        const rows = Array.isArray(json?.results) ? json.results : [];
        for (const item of rows) {
          const numericId = Number(item?.id || 0);
          if (!Number.isFinite(numericId) || numericId <= 0) continue;
          allItems.push({ provider: p.id, label: p.label, item });
        }
      } catch (e: any) {
        console.warn(`[scheduler] cartoon catalog fetch failed provider=${p.id}:`, e?.message || String(e));
      }
    }
    if (!allItems.length) return;

    if (cartoonCatalogFirstRun) {
      cartoonCatalogFirstRun = false;
      if (await shouldSilentlySeedPoller("tg_boot_cartoon_cat_v2")) {
        for (const entry of allItems) {
          await markNotifKeys([`tg_cartoon_cat:${entry.provider}:${entry.item.id}`]);
        }
        console.log(`[scheduler] 🌱 cartoon catalog (sp/carateen) startup: seeded=${allItems.length}`);
        return;
      }
    }

    let sent = 0;
    for (const entry of allItems) {
      const showId = String(entry.item.id);
      const notifKey = `tg_cartoon_cat:${entry.provider}:${showId}`;
      if (await hasAnyNotifKeys([notifKey])) continue;

      const title = String(entry.item.title || "عمل كرتون جديد").trim();
      const poster = typeof entry.item.image === "string" && entry.item.image.trim() ? entry.item.image.trim() : undefined;
      const categoryText = String(entry.item.category || "");
      const isMovie = /فيلم|movie/i.test(categoryText) || /فيلم/.test(title);

      const broadcastPush = await sendNewDubbedEpisodePushDetailed({
        contentKind: "dubbed",
        contentKey: `${entry.provider}:${showId}`,
        provider: entry.provider,
        showId,
        title,
        titleAr: title,
        episode: 1,
        isMovie,
        sectionLabel: entry.label,
        posterUrl: poster,
        eventKey: `cartoon-new:${entry.provider}:${showId}`,
      }).catch((err) => {
        console.warn(`[push] cartoon catalog push failed ${entry.provider}:${showId}:`, err instanceof Error ? err.message : String(err));
        return null;
      });

      await markNotifKeys([notifKey]);
      await saveNotification({
        type: "dubbed_episode",
        title,
        body: isMovie ? `${entry.label} · فيلم جديد متاح الآن` : `${entry.label} · عمل جديد متاح الآن`,
        image_url: poster,
        link_path: `/dubbed/${encodeURIComponent(showId)}?provider=${encodeURIComponent(entry.provider)}&showId=${encodeURIComponent(showId)}`,
      }).catch(() => {});

      sent++;
      console.log(`[scheduler] 📺 إشعار كرتون جديد (${entry.provider}) → ${title} (push=${broadcastPush?.targets ?? 0})`);
      if (sent >= 3) break;
    }
  } catch (err: any) {
    console.warn("[scheduler] pollCartoonCatalogLatest error:", err?.message || String(err));
  }
}

async function pollDonghuaLatest(): Promise<void> {
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const fromSec = nowSec - 48 * 3600;
    const query = `query ($greater: Int, $lesser: Int) {
      schedules: Page(page: 1, perPage: 35) {
        airingSchedules(airingAt_greater: $greater, airingAt_lesser: $lesser, sort: [TIME_DESC]) {
          episode
          airingAt
          media {
            id
            countryOfOrigin
            isAdult
            title { romaji english native }
            coverImage { extraLarge large }
          }
        }
      }
      releasing: Page(page: 1, perPage: 20) {
        media(type: ANIME, countryOfOrigin: CN, status: RELEASING, isAdult: false, sort: [UPDATED_AT_DESC, POPULARITY_DESC]) {
          id
          countryOfOrigin
          isAdult
          title { romaji english native }
          coverImage { extraLarge large }
          nextAiringEpisode { episode airingAt }
        }
      }
    }`;
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: "https://anilist.co",
        Referer: "https://anilist.co/",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      },
      body: JSON.stringify({ query, variables: { greater: fromSec, lesser: nowSec } }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return;
    const json = (await res.json().catch(() => null)) as any;

    const candidates: Array<{
      animeId: number;
      episode: number;
      title: string;
      romaji: string;
      english: string;
      poster: string;
      titles: string[];
    }> = [];
    const seen = new Set<string>();

    const pushCandidate = (media: any, episode: number) => {
      if (!media || media.isAdult || String(media.countryOfOrigin || "").toUpperCase() !== "CN") return;
      const animeId = Number(media.id || 0);
      const ep = Math.trunc(Number(episode || 0));
      if (!animeId || ep <= 0) return;
      const dedup = `${animeId}:${ep}`;
      if (seen.has(dedup)) return;
      seen.add(dedup);
      const romaji = String(media.title?.romaji || "").trim();
      const english = String(media.title?.english || "").trim();
      const native = String(media.title?.native || "").trim();
      const title = english || romaji || native || "دونغهوا";
      const poster = String(media.coverImage?.extraLarge || media.coverImage?.large || "").trim();
      candidates.push({
        animeId,
        episode: ep,
        title,
        romaji: romaji || title,
        english: english || romaji || title,
        poster,
        titles: [english, romaji, native].filter(Boolean),
      });
    };

    const schedules: any[] = Array.isArray(json?.data?.schedules?.airingSchedules) ? json.data.schedules.airingSchedules : [];
    for (const s of schedules) {
      pushCandidate(s?.media, Number(s?.episode || 0));
    }
    const releasing: any[] = Array.isArray(json?.data?.releasing?.media) ? json.data.releasing.media : [];
    for (const m of releasing) {
      const nextEp = Number(m?.nextAiringEpisode?.episode || 0);
      if (nextEp > 1) {
        pushCandidate(m, nextEp - 1);
      }
    }
    if (!candidates.length) return;

    if (donghuaSchedulerFirstRun) {
      donghuaSchedulerFirstRun = false;
      if (await shouldSilentlySeedPoller("tg_boot_donghua_v2")) {
        for (const c of candidates) {
          await markNotifKeys([`tg_donghua:${c.animeId}:${c.episode}`]);
        }
        console.log(`[scheduler] 🌱 donghua (CN) startup: seeded=${candidates.length}`);
        return;
      }
    }

    let sent = 0;
    for (const c of candidates) {
      const dhKey = `tg_donghua:${c.animeId}:${c.episode}`;
      if (await hasAnyNotifKeys([dhKey])) continue;
      if (await wasNotified(c.animeId, c.episode, undefined, c.titles)) {
        await markNotifKeys([dhKey]);
        continue;
      }

      const bellPush = await sendSubscribedAlertPush({
        contentKind: "donghua",
        contentKey: String(c.animeId),
        animeId: c.animeId,
        title: c.title,
        titleAr: c.title,
        english: c.english,
        episode: c.episode,
        posterUrl: c.poster || undefined,
        eventKey: `donghua:${c.animeId}:${c.episode}`,
        sectionLabel: "دونغهوا",
        routeData: {
          animeId: c.animeId,
          episode: c.episode,
          isDonghua: true,
          romaji: c.romaji,
          english: c.english,
        },
      }).catch((err) => {
        console.warn("[push] donghua bell push failed:", err instanceof Error ? err.message : String(err));
        return { matchedTokens: [] as string[], summary: null };
      });

      const broadcastPush = await sendNewEpisodePushDetailed({
        animeId: c.animeId,
        title: c.title,
        romaji: c.romaji,
        english: c.english,
        episode: c.episode,
        posterUrl: c.poster || undefined,
        isDonghua: true,
        excludeTokens: bellPush.matchedTokens.length ? new Set(bellPush.matchedTokens) : undefined,
      }).catch((err) => {
        console.warn("[push] donghua broadcast push failed:", err instanceof Error ? err.message : String(err));
        return null;
      });

      await markNotifKeys([dhKey]);
      await markNotified(c.animeId, c.episode, undefined, c.titles);
      await saveNotification({
        type: "anime_episode",
        title: c.title,
        body: `دونغهوا · الحلقة ${c.episode} متاحة الآن`,
        image_url: c.poster || undefined,
        link_path: `/watch?anime=${c.animeId}&anilistId=${c.animeId}&ep=${c.episode}&totalEps=${c.episode}&title=${encodeURIComponent(c.romaji)}&english=${encodeURIComponent(c.english)}&fromLatest=1&isDonghua=1`,
        anime_id: c.animeId,
        episode_num: c.episode,
      }).catch(() => {});

      sent++;
      console.log(`[scheduler] 🐉 أُرسل إشعار دونغهوا → ${c.title} ح${c.episode} (push=${broadcastPush?.targets ?? 0}, bell=${bellPush.matchedTokens.length})`);
      if (sent >= 5) break;
    }
  } catch (err: any) {
    console.warn("[scheduler] pollDonghuaLatest error:", err?.message || String(err));
  }
}

async function resolveMangaStory(item: any): Promise<string> {
  const existing = String(item?.description || "").trim();
  if (existing.length >= 25) return existing;
  try {
    const id = String(item?.id || "").trim();
    if (!id) return existing;
    const res = await fetch(
      `${internalApiBaseUrl()}/api/manga/detail?id=${encodeURIComponent(id)}&source=${encodeURIComponent(String(item?.source || "manga"))}`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000) },
    );
    if (!res.ok) return existing;
    const detail = (await res.json()) as any;
    return String(detail?.description || existing || "").trim();
  } catch {
    return existing;
  }
}

async function pollMangaLatest(): Promise<void> {
  try {
    const resp = await fetch(`${internalApiBaseUrl()}/api/manga/latest-updates`, {
      headers: { "User-Agent": "NovaBot/1.0", Accept: "application/json" },
      signal: AbortSignal.timeout(25_000),
    });
    if (!resp.ok) return;
    const data = (await resp.json()) as any;
    const list: any[] = Array.isArray(data?.items) ? data.items : [];
    if (!list.length) return;

    // أول دورة: بذر جميع العناصر الحالية بدون إرسال لتجنب التكرار وإغراق القناة
    if (mangaSchedulerFirstRun) {
      mangaSchedulerFirstRun = false;
      if (await shouldSilentlySeedPoller("tg_boot_manga_v2")) {
        for (const item of list) {
          const keys = collectMangaKeys(item);
          if (keys.length) await markNotifKeys(keys);
        }
        console.log(`[scheduler] 🌱 manga/manhwa latest startup: seeded=${list.length}`);
        return;
      }
    }

    // إرسال أحدث فصول المانجا والمانهوا إلى قناة تليجرام موقوف — يتم إرسال إشعارات الهاتف + حفظ الإشعار داخل التطبيق فقط
    let saved = 0;
    for (let idx = 0; idx < list.length; idx++) {
      const item = list[idx];
      const keys = collectMangaKeys(item);
      if (!keys.length) continue;
      if (await hasAnyNotifKeys(keys)) continue;

      if (idx >= 12) {
        await markNotifKeys(keys);
        continue;
      }

      const mangaId = String(item?.id || item?.slug || "").trim();
      const mangaTitle = String(item?.arabicTitle || item?.title || "مانجا").trim();
      const mangaTypeLabel = String(item?.typeLabel || (item?.source === "manhwa" ? "مانهوا" : "مانجا")).trim();
      const mangaSource = String(item?.source || "manga").trim().toLowerCase();
      let poster = typeof item?.poster === "string" && /^https?:\/\//i.test(item.poster) ? item.poster : "";
      if (!poster && mangaId) {
        try {
          const detRes = await fetch(
            `${internalApiBaseUrl()}/api/manga/detail?id=${encodeURIComponent(mangaId)}&source=${encodeURIComponent(mangaSource || "manga")}`,
            { headers: { "User-Agent": "NovaBot/1.0", Accept: "application/json" }, signal: AbortSignal.timeout(8_000) },
          );
          if (detRes.ok) {
            const det = (await detRes.json()) as any;
            const detPoster = String(det?.cover || det?.poster || det?.image || "").trim();
            if (/^https?:\/\//i.test(detPoster)) poster = detPoster;
          }
        } catch {}
      }
      const chNum = Number(item?.latestChapter || 0);
      const safeChNum = Number.isFinite(chNum) && chNum > 0 ? chNum : 0;
      const chSlug = String(item?.latestChapterSlug || "").trim();
      const chLabel = String(item?.latestChapterLabel || "").trim();
      const mangaEventKey = `manga:${mangaId || "item"}:${safeChNum > 0 ? safeChNum : (chSlug || chLabel || "new")}`;

      const bellPush = await sendSubscribedAlertPush({
        contentKind: "manga",
        contentKey: mangaId,
        title: mangaTitle,
        titleAr: mangaTitle,
        english: String(item?.englishTitle || item?.title || ""),
        episode: safeChNum > 0 ? safeChNum : 1,
        posterUrl: poster || undefined,
        eventKey: mangaEventKey,
        sectionLabel: mangaTypeLabel,
        routeData: {
          mangaId,
          source: mangaSource === "manhwa" ? "manhwa" : "manga",
          ...(safeChNum > 0 ? { chapter: safeChNum } : {}),
          ...(chSlug ? { chapterSlug: chSlug } : {}),
        },
      }).catch((err) => {
        console.warn("[push] manga bell push failed:", err instanceof Error ? err.message : String(err));
        return { matchedTokens: [] as string[], summary: null };
      });

      const broadcastPush = await sendNewMangaChapterPushDetailed({
        mangaId,
        title: mangaTitle,
        titleAr: mangaTitle,
        typeLabel: mangaTypeLabel,
        source: mangaSource,
        chapter: safeChNum,
        chapterSlug: chSlug || undefined,
        chapterLabel: chLabel,
        posterUrl: poster || undefined,
        eventKey: mangaEventKey,
        excludeTokens: bellPush.matchedTokens.length ? new Set(bellPush.matchedTokens) : undefined,
      }).catch((err) => {
        console.warn("[push] manga broadcast push failed:", err instanceof Error ? err.message : String(err));
        return null;
      });

      await markNotifKeys(keys);
      saved++;
      await saveNotification({
        type: "manga_chapter",
        title: mangaTitle,
        body: safeChNum > 0 ? `${mangaTypeLabel} · الفصل ${safeChNum} متاح الآن` : `${mangaTypeLabel} · عمل جديد متاح الآن`,
        image_url: poster || undefined,
        link_path: `/manga/${encodeURIComponent(mangaId)}`,
        episode_num: safeChNum > 0 ? safeChNum : undefined,
      }).catch(() => {});
      console.log(`[scheduler] 📖 أُرسل إشعار مانجا/مانهوا للهاتف (تليجرام موقوف) → ${mangaTitle} (${chLabel || "جديد"}) push=${broadcastPush?.targets ?? 0} bell=${bellPush.matchedTokens.length}`);
      if (saved >= 5) break;
    }
  } catch (e: any) {
    console.warn("[scheduler] manga latest poll error:", e?.message || String(e));
  }
}

function collectNewsKeys(article: any): string[] {
  const keys: string[] = [];
  const id = String(article?.id || "").trim();
  if (id) keys.push(`news_tg:id:${id.slice(0, 120)}`);
  const orig = String(article?.originalTitle || article?.title || "").trim().toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]/g, "").slice(0, 72);
  if (orig) keys.push(`news_tg:t:${orig}`);
  return keys;
}

function escapeHtmlBasic(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function polishAndSummarizeNewsForTelegram(raw: string, maxChars = 250): string {
  let clean = String(raw || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\(\s*(?:في الصورة|pictured|in picture)\s*\)/gi, "")
    .replace(/مرئي\s+رئيسي|صورة\s+مرئية\s+رئيسية|المرئي\s+الرئيسي/g, "البوستر الرسمي")
    .replace(/أول\s+فيديو\s+ترويجي|فيديو\s+ترويجي\s+أول/g, "العرض التشويقي الأول")
    .replace(/فيديو\s+ترويجي/g, "العرض التشويقي")
    .replace(/أغاني\s+مميزة|أغاني\s+رئيسية/g, "أغاني الشارة")
    .replace(/طاقم\s+عمل\s+إضافي|طاقم\s+إضافي/g, "مؤدو أصوات جدد")
    // Strip noisy cast dumps and Japanese local channel schedules
    .replace(/(?:\s+|^)(?:الممثلون|طاقم التمثيل|الأصوات|Cast\s*:)\s*[\s\S]*$/i, "")
    .replace(/الساعة\s+\d{1,2}:\d{2}[^.،]*?(?:Tokyo\s*MX|BS11|AT-X|MBS|TBS|TV\s*Tokyo)[^.]*/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([،.؛!؟])/g, "$1")
    .trim();

  if (!clean) return "";

  // Split into complete sentences and take 1-2 clean sentences without cutting mid-sentence!
  const sentences = clean
    .split(/(?<=[.!؟])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);

  if (sentences.length > 0) {
    let acc = sentences[0];
    if (sentences.length > 1 && acc.length + 1 + sentences[1].length <= maxChars) {
      acc = `${acc} ${sentences[1]}`;
    }
    if (acc.length <= maxChars + 40) return acc;
    clean = acc;
  }

  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars);
  const lastPeriod = Math.max(cut.lastIndexOf("."), cut.lastIndexOf("؟"), cut.lastIndexOf("!"));
  if (lastPeriod >= Math.floor(maxChars * 0.55)) {
    return cut.slice(0, lastPeriod + 1).trim();
  }
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim() + "…";
}

function buildNewsCaption(article: any): string {
  const titlePolished = String(article?.title || "خبر أنمي جديد")
    .replace(/مرئي\s+رئيسي/g, "البوستر الرسمي")
    .replace(/أغاني\s+مميزة|أغاني\s+رئيسية/g, "أغاني الشارة")
    .replace(/طاقم\s+عمل\s+إضافي|طاقم\s+إضافي/g, "مؤدو أصوات جدد")
    .replace(/فيديو\s+ترويجي/g, "العرض التشويقي")
    .replace(/\s{2,}/g, " ")
    .trim();
  const title = escapeHtmlBasic(titlePolished);
  const summary = polishAndSummarizeNewsForTelegram(String(article?.description || ""), 250);
  const isMovie = Boolean(article?.isMovieNews) || String(article?.category || "").includes("أفلام");
  const header = isMovie ? "🎬 <b>عاجل في عالم أفلام الأنمي!</b>" : "📰 <b>عاجل في عالم الأنمي!</b>";

  const lines = [
    header,
    "",
    `✨ <b>${title}</b>`,
  ];
  if (summary) {
    lines.push("", "📌 <b>ملخص الخبر:</b>", escapeHtmlBasic(summary));
  }
  lines.push(
    "",
    "💬 <i>شاركنا رأيك وتابع بقية الأخبار والتفاصيل داخل تطبيق Anime NOVA!</i>",
    "━━━━━━━━━━━━━━━",
    `📱 <b>تحميل التطبيق:</b> <a href="${getApkDownloadUrl()}">تحميل مباشر (APK)</a>`,
    `📺 <b>كود التلفاز (Downloader):</b> <code>${TV_DOWNLOADER_CODE}</code>`,
  );
  return lines.join("\n");
}

async function pollNewsLatest(): Promise<void> {
  try {
    const resp = await fetch(`${internalApiBaseUrl()}/api/news?limit=12&hasImage=1`, {
      headers: { "User-Agent": "NovaBot/1.0", Accept: "application/json" },
      signal: AbortSignal.timeout(25_000),
    });
    if (!resp.ok) return;
    const data = (await resp.json()) as any;
    const list: any[] = Array.isArray(data?.articles) ? data.articles : [];
    if (!list.length) return;

    // أول دورة فقط على الإطلاق (محفوظة في DB حتى لا تضيع الأخبار بعد إعادة تشغيل PM2)
    if (newsSchedulerFirstRun) {
      newsSchedulerFirstRun = false;
      if (await shouldSilentlySeedPoller("tg_boot_news_v2")) {
        for (const art of list) {
          const keys = collectNewsKeys(art);
          if (keys.length) await markNotifKeys(keys);
        }
        console.log(`[scheduler] 🌱 anime news startup: seeded=${list.length}`);
        return;
      }
    }

    // إرسال أخبار الأنمي إلى قناة تليجرام موقوف — يتم إرسال إشعار الهاتف (مع نغمة واهتزاز خفيف وصورة) + حفظ الإشعار داخل التطبيق
    let sent = 0;
    for (let idx = 0; idx < list.length; idx++) {
      const art = list[idx];
      const keys = collectNewsKeys(art);
      if (!keys.length) continue;
      if (await hasAnyNotifKeys(keys)) continue;

      if (idx >= 6) {
        await markNotifKeys(keys);
        continue;
      }

      const thumb =
        typeof art?.thumbnail === "string" && (/^https?:\/\//i.test(art.thumbnail) || art.thumbnail.startsWith("/api/"))
          ? art.thumbnail
          : "";
      const newsTitle = String(art?.title || "خبر أنمي جديد").slice(0, 140);
      const newsBody = String(art?.description || "خبر جديد في عالم الأنمي").slice(0, 220);
      const newsPush = await sendNewsPushDetailed({
        id: String(art?.id || keys[0] || ""),
        title: newsTitle,
        description: newsBody,
        source: String(art?.source || ""),
        url: String(art?.url || ""),
        posterUrl: thumb || undefined,
        eventKey: `news:${String(art?.id || keys[0] || Date.now()).slice(0, 64)}`,
      }).catch((err) => {
        console.warn("[push] anime news push failed:", err instanceof Error ? err.message : String(err));
        return null;
      });
      await markNotifKeys(keys);
      sent++;
      await saveNotification({
        type: "anime_news",
        title: newsTitle,
        body: newsBody,
        image_url: thumb || undefined,
        link_path: "/news",
      }).catch(() => {});
      console.log(`[scheduler] 📰 إشعار خبر أنمي للتطبيق → ${newsTitle.slice(0, 60)} (push=${newsPush?.targets ?? 0})`);
      if (sent >= 3) break;
    }
  } catch (e: any) {
    console.warn("[scheduler] anime news poll error:", e?.message || String(e));
  }
}

/* ── الدورة الواحدة ────────────────────────────────────────────────────── */

let schedulerCyclePromise: Promise<void> | null = null;

function runSchedulerCycle(): Promise<void> {
  if (schedulerCyclePromise) return schedulerCyclePromise;
  schedulerCyclePromise = runSchedulerCycleInner().finally(() => {
    schedulerCyclePromise = null;
  });
  return schedulerCyclePromise;
}

async function runSchedulerCycleInner(): Promise<void> {
  const tok = await getToken();
  const telegramReady = Boolean(tok && process.env.TELEGRAM_CHANNEL_ID);
  const pushDevices = await sbSelect("mobile_push_tokens", { disabled_at: "is.null" }, { limit: 1 });
  if (!telegramReady && !pushDevices.length) return;

  const now = Math.floor(Date.now() / 1000);
  schedulerLastRun = now;
  schedulerNextRun = now + INTERVAL_MS / 1000;

  // فحص أحدث الحلقات (الأنمي المترجم + الأقسام المدبلجة) وأحدث فصول المانجا والمانهوا
  // مع بذر أول دورة ومنع التكرار نهائياً عبر app_config.
  await pollAnimeSlayerDirect();
  await pollDonghuaLatest();
  await pollDubbedLatest();
  await pollSubscribedCartoonAlerts();
  await pollCartoonCatalogLatest();
  await pollMangaLatest();
  await pollNewsLatest();
}

/* ── إرسال تنبيه للأدمن (يُستخدم من app.ts لأخطاء 500) ──────────────── */

export async function sendAdminAlert(text: string): Promise<void> {
  try {
    const adminId = await getAdminChatId();
    if (!adminId) return;
    await sendMessage(adminId, text);
  } catch {
    // silent — لا نريد أن يسبب إرسال التنبيه خطأ آخر
  }
}

/* ── تشغيل الـ scheduler ───────────────────────────────────────────────── */

export function startEpisodeScheduler(): void {
  if (schedulerRunning) return;
  schedulerRunning = true;

  // نبدأ بعد 15 ثانية لإتاحة وقت كافٍ لـ config-sync يسترجع TELEGRAM_CHANNEL_ID من DB
  setTimeout(async () => {
    // استرجع channel ID من DB إن لم يكن في البيئة بعد
    const channelId = process.env.TELEGRAM_CHANNEL_ID
      || await getEnvOrDb("TELEGRAM_CHANNEL_ID", "telegram_channel_id");

    // اضبط في البيئة للاستخدام اللاحق
    if (channelId && !process.env.TELEGRAM_CHANNEL_ID) {
      process.env.TELEGRAM_CHANNEL_ID = channelId;
    }

    const tok = await getToken();
    const pushDevices = await sbSelect("mobile_push_tokens", { disabled_at: "is.null" }, { limit: 1 });
    if (!tok && !pushDevices.length) {
      console.warn("[scheduler] لا يوجد Telegram أو أجهزة Push مسجلة — الـ scheduler لن يعمل");
      schedulerRunning = false;
      return;
    }
    console.log(`[scheduler] 🚀 بدأ — يفحص كل ${INTERVAL_MS / 60_000} دقيقة (Telegram=${Boolean(tok && channelId)}, Push=${pushDevices.length > 0})`);
    runSchedulerCycle().catch(e => console.warn("[scheduler] cycle error:", e.message));
    schedulerTimer = setInterval(() => {
      runSchedulerCycle().catch(e => console.warn("[scheduler] cycle error:", e.message));
    }, INTERVAL_MS);
  }, 15_000);
}


function getTelegramWebhookSecret(): string | null {
  const explicit = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (explicit) return explicit;
  const appSecret = process.env.APP_SECRET?.trim();
  if (!appSecret) return null;
  return createHmac("sha256", appSecret).update("nova-telegram-webhook-v1").digest("hex").slice(0, 48);
}

function isValidTelegramWebhookRequest(req: Request): boolean {
  const expected = getTelegramWebhookSecret();
  if (!expected) return false;
  const provided = req.headers["x-telegram-bot-api-secret-token"];
  const token = Array.isArray(provided) ? provided[0] : provided;
  if (!token || token.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(token, "utf8"), Buffer.from(expected, "utf8"));
  } catch {
    return false;
  }
}

async function hasTelegramAdminAccess(req: Request): Promise<boolean> {
  const provided = req.headers["x-relay-secret"] as string | undefined;
  if (checkAppSecret(provided)) return true;
  if (isWebAdmin(req)) return true;
  const eu = await getEmailUser(req);
  return eu?.plan === "admin";
}

/* ── تسجيل الـ webhook ────────────────────────────────────────────────── */

export async function registerTelegramWebhook(domain: string) {
  const tok = await getToken();
  if (!tok) {
    console.warn("[telegram] ❌ TELEGRAM_BOT_TOKEN غير موجود في البيئة أو DB");
    return;
  }
  const url = `https://${domain}/api/telegram/webhook`;
  try {
    const res  = await fetch(`https://api.telegram.org/bot${tok}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url,
        allowed_updates: ["message", "callback_query", "channel_post", "edited_channel_post"],
        ...(getTelegramWebhookSecret() ? { secret_token: getTelegramWebhookSecret() } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const data = await res.json() as any;
    if (data.ok) {
      console.log(`[telegram] ✅ Webhook مُسجَّل → ${url}`);
    } else {
      console.warn("[telegram] ⚠️ setWebhook:", data.description);
    }
  } catch (e: any) {
    console.warn("[telegram] ⚠️ setWebhook error:", e.message);
  }

  // تفعيل أوامر البوت
  // Clear default public commands so non-admins see an empty private bot menu
  await fetch(`${API()}/deleteMyCommands`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scope: { type: "default" } }),
    signal: AbortSignal.timeout(8_000),
  }).catch(() => {});

  await syncAdminTelegramCommands();
}

const syncedCommandChats = new Set<string>();
export async function syncAdminTelegramCommands(targetChatIds?: (string | number)[]): Promise<void> {
  const adminCommands = [
    { command: "auto",      description: "دليل الرفع التلقائي السريع ⚡" },
    { command: "batch",     description: "بدء وضع الدفعة السريع 📦" },
    { command: "done",      description: "إنهاء وضع الدفعة ✅" },
    { command: "leech",     description: "سحب ورفع حلقات من روابط 🚀" },
    { command: "import",    description: "استيراد مسلسل كامل تلقائياً 📥" },
    { command: "poster",    description: "إضافة أو تغيير بوستر عمل 🖼️" },
    { command: "queue",     description: "حالة طابور السحب والرفع 📊" },
    { command: "ai",        description: "تفعيل الدردشة الذكية (DeepSeek مجاني / Gemini / Groq) 🤖" },
    { command: "models",    description: "التبديل بين نماذج DeepSeek المجاني وGemini وGroq 🎛️" },
    { command: "grab",      description: "فحص رابط محمي بدون إعلانات 🌐" },
    { command: "exit",      description: "إنهاء الدردشة الذكية 🛑" },
    { command: "ai_new",    description: "بدء محادثة ذكية جديدة 🔄" },
    { command: "templates", description: "صيغ رفع الحلقات 📋" },
    { command: "pending",   description: "الحلقات المعلّقة ⏳" },
    { command: "cancel",    description: "إلغاء آخر حلقة معلّقة ❌" },
    { command: "admins",    description: "قائمة الأدمن المصرّح لهم 🛡️" },
    { command: "today",     description: "حلقات اليوم 📅" },
  ];
  const ids = targetChatIds?.length
    ? targetChatIds.map((x) => String(x))
    : Array.from((await getAuthorizedTelegramAdmins(true)).ids);
  for (const uid of ids) {
    try {
      const r = await fetch(`${API()}/setMyCommands`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope: { type: "chat", chat_id: Number(uid) },
          commands: adminCommands,
        }),
        signal: AbortSignal.timeout(8_000),
      });
      const d = (await r.json().catch(() => ({}))) as any;
      if (!r.ok || !d?.ok) {
        console.warn(`[telegram] setMyCommands failed for ${uid}:`, d?.description || r.status);
      } else {
        syncedCommandChats.add(uid);
      }
    } catch (err: any) {
      console.warn(`[telegram] setMyCommands error for ${uid}:`, err?.message || err);
    }
  }
}

/* ── Dynamic Channel Admin Allowlist (Owner + Human Channel Admins Only) ── */
interface AuthorizedAdminMeta {
  id: string;
  username: string | null;
  name: string;
  role: string;
}

let _cachedAdmins: { ids: Set<string>; details: AuthorizedAdminMeta[]; ts: number } | null = null;
const ADMIN_CACHE_TTL_MS = 5 * 60 * 1000;

async function getAuthorizedTelegramAdmins(forceRefresh = false): Promise<{ ids: Set<string>; details: AuthorizedAdminMeta[] }> {
  const now = Date.now();
  if (!forceRefresh && _cachedAdmins && now - _cachedAdmins.ts < ADMIN_CACHE_TTL_MS) {
    return { ids: _cachedAdmins.ids, details: _cachedAdmins.details };
  }
  const ownerChatId = String((await getAdminChatId()) || "").trim();
  const tok = await getToken();
  const channelIds = [
    process.env.TELEGRAM_CHANNEL_ID,
    process.env.TELEGRAM_STORAGE_CHANNEL_ID,
    ...String(process.env.TELEGRAM_ADMIN_CHANNEL_IDS || "").split(/[\s,;]+/),
  ]
    .map((s) => String(s || "").trim())
    .filter(Boolean);
  const uniqueChannels = [...new Set(channelIds)];

  const memberLists: any[][] = [];
  const detailsMap = new Map<string, AuthorizedAdminMeta>();
  let anyChannelFetchSucceeded = false;

  if (tok && uniqueChannels.length > 0) {
    await Promise.all(
      uniqueChannels.map(async (cid) => {
        try {
          const r = await fetch(
            `https://api.telegram.org/bot${tok}/getChatAdministrators?chat_id=${encodeURIComponent(cid)}`,
            { signal: AbortSignal.timeout(6_000) }
          );
          const data = (await r.json()) as any;
          if (data?.ok && Array.isArray(data.result)) {
            anyChannelFetchSucceeded = true;
            memberLists.push(data.result);
            for (const m of data.result) {
              if (!m?.user || m.user.is_bot === true) continue;
              if (m.status !== "creator" && m.status !== "administrator") continue;
              const id = String(m.user.id);
              const fullName = [m.user.first_name, m.user.last_name].filter(Boolean).join(" ").trim() || "Admin";
              const prev = detailsMap.get(id);
              detailsMap.set(id, {
                id,
                username: m.user.username ? `@${m.user.username}` : (prev?.username || null),
                name: fullName,
                role: m.status === "creator" || prev?.role === "creator" ? "creator" : "administrator",
              });
            }
          }
        } catch {
          /* ignore transient channel fetch error */
        }
      })
    );
  }

  // If Telegram API failed transiently and we have a previous valid cache, keep it (never widen access)
  if (!anyChannelFetchSucceeded && _cachedAdmins && _cachedAdmins.ids.size > 0) {
    return { ids: _cachedAdmins.ids, details: _cachedAdmins.details };
  }

  const ids = extractAuthorizedAdminIds({
    ownerChatId,
    extraAdminIds: process.env.TELEGRAM_ADMIN_IDS || "",
    channelMemberLists: memberLists,
  });

  if (ownerChatId && ids.has(ownerChatId) && !detailsMap.has(ownerChatId)) {
    detailsMap.set(ownerChatId, { id: ownerChatId, username: null, name: "Owner", role: "creator" });
  }

  const details = [...detailsMap.values()];
  _cachedAdmins = { ids, details, ts: now };
  return { ids, details };
}

/* ── معالج رسائل البوت ────────────────────────────────────────────────── */

async function answerCallbackQuery(callbackQueryId: string, text: string) {
  const tok = await getToken();
  if (!tok || !callbackQueryId) return;
  await fetch(`https://api.telegram.org/bot${tok}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text, show_alert: false }),
    signal: AbortSignal.timeout(6_000),
  }).catch(() => {});
}

async function dispatchIngestResultToAdmin(
  targetChatId: number | string,
  result: ChannelIngestResult,
  isEdit = false
) {
  if (!result.handled || !result.summary) return;
  let text = result.summary;
  if (result.kind !== "needs_fix" && (result.remainingPendingCount || 0) > 0) {
    text += `\n\n📌 لديك ${result.remainingPendingCount} حلقة أخرى بانتظار الإكمال — أرسل /معلق لعرضها.`;
  }
  const seriesForPoster = result.series;
  const seriesHasPoster = seriesForPoster ? Boolean(seriesForPoster.poster_url || seriesForPoster.poster_file_id) : true;
  if (seriesForPoster && (result.kind === "episode" || result.kind === "chapter" || result.kind === "series_card")) {
    if (!seriesHasPoster) {
      text += `\n\n⚠️ <b>تذكير: هذا العمل ما زال بدون بوستر!</b> اضغط «🖼️ إضافة بوستر الآن» لإرساله فوراً.`;
    }
  }

  let extra: Record<string, any> = {};
  if (result.replyMarkup) {
    extra = { reply_markup: result.replyMarkup };
  } else {
    const rows: Array<Array<{ text: string; callback_data: string }>> = [];
    if (seriesForPoster?.id && (result.kind === "episode" || result.kind === "chapter" || result.kind === "series_card")) {
      rows.push([{
        text: seriesHasPoster ? "🖼️ تغيير البوستر" : "🖼️ إضافة بوستر الآن",
        callback_data: `tg_set_poster:${seriesForPoster.id}`,
      }]);
    }
    if (result.episodeId) {
      rows.push([{ text: "🗑️ حذف الحلقة من التطبيق", callback_data: `tg_del_ep:${result.episodeId}` }]);
    } else if (result.chapterId) {
      rows.push([{ text: "🗑️ حذف الفصل من التطبيق", callback_data: `tg_del_ch:${result.chapterId}` }]);
    }
    if (rows.length > 0) extra = { reply_markup: { inline_keyboard: rows } };
  }

  const sent = await sendMessageDetailed(targetChatId, text, extra);
  if (result.kind === "needs_fix" && result.pendingId && sent.messageId) {
    await setPendingAdminPromptMsgId(result.pendingId, sent.messageId);
  }

  // Trigger bell + broadcast mobile push once episode or manga chapter is COMPLETE and published
  if (!isEdit && result.kind === "episode" && result.series && result.episode) {
    const s = result.series;
    const e = result.episode;
    const sec = String(s.section || "").toLowerCase();
    const displayTitle = String(s.title_ar || s.title || "عمل جديد").trim();
    const posterUrl = s.poster_file_id
      ? `https://anime-nova.top/api/tg-media/poster/${s.id}`
      : (s.poster_url || undefined);
    const isDubbedOrCartoon =
      sec === "cartoon" ||
      sec === "cartoon2" ||
      sec === "spacetoon" ||
      sec === "dubbed" ||
      sec === "aw_animation";

    if (isDubbedOrCartoon) {
      const eventKey = `tgbot:${sec}:${s.id}:s${e.season_number || 1}:e${e.episode_number}`;
      const contentKind =
        sec === "dubbed"
          ? "dubbed-anime"
          : sec === "aw_animation"
            ? "aw-dubbed"
            : "dubbed";
      const spShowId = sec === "spacetoon" ? String(9_000_000_000 + s.id) : undefined;
      const sd2Slug = sec === "cartoon2" ? `tg-sd2-${s.id}` : undefined;
      const azSlug = sec === "dubbed" ? `tg-az-${s.id}` : undefined;
      const awKey = sec === "aw_animation" ? `tg-aw-${s.id}` : undefined;
      const contentKey =
        azSlug ||
        awKey ||
        (spShowId ? `sp:${spShowId}` : undefined) ||
        (sd2Slug ? `sd2:${sd2Slug}` : `tg-${s.id}-${s.slug}`);
      const sectionLabel =
        sec === "spacetoon"
          ? "سبيستون / كرتون"
          : sec === "cartoon" || sec === "cartoon2"
            ? "كرتون مدبلج"
            : sec === "aw_animation"
              ? "أنيميشن مدبلج"
              : "أنمي مدبلج";
      void (async () => {
        const bellPush = await sendSubscribedAlertPush({
          contentKind,
          contentKey,
          title: displayTitle,
          titleAr: displayTitle,
          english: s.title_en || s.title,
          episode: e.episode_number,
          posterUrl,
          eventKey,
          sectionLabel,
          routeData: {
            ...(azSlug ? { slug: azSlug } : {}),
            ...(awKey ? { awKey } : {}),
            ...(sd2Slug ? { sd2Slug } : {}),
            ...(spShowId ? { provider: "sp", showId: spShowId } : {}),
          },
        }).catch(() => ({ matchedTokens: [] as string[], summary: null }));
        await sendNewDubbedEpisodePushDetailed({
          contentKind,
          dubbedKind: sec,
          contentKey,
          title: displayTitle,
          titleAr: displayTitle,
          episode: e.episode_number,
          sectionLabel,
          posterUrl,
          slug: azSlug,
          awKey,
          sd2Slug,
          provider: spShowId ? "sp" : undefined,
          showId: spShowId,
          eventKey,
          excludeTokens: bellPush.matchedTokens.length ? new Set(bellPush.matchedTokens) : undefined,
        }).catch(() => {});
        await saveNotification({
          type: "dubbed_episode",
          title: displayTitle,
          body: `${sectionLabel} · الحلقة ${e.episode_number}`,
          image_url: posterUrl,
          episode_num: e.episode_number,
        }).catch(() => {});
      })();
    } else if (s.anilist_id) {
      const isDonghua = sec === "donghua";
      void (async () => {
        const resolvedPoster = posterUrl || (await fetchAnimePoster(s.anilist_id!)) || undefined;
        const bellPush = await sendSubscribedAlertPush({
          contentKind: isDonghua ? "donghua" : "anime",
          contentKey: String(s.anilist_id),
          animeId: s.anilist_id!,
          title: displayTitle,
          titleAr: displayTitle,
          english: s.title_en || s.title,
          episode: e.episode_number,
          posterUrl: resolvedPoster,
          eventKey: `tgbot:anime:${s.anilist_id}:${e.episode_number}`,
          routeData: {
            animeId: s.anilist_id!,
            episode: e.episode_number,
            ...(isDonghua ? { isDonghua: true } : {}),
            romaji: s.title_en || s.title,
            english: s.title_en || s.title,
          },
        }).catch(() => ({ matchedTokens: [] as string[], summary: null }));
        await sendNewEpisodePushDetailed({
          animeId: s.anilist_id!,
          title: displayTitle,
          romaji: s.title_en || s.title,
          english: s.title_en || s.title,
          episode: e.episode_number,
          posterUrl: resolvedPoster,
          isDonghua,
          excludeTokens: bellPush.matchedTokens.length ? new Set(bellPush.matchedTokens) : undefined,
        }).catch(() => {});
      })();
    }
  } else if (!isEdit && result.kind === "chapter" && result.series && result.chapter) {
    const s = result.series;
    const ch = result.chapter;
    const isManhwa = String(s.section || "").toLowerCase() === "manhwa";
    const mangaId = `tg-${isManhwa ? "mw" : "mg"}-${s.id}`;
    const displayTitle = String(s.title_ar || s.title || "مانجا").trim();
    const posterUrl = s.poster_file_id
      ? `https://anime-nova.top/api/tg-media/poster/${s.id}`
      : (s.poster_url || undefined);
    const chNum = Number(ch.chapter_number || 0);
    const eventKey = `tgbot:manga:${mangaId}:${chNum > 0 ? chNum : ch.id}`;
    void (async () => {
      const bellPush = await sendSubscribedAlertPush({
        contentKind: "manga",
        contentKey: mangaId,
        title: displayTitle,
        titleAr: displayTitle,
        english: s.title_en || s.title,
        episode: chNum > 0 ? chNum : 1,
        posterUrl,
        eventKey,
        sectionLabel: isManhwa ? "مانهوا" : "مانجا",
        routeData: { mangaId, source: isManhwa ? "manhwa" : "manga", ...(chNum > 0 ? { chapter: chNum } : {}) },
      }).catch(() => ({ matchedTokens: [] as string[], summary: null }));
      await sendNewMangaChapterPushDetailed({
        mangaId,
        title: displayTitle,
        titleAr: displayTitle,
        typeLabel: isManhwa ? "مانهوا" : "مانجا",
        source: isManhwa ? "manhwa" : "manga",
        chapter: chNum,
        chapterLabel: ch.chapter_label,
        posterUrl,
        eventKey,
        excludeTokens: bellPush.matchedTokens.length ? new Set(bellPush.matchedTokens) : undefined,
      }).catch(() => {});
      await saveNotification({
        type: "manga_chapter",
        title: displayTitle,
        body: chNum > 0 ? `${isManhwa ? "مانهوا" : "مانجا"} · الفصل ${chNum} متاح الآن` : `${isManhwa ? "مانهوا" : "مانجا"} · فصل جديد متاح الآن`,
        image_url: posterUrl,
        link_path: `/manga/${encodeURIComponent(mangaId)}`,
        episode_num: chNum > 0 ? chNum : undefined,
      }).catch(() => {});
    })();
  }
}

const awaitingPosterByChat = new Map<string, { seriesId: number; seriesTitle: string; expiresAt: number }>();
const pendingPhotoByChat = new Map<string, { fileId: string; messageId: number; expiresAt: number }>();

function setAwaitingPosterForChat(chatId: number | string, seriesId: number, seriesTitle: string) {
  awaitingPosterByChat.set(String(chatId), {
    seriesId,
    seriesTitle,
    expiresAt: Date.now() + 20 * 60_000,
  });
}

function getAwaitingPosterForChat(chatId: number | string) {
  const key = String(chatId);
  const entry = awaitingPosterByChat.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    awaitingPosterByChat.delete(key);
    return null;
  }
  return entry;
}

async function sendPosterPickerMessage(chatId: number | string, mode: "set" | "bind_photo") {
  const missing = await listTelegramSeriesMissingPoster(8);
  if (missing.length === 0) {
    const recent = await searchTelegramSeriesByTitle("", 8);
    if (recent.length === 0) {
      await sendMessage(chatId, "ℹ️ لا توجد أعمال مضافة حالياً.");
      return;
    }
    const rows = recent.map((s) => ([{
      text: `🖼️ ${s.title.slice(0, 42)}`,
      callback_data: `${mode === "bind_photo" ? "tg_bind_photo" : "tg_set_poster"}:${s.id}`,
    }]));
    await sendMessage(
      chatId,
      mode === "bind_photo"
        ? "✅ كل الأعمال لديها بوسترات حالياً! اختر أي عمل لتغيير بوستره بهذه الصورة:"
        : "✅ كل الأعمال لديها بوسترات حالياً! اختر عملاً لتغيير بوستره أو أرسل <code>/بوستر اسم العمل</code>:",
      { reply_markup: { inline_keyboard: rows } }
    );
    return;
  }

  const rows = missing.map((s) => ([{
    text: `${mode === "bind_photo" ? "📌 ربط بـ" : "🖼️"} ${s.title.slice(0, 40)}`,
    callback_data: `${mode === "bind_photo" ? "tg_bind_photo" : "tg_set_poster"}:${s.id}`,
  }]));
  if (mode === "set") {
    rows.push([{ text: "🔍 بحث تلقائي عن كل البوسترات الناقصة", callback_data: "tg_poster_autofill" }]);
  }
  await sendMessage(
    chatId,
    mode === "bind_photo"
      ? "🖼️ <b>اختر العمل الذي تريد ربط هذه الصورة كبوستر له:</b>"
      : `🖼️ <b>أعمال بدون بوستر (${missing.length}):</b>
اختر أي عمل لإرسال بوستره، أو اضغط البحث التلقائي:`,
    { reply_markup: { inline_keyboard: rows } }
  );
}

const adminAiPrefs = new Map<string, { model: string; sessionId: string | null; activeChat: boolean; explicitlyExited?: boolean }>();
const aiActionStore = new Map<string, { chatId: string; proposal: AiCommandProposal; expiresAt: number }>();
let aiActionCounter = 0;

function registerAiActionProposal(chatId: number | string, proposal: AiCommandProposal): string {
  const now = Date.now();
  if (aiActionStore.size > 400) {
    for (const [k, v] of aiActionStore.entries()) {
      if (v.expiresAt < now) aiActionStore.delete(k);
    }
  }
  aiActionCounter = (aiActionCounter + 1) % 1_000_000;
  const id = `a${aiActionCounter.toString(36)}${(now % 1296).toString(36)}`;
  aiActionStore.set(id, {
    chatId: String(chatId),
    proposal,
    expiresAt: now + 60 * 60_000,
  });
  return id;
}

function formatAiModelShort(modelId: string): string {
  return String(modelId || "gemini:gemini-3.5-flash-lite")
    .replace(/^runcomputer:/, "DeepSeek مجاني ")
    .replace(/^gemini:/, "Gemini ")
    .replace(/^groq:/, "Groq ");
}
function getAdminAiPref(chatId: string | number) {
  const key = String(chatId);
  let cur = adminAiPrefs.get(key);
  if (!cur || (!cur.model.startsWith("runcomputer:") && !cur.model.startsWith("gemini:") && !cur.model.startsWith("groq:"))) {
    cur = {
      model: process.env.RUNCOMPUTER_API_KEY
        ? "runcomputer:deepseek-v4.1-flash-1017"
        : "gemini:gemini-3.5-flash-lite",
      sessionId: null,
      activeChat: false,
      explicitlyExited: false,
    };
    adminAiPrefs.set(key, cur);
  }
  return cur;
}
function buildAiChatKeyboard(chatId?: number | string, proposals: AiCommandProposal[] = []) {
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  if (chatId != null && proposals.length > 0) {
    for (const prop of proposals.slice(0, 4)) {
      const actionId = registerAiActionProposal(chatId, prop);
      rows.push([{ text: prop.buttonLabel.slice(0, 58), callback_data: `tg_ai_exec:${actionId}` }]);
    }
  }
  rows.push([
    { text: "🎛️ تبديل النموذج (DeepSeek مجاني / Gemini / Groq)", callback_data: "tg_ai_open_models" },
    { text: "🛑 إنهاء الدردشة", callback_data: "tg_ai_exit" },
  ]);
  return { inline_keyboard: rows };
}

async function executeBatchCommand(chatId: number | string, rawCmdText: string, startedBy: string, posterPhoto?: { fileId: string; messageId: number | null }) {
  const parsed = parseBatchCommand(rawCmdText);
  if (!parsed.ok) {
    await sendMessage(chatId, parsed.errorAr || "❌ صيغة أمر /دفعة غير مكتملة.");
    return;
  }
  const row = await startBatchSession(parsed.session, startedBy);
  if (posterPhoto?.fileId) {
    const boundTitle = await tryAttachBatchPosterPhoto(posterPhoto.fileId, posterPhoto.messageId || 0).catch(() => null);
    if (boundTitle) (row as any).posterBound = true;
  }
  const secInfo = getSectionDisplayInfo(row.section, row.audio_lang);
  const posterLine = row.posterBound
    ? `🖼️ البوستر: <b>تم حفظه وربطه بالعمل تلقائياً ✅</b>\n`
    : "";
  await sendMessage(
    chatId,
    `📦 <b>تم تفعيل وضع الدفعة السريع بنجاح!</b>\n\n` +
      `🎬 العمل: <b>${escapeTelegramHtml(row.title)}</b>\n` +
      `📂 القسم: <b>${secInfo.labelAr}</b> · الموسم ${row.season_number}\n` +
      `🔢 يبدأ الترقيم التلقائي من: <b>الحلقة ${row.next_episode}</b>\n` +
      `🎞️ الجودة الافتراضية: <b>${row.quality}</b>\n` +
      posterLine +
      `\n🚀 <b>الآن اذهب لقناة التخزين وأرسل أو حوّل الحلقات وراء بعضها بدون كتابة أي وصف</b>${row.posterBound ? "" : " (وأرسل صورة البوستر مرة واحدة فقط لو أردت)"}، وسيرقّمها البوت وينشرها تلقائياً على <b>NOVA VIP</b>.\n` +
      `عند الانتهاء اضغط الزر بالأسفل أو أرسل /انهاء.`,
    {
      reply_markup: {
        inline_keyboard: [
          ...(row.seriesId ? [[{ text: row.posterBound ? "🖼️ تغيير البوستر" : "🖼️ إضافة بوستر الآن", callback_data: `tg_set_poster:${row.seriesId}` }]] : []),
          [{ text: "🛑 إنهاء وضع الدفعة", callback_data: "tg_batch_stop" }],
        ],
      },
    }
  );
}

async function executeLeechCommand(chatId: number | string, rawCmdText: string, posterPhoto?: { fileId: string; messageId: number | null }) {
  const parsed = parseLeechCommand(rawCmdText);
  if (!parsed.ok) {
    await sendMessage(chatId, parsed.errorAr || "❌ صيغة أمر /سحب غير مكتملة.");
    return;
  }
  const enq = await enqueueLeechJob(chatId, parsed.job);
  const { queuedCount, skippedDupCount, seriesId } = enq;
  let hasPoster = enq.hasPoster;
  if (posterPhoto?.fileId && seriesId) {
    const upd = await updateTelegramSeriesPoster(seriesId, {
      posterFileId: posterPhoto.fileId,
      posterMessageId: posterPhoto.messageId,
    }).catch(() => null);
    if (upd) { hasPoster = true; invalidateTelegramPosterCache(upd.id); }
  }
  const secInfo = getSectionDisplayInfo(parsed.job.section, parsed.job.audioLang);
  if (queuedCount === 0) {
    await sendMessage(
      chatId,
      `ℹ️ لم تتم إضافة حلقات جديدة للطابور — جميع الحلقات (${skippedDupCount}) مرفوعة مسبقاً لـ <b>${escapeTelegramHtml(parsed.job.title)}</b>.`
    );
    return;
  }
  const leechPosterLine = hasPoster
    ? `🖼️ البوستر: <b>تم العثور عليه وربطه تلقائياً ✅</b>\n`
    : `⚠️ <b>تنبيه: هذا العمل بدون بوستر!</b> اضغط «🖼️ إضافة بوستر الآن» لإرسال صورة البوستر فوراً.\n`;
  const leechRows: Array<Array<{ text: string; callback_data: string }>> = [];
  if (seriesId) {
    leechRows.push([{
      text: hasPoster ? "🖼️ تغيير البوستر" : "🖼️ إضافة بوستر الآن",
      callback_data: `tg_set_poster:${seriesId}`,
    }]);
  }
  leechRows.push([{ text: "🛑 إيقاف الطابور بالكامل", callback_data: "tg_q_stop" }]);
  await sendMessage(
    chatId,
    `🚀 <b>تمت إضافة ${queuedCount} حلقة إلى طابور السحب والرفع (NOVA VIP)!</b>\n` +
      `🎬 <b>${escapeTelegramHtml(parsed.job.title)}</b>\n` +
      `📂 القسم: <b>${secInfo.labelAr}</b> · الموسم ${parsed.job.season} · الجودة: <b>${parsed.job.quality}</b>\n` +
      leechPosterLine +
      (skippedDupCount > 0 ? `⏭️ تم تخطّي ${skippedDupCount} حلقة مكررة مسبقاً.\n` : "") +
      `⚙️ السيرفر سيسحبها ويرفعها <b>حلقة تلو الأخرى</b> تلقائياً، وإذا فشل أي رابط سيصلك تنبيه فوري لإرسال رابط بديل.\n` +
      `📊 لمتابعة التقدم أرسل /الطابور`,
    { reply_markup: { inline_keyboard: leechRows } }
  );
}

async function executeImportCommand(chatId: number | string, rawCmdText: string, posterPhoto?: { fileId: string; messageId: number | null }) {
  const parsed = parseImportCommand(rawCmdText);
  if (!parsed.ok) {
    await sendMessage(chatId, parsed.errorAr || "❌ صيغة أمر /استيراد غير مكتملة.");
    return;
  }
  await sendMessage(
    chatId,
    `⏳ <b>جارٍ فحص المصدر واستخراج الحلقات...</b>\nقد يستغرق هذا بضع ثوانٍ حسب سرعة المصدر.`
  );
  try {
    const res = await resolveAndEnqueueImport(chatId, parsed.request);
    if (posterPhoto?.fileId && res.ok && res.seriesId) {
      const upd = await updateTelegramSeriesPoster(res.seriesId, {
        posterFileId: posterPhoto.fileId,
        posterMessageId: posterPhoto.messageId,
      }).catch(() => null);
      if (upd) {
        res.hasPoster = true;
        invalidateTelegramPosterCache(upd.id);
        res.messageAr += `\n🖼️ البوستر: <b>حُفظ من الصورة المرفقة مع الأمر ✅</b>`;
      }
    }
    const importRows: Array<Array<{ text: string; callback_data: string }>> = [];
    if (res.ok && res.seriesId) {
      importRows.push([{
        text: res.hasPoster ? "🖼️ تغيير البوستر" : "🖼️ إضافة بوستر الآن",
        callback_data: `tg_set_poster:${res.seriesId}`,
      }]);
    }
    if (res.ok) {
      importRows.push([{ text: "🛑 إيقاف الطابور بالكامل", callback_data: "tg_q_stop" }]);
    }
    await sendMessage(
      chatId,
      res.messageAr,
      res.ok ? { reply_markup: { inline_keyboard: importRows } } : {}
    );
  } catch (err: any) {
    console.error("[tg-auto] /import error:", err?.message || err);
    await sendMessage(
      chatId,
      `⚠️ حدث خطأ أثناء فحص المصدر: <code>${escapeTelegramHtml(String(err?.message || err).slice(0, 180))}</code>\n💡 يمكنك استخدام أمر /سحب مع الروابط المباشرة أو إرسال رابط بديل.`
    );
  }
}

async function executeDirectPosterBind(
  chatId: number | string,
  spec: { section: any; title: string; posterUrl: string }
) {
  const matches = await searchTelegramSeriesByTitle(spec.title, 6).catch(() => [] as any[]);
  const target = spec.section
    ? matches.find((m) => m.section === spec.section) || matches[0]
    : matches[0];
  let updated: any = null;
  if (target) {
    updated = await updateTelegramSeriesPoster(target.id, { posterUrl: spec.posterUrl });
  } else {
    updated = await findOrUpsertSeries({
      section: spec.section || "anime",
      title: spec.title,
      posterUrl: spec.posterUrl,
    });
    if (updated && !updated.poster_url) {
      updated = (await updateTelegramSeriesPoster(updated.id, { posterUrl: spec.posterUrl })) || updated;
    }
  }
  if (updated) {
    invalidateTelegramPosterCache(updated.id);
    await sendMessage(
      chatId,
      `✅ <b>تم حفظ وربط البوستر بنجاح!</b>\n🎬 <b>${escapeTelegramHtml(updated.title)}</b>\n🖼️ <code>${escapeTelegramHtml(spec.posterUrl)}</code>`
    );
  } else {
    await sendMessage(chatId, "⚠️ تعذر حفظ البوستر للعمل حالياً.");
  }
}

async function downloadTelegramPhotoBuffer(fileId: string): Promise<Buffer | null> {
  const tok = await getToken();
  if (!tok || !fileId) return null;
  try {
    const metaRes = await fetch(`https://api.telegram.org/bot${tok}/getFile?file_id=${encodeURIComponent(fileId)}`, {
      signal: AbortSignal.timeout(15_000),
    });
    const meta: any = await metaRes.json().catch(() => null);
    const filePath = String(meta?.result?.file_path || "");
    if (!metaRes.ok || !filePath) return null;
    const fileRes = await fetch(`https://api.telegram.org/file/bot${tok}/${filePath}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!fileRes.ok) return null;
    const buf = Buffer.from(await fileRes.arrayBuffer());
    return buf.length > 0 && buf.length <= 15 * 1024 * 1024 ? buf : null;
  } catch {
    return null;
  }
}

async function ocrTelegramPhoto(fileId: string): Promise<string> {
  const buf = await downloadTelegramPhotoBuffer(fileId);
  if (!buf) return "";
  const dir = await mkdtemp(join(tmpdir(), "nova-bot-ocr-"));
  const imgPath = join(dir, "photo.jpg");
  try {
    await writeFile(imgPath, buf);
    return await new Promise<string>((resolve) => {
      execFile(
        process.env.TESSERACT_BIN || "tesseract",
        [imgPath, "stdout", "-l", "ara+eng", "--psm", "6"],
        { timeout: 75_000, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout) => resolve(err ? "" : String(stdout || ""))
      );
    });
  } catch {
    return "";
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function cleanRequestedWorksWithAi(ocrText: string, fallback: RequestedWork[]): Promise<RequestedWork[]> {
  if (!ocrText.trim() || fallback.length === 0) return fallback;
  try {
    const prompt =
      "هذا نص OCR من لقطة شاشة بوت فيها رسالة طلب عمل جديد. استخرج الأعمال المطلوبة فقط، " +
      "قابل الاسم العربي بالإنجليزي بالترتيب، أصلح أخطاء OCR الواضحة دون اختراع أعمال، " +
      "وتجاهل رسائل الرفع والبوستر والطابور. أعد JSON فقط: " +
      "{\"works\":[{\"titleAr\":\"\",\"titleEn\":\"\",\"section\":\"cartoon|anime|dubbed|spacetoon|cartoon2|animation|film|manga|manhwa\"}]}\n\nOCR:\n" +
      ocrText.slice(0, 6000);
    const res = await askRemoteAi({ prompt, model: "runcomputer:deepseek-v4.1-flash-1017" });
    const reply = String(res.reply || "");
    const jsonText = reply.match(/\{[\s\S]*\}/)?.[0];
    if (!res.ok || !jsonText) return fallback;
    const parsed = JSON.parse(jsonText);
    const rows = Array.isArray(parsed?.works) ? parsed.works : [];
    const allowed = new Set(["cartoon", "anime", "dubbed", "spacetoon", "cartoon2", "animation", "film", "manga", "manhwa", "aw_animation"]);
    const works: RequestedWork[] = rows.slice(0, 20).map((w: any) => {
      const titleAr = String(w?.titleAr || "").trim() || null;
      const titleEn = String(w?.titleEn || "").trim() || null;
      return {
        titleAr,
        titleEn,
        title: titleAr || titleEn || "",
        section: allowed.has(String(w?.section)) ? (String(w.section) as any) : null,
      };
    }).filter((w: RequestedWork) => w.title.length >= 2);
    if (works.length === 0 || Math.abs(works.length - fallback.length) > 2) return fallback;
    return works;
  } catch {
    return fallback;
  }
}

async function handleRequestedWorks(chatId: number | string, works: RequestedWork[], sourceLabel: string) {
  const list = works.slice(0, 12);
  await sendMessage(
    chatId,
    `🧠 <b>فهمت ${sourceLabel}</b> — وجدت <b>${list.length}</b> عملاً مطلوباً، أبحث عن كل واحد منفصلاً الآن...`
  );
  const queueRows = await findQueueItemsByTitles(
    list.flatMap((w) => [w.titleAr || "", w.titleEn || "", w.title])
  ).catch(() => []);
  const lines: string[] = [`📋 <b>حالة الأعمال المطلوبة (${list.length}):</b>`];
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    const queries = [w.titleEn, w.titleAr].filter(Boolean) as string[];
    const hits: any[] = await runGroundedBotCatalogSearch({
      urls: [],
      sectionHint: w.section,
      rangeHint: null,
      wantsStartAction: false,
      wantsSearch: true,
      queries,
    } as any).catch(() => []);
    const existing = hits.find((h) => h.existingSeriesId);
    const importable = hits.find((h) => h.canAutoImport);
    const known = hits[0];
    const queued = queueRows.find((q) =>
      [w.titleAr, w.titleEn, w.title].filter(Boolean).some((t) =>
        q.title.toLowerCase().includes(String(t).toLowerCase()) ||
        String(t).toLowerCase().includes(q.title.toLowerCase())
      )
    );
    const status = queued
      ? `⏳ في الطابور (${queued.cnt} حلقة، ${queued.status})`
      : existing
        ? `✅ موجود في NOVA VIP (${escapeTelegramHtml(existing.title)})`
        : importable
          ? `🟢 موجود في مصدر قابل للاستيراد: ${escapeTelegramHtml(importable.sourceLabel)}${importable.episodesCount ? ` · ${importable.episodesCount} حلقة` : ""}`
          : known
            ? `🟡 معروف في ${escapeTelegramHtml(known.sourceLabel)} لكن بلا مصدر حلقات مدمج — يحتاج رابط صفحة العمل`
            : "🔴 غير موجود في المصادر — يحتاج رابطاً";
    const names = [w.titleAr, w.titleEn].filter(Boolean).join(" / ");
    lines.push(
      `${i + 1}. <b>${escapeTelegramHtml(names || w.title)}</b>${w.section ? ` ${getSectionHashtag(w.section)}` : ""}\n   ${status}`
    );
  }
  lines.push("", "أرسل رقم العمل أو رابطه لأبدأ به، ولن أرفع شيئاً دون تأكيدك عند تعدد النتائج.");
  await sendTelegramHtmlChunks(chatId, lines.join("\n"), lines.join("\n").replace(/<[^>]+>/g, ""));
}

async function handleAiChatTurn(chatId: number | string, promptBody: string) {
  const pref = getAdminAiPref(chatId);
  pref.explicitlyExited = false;
  const intents = extractAiSearchIntents(promptBody);
  // Context: "ابحث في مصادر خارجية" with no title means the episode that is
  // currently waiting for a replacement link.
  if (intents.wantsExternalSources && intents.queries.length === 0) {
    const awaiting = await hasAwaitingReplacementItem().catch(() => null);
    if (awaiting?.title) {
      intents.queries = [awaiting.title.replace(/[:：]\s*$/, "").trim()];
      if (!intents.sectionHint) intents.sectionHint = awaiting.section as any;
      if (!intents.episodeHint) intents.episodeHint = awaiting.episode_number;
      if (!intents.seasonHint) intents.seasonHint = awaiting.season_number;
    }
  }
  const statusMsg = intents.urls.length > 0 && intents.queries.length > 0
    ? `🔍 <i>جارٍ فحص الرابط والبحث عن المصادر والبوستر عبر ${escapeTelegramHtml(formatAiModelShort(pref.model))}...</i>`
    : intents.urls.length > 0
      ? `🌐 <i>جارٍ فحص الرابط واستخراج الحلقات والبوستر عبر ${escapeTelegramHtml(formatAiModelShort(pref.model))}...</i>`
      : intents.queries.length > 0
        ? `🔍 <i>جارٍ البحث عن «${escapeTelegramHtml(intents.queries[0])}» في مكتبة الأنمي والكرتون وجلب البوستر...</i>`
        : `🤖 <i>جاري التفكير عبر ${escapeTelegramHtml(formatAiModelShort(pref.model))}...</i>`;
  await sendMessage(chatId, statusMsg);

  const [qSummary, missingPosters, searchResults, inspectedPages] = await Promise.all([
    getQueueStatusSummary().then((s) => s.replace(/<[^>]+>/g, "")).catch(() => ""),
    listTelegramSeriesMissingPoster(5).catch(() => []),
    runGroundedBotCatalogSearch(intents).catch(() => []),
    inspectUrlsForBotAi(intents.urls).catch(() => []),
  ]);

  const contextSummary = buildNovaBotAiContext({
    queueSummary: qSummary,
    missingPosters: (missingPosters as Array<{ id: number; title: string; section: any }>).map((m) => ({ id: m.id, title: m.title, section: m.section })),
    searchResults,
    inspectedPages,
    intents,
  });

  const aiRes = await askRemoteAi({
    prompt: promptBody,
    model: pref.model,
    sessionId: pref.sessionId,
    contextSummary,
  });

  if (aiRes.ok && aiRes.sessionId) pref.sessionId = aiRes.sessionId;
  if (aiRes.ok && aiRes.model) pref.model = aiRes.model;

  const proposals = extractAiCommandProposals({
    aiReply: aiRes.reply || "",
    searchResults,
    inspectedPages,
    rangeHint: intents.rangeHint,
  });

  let finalBodyText = aiRes.ok && aiRes.reply ? aiRes.reply.trim() : "";
  if (!finalBodyText) {
    if (searchResults.length === 0 && inspectedPages.length === 0) {
      await sendMessage(
        chatId,
        `⚠️ تعذر الرد حالياً (${escapeTelegramHtml(aiRes.error || "ضغط مؤقت")}). جرّب مرة ثانية أو بدّل النموذج من /models.`,
        { reply_markup: buildAiChatKeyboard(chatId, proposals) }
      );
      return;
    }
    const summaryLines = [
      `🔎 **نتائج البحث الجاهزة لـ «${intents.queries[0] || "طلبك"}»:**`,
      ...searchResults.slice(0, 4).map((h, i) =>
        `${i + 1}. **${h.title}** (${h.sourceLabel}${h.episodesCount ? ` · ${h.episodesCount} ح` : ""})${h.posterUrl ? `\n   🖼️ البوستر: ${h.posterUrl}` : ""}`
      ),
    ];
    finalBodyText = summaryLines.join("\n");
  }

  finalBodyText = sanitizeAiReplyUrls({
    aiReply: finalBodyText,
    searchResults,
    inspectedPages,
    proposals,
  });

  let htmlReply = formatAiReplyAsTelegramHtml(finalBodyText);
  const hasExactProposalCmd = proposals.some((pr) => finalBodyText.includes(pr.commandText));
  if (proposals.length > 0 && !hasExactProposalCmd) {
    const cmdSnippets = proposals
      .slice(0, 2)
      .map((pr) => `<code>${escapeTelegramHtml(pr.commandText)}</code>`)
      .join("\n\n");
    htmlReply += `\n\n⚡ <b>أوامر جاهزة للنسخ أو التنفيذ الفوري بالأزرار:</b>\n${cmdSnippets}`;
  } else if (searchResults[0]?.posterUrl && !htmlReply.includes(searchResults[0].posterUrl)) {
    htmlReply += `\n\n🖼️ <b>البوستر الموثق:</b> <code>${escapeTelegramHtml(searchResults[0].posterUrl)}</code>`;
  }

  // External-source requests get a deterministic, grounded summary first:
  // what was understood, what was actually found, and no upload on ambiguity.
  if (intents.wantsExternalSources) {
    const understood = [
      intents.queries[0] ? `العمل: <b>${escapeTelegramHtml(intents.queries[0])}</b>` : null,
      intents.seasonHint ? `الموسم ${intents.seasonHint}` : null,
      intents.episodeHint ? `الحلقة ${intents.episodeHint}` : null,
      intents.qualityHint ? `الجودة ${intents.qualityHint}` : null,
    ].filter(Boolean).join(" · ");
    const foundLines = searchResults.slice(0, 5).map((h, i) =>
      `${i + 1}. <b>${escapeTelegramHtml(h.title)}</b> — ${escapeTelegramHtml(h.sourceLabel)}${h.episodesCount ? ` · ${h.episodesCount} حلقة` : ""}${h.canAutoImport ? " · قابل للاستيراد التلقائي" : " · يحتاج رابط صفحة أو /دفعة"}`
    );
    const header =
      `🌐 <b>بحثت في المصادر الخارجية فعلاً</b>${understood ? `\nفهمت طلبك: ${understood}` : ""}\n` +
      (foundLines.length
        ? `وجدت:\n${foundLines.join("\n")}\n${searchResults.length > 1 ? "⚠️ أكثر من نتيجة محتملة، فلن أرفع شيئاً حتى تختار أو تؤكد بالأزرار أدناه." : "اختر التنفيذ بالأزرار أدناه إن أردت الرفع."}`
        : "لم أجد نتيجة مطابقة في المصادر الخارجية المتاحة للبوت. أرسل الاسم الإنجليزي أو رابط صفحة العمل وسأفحصه فوراً.");
    htmlReply = `${header}\n\n${htmlReply}`;
  }

  const keyboard = buildAiChatKeyboard(chatId, proposals);
  await sendTelegramHtmlChunks(chatId, htmlReply, finalBodyText, { reply_markup: keyboard });
}

async function sendTelegramHtmlChunks(
  chatId: number | string,
  htmlText: string,
  plainFallback: string,
  extra: Record<string, any> = {}
) {
  const cleanHtml = String(htmlText || "").trim() || "—";
  if (cleanHtml.length <= 3600) {
    const ok = await sendMessage(chatId, cleanHtml, extra);
    if (ok) return;
    await sendTelegramTextChunks(chatId, plainFallback, extra);
    return;
  }
  const paragraphs = cleanHtml.split(/\n\n+/);
  const chunks: string[] = [];
  let current = "";
  for (const para of paragraphs) {
    if ((current + "\n\n" + para).length > 3200 && current) {
      chunks.push(current);
      current = para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  if (current) chunks.push(current);
  for (let i = 0; i < chunks.length; i++) {
    const isLast = i === chunks.length - 1;
    const ok = await sendMessage(chatId, chunks[i], isLast ? extra : {});
    if (!ok) {
      await sendTelegramTextChunks(chatId, plainFallback, extra);
      return;
    }
  }
}

async function sendTelegramTextChunks(chatId: number | string, plainText: string, extra: Record<string, any> = {}) {
  const clean = String(plainText || "").trim() || "—";
  const step = 3300;
  for (let i = 0; i < clean.length; i += step) {
    const part = escapeTelegramHtml(clean.slice(i, i + step));
    const isLast = i + step >= clean.length;
    await sendMessage(chatId, part, isLast ? extra : {});
  }
}

async function handleUpdate(update: any) {
  // ── 1. Handle admin callback buttons (strictly owner + channel human admins only) ──
  if (update.callback_query) {
    const cq = update.callback_query;
    const { ids: allowedAdmins } = await getAuthorizedTelegramAdmins();
    if (!isPrivateSenderAuthorized(cq, allowedAdmins)) {
      return; // Silently ignore unauthorized users
    }
    const data = String(cq.data || "");
    if (data.startsWith("tg_del_ep:")) {
      const epId = Number.parseInt(data.slice("tg_del_ep:".length), 10);
      if (Number.isFinite(epId) && epId > 0) {
        const ok = await softDeleteTelegramEpisode(epId);
        await answerCallbackQuery(cq.id, ok ? "🗑️ تم حذف الحلقة من التطبيق بنجاح" : "الحلقة محذوفة مسبقاً");
        if (ok && cq.message?.chat?.id) {
          await sendMessage(cq.message.chat.id, `🗑️ تم حذف الحلقة #${epId} من فهرس التطبيق.`);
        }
        return;
      }
    }
    if (data.startsWith("tg_del_ch:")) {
      const chId = Number.parseInt(data.slice("tg_del_ch:".length), 10);
      if (Number.isFinite(chId) && chId > 0) {
        const ok = await softDeleteTelegramChapter(chId);
        await answerCallbackQuery(cq.id, ok ? "🗑️ تم حذف الفصل من التطبيق بنجاح" : "الفصل محذوف مسبقاً");
        if (ok && cq.message?.chat?.id) {
          await sendMessage(cq.message.chat.id, `🗑️ تم حذف الفصل #${chId} من فهرس التطبيق.`);
        }
        return;
      }
    }
    if (data.startsWith("tg_ai_exec:") && cq.message?.chat?.id) {
      const actionId = data.slice("tg_ai_exec:".length).trim();
      const entry = aiActionStore.get(actionId);
      const chatId = cq.message.chat.id;
      if (!entry || Date.now() > entry.expiresAt || String(chatId) !== entry.chatId) {
        await answerCallbackQuery(cq.id, "انتهت صلاحية هذا الزر — اطلب أمراً جديداً");
        return;
      }
      const prop = entry.proposal;
      await answerCallbackQuery(cq.id, "⏳ جارٍ تنفيذ الأمر...");
      try {
        if (prop.kind === "import") {
          await executeImportCommand(chatId, prop.commandText);
        } else if (prop.kind === "leech") {
          await executeLeechCommand(chatId, prop.commandText);
        } else if (prop.kind === "batch") {
          await executeBatchCommand(chatId, prop.commandText, String(cq.from?.id || chatId));
        } else if (prop.kind === "poster" && prop.posterUrl) {
          await executeDirectPosterBind(chatId, {
            section: prop.section,
            title: prop.title,
            posterUrl: prop.posterUrl,
          });
        }
      } catch (err: any) {
        console.error("[tg-ai] exec callback error:", err?.message || err);
        await sendMessage(chatId, `⚠️ تعذر التنفيذ: <code>${escapeTelegramHtml(err?.message || "خطأ غير متوقع")}</code>`);
      }
      return;
    }
    if (data === "tg_ai_exit" && cq.message?.chat?.id) {
      const pref = getAdminAiPref(cq.message.chat.id);
      pref.activeChat = false;
      pref.explicitlyExited = true;
      await answerCallbackQuery(cq.id, "🛑 تم إنهاء الدردشة الذكية");
      await sendMessage(cq.message.chat.id, "🛑 تم إغلاق وضع الدردشة الذكية. أرسل /ai في أي وقت للعودة.");
      return;
    }
    if (data === "tg_ai_open_models" && cq.message?.chat?.id) {
      await answerCallbackQuery(cq.id, "⏳ جارٍ جلب النماذج...");
      const cId = cq.message.chat.id;
      const res = await fetchRemoteAiModels(false);
      if (res.ok && res.items.length > 0) {
        const pref = getAdminAiPref(cId);
        const rows: any[] = [];
        const list = res.items.slice(0, 12);
        for (let i = 0; i < list.length; i += 2) {
          rows.push(
            list.slice(i, i + 2).map((m) => ({
              text: (m.id === pref.model ? "✅ " : "") + m.label,
              callback_data: `tg_ai_model:${m.id}`,
            }))
          );
        }
        await sendMessage(cId, `🤖 <b>اختر نموذج DeepSeek المجاني أو Gemini أو Groq</b> (النشط: <code>${escapeTelegramHtml(formatAiModelShort(pref.model))}</code>):`, {
          reply_markup: { inline_keyboard: rows },
        });
      }
      return;
    }
    if (data.startsWith("tg_ai_model:")) {
      const chosen = data.slice("tg_ai_model:".length).trim();
      if (chosen && cq.message?.chat?.id) {
        const pref = getAdminAiPref(cq.message.chat.id);
        pref.model = chosen;
        pref.sessionId = null;
        await answerCallbackQuery(cq.id, `✅ تم التبديل إلى ${formatAiModelShort(chosen)}`);
        await sendMessage(cq.message.chat.id, `🤖 تم اختيار النموذج: <code>${escapeTelegramHtml(formatAiModelShort(chosen))}</code>`, {
          reply_markup: pref.activeChat ? buildAiChatKeyboard() : undefined,
        });
        return;
      }
    }

    if (data.startsWith("tg_q_") || data === "tg_batch_stop") {
      try {
        const qRes = await handleQueueCallback(data, cq.message?.chat?.id);
        await answerCallbackQuery(cq.id, qRes.toast);
        const qMsg = qRes.messageAr || (qRes as any).message;
        if (qMsg && cq.message?.chat?.id) {
          await sendMessage(cq.message.chat.id, qMsg);
        }
      } catch (err: any) {
        console.error("[tg-auto] queue callback error:", err?.message || err);
        await answerCallbackQuery(cq.id, "حدث خطأ أثناء المعالجة");
      }
      return;
    }

    if (data.startsWith("tg_set_poster:") && cq.message?.chat?.id) {
      const seriesId = Number.parseInt(data.slice("tg_set_poster:".length), 10);
      if (Number.isFinite(seriesId) && seriesId > 0) {
        const s = await getTelegramSeriesById(seriesId);
        if (!s) {
          await answerCallbackQuery(cq.id, "العمل غير موجود");
          return;
        }
        setAwaitingPosterForChat(cq.message.chat.id, s.id, s.title);
        await answerCallbackQuery(cq.id, "🖼️ أرسل صورة البوستر الآن");
        await sendMessage(
          cq.message.chat.id,
          `🖼️ <b>أرسل الآن صورة البوستر</b> (أو رابط الصورة) للعمل:\n🎬 <b>${escapeTelegramHtml(s.title)}</b>\n\n<i>(للالغاء أرسل /cancel)</i>`
        );
        return;
      }
    }

    if (data.startsWith("tg_bind_photo:") && cq.message?.chat?.id) {
      const seriesId = Number.parseInt(data.slice("tg_bind_photo:".length), 10);
      const pendingPhoto = pendingPhotoByChat.get(String(cq.message.chat.id));
      if (!pendingPhoto || Date.now() > pendingPhoto.expiresAt) {
        await answerCallbackQuery(cq.id, "انتهت صلاحية الصورة — أرسل الصورة مجدداً");
        return;
      }
      const updated = await updateTelegramSeriesPoster(seriesId, {
        posterFileId: pendingPhoto.fileId,
        posterMessageId: pendingPhoto.messageId,
      });
      if (updated) {
        invalidateTelegramPosterCache(updated.id);
        pendingPhotoByChat.delete(String(cq.message.chat.id));
        awaitingPosterByChat.delete(String(cq.message.chat.id));
        await answerCallbackQuery(cq.id, "✅ تم حفظ البوستر!");
        await sendMessage(
          cq.message.chat.id,
          `✅ <b>تم ربط البوستر بالعمل بنجاح!</b>\n🎬 <b>${escapeTelegramHtml(updated.title)}</b>`
        );
      } else {
        await answerCallbackQuery(cq.id, "تعذر العثور على العمل");
      }
      return;
    }

    if (data === "tg_poster_autofill" && cq.message?.chat?.id) {
      await answerCallbackQuery(cq.id, "🔍 جارٍ البحث عن البوسترات...");
      const cId = cq.message.chat.id;
      await sendMessage(cId, "🔍 <b>جارٍ البحث التلقائي عن البوسترات الناقصة في المصادر...</b>");
      const batchRes = await autoFillMissingPostersBatch(15);
      for (const s of await searchTelegramSeriesByTitle("", 20)) {
        invalidateTelegramPosterCache(s.id);
      }
      if (batchRes.updated > 0) {
        await sendMessage(
          cId,
          `✅ <b>تم العثور على ${batchRes.updated} بوستر وربطه تلقائياً!</b>\n` +
          batchRes.updatedTitles.map((x) => `• ${escapeTelegramHtml(x)}`).join("\n") +
          (batchRes.stillMissing.length > 0 ? `\n\n⚠️ متبقٍ ${batchRes.stillMissing.length} عمل يحتاج بوستر يدوياً:` : "")
        );
      } else {
        await sendMessage(cId, "ℹ️ لم يُعثر على بوسترات إضافية تلقائياً للأعمال المتبقية.");
      }
      if (batchRes.stillMissing.length > 0) {
        await sendPosterPickerMessage(cId, "set");
      }
      return;
    }

    if (data.startsWith("tg_pend_")) {
      try {
        const cbRes = await applyAdminCallbackToPending(data);
        await answerCallbackQuery(cq.id, cbRes.callbackToast);
        if (cbRes.result && cq.message?.chat?.id) {
          await dispatchIngestResultToAdmin(cq.message.chat.id, cbRes.result, false);
        }
      } catch (err: any) {
        console.error("[tg-storage] pending callback error:", err?.message || err);
        await answerCallbackQuery(cq.id, "حدث خطأ أثناء المعالجة");
      }
      return;
    }
    await answerCallbackQuery(cq.id, "تم");
    return;
  }

  // ── 2. Handle Private Storage Channel posts (new / edited episodes & posters) ──
  const chPost = update.channel_post || update.edited_channel_post;
  if (chPost && isStorageChannel(chPost.chat?.id)) {
    const isEdit = Boolean(update.edited_channel_post);
    try {
      const result = await handleStorageChannelPost(chPost, isEdit);
      if (result.handled && result.summary) {
        const adminId = await getAdminChatId();
        if (adminId) {
          await dispatchIngestResultToAdmin(adminId, result, isEdit);
        }
      }
    } catch (err: any) {
      console.error("[tg-storage] channel_post ingest error:", err?.message || err);
    }
    return;
  }

  const msg  = update.message;
  if (!msg) return;

  // Strict security gate: bot ONLY responds to private messages from owner + channel human admins
  const { ids: allowedAdminIds } = await getAuthorizedTelegramAdmins();
  if (!isPrivateSenderAuthorized(msg, allowedAdminIds)) {
    return; // Silently drop all non-admin DMs and all group/supergroup messages
  }

  const chatId   = msg.chat.id;
  const text     = (msg.text || "").trim();
  const from     = msg.from;
  const userName = from?.first_name || from?.username || "أدمن";
  const adminId  = await getAdminChatId();
  const isAdminSender = true;

  if (!syncedCommandChats.has(String(chatId))) {
    void syncAdminTelegramCommands([chatId]);
  }

  /* /start */
  if (text === "/start" || text.startsWith("/start ")) {
    void syncAdminTelegramCommands([chatId]);
    await sendMessage(chatId,
      `🛡️ أهلاً <b>${escapeTelegramHtml(userName)}</b> — لوحة إدارة <b>Anime NOVA</b> (خاصة بالأدمن فقط)\n\n` +
      `⚡ <b>أوامر الرفع السريع والتلقائي:</b>\n` +
      `• /تلقائي أو /auto — شرح الطرق الثلاث السريعة مع أمثلة جاهزة\n` +
      `• /دفعة أو /batch — رفع دفعة حلقات بدون تكرار الكتابة\n` +
      `• /انهاء أو /done — إنهاء وضع الدفعة\n` +
      `• /سحب أو /leech — سحب حلقات من روابط مباشرة ورفعها تلقائياً\n` +
      `• /استيراد أو /import — سحب مسلسل كامل من التطبيق أو رابط خارجي\n` +
      `• /الطابور أو /queue — متابعة حالة الطابور\n\n` +
      `📌 <b>أوامر عامة:</b>\n` +
      `• /صيغ أو /templates — صيغ رفع الحلقات اليدوية\n` +
      `• /معلق أو /pending — الحلقات التي تنتظر إكمال بياناتها\n` +
      `• /الغاء أو /cancel — إلغاء آخر حلقة معلّقة
• /بوستر أو /poster — إضافة أو تغيير بوستر عمل 🖼️\n` +
      `• /الادمن أو /admins — قائمة الأدمن المصرّح لهم\n` +
      `• /today — حلقات اليوم\n\n` +
      `🤖 <b>المساعد الذكي (DeepSeek المجاني + Gemini + Groq) والمتصفح الخفيف (على الخادم الجديد):</b>\n` +
      `• /ai &lt;سؤالك&gt; — الدردشة مع DeepSeek المجاني أو Gemini أو Groq للمساعدة في جلب المصادر والترتيب\n` +
      `• /models — عرض وتبديل نماذج DeepSeek المجاني وGemini وGroq بالأزرار\n` +
      `• /model &lt;اسم النموذج&gt; — تغيير النموذج مباشرة\n` +
      `• /ai_new — بدء محادثة جديدة\n` +
      `• /grab &lt;رابط&gt; — فحص رابط محمي بـ Cloudflare بدون صور أو إعلانات`
    );
    return;
  }

  /* /الادمن أو /admins — عرض وتحديث قائمة الأدمن المصرّح لهم */
  if (text === "/admins" || text === "/الادمن" || text === "/الأدمن") {
    const { details } = await getAuthorizedTelegramAdmins(true);
    const listLines = details.map((a, idx) => {
      const roleAr = a.role === "creator" ? "المالك" : "أدمن";
      const handle = a.username ? ` (${escapeTelegramHtml(a.username)})` : "";
      return `${idx + 1}. <b>${escapeTelegramHtml(a.name)}</b>${handle} · <code>${a.id}</code> — ${roleAr}`;
    });
    await sendMessage(
      chatId,
      `🛡️ <b>الأدمن المصرّح لهم باستخدام البوت (${details.length}):</b>\n\n` +
      (listLines.length ? listLines.join("\n") : "—") +
      `\n\n<i>يتم التحديث تلقائياً من قائمة أدمن قنواتك — أي شخص خارج هذه القائمة يتم تجاهله تماماً.</i>`
    );
    return;
  }

  /* /صيغ أو /templates — صيغ رفع الحلقات لقناة التخزين */
  if (text === "/templates" || text === "/صيغ" || text === "/الصيغ" || text.startsWith("/templates ")) {
    await sendMessage(chatId, formatTemplatesMessage());
    return;
  }

  /* /معلق أو /pending — عرض الحلقات التي تنتظر إكمال البيانات */
  if (isAdminSender && (text === "/pending" || text === "/معلق" || text === "/المعلق")) {
    const res = await getLatestPendingSummary();
    await dispatchIngestResultToAdmin(chatId, res, false);
    return;
  }

  /* /الغاء أو /cancel — إلغاء آخر حلقة معلّقة أو انتظار بوستر */
  if (isAdminSender && (text === "/cancel" || text === "/الغاء" || text === "/إلغاء")) {
    if (getAwaitingPosterForChat(chatId)) {
      awaitingPosterByChat.delete(String(chatId));
      await sendMessage(chatId, "✅ تم إلغاء وضع إرسال البوستر.");
      return;
    }
    const cancelled = await cancelLatestPendingUpload();
    await sendMessage(
      chatId,
      cancelled.ok
        ? "❌ تم إلغاء آخر حلقة معلّقة — لن يتم نشرها في التطبيق."
        : "ℹ️ لا توجد أي حلقة معلّقة لإلغائها حالياً."
    );
    return;
  }

  /* /تلقائي أو /auto — دليل الرفع السريع */
  if (text === "/auto" || text === "/تلقائي" || text === "/تلقائى") {
    await sendMessage(chatId, formatAutomationHelpMessage());
    return;
  }

  /* /دفعة أو /batch — تفعيل وضع الدفعة السريع */
  if (/^\/(batch|دفعة|دفعه)(\s|$)/i.test(text)) {
    await executeBatchCommand(chatId, text, String(from?.id || chatId));
    return;
  }

  /* /انهاء أو /done — إنهاء وضع الدفعة */
  if (/^\/(done|انهاء|إنهاء)(\s|$)/i.test(text)) {
    const stopped = await stopBatchSession();
    if (!stopped) {
      await sendMessage(chatId, "ℹ️ لا يوجد وضع دفعة نشط حالياً.");
      return;
    }
    await sendMessage(
      chatId,
      `✅ <b>تم إنهاء وضع الدفعة</b> لـ <b>${escapeTelegramHtml(stopped.title)}</b>.\n` +
        `📊 إجمالي ما تم رفعه في هذه الدفعة: <b>${stopped.uploaded_count}</b> حلقة/فصل.`
    );
    return;
  }

  /* /سحب أو /leech — سحب حلقات من روابط مباشرة أو مواقع فيديو ورفعها لتليجرام */
  if (/^\/(leech|سحب|رفع_رابط|رفع_روابط)(\s|\n|$)/i.test(text)) {
    await executeLeechCommand(chatId, text);
    return;
  }

  /* /استيراد أو /import — سحب مسلسل كامل تلقائياً (من مصادر التطبيق أو رابط خارجي) */
  if (/^\/(import|استيراد|سحب_مسلسل)(\s|\n|$)/i.test(text)) {
    await executeImportCommand(chatId, text);
    return;
  }

  /* /الطابور أو /queue — عرض حالة طابور السحب والرفع */
  if (/^\/(queue|الطابور|طابور)(\s|$)/i.test(text)) {
    const summary = await getQueueStatusSummary();
    await sendMessage(chatId, summary, {
      reply_markup: {
        inline_keyboard: [[{ text: "🛑 إيقاف الطابور بالكامل", callback_data: "tg_q_stop" }]],
      },
    });
    return;
  }

  /* /models أو /النماذج — عرض وتبديل نماذج DeepSeek المجاني وGemini وGroq على الخادم الجديد */
  if (/^\/(models|النماذج)(\s|$)/i.test(text)) {
    await sendMessage(chatId, "⏳ جارٍ جلب قائمة نماذج DeepSeek المجاني وGemini وGroq...");
    const res = await fetchRemoteAiModels(true);
    if (!res.ok || res.items.length === 0) {
      await sendMessage(chatId, `⚠️ تعذر جلب النماذج من الخادم الجديد: <code>${escapeTelegramHtml(res.error || "غير متصل")}</code>`);
      return;
    }
    const pref = getAdminAiPref(chatId);
    const rows: any[] = [];
    const list = res.items.slice(0, 12);
    for (let i = 0; i < list.length; i += 2) {
      rows.push(
        list.slice(i, i + 2).map((m) => ({
          text: (m.id === pref.model ? "✅ " : "") + m.label,
          callback_data: `tg_ai_model:${m.id}`,
        }))
      );
    }
    await sendMessage(
      chatId,
      `🤖 <b>اختر نموذج DeepSeek المجاني أو Gemini أو Groq</b> (النشط حالياً: <code>${escapeTelegramHtml(formatAiModelShort(pref.model))}</code>):`,
      { reply_markup: { inline_keyboard: rows } }
    );
    return;
  }

  /* /model أو /نموذج <اسم> */
  if (/^\/(model|نموذج)(\s+|$)/i.test(text)) {
    const chosen = text.replace(/^\/(model|نموذج)\s*/i, "").trim();
    const pref = getAdminAiPref(chatId);
    if (!chosen) {
      await sendMessage(chatId, `🤖 النموذج الحالي: <code>${escapeTelegramHtml(formatAiModelShort(pref.model))}</code>\nأرسل /models للتبديل بالأزرار.`);
      return;
    }
    pref.model = chosen;
    pref.sessionId = null;
    await sendMessage(chatId, `✅ تم التبديل إلى النموذج: <code>${escapeTelegramHtml(formatAiModelShort(chosen))}</code>`);
    return;
  }

  /* /ai_new أو /محادثة_جديدة */
  if (/^\/(ai_new|محادثة_جديدة)(\s|$)/i.test(text)) {
    const pref = getAdminAiPref(chatId);
    pref.sessionId = null;
    await sendMessage(chatId, "🔄 تم بدء محادثة جديدة مع المساعد الذكي (DeepSeek مجاني / Gemini / Groq).");
    return;
  }

  /* /poster أو /بوستر — عرض الأعمال بدون بوستر أو ربط بوستر مباشرة */
  if (/^\/(poster|بوستر|البوستر)(\s|$)/i.test(text)) {
    const directPoster = parseDirectPosterCommand(text);
    if (directPoster) {
      await executeDirectPosterBind(chatId, directPoster);
      return;
    }
    const q = text.replace(/^\/(poster|بوستر|البوستر)\s*/i, "").trim();
    if (!q) {
      await sendPosterPickerMessage(chatId, "set");
      return;
    }
    const matches = await searchTelegramSeriesByTitle(q, 8);
    if (matches.length === 0) {
      await sendMessage(chatId, `⚠️ لم أجد عملاً باسم «${escapeTelegramHtml(q)}». أرسل /بوستر لعرض القائمة.`);
      return;
    }
    if (matches.length === 1) {
      setAwaitingPosterForChat(chatId, matches[0].id, matches[0].title);
      await sendMessage(
        chatId,
        `🖼️ <b>أرسل الآن صورة البوستر</b> (أو رابط الصورة) للعمل:\n🎬 <b>${escapeTelegramHtml(matches[0].title)}</b>\n\n<i>(للالغاء أرسل /cancel)</i>`
      );
      return;
    }
    await sendMessage(
      chatId,
      `🖼️ اختر العمل المقصود لـ «${escapeTelegramHtml(q)}»:`,
      {
        reply_markup: {
          inline_keyboard: matches.map((s) => ([{
            text: `${s.poster_url || s.poster_file_id ? "🖼️" : "⚠️"} ${s.title.slice(0, 42)}`,
            callback_data: `tg_set_poster:${s.id}`,
          }])),
        },
      }
    );
    return;
  }

  /* إذا أرسل الأدمن صورة بوستر في المحادثة الخاصة بالبوت */
  if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    const bestPhoto = msg.photo[msg.photo.length - 1];
    const fileId = String(bestPhoto.file_id || "");
    const photoMsgId = Number(msg.message_id || 0) || null;
    const photoCaption = String(msg.caption || "").trim();
    const captionAction = classifyPhotoCaptionAction(photoCaption);
    const awaitingPoster = getAwaitingPosterForChat(chatId);
    if (awaitingPoster && fileId) {
      const updated = await updateTelegramSeriesPoster(awaitingPoster.seriesId, {
        posterFileId: fileId,
        posterMessageId: photoMsgId,
      });
      awaitingPosterByChat.delete(String(chatId));
      if (updated) {
        invalidateTelegramPosterCache(updated.id);
        await sendMessage(
          chatId,
          `✅ <b>تم حفظ البوستر وتحديث التطبيق بنجاح!</b>\n🎬 <b>${escapeTelegramHtml(updated.title)}</b>`
        );
      } else {
        await sendMessage(chatId, "⚠️ تعذر حفظ البوستر لهذا العمل.");
      }
      // The photo was the awaited poster; an explicit caption command still runs.
      if (captionAction.kind === "command" && captionAction.command === "import") {
        await executeImportCommand(chatId, photoCaption.startsWith("/") ? photoCaption : `/استيراد ${photoCaption}`, { fileId, messageId: photoMsgId });
      } else if (captionAction.kind === "command" && captionAction.command === "leech") {
        await executeLeechCommand(chatId, photoCaption.startsWith("/") ? photoCaption : `/سحب ${photoCaption}`, { fileId, messageId: photoMsgId });
      } else if (captionAction.kind === "command" && captionAction.command === "batch") {
        await executeBatchCommand(chatId, photoCaption, String(from?.id || chatId), { fileId, messageId: photoMsgId });
      }
      return;
    }
    // Caption first: an explicit command or a link in the caption is the
    // instruction and the photo is its poster — never OCR it.
    if (fileId && captionAction.kind === "command") {
      if (captionAction.command === "import") {
        await executeImportCommand(chatId, photoCaption.startsWith("/") ? photoCaption : `/استيراد ${photoCaption}`, { fileId, messageId: photoMsgId });
        return;
      }
      if (captionAction.command === "leech") {
        await executeLeechCommand(chatId, photoCaption.startsWith("/") ? photoCaption : `/سحب ${photoCaption}`, { fileId, messageId: photoMsgId });
        return;
      }
      if (captionAction.command === "batch") {
        await executeBatchCommand(chatId, photoCaption, String(from?.id || chatId), { fileId, messageId: photoMsgId });
        return;
      }
      if (captionAction.command === "poster") {
        const titleQ = photoCaption.replace(/^\/(?:poster|بوستر|البوستر)(?:@\S+)?\s*/i, "").trim();
        const matches = titleQ ? await searchTelegramSeriesByTitle(titleQ, 5).catch(() => [] as any[]) : [];
        if (matches.length === 1) {
          const updated = await updateTelegramSeriesPoster(matches[0].id, {
            posterFileId: fileId,
            posterMessageId: photoMsgId,
          });
          if (updated) {
            invalidateTelegramPosterCache(updated.id);
            await sendMessage(chatId, `✅ <b>تم ربط البوستر بـ «${escapeTelegramHtml(updated.title)}» بنجاح!</b>`);
            return;
          }
        }
        pendingPhotoByChat.set(String(chatId), { fileId, messageId: photoMsgId || 0, expiresAt: Date.now() + 10 * 60_000 });
        await sendPosterPickerMessage(chatId, "bind_photo");
        return;
      }
      pendingPhotoByChat.set(String(chatId), { fileId, messageId: photoMsgId || 0, expiresAt: Date.now() + 10 * 60_000 });
      await sendMessage(chatId, "🖼️ حفظت الصورة مؤقتاً، لكن هذا الأمر لا يُنفَّذ من تعليق صورة. أرسله نصاً، أو اختر العمل لربط الصورة كبوستر:");
      await sendPosterPickerMessage(chatId, "bind_photo");
      return;
    }
    if (fileId && captionAction.kind === "url") {
      if (await hasAwaitingReplacementItem().catch(() => false)) {
        const rep = await applyReplacementLinkToQueue(chatId, photoCaption).catch(() => null);
        const repMsg = rep?.messageAr || (rep as any)?.message;
        if (rep?.handled && repMsg) {
          await sendMessage(chatId, repMsg);
          return;
        }
      }
      pendingPhotoByChat.set(String(chatId), { fileId, messageId: photoMsgId || 0, expiresAt: Date.now() + 10 * 60_000 });
      await sendPosterPickerMessage(chatId, "bind_photo");
      return;
    }
    if (fileId && captionAction.kind === "works") {
      const captionWorks = parseRequestedWorks(photoCaption);
      if (captionWorks.length >= 2) {
        await handleRequestedWorks(chatId, captionWorks, "طلبك المكتوب مع الصورة");
        return;
      }
    }
    // No command/link in the caption: a screenshot of user requests is not a
    // poster, so read it; a poster caption skips OCR entirely.
    if (fileId && captionAction.shouldOcr) {
      const captionWorks = parseRequestedWorks(photoCaption);
      if (captionWorks.length >= 2) {
        await handleRequestedWorks(chatId, captionWorks, "طلبك المكتوب مع الصورة");
        return;
      }
      await sendMessage(chatId, "👁️ <i>أقرأ الصورة الآن لأفهم ما بداخلها...</i>");
      const ocrText = await ocrTelegramPhoto(fileId);
      const classified = classifyBotImageText(ocrText, photoCaption);
      if (classified.kind === "screenshot_requests" && classified.works.length > 0) {
        const works = await cleanRequestedWorksWithAi(ocrText, classified.works);
        await handleRequestedWorks(chatId, works, "لقطة الشاشة");
        return;
      }
      if (classified.kind === "screenshot") {
        await sendMessage(
          chatId,
          "👁️ فهمت أن هذه <b>لقطة شاشة</b> لا بوستر، لكن لم أستخرج منها أعمالاً مطلوبة بوضوح. أرسلها أوضح أو اكتب الأعمال معها مفصولة بـ <code>//</code> وسأبحث عن كل واحد منفصلاً."
        );
        return;
      }
      const ratio = Number(bestPhoto.width || 0) > 0 && Number(bestPhoto.height || 0) > 0
        ? Number(bestPhoto.width) / Number(bestPhoto.height)
        : 1;
      if (!ocrText && ratio < 0.55) {
        await sendMessage(
          chatId,
          "👁️ هذه تبدو <b>لقطة شاشة طويلة</b> لا بوستر، لكن تعذرت قراءتها الآن. أعد إرسالها أو اكتب الأعمال المطلوبة مفصولة بـ <code>//</code>."
        );
        return;
      }
    }
    if (photoCaption && fileId && captionAction.kind !== "command" && captionAction.kind !== "url") {
      const matches = await searchTelegramSeriesByTitle(photoCaption, 5);
      if (matches.length === 1) {
        const updated = await updateTelegramSeriesPoster(matches[0].id, {
          posterFileId: fileId,
          posterMessageId: photoMsgId,
        });
        if (updated) {
          invalidateTelegramPosterCache(updated.id);
          await sendMessage(
            chatId,
            `✅ <b>تم ربط البوستر بـ «${escapeTelegramHtml(updated.title)}» بنجاح!</b>`
          );
          return;
        }
      }
    }
    if (fileId) {
      pendingPhotoByChat.set(String(chatId), {
        fileId,
        messageId: photoMsgId || 0,
        expiresAt: Date.now() + 10 * 60_000,
      });
      await sendPosterPickerMessage(chatId, "bind_photo");
      return;
    }
  }

  /* /grab أو /فحص <الرابط> — فحص رابط محمي عبر المتصفح الخفيف في الخادم الجديد */
  if (/^\/(grab|فحص|كشف)(\s+|$)/i.test(text)) {
    const rawUrl = text.replace(/^\/(grab|فحص|كشف)\s*/i, "").trim().split(/\s+/)[0] || "";
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      await sendMessage(chatId, "🌐 أرسل الرابط بعد الأمر، مثال:\n<code>/grab https://example.com/anime</code>");
      return;
    }
    await sendMessage(chatId, "🌐 <b>جارٍ فتح الرابط بالمتصفح الخفيف (بدون إعلانات أو صور) على الخادم الجديد...</b>");
    const res = await fetchViaRemoteWorker(rawUrl, { includeHtml: false, waitMs: 2200 });
    if (!res?.ok) {
      await sendMessage(chatId, `❌ تعذر فحص الرابط: <code>${escapeTelegramHtml(res?.error || "فشل الاتصال")}</code>`);
      return;
    }
    const lines: string[] = [
      `📄 العنوان: ${res.title || "بدون عنوان"}`,
      `🔗 الرابط: ${res.finalUrl || rawUrl}`,
    ];
    if (res.mediaUrls?.length) {
      lines.push("", "🎬 روابط فيديو مباشرة (جاهزة للسحب):");
      res.mediaUrls.slice(0, 8).forEach((u) => lines.push("• " + u));
    }
    if (res.iframes?.length) {
      lines.push("", "📺 المشغلات (iframes):");
      res.iframes.slice(0, 10).forEach((u) => lines.push("• " + u));
    }
    if (res.episodeLinks?.length) {
      lines.push("", `📚 روابط مستخرجة (${res.episodeLinks.length}):`);
      res.episodeLinks.slice(0, 20).forEach((e, idx) => lines.push(`${idx + 1}. ${e.text || "رابط"} -> ${e.url}`));
    }
    if (!res.mediaUrls?.length && !res.iframes?.length && !res.episodeLinks?.length && res.textSample) {
      lines.push("", "📝 مقتطف:", res.textSample.slice(0, 800));
    }
    await sendTelegramTextChunks(chatId, lines.join("\n"));
    return;
  }

  /* /exit أو /خروج — إنهاء وضع الدردشة الذكية */
  if (/^\/(exit|خروج|ai_exit)(\s|$)/i.test(text)) {
    const pref = getAdminAiPref(chatId);
    pref.activeChat = false;
    pref.explicitlyExited = true;
    await sendMessage(chatId, "🛑 تم إنهاء وضع الدردشة الذكية. أرسل /ai في أي وقت لتفعيله مجدداً.");
    return;
  }

  /* /ai أو /اسال أو /ذكاء — تفعيل الدردشة المباشرة أو إرسال سؤال فوري */
  if (/^\/(ai|اسال|اسأل|ذكاء)(\s+|$)/i.test(text)) {
    const promptBody = text.replace(/^\/(ai|اسال|اسأل|ذكاء)\s*/i, "").trim();
    const pref = getAdminAiPref(chatId);
    pref.activeChat = true;
    pref.explicitlyExited = false;
    if (!promptBody) {
      await sendMessage(
        chatId,
        `🤖 <b>تم تفعيل وضع الدردشة الذكية (DeepSeek مجاني / Gemini / Groq)!</b>\n` +
        `النموذج النشط: <code>${escapeTelegramHtml(formatAiModelShort(pref.model))}</code>\n\n` +
        `💬 اكتب سؤالك، اطلب ترتيب روابط، أو الصق رابط موقع/حلقة وسأفتحه تلقائياً بالمتصفح الخفيف وأرتب لك أمر السحب أو الاستيراد.\n` +
        `🛑 للخروج أرسل /exit أو اضغط الزر بالأسفل.`,
        { reply_markup: buildAiChatKeyboard() }
      );
      return;
    }
    await handleAiChatTurn(chatId, promptBody);
    return;
  }

  /* /ايقاف_الطابور أو /stopqueue */
  if (/^\/(stopqueue|ايقاف_الطابور|إيقاف_الطابور)(\s|$)/i.test(text)) {
    const qRes = await handleQueueCallback("tg_q_stop", chatId);
    await sendMessage(chatId, qRes.messageAr || (qRes as any).message || qRes.toast);
    return;
  }

  /* /help */
  if (text === "/help") {
    await sendMessage(chatId,
      `🆘 <b>المساعدة</b>\n\n` +
      `🌐 الموقع: ${getPublicSiteOrigin()}\n\n` +
      `📝 للإبلاغ عن مشكلة: /report ثم اكتب المشكلة\n` +
      `💡 اقتراحات؟ أرسلها مباشرة!\n` +
      `🔧 مشاكل تقنية؟ اوصف المشكلة وسنتواصل معك`
    );
    return;
  }

  /* /today — حلقات اليوم */
  if (text === "/today" || text === "/اليوم") {
    await sendMessage(chatId, `⏳ <b>جاري جلب حلقات اليوم...</b>`);
    const now   = Math.floor(Date.now() / 1000);
    const since = now - 24 * 3600;
    const schedules = await fetchAiringSchedules(since, now + 3600);
    const items = schedules.filter((item: any) =>
      item.media?.type === "ANIME" && !item.media?.isAdult
    );
    if (items.length === 0) {
      await sendMessage(chatId, `📭 لا توجد حلقات عُرضت اليوم`);
    } else {
      const lines = items.map((item: any) => {
        const m = item.media;
        const title = m?.title?.english || m?.title?.romaji || "أنمي";
        const ep    = item.episode;
        return `🎌 <b>${title}</b> · ح${ep}`;
      });
      // إرسال على شكل مجموعات (10 لكل رسالة)
      const CHUNK = 10;
      await sendMessage(chatId, `📅 <b>حلقات اليوم (${items.length} حلقة)</b>`);
      for (let i = 0; i < lines.length; i += CHUNK) {
        const chunk = lines.slice(i, i + CHUNK).join("\n\n");
        await sendMessage(chatId, chunk);
        if (i + CHUNK < lines.length) await new Promise(r => setTimeout(r, 500));
      }
    }
    return;
  }

  /* /chatid — مفيد للأدمن */
  if (text === "/chatid") {
    await sendMessage(chatId,
      `🆔 <b>Chat ID الخاص بك:</b>\n<code>${chatId}</code>\n\n` +
      `اضغط على الرقم لنسخه — أضفه في <code>TELEGRAM_CHAT_ID</code> ليصلك التنبيهات`
    );
    return;
  }

  /* /report */
  if (text === "/report" || text.startsWith("/report ")) {
    const reportText = text.replace(/^\/report\s*/, "").trim();
    if (!reportText) {
      await sendMessage(chatId,
        `📝 اكتب مشكلتك بعد الأمر مباشرة:\n` +
        `<code>/report الفيديو لا يعمل في حلقة 5 من One Piece</code>`
      );
      return;
    }

    try {
      await sbInsert("reports", {
        type:              "bug",
        message:           reportText,
        page:              "telegram",
        user_display_name: `${userName} (TG:${chatId})`,
      });
    } catch { /* silent */ }

    await sendMessage(chatId,
      `✅ <b>تم استلام بلاغك!</b>\n\n` +
      `📝 ${reportText}\n\n` +
      `سنعمل على حلّه قريباً شكراً لك 🙏`
    );

    if (adminId && String(adminId) !== String(chatId)) {
      await sendMessage(adminId,
        `📨 <b>بلاغ جديد من تيليجرام</b>\n\n` +
        `👤 <b>المرسل:</b> ${userName} (<code>${chatId}</code>)\n` +
        `📝 <b>الرسالة:</b>\n${reportText}\n\n` +
        `🕐 ${new Date().toLocaleString("ar-SA", { timeZone: "Asia/Riyadh" })}`
      );
    }
    return;
  }

  /* إذا كان الأدمن في وضع انتظار البوستر وأرسل رابط صورة مباشر */
  if (isAdminSender && text && /^https?:\/\/\S+$/i.test(text)) {
    const awaitingPoster = getAwaitingPosterForChat(chatId);
    if (awaitingPoster) {
      const updated = await updateTelegramSeriesPoster(awaitingPoster.seriesId, {
        posterUrl: text.trim(),
      });
      awaitingPosterByChat.delete(String(chatId));
      if (updated) {
        invalidateTelegramPosterCache(updated.id);
        await sendMessage(
          chatId,
          `✅ <b>تم حفظ رابط البوستر للعمل بنجاح!</b>\n🎬 <b>${escapeTelegramHtml(updated.title)}</b>`
        );
      } else {
        await sendMessage(chatId, "⚠️ تعذر حفظ رابط البوستر.");
      }
      return;
    }
  }

  /* لو هناك حلقة في طابور السحب تنتظر رابطاً بديلاً وأرسل الأدمن رابطاً → أعد السحب فوراً */
  if (isAdminSender && text && !text.startsWith("/") && /https?:\/\//i.test(text)) {
    const awaiting = await hasAwaitingReplacementItem();
    if (awaiting) {
      try {
        const rep = await applyReplacementLinkToQueue(chatId, text);
        const repMsg = rep.messageAr || (rep as any).message;
        if (rep.handled && repMsg) {
          await sendMessage(chatId, repMsg);
          return;
        }
      } catch (err: any) {
        console.error("[tg-auto] replacement link error:", err?.message || err);
      }
    }
  }

  /* لو المرسل هو الأدمن ولديه حلقة معلّقة تنتظر إكمال الخانات الناقصة → طبّق التصحيح مباشرة */
  if (isAdminSender && text && !text.startsWith("/")) {
    const replyToId = typeof msg.reply_to_message?.message_id === "number" ? msg.reply_to_message.message_id : undefined;
    if (await hasPendingAdminUpload(replyToId)) {
      try {
        const res = await applyAdminReplyToPending(text, replyToId);
        if (res.handled) {
          await dispatchIngestResultToAdmin(chatId, res, false);
          return;
        }
      } catch (err: any) {
        console.error("[tg-storage] admin pending reply error:", err?.message || err);
      }
    }
  }

  /* إذا أرسل الأدمن رسالة تبدأ بـ #قسم ومعها رابط أو روابط (حتى بدون كتابة /استيراد أو /سحب) → نفّذها تلقائياً */
  if (isAdminSender && text && !text.startsWith("/")) {
    const implicitKind = detectImplicitAutoCommand(text);
    if (implicitKind === "import") {
      await executeImportCommand(chatId, `/استيراد ${text}`);
      return;
    }
    if (implicitKind === "leech") {
      await executeLeechCommand(chatId, `/سحب ${text}`);
      return;
    }
  }

  /* تفعيل تلقائي للمساعد الذكي في رسائل الأدمن الطبيعية (إلا إذا أغلقها الأدمن عبر /exit) */
  if (isAdminSender && text && !text.startsWith("/") && !/https?:\/\//i.test(text)) {
    const requestedWorks = parseRequestedWorks(text);
    if (requestedWorks.length >= 2 && (/\/\//.test(text) || /طلب/.test(text))) {
      await handleRequestedWorks(chatId, requestedWorks, "طلبك");
      return;
    }
  }

  const aiPref = getAdminAiPref(chatId);
  if (text && !text.startsWith("/") && (aiPref.activeChat || (!aiPref.explicitlyExited && text.length >= 2))) {
    aiPref.activeChat = true;
    await handleAiChatTurn(chatId, text);
    return;
  }

  /* رسالة عادية من أدمن ولا توجد حلقة معلّقة حالياً */
  await sendMessage(
    chatId,
    `ℹ️ لا توجد حلقة معلّقة أو رابط بديل مطلوب حالياً.\n\n` +
    `• أرسل /تلقائي لشرح الرفع السريع (دفعة + سحب + استيراد)\n` +
    `• أرسل /الطابور لمتابعة حالة السحب والرفع\n` +
    `• أرسل /ai لتفعيل الدردشة الذكية (DeepSeek مجاني / Gemini / Groq)\n` +
    `• أرسل /grab متبوعاً بالرابط لفحص رابط محمي بدون إعلانات`
  );
}

/* ── Webhook endpoint ─────────────────────────────────────────────────── */

router.post("/api/telegram/webhook", async (req: Request, res: Response) => {
  if (!isValidTelegramWebhookRequest(req)) {
    res.sendStatus(401);
    return;
  }
  res.sendStatus(200);
  try {
    await handleUpdate(req.body);
  } catch (e: any) {
    console.error("[telegram] webhook error:", e.message);
  }
});

/* ── Status endpoint ──────────────────────────────────────────────────── */

router.get("/api/telegram/status", async (req: Request, res: Response) => {
  if (!(await hasTelegramAdminAccess(req))) {
    res.status(401).json({ ok: false, error: "unauthorized" });
    return;
  }
  const tok = await getToken();
  if (!tok) {
    res.json({ ok: false, error: "TELEGRAM_BOT_TOKEN غير موجود — أضفه عبر /api/admin/setup" });
    return;
  }
  try {
    const r    = await fetch(`https://api.telegram.org/bot${tok}/getMe`, { signal: AbortSignal.timeout(8_000) });
    const data = await r.json() as any;
    const webhookR = await fetch(`https://api.telegram.org/bot${tok}/getWebhookInfo`, { signal: AbortSignal.timeout(8_000) });
    const webhook  = await webhookR.json() as any;
    res.json({
      ok:               data.ok,
      bot:              data.result,
      telegramError:    data.ok ? undefined : (data.description || "unknown"),
      errorCode:        data.ok ? undefined : data.error_code,
      webhook:          webhook.result,
      adminConfigured:  !!(await getAdminChatId()),
      channelConfigured: !!process.env.TELEGRAM_CHANNEL_ID,
      channelId:        process.env.TELEGRAM_CHANNEL_ID || null,
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ── Test episode notification ────────────────────────────────────────── */

router.post("/api/telegram/notify-test", async (req: Request, res: Response) => {
  if (!(await hasTelegramAdminAccess(req))) {
    res.status(401).json({ ok: false, error: "unauthorized" });
    return;
  }
  const channelId = process.env.TELEGRAM_CHANNEL_ID;
  if (!channelId) {
    res.status(400).json({
      ok:    false,
      error: "TELEGRAM_CHANNEL_ID غير مضبوط — أضفه في Secrets",
    });
    return;
  }
  const tok2 = await getToken();
  if (!tok2) {
    res.status(400).json({ ok: false, error: "TELEGRAM_BOT_TOKEN غير موجود — أضفه عبر /api/admin/setup" });
    return;
  }

  // Goodbye, Lara — عينة الاختبار تطابق المثال الذي طلبه المستخدم.
  const testAnilistId = 177637;
  const testTitle     = "Sayonara Lara";
  const testEp        = 4;

  const poster  = await fetchAnimePoster(testAnilistId);
  const caption = buildEpisodeCaption(testTitle, testEp);

  const photoSent = await sendChannelPhoto(poster || "", caption, { anilistId: testAnilistId, type: "ANIME" });
  const sent = photoSent;
  if (!sent) {
    res.status(502).json({
      ok: false,
      error: "تعذر إرسال الاختبار إلى القناة. تحقق من صلاحية البوت ورابط البوستر.",
      channelId,
      photoSent: false,
      posterAvailable: !!poster,
    });
    return;
  }

  res.json({ ok: true, channelId, hasPoster: photoSent, posterAvailable: !!poster, caption });
});

/* ── Scheduler status & manual trigger ───────────────────────────────── */

router.get("/api/telegram/scheduler", async (req: Request, res: Response) => {
  if (!(await hasTelegramAdminAccess(req))) {
    res.status(401).json({ ok: false, error: "unauthorized" });
    return;
  }
  res.json({
    running:    schedulerRunning,
    intervalMin: INTERVAL_MS / 60_000,
    lastRun:    schedulerLastRun ? new Date(schedulerLastRun * 1000).toISOString() : null,
    nextRun:    schedulerNextRun ? new Date(schedulerNextRun * 1000).toISOString() : null,
    sentToday:  schedulerSentToday,
    tokenOk:    !!(process.env.TELEGRAM_BOT_TOKEN || _cachedToken),
    channelOk:  !!process.env.TELEGRAM_CHANNEL_ID,
  });
});

router.post("/api/telegram/scheduler/run-now", async (req: Request, res: Response) => {
  if (!(await hasTelegramAdminAccess(req))) {
    res.status(401).json({ ok: false, error: "unauthorized" });
    return;
  }
  const runTok = await getToken();
  if (!runTok || !process.env.TELEGRAM_CHANNEL_ID) {
    res.status(400).json({ ok: false, error: "token أو channel غير مضبوط" });
    return;
  }
  res.json({ ok: true, message: "تشغيل الدورة يدوياً..." });
  runSchedulerCycle().catch(e => console.warn("[scheduler] manual run error:", e.message));
});

export default router;
