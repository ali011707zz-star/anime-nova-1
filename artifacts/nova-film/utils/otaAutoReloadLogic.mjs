const UNSAFE_OTA_RELOAD_PREFIXES = [
  "/film/watch",
  "/animation/watch",
  "/watch",
  "/stardima-player",
  "/manga/",
];

export function shouldAutoReloadOta({ isUpdateFetched = false, pathname = "/" } = {}) {
  if (!isUpdateFetched) return false;
  const p = String(pathname || "/").trim() || "/";
  for (const prefix of UNSAFE_OTA_RELOAD_PREFIXES) {
    if (p === prefix || p.startsWith(prefix)) return false;
  }
  return true;
}
