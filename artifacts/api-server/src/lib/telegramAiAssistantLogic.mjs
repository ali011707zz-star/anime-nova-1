import {
  normalizeSection,
  normalizeMediaTitle,
  isMangaSection,
  getSectionDisplayInfo,
} from "./telegramStorageLogic.mjs";
import {
  isSafePublicMediaUrl,
  parseBatchCommand,
  parseLeechCommand,
  parseImportCommand,
} from "./telegramAutoUploaderLogic.mjs";

const SECTION_HASHTAG_BY_KEY = {
  anime: "#انمي",
  dubbed: "#انمي_مدبلج",
  spacetoon: "#سبيستون",
  cartoon: "#كرتون",
  cartoon2: "#كرتون2",
  animation: "#انميشن",
  aw_animation: "#انميشن_مدبلج",
  film: "#فيلم",
  manga: "#مانجا",
  manhwa: "#مانهوا",
};

export function getSectionHashtag(section) {
  return SECTION_HASHTAG_BY_KEY[section] || "#انمي";
}

function toWesternDigits(str) {
  return String(str || "").replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function extractAiSearchIntents(rawPrompt) {
  const original = String(rawPrompt || "").trim();
  const normalizedDigits = toWesternDigits(original);

  // 1. URLs
  const urls = Array.from(new Set(original.match(/https?:\/\/\S+/gi) || []))
    .map((u) => u.replace(/[),.;،!؟]+$/, "").trim())
    .filter((u) => isSafePublicMediaUrl(u));

  // 2. Section hint
  let sectionHint = null;
  const tagMatches = normalizedDigits.match(/#[\p{L}\p{N}_-]+/gu) || [];
  for (const tag of tagMatches) {
    const sec = normalizeSection(normalizeMediaTitle(tag.slice(1).replace(/_/g, " ")));
    if (sec) {
      sectionHint = sec;
      break;
    }
  }
  if (!sectionHint) {
    const low = normalizeMediaTitle(normalizedDigits);
    if (/(سبيستون|سبيس تون|spacetoon|carateen)/.test(low)) sectionHint = "spacetoon";
    else if (/(كرتون\s*2|كرتون مدبلج\s*2|ستارديما|sd2|cartoon\s*2)/.test(low)) sectionHint = "cartoon2";
    else if (/(انيميشن مدبلج|انميشن مدبلج|aw animation|aw dubbed)/.test(low)) sectionHint = "aw_animation";
    else if (/(انيميشن|انميشن|animation)/.test(low)) sectionHint = "animation";
    else if (/(انمي مدبلج|مدبلج عربي|مدبلج|animezid|dubbed)/.test(low)) sectionHint = "dubbed";
    else if (/(كرتون|كارتون|cartoon)/.test(low)) sectionHint = "cartoon";
    else if (/(مانهوا|مانها|ويبتون|manhwa|webtoon)/.test(low)) sectionHint = "manhwa";
    else if (/(مانجا|مانغا|manga)/.test(low)) sectionHint = "manga";
    else if (/(فيلم|فلم|افلام|movie|film)/.test(low)) sectionHint = "film";
    else if (/(انمي|دونغهوا|anime|donghua)/.test(low)) sectionHint = "anime";
  }

  // 3. Episode range hint
  let rangeHint = null;
  const rFull = normalizedDigits.match(/(?:من|from)\s*(?:الحلقة|الحلقه|حلقة|حلقه|ح)?\s*(\d{1,4})\s*(?:الى|إلى|الي|إلي|حتى|to|-)\s*(\d{1,4})/i);
  if (rFull) {
    const fromEp = Math.max(1, Number.parseInt(rFull[1], 10));
    const toEp = Math.max(fromEp, Number.parseInt(rFull[2], 10));
    rangeHint = { fromEp, toEp: Math.min(fromEp + 49, toEp) };
  } else {
    const rDash = normalizedDigits.match(/(?:^|\s)(\d{1,4})\s*-\s*(\d{1,4})(?=$|\s)/);
    if (rDash) {
      const fromEp = Math.max(1, Number.parseInt(rDash[1], 10));
      const toEp = Math.max(fromEp, Number.parseInt(rDash[2], 10));
      rangeHint = { fromEp, toEp: Math.min(fromEp + 49, toEp) };
    }
  }

  // 4. Action intent
  const wantsStartAction = /(ابد[أا]|بدء|شغل|نفذ|استيراد|استورد|اسحب|سحب|ارفع|رفع|دفعة|دفعه|اضف|أضف|الصيغة|صيغة|البوستر|بوستر|import|leech|batch|start)/i.test(original);
  const wantsExternalSources = /(مصادر\s*(خارجية|خارجيه|برا|بره|أخرى|اخرى|ثانية|ثانيه|بديلة|بديله)|(?:ابحث|بحث|دور|شوف|فتش)[^؟?]{0,20}?(?:برا|بره)|من\s*برا|من\s*الانترنت|من\s*الإنترنت|مواقع\s*(خارجية|أخرى|اخرى|ثانية)|موقع\s*(خارجي|آخر|اخر|ثاني)|external\s*sources?|outside\s*sources?)/i.test(original);
  const wantsSearch = /(ابحث|بحث|دور|شوف|فتش|search|find)/i.test(original);
  const wantsRetry = /(اعد|أعد|إعادة|اعادة|حاول\s*ثانية|حاول\s*مرة|retry|again)/i.test(original);
  const seasonMatch = normalizedDigits.match(/(?:الموسم|موسم|الجزء|جزء|season|s)\s*[:#-]?\s*(\d{1,2})\b/i);
  const seasonHint = seasonMatch ? Math.max(1, Number.parseInt(seasonMatch[1], 10)) : null;
  const episodeMatch = normalizedDigits.match(/(?:الحلقة|الحلقه|حلقة|حلقه|episode|ep|e)\s*[:#-]?\s*(\d{1,4})\b/i);
  const episodeHint = episodeMatch ? Math.max(1, Number.parseInt(episodeMatch[1], 10)) : null;
  const qualityMatch = normalizedDigits.match(/\b(360|480|720|1080|2160)\s*p?\b/i);
  const qualityHint = qualityMatch ? `${qualityMatch[1]}p` : null;

  // 5. Quoted titles take highest priority
  const queries = [];
  const addQuery = (q) => {
    const clean = String(q || "")
      .replace(/[«»"'`؟?!،,.:;()\[\]{}]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (clean.length >= 2 && !/^\d+$/.test(clean) && !queries.some((x) => normalizeMediaTitle(x) === normalizeMediaTitle(clean))) {
      queries.push(clean);
    }
  };

  const quotedRe = /["«']([^"»']{2,90})["»']/g;
  let qm;
  while ((qm = quotedRe.exec(original)) !== null) {
    addQuery(qm[1]);
  }

  // 6. Clean conversational prompt into candidate media title query
  let stripped = normalizedDigits;
  for (const u of urls) stripped = stripped.replace(u, " ");
  stripped = stripped
    .replace(/(?:ابحث|بحث|دور|فتش)?\s*(?:لي)?\s*(?:في|من)?\s*(?:مصادر|مواقع)\s*(?:خارجية|خارجيه|برا|بره|أخرى|اخرى|ثانية|ثانيه|بديلة|بديله)/giu, " ")
    .replace(/(?:من\s*برا|من\s*الانترنت|من\s*الإنترنت|external\s*sources?)/giu, " ")
    .replace(/(?:الموسم|موسم|الجزء|جزء|season)\s*[:#-]?\s*\d{1,2}\b/giu, " ")
    .replace(/(?:الحلقة|الحلقه|حلقة|حلقه|episode|ep)\s*[:#-]?\s*\d{1,4}\b/giu, " ")
    .replace(/\b(?:360|480|720|1080|2160)\s*p\b/giu, " ")
    .replace(/#[\p{L}\p{N}_-]+/gu, " ")
    .replace(/(?:من|from)\s*(?:الحلقة|الحلقه|حلقة|حلقه|ح)?\s*\d{1,4}\s*(?:الى|إلى|الي|إلي|حتى|to|-)\s*\d{1,4}/gi, " ")
    .replace(/(?:^|\s)(?:صديقي|اخي|أخي|يا\s*صديقي|مرحبا|أهلا|اهلا|السلام\s*عليكم|لو\s*سمحت|من\s*فضلك|ممكن|ساعدني|تقدر|هل\s*يمكن|في\s*البوت|بالبوت|للبوت|على\s*التطبيق|في\s*التطبيق)(?=$|\s|[،,.!؟?])/giu, " ")
    .replace(/(?:^|\s)(?:و|ف)?(?:ابحث\s*لي\s*عن|ابحث\s*عن|ابحث|بحث\s*عن|دور\s*لي\s*على|دور\s*على|دور|شوف\s*لي|جيب\s*لي|جبلي|هات\s*لي|احضر|أحضر|عطني|اعطني|أعطني|ابغى|أبغى|اريد|أريد|عايز|محتاج|احتاج|أحتاج|نريد|بدي|اخبرك\s*عنه|اخبرن\s*عنه|أخبرك\s*عنه|الذي\s*اخبرك|اللي\s*اقولك)(?=$|\s|[،,.!؟?])/giu, " ")
    .replace(/(?:^|\s)(?:و|ف|ب)?(?:الصيغة\s*الصحيحة|صيغة\s*الرفع|الصيغة|صيغة|الامر|الأمر|امر|أمر|مباشرة|مباشره|بدء\s*العمل|ابدأ\s*العمل|ابدا\s*العمل|ابدأ\s*به|ابدا\s*به|ابدأ|ابدا|البوستر|بوستر|غلاف|صورة|روابط|رابط|حلقات|حلقة|حلقه|الحلقات|الموسم\s*\d+|موسم\s*\d+|تحميل|تنزيل|رفع|استيراد|سحب|دفعة|دفعه)(?=$|\s|[،,.!؟?])/giu, " ")
    .replace(/(?:^|\s)(?:عن|على|الي|إلى|الى|مع|من|في|و|او|أو|ثم|ثمّ|الذي|التي|هذا|هذه|لي|لـ)(?=$|\s|[،,.!؟?])/giu, " ")
    .replace(/(?:^|\s)(?:مسلسلات|مسلسل|افلام|أفلام|فيلم|فلم|انميات|أنميات|الأنميات|الانميات|انمي|أنمي|الأنمي|الانمي|كراتين|الكرتون|كرتون|كارتون|مدبلجة|مدبلج|مترجمة|مترجم|بالعربية|بالعربي|عربي|سبيستون|انيميشن|أنيميشن|انميشن|دونغهوا|مانجا|مانهوا)(?=$|\s|[،,.!؟?])/giu, " ")
    .replace(/(?:^|\s)(?:search\s+for|find|look\s+up|download|upload|import|leech|batch|episodes?|anime|cartoon|dubbed|subbed|poster|command|format|please|with|and|the|for)(?=$|\s|[,.!?])/gi, " ");

  const fullClean = stripped.replace(/[«»"'`؟?!،,.:;|()\[\]{}]/g, " ").replace(/\s+/g, " ").trim();
  if (fullClean.length >= 2) {
    addQuery(fullClean);
  }

  return {
    urls,
    sectionHint,
    rangeHint,
    wantsStartAction,
    wantsExternalSources,
    wantsSearch,
    wantsRetry,
    seasonHint,
    episodeHint,
    qualityHint,
    queries: queries.slice(0, 3),
  };
}

export function buildReadyBotCommand(opts) {
  const kind = opts?.kind || "import";
  const section = opts?.section || "anime";
  const tag = getSectionHashtag(section);
  const title = String(opts?.title || "").replace(/[|\n\r]/g, " ").trim();
  const posterUrl = opts?.posterUrl && isSafePublicMediaUrl(opts.posterUrl) ? String(opts.posterUrl).trim() : null;
  const sourceUrl = opts?.sourceUrl && isSafePublicMediaUrl(opts.sourceUrl) ? String(opts.sourceUrl).trim() : null;
  const fromEp = Math.max(1, Number(opts?.fromEp) || 1);
  const toEp = opts?.toEp ? Math.max(fromEp, Math.min(fromEp + 49, Number(opts.toEp))) : fromEp + 11;
  const season = Math.max(1, Number(opts?.season) || 1);
  const quality = String(opts?.quality || "720p").trim();

  if (!title) return null;

  if (kind === "poster") {
    if (!posterUrl) return null;
    return `/بوستر ${tag} | ${title} | ${posterUrl}`;
  }
  if (kind === "batch") {
    const parts = [`/دفعة ${tag}`, title, `م${season}`, quality, `من ${fromEp}`];
    if (posterUrl) parts.push(`بوستر: ${posterUrl}`);
    return parts.join(" | ");
  }
  if (kind === "leech" && Array.isArray(opts?.episodeUrls) && opts.episodeUrls.length > 0) {
    const headParts = [`/سحب ${tag}`, title, `م${season}`, quality, `من ${fromEp}`];
    if (posterUrl) headParts.push(`بوستر: ${posterUrl}`);
    return `${headParts.join(" | ")}\n${opts.episodeUrls.slice(0, 25).join("\n")}`;
  }
  const parts = [`/استيراد ${tag}`, title];
  if (sourceUrl) parts.push(sourceUrl);
  parts.push(`من ${fromEp} الى ${toEp}`);
  if (posterUrl) parts.push(`بوستر: ${posterUrl}`);
  return parts.join(" | ");
}

export function buildNovaBotAiContext({
  queueSummary = "",
  missingPosters = [],
  searchResults = [],
  inspectedPages = [],
  intents = null,
}) {
  const lines = [
    "أنت المساعد الذكي المدمج داخل بوت تيليجرام لإدارة منصة أنمي نوفا (Anime NOVA Admin Bot).",
    "مهمتك مساعدة الأدمن في: (1) البحث عن الأنمي والكرتون وأعمال سبيستون والدونغهوا والمانجا وتحديد بياناتها وبوستراتها، (2) كتابة الصيغة الدقيقة لأوامر البوت مع البوستر الصحيح، (3) تحليل الروابط والمصادر لبدء الرفع الفوري.",
    "",
    "=== الأقسام المعتمدة في البوت (استخدم الوسم حرفياً) ===",
    "• #انمي (الأنمي المترجم والدونغهوا)",
    "• #انمي_مدبلج (الأنمي المدبلج للعربية - مصدر مدمج بالتطبيق)",
    "• #سبيستون (مسلسلات وأفلام سبيستون - مصدر مدمج بالتطبيق)",
    "• #كرتون (كرتون مدبلج 1 - مصدر مدمج بالتطبيق)",
    "• #كرتون2 (كرتون مدبلج 2 / ستارديما - مصدر مدمج بالتطبيق)",
    "• #انميشن (أفلام ومسلسلات الأنيميشن)",
    "• #انميشن_مدبلج (أنيميشن مدبلج للعربية)",
    "• #فيلم (أفلام الأنمي)",
    "• #مانجا | #مانهوا",
    "",
    "=== صيغ أوامر البوت الصحيحة ===",
    "1) استيراد مباشر من مصادر التطبيق (#سبيستون أو #كرتون أو #كرتون2 أو #انمي_مدبلج بدون رابط خارجي):",
    "   /استيراد #القسم | اسم العمل | من 1 الى 12 | بوستر: <رابط_البوستر>",
    "2) استيراد من رابط صفحة مسلسل خارجي:",
    "   /استيراد #القسم | اسم العمل | <رابط_صفحة_المسلسل> | من 1 الى 12 | بوستر: <رابط_البوستر>",
    "3) سحب حلقات من روابط فيديو أو استضافة مباشرة (كل رابط في سطر):",
    "   /سحب #القسم | اسم العمل | م1 | 720p | من 1 | بوستر: <رابط_البوستر>",
    "   <رابط_الحلقة_1>",
    "   <رابط_الحلقة_2>",
    "4) بدء وضع الدفعة (للرفع المباشر لقناة التخزين بدون تكرار الكتابة):",
    "   /دفعة #القسم | اسم العمل | م1 | 720p | من 1 | بوستر: <رابط_البوستر>",
    "5) حفظ/تغيير بوستر عمل مباشرة:",
    "   /بوستر #القسم | اسم العمل | <رابط_البوستر>",
    "",
    "قواعد صارمة للرد:",
    "- التزم بالحقائق والروابط الموجودة في نتائج البحث أدناه فقط؛ لا تخترع روابط من خيالك أبداً.",
    "- ممنوع تماماً وضع روابط معلومات مثل myanimelist.net أو anilist.co أو themoviedb.org كرابط حلقات داخل /استيراد (تلك مواقع معلومات لا تحتوي فيديو!).",
    "- إذا وُجد العمل في نتائج البحث، اعرض أهم معلوماته واكتب له أمراً جاهزاً للنسخ داخل كتلة كود (`...`) متضمناً #القسم والاسم والبوستر الموثق.",
    "- للأعمال الموجودة في مصادر التطبيق (#سبيستون / #كرتون / #كرتون2 / #انمي_مدبلج) قدّم أمر /استيراد المباشر فوراً لأنه لا يحتاج رابطاً خارجياً.",
    "- للأعمال غير الموجودة بمصادر سحب الحلقات المدمجة (مثل #انمي المترجم بدون رابط موقع)، قدّم أمر /دفعة مع البوستر الموثق أو اطلب رابط صفحة المسلسل لاستخدام /استيراد.",
    "- أجب بالعربية بأسلوب عملي ومباشر ومختصر بدون حشو.",
  ];

  if (intents?.sectionHint || intents?.queries?.length) {
    lines.push(
      "",
      `تحليل طلب الأدمن: استعلامات البحث=[${(intents.queries || []).join(" ، ") || "—"}]، القسم المرجّح=${intents.sectionHint ? getSectionHashtag(intents.sectionHint) : "غير محدد"}${intents.wantsExternalSources ? "، يريد مصادر خارجية فعلاً: اعرض نتائج المصادر الخارجية الموجودة في نتائج البحث ولا تكتفِ بالكلام" : ""}${intents.episodeHint ? `، الحلقة=${intents.episodeHint}` : ""}${intents.seasonHint ? `، الموسم=${intents.seasonHint}` : ""}${intents.qualityHint ? `، الجودة=${intents.qualityHint}` : ""}`
    );
  }

  if (searchResults.length > 0) {
    lines.push("", `=== نتائج البحث الحقيقية من كتالوجات ومصادر أنمي نوفا (${searchResults.length}) ===`);
    searchResults.slice(0, 10).forEach((hit, idx) => {
      const tag = getSectionHashtag(hit.section);
      const readyCmd = hit.suggestedCommand || buildReadyBotCommand({
        kind: hit.canAutoImport ? "import" : "batch",
        section: hit.section,
        title: hit.title,
        posterUrl: hit.posterUrl,
        sourceUrl: hit.sourceUrl,
        fromEp: 1,
        toEp: hit.episodesCount ? Math.min(24, hit.episodesCount) : 12,
      });
      lines.push(
        `${idx + 1}. ${hit.title}${hit.titleEn && hit.titleEn !== hit.title ? ` (${hit.titleEn})` : ""}`,
        `   القسم: ${tag} | المصدر: ${hit.sourceLabel} | قابل للاستيراد التلقائي المباشر: ${hit.canAutoImport ? "نعم" : "يحتاج رابطاً خارجياً أو /دفعة"}` +
          (hit.episodesCount ? ` | عدد الحلقات التقريبي: ${hit.episodesCount}` : "") +
          (hit.year ? ` | السنة: ${hit.year}` : "") +
          (hit.existingSeriesId ? ` | موجود مسبقاً بـ NOVA VIP (#${hit.existingSeriesId})` : ""),
        `   البوستر الموثق: ${hit.posterUrl || "غير متوفر"}`,
        hit.sourceUrl ? `   رابط المصدر: ${hit.sourceUrl}` : "",
        readyCmd ? `   الأمر الجاهز المقترح: ${readyCmd}` : ""
      );
    });
  } else if (intents?.queries?.length) {
    lines.push("", "=== نتائج البحث ===", "لم يتم العثور على تطابق مباشر في مصادر البث المدمجة أو الكتالوج لهذا الاستعلام. اقترح على الأدمن الصيغة الصحيحة (/استيراد مع رابط صفحة المسلسل، أو /دفعة) أو اسأله عن الاسم الإنجليزي للعمل.");
  }

  if (inspectedPages.length > 0) {
    lines.push("", "=== نتائج فحص الروابط المرسلة بالمتصفح الخفيف ===");
    inspectedPages.forEach((p, idx) => {
      lines.push(
        `رابط ${idx + 1}: ${p.finalUrl || p.url}`,
        `العنوان: ${p.title || "—"}`,
        `البوستر المكتشف: ${p.posterUrl || "غير متوفر"}`,
        `روابط حلقات مستخرجة (${p.episodeLinks?.length || 0}): ${(p.episodeLinks || []).slice(0, 6).map((e) => `${e.episodeNumber ?? "?"}: ${e.url}`).join(" | ") || "لا يوجد"}`,
        `روابط فيديو مباشرة (${p.mediaUrls?.length || 0}): ${(p.mediaUrls || []).slice(0, 5).join(" | ") || "لا يوجد"}`,
        p.iframes?.length ? `مشغلات iframe: ${p.iframes.slice(0, 4).join(" | ")}` : ""
      );
    });
  }

  if (queueSummary) {
    lines.push("", "=== حالة الطابور الحالية ===", queueSummary);
  }
  if (missingPosters.length > 0) {
    lines.push(
      `أعمال بلا بوستر (${missingPosters.length}): ` +
        missingPosters.slice(0, 5).map((s) => `${s.title} (#${s.id}, ${getSectionHashtag(s.section)})`).join(" | ")
    );
  }

  return lines.filter((l) => l !== undefined && l !== null && l !== "").join("\n");
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatAiReplyAsTelegramHtml(rawText) {
  const text = String(rawText || "").trim() || "—";
  const placeholders = [];
  const stash = (htmlSnippet) => {
    const idx = placeholders.length;
    placeholders.push(htmlSnippet);
    return `__TG_HTML_${idx}__`;
  };

  let out = text.replace(/```(?:[a-zA-Z0-9_-]+)?\r?\n?([\s\S]*?)```/g, (_m, code) =>
    stash(`<pre><code>${escapeHtml(String(code || "").trim())}</code></pre>`)
  );
  out = out.replace(/`([^`\n]{1,350})`/g, (_m, code) =>
    stash(`<code>${escapeHtml(String(code || "").trim())}</code>`)
  );
  out = out.replace(/\*\*([^\n*]{1,180})\*\*/g, (_m, bold) =>
    stash(`<b>${escapeHtml(bold)}</b>`)
  );

  out = escapeHtml(out);
  out = out.replace(/__TG_HTML_(\d+)__/g, (_m, idx) => placeholders[Number(idx)] || "");
  return out;
}

export function parseDirectPosterCommand(rawText) {
  const body = String(rawText || "")
    .replace(/^\/(?:poster|بوستر|البوستر)(?:@\S+)?\s*/i, "")
    .trim();
  if (!body) return null;
  const urlMatch = body.match(/https?:\/\/\S+/i);
  if (!urlMatch) return null;
  const posterUrl = urlMatch[0].trim();
  if (!isSafePublicMediaUrl(posterUrl)) return null;

  let rest = body.replace(urlMatch[0], " ").trim();
  let section = null;
  const tagMatches = rest.match(/#[\p{L}\p{N}_-]+/gu) || [];
  for (const tag of tagMatches) {
    const sec = normalizeSection(normalizeMediaTitle(tag.slice(1).replace(/_/g, " ")));
    if (sec && !section) section = sec;
    rest = rest.replace(tag, " ");
  }
  const title = rest
    .replace(/^(?:بوستر|poster)\s*[:=]\s*/i, "")
    .split(/[|\n]+/)
    .map((s) => s.replace(/^(?:بوستر|poster|الاسم|اسم)\s*[:=]\s*/i, "").trim())
    .filter(Boolean)
    .join(" ")
    .trim();
  if (!title || title.length < 2) return null;
  return { section, title, posterUrl };
}

export function sanitizeAiReplyUrls({
  aiReply = "",
  searchResults = [],
  inspectedPages = [],
  proposals = [],
}) {
  const verifiedPosters = new Set();
  const allowedUrls = new Set();
  for (const hit of searchResults) {
    if (hit?.posterUrl) {
      verifiedPosters.add(hit.posterUrl);
      allowedUrls.add(hit.posterUrl);
    }
    if (hit?.sourceUrl) allowedUrls.add(hit.sourceUrl);
  }
  for (const pg of inspectedPages) {
    if (pg?.url) allowedUrls.add(pg.url);
    if (pg?.posterUrl) {
      verifiedPosters.add(pg.posterUrl);
      allowedUrls.add(pg.posterUrl);
    }
    for (const ep of pg?.episodeLinks || []) {
      if (ep?.url) allowedUrls.add(ep.url);
    }
    for (const u of pg?.mediaUrls || []) allowedUrls.add(u);
  }
  for (const pr of proposals) {
    if (pr?.posterUrl) {
      verifiedPosters.add(pr.posterUrl);
      allowedUrls.add(pr.posterUrl);
    }
    if (pr?.sourceUrl) allowedUrls.add(pr.sourceUrl);
  }

  const fallbackPoster =
    proposals.find((p) => p?.posterUrl)?.posterUrl ||
    searchResults.find((h) => h?.posterUrl)?.posterUrl ||
    inspectedPages.find((p) => p?.posterUrl)?.posterUrl ||
    null;

  if (!fallbackPoster && verifiedPosters.size === 0) return String(aiReply || "");

  return String(aiReply || "").replace(/https?:\/\/[^\s)"'`<>]+/gi, (rawUrl) => {
    const clean = rawUrl.replace(/[،,.!؟?;:]+$/, "");
    const suffix = rawUrl.slice(clean.length);
    if (allowedUrls.has(clean)) return rawUrl;
    const looksLikeMediaPoster =
      /\.(?:jpg|jpeg|png|webp|avif)(?:\?|$)/i.test(clean) ||
      /(?:image\.tmdb\.org|cdn\.myanimelist\.net|s4\.anilist\.co|media\.kitsu\.io|\/api\/dubbed\/img)/i.test(clean);
    if (looksLikeMediaPoster && fallbackPoster) {
      return fallbackPoster + suffix;
    }
    return rawUrl;
  });
}

export function extractAiCommandProposals({
  aiReply = "",
  searchResults = [],
  inspectedPages = [],
  rangeHint = null,
}) {
  const proposals = [];
  const seenKeys = new Set();

  const verifiedPosterUrls = new Set();
  for (const hit of searchResults) {
    if (hit?.posterUrl) verifiedPosterUrls.add(hit.posterUrl);
  }
  for (const pg of inspectedPages) {
    if (pg?.posterUrl) verifiedPosterUrls.add(pg.posterUrl);
  }

  const bestPosterForTitle = (title, section) => {
    const normT = normalizeMediaTitle(title);
    for (const hit of searchResults) {
      if (!hit.posterUrl) continue;
      const hitNorm = normalizeMediaTitle(hit.title);
      const hitEnNorm = hit.titleEn ? normalizeMediaTitle(hit.titleEn) : "";
      if (
        (normT && hitNorm && (normT.includes(hitNorm) || hitNorm.includes(normT))) ||
        (normT && hitEnNorm && (normT.includes(hitEnNorm) || hitEnNorm.includes(normT)))
      ) {
        return hit.posterUrl;
      }
    }
    if (inspectedPages[0]?.posterUrl) return inspectedPages[0].posterUrl;
    const sameSec = searchResults.find((h) => h.section === section && h.posterUrl);
    return sameSec?.posterUrl || searchResults.find((h) => h.posterUrl)?.posterUrl || null;
  };

  const resolveVerifiedPoster = (candidateUrl, title, section) => {
    if (candidateUrl) {
      if (verifiedPosterUrls.size === 0 || verifiedPosterUrls.has(candidateUrl)) {
        return candidateUrl;
      }
      return bestPosterForTitle(title, section) || candidateUrl;
    }
    return bestPosterForTitle(title, section);
  };

  const applyVerifiedPosterToCommand = (cmdText, parsedPosterUrl, verifiedPoster) => {
    if (!verifiedPoster) return cmdText;
    if (parsedPosterUrl && parsedPosterUrl !== verifiedPoster && cmdText.includes(parsedPosterUrl)) {
      return cmdText.replace(parsedPosterUrl, verifiedPoster);
    }
    if (!parsedPosterUrl) {
      const lines = String(cmdText).split("\n");
      lines[0] = `${lines[0]} | بوستر: ${verifiedPoster}`;
      return lines.join("\n");
    }
    return cmdText;
  };

  const pushProposal = (p) => {
    const sig = `${p.kind}:${p.section}:${normalizeMediaTitle(p.title)}:${p.sourceUrl || ""}`;
    if (seenKeys.has(sig)) return;
    seenKeys.add(sig);
    proposals.push(p);
  };

  // 1. Scan code blocks and lines in AI reply for explicit valid bot commands
  const lines = String(aiReply || "")
    .replace(/```(?:[a-zA-Z0-9_-]+)?/g, "\n")
    .split(/\r?\n/)
    .map((l) => l.replace(/^(?:\d+[.)]\s*|[•\-*\s`])+/, "").replace(/[`]+$/, "").trim())
    .filter(Boolean);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isInfoOnlyUrl = (u) => /https?:\/\/(?:www\.)?(?:myanimelist\.net|anilist\.co|themoviedb\.org|imdb\.com|wikipedia\.org)\//i.test(String(u || ""));
    if (/^\/(?:import|استيراد|سحب_مسلسل)\b/i.test(line)) {
      const parsed = parseImportCommand(line);
      if (parsed.ok && !isInfoOnlyUrl(parsed.request.sourceUrl)) {
        const poster = resolveVerifiedPoster(parsed.request.posterUrl, parsed.request.title, parsed.request.section);
        const cmd = applyVerifiedPosterToCommand(line, parsed.request.posterUrl, poster);
        const secInfo = getSectionDisplayInfo(parsed.request.section, parsed.request.audioLang);
        pushProposal({
          kind: "import",
          section: parsed.request.section,
          title: parsed.request.title,
          posterUrl: poster,
          sourceUrl: parsed.request.sourceUrl,
          commandText: cmd,
          buttonLabel: `🚀 استيراد${poster ? " + بوستر" : ""} · ${parsed.request.title.slice(0, 18)} (${secInfo.labelAr.replace(/\s+\S+$/, "")})`,
        });
      }
    } else if (/^\/(?:batch|دفعة|دفعه)\b/i.test(line)) {
      const parsed = parseBatchCommand(line);
      if (parsed.ok) {
        const poster = resolveVerifiedPoster(parsed.session.posterUrl, parsed.session.title, parsed.session.section);
        const cmd = applyVerifiedPosterToCommand(line, parsed.session.posterUrl, poster);
        pushProposal({
          kind: "batch",
          section: parsed.session.section,
          title: parsed.session.title,
          posterUrl: poster,
          sourceUrl: null,
          commandText: cmd,
          buttonLabel: `📦 بدء الدفعة${poster ? " + البوستر" : ""} · ${parsed.session.title.slice(0, 20)}`,
        });
      }
    } else if (/^\/(?:leech|سحب|رفع_رابط|رفع_روابط)\b/i.test(line)) {
      const blockLines = [line];
      let j = i + 1;
      while (j < lines.length && (/^https?:\/\//i.test(lines[j]) || /^(?:الحلقة|ح|ep|\d+)\s*[:\-]?\s*https?:\/\//i.test(lines[j]))) {
        blockLines.push(lines[j]);
        j++;
      }
      const fullCmd = blockLines.join("\n");
      const parsed = parseLeechCommand(fullCmd);
      if (parsed.ok) {
        const poster = resolveVerifiedPoster(parsed.job.posterUrl, parsed.job.title, parsed.job.section);
        const fixedCmd = applyVerifiedPosterToCommand(fullCmd, parsed.job.posterUrl, poster);
        pushProposal({
          kind: "leech",
          section: parsed.job.section,
          title: parsed.job.title,
          posterUrl: poster,
          sourceUrl: null,
          commandText: fixedCmd,
          buttonLabel: `⚡ سحب (${parsed.job.items.length} ح)${poster ? " + البوستر" : ""} · ${parsed.job.title.slice(0, 18)}`,
        });
      }
    } else if (/^\/(?:poster|بوستر|البوستر)\b/i.test(line)) {
      const pCmd = parseDirectPosterCommand(line);
      if (pCmd) {
        const sec = pCmd.section || "anime";
        const poster = resolveVerifiedPoster(pCmd.posterUrl, pCmd.title, sec);
        const cmd = applyVerifiedPosterToCommand(line, pCmd.posterUrl, poster);
        pushProposal({
          kind: "poster",
          section: sec,
          title: pCmd.title,
          posterUrl: poster,
          sourceUrl: null,
          commandText: cmd,
          buttonLabel: `🖼️ حفظ البوستر · ${pCmd.title.slice(0, 22)}`,
        });
      }
    }
  }

  // 2. Synthesize deterministic high-confidence proposals from grounded search results
  const fromEp = rangeHint?.fromEp || 1;
  for (const hit of searchResults.slice(0, 3)) {
    const toEp = rangeHint?.toEp || (hit.episodesCount ? Math.min(24, hit.episodesCount) : 12);
    if (hit.canAutoImport && !isMangaSection(hit.section)) {
      const cmd = buildReadyBotCommand({
        kind: "import",
        section: hit.section,
        title: hit.title,
        posterUrl: hit.posterUrl,
        sourceUrl: hit.sourceUrl,
        fromEp,
        toEp,
      });
      if (cmd) {
        const secInfo = getSectionDisplayInfo(hit.section);
        pushProposal({
          kind: "import",
          section: hit.section,
          title: hit.title,
          posterUrl: hit.posterUrl || null,
          sourceUrl: hit.sourceUrl || null,
          commandText: cmd,
          buttonLabel: `🚀 استيراد${hit.posterUrl ? " + بوستر" : ""} · ${hit.title.slice(0, 16)} (${secInfo.labelAr.replace(/\s+\S+$/, "")})`,
        });
      }
    } else if (!isMangaSection(hit.section) && hit.posterUrl) {
      const batchCmd = buildReadyBotCommand({
        kind: "batch",
        section: hit.section,
        title: hit.title,
        posterUrl: hit.posterUrl,
        fromEp,
      });
      if (batchCmd) {
        pushProposal({
          kind: "batch",
          section: hit.section,
          title: hit.title,
          posterUrl: hit.posterUrl,
          sourceUrl: null,
          commandText: batchCmd,
          buttonLabel: `📦 بدء الدفعة + البوستر · ${hit.title.slice(0, 18)}`,
        });
      }
    }
    if (hit.posterUrl) {
      const posterCmd = buildReadyBotCommand({
        kind: "poster",
        section: hit.section,
        title: hit.title,
        posterUrl: hit.posterUrl,
      });
      if (posterCmd) {
        pushProposal({
          kind: "poster",
          section: hit.section,
          title: hit.title,
          posterUrl: hit.posterUrl,
          sourceUrl: null,
          commandText: posterCmd,
          buttonLabel: `🖼️ حفظ البوستر · ${hit.title.slice(0, 20)}`,
        });
      }
    }
  }

  return proposals.slice(0, 4);
}
