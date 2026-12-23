export function orderSessionSources<T extends { verified?: boolean }>(
  sources: T[],
  pickedIndex: number,
): T[];
export function sessionStartIndex<T extends { verified?: boolean }>(
  sources: T[],
  pickedIndex: number,
): number;
