/**
 * Responsive sizing helpers for primary CTA and action buttons across
 * Phone (<768px), Tablet/iPad (>=768px), and TV (tvMode).
 */

export function getDeviceClass({ width = 390, tvMode = false } = {}) {
  if (tvMode) return "tv";
  if (Number(width) >= 768) return "tablet";
  return "phone";
}

export function getPrimaryCtaMetrics({ width = 390, tvMode = false } = {}) {
  const device = getDeviceClass({ width, tvMode });
  if (device === "tv") {
    return {
      device,
      minHeight: 64,
      paddingVertical: 13,
      paddingHorizontal: 20,
      borderRadius: 16,
      iconBoxSize: 42,
      iconBoxRadius: 12,
      iconSize: 21,
      titleSize: 18,
      titleLineHeight: 24,
      subSize: 12.5,
      subLineHeight: 17,
      pillPadH: 14,
      pillPadV: 7,
      pillRadius: 12,
      pillTextSize: 13,
      gap: 14,
      maxWidth: undefined,
    };
  }
  if (device === "tablet") {
    return {
      device,
      minHeight: 58,
      paddingVertical: 11,
      paddingHorizontal: 18,
      borderRadius: 15,
      iconBoxSize: 38,
      iconBoxRadius: 11,
      iconSize: 19,
      titleSize: 16,
      titleLineHeight: 22,
      subSize: 11.5,
      subLineHeight: 16,
      pillPadH: 12,
      pillPadV: 6,
      pillRadius: 11,
      pillTextSize: 12,
      gap: 12,
      maxWidth: undefined,
    };
  }
  // Phone: bold, confident, easy to tap
  return {
    device,
    minHeight: 54,
    paddingVertical: 10,
    paddingHorizontal: 15,
    borderRadius: 14,
    iconBoxSize: 36,
    iconBoxRadius: 10,
    iconSize: 17,
    titleSize: 15,
    titleLineHeight: 21,
    subSize: 11,
    subLineHeight: 15,
    pillPadH: 11,
    pillPadV: 5,
    pillRadius: 10,
    pillTextSize: 11,
    gap: 11,
    maxWidth: undefined,
  };
}
