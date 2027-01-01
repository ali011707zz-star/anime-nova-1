const MAX_PENDING_CELL_LAYOUTS = 64;

/**
 * Patches React Native ListMetricsAggregator.prototype so horizontal RTL
 * FlatList/VirtualizedList instances never throw:
 *   "Invariant Violation: ListMetricsAggregator must be notified of list content
 *    layout before resolving offsets"
 * when a cell onLayout fires on Android before ScrollView onContentSizeChange.
 *
 * Early RTL cell layouts are buffered per cellKey and replayed automatically
 * as soon as notifyListContentLayout delivers the content length.
 */
export function patchListMetricsAggregatorPrototype(proto) {
  if (!proto || typeof proto !== "object") return false;
  if (proto.__novaListMetricsPatched) return true;
  if (
    typeof proto.notifyCellLayout !== "function" ||
    typeof proto.notifyListContentLayout !== "function" ||
    typeof proto.flowRelativeOffset !== "function"
  ) {
    return false;
  }

  const origNotifyCellLayout = proto.notifyCellLayout;
  const origNotifyListContentLayout = proto.notifyListContentLayout;
  const origFlowRelativeOffset = proto.flowRelativeOffset;
  const origCartesianOffset = proto.cartesianOffset;

  proto.notifyCellLayout = function patchedNotifyCellLayout(args) {
    const orientation = args?.orientation;
    if (
      orientation &&
      orientation.horizontal &&
      orientation.rtl &&
      this._contentLength == null
    ) {
      if (typeof this._invalidateIfOrientationChanged === "function") {
        this._invalidateIfOrientationChanged(orientation);
      }
      if (!this._novaPendingLayouts) {
        this._novaPendingLayouts = new Map();
      }
      const key = String(args.cellKey ?? args.cellIndex ?? "");
      if (
        this._novaPendingLayouts.size >= MAX_PENDING_CELL_LAYOUTS &&
        !this._novaPendingLayouts.has(key)
      ) {
        const oldestKey = this._novaPendingLayouts.keys().next().value;
        if (oldestKey !== undefined) this._novaPendingLayouts.delete(oldestKey);
      }
      this._novaPendingLayouts.set(key, args);
      return false;
    }
    return origNotifyCellLayout.call(this, args);
  };

  proto.notifyListContentLayout = function patchedNotifyListContentLayout(args) {
    const res = origNotifyListContentLayout.call(this, args);
    if (
      this._contentLength != null &&
      this._novaPendingLayouts &&
      this._novaPendingLayouts.size > 0
    ) {
      const pending = Array.from(this._novaPendingLayouts.values());
      this._novaPendingLayouts.clear();
      for (const item of pending) {
        try {
          origNotifyCellLayout.call(this, item);
        } catch {
          // Never re-throw from deferred replay
        }
      }
    }
    return res;
  };

  proto.flowRelativeOffset = function patchedFlowRelativeOffset(
    layout,
    referenceContentLength,
  ) {
    if (
      this._orientation &&
      this._orientation.horizontal &&
      this._orientation.rtl
    ) {
      const contentLength = referenceContentLength ?? this._contentLength;
      if (contentLength == null) {
        return typeof this._selectOffset === "function"
          ? this._selectOffset(layout)
          : Number(layout?.x ?? 0);
      }
    }
    return origFlowRelativeOffset.call(this, layout, referenceContentLength);
  };

  if (typeof origCartesianOffset === "function") {
    proto.cartesianOffset = function patchedCartesianOffset(flowRelativeOffset) {
      if (
        this._orientation &&
        this._orientation.horizontal &&
        this._orientation.rtl &&
        this._contentLength == null
      ) {
        return flowRelativeOffset;
      }
      return origCartesianOffset.call(this, flowRelativeOffset);
    };
  }

  proto.__novaListMetricsPatched = true;
  return true;
}

/**
 * Installs an idempotent hook on VirtualizedList.prototype.render so that on
 * the very first FlatList / VirtualizedList / SectionList render, the shared
 * ListMetricsAggregator.prototype is patched before any cell onLayout can fire.
 */
export function installVirtualizedListMetricsGuard(VirtualizedListClass) {
  const vlProto = VirtualizedListClass?.prototype;
  if (!vlProto || typeof vlProto.render !== "function") return false;
  if (vlProto.__novaRenderMetricsGuardInstalled) return true;

  let metricsProtoPatched = false;
  const origRender = vlProto.render;
  vlProto.render = function guardedRender(...args) {
    if (!metricsProtoPatched && this && this._listMetrics) {
      try {
        metricsProtoPatched = patchListMetricsAggregatorPrototype(
          Object.getPrototypeOf(this._listMetrics),
        );
      } catch {
        // Ignore and continue rendering normally
      }
    }
    return origRender.apply(this, args);
  };

  vlProto.__novaRenderMetricsGuardInstalled = true;
  return true;
}
