import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";
import { useTvMetrics } from "@/utils/tv";
import { useColors } from "@/hooks/useColors";
import { useApp } from "@/context/AppContext";
import {
  preloadRewardedAd,
  showOptionalSupportRewardedAd,
} from "@/utils/rewardedAd";
import {
  SUPPORT_AD_COUNT_STORAGE_KEY,
  canTriggerSupportAd,
  parseSupportAdCount,
} from "@/utils/supportAdLogic.mjs";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

interface FeedbackState {
  text: string;
  ok: boolean;
  diagnostic?: string;
}

export function SupportAdCard() {
  const colors = useColors();
  const { theme } = useApp();
  const { tv: tvMode } = useTvMetrics();
  const isWhite = theme === "white";

  const [loading, setLoading] = useState(false);
  const [supportCount, setSupportCount] = useState(0);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const lastCompletedAtRef = useRef(0);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    if (Platform.OS === "android" && !tvMode) {
      preloadRewardedAd();
    }
    void AsyncStorage.getItem(SUPPORT_AD_COUNT_STORAGE_KEY)
      .then((raw) => {
        if (mountedRef.current) setSupportCount(parseSupportAdCount(raw));
      })
      .catch(() => {});
    return () => {
      mountedRef.current = false;
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    };
  }, [tvMode]);

  const showNotice = useCallback((text: string, ok: boolean, diagnostic?: string) => {
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    setFeedback({ text, ok, diagnostic });
    if (ok) {
      feedbackTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setFeedback(null);
      }, 7000);
    }
  }, []);

  const handlePress = useCallback(async () => {
    const gate = canTriggerSupportAd({
      inFlight: loading,
      lastCompletedAt: lastCompletedAtRef.current,
      now: Date.now(),
    });
    if (!gate.ok) {
      if (gate.waitSec > 0) {
        showNotice(`انتظر ${gate.waitSec} ثوانٍ قبل مشاهدة إعلان آخر.`, false);
      }
      return;
    }

    setLoading(true);
    setFeedback(null);
    try {
      const result = await showOptionalSupportRewardedAd();
      if (!mountedRef.current) return;
      if (result.ok) {
        lastCompletedAtRef.current = Date.now();
        setSupportCount((prev) => {
          const next = prev + 1;
          void AsyncStorage.setItem(SUPPORT_AD_COUNT_STORAGE_KEY, String(next)).catch(() => {});
          return next;
        });
        showNotice(result.messageAr, true);
      } else {
        showNotice(result.messageAr, false, result.diagnostic);
      }
    } catch (err) {
      if (mountedRef.current) {
        const msg = err instanceof Error ? err.message : String(err ?? "");
        showNotice("تعذر عرض الإعلان حالياً، جرّب مجدداً بعد قليل.", false, `exception — ${msg.slice(0, 80)}`);
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [loading, showNotice]);

  // Optional rewarded ad is Android phone/tablet only — never shown on TV or Web.
  if (Platform.OS !== "android" || tvMode) return null;

  return (
    <View style={s.wrapper}>
      <Text style={[s.sectionLabel, { color: colors.textSecondary }]}>دعم التطبيق</Text>
      <View
        style={[
          s.card,
          {
            backgroundColor: isWhite ? "#FFFFFF" : colors.card,
            borderColor: isWhite ? "#E2E8F0" : "rgba(255,255,255,0.09)",
          },
        ]}
      >
        <View style={s.row}>
          <View
            style={[
              s.heartBox,
              { backgroundColor: isWhite ? "rgba(59,130,246,0.10)" : "rgba(59,130,246,0.14)" },
            ]}
          >
            <Ionicons name="heart-outline" size={20} color="#3B82F6" />
          </View>

          <View style={s.textCol}>
            <Text style={[s.title, { color: colors.textPrimary }]} numberOfLines={1}>
              دعم تطبيق Anime NOVA
            </Text>
            <Text style={[s.subtitle, { color: colors.textSecondary }]}>
              شاهد إعلاناً قصيراً لمساعدتنا في تحسين التطبيق وتطويره. اختياري ومُقدّر.
            </Text>
            {supportCount > 0 && (
              <Text style={s.countNote}>
                شكراً لك · شاهدت {supportCount} {supportCount === 1 ? "إعلان دعم" : "إعلانات دعم"} ❤️
              </Text>
            )}
          </View>

          <Pressable
            testID="optional-support-ad-button"
            accessibilityRole="button"
            accessibilityLabel="شاهد إعلاناً قصيراً لدعم التطبيق"
            disabled={loading}
            onPress={() => { void handlePress(); }}
            style={({ pressed }) => [
              s.ctaBtn,
              {
                backgroundColor: isWhite ? "#FFF1F2" : "rgba(255,255,255,0.04)",
                borderColor: isWhite ? "#FDA4AF" : "rgba(255,255,255,0.22)",
                opacity: loading ? 0.7 : pressed ? 0.8 : 1,
              },
            ]}
          >
            {loading ? (
              <ActivityIndicator size="small" color="#F43F5E" />
            ) : (
              <Text style={s.ctaText}>اضغط هنا</Text>
            )}
          </Pressable>
        </View>

        {feedback && (
          <View
            style={[
              s.feedbackBox,
              {
                backgroundColor: feedback.ok
                  ? "rgba(16,185,129,0.14)"
                  : "rgba(245,158,11,0.13)",
                borderColor: feedback.ok
                  ? "rgba(16,185,129,0.38)"
                  : "rgba(245,158,11,0.35)",
              },
            ]}
          >
            <Ionicons
              name={feedback.ok ? "checkmark-circle" : "information-circle"}
              size={16}
              color={feedback.ok ? "#34D399" : "#FBBF24"}
            />
            <View style={s.feedbackTextCol}>
              <Text style={[s.feedbackText, { color: colors.textPrimary }]}>
                {feedback.text}
              </Text>
              {!feedback.ok && !!feedback.diagnostic && (
                <Text style={[s.diagnosticText, { color: colors.textSecondary }]} selectable>
                  {feedback.diagnostic}
                </Text>
              )}
            </View>
          </View>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrapper: {
    paddingHorizontal: 16,
    marginTop: 14,
    gap: 8,
  },
  sectionLabel: {
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
    paddingHorizontal: 4,
  },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 13,
    paddingVertical: 13,
    gap: 10,
  },
  row: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
  },
  heartBox: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  textCol: {
    flex: 1,
    minWidth: 0,
    alignItems: "flex-end",
    gap: 3,
  },
  title: {
    fontSize: 13.5,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
  },
  subtitle: {
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    lineHeight: 17,
  },
  countNote: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
    color: "#34D399",
    textAlign: "right",
    marginTop: 2,
  },
  ctaBtn: {
    minWidth: 78,
    paddingHorizontal: 11,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1.2,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  ctaText: {
    fontSize: 12.5,
    fontFamily: "Cairo_800ExtraBold",
    color: "#F43F5E",
  },
  feedbackBox: {
    flexDirection: ROW_RTL,
    alignItems: "flex-start",
    gap: 8,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 11,
    borderWidth: 1,
  },
  feedbackTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  feedbackText: {
    fontSize: 12,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    lineHeight: 18,
  },
  diagnosticText: {
    fontSize: 10.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "left",
    opacity: 0.85,
  },
});
