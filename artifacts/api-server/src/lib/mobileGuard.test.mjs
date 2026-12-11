import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const secTs = path.join(here, "security.ts");
const tmpFile = path.join(os.tmpdir(), "nova-sec-test-" + process.pid + ".mjs");
execFileSync("npx", ["--yes", "esbuild", secTs, "--bundle", "--platform=node", "--format=esm", "--outfile=" + tmpFile], { stdio: "pipe" });
const sec = await import(pathToFileURL(tmpFile).href);

test.after(() => {
  try { fs.unlinkSync(tmpFile); } catch {}
});

test("Hard kill-switch blocks outdated v1.0.2, v1.0.9, v1.0.10 and v1.0.11 while allowing official v1.0.12", () => {
  const v102 = sec.validateMobileAppIdentity({
    "x-nova-client": "nova-anime-mobile-v1",
    "x-nova-package": "com.nova.anime",
    "x-nova-version": "1.0.2",
  });
  assert.deepEqual(v102, { ok: false, code: "APP_UPDATE_REQUIRED" });

  const v109 = sec.validateMobileAppIdentity({
    "x-nova-client": "nova-anime-mobile-v1",
    "x-nova-package": "com.nova.anime",
    "x-nova-version": "1.0.9",
  });
  assert.deepEqual(v109, { ok: false, code: "APP_UPDATE_REQUIRED" });

  const v1010 = sec.validateMobileAppIdentity({
    "x-nova-client": "nova-anime-mobile-v1",
    "x-nova-package": "com.nova.anime",
    "x-nova-version": "1.0.10",
  });
  assert.deepEqual(v1010, { ok: false, code: "APP_UPDATE_REQUIRED" });

  const v1011 = sec.validateMobileAppIdentity({
    "x-nova-client": "nova-anime-mobile-v1",
    "x-nova-package": "com.nova.anime",
    "x-nova-version": "1.0.11",
  });
  assert.deepEqual(v1011, { ok: false, code: "APP_UPDATE_REQUIRED" });
});

test("Anti-tamper blocks re-signed APKs, wrong package names, tamper flag, and enforces cert on v1.0.11+", () => {
  assert.deepEqual(
    sec.validateMobileAppIdentity({
      "x-nova-client": "nova-anime-mobile-v1",
      "x-nova-package": "com.mobilltna.animenova",
      "x-nova-version": "1.0.10",
    }),
    { ok: false, code: "INVALID_PACKAGE" },
  );

  assert.deepEqual(
    sec.validateMobileAppIdentity({
      "x-nova-client": "nova-anime-mobile-v1",
      "x-nova-package": "com.nova.anime",
      "x-nova-version": "1.0.12",
      "x-nova-cert": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    }),
    { ok: false, code: "APK_TAMPERED" },
  );

  assert.deepEqual(
    sec.validateMobileAppIdentity({
      "x-nova-client": "nova-anime-mobile-v1",
      "x-nova-package": "com.nova.anime",
      "x-nova-version": "1.0.12",
      "x-nova-tamper": "1",
    }),
    { ok: false, code: "APK_TAMPERED" },
  );

  // v1.0.11 test build is no longer exempt: force update to v1.0.12
  assert.deepEqual(
    sec.validateMobileAppIdentity({
      "x-nova-client": "nova-anime-mobile-v1",
      "x-nova-package": "com.nova.anime",
      "x-nova-version": "1.0.11",
    }),
    { ok: false, code: "APP_UPDATE_REQUIRED" },
  );

  assert.deepEqual(
    sec.validateMobileAppIdentity({
      "x-nova-client": "nova-anime-mobile-v1",
      "x-nova-package": "com.mobilltna.animenova",
      "x-nova-version": "1.0.11",
    }),
    { ok: false, code: "INVALID_PACKAGE" },
  );

  // v1.0.12+ MUST carry official release signing certificate SHA-256
  assert.deepEqual(
    sec.validateMobileAppIdentity({
      "x-nova-client": "nova-anime-mobile-v1",
      "x-nova-package": "com.nova.anime",
      "x-nova-version": "1.0.12",
    }),
    { ok: false, code: "APK_TAMPERED" },
  );

  assert.deepEqual(
    sec.validateMobileAppIdentity({
      "x-nova-client": "nova-anime-mobile-v1",
      "x-nova-package": "com.nova.anime",
      "x-nova-version": "1.0.12",
      "x-nova-cert": "16:BC:22:49:1B:E7:C8:7C:96:4F:DA:B6:40:33:31:C5:74:3A:10:8B:71:13:AC:7D:A7:73:01:F5:E6:02:B3:9D",
    }),
    { ok: true },
  );
});

test("isOutdatedMobileUserAgent blocks NovaAnime/1.0.2 image/proxy fetches without affecting v1.0.12 or web browsers", () => {
  assert.equal(sec.isOutdatedMobileUserAgent("NovaAnime/1.0.2 (Mobile)"), true);
  assert.equal(sec.isOutdatedMobileUserAgent("NovaAnime/1.0.9 (Mobile)"), true);
  assert.equal(sec.isOutdatedMobileUserAgent("NovaAnime/1.0.10 (Mobile)"), true);
  assert.equal(sec.isOutdatedMobileUserAgent("NovaAnime/1.0.12 (Mobile)"), false);
  assert.equal(sec.isOutdatedMobileUserAgent("Mozilla/5.0 Chrome/131.0"), false);
});

test("NOVA FILM latest release (v1.1.0) bypasses tamper/cert protection while older versions can be blocked", () => {
  assert.deepEqual(
    sec.validateMobileAppIdentity({
      "x-nova-client": "nova-film-mobile-v1",
      "x-nova-package": "com.nova.film",
      "x-nova-version": "1.1.0",
    }),
    { ok: true },
  );
  assert.deepEqual(
    sec.validateMobileAppIdentity({
      "x-nova-client": "nova-film-mobile-v1",
      "x-nova-package": "com.nova.film",
      "x-nova-version": "1.1.0",
      "x-nova-tamper": "1",
      "x-nova-cert": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    }),
    { ok: true },
  );
  assert.deepEqual(
    sec.validateMobileAppIdentity({
      "x-nova-client": "nova-film-mobile-v1",
      "x-nova-package": "com.nova.film",
      "x-nova-version": "1.0.9",
    }),
    { ok: false, code: "APP_UPDATE_REQUIRED" },
  );
  assert.deepEqual(
    sec.validateMobileAppIdentity({
      "x-nova-client": "nova-film-mobile-v1",
      "x-nova-package": "com.mobilltna.film",
      "x-nova-version": "1.1.0",
    }),
    { ok: false, code: "INVALID_PACKAGE" },
  );
  const prevBlocked = process.env.NOVA_FILM_BLOCKED_VERSIONS;
  const prevMin = process.env.NOVA_FILM_MIN_VERSION;
  try {
    process.env.NOVA_FILM_MIN_VERSION = "1.1.0";
    process.env.NOVA_FILM_BLOCKED_VERSIONS = "1.0.10";
    assert.deepEqual(
      sec.validateMobileAppIdentity({
        "x-nova-client": "nova-film-mobile-v1",
        "x-nova-package": "com.nova.film",
        "x-nova-version": "1.0.10",
      }),
      { ok: false, code: "APP_UPDATE_REQUIRED" },
    );
    assert.equal(sec.isOutdatedMobileUserAgent("NovaFilm/1.0.9 (Mobile)"), true);
    assert.equal(sec.isOutdatedMobileUserAgent("NovaFilm/1.1.0 (Mobile)"), false);
  } finally {
    if (prevBlocked === undefined) delete process.env.NOVA_FILM_BLOCKED_VERSIONS;
    else process.env.NOVA_FILM_BLOCKED_VERSIONS = prevBlocked;
    if (prevMin === undefined) delete process.env.NOVA_FILM_MIN_VERSION;
    else process.env.NOVA_FILM_MIN_VERSION = prevMin;
  }
});
