import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  I18nManager,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { TvPressable as Pressable, tvFocusStyle, useTvMetrics } from "@/utils/tv";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useColors } from "@/hooks/useColors";
import { useApp, type CustomList, type CustomListItem } from "@/context/AppContext";
import { getCustomListPosterLayout } from "@/utils/customListsLayoutLogic.mjs";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

const LIST_COLORS = [
  "#E2E8F0", "#E2E8F0", "#EC4899", "#D4AF37", "#10B981", "#EF4444", "#3B82F6", "#E2E8F0",
];

const LIST_ICONS: Array<keyof typeof Ionicons.glyphMap> = [
  "folder-outline", "heart-outline", "star-outline", "flame-outline",
  "sparkles-outline", "bookmark-outline", "trophy-outline", "moon-outline",
];

export function CustomListsTabPanel() {
  const colors = useColors();
  const router = useRouter();
  const { width, height, tv: tvMode } = useTvMetrics();
  const {
    customLists,
    posterSize,
    createCustomList,
    updateCustomList,
    deleteCustomList,
    toggleItemInCustomList,
  } = useApp();

  const layout = useMemo(
    () => getCustomListPosterLayout({ width, height, tvMode, posterSize }),
    [width, height, tvMode, posterSize],
  );

  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingList, setEditingList] = useState<CustomList | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [colorInput, setColorInput] = useState(LIST_COLORS[0]);
  const [iconInput, setIconInput] = useState<keyof typeof Ionicons.glyphMap>("folder-outline");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; ok: boolean } | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showFeedback = (text: string, ok = true) => {
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    setFeedback({ text, ok });
    feedbackTimerRef.current = setTimeout(() => setFeedback(null), 2800);
  };

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  const selectedList = useMemo(
    () => customLists.find((l) => l.id === selectedListId) || null,
    [customLists, selectedListId],
  );

  const openCreateModal = () => {
    setEditingList(null);
    setNameInput("");
    setColorInput(LIST_COLORS[0]);
    setIconInput("folder-outline");
    setEditorOpen(true);
  };

  const openEditModal = (list: CustomList) => {
    setEditingList(list);
    setNameInput(list.name);
    setColorInput(list.color || LIST_COLORS[0]);
    setIconInput((list.icon as any) || "folder-outline");
    setEditorOpen(true);
  };

  const handleSave = async () => {
    if (saving) return;
    const trimmed = nameInput.trim();
    if (!trimmed) {
      showFeedback("يرجى كتابة اسم القائمة أولاً", false);
      return;
    }
    if (!editingList) {
      const existing = customLists.find(
        (l) => l.name.trim().toLowerCase() === trimmed.toLowerCase(),
      );
      if (existing) {
        setEditorOpen(false);
        setSelectedListId(existing.id);
        showFeedback(`القائمة «${existing.name}» موجودة مسبقاً — تم فتحها`, true);
        return;
      }
    }
    setSaving(true);
    try {
      if (editingList) {
        await updateCustomList(editingList.id, { name: trimmed, color: colorInput, icon: iconInput });
        setEditorOpen(false);
        showFeedback(`تم تحديث قائمة «${trimmed}» بنجاح`, true);
      } else {
        const created = await createCustomList(trimmed, iconInput, colorInput);
        setEditorOpen(false);
        if (created) {
          showFeedback(`تم إنشاء قائمة «${created.name}» بنجاح`, true);
        }
      }
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = (list: CustomList) => {
    Alert.alert("حذف القائمة", `هل تريد حذف قائمة "${list.name}"؟`, [
      { text: "إلغاء", style: "cancel" },
      {
        text: "حذف",
        style: "destructive",
        onPress: () => {
          if (selectedListId === list.id) setSelectedListId(null);
          void deleteCustomList(list.id).then(() => {
            showFeedback(`تم حذف قائمة «${list.name}»`, true);
          });
        },
      },
    ]);
  };

  const openItem = (it: CustomListItem) => {
    if (it.mediaType === "anime") {
      router.push({ pathname: "/anime/[id]" as any, params: { id: it.itemId } });
    } else {
      router.push({
        pathname: "/manga/[id]" as any,
        params: {
          id: it.itemId,
          title: it.title,
          cover: it.cover,
          source: it.mediaType === "manhwa" ? "manhwa" : "manga",
        },
      });
    }
  };

  const handleRemoveItem = (listId: string, it: CustomListItem) => {
    void toggleItemInCustomList(listId, it).then(() => {
      showFeedback(`تمت إزالة «${it.titleAr || it.title}» من القائمة`, true);
    });
  };

  return (
    <View style={s.container}>
      {feedback && (
        <View
          style={[
            s.toastBanner,
            {
              backgroundColor: feedback.ok ? "rgba(16,185,129,0.16)" : "rgba(239,68,68,0.16)",
              borderColor: feedback.ok ? "rgba(16,185,129,0.45)" : "rgba(239,68,68,0.45)",
            },
          ]}
        >
          <Ionicons
            name={feedback.ok ? "checkmark-circle" : "alert-circle"}
            size={18}
            color={feedback.ok ? "#34D399" : "#F87171"}
          />
          <Text style={[s.toastText, { color: colors.textPrimary }]} numberOfLines={2}>
            {feedback.text}
          </Text>
        </View>
      )}

      {selectedList ? (
        <ScrollView
          contentContainerStyle={[
            s.scrollPad,
            { paddingHorizontal: layout.horizontalPadding },
          ]}
          showsVerticalScrollIndicator={false}
        >
          {/* RTL Detail Header */}
          <View style={s.detailHeader}>
            <Pressable
              onPress={() => setSelectedListId(null)}
              accessibilityRole="button"
              accessibilityLabel="رجوع إلى قوائمي"
              style={({ focused }) => [
                s.iconBtn,
                { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
            </Pressable>
            <View style={{ flex: 1, alignItems: "flex-end" }}>
              <Text
                style={[
                  s.folderTitle,
                  tvMode && s.tvFolderTitle,
                  { color: colors.textPrimary },
                ]}
                numberOfLines={1}
              >
                {selectedList.name}
              </Text>
              <Text style={[s.folderMeta, tvMode && s.tvFolderMeta, { color: colors.textMuted }]}>
                {selectedList.items.length} عمل محفوظ
              </Text>
            </View>
            <Pressable
              onPress={() => openEditModal(selectedList)}
              accessibilityRole="button"
              accessibilityLabel="تعديل القائمة"
              style={({ focused }) => [
                s.iconBtn,
                { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="create-outline" size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          {selectedList.items.length === 0 ? (
            <View style={[s.emptyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Ionicons name="albums-outline" size={34} color={colors.textMuted} />
              <Text style={[s.emptyTitle, { color: colors.textPrimary }]}>القائمة فارغة حالياً</Text>
              <Text style={[s.emptySub, { color: colors.textMuted }]}>
                افتح أي أنمي أو مانجا واضغط على زر "مجلداتي" لحفظه هنا
              </Text>
            </View>
          ) : (
            <View style={[s.posterGrid, { gap: layout.gap }]}>
              {selectedList.items.map((it) => {
                const mediaLabel =
                  it.mediaType === "anime" ? "أنمي" : it.mediaType === "manhwa" ? "مانهوا" : "مانجا";
                return (
                  <View
                    key={`${it.mediaType}:${it.itemId}`}
                    style={[s.posterCardWrap, { width: layout.cardWidth }]}
                  >
                    <Pressable
                      onPress={() => openItem(it)}
                      onLongPress={() => {
                        if (!tvMode) return;
                        Alert.alert("إزالة من القائمة", `هل تريد إزالة "${it.titleAr || it.title}" من القائمة؟`, [
                          { text: "إلغاء", style: "cancel" },
                          { text: "إزالة", style: "destructive", onPress: () => handleRemoveItem(selectedList.id, it) },
                        ]);
                      }}
                      style={({ focused }) => [
                        s.posterCard,
                        {
                          backgroundColor: colors.card,
                          borderColor: colors.border,
                        },
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <View
                        style={[
                          s.posterImageBox,
                          { width: "100%", height: layout.posterHeight },
                        ]}
                      >
                        {it.cover ? (
                          <Image
                            source={{ uri: it.cover }}
                            style={s.posterImage}
                            resizeMode="cover"
                          />
                        ) : (
                          <View style={[s.posterFallback, { backgroundColor: colors.surfaceElevated }]}>
                            <Ionicons name="film-outline" size={tvMode ? 36 : 26} color={colors.textMuted} />
                          </View>
                        )}

                        <View style={s.posterBadgesRow}>
                          <View style={s.mediaBadge}>
                            <Text style={[s.mediaBadgeText, tvMode && s.tvBadgeText]}>
                              {mediaLabel}
                            </Text>
                          </View>
                          {!!it.score && (
                            <View style={s.scoreBadge}>
                              <Text style={[s.scoreBadgeText, tvMode && s.tvBadgeText]}>
                                ★ {it.score}
                              </Text>
                            </View>
                          )}
                        </View>
                      </View>

                      <View style={[s.posterFooter, tvMode && s.tvPosterFooter]}>
                        <Text
                          style={[
                            s.posterTitle,
                            tvMode && s.tvPosterTitle,
                            { color: colors.textPrimary },
                          ]}
                          numberOfLines={2}
                        >
                          {it.titleAr || it.title}
                        </Text>
                      </View>
                    </Pressable>

                    {!tvMode && (
                      <Pressable
                        onPress={() => handleRemoveItem(selectedList.id, it)}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={`إزالة ${it.titleAr || it.title}`}
                        style={[s.cardRemoveBtn, { backgroundColor: "rgba(15,15,20,0.78)" }]}
                      >
                        <Ionicons name="trash-outline" size={14} color="#FCA5A5" />
                      </Pressable>
                    )}
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>
      ) : (
        <ScrollView
          contentContainerStyle={[
            s.scrollPad,
            { paddingHorizontal: layout.horizontalPadding },
          ]}
          showsVerticalScrollIndicator={false}
        >
          <Pressable
            onPress={openCreateModal}
            style={({ focused }) => [
              s.createTopBtn,
              { backgroundColor: colors.button },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="add-circle-outline" size={19} color={colors.buttonText} />
            <Text style={[s.createTopText, { color: colors.buttonText }]}>إنشاء قائمة جديدة</Text>
          </Pressable>

          {customLists.length === 0 ? (
            <View style={[s.emptyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Ionicons name="folder-open-outline" size={38} color={colors.accent} />
              <Text style={[s.emptyTitle, { color: colors.textPrimary }]}>نظّم أعمالك بطريقتك</Text>
              <Text style={[s.emptySub, { color: colors.textMuted }]}>
                أنشئ مجلدات مخصصة مثل "أفضل أنميات الغموض" أو "مانهوا للمساء" وتُحفظ تلقائياً في حسابك
              </Text>
            </View>
          ) : (
            <View style={s.foldersGrid}>
              {customLists.map((list) => (
                <Pressable
                  key={list.id}
                  onPress={() => setSelectedListId(list.id)}
                  style={({ focused }) => [
                    s.folderCard,
                    { backgroundColor: colors.card, borderColor: colors.border },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <View style={s.folderTop}>
                    <View
                      style={[
                        s.folderIconBox,
                        { backgroundColor: `${list.color || "#E2E8F0"}22` },
                      ]}
                    >
                      <Ionicons
                        name={(list.icon as any) || "folder-outline"}
                        size={22}
                        color={list.color || "#E2E8F0"}
                      />
                    </View>
                    <View style={{ flex: 1, alignItems: "flex-end" }}>
                      <Text
                        style={[
                          s.folderTitle,
                          tvMode && s.tvFolderTitle,
                          { color: colors.textPrimary },
                        ]}
                        numberOfLines={1}
                      >
                        {list.name}
                      </Text>
                      <Text style={[s.folderMeta, tvMode && s.tvFolderMeta, { color: colors.textMuted }]}>
                        {list.items.length} عمل
                      </Text>
                    </View>
                    <View style={s.folderActions}>
                      <Pressable
                        onPress={() => openEditModal(list)}
                        style={({ focused }) => [s.miniAction, tvMode && tvFocusStyle(focused)]}
                      >
                        <Ionicons name="create-outline" size={16} color={colors.textSecondary} />
                      </Pressable>
                      <Pressable
                        onPress={() => confirmDelete(list)}
                        style={({ focused }) => [s.miniAction, tvMode && tvFocusStyle(focused)]}
                      >
                        <Ionicons name="trash-outline" size={16} color={colors.destructive} />
                      </Pressable>
                    </View>
                  </View>

                  {list.items.length > 0 && (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={s.thumbStrip}
                    >
                      {list.items.slice(0, tvMode ? 8 : 6).map((it) =>
                        it.cover ? (
                          <Image
                            key={`${it.mediaType}:${it.itemId}`}
                            source={{ uri: it.cover }}
                            style={[
                              s.miniThumb,
                              {
                                width: layout.miniThumbWidth,
                                height: layout.miniThumbHeight,
                              },
                            ]}
                            resizeMode="cover"
                          />
                        ) : null,
                      )}
                    </ScrollView>
                  )}
                </Pressable>
              ))}
            </View>
          )}
        </ScrollView>
      )}

      {/* Create / Rename Modal */}
      <Modal visible={editorOpen} transparent animationType="fade" onRequestClose={() => !saving && setEditorOpen(false)}>
        <View style={s.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => !saving && setEditorOpen(false)} />
          <View style={[s.modalCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[s.modalTitle, { color: colors.textPrimary }]}>
              {editingList ? "تعديل القائمة" : "قائمة جديدة"}
            </Text>
            <TextInput
              value={nameInput}
              onChangeText={setNameInput}
              placeholder="اكتب اسم القائمة..."
              placeholderTextColor={colors.textMuted}
              maxLength={40}
              editable={!saving}
              style={[s.input, { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.card }]}
            />
            <View style={s.pickRow}>
              {LIST_COLORS.map((c) => (
                <Pressable
                  key={c}
                  onPress={() => setColorInput(c)}
                  style={[
                    s.colorDot,
                    { backgroundColor: c, borderWidth: colorInput === c ? 2.5 : 0, borderColor: "#FFFFFF" },
                  ]}
                />
              ))}
            </View>
            <View style={s.pickRow}>
              {LIST_ICONS.map((ic) => (
                <Pressable
                  key={ic}
                  onPress={() => setIconInput(ic)}
                  style={[
                    s.iconPick,
                    {
                      backgroundColor: iconInput === ic ? `${colorInput}2A` : colors.surfaceElevated,
                      borderColor: iconInput === ic ? colorInput : "transparent",
                    },
                  ]}
                >
                  <Ionicons name={ic} size={17} color={iconInput === ic ? colorInput : colors.textSecondary} />
                </Pressable>
              ))}
            </View>
            <View style={s.modalActions}>
              <Pressable
                onPress={() => !saving && setEditorOpen(false)}
                disabled={saving}
                style={[s.cancelBtn, { backgroundColor: colors.surfaceElevated, opacity: saving ? 0.6 : 1 }]}
              >
                <Text style={[s.cancelText, { color: colors.textSecondary }]}>إلغاء</Text>
              </Pressable>
              <Pressable
                onPress={handleSave}
                disabled={saving || !nameInput.trim()}
                style={[s.saveBtn, { backgroundColor: colorInput, opacity: saving || !nameInput.trim() ? 0.65 : 1 }]}
              >
                {saving ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={s.saveText}>{editingList ? "حفظ التعديل" : "إنشاء"}</Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  container: { flex: 1 },
  scrollPad: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 110, gap: 12 },
  toastBanner: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    marginHorizontal: 16,
    marginTop: 10,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  toastText: {
    flex: 1,
    fontFamily: "Cairo_700Bold",
    fontSize: 12.5,
    textAlign: "right",
  },
  createTopBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 14,
  },
  createTopText: { fontFamily: "Cairo_700Bold", fontSize: 14 },
  emptyBox: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 26,
    alignItems: "center",
    gap: 8,
  },
  emptyTitle: { fontFamily: "Cairo_700Bold", fontSize: 16 },
  emptySub: { fontFamily: "Cairo_400Regular", fontSize: 12.5, textAlign: "center", lineHeight: 20 },
  foldersGrid: { gap: 12 },
  folderCard: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 12 },
  folderTop: { flexDirection: ROW_RTL, alignItems: "center", gap: 10 },
  folderActions: { flexDirection: "row", gap: 6 },
  miniAction: { padding: 6, borderRadius: 8 },
  folderIconBox: { width: 42, height: 42, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  folderTitle: { fontFamily: "Cairo_700Bold", fontSize: 15 },
  tvFolderTitle: { fontSize: 18 },
  folderMeta: { fontFamily: "Cairo_400Regular", fontSize: 11.5 },
  tvFolderMeta: { fontSize: 13 },
  thumbStrip: { flexDirection: ROW_RTL, gap: 8 },
  miniThumb: { borderRadius: 10, backgroundColor: "#18181B" },
  detailHeader: { flexDirection: ROW_RTL, alignItems: "center", gap: 10, marginBottom: 4 },
  iconBtn: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  posterGrid: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    alignItems: "flex-start",
  },
  posterCardWrap: {
    position: "relative",
  },
  posterCard: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
  },
  posterImageBox: {
    position: "relative",
    backgroundColor: "#18181B",
    overflow: "hidden",
  },
  posterImage: {
    width: "100%",
    height: "100%",
  },
  posterFallback: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  posterBadgesRow: {
    position: "absolute",
    bottom: 6,
    left: 6,
    right: 6,
    flexDirection: ROW_RTL,
    justifyContent: "space-between",
    alignItems: "center",
    gap: 4,
  },
  mediaBadge: {
    backgroundColor: "rgba(9,9,11,0.82)",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 7,
  },
  mediaBadgeText: {
    color: "#F4F4F5",
    fontFamily: "Cairo_700Bold",
    fontSize: 10,
  },
  scoreBadge: {
    backgroundColor: "rgba(212,175,55,0.92)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 7,
  },
  scoreBadgeText: {
    color: "#111827",
    fontFamily: "Cairo_700Bold",
    fontSize: 10,
  },
  tvBadgeText: {
    fontSize: 12,
  },
  posterFooter: {
    paddingHorizontal: 8,
    paddingVertical: 8,
    minHeight: 46,
    justifyContent: "center",
  },
  tvPosterFooter: {
    paddingHorizontal: 10,
    paddingVertical: 10,
    minHeight: 58,
  },
  posterTitle: {
    fontFamily: "Cairo_700Bold",
    fontSize: 12.5,
    lineHeight: 17,
    textAlign: "right",
  },
  tvPosterTitle: {
    fontSize: 15,
    lineHeight: 21,
  },
  cardRemoveBtn: {
    position: "absolute",
    top: 6,
    left: 6,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.68)", justifyContent: "center", paddingHorizontal: 22 },
  modalCard: { borderRadius: 20, borderWidth: 1, padding: 18, gap: 12 },
  modalTitle: { fontFamily: "Cairo_700Bold", fontSize: 17, textAlign: "right" },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontFamily: "Cairo_600SemiBold", fontSize: 13.5, textAlign: "right" },
  pickRow: { flexDirection: ROW_RTL, justifyContent: "space-between", alignItems: "center" },
  colorDot: { width: 26, height: 26, borderRadius: 13 },
  iconPick: { width: 34, height: 34, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  modalActions: { flexDirection: ROW_RTL, gap: 8, marginTop: 4 },
  cancelBtn: { flex: 1, paddingVertical: 11, borderRadius: 12, alignItems: "center" },
  cancelText: { fontFamily: "Cairo_700Bold", fontSize: 13 },
  saveBtn: { flex: 2, paddingVertical: 11, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  saveText: { fontFamily: "Cairo_700Bold", fontSize: 13, color: "#FFFFFF" },
});
