import React from "react";
import { useRouter } from "expo-router";
import {
  getListEtrikeRoutesQueryKey,
  useListEtrikeRoutes,
} from "@workspace/api-client-react";
import { ListRow } from "@/components/ui/ListRow";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/StateView";
import { spacing } from "@/constants/theme";
import { useScreenVisible } from "@/hooks/useTripChat";
import { ETRIKE_POLL_MS, etrikeRouteSubtitle } from "@/lib/etrike-route";

/** The LGU's hop-on e-trike routes; each row opens its route screen. */
export default function EtrikeRoutesScreen() {
  const router = useRouter();
  const visible = useScreenVisible();
  const query = useListEtrikeRoutes({
    query: {
      queryKey: getListEtrikeRoutesQueryKey(),
      refetchInterval: visible ? ETRIKE_POLL_MS : false,
    },
  });
  const routes = query.data?.routes;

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
              subtitle={etrikeRouteSubtitle(route)}
              onPress={() => router.push(`/etrike/${route.id}` as never)}
            />
          ))
        )
      ) : query.isError ? (
        <ErrorState
          title="Could not load routes"
          message="Check your connection and try again."
          onRetry={() => query.refetch()}
          retrying={query.isRefetching}
        />
      ) : (
        <LoadingState />
      )}
    </Screen>
  );
}
