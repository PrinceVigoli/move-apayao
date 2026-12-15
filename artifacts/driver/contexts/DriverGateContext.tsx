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
import { useWrongApp } from "@/hooks/useWrongApp";
import { APP_VARIANT } from "@/lib/app-variant";
import {
  NO_ACTIVE_WORK,
  activeWorkFrom,
  resolveDriverGate,
  type DriverActiveWork,
  type DriverGateDecision,
} from "@/lib/driver-gates";
import { needsAgeConfirmation, needsReconsent } from "@/lib/legal";
import { LIVE_QUERY_TAG } from "@/lib/query-persist-rules";
import { isWrongAppError } from "@/lib/wrong-app";

interface DriverGateValue extends DriverGateDecision {
  /**
   * True once the gate is known from data fetched this app session. Work that
   * must not run under a gate (restoring a shift) waits for this.
   */
  decided: boolean;
  /** The re-consent screen must ask for an age confirmation. */
  reconsentNeedsAge: boolean;
}

const DriverGateContext = createContext<DriverGateValue | undefined>(undefined);

const ACTIVE_WORK_POLL_MS = 30_000;

/**
 * Whether the driver has active work, from queries fetched this app session
 * (rule 16: a restored cache never decides). "unknown" until then. Shares the
 * Home tab's trip and run queries, so it adds no requests while those poll.
 */
function useDriverActiveWork(enabled: boolean, isDriver: boolean): DriverActiveWork | "unknown" {
  const isApplicant = !isDriver;
  const isTrike = APP_VARIANT === "trike";
  const date = getManilaDate();
  const trips = useListTrips(
    { limit: 10 },
    {
      query: {
        queryKey: [...getListTripsQueryKey({ limit: 10 }), LIVE_QUERY_TAG],
        enabled: enabled && !isApplicant && isTrike,
        refetchInterval: ACTIVE_WORK_POLL_MS,
      },
    },
  );
  const runs = useListFixedLoopOperatorRuns(
    { date },
    {
      query: {
        queryKey: getListFixedLoopOperatorRunsQueryKey({ date }),
        enabled: enabled && !isApplicant && !isTrike,
        refetchInterval: ACTIVE_WORK_POLL_MS,
      },
    },
  );
  if (!enabled) return "unknown";
  // Only an approved driver takes trips or runs (an applicant or a passenger
  // account cannot, and the operator endpoint refuses them).
  if (isApplicant) return NO_ACTIVE_WORK;
  const query = isTrike ? trips : runs;
  if (!query.isFetchedAfterMount || !query.isSuccess) return "unknown";
  return isTrike
    ? activeWorkFrom({ trips: trips.data?.trips })
    : activeWorkFrom({ runs: runs.data?.runs });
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
  const user = profile.data?.user;
  // Never gate on a profile from an earlier session (rule 16).
  const fresh = isAuthenticated && profile.isFetchedAfterMount && profile.isSuccess && !!user;
  const reconsent = fresh && needsReconsent(user!);
  const profileKnown = fresh && !wrongApp;
  const activeWork = useDriverActiveWork(profileKnown, user?.role === "driver");

  const value = useMemo<DriverGateValue>(() => {
    const decision = resolveDriverGate({ wrongApp, needsReconsent: reconsent, activeWork });
    return {
      ...decision,
      decided: wrongAppDecided && !(decision.deferred && activeWork === "unknown"),
      reconsentNeedsAge: !!user && needsAgeConfirmation(user),
    };
  }, [wrongApp, wrongAppDecided, reconsent, activeWork, user]);

  return <DriverGateContext.Provider value={value}>{children}</DriverGateContext.Provider>;
}

export function useDriverGate(): DriverGateValue {
  const ctx = useContext(DriverGateContext);
  if (!ctx) throw new Error("useDriverGate must be used within DriverGateProvider");
  return ctx;
}
