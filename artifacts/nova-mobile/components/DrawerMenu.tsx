import { CURRENT_APP_VERSION, openAppUpdateModal } from "@/components/AppUpdateModal";
import { openJoinPartyModal } from "@/components/JoinPartyModal";
import { openRequestContentModal } from "@/components/RequestContentModal";
import { useActivePartySession } from "@/utils/partySessionStore";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated, BackHandler, Dimensions, Easing, I18nManager, Image, InteractionManager, Modal, Platform,
  ScrollView, StyleSheet, Text, View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useApp } from "@/context/AppContext";
import { useColors } from "@/hooks/useColors";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";
import { setTvFullScreenOverlayActive, toggleTvMode, tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { PanResponder, useWindowDimensions } from "react-native";
import {
  clampDrawerDragX,
  computeDrawerBackdropOpacity,
  computeDrawerWidth,
  computeRemainingCloseDuration,
  DRAWER_CLOSE_MS_PHONE,
  DRAWER_CLOSE_MS_TV,
  DRAWER_OPEN_MS_TV,
  DRAWER_SECTION_STAGGER_MS,
  getDrawerHiddenTranslateX,
  shouldCaptureDrawerPan,
  shouldCloseDrawerOnSwipe,
} from "@/utils/drawerMotionLogic.mjs";

const { width: W } = Dimensions.get("window");
const DRAWER_W = Math.min(W * 0.84, 315);
const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";
const AUTH_KEY = "nova-mobile-user";
const PROFILE_OVERRIDE_KEY = "nova-profile-override";

const AVATAR_COLORS = [
  ["#2B2F3B", "#161820"],
  ["#2563eb", "#1e3a8a"],
  ["#db2777", "#831843"],
  ["#059669", "#064e3b"],
  ["#ea580c", "#78350f"],
  ["#334155", "#1E293B"],
  ["#0891b2", "#164e63"],
  ["#6d28d9", "#2e1065"],
];

type NavItem = {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  sub?: string;
  route: string;
  badge?: string;
  showChevron?: boolean;
  color?: string;
};

const NAV_MAIN: NavItem[] = [
  { icon: "home",            label: "الرئيسية",              route: "/(tabs)",                    color: "#F43F5E" },
  { icon: "flame",           label: "أحدث الحلقات",          route: "/latest",                    color: "#F97316" },
  { icon: "search",          label: "البحث",                 route: "/(tabs)/search",             color: "#38BDF8" },
  { icon: "grid",            label: "تصفح الأنمي",           route: "/(tabs)/browse?tab=anime",   color: "#A855F7" },
  { icon: "grid",            label: "الدونغهوا",             route: "/(tabs)/browse?tab=donghua", color: "#EC4899" },
  { icon: "people",          label: "الشخصيات الأكثر شعبية", route: "/characters",                color: "#FB7185", badge: "جديد" },
  { icon: "layers",          label: "المواسم",                route: "/seasons",                   color: "#14B8A6" },
  { icon: "book",            label: "المانجا",                route: "/manga",                     color: "#10B981" },
  { icon: "stats-chart",     label: "الإحصائيات العالمية",   route: "/stats",                     color: "#6366F1" },
  { icon: "trophy",          label: "أبرز المستخدمين",       route: "/leaderboard",               color: "#F59E0B", badge: "جديد" },
  { icon: "sparkles",        label: "قادم قريباً",            route: "/upcoming",                  color: "#EAB308" },
  { icon: "tv",              label: "الأنمي والكرتون المدبلج", route: "/aw-dubbed",               color: "#0EA5E9", badge: "جديد" },
  { icon: "download",        label: "تنزيلاتي",              route: "/(tabs)/downloads",          color: "#22C55E" },
  { icon: "calendar",        label: "جدول البث الأسبوعي",    route: "/schedule",                  color: "#8B5CF6" },
];

const NAV_LIBRARY: NavItem[] = [
  { icon: "heart",           label: "المفضلة",               route: "/(tabs)/library",            showChevron: false, color: "#F43F5E" },
  { icon: "time",            label: "سجل المشاهدة",          route: "/(tabs)/library",            showChevron: false, color: "#38BDF8" },
  { icon: "trophy",          label: "الأوسمة والإنجازات",    route: "/profile?tab=achievements",  color: "#F59E0B", badge: "جديد" },
  { icon: "images",          label: "ألبوم لقطات المانهوا",  route: "/profile?tab=clips",         color: "#A855F7", badge: "جديد" },
];

const NAV_OTHER: NavItem[] = [
  { icon: "settings",        label: "الإعدادات",             route: "/settings",                  color: "#94A3B8" },
];

type UserData = {
  displayName: string | null;
  username: string | null;
  email?: string | null;
  profileImageUrl: string | null;
  avatarColor: number;
};

type Props = { visible: boolean; onClose: () => void };

export function DrawerMenu({ visible, onClose }: Props) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: winW, tv: tvMode } = useTvMetrics();
  const drawerWidth = computeDrawerWidth(winW, tvMode);
  const topPad = Platform.OS === "web" ? 0 : insets.top;
  const { watchHistory, favorites, theme, currentUser } = useApp();
  const activeParty = useActivePartySession();
  const colors = useColors();
  const [userData, setUserData] = React.useState<UserData | null>(null);
  const visibleNavMain = tvMode ? NAV_MAIN.filter((item) => item.route !== "/manga") : NAV_MAIN;
  const visibleFavoritesCount = tvMode ? favorites.filter((f: any) => !f?.mangaId).length : favorites.length;

  React.useEffect(() => {
    if (currentUser) {
      setUserData({
        displayName: currentUser.displayName || null,
        username: currentUser.username || currentUser.email?.split("@")[0] || null,
        email: currentUser.email || null,
        profileImageUrl: currentUser.profileImageUrl || null,
        avatarColor: currentUser.avatarColor ?? 0,
      });
    }
  }, [currentUser]);

  React.useEffect(() => {
    if (!visible) return;
    let isMounted = true;
    const task = InteractionManager.runAfterInteractions(() => {
      void (async () => {
      let localUser: any = null;
      let overrideData: any = null;
      try {
        const [rawAuth, rawOverride] = await Promise.all([
          AsyncStorage.getItem(AUTH_KEY),
          AsyncStorage.getItem(PROFILE_OVERRIDE_KEY),
        ]);
        if (rawAuth) localUser = JSON.parse(rawAuth);
        if (rawOverride) overrideData = JSON.parse(rawOverride);
      } catch {}

      if (isMounted && (localUser || currentUser)) {
        const baseUser = { ...(currentUser || {}), ...(localUser || {}), ...(overrideData || {}) };
        setUserData({
          displayName: baseUser.displayName || null,
          username: baseUser.username || baseUser.email?.split("@")[0] || null,
          email: baseUser.email || null,
          profileImageUrl: baseUser.profileImageUrl ?? null,
          avatarColor: baseUser.avatarColor ?? 0,
        });
      }

      try {
        const base = getBaseUrl();
        const r = await secureFetch(`${base}/api/auth/me`);
        if (r.ok && isMounted) {
          const d: any = await r.json();
          setUserData(prev => ({
            displayName: overrideData?.displayName || d.displayName || d.display_name || prev?.displayName || null,
            username: overrideData?.username || d.username || prev?.username || d.email?.split("@")[0] || null,
            email: d.email || prev?.email || null,
            profileImageUrl:
              overrideData?.profileImageUrl !== undefined
                ? overrideData.profileImageUrl
                : (d.profileImageUrl || d.profile_image_custom || d.profile_image_url || prev?.profileImageUrl || null),
            avatarColor: d.avatarColor ?? d.avatar_color ?? prev?.avatarColor ?? 0,
          }));
        }
      } catch {}
      })();
    });
    return () => {
      isMounted = false;
      task.cancel();
    };
  }, [visible, currentUser]);

  const colorIdx = Math.min((userData?.avatarColor ?? 0) % AVATAR_COLORS.length, AVATAR_COLORS.length - 1);
  const [g1, g2] = AVATAR_COLORS[colorIdx];
  const avatarLetter = ((userData?.displayName || userData?.username || "م")[0] || "م").toUpperCase();
  const isLogged = Boolean(userData?.displayName || userData?.username || currentUser);
  const cleanHandle = userData?.username
    ? `@${String(userData.username).replace(/^@/, "")}`
    : isLogged
      ? "@anime_nova"
      : null;

  const [mounted, setMounted] = useState(visible);
  const hiddenX = getDrawerHiddenTranslateX(drawerWidth);
  const slideX = useRef(new Animated.Value(visible ? 0 : hiddenX)).current;
  const opacity = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const sectionAnims = useRef(DRAWER_SECTION_STAGGER_MS.map(() => new Animated.Value(visible ? 1 : 0))).current;
  const currentDragXRef = useRef(0);
  const isAnimatingCloseRef = useRef(false);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, gs) => shouldCaptureDrawerPan({ dx: gs.dx, dy: gs.dy, tvMode }),
        onMoveShouldSetPanResponderCapture: (_, gs) => shouldCaptureDrawerPan({ dx: gs.dx, dy: gs.dy, tvMode }),
        onPanResponderGrant: () => {
          currentDragXRef.current = 0;
          slideX.stopAnimation();
          opacity.stopAnimation();
        },
        onPanResponderMove: (_, gs) => {
          const nextX = clampDrawerDragX(gs.dx, drawerWidth);
          currentDragXRef.current = nextX;
          slideX.setValue(nextX);
          opacity.setValue(computeDrawerBackdropOpacity(nextX, drawerWidth));
        },
        onPanResponderRelease: (_, gs) => {
          if (shouldCloseDrawerOnSwipe({ dx: gs.dx, vx: gs.vx, drawerWidth })) {
            const closeMs = computeRemainingCloseDuration(currentDragXRef.current, drawerWidth, tvMode);
            isAnimatingCloseRef.current = true;
            Animated.parallel([
              Animated.timing(slideX, {
                toValue: getDrawerHiddenTranslateX(drawerWidth),
                duration: closeMs,
                easing: Easing.in(Easing.cubic),
                useNativeDriver: true,
              }),
              Animated.timing(opacity, {
                toValue: 0,
                duration: Math.max(85, closeMs - 15),
                easing: Easing.in(Easing.quad),
                useNativeDriver: true,
              }),
            ]).start(({ finished }) => {
              isAnimatingCloseRef.current = false;
              if (finished) {
                setMounted(false);
                onClose();
              }
            });
            return;
          }
          Animated.parallel([
            Animated.spring(slideX, {
              toValue: 0,
              damping: 26,
              stiffness: 290,
              mass: 0.82,
              useNativeDriver: true,
            }),
            Animated.timing(opacity, {
              toValue: 1,
              duration: 160,
              easing: Easing.out(Easing.cubic),
              useNativeDriver: true,
            }),
          ]).start();
        },
        onPanResponderTerminate: () => {
          Animated.parallel([
            Animated.spring(slideX, {
              toValue: 0,
              damping: 26,
              stiffness: 290,
              mass: 0.82,
              useNativeDriver: true,
            }),
            Animated.timing(opacity, {
              toValue: 1,
              duration: 160,
              easing: Easing.out(Easing.cubic),
              useNativeDriver: true,
            }),
          ]).start();
        },
      }),
    [drawerWidth, onClose, opacity, slideX, tvMode],
  );

  useEffect(() => {
    if (!tvMode) {
      setTvFullScreenOverlayActive(false);
      return;
    }
    setTvFullScreenOverlayActive(visible);
    return () => {
      setTvFullScreenOverlayActive(false);
    };
  }, [tvMode, visible]);

  useEffect(() => {
    const offscreenX = getDrawerHiddenTranslateX(drawerWidth);
    if (visible) {
      isAnimatingCloseRef.current = false;
      setMounted(true);
      slideX.setValue(offscreenX);
      opacity.setValue(0);
      sectionAnims.forEach((a) => a.setValue(0));
      const raf = requestAnimationFrame(() => {
        const panelAnim = tvMode
          ? Animated.timing(slideX, {
              toValue: 0,
              duration: DRAWER_OPEN_MS_TV,
              easing: Easing.out(Easing.cubic),
              useNativeDriver: true,
            })
          : Animated.spring(slideX, {
              toValue: 0,
              damping: 26,
              stiffness: 270,
              mass: 0.84,
              useNativeDriver: true,
            });
        const staggerAnims = sectionAnims.map((anim, idx) =>
          Animated.timing(anim, {
            toValue: 1,
            duration: tvMode ? 170 : 210,
            delay: DRAWER_SECTION_STAGGER_MS[idx] ?? 0,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
        );
        Animated.parallel([
          panelAnim,
          Animated.timing(opacity, {
            toValue: 1,
            duration: tvMode ? 185 : 225,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          ...staggerAnims,
        ]).start();
      });
      return () => cancelAnimationFrame(raf);
    }
    if (mounted && !isAnimatingCloseRef.current) {
      Animated.parallel([
        Animated.timing(slideX, {
          toValue: offscreenX,
          duration: tvMode ? DRAWER_CLOSE_MS_TV : DRAWER_CLOSE_MS_PHONE,
          easing: Easing.in(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0,
          duration: tvMode ? 155 : 175,
          easing: Easing.in(Easing.quad),
          useNativeDriver: true,
        }),
      ]).start(({ finished }) => {
        if (finished) setMounted(false);
      });
    }
  }, [drawerWidth, mounted, opacity, sectionAnims, slideX, tvMode, visible]);

  useEffect(() => {
    if (!visible || Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, onClose]);

  function nav(route: string) {
    onClose();
    requestAnimationFrame(() => router.push(route as any));
  }

  if (!mounted) return null;

  const content = (
    <View
      testID={tvMode && visible ? "nova-tv-modal-root" : undefined}
      nativeID={tvMode && visible ? "nova-tv-modal-root" : undefined}
      style={[StyleSheet.absoluteFillObject, { zIndex: 9999, elevation: 9999 }]}
    >
      {/* Backdrop */}
      <Animated.View style={[s.backdrop, { opacity }]}>
        <Pressable style={StyleSheet.absoluteFill} focusable={false} accessible={false} onPress={onClose} />
      </Animated.View>

      {/* Drawer panel — slides smoothly from physical LEFT edge (right beneath ☰) */}
      <Animated.View
        {...(!tvMode ? panResponder.panHandlers : {})}
        renderToHardwareTextureAndroid={!tvMode}
        shouldRasterizeIOS={true}
        style={[
          s.drawer,
          tvMode && s.tvDrawer,
          I18nManager.isRTL
            ? { right: 0, left: undefined, borderLeftWidth: tvMode ? 1.5 : 1, borderLeftColor: colors.border }
            : { left: 0, right: undefined, borderRightWidth: tvMode ? 1.5 : 1, borderRightColor: colors.border },
          {
            width: drawerWidth,
            transform: [{ translateX: slideX }],
            paddingTop: topPad,
            backgroundColor: colors.surface,
            borderTopRightRadius: 24,
            borderBottomRightRadius: 24,
            overflow: "hidden",
          },
        ]}
      >
        <ScrollView
          focusable={false}
          showsVerticalScrollIndicator={false}
          bounces={true}
          overScrollMode="always"
          decelerationRate="normal"
          scrollEventThrottle={16}
          nestedScrollEnabled={true}
          contentContainerStyle={{ paddingBottom: insets.bottom + 36, paddingTop: 4 }}
        >

          {/* ── Logo header (matches Home screen | ANIME NOVA logo) ── */}
          <View style={[s.logoRow, tvMode && s.tvLogoRow, { borderBottomColor: colors.border, flexDirection: ROW_RTL, justifyContent: "space-between" }]}>
            <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 9 }}>
              <View style={[s.logoAccent, { backgroundColor: colors.homeAccent }]} />
              <View style={{ alignItems: "flex-end" }}>
                <Text style={[s.logoText, tvMode && s.tvLogoText, { color: colors.textPrimary }]}>
                  ANIME <Text style={{ color: colors.homeAccent }}>NOVA</Text>
                </Text>
                <Text style={[s.logoSub, tvMode && s.tvLogoSub, { color: colors.textMuted }]}>منصة الأنمي العربية</Text>
              </View>
            </View>
            <Pressable
              onPress={onClose}
              focusable={tvMode && visible}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="إغلاق القائمة"
              style={({ focused }) => [
                s.closeBtn,
                tvMode && s.tvCloseBtn,
                { backgroundColor: colors.surfaceElevated, borderWidth: 1.5, borderColor: focused ? "#FACC15" : colors.border },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="close" size={tvMode ? 26 : 24} color={colors.textPrimary} />
            </Pressable>
          </View>

          {/* ── Enhanced User Profile Card ── */}
          <Animated.View style={{ opacity: sectionAnims[0], transform: [{ translateX: sectionAnims[0].interpolate({ inputRange: [0, 1], outputRange: [-14, 0] }) }] }}>
          <Pressable
            onPress={() => nav(isLogged ? "/profile" : "/settings")}
            focusable={tvMode && visible}
            nativeFocusOnly
            style={({ focused }) => [
              s.userCard,
              tvMode && s.tvUserCard,
              focused && { borderColor: "#FACC15" },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <LinearGradient
              colors={
                theme === "white"
                  ? [colors.surfaceElevated, colors.card]
                  : [colors.surfaceElevated, colors.card]
              }
              start={{ x: 1, y: 0 }}
              end={{ x: 0, y: 1 }}
              style={s.userCardInner}
            >
              {/* Right side: Avatar with status dot */}
              <View style={s.userAvatarWrap}>
                {userData?.profileImageUrl ? (
                  <Image
                    source={{ uri: userData.profileImageUrl }}
                    style={s.userAvatarImg}
                    resizeMode="cover"
                  />
                ) : (
                  <LinearGradient colors={[g1, g2]} style={s.userAvatar}>
                    <Text style={s.userAvatarText}>{avatarLetter}</Text>
                  </LinearGradient>
                )}
                <View style={s.userOnlineBadge} />
              </View>

              {/* Middle: Name, @handle badge, and stats */}
              <View style={s.userInfoCol}>
                <View style={s.userNameRow}>
                  <Text style={[s.userName, { color: colors.textPrimary }]} numberOfLines={1}>
                    {userData?.displayName || userData?.username || "الملف الشخصي"}
                  </Text>
                  {cleanHandle ? (
                    <View style={s.userHandlePill}>
                      <Text style={s.userHandlePillText} numberOfLines={1}>{cleanHandle}</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={[s.userSub, { color: colors.textSecondary }]} numberOfLines={1}>
                  {isLogged
                    ? `${watchHistory.length} مشاهدة  •  ${visibleFavoritesCount} مفضلة`
                    : "سجّل الدخول لمزامنة حسابك ومفضلتك"}
                </Text>
              </View>

              {/* Left side: Action pill / chevron */}
              <View style={s.userChevronCircle}>
                <Ionicons name="chevron-back" size={13} color={colors.textSecondary} />
              </View>
            </LinearGradient>
          </Pressable>
          </Animated.View>

          {/* ── Main navigation ── */}
          <Animated.View style={{ opacity: sectionAnims[1], transform: [{ translateX: sectionAnims[1].interpolate({ inputRange: [0, 1], outputRange: [-14, 0] }) }] }}>
          <SectionHeading label="القائمة الرئيسية" colors={colors} />
          {visibleNavMain.map((item, idx) => (
            <DrawerItem key={item.label} item={item} tvMode={tvMode && visible} hasTVPreferredFocus={tvMode && visible && idx === 0} colors={colors} onPress={() => nav(item.route)} />
          ))}

          {!tvMode ? (
            <DrawerItem
              item={{
                icon: "people",
                label: activeParty ? "غرفتي المشتركة (متصل)" : "الانضمام لغرفة مشاهدة",
                route: "__join_party__",
                badge: activeParty ? activeParty.code : "جديد",
                color: activeParty ? "#22C55E" : undefined,
              }}
              tvMode={false}
              colors={colors}
              onPress={() => {
                onClose();
                setTimeout(() => openJoinPartyModal(), 180);
              }}
            />
          ) : null}

          </Animated.View>

          {/* ── Library ── */}
          <Animated.View style={{ opacity: sectionAnims[2], transform: [{ translateX: sectionAnims[2].interpolate({ inputRange: [0, 1], outputRange: [-14, 0] }) }] }}>
          <SectionHeading label="مكتبتي" colors={colors} />
          {NAV_LIBRARY.filter((item) => !(tvMode && item.route === "/profile?tab=clips")).map((item) => (
            <DrawerItem
              key={item.label}
              item={item}
              badge={item.label === "المفضلة" ? visibleFavoritesCount : watchHistory.length}
              tvMode={tvMode && visible}
              colors={colors}
              onPress={() => nav(item.route)}
            />
          ))}

          </Animated.View>

          {/* ── Other ── */}
          <Animated.View style={{ opacity: sectionAnims[3], transform: [{ translateX: sectionAnims[3].interpolate({ inputRange: [0, 1], outputRange: [-14, 0] }) }] }}>
          <SectionHeading label="أخرى" colors={colors} />
          <DrawerItem
            item={{
              icon: "tv-outline",
              label: tvMode ? "وضع التلفاز: مفعّل" : "وضع التلفاز: متوقف",
              route: "",
              badge: tvMode ? "TV" : undefined,
              showChevron: false,
              
            }}
            tvMode={tvMode && visible}
            colors={colors}
            onPress={() => {
              toggleTvMode();
            }}
          />
          <DrawerItem
            item={{
              icon: "cloud-download-outline",
              label: "تحديث التطبيق",
              route: "",
              badge: `v${CURRENT_APP_VERSION}`,
              showChevron: false,
            }}
            tvMode={tvMode && visible}
            colors={colors}
            onPress={() => {
              onClose();
              setTimeout(() => openAppUpdateModal(), 180);
            }}
          />
          {!tvMode ? (
            <DrawerItem
              item={{
                icon: "film-outline",
                label: "طلب أنمي أو كرتون",
                route: "",
                showChevron: false,
              }}
              tvMode={false}
              colors={colors}
              onPress={() => {
                onClose();
                setTimeout(() => openRequestContentModal(), 180);
              }}
            />
          ) : null}
          {NAV_OTHER.map((item) => (
            <DrawerItem key={item.label} item={item} tvMode={tvMode && visible} colors={colors} onPress={() => nav(item.route)} />
          ))}

          </Animated.View>

          {/* ── Footer ── */}
          <View style={s.footer}>
            <Text style={[s.footerText, { color: colors.textMuted }]}>Anime NOVA © 2025</Text>
            <View style={s.footerDot}>
              <View style={s.onlineDot} />
              <Text style={[s.footerStatus, { color: colors.success }]}>متصل</Text>
            </View>
          </View>
        </ScrollView>
      </Animated.View>
    </View>
  );

  if (tvMode || Platform.OS === "android" || Platform.OS === "web") {
    return content;
  }

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      {content}
    </Modal>
  );
}

function SectionHeading({ label, colors }: {
  label: string;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <View style={s.sectionHeading}>
      <Text style={[s.sectionLabel, { color: colors.textMuted }]}>{label}</Text>
      <View style={[s.sectionRule, { backgroundColor: colors.border }]} />
    </View>
  );
}

const DrawerItem = React.memo(function DrawerItem({ item, onPress, tvMode, hasTVPreferredFocus = false, colors, badge }: {
  item: NavItem;
  onPress: () => void;
  tvMode: boolean;
  hasTVPreferredFocus?: boolean;
  colors: ReturnType<typeof useColors>;
  badge?: number;
}) {
  const badgeLabel = badge !== undefined
    ? badge > 0 ? String(badge) : undefined
    : item.badge;

  return (
    <Pressable
      onPress={onPress}
      focusable={tvMode}
      hasTVPreferredFocus={hasTVPreferredFocus}
      style={({ pressed, focused }) => [
        s.navItem,
        tvMode && s.tvNavItem,
        { backgroundColor: colors.card, borderColor: colors.border, borderWidth: tvMode ? 1.5 : 1 },
        (pressed || (tvMode && focused)) && { backgroundColor: colors.surfaceElevated },
        tvMode && tvFocusStyle(focused),
      ]}
    >
      <View style={[
        s.navIcon,
        tvMode && s.tvNavIcon,
        {
          backgroundColor: item.color ? `${item.color}20` : colors.surfaceElevated,
          borderWidth: 1,
          borderColor: item.color ? `${item.color}48` : colors.border,
        },
      ]}>
        <Ionicons name={item.icon} size={tvMode ? 18 : 17} color={item.color || colors.textSecondary} />
      </View>
      <Text style={[s.navLabel, tvMode && s.tvNavLabel, { color: colors.textPrimary }]} numberOfLines={1}>{item.label}</Text>
      {badgeLabel && (
        <View style={[
          s.badge,
          badgeLabel === "جديد"
            ? { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }
            : { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
        ]}>
          <Text style={[s.badgeText, { color: badgeLabel === "جديد" ? colors.accent : colors.textSecondary }]}>{badgeLabel}</Text>
        </View>
      )}
      {item.showChevron !== false && (
        <Ionicons name="chevron-back" size={13} color={colors.textMuted} />
      )}
    </Pressable>
  );
});

const s = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  drawer: {
    position: "absolute",
    top: 0, bottom: 0,
    width: DRAWER_W,
    backgroundColor: "#0F1014",
    borderLeftWidth: 1,
    borderLeftColor: "rgba(255,255,255,0.07)",
    shadowColor: "#000",
    shadowOffset: { width: 6, height: 0 },
    shadowOpacity: 0.5,
    shadowRadius: 16,
    elevation: 20,
  },
  tvDrawer: { borderLeftWidth: 1.5 },
  logoRow: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: 13, paddingVertical: 11,
    borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.06)",
  },
  tvLogoRow: { paddingHorizontal: 15, paddingVertical: 12, gap: 10 },
  logoBadge: {
    width: 28, height: 28, borderRadius: 8,
    alignItems: "center", justifyContent: "center",
  },
  logoAccent: {
    width: 3, height: 22, borderRadius: 2,
  },
  logoText: { fontSize: 14.5, letterSpacing: 0.5, fontFamily: "Cairo_800ExtraBold" },
  tvLogoText: { fontSize: 16 },
  logoSub: { fontSize: 8.5, fontFamily: "Cairo_400Regular", color: "rgba(255,255,255,0.3)", marginTop: -2, textAlign: "right" },
  tvLogoSub: { fontSize: 9.5, marginTop: -1 },
  closeBtn: {
    width: 44, height: 44, borderRadius: 22,
    alignItems: "center", justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.06)",
  },
  tvCloseBtn: { width: 48, height: 48, borderRadius: 14 },
  userCard: {
    marginHorizontal: 12,
    marginTop: 10,
    marginBottom: 10,
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: 1.5,
    borderColor: "rgba(255,255,255,0.10)",
    backgroundColor: "#14151A",
  },
  tvUserCard: { marginHorizontal: 12, marginTop: 10, marginBottom: 6, borderRadius: 14 },
  userCardInner: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  userAvatarWrap: {
    position: "relative",
    width: 38,
    height: 38,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: "rgba(255,255,255,0.22)",
    padding: 1,
    backgroundColor: "#181920",
    flexShrink: 0,
  },
  userAvatar: {
    width: "100%",
    height: "100%",
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  userAvatarImg: {
    width: "100%",
    height: "100%",
    borderRadius: 9,
  },
  userOnlineBadge: {
    position: "absolute",
    bottom: -2,
    left: -2,
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: "#10b981",
    borderWidth: 1.5,
    borderColor: "#14151A",
  },
  userAvatarText: { fontSize: 14, fontFamily: "Cairo_800ExtraBold" },
  userInfoCol: {
    flex: 1,
    alignItems: "flex-end",
    justifyContent: "center",
    gap: 2,
  },
  userNameRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 5,
    flexWrap: "wrap",
  },
  userName: { fontSize: 12.5, fontFamily: "Cairo_800ExtraBold", textAlign: "right" },
  userHandlePill: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.08)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.16)",
  },
  userHandlePillText: {
    fontSize: 8.5,
    fontFamily: "Cairo_700Bold",
  },
  userSub: { fontSize: 9, fontFamily: "Cairo_600SemiBold", color: "rgba(255,255,255,0.48)", textAlign: "right" },
  userChevronCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.07)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  sectionHeading: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: 14, paddingTop: 16, paddingBottom: 8,
  },
  sectionLabel: {
    fontSize: 9, fontFamily: "Cairo_700Bold",
    textTransform: "uppercase",
    letterSpacing: 1,
  },
  sectionRule: {
    flex: 1, height: StyleSheet.hairlineWidth,
  },
  navItem: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 14, paddingVertical: 11,
    marginHorizontal: 12, marginBottom: 9,
    borderRadius: 14, borderWidth: 1,
  },
  tvNavItem: { paddingHorizontal: 14, paddingVertical: 11, marginHorizontal: 12, marginBottom: 10, borderRadius: 14, gap: 12 },
  navIcon: {
    width: 36, height: 36, borderRadius: 11,
    alignItems: "center", justifyContent: "center",
  },
  tvNavIcon: { width: 38, height: 38, borderRadius: 11 },
  navLabel: { flex: 1, fontSize: 13.5, fontFamily: "Cairo_700Bold" },
  tvNavLabel: { fontSize: 14 },
  badge: {
    minWidth: 22, height: 20, paddingHorizontal: 5, borderRadius: 10,
    alignItems: "center", justifyContent: "center",
    borderWidth: 1,
  },
  badgeText: { fontSize: 9, fontFamily: "Cairo_700Bold" },
  footer: {
    marginTop: 14, paddingHorizontal: 14,
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
  },
  footerText: { fontSize: 9.5, fontFamily: "Cairo_400Regular", color: "rgba(255,255,255,0.2)" },
  footerDot: { flexDirection: "row", alignItems: "center", gap: 5 },
  onlineDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: "#22c55e" },
  footerStatus: { fontSize: 9.5, fontFamily: "Cairo_700Bold", color: "rgba(34,197,94,0.7)" },
});
