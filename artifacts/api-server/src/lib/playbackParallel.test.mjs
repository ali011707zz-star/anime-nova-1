import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { Writable } from "node:stream";
import test from "node:test";

import {
  PLAYBACK_PARALLEL_PROFILE,
  classifyThrottledPlaybackHost,
  clampPlaybackWorkers,
  createHostGate,
} from "./playbackParallelLogic.mjs";
import { streamMultiRangeMediaVPS } from "./multiRangeStreamer.ts";

// ── unit: host classification / profile ────────────────────────────────────

test("classifies only the measured throttled playback hosts", () => {
  assert.equal(classifyThrottledPlaybackHost("https://cdn.momentoai.dev/v.mp4?md5=x"), "kawaii");
  assert.equal(classifyThrottledPlaybackHost("https://video.kawaii-anime.com/v.mp4"), "kawaii");
  assert.equal(classifyThrottledPlaybackHost("https://fetch1.nexabloom.top/v.mp4"), "kawaii");
  assert.equal(classifyThrottledPlaybackHost("https://pixeldrain.com/api/file/abc"), "aw");
  assert.equal(classifyThrottledPlaybackHost("https://download123.mediafire.com/file.mp4"), "aw");
  assert.equal(classifyThrottledPlaybackHost("https://stream.foupix.com:8443/v.mp4?tkn=x"), "foupix");
  assert.equal(classifyThrottledPlaybackHost("https://s1.mxcontent.net/v.mp4"), "megamax");
  // Untouched hosts keep the existing single-connection playback path.
  assert.equal(classifyThrottledPlaybackHost("https://server.sanime.net/Video/1/720.mp4"), null);
  assert.equal(classifyThrottledPlaybackHost("https://example.com/v.mp4"), null);
  assert.equal(classifyThrottledPlaybackHost("not a url"), null);
  // Suffix lookalikes must not match.
  assert.equal(classifyThrottledPlaybackHost("https://mxcontent.net.evil.example/v.mp4"), null);
  assert.equal(classifyThrottledPlaybackHost("https://notpixeldrain.com/v.mp4"), null);
});

test("playback workers are clamped to 4-6 and first chunk is small", () => {
  assert.equal(clampPlaybackWorkers(undefined), PLAYBACK_PARALLEL_PROFILE.workers);
  assert.equal(clampPlaybackWorkers(1), 4);
  assert.equal(clampPlaybackWorkers(14), 6);
  assert.ok(PLAYBACK_PARALLEL_PROFILE.firstChunkSize <= 64 * 1024);
  assert.ok(PLAYBACK_PARALLEL_PROFILE.chunkSize < 512 * 1024);
});

test("host gate caps concurrency, spaces starts, and aborts waiters", async () => {
  const gate = createHostGate({ maxConcurrent: 2, minStartIntervalMs: 30 });
  const starts = [];
  const run = async (holdMs) => {
    const release = await gate.acquire("h.example", undefined);
    starts.push(Date.now());
    await new Promise((r) => setTimeout(r, holdMs));
    release();
  };
  const t0 = Date.now();
  await Promise.all([run(60), run(60), run(10), run(10)]);
  assert.equal(starts.length, 4);
  for (let i = 1; i < starts.length; i++) {
    assert.ok(starts[i] - starts[i - 1] >= 25, `starts spaced: ${starts}`);
  }
  assert.ok(Date.now() - t0 >= 85);

  const ac = new AbortController();
  const release1 = await gate.acquire("h.example", undefined);
  const release2 = await gate.acquire("h.example", undefined);
  const queued = gate.acquire("h.example", ac.signal);
  ac.abort();
  await assert.rejects(queued, /aborted/);
  assert.deepEqual(gate.snapshot("h.example"), { active: 2, queued: 0 });
  release1();
  release2();
});

// ── integration: throttled mock upstream ───────────────────────────────────
// Each upstream connection is rate-limited (16 KB every 30 ms ≈ 4.4 Mbps
// per connection at this scale); parallelism is the only way past it,
// mirroring the measured KW/AW/MegaMax behaviour.

const FILE_SIZE = 3 * 1024 * 1024;
const FILE = Buffer.alloc(FILE_SIZE);
for (let i = 0; i < FILE_SIZE; i++) FILE[i] = i % 251;

function startThrottledUpstream({ sliceBytes = 16 * 1024, sliceMs = 30 } = {}) {
  const stats = { requests: 0, active: 0, maxActive: 0, aborted: 0, ranges: [] };
  const server = http.createServer((req, res) => {
    stats.requests += 1;
    stats.active += 1;
    stats.maxActive = Math.max(stats.maxActive, stats.active);
    let finished = false;
    res.on("close", () => {
      stats.active -= 1;
      if (!finished) stats.aborted += 1;
    });
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(Number(m[2]), FILE_SIZE - 1) : FILE_SIZE - 1;
    stats.ranges.push([start, end]);
    res.writeHead(m ? 206 : 200, {
      "Content-Type": "video/mp4",
      "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1),
      ...(m ? { "Content-Range": `bytes ${start}-${end}/${FILE_SIZE}` } : {}),
    });
    let offset = start;
    const timer = setInterval(() => {
      if (res.destroyed || res.writableEnded) {
        clearInterval(timer);
        return;
      }
      const next = Math.min(end + 1, offset + sliceBytes);
      res.write(FILE.subarray(offset, next));
      offset = next;
      if (offset > end) {
        clearInterval(timer);
        finished = true;
        res.end();
      }
    }, sliceMs);
    res.on("close", () => clearInterval(timer));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, stats, url: `http://127.0.0.1:${server.address().port}/ep.mp4` });
    });
  });
}

class FakeRes extends Writable {
  constructor() {
    super();
    this.headers = {};
    this.statusCode = 0;
    this.headersSent = false;
    this.chunks = [];
    this.firstByteAt = null;
    this.startedAt = Date.now();
  }
  setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
  status(code) { this.statusCode = code; this.headersSent = true; return this; }
  _write(buf, _enc, cb) {
    if (this.firstByteAt === null && buf.byteLength) this.firstByteAt = Date.now() - this.startedAt;
    this.chunks.push(Buffer.from(buf));
    cb();
  }
  write(buf) {
    // Streamer writes directly; route through _write synchronously.
    if (this.firstByteAt === null && buf.byteLength) this.firstByteAt = Date.now() - this.startedAt;
    this.chunks.push(Buffer.from(buf));
    return true;
  }
  body() { return Buffer.concat(this.chunks); }
}

function fakeReq(range = "bytes=0-") {
  const req = new EventEmitter();
  req.headers = range ? { range } : {};
  return req;
}

test("playback: parallel ranges beat one throttled connection, bytes exact", async (t) => {
  const up = await startThrottledUpstream();
  t.after(() => up.server.close());

  // Baseline: one connection, like the old KW/AW/foupix playback path.
  const singleStart = Date.now();
  const single = Buffer.from(await (await fetch(up.url, { headers: { Range: "bytes=0-" } })).arrayBuffer());
  const singleMs = Date.now() - singleStart;
  assert.ok(single.equals(FILE));

  up.stats.maxActive = 0;
  const res = new FakeRes();
  const playStart = Date.now();
  await streamMultiRangeMediaVPS({
    url: up.url, upstreamHeaders: {}, req: fakeReq(), res, mode: "playback",
  });
  const playMs = Date.now() - playStart;

  assert.equal(res.statusCode, 206);
  assert.ok(res.body().equals(FILE), "parallel body must be byte-exact and in order");
  assert.ok(up.stats.maxActive >= 3, `expected parallelism, maxActive=${up.stats.maxActive}`);
  assert.ok(up.stats.maxActive <= 6, `workers capped at 6, maxActive=${up.stats.maxActive}`);
  const singleMbps = (FILE_SIZE * 8) / (singleMs / 1000) / 1e6;
  const playMbps = (FILE_SIZE * 8) / (playMs / 1000) / 1e6;
  console.info(
    `[mock-throttled] single=${singleMs}ms ${singleMbps.toFixed(2)}Mbps ` +
    `playback=${playMs}ms ${playMbps.toFixed(2)}Mbps firstByte=${res.firstByteAt}ms maxActive=${up.stats.maxActive}`,
  );
  assert.ok(playMs < singleMs * 0.55, `playback ${playMs}ms vs single ${singleMs}ms`);
});

test("playback first byte arrives before a whole 512KB chunk could", async (t) => {
  const up = await startThrottledUpstream();
  t.after(() => up.server.close());

  const dlRes = new FakeRes();
  await streamMultiRangeMediaVPS({
    url: up.url, upstreamHeaders: {}, req: fakeReq(), res: dlRes,
    mode: "download", isDownload: true,
  });
  assert.ok(dlRes.body().equals(FILE));

  const playRes = new FakeRes();
  await streamMultiRangeMediaVPS({
    url: up.url, upstreamHeaders: {}, req: fakeReq(), res: playRes, mode: "playback",
  });
  assert.ok(playRes.body().equals(FILE));
  console.info(
    `[mock-throttled] firstByte download=${dlRes.firstByteAt}ms playback=${playRes.firstByteAt}ms`,
  );
  // Download buffers its 512 KB first chunk (32 slices); playback streams
  // the 64 KB first range piece by piece (first slice).
  assert.ok(playRes.firstByteAt < dlRes.firstByteAt * 0.4,
    `playback first byte ${playRes.firstByteAt}ms vs download ${dlRes.firstByteAt}ms`);
  assert.ok(playRes.firstByteAt < 300);
});

test("closing the player aborts every upstream request promptly", async (t) => {
  const up = await startThrottledUpstream({ sliceMs: 40 });
  t.after(() => up.server.close());

  const res = new FakeRes();
  const started = Date.now();
  const streaming = streamMultiRangeMediaVPS({
    url: up.url, upstreamHeaders: {}, req: fakeReq(), res, mode: "playback",
  });
  // Let the first bytes + several workers get going, then close the player.
  await new Promise((r) => setTimeout(r, 250));
  assert.ok(res.firstByteAt !== null);
  res.destroy();
  await streaming;
  const elapsed = Date.now() - started;
  await new Promise((r) => setTimeout(r, 150));
  console.info(
    `[mock-throttled] cancel elapsed=${elapsed}ms upstreamActive=${up.stats.active} aborted=${up.stats.aborted} requests=${up.stats.requests}`,
  );
  assert.ok(elapsed < 1500, `streamer settled after close in ${elapsed}ms`);
  assert.equal(up.stats.active, 0, "no upstream connection left running");
  assert.ok(up.stats.aborted >= 2, "in-flight upstream requests were aborted");
});

test("per-host gate bounds total upstream concurrency across viewers", async (t) => {
  const up = await startThrottledUpstream();
  t.after(() => up.server.close());
  const gate = createHostGate({ maxConcurrent: 6, minStartIntervalMs: 5 });

  const viewers = [new FakeRes(), new FakeRes(), new FakeRes()];
  await Promise.all(viewers.map((res) => streamMultiRangeMediaVPS({
    url: up.url, upstreamHeaders: {}, req: fakeReq(), res, mode: "playback", hostGate: gate,
  })));
  for (const res of viewers) assert.ok(res.body().equals(FILE));
  console.info(`[mock-throttled] 3 viewers gate=6 maxActive=${up.stats.maxActive}`);
  assert.ok(up.stats.maxActive <= 6, `gate cap respected, maxActive=${up.stats.maxActive}`);
  assert.ok(up.stats.maxActive >= 4, "gate still allows useful parallelism");
});

test("seek range is honoured exactly in playback mode", async (t) => {
  const up = await startThrottledUpstream({ sliceMs: 5 });
  t.after(() => up.server.close());
  const start = 1024 * 1024 + 123;
  const end = start + 700 * 1024;
  const res = new FakeRes();
  await streamMultiRangeMediaVPS({
    url: up.url, upstreamHeaders: {}, req: fakeReq(`bytes=${start}-${end}`), res, mode: "playback",
  });
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers["content-range"], `bytes ${start}-${end}/${FILE_SIZE}`);
  assert.ok(res.body().equals(FILE.subarray(start, end + 1)));
});

test("mismatched partial probe falls back to full client range, not truncation", async (t) => {
  // Host answers the small probe with a Content-Range starting at 0 even
  // for a seek, but honours the client's exact range on one connection.
  const server = http.createServer((req, res) => {
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(Number(m[2]), FILE_SIZE - 1) : FILE_SIZE - 1;
    const isSmallProbe = end - start + 1 <= 64 * 1024;
    const crStart = isSmallProbe ? 0 : start;
    res.writeHead(206, {
      "Content-Type": "video/mp4",
      "Content-Length": String(end - start + 1),
      "Content-Range": `bytes ${crStart}-${crStart + (end - start)}/${FILE_SIZE}`,
    });
    res.end(FILE.subarray(start, end + 1));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/ep.mp4`;
  const start = 500 * 1024;
  const res = new FakeRes();
  await streamMultiRangeMediaVPS({
    url, upstreamHeaders: {}, req: fakeReq(`bytes=${start}-`), res, mode: "playback",
  });
  assert.equal(res.statusCode, 206);
  assert.ok(res.body().equals(FILE.subarray(start)), "full seek range delivered");
});
