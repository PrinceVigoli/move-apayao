import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  Alert,
  Pressable,
  ActivityIndicator,
  Keyboard,
  AppState,
  AccessibilityInfo,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { Button } from "@/components/ui/Button";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { IconButton } from "@/components/ui/IconButton";
import { MIN_TARGET, TAB_BAR_CLEARANCE, radius, type } from "@/constants/theme";
import { Feather } from "@expo/vector-icons";
import { useRouter, useFocusEffect } from "expo-router";
import * as Location from "expo-location";
import {
  useGetNearbyDrivers,
  useCreateTrip,
  useListTerminals,
  getListTerminalsQueryKey,
  getListTripsQueryKey,
  previewTripFare,
  type TripFarePreviewResponse,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, type LocationState } from "@/hooks/useLocation";
import { TrikeLocationGate } from "@/components/TrikeLocationGate";
import {
  LOCATION_RECHECK_MS,
  trikeLocationView,
  type TrikeLocationView,
} from "@/lib/location-gate";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import {
  RouteMap,
  type NearbyDriverPin,
  type TerminalPin,
} from "@/components/RouteMap";
import {
  mayApplyTerminalDefault,
  nearestTerminalForPickup,
  terminalAccessibilityLabel,
  waitingLabel,
  type TerminalLike,
} from "@/lib/terminal-pickup";
import {
  APPROXIMATE_LOCATION_COPY,
  needsPinConfirm,
  pickupAccuracyForRequest,
  pickupSourceFor,
  shouldFollowGpsFix,
  type PickupOrigin,
} from "@/lib/pickup-precision";
import {
  searchPlaces,
  getPlaceDetails,
  newPlacesSessionToken,
  type PlacePrediction,
} from "@/lib/places";
import * as Haptics from "expo-haptics";

type LatLng = { latitude: number; longitude: number };
type SelectMode = "pickup" | "dropoff";
type TrikeClass = "any" | "etrike" | "ctrike";

const CLASS_CHIPS: { value: TrikeClass; label: string }[] = [
  { value: "any", label: "Any trike" },
  { value: "etrike", label: "E-trike" },
  { value: "ctrike", label: "C-trike" },
];

const CLASS_NAME: Record<Exclude<TrikeClass, "any">, string> = {
  etrike: "E-trike",
  ctrike: "C-trike",
};

// Reverse-geocodes a coordinate into a short human-readable label using the
// free OS geocoder. Only used for taps on UNLABELED map spots — POI taps
// carry their own name, which is better. Falls back to raw coordinates.
async function labelForCoord(coord: LatLng): Promise<string> {
  try {
    const results = await Location.reverseGeocodeAsync({
      latitude: coord.latitude,
      longitude: coord.longitude,
    });
    const r = results?.[0];
    if (r) {
      const parts = [r.name, r.street, r.district, r.subregion, r.city].filter(
        (p) => p && p.trim().length > 0,
      );
      const deduped = parts.filter((p, i) => p !== parts[i - 1]);
      if (deduped.length > 0) return deduped.slice(0, 3).join(", ");
    }
  } catch {
    /* fall through to coordinates */
  }
  return `${coord.latitude.toFixed(5)}, ${coord.longitude.toFixed(5)}`;
}

/**
 * The trike booking entry point: the location gate (Part 16) over the
 * booking screen. One `useLocation` (Task 62's precise watch) feeds both, so
 * the gate and the pickup flow never disagree. The booking screen stays
 * mounted under the gate, so a passenger who turns location back on keeps
 * what they had entered.
 */
export default function OnDemandBookingScreen() {
  const router = useRouter();
  const location = useLocation({ precise: true });
  const { recheck } = location;
  const view = trikeLocationView(location);
  const gate = view === "no_permission" || view === "services_off" ? view : null;

  // Re-check while this screen is in front: on focus, on return to the app
  // (so the gate clears without a restart) and every 30 s.
  useFocusEffect(
    useCallback(() => {
      void recheck();
      const sub = AppState.addEventListener("change", (state) => {
        if (state === "active") void recheck();
      });
      const timer = setInterval(() => {
        if (AppState.currentState === "active") void recheck();
      }, LOCATION_RECHECK_MS);
      return () => {
        sub.remove();
        clearInterval(timer);
      };
    }, [recheck]),
  );

  // Say when the gate clears; its own announcement covers it appearing.
  const wasGatedRef = useRef(false);
  useEffect(() => {
    if (wasGatedRef.current && gate === null) {
      AccessibilityInfo.announceForAccessibility(
        "Location is on. You can book a trike.",
      );
    }
    wasGatedRef.current = gate !== null;
  }, [gate]);

  return (
    <View style={styles.container}>
      <View
        style={styles.container}
        accessibilityElementsHidden={gate !== null}
        importantForAccessibility={gate !== null ? "no-hide-descendants" : "auto"}
        pointerEvents={gate !== null ? "none" : "auto"}
      >
        <BookRideScreen location={location} locationView={view} />
      </View>
      {gate !== null && (
        <TrikeLocationGate
          gate={gate}
          onTryAgain={location.refresh}
          onBack={() => {
            if (router.canGoBack()) router.back();
            else router.navigate("/");
          }}
        />
      )}
    </View>
  );
}

function BookRideScreen({
  location,
  locationView,
}: {
  location: LocationState;
  locationView: TrikeLocationView;
}) {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const router = useRouter();
  const queryClient = useQueryClient();

  const {
    lat,
    lon,
    isFallback,
    accuracyM,
    fixedAtMs,
    loading: locLoading,
    refresh,
  } = location;

  const [pickupCoord, setPickupCoord] = useState<LatLng | null>(null);
  const [dropoffCoord, setDropoffCoord] = useState<LatLng | null>(null);
  const [pickupLabel, setPickupLabel] = useState("");
  const [dropoffLabel, setDropoffLabel] = useState("");
  // Which point the next map tap sets. Never null — the map should always
  // respond to a tap. Defaults to dropoff (the thing people adjust most).
  const [selectMode, setSelectMode] = useState<SelectMode>("dropoff");
  const [geocoding, setGeocoding] = useState(false);
  const [passengerCount, setPassengerCount] = useState(1);
  const [farePreview, setFarePreview] = useState<TripFarePreviewResponse | null>(null);
  const [farePreviewing, setFarePreviewing] = useState(false);
  const [vehicleClass, setVehicleClass] = useState<TrikeClass>("any");
  // Class of a booking that came back `requested` with no driver. Only a hint
  // to show the "Try any trike" prompt; it never books anything by itself.
  const [unmatchedClass, setUnmatchedClass] = useState<TrikeClass | null>(null);
  // Collapse the booking sheet to a slim peek bar so the map is actually
  // tappable on small screens (Grab-style).
  const [sheetCollapsed, setSheetCollapsed] = useState(false);

  const [searchField, setSearchField] = useState<SelectMode | null>(null);
  const [predictions, setPredictions] = useState<PlacePrediction[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchUnavailable, setSearchUnavailable] = useState(false);
  const sessionTokenRef = useRef<string>(newPlacesSessionToken());
  const bookingRequestIdRef = useRef<string | null>(null);

  // Terminals. Fetched live on every mount and refreshed while the screen is
  // open; /terminals is not in the persist allowlist, and the default below
  // only trusts a list fetched since this screen mounted (rule 16).
  const mountedAtRef = useRef(Date.now());
  const pinTouchedRef = useRef(false);
  const terminalDefaultDoneRef = useRef(false);
  // Latched when Book is tapped: the pickup is then committed.
  const bookingStartedRef = useRef(false);
  // Latched once a destination has been chosen; never reset (the preview and
  // dropoff state flip on every route change).
  const destinationChosenRef = useRef(false);
  const createTrip = useCreateTrip();

  // Where the pickup came from (Part 24): the device fix, the terminal
  // default, or the passenger (drag, tap or search). Mirrored in a ref for
  // async callbacks.
  const [pickupOrigin, setPickupOriginState] = useState<PickupOrigin>(null);
  const pickupOriginRef = useRef<PickupOrigin>(null);
  const setPickupOrigin = useCallback((origin: PickupOrigin) => {
    pickupOriginRef.current = origin;
    setPickupOriginState(origin);
  }, []);
  // Accuracy of the fix a gps pickup was taken from.
  const [pickupFixAccuracyM, setPickupFixAccuracyM] = useState<number | null>(
    null,
  );
  // The pickup point the passenger confirmed despite an approximate fix.
  const [confirmedPinKey, setConfirmedPinKey] = useState<string | null>(null);
  const gpsLabelSeqRef = useRef(0);
  const gpsPickupKeyRef = useRef("");

  // Seed the pickup from the device fix, and keep it on the best fix while
  // the GPS settles (up to 10 s) - but only while it is still the device fix:
  // never after the passenger touched the pin, never over the terminal
  // default, never once the booking is committed.
  useEffect(() => {
    if (isFallback) return;
    if (
      !shouldFollowGpsFix({
        origin: pickupOriginRef.current,
        pinTouched: pinTouchedRef.current,
        committed:
          bookingStartedRef.current ||
          createTrip.isPending ||
          destinationChosenRef.current,
      })
    )
      return;
    const key = `${lat},${lon},${accuracyM}`;
    if (pickupOriginRef.current === "gps" && gpsPickupKeyRef.current === key)
      return;
    gpsPickupKeyRef.current = key;
    const coord = { latitude: lat, longitude: lon };
    setPickupCoord(coord);
    setPickupOrigin("gps");
    setPickupFixAccuracyM(accuracyM);
    const seq = ++gpsLabelSeqRef.current;
    labelForCoord(coord).then((l) => {
      // A later fix, a pin move or typed text (each bumps the sequence)
      // wins over this label.
      if (seq !== gpsLabelSeqRef.current || pickupOriginRef.current !== "gps")
        return;
      setPickupLabel(l);
    });
    // pickupOrigin: a cleared pickup (origin null) is re-seeded at once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lon, accuracyM, isFallback, pickupOrigin]);

  const [defaultedTerminal, setDefaultedTerminal] = useState<{
    terminal: TerminalLike;
    coord: LatLng;
  } | null>(null);
  const { data: terminalData, dataUpdatedAt: terminalsUpdatedAt } =
    useListTerminals({
      query: {
        queryKey: getListTerminalsQueryKey(),
        staleTime: 0,
        gcTime: 0,
        refetchOnMount: "always",
        refetchInterval: 30_000,
      },
    });
  const terminalsFetchedAtMs =
    terminalData && terminalsUpdatedAt >= mountedAtRef.current
      ? terminalsUpdatedAt
      : null;

  // Default the pickup to the nearest open terminal the passenger stands in.
  // Once per booking session, never after the passenger touched the pickup
  // pin, and only with a fresh, accurate fix; otherwise the existing GPS
  // confirm-pin behaviour stands.
  useEffect(() => {
    if (
      !mayApplyTerminalDefault({
        alreadyApplied: terminalDefaultDoneRef.current,
        pinTouched: pinTouchedRef.current,
        committed:
          bookingStartedRef.current ||
          createTrip.isPending ||
          destinationChosenRef.current,
      })
    )
      return;
    if (isFallback || locLoading) return;
    const match = nearestTerminalForPickup(
      terminalData,
      { lat, lon, accuracyM, fixedAtMs },
      { nowMs: Date.now(), terminalsFetchedAtMs },
    );
    if (!match) return;
    terminalDefaultDoneRef.current = true;
    const coord = {
      latitude: match.terminal.lat,
      longitude: match.terminal.lon,
    };
    gpsLabelSeqRef.current++;
    setPickupCoord(coord);
    setPickupOrigin("terminal");
    setPickupFixAccuracyM(accuracyM);
    setPickupLabel(match.terminal.name);
    setDefaultedTerminal({ terminal: match.terminal, coord });
  }, [
    terminalData,
    terminalsFetchedAtMs,
    lat,
    lon,
    accuracyM,
    fixedAtMs,
    isFallback,
    locLoading,
    createTrip.isPending,
    dropoffCoord,
  ]);

  const {
    data: nearbyData,
    isLoading: nearbyLoading,
    isError: nearbyError,
  } = useGetNearbyDrivers(
    { lat, lon, radius: 5, vehicleClass },
    { query: { queryKey: ["nearby-drivers", lat, lon, vehicleClass] } },
  );
  const driverPins: NearbyDriverPin[] = (nearbyData?.drivers ?? [])
    .filter((d) => d.currentLat != null && d.currentLon != null)
    .map((d) => ({
      id: d.userId,
      latitude: d.currentLat as number,
      longitude: d.currentLon as number,
      label: d.fullName
        ? `${d.fullName} • ${d.vehicleType}`
        : "Available trike",
    }));

  const availableCount = nearbyData?.drivers?.length ?? 0;
  const specificClass = vehicleClass !== "any";
  const noMatch =
    specificClass &&
    ((!nearbyLoading && !nearbyError && availableCount === 0) ||
      unmatchedClass === vehicleClass);

  // A remembered "no match" belongs to the booking just made; drop it when the
  // screen regains focus (e.g. back from the trip screen).
  useFocusEffect(
    useCallback(() => {
      setUnmatchedClass(null);
    }, []),
  );

  const chooseClass = (next: TrikeClass) => {
    Haptics.selectionAsync();
    setUnmatchedClass(null);
    setVehicleClass(next);
  };

  const applyPoint = useCallback(
    async (mode: SelectMode, coord: LatLng, presetLabel?: string) => {
      Haptics.selectionAsync();
      Keyboard.dismiss();
      setPredictions([]);
      setSearchField(null);
      if (mode === "pickup") {
        // A drag, tap or search result: the passenger placed the pin.
        pinTouchedRef.current = true;
        gpsLabelSeqRef.current++;
        setPickupOrigin("manual");
        setPickupCoord(coord);
        setPickupLabel(presetLabel ?? "Locating…");
      } else {
        destinationChosenRef.current = true;
        setDropoffCoord(coord);
        setDropoffLabel(presetLabel ?? "Locating…");
      }
      if (!presetLabel) {
        setGeocoding(true);
        const label = await labelForCoord(coord);
        if (mode === "pickup") setPickupLabel(label);
        else setDropoffLabel(label);
        setGeocoding(false);
      }
      // After a pickup tap, switch back to dropoff (the common next step);
      // after a dropoff tap, STAY on dropoff so repeat taps keep adjusting it
      // instead of being silently ignored.
      setSelectMode("dropoff");
    },
    [setPickupOrigin],
  );

  // Map taps: POI taps arrive with the place's own name as `label`;
  // blank-map taps get reverse-geocoded.
  const handleMapPress = useCallback(
    (coord: LatLng, label?: string) => {
      void applyPoint(selectMode, coord, label);
    },
    [selectMode, applyPoint],
  );

  // Debounced text search with availability feedback.
  const runSearch = useCallback((field: SelectMode, text: string) => {
    if (field === "pickup") {
      pinTouchedRef.current = true;
      gpsLabelSeqRef.current++;
      setPickupLabel(text);
    } else setDropoffLabel(text);
    setSearchField(field);
    setSearchUnavailable(false);
    if (text.trim().length < 2) {
      setPredictions([]);
      return;
    }
    setSearching(true);
  }, []);

  useEffect(() => {
    if (!searchField) return;
    const text = searchField === "pickup" ? pickupLabel : dropoffLabel;
    if (text.trim().length < 2) {
      setPredictions([]);
      setSearching(false);
      return;
    }
    const handle = setTimeout(async () => {
      const result = await searchPlaces(text, sessionTokenRef.current);
      setPredictions(result.predictions);
      setSearchUnavailable(result.unavailable);
      setSearching(false);
    }, 350);
    return () => clearTimeout(handle);
  }, [pickupLabel, dropoffLabel, searchField]);

  const pickPrediction = useCallback(
    async (field: SelectMode, pred: PlacePrediction) => {
      Haptics.selectionAsync();
      setPredictions([]);
      setSearchField(null);
      Keyboard.dismiss();
      setGeocoding(true);
      const details = await getPlaceDetails(
        pred.placeId,
        sessionTokenRef.current,
      );
      sessionTokenRef.current = newPlacesSessionToken();
      setGeocoding(false);
      if (!details) {
        Alert.alert(
          "Could not locate that place",
          "Please tap the map to set this point instead.",
        );
        return;
      }
      await applyPoint(
        field,
        { latitude: details.lat, longitude: details.lon },
        details.address || pred.primary,
      );
    },
    [applyPoint],
  );

  // Part 24: a pickup on an approximate (> 50 m) fix needs a pin confirm.
  // The confirm belongs to one pin position; moving the pin clears it.
  const pinKey = pickupCoord
    ? `${pickupCoord.latitude},${pickupCoord.longitude}`
    : null;
  const pinConfirmNeeded = needsPinConfirm({
    origin: pickupOrigin,
    accuracyM: pickupFixAccuracyM,
    confirmed: pinKey !== null && confirmedPinKey === pinKey,
  });

  const handleBook = () => {
    if (!pickupCoord || !pickupLabel.trim()) {
      Alert.alert(
        "Set pickup",
        "Tap the map (or search) to set your pickup point.",
      );
      return;
    }
    if (!dropoffCoord || !dropoffLabel.trim()) {
      Alert.alert(
        "Set destination",
        "Tap the map (or search) to set where you want to go.",
      );
      return;
    }
    if (pinConfirmNeeded) {
      // Part 24: an approximate fix must not silently become the pickup.
      // Freeze the pin while the passenger decides, so a later GPS fix can
      // never move it away from what they are confirming (review M3).
      pinTouchedRef.current = true;
      const key = pinKey;
      Alert.alert("Confirm your pickup spot", `${APPROXIMATE_LOCATION_COPY}.`, [
        {
          text: "Adjust pin",
          style: "cancel",
          onPress: () => {
            setSelectMode("pickup");
            setSheetCollapsed(true);
          },
        },
        {
          text: "Pickup spot is correct",
          onPress: () => {
            setConfirmedPinKey(key);
            submitBooking(pickupCoord, dropoffCoord);
          },
        },
      ]);
      return;
    }
    submitBooking(pickupCoord, dropoffCoord);
  };

  const submitBooking = (pickupAt: LatLng, dropoffAt: LatLng) => {
    // Single flight (rule 7): one booking request at a time.
    if (createTrip.isPending) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    bookingStartedRef.current = true;

    bookingRequestIdRef.current ??=
      `booking-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    createTrip.mutate(
      {
        data: {
          pickupAddress: pickupLabel,
          dropoffAddress: dropoffLabel,
          pickupLat: pickupAt.latitude,
          pickupLon: pickupAt.longitude,
          dropoffLat: dropoffAt.latitude,
          dropoffLon: dropoffAt.longitude,
          passengerCount,
          vehicleClass,
          clientRequestId: bookingRequestIdRef.current,
          // Part 24: how good the device fix was, and whether the passenger
          // placed the pin themselves.
          pickupAccuracyM: pickupAccuracyForRequest(
            isFallback
              ? null
              : pickupOrigin === "manual"
                ? accuracyM
                : pickupFixAccuracyM,
          ),
          pickupSource: pickupSourceFor(pickupOrigin),
        },
      },
      {
        onSuccess: (res) => {
          queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
          setUnmatchedClass(
            res.trip.status === "requested" && !res.trip.driverId
              ? vehicleClass
              : null,
          );
          setDropoffCoord(null);
          setDropoffLabel("");
          setPassengerCount(1);
          setSelectMode("dropoff");
          bookingRequestIdRef.current = null;
          router.push(`/trip/${res.trip.id}`);
        },
        onError: (error: any) => {
          const activeTripId = error?.response?.data?.activeTripId;
          if (activeTripId) {
            Alert.alert("Active booking", "You already have a ride in progress.", [
              { text: "Open trip", onPress: () => router.push(`/trip/${activeTripId}`) },
            ]);
            return;
          }
          Alert.alert(
            "Booking failed",
            offlineAwareErrorMessage(error, "Unable to book a ride right now."),
          );
        },
      },
    );
  };

  const bothSet = !!pickupCoord && !!dropoffCoord;
  const routeKey = `${pickupCoord?.latitude ?? ""},${pickupCoord?.longitude ?? ""}|${dropoffCoord?.latitude ?? ""},${dropoffCoord?.longitude ?? ""}|${passengerCount}|${vehicleClass}`;
  useEffect(() => {
    bookingRequestIdRef.current = null;
    if (!pickupCoord || !dropoffCoord) {
      setFarePreview(null);
      return;
    }
    setFarePreview(null);
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      setFarePreviewing(true);
      previewTripFare(
        {
          pickupLat: pickupCoord.latitude,
          pickupLon: pickupCoord.longitude,
          dropoffLat: dropoffCoord.latitude,
          dropoffLon: dropoffCoord.longitude,
          passengerCount,
          vehicleClass,
        },
        { signal: controller.signal },
      )
        .then(setFarePreview)
        .catch(() => setFarePreview(null))
        .finally(() => setFarePreviewing(false));
    }, 400);
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
    // routeKey represents every input that changes the preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);
  const estimatedFare = farePreview?.fareAmount ?? null;

  const terminalPins: TerminalPin[] = (terminalData ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    latitude: t.lat,
    longitude: t.lon,
    waitingLabel: waitingLabel(t, vehicleClass),
    accessibilityLabel: terminalAccessibilityLabel(t, vehicleClass),
  }));
  // Shown only while the pickup is still the terminal that was defaulted;
  // uses the latest counts for that terminal (it may have closed since).
  const defaultedLive =
    defaultedTerminal &&
    pickupCoord &&
    pickupCoord.latitude === defaultedTerminal.coord.latitude &&
    pickupCoord.longitude === defaultedTerminal.coord.longitude
      ? (terminalData ?? []).find((t) => t.id === defaultedTerminal.terminal.id)
      : undefined;
  const locationGated =
    locationView === "no_permission" || locationView === "services_off";

  const clearPoint = (mode: SelectMode) => {
    Haptics.selectionAsync();
    if (mode === "pickup") {
      pinTouchedRef.current = true;
      gpsLabelSeqRef.current++;
      setPickupOrigin(null);
      setPickupCoord(null);
      setPickupLabel("");
    } else {
      setDropoffCoord(null);
      setDropoffLabel("");
    }
    setSelectMode(mode);
    setSheetCollapsed(false);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <RouteMap
        pickup={pickupCoord ?? undefined}
        dropoff={dropoffCoord ?? undefined}
        routePolyline={farePreview?.route.encodedPolyline}
        userLocation={{ latitude: lat, longitude: lon }}
        userLocationIsFallback={isFallback}
        userAccuracyM={isFallback ? null : accuracyM}
        pickupAccessibilityLabel="Pickup pin. Press and hold, then drag it to your exact pickup spot, or tap the map in pickup mode, or search for your pickup spot in the pickup field below."
        nearbyDrivers={bothSet ? undefined : driverPins}
        terminals={terminalPins}
        onMapPress={handleMapPress}
        onPickupDragEnd={(c) => void applyPoint("pickup", c)}
        onDropoffDragEnd={(c) => void applyPoint("dropoff", c)}
        interactive
        style={StyleSheet.absoluteFill}
      />

      {/* Top bar: history + available count */}
      <View style={[styles.topBar, { top: insets.top + 12 }]}>
        <IconButton
          icon="clock"
          accessibilityLabel="Trip history"
          onPress={() => router.push("/history")}
          iconSize={20}
          style={[styles.iconBtn, { backgroundColor: colors.card }]}
        />

        <View style={[styles.countPill, { backgroundColor: colors.card }]}>
          {nearbyLoading ? (
            <ActivityIndicator size="small" color={colors.primary} />
          ) : (
            <>
              <View
                style={[
                  styles.countDot,
                  {
                    backgroundColor:
                      availableCount > 0
                        ? colors.success
                        : colors.mutedForeground,
                  },
                ]}
              />
              <Text style={[styles.countText, { color: colors.foreground }]}>
                {availableCount}{" "}
                {vehicleClass === "any" ? "trike" : CLASS_NAME[vehicleClass]}
                {availableCount === 1 ? "" : "s"} nearby
              </Text>
            </>
          )}
        </View>
      </View>

      {/* Overlay stack under the top bar: the tap hint, then the locating
          pill or the no-fix banner. One column, sized by content, so the
          pills never overlap at large font sizes. */}
      <View
        pointerEvents="box-none"
        style={[styles.overlayStack, { top: insets.top + 68 }]}
      >
      {/* Tap-target hint */}
      <View
        style={[
          styles.tapHint,
          { backgroundColor: colors.primary },
        ]}
      >
        <Feather name="map-pin" size={14} color={colors.primaryForeground} />
        <Text style={[styles.tapHintText, { color: colors.primaryForeground }]}>
          Tap the map or a place name to set your{" "}
          {selectMode === "pickup" ? "pickup" : "destination"}
        </Text>
      </View>

      {/* Permission denied and phone location off are the full-screen
          location gate (OnDemandBookingScreen), not a banner here. */}
      {locLoading && !locationGated && (
        <View
          style={[
            styles.locating,
            { backgroundColor: colors.card },
          ]}
        >
          <ActivityIndicator size="small" color={colors.primary} />
          <Text
            style={[styles.locatingText, { color: colors.mutedForeground }]}
          >
            Finding your location…
          </Text>
        </View>
      )}

      {/* No fix at all (slow GPS and the one-off request failed): say so and
          offer a retry instead of silently showing the province centre. */}
      {locationView === "no_fix" && (
        <View
          style={[
            styles.permBanner,
            {
              backgroundColor: colors.card,
              borderColor: colors.warningStrong,
            },
          ]}
        >
          <Feather name="map-pin" size={16} color={colors.warningStrong} />
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.permText, { color: colors.foreground }]}
          >
            Could not find your location. Tap the map or search to set your
            pickup.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry finding your location"
            onPress={() => void refresh()}
            hitSlop={12}
            style={styles.retryBtn}
          >
            <Text
              style={{ color: colors.primaryStrong, fontFamily: "Inter_600SemiBold", fontSize: 15 }}
            >
              Retry
            </Text>
          </Pressable>
        </View>
      )}
      </View>

      {/* Bottom booking sheet — collapsible so the map stays tappable */}
      <KeyboardAvoidingView
        behavior="padding"
        style={styles.sheetWrap}
        keyboardVerticalOffset={0}
      >
        <View
          style={[
            styles.sheet,
            { backgroundColor: colors.card, paddingBottom: insets.bottom + TAB_BAR_CLEARANCE },
          ]}
        >
          <Pressable
            onPress={() => {
              Haptics.selectionAsync();
              Keyboard.dismiss();
              setSheetCollapsed((c) => !c);
            }}
            style={styles.grabberHit}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={sheetCollapsed ? "Show booking options" : "Hide booking options"}
            accessibilityState={{ expanded: !sheetCollapsed }}
          >
            <View
              style={[styles.grabber, { backgroundColor: colors.borderStrong }]}
            />
            <View style={styles.sheetHeaderRow}>
              <Text style={[styles.sheetTitle, { color: colors.foreground }]}>
                {sheetCollapsed
                  ? dropoffLabel
                    ? `To: ${dropoffLabel}`
                    : "Where to?"
                  : "Where to?"}
              </Text>
              <Feather
                name={sheetCollapsed ? "chevron-up" : "chevron-down"}
                size={20}
                color={colors.mutedForeground}
              />
            </View>
          </Pressable>

          {!sheetCollapsed && (
            <>
              <View
                style={[styles.pilotNotice, { backgroundColor: colors.secondary }]}
              >
                <Feather name="navigation" size={15} color={colors.primaryStrong} />
                <Text
                  style={[styles.pilotNoticeText, { color: colors.primaryStrong }]}
                >
                  Pilot: direct point-to-point rides within the Pudtol–Luna service area.
                </Text>
              </View>
              <View style={styles.inputWrapper}>
                <View style={styles.dotLine}>
                  <View
                    style={[styles.dot, { backgroundColor: colors.success }]}
                  />
                  <View
                    style={[styles.line, { backgroundColor: colors.border }]}
                  />
                  <View
                    style={[styles.square, { backgroundColor: colors.primary }]}
                  />
                </View>
                <View style={styles.inputs}>
                  {/* Pickup row */}
                  <View
                    style={[
                      styles.fieldRow,
                      {
                        borderColor:
                          selectMode === "pickup" || searchField === "pickup"
                            ? colors.primary
                            : colors.borderStrong,
                        borderWidth:
                          selectMode === "pickup" || searchField === "pickup" ? 2 : 1,
                        backgroundColor: colors.background,
                      },
                    ]}
                  >
                    <TextInput
                      style={[styles.fieldInput, { color: colors.foreground }]}
                      placeholder="Search or tap map for pickup"
                      accessibilityLabel="Pickup"
                      placeholderTextColor={colors.mutedForeground}
                      value={pickupLabel}
                      onChangeText={(t) => runSearch("pickup", t)}
                      onFocus={() => {
                        setSearchField("pickup");
                        setSelectMode("pickup");
                      }}
                    />
                    {pickupCoord ? (
                      <IconButton
                        icon="x-circle"
                        accessibilityLabel="Clear pickup"
                        onPress={() => clearPoint("pickup")}
                        size={36}
                        iconSize={18}
                        color={colors.mutedForeground}
                      />
                    ) : (
                      <Feather
                        name="crosshair"
                        size={18}
                        color={
                          selectMode === "pickup"
                            ? colors.successText
                            : colors.mutedForeground
                        }
                      />
                    )}
                  </View>

                  {/* Dropoff row */}
                  <View
                    style={[
                      styles.fieldRow,
                      {
                        marginTop: 10,
                        borderColor:
                          selectMode === "dropoff" || searchField === "dropoff"
                            ? colors.primary
                            : colors.borderStrong,
                        borderWidth:
                          selectMode === "dropoff" || searchField === "dropoff" ? 2 : 1,
                        backgroundColor: colors.background,
                      },
                    ]}
                  >
                    <TextInput
                      style={[styles.fieldInput, { color: colors.foreground }]}
                      placeholder="Search or tap map for destination"
                      accessibilityLabel="Destination"
                      placeholderTextColor={colors.mutedForeground}
                      value={dropoffLabel}
                      onChangeText={(t) => runSearch("dropoff", t)}
                      onFocus={() => {
                        setSearchField("dropoff");
                        setSelectMode("dropoff");
                      }}
                    />
                    {geocoding || (searching && searchField === "dropoff") ? (
                      <ActivityIndicator size="small" color={colors.primary} />
                    ) : dropoffCoord ? (
                      <IconButton
                        icon="x-circle"
                        accessibilityLabel="Clear destination"
                        onPress={() => clearPoint("dropoff")}
                        size={36}
                        iconSize={18}
                        color={colors.mutedForeground}
                      />
                    ) : (
                      <Feather
                        name="map-pin"
                        size={18}
                        color={
                          selectMode === "dropoff"
                            ? colors.primary
                            : colors.mutedForeground
                        }
                      />
                    )}
                  </View>
                </View>
              </View>

              {defaultedLive && (
                <Text
                  accessibilityLiveRegion="polite"
                  style={[styles.terminalNote, { color: colors.mutedForeground }]}
                >
                  Pickup set to {defaultedLive.name} terminal ·{" "}
                  {waitingLabel(defaultedLive, vehicleClass)}. Move the pin to
                  change it.
                </Text>
              )}

              {pinConfirmNeeded && pinKey && (
                <View
                  style={[
                    styles.approxCard,
                    {
                      backgroundColor: colors.tones.warning.bg,
                      borderColor: colors.warningStrong,
                    },
                  ]}
                >
                  <View style={styles.approxRow}>
                    <Feather
                      name="alert-circle"
                      size={18}
                      color={colors.warningStrong}
                    />
                    <Text
                      accessibilityLiveRegion="polite"
                      style={[styles.approxText, { color: colors.foreground }]}
                    >
                      {APPROXIMATE_LOCATION_COPY}
                    </Text>
                  </View>
                  <View style={styles.approxActions}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Adjust the pickup pin on the map"
                      onPress={() => {
                        Haptics.selectionAsync();
                        setSelectMode("pickup");
                        setSheetCollapsed(true);
                      }}
                      style={[
                        styles.approxBtn,
                        { borderColor: colors.borderStrong, backgroundColor: colors.card },
                      ]}
                    >
                      <Text
                        style={[styles.approxBtnText, { color: colors.foreground }]}
                      >
                        Adjust pin
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Confirm the pickup pin is at the right spot"
                      onPress={() => {
                        Haptics.selectionAsync();
                        // Confirmed: later GPS fixes no longer move the pin
                        // (which would also silently clear this confirm).
                        pinTouchedRef.current = true;
                        setConfirmedPinKey(pinKey);
                      }}
                      style={[
                        styles.approxBtn,
                        {
                          borderColor: colors.primary,
                          backgroundColor: colors.primary,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.approxBtnText,
                          { color: colors.primaryForeground },
                        ]}
                      >
                        Pickup spot is correct
                      </Text>
                    </Pressable>
                  </View>
                </View>
              )}

              {/* Search results / availability feedback */}
              {searchField &&
                (predictions.length > 0 ||
                  (!searching && searchUnavailable)) && (
                  <View
                    style={[
                      styles.predictions,
                      {
                        backgroundColor: colors.background,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    {predictions.map((p) => (
                      <Pressable
                        key={p.placeId}
                        onPress={() => pickPrediction(searchField, p)}
                        accessibilityRole="button"
                        accessibilityLabel={[p.primary, p.secondary].filter(Boolean).join(", ")}
                        style={({ pressed }) => [
                          styles.predictionRow,
                          pressed && { backgroundColor: colors.secondary },
                        ]}
                      >
                        <Feather
                          name="map-pin"
                          size={15}
                          color={colors.mutedForeground}
                          style={{ marginRight: 10 }}
                        />
                        <View style={{ flex: 1 }}>
                          <Text
                            style={[
                              styles.predPrimary,
                              { color: colors.foreground },
                            ]}
                            numberOfLines={1}
                          >
                            {p.primary}
                          </Text>
                          {!!p.secondary && (
                            <Text
                              style={[
                                styles.predSecondary,
                                { color: colors.mutedForeground },
                              ]}
                              numberOfLines={1}
                            >
                              {p.secondary}
                            </Text>
                          )}
                        </View>
                      </Pressable>
                    ))}
                    {predictions.length === 0 && searchUnavailable && (
                      <View style={styles.predictionRow}>
                        <Feather
                          name="wifi-off"
                          size={15}
                          color={colors.mutedForeground}
                          style={{ marginRight: 10 }}
                        />
                        <Text
                          style={[
                            styles.predSecondary,
                            { color: colors.mutedForeground, flex: 1 },
                          ]}
                        >
                          Search is unavailable right now — tap your destination
                          on the map instead.
                        </Text>
                      </View>
                    )}
                  </View>
                )}

              <View
                style={styles.chipRow}
                accessibilityRole="radiogroup"
                accessibilityLabel="Trike type"
              >
                {CLASS_CHIPS.map((chip) => {
                  const selected = chip.value === vehicleClass;
                  return (
                    <ChoiceChip
                      key={chip.value}
                      label={chip.label}
                      selected={selected}
                      onPress={() => chooseClass(chip.value)}
                      style={styles.chip}
                    />
                  );
                })}
              </View>

              {noMatch && (
                <View
                  style={[
                    styles.noMatchCard,
                    {
                      backgroundColor: colors.secondary,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[styles.noMatchText, { color: colors.foreground }]}
                  >
                    No {CLASS_NAME[vehicleClass]} nearby right now
                  </Text>
                  <Button
                    title="Try any trike"
                    variant="outline"
                    size="sm"
                    onPress={() => chooseClass("any")}
                  />
                </View>
              )}

              {bothSet && (
                <View
                  style={[
                    styles.vehicleCard,
                    {
                      borderColor: colors.primary,
                      backgroundColor: colors.background,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.vehicleIcon,
                      { backgroundColor: colors.secondary },
                    ]}
                  >
                    <Feather name="truck" size={25} color={colors.primary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text
                      style={[styles.vehicleName, { color: colors.foreground }]}
                    >
                      {vehicleClass === "any"
                        ? "Any trike"
                        : CLASS_NAME[vehicleClass]}
                    </Text>
                    <Text
                      style={[
                        styles.vehicleSub,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      Local ride, first available driver
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.selected,
                      { backgroundColor: colors.primary },
                    ]}
                  >
                    <Feather name="check" size={14} color={colors.primaryForeground} />
                  </View>
                </View>
              )}

              <View style={styles.seatRow}>
                <View style={styles.seatLabelGroup}>
                  <Feather
                    name="users"
                    size={16}
                    color={colors.mutedForeground}
                  />
                  <Text
                    style={[styles.seatLabel, { color: colors.foreground }]}
                  >
                    {passengerCount}{" "}
                    {passengerCount === 1 ? "passenger" : "passengers"}
                  </Text>
                </View>
                <View style={styles.seatStepper}>
                  <IconButton
                    icon="minus"
                    accessibilityLabel="Fewer passengers"
                    onPress={() => setPassengerCount((c) => Math.max(1, c - 1))}
                    disabled={passengerCount <= 1}
                    variant="tinted"
                    iconSize={20}
                  />
                  <Text
                    style={[styles.seatCount, { color: colors.foreground }]}
                    accessibilityLiveRegion="polite"
                  >
                    {passengerCount}
                  </Text>
                  <IconButton
                    icon="plus"
                    accessibilityLabel="More passengers"
                    onPress={() =>
                      setPassengerCount((c) => Math.min(15, c + 1))
                    }
                    disabled={passengerCount >= 15}
                    variant="tinted"
                    iconSize={20}
                  />
                </View>
              </View>

              {bothSet && (
                <>
                  <View style={styles.estimateRow}>
                    <Text
                      style={[
                        styles.estimateLabel,
                        { color: colors.foreground },
                      ]}
                    >
                      Fare estimate
                    </Text>
                    <Text
                      style={[
                        styles.estimateValue,
                        { color: colors.foreground },
                      ]}
                    >
                      {farePreviewing
                        ? "Calculating..."
                        : estimatedFare != null
                          ? `₱${estimatedFare}`
                          : "Route unavailable"}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.safetyCard,
                      { backgroundColor: colors.secondary },
                    ]}
                  >
                    <View
                      style={[
                        styles.safetyIcon,
                        { backgroundColor: colors.primary },
                      ]}
                    >
                      <Feather name="shield" size={18} color={colors.primaryForeground} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text
                        style={[
                          styles.safetyTitle,
                          { color: colors.primaryStrong },
                        ]}
                      >
                        Your safety matters
                      </Text>
                      <Text
                        style={[
                          styles.safetySub,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        Verified drivers · Live trip tracking · Emergency
                        support
                      </Text>
                    </View>
                  </View>
                </>
              )}

              <Button
                title={
                  estimatedFare != null
                    ? `Book a ride  ·  ₱${estimatedFare}`
                    : "Select your route"
                }
                onPress={handleBook}
                loading={createTrip.isPending || farePreviewing}
                // Final review C minor 6 (Task 42): not while the location
                // is reloading after the gate clears.
                disabled={!bothSet || estimatedFare == null || locLoading}
                icon={
                  <Feather
                    name="navigation"
                    size={18}
                    color={colors.primaryForeground}
                  />
                }
                style={{ marginTop: 14 }}
              />
            </>
          )}
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: {
    position: "absolute",
    left: 16,
    right: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  iconBtn: {
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  countPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    minHeight: 48,
    borderRadius: 24,
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  countDot: { width: 8, height: 8, borderRadius: 4 },
  countText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  overlayStack: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "center",
    gap: 8,
  },
  tapHint: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    minHeight: 38,
    borderRadius: 19,
    maxWidth: "100%",
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  tapHintText: { fontSize: 13, lineHeight: 18, fontFamily: "Inter_600SemiBold", flexShrink: 1 },
  permBanner: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 10,
    borderRadius: 14,
    borderWidth: 1.5,
    elevation: 3,
  },
  permText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    flex: 1,
    lineHeight: 18,
  },
  retryBtn: {
    minHeight: 48,
    minWidth: 56,
    alignItems: "center",
    justifyContent: "center",
  },
  locating: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: 36,
    borderRadius: 18,
    elevation: 3,
  },
  locatingText: { fontSize: 13, lineHeight: 18, fontFamily: "Inter_500Medium" },
  sheetWrap: { position: "absolute", left: 0, right: 0, bottom: 0 },
  sheet: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: 20,
    paddingTop: 10,
    elevation: 12,
    shadowColor: "#000",
    shadowOpacity: 0.15,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -4 },
  },
  grabberHit: { alignItems: "stretch", minHeight: MIN_TARGET },
  grabber: {
    width: 40,
    height: 5,
    borderRadius: 3,
    alignSelf: "center",
    marginBottom: 10,
    opacity: 0.6,
  },
  sheetHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  sheetTitle: { ...type.headline, flex: 1 },
  pilotNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 10,
  },
  terminalNote: {
    fontFamily: "Inter_500Medium",
    fontSize: 13,
    lineHeight: 18,
    marginTop: 8,
  },
  approxCard: {
    marginTop: 10,
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  approxRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  approxText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: "Inter_600SemiBold",
  },
  approxActions: { flexDirection: "row", gap: 8 },
  approxBtn: {
    flex: 1,
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  approxBtnText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    textAlign: "center",
  },
  pilotNoticeText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: "Inter_600SemiBold",
  },
  inputWrapper: { flexDirection: "row", marginTop: 4 },
  dotLine: { alignItems: "center", marginRight: 12, marginTop: 18 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  line: { width: 2, flex: 1, marginVertical: 4, minHeight: 22 },
  square: { width: 12, height: 12, borderRadius: 2 },
  inputs: { flex: 1 },
  fieldRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: MIN_TARGET,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingLeft: 14,
    paddingRight: 6,
    gap: 6,
  },
  fieldInput: { flex: 1, fontFamily: "Inter_400Regular", fontSize: 16, minHeight: 46, paddingVertical: 8 },
  predictions: {
    marginTop: 8,
    borderWidth: 1,
    borderRadius: 10,
    overflow: "hidden",
  },
  predictionRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: MIN_TARGET + 4,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  predPrimary: { fontSize: 16, fontFamily: "Inter_500Medium" },
  predSecondary: { fontSize: 13, fontFamily: "Inter_400Regular", marginTop: 1 },
  seatRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 16,
  },
  seatLabelGroup: { flexDirection: "row", alignItems: "center", gap: 8 },
  seatLabel: { fontSize: 16, fontFamily: "Inter_500Medium" },
  seatStepper: { flexDirection: "row", alignItems: "center", gap: 8 },
  seatCount: {
    fontSize: 17,
    fontFamily: "Inter_700Bold",
    minWidth: 20,
    textAlign: "center",
  },
  chipRow: { flexDirection: "row", gap: 8, marginTop: 14 },
  chip: {
    flex: 1,
    alignSelf: "auto",
    justifyContent: "center",
    paddingHorizontal: 8,
    borderRadius: radius.md,
  },
  noMatchCard: {
    marginTop: 10,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 12,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  noMatchText: { flex: 1, fontSize: 14, fontFamily: "Inter_600SemiBold" },
  vehicleCard: {
    marginTop: 15,
    borderWidth: 1.5,
    borderRadius: radius.lg,
    padding: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  vehicleIcon: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  vehicleName: { fontSize: 16, lineHeight: 22, fontFamily: "Inter_700Bold" },
  vehicleSub: { fontSize: 13, lineHeight: 18, fontFamily: "Inter_400Regular", marginTop: 2 },
  selected: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  estimateRow: {
    marginTop: 15,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  estimateLabel: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  estimateValue: { fontSize: 24, lineHeight: 30, fontFamily: "Inter_700Bold" },
  safetyCard: {
    borderRadius: radius.md,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 10,
  },
  safetyIcon: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  safetyTitle: { fontSize: 14, lineHeight: 20, fontFamily: "Inter_700Bold" },
  safetySub: { fontSize: 13, lineHeight: 18, fontFamily: "Inter_400Regular", marginTop: 2 },
});
