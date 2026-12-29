export const KNOWN_FILM_GOOGLE_CLIENT_IDS: string[];
export function googleClientIdsForScope(scope: string, env?: Record<string, string | undefined>): Set<string>;
export function isGoogleAudienceAllowed(scope: string, audience: unknown, env?: Record<string, string | undefined>): boolean;
export function resolveGoogleAuthScope(
  requestedScope: "anime" | "film",
  audience: unknown,
  hasExplicitScope?: boolean,
  env?: Record<string, string | undefined>,
): { ok: boolean; scope: "anime" | "film" };
