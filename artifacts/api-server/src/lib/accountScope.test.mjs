import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpFile = path.join(os.tmpdir(), "nova-scope-test-" + process.pid + ".mjs");
execFileSync("npx", ["--yes", "esbuild", path.join(here, "security.ts"), "--bundle", "--platform=node", "--format=esm", "--outfile=" + tmpFile], { stdio: "pipe" });
const sec = await import(pathToFileURL(tmpFile).href);
test.after(() => { try { fs.unlinkSync(tmpFile); } catch {} });

function reqWith(client, token) {
  return { headers: { "x-nova-client": client, "x-user-token": token }, session: {} };
}

test("legacy/anime token is anime scope, film token is film scope", () => {
  const animeTok = sec.issueUserToken("user-1").token;
  const filmTok = sec.issueUserToken("user-1", "film").token;
  assert.equal(sec.getUserTokenInfo(animeTok).scope, "anime");
  assert.equal(sec.getUserTokenInfo(filmTok).scope, "film");
  assert.notEqual(animeTok, filmTok);
});

test("cross-app token use is rejected both ways with ACCOUNT_SEPARATED", () => {
  const animeTok = sec.issueUserToken("user-1").token;
  const filmTok = sec.issueUserToken("user-1", "film").token;
  for (const [client, token] of [["nova-film-mobile-v1", animeTok], ["nova-anime-mobile-v1", filmTok]]) {
    let status = 0, body = null, nextCalled = false;
    sec.accountScopeGuard(reqWith(client, token), {
      status(c) { status = c; return this; },
      json(b) { body = b; return this; },
    }, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(status, 401);
    assert.equal(body.code, "ACCOUNT_SEPARATED");
  }
});

test("same-app token passes the guard", () => {
  const filmTok = sec.issueUserToken("user-1", "film").token;
  let nextCalled = false;
  sec.accountScopeGuard(reqWith("nova-film-mobile-v1", filmTok), {
    status() { return this; }, json() { return this; },
  }, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});
