import React from "react";
import { I18nManager, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { TvPressable as Pressable } from "@/utils/tv";
import { tvFocusStyle } from "@/utils/tvFocus";

const ROW_RTL = I18nManager.isRTL ? ("row" as const) : ("row-reverse" as const);

/**
 * Detail-page action row, unified with Anime NOVA (app/anime/[id].tsx):
 * one row of exactly three buttons — التعليقات / قائمتي / تقييمي — same
 * order, shape and size on phone and TV. «قوائمي» (custom lists) is NOT a
 * fourth button here; it lives as the folder icon in the top bar, exactly
 * like Anime NOVA (see CustomListsFolderButton below).
 */
export type DetailWatchlistAction = {
  label: string;
  icon: string;
  activeIcon: string;
  active: boolean;
  activeColor: string;
  onPress: () => void;
};

export function DetailActionRow({
  tvMode = false,
  onComments,
  watchlist,
  myRating,
  onRating,
  onFocusAction,
  preferredActionKey,
}: {
  tvMode?: boolean;
  onComments: () => void;
  watchlist: DetailWatchlistAction;
  myRating: number;
  onRating: () => void;
  onFocusAction?: (label: string) => void;
  preferredActionKey?: string | null;
}) {
  const colors = useColors();
  const actions = [
    {
      key: "comments",
      icon: "chatbubble-outline",
      activeIcon: "chatbubble",
      label: "التعليقات",
      active: false,
      activeColor: "#38BDF8",
      onPress: onComments,
    },
    {
      key: "watchlist",
      icon: watchlist.icon,
      activeIcon: watchlist.activeIcon,
      label: watchlist.label,
      active: watchlist.active,
      activeColor: watchlist.activeColor,
      onPress: watchlist.onPress,
    },
    {
      key: "rating",
      icon: "star-outline",
      activeIcon: "star",
      label: myRating > 0 ? `تقييمي (${myRating}/10)` : "تقييمي",
      active: myRating > 0,
      activeColor: "#FBBF24",
      onPress: onRating,
    },
  ];
  return (
    <View style={[styles.actionGrid, tvMode && styles.tvActionGrid]}>
      {actions.map(({ key, icon, activeIcon, label, active, activeColor, onPress }) => (
        <Pressable
          key={key}
          onPress={onPress}
          focusable={tvMode}
          nativeFocusOnly
          hasTVPreferredFocus={tvMode && preferredActionKey === key}
          accessibilityRole="button"
          accessibilityLabel={label}
          onFocus={() => onFocusAction?.(key)}
          style={({ focused }: { focused: boolean }) => [
            styles.actionBtn,
            { backgroundColor: colors.card, borderColor: colors.border },
            tvMode && styles.tvActionBtn,
            active && { backgroundColor: activeColor + "18", borderColor: activeColor + "45" },
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Ionicons
            name={(active ? activeIcon : icon) as any}
            size={tvMode ? 18 : 16}
            color={active ? activeColor : colors.textPrimary}
          />
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.8}
            style={[
              styles.actionBtnLabel,
              { color: colors.textPrimary },
              tvMode && styles.tvActionBtnLabel,
              active && { color: activeColor },
            ]}
          >
            {label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * «قوائمي» folder icon for the detail top bar — same place, size and badge
 * as Anime NOVA's anime detail header. Opens the same CustomListPickerModal
 * the old fourth button opened; the feature is moved, not removed.
 */
export function CustomListsFolderButton({
  tvMode = false,
  savedCount = 0,
  onPress,
}: {
  tvMode?: boolean;
  savedCount?: number;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      focusable={tvMode}
      nativeFocusOnly
      accessibilityRole="button"
      accessibilityLabel="حفظ في مجلداتي"
      style={({ focused }: { focused: boolean }) => [
        styles.topBarIconBtn,
        { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
        tvMode && styles.tvTopBarIconBtn,
        savedCount > 0 && {
          backgroundColor: colors.accentSurface,
          borderColor: colors.accentBorder,
        },
        tvMode && tvFocusStyle(focused),
      ]}
    >
      <Ionicons
        name={savedCount > 0 ? "folder" : "folder-outline"}
        size={18}
        color={savedCount > 0 ? colors.accent : colors.textPrimary}
      />
      {savedCount > 0 ? (
        <View style={styles.folderBadge}>
          <Text style={styles.folderBadgeText}>{savedCount}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** Saved-in-custom-lists indicator bar, same as Anime NOVA detail. */
export function SavedCustomListsBar({
  tvMode = false,
  listNames,
  onPress,
}: {
  tvMode?: boolean;
  listNames: string[];
  onPress: () => void;
}) {
  if (!listNames.length) return null;
  return (
    <Pressable
      onPress={onPress}
      focusable={tvMode}
      nativeFocusOnly
      accessibilityRole="button"
      accessibilityLabel="محفوظ في قوائمك، تعديل"
      style={({ focused }: { focused: boolean }) => [
        styles.savedBar,
        tvMode && tvFocusStyle(focused),
      ]}
    >
      <View style={styles.savedBarMain}>
        <Ionicons name="checkmark-circle" size={16} color="#34D399" />
        <Text style={styles.savedBarText} numberOfLines={1}>
          محفوظ في قوائمك: {listNames.join(" • ")}
        </Text>
      </View>
      <Text style={styles.savedBarEdit}>تعديل</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Exact Anime NOVA values (app/anime/[id].tsx actionGrid/actionBtn).
  actionGrid: { flexDirection: ROW_RTL, gap: 10, paddingHorizontal: 16, marginTop: 12 },
  tvActionGrid: { paddingHorizontal: 16, gap: 10, marginTop: 12 },
  actionBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    minHeight: 46,
    paddingVertical: 11,
    borderRadius: 14,
    borderWidth: 1,
  },
  tvActionBtn: { minHeight: 52, paddingVertical: 10, borderRadius: 14, gap: 7 },
  actionBtnLabel: { fontSize: 12, fontFamily: "Cairo_700Bold", flexShrink: 1 },
  tvActionBtnLabel: { fontSize: 13, lineHeight: 20 },
  // Exact Anime NOVA topBarBack box (38x38, radius 12).
  topBarIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  tvTopBarIconBtn: { width: 40, height: 40, borderRadius: 12 },
  folderBadge: {
    position: "absolute",
    top: -4,
    left: -4,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: "#10B981",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 3,
  },
  folderBadgeText: { color: "#ffffff", fontSize: 9.5, fontWeight: "900" },
  savedBar: {
    marginHorizontal: 16,
    marginTop: 10,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    backgroundColor: "rgba(16,185,129,0.12)",
    borderColor: "rgba(16,185,129,0.38)",
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  savedBarMain: { flexDirection: ROW_RTL, alignItems: "center", gap: 6, flex: 1, minWidth: 0 },
  savedBarText: { color: "#D1FAE5", fontSize: 12, fontFamily: "Cairo_700Bold", flex: 1, textAlign: "right" },
  savedBarEdit: { color: "#34D399", fontSize: 11, fontFamily: "Cairo_700Bold" },
});
