import { useEffect, useMemo, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { getGetAdminFixedLoopServiceQueryKey } from "@workspace/api-client-react"
import type { AdminFixedLoopService, AdminFixedLoopServiceResponse } from "@workspace/api-client-react"
import { AlertTriangle, Loader2 } from "lucide-react"
import {
  ASK_TEXT,
  ROAD_DIRECTIONS,
  ROAD_LINE_BADGE,
  ROAD_STOPS,
  UNSAVED_TEXT,
  asksFirst,
  pinnedRouteStops,
  roadDirectionLabel,
  roadLineErrorText,
  roadLineState,
  runRoadLineAction,
  type RoadDirection,
  type RoadLineAction,
  type RoadLines,
} from "@/lib/ejeep-road-line"
import { useToast } from "@/hooks/use-toast"
import { SectionCard } from "@/components/section-card"
import { ToneBadge } from "@/components/status-badge"
import { RouteStopsMap, type RouteStop } from "@/components/route-map-picker"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

interface CardProps {
  /** The service as the server last sent it, not the editor's draft. */
  service: AdminFixedLoopService
  /** The editor has stop changes that are not saved: the line belongs to the saved stops. */
  unsaved: boolean
}

/**
 * The road the e-jeep takes, per direction. An admin makes the line and says
 * once per direction that it is right; only then can passengers pick a spot on
 * it. A server from before release 2 sends no `roadLines`: no card.
 */
export function EjeepRoadLineCard({ service, unsaved }: CardProps) {
  if (!service.roadLines) return null
  return <RoadLineCard service={service} lines={service.roadLines} unsaved={unsaved} />
}

function RoadLineCard({ service, lines, unsaved }: CardProps & { lines: RoadLines }) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [direction, setDirection] = useState<RoadDirection>("outbound")
  const [busy, setBusy] = useState<RoadLineAction | null>(null)
  const [asking, setAsking] = useState<RoadLineAction | null>(null)
  /** About the stops as they were then; saving new stops takes it away. */
  const [error, setError] = useState<{ text: string; version: string } | null>(null)
  const [finished, setFinished] = useState(0)
  const textRef = useRef<HTMLParagraphElement>(null)

  // The pressed button is off or gone by now. Move on to the new text, unless
  // the admin is already somewhere else.
  useEffect(() => {
    if (finished > 0 && (!document.activeElement || document.activeElement === document.body)) textRef.current?.focus()
  }, [finished])

  // Kept while nothing changes, or the map would move back on every keystroke in the editor.
  const saved = service[ROAD_STOPS[direction]]
  const stops = useMemo(() => pinnedRouteStops(saved), [saved])

  const run = async (action: RoadLineAction) => {
    setBusy(action)
    setError(null)
    const queryKey = getGetAdminFixedLoopServiceQueryKey()
    try {
      const next = await runRoadLineAction(action, direction, lines[direction])
      // A read that started before the change must not put the old line back.
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData<AdminFixedLoopServiceResponse>(queryKey, (old) => (old ? { ...old, service: next } : old))
      toast(
        action === "confirm"
          ? { title: `Road confirmed: ${roadDirectionLabel(direction)}` }
          : { title: "Road line made", description: "Check the map in both directions." },
      )
    } catch (failure) {
      setError({ text: roadLineErrorText(action, failure), version: service.version })
    } finally {
      setBusy(null)
      setFinished((n) => n + 1)
      void queryClient.invalidateQueries({ queryKey })
    }
  }

  return (
    <RoadLineCardView
      lines={lines}
      stops={stops}
      direction={direction}
      unsaved={unsaved}
      busy={busy}
      error={error?.version === service.version ? error.text : null}
      asking={asking}
      textRef={textRef}
      onDirection={(next) => {
        setDirection(next)
        setError(null)
      }}
      onAction={(action) => (asksFirst(action, lines) ? setAsking(action) : void run(action))}
      onAnswer={(yes) => {
        setAsking(null)
        if (yes && asking) void run(asking)
      }}
    />
  )
}

interface ViewProps {
  lines: RoadLines
  /** The pinned stops of `direction`. */
  stops: RouteStop[]
  direction: RoadDirection
  unsaved: boolean
  busy: RoadLineAction | null
  error: string | null
  /** The action waiting for an answer in the question box. */
  asking: RoadLineAction | null
  textRef?: React.Ref<HTMLParagraphElement>
  onDirection: (direction: RoadDirection) => void
  onAction: (action: RoadLineAction) => void
  onAnswer: (yes: boolean) => void
}

/** The card as drawn. No hooks, so tests can press its buttons without a browser. */
export function RoadLineCardView({
  lines,
  stops,
  direction,
  unsaved,
  busy,
  error,
  asking,
  textRef,
  onDirection,
  onAction,
  onAnswer,
}: ViewProps) {
  const line = lines[direction]
  const state = roadLineState(line)
  const off = unsaved || busy !== null

  return (
    <SectionCard
      headingLevel={3}
      title="Road line"
      description="The road between the stops. Passengers can be picked up anywhere on a confirmed line."
      className="shadow-none"
    >
      <Tabs value={direction} onValueChange={(value) => onDirection(value as RoadDirection)}>
        <TabsList className="h-auto flex-wrap justify-start" aria-label="Direction">
          {ROAD_DIRECTIONS.map((d) => {
            const badge = ROAD_LINE_BADGE[lines[d].status]
            return (
              // One line at a time: an answer belongs to the direction on screen.
              <TabsTrigger key={d} value={d} disabled={busy !== null} className="min-h-10 gap-2">
                {roadDirectionLabel(d)}
                {badge && <ToneBadge tone={badge.tone}>{badge.label}</ToneBadge>}
              </TabsTrigger>
            )
          })}
        </TabsList>
        <TabsContent value={direction} className="space-y-3">
          <p ref={textRef} tabIndex={-1} className="rounded text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {state.text}
          </p>
          {state.notes.map((note) => (
            <p key={note} className="flex gap-2 text-sm text-foreground/80">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <span>{note}</span>
            </p>
          ))}
          <div className="space-y-1">
            <RouteStopsMap stops={stops} routePolyline={line.polyline} requireLine />
            {line.polyline && <p className="text-xs text-muted-foreground">© OpenStreetMap contributors</p>}
          </div>
          {error && (
            <p role="alert" className="text-sm font-medium text-destructive-strong">
              {error}
            </p>
          )}
          {unsaved && state.buttons.length > 0 && (
            <p id="ejeep-road-line-unsaved" className="text-sm text-muted-foreground">
              {UNSAVED_TEXT}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {state.buttons.map(({ action, label }, index) => (
              <Button
                key={action}
                type="button"
                variant={index === 0 && action !== "build" ? "default" : "outline"}
                className="gap-2"
                disabled={off}
                aria-describedby={unsaved ? "ejeep-road-line-unsaved" : undefined}
                onClick={() => onAction(action)}
              >
                {busy === action && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {label}
              </Button>
            ))}
          </div>
        </TabsContent>
      </Tabs>

      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && onAnswer(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Make a new road line?</AlertDialogTitle>
            <AlertDialogDescription>{ASK_TEXT}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button type="button" disabled={off} onClick={() => onAnswer(true)}>
              Build it
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SectionCard>
  )
}
