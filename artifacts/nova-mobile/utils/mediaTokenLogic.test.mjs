import test from "node:test";
import assert from "node:assert/strict";
import { normalizeLegacyHost, isFirstPartyMediaUrl, withMediaToken, shouldRetryWithFreshToken } from "./mediaTokenLogic.mjs";
const B="https://anime-nova.top";
test("first-party proxy gets _tok, external CDN untouched",()=>{
  assert.equal(isFirstPartyMediaUrl(B+"/api/anime/hls-proxy?url=x",B),true);
  assert.match(withMediaToken(B+"/api/anime/hls-proxy?url=x","T",B),/_tok=T/);
  assert.equal(withMediaToken("https://cdn.example/v.mp4","T",B),"https://cdn.example/v.mp4");
  assert.equal(withMediaToken(B+"/api/anime/hls-proxy?url=x&_tok=old","new",B).includes("_tok=new"),true);
});
test("retry once only for first-party media",()=>{
  assert.equal(shouldRetryWithFreshToken(B+"/api/film/hls-proxy?url=x",B,false),true);
  assert.equal(shouldRetryWithFreshToken(B+"/api/film/hls-proxy?url=x",B,true),false);
  assert.equal(shouldRetryWithFreshToken("https://cdn.example/v.mp4",B,false),false);
});
test("rewrites legacy animenovaa.duckdns.org URLs to anime-nova.top", () => {
  assert.equal(
    normalizeLegacyHost("https://animenovaa.duckdns.org/api/dubbed/watch-src?id=1"),
    "https://anime-nova.top/api/dubbed/watch-src?id=1",
  );
  assert.equal(
    withMediaToken("http://animenovaa.duckdns.org/api/anime/hls-proxy?url=x", "", B),
    "https://anime-nova.top/api/anime/hls-proxy?url=x",
  );
  assert.equal(
    withMediaToken("https://animenovaa.duckdns.org/api/dubbed/watch-src?id=1", "TOK", B),
    "https://anime-nova.top/api/dubbed/watch-src?id=1&_tok=TOK",
  );
});
