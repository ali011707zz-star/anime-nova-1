import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PUBLIC_SITE_ORIGIN,
  getPublicSiteOrigin,
  getPublicApkUrl,
  formatAssetLinksCertSha256,
  buildAndroidAssetLinks,
  buildTelegramEpisodeWatchUrl,
  buildTelegramDubbedWatchUrl,
  buildTelegramMangaWatchUrl,
} from "./telegramLinksLogic.mjs";

test("getPublicSiteOrigin defaults to anime-nova.top and respects APP_DOMAIN/NOVA_PUBLIC_URL", () => {
  assert.equal(getPublicSiteOrigin({}), DEFAULT_PUBLIC_SITE_ORIGIN);
  assert.equal(getPublicSiteOrigin({ APP_DOMAIN: "anime-nova.top" }), "https://anime-nova.top");
  assert.equal(
    getPublicSiteOrigin({ NOVA_PUBLIC_URL: "https://anime-nova.top/" }),
    "https://anime-nova.top",
  );
  assert.equal(getPublicApkUrl({}), "https://anime-nova.top/Anime-Nova.apk");
});

test("formatAssetLinksCertSha256 formats 64-char hex to colon-separated uppercase", () => {
  const formatted = formatAssetLinksCertSha256(
    "16bc22491be7c87c964fdab6403331c5743a108b7113ac7da77301f5e602b39d",
  );
  assert.equal(
    formatted,
    "16:BC:22:49:1B:E7:C8:7C:96:4F:DA:B6:40:33:31:C5:74:3A:10:8B:71:13:AC:7D:A7:73:01:F5:E6:02:B3:9D",
  );
  assert.equal(formatAssetLinksCertSha256("invalid"), "");
});

test("buildAndroidAssetLinks builds valid Digital Asset Links statements", () => {
  const links = buildAndroidAssetLinks({
    packageNames: ["com.nova.anime"],
    sha256CertFingerprints: ["16bc22491be7c87c964fdab6403331c5743a108b7113ac7da77301f5e602b39d"],
  });
  assert.equal(links.length, 1);
  assert.deepEqual(links[0].relation, ["delegate_permission/common.handle_all_urls"]);
  assert.equal(links[0].target.namespace, "android_app");
  assert.equal(links[0].target.package_name, "com.nova.anime");
  assert.equal(
    links[0].target.sha256_cert_fingerprints[0],
    "16:BC:22:49:1B:E7:C8:7C:96:4F:DA:B6:40:33:31:C5:74:3A:10:8B:71:13:AC:7D:A7:73:01:F5:E6:02:B3:9D",
  );
});

test("buildTelegramEpisodeWatchUrl produces anime-nova.top watch URL with isDonghua support", () => {
  const url = buildTelegramEpisodeWatchUrl(
    21,
    1122,
    { romaji: "One Piece", english: "One Piece", isDonghua: true },
    {},
  );
  const parsed = new URL(url);
  assert.equal(parsed.origin, "https://anime-nova.top");
  assert.equal(parsed.pathname, "/watch");
  assert.equal(parsed.searchParams.get("anime"), "21");
  assert.equal(parsed.searchParams.get("anilistId"), "21");
  assert.equal(parsed.searchParams.get("ep"), "1122");
  assert.equal(parsed.searchParams.get("fromLatest"), "1");
  assert.equal(parsed.searchParams.get("isDonghua"), "1");
  assert.equal(parsed.searchParams.get("title"), "One Piece");
});

test("buildTelegramDubbedWatchUrl produces direct episode watch links for AZ, AW, SD2, and Spacetoon", () => {
  const az = new URL(
    buildTelegramDubbedWatchUrl(
      { dubbedKind: "dubbed-anime", dubbedSlug: "mushoku-tensei-s1", episode: 4, titleAr: "موشوكو تينسي" },
      {},
    ),
  );
  assert.equal(az.origin, "https://anime-nova.top");
  assert.equal(az.pathname, "/dubbed-anime/episodes/mushoku-tensei-s1");
  assert.equal(az.searchParams.get("autoPlayEp"), "4");

  const aw = new URL(
    buildTelegramDubbedWatchUrl(
      { dubbedKind: "aw-dubbed", awKey: "ben-10", awSeries: "ben-10-classic", episode: 9, titleAr: "بن 10" },
      {},
    ),
  );
  assert.equal(aw.origin, "https://anime-nova.top");
  assert.equal(aw.pathname, "/aw-dubbed/ben-10");
  assert.equal(aw.searchParams.get("ep"), "9");
  assert.equal(aw.searchParams.get("awSeries"), "ben-10-classic");

  const sd2 = new URL(
    buildTelegramDubbedWatchUrl(
      { dubbedKind: "sd2", sd2Slug: "conan-ar", episode: 12, titleAr: "المحقق كونان" },
      {},
    ),
  );
  assert.equal(sd2.origin, "https://anime-nova.top");
  assert.equal(sd2.pathname, "/dubbed/conan-ar");
  assert.equal(sd2.searchParams.get("provider"), "sd2");
  assert.equal(sd2.searchParams.get("autoPlayEp"), "12");
});

test("buildTelegramMangaWatchUrl produces direct manga chapter URL on anime-nova.top", () => {
  const url = new URL(
    buildTelegramMangaWatchUrl({ id: "solo-leveling", latestChapter: 145, arabicTitle: "سولو ليفلينغ" }, {}),
  );
  assert.equal(url.origin, "https://anime-nova.top");
  assert.equal(url.pathname, "/manga/solo-leveling");
  assert.equal(url.searchParams.get("jumpChapter"), "145");
});
