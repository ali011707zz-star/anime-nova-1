/**
 * Responsive poster sizing for "قوائمي" (Custom Lists) so posters are large,
 * crisp, and easy to read from across the room on Android TV while respecting
 * the user posterSize preference on phones and tablets.
 */
export function getCustomListPosterLayout({
  width = 390,
  height = 844,
  tvMode = false,
  posterSize = "normal",
} = {}) {
  const safeWidth = Math.max(280, Number(width) || 390);
  const safeHeight = Math.max(320, Number(height) || 844);
  const isLandscape = safeWidth > safeHeight;

  const horizontalPadding = tvMode ? 24 : 16;
  const gap = tvMode ? 14 : 10;

  let columns;
  if (tvMode) {
    columns = safeWidth >= 1180 ? 5 : safeWidth >= 820 ? 4 : 3;
  } else if (safeWidth >= 760) {
    columns = posterSize === "large" ? 3 : posterSize === "compact" ? 5 : 4;
  } else if (isLandscape && safeWidth >= 560) {
    columns = posterSize === "large" ? 3 : 4;
  } else {
    if (posterSize === "large") columns = 2;
    else if (posterSize === "compact") columns = 3;
    else columns = safeWidth >= 340 ? 3 : 2;
  }

  const innerWidth = Math.max(220, safeWidth - horizontalPadding * 2);
  const cardWidth = Math.floor((innerWidth - gap * (columns - 1)) / columns);
  const posterHeight = Math.round(cardWidth * 1.46);

  let miniThumbWidth;
  if (tvMode) {
    miniThumbWidth = 96;
  } else if (posterSize === "large") {
    miniThumbWidth = 78;
  } else if (posterSize === "compact") {
    miniThumbWidth = 58;
  } else {
    miniThumbWidth = 68;
  }
  const miniThumbHeight = Math.round(miniThumbWidth * 1.44);

  return {
    columns,
    gap,
    horizontalPadding,
    cardWidth,
    posterHeight,
    miniThumbWidth,
    miniThumbHeight,
  };
}
