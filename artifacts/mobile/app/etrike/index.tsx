import React from "react";
import { useRouter } from "expo-router";
import {
  getListEtrikeRoutesQueryKey,
  listEtrikeRoutes,
  useListEtrikeRoutes,
} from "@workspace/api-client-react";
import { ListRow } from "@/components/ui/ListRow";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/StateView";
import { spacing } from "@/constants/theme";
import { useMapRoutes } from "@/hooks/useLiveMap";
import { useScreenVisible } from "@/hooks/useTripChat";
import { ETRIKE_POLL_MS, etrikeRouteRows } from "@/lib/etrike-route";
import { limited, LIVE_TIMEOUT_MS } from "@/lib/live-map";
import { useIsOffline } from "@/lib/network";

/** The LGU's hop-on e-trike routes; each row opens its route screen. */
export default function EtrikeRoutesScreen() {
  const router = useRouter();
  const visible = useScreenVisible();
  const offline = useIsOffline();
  const mapRoutes = useMapRoutes();
  const query = useListEtrikeRoutes({
    query: {
      queryKey: getListEtrikeRoutesQueryKey(),
      queryFn: ({ signal }) => limited((s) => listEtrikeRoutes({ signal: s }), LIVE_TIMEOUT_MS, signal),
      refetchInterval: visible ? ETRIKE_POLL_MS : false,
    },
  });
  const routes = etrikeRouteRows({ live: query.data?.routes, current: !offline && !query.isError, saved: mapRoutes.data });

  return (
    <Screen gap={spacing.md}>
      <ScreenHeader
        title="E-trike routes"
        subtitle="Hop on along the route. Pay on board."
        onBack={router.back}
      />
      {routes ? (
        routes.length === 0 ? (
          <EmptyState
            icon="map"
            title="No e-trike routes yet"
            body="Routes appear here once the LGU adds them."
          />
        ) : (
          routes.map((route) => (
            <ListRow
              key={route.id}
              appearance="card"
              title={route.name}
              subtitle={route.subtitle}
              onPress={() => router.push(`/etrike/${route.id}` as never)}
            />
          ))
        )
      ) : query.isLoading ? (
        <LoadingState />
      ) : (
        <ErrorState
          title="Could not load routes"
          message={offline ? "No signal. Try again when it's back." : "Check your connection and try again."}
          onRetry={() => query.refetch()}
          retrying={query.isRefetching}
        />
      )}
    </Screen>
  );
}
