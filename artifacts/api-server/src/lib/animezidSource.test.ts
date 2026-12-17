import test from "node:test";
import assert from "node:assert/strict";
import {
  ANIMEZID_BROWSER_UA,
  EMBED_PROXY_UA,
  buildPlaybackAuthHeader,
  parseAnimeZidSourceTier,
  shouldRetryAnimeZidSessionError,
  unsealXorToken,
  extractSpacedMetaText,
  parseMetaCounts,
  extractAnimeZidSeasonPageUrls,
  parseAnimeZidPremiereReleaseAt,
  isAnimeZidAppExclusivePage,
  isPlayableProbeResponse,
} from "./animezidSource.js";
import { load } from "cheerio";

test("ANIMEZID_BROWSER_UA uses modern mobile Chrome while EMBED_PROXY_UA matches hls-proxy", () => {
  assert.match(ANIMEZID_BROWSER_UA, /Chrome\/13[1-9]\./);
  assert.doesNotMatch(ANIMEZID_BROWSER_UA, /Chrome\/124\./);
  assert.match(EMBED_PROXY_UA, /Chrome\/124\.0\.0\.0/);
});

test("parseAnimeZidSourceTier extracts MegaMax tiers and base source id", () => {
  assert.deepEqual(parseAnimeZidSourceTier("src_abc__mm720"), { baseId: "src_abc", tier: "mm720" });
  assert.deepEqual(parseAnimeZidSourceTier("src_abc__mm1080"), { baseId: "src_abc", tier: "mm1080" });
  assert.deepEqual(parseAnimeZidSourceTier("src_abc__mmalt"), { baseId: "src_abc", tier: "mmalt" });
  assert.deepEqual(parseAnimeZidSourceTier("src_uqload"), { baseId: "src_uqload", tier: "default" });
});

test("shouldRetryAnimeZidSessionError retries only stale session 403/404 errors", () => {
  assert.equal(shouldRetryAnimeZidSessionError(new Error("animezid_resolve_http_403")), true);
  assert.equal(shouldRetryAnimeZidSessionError(new Error("animezid_resolve_http_404")), true);
  assert.equal(shouldRetryAnimeZidSessionError(new Error("animezid_resolve_http_500")), false);
  assert.equal(shouldRetryAnimeZidSessionError(new Error("animezid_launch_url_empty")), false);
});

test("unsealXorToken and buildPlaybackAuthHeader produce deterministic valid auth headers", () => {
  const token = "a".repeat(64);
  const mask = "0".repeat(64);
  assert.equal(unsealXorToken(token, mask), token);
  assert.equal(unsealXorToken("short", mask), "");
  assert.deepEqual(buildPlaybackAuthHeader("https://animezid.org/web-playback/sessions", "csrf-1", ""), {
    "X-Playback-CSRF": "csrf-1",
  });
  const proofHdr = buildPlaybackAuthHeader("https://animezid.org/web-playback/sessions", "", token);
  assert.match(proofHdr["X-Playback-Proof"], /^[a-f0-9]{64}$/);
});

test("extractSpacedMetaText + parseMetaCounts avoid concatenating year/season digits into episode counts", () => {
  const $card = load('<span class="az-card__meta"><span>2026</span><span>1 موسم</span><span>1 حلقة</span></span>');
  const meta = extractSpacedMetaText($card, $card(".az-card__meta").first());
  assert.deepEqual(parseMetaCounts(meta), { year: "2026", seasonsCount: 1, episodesCount: 1 });

  const $season = load('<a href="/series/dragon-ball-super-beerus-ar/season/1/"><span class="az-badge"><span>الموسم</span><strong>1</strong></span><span class="az-card__meta"><span>1 حلقة</span></span></a>');
  const seasonMeta = extractSpacedMetaText($season, $season("a .az-card__meta").first());
  assert.equal(parseMetaCounts(seasonMeta).episodesCount, 1);
});

test("extractAnimeZidSeasonPageUrls collects unique sorted page 2+ URLs", () => {
  const $p = load('<a href="?page=3">3</a><a href="?page=2">2</a><a href="?page=1">1</a><a href="?page=2">dup</a>');
  assert.deepEqual(
    extractAnimeZidSeasonPageUrls($p, "https://animezid.org/series/dragon-ball-super-ar/season/1/"),
    [
      "https://animezid.org/series/dragon-ball-super-ar/season/1/?page=2",
      "https://animezid.org/series/dragon-ball-super-ar/season/1/?page=3",
    ],
  );
});

test("parseAnimeZidPremiereReleaseAt detects a future premiere countdown only", () => {
  const now = 1_797_000_000_000;
  assert.equal(parseAnimeZidPremiereReleaseAt('<main data-az-countdown="1797357600"></main>', now), 1_797_357_600_000);
  assert.equal(parseAnimeZidPremiereReleaseAt('<main data-az-countdown="1796000000"></main>', now), null);
  assert.equal(parseAnimeZidPremiereReleaseAt('<main></main>', now), null);
});

test("isAnimeZidAppExclusivePage detects app-only episodes, not app promos", () => {
  assert.equal(
    isAnimeZidAppExclusivePage("<div>حصريًا على تطبيق أنمي زد</div><p>سيرفرات المشاهدة متاحة حصريًا عبر تطبيق أنمي زد</p>"),
    true,
  );
  assert.equal(isAnimeZidAppExclusivePage("<p>الحلقة متاحة دلوقتي على التطبيق بس.</p>"), true);
  // Normal play pages carry a generic app banner plus real servers.
  assert.equal(
    isAnimeZidAppExclusivePage("<div>تطبيق أنمي زد معاك في كل وقت، حمّل التطبيق</div><h2>سيرفرات المشاهدة</h2><p>جارٍ التحميل</p>"),
    false,
  );
  assert.equal(isAnimeZidAppExclusivePage("<main></main>"), false);
});

test("isPlayableProbeResponse rejects dead mirrors so fallback can run", () => {
  assert.equal(isPlayableProbeResponse(200, "application/vnd.apple.mpegurl", "#EXTM3U\n#EXT-X-VERSION:3", "hls"), true);
  assert.equal(isPlayableProbeResponse(403, "text/html", "<html>403</html>", "hls"), false);
  assert.equal(isPlayableProbeResponse(200, "text/html", "<html>blocked</html>", "mp4"), false);
  assert.equal(isPlayableProbeResponse(206, "video/mp4", "\x00\x00\x00 ftyp", "mp4"), true);
  assert.equal(isPlayableProbeResponse(200, "application/vnd.apple.mpegurl", "not a manifest", "hls"), false);
  assert.equal(isPlayableProbeResponse(416, "application/vnd.apple.mpegurl", "", "hls"), false);
  assert.equal(isPlayableProbeResponse(200, "application/octet-stream", "#EXT-X-VERSION:3", "hls"), true);
});
