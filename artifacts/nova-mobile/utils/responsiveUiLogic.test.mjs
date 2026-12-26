import test from "node:test";
import assert from "node:assert/strict";
import { getDeviceClass, getPrimaryCtaMetrics } from "./responsiveUiLogic.mjs";

test("getDeviceClass classifies phone, tablet/iPad, and TV accurately", () => {
  assert.equal(getDeviceClass({ width: 390, tvMode: false }), "phone");
  assert.equal(getDeviceClass({ width: 768, tvMode: false }), "tablet");
  assert.equal(getDeviceClass({ width: 1024, tvMode: false }), "tablet");
  assert.equal(getDeviceClass({ width: 390, tvMode: true }), "tv");
});

test("getPrimaryCtaMetrics returns bold full-width Watch Now sizing across phone, tablet, and TV", () => {
  const phone = getPrimaryCtaMetrics({ width: 390, tvMode: false });
  const tablet = getPrimaryCtaMetrics({ width: 820, tvMode: false });
  const tv = getPrimaryCtaMetrics({ width: 1280, tvMode: true });
  assert.ok(phone.minHeight >= 52 && phone.titleSize >= 15);
  assert.equal(phone.maxWidth, undefined);
  assert.ok(tablet.minHeight > phone.minHeight && tablet.maxWidth === undefined);
  assert.ok(tv.minHeight > tablet.minHeight && tv.titleSize >= 18 && tv.maxWidth === undefined);
});
