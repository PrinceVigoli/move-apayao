import { useEffect, useState, type RefObject } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getGetAdminDriverQueryKey,
  getListDriverApplicationsQueryKey,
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
      onSuccess: async (data) => {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["admin-drivers-live"] }),
          queryClient.invalidateQueries({ queryKey: getListDriverApplicationsQueryKey() }),
          queryClient.invalidateQueries({ queryKey: getGetAdminDriverQueryKey(data.userId) }),
          queryClient.invalidateQueries({ queryKey: ["audit-logs"] }),
        ])
        toast({ title: "Municipality updated", description: `Driver is now registered in ${data.municipality}.` })
        onClose()
      },
      onError: (error) => {
        const data = (error as { data?: { error?: string } | null }).data
        toast({
          title: "Could not change municipality",
          description: data?.error ?? (error instanceof Error ? error.message : "Please try again."),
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
          const el = returnFocusRef?.current
          if (el && el.isConnected) {
            event.preventDefault()
            el.focus()
          }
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
