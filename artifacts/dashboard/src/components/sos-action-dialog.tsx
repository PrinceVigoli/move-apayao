import { useLayoutEffect, useRef, useState, type RefObject } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Link, useLocation } from "wouter"
import type { SosClosingResult } from "@workspace/api-client-react"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { CallRow } from "@/components/sos-steps"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useReturnFocus } from "@/hooks/use-return-focus"
import { useToast } from "@/hooks/use-toast"
import { sosDetailPath, type SosAction, type SosCopy } from "@/lib/sos"
import { anotherWaits, cachedSos, sendSosAction } from "@/lib/sos-send"
import { CLOSING_WORDS, callName } from "@/lib/sos-words"
import { cn } from "@/lib/utils"

export interface SosActionRequest {
  id: number
  action: SosAction
  /** The SOS in one line; shown when the driver's name is not known. */
  label: string
}

interface Draft {
  result: SosClosingResult | null
  note: string
}
const NOTHING_TYPED: Draft = { result: null, note: "" }
/**
 * What each admin typed to close an SOS, until it is closed. The window itself
 * sends people away when another driver needs help.
 */
const typed = new Map<string, Draft>()

/** The server's limit. */
const NOTE_MAX = 300
const CHOICES = Object.entries(CLOSING_WORDS) as [SosClosingResult, string][]

/**
 * The two questions of an SOS: "Do you take it?" and "How did it end?" A failed
 * press stays here with everything that was typed. After "I take it" the window
 * shows whom to call, unless the page below it does. When somebody else was
 * first, "I take it" closes with that news; the closing note stays readable.
 */
export function SosActionDialog({
  request,
  onClose,
  me = null,
  focusAfter,
}: {
  /** A new object for each time it opens; null while it is closed. */
  request: SosActionRequest | null
  onClose: () => void
  /** The signed-in admin: the page names who closed the SOS before the server is asked again. */
  me?: { id: string; name: string | null } | null
  /** Where the keyboard goes when the button that opened the dialog is gone afterwards. */
  focusAfter?: RefObject<HTMLElement | null>
}) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [path] = useLocation()
  const { remember, onCloseAutoFocus } = useReturnFocus()
  // What was asked last stays while the window fades out, so that its words do not vanish first.
  const [shown, setShown] = useState<{ request: SosActionRequest; driver: string | null } | null>(null)
  const [draft, setDraft] = useState(NOTHING_TYPED)
  const mine = (id: number) => `${me?.id} ${id}`
  const [problem, setProblem] = useState<Problem | null>(null)
  const [sending, setSending] = useState(false)
  const [taken, setTaken] = useState<{ title: string; phone: string | null } | null>(null)
  const busy = useRef(false)
  const windowRef = useRef<HTMLDivElement>(null)

  if (request && request !== shown?.request) {
    // The name is read once: the SOS can leave the list while the question is open.
    setShown({ request, driver: cachedSos(queryClient, request.id)?.driver.name ?? null })
    setProblem(null)
    setTaken(null)
    setDraft(typed.get(mine(request.id)) ?? NOTHING_TYPED)
  }

  // The pressed button is gone: the keyboard goes on at the number.
  useLayoutEffect(() => {
    if (taken) windowRef.current?.querySelector<HTMLElement>("[data-next] a[href]")?.focus()
  }, [taken])

  const send = async () => {
    if (!shown || busy.current) return
    const { id, action } = shown.request
    busy.current = true
    setSending(true)
    setProblem(null)
    const result = await sendSosAction(queryClient, {
      id,
      action,
      closing: draft.result ? { result: draft.result, note: draft.note } : undefined,
      me,
    })
    busy.current = false
    setSending(false)
    if (!result.ok && (result.again || action === "resolve")) {
      setProblem(result)
      return
    }
    if (result.ok && action === "acknowledge") {
      // The page of this SOS shows by itself that it is taken, and the number.
      if (path === sosDetailPath(id)) onClose()
      else setTaken({ title: result.copy.title, phone: cachedSos(queryClient, id)?.driver.phone ?? null })
      return
    }
    if (result.ok) typed.delete(mine(id))
    toast(result.copy)
    onClose()
  }

  return (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => {
        // The answer must be seen, so the window stays until it has come.
        if (!open && !sending) onClose()
      }}
    >
      <AlertDialogContent
        ref={windowRef}
        className="max-h-dvh overflow-y-auto"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          remember()
          ;(event.currentTarget as HTMLElement).querySelector<HTMLElement>("[data-autofocus]")?.focus()
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus(event)
          if (event.defaultPrevented) return
          event.preventDefault()
          ;(focusAfter?.current ?? document.getElementById("main-content"))?.focus()
        }}
      >
        {/* There before the answer, so that a screen reader says it when it comes. */}
        <p role="status" className="sr-only">
          {taken?.title}
        </p>
        {shown && taken && (
          <SosTakenView
            title={taken.title}
            driver={shown.driver}
            phone={taken.phone}
            path={sosDetailPath(shown.request.id)}
            anotherWaits={anotherWaits(queryClient, shown.request.id)}
            onClose={onClose}
          />
        )}
        {shown && !taken && (
          <SosActionView
            action={shown.request.action}
            driver={shown.driver}
            label={shown.request.label}
            anotherWaits={anotherWaits(queryClient, shown.request.id)}
            noPhone={cachedSos(queryClient, shown.request.id)?.driver.phone === null}
            draft={draft}
            onDraft={(next) => {
              setDraft(next)
              typed.set(mine(shown.request.id), next)
            }}
            sending={sending}
            problem={problem}
            onSend={() => void send()}
            onBack={onClose}
          />
        )}
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** "the driver" at the start of a sentence. */
function sentence(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1)
}

interface Problem {
  copy: SosCopy
  /** Pressing again can work. */
  again: boolean
}

/** The red bar with the next driver in danger lies behind the window, dark and out of reach. */
function AnotherSos({ way }: { way: string }) {
  return <p className="text-sm font-medium text-warning">{`Another SOS is waiting. ${way} to see it.`}</p>
}

/** After "I take it": the call is the next thing to do, so its number stands here until the window is closed. */
export function SosTakenView({
  title,
  driver,
  phone,
  path,
  anotherWaits,
  onClose,
}: {
  title: string
  driver: string | null
  phone: string | null
  path: string
  /** The alarm goes on for another SOS. */
  anotherWaits: boolean
  onClose: () => void
}) {
  const name = callName(driver)
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>
          {phone ? `Call ${name} now.` : "No phone number is saved for this driver."}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {phone && (
        <div data-next className="rounded-md bg-surface-sunken px-3 py-2">
          <CallRow whom={name} phone={phone} main />
        </div>
      )}
      <p className="text-sm">The place and the other numbers are on the page of this SOS.</p>
      {anotherWaits && <AnotherSos way="Close this window" />}
      <AlertDialogFooter data-next={phone ? undefined : ""}>
        <Button variant="outline" className="mt-2 h-11 sm:mt-0 sm:h-10" onClick={onClose}>
          Close
        </Button>
        <Button asChild variant={phone ? "outline" : "default"} className="h-11 sm:h-10">
          <Link href={path} onClick={onClose}>
            Open the SOS
          </Link>
        </Button>
      </AlertDialogFooter>
    </>
  )
}

/** What is inside the window. Without hooks, so that its tests can press the buttons. */
export function SosActionView({
  action,
  driver,
  label,
  anotherWaits,
  noPhone,
  draft,
  onDraft,
  sending,
  problem,
  onSend,
  onBack,
}: {
  action: SosAction
  driver: string | null
  label: string
  /** The alarm goes on for another SOS. */
  anotherWaits: boolean
  /** No number is saved for this driver. */
  noPhone: boolean
  draft: Draft
  onDraft: (draft: Draft) => void
  sending: boolean
  problem: Problem | null
  onSend: () => void
  onBack: () => void
}) {
  const closing = action === "resolve"
  const over = problem !== null && !problem.again
  const known = driver?.trim()
  const sos = known ? `the SOS from ${known}` : "this SOS"
  const name = callName(driver)
  const next = noPhone ? "" : ` Then call ${name}.`

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{closing ? `Close ${sos}?` : `Do you take ${sos}?`}</AlertDialogTitle>
        <AlertDialogDescription>
          {!known && <span className="mb-1 block font-medium text-foreground">{label}</span>}
          {closing
            ? `Close it only when ${name} is safe or help has come. The SOS then ends on ${name}'s phone too.`
            : anotherWaits
              ? `${sentence(name)}'s phone shows that the office is responding. The sound goes on for the other SOS.${next}`
              : `The sound stops on all computers, and ${name}'s phone shows that the office is responding.${next}`}
        </AlertDialogDescription>
      </AlertDialogHeader>

      {closing && (
        <>
          <fieldset disabled={sending || over}>
            <legend className="mb-2 text-sm font-medium">How did it end?</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {CHOICES.map(([result, words], index) => (
                <label
                  key={result}
                  className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5"
                >
                  <input
                    type="radio"
                    name="sos-closing-result"
                    value={result}
                    checked={draft.result === result}
                    onChange={() => onDraft({ ...draft, result })}
                    className="h-4 w-4 shrink-0 accent-primary"
                    data-autofocus={(draft.result ? draft.result === result : index === 0) || undefined}
                  />
                  {words}
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label htmlFor="sos-closing-note" className="mb-2 block text-sm font-medium">
              What happened? (if you want)
            </label>
            <Textarea
              id="sos-closing-note"
              aria-describedby="sos-closing-hint"
              maxLength={NOTE_MAX}
              value={draft.note}
              readOnly={sending || over}
              onChange={(event) => onDraft({ ...draft, note: event.target.value })}
              className="text-base sm:text-sm"
            />
            <p id="sos-closing-hint" className="mt-1.5 flex flex-wrap justify-between gap-x-4 text-xs text-muted-foreground">
              <span>No health details and no passenger names.</span>
              <span className="tabular-nums">{`${draft.note.length} of ${NOTE_MAX} letters`}</span>
            </p>
          </div>
        </>
      )}

      {closing && anotherWaits && <AnotherSos way="Press “Go back”" />}

      {problem && (
        <div
          role="alert"
          className={cn(
            "rounded-md border p-3 text-sm",
            problem.copy.own ? "bg-surface-sunken" : "border-destructive/30 bg-destructive/10 text-destructive-strong",
          )}
        >
          <p className="font-medium">{problem.copy.title}</p>
          <p>{problem.copy.description}</p>
          {over && !problem.copy.own && draft.note.trim() && <p>What you wrote is not saved. Copy it if you need it.</p>}
        </div>
      )}

      <AlertDialogFooter>
        <Button
          variant="outline"
          className="mt-2 h-11 aria-disabled:opacity-50 sm:mt-0 sm:h-10"
          aria-disabled={sending}
          onClick={() => {
            if (!sending) onBack()
          }}
          data-autofocus={!closing || undefined}
        >
          Go back
        </Button>
        {!over && (
          <Button
            className="h-11 aria-disabled:opacity-50 sm:h-10"
            // Only without a choice: a button that is switched off while it sends loses the keyboard's place.
            disabled={closing && !draft.result}
            aria-disabled={sending}
            onClick={() => {
              if (!sending) onSend()
            }}
          >
            {sending ? "Sending…" : closing ? "Close the SOS" : "I take it"}
          </Button>
        )}
      </AlertDialogFooter>
    </>
  )
}
