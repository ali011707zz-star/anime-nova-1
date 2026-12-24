import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { Writable } from "node:stream";
import test from "node:test";

import { streamMultiRangeMediaVPS } from "./multiRangeStreamer.ts";

const BODY = Buffer.alloc(300_000, 7);

function fakeReqRes() {
  const req = new EventEmitter();
  req.headers = {};
  const chunks = [];
  const res = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.from(chunk));
      cb();
    },
  });
  res.headers = {};
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.headersSent = false;
  return { req, res, body: () => Buffer.concat(chunks) };
}

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

function rangeHandler(req, res) {
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
  if (!m) {
    res.writeHead(200, { "content-length": BODY.length, "content-type": "video/mp4" });
    res.end(BODY);
    return;
  }
  const start = Number(m[1]);
  const end = m[2] ? Math.min(Number(m[2]), BODY.length - 1) : BODY.length - 1;
  res.writeHead(206, {
    "content-length": end - start + 1,
    "content-range": `bytes ${start}-${end}/${BODY.length}`,
    "content-type": "video/mp4",
    "accept-ranges": "bytes",
  });
  res.end(BODY.subarray(start, end + 1));
}

test("400 on expired token re-extracts once and streams the fresh URL", async () => {
  let refreshCalls = 0;
  await withServer((req, res) => {
    if (req.url.startsWith("/expired")) {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("token expired");
      return;
    }
    rangeHandler(req, res);
  }, async (base) => {
    const { req, res, body } = fakeReqRes();
    await streamMultiRangeMediaVPS({
      url: `${base}/expired.mp4?tkn=old`,
      upstreamHeaders: { "User-Agent": "test" },
      req,
      res,
      mode: "playback",
      refreshUrl: async (status) => {
        refreshCalls++;
        assert.equal(status, 400);
        return `${base}/fresh.mp4?tkn=new`;
      },
    });
    assert.equal(refreshCalls, 1);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(body(), BODY);
  });
});

test("503 re-extracts; failed re-extraction keeps the original failure", async () => {
  let refreshCalls = 0;
  await withServer((req, res) => {
    res.writeHead(503, { "content-type": "text/plain" });
    res.end("unavailable");
  }, async (base) => {
    const { req, res } = fakeReqRes();
    await streamMultiRangeMediaVPS({
      url: `${base}/expired.mp4?tkn=old`,
      upstreamHeaders: { "User-Agent": "test" },
      req,
      res,
      mode: "playback",
      refreshUrl: async () => {
        refreshCalls++;
        return null;
      },
    });
    assert.equal(refreshCalls, 1);
    assert.equal(res.statusCode, 503);
  });
});
