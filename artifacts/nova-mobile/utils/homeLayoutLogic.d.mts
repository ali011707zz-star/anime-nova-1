export type HomeSectionId =
  | "hero"
  | "continue"
  | "todayEps"
  | "dubbedUnified"
  | "mangaUnified"
  | "animeUnified"
  | "popularCharacters"
  | "latestNews";

export interface HomeSectionMeta {
  id: HomeSectionId;
  title: string;
  subtitle: string;
  icon: string;
  accent: string;
}

export interface HomeLayoutEntry {
  id: HomeSectionId;
  visible: boolean;
}

export declare const DEFAULT_HOME_SECTIONS: HomeSectionMeta[];
export declare function createDefaultHomeLayout(): HomeLayoutEntry[];
export declare function normalizeHomeLayout(raw: unknown): HomeLayoutEntry[];
export declare function moveHomeSection(layout: HomeLayoutEntry[], id: HomeSectionId, direction: "up" | "down"): HomeLayoutEntry[];
export declare function toggleHomeSection(layout: HomeLayoutEntry[], id: HomeSectionId): HomeLayoutEntry[];
export declare function isHomeSectionVisible(layout: HomeLayoutEntry[], id: HomeSectionId): boolean;
export declare function orderHomeItems<T extends { kind: string }>(items: T[], layout: HomeLayoutEntry[]): T[];
