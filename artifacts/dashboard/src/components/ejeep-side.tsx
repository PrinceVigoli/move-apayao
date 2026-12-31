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

/** Balanced: a full first line would end in "e-", with "jeep" alone in the next one. */
const TITLE = "text-balance text-sm font-bold text-foreground"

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

const CAN_NOT_BOOK = "Passengers can't book the e-jeep"

export function EjeepSwitchPart({
  isOn,
  mayDrive,
  onAsk,
}: {
  isOn: boolean
  /** Without a driver who may start a trip the app offers no e-jeep, also while it is switched on. */
  mayDrive: boolean
  onAsk: (request: EjeepRequest) => void
}) {
  const [title, text] = !isOn
    ? // The title of the app's own page while the e-jeep is off.
      [CAN_NOT_BOOK, "They read: Your daily ride is coming soon."]
    : mayDrive
      ? ["Passengers can book the e-jeep", "Switch it off when the e-jeep does not run for a longer time."]
      : [CAN_NOT_BOOK, "Nobody may drive it now. Choose another driver, then they can book again."]
  return (
    <Part
      action={
        <Button variant="outline" size="sm" className={SMALL_BUTTON} onClick={() => onAsk({ kind: "switch" })}>
          {isOn ? "Switch off" : "Switch on"}
        </Button>
      }
    >
      <h2 className={TITLE}>{title}</h2>
      <p>{text}</p>
    </Part>
  )
}
