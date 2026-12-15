import React, { useEffect } from "react";
import { View, ActivityIndicator } from "react-native";
import { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { AdaptiveAppFrame } from "@/components/AdaptiveAppFrame";
import { StatusBar } from "expo-status-bar";
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from "@expo-google-fonts/inter";
import { Stack, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { setBaseUrl } from "@workspace/api-client-react";
import { API_BASE_URL } from "@/lib/api-config";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { FixedLoopLiveProvider } from "@/hooks/useFixedLoopLive";
import { useColors } from "@/hooks/useColors";
import { usePushNotifications } from "@/hooks/usePushNotifications";
import { RequiredRatingPrompt } from "@/components/RequiredRatingPrompt";
import { ReconsentGate } from "@/components/ReconsentGate";
import { usePendingRating } from "@/hooks/usePendingRating";
import { useReconsent } from "@/hooks/useReconsent";
import { resolvePassengerGate } from "@/lib/passenger-gates";
import {
  OfflineBanner,
  useOfflineBannerStatus,
} from "@/components/OfflineBanner";
import { startNetworkMonitoring } from "@/lib/network";
import {
  CACHE_BUSTER,
  CACHE_MAX_AGE_MS,
  queryPersister,
  shouldPersistQuery,
} from "@/lib/query-persist";

// Initialize API Base URL.
// Set EXPO_PUBLIC_API_URL to the API server's address. On a physical device
// this must be your machine's LAN IP, not localhost —
// e.g. EXPO_PUBLIC_API_URL=http://192.168.1.23:5000
// Hosted builds fall back to EXPO_PUBLIC_DOMAIN. See SETUP_GUIDE.md.
setBaseUrl(API_BASE_URL);

SplashScreen.preventAutoHideAsync();

// Pause queries while offline and refetch when signal returns.
startNetworkMonitoring();

// gcTime matches the persisted maxAge so restored entries are not collected
// right after they load. Cleared on sign-out (see AuthProvider).
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { gcTime: CACHE_MAX_AGE_MS },
    // Offline, a mutation must fail (so the offline message shows) instead of
    // pausing and firing later on reconnect, which could book a ride the
    // passenger already gave up on.
    mutations: { networkMode: "always" },
  },
});

/**
 * Redirects between the (auth) group and the rest of the app based on
 * whether there's a live session. Runs on every navigation.
 */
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
  const segments = useSegments();
  const inAuthGroup = segments[0] === "(auth)";
  const reconsent = useReconsent();
  const { item: pendingRating } = usePendingRating();
  // Both gates are full screen; the order is decided in one place (B9).
  const gate =
    isAuthenticated && !inAuthGroup
      ? resolvePassengerGate({
          needsReconsent: reconsent.needed,
          hasPendingRating: pendingRating !== null,
        })
      : null;
  useAuthGuard();
  usePushNotifications(isAuthenticated);
  const bannerStatus = useOfflineBannerStatus();
  const showBanner =
    isAuthenticated && !inAuthGroup && bannerStatus !== "hidden";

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

  return (
    <FixedLoopLiveProvider enabled={isAuthenticated}>
    <View style={{ flex: 1 }}>
    <Stack screenOptions={{ headerBackTitle: "Back", headerShown: false }}>
      <Stack.Screen name="(auth)" options={{ headerShown: false }} />
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen
        name="report"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen
        name="history"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen
        name="account"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen
        name="feedback"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen
        name="reservations"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen
        name="reservation/[id]"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen name="trip/[id]" options={{ presentation: "modal" }} />
      <Stack.Screen name="trip/[id]/track" options={{ headerShown: false }} />
      <Stack.Screen name="route/[id]" options={{ presentation: "card" }} />
    </Stack>
    {/* Overlay below the status bar; it never changes any screen's layout. */}
    {showBanner && <OfflineBanner status={bannerStatus} />}
    </View>
    {/* Each gate mounts only when resolvePassengerGate picks it, so the
        re-consent screen always comes before the required rating prompt.
        The offline banner is not a gate; it renders above the Stack. */}
    {gate === "reconsent" && (
      <ReconsentGate showAge={reconsent.showAge} onSignOut={() => void signOut()} />
    )}
    {gate === "rating" && <RequiredRatingPrompt />}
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
      <StatusBar style="dark" />
      <ErrorBoundary>
        <PersistQueryClientProvider
          client={queryClient}
          persistOptions={{
            persister: queryPersister,
            maxAge: CACHE_MAX_AGE_MS,
            buster: CACHE_BUSTER,
            dehydrateOptions: {
              shouldDehydrateQuery: shouldPersistQuery,
              // Never save mutations: their variables hold pickup and
              // drop-off locations.
              shouldDehydrateMutation: () => false,
            },
          }}
        >
          <GestureHandlerRootView style={{ flex: 1 }}>
            <KeyboardProvider>
              <AuthProvider>
                <AdaptiveAppFrame>
                  <RootLayoutNav />
                </AdaptiveAppFrame>
              </AuthProvider>
            </KeyboardProvider>
          </GestureHandlerRootView>
        </PersistQueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}
