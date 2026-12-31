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

export const CURRENT_APP_VERSION: string = Constants.expoConfig?.version || "1.0.15";
export const CURRENT_VERSION_CODE: number = Number(Constants.expoConfig?.android?.versionCode || 16);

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
  "تشغيل فوري وسيرفرات مرقّمة سريعة (1 و 2 و 3)",
  "تحديث الواجهات والملف الشخصي بشكل فوري",
  "تحسينات سرعة ظهور البوسترات والحلقات والثيم الفاتح",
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
  // The update button opens the direct APK link from remote config,
  // not the website homepage. Only trust https links on our own domain.
  const rawApkUrl = String(remoteConfig.apkUrl || "").trim();
  const officialUpdateUrl = /^https:\/\/anime-nova\.top\//i.test(rawApkUrl)
    ? rawApkUrl
    : "https://anime-nova.top/nova.apk";
  const rawChangelog =
    Array.isArray(remoteConfig.updateChangelog) && remoteConfig.updateChangelog.length > 0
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
    // On Android TV, optional updates are already shown in the non-blocking top banner
    // (with Downloader code). Never auto-block TV home startup with an optional dialog;
    // users can still open this dialog manually from Settings / Drawer / top banner.
    if (tvMode) return;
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
  }, [hasNewerVersion, isMandatory, rawRemoteVersion, tvMode]);

  const handleClose = useCallback(() => {
    if (isMandatory) return;
    if (hasNewerVersion && !manualCheckMode) {
      AsyncStorage.setItem(DISMISSED_VERSION_KEY, rawRemoteVersion).catch(() => {});
    }
    setVisible(false);
  }, [hasNewerVersion, isMandatory, rawRemoteVersion, manualCheckMode]);

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!isMandatory) {
        handleClose();
      }
      return true;
    });
    return () => sub.remove();
  }, [visible, isMandatory, handleClose]);

  const handlePrimaryPress = useCallback(async () => {
    if (step === "up_to_date") {
      setVisible(false);
      return;
    }
    if (step === "ota_updating") return;

    if (hasNewerVersion) {
      try {
        await Linking.openURL(officialUpdateUrl);
      } catch {
        setStep("error");
        setErrorMessage("تعذّر فتح رابط تنزيل التحديث المباشر. تحقق من الاتصال ثم حاول مجدداً، أو حمّله من anime-nova.top/nova.apk");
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
    setErrorMessage("فحص التحديث الداخلي غير متاح على هذه النسخة. يمكنك تنزيل أحدث إصدار من anime-nova.top/nova.apk");
  }, [hasNewerVersion, officialUpdateUrl, step]);



  if (!visible) return null;

  const content = (
    <View
      nativeID="nova-tv-modal-root"
      testID="nova-tv-modal-root"
      style={[
        styles.backdrop,
        tvMode && styles.tvBackdrop,
        (tvMode || Platform.OS === "android") && [
          StyleSheet.absoluteFillObject,
          { zIndex: 9999, elevation: 9999 },
        ],
      ]}
    >
        <View style={[styles.card, tvMode && styles.tvCard]}>
          <View style={styles.warningIconOuter}>
            <Ionicons
              name={hasNewerVersion ? "warning-outline" : "sparkles-outline"}
              size={tvMode ? 24 : 22}
              color="#F4F5F8"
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
              {`يتوفر الإصدار ${displayVersion} الجديد — يمكنك التحديث من المتجر أو الموقع الرسمي.`}
            </Text>
          ) : (
            <Text style={[styles.subtitle, tvMode && styles.tvSubtitle]}>
              {`إصدارك الحالي (${CURRENT_APP_VERSION}). اضغط بالأسفل لفحص وتطبيق أي تحديث داخلي فوري.`}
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
            <Text style={styles.versionTagText}>الإصدار {displayVersion}</Text>
            <Ionicons name="pricetag-outline" size={12} color="#9CA3AF" style={{ transform: [{ scaleX: -1 }] }} />
          </View>

          {errorMessage ? (
            <Text style={styles.errorText}>{errorMessage}</Text>
          ) : null}

          <Pressable
            onPress={handlePrimaryPress}
            disabled={step === "ota_updating"}
            focusable={tvMode}
            hasTVPreferredFocus={tvMode && isMandatory}
            testID={isMandatory ? "nova-tv-preferred-focus" : undefined}
            style={({ focused }) => [
              styles.primaryPillBtn,
              tvMode && tvFocusStyle(focused),
            ]}
          >
            {step === "ota_updating" ? (
              <>
                <Text style={styles.primaryPillBtnText}>جارٍ التحديث...</Text>
                <ActivityIndicator size="small" color="#0B0C10" />
              </>
            ) : step === "up_to_date" ? (
              <Text style={styles.primaryPillBtnText}>تم الفحص ✓</Text>
            ) : step === "error" ? (
              <>
                <Text style={styles.primaryPillBtnText}>
                  {hasNewerVersion ? "إعادة محاولة التنزيل" : "إعادة فحص التحديث"}
                </Text>
                <Ionicons name="refresh-outline" size={17} color="#0B0C10" />
              </>
            ) : (
              <>
                <Text style={styles.primaryPillBtnText}>
                  {hasNewerVersion ? "تنزيل التحديث مباشرة" : "فحص وتحديث داخلي"}
                </Text>
                <Ionicons name={hasNewerVersion ? "open-outline" : "download-outline"} size={17} color="#0B0C10" />
              </>
            )}
          </Pressable>

          {!isMandatory && (
            <Pressable
              onPress={handleClose}
              focusable={tvMode}
              hasTVPreferredFocus={tvMode}
              testID="nova-tv-preferred-focus"
              style={({ focused }) => [
                styles.browserLinkBtn,
                tvMode && { minWidth: 132, minHeight: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Text style={[styles.browserLinkText, tvMode && { color: "#F4F5F8", fontSize: 14 }]}>إغلاق</Text>
            </Pressable>
          )}
        </View>
    </View>
  );

  if (tvMode || Platform.OS === "android") {
    return content;
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={handleClose}
      statusBarTranslucent
    >
      {content}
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
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 8,
  },
  redDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#F4F5F8",
    flexShrink: 0,
  },
  bulletText: {
    flex: 1,
    color: "#D1D5DB",
    fontSize: 11.5,
    lineHeight: 17,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
  },
  tvBulletText: {
    fontSize: 13,
    lineHeight: 20,
  },
  versionTagRow: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 5,
    marginTop: 10,
  },
  versionTagText: {
    color: "#9CA3AF",
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
  },
  errorText: {
    color: "#FCA5A5",
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "center",
    marginTop: 8,
  },
  primaryPillBtn: {
    width: "100%",
    minHeight: 44,
    borderRadius: 14,
    backgroundColor: "#F4F5F8",
    flexDirection: "row-reverse",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 12,
    paddingHorizontal: 14,
  },
  primaryPillBtnText: {
    color: "#0B0C10",
    fontSize: 13.5,
    fontFamily: "Cairo_800ExtraBold",
  },
  browserLinkBtn: {
    marginTop: 8,
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  browserLinkText: {
    color: "#9CA3AF",
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
  },
});
