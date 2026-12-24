import { useEffect } from "react";
import {
  getGetMapRoutesQueryKey,
  getGetPublicServiceMapQueryKey,
  useGetMapRoutes,
  useGetPublicServiceMap,
} from "@workspace/api-client-react";
import {
  SIX_HOURS_MS,
  mapRoads,
  roadsOutOfDate,
  roadsRefetchMs,
  type EtrikeRouteStops,
  type MapRoads,
  type RoadsState,
} from "@/lib/map-routes";
import { isMissingEndpoint } from "@/lib/old-server";

/** At start, when the signal is back, every 6 hours, and soon after a failure. */
const LOADING = {
  staleTime: SIX_HOURS_MS,
  refetchInterval: (query: { state: RoadsState }) => roadsRefetchMs(query.state),
  refetchOnMount: "always",
  refetchOnReconnect: "always",
} as const;

/**
 * Road lines for the LGU map, saved on the phone. `route`: the driver's own
 * e-trike route; when its stops changed, the lines are asked for again, once.
 */
export function useMapRoutes(route: EtrikeRouteStops | null): MapRoads {
  const routes = useGetMapRoutes({
    query: {
      queryKey: getGetMapRoutesQueryKey(),
      ...LOADING,
      retry: (count, error) => !isMissingEndpoint(error) && count < 3,
    },
  });
  const missing = routes.isError && isMissingEndpoint(routes.error);
  const older = useGetPublicServiceMap({
    query: { queryKey: getGetPublicServiceMapQueryKey(), ...LOADING, enabled: missing },
  });
  const roads = mapRoads({ routes: routes.data, missing, older: older.data });

  const outOfDate = roadsOutOfDate(roads, route);
  const routeKey = route ? `${route.id}:${route.stopsVersion ?? route.stops.map((s) => `${s.lat},${s.lon}`).join(";")}` : "";
  const refetch = missing ? older.refetch : routes.refetch;
  useEffect(() => {
    if (outOfDate) void refetch();
    // Once for each version of the stops, whatever the answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outOfDate, routeKey]);

  return roads;
}
