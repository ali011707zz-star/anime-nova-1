import test from "node:test";
import assert from "node:assert/strict";
import {
  FOLDER_FILTER_ALL,
  FOLDER_FILTER_UNCATEGORIZED,
  FOLDER_COLORS,
  emptyDownloadFoldersState,
  parseDownloadFoldersState,
  createDownloadFolder,
  renameDownloadFolder,
  deleteDownloadFolder,
  assignGroupToFolder,
  getFolderForGroup,
  filterDownloadGroupsByFolder,
  countGroupsPerFolder,
} from "./downloadFoldersLogic.mjs";

test("createDownloadFolder validates names, prevents duplicates, and assigns color", () => {
  const s0 = emptyDownloadFoldersState();
  const emptyRes = createDownloadFolder(s0, "   ");
  assert.equal(emptyRes.ok, false);

  const r1 = createDownloadFolder(s0, "  أكشن   مفضل  ", FOLDER_COLORS[1], 1000, "f1");
  assert.equal(r1.ok, true);
  assert.equal(r1.folder.name, "أكشن مفضل");
  assert.equal(r1.folder.color, FOLDER_COLORS[1]);

  const dup = createDownloadFolder(r1.state, "أكشن مفضل", FOLDER_COLORS[0], 2000, "f2");
  assert.equal(dup.ok, false);
});

test("assign, filter, count, rename, and delete folder preserve anime works safely", () => {
  const groups = [
    { key: "anime-1", title: "One Piece" },
    { key: "anime-2", title: "Black Clover" },
    { key: "anime-3", title: "Naruto" },
  ];
  let st = emptyDownloadFoldersState();
  st = createDownloadFolder(st, "أنميات طويلة", FOLDER_COLORS[0], 100, "f_long").state;
  st = createDownloadFolder(st, "مدبلج", FOLDER_COLORS[2], 200, "f_dub").state;
  st = assignGroupToFolder(st, "anime-1", "f_long");
  st = assignGroupToFolder(st, "anime-2", "f_dub");

  assert.equal(getFolderForGroup(st, "anime-1")?.name, "أنميات طويلة");
  assert.equal(getFolderForGroup(st, "anime-3"), null);

  const counts = countGroupsPerFolder(groups, st);
  assert.deepEqual(counts, { all: 3, uncategorized: 1, byFolder: { f_long: 1, f_dub: 1 } });

  assert.deepEqual(filterDownloadGroupsByFolder(groups, st, FOLDER_FILTER_ALL).map((g) => g.key), ["anime-1", "anime-2", "anime-3"]);
  assert.deepEqual(filterDownloadGroupsByFolder(groups, st, "f_long").map((g) => g.key), ["anime-1"]);
  assert.deepEqual(filterDownloadGroupsByFolder(groups, st, FOLDER_FILTER_UNCATEGORIZED).map((g) => g.key), ["anime-3"]);

  const renamed = renameDownloadFolder(st, "f_dub", "مدبلج عربي", FOLDER_COLORS[3]);
  assert.equal(renamed.ok, true);
  assert.equal(getFolderForGroup(renamed.state, "anime-2")?.name, "مدبلج عربي");
  assert.equal(getFolderForGroup(renamed.state, "anime-2")?.color, FOLDER_COLORS[3]);

  // Deleting a folder unassigns works without losing them
  const afterDel = deleteDownloadFolder(renamed.state, "f_dub");
  assert.equal(getFolderForGroup(afterDel, "anime-2"), null);
  assert.equal(countGroupsPerFolder(groups, afterDel).uncategorized, 2);

  // Unassigning directly works cleanly
  const unassigned = assignGroupToFolder(afterDel, "anime-1", null);
  assert.equal(countGroupsPerFolder(groups, unassigned).uncategorized, 3);
});

test("parseDownloadFoldersState drops corrupt/orphaned assignments cleanly", () => {
  const parsed = parseDownloadFoldersState(JSON.stringify({
    folders: [{ id: "f1", name: "مجلدي", color: "#bad", createdAt: 50 }],
    assignments: { "anime-1": "f1", "anime-2": "deleted_folder" },
  }));
  assert.equal(parsed.folders.length, 1);
  assert.equal(parsed.folders[0].color, FOLDER_COLORS[0]);
  assert.deepEqual(parsed.assignments, { "anime-1": "f1" });
});
