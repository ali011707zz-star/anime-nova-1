import test from "node:test";
import assert from "node:assert/strict";
import { resolveIncomingAppUrl } from "./deepLinkLogic.mjs";

test("resolves Telegram anime/donghua /watch links on anime-nova.top", () => {
  const target = resolveIncomingAppUrl(
    "https://anime-nova.top/watch?anime=21&anilistId=21&ep=1122&totalEps=1122&fromLatest=1&title=One+Piece&english=One+Piece&isDonghua=1",
  );
  assert.ok(target);
  assert.equal(target.kind, "string");
  const parsed = new URL(`https://example.local${target.href}`);
  assert.equal(parsed.pathname, "/watch");
  assert.equal(parsed.searchParams.get("anime"), "21");
  assert.equal(parsed.searchParams.get("anilistId"), "21");
  assert.equal(parsed.searchParams.get("ep"), "1122");
  assert.equal(parsed.searchParams.get("isDonghua"), "1");
  assert.equal(parsed.searchParams.get("title"), "One Piece");
});

test("resolves /watch/:id short links and legacy animenovaa.duckdns.org links", () => {
  const target = resolveIncomingAppUrl("https://animenovaa.duckdns.org/watch/151807?ep=5");
  assert.ok(target);
  assert.equal(target.kind, "string");
  assert.match(target.href, /^\/watch\?anime=151807&anilistId=151807&ep=5&totalEps=5&fromLatest=1$/);
});

test("resolves dubbed anime (AZ), AW dubbed, SD2, and manga Telegram links", () => {
  const az = resolveIncomingAppUrl(
    "https://anime-nova.top/dubbed-anime/episodes/mushoku-tensei-s1?autoPlayEp=4&title=%D9%85%D9%88%D8%B4%D9%88%D9%83%D9%88",
  );
  assert.deepEqual(az, {
    kind: "object",
    pathname: "/dubbed-anime/episodes/[slug]",
    params: {
      slug: "mushoku-tensei-s1",
      title: "موشوكو",
      autoPlayEp: "4",
    },
  });

  const awDirect = resolveIncomingAppUrl(
    "https://anime-nova.top/aw-dubbed/ben-10?ep=9&autoPlayEp=9&awSeries=ben-10-classic&title=Ben+10",
  );
  assert.equal(awDirect?.kind, "object");
  assert.equal(awDirect?.pathname, "/watch");
  assert.equal(awDirect?.params.mode, "aw-dubbed");
  assert.equal(awDirect?.params.awSeries, "ben-10-classic");
  assert.equal(awDirect?.params.ep, "9");

  const sd2 = resolveIncomingAppUrl(
    "https://anime-nova.top/dubbed/conan-ar?provider=sd2&slug=conan-ar&ep=12&autoPlayEp=12",
  );
  assert.deepEqual(sd2, {
    kind: "object",
    pathname: "/dubbed/[id]",
    params: {
      id: "conan-ar",
      provider: "sd2",
      slug: "conan-ar",
      autoPlayEp: "12",
    },
  });

  const manga = resolveIncomingAppUrl(
    "https://anime-nova.top/manga/solo-leveling?jumpChapter=145&title=Solo+Leveling",
  );
  assert.deepEqual(manga, {
    kind: "object",
    pathname: "/manga/[id]",
    params: {
      id: "solo-leveling",
      title: "Solo Leveling",
      jumpChapter: "145",
    },
  });
});

test("resolves /tv QR links and settings openTvLink deep links", () => {
  assert.deepEqual(
    resolveIncomingAppUrl("https://anime-nova.top/tv?code=713163"),
    {
      kind: "object",
      pathname: "/settings",
      params: { openTvLink: "1", tvCode: "713163" },
    },
  );
  assert.deepEqual(
    resolveIncomingAppUrl("https://anime-nova.top/tv?code=٧١٣١٦٣"),
    {
      kind: "object",
      pathname: "/settings",
      params: { openTvLink: "1", tvCode: "713163" },
    },
  );
  assert.deepEqual(
    resolveIncomingAppUrl("animenova://tv?code=482910"),
    {
      kind: "object",
      pathname: "/settings",
      params: { openTvLink: "1", tvCode: "482910" },
    },
  );
  assert.deepEqual(
    resolveIncomingAppUrl("animenova://settings?openTvLink=1&tvCode=123456"),
    {
      kind: "object",
      pathname: "/settings",
      params: { openTvLink: "1", tvCode: "123456" },
    },
  );
  assert.deepEqual(
    resolveIncomingAppUrl("https://anime-nova.top/tv"),
    {
      kind: "object",
      pathname: "/settings",
      params: { openTvLink: "1" },
    },
  );
});

test("ignores unknown hosts, APK downloads, root URLs, and OAuth callbacks", () => {
  assert.equal(resolveIncomingAppUrl("https://evil.example.com/watch?anime=21&ep=1"), null);
  assert.equal(resolveIncomingAppUrl("https://anime-nova.top/"), null);
  assert.equal(resolveIncomingAppUrl("https://anime-nova.top/Anime-Nova.apk"), null);
  assert.equal(resolveIncomingAppUrl("https://anime-nova.top/app"), null);
  assert.equal(resolveIncomingAppUrl("https://anime-nova.top/auth/callback?code=abc&state=123"), null);
  assert.equal(resolveIncomingAppUrl("com.googleusercontent.apps.413058110781-cbielvl5jhrf2bje392f8l9fnulvegp7:/oauth2redirect/google?code=1"), null);
});
