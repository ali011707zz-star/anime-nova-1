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
  background: "#F3F4F6",
  surface: "#FFFFFF",
  surfaceElevated: "#E8EAEF",
  card: "#FFFFFF",
  textPrimary: "#12141A",
  textSecondary: "#373C47",
  textMuted: "#5A6170",
  button: "#14161D",
  buttonText: "#FFFFFF",
  accent: "#14161D",
  border: "rgba(18,20,26,0.12)",
  input: "#ECEDF1",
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
  pressFeedback: "rgba(18,20,26,0.06)",
  accentSurface: "rgba(20,22,29,0.07)",
  accentBorder: "rgba(20,22,29,0.20)",
  destructiveSurface: "#F8E9E7",
  destructiveBorder: "#EBCBC6",
  homeAccent: "#14161D",
  text: "#12141A",
  tint: "#12141A",
  foreground: "#12141A",
  cardForeground: "#12141A",
  primary: "#14161D",
  primaryForeground: "#FFFFFF",
  secondary: "#E8EAEF",
  secondaryForeground: "#12141A",
  muted: "#E8EAEF",
  mutedForeground: "#5A6170",
  accentForeground: "#FFFFFF",
  violet: "#14161D",
  violetDark: "#2A2E3A",
  violetDeep: "#12141A",
};

const black: Palette = {
  background: "#090A0D",
  surface: "#121318",
  surfaceElevated: "#1C1E26",
  card: "#14161D",
  textPrimary: "#FFFFFF",
  textSecondary: "#DCE0EA",
  textMuted: "#ADB4C4",
  button: "#F4F5F8",
  buttonText: "#0B0C10",
  accent: "#F4F5F8",
  border: "rgba(255,255,255,0.12)",
  input: "rgba(255,255,255,0.08)",
  destructive: "#E5484D",
  destructiveForeground: "#FFFFFF",
  success: "#34C759",
  overlay: "rgba(0,0,0,0.64)",
  playerControl: "rgba(22,23,28,0.88)",
  playerControlBorder: "rgba(255,255,255,0.18)",
  playerControlIcon: "#FFFFFF",
  playerText: "#FFFFFF",
  playerSecondaryText: "rgba(255,255,255,0.82)",
  playerTopGradient: ["rgba(0,0,0,0.24)", "rgba(0,0,0,0)"],
  playerBottomGradient: ["rgba(0,0,0,0)", "rgba(0,0,0,0.28)", "rgba(0,0,0,0.48)"],
  playerTrack: "rgba(255,255,255,0.42)",
  playerBuffer: "rgba(255,255,255,0.70)",
  pressFeedback: "rgba(255,255,255,0.08)",
  accentSurface: "rgba(255,255,255,0.10)",
  accentBorder: "rgba(255,255,255,0.24)",
  destructiveSurface: "rgba(229,72,77,0.12)",
  destructiveBorder: "rgba(229,72,77,0.28)",
  homeAccent: "#F4F5F8",
  text: "#FFFFFF",
  tint: "#FFFFFF",
  foreground: "#FFFFFF",
  cardForeground: "#FFFFFF",
  primary: "#F4F5F8",
  primaryForeground: "#0B0C10",
  secondary: "#1C1E26",
  secondaryForeground: "#FFFFFF",
  muted: "#1C1E26",
  mutedForeground: "#B4BAC9",
  accentForeground: "#0B0C10",
  violet: "#F4F5F8",
  violetDark: "#D6DBE6",
  violetDeep: "#1F222C",
};

const amoled: Palette = {
  background: "#000000",
  surface: "#0A0B0E",
  surfaceElevated: "#161820",
  card: "#0E1015",
  textPrimary: "#FFFFFF",
  textSecondary: "#DDE1EB",
  textMuted: "#B0B7C7",
  button: "#F4F5F8",
  buttonText: "#0B0C10",
  accent: "#F4F5F8",
  border: "rgba(255,255,255,0.12)",
  input: "rgba(255,255,255,0.07)",
  destructive: "#E5484D",
  destructiveForeground: "#FFFFFF",
  success: "#34C759",
  overlay: "rgba(0,0,0,0.78)",
  playerControl: "rgba(12,13,18,0.92)",
  playerControlBorder: "rgba(255,255,255,0.18)",
  playerControlIcon: "#FFFFFF",
  playerText: "#FFFFFF",
  playerSecondaryText: "rgba(255,255,255,0.82)",
  playerTopGradient: ["rgba(0,0,0,0.34)", "rgba(0,0,0,0)"],
  playerBottomGradient: ["rgba(0,0,0,0)", "rgba(0,0,0,0.36)", "rgba(0,0,0,0.62)"],
  playerTrack: "rgba(255,255,255,0.42)",
  playerBuffer: "rgba(255,255,255,0.70)",
  pressFeedback: "rgba(255,255,255,0.08)",
  accentSurface: "rgba(255,255,255,0.10)",
  accentBorder: "rgba(255,255,255,0.24)",
  destructiveSurface: "rgba(229,72,77,0.12)",
  destructiveBorder: "rgba(229,72,77,0.28)",
  homeAccent: "#F4F5F8",
  text: "#FFFFFF",
  tint: "#FFFFFF",
  foreground: "#FFFFFF",
  cardForeground: "#FFFFFF",
  primary: "#F4F5F8",
  primaryForeground: "#0B0C10",
  secondary: "#161820",
  secondaryForeground: "#FFFFFF",
  muted: "#161820",
  mutedForeground: "#B4BAC9",
  accentForeground: "#0B0C10",
  violet: "#F4F5F8",
  violetDark: "#D6DBE6",
  violetDeep: "#1B1E27",
};

const colors = { white, black, amoled, radius: 16 };
export type ThemePalette = Palette;
export default colors;
