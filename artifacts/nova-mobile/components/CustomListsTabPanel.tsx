import React, { useState } from "react";
import {
  Alert,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useColors } from "@/hooks/useColors";
import { type CustomList, type CustomListItem, useApp } from "@/context/AppContext";

const LIST_COLORS = ["#8B5CF6", "#06B6D4", "#EC4899", "#F59E0B", "#10B981", "#EF4444", "#3B82F6"];
const LIST_ICONS: (keyof typeof Ionicons.glyphMap)[] = [
  "folder-outline",
  "heart-outline",
  "star-outline",
  "flame-outline",
  "bookmark-outline",
  "sparkles-outline",
  "trophy-outline",
  "book-outline",
];

export function CustomListsTabPanel() {
  const colors = useColors();
  const router = useRouter();
  const { customLists, createCustomList, updateCustomList, deleteCustomList, removeItemFromCustomList } = useApp();

  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingList, setEditingList] = useState<CustomList | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [colorInput, setColorInput] = useState(LIST_COLORS[0]);
  const [iconInput, setIconInput] = useState<keyof typeof Ionicons.glyphMap>(LIST_ICONS[0]);

  const activeList = selectedListId ? customLists.find((l) => l.id === selectedListId) || null : null;

  const openCreateModal = () => {
    setEditingList(null);
    setNameInput("");
    setColorInput(LIST_COLORS[0]);
    setIconInput(LIST_ICONS[0]);
    setEditorOpen(true);
  };

  const openEditModal = (list: CustomList) => {
    setEditingList(list);
    setNameInput(list.name);
    setColorInput(list.color || LIST_COLORS[0]);
    setIconInput((list.icon as any) || LIST_ICONS[0]);
    setEditorOpen(true);
  };

  const handleSave = async () => {
    const clean = nameInput.trim();
    if (!clean) return;
    if (editingList) {
      await updateCustomList(editingList.id, { name: clean, icon: iconInput, color: colorInput });
    } else {
      await createCustomList(clean, iconInput, colorInput);
    }
    setEditorOpen(false);
  };

  const confirmDelete = (list: CustomList) => {
    Alert.alert(
      "حذف القائمة",
      `هل تريد حذف قائمة "${list.name}"؟ لن يتم حذف أعمالك من المفضلة.`,
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "حذف",
          style: "destructive",
          onPress: () => {
            if (selectedListId === list.id) setSelectedListId(null);
            void deleteCustomList(list.id);
          },
        },
      ],
    );
  };

  const openItem = (it: CustomListItem) => {
    if (it.route) {
      router.push(it.route as any);
      return;
    }
    if (it.mediaType === "manga" || it.mediaType === "manhwa") {
      router.push({
        pathname: "/manga/[id]" as any,
        params: { id: it.itemId, title: it.titleAr || it.title, cover: it.cover, source: it.mediaType },
      });
      return;
    }
    router.push(`/anime/${it.itemId}` as any);
  };

  return (
    <View style={s.container}>
      {activeList ? (
        <ScrollView contentContainerStyle={s.scrollPad} showsVerticalScrollIndicator={false}>
          <View style={s.detailHeader}>
            <Pressable
              onPress={() => openEditModal(activeList)}
              style={[s.iconBtn, { backgroundColor: colors.surfaceElevated }]}
            >
              <Ionicons name="create-outline" size={18} color={colors.textPrimary} />
            </Pressable>
            <View style={{ flex: 1, alignItems: "flex-end" }}>
              <Text style={[s.folderTitle, { color: colors.textPrimary }]}>{activeList.name}</Text>
              <Text style={[s.folderMeta, { color: colors.textMuted }]}>
                {activeList.items.length} عمل محفوظ
              </Text>
            </View>
            <Pressable
              onPress={() => setSelectedListId(null)}
              style={[s.iconBtn, { backgroundColor: colors.surfaceElevated }]}
            >
              <Ionicons name="arrow-forward" size={19} color={colors.textPrimary} />
            </Pressable>
          </View>

          {activeList.items.length === 0 ? (
            <View style={[s.emptyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Ionicons name="albums-outline" size={34} color={colors.textMuted} />
              <Text style={[s.emptyTitle, { color: colors.textPrimary }]}>القائمة فارغة</Text>
              <Text style={[s.emptySub, { color: colors.textMuted }]}>
                افتح أي أنمي أو مانهوا واضغط على زر "قوائمي" لإضافته هنا
              </Text>
            </View>
          ) : (
            <View style={s.itemsList}>
              {activeList.items.map((it) => (
                <Pressable
                  key={`${it.mediaType}:${it.itemId}`}
                  onPress={() => openItem(it)}
                  style={[s.itemRow, { backgroundColor: colors.card, borderColor: colors.border }]}
                >
                  <Pressable
                    onPress={() => removeItemFromCustomList(activeList.id, it.itemId, it.mediaType)}
                    style={[s.removeBtn, { backgroundColor: colors.destructiveSurface }]}
                  >
                    <Ionicons name="trash-outline" size={16} color={colors.destructive} />
                  </Pressable>
                  <View style={{ flex: 1, alignItems: "flex-end" }}>
                    <Text style={[s.itemTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                      {it.titleAr || it.title}
                    </Text>
                    <Text style={[s.itemMeta, { color: colors.textMuted }]}>
                      {it.mediaType === "manhwa" ? "مانهوا" : it.mediaType === "manga" ? "مانجا" : "أنمي"}
                      {it.score ? ` • ★ ${it.score}` : ""}
                    </Text>
                  </View>
                  {!!it.cover && <Image source={{ uri: it.cover }} style={s.itemCover} />}
                </Pressable>
              ))}
            </View>
          )}
        </ScrollView>
      ) : (
        <ScrollView contentContainerStyle={s.scrollPad} showsVerticalScrollIndicator={false}>
          <Pressable
            onPress={openCreateModal}
            style={[s.createTopBtn, { backgroundColor: colors.button }]}
          >
            <Ionicons name="add-circle-outline" size={20} color={colors.buttonText} />
            <Text style={[s.createTopText, { color: colors.buttonText }]}>إنشاء قائمة مخصصة جديدة</Text>
          </Pressable>

          {customLists.length === 0 ? (
            <View style={[s.emptyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Ionicons name="folder-open-outline" size={38} color={colors.accent} />
              <Text style={[s.emptyTitle, { color: colors.textPrimary }]}>نظّم مكتبتك بطريقتك</Text>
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
                  style={[s.folderCard, { backgroundColor: colors.card, borderColor: colors.border }]}
                >
                  <View style={s.folderTop}>
                    <View style={s.folderActions}>
                      <Pressable onPress={() => confirmDelete(list)} style={s.miniAction}>
                        <Ionicons name="trash-outline" size={16} color={colors.destructive} />
                      </Pressable>
                      <Pressable onPress={() => openEditModal(list)} style={s.miniAction}>
                        <Ionicons name="create-outline" size={16} color={colors.textSecondary} />
                      </Pressable>
                    </View>
                    <View style={{ flex: 1, alignItems: "flex-end" }}>
                      <Text style={[s.folderTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                        {list.name}
                      </Text>
                      <Text style={[s.folderMeta, { color: colors.textMuted }]}>
                        {list.items.length} عمل
                      </Text>
                    </View>
                    <View style={[s.folderIconBox, { backgroundColor: `${list.color || "#8B5CF6"}22` }]}>
                      <Ionicons
                        name={(list.icon as any) || "folder-outline"}
                        size={22}
                        color={list.color || "#8B5CF6"}
                      />
                    </View>
                  </View>

                  {list.items.length > 0 && (
                    <View style={s.thumbStrip}>
                      {list.items.slice(0, 5).map((it) =>
                        it.cover ? (
                          <Image
                            key={`${it.mediaType}:${it.itemId}`}
                            source={{ uri: it.cover }}
                            style={s.miniThumb}
                          />
                        ) : null,
                      )}
                    </View>
                  )}
                </Pressable>
              ))}
            </View>
          )}
        </ScrollView>
      )}

      {/* Create / Rename Modal */}
      <Modal visible={editorOpen} transparent animationType="fade" onRequestClose={() => setEditorOpen(false)}>
        <View style={s.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setEditorOpen(false)} />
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
              <Pressable onPress={() => setEditorOpen(false)} style={[s.cancelBtn, { backgroundColor: colors.surfaceElevated }]}>
                <Text style={[s.cancelText, { color: colors.textSecondary }]}>إلغاء</Text>
              </Pressable>
              <Pressable onPress={handleSave} style={[s.saveBtn, { backgroundColor: colorInput }]}>
                <Text style={s.saveText}>{editingList ? "حفظ التعديل" : "إنشاء"}</Text>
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
  createTopBtn: {
    flexDirection: "row-reverse",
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
  foldersGrid: { gap: 10 },
  folderCard: { borderRadius: 16, borderWidth: 1, padding: 13, gap: 10 },
  folderTop: { flexDirection: "row", alignItems: "center", gap: 10 },
  folderActions: { flexDirection: "row", gap: 6 },
  miniAction: { padding: 6 },
  folderIconBox: { width: 42, height: 42, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  folderTitle: { fontFamily: "Cairo_700Bold", fontSize: 15 },
  folderMeta: { fontFamily: "Cairo_400Regular", fontSize: 11.5 },
  thumbStrip: { flexDirection: "row-reverse", gap: 6 },
  miniThumb: { width: 44, height: 60, borderRadius: 7, backgroundColor: "#18181B" },
  detailHeader: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 4 },
  iconBtn: { width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  itemsList: { gap: 9 },
  itemRow: { flexDirection: "row", alignItems: "center", gap: 11, padding: 10, borderRadius: 14, borderWidth: 1 },
  itemCover: { width: 48, height: 68, borderRadius: 8, backgroundColor: "#18181B" },
  itemTitle: { fontFamily: "Cairo_700Bold", fontSize: 14, textAlign: "right" },
  itemMeta: { fontFamily: "Cairo_600SemiBold", fontSize: 11.5, marginTop: 3 },
  removeBtn: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.68)", justifyContent: "center", paddingHorizontal: 22 },
  modalCard: { borderRadius: 20, borderWidth: 1, padding: 18, gap: 12 },
  modalTitle: { fontFamily: "Cairo_700Bold", fontSize: 17, textAlign: "right" },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontFamily: "Cairo_600SemiBold", fontSize: 13.5, textAlign: "right" },
  pickRow: { flexDirection: "row-reverse", justifyContent: "space-between", alignItems: "center" },
  colorDot: { width: 26, height: 26, borderRadius: 13 },
  iconPick: { width: 34, height: 34, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  modalActions: { flexDirection: "row-reverse", gap: 8, marginTop: 4 },
  cancelBtn: { flex: 1, paddingVertical: 11, borderRadius: 12, alignItems: "center" },
  cancelText: { fontFamily: "Cairo_700Bold", fontSize: 13 },
  saveBtn: { flex: 2, paddingVertical: 11, borderRadius: 12, alignItems: "center" },
  saveText: { fontFamily: "Cairo_700Bold", fontSize: 13, color: "#FFFFFF" },
});
