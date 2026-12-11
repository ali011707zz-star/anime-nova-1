import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { useColors } from "@/hooks/useColors";
import { useApp } from "@/context/AppContext";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";
import {
  ActivePartySession,
  buildPartyNavigationTarget,
  cleanPartyDigits,
  formatPartyCode,
  leaveActivePartyRoom,
  PartyRoomPreview,
  setActivePartySession,
  useActivePartySession,
} from "@/utils/partySessionStore";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

export function JoinPartyModal({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const colors = useColors();
  const router = useRouter();
  const { currentUser } = useApp();
  const activeSession = useActivePartySession();

  const [digits, setDigits] = useState("");
  const [preview, setPreview] = useState<PartyRoomPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const memberName = currentUser?.displayName || currentUser?.username || "مشاهد";

  useEffect(() => {
    if (!visible) {
      setError(null);
      return;
    }
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    if (digits.length < 6) {
      setPreview(null);
      setError(null);
      return;
    }
    let alive = true;
    setLoadingPreview(true);
    setError(null);
    (async () => {
      try {
        const base = getBaseUrl();
        const res = await secureFetch(`${base}/api/party/${encodeURIComponent(digits)}/preview`);
        const data = await res.json().catch(() => ({}));
        if (!alive) return;
        if (!res.ok || !data?.preview) {
          setPreview(null);
          setError(data?.error || "كود الغرفة غير صحيح أو انتهت الغرفة");
          return;
        }
        setPreview(data.preview);
      } catch {
        if (alive) {
          setPreview(null);
          setError("تعذر الاتصال بالخادم");
        }
      } finally {
        if (alive) setLoadingPreview(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [digits, visible]);

  if (!visible) return null;

  const navigateToRoom = (target: ReturnType<typeof buildPartyNavigationTarget>) => {
    onClose();
    setTimeout(() => {
      if (typeof target === "string") {
        router.push(target as any);
      } else {
        router.push(target as any);
      }
    }, 80);
  };

  const handleJoin = async () => {
    if (digits.length < 6 || joining) return;
    setJoining(true);
    setError(null);
    try {
      const base = getBaseUrl();
      const res = await secureFetch(`${base}/api/party/${encodeURIComponent(digits)}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberName }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.room) {
        setError(data?.error || "تعذر الانضمام للغرفة حالياً");
        return;
      }
      const next: ActivePartySession = {
        code: data.code,
        memberId: data.memberId,
        isHost: data.room.hostId === data.memberId,
        room: data.room,
      };
      setActivePartySession(next);
      setDigits("");
      setPreview(null);
      navigateToRoom(buildPartyNavigationTarget(data.room));
    } catch {
      setError("تعذر الاتصال بالخادم");
    } finally {
      setJoining(false);
    }
  };

  const handleResumeActive = () => {
    if (!activeSession) return;
    navigateToRoom(buildPartyNavigationTarget(activeSession.room));
  };

  const handleLeaveActive = async () => {
    await leaveActivePartyRoom();
    setDigits("");
    setPreview(null);
    setError(null);
  };

  const epOrChapterBadge = preview
    ? preview.mode === "manga"
      ? preview.state?.chapterLabel || "فصل حالي"
      : `الحلقة ${preview.state?.episodeNumber || 1}`
    : "";

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <KeyboardAvoidingView testID="nova-tv-modal-root" nativeID="nova-tv-modal-root" behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={s.backdrop}
      >
        <Pressable focusable={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[s.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <ScrollView
            bounces={false}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 12 }}
          >
          <View style={[s.header, { flexDirection: ROW_RTL }]}>
            <View style={{ flex: 1 }}>
              <Text style={[s.title, { color: colors.textPrimary }]}>غرفة المشاهدة الجماعية</Text>
              <Text style={[s.sub, { color: colors.textMuted }]}>
                أدخل كود صديقك (6 أرقام) للانتقال مباشرة لنفس الحلقة
              </Text>
            </View>
            <Pressable onPress={onClose} style={[s.closeBtn, { backgroundColor: colors.surfaceElevated }]}>
              <Ionicons name="close" size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          {activeSession ? (
            <View style={[s.activeCard, { backgroundColor: colors.card, borderColor: colors.accentBorder }]}>
              <View style={[s.activeTop, { flexDirection: ROW_RTL }]}>
                <View style={s.liveDot} />
                <Text style={[s.activeBadge, { color: colors.accent }]}>
                  أنت متصل حالياً بغرفة #{formatPartyCode(activeSession.code)}
                </Text>
              </View>
              <Text style={[s.previewTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                {activeSession.room.title}
              </Text>
              <Text style={[s.previewMeta, { color: colors.textMuted }]}>
                {activeSession.room.mode === "manga"
                  ? activeSession.room.state?.chapterLabel || "قراءة مشتركة"
                  : `الحلقة ${activeSession.room.state?.episodeNumber || 1}`}
                {"  •  "}
                {activeSession.room.members.length} متصلين الآن
              </Text>
              <View style={[s.activeActions, { flexDirection: ROW_RTL }]}>
                <Pressable onPress={handleResumeActive} style={[s.primaryBtn, { flex: 1, backgroundColor: colors.accent }]}>
                  <Ionicons name="play" size={16} color={colors.buttonText} />
                  <Text style={[s.primaryBtnText, { color: colors.buttonText }]}>العودة للغرفة</Text>
                </Pressable>
                <Pressable onPress={() => void handleLeaveActive()} style={s.leavePill}>
                  <Ionicons name="exit-outline" size={16} color="#F87171" />
                  <Text style={s.leaveText}>مغادرة</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          <View style={s.inputWrap}>
            <Text style={[s.fieldLabel, { color: colors.textSecondary }]}>كود الغرفة (6 أرقام)</Text>
            <View style={[s.codeBox, { backgroundColor: colors.card, borderColor: preview ? colors.accent : colors.border }]}>
              <TextInput
                value={digits}
                onChangeText={(t) => setDigits(cleanPartyDigits(t))}
                placeholder="123456"
                placeholderTextColor={colors.textMuted}
                keyboardType="number-pad"
                returnKeyType="done"
                maxLength={6}
                autoCorrect={false}
                autoComplete="off"
                textAlign="center"
                textAlignVertical="center"
                style={[s.codeInput, { color: colors.textPrimary }]}
              />
              {loadingPreview ? (
                <ActivityIndicator size="small" color={colors.accent} style={s.inputSpinner} />
              ) : digits.length > 0 ? (
                <Pressable onPress={() => { setDigits(""); setPreview(null); setError(null); }} style={s.clearBtn}>
                  <Ionicons name="close-circle" size={18} color={colors.textMuted} />
                </Pressable>
              ) : null}
            </View>
          </View>

          {error ? (
            <View style={s.errBox}>
              <Ionicons name="alert-circle" size={15} color="#F87171" />
              <Text style={s.errText}>{error}</Text>
            </View>
          ) : null}

          {preview ? (
            <View style={[s.previewCard, { backgroundColor: colors.card, borderColor: colors.accentBorder }]}>
              <View style={[s.previewRow, { flexDirection: ROW_RTL }]}>
                {preview.cover ? (
                  <Image source={{ uri: preview.cover }} style={s.coverImg} resizeMode="cover" />
                ) : (
                  <View style={[s.coverImg, s.coverFallback, { backgroundColor: colors.surfaceElevated }]}>
                    <Ionicons name={preview.mode === "manga" ? "book" : "film"} size={22} color={colors.accent} />
                  </View>
                )}
                <View style={{ flex: 1, gap: 4 }}>
                  <View style={[s.badgeRow, { flexDirection: ROW_RTL }]}>
                    <View style={[s.epBadge, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}>
                      <Text style={[s.epBadgeText, { color: colors.accent }]}>{epOrChapterBadge}</Text>
                    </View>
                    <Text style={[s.modeLabel, { color: colors.textMuted }]}>
                      {preview.mode === "manga" ? "قراءة مشتركة" : "مشاهدة مشتركة"}
                    </Text>
                  </View>
                  <Text style={[s.previewTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                    {preview.title}
                  </Text>
                  <Text style={[s.previewMeta, { color: colors.textMuted }]}>
                    المضيف: {preview.hostName}  •  {preview.membersCount}/{preview.maxMembers} مشاهدين
                  </Text>
                </View>
              </View>

              <Pressable
                onPress={() => void handleJoin()}
                disabled={joining}
                style={[s.primaryBtn, { backgroundColor: colors.accent, opacity: joining ? 0.7 : 1 }]}
              >
                {joining ? (
                  <ActivityIndicator size="small" color={colors.buttonText} />
                ) : (
                  <>
                    <Ionicons name={preview.mode === "manga" ? "book-outline" : "play"} size={17} color={colors.buttonText} />
                    <Text style={[s.primaryBtnText, { color: colors.buttonText }]}>
                      {preview.mode === "manga" ? "دخول وقراءة الآن" : "دخول ومشاهدة الآن"}
                    </Text>
                  </>
                )}
              </Pressable>
            </View>
          ) : (
            <View style={[s.tipBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Ionicons name="sparkles-outline" size={16} color={colors.accent} />
              <Text style={[s.tipText, { color: colors.textMuted }]}>
                لإنشاء غرفة جديدة: افتح أي حلقة أنمي أو فصل مانجا واضغط أيقونة الغرفة داخل المشغّل لتحصل على كود من 6 أرقام تشاركه مع أصدقائك.
              </Text>
            </View>
          )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.68)",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 18,
  },
  sheet: {
    width: "100%",
    maxWidth: 420,
    borderRadius: 22,
    borderWidth: 1,
    padding: 16,
    gap: 12,
  },
  header: { alignItems: "center", gap: 10 },
  title: { fontFamily: "Cairo_700Bold", fontSize: 16, textAlign: "right" },
  sub: { fontFamily: "Cairo_400Regular", fontSize: 11.5, textAlign: "right", marginTop: 2 },
  closeBtn: { width: 34, height: 34, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  activeCard: { borderRadius: 15, borderWidth: 1, padding: 12, gap: 6 },
  activeTop: { alignItems: "center", gap: 6 },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#22C55E" },
  activeBadge: { fontFamily: "Cairo_700Bold", fontSize: 12 },
  activeActions: { gap: 8, marginTop: 4, alignItems: "center" },
  leavePill: {
    height: 44,
    paddingHorizontal: 12,
    borderRadius: 13,
    backgroundColor: "rgba(239,68,68,0.14)",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.35)",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  leaveText: { fontFamily: "Cairo_700Bold", fontSize: 12, color: "#F87171" },
  inputWrap: { gap: 6 },
  fieldLabel: { fontFamily: "Cairo_600SemiBold", fontSize: 12, textAlign: "right" },
  codeBox: {
    height: 58,
    borderRadius: 15,
    borderWidth: 1.5,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  codeInput: {
    flex: 1,
    height: 52,
    paddingVertical: 0,
    fontFamily: Platform.OS === "android" ? "sans-serif-medium" : "Cairo_700Bold",
    fontWeight: "700",
    fontSize: 23,
    letterSpacing: 6,
    textAlign: "center",
    writingDirection: "ltr",
    textAlignVertical: "center",
    includeFontPadding: false,
  },
  inputSpinner: { position: "absolute", left: 14 },
  clearBtn: { position: "absolute", left: 12, padding: 4 },
  errBox: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(239,68,68,0.13)",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.3)",
    borderRadius: 12,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  errText: { flex: 1, fontFamily: "Cairo_600SemiBold", fontSize: 12, color: "#F87171", textAlign: "right" },
  previewCard: { borderRadius: 16, borderWidth: 1, padding: 12, gap: 12 },
  previewRow: { alignItems: "center", gap: 11 },
  coverImg: { width: 58, height: 80, borderRadius: 10 },
  coverFallback: { alignItems: "center", justifyContent: "center" },
  badgeRow: { alignItems: "center", gap: 7 },
  epBadge: { borderRadius: 8, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 2 },
  epBadgeText: { fontFamily: "Cairo_700Bold", fontSize: 11 },
  modeLabel: { fontFamily: "Cairo_600SemiBold", fontSize: 11 },
  previewTitle: { fontFamily: "Cairo_700Bold", fontSize: 13.5, textAlign: "right" },
  previewMeta: { fontFamily: "Cairo_400Regular", fontSize: 11.5, textAlign: "right" },
  primaryBtn: {
    height: 44,
    borderRadius: 13,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  primaryBtnText: { fontFamily: "Cairo_700Bold", fontSize: 13.5 },
  tipBox: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 11,
    flexDirection: "row-reverse",
    alignItems: "flex-start",
    gap: 8,
  },
  tipText: { flex: 1, fontFamily: "Cairo_400Regular", fontSize: 11.5, lineHeight: 18, textAlign: "right" },
});

let openJoinPartyListeners = new Set<() => void>();

export function openJoinPartyModal(): void {
  for (const fn of openJoinPartyListeners) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
}

export function JoinPartyModalHost() {
  const { tv: tvMode } = useTvMetrics();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const handler = () => setVisible(true);
    openJoinPartyListeners.add(handler);
    return () => {
      openJoinPartyListeners.delete(handler);
    };
  }, []);

  if (tvMode) return null;
  return <JoinPartyModal visible={visible} onClose={() => setVisible(false)} />;
}
