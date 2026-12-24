import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import {
  getGetMapLiveQueryKey,
  getGetMapRoutesQueryKey,
  getMapLive,
  type MapLiveResponse,
  type MapRoutesResponse,
} from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import {
  askRoutesAgain,
  limited,
  LIVE_POLL_MS,
  LIVE_STALE_MS,
  LIVE_TIMEOUT_MS,
  liveView,
  newestLive,
  ROUTES_MAX_AGE_MS,
  ROUTES_TIMEOUT_MS,
  type LiveState,
} from "@/lib/live-map";
import { useIsOffline } from "@/lib/network";
import { askLiveAgain, askMapRoutes, orOldServer } from "@/lib/old-server";
import { isForegroundAppState } from "@/lib/screen-visibility";

/** The road lines and stops for the maps. Saved on the phone, so also there with no signal. */
export function useMapRoutes() {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: getGetMapRoutesQueryKey(),
    queryFn: ({ signal }) => limited(askMapRoutes, ROUTES_TIMEOUT_MS, signal),
    enabled: isAuthenticated,
    staleTime: ROUTES_MAX_AGE_MS,
  });
}

/**
 * The live map for Home. Vehicles are asked for every 10 s while the screen
 * is in front, and `live` is null as soon as they cannot be trusted.
 */
export function useLiveMap(): {
  routes: MapRoutesResponse | undefined;
  live: MapLiveResponse | null;
  state: LiveState;
} {
  const { isAuthenticated } = useAuth();
  const offline = useIsOffline();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [askingSinceMs, setAskingSinceMs] = useState(nowMs);

  const routes = useMapRoutes();
  const live = useQuery<MapLiveResponse | null>({
    queryKey: getGetMapLiveQueryKey(),
    queryFn: ({ signal }) =>
      orOldServer(() => limited((s) => getMapLive({ signal: s }), LIVE_TIMEOUT_MS, signal), () => null),
    // Only the poll below asks, and the next poll is the retry.
    enabled: false,
    retry: false,
    structuralSharing: (old, next) =>
      newestLive(old as MapLiveResponse | null | undefined, next as MapLiveResponse | null),
  });

  const refreshRef = useRef<(now: number) => void>(() => undefined);
  refreshRef.current = (now) => {
    if (askLiveAgain(live.data, live.dataUpdatedAt, now)) void live.refetch({ cancelRefetch: false });
    const saved = { version: routes.data?.version, updatedAt: routes.dataUpdatedAt, liveKnown: !!live.data };
    if (askRoutesAgain(saved, now)) void routes.refetch({ cancelRefetch: false });
  };

  useFocusEffect(
    useCallback(() => {
      if (!isAuthenticated) return;
      const tick = () => {
        const now = Date.now();
        setNowMs(now);
        refreshRef.current(now);
      };
      const start = () => {
        setAskingSinceMs(Date.now());
        tick();
      };
      // Gaining focus means the app is on screen; then the change events tell.
      let inFront = true;
      start();
      const timer = setInterval(() => {
        if (inFront) tick();
      }, LIVE_POLL_MS);
      const sub = AppState.addEventListener("change", (state) => {
        inFront = isForegroundAppState(state);
        if (state === "active") start();
      });
      return () => {
        clearInterval(timer);
        sub.remove();
      };
    }, [isAuthenticated]),
  );

  // Vehicles leave the map on time, not at the next poll.
  useEffect(() => {
    const timer = setTimeout(() => setNowMs(Date.now()), LIVE_STALE_MS);
    return () => clearTimeout(timer);
  }, [live.dataUpdatedAt]);

  return {
    routes: routes.data,
    ...liveView({
      offline,
      data: live.data,
      dataUpdatedAt: live.dataUpdatedAt,
      isError: live.isError,
      askingSinceMs,
      nowMs,
    }),
  };
}
