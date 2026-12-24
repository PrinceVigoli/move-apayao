import { useEffect, useState } from "react";
import { Calculator, Info, Save } from "lucide-react";
import { useGetActiveFarePolicy, useUpdateFarePolicy } from "@workspace/api-client-react";
import type { FarePolicy } from "@workspace/api-client-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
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
import { cn, formatDate, formatPHP } from "@/lib/utils";

type FormState = {
  name: string;
  baseFare: string;
  perKmFare: string;
  minimumFare: string;
  extraPassengerFare: string;
};

type FareKey = keyof Omit<FormState, "name">;

const initial: FormState = {
  name: "Point-to-point fare",
  baseFare: "40",
  perKmFare: "8",
  minimumFare: "40",
  extraPassengerFare: "10",
};

const FARE_FIELDS: { key: FareKey; label: string; help: string }[] = [
  { key: "baseFare", label: "Base fare", help: "Starting amount added to every point-to-point ride." },
  { key: "perKmFare", label: "Per kilometre", help: "Charged for the driver's road to the pickup plus the trip." },
  { key: "minimumFare", label: "Minimum fare", help: "The final quote will never be lower than this amount." },
  { key: "extraPassengerFare", label: "Extra passenger fee", help: "Applied once for each passenger after the first." },
];

const SAMPLES: [number, number][] = [[3, 1], [8, 1], [8, 3], [20, 2]];

function formFromPolicy(policy: FarePolicy): FormState {
  return {
    name: policy.name,
    baseFare: String(policy.baseFare),
    perKmFare: String(policy.perKmFare),
    minimumFare: String(policy.minimumFare),
    extraPassengerFare: String(policy.extraPassengerFare),
  };
}

function quote(values: Record<FareKey, number>, distance: number, passengers: number) {
  return Math.max(
    values.minimumFare || 0,
    Math.round(
      (values.baseFare || 0) +
        distance * (values.perKmFare || 0) +
        Math.max(0, passengers - 1) * (values.extraPassengerFare || 0),
    ),
  );
}

export default function FarePolicyPage() {
  const { data, isLoading, isError, isFetching, refetch } = useGetActiveFarePolicy();
  const update = useUpdateFarePolicy();
  const { toast } = useToast();
  const [form, setForm] = useState<FormState>(initial);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    if (!data?.policy) return;
    setForm(formFromPolicy(data.policy));
  }, [data?.policy]);

  const active = data?.policy;
  // As before the refresh: the form is usable once loading ends. If the active
  // policy could not be loaded it starts from the built-in rates, and saving
  // still activates whatever the form holds as a new version.
  const ready = !isLoading;
  const loadFailed = isError && !active;

  const number = (key: FareKey) => Number(form[key]);
  const newValues: Record<FareKey, number> = {
    baseFare: number("baseFare"),
    perKmFare: number("perKmFare"),
    minimumFare: number("minimumFare"),
    extraPassengerFare: number("extraPassengerFare"),
  };
  const changedKeys = active
    ? FARE_FIELDS.filter(({ key }) => form[key].trim() === "" || newValues[key] !== active[key]).map(({ key }) => key)
    : [];
  const nameChanged = active ? form.name.trim() !== active.name : false;
  const hasChanges = changedKeys.length > 0 || nameChanged;

  const validate = () => {
    const values = {
      name: form.name.trim(),
      ...newValues,
    };
    if (!values.name || Object.values(values).some((value) => typeof value === "number" && (!Number.isFinite(value) || value < 0))) {
      toast({ title: "Check the fare values", description: "Use valid non-negative amounts.", variant: "destructive" });
      return null;
    }
    return values;
  };

  const askToSave = () => {
    if (validate()) setConfirmOpen(true);
  };

  const save = () => {
    const values = validate();
    if (!values) return;
    update.mutate(
      { data: values },
      {
        onSuccess: () => {
          setConfirmOpen(false);
          void refetch();
          toast({ title: "Fare policy activated", description: "New bookings will use these rates. Rides already booked keep theirs." });
        },
        onError: (error: any) => {
          setConfirmOpen(false);
          toast({ title: "Could not update fares", description: error?.response?.data?.error ?? "Please try again.", variant: "destructive" });
        },
      },
    );
  };

  const resetForm = () => {
    if (active) setForm(formFromPolicy(active));
  };

  const field = ({ key, label, help }: (typeof FARE_FIELDS)[number]) => {
    const changed = changedKeys.includes(key);
    return (
      <div key={key} className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={key}>{label}</Label>
          {changed && active && (
            <span className="text-xs text-muted-foreground">
              Now {formatPHP(active[key])}
            </span>
          )}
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
            disabled={!ready}
            aria-describedby={`${key}-help`}
            className={cn("pl-7 tabular-nums", changed && "border-primary ring-1 ring-primary/30")}
            onChange={(event) => setForm((current) => ({ ...current, [key]: event.target.value }))}
          />
        </div>
        <p id={`${key}-help`} className="text-xs text-muted-foreground">
          {help} In pesos (PHP).
        </p>
      </div>
    );
  };

  const header = (
    <PageHeader
      title="C-trike fare policy"
      icon={Calculator}
      description="Control c-trike booking fares without deploying new code. E-trike routes have one flat fare each, set on the E-trike routes page."
      meta={
        active
          ? [
              active.id != null ? `Active version #${active.id}` : "No saved version yet (built-in rates)",
              active.createdAt ? `Activated ${formatDate(active.createdAt)}` : null,
            ]
          : undefined
      }
    />
  );

  if (isLoading) {
    return (
      <div className="space-y-6">
        {header}
        <SectionCard title="Active fare matrix">
          <LoadingState label="Loading the active fare policy" rows={5} />
        </SectionCard>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {header}

      {loadFailed && (
        <ErrorState
          title="The active fare policy could not be loaded"
          message="The form below shows the built-in starting rates, not the live ones. Activating saves the values in the form as a new policy version."
          onRetry={() => refetch()}
          retrying={isFetching}
        />
      )}

      <div className="grid gap-6 lg:grid-cols-[1.3fr_0.7fr]">
        <SectionCard
          title="Active fare matrix"
          description="Saving creates an auditable policy version. It only affects future bookings."
          actions={
            !active ? (
              <ToneBadge tone="neutral">Built-in starting rates</ToneBadge>
            ) : hasChanges ? (
              <ToneBadge tone="warning">Unsaved changes</ToneBadge>
            ) : (
              <ToneBadge tone="success">Matches the active policy</ToneBadge>
            )
          }
        >
          <form
            className="grid gap-5 sm:grid-cols-2"
            onSubmit={(event) => {
              event.preventDefault();
              askToSave();
            }}
          >
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="policy-name">Policy name</Label>
              <Input
                id="policy-name"
                value={form.name}
                disabled={!ready}
                className={cn(nameChanged && "border-primary ring-1 ring-primary/30")}
                onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
              />
            </div>
            {FARE_FIELDS.map(field)}
            <div className="flex flex-col-reverse gap-2 sm:col-span-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" onClick={resetForm} disabled={!hasChanges || update.isPending}>
                Reset to active values
              </Button>
              <Button type="submit" className="gap-2" disabled={!ready || update.isPending}>
                <Save className="h-4 w-4" aria-hidden="true" /> {update.isPending ? "Activating…" : "Activate new policy"}
              </Button>
            </div>
          </form>
        </SectionCard>

        <div className="space-y-4">
          <SectionCard
            title="Quote preview"
            description={
              !active
                ? "Examples at the rates in the form. They update while you edit."
                : hasChanges
                  ? "Active rates compared with your edits."
                  : "Examples at the active rates. They update while you edit."
            }
            flush
          >
            <table className="w-full text-sm">
              <caption className="sr-only">Sample point-to-point quotes</caption>
              <thead className="bg-surface-sunken text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-5 py-2 text-left font-medium md:px-6">Km charged</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Active</th>
                  <th scope="col" className="px-5 py-2 text-right font-medium md:px-6">{hasChanges ? "New" : "Preview"}</th>
                </tr>
              </thead>
              <tbody>
                {SAMPLES.map(([km, passengers]) => {
                  const current = active ? quote(active, km, passengers) : null;
                  const next = quote(newValues, km, passengers);
                  return (
                    <tr key={`${km}-${passengers}`} className="border-t">
                      <th scope="row" className="px-5 py-3 text-left font-normal text-muted-foreground md:px-6">
                        {km} km · {passengers} passenger{passengers === 1 ? "" : "s"}
                      </th>
                      <td className="px-3 py-3 text-right tabular-nums text-muted-foreground">
                        {current == null ? <span aria-label="Not loaded">—</span> : formatPHP(current)}
                      </td>
                      <td
                        className={cn(
                          "px-5 py-3 text-right font-semibold tabular-nums md:px-6",
                          current != null && next !== current && "text-primary-strong",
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
            <p>Loop-route fares remain configured per route. This matrix applies to passenger point-to-point bookings.</p>
          </div>
        </div>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={(open) => !update.isPending && setConfirmOpen(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Activate the new fare policy?</AlertDialogTitle>
            <AlertDialogDescription>
              New point-to-point bookings will use these rates as soon as you activate them. Rides already booked keep
              the rates they were booked with.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <dl className="divide-y rounded-lg border text-sm">
            {nameChanged && active && (
              <div className="grid grid-cols-[1fr_auto] gap-2 px-3 py-2">
                <dt className="text-muted-foreground">Policy name</dt>
                <dd className="text-right">
                  <span className="text-muted-foreground line-through">{active.name}</span>{" "}
                  <span className="font-medium">{form.name.trim()}</span>
                </dd>
              </div>
            )}
            {FARE_FIELDS.map(({ key, label }) => (
              <div key={key} className="grid grid-cols-[1fr_auto] gap-2 px-3 py-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-right tabular-nums">
                  {!active ? (
                    <span className="font-semibold">{formatPHP(newValues[key] || 0)}</span>
                  ) : changedKeys.includes(key) ? (
                    <>
                      <span className="text-muted-foreground line-through">{formatPHP(active[key])}</span>{" "}
                      <span className="font-semibold">{formatPHP(newValues[key] || 0)}</span>
                    </>
                  ) : (
                    <span>{formatPHP(active[key])} (unchanged)</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={update.isPending}>Keep current policy</AlertDialogCancel>
            <AlertDialogAction
              disabled={update.isPending}
              onClick={(event) => {
                event.preventDefault();
                save();
              }}
            >
              {update.isPending ? "Activating…" : "Activate policy"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
