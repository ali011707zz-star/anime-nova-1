export interface UnifiedDubbedEpisode {
  id: string;
  number: number;
  season?: number;
  title?: string;
  thumbnail?: string | null;
  progressPercent?: number;
  raw?: any;
}

export interface UnifiedDubbedSeason {
  label: string;
  index: number;
}

export interface DubbedEpisodesSession {
  id: string;
  title: string;
  subtitle?: string;
  poster?: string | null;
  sectionBadge?: string;
  accentColor?: string;
  isMovie?: boolean;
  seasons: UnifiedDubbedSeason[];
  initialSeasonIndex: number;
  initialEpisodes: UnifiedDubbedEpisode[];
  getWatchedStorageKey: (seasonIndex: number) => string;
  loadSeasonEpisodes?: (seasonIndex: number) => Promise<UnifiedDubbedEpisode[]>;
  onOpenEpisode: (ep: UnifiedDubbedEpisode, seasonIndex: number) => void;
}

const sessions = new Map<string, DubbedEpisodesSession>();

export function setDubbedEpisodesSession(session: DubbedEpisodesSession): string {
  // Keep only last 12 sessions in memory
  if (sessions.size >= 12) {
    const firstKey = sessions.keys().next().value;
    if (firstKey !== undefined) sessions.delete(firstKey);
  }
  sessions.set(session.id, session);
  return session.id;
}

export function getDubbedEpisodesSession(id: string | undefined | null): DubbedEpisodesSession | null {
  if (!id) return null;
  return sessions.get(String(id)) || null;
}
