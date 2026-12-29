/**
 * Sends "I take it" and "Close the SOS" and puts the answer into every view of
 * that SOS, so that the office reads the new state at once and not only after
 * the next poll.
 */
import type { QueryClient } from "@tanstack/react-query"
import {
  acknowledgeSos,
  getAdminSos,
  getGetAdminSosQueryKey,
  getGetAdminSosTrailQueryKey,
  getListActiveSosQueryKey,
  getListIncidentsQueryKey,
  limited,
  updateIncident,
  type AdminSos,
  type AdminSosListResponse,
  type AdminSosResponse,
  type SosClosingResult,
} from "@workspace/api-client-react"
import { sosActionErrorCopy, sosActionSuccessCopy, type SosAction, type SosCopy } from "./sos"

/** A connection that hangs is given up after this time, so that the button works again. */
const GIVE_UP_MS = 20_000

export interface SosActionInput {
  id: number
  action: SosAction
  /** Only with "resolve": how it ended, and what the office wrote about it. */
  closing?: { result: SosClosingResult; note: string }
  /** The admin who presses; the answer to closing names nobody. */
  me: { id: string; name: string | null } | null
}

/** `again`: pressing once more can work. Not when somebody else was first. */
export type SosActionResult = { ok: true; copy: SosCopy } | { ok: false; copy: SosCopy; again: boolean }

/** The SOS as this browser last read it: from its own page, else from the list. */
export function cachedSos(queryClient: QueryClient, id: number): AdminSos | undefined {
  return (
    queryClient.getQueryData<AdminSosResponse>(getGetAdminSosQueryKey(id))?.sos ??
    queryClient.getQueryData<AdminSosListResponse>(getListActiveSosQueryKey())?.items.find((sos) => sos.id === id)
  )
}

/** Whether the alarm goes on after this SOS is taken. */
export function anotherWaits(queryClient: QueryClient, id: number): boolean {
  const list = queryClient.getQueryData<AdminSosListResponse>(getListActiveSosQueryKey())
  return list?.items.some((sos) => sos.status === "open" && sos.id !== id) ?? false
}

function show(queryClient: QueryClient, sos: AdminSos) {
  const list = getListActiveSosQueryKey()
  queryClient.setQueryData<AdminSosResponse>(getGetAdminSosQueryKey(sos.id), { sos })
  queryClient.setQueryData<AdminSosListResponse>(
    list,
    (old) =>
      old && {
        ...old,
        items: old.items.flatMap((item) => (item.id !== sos.id ? [item] : sos.status === "resolved" ? [] : [sos])),
      },
    // `serverTime` still belongs to the moment when the list was read.
    { updatedAt: queryClient.getQueryState(list)?.dataUpdatedAt },
  )
}

export async function sendSosAction(
  queryClient: QueryClient,
  { id, action, closing, me }: SosActionInput,
): Promise<SosActionResult> {
  try {
    if (action === "acknowledge") {
      const { sos, idempotentReplay } = await limited((signal) => acknowledgeSos(id, { signal }), GIVE_UP_MS)
      show(queryClient, sos)
      return { ok: true, copy: sosActionSuccessCopy(action, idempotentReplay === true) }
    }
    const note = closing?.note.trim()
    const { report } = await limited(
      (signal) =>
        updateIncident(
          id,
          { status: "resolved", ...(closing && { closingResult: closing.result }), ...(note && { closingNote: note }) },
          { signal },
        ),
      GIVE_UP_MS,
    )
    const known = cachedSos(queryClient, id)
    if (known) {
      show(queryClient, {
        ...known,
        status: "resolved",
        resolvedAt: report.resolvedAt ?? null,
        resolvedBy: me,
        closingResult: report.closingResult ?? null,
        closingNote: report.closingNote ?? null,
      })
    }
    return { ok: true, copy: sosActionSuccessCopy(action, false) }
  } catch (error) {
    const { status, data } = (error ?? {}) as { status?: number; data?: { sos?: AdminSos } | null }
    let sos = data?.sos
    if (status === 409 && !sos) {
      // Closing is refused with only the id of the admin who was first, and the office wants the name.
      sos = await limited((signal) => getAdminSos(id, { signal }), 5_000).then((read) => read.sos, () => undefined)
    }
    if (status === 409 && sos) show(queryClient, sos)
    return {
      ok: false,
      copy: sosActionErrorCopy({ status, data: { ...data, sos } }, action, me?.id),
      again: ![403, 404, 409].includes(status ?? 0),
    }
  } finally {
    // Whatever happened: read everything again, but let nobody wait for it. This
    // also drops an older answer on its way, which would bring the old state back.
    for (const queryKey of [
      getListActiveSosQueryKey(),
      getGetAdminSosQueryKey(id),
      getGetAdminSosTrailQueryKey(id),
      getListIncidentsQueryKey(),
    ]) void queryClient.invalidateQueries({ queryKey })
  }
}
