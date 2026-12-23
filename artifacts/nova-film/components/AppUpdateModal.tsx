import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Linking,
  Modal,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { Ionicons } from "@expo/vector-icons";
import { useApp } from "@/context/AppContext";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";

const DISMISSED_VERSION_KEY = "nova-dismissed-update-version";

export const CURRENT_APP_VERSION: string = Constants.expoConfig?.version || "1.1.2";
export const CURRENT_VERSION_CODE: number = Number(Constants.expoConfig?.android?.versionCode || 14);

export function compareAppVersions(a: string, b: string): number {
  const pa = String(a || "0.0.0")
    .replace(/[^0-9.]/g, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0")
    .replace(/[^0-9.]/g, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da < db) return -1;
    if (da > db) return 1;
  }
  return 0;
}

type ManualOpenListener = () => void;
const manualOpenListeners = new Set<ManualOpenListener>();

export function openAppUpdateModal(): void {
  for (const fn of manualOpenListeners) {
    try {
      fn();
    } catch {}
  }
}

type UpdateStep = "prompt" | "ota_updating" | "up_to_date" | "error";

const DEFAULT_CHANGELOG = [
  "تشغيل فوري وسيرفرات متعددة الجودات للأفلام والمسلسلات",
  "تنزيل التحديث من المتصفح بملف APK واضح الاسم",
  "تحسينات سرعة التمرير وواجهة تفاصيل العمل والترجمات",
];

export function AppUpdateModal() {
  const { remoteConfig, refreshConfig } = useApp();
  const { tv: tvMode } = useTvMetrics();

  const [visible, setVisible] = useState(false);
  const [manualCheckMode, setManualCheckMode] = useState(false);
  const [step, setStep] = useState<UpdateStep>("prompt");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const rawRemoteVersion = remoteConfig.latestVersion || remoteConfig.version || CURRENT_APP_VERSION;
  const latestVersionCode = Number(remoteConfig.latestVersionCode || CURRENT_VERSION_CODE);
  const hasNewerVersion =
    compareAppVersions(CURRENT_APP_VERSION, rawRemoteVersion) < 0 ||
    (latestVersionCode > CURRENT_VERSION_CODE && compareAppVersions(CURRENT_APP_VERSION, rawRemoteVersion) <= 0);

  const displayVersion = hasNewerVersion ? rawRemoteVersion : CURRENT_APP_VERSION;
  // The update button opens the external browser on the direct Nova Film
  // APK link (clear .apk filename), never an in-app download and never
  // another app's file. Only trust our own domain + the film APK path;
  // anything else (missing apkUrl, legacy duckdns nova.apk, ...) falls
  // back to the official direct link.
  const rawApkUrl = String(remoteConfig.apkUrl || "").trim();
  const officialUpdateUrl = /^https:\/\/anime-nova\.top\/nova-film\.apk(\?|$)/i.test(rawApkUrl)
    ? rawApkUrl
    : `https://anime-nova.top/nova-film.apk?v=${displayVersion}`;
  const rawChangelog =
    hasNewerVersion && Array.isArray(remoteConfig.updateChangelog) && remoteConfig.updateChangelog.length > 0
      ? remoteConfig.updateChangelog
      : DEFAULT_CHANGELOG;
  const changelog = rawChangelog.slice(0, 3);
  const isMandatory = Boolean(hasNewerVersion && remoteConfig.forceUpdate === true);

  useEffect(() => {
    const handleManualOpen = () => {
      setErrorMessage(null);
      setStatusNote(null);
      setManualCheckMode(true);
      setStep("prompt");
      setVisible(true);
      void refreshConfig();
    };
    manualOpenListeners.add(handleManualOpen);
    return () => {
      manualOpenListeners.delete(handleManualOpen);
    };
  }, [refreshConfig]);

  useEffect(() => {
    if (!hasNewerVersion) return;
    let cancelled = false;
    if (isMandatory) {
      setManualCheckMode(false);
      setStep("prompt");
      setVisible(true);
      return;
    }
    AsyncStorage.getItem(DISMISSED_VERSION_KEY)
      .then((dismissedVer) => {
        if (cancelled) return;
        if (dismissedVer === rawRemoteVersion) return;
        setManualCheckMode(false);
        setStep("prompt");
        setVisible(true);
      })
      .catch(() => {
        if (!cancelled) setVisible(true);
      });
    return () => {
      cancelled = true;
    };
  }, [hasNewerVersion, isMandatory, rawRemoteVersion]);

  useEffect(() => {
    if (!visible || !isMandatory) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => sub.remove();
  }, [visible, isMandatory]);

  const handlePrimaryPress = useCallback(async () => {
    if (step === "up_to_date") {
      setVisible(false);
      return;
    }
    if (step === "ota_updating") return;

    if (hasNewerVersion) {
      // Download stays in the browser: open the direct .apk link externally.
      try {
        setErrorMessage(null);
        await Linking.openURL(officialUpdateUrl);
      } catch {
        setStep("error");
        setErrorMessage(
          "تعذّر فتح رابط تنزيل التحديث في المتصفح. تحقق من الاتصال ثم حاول مجدداً، أو حمّله من anime-nova.top/nova-film.apk",
        );
      }
      return;
    }

    if (Platform.OS === "android" && Updates.isEnabled) {
      setStep("ota_updating");
      setErrorMessage(null);
      setStatusNote("جارٍ فحص وتثبيت التحديث الداخلي الفوري...");
      try {
        const update = await Updates.checkForUpdateAsync();
        if (update.isAvailable) {
          setStatusNote("جارٍ تنزيل وتطبيق التحديث الداخلي...");
          await Updates.fetchUpdateAsync();
          await Updates.reloadAsync();
          return;
        }
        setStep("up_to_date");
        setStatusNote("تم الفحص: لا يوجد تحديث داخلي جديد، ونسختك الحالية محدّثة ✓");
      } catch {
        // Honest error: a failed check does NOT mean "latest version".
        setStep("error");
        setStatusNote(null);
        setErrorMessage("تعذّر فحص التحديث الداخلي الآن. تحقق من الاتصال بالإنترنت ثم اضغط للمحاولة مجدداً.");
      }
      return;
    }

    setStep("error");
    setStatusNote(null);
    setErrorMessage("فحص التحديث الداخلي غير متاح على هذه النسخة. يمكنك تنزيل أحدث إصدار من anime-nova.top/nova-film.apk");
  }, [hasNewerVersion, officialUpdateUrl, step]);

  const handleClose = useCallback(() => {
    if (isMandatory) return;
    if (hasNewerVersion && !manualCheckMode) {
      AsyncStorage.setItem(DISMISSED_VERSION_KEY, rawRemoteVersion).catch(() => {});
    }
    setVisible(false);
  }, [hasNewerVersion, isMandatory, rawRemoteVersion, manualCheckMode]);

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType={tvMode ? "none" : "fade"}
      onRequestClose={handleClose}
      statusBarTranslucent
    >
      <View
        nativeID="nova-tv-modal-root"
        testID="nova-tv-modal-root"
        style={[styles.backdrop, tvMode && styles.tvBackdrop]}
      >
        <View style={[styles.card, tvMode && styles.tvCard]}>
          <View style={styles.warningIconOuter}>
            <Ionicons
              name={hasNewerVersion ? "warning-outline" : "sparkles-outline"}
              size={tvMode ? 24 : 22}
              color="#EF4444"
            />
          </View>

          <Text style={[styles.title, tvMode && styles.tvTitle]}>
            {hasNewerVersion ? "يتوفر تحديث جديد" : "تحديث التطبيق"}
          </Text>

          {step === "ota_updating" || statusNote ? (
            <Text style={[styles.subtitle, tvMode && styles.tvSubtitle]}>
              {statusNote || "جارٍ فحص وتطبيق التحديث الداخلي..."}
            </Text>
          ) : hasNewerVersion ? (
            <Text style={[styles.subtitle, tvMode && styles.tvSubtitle]}>
              {`يتوفر الإصدار ${displayVersion} الجديد — سيُفتح المتصفح لتنزيل ملف التحديث (nova-film.apk) ثم ثبّته.`}
            </Text>
          ) : (
            <Text style={[styles.subtitle, tvMode && styles.tvSubtitle]}>
              {`أنت تستخدم أحدث إصدار (${CURRENT_APP_VERSION}). اضغط بالأسفل لفحص وتطبيق أي تحديث داخلي فوري.`}
            </Text>
          )}

          <View style={styles.whatsNewBox}>
            <Text style={styles.whatsNewTitle}>ما الجديد</Text>
            {changelog.map((item, idx) => (
              <View key={idx} style={styles.bulletRow}>
                <View style={styles.redDot} />
                <Text style={[styles.bulletText, tvMode && styles.tvBulletText]} numberOfLines={2}>
                  {item}
                </Text>
              </View>
            ))}
          </View>

          <View style={styles.versionTagRow}>
            <Text style={styles.versionTagText}>NOVA FILM · v{displayVersion} (بناء {CURRENT_VERSION_CODE})</Text>
            <Ionicons name="pricetag-outline" size={12} color="#9CA3AF" style={{ transform: [{ scaleX: -1 }] }} />
          </View>

          {errorMessage ? (
            <Text style={styles.errorText}>{errorMessage}</Text>
          ) : null}

          <Pressable
            onPress={handlePrimaryPress}
            disabled={step === "ota_updating"}
            focusable={tvMode}
            hasTVPreferredFocus={tvMode}
            testID="nova-tv-preferred-focus"
            style={({ focused }) => [
              styles.primaryPillBtn,
              tvMode && tvFocusStyle(focused),
            ]}
          >
            {step === "ota_updating" ? (
              <>
                <Text style={styles.primaryPillBtnText}>جارٍ التحديث...</Text>
                <ActivityIndicator size="small" color="#FFFFFF" />
              </>
            ) : step === "up_to_date" ? (
              <Text style={styles.primaryPillBtnText}>تم الفحص ✓</Text>
            ) : step === "error" ? (
              <>
                <Text style={styles.primaryPillBtnText}>
                  {hasNewerVersion ? "إعادة محاولة التنزيل" : "إعادة فحص التحديث"}
                </Text>
                <Ionicons name="refresh-outline" size={17} color="#FFFFFF" />
              </>
            ) : (
              <>
                <Text style={styles.primaryPillBtnText}>
                  {hasNewerVersion ? "تنزيل التحديث من المتصفح" : "فحص وتحديث داخلي"}
                </Text>
                <Ionicons name={hasNewerVersion ? "open-outline" : "download-outline"} size={17} color="#FFFFFF" />
              </>
            )}
          </Pressable>

          {!isMandatory && (
            <Pressable
              onPress={handleClose}
              focusable={tvMode}
              style={({ focused }) => [
                styles.browserLinkBtn,
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Text style={styles.browserLinkText}>إغلاق</Text>
            </Pressable>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.78)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
  },
  tvBackdrop: {
    paddingHorizontal: 48,
    backgroundColor: "rgba(0, 0, 0, 0.86)",
  },
  card: {
    width: "100%",
    maxWidth: 336,
    backgroundColor: "#14151B",
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.09)",
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 14,
    alignItems: "center",
    shadowColor: "#000",
    shadowOpacity: 0.6,
    shadowRadius: 20,
    elevation: 16,
  },
  tvCard: {
    maxWidth: 420,
    paddingHorizontal: 22,
    paddingTop: 20,
    paddingBottom: 18,
  },
  warningIconOuter: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: "rgba(239, 68, 68, 0.12)",
    borderWidth: 1.5,
    borderColor: "rgba(239, 68, 68, 0.35)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  title: {
    color: "#FFFFFF",
    fontSize: 17,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "center",
    marginBottom: 4,
  },
  tvTitle: {
    fontSize: 19,
  },
  subtitle: {
    color: "#9CA3AF",
    fontSize: 12,
    lineHeight: 18,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "center",
    paddingHorizontal: 4,
  },
  tvSubtitle: {
    fontSize: 13,
    lineHeight: 20,
  },
  whatsNewBox: {
    width: "100%",
    backgroundColor: "#0E0F14",
    borderRadius: 13,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.08)",
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 10,
    gap: 6,
  },
  whatsNewTitle: {
    color: "#FFFFFF",
    fontSize: 12.5,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
    marginBottom: 1,
  },
  bulletRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  redDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: "#EF4444",
    marginTop: 1,
  },
  bulletText: {
    flex: 1,
    color: "#D1D5DB",
    fontSize: 11.5,
    lineHeight: 16.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
  },
  tvBulletText: {
    fontSize: 12,
    lineHeight: 18,
  },
  versionTagRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    marginTop: 10,
    marginBottom: 8,
  },
  versionTagText: {
    color: "#9CA3AF",
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
  },
  errorText: {
    color: "#EF4444",
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "center",
    marginBottom: 6,
  },
  primaryPillBtn: {
    width: "100%",
    height: 42,
    borderRadius: 21,
    backgroundColor: "#F04438",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  primaryPillBtnText: {
    color: "#FFFFFF",
    fontSize: 13.5,
    fontFamily: "Cairo_800ExtraBold",
  },
  browserLinkBtn: {
    marginTop: 8,
    paddingVertical: 4,
    paddingHorizontal: 14,
    borderRadius: 8,
  },
  browserLinkText: {
    color: "#9CA3AF",
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
    textAlign: "center",
  },
});
