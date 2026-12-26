import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { View, ActivityIndicator } from "react-native";
import { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaInsetsContext, SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from "@expo-google-fonts/inter";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { Stack, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { setBaseUrl, setDefaultHeaders, setReadTimeout } from "@workspace/api-client-react";
import { WrongAppGate } from "@/components/WrongAppGate";
import { ReconsentGate } from "@/components/ReconsentGate";
import { MunicipalityGate } from "@/components/MunicipalityGate";
import { NO_CONSENT, type ConsentChoices } from "@/components/ConsentBlock";
import { DeferredGateBanner } from "@/components/DeferredGateBanner";
import { LocationGate } from "@/components/LocationGate";
import { SosButton } from "@/components/SosButton";
import { SosOverlay } from "@/components/SosOverlay";
import { SosScreen } from "@/components/SosScreen";
import { SosProvider } from "@/contexts/SosContext";
import { topBanners } from "@/lib/home-layout";
import { deferredBannerGate } from "@/lib/location-gate";
import { DriverGateProvider, useDriverGate } from "@/contexts/DriverGateContext";
import { API_BASE_URL } from "@/lib/api-config";
import { APP_VARIANT, appHeaders } from "@/lib/app-variant";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { FixedLoopLiveProvider } from "@/hooks/useFixedLoopLive";
import { DriverStatusProvider } from "@/contexts/DriverStatusContext";
import { useColors } from "@/hooks/useColors";
import { PhoneInsets } from "@/hooks/useModalInsets";
import { usePushNotifications } from "@/hooks/usePushNotifications";
import { useSessionData } from "@/hooks/useSessionData";
import { useChatOutboxRunner } from "@/lib/chat-outbox";
import { getGetProfileQueryKey, useGetProfile } from "@workspace/api-client-react";
import { useResumeNavigation } from "@/hooks/useResumeNavigation";
// Registering the background location task must happen at module load, before
// any call to start location updates. Importing for side effects only.
import "@/lib/location-task";
import { OfflineBanner, useOfflineBannerStatus } from "@/components/OfflineBanner";
import { startNetworkMonitoring } from "@/lib/network";
import {
  CACHE_BUSTER,
  CACHE_MAX_AGE_MS,
  queryPersister,
  shouldPersistQuery,
} from "@/lib/query-persist";

setBaseUrl(API_BASE_URL);
setDefaultHeaders(appHeaders());
// No answer in half a minute is no signal. A phone keeps five requests open to
// one server: questions without an end would keep an SOS waiting for its turn.
setReadTimeout(30_000);

SplashScreen.preventAutoHideAsync();

// Pause queries while offline, refetch when signal returns, and flush the
// queued location points on reconnect.
startNetworkMonitoring();

// gcTime matches the persisted maxAge so restored entries are not collected
// right after they load. Cleared on sign-out and session death (AuthProvider).
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { gcTime: CACHE_MAX_AGE_MS },
    // Offline, a mutation must fail (so the offline message shows) instead of
    // pausing and firing later on reconnect, which could accept or complete a
    // trip, or start or stop a run, long after the driver gave up on it.
    mutations: { networkMode: "always" },
  },
});


const CHAT_OUTBOX = APP_VARIANT === "trike";
/** The E-Jeep build has no chat, so no outbox runner (APP_VARIANT is fixed per build). */
const useTrikeChatOutboxRunner: (ownerId: string | null) => void = CHAT_OUTBOX
  ? useChatOutboxRunner
  : () => undefined;

function RootLayoutNav() {
  const { isLoading, isAuthenticated, signOut, user } = useAuth();
  const colors = useColors();
  const segments = useSegments();
  const inAuthGroup = segments[0] === "(auth)";
  const gate = useDriverGate();
  // Re-consent ticks live here, not in the gate, so a remount (the gate
  // briefly deferred) keeps them. Cleared on sign-out.
  const [consent, setConsent] = useState<ConsentChoices>(NO_CONSENT);
  useEffect(() => {
    if (!isAuthenticated) setConsent(NO_CONSENT);
  }, [isAuthenticated]);
  usePushNotifications(isAuthenticated);
  // Part 26 trip chat outbox (Trike only): sends as the driver whose profile
  // was fetched this session (rule 16); null while signed out.
  const chatProfile = useGetProfile({
    query: { queryKey: getGetProfileQueryKey(), enabled: CHAT_OUTBOX && isAuthenticated },
  });
  const chatOwnerId = useSessionData(chatProfile, CHAT_OUTBOX && isAuthenticated)?.user.id ?? null;
  useTrikeChatOutboxRunner(chatOwnerId);
  // Trike: back to the navigation screen after a cold start (Part 25), once
  // the normal screens are showing (no full-screen gate).
  useResumeNavigation(
    !isLoading && isAuthenticated && gate.decided && !(gate.gate && !gate.deferred),
    user?.id,
  );
  const bannerStatus = useOfflineBannerStatus();
  // Only on normal app screens: a full-screen gate returns before this is
  // rendered (the re-consent gate shows its own), and the auth screens show
  // their own error messages.
  const showBanner =
    isAuthenticated && !inAuthGroup && bannerStatus !== "hidden";
  // Every screen and map reads its top inset from here, so neither bar covers
  // a title, a name or the SOS button.
  const barsHeight = useSyncExternalStore(topBanners.subscribe, topBanners.height, topBanners.height);
  const insets = useSafeAreaInsets();
  const screenInsets = useMemo(() => ({ ...insets, top: insets.top + barsHeight }), [insets, barsHeight]);

  // The cache is cleared on sign-out and session death in AuthProvider. It is
  // deliberately not cleared here: while the session loads, isAuthenticated is
  // false and clearing would wipe the saved cache that was just restored.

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

  // One gate at a time, in the order fixed by lib/driver-gates.ts. A gate
  // deferred by active work shows as a banner over the normal screens.
  // Task 44 (C16): every gate carries the SOS button, and the SOS layer sits
  // above gates and screens alike.
  if (isAuthenticated && gate.gate && !gate.deferred) {
    const sos = <SosButton style={{ alignSelf: "center", marginBottom: 16 }} />;
    let gateScreen: React.ReactNode = null;
    switch (gate.gate) {
      case "wrong_app":
        gateScreen = <WrongAppGate onSignOut={() => void signOut()} sos={sos} />;
        break;
      case "reconsent":
        gateScreen = (
          <ReconsentGate
            showAge={gate.reconsentNeedsAge}
            consent={consent}
            onConsentChange={setConsent}
            onSignOut={() => void signOut()}
            sos={sos}
          />
        );
        break;
      case "municipality":
        gateScreen = <MunicipalityGate onSignOut={() => void signOut()} sos={sos} />;
        break;
      case "location":
        gateScreen = (
          <LocationGate
            state={gate.locationState ?? "no_permission"}
            onTryAgain={() => gate.recheckLocation({ ask: true })}
            onSignOut={signOut}
            sos={sos}
          />
        );
        break;
      default:
        break;
    }
    if (gateScreen) {
      return (
        <View style={{ flex: 1 }}>
          {gateScreen}
          <SosScreen />
        </View>
      );
    }
  }
  const bannerGate = deferredBannerGate({
    gate: gate.gate,
    deferred: gate.deferred,
    locationOff: gate.locationOff,
  });
  const showDeferred = isAuthenticated && !inAuthGroup && bannerGate !== null;

  return (
    <FixedLoopLiveProvider enabled={isAuthenticated && APP_VARIANT === "ejeep" && gate.mode !== "etrike"}>
    <View style={{ flex: 1 }}>
    {/*
      Signed-in and signed-out screens are guarded instead of redirected. A
      redirect let a signed-out cold start mount the tabs first and then tear
      them down mid-transition, which crashed Android while drawing
      ("getChildDrawingOrder() returned invalid index", react-native-screens
      ScreenStack). With guards the router only ever builds the screens the
      session may see, and the switch on sign-in or sign-out is not animated.
      The Terms and Privacy stay readable signed out (sign-up links to them).
    */}
    <PhoneInsets.Provider value={insets}>
    <SafeAreaInsetsContext.Provider value={screenInsets}>
    <Stack screenOptions={{ headerBackTitle: "Back", headerShown: false }}>
      <Stack.Protected guard={!isAuthenticated}>
        <Stack.Screen name="(auth)" options={{ headerShown: false, animation: "none" }} />
      </Stack.Protected>
      <Stack.Protected guard={isAuthenticated}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false, animation: "none" }} />
        <Stack.Screen name="trip/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="trip/[id]/navigate" options={{ headerShown: false, gestureEnabled: false }} />
        <Stack.Screen name="trip/[id]/chat" options={{ headerShown: false }} />
        <Stack.Screen name="account" options={{ headerShown: false }} />
        <Stack.Screen name="faq" options={{ headerShown: false }} />
        <Stack.Screen name="wellness" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Screen name="legal/[doc]" options={{ headerShown: false, presentation: "card" }} />
    </Stack>
    </SafeAreaInsetsContext.Provider>
    </PhoneInsets.Provider>
    {/* Task 44 (C16): the shared SOS slot on screens without their own. */}
    {isAuthenticated && !inAuthGroup && <SosOverlay />}
    {/* Overlays below the status bar; the screens start under them. */}
    {showBanner && <OfflineBanner status={bannerStatus} />}
    {showDeferred && (
      <DeferredGateBanner
        gate={bannerGate!}
        workUnknown={gate.workUnknown}
      />
    )}
    {isAuthenticated && <SosScreen />}
    </View>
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
      <StatusBar style="light" />
      <ErrorBoundary>
        <PersistQueryClientProvider
          client={queryClient}
          persistOptions={{
            persister: queryPersister,
            maxAge: CACHE_MAX_AGE_MS,
            buster: CACHE_BUSTER,
            dehydrateOptions: {
              shouldDehydrateQuery: shouldPersistQuery,
              // Never save mutations: they carry trip and run actions.
              shouldDehydrateMutation: () => false,
            },
          }}
        >
          <GestureHandlerRootView style={{ flex: 1 }}>
            <KeyboardProvider>
              <AuthProvider>
                <SosProvider>
                  <DriverGateProvider>
                    <DriverStatusProvider>
                      <RootLayoutNav />
                    </DriverStatusProvider>
                  </DriverGateProvider>
                </SosProvider>
              </AuthProvider>
            </KeyboardProvider>
          </GestureHandlerRootView>
        </PersistQueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}
