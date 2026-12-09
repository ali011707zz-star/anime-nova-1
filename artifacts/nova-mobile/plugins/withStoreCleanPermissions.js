const { AndroidConfig, withAndroidManifest } = require("@expo/config-plugins");

const BLOCKED_PERMISSIONS = [
  "android.permission.REQUEST_INSTALL_PACKAGES",
  "android.permission.RECORD_AUDIO",
  "android.permission.CAMERA",
  "android.permission.SYSTEM_ALERT_WINDOW",
  "android.permission.USE_BIOMETRIC",
  "android.permission.USE_FINGERPRINT",
  "android.permission.WRITE_EXTERNAL_STORAGE",
  "android.permission.READ_EXTERNAL_STORAGE",
  "android.permission.READ_MEDIA_AUDIO",
  "android.permission.WRITE_SETTINGS",
  "android.permission.DUMP",
];

module.exports = function withStoreCleanPermissions(config) {
  return withAndroidManifest(config, (modConfig) => {
    let manifest = AndroidConfig.Manifest.ensureToolsAvailable(modConfig.modResults);
    const blockedSet = new Set(BLOCKED_PERMISSIONS);
    const current = Array.isArray(manifest.manifest["uses-permission"])
      ? manifest.manifest["uses-permission"]
      : [];
    const filtered = current.filter((item) => {
      const name = item && item.$ ? item.$["android:name"] : "";
      return !blockedSet.has(name);
    });
    for (const perm of BLOCKED_PERMISSIONS) {
      filtered.push({
        $: {
          "android:name": perm,
          "tools:node": "remove",
        },
      });
    }
    manifest.manifest["uses-permission"] = filtered;
    if (Array.isArray(manifest.manifest["uses-permission-sdk-23"])) {
      manifest.manifest["uses-permission-sdk-23"] = manifest.manifest["uses-permission-sdk-23"].filter(
        (item) => !blockedSet.has(item?.$?.["android:name"] || "")
      );
    }
    modConfig.modResults = manifest;
    return modConfig;
  });
};
