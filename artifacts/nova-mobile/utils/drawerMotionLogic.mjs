/**
 * Pure motion & gesture math for the physical-left-anchored DrawerMenu
 * (slides smoothly out from the physical left edge right beneath the ☰ menu icon
 * and tucks back into the physical left edge on close / leftward swipe).
 */

export const DRAWER_SECTION_STAGGER_MS = [0, 38, 76, 110];
export const DRAWER_OPEN_MS_TV = 220;
export const DRAWER_CLOSE_MS_PHONE = 195;
export const DRAWER_CLOSE_MS_TV = 185;

/**
 * Compute responsive drawer width for phone, tablet, and TV viewports.
 */
export function computeDrawerWidth(windowWidth, tvMode) {
  const safeW = Number.isFinite(windowWidth) && windowWidth > 0 ? windowWidth : 390;
  if (tvMode && safeW >= 700) {
    return Math.round(Math.min(safeW * 0.32, 320));
  }
  if (safeW >= 600) {
    return Math.round(Math.min(safeW * 0.42, 320));
  }
  return Math.round(Math.min(safeW * 0.82, 316));
}

/**
 * Off-screen hidden translateX for the physical-left-anchored drawer.
 * React Native transforms are always physical (never mirrored by RTL),
 * so -drawerWidth hides the panel cleanly off the physical left edge.
 */
export function getDrawerHiddenTranslateX(drawerWidth) {
  const width = Math.max(1, Number(drawerWidth) || 300);
  return -width;
}

/**
 * Clamp horizontal drag translation for the physical-left-anchored drawer.
 * Negative dx drags the drawer leftward toward dismissal (-drawerWidth);
 * slight positive pull applies gentle rubber-band resistance instead of
 * detaching the panel from the left edge.
 */
export function clampDrawerDragX(dx, drawerWidth) {
  const width = Math.max(1, Number(drawerWidth) || 300);
  const delta = Number(dx) || 0;
  if (delta <= 0) {
    return Math.max(-width, delta);
  }
  // Subtle rubber-band resistance up to +14px when pulling slightly rightward
  return Math.min(14, delta * 0.14);
}

/**
 * Compute synchronized backdrop opacity [0..1] from current drawer translateX.
 * 0 (open) -> 1.0, -drawerWidth (closed) -> 0.0.
 */
export function computeDrawerBackdropOpacity(translateX, drawerWidth) {
  const width = Math.max(1, Number(drawerWidth) || 300);
  const closedDistance = Math.max(0, Math.min(width, -(Number(translateX) || 0)));
  const progress = 1 - closedDistance / width;
  return Math.max(0, Math.min(1, Number(progress.toFixed(4))));
}

/**
 * Decide whether releasing a horizontal swipe gesture should dismiss the drawer.
 * Closes if dragged leftward >= 28% of drawer width OR flicked left with vx <= -0.45.
 */
export function shouldCloseDrawerOnSwipe({ dx, vx, drawerWidth }) {
  const width = Math.max(1, Number(drawerWidth) || 300);
  const delta = Number(dx) || 0;
  const velocity = Number(vx) || 0;
  if (delta >= 0 && velocity >= 0) return false;
  if (velocity <= -0.45 && delta <= -18) return true;
  if (velocity >= 0.35) return false;
  return delta <= -width * 0.28;
}

/**
 * Determine whether a touch move gesture should capture horizontal leftward drawer
 * drag without interfering with vertical scrolling inside the drawer.
 */
export function shouldCaptureDrawerPan({ dx, dy, tvMode }) {
  if (tvMode) return false;
  const x = Number(dx) || 0;
  const y = Number(dy) || 0;
  return x < -10 && Math.abs(x) > Math.abs(y) * 1.35;
}

/**
 * Compute remaining close duration proportional to remaining slide distance
 * from currentX (in [-drawerWidth..0]) to -drawerWidth, clamped to [95ms..210ms].
 */
export function computeRemainingCloseDuration(currentX, drawerWidth, tvMode) {
  const width = Math.max(1, Number(drawerWidth) || 300);
  const closedDistance = Math.max(0, Math.min(width, -(Number(currentX) || 0)));
  const remainingRatio = Math.max(0, 1 - closedDistance / width);
  const baseMs = tvMode ? DRAWER_CLOSE_MS_TV : DRAWER_CLOSE_MS_PHONE;
  return Math.round(Math.max(95, Math.min(210, baseMs * remainingRatio)));
}
