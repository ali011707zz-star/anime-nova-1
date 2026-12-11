// Scope-aware Google OAuth audience checks.
//
// Anime Nova and Nova Film must eventually use separate Google Cloud
// projects so Google's consent screen can show each app's own name. Until
// Nova Film's public client IDs are configured, film sign-in keeps working
// with the legacy shared clients. Once GOOGLE_FILM_*_CLIENT_ID values are
// set, film tokens are accepted only from those clients and anime tokens
// only from the anime clients.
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
  const film = cleanSet([
    env.GOOGLE_FILM_CLIENT_ID,
    env.GOOGLE_FILM_WEB_CLIENT_ID,
    env.GOOGLE_FILM_ANDROID_CLIENT_ID,
    env.GOOGLE_FILM_IOS_CLIENT_ID,
  ]);
  if (scope === "film") return film.size > 0 ? film : anime;
  return anime;
}

export function isGoogleAudienceAllowed(scope, audience, env = process.env) {
  const aud = String(audience || "").trim();
  if (!aud) return false;
  return googleClientIdsForScope(scope, env).has(aud);
}
