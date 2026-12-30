import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  emptyDownloadFoldersState,
  parseDownloadFoldersState,
  type DownloadFoldersState,
} from "./downloadFoldersLogic.mjs";

const STORAGE_KEY = "@nova_download_folders_v1";

export async function loadDownloadFolders(): Promise<DownloadFoldersState> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    return parseDownloadFoldersState(raw);
  } catch {
    return emptyDownloadFoldersState();
  }
}

export async function saveDownloadFolders(state: DownloadFoldersState): Promise<void> {
  try {
    const clean = parseDownloadFoldersState(state);
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Non-fatal persistence error
  }
}

export type { DownloadFolder, DownloadFoldersState } from "./downloadFoldersLogic.mjs";
