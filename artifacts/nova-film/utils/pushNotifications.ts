import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { getBaseUrl } from "./baseUrl";
import { secureFetch } from "./secureApi";
import { shouldRefreshFcmToken } from "./pushTokenPolicy.mjs";

export const PUSH_REGISTERED_KEY = "nova-push-token-registered-v1";
export const PUSH_ENABLED_KEY = "nova-push-notifications-enabled-v1";
const PUSH_TOKEN_KEY = "nova-expo-push-token-v1";
const FCM_TOKEN_CHECKED_AT_KEY = "nova-fcm-token-checked-at-v1";
export const PUSH_CHANNEL_ID = "nova-new-episodes";
const CHANNEL_ID = PUSH_CHANNEL_ID;
let registrationInFlight: Promise<boolean> | null = null;
let registrationAgain = false;
let forceTokenRefreshAgain = false;
let tokenListener: { remove: () => void } | null = null;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function arePushNotificationsEnabled(): Promise<boolean> {
  return (await AsyncStorage.getItem(PUSH_ENABLED_KEY)) !== "0";
}

export async function getPushNotificationsStatus(): Promise<{
  enabled: boolean;
  registered: boolean;
}> {
  const [enabled, registered] = await Promise.all([
    arePushNotificationsEnabled(),
    AsyncStorage.getItem(PUSH_REGISTERED_KEY),
  ]);
  return { enabled, registered: enabled && registered === "1" };
}

function projectId(): string | undefined {
  return (
    Constants.expoConfig?.extra?.eas?.projectId ||
    (Constants as typeof Constants & { easConfig?: { projectId?: string } }).easConfig?.projectId
  );
}

async function registerPushNotificationsOnce(forceTokenRefresh = false): Promise<boolean> {
  let phase = "permission";
  try {
    if (!(await arePushNotificationsEnabled())) {
      await AsyncStorage.setItem(PUSH_REGISTERED_KEY, "0").catch(() => {});
      return false;
    }

    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: true,
      }),
    });

    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: "حلقات جديدة",
        importance: Notifications.AndroidImportance.MAX,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        enableVibrate: true,
        sound: "default",
        vibrationPattern: [0, 250, 120, 250],
        showBadge: true,
      });
    }

    const current = await Notifications.getPermissionsAsync();
    const permission = current.granted
      ? current
      : await Notifications.requestPermissionsAsync();
    if (!permission.granted) {
      console.warn(`[push] notifications permission denied status=${permission.status || "unknown"}`);
      await AsyncStorage.setItem(PUSH_REGISTERED_KEY, "0").catch(() => {});
      return false;
    }
    console.info(`[push] permission granted status=${permission.status || "unknown"}`);

    const useDirectFcm = Platform.OS === "android";
    phase = useDirectFcm ? "native FCM token" : "Expo token";
    const id = useDirectFcm ? undefined : projectId();
    if (!useDirectFcm && !id) {
      console.error("[push] Expo projectId is missing; cannot create an iOS project-scoped push token");
      await AsyncStorage.setItem(PUSH_REGISTERED_KEY, "0").catch(() => {});
      return false;
    }
    const previousToken = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
    const checkedAt = Number(await AsyncStorage.getItem(FCM_TOKEN_CHECKED_AT_KEY) || 0);
    let token = useDirectFcm && !shouldRefreshFcmToken(previousToken, checkedAt, Date.now(), forceTokenRefresh)
      ? previousToken || undefined
      : undefined;
    let fetchedDeviceToken = false;

    if (token) {
      console.info("[push] reusing recently checked native FCM token");
    } else {
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const tokenResponse = useDirectFcm
            ? await Notifications.getDevicePushTokenAsync()
            : await Notifications.getExpoPushTokenAsync({ projectId: id! });
          token = String(tokenResponse.data || "").trim();
          fetchedDeviceToken = Boolean(token && useDirectFcm);
          break;
        } catch (error) {
          console.warn(`[push] ${useDirectFcm ? "FCM" : "Expo"} token request failed attempt=${attempt}/3:`, error instanceof Error ? error.message : String(error));
          if (attempt < 3) await wait(500 * 2 ** (attempt - 1));
        }
      }
    }

    if (!token && useDirectFcm && previousToken) {
      // Keep notifications registered with the last known-good FCM token if
      // a scheduled refresh fails temporarily; retry the refresh next week.
      token = previousToken;
      await AsyncStorage.setItem(FCM_TOKEN_CHECKED_AT_KEY, String(Date.now())).catch(() => {});
      console.warn("[push] using the last known FCM token after refresh failed");
    }
    if (!token) {
      console.warn(`[push] ${useDirectFcm ? "FCM" : "Expo"} returned an empty device token`);
      await AsyncStorage.setItem(PUSH_REGISTERED_KEY, "0").catch(() => {});
      return false;
    }

    if (fetchedDeviceToken) {
      await AsyncStorage.multiSet([
        [PUSH_TOKEN_KEY, token],
        [FCM_TOKEN_CHECKED_AT_KEY, String(Date.now())],
      ]).catch((error) => {
        console.warn("[push] could not persist refreshed FCM token metadata:", error instanceof Error ? error.message : String(error));
      });
    }
    console.info(useDirectFcm ? "[push] native FCM token obtained" : `[push] Expo token obtained projectId=${id}`);

    phase = "Token Registration";
    let storedUserId: string | undefined;
    try {
      const rawUser = await AsyncStorage.getItem("nova-mobile-user");
      if (rawUser) {
        const parsedUser = JSON.parse(rawUser);
        if (parsedUser?.id) storedUserId = String(parsedUser.id).trim();
      }
    } catch { /* ignore */ }

    let response: Response | undefined;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        response = await secureFetch(`${getBaseUrl()}/api/push/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token,
            ...(previousToken && previousToken !== token ? { previousToken } : {}),
            ...(storedUserId ? { userId: storedUserId } : {}),
            platform: Platform.OS,
            appVersion: Constants.expoConfig?.version || "1.0.0",
            mutedCategories: await getMutedPushCategories().catch(() => []),
          }),
        });
        if (response.ok || (response.status < 500 && response.status !== 429)) break;
        console.warn(`[push] token registration transient response status=${response.status} attempt=${attempt}/3`);
      } catch (error) {
        console.warn(`[push] token registration request failed attempt=${attempt}/3:`, error instanceof Error ? error.message : String(error));
      }
      if (attempt < 3) await wait(500 * 2 ** (attempt - 1));
    }
    if (!response?.ok) {
      const detail = response ? (await response.text().catch(() => "")).slice(0, 180) : "";
      console.warn(`[push] server registration failed${response ? ` status=${response.status}` : ""}${detail ? ` detail=${detail}` : ""}`);
      await AsyncStorage.setItem(PUSH_REGISTERED_KEY, "0").catch(() => {});
      return false;
    }

    await AsyncStorage.multiSet([
      [PUSH_TOKEN_KEY, token],
      [PUSH_REGISTERED_KEY, "1"],
    ]);
    console.info(`[push] token registration succeeded platform=${Platform.OS}`);
    return true;
  } catch (error) {
    console.warn(`[push] ${phase} failed:`, error instanceof Error ? error.message : String(error));
    await AsyncStorage.setItem(PUSH_REGISTERED_KEY, "0").catch(() => {});
    return false;
  }
}

/**
 * Registers this installation for server-side episode alerts. This does not
 * depend on login; re-registering on startup also refreshes account ownership.
 */
export async function registerPushNotifications(options: { forceTokenRefresh?: boolean } = {}): Promise<boolean> {
  if (Platform.OS === "web") return false;
  if (!(await arePushNotificationsEnabled())) return false;
  if (registrationInFlight) {
    registrationAgain = true;
    if (options.forceTokenRefresh) forceTokenRefreshAgain = true;
    return registrationInFlight;
  }

  registrationInFlight = registerPushNotificationsOnce(options.forceTokenRefresh === true);
  try {
    return await registrationInFlight;
  } finally {
    registrationInFlight = null;
    if (registrationAgain) {
      const forceTokenRefresh = forceTokenRefreshAgain;
      registrationAgain = false;
      forceTokenRefreshAgain = false;
      void registerPushNotifications({ forceTokenRefresh });
    } else {
      forceTokenRefreshAgain = false;
    }
  }
}

export async function unregisterPushNotifications(): Promise<boolean> {
  if (registrationInFlight) {
    await registrationInFlight.catch(() => false);
  }

  const token = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
  await AsyncStorage.setItem(PUSH_REGISTERED_KEY, "0").catch(() => {});
  if (!token) {
    await AsyncStorage.removeItem(FCM_TOKEN_CHECKED_AT_KEY).catch(() => {});
    return true;
  }

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await secureFetch(`${getBaseUrl()}/api/push/unregister`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (response.ok) {
        await AsyncStorage.multiRemove([PUSH_TOKEN_KEY, FCM_TOKEN_CHECKED_AT_KEY]);
        return true;
      }
      if (response.status < 500 && response.status !== 429) break;
      console.warn(`[push] token unregistration transient response status=${response.status} attempt=${attempt}/3`);
    } catch (error) {
      console.warn(`[push] token unregistration failed attempt=${attempt}/3:`, error instanceof Error ? error.message : String(error));
    }
    if (attempt < 3) await wait(500 * 2 ** (attempt - 1));
  }
  return false;
}

export async function setPushNotificationsEnabled(enabled: boolean): Promise<boolean> {
  await AsyncStorage.setItem(PUSH_ENABLED_KEY, enabled ? "1" : "0");
  if (!enabled) return unregisterPushNotifications();

  const registered = await registerPushNotifications();
  if (!registered) {
    await AsyncStorage.setItem(PUSH_ENABLED_KEY, "0");
    await AsyncStorage.setItem(PUSH_REGISTERED_KEY, "0").catch(() => {});
  }
  return registered;
}


export async function getCachedPushToken(): Promise<string | null> {
  if (Platform.OS === "web") return null;
  try {
    const token = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
    return token && token.trim().length >= 20 ? token.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Token for per-title alert subscriptions (detail-page bell), mirroring
 * Anime NOVA: optionally request permission, make sure this installation is
 * registered in film scope, then return the cached device token.
 */
export async function getActivePushToken(options: { requestPermission?: boolean } = {}): Promise<{
  token: string | null;
  permissionDenied?: boolean;
}> {
  if (Platform.OS === "web") return { token: null };
  try {
    const current = await Notifications.getPermissionsAsync();
    const permission = current.granted
      ? current
      : options.requestPermission
        ? await Notifications.requestPermissionsAsync()
        : current;
    if (!permission.granted) {
      return { token: null, permissionDenied: true };
    }
    if (options.requestPermission) {
      await AsyncStorage.setItem(PUSH_ENABLED_KEY, "1").catch(() => {});
    }
    const existingCached = await getCachedPushToken();
    await registerPushNotifications({ forceTokenRefresh: !existingCached }).catch(() => false);
    const cached = await getCachedPushToken();
    if (cached) return { token: cached };
    if (Platform.OS === "android") {
      const resp = await Notifications.getDevicePushTokenAsync().catch(() => null);
      const raw = String(resp?.data || "").trim();
      if (raw.length >= 20) {
        await AsyncStorage.setItem(PUSH_TOKEN_KEY, raw).catch(() => {});
        return { token: raw };
      }
    }
    return { token: null };
  } catch {
    return { token: await getCachedPushToken() };
  }
}

/**
 * The native token listener covers FCM/APNs. Refresh the platform's registered
 * token through the same registration path when the native token rolls.
 */
export function subscribeToPushTokenChanges(): () => void {
  if (Platform.OS === "web") return () => {};
  tokenListener?.remove();
  tokenListener = Notifications.addPushTokenListener(() => {
    console.info("[push] native device token changed; refreshing push registration");
    void registerPushNotifications({ forceTokenRefresh: true });
  });
  return () => {
    tokenListener?.remove();
    tokenListener = null;
  };
}
/* ── NOVA FILM notification categories (film scope only) ── */
export type PushCategory = "film" | "drama" | "animation";
export const PUSH_CATEGORIES: Array<{ id: PushCategory; label: string; hint: string }> = [
  { id: "film", label: "أفلام جديدة", hint: "إشعار عند إضافة فيلم جديد" },
  { id: "drama", label: "حلقات الدراما والمسلسلات", hint: "إشعار عند نزول حلقة دراما أو مسلسل جديد" },
  { id: "animation", label: "حلقات الأنيميشن", hint: "إشعار عند نزول حلقة أنيميشن جديدة" },
];
const PUSH_MUTED_CATEGORIES_KEY = "film_push_muted_categories_v1";

function normalizePushCategories(value: unknown): PushCategory[] {
  if (!Array.isArray(value)) return [];
  const allowed = new Set<PushCategory>(["film", "drama", "animation"]);
  return Array.from(new Set(value.filter((v): v is PushCategory => allowed.has(v as PushCategory))));
}

export async function getMutedPushCategories(): Promise<PushCategory[]> {
  try {
    const raw = await AsyncStorage.getItem(PUSH_MUTED_CATEGORIES_KEY);
    return normalizePushCategories(raw ? JSON.parse(raw) : []);
  } catch {
    return [];
  }
}

async function saveMutedPushCategories(muted: PushCategory[]): Promise<void> {
  await AsyncStorage.setItem(PUSH_MUTED_CATEGORIES_KEY, JSON.stringify(muted)).catch(() => {});
}

/** Pull the server-side mute list for this device token (film scope). */
export async function syncMutedPushCategoriesFromServer(): Promise<PushCategory[]> {
  try {
    const token = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
    if (!token) return getMutedPushCategories();
    const response = await secureFetch(
      `${getBaseUrl()}/api/push/preferences?token=${encodeURIComponent(token)}`,
    );
    if (!response.ok) return getMutedPushCategories();
    const data: any = await response.json().catch(() => null);
    const muted = normalizePushCategories(data?.mutedCategories);
    await saveMutedPushCategories(muted);
    return muted;
  } catch {
    return getMutedPushCategories();
  }
}

/** Mute/unmute one film category locally and on the server (film scope). */
export async function setPushCategoryMuted(
  category: PushCategory,
  muted: boolean,
): Promise<PushCategory[]> {
  const current = await getMutedPushCategories();
  const next = muted
    ? Array.from(new Set([...current, category]))
    : current.filter((c) => c !== category);
  await saveMutedPushCategories(next);
  try {
    const token = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
    if (token) {
      const response = await secureFetch(`${getBaseUrl()}/api/push/preferences`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, mutedCategories: next }),
      });
      if (response.ok) {
        const data: any = await response.json().catch(() => null);
        const serverMuted = normalizePushCategories(data?.mutedCategories ?? next);
        await saveMutedPushCategories(serverMuted);
        return serverMuted;
      }
    }
  } catch {}
  return next;
}

/**
 * Schedule a local test notification 10 seconds ahead so the user can
 * background the app and verify background delivery + battery behavior.
 */
export async function sendDelayedTestPush(): Promise<boolean> {
  if (Platform.OS === "web") return false;
  try {
    const permission = await Notifications.getPermissionsAsync();
    if (!permission.granted) {
      const requested = await Notifications.requestPermissionsAsync();
      if (!requested.granted) return false;
    }
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: "حلقات جديدة",
        importance: Notifications.AndroidImportance.MAX,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        enableVibrate: true,
        sound: "default",
        showBadge: true,
      });
    }
    await Notifications.scheduleNotificationAsync({
      content: {
        title: "NOVA FILM 🎬",
        body: "إشعار اختبار: الإشعارات تعمل في الخلفية بنجاح ✓",
        sound: "default",
        data: { filmTestPush: true },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds: 10,
        channelId: CHANNEL_ID,
      } as any,
    });
    return true;
  } catch {
    return false;
  }
}
