/**
 * Pure download-recovery and byte-clamping helpers shared by native MP4/HLS
 * pollers, fallback switches, and app-restart restoration.
 */

/**
 * Clamp reported written bytes so transient parallel inflight overshoot (e.g.
 * 75.8 MB reported for a 75.5 MB file) never renders "75.8 من 75.5" or latches
 * lastProgressValue above totalBytes and breaks stall detection.
 */
export function clampReportedBytes(rawBytes, totalBytes) {
  const bytes = Math.max(0, Number(rawBytes) || 0);
  const total = Math.max(0, Number(totalBytes) || 0);
  if (total > 0 && bytes > total) return total;
  return bytes;
}

/**
 * When a task falls back to another server or renews to another quality, its
 * metadata.site/quality changes while native prefs keep the original appId.
 * Always prefer the persisted recordAppId so restore never deletes a valid
 * download after fallback or link renewal.
 */
export function resolveRestoredNativeId(recordAppId, computedId) {
  const persisted = String(recordAppId || "").trim();
  if (persisted) return persisted;
  return String(computedId || "").trim();
}

/**
 * Decide whether switching to a newly resolved source/fallback requires
 * resetting tracked byte totals (so validateCompletedMediaFile never rejects a
 * smaller valid file from Server B against Server A totalBytes).
 */
export function shouldResetProgressForSourceChange({
  prevSite = "",
  nextSite = "",
  prevQuality = "",
  nextQuality = "",
} = {}) {
  const norm = (v) => String(v || "").trim().toLowerCase().replace(/#(play|altq)$/i, "");
  const aSite = norm(prevSite);
  const bSite = norm(nextSite);
  const aQual = norm(prevQuality);
  const bQual = norm(nextQuality);
  if (aSite && bSite && aSite !== bSite) return true;
  if (aQual && bQual && aQual !== bQual) return true;
  return false;
}

/**
 * True when a stalled download has actually finished writing the full file on
 * disk and can be finalized directly instead of looping on stall recovery.
 */
export function canFinalizeStalledFileOnDisk({
  diskBytes = 0,
  totalBytes = 0,
  minValidBytes = 512 * 1024,
} = {}) {
  const disk = Math.max(0, Number(diskBytes) || 0);
  const total = Math.max(0, Number(totalBytes) || 0);
  if (disk < minValidBytes) return false;
  if (total <= 0) return false;
  return disk >= Math.floor(total * 0.99);
}
