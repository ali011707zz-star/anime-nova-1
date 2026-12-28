export type Theme = "white" | "black" | "amoled" | "vivid";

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
  playerTrack: "rgba(255,255,255,0.22)",
  playerBuffer: "rgba(255,255,255,0.46)",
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
  background: "#0B0D12",
  surface: "#12151E",
  surfaceElevated: "#1B1F2C",
  card: "#141824",
  textPrimary: "#FFFFFF",
  textSecondary: "#DCE1EE",
  textMuted: "#9EA7BD",
  button: "#E11D48",
  buttonText: "#FFFFFF",
  accent: "#F43F5E",
  border: "rgba(255,255,255,0.11)",
  input: "rgba(255,255,255,0.08)",
  destructive: "#EF4444",
  destructiveForeground: "#FFFFFF",
  success: "#22C55E",
  overlay: "rgba(4,6,12,0.70)",
  playerControl: "rgba(18,21,30,0.90)",
  playerControlBorder: "rgba(244,63,94,0.28)",
  playerControlIcon: "#FFFFFF",
  playerText: "#FFFFFF",
  playerSecondaryText: "rgba(220,225,238,0.86)",
  playerTopGradient: ["rgba(11,13,18,0.34)", "rgba(11,13,18,0)"],
  playerBottomGradient: ["rgba(11,13,18,0)", "rgba(11,13,18,0.36)", "rgba(11,13,18,0.58)"],
  playerTrack: "rgba(255,255,255,0.22)",
  playerBuffer: "rgba(255,255,255,0.46)",
  pressFeedback: "rgba(244,63,94,0.14)",
  accentSurface: "rgba(225,29,72,0.16)",
  accentBorder: "rgba(244,63,94,0.44)",
  destructiveSurface: "rgba(239,68,68,0.14)",
  destructiveBorder: "rgba(239,68,68,0.32)",
  homeAccent: "#F59E0B",
  text: "#FFFFFF",
  tint: "#F43F5E",
  foreground: "#FFFFFF",
  cardForeground: "#FFFFFF",
  primary: "#E11D48",
  primaryForeground: "#FFFFFF",
  secondary: "#1B1F2C",
  secondaryForeground: "#FFFFFF",
  muted: "#1B1F2C",
  mutedForeground: "#9EA7BD",
  accentForeground: "#FFFFFF",
  violet: "#F43F5E",
  violetDark: "#E11D48",
  violetDeep: "#881337",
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
  playerTrack: "rgba(255,255,255,0.22)",
  playerBuffer: "rgba(255,255,255,0.46)",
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

const vivid: Palette = {
  background: "#070B14",
  surface: "#0D1322",
  surfaceElevated: "#162038",
  card: "#0F172A",
  textPrimary: "#FFFFFF",
  textSecondary: "#E2E8F0",
  textMuted: "#94A3B8",
  button: "#2563EB",
  buttonText: "#FFFFFF",
  accent: "#3B82F6",
  border: "rgba(59,130,246,0.24)",
  input: "rgba(30,41,59,0.75)",
  destructive: "#EF4444",
  destructiveForeground: "#FFFFFF",
  success: "#22C55E",
  overlay: "rgba(4,7,15,0.72)",
  playerControl: "rgba(15,23,42,0.90)",
  playerControlBorder: "rgba(59,130,246,0.34)",
  playerControlIcon: "#FFFFFF",
  playerText: "#FFFFFF",
  playerSecondaryText: "rgba(226,232,240,0.88)",
  playerTopGradient: ["rgba(7,11,20,0.36)", "rgba(7,11,20,0)"],
  playerBottomGradient: ["rgba(7,11,20,0)", "rgba(7,11,20,0.38)", "rgba(7,11,20,0.62)"],
  playerTrack: "rgba(255,255,255,0.22)",
  playerBuffer: "rgba(255,255,255,0.46)",
  pressFeedback: "rgba(59,130,246,0.16)",
  accentSurface: "rgba(37,99,235,0.20)",
  accentBorder: "rgba(59,130,246,0.52)",
  destructiveSurface: "rgba(239,68,68,0.16)",
  destructiveBorder: "rgba(239,68,68,0.38)",
  homeAccent: "#FACC15",
  text: "#FFFFFF",
  tint: "#3B82F6",
  foreground: "#FFFFFF",
  cardForeground: "#FFFFFF",
  primary: "#2563EB",
  primaryForeground: "#FFFFFF",
  secondary: "#162038",
  secondaryForeground: "#FFFFFF",
  muted: "#162038",
  mutedForeground: "#94A3B8",
  accentForeground: "#FFFFFF",
  violet: "#3B82F6",
  violetDark: "#2563EB",
  violetDeep: "#1E3A8A",
};

const colors = { white, black, amoled, vivid, radius: 16 };
export type ThemePalette = Palette;
export default colors;
