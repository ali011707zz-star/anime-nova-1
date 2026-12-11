export type DeviceClass = "phone" | "tablet" | "tv";

export interface PrimaryCtaMetrics {
  device: DeviceClass;
  minHeight: number;
  paddingVertical: number;
  paddingHorizontal: number;
  borderRadius: number;
  iconBoxSize: number;
  iconBoxRadius: number;
  iconSize: number;
  titleSize: number;
  titleLineHeight: number;
  subSize: number;
  subLineHeight: number;
  pillPadH: number;
  pillPadV: number;
  pillRadius: number;
  pillTextSize: number;
  gap: number;
  maxWidth: number | undefined;
}

export interface FilmDetailLayoutMetrics {
  device: DeviceClass;
  coverWidth: number;
  coverHeight: number;
  infoGap: number;
  titleSize: number;
  titleLineHeight: number;
  englishTitleSize: number;
  englishTitleLineHeight: number;
  malPadding: number;
  malTitleSize: number;
  malIdSize: number;
  malValueSize: number;
  malSubSize: number;
}

export function getDeviceClass(opts?: { width?: number; tvMode?: boolean }): DeviceClass;
export function getPrimaryCtaMetrics(opts?: { width?: number; tvMode?: boolean }): PrimaryCtaMetrics;
export function getFilmDetailLayoutMetrics(opts?: {
  width?: number;
  tvMode?: boolean;
}): FilmDetailLayoutMetrics;
export interface DetailActionGridMetrics {
  device: DeviceClass;
  columns: number;
  rows: number;
  flexBasis: string;
  flexWrap: "wrap" | "nowrap";
  gap: number;
  labelSize: number;
  iconSize: number;
}

export function getDetailActionGridMetrics(opts?: {
  width?: number;
  tvMode?: boolean;
}): DetailActionGridMetrics;
export function keepTrailingNumberWithTitle(title?: string | null): string;
