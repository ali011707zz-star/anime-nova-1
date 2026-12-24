import assert from "node:assert/strict";
import {
  buildTelemetryMessage,
  capHeightForConnection,
  downgradeHeight,
  orderFallbacksDowngradeFirst,
  parseQualityHeight,
  pickDefaultHeight,
  shouldSampleTelemetry,
} from "./qualityPolicyLogic.mjs";

// ── Honest labels: bare HD/SD/Auto prove no height ──
assert.equal(parseQualityHeight("720p HD"), 720);
assert.equal(parseQualityHeight("1080p"), 1080);
assert.equal(parseQualityHeight("FHD"), 1080);
assert.equal(parseQualityHeight("HD"), null, "RE marketed 480p as HD: never promote to 720");
assert.equal(parseQualityHeight("SD"), null);
assert.equal(parseQualityHeight("Auto"), null);
assert.equal(parseQualityHeight(""), null);
assert.equal(parseQualityHeight(undefined), null);

// ── Default 720p where real tiers exist; never block playback ──
assert.equal(pickDefaultHeight([1080, 720, 480]), 720);
assert.equal(pickDefaultHeight([1080, 480]), 480, "no 720 tier: highest at/below default");
assert.equal(pickDefaultHeight([1080]), 1080, "only 1080 exists: play it");
assert.equal(pickDefaultHeight([2160, 1080, 720], 480), 720, "cap with no tier at/below: lowest real tier");
assert.equal(pickDefaultHeight([1080, 720, 480], 480), 480, "data cap honoured");
assert.equal(pickDefaultHeight([], null), null);

// ── Cap only on proven metered signal or the manual setting ──
assert.equal(capHeightForConnection(null), null, "no signal (native RN): no guessed cap");
assert.equal(capHeightForConnection({ type: "wifi" }), null, "Wi-Fi never capped");
assert.equal(capHeightForConnection({ type: "ethernet" }), null);
assert.equal(capHeightForConnection({ type: "cellular" }), 480);
assert.equal(capHeightForConnection({ saveData: true }), 480);
assert.equal(capHeightForConnection({ effectiveType: "3g" }), 480);
assert.equal(capHeightForConnection({ effectiveType: "2g" }), 360);
assert.equal(capHeightForConnection({ effectiveType: "4g" }), null);
assert.equal(capHeightForConnection({ type: "wifi" }, { dataSaver: true }), 480, "manual setting wins");

// ── Downgrade before switching servers ──
assert.equal(downgradeHeight(1080), 720);
assert.equal(downgradeHeight(720, [1080, 480]), 480);
assert.equal(downgradeHeight(360), 240);
assert.equal(downgradeHeight(240), null, "floor: then switch server");
const fallbacks = [
  { site: "b", quality: "1080p" },
  { site: "a", quality: "720p" },
  { site: "c", quality: "480p" },
  { site: "d", quality: "1080p" },
];
assert.deepEqual(
  orderFallbacksDowngradeFirst(fallbacks, { currentSite: "a", currentHeight: 1080 }).map((f) => f.site),
  ["a", "c", "b", "d"],
  "same-server lower tier, then other lower tiers, then original order",
);
assert.deepEqual(
  orderFallbacksDowngradeFirst(fallbacks, { currentSite: "a", currentHeight: null }).map((f) => f.site),
  ["b", "a", "c", "d"],
  "unknown current quality: order untouched",
);

// ── Telemetry: 1% of sessions, compact, no identifiers ──
assert.equal(shouldSampleTelemetry(0.001), true);
assert.equal(shouldSampleTelemetry(0.5), false);
assert.equal(shouldSampleTelemetry(Number.NaN), false);
assert.equal(
  buildTelemetryMessage({ event: "switch", section: "anime", site: "reflix", quality: "720p HD", ms: 3200, outcome: "downgrade" }),
  "ev=switch sec=anime site=reflix q=720p dur=1-5s out=downgrade",
);
assert.equal(
  buildTelemetryMessage({ event: "stall", section: "dubbed", site: "x y;DROP", quality: "HD", ms: -1 }),
  "ev=stall sec=dubbed site=xyDROP q=unknown dur=- out=-",
  "tokens sanitised, unknown quality stays unknown",
);

console.log("qualityPolicyLogic: all assertions passed");
