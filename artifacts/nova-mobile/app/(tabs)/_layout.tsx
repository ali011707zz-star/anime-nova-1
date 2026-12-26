import { Tabs } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { isNativeTvRingActive, TvPressable, useTvFullScreenOverlay, useTvMetrics } from "@/utils/tv";

type TabIconProps = {
  name: keyof typeof Ionicons.glyphMap;
  label: string;
  color: string;
  focused: boolean;
  tvMode?: boolean;
  iconSize: number;
  fontSize: number;
};

function TabIcon({ name, label, color, focused, tvMode = false, iconSize, fontSize }: TabIconProps) {
  return (
    <View style={styles.tabItem}>
      <Ionicons name={name} size={iconSize} color={color} />
      <Text
        style={[
          styles.tabLabel,
          {
            fontSize,
            lineHeight: Math.round(fontSize * 1.28),
            color,
            fontFamily: focused ? "Cairo_700Bold" : "Cairo_600SemiBold",
          },
          tvMode && styles.tvTabLabel,
        ]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.75}
      >
        {label}
      </Text>
    </View>
  );
}

export default function TabLayout() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { tv: tvMode, isTablet, size: scaleSize } = useTvMetrics();
  const overlayActive = useTvFullScreenOverlay();
  const isIOS = Platform.OS === "ios";
  const isWeb = Platform.OS === "web";
  const bottomInset = isWeb ? 0 : Math.max(0, insets.bottom);
  const iconSize = tvMode ? 22 : scaleSize(21, 22);
  const labelSize = tvMode ? 11.5 : isTablet ? 11 : 10.5;
  const baseHeight = tvMode ? 64 : isWeb ? 74 : isTablet ? 64 : 62;

  return (
    <Tabs
      screenOptions={{
        lazy: true,
        freezeOnBlur: true,
        tabBarActiveTintColor: colors.textPrimary,
        tabBarInactiveTintColor: colors.textSecondary,
        headerShown: false,
        tabBarShowLabel: false,
        tabBarButton: tvMode
          ? (props) => {
              const rawStyle = props.style;
              return (
                <TvPressable
                  {...(props as any)}
                  focusable={true}
                  style={({ focused }) => [
                    typeof rawStyle === "function" ? (rawStyle as any)({ pressed: false }) : rawStyle,
                    styles.tvTabButton,
                    focused && (isNativeTvRingActive() ? styles.tvTabDpadFocusedTintOnly : styles.tvTabDpadFocused),
                  ]}
                />
              );
            }
          : (props) => {
              const rawStyle = props.style;
              return (
                <Pressable
                  {...(props as any)}
                  unstable_pressDelay={0}
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                  android_ripple={{ color: "rgba(255,255,255,0.10)", borderless: true }}
                  style={({ pressed }) => [
                    typeof rawStyle === "function" ? (rawStyle as any)({ pressed }) : rawStyle,
                    styles.mobileTabButton,
                    pressed && { opacity: 0.72 },
                  ]}
                />
              );
            },
        tabBarStyle: {
          display: overlayActive ? "none" : "flex",
          position: isIOS ? "absolute" : "relative",
          backgroundColor: isIOS ? "transparent" : colors.background,
          borderTopWidth: 1,
          borderTopColor: colors.border,
          elevation: 0,
          height: baseHeight + bottomInset,
          paddingBottom: isWeb ? 24 : Math.max(bottomInset, tvMode ? 7 : 6),
          paddingTop: tvMode ? 6 : 6,
        },
        tabBarIconStyle: {
          width: "100%",
          height: tvMode ? 48 : isTablet ? 48 : 46,
          overflow: "visible",
        },
        tabBarBackground: () => null,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name="home" label="الرئيسية" color={color} focused={focused} tvMode={tvMode} iconSize={iconSize} fontSize={labelSize} />
          ),
        }}
      />
      <Tabs.Screen
        name="search"
        options={{
          href: null,
        }}
      />
      <Tabs.Screen
        name="browse"
        options={{
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name="grid" label="تصفح" color={color} focused={focused} tvMode={tvMode} iconSize={iconSize} fontSize={labelSize} />
          ),
        }}
      />
      <Tabs.Screen
        name="animations"
        options={{
          href: null,
        }}
      />
      <Tabs.Screen
        name="dubbed"
        options={{
          href: null,
        }}
      />
      <Tabs.Screen
        name="aw-dubbed"
        options={{
          tabBarStyle: { display: "none" },
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name="film" label="مدبلج" color={color} focused={focused} tvMode={tvMode} iconSize={iconSize} fontSize={labelSize} />
          ),
        }}
      />
      <Tabs.Screen
        name="news"
        options={{ href: null }}
      />
      <Tabs.Screen
        name="downloads"
        options={{
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name={focused ? "download" : "download-outline"} label="تنزيلاتي" color={color} focused={focused} tvMode={tvMode} iconSize={iconSize} fontSize={labelSize} />
          ),
        }}
      />
      <Tabs.Screen
        name="library"
        options={{
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name="bookmark" label="قائمتي" color={color} focused={focused} tvMode={tvMode} iconSize={iconSize} fontSize={labelSize} />
          ),
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  tabItem: {
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    width: "100%",
    paddingHorizontal: 2,
    paddingVertical: 2,
  },
  mobileTabButton: {
    flex: 1,
    minHeight: 54,
    alignItems: "center",
    justifyContent: "center",
  },
  tvTabButton: {
    borderRadius: 11,
    marginHorizontal: 3,
    borderWidth: 1.5,
    borderColor: "transparent",
    backgroundColor: "transparent",
  },
  tvTabDpadFocused: {
    borderColor: "#FACC15",
    backgroundColor: "rgba(250, 204, 21, 0.16)",
  },
  tvTabDpadFocusedTintOnly: {
    backgroundColor: "rgba(250, 204, 21, 0.14)",
  },
  tabLabel: {
    fontSize: 10.5,
    fontFamily: "Cairo_600SemiBold",
    lineHeight: 13.5,
    includeFontPadding: false,
    textAlign: "center",
    width: "100%",
  },
  tvTabLabel: {
    fontSize: 11.5,
    lineHeight: 14.5,
  },
});
