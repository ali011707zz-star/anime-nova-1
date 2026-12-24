/**
 * playbackTelemetry.ts — very diluted playback measurements.
 *
 * 1% of app sessions are sampled (decided once per launch); a sampled
 * session sends at most 6 events. Events ride the existing crash-report
 * route as type:"telemetry" (server keeps them in a separate ring buffer,
 * never alerts on them). Payload is section/server/quality/outcome plus a
 * coarse duration bucket — no title, episode, URL or user identifier.
 * crashLogger adds device model + OTA id, exactly as for crash reports.
 */
import { logCrash } from "./crashLogger";
import {
  buildTelemetryMessage,
  shouldSampleTelemetry,
  TELEMETRY_MAX_EVENTS_PER_SESSION,
} from "./qualityPolicyLogic.mjs";

const sessionSampled = shouldSampleTelemetry(Math.random());
let sentThisSession = 0;

export function reportPlaybackTelemetry(input: {
  event: "start" | "switch" | "stall" | "fail";
  section: "anime" | "dubbed" | "animation" | "donghua";
  site?: string;
  quality?: string;
  ms?: number;
  outcome?: string;
}): void {
  if (!sessionSampled || sentThisSession >= TELEMETRY_MAX_EVENTS_PER_SESSION) return;
  sentThisSession += 1;
  logCrash({
    type: "telemetry",
    message: buildTelemetryMessage(input),
    isFatal: false,
  }).catch(() => {});
}
