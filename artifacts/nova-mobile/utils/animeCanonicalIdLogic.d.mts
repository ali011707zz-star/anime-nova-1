export function normalizeExternalIdSource(
  value: string | null | undefined,
): "" | "mal" | "kitsu";

export function resolveCanonicalAnimeIdentity(params?: {
  routeId?: string | number | null;
  routeSource?: string | null;
  media?: { id?: string | number | null; idSource?: string | null } | null;
  mediaIsRouteEntry?: boolean;
}): { id: string; source: "" | "mal" | "kitsu"; isCanonical: boolean };
