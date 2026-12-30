export const FOLDER_FILTER_ALL: string;
export const FOLDER_FILTER_UNCATEGORIZED: string;
export const MAX_FOLDER_NAME_LENGTH: number;
export const MAX_DOWNLOAD_FOLDERS: number;
export const FOLDER_COLORS: string[];

export interface DownloadFolder {
  id: string;
  name: string;
  color: string;
  createdAt: number;
}

export interface DownloadFoldersState {
  folders: DownloadFolder[];
  assignments: Record<string, string>;
}

export function emptyDownloadFoldersState(): DownloadFoldersState;
export function normalizeDownloadFolderName(raw?: string | null): string;
export function parseDownloadFoldersState(raw: unknown): DownloadFoldersState;
export function createDownloadFolder(
  state: DownloadFoldersState,
  rawName: string,
  color?: string,
  now?: number,
  idOverride?: string,
): { ok: true; folder: DownloadFolder; state: DownloadFoldersState } | { ok: false; errorAr: string; state: DownloadFoldersState };
export function renameDownloadFolder(
  state: DownloadFoldersState,
  folderId: string,
  rawName: string,
  color?: string,
): { ok: true; state: DownloadFoldersState } | { ok: false; errorAr: string; state: DownloadFoldersState };
export function deleteDownloadFolder(state: DownloadFoldersState, folderId: string): DownloadFoldersState;
export function assignGroupToFolder(state: DownloadFoldersState, groupKey: string, folderId: string | null): DownloadFoldersState;
export function getFolderForGroup(state: DownloadFoldersState, groupKey: string): DownloadFolder | null;
export function filterDownloadGroupsByFolder<T extends { key: string }>(
  groups: T[],
  state: DownloadFoldersState,
  selectedFolderId: string,
): T[];
export function countGroupsPerFolder(
  groups: Array<{ key: string }>,
  state: DownloadFoldersState,
): { all: number; uncategorized: number; byFolder: Record<string, number> };
