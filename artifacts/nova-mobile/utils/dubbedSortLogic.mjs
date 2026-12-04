export const DUBBED_SORT_OPTIONS = [
  { key: "newest", label: "الأحدث" },
  { key: "oldest", label: "الأقدم" },
  { key: "name", label: "بالاسم" },
];

/**
 * Normalize a dubbed sort order token.
 * @param {unknown} raw
 * @returns {"newest" | "oldest" | "name"}
 */
export function normalizeDubbedSortOrder(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "oldest") return "oldest";
  if (s === "name" || s === "alpha") return "name";
  return "newest";
}

/**
 * Sort dubbed section rows cleanly without mutating the input array.
 * - "newest": preserves the server's newest-first catalog order.
 * - "oldest": sorts by ascending year when both rows have valid years, otherwise reverses catalog order.
 * - "name": sorts alphabetically (Arabic + Latin, case-insensitive).
 *
 * @template T
 * @param {readonly T[]} rows
 * @param {"newest" | "oldest" | "name"} order
 * @param {(row: T) => { title?: string | null; year?: number | string | null }} getMeta
 * @returns {T[]}
 */
export function sortDubbedRows(rows, order, getMeta) {
  if (!Array.isArray(rows) || rows.length <= 1) {
    return Array.isArray(rows) ? [...rows] : [];
  }
  const normalized = normalizeDubbedSortOrder(order);
  if (normalized === "newest") {
    return [...rows];
  }
  const indexed = rows.map((row, idx) => {
    const meta = getMeta(row) || {};
    const title = String(meta.title ?? "").trim();
    const rawYear = Number.parseInt(String(meta.year ?? ""), 10);
    const year = Number.isFinite(rawYear) && rawYear >= 1940 && rawYear <= 2100 ? rawYear : 0;
    return { row, idx, title, year };
  });

  if (normalized === "name") {
    indexed.sort((a, b) => {
      const cmp = a.title.localeCompare(b.title, "ar", { sensitivity: "base", numeric: true });
      return cmp !== 0 ? cmp : a.idx - b.idx;
    });
    return indexed.map((entry) => entry.row);
  }

  // "oldest": prefer ascending release year when available; otherwise reverse server newest-first order
  const withYears = indexed.filter((entry) => entry.year > 0).length;
  if (withYears >= Math.ceil(indexed.length * 0.5)) {
    indexed.sort((a, b) => {
      if (a.year > 0 && b.year > 0 && a.year !== b.year) return a.year - b.year;
      if (a.year > 0 && b.year === 0) return -1;
      if (a.year === 0 && b.year > 0) return 1;
      return b.idx - a.idx;
    });
    return indexed.map((entry) => entry.row);
  }

  return indexed.reverse().map((entry) => entry.row);
}
