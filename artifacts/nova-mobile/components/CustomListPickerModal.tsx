import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { useApp, type CustomListItem } from "@/context/AppContext";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

const LIST_COLORS = [
  "#8B5CF6", "#06B6D4", "#EC4899", "#F59E0B", "#10B981", "#EF4444", "#3B82F6", "#6366F1",
];
const LIST_ICONS: Array<keyof typeof Ionicons.glyphMap> = [
  "folder-outline", "heart-outline", "star-outline", "flame-outline",
  "sparkles-outline", "bookmark-outline", "trophy-outline", "moon-outline",
];

type Props = {
  visible: boolean;
  onClose: () => void;
  item: Omit<CustomListItem, "addedAt"> | null;
};

export function CustomListPickerModal({ visible, onClose, item }: Props) {
  const colors = useColors();
  const { tv: tvMode } = useTvMetrics();
  const { customLists, createCustomList, deleteCustomList, toggleItemInCustomList, getItemCustomListIds } = useApp();

  const [creating, setCreating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState(LIST_COLORS[0]);
  const [newIcon, setNewIcon] = useState<keyof typeof Ionicons.glyphMap>("folder-outline");
  const [feedback, setFeedback] = useState<{ text: string; ok: boolean } | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showFeedback = (text: string, ok = true) => {
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    setFeedback({ text, ok });
    feedbackTimerRef.current = setTimeout(() => setFeedback(null), 2600);
  };

  useEffect(() => {
    if (!visible) {
      setCreating(false);
      setSubmitting(false);
      setFeedback(null);
    }
    return () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    };
  }, [visible]);

  const memberIds = new Set(
    item ? getItemCustomListIds(item.itemId, item.mediaType) : [],
  );

  const handleToggleList = async (listId: string, listName: string) => {
    if (!item || submitting) return;
    const alreadyIn = memberIds.has(listId);
    await toggleItemInCustomList(listId, item);
    showFeedback(
      alreadyIn ? `تمت إزالة العمل من قائمة «${listName}»` : `تمت إضافة العمل إلى قائمة «${listName}» ✓`,
      !alreadyIn,
    );
  };

  const handleCreate = async () => {
    if (submitting) return;
    const trimmed = newName.trim();
    if (!trimmed) {
      showFeedback("اكتب اسم القائمة أولاً", false);
      return;
    }

    // Prevent accidental double creation if list name already exists
    const existing = customLists.find(
      (l) => l.name.trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (existing) {
      setNewName("");
      setCreating(false);
      if (item && !memberIds.has(existing.id)) {
        await toggleItemInCustomList(existing.id, item);
        showFeedback(`تم الحفظ في قائمة «${existing.name}» الموجودة`, true);
      } else {
        showFeedback(`القائمة «${existing.name}» موجودة مسبقاً`, true);
      }
      return;
    }

    setSubmitting(true);
    try {
      const created = await createCustomList(trimmed, newIcon, newColor);
      setNewName("");
      setCreating(false);
      if (created && item) {
        await toggleItemInCustomList(created.id, item);
        showFeedback(`تم إنشاء قائمة «${created.name}» وحفظ العمل فيها`, true);
      } else if (created) {
        showFeedback(`تم إنشاء قائمة «${created.name}» بنجاح`, true);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View testID="nova-tv-modal-root" nativeID="nova-tv-modal-root" style={s.backdrop}>
        <Pressable focusable={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[s.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={s.header}>
            <Pressable onPress={onClose} focusable={tvMode} hasTVPreferredFocus={tvMode} style={({ focused }) => [s.closeBtn, { backgroundColor: colors.surfaceElevated }, tvMode && tvFocusStyle(focused)]}>
              <Ionicons name="close" size={19} color={colors.textPrimary} />
            </Pressable>
            <View style={{ flex: 1, alignItems: "flex-end" }}>
              <Text style={[s.title, { color: colors.textPrimary }]}>حفظ في قوائمي</Text>
              {!!item?.title && (
                <Text style={[s.sub, { color: colors.textMuted }]} numberOfLines={1}>
                  {item.titleAr || item.title}
                </Text>
              )}
            </View>
          </View>

          {feedback && (
            <View
              style={[
                s.feedbackBanner,
                {
                  backgroundColor: feedback.ok ? "rgba(16,185,129,0.20)" : "rgba(245,158,11,0.18)",
                  borderColor: feedback.ok ? "rgba(16,185,129,0.55)" : "rgba(245,158,11,0.52)",
                },
              ]}
            >
              <Ionicons
                name={feedback.ok ? "checkmark-circle" : "remove-circle"}
                size={18}
                color={feedback.ok ? "#34D399" : "#FBBF24"}
              />
              <Text style={[s.feedbackText, { color: colors.textPrimary }]} numberOfLines={2}>
                {feedback.text}
              </Text>
            </View>
          )}

          <ScrollView style={{ maxHeight: 280 }} showsVerticalScrollIndicator={false}>
            {customLists.length === 0 && !creating && (
              <View style={[s.emptyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Ionicons name="folder-open-outline" size={28} color={colors.textMuted} />
                <Text style={[s.emptyText, { color: colors.textSecondary }]}>
                  لا توجد قوائم مخصصة بعد — أنشئ أول قائمة بالأسفل
                </Text>
              </View>
            )}
            {customLists.map((list) => {
              const checked = memberIds.has(list.id);
              return (
                <Pressable
                  key={list.id}
                  onPress={() => void handleToggleList(list.id, list.name)}
                  focusable={tvMode}
                  style={({ focused }) => [
                    s.listRow,
                    {
                      backgroundColor: checked ? colors.accentSurface : colors.card,
                      borderColor: checked ? list.color || colors.accent : colors.border,
                    },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 8 }}>
                    <Pressable
                      onPress={() => {
                        void deleteCustomList(list.id);
                        showFeedback(`تم حذف قائمة «${list.name}»`, false);
                      }}
                      hitSlop={8}
                      focusable={tvMode}
                      style={({ focused }) => [{ padding: 4, borderRadius: 8 }, tvMode && tvFocusStyle(focused)]}
                    >
                      <Ionicons name="trash-outline" size={16} color={colors.textMuted} />
                    </Pressable>
                    <View
                      style={{
                        flexDirection: ROW_RTL,
                        alignItems: "center",
                        gap: 4,
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 999,
                        backgroundColor: checked ? "rgba(16,185,129,0.18)" : colors.surfaceElevated,
                        borderWidth: 1,
                        borderColor: checked ? "rgba(16,185,129,0.5)" : colors.border,
                      }}
                    >
                      <Ionicons
                        name={checked ? "checkmark-circle" : "add-circle-outline"}
                        size={14}
                        color={checked ? "#34D399" : colors.textMuted}
                      />
                      <Text
                        style={{
                          fontSize: 10.5,
                          fontFamily: "Cairo_700Bold",
                          color: checked ? "#34D399" : colors.textSecondary,
                        }}
                      >
                        {checked ? "محفوظ ✓" : "إضافة"}
                      </Text>
                    </View>
                  </View>
                  <View style={{ flex: 1, alignItems: "flex-end" }}>
                    <Text style={[s.listName, { color: colors.textPrimary }]}>{list.name}</Text>
                    <Text style={[s.listCount, { color: colors.textMuted }]}>
                      {list.items.length} عمل{checked ? " • هذا العمل بداخلها" : ""}
                    </Text>
                  </View>
                  <View style={[s.iconBox, { backgroundColor: `${list.color || "#8B5CF6"}22` }]}>
                    <Ionicons
                      name={(list.icon as any) || "folder-outline"}
                      size={18}
                      color={list.color || "#8B5CF6"}
                    />
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>

          {creating ? (
            <View style={[s.createBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <TextInput
                value={newName}
                onChangeText={setNewName}
                placeholder="اسم القائمة (مثلاً: أنميات الغموض المفضلة)"
                placeholderTextColor={colors.textMuted}
                maxLength={40}
                editable={!submitting}
                style={[s.input, { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface }]}
              />
              <View style={s.pickRow}>
                {LIST_COLORS.map((c) => (
                  <Pressable
                    key={c}
                    focusable={tvMode}
                    onPress={() => setNewColor(c)}
                    style={({ focused }) => [
                      s.colorDot,
                      { backgroundColor: c, borderWidth: newColor === c ? 2.5 : 0, borderColor: "#FFFFFF" },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  />
                ))}
              </View>
              <View style={s.pickRow}>
                {LIST_ICONS.map((ic) => (
                  <Pressable
                    key={ic}
                    focusable={tvMode}
                    onPress={() => setNewIcon(ic)}
                    style={({ focused }) => [
                      s.iconPick,
                      {
                        backgroundColor: newIcon === ic ? `${newColor}2A` : colors.surfaceElevated,
                        borderColor: newIcon === ic ? newColor : "transparent",
                      },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    <Ionicons name={ic} size={16} color={newIcon === ic ? newColor : colors.textSecondary} />
                  </Pressable>
                ))}
              </View>
              <View style={s.createActions}>
                <Pressable
                  focusable={tvMode}
                  onPress={() => !submitting && setCreating(false)}
                  disabled={submitting}
                  style={({ focused }) => [s.cancelBtn, { backgroundColor: colors.surfaceElevated, opacity: submitting ? 0.6 : 1 }, tvMode && tvFocusStyle(focused)]}
                >
                  <Text style={[s.cancelText, { color: colors.textSecondary }]}>إلغاء</Text>
                </Pressable>
                <Pressable
                  focusable={tvMode}
                  onPress={handleCreate}
                  disabled={submitting || !newName.trim()}
                  style={({ focused }) => [s.saveBtn, { backgroundColor: newColor, opacity: submitting || !newName.trim() ? 0.65 : 1 }, tvMode && tvFocusStyle(focused)]}
                >
                  {submitting ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={s.saveText}>إنشاء وإضافة</Text>
                  )}
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable
              focusable={tvMode}
              onPress={() => setCreating(true)}
              style={({ focused }) => [s.newBtn, { backgroundColor: colors.button }, tvMode && tvFocusStyle(focused)]}
            >
              <Ionicons name="add-circle-outline" size={19} color={colors.buttonText} />
              <Text style={[s.newBtnText, { color: colors.buttonText }]}>إنشاء قائمة جديدة</Text>
            </Pressable>
          )}
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.68)",
    justifyContent: "flex-end",
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 28,
    gap: 12,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    fontFamily: "Cairo_700Bold",
    fontSize: 17,
  },
  sub: {
    fontFamily: "Cairo_400Regular",
    fontSize: 12,
  },
  feedbackBanner: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
  },
  feedbackText: {
    flex: 1,
    fontFamily: "Cairo_700Bold",
    fontSize: 12.5,
    textAlign: "right",
  },
  emptyBox: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 18,
    alignItems: "center",
    gap: 6,
  },
  emptyText: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 12.5,
    textAlign: "center",
  },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 11,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 8,
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  listName: {
    fontFamily: "Cairo_700Bold",
    fontSize: 14,
  },
  listCount: {
    fontFamily: "Cairo_400Regular",
    fontSize: 11,
  },
  createBox: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  input: {
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontFamily: "Cairo_600SemiBold",
    fontSize: 13,
    textAlign: "right",
  },
  pickRow: {
    flexDirection: ROW_RTL,
    justifyContent: "space-between",
    alignItems: "center",
    gap: 6,
  },
  colorDot: {
    width: 26,
    height: 26,
    borderRadius: 13,
  },
  iconPick: {
    width: 32,
    height: 32,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  createActions: {
    flexDirection: ROW_RTL,
    gap: 8,
    marginTop: 2,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 11,
    alignItems: "center",
  },
  cancelText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 13,
  },
  saveBtn: {
    flex: 2,
    paddingVertical: 10,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  saveText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 13,
    color: "#FFFFFF",
  },
  newBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingVertical: 13,
    borderRadius: 14,
  },
  newBtnText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 14,
  },
});
