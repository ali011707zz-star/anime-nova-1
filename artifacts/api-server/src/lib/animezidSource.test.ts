import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  ANIMEZID_BROWSER_UA,
  EMBED_PROXY_UA,
  buildPlaybackAuthHeader,
  pickAnimeZidResolvePath,
  sanitizeAnimeZidResolvePath,
  parseAnimeZidSourceTier,
  shouldRetryAnimeZidSessionError,
  isAnimeZidNegativelyCached,
  unsealXorToken,
  extractSpacedMetaText,
  parseMetaCounts,
  extractAnimeZidSeasonPageUrls,
  parseAnimeZidPremiereReleaseAt,
  isAnimeZidAppExclusivePage,
  isPlayableProbeResponse,
  parseMp4UploadDirect,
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
  assert.equal(shouldRetryAnimeZidSessionError(new Error("animezid_resolve_http_429")), true);
});

test("isAnimeZidNegativelyCached holds a failed episode+server for 60s then expires", () => {
  const cache = new Map<string, { expiresAt: number }>();
  const now = 1_000_000;
  cache.set("vid1|src1", { expiresAt: now + 60_000 });
  assert.equal(isAnimeZidNegativelyCached(cache, "vid1|src1", now), true);
  assert.equal(isAnimeZidNegativelyCached(cache, "vid1|src2", now), false);
  assert.equal(isAnimeZidNegativelyCached(cache, "vid1|src1", now + 60_001), false);
  assert.equal(cache.has("vid1|src1"), false);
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

test("sanitizeAnimeZidResolvePath accepts only web-playback session paths", () => {
  const good = "/web-playback/sessions/sess-1/sources/seg-xyz/resolve";
  assert.equal(sanitizeAnimeZidResolvePath(good), good);
  assert.equal(sanitizeAnimeZidResolvePath(`  ${good}  `), good);
  assert.equal(sanitizeAnimeZidResolvePath("https://evil.example/web-playback/sessions/x"), undefined);
  assert.equal(sanitizeAnimeZidResolvePath("//evil.example/web-playback/sessions/x"), undefined);
  assert.equal(sanitizeAnimeZidResolvePath("/other/sessions/x/resolve"), undefined);
  assert.equal(sanitizeAnimeZidResolvePath("/web-playback/sessions/../../admin"), undefined);
  assert.equal(sanitizeAnimeZidResolvePath("/web-playback/sessions/a b/resolve"), undefined);
  assert.equal(sanitizeAnimeZidResolvePath(""), undefined);
  assert.equal(sanitizeAnimeZidResolvePath(undefined), undefined);
  assert.equal(sanitizeAnimeZidResolvePath(null), undefined);
  assert.equal(sanitizeAnimeZidResolvePath(42), undefined);
});

test("pickAnimeZidResolvePath prefers the source-provided jtkop path for every MegaMax tier", () => {
  const jtkop = "/web-playback/sessions/sess-1/sources/different-segment/resolve";
  const mkSource = (id: string, resolvePath?: string) => ({
    id,
    provider: "MegaMax",
    type: "embedded_web" as const,
    label: "MegaMax",
    quality: "720p",
    supportsNative: true,
    priority: 100,
    ...(resolvePath ? { resolvePath } : {}),
  });
  const session = {
    sessionId: "sess-1",
    sources: [mkSource("src_mm", jtkop), mkSource("src_uq")],
  };
  // Base id and all three MegaMax tiers resolve through the same jtkop path,
  // whose segment deliberately differs from the source id.
  assert.equal(pickAnimeZidResolvePath(session, "src_mm"), jtkop);
  assert.equal(pickAnimeZidResolvePath(session, "src_mm__mm720"), jtkop);
  assert.equal(pickAnimeZidResolvePath(session, "src_mm__mm1080"), jtkop);
  assert.equal(pickAnimeZidResolvePath(session, "src_mm__mmalt"), jtkop);
  // No jtkop (older protocol) or unknown source: legacy built path.
  assert.equal(
    pickAnimeZidResolvePath(session, "src_uq"),
    "/web-playback/sessions/sess-1/sources/src_uq/resolve",
  );
  assert.equal(
    pickAnimeZidResolvePath(session, "src_missing__mm720"),
    "/web-playback/sessions/sess-1/sources/src_missing/resolve",
  );
  // A hostile/invalid stored path is ignored, never used.
  const badSession = { sessionId: "sess-1", sources: [mkSource("src_mm", "https://evil.example/x")] };
  assert.equal(
    pickAnimeZidResolvePath(badSession, "src_mm__mm720"),
    "/web-playback/sessions/sess-1/sources/src_mm/resolve",
  );
});

test("playback proof is computed over the picked jtkop pathname, not the legacy path", () => {
  const token = "b".repeat(64);
  const jtkop = "/web-playback/sessions/sess-1/sources/different-segment/resolve";
  const session = {
    sessionId: "sess-1",
    sources: [{
      id: "src_mm",
      provider: "MegaMax",
      type: "embedded_web" as const,
      label: "MegaMax",
      quality: "720p",
      supportsNative: true,
      priority: 100,
      resolvePath: jtkop,
    }],
  };
  const picked = pickAnimeZidResolvePath(session, "src_mm__mm1080");
  const hdr = buildPlaybackAuthHeader(`https://animezid.org${picked}`, "", token);
  const expected = crypto.createHash("sha256").update(`${token}|${jtkop}`).digest("hex");
  assert.equal(hdr["X-Playback-Proof"], expected);
  const legacy = buildPlaybackAuthHeader(
    "https://animezid.org/web-playback/sessions/sess-1/sources/src_mm/resolve",
    "",
    token,
  );
  assert.notEqual(hdr["X-Playback-Proof"], legacy["X-Playback-Proof"]);
});

test("parseMp4UploadDirect extracts the video tag MP4 and rejects lookalikes", () => {
  const html = `<video src="https://a4.mp4upload.com:183/d/token123/video.mp4" poster="x.jpg"></video>`;
  assert.equal(parseMp4UploadDirect(html), "https://a4.mp4upload.com:183/d/token123/video.mp4");
  assert.equal(parseMp4UploadDirect(`<script src="https://www.mp4upload.com/player.js"></script>`), null);
  assert.equal(parseMp4UploadDirect(`<video src="javascript:alert(1)"></video>`), null);
  assert.equal(parseMp4UploadDirect(""), null);
});
