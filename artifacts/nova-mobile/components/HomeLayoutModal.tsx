import React, { useMemo } from "react";
import {
  I18nManager,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { TvPressable as Pressable, tvFocusStyle, useTvMetrics } from "@/utils/tv";
import {
  DEFAULT_HOME_SECTIONS,
  type HomeSectionMeta,
} from "@/utils/homeLayoutLogic.mjs";
import { useHomeLayout } from "@/utils/homeLayoutStore";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";
const SECTION_META_MAP = new Map<string, HomeSectionMeta>(
  DEFAULT_HOME_SECTIONS.map((m) => [m.id, m]),
);

export function HomeLayoutModal({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { tv: tvMode } = useTvMetrics();
  const { layout, toggleSection, moveSection, resetLayout } = useHomeLayout();

  const visibleCount = useMemo(() => layout.filter((x) => x.visible).length, [layout]);
  const styles = useMemo(() => createStyles(colors, tvMode), [colors, tvMode]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View
          style={[
            styles.sheet,
            tvMode && styles.tvSheet,
            { paddingBottom: Math.max(insets.bottom, 16) },
          ]}
        >
          {/* Sheet handle */}
          {!tvMode ? <View style={styles.handle} /> : null}

          {/* Header */}
          <View style={styles.header}>
            <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 10, flex: 1 }}>
              <View style={[styles.headerBadge, { backgroundColor: `${colors.accent}20`, borderColor: `${colors.accent}55` }]}>
                <Ionicons name="layers-outline" size={18} color={colors.accent} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.title}>تخصيص الصفحة الرئيسية</Text>
                <Text style={styles.subtitle}>
                  أظهر أو أخفِ الأقسام ورتّبها كما تحب • {visibleCount}/{layout.length} ظاهر
                </Text>
              </View>
            </View>
            <Pressable
              onPress={onClose}
              focusable={tvMode}
              hitSlop={8}
              style={({ focused }) => [styles.closeBtn, tvMode && tvFocusStyle(focused)]}
            >
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </Pressable>
          </View>

          {/* Sections list */}
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ gap: 8, paddingVertical: 6 }}
            style={{ maxHeight: tvMode ? 430 : 460 }}
          >
            {layout.map((entry, idx) => {
              const meta = SECTION_META_MAP.get(entry.id);
              if (!meta) return null;
              const isFirst = idx === 0;
              const isLast = idx === layout.length - 1;
              const disableHide = entry.visible && visibleCount <= 1;

              return (
                <View
                  key={entry.id}
                  style={[
                    styles.row,
                    !entry.visible && { opacity: 0.56 },
                  ]}
                >
                  {/* Icon + Title */}
                  <View style={[styles.rowIcon, { backgroundColor: `${meta.accent}1A`, borderColor: `${meta.accent}44` }]}>
                    <Ionicons name={meta.icon as any} size={17} color={meta.accent} />
                  </View>

                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.rowTitle} numberOfLines={1}>{meta.title}</Text>
                    <Text style={styles.rowSub} numberOfLines={1}>{meta.subtitle}</Text>
                  </View>

                  {/* Reorder Up / Down */}
                  <View style={styles.orderBtns}>
                    <Pressable
                      onPress={() => moveSection(entry.id, "up")}
                      disabled={isFirst}
                      focusable={tvMode && !isFirst}
                      hitSlop={4}
                      style={({ focused }) => [
                        styles.arrowBtn,
                        isFirst && styles.arrowBtnDisabled,
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Ionicons
                        name="chevron-up"
                        size={16}
                        color={isFirst ? colors.textMuted : colors.textPrimary}
                      />
                    </Pressable>
                    <Pressable
                      onPress={() => moveSection(entry.id, "down")}
                      disabled={isLast}
                      focusable={tvMode && !isLast}
                      hitSlop={4}
                      style={({ focused }) => [
                        styles.arrowBtn,
                        isLast && styles.arrowBtnDisabled,
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Ionicons
                        name="chevron-down"
                        size={16}
                        color={isLast ? colors.textMuted : colors.textPrimary}
                      />
                    </Pressable>
                  </View>

                  {/* Toggle Switch */}
                  <Switch
                    value={entry.visible}
                    onValueChange={() => toggleSection(entry.id)}
                    disabled={disableHide}
                    trackColor={{ false: colors.surface, true: `${colors.accent}88` }}
                    thumbColor={entry.visible ? colors.accent : "#9CA3AF"}
                  />
                </View>
              );
            })}
          </ScrollView>

          {visibleCount <= 1 ? (
            <Text style={styles.guardNote}>يجب إبقاء قسم واحد ظاهر على الأقل في الصفحة الرئيسية</Text>
          ) : null}

          {/* Footer actions */}
          <View style={styles.footer}>
            <Pressable
              onPress={resetLayout}
              focusable={tvMode}
              style={({ focused, pressed }) => [
                styles.resetBtn,
                pressed && { opacity: 0.8 },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="refresh-outline" size={16} color={colors.textPrimary} />
              <Text style={styles.resetBtnText}>استعادة الافتراضي</Text>
            </Pressable>

            <Pressable
              onPress={onClose}
              focusable={tvMode}
              style={({ focused, pressed }) => [
                styles.doneBtn,
                { backgroundColor: colors.accent },
                pressed && { opacity: 0.88 },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="checkmark" size={17} color="#FFFFFF" />
              <Text style={styles.doneBtnText}>تم</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function createStyles(colors: ReturnType<typeof useColors>, tvMode: boolean) {
  return StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.68)",
      justifyContent: tvMode ? "center" : "flex-end",
      alignItems: tvMode ? "center" : "stretch",
    },
    sheet: {
      backgroundColor: colors.background,
      borderTopLeftRadius: 24,
      borderTopRightRadius: 24,
      borderTopWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 16,
      paddingTop: 10,
    },
    tvSheet: {
      width: "62%",
      maxWidth: 680,
      borderRadius: 24,
      borderWidth: 1,
      paddingTop: 18,
    },
    handle: {
      width: 42,
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.border,
      alignSelf: "center",
      marginBottom: 12,
    },
    header: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: 10,
      gap: 10,
    },
    headerBadge: {
      width: 38,
      height: 38,
      borderRadius: 12,
      borderWidth: 1,
      alignItems: "center",
      justifyContent: "center",
    },
    title: {
      fontSize: 16,
      fontFamily: "Cairo_700Bold",
      color: colors.textPrimary,
      textAlign: "right",
    },
    subtitle: {
      fontSize: 11.5,
      fontFamily: "Cairo_600SemiBold",
      color: colors.textMuted,
      textAlign: "right",
    },
    closeBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
    },
    row: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 9,
      paddingHorizontal: 10,
      paddingVertical: 10,
      borderRadius: 14,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    rowIcon: {
      width: 34,
      height: 34,
      borderRadius: 10,
      borderWidth: 1,
      alignItems: "center",
      justifyContent: "center",
    },
    rowTitle: {
      fontSize: 13.5,
      fontFamily: "Cairo_700Bold",
      color: colors.textPrimary,
      textAlign: "right",
    },
    rowSub: {
      fontSize: 11,
      fontFamily: "Cairo_400Regular",
      color: colors.textMuted,
      textAlign: "right",
    },
    orderBtns: {
      flexDirection: "column",
      gap: 2,
    },
    arrowBtn: {
      width: 28,
      height: 24,
      borderRadius: 7,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
    },
    arrowBtnDisabled: {
      opacity: 0.32,
    },
    guardNote: {
      fontSize: 11,
      fontFamily: "Cairo_600SemiBold",
      color: "#FBBF24",
      textAlign: "center",
      marginTop: 6,
    },
    footer: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 10,
      marginTop: 12,
    },
    resetBtn: {
      flex: 1,
      height: 44,
      borderRadius: 13,
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    resetBtnText: {
      fontSize: 13,
      fontFamily: "Cairo_700Bold",
      color: colors.textPrimary,
    },
    doneBtn: {
      flex: 1,
      height: 44,
      borderRadius: 13,
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "center",
      gap: 5,
    },
    doneBtnText: {
      fontSize: 14,
      fontFamily: "Cairo_700Bold",
      color: "#FFFFFF",
    },
  });
}
