export type Theme = "white" | "black" | "amoled";

export type Palette = {
  background: string;
  surface: string;
  surfaceElevated: string;
  card: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  button: string;
  buttonText: string;
  accent: string;
  border: string;
  input: string;
  destructive: string;
  destructiveForeground: string;
  success: string;
  overlay: string;
  playerControl: string;
  playerControlBorder: string;
  playerControlIcon: string;
  playerText: string;
  playerSecondaryText: string;
  playerTopGradient: [string, string];
  playerBottomGradient: [string, string, string];
  playerTrack: string;
  playerBuffer: string;
  pressFeedback: string;
  accentSurface: string;
  accentBorder: string;
  destructiveSurface: string;
  destructiveBorder: string;
  homeAccent: string;
  // Compatibility aliases for screens that are being moved to semantic tokens.
  text: string;
  tint: string;
  foreground: string;
  cardForeground: string;
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  muted: string;
  mutedForeground: string;
  accentForeground: string;
  violet: string;
  violetDark: string;
  violetDeep: string;
};

const white: Palette = {
  background: "#F2F1ED",
  surface: "#FAF9F6",
  surfaceElevated: "#E8E6DF",
  card: "#FFFFFF",
  textPrimary: "#18191F",
  textSecondary: "#4B505B",
  textMuted: "#6F7684",
  button: "#C81E2B",
  buttonText: "#FFFFFF",
  accent: "#C81E2B",
  border: "rgba(24,25,31,0.12)",
  input: "#EAE8E2",
  destructive: "#C62828",
  destructiveForeground: "#FFFFFF",
  success: "#1F8A56",
  overlay: "rgba(17,19,23,0.45)",
  playerControl: "rgba(255,255,255,0.92)",
  playerControlBorder: "rgba(20,22,26,0.16)",
  playerControlIcon: "#17191F",
  playerText: "#FFFFFF",
  playerSecondaryText: "rgba(255,255,255,0.90)",
  playerTopGradient: ["rgba(0,0,0,0.24)", "rgba(0,0,0,0)"],
  playerBottomGradient: ["rgba(0,0,0,0)", "rgba(0,0,0,0.28)", "rgba(0,0,0,0.48)"],
  playerTrack: "rgba(255,255,255,0.42)",
  playerBuffer: "rgba(255,255,255,0.70)",
  pressFeedback: "rgba(24,25,31,0.06)",
  accentSurface: "rgba(200,30,43,0.08)",
  accentBorder: "rgba(200,30,43,0.24)",
  destructiveSurface: "#F8E9E7",
  destructiveBorder: "#EBCBC6",
  homeAccent: "#C81E2B",
  text: "#18191F",
  tint: "#18191F",
  foreground: "#18191F",
  cardForeground: "#18191F",
  primary: "#C81E2B",
  primaryForeground: "#FFFFFF",
  secondary: "#E8E6DF",
  secondaryForeground: "#18191F",
  muted: "#E8E6DF",
  mutedForeground: "#6F7684",
  accentForeground: "#FFFFFF",
  violet: "#C81E2B",
  violetDark: "#A41622",
  violetDeep: "#7A111A",
};

const black: Palette = {
  background: "#090A0D",
  surface: "#111216",
  surfaceElevated: "#1A1B21",
  card: "#13141A",
  textPrimary: "#F4F4F6",
  textSecondary: "#A6ABB6",
  textMuted: "#767C89",
  button: "#D92D3A",
  buttonText: "#FFFFFF",
  accent: "#E0313D",
  border: "rgba(255,255,255,0.09)",
  input: "rgba(255,255,255,0.06)",
  destructive: "#E5484D",
  destructiveForeground: "#FFFFFF",
  success: "#34C759",
  overlay: "rgba(0,0,0,0.62)",
  playerControl: "rgba(22,23,28,0.88)",
  playerControlBorder: "rgba(255,255,255,0.16)",
  playerControlIcon: "#F4F4F6",
  playerText: "#F4F4F6",
  playerSecondaryText: "rgba(255,255,255,0.72)",
  playerTopGradient: ["rgba(0,0,0,0.24)", "rgba(0,0,0,0)"],
  playerBottomGradient: ["rgba(0,0,0,0)", "rgba(0,0,0,0.28)", "rgba(0,0,0,0.48)"],
  playerTrack: "rgba(255,255,255,0.42)",
  playerBuffer: "rgba(255,255,255,0.70)",
  pressFeedback: "rgba(255,255,255,0.07)",
  accentSurface: "rgba(224,49,61,0.11)",
  accentBorder: "rgba(224,49,61,0.28)",
  destructiveSurface: "rgba(229,72,77,0.12)",
  destructiveBorder: "rgba(229,72,77,0.28)",
  homeAccent: "#E0313D",
  text: "#F4F4F6",
  tint: "#F4F4F6",
  foreground: "#F4F4F6",
  cardForeground: "#F4F4F6",
  primary: "#D92D3A",
  primaryForeground: "#FFFFFF",
  secondary: "#1A1B21",
  secondaryForeground: "#F4F4F6",
  muted: "#1A1B21",
  mutedForeground: "#767C89",
  accentForeground: "#FFFFFF",
  violet: "#E0313D",
  violetDark: "#B91C28",
  violetDeep: "#7F141D",
};

const amoled: Palette = {
  background: "#000000",
  surface: "#08080A",
  surfaceElevated: "#14151B",
  card: "#0C0D11",
  textPrimary: "#F5F6FA",
  textSecondary: "#A8ADB8",
  textMuted: "#747A87",
  button: "#D92D3A",
  buttonText: "#FFFFFF",
  accent: "#E0313D",
  border: "rgba(255,255,255,0.08)",
  input: "rgba(255,255,255,0.05)",
  destructive: "#E5484D",
  destructiveForeground: "#FFFFFF",
  success: "#34C759",
  overlay: "rgba(0,0,0,0.78)",
  playerControl: "rgba(10,10,14,0.92)",
  playerControlBorder: "rgba(255,255,255,0.15)",
  playerControlIcon: "#F5F6FA",
  playerText: "#F5F6FA",
  playerSecondaryText: "rgba(255,255,255,0.72)",
  playerTopGradient: ["rgba(0,0,0,0.34)", "rgba(0,0,0,0)"],
  playerBottomGradient: ["rgba(0,0,0,0)", "rgba(0,0,0,0.36)", "rgba(0,0,0,0.62)"],
  playerTrack: "rgba(255,255,255,0.42)",
  playerBuffer: "rgba(255,255,255,0.70)",
  pressFeedback: "rgba(255,255,255,0.06)",
  accentSurface: "rgba(224,49,61,0.11)",
  accentBorder: "rgba(224,49,61,0.26)",
  destructiveSurface: "rgba(229,72,77,0.12)",
  destructiveBorder: "rgba(229,72,77,0.28)",
  homeAccent: "#E0313D",
  text: "#F5F6FA",
  tint: "#F5F6FA",
  foreground: "#F5F6FA",
  cardForeground: "#F5F6FA",
  primary: "#D92D3A",
  primaryForeground: "#FFFFFF",
  secondary: "#0F1015",
  secondaryForeground: "#F5F6FA",
  muted: "#0F1015",
  mutedForeground: "#747A87",
  accentForeground: "#FFFFFF",
  violet: "#E0313D",
  violetDark: "#B91C28",
  violetDeep: "#7F141D",
};

const colors = { white, black, amoled, radius: 16 };
export type ThemePalette = Palette;
export default colors;
