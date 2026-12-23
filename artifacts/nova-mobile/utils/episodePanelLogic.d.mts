export type EpisodePanelItem = {
  id: string;
  episode: number;
  title?: string;
  subtitle?: string;
  posterUrl?: string;
  durationMinutes?: number;
  durationLabel?: string;
  filler?: boolean;
  mixedFiller?: boolean;
  selectIndex?: number;
};

export function resolveEpisodePanelWidth(options?: {
  width?: number;
  tvMode?: boolean;
  portrait?: boolean;
}): number;

export function buildEpisodePanelItems(options?: {
  items?: EpisodePanelItem[];
  totalEpisodes?: number;
  currentEpisode?: number;
  currentEpisodeTitle?: string;
  posterUrl?: string;
}): EpisodePanelItem[];

export function canShowEpisodePanel(options?: {
  items?: EpisodePanelItem[];
  totalEpisodes?: number;
  hasSelectHandler?: boolean;
}): boolean;
