import type { ReactNode } from "react"
import { Volume2, VolumeX } from "lucide-react"
import { Button } from "@/components/ui/button"
import { SOUND_REFUSED, alarmTexts, soundTestedAbove, type AlarmLine } from "@/lib/sos-alarm"
import { cn } from "@/lib/utils"

/** The look of a yellow line over the whole width of the page. */
export const WARNING_LINE = "border-accent-strong/20 bg-accent/15 text-warning"

const LOOK = {
  good: { Icon: Volume2, className: "border-success/15 bg-success/7 text-success" },
  warning: { Icon: VolumeX, className: WARNING_LINE },
} as const

/**
 * A place for a text that changes, always as large as the longest of `texts`.
 * The first click anywhere on a page starts the sound, so what is said about
 * the sound changes while the mouse button is still down. If that moved the
 * page, the click would land beside what was pressed.
 */
export function SteadyText({ texts, status, children }: { texts: string[]; status?: boolean; children: ReactNode }) {
  return (
    <span className="grid min-w-0 items-center">
      {texts.map((text) => (
        <span key={text} aria-hidden="true" className="invisible [grid-area:1/1]">
          {text}
        </span>
      ))}
      <span role={status ? "status" : undefined} className="[grid-area:1/1]">
        {children}
      </span>
    </span>
  )
}

interface SosSoundLineProps {
  line: AlarmLine
  /** The last press of the button brought no sound. */
  refused: boolean
  /** It was pressed a moment ago, and the browser plays the alarm. */
  tested: boolean
  phone: boolean
  /** The sound works, and the line is gone in a moment: nobody could reach its button any more. */
  leaving: boolean
  onPress: () => void
}

/** That this computer can't ring for an SOS, on top of every page. No hooks, so tests can press its button. */
export function SosSoundLine({ line, refused, tested, phone, leaving, onPress }: SosSoundLineProps) {
  const { Icon, className } = LOOK[line.tone]
  return (
    <section
      aria-label="SOS sound"
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-1.5 text-sm font-semibold md:px-8 md:py-2", className)}
    >
      <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-44">
        <SteadyText texts={alarmTexts(phone)}>
          {refused ? SOUND_REFUSED : tested ? soundTestedAbove(phone) : line.text}
        </SteadyText>
      </div>
      <Button
        type="button"
        variant="outline"
        onClick={onPress}
        className={cn(
          "h-11 w-24 shrink-0 whitespace-normal bg-card px-3 leading-tight text-foreground md:h-8 md:w-auto md:whitespace-nowrap",
          // It stays while it is being pressed, and while the keyboard is on it.
          leaving && "invisible active:visible focus-visible:visible",
        )}
      >
        <SteadyText texts={["Turn the sound on"]}>
          {line.button}
          {line.button === "Test" && <span className="sr-only"> the SOS sound</span>}
        </SteadyText>
      </Button>
    </section>
  )
}
