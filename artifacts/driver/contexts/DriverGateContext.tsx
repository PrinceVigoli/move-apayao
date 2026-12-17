import React, { createContext, useContext, useMemo } from "react";
import {
  getGetProfileQueryKey,
  getListFixedLoopOperatorRunsQueryKey,
  getListTripsQueryKey,
  getManilaDate,
  useGetProfile,
  useListFixedLoopOperatorRuns,
  useListTrips,
} from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { useSessionData } from "@/hooks/useSessionData";
import { useWrongApp } from "@/hooks/useWrongApp";
import { APP_VARIANT } from "@/lib/app-variant";
import {
  deriveActiveWork,
  resolveDriverGate,
  type DriverActiveWork,
  type DriverGateDecision,
} from "@/lib/driver-gates";
import { needsAgeConfirmation, needsReconsent } from "@/lib/legal";
import { activeTripArrived } from "@/lib/location-mode";
import { LIVE_QUERY_TAG } from "@/lib/query-persist-rules";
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
  /**
   * The active trip is in `arrived` (same session data): the location task
   * drops the 10 m distance interval while waiting at the pickup.
   */
  tripArrived: boolean;
  /** The re-consent screen must ask for an age confirmation. */
  reconsentNeedsAge: boolean;
}

const DriverGateContext = createContext<DriverGateValue | undefined>(undefined);

const ACTIVE_WORK_POLL_MS = 30_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether the driver has active work, from queries fetched successfully this
 * app session (rule 16; latched, so one failed refetch keeps the last good
 * answer). "unknown" until then. Shares the Home tab's trip and run queries.
 * E-jeep reads today's and yesterday's runs: a run that started before Manila
 * midnight is still active after it.
 */
function useDriverActiveWork(
  enabled: boolean,
  isDriver: boolean,
): { work: DriverActiveWork | "unknown"; tripArrived: boolean } {
  const isTrike = APP_VARIANT === "trike";
  const today = getManilaDate();
  const yesterday = getManilaDate(new Date(Date.now() - DAY_MS));
  const tripsOn = enabled && isDriver && isTrike;
  const runsOn = enabled && isDriver && !isTrike;
  const trips = useListTrips(
    { limit: 10 },
    {
      query: {
        queryKey: [...getListTripsQueryKey({ limit: 10 }), LIVE_QUERY_TAG],
        enabled: tripsOn,
        refetchInterval: ACTIVE_WORK_POLL_MS,
      },
    },
  );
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
  const tripData = useSessionData(trips, tripsOn);
  const todayData = useSessionData(runsToday, runsOn);
  const yesterdayData = useSessionData(runsYesterday, runsOn);
  if (!enabled) return { work: "unknown", tripArrived: false };
  return {
    work: deriveActiveWork({
      isDriver,
      variant: isTrike ? "trike" : "ejeep",
      trips: tripData?.trips,
      runLists: [todayData?.runs, yesterdayData?.runs],
    }),
    tripArrived: isDriver && tripsOn && activeTripArrived(tripData?.trips),
  };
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
  const user = useSessionData(profile, isAuthenticated)?.user;
  const reconsent = isAuthenticated && !!user && needsReconsent(user);
  const { work: activeWork, tripArrived } = useDriverActiveWork(
    isAuthenticated && !!user && !wrongApp,
    user?.role === "driver",
  );
  // A stable key, so the context value changes only when the answer does.
  const workKey = activeWork === "unknown" ? "unknown" : JSON.stringify(activeWork);
  const needsAge = !!user && needsAgeConfirmation(user);

  const value = useMemo<DriverGateValue>(() => {
    const work: DriverActiveWork | "unknown" =
      workKey === "unknown" ? "unknown" : (JSON.parse(workKey) as DriverActiveWork);
    const decision = resolveDriverGate({ wrongApp, needsReconsent: reconsent, activeWork: work });
    return {
      ...decision,
      decided: wrongAppDecided && !(decision.deferred && work === "unknown"),
      workUnknown: work === "unknown",
      activeWork: work,
      tripArrived,
      reconsentNeedsAge: needsAge,
    };
  }, [wrongApp, wrongAppDecided, reconsent, workKey, tripArrived, needsAge]);

  return <DriverGateContext.Provider value={value}>{children}</DriverGateContext.Provider>;
}

export function useDriverGate(): DriverGateValue {
  const ctx = useContext(DriverGateContext);
  if (!ctx) throw new Error("useDriverGate must be used within DriverGateProvider");
  return ctx;
}
