import { useEffect, useState, type RefObject } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getGetAdminDriverQueryKey,
  getListDriverApplicationsQueryKey,
  updateDriverMunicipality,
  useUpdateDriverMunicipality,
  type Municipality,
} from "@workspace/api-client-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useToast } from "@/hooks/use-toast"
import { MUNICIPALITY_OPTIONS, isMunicipality } from "@/lib/create-admin"
import { showDriverChange } from "@/lib/driver-lists"
import { failedTitle, givesUp, requestErrorText } from "@/lib/request-error"
import { askWaitsAgain } from "@/lib/waits-query"

export interface MunicipalityTarget {
  userId: string
  name: string
  current: string | null
}

/**
 * "Change municipality" for provincial admins (Part 14,
 * `PATCH /admin/drivers/:id/municipality`). The server audits the change as
 * `driver.municipality_changed`. Never shown to a municipal admin.
 */
export function DriverMunicipalityDialog({
  target,
  onClose,
  returnFocusRef,
}: {
  target: MunicipalityTarget | null
  onClose: () => void
  returnFocusRef?: RefObject<HTMLElement | null>
}) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [choice, setChoice] = useState<string>("")
  useEffect(() => {
    if (target) setChoice(target.current ?? "")
  }, [target])

  const mutation = useUpdateDriverMunicipality({
    mutation: {
      mutationFn: givesUp(({ id, data }, options) => updateDriverMunicipality(id, data, options)),
      // Also after an error: a change without an answer may be saved. The
      // window does not wait for the lists: on a slow line that takes long.
      onSettled: (_data, _error, { id }) => {
        void queryClient.invalidateQueries({ queryKey: ["admin-drivers-live"] })
        void queryClient.invalidateQueries({ queryKey: getListDriverApplicationsQueryKey() })
        void queryClient.invalidateQueries({ queryKey: getGetAdminDriverQueryKey(id) })
        void queryClient.invalidateQueries({ queryKey: ["audit-logs"] })
        askWaitsAgain(queryClient)
      },
      onSuccess: (data, { id }) => {
        showDriverChange(queryClient, id, { municipality: data.municipality })
        toast({ title: "Municipality updated", description: `${target?.name ?? "The driver"} is now registered in ${data.municipality}.` })
        onClose()
      },
      onError: (error) => {
        toast({
          title: failedTitle(error, "Could not change municipality", "the municipality was changed"),
          description: requestErrorText(error),
          variant: "destructive",
        })
      },
    },
  })

  const unchanged = !target || choice === (target.current ?? "")
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose()
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const el = returnFocusRef?.current
          if (el?.isConnected) el.focus()
          else document.getElementById("main-content")?.focus({ preventScroll: true })
        }}
      >
        <DialogHeader>
          <DialogTitle>Change municipality</DialogTitle>
          <DialogDescription>
            Choose the municipality where {target?.name ?? "this driver"} operates. That town's
            municipal admin will see and review this driver.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="driver-municipality">Municipality</Label>
          <Select value={choice} onValueChange={setChoice} disabled={mutation.isPending}>
            <SelectTrigger id="driver-municipality">
              <SelectValue placeholder="Choose a municipality" />
            </SelectTrigger>
            <SelectContent>
              {MUNICIPALITY_OPTIONS.map((m) => (
                <SelectItem key={m} value={m}>
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button
            disabled={mutation.isPending || unchanged || !isMunicipality(choice)}
            onClick={() => {
              if (!target || mutation.isPending || !isMunicipality(choice)) return
              mutation.mutate({ id: target.userId, data: { municipality: choice as Municipality } })
            }}
          >
            {mutation.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
