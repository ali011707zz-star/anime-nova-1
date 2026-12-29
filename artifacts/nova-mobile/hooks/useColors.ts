import { useTheme } from "@/context/AppContext";
import colors, { type ThemePalette } from "@/constants/colors";
import { useMemo } from "react";

/**
 * Returns the design-token palette for the user's selected theme.
 *
 * Subscribes only to ThemeContext so watchHistory/favorites/account sync updates
 * NEVER trigger app-wide re-renders across screens and cards.
 */
export function useColors(): ThemePalette & { radius: number } {
  const theme = useTheme();
  return useMemo(() => ({
    ...(theme === "white"
      ? colors.white
      : theme === "amoled"
        ? colors.amoled
        : theme === "vivid"
          ? colors.vivid
          : colors.black),
    radius: colors.radius,
  }), [theme]);
}
