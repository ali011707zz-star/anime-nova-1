import { Tabs } from "expo-router";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import React from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { chromeHiddenAnim, resetChromeVisibility } from "@/utils/chromeScrollVisibility";
import { isNativeTvRingActive, TvPressable, useTvFullScreenOverlay, useTvMetrics } from "@/utils/tv";

type TabIconProps = {
  name: string;
  family?: "ion" | "mci";
  label: string;
  color: string;
  focused: boolean;
  tvMode?: boolean;
  iconSize: number;
  fontSize: number;
};

function TabIcon({ name, family = "ion", label, color, focused, tvMode = false, iconSize, fontSize }: TabIconProps) {
  return (
    <View style={styles.tabItem}>
      {family === "mci" ? (
        <MaterialCommunityIcons name={name as keyof typeof MaterialCommunityIcons.glyphMap} size={iconSize + 1} color={color} />
      ) : (
        <Ionicons name={name as keyof typeof Ionicons.glyphMap} size={iconSize} color={color} />
      )}
      <Text
        style={[
          styles.tabLabel,
          { fontSize, lineHeight: Math.round(fontSize * 1.28), color, fontWeight: focused ? "700" : "500" },
          tvMode && styles.tvTabLabel,
        ]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.78}
      >
        {label}
      </Text>
    </View>
  );
}

const VISIBLE_TABS: Record<
  string,
  { family?: "ion" | "mci"; icon: string; activeIcon?: string; label: string }
> = {
  index: { icon: "home-outline", activeIcon: "home", label: "الرئيسية" },
  drama: { family: "mci", icon: "drama-masks", activeIcon: "drama-masks", label: "الدراما" },
  animations: { family: "mci", icon: "animation-play-outline", activeIcon: "animation-play", label: "أنميشن" },
  downloads: { icon: "download-outline", activeIcon: "download", label: "تنزيلاتي" },
  library: { icon: "bookmark-outline", activeIcon: "bookmark", label: "قائمتي" },
};

export default function TabLayout() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { tv: tvMode, isTablet, size: scaleSize } = useTvMetrics();
  const overlayActive = useTvFullScreenOverlay();
  const isIOS = Platform.OS === "ios";
  const isWeb = Platform.OS === "web";
  const bottomInset = isWeb ? 18 : insets.bottom;
  const iconSize = tvMode ? 19 : scaleSize(20, 21);
  const labelSize = tvMode ? 11.5 : isTablet ? 11 : 10.5;
  const tabBarTotalHeight = (tvMode ? 58 : isTablet ? 58 : 56) + Math.max(bottomInset, 6);
  const useAutoHideTabBar = !tvMode && !isWeb;

  const tabTranslateY = chromeHiddenAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, tabBarTotalHeight + 16],
  });
  const tabOpacity = chromeHiddenAnim.interpolate({
    inputRange: [0, 0.7, 1],
    outputRange: [1, 0.25, 0],
  });

  return (
    <Tabs
      tabBar={
        useAutoHideTabBar
          ? ({ state, descriptors, navigation }) => {
              const activeRoute = state.routes[state.index];
              const activeOpts = activeRoute ? descriptors[activeRoute.key]?.options : undefined;
              const hiddenByRoute = (activeOpts?.tabBarStyle as any)?.display === "none";
              if (overlayActive || hiddenByRoute) return null;
              return (
                <Animated.View
                  style={[
                    styles.autoHideTabWrap,
                    {
                      backgroundColor: isIOS ? "rgba(11,13,18,0.88)" : colors.background,
                      borderTopColor: colors.border,
                      height: tabBarTotalHeight,
                      paddingBottom: Math.max(bottomInset, 6),
                      paddingTop: 6,
                      opacity: tabOpacity,
                      transform: [{ translateY: tabTranslateY }],
                    },
                  ]}
                >
                  {state.routes.map((route, idx) => {
                    const meta = VISIBLE_TABS[route.name];
                    if (!meta) return null;
                    const isFocused = state.index === idx;
                    const tint = isFocused ? colors.accent : colors.textSecondary;
                    const onPress = () => {
                      resetChromeVisibility();
                      const event = navigation.emit({
                        type: "tabPress",
                        target: route.key,
                        canPreventDefault: true,
                      });
                      if (!isFocused && !event.defaultPrevented) {
                        navigation.navigate(route.name, route.params);
                      }
                    };
                    const onLongPress = () => {
                      navigation.emit({ type: "tabLongPress", target: route.key });
                    };
                    return (
                      <Pressable
                        key={route.key}
                        accessibilityRole="button"
                        accessibilityState={isFocused ? { selected: true } : {}}
                        onPress={onPress}
                        onLongPress={onLongPress}
                        unstable_pressDelay={0}
                        hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                        android_ripple={{ color: "rgba(255,255,255,0.10)", borderless: true }}
                        style={({ pressed }) => [
                          styles.mobileTabButton,
                          pressed && { opacity: 0.72 },
                        ]}
                      >
                        <TabIcon
                          family={meta.family}
                          name={isFocused && meta.activeIcon ? meta.activeIcon : meta.icon}
                          label={meta.label}
                          color={tint}
                          focused={isFocused}
                          tvMode={false}
                          iconSize={iconSize}
                          fontSize={labelSize}
                        />
                      </Pressable>
                    );
                  })}
                </Animated.View>
              );
            }
          : undefined
      }
      screenOptions={{
        tabBarActiveTintColor: colors.accent,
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
          : undefined,
        tabBarStyle: {
          display: overlayActive ? "none" : "flex",
          position: "absolute",
          backgroundColor: isIOS ? "transparent" : colors.background,
          borderTopWidth: 1,
          borderTopColor: colors.border,
          elevation: 0,
          height: tabBarTotalHeight,
          paddingBottom: Math.max(bottomInset, 6),
          paddingTop: 6,
        },
        tabBarIconStyle: {
          width: "100%",
          height: tvMode ? 44 : 42,
          overflow: "visible",
        },
        tabBarBackground: () => null,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name={focused ? "home" : "home-outline"} label="الرئيسية" color={color} focused={focused} tvMode={tvMode} iconSize={iconSize} fontSize={labelSize} />
          ),
        }}
      />
      <Tabs.Screen name="search" options={{ href: null }} />
      <Tabs.Screen
        name="drama"
        options={{
          tabBarIcon: ({ color, focused }) => (
            <TabIcon family="mci" name="drama-masks" label="الدراما" color={color} focused={focused} tvMode={tvMode} iconSize={iconSize} fontSize={labelSize} />
          ),
        }}
      />
      <Tabs.Screen name="browse" options={{ href: null }} />
      <Tabs.Screen
        name="animations"
        options={{
          tabBarIcon: ({ color, focused }) => (
            <TabIcon family="mci" name={focused ? "animation-play" : "animation-play-outline"} label="أنميشن" color={color} focused={focused} tvMode={tvMode} iconSize={iconSize} fontSize={labelSize} />
          ),
        }}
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
            <TabIcon name={focused ? "bookmark" : "bookmark-outline"} label="قائمتي" color={color} focused={focused} tvMode={tvMode} iconSize={iconSize} fontSize={labelSize} />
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
  autoHideTabWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: 1,
    zIndex: 25,
    elevation: 0,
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
