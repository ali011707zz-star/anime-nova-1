export type TargetHlsQuality = "1080p" | "720p" | "480p" | "360p";

export function normalizeTargetHlsQuality(raw: unknown): TargetHlsQuality | "" {
  const q = String(raw || "").trim().toLowerCase();
  if (q === "1080p" || q === "1080" || q === "fhd") return "1080p";
  if (q === "720p" || q === "720" || q === "hd") return "720p";
  if (q === "480p" || q === "480") return "480p";
  if (q === "360p" || q === "360" || q === "sd") return "360p";
  return "";
}

function targetHeightForQuality(q: TargetHlsQuality): number {
  switch (q) {
    case "1080p": return 1080;
    case "720p": return 720;
    case "480p": return 480;
    case "360p": return 360;
  }
}

interface VariantBlock {
  startIdx: number;
  endIdx: number; // inclusive
  height: number;
  bandwidth: number;
  uri: string;
}

function parseVariantHeight(infLine: string, uri: string): number {
  const resMatch = infLine.match(/RESOLUTION=\d+x(\d+)/i);
  if (resMatch) return Number(resMatch[1]) || 0;
  const uriMatch = uri.match(/(?:^|[^0-9])(2160|1440|1080|720|540|480|360|240)p?(?:[^0-9]|$)/i);
  if (uriMatch) return Number(uriMatch[1]) || 0;
  const bwMatch = infLine.match(/BANDWIDTH=(\d+)/i);
  const bw = bwMatch ? Number(bwMatch[1]) : 0;
  if (bw >= 2_500_000) return 1080;
  if (bw >= 1_200_000) return 720;
  if (bw >= 500_000) return 480;
  if (bw > 0 && bw < 500_000) return 360;
  return 0;
}

function parseVariantBandwidth(infLine: string): number {
  const bwMatch = infLine.match(/BANDWIDTH=(\d+)/i);
  return bwMatch ? Number(bwMatch[1]) || 0 : 0;
}

/**
 * Filters a master HLS manifest (#EXT-X-STREAM-INF) down to the best single
 * video variant matching `requestedQuality`, while preserving all header lines
 * and `#EXT-X-MEDIA` (audio / subtitle) declarations.
 *
 * Selection rule:
 * - Exact tier match (within ±60px) wins immediately.
 * - For `1080p`: picks the highest available resolution/bandwidth.
 * - For lower tiers (`720p`, `480p`, `360p`): prefers the highest variant at or
 *   below the target height; if every variant is larger, picks the smallest
 *   available variant (never returns an empty manifest).
 */
export function selectHlsVariantForQuality(manifest: string, requestedQuality: string): string {
  const target = normalizeTargetHlsQuality(requestedQuality);
  if (!target || !manifest || !manifest.includes("#EXT-X-STREAM-INF")) {
    return manifest;
  }

  const lines = manifest.split("\n");
  const variants: VariantBlock[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith("#EXT-X-STREAM-INF")) continue;
    let uriIdx = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].trim();
      if (!next) continue;
      if (next.startsWith("#EXT-X-STREAM-INF")) break;
      if (!next.startsWith("#")) {
        uriIdx = j;
        break;
      }
    }
    if (uriIdx === -1) continue;
    const uri = lines[uriIdx].trim();
    variants.push({
      startIdx: i,
      endIdx: uriIdx,
      height: parseVariantHeight(trimmed, uri),
      bandwidth: parseVariantBandwidth(trimmed),
      uri,
    });
    i = uriIdx;
  }

  if (variants.length <= 1) return manifest;

  const targetH = targetHeightForQuality(target);
  const rankValue = (v: VariantBlock) => v.height * 1_000_000 + v.bandwidth;

  let chosen: VariantBlock;
  const exact = variants.filter(v => v.height > 0 && Math.abs(v.height - targetH) <= 60);
  if (exact.length > 0) {
    chosen = exact.sort((a, b) => rankValue(b) - rankValue(a))[0];
  } else if (target === "1080p") {
    chosen = [...variants].sort((a, b) => rankValue(b) - rankValue(a))[0];
  } else {
    const atOrBelow = variants.filter(v => v.height > 0 && v.height <= targetH + 60);
    if (atOrBelow.length > 0) {
      chosen = atOrBelow.sort((a, b) => rankValue(b) - rankValue(a))[0];
    } else {
      chosen = [...variants].sort((a, b) => rankValue(a) - rankValue(b))[0];
    }
  }

  const dropIndices = new Set<number>();
  for (const v of variants) {
    if (v === chosen) continue;
    for (let k = v.startIdx; k <= v.endIdx; k++) {
      dropIndices.add(k);
    }
  }

  return lines.filter((_, idx) => !dropIndices.has(idx)).join("\n");
}
