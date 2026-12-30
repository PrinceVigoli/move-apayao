import { Fragment, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getListEmergencyPhonesQueryKey,
  getListOfficePhonesQueryKey,
  limited,
  updateEmergencyPhone,
  updateOfficePhone,
  useListEmergencyPhones,
  useListOfficePhones,
  type EmergencyPhonesResponse,
  type OfficePhoneArea,
  type OfficePhonesResponse,
} from "@workspace/api-client-react"
import {
  changedNumbers,
  hasUnsavedEmergencyNumber,
  ownerName,
  withSavedEmergencyNumber,
  type EmergencyPhoneEdits,
} from "@/lib/emergency-phones"
import { loadState } from "@/lib/load-state"
import {
  LEAVE_MESSAGE,
  NO_EDITS,
  areaName,
  hasUnsavedNumber,
  phoneToSend,
  saveErrorText,
  saveFailed,
  saved,
  saving,
  typed,
  withSavedRow,
  type OfficePhoneEdits,
} from "@/lib/office-phone"
import { GIVE_UP_MS } from "@/lib/request-error"
import { changeLoaded } from "@/lib/change-loaded"
import { askWaitsAgain } from "@/lib/waits-query"
import { useAddressChoices } from "@/hooks/use-address-choices"
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes"
import { EMERGENCY_CARD_TITLE, EmergencyPhonesCard } from "@/components/emergency-phones-card"
import { navIcon } from "@/components/nav-icons"
import { OFFICE_CARD_TITLE, OfficePhoneCard } from "@/components/office-phone-card"
import { PageHeader } from "@/components/page-header"
import { ErrorState, LoadingState } from "@/components/query-state"
import { SectionCard } from "@/components/section-card"

const queryKey = getListOfficePhonesQueryKey()
const emergencyKey = getListEmergencyPhonesQueryKey()

/** Which card stands on top. The line "Emergency numbers are missing" on the first page opens "?show=emergency". */
const CHOICES = { show: ["drivers", "emergency"] } as const

/**
 * The MOVE office number behind the drivers' "Call the office" buttons, and
 * the numbers the office itself calls when a driver needs help. The same page
 * for both kinds of admin: the server's answer says which ones this one may
 * change.
 */
export default function PhoneNumbersPage() {
  const [{ show }] = useAddressChoices(CHOICES)
  const queryClient = useQueryClient()
  const office = useListOfficePhones()
  const emergency = useListEmergencyPhones()
  const notUpToDate = [office, emergency].filter((query) => loadState(query) === "old")
  const [edits, setEdits] = useState<OfficePhoneEdits>(NO_EDITS)
  const [emergencyEdits, setEmergencyEdits] = useState<EmergencyPhoneEdits>(NO_EDITS)
  const [announcement, setAnnouncement] = useState("")
  useUnsavedChangesGuard(
    hasUnsavedNumber(office.data, edits) || hasUnsavedEmergencyNumber(emergency.data, emergencyEdits),
    LEAVE_MESSAGE,
  )

  const save = async (area: OfficePhoneArea) => {
    const phone = phoneToSend(edits.drafts[area] ?? "")
    setEdits((current) => saving(current, area))
    setAnnouncement("")
    try {
      const row = await limited((signal) => updateOfficePhone(area, { phone }, { signal }), GIVE_UP_MS)
      // A read that started before the save must not put the old number back.
      await queryClient.cancelQueries({ queryKey })
      changeLoaded(queryClient, { queryKey }, (old: OfficePhonesResponse) => withSavedRow(old, row))
      setEdits((current) => saved(current, area, row.updatedAt))
      setAnnouncement(`${areaName(area)}: ${row.phone ? "the number is saved" : "the number is removed"}.`)
    } catch (failure) {
      setEdits((current) => saveFailed(current, area, saveErrorText(failure)))
    } finally {
      void queryClient.invalidateQueries({ queryKey })
      askWaitsAgain(queryClient)
    }
  }

  // The numbers of an area are saved each on its own: when one is refused, the others are kept.
  const saveEmergency = async (area: OfficePhoneArea) => {
    const numbers = changedNumbers(emergency.data, emergencyEdits, area)
    setEmergencyEdits((current) => numbers.reduce((edits, { key }) => saving(edits, key), current))
    setAnnouncement("")
    const results = await Promise.all(
      numbers.map(async ({ key, kind, phone }) => {
        try {
          const row = await limited((signal) => updateEmergencyPhone(area, kind, { phone }, { signal }), GIVE_UP_MS)
          await queryClient.cancelQueries({ queryKey: emergencyKey })
          changeLoaded(queryClient, { queryKey: emergencyKey }, (old: EmergencyPhonesResponse) => withSavedEmergencyNumber(old, row))
          setEmergencyEdits((current) => saved(current, key, row.updatedAt))
          return true
        } catch (failure) {
          setEmergencyEdits((current) => saveFailed(current, key, saveErrorText(failure)))
          return false
        }
      }),
    )
    if (results.every(Boolean)) setAnnouncement(`The numbers of ${ownerName(area)} are saved.`)
    void queryClient.invalidateQueries({ queryKey: emergencyKey })
    askWaitsAgain(queryClient)
  }

  const cards = [
    <Fragment key="drivers">
      {office.data ? (
        <OfficePhoneCard
          list={office.data}
          edits={edits}
          now={new Date()}
          onType={(area, text) => setEdits((current) => typed(current, area, text))}
          onSave={(area) => void save(area)}
        />
      ) : loadState(office) === "loading" ? (
        <SectionCard title={OFFICE_CARD_TITLE}>
          <LoadingState label="Loading the office phone numbers" rows={4} />
        </SectionCard>
      ) : (
        <ErrorState
          title="The office phone numbers could not be loaded"
          message="Drivers' apps keep the number they already have. The page keeps trying."
          onRetry={() => office.refetch()}
          retrying={office.isFetching}
        />
      )}
    </Fragment>,
    <Fragment key="emergency">
      {emergency.data ? (
        <EmergencyPhonesCard
          list={emergency.data}
          edits={emergencyEdits}
          now={new Date()}
          onType={(key, text) => setEmergencyEdits((current) => typed(current, key, text))}
          onSave={(area) => void saveEmergency(area)}
        />
      ) : loadState(emergency) === "loading" ? (
        <SectionCard title={EMERGENCY_CARD_TITLE}>
          <LoadingState label="Loading the numbers of the police, the rescue team and the hospital" rows={4} />
        </SectionCard>
      ) : (
        <ErrorState
          title="The numbers of the police, the rescue team and the hospital could not be loaded"
          message="Call 911 when somebody needs help now. The page keeps trying."
          onRetry={() => emergency.refetch()}
          retrying={emergency.isFetching}
        />
      )}
    </Fragment>,
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        title="Office phone"
        icon={navIcon("/office-phone")}
        description="The number that drivers call, and the numbers the office calls when a driver needs help."
        meta="Times are Manila time"
      />
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      {notUpToDate.length > 0 && (
        <ErrorState
          compact
          title="The numbers are not up to date"
          message="The last try to load them did not work. The page keeps trying."
          onRetry={() => notUpToDate.forEach((query) => void query.refetch())}
          retrying={notUpToDate.some((query) => query.isFetching)}
        />
      )}
      {show === "emergency" ? cards.reverse() : cards}
    </div>
  )
}
