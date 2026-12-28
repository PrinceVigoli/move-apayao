/** The rules of the C-trike fare policy page. Pure, so they are tested without a browser. */
import type { QueryClient } from "@tanstack/react-query"
import {
  getGetActiveFarePolicyQueryKey,
  limited,
  updateFarePolicy,
  type FarePolicy,
  type UpdateFarePolicyBody,
} from "@workspace/api-client-react"
import { GIVE_UP_MS } from "./request-error"

export const FARE_KEYS = ["baseFare", "perKmFare", "minimumFare", "extraPassengerFare"] as const
export type FareKey = (typeof FARE_KEYS)[number]
export type Fares = Record<FareKey, number>
/** What stands in the fields, as it was typed. */
export type FareForm = Record<FareKey | "name", string>

export function formFromPolicy(policy: FarePolicy): FareForm {
  return {
    name: policy.name,
    baseFare: String(policy.baseFare),
    perKmFare: String(policy.perKmFare),
    minimumFare: String(policy.minimumFare),
    extraPassengerFare: String(policy.extraPassengerFare),
  }
}

/** The amounts in the fields. What is empty or no amount counts as 0, for the examples only. */
export function typedFares(form: FareForm): Fares {
  return Object.fromEntries(FARE_KEYS.map((key) => [key, Number(form[key]) || 0])) as Fares
}

/** The fields that are not as the fares of today. */
export function changedFares(form: FareForm, today: Fares): FareKey[] {
  return FARE_KEYS.filter((key) => form[key].trim() === "" || Number(form[key]) !== today[key])
}

/** The most that the server takes. */
const HIGHEST: Fares = { baseFare: 10_000, perKmFare: 1_000, minimumFare: 10_000, extraPassengerFare: 1_000 }

/** What is sent to the server, or null while something is missing or not allowed there. */
export function faresToSave(form: FareForm): UpdateFarePolicyBody | null {
  const name = form.name.trim()
  const allowed = (key: FareKey) => form[key].trim() !== "" && Number(form[key]) >= 0 && Number(form[key]) <= HIGHEST[key]
  return name.length >= 2 && name.length <= 100 && FARE_KEYS.every(allowed) ? { name, ...typedFares(form) } : null
}

/** What a ride costs, by the rule of the server. */
export function quote(fares: Fares, km: number, passengers: number): number {
  return Math.max(
    fares.minimumFare,
    Math.round(fares.baseFare + km * fares.perKmFare + Math.max(0, passengers - 1) * fares.extraPassengerFare),
  )
}

export function saveFares(queryClient: QueryClient) {
  const queryKey = getGetActiveFarePolicyQueryKey()
  return {
    mutationFn: (fares: UpdateFarePolicyBody) => limited((signal) => updateFarePolicy(fares, { signal }), GIVE_UP_MS),
    // Without internet it fails at once. A save that waits would change the fares much later.
    networkMode: "always" as const,
    onSuccess: (saved: Awaited<ReturnType<typeof updateFarePolicy>>) => {
      queryClient.setQueryData(queryKey, saved)
    },
    // Reads them again. After an error too: when only the answer got lost, the new fares are in
    // use all the same. This also drops an older answer on its way, which would bring the old ones back.
    onSettled: () => void queryClient.invalidateQueries({ queryKey }),
  }
}
