/**
 * Download subtitle files alone (Anime NOVA — matching Nova Film).
 * Fetches every available track (native Arabic, machine Arabic via the
 * complete non-streaming translate-vtt endpoint, English, others),
 * converts each to SRT, and saves them into a user-chosen folder (SAF).
 */
import { Alert, Platform } from "react-native";
import * as FileSystem from "expo-file-system";
import { getBaseUrl } from "./api";
import { withMediaToken } from "./mediaTokenLogic.mjs";
import { peekCachedAuthToken } from "./secureApi";
import {
  buildSubtitleFileCandidates,
  subtitleFileBaseName,
  parseSubtitleCues,
  cuesToSrt,
  type SubtitleFileCandidate,
} from "./subtitleFileLogic.mjs";

export interface SubtitleDownloadSource {
  subtitleUrl?: string;
  subtitleTracks?: Array<{ lang?: string; label?: string; url?: string }>;
  isArabic?: boolean;
  hardsubbed?: boolean;
}

export function subtitleFileCandidatesFor(source?: SubtitleDownloadSource | null): SubtitleFileCandidate[] {
  if (!source) return [];
  return buildSubtitleFileCandidates({
    subtitleUrl: source.subtitleUrl,
    subtitleTracks: source.subtitleTracks,
    isArabic: source.isArabic,
    hardsubbed: source.hardsubbed,
    baseUrl: getBaseUrl(),
  });
}

async function fetchCandidateSrt(candidate: SubtitleFileCandidate): Promise<string> {
  const base = getBaseUrl();
  const url = withMediaToken(candidate.url, peekCachedAuthToken(), base);
  const ctrl = new AbortController();
  // Machine translation of a full film can take a while on a cold cache;
  // the non-streaming endpoint returns the complete cue list.
  const timer = setTimeout(() => ctrl.abort(), candidate.kind === "ar-auto" ? 240_000 : 60_000);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json,text/vtt,application/x-subrip,text/plain,*/*" },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.text();
    if (body.length > 8 * 1024 * 1024) throw new Error("subtitle too large");
    const cues = parseSubtitleCues(body);
    if (!cues.length) throw new Error("empty subtitle");
    return cuesToSrt(cues);
  } finally {
    clearTimeout(timer);
  }
}

export type SubtitleDownloadResult =
  | { status: "saved"; files: string[]; failed: string[] }
  | { status: "cancelled" }
  | { status: "none" }
  | { status: "error"; message: string };

export async function downloadSubtitleFiles(params: {
  source?: SubtitleDownloadSource | null;
  title?: string;
  episode?: number;
}): Promise<SubtitleDownloadResult> {
  const candidates = subtitleFileCandidatesFor(params.source);
  if (!candidates.length) return { status: "none" };

  // Fetch everything first so a folder is only requested when files exist.
  const fetched: Array<{ candidate: SubtitleFileCandidate; srt: string }> = [];
  const failed: string[] = [];
  for (const candidate of candidates) {
    try {
      const srt = await fetchCandidateSrt(candidate);
      fetched.push({ candidate, srt });
    } catch {
      failed.push(candidate.label);
    }
  }
  if (!fetched.length) {
    return { status: "error", message: "تعذّر جلب ملف الترجمة الآن. تحقق من الاتصال وحاول مرة أخرى." };
  }

  const files: string[] = [];
  try {
    if (Platform.OS === "android") {
      const perm = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
      if (!perm.granted || !perm.directoryUri) return { status: "cancelled" };
      for (const { candidate, srt } of fetched) {
        const baseName = subtitleFileBaseName(params.title, params.episode, candidate.kind);
        const destUri = await FileSystem.StorageAccessFramework.createFileAsync(
          perm.directoryUri,
          baseName,
          "application/x-subrip",
        );
        await FileSystem.writeAsStringAsync(destUri, srt, {
          encoding: FileSystem.EncodingType.UTF8,
        });
        files.push(`${baseName}.srt`);
      }
    } else {
      const dir = `${FileSystem.documentDirectory ?? ""}subtitles/`;
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
      for (const { candidate, srt } of fetched) {
        const baseName = subtitleFileBaseName(params.title, params.episode, candidate.kind);
        await FileSystem.writeAsStringAsync(`${dir}${baseName}.srt`, srt, {
          encoding: FileSystem.EncodingType.UTF8,
        });
        files.push(`${baseName}.srt`);
      }
    }
  } catch {
    return { status: "error", message: "تعذّر حفظ ملف الترجمة في المجلد المختار. جرّب مجلداً آخر." };
  }
  return { status: "saved", files, failed };
}

export async function downloadSubtitleFilesWithFeedback(params: {
  source?: SubtitleDownloadSource | null;
  title?: string;
  episode?: number;
}): Promise<void> {
  const result = await downloadSubtitleFiles(params);
  if (result.status === "saved") {
    const failedNote = result.failed.length
      ? `\nتعذّر جلب: ${result.failed.join("، ")}.`
      : "";
    Alert.alert(
      "حُفظ ملف الترجمة",
      `حُفظ في المجلد الذي اخترته:\n${result.files.join("\n")}${failedNote}`,
    );
  } else if (result.status === "none") {
    Alert.alert("لا توجد ترجمة", "هذا السيرفر لا يوفر ملف ترجمة منفصلاً يمكن تحميله.");
  } else if (result.status === "error") {
    Alert.alert("تعذّر التحميل", result.message);
  }
}
