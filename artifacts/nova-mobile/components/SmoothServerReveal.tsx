import React, { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  I18nManager,
  LayoutAnimation,
  Platform,
  StyleSheet,
  Text,
  UIManager,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useColors } from "@/hooks/useColors";
import {
  computeServerStaggerDelay,
  shouldAnimateServerLayout,
} from "@/utils/serverSmoothLogic.mjs";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

let layoutAnimEnabled = false;
function ensureLayoutAnimReady(): void {
  if (layoutAnimEnabled) return;
  layoutAnimEnabled = true;
  if (
    Platform.OS === "android" &&
    typeof UIManager.setLayoutAnimationEnabledExperimental === "function" &&
    !(globalThis as any)?.nativeFabricUIManager
  ) {
    try {
      UIManager.setLayoutAnimationEnabledExperimental(true);
    } catch {}
  }
}

export function triggerSmoothServerLayout(): void {
  if (Platform.OS === "web") return;
  ensureLayoutAnimReady();
  try {
    LayoutAnimation.configureNext({
      duration: 210,
      create: {
        type: LayoutAnimation.Types.easeInEaseOut,
        property: LayoutAnimation.Properties.opacity,
      },
      update: {
        type: LayoutAnimation.Types.easeInEaseOut,
      },
    });
  } catch {}
}

/**
 * Automatically triggers a gentle throttled layout transition whenever
 * the total count of discovered servers grows.
 */
export function useSmoothServerListLayout(serverCount: number, enabled = true): void {
  const prevCountRef = useRef(serverCount);
  const lastAnimTsRef = useRef(0);

  useEffect(() => {
    const prev = prevCountRef.current;
    prevCountRef.current = serverCount;
    if (!enabled) return;
    const now = Date.now();
    if (shouldAnimateServerLayout(prev, serverCount, lastAnimTsRef.current, now, 240)) {
      lastAnimTsRef.current = now;
      triggerSmoothServerLayout();
    }
  }, [serverCount, enabled]);
}

function SmoothServerGroupAnimated({
  children,
  index = 0,
  style,
}: {
  children: React.ReactNode;
  index?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const initialIndexRef = useRef(index);
  const opacity = useRef(new Animated.Value(0.45)).current;
  const translateY = useRef(new Animated.Value(4)).current;

  useEffect(() => {
    const delay = computeServerStaggerDelay(initialIndexRef.current, { stepMs: 24, maxStaggerItems: 4 });
    const anim = Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: 165,
        delay,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration: 175,
        delay,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]);
    const guard = setTimeout(() => {
      opacity.setValue(1);
      translateY.setValue(0);
    }, delay + 240);
    anim.start(({ finished }) => {
      if (finished) {
        opacity.setValue(1);
        translateY.setValue(0);
      }
    });
    return () => {
      clearTimeout(guard);
      anim.stop();
      opacity.setValue(1);
      translateY.setValue(0);
    };
  }, [opacity, translateY]);

  return (
    <Animated.View style={[style, { opacity, transform: [{ translateY }] }]}>
      {children}
    </Animated.View>
  );
}

export function SmoothServerGroup({
  children,
  index = 0,
  tvMode = false,
  animate = true,
  style,
}: {
  children: React.ReactNode;
  index?: number;
  tvMode?: boolean;
  animate?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  if (!animate || tvMode) {
    return <View style={style}>{children}</View>;
  }
  return (
    <SmoothServerGroupAnimated index={index} style={style}>
      {children}
    </SmoothServerGroupAnimated>
  );
}

function SmoothServerRowAnimated({
  children,
  index = 0,
  style,
}: {
  children: React.ReactNode;
  index?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const initialIndexRef = useRef(index);
  const opacity = useRef(new Animated.Value(0.45)).current;
  const translateY = useRef(new Animated.Value(4)).current;

  useEffect(() => {
    const delay = computeServerStaggerDelay(initialIndexRef.current, { stepMs: 18, maxStaggerItems: 5 });
    const anim = Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: 150,
        delay,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration: 160,
        delay,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]);
    const guard = setTimeout(() => {
      opacity.setValue(1);
      translateY.setValue(0);
    }, delay + 220);
    anim.start(({ finished }) => {
      if (finished) {
        opacity.setValue(1);
        translateY.setValue(0);
      }
    });
    return () => {
      clearTimeout(guard);
      anim.stop();
      opacity.setValue(1);
      translateY.setValue(0);
    };
  }, [opacity, translateY]);

  return (
    <Animated.View style={[style, { opacity, transform: [{ translateY }] }]}>
      {children}
    </Animated.View>
  );
}

export function SmoothServerRow({
  children,
  index = 0,
  tvMode = false,
  animate = true,
  style,
}: {
  children: React.ReactNode;
  index?: number;
  tvMode?: boolean;
  animate?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  if (!animate || tvMode) {
    return <View style={style}>{children}</View>;
  }
  return (
    <SmoothServerRowAnimated index={index} style={style}>
      {children}
    </SmoothServerRowAnimated>
  );
}

export function ServerSkeletonList({
  rows = 3,
  label = "جارٍ تجهيز أسرع السيرفرات…",
  compact = false,
}: {
  rows?: number;
  label?: string;
  compact?: boolean;
}) {
  const colors = useColors();
  const pulse = useRef(new Animated.Value(0.38)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.78,
          duration: 680,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.38,
          duration: 680,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  const rowItems = Array.from({ length: Math.max(1, rows) }, (_, i) => i);

  return (
    <View style={[styles.skeletonWrap, compact && styles.skeletonWrapCompact]}>
      <View style={styles.skeletonHeaderRow}>
        <Animated.View
          style={[
            styles.skeletonPulseDot,
            { backgroundColor: colors.primary, opacity: pulse },
          ]}
        />
        <Text style={[styles.skeletonHeaderText, { color: colors.textSecondary }]}>
          {label}
        </Text>
      </View>

      <View
        style={[
          styles.skeletonCard,
          { backgroundColor: colors.card, borderColor: colors.border },
        ]}
      >
        {rowItems.map((i) => (
          <Animated.View
            key={i}
            style={[
              styles.skeletonRow,
              compact && styles.skeletonRowCompact,
              i < rowItems.length - 1 && {
                borderBottomWidth: 1,
                borderBottomColor: colors.border,
              },
              { opacity: pulse },
            ]}
          >
            <View style={styles.skeletonRightGroup}>
              <View
                style={[
                  styles.skeletonDot,
                  { backgroundColor: colors.surfaceElevated },
                ]}
              />
              <View
                style={[
                  styles.skeletonBar,
                  {
                    width: i % 2 === 0 ? 128 : 104,
                    backgroundColor: colors.surfaceElevated,
                  },
                ]}
              />
            </View>
            <View
              style={[
                styles.skeletonPill,
                { backgroundColor: colors.surfaceElevated },
              ]}
            />
          </Animated.View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  skeletonWrap: {
    gap: 8,
    marginTop: 4,
    marginBottom: 8,
  },
  skeletonWrapCompact: {
    marginTop: 2,
    marginBottom: 4,
  },
  skeletonHeaderRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 4,
  },
  skeletonPulseDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  skeletonHeaderText: {
    fontSize: 12,
    fontFamily: "Cairo_600SemiBold",
    includeFontPadding: false,
  },
  skeletonCard: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
  },
  skeletonRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    height: 52,
  },
  skeletonRowCompact: {
    height: 44,
  },
  skeletonRightGroup: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
  },
  skeletonDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  skeletonBar: {
    height: 12,
    borderRadius: 6,
  },
  skeletonPill: {
    width: 66,
    height: 28,
    borderRadius: 9,
  },
});
