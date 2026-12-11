import test from "node:test";
import assert from "node:assert/strict";
import {
  extractAiSearchIntents,
  buildReadyBotCommand,
  buildNovaBotAiContext,
  formatAiReplyAsTelegramHtml,
  parseDirectPosterCommand,
  extractAiCommandProposals,
  sanitizeAiReplyUrls,
} from "./telegramAiAssistantLogic.mjs";
import { parseBatchCommand, parseImportCommand } from "./telegramAutoUploaderLogic.mjs";

test("extractAiSearchIntents extracts clean anime & cartoon queries, section hint, range, and URLs", () => {
  const res = extractAiSearchIntents("صديقي ابحث لي عن كرتون بن تن واعطني الصيغة الصحيحة وابدأ العمل مع البوستر");
  assert.equal(res.sectionHint, "cartoon");
  assert.equal(res.wantsStartAction, true);
  assert.ok(res.queries.some((q) => q.includes("بن تن")), `unexpected queries: ${JSON.stringify(res.queries)}`);

  const sp = extractAiSearchIntents('ابحث عن "دري لاند" في سبيستون من 1 الى 12 https://example.com/show');
  assert.equal(sp.sectionHint, "spacetoon");
  assert.deepEqual(sp.rangeHint, { fromEp: 1, toEp: 12 });
  assert.deepEqual(sp.urls, ["https://example.com/show"]);
  assert.equal(sp.queries[0], "دري لاند");
});

test("buildReadyBotCommand generates commands accepted cleanly by parseImportCommand and parseBatchCommand", () => {
  const impCmd = buildReadyBotCommand({
    kind: "import",
    section: "spacetoon",
    title: "دري لاند",
    posterUrl: "https://cdn.example.com/driland.jpg",
    fromEp: 1,
    toEp: 12,
  });
  const parsedImp = parseImportCommand(impCmd);
  assert.equal(parsedImp.ok, true);
  assert.equal(parsedImp.request.section, "spacetoon");
  assert.equal(parsedImp.request.posterUrl, "https://cdn.example.com/driland.jpg");

  const batchCmd = buildReadyBotCommand({
    kind: "batch",
    section: "anime",
    title: "Solo Leveling",
    posterUrl: "https://cdn.example.com/sl.jpg",
    fromEp: 1,
  });
  const parsedBatch = parseBatchCommand(batchCmd);
  assert.equal(parsedBatch.ok, true);
  assert.equal(parsedBatch.session.section, "anime");
  assert.equal(parsedBatch.session.posterUrl, "https://cdn.example.com/sl.jpg");
});

test("extractAiCommandProposals injects verified poster when AI omits it and synthesizes buttons", () => {
  const aiReply = [
    "هذا الأمر الجاهز لبدء الاستيراد:",
    "```text",
    "/استيراد #كرتون | بن تن | من 1 الى 10",
    "```",
  ].join("\n");
  const proposals = extractAiCommandProposals({
    aiReply,
    searchResults: [
      {
        title: "بن تن",
        titleEn: "Ben 10",
        section: "cartoon",
        sourceLabel: "كرتون 1",
        canAutoImport: true,
        episodesCount: 20,
        posterUrl: "https://cdn.example.com/ben10.jpg",
      },
    ],
  });
  assert.ok(proposals.length >= 2);
  assert.equal(proposals[0].kind, "import");
  assert.equal(proposals[0].posterUrl, "https://cdn.example.com/ben10.jpg");
  assert.match(proposals[0].commandText, /بوستر: https:\/\/cdn\.example\.com\/ben10\.jpg/);
});

test("parseDirectPosterCommand parses /بوستر #section | title | url", () => {
  const p = parseDirectPosterCommand("/بوستر #كرتون | بن تن | https://cdn.example.com/ben10.jpg");
  assert.deepEqual(p, {
    section: "cartoon",
    title: "بن تن",
    posterUrl: "https://cdn.example.com/ben10.jpg",
  });
});

test("formatAiReplyAsTelegramHtml converts markdown code blocks cleanly and escapes HTML", () => {
  const html = formatAiReplyAsTelegramHtml("جرب `<script>` و **مهم**:\n```\n/استيراد #سبيستون | أ & ب\n```");
  assert.match(html, /<code>&lt;script&gt;<\/code>/);
  assert.match(html, /<b>مهم<\/b>/);
  assert.match(html, /<pre><code>\/استيراد #سبيستون \| أ &amp; ب<\/code><\/pre>/);
});

test("buildNovaBotAiContext includes grounded search results and exact bot formats", () => {
  const ctx = buildNovaBotAiContext({
    searchResults: [
      {
        title: "سولو ليفلينغ",
        titleEn: "Solo Leveling",
        section: "anime",
        sourceLabel: "AniList",
        canAutoImport: false,
        episodesCount: 12,
        year: 2024,
        posterUrl: "https://s4.anilist.co/file/solo.jpg",
      },
    ],
  });
  assert.match(ctx, /\/استيراد #القسم/);
  assert.match(ctx, /Solo Leveling/);
  assert.match(ctx, /https:\/\/s4\.anilist\.co\/file\/solo\.jpg/);
});

test("extractAiCommandProposals and sanitizeAiReplyUrls replace AI-hallucinated posters with verified catalog posters", () => {
  const verifiedUrl = "https://anime-nova.top/api/dubbed/img?f=cat_1415781305.jpg";
  const fakeUrl = "https://image.tmdb.org/t/p/original/t56iXvZgKqg5wXm8H7fWp3d8W.jpg";
  const aiReply = [
    "1. هذا الأمر الجاهز:",
    "```text",
    `/استيراد #كرتون | عالم غامبول المدهش | من 1 الى 40 | بوستر: ${fakeUrl}`,
    "```",
    `البوستر: ${fakeUrl}`,
  ].join("\n");
  const searchResults = [
    {
      title: "عالم غامبول المدهش",
      titleEn: "The Amazing World of Gumball",
      section: "cartoon",
      sourceLabel: "مصدر كرتون 1 المدمج",
      canAutoImport: true,
      episodesCount: 40,
      posterUrl: verifiedUrl,
    },
  ];
  const proposals = extractAiCommandProposals({ aiReply, searchResults });
  assert.ok(proposals.length >= 1);
  assert.equal(proposals[0].kind, "import");
  assert.equal(proposals[0].posterUrl, verifiedUrl);
  assert.ok(proposals[0].commandText.includes(verifiedUrl));
  assert.ok(!proposals[0].commandText.includes(fakeUrl));

  const cleanReply = sanitizeAiReplyUrls({ aiReply, searchResults, proposals });
  assert.ok(!cleanReply.includes(fakeUrl));
  assert.ok(cleanReply.includes(verifiedUrl));
});

test("understands external-source requests in free Arabic", () => {
  const a = extractAiSearchIntents("ابحث في مصادر خارجية عن الجاسوسات الحلقة 4 موسم 1 بجودة 720p كرتون");
  assert.equal(a.wantsExternalSources, true);
  assert.equal(a.episodeHint, 4);
  assert.equal(a.seasonHint, 1);
  assert.equal(a.qualityHint, "720p");
  assert.equal(a.sectionHint, "cartoon");
  assert.ok(a.queries[0].includes("الجاسوسات"));
  assert.ok(!/خارجية|720/.test(a.queries[0]));

  const b = extractAiSearchIntents("دور لي برا على هانتر الحلقة ١٠");
  assert.equal(b.wantsExternalSources, true);
  assert.equal(b.episodeHint, 10);

  const c = extractAiSearchIntents("ابحث في مصادر خارجية");
  assert.equal(c.wantsExternalSources, true);
  assert.equal(c.queries.length, 0);

  const d = extractAiSearchIntents("شوف لي من مواقع ثانية ناروتو من 1 الى 12");
  assert.equal(d.wantsExternalSources, true);
  assert.deepEqual(d.rangeHint, { fromEp: 1, toEp: 12 });
});

test("parseRequestedWorks splits // lists and pairs Arabic with English", async () => {
  const { parseRequestedWorks, classifyBotImageText } = await import("./telegramAiAssistantLogic.mjs");
  const ocr = [
    "طلب عمل جديد — Anime NOVA",
    "التصنيف: كرتون / أنيميشن",
    "الاسم: . رنين الجواهر: أحجار الضياء//. الهداف//. دي جراي مان//. سلغتيرا",
    "المستخدم: Xstra7",
    "ملاحظة: Jewelpet: Kira Deco!//.Akaki Chi no Eleven//.D.Gray-man//.Slugterra",
  ].join("\n");
  const works = parseRequestedWorks(ocr);
  assert.equal(works.length, 4);
  assert.equal(works[0].titleEn, "Jewelpet: Kira Deco!");
  assert.equal(works[3].titleAr, "سلغتيرا");
  assert.equal(classifyBotImageText(ocr).kind, "screenshot_requests");
  assert.equal(classifyBotImageText("JEWELPET", "بوستر").kind, "poster");
  const typed = parseRequestedWorks("طلب: بن تن // غامبول // Jewelpet");
  assert.equal(typed.length, 3);
});
