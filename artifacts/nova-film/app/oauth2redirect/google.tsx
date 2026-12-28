import { useEffect } from "react";
import { ActivityIndicator, View } from "react-native";
import { useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useColors } from "@/hooks/useColors";

/**
 * Native Google OAuth callback.
 *
 * expo-auth-session consumes the authorization response, while Expo Router
 * still receives the deep link as an app route on some Android builds. Keep
 * this callback registered so that the router never falls through to the
 * default "This screen does not exist" page. Returning to the active screen
 * lets either AuthSheet or FirstLaunchWelcome consume the OAuth response.
 */
export default function GoogleOAuthCallback() {
  const colors = useColors();
  const router = useRouter();

  useEffect(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    void AsyncStorage.getItem("nova-welcome-seen-v1")
      .then((seen) => {
        if (seen !== "1") {
          router.replace("/(tabs)" as any);
        } else {
          router.replace("/settings");
        }
      })
      .catch(() => {
        router.replace("/settings");
      });
  }, [router]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background, alignItems: "center", justifyContent: "center" }}>
      <ActivityIndicator color={colors.accent} />
    </View>
  );
}
