import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeDownloadMethodPref,
  isAdmAvailableOnDevice,
  isSiteStaticallyEligibleForAdm,
  resolveAdmDirectMp4,
  buildAdmFileName,
  buildAdmIntentUrls,
  buildAdmProbeHeaderVariants,
  isRetriableAdmProbeFailure,
  scoreAdmCandidateHost,
  ADM_PROBE_CHROME_UA,
  ADM_PROBE_ALT_UA,
  buildAdmHeaderlessProbeVariants,
  shouldUseFinalRedirectUrl,
  pickCrossServerAdmCandidates,
  buildAdmServerAssistedUrl,
  isSiteAdmSupported,
  isDirectExternalHlsEligibleForOneDm,
  buildOneDmIntentUrls,
  buildOneDmUrl,
} from "./admDownloadLogic.mjs";

test("isAdmAvailableOnDevice disables external downloaders by default and respects device checks", () => {
  assert.equal(isAdmAvailableOnDevice({ platformOs: "android", tvMode: false }), false);
  assert.equal(isAdmAvailableOnDevice({ platformOs: "android", tvMode: false, allowDisabled: true }), true);
  assert.equal(isAdmAvailableOnDevice({ platformOs: "android", tvMode: true, allowDisabled: true }), false);
  assert.equal(isAdmAvailableOnDevice({ platformOs: "ios", tvMode: false, allowDisabled: true }), false);
  assert.equal(isAdmAvailableOnDevice({ platformOs: "web", tvMode: false, allowDisabled: true }), false);
});

test("normalizeDownloadMethodPref defaults safely to ask", () => {
  assert.equal(normalizeDownloadMethodPref("adm"), "adm");
  assert.equal(normalizeDownloadMethodPref("1dm"), "1dm");
  assert.equal(normalizeDownloadMethodPref("internal"), "internal");
  assert.equal(normalizeDownloadMethodPref("ask"), "ask");
  assert.equal(normalizeDownloadMethodPref("unknown"), "ask");
  assert.equal(normalizeDownloadMethodPref(null), "ask");
});

test("isSiteStaticallyEligibleForAdm blocks NOVA VIP, Spacetoon/Carateen, SAnime, Kawaii", () => {
  assert.equal(isSiteStaticallyEligibleForAdm("nova_tg"), false);
  assert.equal(isSiteStaticallyEligibleForAdm("nova_tg_dub"), false);
  assert.equal(isSiteStaticallyEligibleForAdm("nova_vip"), false);
  assert.equal(isSiteStaticallyEligibleForAdm("sanime"), false);
  assert.equal(isSiteStaticallyEligibleForAdm("kawaii"), false);
  assert.equal(isSiteStaticallyEligibleForAdm("dubbed_sp_1080", "sp"), false);
  assert.equal(isSiteStaticallyEligibleForAdm("dubbed_carateen_720", "carateen"), false);
  assert.equal(isSiteStaticallyEligibleForAdm("any", "arabic-toons"), false);

  assert.equal(isSiteStaticallyEligibleForAdm("animewitcher"), true);
  assert.equal(isSiteStaticallyEligibleForAdm("anifox"), true);
  assert.equal(isSiteStaticallyEligibleForAdm("animeify"), true);
  assert.equal(isSiteStaticallyEligibleForAdm("anime4up2_hard"), true);
  assert.equal(isSiteStaticallyEligibleForAdm("dubbed_sd2_1", "sd2"), true);
  assert.equal(isSiteStaticallyEligibleForAdm("dubbed_az_1", "az"), true);
  assert.equal(isSiteStaticallyEligibleForAdm("stardima_42"), true);
});

test("resolveAdmDirectMp4 allows external Pixeldrain & MediaFire CDN & direct MP4 via unwrapped video-proxy", () => {
  // AW Dubbed Pixeldrain wrapped in video-proxy -> unwraps to external pixeldrain with 0 VPS load
  const pd = resolveAdmDirectMp4({
    site: "animewitcher",
    url: "https://anime-nova.top/api/anime/video-proxy?url=https%3A%2F%2Fpixeldrain.com%2Fapi%2Ffile%2FAbC123xy&ref=https%3A%2F%2Fanime-nova.top",
    directType: "mp4",
  });
  assert.equal(pd.eligible, true);
  assert.equal(pd.directUrl, "https://pixeldrain.com/api/file/AbC123xy");

  // MediaFire direct CDN MP4
  const mf = resolveAdmDirectMp4({
    site: "animeify",
    url: "https://anime-nova.top/api/anime/video-proxy?url=https%3A%2F%2Fdownload2391.mediafire.com%2Fabcdef123456%2Fxyz%2Fep10.mp4&ref=https%3A%2F%2Fwww.mediafire.com%2F",
    directType: "mp4",
  });
  assert.equal(mf.eligible, true);
  assert.equal(mf.directUrl, "https://download2391.mediafire.com/abcdef123456/xyz/ep10.mp4");

  // Archive.org direct MP4
  const arch = resolveAdmDirectMp4({
    site: "anifox",
    rawUrl: "https://archive.org/download/anime-ep-1/episode1.mp4",
    directType: "mp4",
  });
  assert.equal(arch.eligible, true);
  assert.equal(arch.directUrl, "https://archive.org/download/anime-ep-1/episode1.mp4");
});

test("resolveAdmDirectMp4 detects /api/aw-dubbed/mf-stream for zero-load JSON resolve", () => {
  const res = resolveAdmDirectMp4({
    site: "animewitcher",
    url: "https://anime-nova.top/api/aw-dubbed/mf-stream?link=https%3A%2F%2Fwww.mediafire.com%2Ffile%2Fabc123%2Fep1.mp4%2Ffile",
  });
  assert.equal(res.eligible, false);
  assert.equal(res.needsMfResolve, true);
  assert.equal(res.mfLink, "https://www.mediafire.com/file/abc123/ep1.mp4/file");
});

test("resolveAdmDirectMp4 strictly rejects VPS streams, HLS, IP-bound CDNs, custom UA, and HTML pages", () => {
  // 1. NOVA VIP Telegram stream
  assert.equal(
    resolveAdmDirectMp4({
      site: "nova_vip",
      url: "https://anime-nova.top/api/tg-media/stream/42?dl=1",
    }).eligible,
    false,
  );
  // Even without site tag, /api/tg-media/ is strictly rejected
  assert.equal(
    resolveAdmDirectMp4({
      url: "https://anime-nova.top/api/tg-media/stream/42",
    }).eligible,
    false,
  );

  // 2. HLS .m3u8
  assert.equal(
    resolveAdmDirectMp4({
      site: "anime4up2_hard",
      url: "https://cdn.example.com/master.m3u8",
      directType: "hls",
    }).eligible,
    false,
  );
  assert.equal(
    resolveAdmDirectMp4({
      site: "dubbed_sd2_1",
      rawUrl: "https://cdn.example.com/hls/ep1/index.m3u8",
    }).eligible,
    false,
  );

  // 3. Arabic-Toons foupix IP-bound MP4
  assert.equal(
    resolveAdmDirectMp4({
      site: "dubbed_1",
      rawUrl: "https://stream.foupix.com:8443/v/driland_05.mp4?tkn=abc&ips=203.0.113.10",
      directType: "mp4",
    }).eligible,
    false,
  );

  // 4. SAnime custom UA video-proxy
  assert.equal(
    resolveAdmDirectMp4({
      site: "animewitcher", // even if site weren't sanime, &ua= rejects it
      url: "https://anime-nova.top/api/anime/video-proxy?url=https%3A%2F%2Fcdn.other.com%2Fep1.mp4&ua=CustomAppUA",
      directType: "mp4",
    }).eligible,
    false,
  );

  // 5. Encrypted opaque video-proxy URL
  assert.equal(
    resolveAdmDirectMp4({
      site: "dubbed_sd2_1",
      url: "https://anime-nova.top/api/anime/video-proxy?url=enc_a1b2c3d4e5f6&ref=enc_9988",
      directType: "mp4",
    }).eligible,
    false,
  );

  // 6. MediaFire HTML landing page (not direct download CDN)
  assert.equal(
    resolveAdmDirectMp4({
      site: "anifox",
      rawUrl: "https://www.mediafire.com/file/xyz123/video.mp4/file",
      directType: "mp4",
    }).eligible,
    false,
  );

  // 7. Embed page
  assert.equal(
    resolveAdmDirectMp4({
      site: "animeify",
      rawUrl: "https://filemoon.sx/e/abc123",
      isEmbed: true,
    }).eligible,
    false,
  );

  // 8. Own VPS /api/anime/download-mp4
  assert.equal(
    resolveAdmDirectMp4({
      site: "dubbed_az_1",
      url: "https://anime-nova.top/api/anime/download-mp4?url=https%3A%2F%2Fcdn.example.com%2Fep1.mp4",
    }).eligible,
    false,
  );
});

test("buildAdmFileName & buildAdmIntentUrls produce clean filenames and ADM standard+pro intents", () => {
  const fn = buildAdmFileName({ title: "One Piece: Egghead / Arc", ep: 1100, quality: "1080p FHD" });
  assert.equal(fn, "One_Piece_Egghead_Arc_EP1100_1080PFHD.mp4");

  const intents = buildAdmIntentUrls("https://pixeldrain.com/api/file/AbC123xy", fn);
  assert.equal(intents.length, 2);
  assert.match(intents[0], /^intent:\/\/pixeldrain\.com\/api\/file\/AbC123xy#Intent;scheme=https;action=android\.intent\.action\.VIEW;type=video\/mp4;package=com\.dv\.adm;/);
  assert.match(intents[1], /package=com\.dv\.adm\.pay;/);
  assert.match(intents[0], /S\.com\.android\.extra\.filename=One_Piece_Egghead_Arc_EP1100_1080PFHD\.mp4;/);
});

test("resolveAdmDirectMp4 strictly rejects Streamtape/host HTML landing pages even when URL ends in .mp4", () => {
  const st = resolveAdmDirectMp4({
    site: "animewitcher",
    url: "https://anime-nova.top/api/anime/video-proxy?url=https%3A%2F%2Fstreamtape.com%2Fv%2Fz7rZjrdKVBhyOA%2F10_Lives_2024_1080p.mp4&ref=https%3A%2F%2Fanime-nova.top",
    directType: "mp4",
  });
  assert.equal(st.eligible, false);

  const vPage = resolveAdmDirectMp4({
    site: "anifox",
    rawUrl: "https://somehost.example/v/abc123/episode_1.mp4",
    directType: "mp4",
  });
  assert.equal(vPage.eligible, false);
});

test("resolveAdmDirectMp4 allows explicit directType=mp4 external CDN URLs without .mp4 suffix for device probing", () => {
  const rift = resolveAdmDirectMp4({
    site: "animerift_cr2_dub",
    rawUrl: "https://cdn-edge.seznamzoho.xyz/stream/998811/ar_dub/720p/signed?exp=1999999999&sig=abc123",
    directType: "mp4",
  });
  assert.equal(rift.eligible, true);
  assert.equal(
    rift.directUrl,
    "https://cdn-edge.seznamzoho.xyz/stream/998811/ar_dub/720p/signed?exp=1999999999&sig=abc123",
  );

  // Unknown directType without .mp4 suffix is still rejected
  const unknown = resolveAdmDirectMp4({
    site: "animerift_cr2_dub",
    rawUrl: "https://cdn-edge.seznamzoho.xyz/stream/998811/ar_dub/720p/signed?exp=1999999999&sig=abc123",
  });
  assert.equal(unknown.eligible, false);
});

test("buildAdmProbeHeaderVariants injects browser UA, alternates UA, and adds no-Referer fallback", () => {
  const noHeaders = buildAdmProbeHeaderVariants(null);
  assert.equal(noHeaders.length, 2);
  assert.equal(noHeaders[0]["User-Agent"], ADM_PROBE_CHROME_UA);
  assert.equal(noHeaders[0].Accept, "*/*");
  assert.equal(noHeaders[1]["User-Agent"], ADM_PROBE_ALT_UA);

  const withRefAndDart = buildAdmProbeHeaderVariants({
    "User-Agent": ADM_PROBE_ALT_UA,
    Referer: "https://example.com/",
    Origin: "https://example.com",
  });
  assert.equal(withRefAndDart.length, 3);
  assert.equal(withRefAndDart[0]["User-Agent"], ADM_PROBE_ALT_UA);
  assert.equal(withRefAndDart[1]["User-Agent"], ADM_PROBE_CHROME_UA);
  assert.equal(withRefAndDart[2]["User-Agent"], ADM_PROBE_CHROME_UA);
  assert.equal(withRefAndDart[2].Referer, undefined);
  assert.equal(withRefAndDart[2].Origin, undefined);
});

test("isRetriableAdmProbeFailure retries only bot/UA/Referer rejections", () => {
  assert.equal(isRetriableAdmProbeFailure({ status: 403, reason: "http_403" }), true);
  assert.equal(isRetriableAdmProbeFailure({ status: 200, reason: "protection_page" }), true);
  assert.equal(isRetriableAdmProbeFailure({ status: 206, reason: "text_payload" }), true);
  assert.equal(isRetriableAdmProbeFailure({ status: 404, reason: "http_404" }), false);
  assert.equal(isRetriableAdmProbeFailure({ status: 200, reason: "hls_not_mp4" }), false);
  assert.equal(isRetriableAdmProbeFailure({ status: 200, reason: "too_small" }), false);
});

test("scoreAdmCandidateHost prioritizes Pixeldrain/MediaFire over Krakenfiles/Streamtape/HLS", () => {
  const pd = scoreAdmCandidateHost({ rawUrl: "https://pixeldrain.com/api/file/abc", directType: "mp4" });
  const mf = scoreAdmCandidateHost({ rawUrl: "https://download123.mediafire.com/xyz/ep.mkv", directType: "mp4" });
  const kf = scoreAdmCandidateHost({ rawUrl: "https://krakenfiles.com/view/abc/file.html", directType: "mp4" });
  const st = scoreAdmCandidateHost({ rawUrl: "https://streamtape.com/v/abc/ep.mp4", directType: "mp4" });
  const hls = scoreAdmCandidateHost({ rawUrl: "https://cdn.example/master.m3u8", directType: "hls" });
  assert.ok(pd > kf && mf > kf);
  assert.ok(pd > st && mf > st);
  assert.ok(kf > hls);
});

test("buildAdmHeaderlessProbeVariants never includes Referer, Origin, or Cookie", () => {
  const variants = buildAdmHeaderlessProbeVariants();
  assert.ok(variants.length >= 1);
  for (const v of variants) {
    assert.equal(v.Referer, undefined);
    assert.equal(v.Origin, undefined);
    assert.equal(v.Cookie, undefined);
    assert.ok(v["User-Agent"]);
  }
});

test("shouldUseFinalRedirectUrl promotes valid CDN edge URL and rejects blocked/HTML/HLS redirects", () => {
  const orig = "https://pixeldrain.com/api/file/abc123";
  const good = "https://edge-5.pixeldrain.com/data/abc123.mp4?sig=xyz";
  assert.equal(shouldUseFinalRedirectUrl(orig, good), good);
  assert.equal(shouldUseFinalRedirectUrl(orig, "https://anime-nova.top/api/anime/video-proxy?url=x"), orig);
  assert.equal(shouldUseFinalRedirectUrl(orig, "https://cdn.example/master.m3u8"), orig);
  assert.equal(shouldUseFinalRedirectUrl(orig, "https://streamtape.com/v/abc/ep.mp4"), orig);
  assert.equal(shouldUseFinalRedirectUrl(orig, "https://example.com/login.html"), orig);
});

test("pickCrossServerAdmCandidates skips excluded/HLS/blocked sites and prioritizes direct MP4 + quality match", () => {
  const sources = [
    { site: "megaplay", url: "https://cdn.example/a.m3u8", directType: "hls", quality: "1080p" },
    { site: "animerift_cr2", url: "https://cdn.example/a.mp4", directType: "mp4", quality: "720p" },
    { site: "anime4up2_hard", url: "https://pixeldrain.com/api/file/xyz", directType: "mp4", quality: "1080p" },
    { site: "kawaii", url: "https://kawaii-anime.com/v.mp4", directType: "mp4", quality: "1080p" },
  ];
  const picked = pickCrossServerAdmCandidates(sources, { excludeSite: "megaplay", wantedQuality: "1080p" });
  assert.equal(picked.length, 2);
  assert.equal(picked[0].site, "anime4up2_hard");
  assert.equal(picked[1].site, "animerift_cr2");
});


test("isSiteAdmSupported returns true for all downloadable anime servers", () => {
  for (const site of ["nova_tg", "animewitcher", "animerift_cr2", "kawaii", "megaplay", "reflix", "anime4up2_hard", "donghua_ax"]) {
    assert.equal(isSiteAdmSupported(site), true);
  }
  assert.equal(isSiteAdmSupported(""), false);
});

test("buildAdmServerAssistedUrl signs Telegram VIP (/api/tg-media/stream) as instant ADM MP4", () => {
  const res = buildAdmServerAssistedUrl({
    url: "https://anime-nova.top/api/tg-media/stream/42?exp=9999999999&sig=abc",
    site: "nova_tg",
    downloadToken: "dl-tok-123",
    title: "Beyond Time",
    ep: 13,
    quality: "1080p",
  });
  assert.equal(res.ok, true);
  assert.equal(res.needsPrepare, false);
  assert.equal(res.mode, "tg-direct");
  const u = new URL(res.admUrl);
  assert.equal(u.pathname, "/api/tg-media/stream/42");
  assert.equal(u.searchParams.get("dl"), "1");
  assert.equal(u.searchParams.get("dlToken"), "dl-tok-123");
  assert.equal(u.searchParams.get("filename"), "Beyond_Time_EP13_1080P.mp4");
});

test("buildAdmServerAssistedUrl wraps HLS servers (KW/MP/RE) into /api/anime/download-mp4 with prepareUrl", () => {
  const res = buildAdmServerAssistedUrl({
    url: "https://cdn.example.com/stream/master.m3u8",
    directType: "hls",
    site: "kawaii",
    headers: { Referer: "https://kawaii-anime.com/" },
    downloadToken: "dl-tok-456",
    title: "With Vengeance",
    ep: 12,
    quality: "1080p",
  });
  assert.equal(res.ok, true);
  assert.equal(res.needsPrepare, true);
  assert.equal(res.mode, "vps-hls-remux");
  const u = new URL(res.admUrl);
  assert.equal(u.pathname, "/api/anime/download-mp4");
  assert.equal(u.searchParams.get("site"), "kawaii");
  assert.equal(u.searchParams.get("dlToken"), "dl-tok-456");
  assert.equal(u.searchParams.get("filename"), "With_Vengeance_EP12_1080P.mp4");
  assert.ok(u.searchParams.get("url").includes("/api/anime/hls-proxy"));
  const prep = new URL(res.prepareUrl);
  assert.equal(prep.searchParams.get("prepare"), "1");
});

test("buildAdmServerAssistedUrl signs video-proxy MP4 URLs as instant vps-mp4-relay", () => {
  const res = buildAdmServerAssistedUrl({
    url: "/api/anime/video-proxy?url=https%3A%2F%2Fcdn.example.com%2Fep.mp4&ref=https%3A%2F%2Fsanime.net%2F",
    site: "sanime",
    downloadToken: "dl-tok-789",
    title: "Naruto",
    ep: 5,
    quality: "720p",
  });
  assert.equal(res.ok, true);
  assert.equal(res.needsPrepare, false);
  assert.equal(res.mode, "vps-mp4-relay");
  const u = new URL(res.admUrl);
  assert.equal(u.pathname, "/api/anime/video-proxy");
  assert.equal(u.searchParams.get("dl"), "1");
  assert.equal(u.searchParams.get("dlToken"), "dl-tok-789");
  assert.equal(u.searchParams.get("filename"), "Naruto_EP5_720P.mp4");
});

test("buildAdmServerAssistedUrl fails cleanly when downloadToken is missing", () => {
  const res = buildAdmServerAssistedUrl({
    url: "https://cdn.example.com/master.m3u8",
    directType: "hls",
    site: "megaplay",
    downloadToken: "",
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "missing_download_token");
});


test("isDirectExternalHlsEligibleForOneDm allows public CDN HLS and blocks locked/VPS hosts", () => {
  assert.equal(
    isDirectExternalHlsEligibleForOneDm({ url: "https://cdn.example.net/ep12/master.m3u8" }),
    true,
  );
  assert.equal(
    isDirectExternalHlsEligibleForOneDm({ url: "https://anime-nova.top/api/anime/hls-proxy?url=x" }),
    false,
  );
  assert.equal(
    isDirectExternalHlsEligibleForOneDm({
      url: "https://cdn.example.net/ep12/master.m3u8",
      headers: { Referer: "https://megaplay.buzz/" },
    }),
    false,
  );
});

test("buildOneDmUrl uses direct HLS when public and signed hls-proxy?directSegs=1 when protected (0% ffmpeg)", () => {
  const pub = buildOneDmUrl({
    url: "https://cdn.example.net/ep1/master.m3u8",
    directType: "hls",
    site: "animerift_cr2",
    title: "Frieren",
    ep: 1,
    quality: "1080p",
  });
  assert.equal(pub.ok, true);
  assert.equal(pub.kind, "hls");
  assert.equal(pub.mode, "direct-external-hls");
  assert.equal(pub.targetUrl, "https://cdn.example.net/ep1/master.m3u8");

  const prot = buildOneDmUrl({
    url: "https://cdn.kawaii-anime.com/ep1/master.m3u8",
    directType: "hls",
    site: "kawaii",
    headers: { Referer: "https://kawaii-anime.com/" },
    downloadToken: "dl-1dm-999",
    title: "Frieren",
    ep: 1,
    quality: "1080p",
  });
  assert.equal(prot.ok, true);
  assert.equal(prot.kind, "hls");
  assert.equal(prot.mode, "vps-hls-proxy");
  const u = new URL(prot.targetUrl);
  assert.equal(u.pathname, "/api/anime/hls-proxy");
  assert.equal(u.searchParams.get("directSegs"), "1");
  assert.equal(u.searchParams.get("dlToken"), "dl-1dm-999");
});

test("buildOneDmUrl unwraps /api/anime/download-mp4 into fast hls-proxy for 1DM", () => {
  const res = buildOneDmUrl({
    url: "https://anime-nova.top/api/anime/download-mp4?site=megaplay&url=" + encodeURIComponent("https://anime-nova.top/api/anime/hls-proxy?url=https%3A%2F%2Fcdn.example.com%2Fm.m3u8"),
    site: "megaplay",
    downloadToken: "dl-tok-1dm",
    title: "Solo Leveling",
    ep: 3,
    quality: "1080p",
  });
  assert.equal(res.ok, true);
  assert.equal(res.kind, "hls");
  assert.equal(res.mode, "vps-hls-proxy");
  const u = new URL(res.targetUrl);
  assert.equal(u.pathname, "/api/anime/hls-proxy");
  assert.equal(u.searchParams.get("dlToken"), "dl-tok-1dm");
  assert.equal(u.searchParams.get("directSegs"), "1");
});

test("buildOneDmIntentUrls builds intent URIs for 1DM, 1DM+, and 1DM Lite", () => {
  const intents = buildOneDmIntentUrls("https://cdn.example.net/ep1.m3u8", "Anime_EP1.mp4");
  assert.equal(intents.length, 3);
  assert.ok(intents[0].includes("package=idm.internet.download.manager"));
  assert.ok(intents[1].includes("package=idm.internet.download.manager.plus"));
  assert.ok(intents[2].includes("package=idm.internet.download.manager.adm.lite"));
});
