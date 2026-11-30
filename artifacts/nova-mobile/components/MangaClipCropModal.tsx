import React, { useRef, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  Image,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { captureRef } from "react-native-view-shot";
import * as MediaLibrary from "expo-media-library";
import { TvPressable as Pressable } from "@/utils/tv";
import { useColors } from "@/hooks/useColors";
import { saveClipFromTempUri } from "@/utils/savedClipsStore";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

type AspectPreset = { key: string; label: string; ratio: number };

const PRESETS: AspectPreset[] = [
  { key: "full", label: "كاملة", ratio: 0.72 },
  { key: "portrait", label: "عمودي 4:5", ratio: 0.8 },
  { key: "square", label: "مربع 1:1", ratio: 1 },
  { key: "wide", label: "سينمائي 16:9", ratio: 1.65 },
];

export function MangaClipCropModal({
  visible,
  sourceUri,
  mangaId,
  mangaTitle,
  chapterLabel,
  onClose,
  onSaved,
}: {
  visible: boolean;
  sourceUri: string | null;
  mangaId: string;
  mangaTitle: string;
  chapterLabel: string;
  onClose: () => void;
  onSaved?: (msg: string) => void;
}) {
  const colors = useColors();
  const cropBoxRef = useRef<View>(null);
  const [aspectKey, setAspectKey] = useState<string>("square");
  const [zoom, setZoom] = useState<number>(1.0);
  const [offsetY, setOffsetY] = useState<number>(0);
  const [note, setNote] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  if (!visible || !sourceUri) return null;

  const activePreset = PRESETS.find((p) => p.key === aspectKey) || PRESETS[2];

  const handleSave = async (alsoSaveToGallery: boolean) => {
    if (saving || !cropBoxRef.current) return;
    setSaving(true);
    setFeedback(null);
    try {
      const croppedUri = await captureRef(cropBoxRef, {
        format: "jpg",
        quality: 0.92,
      });

      await saveClipFromTempUri({
        tempUri: croppedUri,
        mangaId,
        mangaTitle,
        chapterLabel,
        note,
        aspect: aspectKey,
      });

      let galleryMsg = "";
      if (alsoSaveToGallery) {
        const perm = await MediaLibrary.requestPermissionsAsync();
        if (perm.granted) {
          await MediaLibrary.saveToLibraryAsync(croppedUri);
          galleryMsg = " ومعرض الصور";
        }
      }

      const msg = `تم حفظ اللقطة في ألبومك${galleryMsg} بنجاح`;
      setNote("");
      onSaved?.(msg);
      onClose();
    } catch {
      setFeedback("تعذر حفظ اللقطة، حاول مرة أخرى");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[s.overlay, { backgroundColor: "rgba(0,0,0,0.86)" }]}>
        <View style={[s.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={[s.header, { flexDirection: ROW_RTL }]}>
            <View style={{ flex: 1 }}>
              <Text style={[s.title, { color: colors.textPrimary }]}>قص وحفظ لقطة مفضلة</Text>
              <Text style={[s.sub, { color: colors.textMuted }]} numberOfLines={1}>
                {mangaTitle} {chapterLabel ? `· ${chapterLabel}` : ""}
              </Text>
            </View>
            <Pressable onPress={onClose} style={[s.closeBtn, { backgroundColor: colors.surfaceElevated }]}>
              <Ionicons name="close" size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          {/* Crop Preview Frame */}
          <View style={s.previewOuter}>
            <View
              ref={cropBoxRef}
              collapsable={false}
              style={[
                s.cropFrame,
                {
                  aspectRatio: activePreset.ratio,
                  borderColor: colors.accentBorder,
                },
              ]}
            >
              <Image
                source={{ uri: sourceUri }}
                resizeMode="cover"
                style={[
                  s.cropImage,
                  {
                    transform: [{ scale: zoom }, { translateY: offsetY }],
                  },
                ]}
              />
            </View>
          </View>

          {/* Aspect Presets */}
          <View style={[s.presetRow, { flexDirection: ROW_RTL }]}>
            {PRESETS.map((p) => {
              const active = p.key === aspectKey;
              return (
                <Pressable
                  key={p.key}
                  onPress={() => {
                    setAspectKey(p.key);
                    setOffsetY(0);
                  }}
                  style={[
                    s.presetChip,
                    {
                      backgroundColor: active ? colors.accent : colors.surfaceElevated,
                      borderColor: active ? colors.accent : colors.border,
                    },
                  ]}
                >
                  <Text style={[s.presetText, { color: active ? colors.buttonText : colors.textSecondary }]}>
                    {p.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Fine Frame Positioning & Zoom */}
          <View style={[s.adjustRow, { flexDirection: ROW_RTL }]}>
            <Pressable
              onPress={() => setOffsetY((v) => Math.max(-120, v - 22))}
              style={[s.adjBtn, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}
            >
              <Ionicons name="arrow-up" size={15} color={colors.textPrimary} />
            </Pressable>
            <Pressable
              onPress={() => setOffsetY((v) => Math.min(120, v + 22))}
              style={[s.adjBtn, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}
            >
              <Ionicons name="arrow-down" size={15} color={colors.textPrimary} />
            </Pressable>
            <Pressable
              onPress={() => setZoom((z) => Math.min(2.2, +(z + 0.15).toFixed(2)))}
              style={[s.adjBtn, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}
            >
              <Ionicons name="add" size={16} color={colors.textPrimary} />
            </Pressable>
            <Pressable
              onPress={() => setZoom((z) => Math.max(1.0, +(z - 0.15).toFixed(2)))}
              style={[s.adjBtn, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}
            >
              <Ionicons name="remove" size={16} color={colors.textPrimary} />
            </Pressable>
            <Pressable
              onPress={() => {
                setZoom(1.0);
                setOffsetY(0);
              }}
              style={[s.resetBtn, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}
            >
              <Text style={[s.resetText, { color: colors.textSecondary }]}>إعادة ضبط</Text>
            </Pressable>
          </View>

          {/* Optional Arabic Caption */}
          <TextInput
            value={note}
            onChangeText={setNote}
            placeholder="أضف تعليقاً قصيراً للقطة (اختياري)..."
            placeholderTextColor={colors.textMuted}
            maxLength={80}
            style={[
              s.noteInput,
              {
                backgroundColor: colors.card,
                borderColor: colors.border,
                color: colors.textPrimary,
              },
            ]}
          />

          {feedback ? <Text style={s.errText}>{feedback}</Text> : null}

          <View style={[s.actionRow, { flexDirection: ROW_RTL }]}>
            <Pressable
              onPress={() => void handleSave(false)}
              disabled={saving}
              style={[s.primaryBtn, { backgroundColor: colors.accent }]}
            >
              {saving ? (
                <ActivityIndicator size="small" color={colors.buttonText} />
              ) : (
                <>
                  <Ionicons name="albums-outline" size={16} color={colors.buttonText} />
                  <Text style={[s.primaryBtnText, { color: colors.buttonText }]}>حفظ في ألبومي</Text>
                </>
              )}
            </Pressable>

            <Pressable
              onPress={() => void handleSave(true)}
              disabled={saving}
              style={[s.secondaryBtn, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}
            >
              <Ionicons name="download-outline" size={16} color={colors.textPrimary} />
              <Text style={[s.secondaryBtnText, { color: colors.textPrimary }]}>ألبومي + المعرض</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "center", paddingHorizontal: 16 },
  sheet: { borderRadius: 20, borderWidth: 1, padding: 16, gap: 12, maxHeight: "92%" },
  header: { alignItems: "center", gap: 10 },
  title: { fontSize: 15, fontFamily: "Cairo_800ExtraBold", textAlign: "right" },
  sub: { fontSize: 11.5, fontFamily: "Cairo_500Medium", textAlign: "right" },
  closeBtn: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  previewOuter: { alignItems: "center", justifyContent: "center", maxHeight: 265 },
  cropFrame: {
    width: "100%",
    maxHeight: 260,
    maxWidth: 280,
    borderRadius: 14,
    overflow: "hidden",
    backgroundColor: "#000",
    borderWidth: 1.5,
  },
  cropImage: { width: "100%", height: "100%" },
  presetRow: { gap: 6, justifyContent: "center", flexWrap: "wrap" },
  presetChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, borderWidth: 1 },
  presetText: { fontSize: 11.5, fontFamily: "Cairo_700Bold" },
  adjustRow: { gap: 8, alignItems: "center", justifyContent: "center" },
  adjBtn: { width: 36, height: 34, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  resetBtn: { paddingHorizontal: 10, height: 34, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  resetText: { fontSize: 11, fontFamily: "Cairo_700Bold" },
  noteInput: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
  },
  errText: { color: "#F87171", fontSize: 12, fontFamily: "Cairo_700Bold", textAlign: "center" },
  actionRow: { gap: 8 },
  primaryBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 11,
    borderRadius: 12,
  },
  primaryBtnText: { fontSize: 12.5, fontFamily: "Cairo_800ExtraBold" },
  secondaryBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 1,
  },
  secondaryBtnText: { fontSize: 12, fontFamily: "Cairo_700Bold" },
});
