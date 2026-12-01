import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAnifoxSearchQueries,
  pickBestAnifoxCatalogTitle,
  classifyAnifoxHost,
  extractAvailableAnifoxQualities,
  rankAnifoxServersForQuality,
  parseMp4UploadDirectUrl,
  parseMediafireKey,
  parseMediafireDirectUrl,
  parseUqloadDirectUrl,
} from "./anifoxPhoneLogic.mjs";

test("matches Solo Leveling via Romaji variant and distinguishes Season 1 vs Season 2", () => {
  const rows = [
    { provider_title_id: "C27DEB35", title: "Ore dake Level Up na Ken", release_year: 2024 },
    { provider_title_id: "35FF28BC", title: "Ore dake Level Up na Ken Season 2: Arise from the Shadow", release_year: 2025 },
  ];
  const s1 = pickBestAnifoxCatalogTitle(rows, {
    title: "Ore dake Level Up na Ken",
    english: "Solo Leveling",
    year: 2024,
  });
  assert.equal(s1?.row.provider_title_id, "C27DEB35");

  const s2 = pickBestAnifoxCatalogTitle(rows, {
    title: "Ore dake Level Up na Ken Season 2 -Arise from the Shadow-",
    english: "Solo Leveling Season 2",
    year: 2025,
  });
  assert.equal(s2?.row.provider_title_id, "35FF28BC");
});

test("penalizes One Piece movies and Eng duplicates when looking for TV series", () => {
  const rows = [
    { provider_title_id: "635C08E8", title: "One Piece Eng", release_year: 2024 },
    { provider_title_id: "A2F1B0A6", title: "One Piece Film: Gold", media_type: "2", release_year: 2016 },
    { provider_title_id: "5AC91B13", title: "One Piece", media_type: "1", release_year: 1999 },
  ];
  const best = pickBestAnifoxCatalogTitle(rows, { title: "One Piece", format: "TV", year: 1999 });
  assert.equal(best?.row.provider_title_id, "5AC91B13");
});

test("filters unsupported hosts and ranks fastest phone-direct hosts first for requested quality", () => {
  const servers = [
    { page_url: "https://disk.yandex.com/i/abc", quality: "720P", availability_status: "link_found" },
    { page_url: "https://voe.sx/e/abc", quality: "720P", availability_status: "link_found" },
    { page_url: "https://uqload.is/embed-abc.html", quality: "720P", availability_status: "link_found" },
    { page_url: "https://archive.org/download/foo/ep1.mp4", quality: "720P", availability_status: "link_found" },
    { page_url: "https://www.mp4upload.com/embed-xyz.html", quality: "720P", availability_status: "link_found" },
    { page_url: "https://server.sanime.net/video/ep1.mp4", quality: "720P", availability_status: "link_found" },
    { page_url: "https://www.mediafire.com/file/umczn6t6a0p2fa6/ep1.mp4/file", quality: "1080P", availability_status: "link_found" },
  ];

  const avail = extractAvailableAnifoxQualities(servers);
  assert.deepEqual(avail, { "720p": 4, "1080p": 1 });

  const ranked720 = rankAnifoxServersForQuality(servers, "720p");
  assert.deepEqual(
    ranked720.map((s) => s.hostType),
    ["direct_mp4", "archive", "mp4upload", "uqload"],
  );
  assert.equal(classifyAnifoxHost("https://disk.yandex.com/i/abc"), null);
  assert.equal(classifyAnifoxHost("https://www.mp4upload.com/embed-xyz.html"), "mp4upload");
  assert.equal(classifyAnifoxHost("https://www.mediafire.com/file/abc/ep1.mp4"), "mediafire");
});

test("direct host HTML parsers extract playable URLs cleanly", () => {
  assert.equal(
    parseMp4UploadDirectUrl('player.src({ type: "video/mp4", src: "https://www4.mp4upload.com:282/d/abc/video.mp4" });'),
    "https://www4.mp4upload.com:282/d/abc/video.mp4",
  );
  assert.equal(
    parseMediafireKey("https://www.mediafire.com/file/umczn6t6a0p2fa6/Anifox%20E1.mp4/file"),
    "umczn6t6a0p2fa6",
  );
  const b64 = Buffer.from("https://download1234.mediafire.com/tok/ep1.mp4").toString("base64");
  assert.equal(
    parseMediafireDirectUrl(`<a data-scrambled-url="${b64}">Download</a>`),
    "https://download1234.mediafire.com/tok/ep1.mp4",
  );
  assert.equal(
    parseUqloadDirectUrl('sources: ["https://m123.uqload.is/hls/video.mp4"],'),
    "https://m123.uqload.is/hls/video.mp4",
  );
  assert.ok(buildAnifoxSearchQueries({ title: "Naruto: Shippuden", english: "Naruto Shippuden" }).includes("Naruto"));
});
