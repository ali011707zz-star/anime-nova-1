import React, { useCallback, useEffect, useState } from "react";
import { I18nManager, Image, Modal, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as MediaLibrary from "expo-media-library";
import { TvPressable as Pressable } from "@/utils/tv";
import { useColors } from "@/hooks/useColors";
import { deleteSavedClip, loadSavedClips, type SavedMangaClip } from "@/utils/savedClipsStore";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

export function SavedClipsAlbumPanel() {
  const colors = useColors();
  const [clips, setClips] = useState<SavedMangaClip[]>([]);
  const [selected, setSelected] = useState<SavedMangaClip | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const list = await loadSavedClips();
    setClips(list);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2500);
  };

  const handleSaveGallery = async (clip: SavedMangaClip) => {
    try {
      const perm = await MediaLibrary.requestPermissionsAsync();
      if (!perm.granted) {
        showToast("يرجى منح صلاحية الصور للحفظ في المعرض");
        return;
      }
      await MediaLibrary.saveToLibraryAsync(clip.uri);
      showToast("تم حفظ اللقطة في معرض الصور بنجاح");
    } catch {
      showToast("تعذر حفظ اللقطة في المعرض");
    }
  };

  const handleDelete = async (clip: SavedMangaClip) => {
    const next = await deleteSavedClip(clip.id);
    setClips(next);
    if (selected?.id === clip.id) setSelected(null);
    showToast("تم حذف اللقطة من الألبوم");
  };

  if (clips.length === 0) {
    return (
      <View style={[s.emptyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Ionicons name="images-outline" size={38} color={colors.textMuted} />
        <Text style={[s.emptyTitle, { color: colors.textPrimary }]}>ألبوم اللقطات فارغ</Text>
        <Text style={[s.emptySub, { color: colors.textMuted }]}>
          أثناء مشاهدة أي فيلم أو حلقة، اضغط على أيقونة لقطة الشاشة في المشغّل وستُحفظ لقطاتك هنا تلقائياً.
        </Text>
      </View>
    );
  }

  return (
    <View style={s.wrap}>
      {toast ? (
        <View style={s.toastBox}>
          <Ionicons name="checkmark-circle" size={16} color="#34D399" />
          <Text style={s.toastText}>{toast}</Text>
        </View>
      ) : null}

      <View style={s.grid}>
        {clips.map((clip) => (
          <Pressable
            key={clip.id}
            onPress={() => setSelected(clip)}
            style={[s.card, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            <Image source={{ uri: clip.uri }} style={s.thumb} resizeMode="cover" />
            <View style={s.meta}>
              <Text style={[s.mangaTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                {clip.mangaTitle}
              </Text>
              {clip.chapterLabel ? (
                <Text style={[s.chLabel, { color: colors.accent }]} numberOfLines={1}>
                  {clip.chapterLabel}
                </Text>
              ) : null}
              {clip.note ? (
                <Text style={[s.noteText, { color: colors.textSecondary }]} numberOfLines={1}>
                  {clip.note}
                </Text>
              ) : null}
            </View>
          </Pressable>
        ))}
      </View>

      {/* Fullscreen Lightbox */}
      <Modal visible={Boolean(selected)} transparent animationType="fade" onRequestClose={() => setSelected(null)}>
        {selected ? (
          <View style={s.lightboxOverlay}>
            <View style={[s.lightboxCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <View style={[s.lbHeader, { flexDirection: ROW_RTL }]}>
                <View style={{ flex: 1 }}>
                  <Text style={[s.lbTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                    {selected.mangaTitle}
                  </Text>
                  <Text style={[s.lbSub, { color: colors.textMuted }]} numberOfLines={1}>
                    {selected.chapterLabel} {selected.note ? `· ${selected.note}` : ""}
                  </Text>
                </View>
                <Pressable onPress={() => setSelected(null)} style={[s.lbClose, { backgroundColor: colors.surfaceElevated }]}>
                  <Ionicons name="close" size={18} color={colors.textPrimary} />
                </Pressable>
              </View>

              <Image source={{ uri: selected.uri }} style={s.lbImage} resizeMode="contain" />

              <View style={[s.lbActions, { flexDirection: ROW_RTL }]}>
                <Pressable
                  onPress={() => void handleSaveGallery(selected)}
                  style={[s.lbPrimary, { backgroundColor: colors.accent }]}
                >
                  <Ionicons name="download-outline" size={16} color={colors.buttonText} />
                  <Text style={[s.lbPrimaryText, { color: colors.buttonText }]}>حفظ في المعرض</Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleDelete(selected)}
                  style={s.lbDelete}
                >
                  <Ionicons name="trash-outline" size={16} color="#F87171" />
                  <Text style={s.lbDeleteText}>حذف</Text>
                </Pressable>
              </View>
            </View>
          </View>
        ) : null}
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: 10 },
  toastBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    backgroundColor: "rgba(16,185,129,0.16)",
    borderWidth: 1,
    borderColor: "rgba(16,185,129,0.42)",
  },
  toastText: { color: "#6EE7B7", fontSize: 12, fontFamily: "Cairo_700Bold", flex: 1, textAlign: "right" },
  emptyBox: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 24,
    alignItems: "center",
    gap: 8,
  },
  emptyTitle: { fontSize: 15, fontFamily: "Cairo_800ExtraBold" },
  emptySub: { fontSize: 12, fontFamily: "Cairo_500Medium", textAlign: "center", lineHeight: 20 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  card: {
    width: "48%",
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
  },
  thumb: { width: "100%", height: 150, backgroundColor: "#000" },
  meta: { padding: 8, gap: 2 },
  mangaTitle: { fontSize: 12, fontFamily: "Cairo_700Bold", textAlign: "right" },
  chLabel: { fontSize: 10.5, fontFamily: "Cairo_700Bold", textAlign: "right" },
  noteText: { fontSize: 10.5, fontFamily: "Cairo_500Medium", textAlign: "right" },
  lightboxOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.9)", justifyContent: "center", padding: 16 },
  lightboxCard: { borderRadius: 18, borderWidth: 1, padding: 14, gap: 12 },
  lbHeader: { alignItems: "center", gap: 10 },
  lbTitle: { fontSize: 14.5, fontFamily: "Cairo_800ExtraBold", textAlign: "right" },
  lbSub: { fontSize: 11.5, fontFamily: "Cairo_500Medium", textAlign: "right" },
  lbClose: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  lbImage: { width: "100%", height: 340, borderRadius: 12, backgroundColor: "#000" },
  lbActions: { gap: 8 },
  lbPrimary: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 11,
    borderRadius: 12,
  },
  lbPrimaryText: { fontSize: 12.5, fontFamily: "Cairo_800ExtraBold" },
  lbDelete: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: "rgba(239,68,68,0.14)",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.42)",
  },
  lbDeleteText: { color: "#F87171", fontSize: 12.5, fontFamily: "Cairo_700Bold" },
});
