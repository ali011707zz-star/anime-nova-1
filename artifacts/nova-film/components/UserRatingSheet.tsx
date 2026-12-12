import React from "react";
import { Modal, Platform, StyleSheet, Text, View } from "react-native";
import { useColors } from "@/hooks/useColors";
import { TvPressable as Pressable } from "@/utils/tv";
import { tvFocusStyle } from "@/utils/tvFocus";

/** «تقييمي» bottom sheet, same look as the film detail rating sheet. */
export function UserRatingSheet({
  visible,
  tvMode = false,
  myRating,
  onSelect,
  onClose,
}: {
  visible: boolean;
  tvMode?: boolean;
  myRating: number;
  onSelect: (rating: number) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const sheet = (
    <View
      style={[
        styles.sheet,
        { backgroundColor: colors.surface, borderTopColor: colors.border },
      ]}
    >
      <Text style={[styles.title, { color: colors.textPrimary }]}>أضف تقييمك</Text>
      <Text style={[styles.sub, { color: colors.textMuted }]}>اختر تقييمك من 1 إلى 10</Text>
      <View style={styles.btns}>
        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => {
          const isPreferred = tvMode && (myRating > 0 ? n === myRating : n === 8);
          return (
            <Pressable
              key={n}
              onPress={() => onSelect(n)}
              focusable={tvMode}
              nativeFocusOnly
              hasTVPreferredFocus={isPreferred}
              testID={isPreferred ? "nova-tv-preferred-focus" : undefined}
              accessibilityRole="button"
              accessibilityLabel={`تقييم ${n} من 10`}
              style={({ focused }: { focused: boolean }) => [
                styles.num,
                { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
                n <= myRating && { backgroundColor: colors.accentSurface, borderColor: colors.accent },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Text
                style={[
                  styles.numText,
                  { color: colors.textSecondary },
                  n <= myRating && { color: colors.textPrimary },
                ]}
              >
                {n}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {myRating > 0 ? (
        <Pressable
          onPress={() => onSelect(0)}
          focusable={tvMode}
          nativeFocusOnly
          accessibilityRole="button"
          accessibilityLabel="حذف التقييم"
          style={({ focused }: { focused: boolean }) => [
            { marginTop: 10, paddingVertical: 6, paddingHorizontal: 14, borderRadius: 10 },
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Text style={{ color: colors.destructive, fontSize: 12, fontFamily: "Cairo_700Bold", textAlign: "center" }}>
            حذف التقييم
          </Text>
        </Pressable>
      ) : null}
      <Pressable
        onPress={onClose}
        focusable={tvMode}
        nativeFocusOnly
        accessibilityRole="button"
        accessibilityLabel="إغلاق"
        style={({ focused }: { focused: boolean }) => [
          {
            marginTop: 8,
            paddingVertical: 8,
            paddingHorizontal: 18,
            borderRadius: 10,
            backgroundColor: colors.surfaceElevated,
          },
          tvMode && tvFocusStyle(focused),
        ]}
      >
        <Text style={{ color: colors.textSecondary, fontSize: 12, fontFamily: "Cairo_700Bold", textAlign: "center" }}>
          إغلاق
        </Text>
      </Pressable>
    </View>
  );

  if (visible && (tvMode || Platform.OS === "android")) {
    return (
      <View
        style={[styles.overlay, { backgroundColor: colors.overlay }, StyleSheet.absoluteFillObject, { zIndex: 9999, elevation: 9999 }]}
        testID="nova-tv-modal-root"
      >
        <Pressable style={StyleSheet.absoluteFill} focusable={false} accessible={false} onPress={onClose} />
        {sheet}
      </View>
    );
  }
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={[styles.overlay, { backgroundColor: colors.overlay }]}>
        <Pressable style={StyleSheet.absoluteFill} focusable={false} accessible={false} onPress={onClose} />
        {sheet}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "flex-end" },
  sheet: {
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    padding: 24,
    gap: 16,
    borderTopWidth: 1,
  },
  title: { fontSize: 18, fontFamily: "Cairo_800ExtraBold", textAlign: "center" },
  sub: { fontSize: 12, fontFamily: "Cairo_400Regular", textAlign: "center" },
  btns: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" },
  num: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  numText: { fontSize: 14, fontFamily: "Cairo_800ExtraBold" },
});
