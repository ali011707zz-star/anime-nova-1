import test from "node:test";
import assert from "node:assert/strict";
import { selectHlsVariantForQuality, normalizeTargetHlsQuality } from "./hlsQualityFilter.js";

const FLIXCLOUD_MASTER = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Japanese",LANGUAGE="jpn",DEFAULT=YES,AUTOSELECT=YES,URI="audio/native.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",LANGUAGE="eng",DEFAULT=NO,AUTOSELECT=YES,URI="audio/eng.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=5184,RESOLUTION=1920x1080,AUDIO="audio"
../v1/video.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1024,RESOLUTION=854x480,AUDIO="audio"
../v4/video-480p.m3u8`;

test("normalizeTargetHlsQuality parses common quality tokens", () => {
  assert.equal(normalizeTargetHlsQuality("1080p"), "1080p");
  assert.equal(normalizeTargetHlsQuality("720"), "720p");
  assert.equal(normalizeTargetHlsQuality("480P"), "480p");
  assert.equal(normalizeTargetHlsQuality("sd"), "360p");
  assert.equal(normalizeTargetHlsQuality(""), "");
});

test("selects 480p variant and keeps audio tracks intact", () => {
  const out = selectHlsVariantForQuality(FLIXCLOUD_MASTER, "480p");
  assert.ok(out.includes('URI="audio/native.m3u8"'));
  assert.ok(out.includes("../v4/video-480p.m3u8"));
  assert.ok(!out.includes("../v1/video.m3u8"));
});

test("selects 1080p variant when 1080p is requested", () => {
  const out = selectHlsVariantForQuality(FLIXCLOUD_MASTER, "1080p");
  assert.ok(out.includes("../v1/video.m3u8"));
  assert.ok(!out.includes("../v4/video-480p.m3u8"));
});

test("falls back to closest lower variant (480p) when 720p or 360p is requested on a 1080p+480p master", () => {
  const out720 = selectHlsVariantForQuality(FLIXCLOUD_MASTER, "720p");
  assert.ok(out720.includes("../v4/video-480p.m3u8"));
  assert.ok(!out720.includes("../v1/video.m3u8"));

  const out360 = selectHlsVariantForQuality(FLIXCLOUD_MASTER, "360p");
  assert.ok(out360.includes("../v4/video-480p.m3u8"));
  assert.ok(!out360.includes("../v1/video.m3u8"));
});

test("single-variant master is returned unchanged", () => {
  const single = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5184,RESOLUTION=1920x1080\nvideo.m3u8`;
  assert.equal(selectHlsVariantForQuality(single, "480p"), single);
});
