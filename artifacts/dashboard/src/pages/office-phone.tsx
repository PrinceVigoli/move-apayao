import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getListOfficePhonesQueryKey,
  updateOfficePhone,
  useListOfficePhones,
  type OfficePhoneArea,
  type OfficePhonesResponse,
} from "@workspace/api-client-react"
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
} from "@/lib/office-phone"
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes"
import { navIcon } from "@/components/nav-icons"
import { OfficePhoneCard } from "@/components/office-phone-card"
import { PageHeader } from "@/components/page-header"
import { ErrorState, LoadingState } from "@/components/query-state"
import { SectionCard } from "@/components/section-card"

const queryKey = getListOfficePhonesQueryKey()

/**
 * The MOVE office number behind the drivers' "Call the office" buttons. The
 * same page for both kinds of admin: the server's answer says which rows this
 * one may change.
 */
export default function OfficePhonePage() {
  const queryClient = useQueryClient()
  const { data: list, isLoading, isFetching, error, refetch } = useListOfficePhones()
  const [edits, setEdits] = useState(NO_EDITS)
  const [announcement, setAnnouncement] = useState("")
  useUnsavedChangesGuard(hasUnsavedNumber(list, edits), LEAVE_MESSAGE)

  const save = async (area: OfficePhoneArea) => {
    const phone = phoneToSend(edits.drafts[area] ?? "")
    setEdits((current) => saving(current, area))
    setAnnouncement("")
    try {
      const row = await updateOfficePhone(area, { phone })
      // A read that started before the save must not put the old number back.
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData<OfficePhonesResponse>(queryKey, (old) => withSavedRow(old, row))
      setEdits((current) => saved(current, row))
      setAnnouncement(`${areaName(area)}: ${row.phone ? "the number is saved" : "the number is removed"}.`)
    } catch (failure) {
      setEdits((current) => saveFailed(current, area, saveErrorText(failure)))
    } finally {
      void queryClient.invalidateQueries({ queryKey })
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Office phone"
        icon={navIcon("/office-phone")}
        description="The number behind the call buttons in the drivers' apps."
        meta="Times are Manila time"
      />
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      {list ? (
        <OfficePhoneCard
          list={list}
          edits={edits}
          now={new Date()}
          onType={(area, text) => setEdits((current) => typed(current, area, text))}
          onSave={(area) => void save(area)}
        />
      ) : isLoading ? (
        <SectionCard title="Office phone">
          <LoadingState label="Loading the office phone numbers" rows={4} />
        </SectionCard>
      ) : (
        <ErrorState
          title="The office phone numbers could not be loaded"
          message="Drivers' apps keep the number they already have."
          details={error?.message}
          onRetry={() => refetch()}
          retrying={isFetching}
        />
      )}
    </div>
  )
}
