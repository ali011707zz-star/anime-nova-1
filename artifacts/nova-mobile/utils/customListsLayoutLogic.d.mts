export interface CustomListPosterLayout {
  columns: number;
  gap: number;
  horizontalPadding: number;
  cardWidth: number;
  posterHeight: number;
  miniThumbWidth: number;
  miniThumbHeight: number;
}

export declare function getCustomListPosterLayout(params?: {
  width?: number;
  height?: number;
  tvMode?: boolean;
  posterSize?: "compact" | "normal" | "large";
}): CustomListPosterLayout;
