import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  View,
  StyleSheet,
  TextInput,
  Alert,
  Pressable,
  ActivityIndicator,
  Keyboard,
  AppState,
  AccessibilityInfo,
  ScrollView,
  useWindowDimensions,
} from "react-native";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { IconButton } from "@/components/ui/IconButton";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { MIN_TARGET, radius, spacing } from "@/constants/theme";
import { Feather } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter, useFocusEffect } from "expo-router";
import * as Location from "expo-location";
import {
  createTrip as sendCreateTrip,
  getNearbyDrivers,
  useGetNearbyDrivers,
  useCreateTrip,
  useListTerminals,
  useListTrips,
  getListTerminalsQueryKey,
  getListTripsQueryKey,
  previewTripFare,
  type GetNearbyDriversParams,
  type NearbyDriver,
  type TripFarePreviewResponse,
} from "@workspace/api-client-react";
import { keepPreviousData, useQueryClient } from "@tanstack/react-query";
import { useLocation, type LocationState } from "@/hooks/useLocation";
import { isForegroundAppState } from "@/lib/screen-visibility";
import { ActiveRideCards } from "@/components/ActiveRideCard";
import { DriverNoteField } from "@/components/DriverNoteField";
import { TrikeLocationGate } from "@/components/TrikeLocationGate";
import { CtrikeDriverPopup } from "@/components/CtrikeDriverPopup";
import {
  CTRIKE_NEARBY_RADIUS_KM,
  CTRIKE_POLL_MS,
  ctrikeNearbyLabel,
  ctrikePopupView,
  nearbyCountKnown,
} from "@/lib/ctrike-view";
import {
  LOCATION_RECHECK_MS,
  trikeLocationView,
  type TrikeLocationView,
} from "@/lib/location-gate";
import {
  PRICING_UNAVAILABLE_MESSAGE,
  ROUTE_UNAVAILABLE,
  activeTripIdOf,
  bookErrorMessage,
  fareMayWorkLater,
  farePreviewErrorMessage,
} from "@/lib/booking-errors";
import { mapTap, showPriceEnd, typedIn } from "@/lib/booking-panel";
import { driverNote, useDriverNote } from "@/lib/driver-note-store";
import { RouteMap } from "@/components/RouteMap";
import { ctrikeVehiclePins, withSelected, type TerminalPin } from "@/lib/map-pins";
import {
  bookButtonTitle,
  FARE_MAX_AGE_MS,
  fareChangedMessage,
  fareView,
  fareWentUp,
  loadingFareView,
  shownFare,
} from "@/lib/fare-view";
import { GONE_AFTER } from "@/lib/home-popup";
import { sheetMaxHeight, tripSheetMaxHeight } from "@/lib/home-view";
import { limited, LIVE_STALE_MS, LIVE_TIMEOUT_MS } from "@/lib/live-map";
import {
  ANSWER_TIMEOUT_MS,
  answerWithin,
  gotNoReply,
  isDeviceDisconnected,
  isDeviceOffline,
  mayHaveWorked,
  NO_ANSWER_BOOK,
  NO_ANSWER_TITLE,
} from "@/lib/offline-errors";
import { bookedAddress, cleanAddress, LOCATING, placeLabel, searchNote } from "@/lib/place-label";
import { noteToFillIn, parseBookingStart, parseRebookParams } from "@/lib/rebook";
import { within } from "@/lib/session-core";
import {
  mayApplyTerminalDefault,
  nearestTerminalForPickup,
  terminalAccessibilityLabel,
  terminalBadge,
  terminalPickupNote,
  type TerminalLike,
} from "@/lib/terminal-pickup";
import {
  APPROXIMATE_LOCATION_COPY,
  createLookups,
  isOldFix,
  needsPinConfirm,
  nextPickupPlace,
  pickupAccuracyForRequest,
  pickupIsOld,
  pickupSourceFor,
  pickupTakenAgain,
  shouldFollowGpsFix,
  type PickupOrigin,
  type PickupPlace,
  type PointField,
} from "@/lib/pickup-precision";
import {
  searchPlaces,
  getPlaceDetails,
  newPlacesSessionToken,
  type PlacePrediction,
  type PlaceSearchResult,
} from "@/lib/places";
import * as Haptics from "expo-haptics";

type LatLng = { latitude: number; longitude: number };
type SelectMode = PointField;

/** How often the age of the fare is looked at while the screen is in front. */
const FARE_CHECK_MS = 10_000;
/** Android opens no keyboard for a field that is still sliding in. */
const FOCUS_DELAY_MS = 400;
/** The back button and the count stay in view while typing. */
const TOP_BARS_HEIGHT = 68;

/** The name of a tapped spot, from the phone's own free geocoder. */
async function labelForCoord(coord: LatLng): Promise<string> {
  const places = await Location.reverseGeocodeAsync(coord).catch(() => []);
  return placeLabel(places[0] ?? null);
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
      // In front on focus; then tracked from the change events, not from the
      // app's current state, which can be stale (see the nearby poll below).
      let inFront = true;
      void recheck();
      const sub = AppState.addEventListener("change", (state) => {
        inFront = isForegroundAppState(state);
        if (state === "active") void recheck();
      });
      const timer = setInterval(() => {
        if (inFront) void recheck();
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
        "Location is on. You can book a c-trike.",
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

/**
 * The part of the panel that scrolls. `card`: the price card is in it.
 * `priceFor`: the two places that have an answer, `fare`: it is a price.
 */
function PanelList({
  card,
  priceFor,
  fare,
  children,
}: {
  card: boolean;
  priceFor: string | null;
  fare: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<ScrollView>(null);
  const [end] = useState(() => showPriceEnd(() => ref.current?.scrollToEnd({ animated: true })));
  useEffect(() => end.price(priceFor, fare), [end, priceFor, fare]);
  return (
    <ScrollView
      ref={ref}
      style={styles.sheetScroll}
      contentContainerStyle={styles.list}
      keyboardShouldPersistTaps="handled"
      bounces={false}
      onScrollBeginDrag={card ? end.moved : undefined}
      onScrollEndDrag={end.letGo}
      onMomentumScrollEnd={end.still}
      onContentSizeChange={end.resized}
      onLayout={end.resized}
    >
      {children}
    </ScrollView>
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
  // The map frames the route between the bars on top and the booking sheet.
  const [topBarsBottom, setTopBarsBottom] = useState(0);
  const [sheetHeight, setSheetHeight] = useState(0);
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
  // Which point the next map tap sets, unless only the other one is missing
  // (mapTap). Never null — the map should always respond to a tap. Defaults
  // to dropoff (the thing people adjust most).
  const [chosenMode, setSelectMode] = useState<SelectMode>("dropoff");
  const [geocoding, setGeocoding] = useState(false);
  const [passengerCount, setPassengerCount] = useState(1);
  const [farePreview, setFarePreview] = useState<TripFarePreviewResponse | null>(null);
  const [farePreviewing, setFarePreviewing] = useState(false);
  // The two places of the last answer, a fare or a reason why there is none.
  const [answeredFor, setAnsweredFor] = useState<string | null>(null);
  // Why the last fare preview failed, in the passenger's words (too close,
  // outside the area, pricing down, offline); null = "Route unavailable".
  const [farePreviewError, setFarePreviewError] = useState<string | null>(null);
  // That failure may pass: the main button then asks again.
  const [fareMayRetry, setFareMayRetry] = useState(false);
  // When the last answer came, and when it was last asked for.
  const fareAtRef = useRef(0);
  const fareAskedAtRef = useRef(0);
  const fareAbortRef = useRef<AbortController | null>(null);
  // An old fare is asked again after Book was tapped. A changed point or
  // leaving the screen ends that check (a new number), and books nothing.
  const bookCheckRef = useRef(0);
  const [checkingFare, setCheckingFare] = useState(false);
  const dropBookCheck = useCallback(() => {
    bookCheckRef.current++;
    setCheckingFare(false);
  }, []);
  // The higher fare that such a check found; the passenger taps Book again.
  const [fareChangedTo, setFareChangedTo] = useState<number | null>(null);
  // The last booking came back `requested` with no driver. Only a hint for
  // the no-match notice; it never books anything by itself.
  const [unmatched, setUnmatched] = useState(false);
  // Collapse the booking sheet to a slim peek bar so the map is actually
  // tappable on small screens (Grab-style).
  const [sheetCollapsed, setSheetCollapsed] = useState(false);
  // The c-trike whose pop-up is open: a snapshot taken at the tap, not
  // refreshed by later polls (the booking is not sent to this driver). Only
  // its price is read from the latest list.
  const [popupDriver, setPopupDriver] = useState<
    (NearbyDriver & { minimumFare?: number | null }) | null
  >(null);
  // How many lists in a row came without that c-trike.
  const [popupMissed, setPopupMissed] = useState(0);

  // The field typed in last; stays set when only the keyboard closes.
  const [searchField, setSearchField] = useState<SelectMode | null>(null);
  const [focusedField, setFocusedField] = useState<SelectMode | "note" | null>(null);
  const [searchResult, setSearchResult] = useState<
    (PlaceSearchResult & { field: SelectMode; text: string }) | null
  >(null);
  const dropoffInputRef = useRef<TextInput>(null);
  // Names and positions that arrive after the field changed again are dropped.
  const [lookups] = useState(createLookups);
  const sessionTokenRef = useRef<string>(newPlacesSessionToken());
  const bookingRequestIdRef = useRef<string | null>(null);

  // Terminals. Fetched live on every mount and refreshed while the screen is
  // open; /terminals is not in the persist allowlist, and the default below
  // only trusts a list fetched since this screen mounted (rule 16).
  const mountedAtRef = useRef(Date.now());
  const pinTouchedRef = useRef(false);
  const terminalDefaultDoneRef = useRef(false);
  // Latched when Book is tapped: the pickup is then committed, until it is
  // taken again (a return to the screen, the next booking).
  const bookingStartedRef = useRef(false);
  // Latched once a destination has been chosen, for this booking (the preview
  // and dropoff state flip on every route change).
  const destinationChosenRef = useRef(false);
  // The note for the driver as it is in the field now.
  const noteRef = useRef("");
  const createTrip = useCreateTrip({
    mutation: {
      mutationFn: ({ data }) => answerWithin(sendCreateTrip(data), ANSWER_TIMEOUT_MS),
      // Also when the passenger has left this page by then.
      onSuccess: ({ trip }) => driverNote.save(trip, noteRef.current),
    },
  });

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
  const gpsPickupKeyRef = useRef("");
  // The destination came from Home, or the passenger asked for their own
  // position: the pickup may then still move off an approximate fix.
  const settlePickupRef = useRef(false);
  // Fixes up to this moment are too old to become the pickup.
  const tooOldFixRef = useRef(0);
  // When the fix behind a gps or terminal pickup was measured.
  const pickupFixAtRef = useRef<number | null>(null);

  // Seed the pickup from the device fix, and keep it on the best fix while
  // the GPS settles (up to 10 s) - but only while it is still the device fix:
  // never after the passenger touched the pin, never over the terminal
  // default, never once the booking is committed.
  useEffect(() => {
    if (isFallback || (fixedAtMs ?? Infinity) <= tooOldFixRef.current) return;
    if (
      !shouldFollowGpsFix({
        origin: pickupOriginRef.current,
        pinTouched: pinTouchedRef.current,
        committed:
          bookingStartedRef.current ||
          createTrip.isPending ||
          (destinationChosenRef.current &&
            !(
              settlePickupRef.current &&
              needsPinConfirm({ origin: "gps", accuracyM: pickupFixAccuracyM, confirmed: false })
            )),
      })
    )
      return;
    const key = `${lat},${lon},${accuracyM}`;
    if (pickupOriginRef.current === "gps" && gpsPickupKeyRef.current === key)
      return;
    // The name in the field is of the pickup from before.
    const firstOfNew = gpsPickupKeyRef.current === "";
    gpsPickupKeyRef.current = key;
    pickupFixAtRef.current = fixedAtMs;
    const coord = { latitude: lat, longitude: lon };
    setPickupCoord(coord);
    setPickupOrigin("gps");
    setPickupFixAccuracyM(accuracyM);
    const isLatest = lookups.start("pickup");
    setPickupLabel((label) => (firstOfNew ? LOCATING : label || LOCATING));
    void labelForCoord(coord).then((label) => {
      // A later fix, a pin move or typed text wins over this name.
      if (isLatest()) setPickupLabel(label);
    });
    // pickupOrigin: "Use my current location" (origin null) seeds at once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lon, accuracyM, fixedAtMs, isFallback, pickupOrigin]);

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
          (destinationChosenRef.current && !settlePickupRef.current),
      })
    )
      return;
    if (isFallback || locLoading || (fixedAtMs ?? Infinity) <= tooOldFixRef.current) return;
    const match = nearestTerminalForPickup(
      terminalData,
      { lat, lon, accuracyM, fixedAtMs },
      { nowMs: Date.now(), terminalsFetchedAtMs },
    );
    if (!match) return;
    terminalDefaultDoneRef.current = true;
    pickupFixAtRef.current = fixedAtMs;
    const coord = {
      latitude: match.terminal.lat,
      longitude: match.terminal.lon,
    };
    lookups.start("pickup");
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

  // Back at another place (backRef), the map shows the pickup there like a
  // first one, also when the passenger moved the map before that. Who moves it
  // once there is a new position looks at something: the map stays there when
  // only a better position tells that it is another place.
  const [pickupPlace, setPickupPlace] = useState<PickupPlace>({ no: 0, before: null });
  useEffect(
    () => setPickupPlace((place) => nextPickupPlace(place, pickupCoord, pickupFixAccuracyM)),
    [pickupCoord, pickupFixAccuracyM],
  );
  const onMapTouch = () => {
    if (pickupFixAccuracyM !== null) setPickupPlace((place) => (place.before ? { ...place, before: null } : place));
  };
  /** How many times the page asked whether the pin is right. */
  const [pinAsked, setPinAsked] = useState(0);

  // Nearby c-trikes. The count refreshes every CTRIKE_POLL_MS (15 s) while
  // this screen is focused and the app is in front, and at once on return to
  // the screen or the app. Its own timer (as the location re-check above), so
  // it never depends on React Query's interval or focus state, which left the
  // count stale on a phone (2026-12-23).
  // Around the pickup, once there is one: with the road length of the trip
  // the server also says what each driver would cost from there.
  const nearLat = pickupCoord?.latitude ?? lat;
  const nearLon = pickupCoord?.longitude ?? lon;
  const tripKm = farePreview?.tripKm;
  const nearbyAsk: GetNearbyDriversParams = {
    lat: nearLat,
    lon: nearLon,
    radius: CTRIKE_NEARBY_RADIUS_KM,
    vehicleClass: "ctrike",
    ...(tripKm === undefined ? {} : { tripKm, passengerCount }),
  };
  const {
    data: nearbyData,
    isPlaceholderData: nearbyIsOld,
    dataUpdatedAt: nearbyUpdatedAt,
    isLoading: nearbyLoading,
    isError: nearbyError,
    refetch: refetchNearby,
  } = useGetNearbyDrivers(
    nearbyAsk,
    {
      query: {
        queryKey: ["nearby-drivers", nearLat, nearLon, "ctrike", tripKm ?? null, tripKm === undefined ? null : passengerCount],
        queryFn: ({ signal }) =>
          limited((s) => getNearbyDrivers(nearbyAsk, { signal: s }), LIVE_TIMEOUT_MS, signal),
        // The pins stay while the list for a new point or trip loads.
        placeholderData: keepPreviousData,
        // An answer kept from before the trip was priced would count as the list of now.
        gcTime: 0,
      },
    },
  );
  const refetchNearbyRef = useRef(refetchNearby);
  refetchNearbyRef.current = refetchNearby;
  const [nearbyNowMs, setNearbyNowMs] = useState(() => Date.now());
  useFocusEffect(
    useCallback(() => {
      // Joins a fetch already running (the first mount) instead of a second.
      const refresh = () => {
        setNearbyNowMs(Date.now());
        void refetchNearbyRef.current({ cancelRefetch: false });
      };
      // The screen just gained focus, so the app is on screen. Tracked from
      // the change events only: the app's current state can be stale on an
      // Android start (stuck at "background"), which would stop the poll.
      let inFront = true;
      refresh();
      const timer = setInterval(() => {
        if (inFront) refresh();
      }, CTRIKE_POLL_MS);
      const sub = AppState.addEventListener("change", (state) => {
        inFront = isForegroundAppState(state);
        if (state === "active") refresh();
      });
      return () => {
        clearInterval(timer);
        sub.remove();
      };
    }, []),
  );
  const availableCount = nearbyData?.drivers?.length ?? 0;
  /** Where and when the last list came. */
  const [countedAt, setCountedAt] = useState<{ lat: number; lon: number; ms: number } | null>(null);
  // As on Home: after half a minute without an answer nobody knows where the c-trikes are now.
  const nearbyListMs = nearbyIsOld ? (countedAt?.ms ?? 0) : nearbyUpdatedAt;
  const nearbyLate = nearbyNowMs - nearbyListMs >= LIVE_STALE_MS;
  useEffect(() => {
    if (!nearbyListMs) return;
    const timer = setTimeout(
      () => setNearbyNowMs(Date.now()),
      Math.max(0, nearbyListMs + LIVE_STALE_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [nearbyListMs]);
  // Only a list of this pickup that came can say that nobody is online: not one that failed, and none is asked offline.
  const nearbyKnown = !!nearbyData && !nearbyIsOld && !nearbyLate && !nearbyError && !isDeviceOffline();
  useEffect(() => {
    if (nearbyKnown) setCountedAt({ lat: nearLat, lon: nearLon, ms: nearbyUpdatedAt });
  }, [nearbyKnown, nearLat, nearLon, nearbyUpdatedAt]);
  // Without a position the list is of the middle of the province.
  const countKnown = nearbyCountKnown({
    place: pickupCoord || !isFallback ? { lat: nearLat, lon: nearLon } : null,
    known: nearbyKnown,
    asking: nearbyIsOld && !nearbyLate && !isDeviceOffline(),
    countedAt,
  });
  const noMatch = (countKnown && availableCount === 0) || unmatched;

  // A remembered "no match" belongs to the booking just made; drop it when the
  // screen regains focus (e.g. back from the trip screen).
  useFocusEffect(
    useCallback(() => {
      setUnmatched(false);
    }, []),
  );

  // A tapped c-trike opens its pop-up over the map; the sheet folds away.
  const onVehiclePress = useCallback(
    (id: string) => {
      const driver = nearbyData?.drivers?.find((d) => d.userId === id);
      if (!driver) return;
      Haptics.selectionAsync();
      Keyboard.dismiss();
      setPopupDriver({ ...driver, minimumFare: nearbyData?.minimumFare });
      setPopupMissed(0);
      setSheetCollapsed(true);
    },
    [nearbyData],
  );

  useEffect(() => {
    if (!popupDriver || !nearbyData || nearbyIsOld) return;
    const here = nearbyData.drivers.some((d) => d.userId === popupDriver.userId);
    setPopupMissed((n) => (here ? 0 : n + 1));
    // Once for each list that arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [popupDriver?.userId, nearbyUpdatedAt]);

  // Book from the pop-up: continue to the normal flow (pickup default,
  // destination, exact fare); matching picks the driver.
  const bookFromPopup = () => {
    setPopupDriver(null);
    setSheetCollapsed(false);
    setSelectMode("dropoff");
  };

  const applyPoint = useCallback(
    async (mode: SelectMode, coord: LatLng, presetLabel?: string) => {
      Haptics.selectionAsync();
      Keyboard.dismiss();
      // Setting a point moves on from a tapped c-trike: its pop-up would
      // otherwise stay over the sheet with a second Book button.
      setPopupDriver(null);
      setSearchResult(null);
      setSearchField(null);
      const isLatest = lookups.start(mode);
      const setLabel = mode === "pickup" ? setPickupLabel : setDropoffLabel;
      if (mode === "pickup") {
        // A drag, tap or search result: the passenger placed the pin.
        pinTouchedRef.current = true;
        setPickupOrigin("manual");
        setPickupCoord(coord);
      } else {
        destinationChosenRef.current = true;
        setDropoffCoord(coord);
      }
      // After a pickup tap, switch back to dropoff (the common next step);
      // after a dropoff tap, STAY on dropoff so repeat taps keep adjusting it
      // instead of being silently ignored.
      setSelectMode("dropoff");
      const name = cleanAddress(presetLabel);
      setLabel(name || LOCATING);
      if (name) return;
      setGeocoding(true);
      const label = await labelForCoord(coord);
      setGeocoding(false);
      if (isLatest()) setLabel(label);
    },
    [lookups, setPickupOrigin],
  );

  // Empties a point at once: nothing may be booked to a place that is no
  // longer the one in the field.
  const dropPoint = useCallback(
    (field: SelectMode, text: string) => {
      lookups.start(field);
      if (field === "pickup") {
        pinTouchedRef.current = true;
        setPickupOrigin("cleared");
        setPickupCoord(null);
        setPickupLabel(text);
      } else {
        setDropoffCoord(null);
        setDropoffLabel(text);
      }
      setFarePreview(null);
      bookingRequestIdRef.current = null;
    },
    [lookups, setPickupOrigin],
  );

  // "Book again" from a trip that found no c-trike (lib/rebook): fill in the
  // same pickup, drop-off and passengers, once per tap. The pickup counts as
  // placed by the passenger, so neither the GPS fix nor the terminal default
  // moves it.
  const rebook = parseRebookParams(useLocalSearchParams());
  const appliedRebookRef = useRef<string | null>(null);
  // How the driver finds the passenger: what they typed for this booking, or
  // the note of the ride that is booked again.
  const [typedNote, setTypedNote] = useState<string | null>(null);
  const savedNote = useDriverNote();
  const noteText = typedNote ?? noteToFillIn(savedNote, rebook, pickupCoord);
  noteRef.current = noteText;
  useEffect(() => {
    if (!rebook || appliedRebookRef.current === rebook.key) return;
    appliedRebookRef.current = rebook.key;
    pinTouchedRef.current = true;
    terminalDefaultDoneRef.current = true;
    destinationChosenRef.current = true;
    lookups.start("pickup");
    lookups.start("dropoff");
    setPopupDriver(null);
    setSearchResult(null);
    setSearchField(null);
    // No pickup: the last one was wrong, so the passenger sets it again.
    setPickupOrigin(rebook.pickup ? "manual" : "cleared");
    setPickupCoord(
      rebook.pickup && {
        latitude: rebook.pickup.latitude,
        longitude: rebook.pickup.longitude,
      },
    );
    setPickupLabel(rebook.pickup?.label ?? "");
    setDropoffCoord({
      latitude: rebook.dropoff.latitude,
      longitude: rebook.dropoff.longitude,
    });
    setDropoffLabel(rebook.dropoff.label);
    setPassengerCount(rebook.passengerCount);
    setTypedNote(null);
    setSelectMode(rebook.pickup ? "dropoff" : "pickup");
    setSheetCollapsed(false);
    setUnmatched(false);
    // rebook.key changes once per "Book again" tap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rebook?.key]);

  // "Where to?" and "Go here by c-trike" on Home, once per tap.
  const start = parseBookingStart(useLocalSearchParams());
  const appliedStartRef = useRef<string | null>(null);
  useEffect(() => {
    if (!start?.destination || appliedStartRef.current === start.key) return;
    appliedStartRef.current = start.key;
    settlePickupRef.current = true;
    void applyPoint("dropoff", start.destination, start.destination.label ?? undefined);
    // start.key changes once per tap on Home.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start?.key]);
  const locationGated =
    locationView === "no_permission" || locationView === "services_off";
  const focusDropoff = start?.focusDropoff === true && !locationGated && locationView !== "checking";
  const focusedStartRef = useRef(false);
  useEffect(() => {
    if (!focusDropoff || focusedStartRef.current) return;
    const timer = setTimeout(() => {
      focusedStartRef.current = true;
      dropoffInputRef.current?.focus();
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(timer);
  }, [focusDropoff]);

  // Typing another place drops the old point at once.
  const runSearch = (field: SelectMode, text: string) => {
    if (text === (field === "pickup" ? pickupLabel : dropoffLabel)) return;
    setSearchField(field);
    dropPoint(field, text);
  };

  // Searches while the field has text but no point.
  const searchText = searchField === "pickup" ? pickupLabel : dropoffLabel;
  const canSearch =
    searchField !== null &&
    !(searchField === "pickup" ? pickupCoord : dropoffCoord) &&
    searchText.trim().length >= 2;
  useEffect(() => {
    if (!canSearch || !searchField) {
      setSearchResult(null);
      return;
    }
    let latest = true;
    const handle = setTimeout(async () => {
      const result = await within(
        searchPlaces(searchText, sessionTokenRef.current),
        ANSWER_TIMEOUT_MS,
        { predictions: [], unavailable: true },
      );
      // Typed again since: a newer search is on its way.
      if (latest) setSearchResult({ ...result, field: searchField, text: searchText });
    }, 350);
    return () => {
      latest = false;
      clearTimeout(handle);
    };
  }, [canSearch, searchField, searchText]);
  const shownSearch = canSearch && searchResult?.field === searchField ? searchResult : null;
  const searching = canSearch && shownSearch?.text !== searchText;
  const predictions = shownSearch?.predictions ?? [];
  const noResultNote = searching ? null : searchNote(shownSearch);

  const pickPrediction = useCallback(
    async (field: SelectMode, pred: PlacePrediction) => {
      Haptics.selectionAsync();
      const isLatest = lookups.start(field);
      setSearchResult(null);
      setSearchField(null);
      Keyboard.dismiss();
      (field === "pickup" ? setPickupLabel : setDropoffLabel)(pred.primary);
      setGeocoding(true);
      const details = await within(
        getPlaceDetails(pred.placeId, sessionTokenRef.current),
        ANSWER_TIMEOUT_MS,
        null,
      );
      sessionTokenRef.current = newPlacesSessionToken();
      setGeocoding(false);
      // Typed, tapped or cleared since: that wins.
      if (!isLatest()) return;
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
        `${pred.primary}, ${details.address ?? ""}`,
      );
    },
    [applyPoint, lookups],
  );

  // The passenger's own position as the pickup, also after they typed or
  // moved the pin. An old position, or one from before a booking, is taken
  // again first.
  const useMyLocation = () => {
    Haptics.selectionAsync();
    Keyboard.dismiss();
    lookups.start("pickup");
    pinTouchedRef.current = false;
    terminalDefaultDoneRef.current = true;
    settlePickupRef.current = true;
    bookingStartedRef.current = false;
    gpsPickupKeyRef.current = "";
    pickupFixAtRef.current = null;
    setSearchField(null);
    setPickupCoord(null);
    setPickupLabel("");
    setPickupFixAccuracyM(null);
    setPickupOrigin(null);
    setSelectMode("dropoff");
    if (!isOldFix(fixedAtMs, Date.now()) && (fixedAtMs ?? Infinity) > tooOldFixRef.current) return;
    tooOldFixRef.current = fixedAtMs ?? 0;
    if (!locLoading) void refresh();
  };
  // The phone gave the same old position again: the row is shown once more.
  const noNewFix =
    pickupOrigin === null &&
    !locLoading &&
    !isFallback &&
    (fixedAtMs ?? Infinity) <= tooOldFixRef.current;
  const canUseMyLocation =
    noNewFix || (pickupOrigin === "gps" ? !locLoading && isOldFix(fixedAtMs, Date.now()) : pickupOrigin !== null);

  const { sets: selectMode, hint: tapHint } = mapTap({
    chosen: chosenMode,
    typed: searchField,
    pickup: !!pickupCoord,
    dropoff: !!dropoffCoord,
  });
  // Map taps: POI taps arrive with the place's own name as `label`;
  // blank-map taps get reverse-geocoded.
  const handleMapPress = (coord: LatLng, label?: string) => void applyPoint(selectMode, coord, label);

  // The booking is made: the next one starts like a new screen. A pickup
  // placed by hand goes too, after a ride it is just as old.
  const forgetPickup = () => {
    lookups.start("pickup");
    bookingStartedRef.current = false;
    destinationChosenRef.current = false;
    settlePickupRef.current = false;
    terminalDefaultDoneRef.current = false;
    pinTouchedRef.current = false;
    missedBackRef.current = null;
    gpsPickupKeyRef.current = "";
    pickupFixAtRef.current = null;
    // Until the passenger is back on this screen, no position is the next pickup.
    tooOldFixRef.current = Infinity;
    setPickupCoord(null);
    setPickupLabel("");
    setPickupFixAccuracyM(null);
    setConfirmedPinKey(null);
    setPickupOrigin(null);
    setTypedNote(null);
  };

  // The confirm belongs to one pin position; moving the pin clears it.
  const pinKey = pickupCoord
    ? `${pickupCoord.latitude},${pickupCoord.longitude}`
    : null;
  const pinConfirmed = pinKey !== null && confirmedPinKey === pinKey;

  // Back on this screen or in the app after `awayMs`: a position from before
  // is taken again. The pin stays until the new one is there, so nothing is
  // lost without a position, but Book then asks whether it is right.
  const missedBackRef = useRef<number | null>(null);
  const backRef = useRef<(awayMs: number) => void>(() => {});
  backRef.current = (awayMs) => {
    // Looked at again when the booking failed (below).
    if (createTrip.isPending || checkingFare) {
      missedBackRef.current = awayMs;
      return;
    }
    missedBackRef.current = null;
    const origin = pickupOriginRef.current;
    if (
      !pickupIsOld({
        origin,
        confirmed: pinTouchedRef.current,
        fixAtMs: pickupFixAtRef.current,
        awayMs,
        nowMs: Date.now(),
      })
    )
      return;
    if (origin !== null) {
      if (origin === "terminal") {
        terminalDefaultDoneRef.current = false;
        setPickupOrigin("gps");
      }
      bookingStartedRef.current = false;
      pinTouchedRef.current = false;
      settlePickupRef.current = true;
      gpsPickupKeyRef.current = "";
      setPickupFixAccuracyM(null);
      setConfirmedPinKey(null);
      const last = { pickup: pickupCoord, accuracyM: pickupFixAccuracyM, confirmed: pinConfirmed };
      setPickupPlace((place) => pickupTakenAgain(place, last));
    }
    tooOldFixRef.current = fixedAtMs ?? 0;
    // Location off, or not found: the gate and the Retry notice are there.
    if (locationView === "ok" && !locLoading) void refresh();
  };
  const leftAtRef = useRef(0);
  useFocusEffect(
    useCallback(() => {
      backRef.current(Date.now() - leftAtRef.current);
      let inFront = true;
      const sub = AppState.addEventListener("change", (state) => {
        if (state === "active") {
          if (!inFront) backRef.current(Date.now() - leftAtRef.current);
          inFront = true;
        } else if (inFront) {
          inFront = false;
          leftAtRef.current = Date.now();
        }
      });
      return () => {
        sub.remove();
        if (inFront) leftAtRef.current = Date.now();
      };
    }, []),
  );
  useEffect(() => {
    if (createTrip.isPending || checkingFare || missedBackRef.current === null) return;
    backRef.current(missedBackRef.current);
  }, [createTrip.isPending, checkingFare]);

  // Part 24: a pickup on an approximate (> 50 m) fix needs a pin confirm.
  const pinConfirmNeeded = needsPinConfirm({
    origin: pickupOrigin,
    accuracyM: pickupFixAccuracyM,
    confirmed: pinConfirmed,
  });
  // Who is asked about the pin must see it. A rough position does not take a
  // map the passenger moved, so the pin can be far outside of what it shows.
  const showPin = () => setPinAsked((times) => times + 1);
  const adjustPin = () => {
    showPin();
    setSelectMode("pickup");
    setSheetCollapsed(true);
  };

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
    // The button is off without a fare.
    if (!farePreview) return;
    if (pinConfirmNeeded) {
      // Part 24: an approximate fix must not silently become the pickup.
      // Freeze the pin while the passenger decides, so a later GPS fix can
      // never move it away from what they are confirming (review M3).
      pinTouchedRef.current = true;
      const key = pinKey;
      showPin();
      Alert.alert("Confirm your pickup spot", `${APPROXIMATE_LOCATION_COPY}.`, [
        { text: "Adjust pin", style: "cancel", onPress: adjustPin },
        {
          text: "Pickup spot is correct",
          onPress: () => {
            // Away for longer meanwhile: the pickup is taken again (backRef).
            if (!pinTouchedRef.current) return;
            setConfirmedPinKey(key);
            setSelectMode("dropoff");
            void submitBooking(pickupCoord, dropoffCoord, farePreview);
          },
        },
      ]);
      return;
    }
    void submitBooking(pickupCoord, dropoffCoord, farePreview);
  };

  const requestFare = (pickupAt: LatLng, dropoffAt: LatLng, signal?: AbortSignal) =>
    answerWithin(
      previewTripFare(
        {
          pickupLat: pickupAt.latitude,
          pickupLon: pickupAt.longitude,
          dropoffLat: dropoffAt.latitude,
          dropoffLon: dropoffAt.longitude,
          passengerCount,
          vehicleClass: "ctrike",
        },
        { signal },
      ),
      ANSWER_TIMEOUT_MS,
    );

  const farePreviewRef = useRef(farePreview);
  farePreviewRef.current = farePreview;

  // `shown` is the fare that was on the button when it was tapped. Nothing is
  // booked at a higher price than that.
  const submitBooking = async (
    pickupAt: LatLng,
    dropoffAt: LatLng,
    shown: TripFarePreviewResponse,
  ) => {
    // Single flight (rule 7): one booking request at a time.
    if (createTrip.isPending || checkingFare) return;
    const check = ++bookCheckRef.current;
    // A refresh that is on its way must not change the button now.
    fareAbortRef.current?.abort();
    setFareChangedTo(null);
    // The fare can refresh while the pickup question is open.
    const onButton = farePreviewRef.current;
    if (onButton && fareWentUp(shown, onButton)) {
      setFareChangedTo(onButton.fareAmount);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      return;
    }
    if (Date.now() - fareAtRef.current > FARE_MAX_AGE_MS) {
      setCheckingFare(true);
      try {
        const fresh = await requestFare(pickupAt, dropoffAt);
        if (check !== bookCheckRef.current) return;
        fareAtRef.current = Date.now();
        fareAskedAtRef.current = Date.now();
        if (fareWentUp(shown, fresh)) {
          setFarePreview(fresh);
          setFareChangedTo(fresh.fareAmount);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          return;
        }
      } catch (error: unknown) {
        if (check !== bookCheckRef.current) return;
        if (gotNoReply(error) && unansweredRef.current.size > 0) {
          tellNoAnswer();
          return;
        }
        Alert.alert(
          "Booking failed",
          farePreviewErrorMessage(error) ?? PRICING_UNAVAILABLE_MESSAGE,
        );
        return;
      } finally {
        if (check === bookCheckRef.current) setCheckingFare(false);
      }
    }
    sendBooking(pickupAt, dropoffAt, shown);
  };

  /** A Book had no answer: that ride may be booked, or show here already. */
  const tellNoAnswer = () => {
    const made = queryClient
      .getQueryData<typeof tripList>(getListTripsQueryKey({ limit: 5 }))
      ?.trips.some((trip) => unansweredRef.current.has(trip.clientRequestId ?? "") && trip.status !== "cancelled");
    if (!made) Alert.alert(NO_ANSWER_TITLE, NO_ANSWER_BOOK);
  };

  const sendBooking = (
    pickupAt: LatLng,
    dropoffAt: LatLng,
    shown: TripFarePreviewResponse,
  ) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    bookingStartedRef.current = true;

    const clientRequestId = (bookingRequestIdRef.current ??=
      `booking-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    sentNotesRef.current.set(clientRequestId, noteRef.current);
    const wasDisconnected = isDeviceDisconnected();
    createTrip.mutate(
      {
        data: {
          pickupAddress: bookedAddress(pickupLabel),
          dropoffAddress: bookedAddress(dropoffLabel),
          pickupLat: pickupAt.latitude,
          pickupLon: pickupAt.longitude,
          dropoffLat: dropoffAt.latitude,
          dropoffLon: dropoffAt.longitude,
          passengerCount,
          vehicleClass: "ctrike",
          clientRequestId,
          ...shownFare(shown),
          // This app asks when a driver from farther away raises the fare
          // (FareConfirmPrompt); an older server ignores it.
          canConfirmFare: true,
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
          unansweredRef.current.clear();
          queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
          setUnmatched(res.trip.status === "requested" && !res.trip.driverId);
          dropPoint("dropoff", "");
          forgetPickup();
          setPassengerCount(1);
          setSelectMode("dropoff");
          router.push(`/trip/${res.trip.id}`);
        },
        onError: (error: unknown) => {
          // Without an answer the ride may be booked all the same: it then
          // shows on this screen.
          if (mayHaveWorked(error, wasDisconnected)) unansweredRef.current.set(clientRequestId, routeKey);
          // The server first looks for this same request: it made no ride.
          if ((error as { status?: unknown } | null)?.status === 503) unansweredRef.current.delete(clientRequestId);
          queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
          const activeTripId = activeTripIdOf(error);
          if (activeTripId !== null) {
            Alert.alert("Active booking", "You already have a ride in progress.", [
              { text: "Open trip", onPress: () => router.push(`/trip/${activeTripId}`) },
            ]);
            return;
          }
          if (gotNoReply(error) && unansweredRef.current.size > 0) {
            tellNoAnswer();
            return;
          }
          Alert.alert("Booking failed", bookErrorMessage(error));
        },
      },
    );
  };

  const bothSet = !!pickupCoord && !!dropoffCoord;
  const placesKey = `${pickupCoord?.latitude ?? ""},${pickupCoord?.longitude ?? ""}|${dropoffCoord?.latitude ?? ""},${dropoffCoord?.longitude ?? ""}`;
  const routeKey = `${placesKey}|${passengerCount}`;
  // The ride of a booking without an answer shows in the list that the ride
  // card asks for: that booking is made, so its places leave the fields.
  const unansweredRef = useRef(new Map<string, string>());
  // The note as it was when that booking was sent.
  const sentNotesRef = useRef(new Map<string, string>());
  const { data: tripList } = useListTrips(
    { limit: 5 },
    { query: { queryKey: getListTripsQueryKey({ limit: 5 }), enabled: false } },
  );
  useEffect(() => {
    const booked = tripList?.trips.find((trip) => unansweredRef.current.has(trip.clientRequestId ?? ""));
    if (!booked) return;
    const sentId = booked.clientRequestId ?? "";
    // It is over already, nobody took it: the places stay for a new booking.
    if (booked.status === "cancelled") {
      unansweredRef.current.delete(sentId);
      if (bookingRequestIdRef.current === sentId) bookingRequestIdRef.current = null;
      return;
    }
    const sentKey = unansweredRef.current.get(sentId);
    unansweredRef.current.clear();
    driverNote.save(booked, sentKey === routeKey ? noteText : (sentNotesRef.current.get(sentId) ?? ""));
    // Other places since then are the next booking.
    if (sentKey !== routeKey) return;
    dropPoint("dropoff", "");
    forgetPickup();
    backRef.current(0);
    setPassengerCount(1);
    setSelectMode("dropoff");
    // Once for each list, and when a booking failed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripList, createTrip.isPending]);
  // Asks for the fare. A failed refresh keeps the fare that is on the button:
  // it is asked again when it is old and Book is tapped.
  const loadFare = (pickupAt: LatLng, dropoffAt: LatLng) => {
    fareAbortRef.current?.abort();
    const controller = new AbortController();
    fareAbortRef.current = controller;
    fareAskedAtRef.current = Date.now();
    requestFare(pickupAt, dropoffAt, controller.signal)
      .then((fare) => {
        if (controller.signal.aborted) return;
        fareAtRef.current = Date.now();
        setFarePreview(fare);
        setFarePreviewError(null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setFarePreviewError(farePreviewErrorMessage(error));
        setFareMayRetry(fareMayWorkLater(error));
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        setFarePreviewing(false);
        setAnsweredFor(placesKey);
      });
  };
  useEffect(() => {
    setFarePreview(null);
    setFarePreviewError(null);
    setFareMayRetry(false);
    setFareChangedTo(null);
    setFarePreviewing(bothSet);
    if (!pickupCoord || !dropoffCoord) return;
    const timeout = setTimeout(() => loadFare(pickupCoord, dropoffCoord), 400);
    return () => {
      clearTimeout(timeout);
      fareAbortRef.current?.abort();
      dropBookCheck();
    };
    // routeKey represents every input that changes the preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);
  // The same two places can come back: they then wait for a new answer.
  useEffect(() => setAnsweredFor(null), [placesKey]);
  // Another place, count or price is another booking, not a repeat.
  useEffect(() => {
    bookingRequestIdRef.current = null;
  }, [routeKey, farePreview?.fareAmount, farePreview?.pickupLegKm]);
  const estimatedFare = farePreview?.fareAmount ?? null;
  const card = farePreview
    ? fareView(farePreview)
    : farePreviewing || answeredFor !== placesKey
      ? loadingFareView(countKnown ? availableCount : null)
      : null;
  const canRetryFare = bothSet && !farePreview && !farePreviewing && fareMayRetry;
  const retryFare = () => {
    if (!pickupCoord || !dropoffCoord) return;
    setFarePreviewing(true);
    loadFare(pickupCoord, dropoffCoord);
  };
  // The tapped driver's own price, for this pickup, trip and count.
  const popupFare = !bothSet
    ? null
    : farePreviewing || (tripKm !== undefined && (nearbyLoading || nearbyIsOld))
      ? "loading"
      : nearbyData?.drivers?.find((d) => d.userId === popupDriver?.userId)?.fareEstimate;

  const terminalPins: TerminalPin[] = (terminalData ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    latitude: t.lat,
    longitude: t.lon,
    waitingLabel: terminalBadge(t, "ctrike"),
    accessibilityLabel: terminalAccessibilityLabel(t, "ctrike"),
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
  const clearPoint = (mode: SelectMode) => {
    Haptics.selectionAsync();
    dropPoint(mode, "");
    setSelectMode(mode);
    setSheetCollapsed(false);
  };

  // While typing, the sheet keeps only the two fields and the results, or only
  // the note, so they fit above the keyboard.
  const { height: windowHeight } = useWindowDimensions();
  const keyboardHeight = useKeyboardState((state) => (state.isVisible ? state.height : 0));
  const typingIn = typedIn({
    keyboard: keyboardHeight > 0,
    searched: searchField,
    note: bothSet && focusedField === "note",
  });
  const maxHeight = typingIn
    ? sheetMaxHeight(windowHeight, insets.top + TOP_BARS_HEIGHT, keyboardHeight)
    : bothSet && !popupDriver
      ? tripSheetMaxHeight(windowHeight, topBarsBottom)
      : sheetMaxHeight(windowHeight, topBarsBottom, 0);
  const priceFor = bothSet && !typingIn && answeredFor === placesKey ? placesKey : null;
  // Room for the price card: no title once both places are set.
  const slim = bothSet && !sheetCollapsed;
  const refreshFareRef = useRef<(maxAgeMs: number) => void>(() => {});
  refreshFareRef.current = (maxAgeMs) => {
    if (!pickupCoord || !dropoffCoord || typingIn) return;
    if (farePreviewing || checkingFare || createTrip.isPending) return;
    if (Date.now() - fareAskedAtRef.current < maxAgeMs) return;
    loadFare(pickupCoord, dropoffCoord);
  };
  useFocusEffect(
    useCallback(() => {
      // Back on the screen: the drivers have moved, so ask at once. "In
      // front" follows the change events only, as the nearby poll does.
      let inFront = true;
      refreshFareRef.current(0);
      const timer = setInterval(() => {
        if (inFront) refreshFareRef.current(FARE_MAX_AGE_MS);
      }, FARE_CHECK_MS);
      const sub = AppState.addEventListener("change", (state) => {
        inFront = isForegroundAppState(state);
        if (state === "active") refreshFareRef.current(0);
      });
      return () => {
        clearInterval(timer);
        sub.remove();
        // Nothing is booked from a screen the passenger has left.
        dropBookCheck();
      };
    }, [dropBookCheck]),
  );
  // Text without a point: nothing was chosen from the list yet.
  const chooseNote = (field: SelectMode) => {
    const text = field === "pickup" ? pickupLabel : dropoffLabel;
    const point = field === "pickup" ? pickupCoord : dropoffCoord;
    if (!text.trim() || point || typingIn === field || geocoding) return null;
    // The search already says that there is nothing to choose.
    if (searchField === field && noResultNote) return null;
    return (
      <AppText variant="bodySm" tone="warning" accessibilityLiveRegion="polite" style={styles.fieldNote}>
        Choose a place from the list, or tap the map.
      </AppText>
    );
  };
  // An unfocused field shows the start of a long address, not its end.
  const selectionOf = (field: SelectMode) => (focusedField === field ? undefined : { start: 0, end: 0 });

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <RouteMap
        pickup={pickupCoord ?? undefined}
        pickupMovesByItself={pickupOrigin === "gps" || pickupOrigin === "terminal"}
        pickupPlaceNo={pickupPlace.no}
        pickupAsked={pinAsked}
        dropoff={dropoffCoord ?? undefined}
        routePolyline={farePreview?.route.encodedPolyline}
        userLocation={{ latitude: lat, longitude: lon }}
        userLocationIsFallback={isFallback}
        userAccuracyM={isFallback ? null : accuracyM}
        pickupAccessibilityLabel="Pickup pin. Press and hold, then drag it to your exact pickup spot, or tap the map in pickup mode, or search for your pickup spot in the pickup field below."
        vehicles={withSelected(ctrikeVehiclePins(nearbyLate ? [] : (nearbyData?.drivers ?? [])), popupDriver?.userId)}
        onVehiclePress={onVehiclePress}
        terminals={terminalPins}
        onMapPress={handleMapPress}
        onMapTouch={onMapTouch}
        onPickupDragEnd={(c) => void applyPoint("pickup", c)}
        onDropoffDragEnd={(c) => void applyPoint("dropoff", c)}
        insets={{ top: topBarsBottom, bottom: sheetHeight }}
        underStatusBar
        interactive
        style={StyleSheet.absoluteFill}
      />

      {/* Top bar: back, available count, history */}
      <View style={[styles.topBar, { top: insets.top + 12 }]}>
        <IconButton
          icon="arrow-left"
          accessibilityLabel="Back"
          onPress={() => router.back()}
          iconSize={20}
          style={[styles.iconBtn, { backgroundColor: colors.card }]}
        />

        <View style={[styles.countPill, { backgroundColor: colors.card }]}>
          {!countKnown ? (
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
              <AppText variant="label" style={{ flexShrink: 1 }}>
                {ctrikeNearbyLabel(availableCount)}
              </AppText>
            </>
          )}
        </View>

        <IconButton
          icon="clock"
          accessibilityLabel="C-trike trips"
          onPress={() => router.push("/history")}
          iconSize={20}
          style={[styles.iconBtn, { backgroundColor: colors.card }]}
        />
      </View>

      {/* Overlay stack under the top bar: the tap hint, then the locating
          pill or the no-fix banner. One column, sized by content, so the
          pills never overlap at large font sizes. */}
      <View
        pointerEvents="box-none"
        onLayout={(e) => {
          const { layout } = e.nativeEvent;
          setTopBarsBottom(layout.y + layout.height);
        }}
        style={[styles.overlayStack, { top: insets.top + 68 }]}
      >
      {/* Tap-target hint. Unseen it keeps its room, or the map would jump. */}
      <View
        pointerEvents={tapHint ? "auto" : "none"}
        accessibilityElementsHidden={!tapHint}
        importantForAccessibility={tapHint ? "auto" : "no-hide-descendants"}
        style={[
          styles.tapHint,
          { backgroundColor: colors.primary, opacity: tapHint ? 1 : 0 },
        ]}
      >
        <Feather name="map-pin" size={14} color={colors.primaryForeground} />
        <AppText variant="label" tone="onPrimary" style={styles.shrink}>
          Tap the map or a place name to set your{" "}
          {selectMode === "pickup" ? "pickup" : "destination"}
        </AppText>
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
          <AppText variant="bodySm" tone="muted">
            Finding your location…
          </AppText>
        </View>
      )}

      {/* No fix at all (slow GPS and the one-off request failed): say so and
          offer a retry instead of silently showing the province centre. */}
      {locationView === "no_fix" && (
        <InlineNotice
          tone="warning"
          icon="map-pin"
          live="polite"
          action={{
            label: "Retry",
            accessibilityLabel: "Retry finding your location",
            onPress: () => void refresh(),
          }}
          style={[styles.floatingNotice, { borderColor: colors.warningStrong }]}
        >
          {selectMode === "pickup"
            ? "Could not find your location. Tap the map or search to set your pickup."
            : "Could not find your location."}
        </InlineNotice>
      )}
      </View>

      {/* Bottom booking sheet — collapsible so the map stays tappable */}
      <KeyboardAvoidingView
        behavior="padding"
        style={styles.sheetWrap}
        keyboardVerticalOffset={0}
      >
        {/* The driver card stands on the sheet: both cover the map. */}
        <View pointerEvents="box-none" onLayout={(e) => setSheetHeight(e.nativeEvent.layout.height)}>
        {popupDriver && (
          <View style={styles.popupWrap}>
            <CtrikeDriverPopup
              key={popupDriver.userId}
              view={ctrikePopupView(
                popupDriver,
                nearbyData?.minimumFare ?? popupDriver.minimumFare,
                popupFare,
              )}
              gone={popupMissed >= GONE_AFTER}
              onBook={bookFromPopup}
              onClose={() => setPopupDriver(null)}
            />
          </View>
        )}
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: colors.card,
              paddingBottom: (typingIn ? 0 : insets.bottom) + spacing.sm,
              maxHeight,
            },
          ]}
        >
          <Pressable
            onPress={() => {
              Haptics.selectionAsync();
              Keyboard.dismiss();
              // The open sheet has its own Book button.
              if (sheetCollapsed) setPopupDriver(null);
              setSheetCollapsed((c) => !c);
            }}
            style={[styles.grabberHit, slim && styles.slimHit]}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={sheetCollapsed ? "Show booking options" : "Hide booking options"}
            accessibilityState={{ expanded: !sheetCollapsed }}
          >
            <View
              style={[
                styles.grabber,
                { backgroundColor: colors.borderStrong },
                slim && styles.slimGrabber,
              ]}
            />
            <View style={slim ? styles.slimArrow : styles.sheetHeaderRow}>
              {!slim && (
                <AppText variant="headline" accessibilityRole="header" style={styles.shrink}>
                  {sheetCollapsed
                    ? dropoffLabel
                      ? `To: ${dropoffLabel}`
                      : "Where to?"
                    : "Where to?"}
                </AppText>
              )}
              <Feather
                name={sheetCollapsed ? "chevron-up" : "chevron-down"}
                size={20}
                color={colors.mutedForeground}
              />
            </View>
          </Pressable>

          {!sheetCollapsed && (
            <>
              <PanelList card={bothSet} priceFor={priceFor} fare={!!farePreview}>
                {!typingIn && <ActiveRideCards limit={1} />}
                {typingIn !== "note" && (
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
                          selection={selectionOf("pickup")}
                          onChangeText={(t) => runSearch("pickup", t)}
                          onFocus={() => {
                            setFocusedField("pickup");
                            setSearchField("pickup");
                            setSelectMode("pickup");
                          }}
                          onBlur={() => setFocusedField((f) => (f === "pickup" ? null : f))}
                        />
                        {searching && searchField === "pickup" ? (
                          <ActivityIndicator size="small" color={colors.primary} />
                        ) : pickupCoord || pickupLabel ? (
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

                      {chooseNote("pickup")}
                      {canUseMyLocation && (selectMode === "pickup" || !pickupCoord) && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="Use my current location"
                          onPress={useMyLocation}
                          style={({ pressed }) => [styles.myLocation, { opacity: pressed ? 0.7 : 1 }]}
                        >
                          <Feather name="crosshair" size={18} color={colors.primaryStrong} />
                          <AppText variant="label" tone="primary" style={styles.shrink}>
                            Use my current location
                          </AppText>
                        </Pressable>
                      )}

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
                          ref={dropoffInputRef}
                          style={[styles.fieldInput, { color: colors.foreground }]}
                          placeholder="Search or tap map for destination"
                          accessibilityLabel="Destination"
                          placeholderTextColor={colors.mutedForeground}
                          value={dropoffLabel}
                          selection={selectionOf("dropoff")}
                          onChangeText={(t) => runSearch("dropoff", t)}
                          onFocus={() => {
                            setFocusedField("dropoff");
                            setSearchField("dropoff");
                            setSelectMode("dropoff");
                          }}
                          onBlur={() => setFocusedField((f) => (f === "dropoff" ? null : f))}
                        />
                        {geocoding || (searching && searchField === "dropoff") ? (
                          <ActivityIndicator size="small" color={colors.primary} />
                        ) : dropoffCoord || dropoffLabel ? (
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
                      {chooseNote("dropoff")}
                    </View>
                  </View>
                )}

                {!typingIn && defaultedLive && (
                  <AppText
                    variant="bodySm"
                    tone="muted"
                    accessibilityLiveRegion="polite"
                  >
                    {terminalPickupNote(defaultedLive, "ctrike")}
                  </AppText>
                )}

                {!typingIn && !locLoading && pinConfirmNeeded && pinKey && (
                  <InlineNotice tone="warning" icon="alert-circle" live="polite">
                    <AppText
                      variant="label"
                      style={{ color: colors.tones.warning.fg }}
                    >
                      {APPROXIMATE_LOCATION_COPY}
                    </AppText>
                    <View style={styles.approxActions}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Adjust the pickup pin on the map"
                        onPress={() => {
                          Haptics.selectionAsync();
                          adjustPin();
                        }}
                        style={[
                          styles.approxBtn,
                          { borderColor: colors.borderStrong, backgroundColor: colors.card },
                        ]}
                      >
                        <AppText variant="label" center>
                          Adjust pin
                        </AppText>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Confirm the pickup pin is at the right spot"
                        onPress={() => {
                          Haptics.selectionAsync();
                          // Confirmed: later GPS fixes no longer move the pin
                          // (which would also silently clear this confirm).
                          pinTouchedRef.current = true;
                          setSelectMode("dropoff");
                          setConfirmedPinKey(pinKey);
                          showPin();
                        }}
                        style={[
                          styles.approxBtn,
                          {
                            borderColor: colors.primary,
                            backgroundColor: colors.primary,
                          },
                        ]}
                      >
                        <AppText variant="label" tone="onPrimary" center>
                          Pickup spot is correct
                        </AppText>
                      </Pressable>
                    </View>
                  </InlineNotice>
                )}

                {/* Search results / availability feedback */}
                {searchField && (predictions.length > 0 || noResultNote) && (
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
                            <AppText variant="bodyStrong" numberOfLines={2}>
                              {p.primary}
                            </AppText>
                            {!!p.secondary && (
                              <AppText variant="caption" tone="muted" numberOfLines={1}>
                                {p.secondary}
                              </AppText>
                            )}
                          </View>
                        </Pressable>
                      ))}
                      {noResultNote && (
                        <View style={styles.predictionRow}>
                          <Feather
                            name="map-pin"
                            size={15}
                            color={colors.mutedForeground}
                            style={{ marginRight: 10 }}
                          />
                          <AppText variant="bodySm" tone="muted" accessibilityLiveRegion="polite" style={styles.shrink}>
                            {noResultNote}
                          </AppText>
                        </View>
                      )}
                    </View>
                  )}

                {!typingIn && (
                  <>
                    {noMatch && (
                      <InlineNotice tone="info" icon="info">
                        No c-trike nearby right now
                      </InlineNotice>
                    )}

                    <View style={styles.seatRow}>
                      <View style={styles.seatLabelGroup}>
                        <Feather
                          name="users"
                          size={16}
                          color={colors.mutedForeground}
                        />
                        <AppText variant="bodyStrong">
                          {passengerCount}{" "}
                          {passengerCount === 1 ? "passenger" : "passengers"}
                        </AppText>
                      </View>
                      <View style={styles.seatStepper}>
                        <IconButton
                          icon="minus"
                          repeats
                          accessibilityLabel="Fewer passengers"
                          onPress={() => setPassengerCount((c) => Math.max(1, c - 1))}
                          disabled={passengerCount <= 1}
                          variant="tinted"
                          iconSize={20}
                        />
                        <AppText
                          variant="headline"
                          center
                          style={styles.seatCount}
                          accessibilityLiveRegion="polite"
                        >
                          {passengerCount}
                        </AppText>
                        <IconButton
                          icon="plus"
                          repeats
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
                  </>
                )}

                {/* Always at this place in the list: it keeps the cursor while the rest goes and comes back. */}
                {bothSet && (!typingIn || typingIn === "note") && (
                  <DriverNoteField
                    value={noteText}
                    onChangeText={setTypedNote}
                    onFocus={() => {
                      setFocusedField("note");
                      setSearchField(null);
                    }}
                    onBlur={() => setFocusedField((f) => (f === "note" ? null : f))}
                  />
                )}

                {!typingIn && bothSet && (
                  <Card
                    tone="outlined"
                    style={[styles.vehicleCard, { borderColor: colors.primary }]}
                  >
                    <AppText variant="bodyStrong">C-trike · first available driver</AppText>
                    {card ? (
                      <>
                        {card.rows.map((row, i, { length }) => (
                          <View
                            key={row.label}
                            style={[styles.fareRow, i === length - 1 && [styles.fareTotal, { borderTopColor: colors.border }]]}
                            accessible
                          >
                            <AppText variant={i === length - 1 ? "subtitle" : "body"} style={styles.fareLabel}>
                              {row.label}
                            </AppText>
                            <AppText
                              variant={i === length - 1 ? "headline" : "bodyStrong"}
                              style={styles.fareValue}
                            >
                              {row.value}
                            </AppText>
                          </View>
                        ))}
                        {card.notes.map((note) => (
                          <AppText key={note} variant="bodySm" tone="muted">
                            {note}
                          </AppText>
                        ))}
                      </>
                    ) : farePreviewError ? (
                      <InlineNotice tone="warning" icon="alert-circle" live="polite">
                        {farePreviewError}
                      </InlineNotice>
                    ) : (
                      <AppText tone="muted">{ROUTE_UNAVAILABLE}</AppText>
                    )}
                  </Card>
                )}
              </PanelList>

              {!typingIn && (
                <>
                  {fareChangedTo !== null && fareChangedTo === estimatedFare && (
                    <InlineNotice tone="warning" icon="alert-circle" live="polite" style={styles.fareChanged}>
                      {fareChangedMessage(fareChangedTo)}
                    </InlineNotice>
                  )}
                  {canRetryFare ? (
                    <Button title="Try again" onPress={retryFare} style={styles.bookButton} />
                  ) : (
                  <Button
                    title={bookButtonTitle(farePreview, farePreviewing)}
                    onPress={handleBook}
                    loading={createTrip.isPending || checkingFare}
                    // Not while the location reloads: the pickup may still
                    // move. One that was set by hand stays where it is.
                    disabled={!bothSet || estimatedFare == null || (locLoading && pickupOrigin !== "manual")}
                    icon={
                      estimatedFare == null ? undefined : (
                        <Feather
                          name="navigation"
                          size={18}
                          color={colors.primaryForeground}
                        />
                      )
                    }
                    style={styles.bookButton}
                  />
                  )}
                </>
              )}
            </>
          )}
        </View>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  shrink: { flex: 1, flexShrink: 1 },
  floatingNotice: {
    alignSelf: "stretch",
    borderWidth: 1.5,
    elevation: 3,
  },
  popupWrap: { marginHorizontal: 16, marginBottom: spacing.sm },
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
  // Shrinks (and its label wraps) at large font sizes, so Back and History
  // always stay on screen beside it.
  countPill: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    marginHorizontal: spacing.xs,
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: spacing.xxs,
    minHeight: 48,
    borderRadius: 24,
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  countDot: { width: 8, height: 8, borderRadius: 4 },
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
  // One low row: the arrow stands beside the handle. With the edge of the
  // panel above it there are still 48 dp to touch.
  slimHit: { minHeight: 38 },
  slimGrabber: { position: "absolute", top: 7.5 },
  slimArrow: { alignSelf: "flex-end" },
  sheetScroll: { flexGrow: 0, flexShrink: 1 },
  list: { gap: spacing.xs },
  fieldNote: { marginTop: spacing.xxs },
  myLocation: { minHeight: MIN_TARGET, flexDirection: "row", alignItems: "center", gap: spacing.xs },
  approxActions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs, marginTop: spacing.xs },
  approxBtn: {
    flexGrow: 1,
    flexBasis: 120,
    minHeight: MIN_TARGET,
    borderWidth: 1,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  inputWrapper: { flexDirection: "row" },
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
  seatRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  seatLabelGroup: { flexDirection: "row", alignItems: "center", gap: 8 },
  seatStepper: { flexDirection: "row", alignItems: "center", gap: 8 },
  seatCount: { minWidth: 28 },
  vehicleCard: { paddingVertical: 10, gap: spacing.xxs, borderWidth: 1.5 },
  // With large text a value goes under its label.
  fareRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: spacing.sm,
  },
  fareLabel: { flexShrink: 1 },
  fareTotal: { borderTopWidth: 1, paddingTop: spacing.xxs },
  fareValue: { flexShrink: 1, marginLeft: "auto", textAlign: "right" },
  fareChanged: { marginTop: spacing.sm },
  bookButton: { marginTop: spacing.xs },
});
