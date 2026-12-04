import test from "node:test";
import assert from "node:assert/strict";
import {
  DUBBED_SORT_OPTIONS,
  normalizeDubbedSortOrder,
  sortDubbedRows,
} from "./dubbedSortLogic.mjs";

test("DUBBED_SORT_OPTIONS exposes newest, oldest, name in Arabic", () => {
  assert.deepEqual(
    DUBBED_SORT_OPTIONS.map((o) => o.key),
    ["newest", "oldest", "name"],
  );
  assert.equal(normalizeDubbedSortOrder("alpha"), "name");
  assert.equal(normalizeDubbedSortOrder("oldest"), "oldest");
  assert.equal(normalizeDubbedSortOrder("anything"), "newest");
});

test("sortDubbedRows sorts by year ascending on oldest when years exist, or reverses order when absent", () => {
  const dated = [
    { title: "بيبليد", year: 2024 },
    { title: "أبطال الكرة", year: 2008 },
    { title: "سابق ولاحق", year: 1996 },
  ];
  assert.deepEqual(
    sortDubbedRows(dated, "oldest", (r) => r).map((r) => r.title),
    ["سابق ولاحق", "أبطال الكرة", "بيبليد"],
  );
  assert.deepEqual(
    sortDubbedRows(dated, "newest", (r) => r).map((r) => r.title),
    ["بيبليد", "أبطال الكرة", "سابق ولاحق"],
  );

  const undated = [{ title: "الأحدث 1" }, { title: "الأوسط 2" }, { title: "الأقدم 3" }];
  assert.deepEqual(
    sortDubbedRows(undated, "oldest", (r) => r).map((r) => r.title),
    ["الأقدم 3", "الأوسط 2", "الأحدث 1"],
  );
});

test("sortDubbedRows sorts Arabic and English titles cleanly on name", () => {
  const items = [
    { title: "ون بيس" },
    { title: "أبطال الديجيتال" },
    { title: "كونان" },
  ];
  assert.deepEqual(
    sortDubbedRows(items, "name", (r) => r).map((r) => r.title),
    ["أبطال الديجيتال", "كونان", "ون بيس"],
  );
});
