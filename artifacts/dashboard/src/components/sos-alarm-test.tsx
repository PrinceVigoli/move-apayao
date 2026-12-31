import { useEffect, useState } from "react"
import { Volume2 } from "lucide-react"
import { SectionCard } from "@/components/section-card"
import { SteadyText } from "@/components/steady-text"
import { Button } from "@/components/ui/button"
import { SOUND_REFUSED, TESTED_SHOWN_MS, soundTested, testAlarm } from "@/lib/alarm-test"
import { isTouchDevice } from "@/lib/device"
import { cn } from "@/lib/utils"

/** Lets a person hear, on a quiet day, how loud this computer rings for an SOS. */
export function SosAlarmTest() {
  const phone = isTouchDevice()
  /** What the last press brought; null before it, when something else rings now, and after a while. */
  const [answer, setAnswer] = useState<{ rang: boolean } | null>(null)
  useEffect(() => {
    if (!answer) return
    const timer = setTimeout(() => setAnswer(null), TESTED_SHOWN_MS)
    return () => clearTimeout(timer)
  }, [answer])
  const press = async () => {
    setAnswer(null)
    const rang = await testAlarm()
    if (rang !== null) setAnswer({ rang })
  }
  return (
    <SectionCard
      title="The alarm for an SOS"
      description={`When a driver presses SOS, ${
        phone
          ? "this phone rings, but only while MOVE Apayao is open on the screen."
          : "this computer rings. Keep MOVE Apayao open in the browser, on any page, and keep the computer awake."
      } ${
        phone ? "Tap the page" : "Click on the page"
      } once after you open it: before that, the browser allows no sound. Test the alarm in the morning: only you can ${
        phone ? "notice if the phone is in silent mode" : "hear if the loudspeaker is on"
      }.`}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="button" variant="outline" onClick={() => void press()} className="h-11 min-w-44 gap-2">
          <Volume2 className="h-4 w-4" aria-hidden="true" />
          Test the alarm
        </Button>
        <div className={cn("text-sm font-medium", answer?.rang === false && "text-destructive-strong")}>
          <SteadyText texts={[soundTested(phone), SOUND_REFUSED]} status>
            {answer && (answer.rang ? soundTested(phone) : SOUND_REFUSED)}
          </SteadyText>
        </div>
      </div>
    </SectionCard>
  )
}
