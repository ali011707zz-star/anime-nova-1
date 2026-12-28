import {
  computeTvFocusRingMetrics,
  computeTvGridFocusTargets,
  computeTvGridNativeNextFocus,
  computeTvGridScrollPlan,
  computeTvRailNativeNextFocus,
  computeTvRailScrollPlan,
  resolveTvNativeFocusSync,
  shouldAcceptJsTvFocusEvent,
  shouldRenderJsTvFocusRing,
  shouldSkipJsTvListScroll,
} from "./tvNavigationLogic.mjs";
import AsyncStorage from "@react-native-async-storage/async-storage";
import React from "react";
import {
  DeviceEventEmitter,
  Dimensions,
  findNodeHandle,
  Platform,
  Pressable,
  View,
  useWindowDimensions,
} from "react-native";
import type {
  FlatList,
  PressableProps,
  PressableStateCallbackType,
  StyleProp,
  ViewStyle,
} from "react-native";

export type TvModeOverride = "auto" | "on" | "off";

const TV_MODE_OVERRIDE_KEY = "nova-tv-mode-override";
let currentTvOverride: TvModeOverride = "auto";
let hydratedTvOverride = false;
let hardwareDpadDetected = false;
let nativeTvKeyBridgeDetected = false;
let lastNativeFocusTag: number | null = null;
let lastNativeRingAppliedTag: number | null = null;
let lastNativeRingAppliedState: boolean | null = null;
const tvFocusRecoveryListeners = new Set<() => void>();
let cachedHardwareTv: boolean | null = null;
const tvListeners = new Set<() => void>();
let activeClearFocusFn: (() => void) | null = null;
let activeFocusNodeTag: number | null = null;
const tvPressableRegistry = new Map<number, { focus: () => void; blur: () => void }>();

export function getLastNativeTvFocusTag(): number | null {
  return lastNativeFocusTag;
}

export function hasNativeTvKeyBridge(): boolean {
  return nativeTvKeyBridgeDetected;
}

export function claimTvFocus(clearFn: () => void, nodeTag?: number | null) {
  if (activeClearFocusFn && activeClearFocusFn !== clearFn) {
    try {
      activeClearFocusFn();
    } catch {}
  }
  activeClearFocusFn = clearFn;
  activeFocusNodeTag = typeof nodeTag === "number" ? nodeTag : null;
}

export function releaseTvFocus(clearFn: () => void) {
  if (activeClearFocusFn === clearFn) {
    activeClearFocusFn = null;
    activeFocusNodeTag = null;
  }
}

function notifyTvListeners() {
  const flush = () => {
    for (const listener of tvListeners) {
      try {
        listener();
      } catch {}
    }
  };
  if (typeof React.startTransition === "function") {
    React.startTransition(flush);
  } else {
    flush();
  }
}

function ensureTvOverrideHydrated() {
  if (hydratedTvOverride) return;
  hydratedTvOverride = true;
  AsyncStorage.getItem(TV_MODE_OVERRIDE_KEY)
    .then((raw) => {
      if (raw === "on" || raw === "off" || raw === "auto") {
        if (currentTvOverride !== raw) {
          currentTvOverride = raw;
          notifyTvListeners();
        }
      }
    })
    .catch(() => {});
}

ensureTvOverrideHydrated();

if (Platform.OS === "android") {
  try {
    DeviceEventEmitter.addListener("novaTvKeyEvent", (evt: any) => {
      const code = Number(evt?.keyCode ?? 0);
      let changed = false;
      if (!nativeTvKeyBridgeDetected) {
        nativeTvKeyBridgeDetected = true;
        changed = true;
      }
      if (
        !hardwareDpadDetected &&
        (code === 19 || code === 20 || code === 21 || code === 22 || code === 23 || code === 66 || code === 85)
      ) {
        hardwareDpadDetected = true;
        changed = true;
      }
      if (changed) notifyTvListeners();
    });
    DeviceEventEmitter.addListener("novaTvDetected", (evt: any) => {
      if (evt?.isTv && !hardwareDpadDetected) {
        hardwareDpadDetected = true;
        cachedHardwareTv = true;
        notifyTvListeners();
      }
    });
    DeviceEventEmitter.addListener("novaTvFocusChanged", (evt: any) => {
      const nextTag = typeof evt?.viewTag === "number" && evt.viewTag > 0 ? evt.viewTag : null;
      lastNativeFocusTag = nextTag;
      if (typeof evt?.ringApplied === "boolean") {
        lastNativeRingAppliedTag = nextTag;
        lastNativeRingAppliedState = evt.ringApplied;
      }
      const syncDecision = resolveTvNativeFocusSync({
        nextTag,
        activeTag: activeFocusNodeTag,
        lastJsFocusAt: lastAnyTvFocusAt,
        now: Date.now(),
        graceMs: 150,
      });
      if (syncDecision.shouldClearActive && activeClearFocusFn) {
        const fn = activeClearFocusFn;
        activeClearFocusFn = null;
        activeFocusNodeTag = null;
        try {
          fn();
        } catch {}
      }
      if (syncDecision.activateTag !== null) {
        const entry = tvPressableRegistry.get(syncDecision.activateTag);
        if (entry) {
          try {
            entry.focus();
          } catch {}
        }
      }
    });
  } catch {}
}

export function getTvModeOverride(): TvModeOverride {
  ensureTvOverrideHydrated();
  return currentTvOverride;
}

export async function setTvModeOverride(mode: TvModeOverride): Promise<void> {
  currentTvOverride = mode;
  notifyTvListeners();
  try {
    await AsyncStorage.setItem(TV_MODE_OVERRIDE_KEY, mode);
  } catch {}
}

export async function toggleTvMode(): Promise<boolean> {
  const currentlyActive = isTvDevice();
  const nextMode: TvModeOverride = currentlyActive ? "off" : "on";
  await setTvModeOverride(nextMode);
  return !currentlyActive;
}

export function useTvModeOverride(): [TvModeOverride, (mode: TvModeOverride) => Promise<void>] {
  ensureTvOverrideHydrated();
  const [, setTick] = React.useState(0);

  React.useEffect(() => {
    const listener = () => setTick((t) => t + 1);
    tvListeners.add(listener);
    return () => {
      tvListeners.delete(listener);
    };
  }, []);

  return [currentTvOverride, setTvModeOverride];
}

function detectAndroidTvHardware(): boolean {
  if (cachedHardwareTv !== null) return cachedHardwareTv;
  if (Platform.OS !== "android") {
    cachedHardwareTv = false;
    return false;
  }
  const nativePlatform = Platform as typeof Platform & {
    isTV?: boolean;
    constants?: {
      uiMode?: string;
      Model?: string;
      Brand?: string;
      Manufacturer?: string;
      fingerprint?: string;
    };
  };
  const uiMode = String(nativePlatform.constants?.uiMode ?? "").toLowerCase();
  if (nativePlatform.isTV === true || uiMode === "tv" || uiMode === "television") {
    cachedHardwareTv = true;
    return true;
  }

  const deviceInfo = [
    nativePlatform.constants?.Model,
    nativePlatform.constants?.Brand,
    nativePlatform.constants?.Manufacturer,
    nativePlatform.constants?.fingerprint,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  cachedHardwareTv = /\b(aft[a-z0-9]*|shield|mibox|mi\s*box|mitv|chromecast|bravia|android\s*tv|google\s*tv|smart\s*tv|tv\s*box|mecool|h96|x96|tx3|t95|tanix|beelink|ugoos|tcl|hisense|skyworth|haier|toshiba|changhong|coocaa|konka|onn\.?\s*tv)\b/i.test(
    deviceInfo,
  );
  return cachedHardwareTv;
}

/**
 * Detects Android TV, Google TV, Fire TV, and Android TV boxes without ever
 * misclassifying iPads or Android tablets based on screen dimensions.
 */
export function isTvDevice(_width?: number, _height?: number): boolean {
  ensureTvOverrideHydrated();
  if (currentTvOverride === "on") return true;
  if (currentTvOverride === "off") return false;
  if (Platform.OS !== "android") return false;
  if (hardwareDpadDetected) return true;
  return detectAndroidTvHardware();
}

/**
 * True when Android MainActivity's native GPU foreground focus ring is actively
 * drawing the single yellow TV focus outline. When active, JS must NOT draw a
 * second yellow border or double-scroll horizontal rails.
 */
export function isNativeTvRingActive(): boolean {
  ensureTvOverrideHydrated();
  if (Platform.OS !== "android") return false;
  if (currentTvOverride === "off") return false;
  return hardwareDpadDetected || detectAndroidTvHardware();
}

function subscribeTvStore(listener: () => void): () => void {
  tvListeners.add(listener);
  return () => {
    tvListeners.delete(listener);
  };
}

let lastAnyTvFocusAt = 0;

function getTvCombinedSnapshot(): number {
  const tvBit = isTvDevice() ? 1 : 0;
  const ringBit = isNativeTvRingActive() ? 2 : 0;
  const keyBridgeBit = nativeTvKeyBridgeDetected ? 4 : 0;
  return tvBit | ringBit | keyBridgeBit;
}

let activeFullScreenOverlay = false;
const overlayListeners = new Set<() => void>();

export function setTvFullScreenOverlayActive(active: boolean) {
  if (activeFullScreenOverlay === active) return;
  activeFullScreenOverlay = active;
  for (const fn of overlayListeners) {
    try { fn(); } catch {}
  }
}

export function useTvFullScreenOverlay(): boolean {
  const [active, setActive] = React.useState<boolean>(() => activeFullScreenOverlay);
  React.useEffect(() => {
    const sync = () => setActive(activeFullScreenOverlay);
    sync();
    overlayListeners.add(sync);
    return () => {
      overlayListeners.delete(sync);
    };
  }, []);
  return active;
}

let activeThemeIsWhite = false;

export function setActiveThemeIsWhite(isWhite: boolean) {
  activeThemeIsWhite = isWhite;
}

try {
  AsyncStorage.getItem("nova-theme")
    .then((val) => {
      if (val === "white" || val === "light") {
        activeThemeIsWhite = true;
      }
    })
    .catch(() => {});
} catch {}

/**
 * Clean, sleek TV focus ring that preserves the element's own borderRadius
 * and background color without triggering Android elevation shadow artifacts.
 */
export function requestTvFocusRecovery(delayMs = 95) {
  if (Platform.OS !== "android" || !isTvDevice()) return;
  setTimeout(() => {
    for (const fn of tvFocusRecoveryListeners) {
      try {
        fn();
      } catch {}
    }
  }, Math.max(20, delayMs));
}

export function tvFocusStyle(focused: boolean, isWhite?: boolean, forceJsRing = false): ViewStyle {
  if (!focused) return {};
  if (!forceJsRing && isNativeTvRingActive()) return {};
  const white = typeof isWhite === "boolean" ? isWhite : activeThemeIsWhite;
  const metrics = computeTvFocusRingMetrics({ isWhite: white });
  return {
    borderColor: metrics.borderColor,
    borderWidth: metrics.borderWidth,
    transform: [{ scale: metrics.scale }],
    // No shadow/elevation: on weak TV boxes the glow repaint on every
    // focus move is a visible remote lag. Border + light scale only.
    zIndex: 12,
  };
}

export const TV_FOCUS_VIEWABILITY_CONFIG = {
  itemVisiblePercentThreshold: 85,
};

/**
 * Scroll a virtualized list smoothly ONLY when D-pad focus moves to an item
 * that is partially or fully off-screen. Keeping already-visible items fixed
 * prevents horizontal row drift when moving vertically across poster rows on TV.
 */
export function useTvListFocusScroll<T>(
  listRef: React.RefObject<FlatList<T> | null>,
  viewPosition = 0.35,
  options?: { columns?: number },
) {
  const gridColumns = Math.floor(Number(options?.columns ?? 0));
  const rafRef = React.useRef<number | null>(null);
  const gridScrollTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastScrollAtRef = React.useRef<number>(0);
  const lastIndexRef = React.useRef<number>(-1);
  const viewableSetRef = React.useRef<Set<number>>(new Set());
  const minViewableRef = React.useRef<number>(0);
  const maxViewableRef = React.useRef<number>(4);

  const onViewableItemsChanged = React.useRef(
    ({ viewableItems }: { viewableItems: Array<{ index: number | null; isViewable?: boolean }> }) => {
      const next = new Set<number>();
      let minIdx = Number.POSITIVE_INFINITY;
      let maxIdx = -1;
      for (const item of viewableItems) {
        if (typeof item.index === "number" && item.index >= 0) {
          next.add(item.index);
          if (item.index < minIdx) minIdx = item.index;
          if (item.index > maxIdx) maxIdx = item.index;
        }
      }
      if (next.size > 0) {
        viewableSetRef.current = next;
        minViewableRef.current = minIdx;
        maxViewableRef.current = maxIdx;
      }
    },
  ).current;

  React.useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
      if (gridScrollTimerRef.current) clearTimeout(gridScrollTimerRef.current);
    };
  }, []);

  const scrollToFocusedIndex = React.useCallback((index: number) => {
    if (!listRef?.current || typeof index !== "number" || index < 0) return;

    const prevIndex = lastIndexRef.current;
    lastIndexRef.current = index;

    if (
      shouldSkipJsTvListScroll({
        platformOs: Platform.OS,
        nativeKeyBridge: nativeTvKeyBridgeDetected,
        nativeRingActive: isNativeTvRingActive(),
      })
    ) {
      return;
    }

    if (gridColumns > 1) {
      // Multi-column grid: FlatList scrollToIndex takes a ROW index, and a
      // left/right move inside one row must never scroll vertically.
      // Debounced so an intermediate wrong native focus (corrected by
      // useTvGridFocus) is superseded by the real target before scrolling.
      if (gridScrollTimerRef.current) clearTimeout(gridScrollTimerRef.current);
      const plan = computeTvGridScrollPlan({
        index,
        prevIndex,
        columns: gridColumns,
        viewableIndices: viewableSetRef.current,
      });
      if (!plan.shouldScroll) return;
      gridScrollTimerRef.current = setTimeout(() => {
        gridScrollTimerRef.current = null;
        if (!listRef?.current || lastIndexRef.current !== index) return;
        try {
          listRef.current.scrollToIndex({
            index: plan.row,
            animated: true,
            viewPosition: plan.viewPosition,
          });
        } catch {
          try {
            listRef.current.scrollToOffset({
              offset: Math.max(0, plan.row * 300),
              animated: true,
            });
          } catch {}
        }
      }, 80);
      return;
    }
    // No same-index early return: after a data refresh or tab switch the
    // same index can be re-focused while clipped at an edge, and the plan
    // below already no-ops for safely interior items.

    const plan = computeTvRailScrollPlan({
      index,
      prevIndex,
      viewableIndices: viewableSetRef.current,
      minViewable: minViewableRef.current,
      maxViewable: maxViewableRef.current,
      defaultViewPosition: viewPosition,
    });
    if (!plan.shouldScroll) return;

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
    }

    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      if (!listRef?.current) return;
      // Rapid D-pad presses: jump straight to the latest target instead of
      // stacking scroll animations, which feels like remote lag on TV.
      const now = Date.now();
      const animated = now - lastScrollAtRef.current > 220;
      lastScrollAtRef.current = now;
      try {
        listRef.current.scrollToIndex({
          index,
          animated,
          viewPosition: plan.viewPosition,
        });
      } catch {
        try {
          listRef.current.scrollToOffset({
            offset: Math.max(0, index * 165),
            animated,
          });
        } catch {}
      }
    });
  }, [listRef, viewPosition, gridColumns]);

  return {
    onViewableItemsChanged,
    viewabilityConfig: TV_FOCUS_VIEWABILITY_CONFIG,
    scrollToFocusedIndex,
  };
}

type TvPressableState = PressableStateCallbackType & { focused: boolean };

type TvPressableProps = Omit<PressableProps, "style"> & {
  style?: StyleProp<ViewStyle> | ((state: TvPressableState) => StyleProp<ViewStyle>);
  nativeFocusOnly?: boolean;
  onKeyDown?: (event: any) => void;
  nextFocusUp?: number;
  nextFocusDown?: number;
  nextFocusLeft?: number;
  nextFocusRight?: number;
};

export const TvPressable = React.forwardRef<View, TvPressableProps>(function TvPressable(
  {
    style,
    children,
    nativeFocusOnly: _nativeFocusOnly = false,
    hasTVPreferredFocus = false,
    focusable,
    onFocus,
    onBlur,
    ...props
  }: TvPressableProps,
  ref: React.ForwardedRef<View>,
) {
  const tvFlags = React.useSyncExternalStore(subscribeTvStore, getTvCombinedSnapshot, getTvCombinedSnapshot);
  const tv = (tvFlags & 1) !== 0;
  const nativeRing = (tvFlags & 2) !== 0;
  // Always track JS focus on TV, even for nativeFocusOnly cards: the native
  // foreground ring does not attach on every view (overflow-hidden poster
  // cards, some TV boxes), and without JS state there is no fallback ring
  // at all, so the cursor simply disappears. nativeFocusOnly now only
  // means "prefer the native ring", never "no visible ring".
  const needsJsFocusState = tv;
  const [focused, setFocused] = React.useState<boolean>(false);
  const innerRef = React.useRef<View | null>(null);
  const nodeTagRef = React.useRef<number | null>(null);
  const focusedRef = React.useRef(false);
  const mountedAtRef = React.useRef<number>(Date.now());

  const clearSelfFocus = React.useCallback(() => {
    focusedRef.current = false;
    setFocused((prev) => (prev ? false : prev));
  }, []);

  const activateSelfFocus = React.useCallback(() => {
    if (focusedRef.current) return;
    focusedRef.current = true;
    lastAnyTvFocusAt = Date.now();
    if (nodeTagRef.current === null && innerRef.current) {
      try {
        nodeTagRef.current = findNodeHandle(innerRef.current);
      } catch {}
    }
    claimTvFocus(clearSelfFocus, nodeTagRef.current);
    setFocused((prev) => (prev ? prev : true));
  }, [clearSelfFocus]);

  const registerNodeTag = React.useCallback(
    (node: View | null) => {
      const prevTag = nodeTagRef.current;
      if (prevTag !== null) {
        const existing = tvPressableRegistry.get(prevTag);
        if (existing && existing.blur === clearSelfFocus) {
          tvPressableRegistry.delete(prevTag);
        }
        nodeTagRef.current = null;
      }
      if (!tv || !node) return;
      try {
        const handle = findNodeHandle(node);
        if (typeof handle === "number" && handle > 0) {
          nodeTagRef.current = handle;
          tvPressableRegistry.set(handle, {
            focus: activateSelfFocus,
            blur: clearSelfFocus,
          });
          if (lastNativeFocusTag === handle && !focusedRef.current) {
            activateSelfFocus();
          }
        }
      } catch {}
    },
    [tv, activateSelfFocus, clearSelfFocus],
  );

  const setCombinedRef = React.useCallback(
    (node: View | null) => {
      if (innerRef.current !== node) {
        innerRef.current = node;
        registerNodeTag(node);
      }
      if (typeof ref === "function") {
        ref(node);
      } else if (ref) {
        (ref as React.MutableRefObject<View | null>).current = node;
      }
    },
    [ref, registerNodeTag],
  );

  React.useEffect(() => {
    if (tv && innerRef.current && nodeTagRef.current === null) {
      registerNodeTag(innerRef.current);
    }
    return () => {
      if (nodeTagRef.current !== null) {
        const existing = tvPressableRegistry.get(nodeTagRef.current);
        if (existing && existing.blur === clearSelfFocus) {
          tvPressableRegistry.delete(nodeTagRef.current);
        }
        nodeTagRef.current = null;
      }
      releaseTvFocus(clearSelfFocus);
    };
  }, [tv, clearSelfFocus, registerNodeTag]);

  const isDisabled = Boolean(props.disabled);

  React.useEffect(() => {
    if (!tv || !hasTVPreferredFocus || isDisabled) return;
    const tryFocus = (force = false) => {
      if (focusedRef.current) return;
      if (!force && lastAnyTvFocusAt > mountedAtRef.current) return;
      try {
        (innerRef.current as any)?.focus?.();
      } catch {}
    };
    const t1 = setTimeout(() => tryFocus(false), 35);
    const t2 = setTimeout(() => tryFocus(false), 150);
    const recover = () => {
      if (!activeFocusNodeTag && !focusedRef.current) {
        tryFocus(true);
      }
    };
    tvFocusRecoveryListeners.add(recover);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      tvFocusRecoveryListeners.delete(recover);
    };
  }, [tv, hasTVPreferredFocus, isDisabled]);

  const hasTouchHandler = Boolean(
    props.onPress || props.onLongPress || props.onPressIn || props.onPressOut
  );

  // On phones/tablets, non-interactive TV D-Pad wrappers must render as plain View
  // so they never intercept ScrollView swipes or flash opacity on touch.
  if (!tv && !hasTouchHandler) {
    const resolvedStyle =
      typeof style === "function"
        ? style({ pressed: false, hovered: false, focused: false } as any)
        : style;
    const resolvedChildren =
      typeof children === "function"
        ? (children as any)({ pressed: false, hovered: false, focused: false })
        : children;
    return (
      <View
        ref={setCombinedRef}
        style={resolvedStyle as any}
        testID={props.testID}
        accessibilityLabel={props.accessibilityLabel}
        pointerEvents={(props as any).pointerEvents}
      >
        {resolvedChildren}
      </View>
    );
  }

  return (
    <Pressable
      ref={setCombinedRef}
      {...props}
      testID={tv && hasTVPreferredFocus && !isDisabled && !props.testID ? "nova-tv-preferred-focus" : props.testID}
      unstable_pressDelay={tv ? 0 : (props.unstable_pressDelay ?? 95)}
      focusable={tv ? (isDisabled ? false : focusable !== false) : focusable}
      hasTVPreferredFocus={tv && !isDisabled && hasTVPreferredFocus}
      hitSlop={tv ? (props.hitSlop ?? 8) : props.hitSlop}
      pressRetentionOffset={tv ? (props.pressRetentionOffset ?? 12) : props.pressRetentionOffset}
      android_disableSound={false}
      android_ripple={tv ? null : props.android_ripple}
      onFocus={(event: any) => {
        if (nodeTagRef.current === null && innerRef.current) {
          registerNodeTag(innerRef.current);
        }
        if (
          tv &&
          !shouldAcceptJsTvFocusEvent({
            viewTag: nodeTagRef.current,
            lastNativeFocusTag,
            nativeRingActive: nativeRing,
          })
        ) {
          return;
        }
        focusedRef.current = true;
        lastAnyTvFocusAt = Date.now();
        if (needsJsFocusState) {
          claimTvFocus(clearSelfFocus, nodeTagRef.current);
          setFocused(true);
        }
        onFocus?.(event);
      }}
      onBlur={(event: any) => {
        focusedRef.current = false;
        if (needsJsFocusState) {
          releaseTvFocus(clearSelfFocus);
          setFocused(false);
        }
        onBlur?.(event);
      }}
      style={(state: PressableStateCallbackType) => {
        if (!tv) {
          const baseStyle = typeof style === "function" ? style({ ...state, focused: false } as any) : style;
          return state.pressed ? [baseStyle, { opacity: 0.85 }] : baseStyle;
        }
        // Strictly use tracked focus state (never stale RN state.focused) to prevent duplicate rings
        const isFocused = needsJsFocusState ? focused : false;
        const baseStyle = typeof style === "function" ? style({ ...state, focused: isFocused }) : style;
        const nativeAppliedForSelf =
          lastNativeRingAppliedTag === null ||
          nodeTagRef.current === null ||
          lastNativeRingAppliedTag !== nodeTagRef.current
            ? true
            : lastNativeRingAppliedState !== false;
        const renderJsRing = shouldRenderJsTvFocusRing({
          tvMode: tv,
          nativeRing,
          focused: isFocused,
          nativeRingAppliedForView: nativeAppliedForSelf,
        });
        if (nativeRing && !renderJsRing) {
          // Native foreground ring is the single source of truth on Android 6+ TV:
          // never draw a competing JS yellow border that causes split/double cursors.
          return [
            baseStyle,
            state.pressed && { opacity: 0.85 },
          ];
        }
        return [
          { borderWidth: 1.5, borderColor: "transparent" },
          baseStyle,
          renderJsRing && tvFocusStyle(true, undefined, true),
          state.pressed && { opacity: 0.85 },
        ];
      }}
    >
      {typeof children === "function"
        ? (state: PressableStateCallbackType) =>
            (children as any)({
              ...state,
              focused: tv ? focused : false,
            })
        : children}
    </Pressable>
  );
});

export function TvFocusGuideView({
  autoFocus: _autoFocus,
  ...props
}: React.ComponentProps<typeof View> & { autoFocus?: boolean }) {
  return <View {...props} />;
}

export type TvGridFocusProps = {
  ref: (node: View | null) => void;
  onLayout: () => void;
  nextFocusRight?: number;
  nextFocusLeft?: number;
  nextFocusUp?: number;
  nextFocusDown?: number;
};

/**
 * Explicit D-pad wiring for one poster grid. Each card spreads the returned
 * props onto its TvPressable; neighbours are addressed by native node handle
 * so left/right stay inside the row instead of falling through to Android's
 * generic FocusFinder (which drops to the row below in vertical FlatLists).
 * Handles are collected from mounted cards only, so virtualization is safe:
 * an unmounted vertical neighbour leaves that direction to native search,
 * while horizontal neighbours (same row, always mounted together) and both
 * horizontal edges are always explicit.
 */
export function useTvGridFocus(enabled: boolean) {
  const nodesRef = React.useRef(new Map<number, View>());
  const callbacksRef = React.useRef(new Map<number, (node: View | null) => void>());
  const syncTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [handles, setHandles] = React.useState<Record<number, number>>({});
  const [revision, setRevision] = React.useState(0);
  const metaRef = React.useRef({ count: 0, columns: 0, rtl: true });

  const sync = React.useCallback(() => {
    if (!enabled) return;
    if (syncTimerRef.current) return;
    syncTimerRef.current = setTimeout(() => {
      syncTimerRef.current = null;
      const { count, columns, rtl } = metaRef.current;
      // Prune stale indices beyond current data count (e.g. after filter/tab switch)
      if (count > 0) {
        for (const idx of Array.from(nodesRef.current.keys())) {
          if (idx >= count) nodesRef.current.delete(idx);
        }
      }
      const next: Record<number, number> = {};
      nodesRef.current.forEach((node, index) => {
        try {
          const handle = findNodeHandle(node);
          if (typeof handle === "number" && handle > 0) {
            next[index] = handle;
          }
        } catch {}
      });
      // Directly push native Android nextFocus* IDs onto every mounted ReactViewGroup
      // so FlatList (PureComponent) virtualization never leaves stale View.NO_ID pointers.
      if (Platform.OS === "android" && count > 0 && columns > 0) {
        nodesRef.current.forEach((node, index) => {
          if (index >= count) return;
          const nativeTargets = computeTvGridNativeNextFocus({
            index,
            count,
            columns,
            handles: next,
            rtl,
          });
          try {
            (node as any).setNativeProps?.(nativeTargets);
          } catch {}
        });
      }
      setHandles((prev) => {
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(next);
        if (prevKeys.length === nextKeys.length && nextKeys.every((k) => prev[Number(k)] === next[Number(k)])) {
          return prev;
        }
        setRevision((r) => r + 1);
        return next;
      });
    }, 0);
  }, [enabled]);

  React.useEffect(() => () => {
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
  }, []);

  const register = React.useCallback((index: number) => {
    let cb = callbacksRef.current.get(index);
    if (!cb) {
      cb = (node: View | null) => {
        if (node) nodesRef.current.set(index, node);
        else nodesRef.current.delete(index);
        sync();
      };
      callbacksRef.current.set(index, cb);
    }
    return cb;
  }, [sync]);

  const getProps = React.useCallback((index: number, count: number, columns: number, rtl = true): TvGridFocusProps => {
    const prevMeta = metaRef.current;
    if (prevMeta.count !== count || prevMeta.columns !== columns || prevMeta.rtl !== rtl) {
      metaRef.current = { count, columns, rtl };
      if (enabled) sync();
    }
    const nativeTargets = computeTvGridNativeNextFocus({ index, count, columns, handles, rtl });
    return {
      ref: register(index),
      onLayout: sync,
      nextFocusRight: enabled && nativeTargets.nextFocusRight > 0 ? nativeTargets.nextFocusRight : undefined,
      nextFocusLeft: enabled && nativeTargets.nextFocusLeft > 0 ? nativeTargets.nextFocusLeft : undefined,
      nextFocusUp: enabled && nativeTargets.nextFocusUp > 0 ? nativeTargets.nextFocusUp : undefined,
      nextFocusDown: enabled && nativeTargets.nextFocusDown > 0 ? nativeTargets.nextFocusDown : undefined,
    };
  }, [enabled, handles, register, sync]);

  return { getProps, revision };
}

export type TvHorizontalRailFocusProps = {
  ref: (node: View | null) => void;
  onLayout: () => void;
  nextFocusRight?: number;
  nextFocusLeft?: number;
};

/**
 * Explicit horizontal D-pad wiring for a single-row TV rail, tab bar, or
 * header action strip. Locks Left/Right to adjacent mounted views (clamping
 * at row edges) via direct Android setNativeProps while leaving Up/Down free
 * for vertical section navigation.
 */
export function useTvHorizontalRailFocus(enabled: boolean) {
  const nodesRef = React.useRef(new Map<number, View>());
  const callbacksRef = React.useRef(new Map<number, (node: View | null) => void>());
  const syncTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [handles, setHandles] = React.useState<Record<number, number>>({});
  const [revision, setRevision] = React.useState(0);
  const metaRef = React.useRef({ count: 0, rtl: true });

  const sync = React.useCallback(() => {
    if (!enabled) return;
    if (syncTimerRef.current) return;
    syncTimerRef.current = setTimeout(() => {
      syncTimerRef.current = null;
      const { count, rtl } = metaRef.current;
      if (count > 0) {
        for (const idx of Array.from(nodesRef.current.keys())) {
          if (idx >= count) nodesRef.current.delete(idx);
        }
      }
      const next: Record<number, number> = {};
      nodesRef.current.forEach((node, index) => {
        try {
          const handle = findNodeHandle(node);
          if (typeof handle === "number" && handle > 0) {
            next[index] = handle;
          }
        } catch {}
      });
      if (Platform.OS === "android" && count > 0) {
        nodesRef.current.forEach((node, index) => {
          if (index >= count) return;
          const nativeTargets = computeTvRailNativeNextFocus({
            index,
            count,
            handles: next,
            rtl,
          });
          try {
            (node as any).setNativeProps?.(nativeTargets);
          } catch {}
        });
      }
      setHandles((prev) => {
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(next);
        if (prevKeys.length === nextKeys.length && nextKeys.every((k) => prev[Number(k)] === next[Number(k)])) {
          return prev;
        }
        setRevision((r) => r + 1);
        return next;
      });
    }, 0);
  }, [enabled]);

  React.useEffect(() => () => {
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
  }, []);

  const register = React.useCallback((index: number) => {
    let cb = callbacksRef.current.get(index);
    if (!cb) {
      cb = (node: View | null) => {
        if (node) nodesRef.current.set(index, node);
        else nodesRef.current.delete(index);
        sync();
      };
      callbacksRef.current.set(index, cb);
    }
    return cb;
  }, [sync]);

  const getProps = React.useCallback((index: number, count: number, rtl = true): TvHorizontalRailFocusProps => {
    const prevMeta = metaRef.current;
    if (prevMeta.count !== count || prevMeta.rtl !== rtl) {
      metaRef.current = { count, rtl };
      if (enabled) sync();
    }
    const nativeTargets = computeTvRailNativeNextFocus({ index, count, handles, rtl });
    return {
      ref: register(index),
      onLayout: sync,
      nextFocusRight: enabled && nativeTargets.nextFocusRight > 0 ? nativeTargets.nextFocusRight : undefined,
      nextFocusLeft: enabled && nativeTargets.nextFocusLeft > 0 ? nativeTargets.nextFocusLeft : undefined,
    };
  }, [enabled, handles, register, sync]);

  return { getProps, revision };
}

export function tvLayout(width: number, height: number) {
  const tv = isTvDevice(width, height);
  const wide = width >= 700;
  const hPad = tv && wide ? 32 : wide ? 24 : 16;
  return {
    tv,
    contentWidth: tv && wide ? Math.min(Math.max(width - 64, 0), 1440) : width,
    horizontalPadding: hPad,
    controlHeight: tv && wide ? 48 : 42,
    textScale: tv && wide ? 1.1 : 1,
    sectionGap: tv && wide ? 24 : 20,
  };
}

export function tvScale(tv: boolean, phone: number, television: number) {
  return tv ? television : phone;
}

export function getDeviceScale(width?: number, height?: number) {
  const window = Dimensions.get("window");
  const w = width ?? window.width ?? 390;
  const h = height ?? window.height ?? 800;
  const shortEdge = Math.min(w, h);
  if (shortEdge >= 600) {
    return Math.min(1.15, Math.max(1.05, shortEdge / 560));
  }
  return Math.max(0.84, Math.min(1.02, shortEdge / 412));
}

export function scaleByDevice(baseValue: number, width?: number, height?: number) {
  const factor = getDeviceScale(width, height);
  return Math.round(baseValue * factor * 10) / 10;
}

export function responsiveScale(
  phoneValue: number,
  width: number,
  tv: boolean,
  tvValue?: number,
) {
  if (!tv || width < 600) {
    const factor = getDeviceScale(width);
    return Math.round(phoneValue * factor);
  }
  const tvScaleFactor = Math.max(1.06, Math.min(1.24, width / 960));
  if (tvValue !== undefined) {
    const cappedTvValue = Math.min(tvValue, Math.round(phoneValue * 1.28));
    return Math.round(Math.min(cappedTvValue, phoneValue * tvScaleFactor));
  }
  return Math.round(phoneValue * tvScaleFactor);
}

export function useTvMetrics() {
  const [overrideMode] = useTvModeOverride();
  const { width, height } = useWindowDimensions();
  const tv = overrideMode === "on" ? true : overrideMode === "off" ? false : isTvDevice(width, height);
  const hasNativeKeyBridge = nativeTvKeyBridgeDetected;
  const isTablet = !tv && Math.min(width, height) >= 600;
  const deviceScale = React.useMemo(() => getDeviceScale(width, height), [width, height]);
  const size = React.useCallback(
    (phoneValue: number, tvValue?: number) => responsiveScale(phoneValue, width, tv, tvValue),
    [width, tv],
  );

  return React.useMemo(
    () => ({
      width,
      height,
      tv,
      isTv: tv,
      hasNativeKeyBridge,
      isTablet,
      deviceScale,
      size,
      horizontalPadding: size(16, 28),
      controlTarget: size(40, 48),
    }),
    [width, height, tv, hasNativeKeyBridge, isTablet, deviceScale, size],
  );
}

export const tvReadable = {
  title: { fontSize: 24, lineHeight: 32 },
  body: { fontSize: 16, lineHeight: 24 },
  small: { fontSize: 14, lineHeight: 20 },
  button: { minHeight: 50, paddingHorizontal: 20, paddingVertical: 12 },
};

export function usePhoneScale(): number {
  const { deviceScale } = useTvMetrics();
  return deviceScale;
}
