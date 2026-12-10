import React, { useEffect, useState } from "react";
import {
  Modal,
  View,
  Text,
  TextInput,
  StyleSheet,
  ActivityIndicator,
  I18nManager,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { useApp } from "@/context/AppContext";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";

const ROW_RTL = (I18nManager.isRTL ? "row" : "row-reverse") as "row" | "row-reverse";

type CategoryKey = "film_movie" | "film_series" | "film_drama" | "film_animation";

const CATEGORIES: Array<{ key: CategoryKey; label: string; icon: keyof typeof Ionicons.glyphMap; color: string }> = [
  { key: "film_movie",     label: "فيلم",            icon: "film-outline",    color: "#38BDF8" },
  { key: "film_series",    label: "مسلسل",           icon: "tv-outline",      color: "#A855F7" },
  { key: "film_drama",     label: "دراما",           icon: "heart-outline",   color: "#EC4899" },
  { key: "film_animation", label: "أنميشن",          icon: "sparkles-outline", color: "#F59E0B" },
];

type OpenPayload = { initialTitle?: string; initialCategory?: CategoryKey };
let modalListener: ((payload: OpenPayload) => void) | null = null;

export function openRequestContentModal(initialTitle = "", initialCategory: CategoryKey = "film_movie") {
  modalListener?.({ initialTitle, initialCategory });
}

export function RequestContentModalHost() {
  const { tv: tvMode } = useTvMetrics();
  const { currentUser } = useApp();
  const [visible, setVisible] = useState(false);
  const [category, setCategory] = useState<CategoryKey>("film_movie");
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    modalListener = (payload) => {
      if (tvMode) return;
      setTitle(payload.initialTitle || "");
      setCategory(payload.initialCategory || "film_movie");
      setNote("");
      setError(null);
      setSent(false);
      setVisible(true);
    };
    return () => {
      modalListener = null;
    };
  }, [tvMode]);

  if (tvMode || !visible) return null;

  const handleClose = () => {
    if (sending) return;
    setVisible(false);
  };

  const handleSubmit = async () => {
    const cleanTitle = title.trim();
    if (cleanTitle.length < 2) {
      setError("يرجى كتابة اسم الفيلم أو المسلسل بشكل واضح");
      return;
    }
    setSending(true);
    setError(null);
    try {
      const res = await secureFetch(`${getBaseUrl()}/api/report/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: cleanTitle,
          category,
          note: `[Nova Film] ${note.trim()}`.trim(),
          userDisplayName: currentUser?.displayName || currentUser?.username || "زائر",
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        setError(json?.error || "تعذر إرسال الطلب حالياً، حاول مرة أخرى");
        return;
      }
      setSent(true);
    } catch {
      setError("تعذر الاتصال بالخادم، تحقق من الإنترنت وحاول مجدداً");
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={handleClose}>
      <KeyboardAvoidingView testID="nova-tv-modal-root" nativeID="nova-tv-modal-root" style={styles.overlay}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={handleClose} focusable={false} />
        <View style={styles.sheet}>
          <LinearGradient
            colors={["#0F172A", "#090E1A"]}
            style={styles.card}
          >
            {/* Header with physical top-right close */}
            <View style={styles.headerRow}>
              <Pressable onPress={handleClose} style={styles.closeBtn} focusable={false}>
                <Ionicons name="close" size={20} color="#CBD5E1" />
              </Pressable>
              <View style={styles.headerTextWrap}>
                <Text style={styles.headerTitle}>طلب أنمي أو كرتون</Text>
                <Text style={styles.headerSub}>أخبرنا بالعمل الذي تبحث عنه وسنعمل على توفيره</Text>
              </View>
            </View>

            {sent ? (
              <View style={styles.successBox}>
                <View style={styles.successIconWrap}>
                  <Ionicons name="checkmark-circle" size={44} color="#22C55E" />
                </View>
                <Text style={styles.successTitle}>تم استلام طلبك بنجاح!</Text>
                <Text style={styles.successSub}>
                  شكراً لمساهمتك في تطوير Anime NOVA، سنراجع طلبك قريباً.
                </Text>
                <Pressable onPress={handleClose} style={styles.doneBtn} focusable={false}>
                  <Text style={styles.doneBtnText}>حسناً</Text>
                </Pressable>
              </View>
            ) : (
              <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                <Text style={styles.fieldLabel}>اختر النوع</Text>
                <View style={styles.catGrid}>
                  {CATEGORIES.map((c) => {
                    const active = category === c.key;
                    return (
                      <Pressable
                        key={c.key}
                        onPress={() => setCategory(c.key)}
                        focusable={false}
                        style={[
                          styles.catChip,
                          active && {
                            backgroundColor: `${c.color}22`,
                            borderColor: `${c.color}99`,
                          },
                        ]}
                      >
                        <Ionicons name={c.icon} size={15} color={active ? c.color : "#94A3B8"} />
                        <Text style={[styles.catLabel, active && { color: c.color }]}>{c.label}</Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Text style={styles.fieldLabel}>اسم الأنمي أو الكرتون *</Text>
                <TextInput
                  value={title}
                  onChangeText={(v) => {
                    setTitle(v);
                    if (error) setError(null);
                  }}
                  placeholder="مثال: Monster أو غامبول أو One Piece..."
                  placeholderTextColor="#64748B"
                  style={styles.input}
                  maxLength={160}
                  textAlign="right"
                />

                <Text style={styles.fieldLabel}>ملاحظة إضافية (اختياري)</Text>
                <TextInput
                  value={note}
                  onChangeText={setNote}
                  placeholder="الموسم، سنة الإنتاج، أو أي تفاصيل تساعدنا..."
                  placeholderTextColor="#64748B"
                  style={[styles.input, styles.noteInput]}
                  multiline
                  maxLength={400}
                  textAlign="right"
                  textAlignVertical="top"
                />

                {error ? (
                  <View style={styles.errorBox}>
                    <Ionicons name="alert-circle" size={16} color="#F87171" />
                    <Text style={styles.errorText}>{error}</Text>
                  </View>
                ) : null}

                <Pressable
                  onPress={handleSubmit}
                  disabled={sending}
                  focusable={false}
                  style={({ pressed }) => [
                    styles.submitBtn,
                    (sending || pressed) && { opacity: 0.82 },
                  ]}
                >
                  <LinearGradient
                    colors={["#06B6D4", "#6366F1"]}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                    style={styles.submitGrad}
                  >
                    {sending ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <>
                        <Ionicons name="paper-plane" size={16} color="#FFFFFF" />
                        <Text style={styles.submitText}>إرسال الطلب</Text>
                      </>
                    )}
                  </LinearGradient>
                </Pressable>
              </ScrollView>
            )}
          </LinearGradient>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(2, 6, 16, 0.82)",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 18,
  },
  sheet: {
    width: "100%",
    maxWidth: 430,
    maxHeight: "86%",
  },
  card: {
    borderRadius: 22,
    padding: 18,
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.22)",
    shadowColor: "#000",
    shadowOpacity: 0.5,
    shadowRadius: 24,
    elevation: 18,
  },
  headerRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 12,
    marginBottom: 16,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: "rgba(30, 41, 59, 0.85)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.2)",
    alignItems: "center",
    justifyContent: "center",
  },
  headerTextWrap: {
    flex: 1,
    alignItems: "flex-end",
  },
  headerTitle: {
    fontSize: 16.5,
    fontFamily: "Cairo_800ExtraBold",
    color: "#F8FAFC",
    textAlign: "right",
  },
  headerSub: {
    fontSize: 11.5,
    fontFamily: "Cairo_400Regular",
    color: "#94A3B8",
    textAlign: "right",
    marginTop: 2,
  },
  fieldLabel: {
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
    color: "#CBD5E1",
    textAlign: "right",
    marginBottom: 7,
    marginTop: 6,
  },
  catGrid: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 8,
  },
  catChip: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: "rgba(15, 23, 42, 0.9)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.18)",
  },
  catLabel: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
    color: "#94A3B8",
  },
  input: {
    backgroundColor: "rgba(2, 6, 23, 0.72)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.22)",
    borderRadius: 13,
    paddingHorizontal: 14,
    paddingVertical: 11,
    color: "#F8FAFC",
    fontFamily: "Cairo_600SemiBold",
    fontSize: 13.5,
    marginBottom: 8,
  },
  noteInput: {
    minHeight: 78,
  },
  errorBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(239, 68, 68, 0.14)",
    borderWidth: 1,
    borderColor: "rgba(239, 68, 68, 0.32)",
    borderRadius: 11,
    paddingHorizontal: 11,
    paddingVertical: 8,
    marginBottom: 10,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Cairo_600SemiBold",
    color: "#FCA5A5",
    textAlign: "right",
  },
  submitBtn: {
    marginTop: 6,
    borderRadius: 14,
    overflow: "hidden",
  },
  submitGrad: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12.5,
  },
  submitText: {
    fontSize: 14.5,
    fontFamily: "Cairo_800ExtraBold",
    color: "#FFFFFF",
  },
  successBox: {
    alignItems: "center",
    paddingVertical: 16,
  },
  successIconWrap: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: "rgba(34, 197, 94, 0.14)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  successTitle: {
    fontSize: 17,
    fontFamily: "Cairo_800ExtraBold",
    color: "#F8FAFC",
    textAlign: "center",
  },
  successSub: {
    fontSize: 12.5,
    fontFamily: "Cairo_400Regular",
    color: "#94A3B8",
    textAlign: "center",
    marginTop: 6,
    lineHeight: 20,
  },
  doneBtn: {
    marginTop: 18,
    paddingHorizontal: 32,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: "rgba(56, 189, 248, 0.18)",
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.45)",
  },
  doneBtnText: {
    fontSize: 14,
    fontFamily: "Cairo_700Bold",
    color: "#38BDF8",
  },
});
