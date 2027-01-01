import test from "node:test";
import assert from "node:assert/strict";
import {
  patchListMetricsAggregatorPrototype,
  installVirtualizedListMetricsGuard,
} from "./listMetricsPatchLogic.mjs";

function createFakeListMetricsClass() {
  class FakeListMetricsAggregator {
    constructor() {
      this._cellMetrics = new Map();
      this._contentLength = undefined;
      this._orientation = { horizontal: false, rtl: false };
    }
    _invalidateIfOrientationChanged(orientation) {
      if (orientation.rtl !== this._orientation.rtl) this._cellMetrics.clear();
      this._orientation = orientation;
    }
    _selectLength(layout) {
      return this._orientation.horizontal ? layout.width : layout.height;
    }
    _selectOffset(layout) {
      return this._orientation.horizontal ? layout.x : layout.y;
    }
    flowRelativeOffset(layout, referenceContentLength) {
      const { horizontal, rtl } = this._orientation;
      if (horizontal && rtl) {
        const contentLength = referenceContentLength ?? this._contentLength;
        if (contentLength == null) {
          throw new Error(
            "ListMetricsAggregator must be notified of list content layout before resolving offsets",
          );
        }
        return contentLength - (this._selectOffset(layout) + this._selectLength(layout));
      }
      return this._selectOffset(layout);
    }
    cartesianOffset(flowRelativeOffset) {
      const { horizontal, rtl } = this._orientation;
      if (horizontal && rtl) {
        if (this._contentLength == null) {
          throw new Error(
            "ListMetricsAggregator must be notified of list content layout before resolving offsets",
          );
        }
        return this._contentLength - flowRelativeOffset;
      }
      return flowRelativeOffset;
    }
    notifyCellLayout({ cellIndex, cellKey, orientation, layout }) {
      this._invalidateIfOrientationChanged(orientation);
      const next = {
        index: cellIndex,
        length: this._selectLength(layout),
        offset: this.flowRelativeOffset(layout),
      };
      this._cellMetrics.set(cellKey, next);
      return true;
    }
    notifyListContentLayout({ orientation, layout }) {
      this._invalidateIfOrientationChanged(orientation);
      this._contentLength = this._selectLength(layout);
    }
  }
  return FakeListMetricsAggregator;
}

test("early horizontal RTL cell layout before content layout no longer throws and replays cleanly", () => {
  const LMA = createFakeListMetricsClass();
  assert.equal(patchListMetricsAggregatorPrototype(LMA.prototype), true);

  const agg = new LMA();
  // Cell layout arrives BEFORE notifyListContentLayout (the exact Android crash scenario)
  const changedEarly = agg.notifyCellLayout({
    cellIndex: 0,
    cellKey: "card-0",
    orientation: { horizontal: true, rtl: true },
    layout: { x: 850, y: 0, width: 150, height: 220 },
  });
  assert.equal(changedEarly, false);
  assert.equal(agg._cellMetrics.size, 0);

  // Content layout arrives shortly after -> queued cell layout is replayed with exact RTL offset
  agg.notifyListContentLayout({
    orientation: { horizontal: true, rtl: true },
    layout: { width: 1000, height: 220 },
  });
  assert.equal(agg._contentLength, 1000);
  assert.deepEqual(agg._cellMetrics.get("card-0"), {
    index: 0,
    length: 150,
    offset: 0,
  });
});

test("direct flowRelativeOffset and cartesianOffset calls before content layout do not throw", () => {
  const LMA = createFakeListMetricsClass();
  patchListMetricsAggregatorPrototype(LMA.prototype);
  const agg = new LMA();
  agg._orientation = { horizontal: true, rtl: true };

  assert.equal(agg.flowRelativeOffset({ x: 120, y: 0, width: 100, height: 200 }), 120);
  assert.equal(agg.cartesianOffset(75), 75);
});

test("installVirtualizedListMetricsGuard patches shared prototype on first render", () => {
  const LMA = createFakeListMetricsClass();
  class FakeVirtualizedList {
    constructor() {
      this._listMetrics = new LMA();
    }
    render() {
      return "rendered";
    }
  }

  assert.equal(installVirtualizedListMetricsGuard(FakeVirtualizedList), true);
  assert.equal(installVirtualizedListMetricsGuard(FakeVirtualizedList), true); // idempotent

  const instance = new FakeVirtualizedList();
  assert.equal(instance.render(), "rendered");
  assert.equal(LMA.prototype.__novaListMetricsPatched, true);

  // Now a second VirtualizedList instance is already protected even before its own render
  const second = new FakeVirtualizedList();
  assert.doesNotThrow(() => {
    second._listMetrics.notifyCellLayout({
      cellIndex: 0,
      cellKey: "k0",
      orientation: { horizontal: true, rtl: true },
      layout: { x: 100, y: 0, width: 120, height: 180 },
    });
  });
});
