export type DubbedSortOrder = "newest" | "oldest" | "name";

export declare const DUBBED_SORT_OPTIONS: readonly {
  readonly key: DubbedSortOrder;
  readonly label: string;
}[];

export declare function normalizeDubbedSortOrder(raw: unknown): DubbedSortOrder;

export declare function sortDubbedRows<T>(
  rows: readonly T[],
  order: DubbedSortOrder,
  getMeta: (row: T) => { title?: string | null; year?: number | string | null },
): T[];
