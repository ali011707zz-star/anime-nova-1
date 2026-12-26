export type DubbedWorldTab = "home" | "anime" | "cartoon" | "spacetoon";
export type CartoonSubTab = "cartoon2" | "animation" | "riyo_animation" | "cartoon" | "cartoon3";

export const DUBBED_WORLD_TABS: readonly DubbedWorldTab[];
export const CARTOON_SUB_TABS: readonly CartoonSubTab[];

export function resolveDubbedWorldTarget(
  routeTab?: string | string[] | null,
): { worldTab: DubbedWorldTab; cartoonSubTab: CartoonSubTab };

export function upgradeDubbedPosterUrl(
  rawUrl: string | null | undefined,
  options?: {
    surface?: "hero" | "card";
    tvMode?: boolean;
    baseUrl?: string;
  },
): string | null;

export function scoreDubbedHeroPoster(poster: string | null | undefined): number;

export interface DubbedContinueEntry<T = any> {
  item: T;
  progressPercent: number;
}

export function filterDubbedContinueWatching<T extends {
  contentKind?: string;
  contentKey?: string;
  animeId?: number;
  title?: string;
  position?: number;
  duration?: number;
  updatedAt?: number;
}>(history: T[], limit?: number): DubbedContinueEntry<T>[];

export interface DubbedHeroSlide {
  uid: string;
  title: string;
  subtitle?: string;
  badge: string;
  badgeColor: string;
  meta?: string;
  poster: string;
  pathname: string;
  params: Record<string, string>;
}

export function buildDubbedHeroSlides(
  buckets: {
    animezid?: DubbedHeroSlide[];
    spacetoon?: DubbedHeroSlide[];
    cartoon2?: DubbedHeroSlide[];
    animation?: DubbedHeroSlide[];
  },
  maxSlides?: number,
): DubbedHeroSlide[];

export type DubbedWorldBackAction =
  | "close-drawer"
  | "close-search"
  | "go-dubbed-home"
  | "exit-world";

export function resolveDubbedWorldBackAction(state: {
  drawerOpen: boolean;
  searchOpen: boolean;
  worldTab: DubbedWorldTab;
}): DubbedWorldBackAction;
