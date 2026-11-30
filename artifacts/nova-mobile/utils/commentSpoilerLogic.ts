/**
 * Spoiler protection logic for Anime NOVA comments.
 * Zero extra server calls: evaluates existing `episodeNumber` & Arabic/English spoiler tags on-device.
 */

export interface SpoilerCheckComment {
  id: string;
  userId?: string | null;
  text: string;
  episodeNumber?: number | null;
}

export interface SpoilerVerdict {
  hidden: boolean;
  mentionedEpisode: number | null;
  explicitSpoiler: boolean;
  reason: string;
}

const EXPLICIT_SPOILER_RE = /(\[حرق\]|#حرق|\bحرق\b|سبويلر|spoiler|\[\s*spoiler\s*\])/i;
const EP_NUMBER_RE = /(?:الحلقة|حلقة|الفصل|فصل|ep\.?|episode|ch\.?|chapter)\s*[:#\-]?\s*(\d{1,4})/i;

export function extractMentionedEpisode(comment: SpoilerCheckComment): number | null {
  if (comment.episodeNumber != null && Number.isFinite(Number(comment.episodeNumber)) && Number(comment.episodeNumber) > 0) {
    return Math.floor(Number(comment.episodeNumber));
  }
  const match = String(comment.text || "").match(EP_NUMBER_RE);
  if (match && match[1]) {
    const n = parseInt(match[1], 10);
    if (Number.isFinite(n) && n > 0 && n < 5000) return n;
  }
  return null;
}

export function hasExplicitSpoilerTag(text: string): boolean {
  return EXPLICIT_SPOILER_RE.test(String(text || ""));
}

export function evaluateCommentSpoiler(
  comment: SpoilerCheckComment,
  options: {
    protectionEnabled: boolean;
    userMaxEpisode: number;
    currentUserId?: string | null;
    unitLabel?: "الحلقة" | "الفصل";
  }
): SpoilerVerdict {
  const mentionedEpisode = extractMentionedEpisode(comment);
  const explicitSpoiler = hasExplicitSpoilerTag(comment.text);
  const unit = options.unitLabel || "الحلقة";

  if (!options.protectionEnabled) {
    return { hidden: false, mentionedEpisode, explicitSpoiler, reason: "" };
  }

  // Never hide the user's own comments
  if (options.currentUserId && comment.userId && comment.userId === options.currentUserId) {
    return { hidden: false, mentionedEpisode, explicitSpoiler, reason: "" };
  }

  const userMax = Number.isFinite(options.userMaxEpisode) ? Math.max(0, Math.floor(options.userMaxEpisode)) : 0;

  if (mentionedEpisode != null && mentionedEpisode > userMax) {
    return {
      hidden: true,
      mentionedEpisode,
      explicitSpoiler,
      reason: `حرق محتمل — ${unit} ${mentionedEpisode}`,
    };
  }

  if (explicitSpoiler) {
    return {
      hidden: true,
      mentionedEpisode,
      explicitSpoiler: true,
      reason: "تعليق يحتوي على حرق للأحداث",
    };
  }

  return { hidden: false, mentionedEpisode, explicitSpoiler: false, reason: "" };
}
