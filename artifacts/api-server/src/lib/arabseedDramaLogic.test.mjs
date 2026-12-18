import test from "node:test";
import assert from "node:assert/strict";
import { matchArabSeedPost, parseArabSeedSeasonEp } from "./arabseedDramaLogic.mjs";

test("matches exact season/episode English and Arabic posts", () => {
  assert.ok(matchArabSeedPost("مسلسل Squid Game الموسم الاول الحلقة 1 الاولى مترجمة", ["Squid Game"], 1, 1, "tv"));
  assert.ok(matchArabSeedPost("مسلسل الطائر الرفراف الموسم الاول الحلقة 1 الاولى مترجمة", ["طائر الرفراف"], 1, 1, "tv"));
  assert.ok(matchArabSeedPost("مسلسل Redemption الموسم الاول الحلقة 1 الاولي مترجمة", ["Redemption", "الأسيرة"], 1, 1, "tv"));
});

test("rejects wrong season, wrong episode, and spin-off titles", () => {
  assert.ok(!matchArabSeedPost("مسلسل Squid Game الموسم الثالث الحلقة 1 الاولى مترجمة", ["Squid Game"], 1, 1, "tv"));
  assert.ok(!matchArabSeedPost("مسلسل Squid Game The Challenge الموسم الاول الحلقة 1 مترجمة", ["Squid Game"], 1, 1, "tv"));
  assert.ok(!matchArabSeedPost("مسلسل Squid Game الموسم الاول الحلقة 2 مترجمة", ["Squid Game"], 1, 1, "tv"));
  assert.ok(!matchArabSeedPost("مسلسل الطائر الرفراف الحلقة 31 مترجمة", ["طائر الرفراف"], 1, 1, "tv"));
});

test("bare season number before episode is parsed and enforced", () => {
  assert.deepEqual(parseArabSeedSeasonEp("مسلسل الكبير اوي 8 الحلقة 21"), { season: 8, ep: 21 });
  assert.ok(matchArabSeedPost("مسلسل الكبير اوي 8 الحلقة 21 الحادية والعشرون", ["الكبير أوي"], 8, 21, "tv"));
  assert.ok(!matchArabSeedPost("مسلسل الكبير اوي 8 الحلقة 21", ["الكبير أوي"], 1, 21, "tv"));
  assert.ok(!matchArabSeedPost("مسلسل باب الحارة 13 الحلقة 1", ["باب الحارة"], 1, 1, "tv"));
});

test("season>1 requires an explicit season marker", () => {
  assert.ok(!matchArabSeedPost("مسلسل ابو العروسة الحلقة 1", ["أبو العروسة"], 3, 1, "tv"));
  assert.ok(matchArabSeedPost("مسلسل ابو العروسة الموسم الثالث الحلقة 1", ["أبو العروسة"], 3, 1, "tv"));
});

test("English title with Arabic subtitle matches exact season only", () => {
  assert.ok(matchArabSeedPost("برنامج The Voice Kids الموسم الثالث الحلقة 1 الاولي", ["The Voice Kids"], 3, 1, "tv"));
  assert.ok(matchArabSeedPost("برنامج The Voice Kids احلى صوت الموسم الرابع الحلقة 1 الاولى", ["The Voice Kids"], 4, 1, "tv"));
  assert.ok(!matchArabSeedPost("برنامج The Voice Kids احلى صوت الموسم الرابع الحلقة 1 الاولى", ["The Voice Kids"], 3, 1, "tv"));
  assert.ok(!matchArabSeedPost("برنامج The Voice Kids الموسم الثالث الحلقة 1 الاولي", ["ذا فويس كيدز"], 3, 1, "tv"));
});
