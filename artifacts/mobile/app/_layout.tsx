import React, { useEffect, useMemo, useState } from "react";
import { View, ActivityIndicator, Text } from "react-native";
import { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaInsetsContext, SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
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
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { Stack, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import {
  getGetProfileQueryKey,
  setBaseUrl,
  setReadTimeout,
  useGetProfile,
} from "@workspace/api-client-react";
import { useChatOutboxRunner } from "@/lib/chat-outbox";
import { API_BASE_URL } from "@/lib/api-config";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { FixedLoopLiveProvider } from "@/hooks/useFixedLoopLive";
import { useColors } from "@/hooks/useColors";
import { usePushNotifications } from "@/hooks/usePushNotifications";
import { RequiredRatingPrompt } from "@/components/RequiredRatingPrompt";
import { ReconsentGate } from "@/components/ReconsentGate";
import { FareConfirmPrompt } from "@/components/FareConfirmPrompt";
import { DriverNoteSender } from "@/components/DriverNoteSender";
import { DeferredReconsentBanner } from "@/components/DeferredReconsentBanner";
import { NO_CONSENT, type ConsentChoices } from "@/components/ConsentBlock";
import { usePendingRating } from "@/hooks/usePendingRating";
import { useReconsent } from "@/hooks/useReconsent";
import { useFareQuestion } from "@/hooks/useFareQuestion";
import { resolvePassengerGate } from "@/lib/passenger-gates";
import {
  OfflineBanner,
  useOfflineBannerStatus,
} from "@/components/OfflineBanner";
import { startNetworkMonitoring } from "@/lib/network";
import { confirmSignOut } from "@/lib/confirm-sign-out";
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
// No answer in half a minute is no signal. The live pages ask with a shorter limit.
setReadTimeout(30_000);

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
    // The Terms and Privacy are readable signed out: sign-up links to them.
    const inLegal = segments[0] === "legal";

    if (!isAuthenticated && !inAuthGroup && !inLegal) {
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
  const { item: pendingRating } = usePendingRating();
  const reconsent = useReconsent(pendingRating !== null);
  const fareQuestion = useFareQuestion(isAuthenticated && !inAuthGroup);
  // Every gate is full screen; the order is decided in one place (B9).
  const decision =
    isAuthenticated && !inAuthGroup
      ? resolvePassengerGate({
          fareConfirmPending: fareQuestion.question !== null,
          needsReconsent: reconsent.needed,
          hasPendingRating: pendingRating !== null,
          activeRide: reconsent.activeRide,
          openRide: reconsent.openRide,
        })
      : { gate: null, deferred: false };
  // Ticks live here, not in the gate, so a remount keeps them. Cleared on
  // sign-out so the next account starts unticked.
  const [consent, setConsent] = useState<ConsentChoices>(NO_CONSENT);
  useEffect(() => {
    if (!isAuthenticated) setConsent(NO_CONSENT);
  }, [isAuthenticated]);
  useAuthGuard();
  usePushNotifications(isAuthenticated);
  // The trip chat outbox sends as the signed-in passenger only (Part 26).
  const profile = useGetProfile({
    query: { queryKey: getGetProfileQueryKey(), enabled: isAuthenticated },
  });
  const passengerId = isAuthenticated ? (profile.data?.user.id ?? null) : null;
  useChatOutboxRunner(passengerId);
  const bannerStatus = useOfflineBannerStatus();
  const showBanner =
    isAuthenticated && !inAuthGroup && bannerStatus !== "hidden";
  // Every screen and map reads its top inset from here, so the bar never
  // covers a title or a back button.
  const [measuredBanner, setMeasuredBanner] = useState(0);
  const bannerHeight = showBanner ? measuredBanner : 0;
  const insets = useSafeAreaInsets();
  const screenInsets = useMemo(() => ({ ...insets, top: insets.top + bannerHeight }), [insets, bannerHeight]);

  if (isLoading) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.background,
          gap: 16,
        }}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel="Loading MOVE Apayao"
      >
        <Text
          style={{
            fontFamily: "Inter_700Bold",
            fontSize: 24,
            lineHeight: 30,
            color: colors.primaryStrong,
          }}
        >
          MOVE <Text style={{ fontFamily: "Inter_400Regular" }}>Apayao</Text>
        </Text>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  return (
    <FixedLoopLiveProvider enabled={isAuthenticated}>
    <View style={{ flex: 1 }}>
    <SafeAreaInsetsContext.Provider value={screenInsets}>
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
      <Stack.Screen name="legal/[doc]" options={{ headerShown: false, presentation: "card" }} />
      <Stack.Screen
        name="account"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen
        name="feedback"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen
        name="faq"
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
      <Stack.Screen
        name="etrike/index"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen
        name="etrike/[id]"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen
        name="ctrike"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen
        name="ejeep"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen name="trip/[id]" options={{ presentation: "modal" }} />
      <Stack.Screen name="trip/[id]/track" options={{ headerShown: false }} />
      <Stack.Screen name="trip/[id]/chat" options={{ headerShown: false }} />
      <Stack.Screen name="trip/[id]/receipt" options={{ headerShown: false }} />
      <Stack.Screen
        name="reservation/[id]/track"
        options={{ headerShown: false, presentation: "card" }}
      />
      <Stack.Screen
        name="reservation/[id]/receipt"
        options={{ headerShown: false, presentation: "card" }}
      />
    </Stack>
    </SafeAreaInsetsContext.Provider>
    {/* Overlay below the status bar; the screens start under it. */}
    {showBanner && <OfflineBanner status={bannerStatus} onHeight={setMeasuredBanner} />}
    {decision.gate === "reconsent" && decision.deferred && (
      <DeferredReconsentBanner
        rideActive={reconsent.activeRide === true}
        offlineBannerHeight={bannerHeight}
      />
    )}
    </View>
    {/* Each gate mounts only when resolvePassengerGate picks it without
        deferral, so the re-consent screen always comes before the required
        rating prompt and neither covers a ride in progress. The offline banner
        is not a gate; it renders above the Stack. */}
    {decision.gate === "fare_confirm" && fareQuestion.question && (
      <FareConfirmPrompt
        key={fareQuestion.question.key}
        trip={fareQuestion.question.trip}
        deadline={fareQuestion.question.deadline}
        onClose={fareQuestion.close}
        onRefresh={fareQuestion.refresh}
      />
    )}
    {decision.gate === "reconsent" && !decision.deferred && (
      <ReconsentGate
        showAge={reconsent.showAge}
        consent={consent}
        onConsentChange={setConsent}
        onSignOut={() => confirmSignOut(signOut)}
      />
    )}
    {decision.gate === "rating" && !decision.deferred && <RequiredRatingPrompt />}
    <DriverNoteSender ownerId={passengerId} />
    </FixedLoopLiveProvider>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    // Map pins are kept as pictures: an icon that comes late would be missing from them.
    ...Feather.font,
    ...MaterialCommunityIcons.font,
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
