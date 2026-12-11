// Nova Film Google OAuth return scheme.
// The Android OAuth redirect scheme is derived from the Android client ID.
// Supplying EXPO_PUBLIC_GOOGLE_FILM_ANDROID_CLIENT_ID from Nova Film's own
// Google Cloud project therefore gives this app a unique return scheme that
// Anime Nova does not register, so Android no longer shows both apps in the
// "open with" picker. The legacy shared ID is only a fallback until then.
const LEGACY_ANDROID_CLIENT_ID =
  "413058110781-cbielvl5jhrf2bje392f8l9fnulvegp7.apps.googleusercontent.com";

module.exports = ({ config }) => {
  const androidClientId = (
    process.env.EXPO_PUBLIC_GOOGLE_FILM_ANDROID_CLIENT_ID ||
    process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID ||
    LEGACY_ANDROID_CLIENT_ID
  ).trim();
  const scheme = `com.googleusercontent.apps.${androidClientId.replace(
    /\.apps\.googleusercontent\.com$/,
    "",
  )}`;
  return {
    ...config,
    scheme,
  };
};
