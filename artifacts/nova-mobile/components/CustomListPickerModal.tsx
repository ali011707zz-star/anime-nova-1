import React, { useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { type CustomListItem, useApp } from "@/context/AppContext";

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

export function CustomListPickerModal({
  visible,
  onClose,
  item,
}: {
  visible: boolean;
  onClose: () => void;
  item: Omit<CustomListItem, "addedAt"> | null;
}) {
  const colors = useColors();
  const { customLists, createCustomList, toggleItemInCustomList, getItemCustomListIds } = useApp();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState(LIST_COLORS[0]);
  const [newIcon, setNewIcon] = useState<keyof typeof Ionicons.glyphMap>(LIST_ICONS[0]);

  const memberIds = item ? new Set(getItemCustomListIds(item.itemId, item.mediaType)) : new Set<string>();

  const handleCreate = async () => {
    const clean = newName.trim();
    if (!clean) return;
    const created = await createCustomList(clean, newIcon, newColor);
    if (created && item) {
      await toggleItemInCustomList(created.id, item);
    }
    setNewName("");
    setCreating(false);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[s.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={s.header}>
            <Pressable onPress={onClose} style={[s.closeBtn, { backgroundColor: colors.surfaceElevated }]}>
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
                  onPress={() => item && toggleItemInCustomList(list.id, item)}
                  style={[
                    s.listRow,
                    {
                      backgroundColor: checked ? colors.accentSurface : colors.card,
                      borderColor: checked ? list.color || colors.accent : colors.border,
                    },
                  ]}
                >
                  <Ionicons
                    name={checked ? "checkbox" : "square-outline"}
                    size={22}
                    color={checked ? list.color || colors.accent : colors.textMuted}
                  />
                  <View style={{ flex: 1, alignItems: "flex-end" }}>
                    <Text style={[s.listName, { color: colors.textPrimary }]}>{list.name}</Text>
                    <Text style={[s.listCount, { color: colors.textMuted }]}>
                      {list.items.length} عمل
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
                style={[s.input, { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface }]}
              />
              <View style={s.pickRow}>
                {LIST_COLORS.map((c) => (
                  <Pressable
                    key={c}
                    onPress={() => setNewColor(c)}
                    style={[
                      s.colorDot,
                      { backgroundColor: c, borderWidth: newColor === c ? 2.5 : 0, borderColor: "#FFFFFF" },
                    ]}
                  />
                ))}
              </View>
              <View style={s.pickRow}>
                {LIST_ICONS.map((ic) => (
                  <Pressable
                    key={ic}
                    onPress={() => setNewIcon(ic)}
                    style={[
                      s.iconPick,
                      {
                        backgroundColor: newIcon === ic ? `${newColor}2A` : colors.surfaceElevated,
                        borderColor: newIcon === ic ? newColor : "transparent",
                      },
                    ]}
                  >
                    <Ionicons name={ic} size={16} color={newIcon === ic ? newColor : colors.textSecondary} />
                  </Pressable>
                ))}
              </View>
              <View style={s.createActions}>
                <Pressable onPress={() => setCreating(false)} style={[s.cancelBtn, { backgroundColor: colors.surfaceElevated }]}>
                  <Text style={[s.cancelText, { color: colors.textSecondary }]}>إلغاء</Text>
                </Pressable>
                <Pressable onPress={handleCreate} style={[s.saveBtn, { backgroundColor: newColor }]}>
                  <Text style={s.saveText}>إنشاء وإضافة</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable
              onPress={() => setCreating(true)}
              style={[s.newBtn, { backgroundColor: colors.button }]}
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
    flexDirection: "row-reverse",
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
    flexDirection: "row-reverse",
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
  },
  saveText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 13,
    color: "#FFFFFF",
  },
  newBtn: {
    flexDirection: "row-reverse",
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
