import type { ReactNode } from "react"
import { Link } from "wouter"
import type { EjeepDriver } from "@workspace/api-client-react"
import { PhoneLink } from "@/components/ejeep-boxes"
import { SMALL_BUTTON } from "@/components/ejeep-trips"
import type { EjeepRequest } from "@/components/ejeep-window"
import { Button } from "@/components/ui/button"
import { DRIVER_PROBLEM, dutyWords } from "@/lib/ejeep-day"

/** What stands beside the trips: the driver, the way to the stops, and the switch. Without hooks, for their tests. */

function Part({ children, action }: { children: ReactNode; action: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-5 py-4 text-[13px] text-muted-foreground">
      <div className="min-w-0 space-y-0.5">{children}</div>
      {action}
    </div>
  )
}

const TITLE = "text-sm font-bold text-foreground"

export function EjeepDriverPart({
  driver,
  now,
  onAsk,
}: {
  driver: EjeepDriver
  now: Date
  onAsk: (request: EjeepRequest) => void
}) {
  const { phone, problem } = driver
  const name = driver.name?.trim() || "Name not known"
  return (
    <Part
      action={
        <Button variant="outline" size="sm" className={SMALL_BUTTON} onClick={() => onAsk({ kind: "driver" })}>
          Change driver
        </Button>
      }
    >
      <h2>Driver</h2>
      <p className={TITLE}>{name}</p>
      <p>{dutyWords(driver, now)}</p>
      {phone ? (
        <PhoneLink phone={phone} who={name} className="font-normal text-muted-foreground" />
      ) : (
        <p>No phone number is saved.</p>
      )}
      {problem && <p className="font-medium text-warning">{DRIVER_PROBLEM[problem]}</p>}
    </Part>
  )
}

export function EjeepStopsPart() {
  return (
    <Part
      action={
        <Button asChild variant="outline" size="sm" className={SMALL_BUTTON}>
          <Link href="/loops/stops" aria-label="Open: Stops and road">
            Open
          </Link>
        </Button>
      }
    >
      <h2 className={TITLE}>Stops and road</h2>
    </Part>
  )
}

export function EjeepSwitchPart({ isOn, onAsk }: { isOn: boolean; onAsk: (request: EjeepRequest) => void }) {
  return (
    <Part
      action={
        <Button variant="outline" size="sm" className={SMALL_BUTTON} onClick={() => onAsk({ kind: "switch" })}>
          {isOn ? "Switch off" : "Switch on"}
        </Button>
      }
    >
      <h2 className={TITLE}>{isOn ? "Passengers can book the e-jeep" : "Passengers can't book the e-jeep"}</h2>
      <p>
        {isOn
          ? "Switch it off when the e-jeep does not run for a longer time."
          : // The title of the app's own page while the e-jeep is off.
            "They read: Your daily ride is coming soon."}
      </p>
    </Part>
  )
}
