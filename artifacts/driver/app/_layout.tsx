import React, { useEffect } from "react";
import { View, ActivityIndicator } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from "@expo-google-fonts/inter";
import { Stack, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { setBaseUrl, setDefaultHeaders, getGetProfileQueryKey, useGetProfile } from "@workspace/api-client-react";
import { WrongAppGate } from "@/components/WrongAppGate";
import { isServiceClassForOtherApp, isWrongAppError } from "@/lib/wrong-app";
import { API_BASE_URL } from "@/lib/api-config";
import { appHeaders } from "@/lib/app-variant";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { FixedLoopLiveProvider } from "@/hooks/useFixedLoopLive";
import { DriverStatusProvider } from "@/contexts/DriverStatusContext";
import { useColors } from "@/hooks/useColors";
import { usePushNotifications } from "@/hooks/usePushNotifications";
// Registering the background location task must happen at module load, before
// any call to start location updates. Importing for side effects only.
import "@/lib/location-task";

setBaseUrl(API_BASE_URL);
setDefaultHeaders(appHeaders());

SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient();

function useAuthGuard() {
  const { isAuthenticated, isLoading } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (isLoading) return;
    const inAuthGroup = segments[0] === "(auth)";
    if (!isAuthenticated && !inAuthGroup) {
      router.replace("/(auth)/login");
    } else if (isAuthenticated && inAuthGroup) {
      router.replace("/(tabs)");
    }
  }, [isAuthenticated, isLoading, segments]);
}

function RootLayoutNav() {
  const { isLoading, isAuthenticated, signOut } = useAuth();
  const colors = useColors();
  const profile = useGetProfile({ query: { queryKey: getGetProfileQueryKey(), enabled: isAuthenticated, retry: (count, err) => !isWrongAppError(err) && count < 3 } });
  useAuthGuard();
  usePushNotifications(isAuthenticated);

  // Server said so (403 WRONG_SERVICE_APP) or the loaded profile's class belongs to the other app.
  const wrongApp =
    isAuthenticated &&
    (isWrongAppError(profile.error) ||
      isServiceClassForOtherApp(profile.data?.driverProfile?.serviceClass));

  if (isLoading) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.background,
        }}
      >
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  if (wrongApp) return <WrongAppGate onSignOut={() => void signOut()} />;

  return (
    <FixedLoopLiveProvider enabled={isAuthenticated}>
    <Stack screenOptions={{ headerBackTitle: "Back", headerShown: false }}>
      <Stack.Screen name="(auth)" options={{ headerShown: false }} />
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="trip/[id]" options={{ headerShown: false }} />
      <Stack.Screen name="account" options={{ headerShown: false }} />
    </Stack>
    </FixedLoopLiveProvider>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) return null;

  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <KeyboardProvider>
              <AuthProvider>
                <DriverStatusProvider>
                  <RootLayoutNav />
                </DriverStatusProvider>
              </AuthProvider>
            </KeyboardProvider>
          </GestureHandlerRootView>
        </QueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}
