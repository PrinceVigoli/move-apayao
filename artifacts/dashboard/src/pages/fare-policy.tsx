import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Calculator, Info, Save } from "lucide-react";
import { getGetActiveFarePolicyQueryKey, useGetActiveFarePolicy } from "@workspace/api-client-react";
import type { FarePolicy } from "@workspace/api-client-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { PageHeader } from "@/components/page-header";
import { SectionCard } from "@/components/section-card";
import { ErrorState, LoadingState } from "@/components/query-state";
import { ToneBadge } from "@/components/status-badge";
import { useToast } from "@/hooks/use-toast";
import { dateTime } from "@/lib/dates";
import { singleFlight } from "@/lib/driver-approval";
import { changedFares, faresToSave, formFromPolicy, quote, saveFares, typedFares, type FareForm, type FareKey } from "@/lib/fare-policy";
import { loadState } from "@/lib/load-state";
import { maybeSaved, requestErrorText } from "@/lib/request-error";
import { cn, formatPHP } from "@/lib/utils";

/** Another admin can change the fares at any time, and what is saved here replaces all of them. */
const RECHECK_MS = 60_000;
const SAVE_HINT_ID = "save-hint";
const SAVE_HINT = "Nothing can be saved before the server answers again.";

const FARE_FIELDS: { key: FareKey; label: string; help: string }[] = [
  { key: "baseFare", label: "Base fare", help: "Every fare starts with this amount." },
  { key: "perKmFare", label: "Per kilometre", help: "Charged for the driver's road to the pickup plus the trip." },
  { key: "minimumFare", label: "Minimum fare", help: "No ride costs less than this." },
  { key: "extraPassengerFare", label: "Extra passenger fee", help: "Added for each passenger after the first." },
];

const SAMPLES: [number, number][] = [[3, 1], [8, 1], [8, 3], [20, 2]];

export default function FarePolicyPage() {
  const query = useGetActiveFarePolicy({ query: { queryKey: getGetActiveFarePolicyQueryKey(), refetchInterval: RECHECK_MS } });
  const state = loadState(query);
  const active = query.data?.policy;
  const retry = { onRetry: () => query.refetch(), retrying: query.isFetching };

  return (
    <div className="space-y-6">
      <PageHeader
        title="C-trike fare"
        icon={Calculator}
        description="What a ride with a c-trike costs."
        meta={
          active && [
            active.id != null ? `Version ${active.id}` : "No fares saved yet: the built-in ones are in use",
            active.createdAt ? `In use since ${dateTime(active.createdAt)}` : null,
          ]
        }
      />

      {state === "failed" && (
        <ErrorState
          title="The fares of today could not be loaded"
          message="Nothing can be saved before they are here. The page keeps trying."
          {...retry}
        />
      )}
      {state === "old" && (
        <ErrorState
          title="The fares of today could not be loaded again"
          message="Below are the last known ones. What you typed stays. Nothing can be saved before the server answers again. The page keeps trying."
          {...retry}
        />
      )}
      {state === "loading" && (
        <SectionCard title="Fares" description="The fares of today are loading. Nothing can be saved yet.">
          <LoadingState label="Loading the fares of today" rows={5} />
        </SectionCard>
      )}

      {active && <FareEditor active={active} canSave={state === "ready"} />}
    </div>
  );
}

function FareEditor({ active, canSave }: { active: FarePolicy; canSave: boolean }) {
  const { toast } = useToast();
  const update = useMutation(saveFares(useQueryClient()));
  const send = useMemo(() => singleFlight(update.mutateAsync), [update.mutateAsync]);
  // Only what was typed: the other fields follow the fares of today, also when another admin changes them.
  const [edits, setEdits] = useState<Partial<FareForm>>({});
  const [confirmOpen, setConfirmOpen] = useState(false);

  const form = { ...formFromPolicy(active), ...edits };
  const newValues = typedFares(form);
  const changedKeys = changedFares(form, active);
  const name = form.name.trim();
  const nameChanged = name !== active.name;
  const hasChanges = changedKeys.length > 0 || nameChanged;
  const toSave = faresToSave(form);

  const askToSave = () => {
    if (toSave) setConfirmOpen(true);
    else {
      toast({
        title: "Check the fares",
        description:
          "Give them a name of at least 2 letters and fill in every amount. 0 is allowed. The highest amounts are ₱10,000 for the base and the minimum fare, and ₱1,000 for a kilometre and an extra passenger.",
        variant: "destructive",
        // More words than other messages have: those go away after 5 seconds.
        duration: 15_000,
      });
    }
  };

  const save = async () => {
    if (!toSave) return;
    try {
      await send(toSave);
      setEdits({});
      toast({ title: "The new fares are in use", description: "New bookings will use these rates. Rides already booked keep theirs." });
    } catch (error) {
      toast(
        maybeSaved(error)
          ? {
              title: "It is not sure that the new fares are in use",
              description:
                "The server did not say if they are saved. Look at the fares on this page when it answers again. If they are not the new ones, save again.",
              variant: "destructive",
              duration: 15_000,
            }
          : { title: "Could not save the fares", description: requestErrorText(error), variant: "destructive" },
      );
    }
    setConfirmOpen(false);
  };

  const field = ({ key, label, help }: (typeof FARE_FIELDS)[number]) => {
    const changed = changedKeys.includes(key);
    return (
      <div key={key} className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={key}>{label}</Label>
          {changed && <span className="text-xs text-muted-foreground">Now {formatPHP(active[key])}</span>}
        </div>
        <div className="relative">
          <span
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground"
            aria-hidden="true"
          >
            ₱
          </span>
          <Input
            id={key}
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={form[key]}
            aria-describedby={`${key}-help`}
            className={cn("h-11 pl-7 tabular-nums sm:h-10", changed && "border-primary ring-1 ring-primary/30")}
            onChange={(event) => setEdits((current) => ({ ...current, [key]: event.target.value }))}
          />
        </div>
        <p id={`${key}-help`} className="text-xs text-muted-foreground">
          {help} In pesos.
        </p>
      </div>
    );
  };

  return (
    <>
      <div className="grid gap-6 lg:grid-cols-[1.3fr_0.7fr]">
        <SectionCard
          title="Fares"
          description="New fares count for new bookings only. Every change stands in Audit logs, under More."
          actions={hasChanges ? <ToneBadge tone="warning">Not saved yet</ToneBadge> : <ToneBadge tone="success">In use</ToneBadge>}
        >
          <form
            className="grid gap-5 sm:grid-cols-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (canSave) askToSave();
            }}
          >
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="policy-name">Name</Label>
              <Input
                id="policy-name"
                value={form.name}
                maxLength={100}
                className={cn("h-11 sm:h-10", nameChanged && "border-primary ring-1 ring-primary/30")}
                onChange={(event) => setEdits((current) => ({ ...current, name: event.target.value }))}
              />
            </div>
            {FARE_FIELDS.map(field)}
            <div className="space-y-2 sm:col-span-2">
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 sm:h-10"
                  onClick={() => setEdits({})}
                  disabled={!hasChanges || update.isPending}
                >
                  Undo my changes
                </Button>
                <Button
                  type="submit"
                  className="h-11 gap-2 sm:h-10"
                  disabled={!canSave || update.isPending}
                  aria-describedby={canSave ? undefined : SAVE_HINT_ID}
                >
                  <Save className="h-4 w-4" aria-hidden="true" /> {update.isPending ? "Saving…" : "Save the new fares"}
                </Button>
              </div>
              {!canSave && (
                <p id={SAVE_HINT_ID} className="text-xs text-muted-foreground sm:text-right">{SAVE_HINT}</p>
              )}
            </div>
          </form>
        </SectionCard>

        <div className="space-y-4">
          <SectionCard
            title="Examples"
            description={hasChanges ? "What a ride costs now, and with your changes." : "What a ride costs now. The new prices show while you type."}
            flush
          >
            <table className="w-full text-sm">
              <caption className="sr-only">What some rides cost</caption>
              <thead className="bg-surface-sunken text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-5 py-2 text-left font-medium md:px-6">Km charged</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Now</th>
                  <th scope="col" className="px-5 py-2 text-right font-medium md:px-6">New</th>
                </tr>
              </thead>
              <tbody>
                {SAMPLES.map(([km, passengers]) => {
                  const current = quote(active, km, passengers);
                  const next = quote(newValues, km, passengers);
                  return (
                    <tr key={`${km}-${passengers}`} className="border-t">
                      <th scope="row" className="px-5 py-3 text-left font-normal text-muted-foreground md:px-6">
                        {km} km · {passengers} passenger{passengers === 1 ? "" : "s"}
                      </th>
                      <td className="px-3 py-3 text-right tabular-nums text-muted-foreground">{formatPHP(current)}</td>
                      <td
                        className={cn(
                          "px-5 py-3 text-right font-semibold tabular-nums md:px-6",
                          next !== current && "text-primary-strong",
                        )}
                      >
                        {formatPHP(next)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="border-t px-5 py-3 text-xs text-muted-foreground md:px-6">
              Km charged = driver to pickup + trip.
            </p>
          </SectionCard>
          <div role="note" className="flex gap-3 rounded-xl border border-info/25 bg-info/10 p-4 text-sm text-foreground">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
            <p>These fares are only for c-trike bookings. Each e-trike route has one flat fare of its own, set on the page E-trike routes.</p>
          </div>
        </div>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={(open) => !update.isPending && setConfirmOpen(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Use the new fares?</AlertDialogTitle>
            <AlertDialogDescription>
              New bookings will use them as soon as you save. Rides already booked keep the rates they were booked with.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <dl className="divide-y rounded-lg border text-sm">
            {nameChanged && (
              <div className="grid grid-cols-[1fr_auto] gap-2 px-3 py-2">
                <dt className="text-muted-foreground">Name</dt>
                <dd className="min-w-0 break-words text-right">
                  <span className="text-muted-foreground line-through">{active.name}</span>{" "}
                  <span className="font-medium">{name}</span>
                </dd>
              </div>
            )}
            {FARE_FIELDS.map(({ key, label }) => (
              <div key={key} className="grid grid-cols-[1fr_auto] gap-2 px-3 py-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-right tabular-nums">
                  {changedKeys.includes(key) ? (
                    <>
                      <span className="text-muted-foreground line-through">{formatPHP(active[key])}</span>{" "}
                      <span className="font-semibold">{formatPHP(newValues[key])}</span>
                    </>
                  ) : (
                    <span>{formatPHP(active[key])} (unchanged)</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          {/* The server can go away while this question is open. */}
          {!canSave && <p role="status" className="text-sm text-muted-foreground">{SAVE_HINT}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={update.isPending} className="h-11 sm:h-10">Keep the fares of today</AlertDialogCancel>
            <Button type="button" className="h-11 sm:h-10" disabled={!canSave || update.isPending} onClick={() => void save()}>
              {update.isPending ? "Saving…" : "Use the new fares"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
