import { Animated, Easing, Platform } from "react-native";

/**
 * Shared scroll-driven chrome visibility (phone/tablet only; TV stays fixed).
 * Value 0 = visible, 1 = hidden.
 */
export const chromeHiddenAnim = new Animated.Value(0);

let isHidden = false;
let lastY = 0;
let accumDelta = 0;

function animateTo(hidden: boolean) {
  if (isHidden === hidden) return;
  isHidden = hidden;
  Animated.timing(chromeHiddenAnim, {
    toValue: hidden ? 1 : 0,
    duration: hidden ? 210 : 180,
    easing: hidden ? Easing.out(Easing.cubic) : Easing.out(Easing.quad),
    useNativeDriver: true,
  }).start();
}

export function resetChromeVisibility(): void {
  lastY = 0;
  accumDelta = 0;
  if (isHidden) {
    isHidden = false;
    Animated.timing(chromeHiddenAnim, {
      toValue: 0,
      duration: 160,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start();
  }
}

export function reportChromeScroll(offsetY: number, disabled = false): void {
  if (disabled || Platform.OS === "web") return;
  const y = Math.max(0, Number(offsetY) || 0);
  if (y <= 24) {
    lastY = y;
    accumDelta = 0;
    animateTo(false);
    return;
  }
  const dy = y - lastY;
  lastY = y;
  if (Math.abs(dy) < 2) return;
  // Reset accumulator when direction flips so reveal feels instant
  if ((dy > 0 && accumDelta < 0) || (dy < 0 && accumDelta > 0)) {
    accumDelta = 0;
  }
  accumDelta += dy;
  if (accumDelta > 36 && y > 80) {
    animateTo(true);
    accumDelta = 0;
  } else if (accumDelta < -18) {
    animateTo(false);
    accumDelta = 0;
  }
}
