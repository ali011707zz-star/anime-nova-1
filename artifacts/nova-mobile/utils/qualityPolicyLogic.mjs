/**
 * Quality policy (Anime Nova only, plain JS above the player — OTA-safe,
 * no native module, never touches the player engine/surface or the order
 * of servers inside a quality group).
 *
 *  - Default start quality is 720p where real tiers exist: 1080p stays one
 *    tap away, it is just no longer the implicit starting point.
 *  - A data cap applies only on a *proven* metered signal
 *    (navigator.connection: saveData / cellular type / slow effectiveType)
 *    or when the user turns on the data-saver setting. React Native does
 *    not expose navigator.connection on native, so on phones without that
 *    signal there is NO automatic cellular detection — the 720p default
 *    plus the manual data-saver toggle are the conservative fallback, and
 *    Wi-Fi is never capped by guesswork.
 *  - On a stall/failure, a lower tier of the same server is tried before
 *    switching servers (downgrade-before-switch).
 *  - Unknown quality stays unknown: no label is invented from a host name.
 */

export const DEFAULT_QUALITY_HEIGHT = 720;
export const DATA_SAVER_CAP_HEIGHT = 480;
export const TELEMETRY_SAMPLE_RATE = 0.01;
export const TELEMETRY_MAX_EVENTS_PER_SESSION = 6;

const KNOWN_HEIGHTS = [2160, 1440, 1080, 720, 480, 360, 240];

/** Explicit height from a quality label, or null when it proves nothing. */
export function parseQualityHeight(label) {
  const s = String(label ?? "").toLowerCase();
  const numeric = s.match(/(?:^|[^0-9])(2160|1440|1080|720|480|360|240)(?:p)?(?:[^0-9]|$)/);
  if (numeric) return Number(numeric[1]);
  if (/\b4k\b|uhd/.test(s)) return 2160;
  if (/\bfhd\b|full[ ._-]*hd/.test(s)) return 1080;
  // Bare "HD"/"SD"/"Auto" prove no height (RE marketed 480p as HD/720p),
  // so they stay unknown instead of being promoted to 720p/360p.
  return null;
}

/**
 * Cap height for this connection, or null for no cap.
 * connection: navigator.connection-shaped { saveData, type, effectiveType }
 * dataSaver: user setting (manual cap, works on every platform).
 */
export function capHeightForConnection(connection, { dataSaver = false } = {}) {
  if (dataSaver) return DATA_SAVER_CAP_HEIGHT;
  if (!connection) return null;
  if (connection.saveData) return DATA_SAVER_CAP_HEIGHT;
  const type = String(connection.type || "").toLowerCase();
  if (type === "cellular") return DATA_SAVER_CAP_HEIGHT;
  if (type === "wifi" || type === "ethernet") return null;
  const effective = String(connection.effectiveType || "").toLowerCase();
  if (effective === "slow-2g" || effective === "2g") return 360;
  if (effective === "3g") return DATA_SAVER_CAP_HEIGHT;
  return null;
}

/**
 * Pick the starting height from the tiers that actually exist:
 * the highest tier at or below min(720p default, cap); if every real tier
 * is above that (e.g. only 1080p exists), the lowest real tier — playback
 * is never blocked just to honour the cap.
 */
export function pickDefaultHeight(availableHeights, capHeight = null) {
  const heights = [...new Set((availableHeights || []).map(Number).filter((h) => h > 0))];
  if (!heights.length) return null;
  const target = Math.min(DEFAULT_QUALITY_HEIGHT, capHeight || DEFAULT_QUALITY_HEIGHT);
  const atOrBelow = heights.filter((h) => h <= target);
  if (atOrBelow.length) return Math.max(...atOrBelow);
  return Math.min(...heights);
}

/** Next lower real tier below `currentHeight`, or null at the floor. */
export function downgradeHeight(currentHeight, availableHeights) {
  const current = Number(currentHeight);
  if (!Number.isFinite(current) || current <= 0) return null;
  const pool = availableHeights?.length ? availableHeights : KNOWN_HEIGHTS;
  const lower = [...new Set(pool.map(Number).filter((h) => h > 0 && h < current))];
  return lower.length ? Math.max(...lower) : null;
}

/**
 * Stable downgrade-before-switch ordering for fallback candidates:
 * same-server lower tiers first, then lower tiers of other servers, then
 * everything else in its original order. Server order is otherwise kept.
 * getHeight(item) may return null for unknown (treated as not-a-downgrade).
 */
export function orderFallbacksDowngradeFirst(candidates, { currentSite = "", currentHeight = null, getSite, getHeight } = {}) {
  const list = [...(candidates || [])];
  const current = Number(currentHeight);
  if (!Number.isFinite(current) || current <= 0) return list;
  const bucket = (item) => {
    const h = getHeight ? getHeight(item) : parseQualityHeight(item?.quality);
    if (!h || h >= current) return 2;
    const site = getSite ? getSite(item) : item?.site;
    return String(site || "") === String(currentSite || "") ? 0 : 1;
  };
  return list
    .map((item, index) => ({ item, index, bucket: bucket(item) }))
    .sort((a, b) => a.bucket - b.bucket || a.index - b.index)
    .map((entry) => entry.item);
}

/** Session-level sampling decision (very diluted: 1% of app sessions). */
export function shouldSampleTelemetry(randomValue, rate = TELEMETRY_SAMPLE_RATE) {
  const r = Number(randomValue);
  return Number.isFinite(r) && r >= 0 && r < rate;
}

function cleanToken(value, max = 24) {
  return String(value ?? "").replace(/[^a-z0-9_-]/gi, "").slice(0, max) || "-";
}

/**
 * Compact one-line telemetry payload for the existing crash-report route
 * (type:"telemetry"). No title, episode, URL, user or device id — only
 * section/server/quality/outcome and a coarse duration bucket in ms.
 * Device model + OTA id are added by crashLogger, as with crash reports.
 */
export function buildTelemetryMessage({ event, section, site, quality, ms, outcome } = {}) {
  const dur = Number(ms);
  const bucket = !Number.isFinite(dur) || dur < 0 ? "-"
    : dur < 1_000 ? "<1s"
    : dur < 5_000 ? "1-5s"
    : dur < 15_000 ? "5-15s"
    : dur < 60_000 ? "15-60s"
    : ">60s";
  const height = parseQualityHeight(quality);
  return [
    `ev=${cleanToken(event, 16)}`,
    `sec=${cleanToken(section, 16)}`,
    `site=${cleanToken(site)}`,
    `q=${height ? `${height}p` : "unknown"}`,
    `dur=${bucket}`,
    `out=${cleanToken(outcome, 16)}`,
  ].join(" ");
}
