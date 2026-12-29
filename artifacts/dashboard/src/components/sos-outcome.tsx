import type { AdminSos } from "@workspace/api-client-react"
import { SectionCard } from "@/components/section-card"
import { CallRow } from "@/components/sos-steps"
import { CLOSING_WORDS, callName, closedWords, takenWords } from "@/lib/sos-words"

/** A closed SOS: who took it, who closed it, and what the office wrote about it. */
export function SosOutcome({ sos, now }: { sos: AdminSos; now: Date }) {
  const name = callName(sos.driver.name)
  const note = sos.closingNote?.trim()
  return (
    <SectionCard title="What happened">
      <div className="space-y-4">
        <div className="space-y-1">
          <p>{takenWords(sos, now) ?? "Nobody took it."}</p>
          <p>{closedWords(sos, now)}</p>
        </div>
        <dl className="space-y-3">
          {!sos.cancelledByReporter && (
            <div>
              <dt className="text-sm text-muted-foreground">How it ended</dt>
              <dd className="font-medium">{sos.closingResult ? CLOSING_WORDS[sos.closingResult] : "Not written"}</dd>
            </div>
          )}
          {note && (
            <div>
              <dt className="text-sm text-muted-foreground">What the office wrote</dt>
              <dd className="whitespace-pre-wrap break-words">{note}</dd>
            </div>
          )}
        </dl>
        {sos.driver.phone && <CallRow whom={name} label={`Phone of ${name}`} phone={sos.driver.phone} />}
      </div>
    </SectionCard>
  )
}
