import test from "node:test";
import assert from "node:assert/strict";
import {
  formatRiftDeviceTimezone,
  extractAniListIdFromImageUrl,
  buildRiftAniListSearchCandidates,
  pickBestAniListMatchForRift,
  parseRiftHomeContentLatest,
  parseRiftArabicSubSources,
  isEpisodeDateStaleForNotification,
  mergeLatestEpisodesWithAnimeRift,
  shouldSilentlySeedOnStartup,
  isEligibleForRiftBackfillRecovery,
} from "./animeRiftLatestLogic.mjs";

test("formatRiftDeviceTimezone produces Dart microsecond ISO string without Z", () => {
  const d = new Date("2026-11-28T17:15:58.123Z");
  assert.equal(formatRiftDeviceTimezone(d), "2026-11-28T17:15:58.123000");
});

test("extractAniListIdFromImageUrl extracts bx ID from AniList CDN URL", () => {
  assert.equal(
    extractAniListIdFromImageUrl("https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx165159-aCFC9Sng7t4M.png"),
    165159,
  );
  assert.equal(extractAniListIdFromImageUrl("https://cdn.myanimelist.net/images/anime/1666/160106.jpg"), undefined);
});

test("buildRiftAniListSearchCandidates normalizes fractions and year suffixes", () => {
  const candidates = buildRiftAniListSearchCandidates("ranma ½ (2024) 3rd season", "ranma ½ (2024) season 3");
  assert.ok(candidates.includes("ranma 1/2 (2024) 3rd season"));
  assert.ok(candidates.includes("ranma 1/2 3rd season"));
});

test("pickBestAniListMatchForRift prefers exact release year and handles pinyin spacing", () => {
  const keroroResults = [
    { id: 516, seasonYear: 2004, format: "TV", title: { romaji: "Keroro Gunsou", english: "Sgt. Frog" } },
    { id: 216557, seasonYear: 2026, format: "TV", title: { romaji: "Keroro Gunsou☆", english: "KERORO☆" } },
  ];
  assert.equal(
    pickBestAniListMatchForRift(keroroResults, ["keroro gunsou☆"], 2026, "tv")?.id,
    216557,
  );

  const donghuaResults = [
    { id: 214974, seasonYear: 2026, format: "ONA", title: { romaji: "Da Xia Shou Mu Ren", english: "The Guardian of Daxia" } },
  ];
  assert.equal(
    pickBestAniListMatchForRift(donghuaResults, ["daxia shou mu ren"], 2026, "ona")?.id,
    214974,
  );
});

test("parseRiftHomeContentLatest picks only non-dubbed recent_releases section", () => {
  const items = parseRiftHomeContentLatest({
    sections: [
      {
        sectionTitle: "أحدث إصدارات المدبلجة (إنجليزي)",
        filterBy: "recent_releases",
        filterByDubReleases: true,
        dubLang: "en_dub",
        items: [{ _id: "dub1", title: "Dub Show", latest_episode_released: { episode_number: 5 } }],
      },
      {
        sectionTitle: "الإصدارات الحديثة",
        filterBy: "recent_releases",
        items: [
          {
            _id: "rift1",
            title: "ranma ½ (2024) 3rd season",
            alternative_title: "ranma ½ (2024) season 3",
            release_year: 2026,
            content_type: "tv",
            medium_picture: "https://cdn.myanimelist.net/images/anime/1.jpg",
            latest_episode_released: { episode_number: 9, date: "2026-11-28T17:15:58.123Z" },
          },
        ],
      },
    ],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].riftId, "rift1");
  assert.equal(items[0].episode, 9);
});

test("parseRiftArabicSubSources detects cr2/bkbz ar_sub and ignores non-Arabic", () => {
  assert.deepEqual(
    parseRiftArabicSubSources({
      items: [
        { _id: "1", provider: "cr2", sub_title: "en_sub", qualities: ["1080P"] },
        { _id: "2", provider: "bkbz", sub_title: "ar_sub", qualities: ["720P"] },
      ],
    }),
    { hasArabicSub: true, sites: ["animerift_bbz"], qualities: ["720P"] },
  );
  assert.equal(
    parseRiftArabicSubSources({
      items: [{ _id: "1", provider: "cr2", sub_title: "en_sub", qualities: ["720P"] }],
    }).hasArabicSub,
    false,
  );
});

test("isEpisodeDateStaleForNotification checks both date-only and ISO strings", () => {
  const now = Date.parse("2026-11-28T18:00:00Z");
  assert.equal(isEpisodeDateStaleForNotification("2026-11-28T17:15:58Z", now), false);
  assert.equal(isEpisodeDateStaleForNotification("2026-11-25T10:00:00Z", now), true);
  assert.equal(isEpisodeDateStaleForNotification("2026-11-28", now), false);
  assert.equal(isEpisodeDateStaleForNotification("2026-11-20", now), true);
  assert.equal(isEpisodeDateStaleForNotification("NEW", now), false);
});

test("mergeLatestEpisodesWithAnimeRift deduplicates by anilistId and normalized title, upgrading episode & freshness", () => {
  const now = Date.parse("2026-11-28T18:00:00Z");
  const base = [
    {
      animeId: 216557,
      anilistId: 216557,
      anslayerId: 12006,
      name: "KERORO☆",
      romaji: "Keroro Gunsou☆",
      titleAr: "كيرورو☆",
      episode: 9,
      updatedAt: "2026-11-28",
      titleVariants: ["KERORO☆"],
    },
    {
      animeId: 204389,
      anilistId: 204389,
      anslayerId: 63140,
      name: "A Wild Last Boss Appeared! Season 2",
      episode: 9,
      updatedAt: "NEW",
      titleVariants: ["A Wild Last Boss Appeared! Season 2"],
    },
  ];
  const rift = [
    {
      animeId: 216557,
      anilistId: 216557,
      sourceId: 9001,
      anslayerId: 9001,
      animeRiftId: "rift-keroro",
      name: "Keroro Gunsou☆",
      romaji: "keroro gunsou☆",
      episode: 9,
      updatedAt: "2026-11-28T01:23:14.263Z",
      origin: "animerift",
      titleVariants: ["keroro gunsou☆"],
    },
    {
      animeId: null,
      anilistId: null,
      sourceId: 9002,
      anslayerId: 9002,
      animeRiftId: "rift-lastboss",
      name: "A Wild Last Boss Appeared! Season 2",
      romaji: "yasei no last boss ga arawareta! 2nd season",
      english: "a wild last boss appeared! season 2",
      episode: 10,
      updatedAt: "2026-11-28T13:44:55.393Z",
      origin: "animerift",
      titleVariants: ["yasei no last boss ga arawareta! 2nd season", "a wild last boss appeared! season 2"],
    },
    {
      animeId: 209872,
      anilistId: 209872,
      sourceId: 9003,
      anslayerId: 9003,
      animeRiftId: "rift-ranma",
      name: "Ranma 1/2 (2024) 3rd Season",
      romaji: "ranma ½ (2024) 3rd season",
      episode: 9,
      updatedAt: "2026-11-28T17:15:58.123Z",
      origin: "animerift",
      titleVariants: ["ranma ½ (2024) 3rd season"],
    },
  ];

  const merged = mergeLatestEpisodesWithAnimeRift(base, rift, now);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].animeId, 209872); // Ranma ep 9 at 17:15Z is newest!
  assert.equal(merged[0].source, "anslayer");
  const lastBoss = merged.find((x) => x.animeId === 204389);
  assert.ok(lastBoss);
  assert.equal(lastBoss.episode, 10); // Upgraded from 9 to 10!
  assert.equal(lastBoss.anslayerId, 63140); // Preserved original anslayerId!
  assert.equal(lastBoss.animeRiftId, "rift-lastboss");
});

test("shouldSilentlySeedOnStartup keeps fresh episodes eligible after routine restarts while seeding old/tail items", () => {
  const now = Date.parse("2026-11-28T18:15:00.000Z");
  const freshRift = {
    animeRiftId: "rift-horror",
    episode: 8,
    updatedAt: "2026-11-28T17:34:47.234Z",
  };
  const oldRift = {
    animeRiftId: "rift-old",
    episode: 8,
    updatedAt: "2026-11-28T10:37:14.347Z",
  };
  const dateOnlyItem = {
    anslayerId: 12006,
    episode: 9,
    updatedAt: "2026-11-28",
  };

  // Routine restart with prior DB history: fresh exact-ISO release (< 6h) in top 12 must NOT be swallowed!
  assert.equal(shouldSilentlySeedOnStartup(freshRift, 0, { hasPriorHistory: true, nowMs: now }), false);
  // Tail item (idx >= 12) IS silently seeded
  assert.equal(shouldSilentlySeedOnStartup(freshRift, 12, { hasPriorHistory: true, nowMs: now }), true);
  // Older >6h ISO item IS silently seeded
  assert.equal(shouldSilentlySeedOnStartup(oldRift, 1, { hasPriorHistory: true, nowMs: now }), true);
  // Date-only base item IS silently seeded on restart
  assert.equal(shouldSilentlySeedOnStartup(dateOnlyItem, 2, { hasPriorHistory: true, nowMs: now }), true);
  // Completely empty DB first boot DOES seed silently to avoid initial flood
  assert.equal(shouldSilentlySeedOnStartup(freshRift, 0, { hasPriorHistory: false, nowMs: now }), true);
});

test("isEligibleForRiftBackfillRecovery selects recent Anime Rift releases in top 12 only", () => {
  const now = Date.parse("2026-11-28T18:15:00.000Z");
  assert.equal(
    isEligibleForRiftBackfillRecovery(
      { animeRiftId: "r1", episode: 8, updatedAt: "2026-11-28T17:34:47.234Z" },
      0,
      now,
    ),
    true,
  );
  assert.equal(
    isEligibleForRiftBackfillRecovery(
      { animeRiftId: "r2", episode: 8, updatedAt: "2026-11-28T10:37:14.347Z" },
      1,
      now,
    ),
    false,
  );
  assert.equal(
    isEligibleForRiftBackfillRecovery(
      { anslayerId: 12006, episode: 9, updatedAt: "2026-11-28" },
      2,
      now,
    ),
    false,
  );
});

test("parseRiftArabicSubSources also reads payload.data fallback", () => {
  assert.deepEqual(
    parseRiftArabicSubSources({
      data: [{ provider: "cr2", sub_title: "ar_sub", qualities: ["1080P"] }],
    }),
    { hasArabicSub: true, sites: ["animerift_cr2"], qualities: ["1080P"] },
  );
});
