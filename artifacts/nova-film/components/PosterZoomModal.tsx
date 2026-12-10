import React from "react";
import {
  Modal,
  View,
  Text,
  Image,
  StyleSheet,
  I18nManager,
  Platform,
  useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TvPressable as Pressable, useTvMetrics, tvFocusStyle } from "@/utils/tv";

const ROW_RTL = (I18nManager.isRTL ? "row" : "row-reverse") as "row" | "row-reverse";

interface PosterZoomModalProps {
  visible: boolean;
  uri: string | null | undefined;
  title?: string;
  subtitle?: string;
  onClose: () => void;
}

export function PosterZoomModal({
  visible,
  uri,
  title,
  subtitle,
  onClose,
}: PosterZoomModalProps) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();

  if (!visible || !uri) return null;

  const topPad = Platform.OS === "web" ? 16 : Math.max(insets.top, 16) + 8;
  const maxPosterW = Math.min(width - 36, tvMode ? 520 : 420);
  const maxPosterH = Math.min(height * 0.72, maxPosterW * 1.48);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          focusable={false}
          accessibilityLabel="إغلاق عرض البوستر"
        />

        {/* Physical top-right close button */}
        <View style={[styles.topBar, { paddingTop: topPad }]}>
          <Pressable
            onPress={onClose}
            focusable={tvMode}
            hasTVPreferredFocus={tvMode}
            accessibilityRole="button"
            accessibilityLabel="إغلاق"
            style={({ pressed, focused }) => [
              styles.closeBtn,
              pressed && { opacity: 0.8, transform: [{ scale: 0.95 }] },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="close" size={tvMode ? 26 : 22} color="#F8FAFC" />
          </Pressable>
        </View>

        <View style={styles.centerWrap} pointerEvents="box-none">
          <View style={[styles.posterFrame, { width: maxPosterW, height: maxPosterH }]}>
            <Image
              source={{ uri }}
              style={styles.posterImage}
              resizeMode="contain"
            />
          </View>
          {title ? (
            <View style={styles.captionWrap}>
              <Text style={[styles.title, tvMode && styles.tvTitle]} numberOfLines={2}>
                {title}
              </Text>
              {subtitle ? (
                <Text style={styles.subtitle} numberOfLines={1}>
                  {subtitle}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(3, 7, 16, 0.94)",
    justifyContent: "center",
    alignItems: "center",
  },
  topBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 18,
    flexDirection: ROW_RTL,
    justifyContent: "flex-start",
    zIndex: 10,
  },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(15, 23, 42, 0.85)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.28)",
    alignItems: "center",
    justifyContent: "center",
  },
  centerWrap: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 18,
    width: "100%",
  },
  posterFrame: {
    borderRadius: 20,
    overflow: "hidden",
    backgroundColor: "rgba(15, 23, 42, 0.65)",
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.25)",
    shadowColor: "#000",
    shadowOpacity: 0.55,
    shadowRadius: 24,
    elevation: 16,
  },
  posterImage: {
    width: "100%",
    height: "100%",
  },
  captionWrap: {
    marginTop: 16,
    paddingHorizontal: 16,
    alignItems: "center",
    maxWidth: 420,
  },
  title: {
    fontSize: 16,
    fontFamily: "Cairo_700Bold",
    color: "#F8FAFC",
    textAlign: "center",
  },
  tvTitle: {
    fontSize: 21,
  },
  subtitle: {
    marginTop: 4,
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
    color: "#94A3B8",
    textAlign: "center",
  },
});
