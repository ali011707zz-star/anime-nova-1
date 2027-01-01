import "@/utils/patchListMetricsAggregator";
import {
  Cairo_400Regular,
  Cairo_600SemiBold,
  Cairo_700Bold,
  Cairo_800ExtraBold,
  useFonts,
} from "@expo-google-fonts/cairo";
import { Ionicons } from "@expo/vector-icons";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack, usePathname, useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import * as SplashScreen from "expo-splash-screen";
import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { Animated, AppState, BackHandler, Dimensions, Easing, I18nManager, Image, Linking, Platform, StatusBar, StyleSheet, Text, TextInput, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import * as Sentry from "@sentry/react-native";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { AppUpdateModal } from "@/components/AppUpdateModal";
import { JoinPartyModalHost } from "@/components/JoinPartyModal";
import { RequestContentModalHost } from "@/components/RequestContentModal";
import { AppProvider, useApp } from "@/context/AppContext";
import { useColors } from "@/hooks/useColors";
import FirstLaunchWelcome, { WELCOME_SEEN_KEY } from "@/components/FirstLaunchWelcome";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { loadRuntimeApiUrl } from "@/utils/baseUrl";
import { installGlobalCrashHandlers, setCurrentCrashScreen } from "@/utils/crashLogger";
import { getRuntimeIntegrity, runtimeIntegrityMessage } from "@/utils/runtimeIntegrity";
import { isTvDevice, requestTvFocusRecovery, useTvMetrics } from "@/utils/tv";
import { pingMobileAppPresence } from "@/utils/analytics";
import { resolveTvRootBackExit } from "@/utils/playerUxLogic.mjs";
import { shouldAutoReloadOta } from "@/utils/tvNavigationLogic.mjs";
import {
  TELEGRAM_ANNOUNCEMENT_STORAGE_KEY,
  shouldShowTelegramAnnouncement,
} from "@/utils/telegramAnnouncementPolicy.mjs";
import { resolveNotificationRouteTarget } from "@/utils/notificationRoutingLogic.mjs";
import { resolveIncomingAppUrl } from "@/utils/deepLinkLogic.mjs";
import { prewarmAnimeRiftDeviceOnPhone } from "@/utils/animeRiftClient";

// Lazy-load TelegramAnnouncementModal so expo-video is NEVER parsed/initialized
// via Kotlin Reflection on cold start (especially on low-end 32-bit Android TVs).
const LazyTelegramAnnouncementModal = lazy(() =>
  import("@/components/TelegramAnnouncementModal").then((m) => ({
    default: m.TelegramAnnouncementModal,
  })),
);

if (Platform.OS !== "web") {
  AppState.addEventListener("change", (status) => {
    focusManager.setFocused(status === "active");
  });
}

// توحيد مقياس الخطوط والأيقونات بين الهواتف والأجهزة اللوحية (iPad) ومنع تضخم النصوص بسبب إعدادات تكبير خط النظام
try {
  const TextAny = Text as any;
  TextAny.defaultProps = TextAny.defaultProps || {};
  TextAny.defaultProps.allowFontScaling = false;
  TextAny.defaultProps.maxFontSizeMultiplier = 1;

  const TextInputAny = TextInput as any;
  TextInputAny.defaultProps = TextInputAny.defaultProps || {};
  TextInputAny.defaultProps.allowFontScaling = false;
  TextInputAny.defaultProps.maxFontSizeMultiplier = 1;
} catch (_) {}

/* Sentry: يلتقط أعطال JS *و* الأعطال الأصلية (native) — مثل كراش مشغّل الفيديو
   الذي كان يُغلق التطبيق فوراً دون أن يترك أي أثر في نظام تسجيل الأعطال القديم
   (كان يمسك JS فقط). يجب استدعاء init() قبل أي كود آخر قدر الإمكان. */
const SENTRY_DSN = process.env.EXPO_PUBLIC_SENTRY_DSN;
const RUNTIME_INTEGRITY = getRuntimeIntegrity();
if (SENTRY_DSN && RUNTIME_INTEGRITY.trusted) {
  Sentry.init({
    dsn: SENTRY_DSN,
    enableNative: true,
    enableNativeCrashHandling: true,
    attachStacktrace: true,
    tracesSampleRate: 0,
    debug: false,
    beforeSend(event) {
      const firstEx = event?.exception?.values?.[0];
      const isAnr = firstEx?.type === "ApplicationNotResponding";
      const isBgAnr =
        isAnr &&
        ((typeof firstEx?.value === "string" && firstEx.value.includes("Background ANR")) ||
          event?.contexts?.app?.in_foreground === false);
      if (isBgAnr) {
        return null;
      }
      return event;
    },
  });
}

// تحميل عنوان API المخصص من AsyncStorage قبل أي طلب شبكي
if (RUNTIME_INTEGRITY.trusted) {
  loadRuntimeApiUrl().catch(() => {});
}

// تثبيت معالجات الأعطال العالمية — فوراً عند بدء التشغيل
if (RUNTIME_INTEGRITY.trusted) {
  installGlobalCrashHandlers();
}

// restoreInterruptedDownloads is deferred to RootLayout after initial frame & active state.

SplashScreen.preventAutoHideAsync().catch(() => {});

// RTL: نُفعّل مرة واحدة فقط عند أول تشغيل
try {
  I18nManager.allowRTL(true);
  if (!I18nManager.isRTL) {
    I18nManager.forceRTL(true);
  }
} catch (_) {}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 1000 * 60 * 5, retry: 2 },
  },
});

function RootLayoutNav() {
  const colors = useColors();
  const { theme } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  const [tvExitHintVisible, setTvExitHintVisible] = useState(false);
  const tvExitHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTvBackAt = useRef(0);
  const { tv: tvMode } = useTvMetrics();
  const watchScreenOptions = {
    headerShown: false,
    animation: "fade" as const,
    animationDuration: 180,
    ...(tvMode ? { orientation: "landscape" as const } : {}),
  };

  const lastHandledDeepLinkRef = useRef<{ url: string; ts: number }>({ url: "", ts: 0 });
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  // سياق الشاشة الحالية لتقارير الأعطال (مسار فقط، بلا بيانات شخصية)
  useEffect(() => {
    setCurrentCrashScreen(pathname);
  }, [pathname]);

  // Silent background OTA check: downloads updates quietly without reloading
  // right after startup. expo-updates applies the fetched bundle seamlessly on
  // the next app launch, or upon resume only after >= 5 minutes in background.
  const pendingOtaReloadRef = useRef(false);
  const reloadingOtaRef = useRef(false);
  const backgroundedAtRef = useRef<number | null>(null);
  const triggerPendingOtaReload = useCallback(async () => {
    if (reloadingOtaRef.current) return;
    reloadingOtaRef.current = true;
    pendingOtaReloadRef.current = false;
    try {
      const Updates = await import("expo-updates");
      if (Updates.isEnabled) {
        await Updates.reloadAsync();
      }
    } catch {
      reloadingOtaRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (__DEV__ || Platform.OS === "web" || !RUNTIME_INTEGRITY.trusted) return;
    let disposed = false;
    let lastCheckedAt = 0;
    let inFlight = false;
    const checkOta = async () => {
      if (disposed || inFlight || AppState.currentState === "background") return;
      const now = Date.now();
      if (now - lastCheckedAt < 60_000) return;
      lastCheckedAt = now;
      inFlight = true;
      try {
        const Updates = await import("expo-updates");
        if (!Updates.isEnabled) return;
        const res = await Updates.checkForUpdateAsync();
        if (res.isAvailable && !disposed) {
          const fetched = await Updates.fetchUpdateAsync();
          if (fetched?.isNew !== false && !disposed) {
            pendingOtaReloadRef.current = true;
          }
        }
      } catch {
        // Silent OTA check must never interrupt startup or playback.
      } finally {
        inFlight = false;
      }
    };
    const timer = setTimeout(() => { void checkOta(); }, 2500);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        backgroundedAtRef.current = Date.now();
        return;
      }
      if (state === "active") {
        const bgDuration = backgroundedAtRef.current ? Date.now() - backgroundedAtRef.current : 0;
        backgroundedAtRef.current = null;
        if (
          pendingOtaReloadRef.current &&
          shouldAutoReloadOta({
            isUpdateFetched: true,
            pathname: pathnameRef.current,
            trigger: "resume",
            backgroundDurationMs: bgDuration,
          })
        ) {
          void triggerPendingOtaReload();
          return;
        }
        void checkOta();
      }
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      sub.remove();
    };
  }, [triggerPendingOtaReload]);

  const openIncomingDeepLink = useCallback((rawUrl: string | null | undefined) => {
    if (!rawUrl) return;
    const now = Date.now();
    if (
      lastHandledDeepLinkRef.current.url === rawUrl &&
      now - lastHandledDeepLinkRef.current.ts < 2500
    ) {
      return;
    }
    const target = resolveIncomingAppUrl(rawUrl);
    if (!target) return;
    lastHandledDeepLinkRef.current = { url: rawUrl, ts: now };
    const navMethod = pathnameRef.current === "/watch" ? router.replace : router.push;
    if (target.kind === "string") {
      navMethod(target.href as any);
      return;
    }
    navMethod({
      pathname: target.pathname,
      params: target.params,
    } as any);
  }, [router]);

  useEffect(() => {
    if (Platform.OS === "web") return;
    let active = true;
    Linking.getInitialURL()
      .then((initialUrl) => {
        if (active && initialUrl) openIncomingDeepLink(initialUrl);
      })
      .catch(() => {});
    const sub = Linking.addEventListener("url", ({ url }) => {
      if (active && url) openIncomingDeepLink(url);
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, [openIncomingDeepLink]);

  useEffect(() => {
    if (Platform.OS === "web") return;
    const t = setTimeout(() => {
      void prewarmAnimeRiftDeviceOnPhone();
    }, 1800);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android" || !tvMode) return;
    requestTvFocusRecovery(120);
  }, [pathname, tvMode]);

  useEffect(() => {
    if (Platform.OS !== "android" || !tvMode) return;

    const isAppRoot = pathname === "/" || pathname === "/(tabs)" || pathname === "/(tabs)/index";
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      const now = Date.now();
      const action = resolveTvRootBackExit({
        isAppRoot,
        now,
        lastBackAt: lastTvBackAt.current,
        windowMs: 2500,
      });

      if (action === "navigate_back") {
        lastTvBackAt.current = 0;
        setTvExitHintVisible(false);
        if (router.canGoBack()) {
          router.back();
        } else {
          router.replace("/(tabs)" as any);
        }
        return true;
      }

      if (action === "show_exit_hint") {
        lastTvBackAt.current = now;
        setTvExitHintVisible(true);
        if (tvExitHintTimer.current) clearTimeout(tvExitHintTimer.current);
        tvExitHintTimer.current = setTimeout(() => {
          tvExitHintTimer.current = null;
          lastTvBackAt.current = 0;
          setTvExitHintVisible(false);
        }, 2500);
        return true;
      }

      if (tvExitHintTimer.current) clearTimeout(tvExitHintTimer.current);
      tvExitHintTimer.current = null;
      lastTvBackAt.current = 0;
      setTvExitHintVisible(false);
      BackHandler.exitApp();
      return true;
    });

    return () => {
      subscription.remove();
      if (tvExitHintTimer.current) clearTimeout(tvExitHintTimer.current);
      tvExitHintTimer.current = null;
      lastTvBackAt.current = 0;
    };
  }, [pathname, router, tvMode]);

  return (
    <>
      <StatusBar
        hidden={Platform.OS === "android" && !tvMode}
        backgroundColor={colors.background}
        barStyle={theme === "white" ? "dark-content" : "light-content"}
      />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
          animation: "fade",
          animationDuration: Platform.OS === "android" ? 85 : 140,
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="stardima-title" options={{ headerShown: false, animation: "slide_from_bottom" }} />
        <Stack.Screen name="stardima-servers" options={{ headerShown: false, animation: "slide_from_right" }} />
        <Stack.Screen name="stardima-player" options={watchScreenOptions} />
        <Stack.Screen name="anime/[id]" options={{ headerShown: false, animation: "slide_from_bottom" }} />
        <Stack.Screen name="character/[id]" options={{ headerShown: false, animation: "slide_from_right" }} />
        <Stack.Screen name="manga" options={{ headerShown: false }} />
        <Stack.Screen name="manga/[id]" options={{ headerShown: false, animation: "slide_from_bottom" }} />
        <Stack.Screen name="seasons" options={{ headerShown: false }} />
        <Stack.Screen name="stats" options={{ headerShown: false }} />
        <Stack.Screen name="leaderboard" options={{ headerShown: false, animation: "slide_from_right" }} />
        <Stack.Screen name="upcoming" options={{ headerShown: false }} />
        <Stack.Screen name="watch" options={watchScreenOptions} />
        <Stack.Screen name="animation/[type]/[id]" options={{ headerShown: false, animation: "slide_from_bottom" }} />
        <Stack.Screen name="animation/watch" options={watchScreenOptions} />
        <Stack.Screen name="settings" options={{ headerShown: false }} />
        <Stack.Screen name="schedule" options={{ headerShown: false }} />
        <Stack.Screen name="latest" options={{ headerShown: false, animation: "slide_from_right" }} />
        <Stack.Screen name="profile" options={{ headerShown: false, animation: "slide_from_right" }} />
        <Stack.Screen name="tv-link" options={{ headerShown: false }} />
        <Stack.Screen name="oauth2redirect/google" options={{ headerShown: false }} />
        <Stack.Screen name="aw-dubbed/[key]" options={{ headerShown: false, animation: "slide_from_bottom" }} />
        <Stack.Screen name="aw-dubbed/watch" options={watchScreenOptions} />
        {/* The cartoon tab intentionally opens the legacy Arabic-Toons
            screens, not the anime-dubbed Supabase screens. Register them in
            the root stack so native builds resolve the detail and watch routes
            reliably. */}
        <Stack.Screen
          name="dubbed-anime/[slug]"
          options={{
            headerShown: false,
            animation: "slide_from_bottom",
          }}
        />
        <Stack.Screen
          name="dubbed-anime/episodes/[slug]"
          options={{
            headerShown: false,
            animation: "slide_from_bottom",
          }}
        />
        <Stack.Screen name="dubbed" options={{ headerShown: false }} />
        <Stack.Screen
          name="dubbed/[id]"
          options={{
            headerShown: false,
            animation: Platform.OS === "android" ? "none" : "fade",
            animationDuration: 140,
          }}
        />
        <Stack.Screen
          name="dubbed/watch"
          options={watchScreenOptions}
        />
        <Stack.Screen name="+not-found" />
      </Stack>
      {tvMode && tvExitHintVisible && (
        <View pointerEvents="none" style={styles.tvExitHintWrap}>
          <View style={styles.tvExitHint}>
            <Ionicons name="exit-outline" size={20} color="#D8B4FE" />
            <Text style={styles.tvExitHintText}>اضغط مجدداً للخروج من التطبيق</Text>
          </View>
        </View>
      )}
    </>
  );
}

function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Cairo_400Regular,
    Cairo_600SemiBold,
    Cairo_700Bold,
    Cairo_800ExtraBold,
    ...Ionicons.font,
  });

  // إجبار إخفاء الـ splash بعد 3.5 ثانية حتى لو فشل تحميل الخطوط
  const [brandSplashVisible, setBrandSplashVisible] = useState(true);
  const [telegramAnnouncementVisible, setTelegramAnnouncementVisible] = useState(false);
  const { tv: tvMode } = useTvMetrics();

  // TV uses the same app bundle as phones. Only the detected TV runtime is
  // locked to landscape; phone orientation behavior remains unchanged.
  useEffect(() => {
    if (!tvMode) return;
    setTelegramAnnouncementVisible(false);
    let cancelled = false;
    const t = setTimeout(() => {
      if (cancelled) return;
      import("expo-screen-orientation")
        .then((ScreenOrientation) => {
          if (!cancelled) {
            return ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
          }
        })
        .catch(() => {});
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [tvMode]);

  // أظهر شاشة Anime NOVA المخصصة فوراً بدلاً من إبقاء native splash (الأيقونة فقط)
  // فوقها أثناء انتظار الخطوط.


  useEffect(() => {
    SplashScreen.hideAsync().catch(() => {});
    if (!RUNTIME_INTEGRITY.trusted) return;
    const t = setTimeout(() => {
      if (AppState.currentState !== "background") {
        pingMobileAppPresence();
        import("@/utils/downloadManager")
          .then((m) => m.restoreInterruptedDownloads())
          .catch(() => {});
      }
    }, isTvDevice() ? 2500 : 1200);
    const interval = setInterval(() => {
      if (AppState.currentState === "active") {
        pingMobileAppPresence();
      }
    }, 120_000);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") pingMobileAppPresence();
    });
    return () => {
      clearTimeout(t);
      clearInterval(interval);
      sub.remove();
    };
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setBrandSplashVisible(false);
      SplashScreen.hideAsync().catch(() => {});
    }, 3500);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (fontsLoaded || fontError) {
      const t = setTimeout(() => {
        setBrandSplashVisible(false);
        SplashScreen.hideAsync().catch(() => {});
      }, tvMode ? 350 : 900);
      return () => clearTimeout(t);
    }
  }, [fontsLoaded, fontError, tvMode]);

  useEffect(() => {
    if (!brandSplashVisible && RUNTIME_INTEGRITY.trusted && !tvMode) {
      let cancelled = false;
      let activeSub: { remove: () => void } | undefined;
      const present = async () => {
        if (cancelled || isTvDevice()) return;
        try {
          const lastShownRaw = await AsyncStorage.getItem(TELEGRAM_ANNOUNCEMENT_STORAGE_KEY);
          if (cancelled) return;
          if (!shouldShowTelegramAnnouncement({ lastShownAt: lastShownRaw, now: Date.now() })) {
            return;
          }
          await AsyncStorage.setItem(TELEGRAM_ANNOUNCEMENT_STORAGE_KEY, String(Date.now()));
          if (!cancelled) setTelegramAnnouncementVisible(true);
        } catch {
          // Ignore storage read errors and skip noisy announcement.
        }
      };
      const t = setTimeout(() => {
        if (AppState.currentState === "active") {
          void present();
        } else {
          // Wait for foreground: presenting (and creating its video
          // player) with no activity is a native FATAL path.
          activeSub = AppState.addEventListener("change", (state) => {
            if (state === "active") {
              activeSub?.remove();
              void present();
            }
          });
        }
      }, 450);
      return () => { cancelled = true; clearTimeout(t); activeSub?.remove(); };
    }
  }, [brandSplashVisible, tvMode]);

  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <AppProvider>
            <RootContent
              fontsReady={fontsLoaded || Boolean(fontError)}
              brandSplashVisible={brandSplashVisible}
              telegramAnnouncementVisible={telegramAnnouncementVisible && !tvMode}
              onCloseAnnouncement={() => {
                setTelegramAnnouncementVisible(false);
                void AsyncStorage.setItem(TELEGRAM_ANNOUNCEMENT_STORAGE_KEY, String(Date.now())).catch(() => {});
              }}
            />
          </AppProvider>
        </QueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}

function RootContent({
  fontsReady,
  brandSplashVisible,
  telegramAnnouncementVisible,
  onCloseAnnouncement,
}: {
  fontsReady: boolean;
  brandSplashVisible: boolean;
  telegramAnnouncementVisible: boolean;
  onCloseAnnouncement: () => void;
}) {
  const colors = useColors();
  const { themeHydrated, authReady, currentUser } = useApp();
  const { tv: tvMode } = useTvMetrics();
  const [welcomeChecked, setWelcomeChecked] = useState(Platform.OS === "web");
  const [welcomeVisible, setWelcomeVisible] = useState(false);

  useEffect(() => {
    if (Platform.OS === "web" || !themeHydrated || !authReady) return;
    let cancelled = false;
    void AsyncStorage.getItem(WELCOME_SEEN_KEY)
      .then((val) => {
        if (cancelled) return;
        if (currentUser) {
          if (val !== "1") void AsyncStorage.setItem(WELCOME_SEEN_KEY, "1").catch(() => {});
          setWelcomeVisible(false);
          setWelcomeChecked(true);
          return;
        }
        setWelcomeVisible(val !== "1");
        setWelcomeChecked(true);
      })
      .catch(() => {
        if (!cancelled) {
          setWelcomeVisible(false);
          setWelcomeChecked(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [themeHydrated, authReady, currentUser]);

  const holdOverlays = brandSplashVisible || !welcomeChecked || welcomeVisible;

  if (!themeHydrated || (!fontsReady && brandSplashVisible)) {
    return <BrandSplash />;
  }

  if (!RUNTIME_INTEGRITY.trusted) {
    return (
      <View style={styles.blockedScreen}>
        <Text style={styles.blockedTitle}>تم إيقاف النسخة غير الرسمية</Text>
        <Text style={styles.blockedMessage}>
          {runtimeIntegrityMessage(RUNTIME_INTEGRITY.reason)}
        </Text>
        <Text
          onPress={() => {
            try {
              const { Linking } = require("react-native");
              Linking.openURL("https://anime-nova.top/app").catch(() => {});
            } catch {}
          }}
          style={{
            marginTop: 20,
            backgroundColor: "#06B6D4",
            color: "#09090B",
            fontWeight: "800",
            fontSize: 15,
            paddingHorizontal: 22,
            paddingVertical: 12,
            borderRadius: 12,
            overflow: "hidden",
          }}
        >
          تحميل النسخة الرسمية (anime-nova.top/app)
        </Text>
      </View>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.background }}>
      <PushRegistrationBridge disabled={tvMode || !RUNTIME_INTEGRITY.trusted} />
      <RootLayoutNav />
      {brandSplashVisible && (
        <View style={[StyleSheet.absoluteFill, { zIndex: 99999, elevation: 99999 }]}>
          <BrandSplash />
        </View>
      )}
      {!brandSplashVisible && welcomeVisible && (
        <FirstLaunchWelcome onDone={() => setWelcomeVisible(false)} />
      )}
      {!holdOverlays && !tvMode && telegramAnnouncementVisible && (
        <Suspense fallback={null}>
          <LazyTelegramAnnouncementModal
            visible={telegramAnnouncementVisible}
            onClose={onCloseAnnouncement}
          />
        </Suspense>
      )}
      {!holdOverlays && <AppUpdateModal />}
      {!holdOverlays && <JoinPartyModalHost />}
      {!holdOverlays && <RequestContentModalHost />}
    </GestureHandlerRootView>
  );
}

function PushRegistrationBridge({ disabled }: { disabled: boolean }) {
  const { authReady, currentUser } = useApp();
  const router = useRouter();
  const handledNotifIdsRef = useRef<Set<string>>(new Set());

  const openNotificationPayload = useCallback((rawData: Record<string, any> | undefined) => {
    const target = resolveNotificationRouteTarget(rawData);
    if (!target) return;
    if (target.kind === "string") {
      router.push(target.href as any);
      return;
    }
    router.push({
      pathname: target.pathname,
      params: target.params,
    } as any);
  }, [router]);

  useEffect(() => {
    if (disabled || Platform.OS === "web" || !authReady) return;
    let disposed = false;
    let stopEpisodeSync: (() => void) | undefined;
    let removeNotifSub: (() => void) | undefined;
    let stopTokenListener: (() => void) | undefined;
    let lastRegisterAt = 0;

    void import("@/utils/pushNotifications")
      .then((mod) => {
        if (!disposed) stopTokenListener = mod.subscribeToPushTokenChanges();
      })
      .catch(() => {});

    const runRegistration = async () => {
      if (disposed || AppState.currentState === "background") return;
      const now = Date.now();
      if (now - lastRegisterAt < 60_000) return;
      lastRegisterAt = now;
      const { registerPushNotifications } = await import("@/utils/pushNotifications");
      if (disposed) return;
      await registerPushNotifications()
        .catch((error) => {
          console.warn("[push] startup registration failed:", error instanceof Error ? error.message : String(error));
          return false;
        });
      if (disposed) return;
      const { hydrateEpisodeAlerts } = await import("@/utils/episodeAlerts");
      await hydrateEpisodeAlerts().catch(() => {});
    };

    const timer = setTimeout(() => {
      if (disposed || AppState.currentState === "background") return;
      void runRegistration()
        .then(async () => {
          if (disposed || AppState.currentState === "background") return;
          const { startEpisodeNotificationSync } = await import("@/utils/episodeNotifications");
          if (!disposed) stopEpisodeSync = startEpisodeNotificationSync();
        })
        .catch((error) => {
          console.warn("[push] local notification fallback startup failed:", error instanceof Error ? error.message : String(error));
        });
    }, 1500);

    const appStateSub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && !disposed) {
        void runRegistration();
      }
    });

    void import("@/utils/downloadManager").then((m) => m.ensureNativeDownloadChannels?.()).catch(() => {});
    void import("expo-notifications")
      .then((Notifications) => {
        if (disposed) return;
        const handleResponse = (response: any) => {
          const id = response?.notification?.request?.identifier;
          if (id && handledNotifIdsRef.current.has(id)) return;
          if (id) handledNotifIdsRef.current.add(id);
          const data = response?.notification?.request?.content?.data as Record<string, any> | undefined;
          openNotificationPayload(data);
        };
        const sub = Notifications.addNotificationResponseReceivedListener(handleResponse);
        removeNotifSub = () => sub.remove();
        void Notifications.getLastNotificationResponseAsync()
          .then((last) => {
            if (!disposed && last) handleResponse(last);
          })
          .catch(() => {});
      })
      .catch(() => {});

    return () => {
      disposed = true;
      clearTimeout(timer);
      appStateSub.remove();
      stopTokenListener?.();
      stopEpisodeSync?.();
      removeNotifSub?.();
    };
  }, [authReady, currentUser?.id, disabled, openNotificationPayload]);
  return null;
}

const SPLASH_WORLDS = [
  { label: "أنمي", color: "#38BDF8" },
  { label: "دونغهوا", color: "#C084FC" },
  { label: "مدبلج", color: "#FBBF24" },
  { label: "مانجا", color: "#F472B6" },
] as const;

function BrandSplash() {
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const scaleAnim = useRef(new Animated.Value(0.92)).current;
  const slideAnim = useRef(new Animated.Value(12)).current;
  const glowPulse = useRef(new Animated.Value(0)).current;
  const loaderAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 420,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(scaleAnim, {
        toValue: 1,
        duration: 480,
        easing: Easing.out(Easing.back(1.15)),
        useNativeDriver: true,
      }),
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 440,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();

    const pulseLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(glowPulse, {
          toValue: 1,
          duration: 1400,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(glowPulse, {
          toValue: 0,
          duration: 1400,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );

    const loaderLoop = Animated.loop(
      Animated.timing(loaderAnim, {
        toValue: 1,
        duration: 1250,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      }),
    );

    pulseLoop.start();
    loaderLoop.start();
    return () => {
      pulseLoop.stop();
      loaderLoop.stop();
    };
  }, [fadeAnim, glowPulse, loaderAnim, scaleAnim, slideAnim]);

  const pulseScale = glowPulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.96, 1.08],
  });
  const pulseOpacity = glowPulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.78, 1],
  });
  const loaderTranslateX = loaderAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [-84, 156],
  });

  return (
    <LinearGradient
      colors={["#04030A", "#0C071E", "#071022", "#04040A"]}
      locations={[0, 0.38, 0.74, 1]}
      start={{ x: 0.12, y: 0 }}
      end={{ x: 0.88, y: 1 }}
      style={styles.brandSplash}
    >
      {/* Multi-layered soft ambient aura (smooth on Android without hard circle edges) */}
      <View pointerEvents="none" style={styles.brandAuraLayerOuter} />
      <View pointerEvents="none" style={styles.brandAuraCyan} />
      <View pointerEvents="none" style={styles.brandAuraFuchsia} />
      <Animated.View
        pointerEvents="none"
        style={[
          styles.brandAuraCore,
          { opacity: pulseOpacity, transform: [{ scale: pulseScale }] },
        ]}
      />

      {/* Subtle cosmic starlight accents */}
      <View pointerEvents="none" style={[styles.brandStar, { top: "18%", left: "16%", width: 3, height: 3, opacity: 0.5 }]} />
      <View pointerEvents="none" style={[styles.brandStar, { top: "24%", right: "18%", width: 4, height: 4, backgroundColor: "#38BDF8", opacity: 0.55 }]} />
      <View pointerEvents="none" style={[styles.brandStar, { top: "34%", left: "11%", width: 2.5, height: 2.5, backgroundColor: "#C084FC", opacity: 0.45 }]} />
      <View pointerEvents="none" style={[styles.brandStar, { bottom: "26%", right: "14%", width: 3, height: 3, backgroundColor: "#E879F9", opacity: 0.4 }]} />
      <View pointerEvents="none" style={[styles.brandStar, { bottom: "22%", left: "20%", width: 2.5, height: 2.5, opacity: 0.35 }]} />

      <Animated.View
        style={[
          styles.brandContent,
          {
            opacity: fadeAnim,
            transform: [{ scale: scaleAnim }, { translateY: slideAnim }],
          },
        ]}
      >
        <View style={styles.brandLogoHalo}>
          <LinearGradient
            colors={["rgba(56, 189, 248, 0.9)", "rgba(168, 85, 247, 0.8)", "rgba(232, 121, 249, 0.55)"]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.brandLogoRim}
          >
            <View style={styles.brandLogoClip}>
              <Image
                source={require("../assets/images/icon.png")}
                style={styles.brandLogo}
                resizeMode="cover"
                accessibilityLabel="شعار Anime NOVA"
              />
            </View>
          </LinearGradient>
        </View>

        <Text style={styles.brandName}>
          ANIME <Text style={styles.brandNameAccent}>NOVA</Text>
        </Text>

        <LinearGradient
          colors={["rgba(56, 189, 248, 0)", "#38BDF8", "#A855F7", "rgba(168, 85, 247, 0)"]}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={styles.brandAccentLine}
        />

        <Text style={styles.brandTagline}>عالمك المتكامل للأنمي والدونغهوا</Text>

        <View style={styles.brandWorldsRow}>
          {SPLASH_WORLDS.map((world) => (
            <View key={world.label} style={styles.brandWorldChip}>
              <View style={[styles.brandWorldDot, { backgroundColor: world.color }]} />
              <Text style={styles.brandWorldText}>{world.label}</Text>
            </View>
          ))}
        </View>

        <View style={styles.brandLoader}>
          <Animated.View
            style={[
              styles.brandLoaderBeamWrap,
              { transform: [{ translateX: loaderTranslateX }] },
            ]}
          >
            <LinearGradient
              colors={["rgba(56, 189, 248, 0)", "#38BDF8", "#C084FC", "rgba(192, 132, 252, 0)"]}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
              style={styles.brandLoaderBeam}
            />
          </Animated.View>
        </View>
      </Animated.View>

      <View pointerEvents="none" style={styles.brandFooter}>
        <Text style={styles.brandFooterText}>بث مباشر FHD  •  تحميل أوفلاين</Text>
      </View>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  brandSplash: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#04030A",
    overflow: "hidden",
  },
  brandAuraLayerOuter: {
    position: "absolute",
    width: 440,
    height: 440,
    borderRadius: 220,
    backgroundColor: "rgba(124, 58, 237, 0.045)",
  },
  brandAuraCyan: {
    position: "absolute",
    width: 300,
    height: 300,
    borderRadius: 150,
    top: "18%",
    right: -70,
    backgroundColor: "rgba(6, 182, 212, 0.055)",
  },
  brandAuraFuchsia: {
    position: "absolute",
    width: 280,
    height: 280,
    borderRadius: 140,
    bottom: "16%",
    left: -75,
    backgroundColor: "rgba(217, 70, 239, 0.045)",
  },
  brandAuraCore: {
    position: "absolute",
    width: 240,
    height: 240,
    borderRadius: 120,
    backgroundColor: "rgba(99, 102, 241, 0.095)",
  },
  brandStar: {
    position: "absolute",
    borderRadius: 99,
    backgroundColor: "#FFFFFF",
  },
  brandContent: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
  },
  brandLogoHalo: {
    width: 192,
    height: 192,
    borderRadius: 48,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(15, 11, 32, 0.55)",
    borderWidth: 1,
    borderColor: "rgba(168, 85, 247, 0.22)",
    marginBottom: 24,
  },
  brandLogoRim: {
    width: 176,
    height: 176,
    borderRadius: 42,
    padding: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  brandLogoClip: {
    width: "100%",
    height: "100%",
    borderRadius: 40,
    overflow: "hidden",
    backgroundColor: "#141626",
    alignItems: "center",
    justifyContent: "center",
  },
  brandLogo: {
    width: 192,
    height: 192,
  },
  brandName: {
    color: "#FFFFFF",
    fontSize: 28,
    letterSpacing: 4.5,
    fontWeight: "800",
    textAlign: "center",
  },
  brandNameAccent: {
    color: "#38BDF8",
  },
  brandAccentLine: {
    width: 112,
    height: 2,
    borderRadius: 2,
    marginTop: 11,
    marginBottom: 11,
  },
  brandTagline: {
    color: "rgba(226, 232, 240, 0.9)",
    fontSize: 13.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "center",
  },
  brandWorldsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 18,
  },
  brandWorldChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 99,
    backgroundColor: "rgba(255, 255, 255, 0.055)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.11)",
  },
  brandWorldDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  brandWorldText: {
    color: "rgba(241, 245, 249, 0.88)",
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
  },
  brandLoader: {
    width: 152,
    height: 3.5,
    borderRadius: 3,
    backgroundColor: "rgba(255, 255, 255, 0.10)",
    overflow: "hidden",
    marginTop: 28,
  },
  brandLoaderBeamWrap: {
    width: 82,
    height: "100%",
  },
  brandLoaderBeam: {
    width: "100%",
    height: "100%",
    borderRadius: 3,
  },
  brandFooter: {
    position: "absolute",
    bottom: 34,
    left: 24,
    right: 24,
    alignItems: "center",
  },
  brandFooterText: {
    color: "rgba(148, 163, 184, 0.55)",
    fontSize: 11,
    fontFamily: "Cairo_600SemiBold",
    letterSpacing: 0.4,
  },
  blockedScreen: {
    flex: 1,
    backgroundColor: "#09090B",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  blockedTitle: {
    color: "#F4F4F5",
    fontSize: 22,
    fontWeight: "800",
    marginBottom: 12,
  },
  blockedMessage: {
    color: "#A1A1AA",
    fontSize: 15,
    lineHeight: 24,
    textAlign: "center",
  },
  tvExitHintWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 36,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 200,
    elevation: 200,
  },
  tvExitHint: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 24,
    paddingVertical: 11,
    borderRadius: 999,
    backgroundColor: "rgba(13, 10, 28, 0.94)",
    borderWidth: 1,
    borderColor: "rgba(216, 180, 254, 0.45)",
  },
  tvExitHintText: {
    color: "#FFFFFF",
    fontSize: 16,
    fontFamily: "Cairo_700Bold",
  },
});

/* Sentry.wrap: يضيف مراقبة تلقائية للتنقّل بين الشاشات وأداء الإقلاع،
   ولا يعمل شيء إضافياً إذا لم يُستدعَ Sentry.init() أعلاه (بلا DSN). */
export default Sentry.wrap(RootLayout);
