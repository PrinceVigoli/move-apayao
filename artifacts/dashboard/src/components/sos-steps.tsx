import { memo, useId, type ReactNode } from "react"
import { Link } from "wouter"
import { OfficePhoneArea, type AdminSos, type AdminSosLocation } from "@workspace/api-client-react"
import { Check, Phone } from "lucide-react"
import { OsmCredit } from "@/components/osm-credit"
import { SectionCard } from "@/components/section-card"
import { TONE_SOFT } from "@/components/tone"
import { Button } from "@/components/ui/button"
import type { SosAction } from "@/lib/sos"
import { callName, phoneWords, placeAge, placeWords, takenWords, townDoubt, type HelpNumber } from "@/lib/sos-words"
import { formatCoordinates } from "@/lib/trip-chat"
import { cn } from "@/lib/utils"

const BIG_BUTTON = "h-12 w-full text-base"

/** A number in words with its button: on most office computers "Call" does nothing, so the number is read. */
export function CallRow({
  whom,
  label,
  phone,
  main = false,
}: {
  whom: string
  /** Left out where the line above already says whose number it is. */
  label?: string
  phone: string
  /** This is the next thing to do. */
  main?: boolean
}) {
  const number = phoneWords(phone)
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        {label && <p className="text-sm text-muted-foreground">{label}</p>}
        <p className={cn("font-semibold tabular-nums", main ? "text-xl" : "text-lg")}>{number}</p>
      </div>
      <Button asChild variant={main ? "default" : "outline"} className="h-11 shrink-0 gap-1.5">
        <a href={`tel:${phone}`} aria-label={`Call ${whom}, ${number}`}>
          <Phone className="h-4 w-4" aria-hidden="true" />
          Call
        </a>
      </Button>
    </div>
  )
}

function Step({ n, title, done = false, children }: { n: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span
        className={cn(
          "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold",
          TONE_SOFT[done ? "success" : "danger"],
        )}
        aria-hidden="true"
      >
        {done ? <Check className="h-4 w-4" /> : n}
      </span>
      <div className="min-w-0 flex-1 space-y-3">
        <h3 className="pt-1 text-base font-semibold leading-6">{title}</h3>
        {children}
      </div>
    </li>
  )
}

/** Memo: the page counts every second, and that must not disturb a list that somebody has open. */
const TownChoice = memo(function TownChoice({
  town,
  onTown,
}: {
  town: OfficePhoneArea
  onTown: (town: OfficePhoneArea) => void
}) {
  const id = useId()
  return (
    <div className="flex items-center gap-2 text-sm">
      <label htmlFor={id} className="shrink-0 text-muted-foreground">
        Numbers for
      </label>
      <select
        id={id}
        value={town}
        onChange={(event) => onTown(event.target.value as OfficePhoneArea)}
        data-typed-for-now
        className="h-11 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:h-9 sm:text-sm"
      >
        {Object.values(OfficePhoneArea).map((area) => (
          <option key={area} value={area}>
            {area === "province" ? "The province" : area}
          </option>
        ))}
      </select>
    </div>
  )
})

/** What there is to read to the police: the place in words, else the numbers, and how old it is. */
function PlaceToRead({ location, sinceRead }: { location: AdminSosLocation; sinceRead: number }) {
  const words = placeWords(location.near)
  const age = placeAge(location, sinceRead)
  return (
    <div className="rounded-md bg-surface-sunken px-3 py-2">
      <p className="font-semibold">{words ?? formatCoordinates(location.lat, location.lon)}</p>
      <p className={cn("text-sm", age.old ? "font-medium text-warning" : "text-muted-foreground")}>{age.text}</p>
      {words && <OsmCredit />}
    </div>
  )
}

/** The four steps of an open SOS. Without hooks, so that its tests can press the buttons. */
export function SosSteps({
  sos,
  now,
  sinceRead,
  mayClose,
  town,
  onTown,
  help,
  mayChangeNumbers,
  provincePhone,
  onAct,
}: {
  sos: AdminSos
  now: Date
  /** Seconds since the server sent `sos`. */
  sinceRead: number
  /** Only the provincial office closes an SOS. */
  mayClose: boolean
  /** Whose numbers are shown. */
  town: OfficePhoneArea
  onTown: (town: OfficePhoneArea) => void
  help: readonly HelpNumber[] | "loading" | "failed"
  /** This admin can save the missing numbers of `town`. */
  mayChangeNumbers: boolean
  /** The number of the provincial office, for a town admin. Undefined while it loads. */
  provincePhone: string | null | undefined
  onAct: (action: SosAction) => void
}) {
  const name = callName(sos.driver.name)
  const taken = takenWords(sos, now)
  const place = sos.latestLocation
  const doubt = townDoubt(sos, town, sinceRead)
  // The phone opens the old SOS as long as there is one, and sends nothing.
  const whyClose = `Until then ${name} can't send a new one.`

  return (
    <SectionCard title="What to do now">
      <ol className="space-y-6">
        <Step n={1} title="Say that you take it" done={taken !== null}>
          {taken ? (
            <p>{taken}</p>
          ) : (
            <>
              <p>{`Then the others know, and ${name} sees that help is coming.`}</p>
              <Button className={BIG_BUTTON} onClick={() => onAct("acknowledge")}>
                I take it
              </Button>
            </>
          )}
        </Step>

        <Step n={2} title={`Call ${name}`}>
          {sos.driver.phone ? (
            <>
              <CallRow whom={name} phone={sos.driver.phone} main={taken !== null} />
              <p className="text-sm text-muted-foreground">
                Ask what happened and when: without signal a phone sends the SOS later.
              </p>
            </>
          ) : (
            <p>No phone number is saved for this driver.</p>
          )}
        </Step>

        <Step n={3} title="No answer, or help is needed?">
          <p>
            {place
              ? "Call one of these and read the place to them."
              : "Call one of these. The phone has not sent a place, so tell them who the driver is, the vehicle and the ride."}
          </p>
          {/* Beside the steps from xl on; before that the place is further down the page. */}
          {place && (
            <div className="xl:hidden">
              <PlaceToRead location={place} sinceRead={sinceRead} />
            </div>
          )}
          {doubt && <p className="text-sm font-medium text-warning">{doubt}</p>}
          <div className="space-y-3">
            {help === "loading" && <p className="text-sm text-muted-foreground">Loading the other numbers…</p>}
            {help === "failed" && (
              <p className="text-sm font-medium text-warning">
                The numbers of the police, the rescue team and the hospital could not be loaded. It is tried again by
                itself.
              </p>
            )}
            {typeof help !== "string" &&
              help.map(({ kind, label, phone }) =>
                phone ? (
                  <CallRow key={kind} whom={label} label={label} phone={phone} />
                ) : (
                  <div key={kind}>
                    <p className="text-sm text-muted-foreground">{label}</p>
                    <p>No number is saved.</p>
                  </div>
                ),
              )}
            <CallRow whom="the emergency number" label="Emergency number" phone="911" />
          </div>
          {typeof help !== "string" && (
            <>
              {mayChangeNumbers && help.some((row) => !row.phone) && (
                <p className="text-sm text-muted-foreground">
                  {"Missing numbers can be saved on the page "}
                  <Link
                    href="/office-phone?show=emergency"
                    className="font-medium text-primary-strong underline underline-offset-4"
                  >
                    Office phone
                  </Link>
                  {', under "Police, rescue team and hospital".'}
                </p>
              )}
              <TownChoice town={town} onTown={onTown} />
            </>
          )}
        </Step>

        <Step n={4} title="Is the driver safe?">
          {mayClose ? (
            <>
              <p>{`Write what happened and close the SOS. ${whyClose}`}</p>
              <Button variant="outline" className={BIG_BUTTON} onClick={() => onAct("resolve")}>
                Close the SOS
              </Button>
            </>
          ) : (
            <>
              <p>{`Tell the provincial office. It closes the SOS. ${whyClose}`}</p>
              {provincePhone ? (
                <CallRow whom="the provincial office" label="Provincial office" phone={provincePhone} />
              ) : provincePhone === null ? (
                <p>The number of the provincial office is not here. Use the one that you know.</p>
              ) : (
                <p className="text-sm text-muted-foreground">Loading the number…</p>
              )}
            </>
          )}
        </Step>
      </ol>
    </SectionCard>
  )
}
