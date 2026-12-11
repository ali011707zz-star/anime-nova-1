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
      minHeight: 62,
      paddingVertical: 12,
      paddingHorizontal: 20,
      borderRadius: 16,
      iconBoxSize: 42,
      iconBoxRadius: 12,
      iconSize: 20,
      titleSize: 18,
      titleLineHeight: 24,
      subSize: 12.5,
      subLineHeight: 18,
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
      minHeight: 50,
      paddingVertical: 8,
      paddingHorizontal: 14,
      borderRadius: 14,
      iconBoxSize: 34,
      iconBoxRadius: 10,
      iconSize: 16,
      titleSize: 14.5,
      titleLineHeight: 20,
      subSize: 10.5,
      subLineHeight: 15,
      pillPadH: 11,
      pillPadV: 5,
      pillRadius: 10,
      pillTextSize: 11,
      gap: 10,
      maxWidth: 440,
    };
  }
  // Phone: sleek, compact, proportional to mobile viewports.
  // The subtitle drops to 9.5 below 430px so the full sentence fits beside
  // the episode pill at 360/390px and wraps cleanly over two lines at 320px
  // instead of being truncated. Very narrow phones also shrink the icon box
  // and paddings to hand that space back to the text column.
  const narrow = Number(width) <= 340;
  const compactSub = Number(width) < 430;
  return {
    device,
    minHeight: 46,
    paddingVertical: 7,
    paddingHorizontal: narrow ? 10 : 12,
    borderRadius: 13,
    iconBoxSize: narrow ? 28 : 30,
    iconBoxRadius: narrow ? 8 : 9,
    iconSize: 15,
    titleSize: narrow ? 13 : 13.5,
    titleLineHeight: narrow ? 18 : 19,
    subSize: compactSub ? 9.5 : 10,
    subLineHeight: compactSub ? 14 : 15,
    pillPadH: narrow ? 8 : 9,
    pillPadV: 4,
    pillRadius: 9,
    pillTextSize: 10,
    gap: narrow ? 8 : 9,
    maxWidth: undefined,
  };
}

/**
 * Layout metrics for the film detail header (cover + title) and the global
 * stats card. Phone widths get a smaller cover and title so a title like
 * "مئة يوم من الخداع 100" stays on one line beside the poster instead of
 * dropping its trailing number onto a line of its own. Tablet and TV keep
 * the original sizes (the TV styles in the screen still override on top).
 */
export function getFilmDetailLayoutMetrics({ width = 390, tvMode = false } = {}) {
  const device = getDeviceClass({ width, tvMode });
  if (device !== "phone") {
    return {
      device,
      coverWidth: 112,
      coverHeight: 162,
      infoGap: 14,
      titleSize: 20,
      titleLineHeight: 28,
      englishTitleSize: 13,
      englishTitleLineHeight: 19,
      malPadding: 14,
      malTitleSize: 12,
      malIdSize: 10,
      malValueSize: 16,
      malSubSize: 10,
    };
  }
  const w = Number(width);
  if (w < 360) {
    return {
      device,
      coverWidth: 88,
      coverHeight: 128,
      infoGap: 12,
      titleSize: 17,
      titleLineHeight: 24,
      englishTitleSize: 12,
      englishTitleLineHeight: 17,
      malPadding: 12,
      malTitleSize: 11.5,
      malIdSize: 9.5,
      malValueSize: 15,
      malSubSize: 10,
    };
  }
  if (w < 390) {
    return {
      device,
      coverWidth: 96,
      coverHeight: 139,
      infoGap: 12,
      titleSize: 18,
      titleLineHeight: 25,
      englishTitleSize: 13,
      englishTitleLineHeight: 19,
      malPadding: 12,
      malTitleSize: 12,
      malIdSize: 9.5,
      malValueSize: 16,
      malSubSize: 10.5,
    };
  }
  return {
    device,
    coverWidth: 104,
    coverHeight: 150,
    infoGap: 12,
    titleSize: 19,
    titleLineHeight: 27,
    englishTitleSize: 13,
    englishTitleLineHeight: 19,
    malPadding: 12,
    malTitleSize: 12,
    malIdSize: 9.5,
    malValueSize: 16,
    malSubSize: 10.5,
  };
}

/**
 * Join a trailing number to the word before it with a non-breaking space so
 * line wrapping never leaves the number alone on its own line
 * ("مئة يوم من الخداع 100" wraps as "…من" / "الخداع 100", never just "100").
 */
export function keepTrailingNumberWithTitle(title) {
  return String(title || "").replace(/\s+(\d+)$/, "\u00A0$1");
}

/**
 * Action buttons under the watch CTA, in Anime NOVA order
 * (comments / my list / my rating / my lists). Anime NOVA fits three
 * icon+label buttons in one row; Nova Film has a fourth, so on phones the
 * four wrap into two balanced rows of two instead of clipping at the
 * screen edges. Tablet and TV keep one row of four.
 */
export function getDetailActionGridMetrics({ width = 390, tvMode = false } = {}) {
  const device = getDeviceClass({ width, tvMode });
  if (device === "phone") {
    return { device, columns: 2, rows: 2, flexBasis: "47%", flexWrap: "wrap", gap: 8, labelSize: 12.5, iconSize: 16 };
  }
  return { device, columns: 4, rows: 1, flexBasis: "0%", flexWrap: "nowrap", gap: 10, labelSize: 13, iconSize: 18 };
}
