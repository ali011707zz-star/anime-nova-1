/**
 * Pure custom-folder organization logic for internal downloads (تنزيلاتي).
 * Zero React Native imports so node --test verifies every branch directly.
 */

export const FOLDER_FILTER_ALL = "__all__";
export const FOLDER_FILTER_UNCATEGORIZED = "__uncategorized__";
export const MAX_FOLDER_NAME_LENGTH = 40;
export const MAX_DOWNLOAD_FOLDERS = 30;

export const FOLDER_COLORS = [
  "#E11D48", // Crimson
  "#8B5CF6", // Violet
  "#0EA5E9", // Sky
  "#10B981", // Emerald
  "#F59E0B", // Amber
  "#EC4899", // Pink
];

export function emptyDownloadFoldersState() {
  return { folders: [], assignments: {} };
}

export function normalizeDownloadFolderName(raw) {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_FOLDER_NAME_LENGTH);
}

export function parseDownloadFoldersState(raw) {
  if (!raw) return emptyDownloadFoldersState();
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return emptyDownloadFoldersState();
    }
  }
  if (!parsed || typeof parsed !== "object") return emptyDownloadFoldersState();

  const folders = [];
  const validIds = new Set();
  const seenNames = new Set();
  const rawFolders = Array.isArray(parsed.folders) ? parsed.folders : [];
  for (const item of rawFolders) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id || "").trim();
    const name = normalizeDownloadFolderName(item.name);
    if (!id || !name || validIds.has(id)) continue;
    const lowerName = name.toLocaleLowerCase();
    if (seenNames.has(lowerName)) continue;
    validIds.add(id);
    seenNames.add(lowerName);
    const color = typeof item.color === "string" && FOLDER_COLORS.includes(item.color)
      ? item.color
      : FOLDER_COLORS[folders.length % FOLDER_COLORS.length];
    const createdAt = Number(item.createdAt) > 0 ? Number(item.createdAt) : 0;
    folders.push({ id, name, color, createdAt });
    if (folders.length >= MAX_DOWNLOAD_FOLDERS) break;
  }

  const assignments = {};
  if (parsed.assignments && typeof parsed.assignments === "object") {
    for (const [groupKey, folderId] of Object.entries(parsed.assignments)) {
      const cleanKey = String(groupKey || "").trim();
      const cleanId = String(folderId || "").trim();
      if (cleanKey && cleanId && validIds.has(cleanId)) {
        assignments[cleanKey] = cleanId;
      }
    }
  }

  return { folders, assignments };
}

export function createDownloadFolder(state, rawName, color, now = Date.now(), idOverride) {
  const safe = parseDownloadFoldersState(state);
  const name = normalizeDownloadFolderName(rawName);
  if (!name) {
    return { ok: false, errorAr: "أدخل اسماً صالحاً للمجلد.", state: safe };
  }
  if (safe.folders.length >= MAX_DOWNLOAD_FOLDERS) {
    return { ok: false, errorAr: `بلغت الحد الأقصى للمجلدات (${MAX_DOWNLOAD_FOLDERS}).`, state: safe };
  }
  const lower = name.toLocaleLowerCase();
  if (safe.folders.some((f) => f.name.toLocaleLowerCase() === lower)) {
    return { ok: false, errorAr: "يوجد مجلد بنفس هذا الاسم بالفعل.", state: safe };
  }
  const chosenColor = typeof color === "string" && FOLDER_COLORS.includes(color)
    ? color
    : FOLDER_COLORS[safe.folders.length % FOLDER_COLORS.length];
  const id = String(idOverride || `fld_${now}_${Math.random().toString(36).slice(2, 7)}`);
  const folder = { id, name, color: chosenColor, createdAt: now };
  return {
    ok: true,
    folder,
    state: {
      folders: [...safe.folders, folder],
      assignments: { ...safe.assignments },
    },
  };
}

export function renameDownloadFolder(state, folderId, rawName, color) {
  const safe = parseDownloadFoldersState(state);
  const target = safe.folders.find((f) => f.id === folderId);
  if (!target) {
    return { ok: false, errorAr: "المجلد غير موجود.", state: safe };
  }
  const name = normalizeDownloadFolderName(rawName);
  if (!name) {
    return { ok: false, errorAr: "أدخل اسماً صالحاً للمجلد.", state: safe };
  }
  const lower = name.toLocaleLowerCase();
  if (safe.folders.some((f) => f.id !== folderId && f.name.toLocaleLowerCase() === lower)) {
    return { ok: false, errorAr: "يوجد مجلد آخر بنفس هذا الاسم.", state: safe };
  }
  const nextColor = typeof color === "string" && FOLDER_COLORS.includes(color)
    ? color
    : target.color;
  return {
    ok: true,
    state: {
      folders: safe.folders.map((f) => (f.id === folderId ? { ...f, name, color: nextColor } : f)),
      assignments: { ...safe.assignments },
    },
  };
}

export function deleteDownloadFolder(state, folderId) {
  const safe = parseDownloadFoldersState(state);
  const folders = safe.folders.filter((f) => f.id !== folderId);
  const assignments = {};
  for (const [k, v] of Object.entries(safe.assignments)) {
    if (v !== folderId) assignments[k] = v;
  }
  return { folders, assignments };
}

export function assignGroupToFolder(state, groupKey, folderId) {
  const safe = parseDownloadFoldersState(state);
  const cleanKey = String(groupKey || "").trim();
  if (!cleanKey) return safe;
  const assignments = { ...safe.assignments };
  if (!folderId) {
    delete assignments[cleanKey];
  } else if (safe.folders.some((f) => f.id === folderId)) {
    assignments[cleanKey] = folderId;
  }
  return { folders: [...safe.folders], assignments };
}

export function getFolderForGroup(state, groupKey) {
  const safe = parseDownloadFoldersState(state);
  const folderId = safe.assignments[String(groupKey || "").trim()];
  if (!folderId) return null;
  return safe.folders.find((f) => f.id === folderId) || null;
}

export function filterDownloadGroupsByFolder(groups, state, selectedFolderId) {
  const list = Array.isArray(groups) ? groups : [];
  if (!selectedFolderId || selectedFolderId === FOLDER_FILTER_ALL) return list;
  const safe = parseDownloadFoldersState(state);
  if (selectedFolderId === FOLDER_FILTER_UNCATEGORIZED) {
    return list.filter((g) => !safe.assignments[g.key]);
  }
  return list.filter((g) => safe.assignments[g.key] === selectedFolderId);
}

export function countGroupsPerFolder(groups, state) {
  const list = Array.isArray(groups) ? groups : [];
  const safe = parseDownloadFoldersState(state);
  const byFolder = {};
  for (const f of safe.folders) byFolder[f.id] = 0;
  let uncategorized = 0;
  for (const g of list) {
    const fid = safe.assignments[g.key];
    if (fid && Object.prototype.hasOwnProperty.call(byFolder, fid)) {
      byFolder[fid] += 1;
    } else {
      uncategorized += 1;
    }
  }
  return { all: list.length, uncategorized, byFolder };
}
