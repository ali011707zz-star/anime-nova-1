import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";
import * as Google from "expo-auth-session/providers/google";
import { makeRedirectUri } from "expo-auth-session";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  I18nManager,
  Image,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useApp, type MobileUser } from "@/context/AppContext";
import { getBaseUrl } from "@/utils/baseUrl";
import { registerPushNotifications } from "@/utils/pushNotifications";
import { secureFetch, setUserAuthToken } from "@/utils/secureApi";
import { TvFocusGuideView, TvPressable, tvFocusStyle, useTvMetrics } from "@/utils/tv";

const Pressable = TvPressable;

export const WELCOME_SEEN_KEY = "nova-welcome-seen-v1";
const AUTH_KEY = "nova-mobile-user";
const DEVICE_ID_KEY = "nova-device-id";
const LEGACY_DEVICE_ID_KEY = "nova-tv-device-id";

const CRIMSON = "#f43f5e";
const CRIMSON_DEEP = "#e11d48";
const CRIMSON_SOFT = "#fda4af";
const BG_OLED = "#070709";
const SURFACE_DARK = "rgba(24, 24, 29, 0.88)";
const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

const HARDCODED_GOOGLE_ANDROID_CLIENT_ID =
  "513010503740-dgpbds7mpf57jirlgrn289pljimai3p3.apps.googleusercontent.com";
const HARDCODED_GOOGLE_WEB_CLIENT_ID =
  "513010503740-emktn6rcp96e86730t8udsgnrgptmnj0.apps.googleusercontent.com";

const GOOGLE_NATIVE_CLIENT_ID =
  (process.env.EXPO_PUBLIC_GOOGLE_FILM_ANDROID_CLIENT_ID || process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID || "").trim() ||
  HARDCODED_GOOGLE_ANDROID_CLIENT_ID;
const GOOGLE_NATIVE_SCHEME = `com.googleusercontent.apps.${GOOGLE_NATIVE_CLIENT_ID.replace(
  /\.apps\.googleusercontent\.com$/,
  "",
)}`;
const GOOGLE_REDIRECT_URI = makeRedirectUri({
  native: `${GOOGLE_NATIVE_SCHEME}:/oauth2redirect/google`,
});

WebBrowser.maybeCompleteAuthSession();

type TvGoogleSession = {
  code: string;
  sessionSecret: string;
  activateUrl: string;
  shortUrl: string;
  expiresAt: string;
};

function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 20_000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(input, { ...init, signal: init.signal || controller.signal }).finally(() => {
    clearTimeout(timer);
  });
}

function makeDeviceId(): string {
  return `nova-device-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function getDeviceId(): Promise<string> {
  const stored =
    (await AsyncStorage.getItem(DEVICE_ID_KEY)) ||
    (await AsyncStorage.getItem(LEGACY_DEVICE_ID_KEY));
  if (stored && /^[A-Za-z0-9._:-]{6,160}$/.test(stored)) return stored;
  const next = makeDeviceId();
  await AsyncStorage.setItem(DEVICE_ID_KEY, next);
  return next;
}

const FEATURES: { icon: keyof typeof Ionicons.glyphMap; label: string }[] = [
  { icon: "sync-outline", label: "مزامنة المشاهدة" },
  { icon: "heart-outline", label: "قائمة المفضلة" },
  { icon: "notifications-outline", label: "تنبيهات الحلقات" },
];

export default function FirstLaunchWelcome({
  onDone,
}: {
  onDone: () => void;
}) {
  const { setCurrentUser } = useApp();
  const { tv: tvMode } = useTvMetrics();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(18)).current;
  const pulseAnim = useRef(new Animated.Value(0.5)).current;
  const closingRef = useRef(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const handledGoogleResponse = useRef<string | null>(null);

  // TV QR Session state
  const [tvSession, setTvSession] = useState<TvGoogleSession | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionError, setSessionError] = useState("");
  const [qrFallbackIndex, setQrFallbackIndex] = useState(0);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 380,
        useNativeDriver: true,
      }),
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 420,
        useNativeDriver: true,
      }),
    ]).start();
  }, [fadeAnim, slideAnim]);

  useEffect(() => {
    if (!tvMode) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1, duration: 950, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 0.4, duration: 950, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [tvMode, pulseAnim]);

  const finishAndClose = useCallback(
    async (navigateTo?: string) => {
      if (closingRef.current) return;
      closingRef.current = true;
      await AsyncStorage.setItem(WELCOME_SEEN_KEY, "1").catch(() => {});
      Animated.timing(fadeAnim, {
        toValue: 0,
        duration: 240,
        useNativeDriver: true,
      }).start(() => {
        onDone();
        if (navigateTo) {
          setTimeout(() => {
            router.push(navigateTo as any);
          }, 80);
        }
      });
    },
    [fadeAnim, onDone, router],
  );

  // ── Mobile Google OAuth (reusing exact AuthSheet configuration) ──────────
  const base = getBaseUrl();
  const googleWebClientId =
    (process.env.EXPO_PUBLIC_GOOGLE_FILM_WEB_CLIENT_ID || process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || "").trim() ||
    HARDCODED_GOOGLE_WEB_CLIENT_ID;
  const googleAndroidClientId =
    (process.env.EXPO_PUBLIC_GOOGLE_FILM_ANDROID_CLIENT_ID || process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID || "").trim() ||
    GOOGLE_NATIVE_CLIENT_ID ||
    HARDCODED_GOOGLE_ANDROID_CLIENT_ID;
  const googleIosClientId =
    (process.env.EXPO_PUBLIC_GOOGLE_FILM_IOS_CLIENT_ID || process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID || "").trim() ||
    HARDCODED_GOOGLE_WEB_CLIENT_ID;

  const [googleRequest, googleResponse, promptGoogleAsync] = Google.useAuthRequest({
    androidClientId: googleAndroidClientId,
    iosClientId: googleIosClientId,
    webClientId: googleWebClientId,
    redirectUri: GOOGLE_REDIRECT_URI,
    usePKCE: true,
    scopes: ["openid", "profile", "email"],
    selectAccount: true,
  });

  const exchangeGoogleCode = useCallback(
    async (code: string): Promise<string> => {
      const codeVerifier = (googleRequest as any)?.codeVerifier;
      if (!codeVerifier) throw new Error("Google OAuth code verifier missing");
      const clientId =
        Platform.OS === "android"
          ? googleAndroidClientId
          : Platform.OS === "ios"
            ? googleIosClientId
            : googleWebClientId;
      if (!clientId) throw new Error("Google OAuth client ID missing");
      const tokenResponse = await fetchWithTimeout("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId,
          code,
          code_verifier: codeVerifier,
          redirect_uri: GOOGLE_REDIRECT_URI,
          grant_type: "authorization_code",
        }).toString(),
      });
      const tokenData = await tokenResponse.json().catch(() => ({}));
      if (!tokenResponse.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || "Google code exchange failed");
      }
      return String(tokenData.access_token);
    },
    [googleAndroidClientId, googleIosClientId, googleRequest, googleWebClientId],
  );

  const saveGoogleUser = useCallback(
    async (accessToken: string) => {
      setLoading(true);
      setError("");
      try {
        const r = await fetchWithTimeout(`${base}/api/auth/google/token`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accessToken }),
          credentials: "include",
        });
        const d = await r.json();
        if (!r.ok || !d.id) {
          setError(d.error || "فشل تسجيل الدخول بحساب Google");
          return;
        }
        const u: MobileUser = {
          email: d.email || "",
          displayName: d.displayName || d.username || d.email?.split("@")[0] || "مستخدم",
          id: String(d.id),
          username: d.username,
          avatarColor: d.avatarColor ?? 0,
          profileImageUrl: d.profileImageUrl || null,
        };
        await setUserAuthToken(d.authToken);
        await AsyncStorage.setItem(AUTH_KEY, JSON.stringify(u));
        await AsyncStorage.setItem(WELCOME_SEEN_KEY, "1").catch(() => {});
        void registerPushNotifications();
        setCurrentUser(u);
        void finishAndClose();
      } catch {
        setError("تعذّر الاتصال بالخادم، حاول مرة أخرى");
      } finally {
        setLoading(false);
      }
    },
    [base, finishAndClose, setCurrentUser],
  );

  useEffect(() => {
    if (tvMode || !googleResponse) return;
    const responseKey = JSON.stringify(googleResponse);
    if (handledGoogleResponse.current === responseKey) return;
    handledGoogleResponse.current = responseKey;
    if (googleResponse.type !== "success") {
      if (googleResponse.type === "error") {
        setError(googleResponse.error?.description || "تعذّر تسجيل الدخول عبر Google. حاول مرة أخرى.");
      } else if (googleResponse.type === "cancel" || googleResponse.type === "dismiss") {
        setError("تم إلغاء تسجيل الدخول عبر Google.");
      }
      return;
    }
    const accessToken = googleResponse.authentication?.accessToken;
    if (accessToken) {
      void saveGoogleUser(accessToken).catch(() => {
        setError("تعذّر إكمال تسجيل الدخول عبر Google.");
      });
      return;
    }
    const code = (googleResponse.params as Record<string, string> | undefined)?.code;
    if (!code) {
      setError("لم يصل رمز الدخول من Google، حاول مرة أخرى.");
      return;
    }
    setLoading(true);
    exchangeGoogleCode(code)
      .then(saveGoogleUser)
      .catch(() => {
        setLoading(false);
        setError("تعذّر إكمال تسجيل الدخول عبر Google. حاول مرة أخرى.");
      });
  }, [exchangeGoogleCode, googleResponse, saveGoogleUser, tvMode]);

  const handleGooglePress = async () => {
    if (loading) return;
    if (!googleRequest) {
      setError("تسجيل الدخول بـ Google غير مهيأ لهذه النسخة، يمكنك المتابعة كزائر أو ربط جهاز بكود.");
      return;
    }
    setError("");
    try {
      await promptGoogleAsync();
    } catch {
      setError("تعذّر فتح تسجيل الدخول عبر Google. حاول مرة أخرى.");
    }
  };

  // ── TV QR Session (reusing exact tv-link endpoints & polling) ────────────
  const startTvGoogleSession = useCallback(async () => {
    setSessionLoading(true);
    setSessionError("");
    setQrFallbackIndex(0);
    try {
      const id = deviceId || (await getDeviceId());
      setDeviceId(id);
      const response = await secureFetch(`${getBaseUrl()}/api/device-link/tv-session/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceId: id,
          deviceName: "جهاز Android TV",
          platform: "android-tv",
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.code || !data.sessionSecret) {
        setSessionError(data.error || "تعذّر إنشاء رمز تسجيل الدخول للتلفاز");
        return;
      }
      setTvSession({
        code: String(data.code),
        sessionSecret: String(data.sessionSecret),
        activateUrl: String(data.activateUrl || `https://anime-nova.top/tv?code=${data.code}`),
        shortUrl: String(data.shortUrl || "anime-nova.top/tv"),
        expiresAt: String(data.expiresAt || ""),
      });
    } catch {
      setSessionError("تعذّر الاتصال بالخادم لإنشاء رمز QR.");
    } finally {
      setSessionLoading(false);
    }
  }, [deviceId]);

  useEffect(() => {
    if (!tvMode) return;
    let active = true;
    void getDeviceId().then((id) => {
      if (active) setDeviceId(id);
    });
    if (!tvSession && !sessionLoading && !sessionError) {
      void startTvGoogleSession();
    }
    return () => {
      active = false;
    };
  }, [tvMode, tvSession, sessionLoading, sessionError, startTvGoogleSession]);

  useEffect(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (!tvMode || !tvSession) return;
    let cancelled = false;
    const checkStatus = async () => {
      if (cancelled) return;
      try {
        const id = deviceId || (await getDeviceId());
        const res = await secureFetch(`${getBaseUrl()}/api/device-link/tv-session/poll`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code: tvSession.code,
            sessionSecret: tvSession.sessionSecret,
            deviceId: id,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.status === 410 || data.status === "expired") {
          setTvSession(null);
          setSessionError("انتهت صلاحية الرمز. اضغط «تحديث الرمز».");
          return;
        }
        if (res.ok && data.status === "approved" && data.authToken) {
          cancelled = true;
          if (pollTimerRef.current) clearInterval(pollTimerRef.current);
          const user: MobileUser = {
            id: String(data.id),
            email: data.email || "",
            displayName: data.displayName || data.email?.split("@")[0] || "مستخدم",
            username: data.username,
            avatarColor: data.avatarColor ?? 0,
            profileImageUrl: data.profileImageUrl || null,
          };
          await setUserAuthToken(data.authToken);
          await AsyncStorage.setItem(AUTH_KEY, JSON.stringify(user));
          await AsyncStorage.setItem(WELCOME_SEEN_KEY, "1").catch(() => {});
          setCurrentUser(user);
          void finishAndClose();
        }
      } catch {
        // Ignore transient network hiccups
      }
    };
    pollTimerRef.current = setInterval(checkStatus, 2000);
    return () => {
      cancelled = true;
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [deviceId, finishAndClose, setCurrentUser, tvMode, tvSession]);

  if (tvMode) {
    const qrDataUrl = tvSession?.activateUrl || "https://anime-nova.top/tv";
    const qrUrls = [
      `https://api.qrserver.com/v1/create-qr-code/?size=280x280&margin=10&color=09090B&bgcolor=FFFFFF&data=${encodeURIComponent(qrDataUrl)}`,
      `https://quickchart.io/qr?size=280&margin=2&text=${encodeURIComponent(qrDataUrl)}`,
    ];
    const currentQrUri = qrUrls[Math.min(qrFallbackIndex, qrUrls.length - 1)];
    const formattedCode = tvSession?.code
      ? `${tvSession.code.slice(0, 3)} ${tvSession.code.slice(3)}`
      : "--- ---";

    return (
      <Animated.View style={[s.tvRoot, { opacity: fadeAnim }]}>
        <Image
          source={require("@/assets/banners/eclipse.jpg")}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
          blurRadius={2}
        />
        <LinearGradient
          colors={["rgba(7,7,9,0.78)", "rgba(7,7,9,0.92)", BG_OLED]}
          style={StyleSheet.absoluteFill}
        />
        <View style={s.tvGlow} />

        <TvFocusGuideView style={s.tvContent} autoFocus>
          {/* QR Card Column */}
          <View style={s.tvQrCol}>
            <View style={s.tvQrCard}>
              {sessionLoading && !tvSession ? (
                <View style={s.tvQrLoader}>
                  <ActivityIndicator size="large" color={CRIMSON_DEEP} />
                </View>
              ) : sessionError ? (
                <View style={s.tvQrLoader}>
                  <Ionicons name="alert-circle-outline" size={38} color={CRIMSON_DEEP} />
                  <Text style={s.tvQrError}>{sessionError}</Text>
                </View>
              ) : (
                <Image
                  source={{ uri: currentQrUri }}
                  style={s.tvQrImg}
                  resizeMode="contain"
                  onError={() => {
                    if (qrFallbackIndex < qrUrls.length - 1) {
                      setQrFallbackIndex((i) => i + 1);
                    }
                  }}
                />
              )}
            </View>
            <Text style={s.tvShortUrl}>{tvSession?.shortUrl || "anime-nova.top/tv"}</Text>
            <Animated.View style={[s.tvWaitRow, { opacity: pulseAnim }]}>
              <View style={s.tvWaitDot} />
              <Text style={s.tvWaitText}>بانتظار المسح من هاتفك لتسجيل الدخول تلقائياً</Text>
            </Animated.View>
          </View>

          {/* Info & Actions Column */}
          <View style={s.tvInfoCol}>
            <View style={s.tvBrandRow}>
              <Image source={require("@/assets/images/icon.png")} style={s.tvLogo} />
              <View>
                <Text style={s.tvBrandName}>
                  NOVA <Text style={{ color: CRIMSON }}>FILM</Text>
                </Text>
                <Text style={s.tvBrandSub}>تجربة السينما على التلفاز</Text>
              </View>
            </View>

            <Text style={s.tvTitle}>مرحباً بك</Text>
            <Text style={s.tvSubtitle}>
              امسح رمز QR بكاميرا هاتفك لتسجيل الدخول عبر Google وحفظ مشاهداتك، أو أدخل الرمز التالي:
            </Text>

            <View style={s.tvCodeBox}>
              <Text style={s.tvCodeLabel}>رمز الربط السريع</Text>
              <Text style={s.tvCodeValue}>{formattedCode}</Text>
            </View>

            <View style={s.tvButtons}>
              <Pressable
                focusable
                hasTVPreferredFocus
                testID="nova-tv-preferred-focus"
                onPress={() => void finishAndClose()}
                style={({ focused }) => [
                  s.tvPrimaryBtn,
                  tvFocusStyle(focused),
                ]}
              >
                <Ionicons name="play-circle-outline" size={22} color="#fff" />
                <Text style={s.tvPrimaryBtnText}>المتابعة كزائر</Text>
              </Pressable>

              <View style={s.tvSecondaryRow}>
                <Pressable
                  focusable
                  onPress={() => void startTvGoogleSession()}
                  style={({ focused }) => [s.tvSecondaryBtn, tvFocusStyle(focused)]}
                >
                  <Ionicons name="refresh-outline" size={18} color={CRIMSON_SOFT} />
                  <Text style={s.tvSecondaryBtnText}>تحديث الرمز</Text>
                </Pressable>

                <Pressable
                  focusable
                  onPress={() => void finishAndClose("/tv-link")}
                  style={({ focused }) => [s.tvSecondaryBtn, tvFocusStyle(focused)]}
                >
                  <Ionicons name="keypad-outline" size={18} color="#e4e4e7" />
                  <Text style={[s.tvSecondaryBtnText, { color: "#e4e4e7" }]}>إدخال رمز يدوياً</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </TvFocusGuideView>
      </Animated.View>
    );
  }

  return (
    <Animated.View style={[s.root, { opacity: fadeAnim }]}>
      {/* Cinematic backdrop */}
      <View style={s.heroWrap}>
        <Image
          source={require("@/assets/banners/eclipse.jpg")}
          style={s.heroImg}
          resizeMode="cover"
        />
        <LinearGradient
          colors={["rgba(7,7,9,0.22)", "rgba(7,7,9,0.68)", BG_OLED]}
          locations={[0, 0.58, 1]}
          style={StyleSheet.absoluteFill}
        />
      </View>

      {/* Soft Crimson Cinema aura behind brand mark */}
      <View style={s.glowOrb} />

      <Animated.View
        style={[
          s.body,
          {
            paddingTop: Math.max(insets.top + 24, 52),
            paddingBottom: Math.max(insets.bottom + 20, 30),
            transform: [{ translateY: slideAnim }],
          },
        ]}
      >
        {/* Top brand centerpiece */}
        <View style={s.brandSection}>
          <View style={s.logoRing}>
            <Image source={require("@/assets/images/icon.png")} style={s.logo} />
          </View>
          <Text style={s.brandTitle}>
            NOVA <Text style={{ color: CRIMSON }}>FILM</Text>
          </Text>
          <Text style={s.welcomeHeading}>مرحباً بك</Text>
          <Text style={s.welcomeSub}>
            عالمك المتكامل للأفلام والمسلسلات{"\n"}احفظ مشاهداتك ومفضلتك وزامنها بين أجهزتك
          </Text>

          {/* Compact 3-feature strip */}
          <View style={s.featuresRow}>
            {FEATURES.map((feat) => (
              <View key={feat.label} style={s.featureItem}>
                <View style={s.featureIconWrap}>
                  <Ionicons name={feat.icon} size={17} color={CRIMSON_SOFT} />
                </View>
                <Text style={s.featureLabel}>{feat.label}</Text>
              </View>
            ))}
          </View>
        </View>

        {/* Bottom actions */}
        <View style={s.actionsSection}>
          {!!error && (
            <View style={s.errorBox}>
              <Ionicons name="alert-circle-outline" size={16} color={CRIMSON_SOFT} />
              <Text style={s.errorText}>{error}</Text>
            </View>
          )}

          {/* Primary Google Sign-In button */}
          <Pressable
            onPress={() => void handleGooglePress()}
            disabled={loading}
            style={({ pressed }) => [
              s.googleBtn,
              pressed && { opacity: 0.9, transform: [{ scale: 0.99 }] },
              loading && { opacity: 0.72 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="المتابعة باستخدام Google"
          >
            {loading ? (
              <ActivityIndicator color={BG_OLED} size="small" />
            ) : (
              <>
                <View style={s.googleBadge}>
                  <Text style={s.googleG}>G</Text>
                </View>
                <Text style={s.googleBtnText}>المتابعة باستخدام Google</Text>
              </>
            )}
          </Pressable>

          {/* Secondary Device Link button */}
          <Pressable
            onPress={() => void finishAndClose("/tv-link")}
            disabled={loading}
            style={({ pressed }) => [
              s.linkBtn,
              pressed && { opacity: 0.85, transform: [{ scale: 0.99 }] },
            ]}
            accessibilityRole="button"
            accessibilityLabel="ربط جهاز موجود بكود"
          >
            <Ionicons name="qr-code-outline" size={19} color={CRIMSON_SOFT} />
            <Text style={s.linkBtnText}>ربط جهاز موجود بكود</Text>
          </Pressable>

          {/* Calm Guest option */}
          <Pressable
            onPress={() => void finishAndClose()}
            disabled={loading}
            style={({ pressed }) => [s.guestBtn, pressed && { opacity: 0.6 }]}
            accessibilityRole="button"
            accessibilityLabel="المتابعة كزائر"
          >
            <Text style={s.guestBtnText}>المتابعة كزائر</Text>
            <Ionicons name="chevron-back" size={16} color="#a1a1aa" />
          </Pressable>

          <Text style={s.footnote}>
            يمكنك تسجيل الدخول أو ربط حسابك لاحقاً في أي وقت من الإعدادات
          </Text>
        </View>
      </Animated.View>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: BG_OLED,
    zIndex: 99990,
    elevation: 99990,
  },
  heroWrap: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: "54%",
  },
  heroImg: {
    width: "100%",
    height: "100%",
  },
  glowOrb: {
    position: "absolute",
    top: "20%",
    alignSelf: "center",
    width: 240,
    height: 240,
    borderRadius: 120,
    backgroundColor: "rgba(244, 63, 94, 0.14)",
  },
  body: {
    flex: 1,
    justifyContent: "space-between",
    paddingHorizontal: 24,
  },
  brandSection: {
    alignItems: "center",
    marginTop: 28,
  },
  logoRing: {
    width: 86,
    height: 86,
    borderRadius: 24,
    padding: 3,
    backgroundColor: "rgba(244, 63, 94, 0.14)",
    borderWidth: 1,
    borderColor: "rgba(244, 63, 94, 0.42)",
    marginBottom: 16,
    shadowColor: CRIMSON,
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  logo: {
    width: "100%",
    height: "100%",
    borderRadius: 20,
  },
  brandTitle: {
    fontSize: 30,
    fontFamily: "Cairo_700Bold",
    color: "#FFFFFF",
    letterSpacing: 0.4,
    marginBottom: 4,
  },
  welcomeHeading: {
    fontSize: 21,
    fontFamily: "Cairo_700Bold",
    color: "#F4F4F5",
    marginTop: 6,
  },
  welcomeSub: {
    fontSize: 14.5,
    fontFamily: "Cairo_400Regular",
    color: "#A1A1AA",
    textAlign: "center",
    lineHeight: 23,
    marginTop: 6,
    maxWidth: 320,
  },
  featuresRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 18,
    marginTop: 26,
    paddingVertical: 14,
    paddingHorizontal: 18,
    borderRadius: 18,
    backgroundColor: "rgba(24, 24, 29, 0.56)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.06)",
  },
  featureItem: {
    alignItems: "center",
    gap: 6,
    minWidth: 78,
  },
  featureIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 12,
    backgroundColor: "rgba(244, 63, 94, 0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  featureLabel: {
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
    color: "#E4E4E7",
    textAlign: "center",
  },
  actionsSection: {
    gap: 12,
    width: "100%",
    maxWidth: 420,
    alignSelf: "center",
  },
  errorBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: "rgba(244, 63, 94, 0.14)",
    borderWidth: 1,
    borderColor: "rgba(244, 63, 94, 0.35)",
    borderRadius: 12,
    paddingVertical: 9,
    paddingHorizontal: 12,
  },
  errorText: {
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
    color: CRIMSON_SOFT,
    textAlign: "center",
    flexShrink: 1,
  },
  googleBtn: {
    height: 54,
    borderRadius: 16,
    backgroundColor: "#FFFFFF",
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  googleBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: "#F4F4F5",
    borderWidth: 1,
    borderColor: "rgba(0,0,0,0.06)",
    alignItems: "center",
    justifyContent: "center",
  },
  googleG: {
    fontSize: 15,
    fontWeight: "900",
    color: "#EA4335",
  },
  googleBtnText: {
    fontSize: 15.5,
    fontFamily: "Cairo_700Bold",
    color: "#09090B",
  },
  linkBtn: {
    height: 52,
    borderRadius: 16,
    backgroundColor: SURFACE_DARK,
    borderWidth: 1,
    borderColor: "rgba(244, 63, 94, 0.34)",
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  linkBtnText: {
    fontSize: 14.5,
    fontFamily: "Cairo_700Bold",
    color: "#F4F4F5",
  },
  guestBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingVertical: 12,
    marginTop: 2,
  },
  guestBtnText: {
    fontSize: 14.5,
    fontFamily: "Cairo_600SemiBold",
    color: "#D4D4D8",
  },
  footnote: {
    fontSize: 11.5,
    fontFamily: "Cairo_400Regular",
    color: "#71717A",
    textAlign: "center",
    marginTop: -4,
  },

  // ── TV Styles ────────────────────────────────────────────────────────────
  tvRoot: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: BG_OLED,
    zIndex: 99990,
    elevation: 99990,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 48,
    paddingVertical: 32,
  },
  tvGlow: {
    position: "absolute",
    right: "10%",
    top: "12%",
    width: 380,
    height: 380,
    borderRadius: 190,
    backgroundColor: "rgba(244, 63, 94, 0.14)",
  },
  tvContent: {
    width: "100%",
    maxWidth: 1040,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 52,
  },
  tvQrCol: {
    alignItems: "center",
    width: 300,
  },
  tvQrCard: {
    width: 244,
    height: 244,
    borderRadius: 24,
    backgroundColor: "#FFFFFF",
    padding: 16,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: CRIMSON,
    shadowOpacity: 0.25,
    shadowRadius: 26,
    shadowOffset: { width: 0, height: 10 },
    elevation: 12,
  },
  tvQrImg: {
    width: "100%",
    height: "100%",
  },
  tvQrLoader: {
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 10,
  },
  tvQrError: {
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
    color: "#3f3f46",
    textAlign: "center",
  },
  tvShortUrl: {
    marginTop: 14,
    fontSize: 15,
    fontFamily: "Cairo_700Bold",
    color: "#FFFFFF",
    letterSpacing: 0.4,
  },
  tvWaitRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    marginTop: 8,
  },
  tvWaitDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: CRIMSON,
  },
  tvWaitText: {
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
    color: "#A1A1AA",
    textAlign: "center",
  },
  tvInfoCol: {
    flex: 1,
    alignItems: "flex-end",
  },
  tvBrandRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 14,
    marginBottom: 18,
  },
  tvLogo: {
    width: 58,
    height: 58,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(244, 63, 94, 0.42)",
  },
  tvBrandName: {
    fontSize: 28,
    fontFamily: "Cairo_700Bold",
    color: "#FFFFFF",
    textAlign: "right",
  },
  tvBrandSub: {
    fontSize: 13,
    fontFamily: "Cairo_400Regular",
    color: "#A1A1AA",
    textAlign: "right",
  },
  tvTitle: {
    fontSize: 26,
    fontFamily: "Cairo_700Bold",
    color: "#F4F4F5",
    textAlign: "right",
  },
  tvSubtitle: {
    fontSize: 15,
    fontFamily: "Cairo_400Regular",
    color: "#A1A1AA",
    textAlign: "right",
    lineHeight: 24,
    marginTop: 6,
    maxWidth: 500,
  },
  tvCodeBox: {
    marginTop: 18,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 16,
    backgroundColor: "rgba(24, 24, 29, 0.78)",
    borderWidth: 1,
    borderColor: "rgba(244, 63, 94, 0.4)",
    alignItems: "center",
  },
  tvCodeLabel: {
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
    color: CRIMSON_SOFT,
  },
  tvCodeValue: {
    fontSize: 28,
    fontFamily: "Cairo_700Bold",
    color: "#FFFFFF",
    letterSpacing: 4,
    marginTop: 2,
  },
  tvButtons: {
    marginTop: 22,
    gap: 12,
    width: "100%",
    maxWidth: 420,
  },
  tvPrimaryBtn: {
    height: 52,
    borderRadius: 14,
    backgroundColor: CRIMSON_DEEP,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  tvPrimaryBtnText: {
    fontSize: 16,
    fontFamily: "Cairo_700Bold",
    color: "#FFFFFF",
  },
  tvSecondaryRow: {
    flexDirection: ROW_RTL,
    gap: 12,
  },
  tvSecondaryBtn: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    backgroundColor: "rgba(24, 24, 29, 0.85)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.12)",
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  tvSecondaryBtnText: {
    fontSize: 13.5,
    fontFamily: "Cairo_600SemiBold",
    color: CRIMSON_SOFT,
  },
});
