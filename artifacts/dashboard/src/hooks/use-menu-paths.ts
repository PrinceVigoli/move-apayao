import { getGetWellnessSettingQueryKey, useGetWellnessSetting } from "@workspace/api-client-react"
import { asksForWellnessSwitch, navPathsFor, type WellnessAccessSubject } from "@/lib/admin-access"

const RECHECK_MS = 60_000

/** The pages in the menu of the signed-in account, in order. */
export function useMenuPaths(user: WellnessAccessSubject | null | undefined): string[] {
  const wellness = useGetWellnessSetting({
    query: {
      queryKey: getGetWellnessSettingQueryKey(),
      enabled: asksForWellnessSwitch(user),
      // Turned on or off by somebody else, or not readable for a while: the menu follows within a minute.
      staleTime: RECHECK_MS,
      refetchInterval: RECHECK_MS,
    },
  })
  return navPathsFor(user?.role, {
    canViewWellness: user?.canViewWellness,
    wellnessOn: wellness.isSuccess && wellness.data.enabled,
  })
}
