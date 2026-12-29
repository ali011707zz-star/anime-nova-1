// Google OAuth client ID allowlist separated by app scope.
// Anime NOVA and Nova Film may use separate Google Cloud
// projects so Google's consent screen can show each app's own name. Until
// Nova Film's public client IDs are configured, film sign-in keeps working
// with the legacy shared clients. Once GOOGLE_FILM_*_CLIENT_ID values are
// set, film tokens are accepted only from those clients and anime tokens
// only from the anime clients.

export const KNOWN_FILM_GOOGLE_CLIENT_IDS = [
  "513010503740-dgpbds7mpf57jirlgrn289pljimai3p3.apps.googleusercontent.com",
  "513010503740-emktn6rcp96e86730t8udsgnrgptmnj0.apps.googleusercontent.com",
];

function cleanSet(values) {
  return new Set(values.map((v) => String(v || "").trim()).filter(Boolean));
}

export function googleClientIdsForScope(scope, env = process.env) {
  const anime = cleanSet([
    env.GOOGLE_CLIENT_ID,
    env.GOOGLE_ANDROID_CLIENT_ID,
    env.GOOGLE_IOS_CLIENT_ID,
    "413058110781-r8otf4jg4v1e7akp4ujii01brj3hv8kg.apps.googleusercontent.com",
    "413058110781-cbielvl5jhrf2bje392f8l9fnulvegp7.apps.googleusercontent.com",
  ]);
  const filmConfigured = cleanSet([
    env.GOOGLE_FILM_CLIENT_ID,
    env.GOOGLE_FILM_WEB_CLIENT_ID,
    env.GOOGLE_FILM_ANDROID_CLIENT_ID,
    env.GOOGLE_FILM_IOS_CLIENT_ID,
  ]);
  if (scope === "film") {
    if (filmConfigured.size > 0) return filmConfigured;
    return cleanSet([...KNOWN_FILM_GOOGLE_CLIENT_IDS, ...anime]);
  }
  return anime;
}

export function isGoogleAudienceAllowed(scope, audience, env = process.env) {
  const aud = String(audience || "").trim();
  if (!aud) return false;
  return googleClientIdsForScope(scope, env).has(aud);
}

/**
 * Resolve the effective account scope for a verified Google OAuth access token.
 * - If the token's audience matches the requested scope, allow it.
 * - Legacy Nova Film FirstLaunchWelcome builds omitted X-Nova-Client / appScope
 *   on POST /api/auth/google/token, so requestedScope defaulted to "anime" even
 *   though Google cryptographically issued the token exclusively to Nova Film's
 *   OAuth client. When no explicit scope was supplied and the audience belongs
 *   exclusively to Nova Film, route it safely into the isolated "film" scope.
 */
export function resolveGoogleAuthScope(requestedScope, audience, hasExplicitScope = false, env = process.env) {
  const aud = String(audience || "").trim();
  if (!aud) return { ok: false, scope: requestedScope };
  if (isGoogleAudienceAllowed(requestedScope, aud, env)) {
    return { ok: true, scope: requestedScope };
  }
  if (!hasExplicitScope && requestedScope === "anime") {
    const animeIds = googleClientIdsForScope("anime", env);
    const filmIds = cleanSet([
      ...googleClientIdsForScope("film", env),
      ...KNOWN_FILM_GOOGLE_CLIENT_IDS,
    ]);
    if (filmIds.has(aud) && !animeIds.has(aud)) {
      return { ok: true, scope: "film" };
    }
  }
  return { ok: false, scope: requestedScope };
}
