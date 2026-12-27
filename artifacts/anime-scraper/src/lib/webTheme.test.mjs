import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeWebTheme,
  normalizePosterSize,
  getPosterGridClasses,
  classifyAppOnlyPath,
  WEB_THEMES,
} from "./webTheme.mjs";

test("normalizeWebTheme maps legacy and modern theme identifiers safely", () => {
  assert.equal(normalizeWebTheme("black"), "dark");
  assert.equal(normalizeWebTheme("dark"), "dark");
  assert.equal(normalizeWebTheme(""), "dark");
  assert.equal(normalizeWebTheme("white"), "light");
  assert.equal(normalizeWebTheme("light"), "light");
  assert.equal(normalizeWebTheme("vivid"), "vivid");
  assert.equal(normalizeWebTheme("blue"), "vivid");
  assert.equal(normalizeWebTheme("violet"), "vivid");
  assert.equal(normalizeWebTheme("amoled"), "amoled");
});

test("all four themes expose complete surface, text, and button variables", () => {
  for (const id of ["dark", "vivid", "amoled", "light"]) {
    const spec = WEB_THEMES[id];
    assert.ok(spec, `missing theme ${id}`);
    assert.ok(spec.vars["--bg-base"]);
    assert.ok(spec.vars["--bg-card"]);
    assert.ok(spec.vars["--text-main"]);
    assert.ok(spec.vars["--accent-btn"]);
    assert.ok(spec.vars["--accent-btn-text"]);
  }
});

test("poster grid classes switch between comfortable 6-col desktop and enlarged 4-col desktop", () => {
  assert.equal(normalizePosterSize("large"), "large");
  assert.equal(normalizePosterSize("unknown"), "normal");
  assert.match(getPosterGridClasses("normal"), /grid-cols-3.*lg:grid-cols-6/);
  assert.match(getPosterGridClasses("large"), /grid-cols-2.*lg:grid-cols-4/);
});

test("classifyAppOnlyPath marks Manga, Manhwa, Cartoon, Spacetoon, Animation, and Dubbed as app-only", () => {
  for (const path of ["/manga", "/manga/123", "/cartoon", "/spacetoon", "/animation", "/dubbed", "/dubbed/abc", "/aw-dubbed", "/stardima/title/1"]) {
    const res = classifyAppOnlyPath(path);
    assert.equal(res.isAppOnly, true, `expected ${path} to be app-only`);
    assert.ok(res.title.length > 5);
    assert.equal(res.badge, "حصري للتطبيق");
  }
  for (const path of ["/", "/browse", "/search", "/anime/21", "/episodes/21", "/watch", "/library", "/settings"]) {
    assert.equal(classifyAppOnlyPath(path).isAppOnly, false, `expected ${path} to stay web-accessible`);
  }
});
