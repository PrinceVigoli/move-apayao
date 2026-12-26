import React, { createContext, useContext, useEffect, useMemo } from "react";
import {
  getGetCurrentWalkUpTripQueryKey,
  getGetProfileQueryKey,
  getListFixedLoopOperatorRunsQueryKey,
  getListTripsQueryKey,
  getManilaDate,
  useGetCurrentWalkUpTrip,
  useGetProfile,
  useListFixedLoopOperatorRuns,
  useListTrips,
} from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { useSos } from "@/contexts/SosContext";
import { useSessionData } from "@/hooks/useSessionData";
import { useWrongApp } from "@/hooks/useWrongApp";
import { APP_VARIANT } from "@/lib/app-variant";
import {
  deriveActiveWork,
  resolveDriverGate,
  withSosWork,
  type DriverActiveWork,
  type DriverGateDecision,
} from "@/lib/driver-gates";
import { driverModeFor, workVariantFor, type DriverMode, type WorkVariant } from "@/lib/driver-mode";
import { driverGreeting } from "@/lib/greeting";
import { useLocationGateCheck } from "@/hooks/useLocationGateCheck";
import {
  locationGateState,
  locationOffFrom,
  type LocationCheck,
  type LocationGateState,
} from "@/lib/location-gate";
import { needsAgeConfirmation, needsReconsent } from "@/lib/legal";
import { needsMunicipalityChoice } from "@/lib/municipality";
import { setOfficePhoneTown } from "@/lib/office-phone";
import { OFFER_TRIPS_PARAMS } from "@/lib/open-rides";
import { LIVE_QUERY_TAG } from "@/lib/query-persist-rules";
import { keepSessionInitial } from "@/lib/session";
import { WALK_UP_POLL_MS } from "@/lib/trike-home";
import { isWrongAppError } from "@/lib/wrong-app";

interface DriverGateValue extends DriverGateDecision {
  /**
   * True once the gate is known from data fetched this app session. Work that
   * must not run under a gate (restoring a shift) waits for this.
   */
  decided: boolean;
  /** Active work is not known yet (a deferral is a precaution, not a trip). */
  workUnknown: boolean;
  /**
   * Active work from queries fetched this session, or "unknown". Drives the
   * trip-time precise location mode (Part 24).
   */
  activeWork: DriverActiveWork | "unknown";
  /** The re-consent screen must ask for an age confirmation. */
  reconsentNeedsAge: boolean;
  /**
   * Task 41: location permission or services are off (from this session's
   * check), whether or not the location gate is the one showing.
   */
  locationOff: boolean;
  /** Why location is off, for the gate and banner copy; null when on or unchecked. */
  locationState: Exclude<LocationGateState, "ok"> | null;
  /**
   * Re-check location now ("Try again", go-online). `ask` shows the OS
   * permission prompt again while the OS allows it.
   */
  recheckLocation: (opts?: { ask?: boolean }) => Promise<LocationCheck | null>;
  /**
   * What this account does in this build (lib/driver-mode.ts): always
   * "ctrike" in the C-trike build; in the LGU build from this session's
   * profile, null until it is known.
   */
  mode: DriverMode | null;
}

const DriverGateContext = createContext<DriverGateValue | undefined>(undefined);

const ACTIVE_WORK_POLL_MS = 30_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether the driver has active work, from queries fetched successfully this
 * app session (rule 16; latched, so one failed refetch keeps the last good
 * answer). "unknown" until then. Shares the Home tab's trip and run queries.
 * E-jeep reads today's and yesterday's runs: a run that started before Manila
 * midnight is still active after it. E-trike mode reads neither (it has no
 * trips or runs), so its active work is known at once.
 */
function useDriverActiveWork(
  enabled: boolean,
  isDriver: boolean,
  variant: WorkVariant,
): DriverActiveWork | "unknown" {
  const today = getManilaDate();
  const yesterday = getManilaDate(new Date(Date.now() - DAY_MS));
  const tripsOn = enabled && isDriver && variant === "trike";
  const runsOn = enabled && isDriver && variant === "ejeep";
  // The same list as RideOfferWatcher's (offerTripsQueryKey), which asks for it
  // much more often while the driver is online.
  const trips = useListTrips(OFFER_TRIPS_PARAMS, {
    query: {
      queryKey: [...getListTripsQueryKey(OFFER_TRIPS_PARAMS), LIVE_QUERY_TAG],
      enabled: tripsOn,
      refetchInterval: ACTIVE_WORK_POLL_MS,
    },
  });
  const runsToday = useListFixedLoopOperatorRuns(
    { date: today },
    {
      query: {
        queryKey: getListFixedLoopOperatorRunsQueryKey({ date: today }),
        enabled: runsOn,
        refetchInterval: ACTIVE_WORK_POLL_MS,
      },
    },
  );
  const runsYesterday = useListFixedLoopOperatorRuns(
    { date: yesterday },
    {
      query: {
        queryKey: getListFixedLoopOperatorRunsQueryKey({ date: yesterday }),
        enabled: runsOn,
        refetchInterval: ACTIVE_WORK_POLL_MS,
      },
    },
  );
  // Q24 / B-I1: an open walk-up is active work. Same key as the Home panel,
  // so its cache is shared and an optimistic start shows at once.
  const walkUp = useGetCurrentWalkUpTrip({
    query: {
      queryKey: getGetCurrentWalkUpTripQueryKey(),
      enabled: tripsOn,
      refetchInterval: WALK_UP_POLL_MS,
    },
  });
  const walkUpData = useSessionData(walkUp, tripsOn);
  const tripData = useSessionData(trips, tripsOn);
  const todayData = useSessionData(runsToday, runsOn);
  const yesterdayData = useSessionData(runsYesterday, runsOn);
  if (!enabled) return "unknown";
  return deriveActiveWork({
    isDriver,
    variant,
    trips: tripData?.trips,
    walkUp: walkUpData,
    runLists: [todayData?.runs, yesterdayData?.runs],
  });
}

/**
 * Computes the one driver gate (lib/driver-gates.ts, review B1) for the whole
 * app: the root layout renders it and DriverStatusProvider stops broadcasting
 * only when it says so. Mount inside AuthProvider, above DriverStatusProvider.
 */
export function DriverGateProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth();
  const { wrongApp, decided: wrongAppDecided } = useWrongApp();
  const profile = useGetProfile({
    query: {
      queryKey: getGetProfileQueryKey(),
      enabled: isAuthenticated,
      retry: (count, err) => !isWrongAppError(err) && count < 3,
    },
  });
  // Never gate on a profile from an earlier session (rule 16), and keep the
  // last good profile if a refetch fails.
  const profileData = useSessionData(profile, isAuthenticated);
  const user = profileData?.user;
  const reconsent = isAuthenticated && !!user && needsReconsent(user);
  // Part 14 / Task 36: re-checked from this session's profile on every app
  // start and sign-in; gone for good once the server has a town.
  const municipality = isAuthenticated && needsMunicipalityChoice(profileData);
  // The office number is the one of the driver's town, picked in the gate or
  // changed by the office.
  const town = profileData?.driverProfile?.municipality;
  useEffect(() => {
    if (town !== undefined) setOfficePhoneTown(town);
  }, [town]);
  // The first letter for the round profile button of a start without signal.
  const accountId = user?.id;
  const accountName = user?.fullName;
  useEffect(() => {
    if (accountId) void keepSessionInitial(accountId, driverGreeting(accountName).initial).catch(() => undefined);
  }, [accountId, accountName]);
  // What this account does in this build, from this session's profile (null
  // until it is known; the profile is never read from disk).
  const mode = driverModeFor(APP_VARIANT, profileData?.driverProfile?.serviceClass);
  const variant = workVariantFor(mode, APP_VARIANT);
  // Task 44: an open SOS (from this device's SOS record) is active work, so
  // every gate but wrong_app defers to a banner and location keeps going.
  const sosOpen = useSos().active;
  const activeWork = withSosWork(
    useDriverActiveWork(isAuthenticated && !!user && !wrongApp, user?.role === "driver", variant),
    isAuthenticated && sosOpen,
  );
  // A stable key, so the context value changes only when the answer does.
  const workKey = activeWork === "unknown" ? "unknown" : JSON.stringify(activeWork);
  const needsAge = !!user && needsAgeConfirmation(user);
  // Part 16 / Task 41: checked once this session's profile says the account
  // belongs here (no permission prompt for a wrong-app account).
  const location = useLocationGateCheck(isAuthenticated && !!user && !wrongApp);
  const locationOff = isAuthenticated && locationOffFrom(location.check);
  const locationState =
    locationOff && location.check
      ? (locationGateState(location.check) as Exclude<LocationGateState, "ok">)
      : null;
  const recheckLocation = location.recheck;

  const value = useMemo<DriverGateValue>(() => {
    const work: DriverActiveWork | "unknown" =
      workKey === "unknown" ? "unknown" : (JSON.parse(workKey) as DriverActiveWork);
    const decision = resolveDriverGate({
      wrongApp,
      needsReconsent: reconsent,
      needsMunicipality: municipality,
      locationOff,
      activeWork: work,
    });
    return {
      ...decision,
      decided: wrongAppDecided && !(decision.deferred && work === "unknown"),
      workUnknown: work === "unknown",
      activeWork: work,
      reconsentNeedsAge: needsAge,
      locationOff,
      locationState,
      recheckLocation,
      mode,
    };
  }, [
    mode,
    wrongApp,
    wrongAppDecided,
    reconsent,
    municipality,
    workKey,
    needsAge,
    locationOff,
    locationState,
    recheckLocation,
  ]);

  return <DriverGateContext.Provider value={value}>{children}</DriverGateContext.Provider>;
}

export function useDriverGate(): DriverGateValue {
  const ctx = useContext(DriverGateContext);
  if (!ctx) throw new Error("useDriverGate must be used within DriverGateProvider");
  return ctx;
}
