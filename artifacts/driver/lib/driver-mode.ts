import type { AppVariant } from "./app-variant";
import type { DataView } from "./lgu-signal";

/** What this signed-in driver does: e-jeep runs, e-trike route loop, or c-trike on-demand rides. */
export type DriverMode = "ejeep" | "etrike" | "ctrike";

/** The work vocabulary the copy helpers take: the C-trike build keeps its old name "trike". */
export type WorkVariant = "ejeep" | "etrike" | "trike";

/** Which driver app serves an account with this service class. */
export function appForServiceClass(
  serviceClass?: string | null,
): "ejeep-driver" | "trike-driver" | null {
  if (serviceClass === "ejeep" || serviceClass === "etrike") return "ejeep-driver";
  if (serviceClass === "ctrike") return "trike-driver";
  return null;
}

/**
 * The mode for this build and account. The C-trike build is always c-trike. The LGU
 * build follows the account's service class, and is null until the profile is known
 * (never guess). A class that belongs to the other app falls back to e-jeep here;
 * the wrong-app gate blocks that account anyway.
 */
export function driverModeFor(
  variant: AppVariant,
  serviceClass: string | null | undefined,
): DriverMode | null {
  if (variant === "trike") return "ctrike";
  if (serviceClass == null) return null;
  return serviceClass === "etrike" ? "etrike" : "ejeep";
}

/** What the LGU build's home tab shows. */
export type LguHomeView = "ejeep" | "etrike" | "loading" | "waiting" | "error";

/**
 * The LGU home tab (spec §5.4): the mode comes only from this session's loaded
 * profile, which is never saved to the device. With no signal at a cold start
 * the profile query is paused (pending, not loading, not error), so the mode is
 * unknown: show "waiting", never the e-jeep "No e-jeep yet" screen to an
 * e-trike account. The exceptions are what this driver's phone has saved: the
 * e-trike route, or today's e-jeep runs. The e-trike route comes first,
 * because a loaded e-jeep profile deletes it. A first profile fetch under way
 * always shows the neutral loading.
 */
export function lguHomeView(input: {
  profileLoaded: boolean;
  serviceClass: string | null | undefined;
  profileFailed: boolean;
  profilePaused: boolean;
  /** The profile got no answer: no signal, as opposed to the server refusing it. */
  profileFailedByNetwork: boolean;
  savedEjeepService: boolean;
  /** undefined: still being read from the phone. */
  savedEtrikeRoute: boolean | undefined;
}): LguHomeView {
  // A loaded profile with no e-trike class is not an e-trike account; any
  // class for the other app is blocked by the wrong-app gate.
  if (input.profileLoaded) return driverModeFor("ejeep", input.serviceClass) === "etrike" ? "etrike" : "ejeep";
  if (input.profilePaused || input.profileFailedByNetwork) {
    if (input.savedEtrikeRoute === undefined) return "loading";
    if (input.savedEtrikeRoute) return "etrike";
    return input.savedEjeepService ? "ejeep" : "waiting";
  }
  return input.profileFailed ? "error" : "loading";
}

/**
 * "Start duty" waits for this session's profile: only the server says which
 * work this driver does now. "End duty" never waits.
 */
export function startDuty(input: { profileLoaded: boolean; profileView: DataView }): {
  disabled: boolean;
  note: string | null;
} {
  if (input.profileLoaded) return { disabled: false, note: null };
  return {
    disabled: true,
    note: input.profileView === "no_signal" ? "No signal. You can start duty when it's back." : null,
  };
}

export type EjeepHomeState = "ready" | "not_assigned" | "no_signal" | "error" | "loading";

/** What the e-jeep home shows, from today's runs. */
export function ejeepHomeState(input: {
  /** null: the server said this driver has no e-jeep. undefined: nothing loaded or saved. */
  service: unknown;
  view: DataView;
  profileView: DataView;
  /** The last request failed. */
  failed: boolean;
  /** 403 or 404: these are not this driver's runs any more. */
  refused: boolean;
}): EjeepHomeState {
  const { service, view, profileView } = input;
  if (input.refused) return "error";
  if (service) return "ready";
  if (service === null && view === "fresh") return input.failed ? "error" : "not_assigned";
  // An older "no e-jeep" may have changed since.
  if (view === "saved" || view === "no_signal" || profileView === "no_signal") return "no_signal";
  return view === "error" || profileView === "error" ? "error" : "loading";
}

export function workVariantFor(mode: DriverMode | null, variant: AppVariant): WorkVariant {
  if (mode === "etrike") return "etrike";
  if (mode === "ctrike") return "trike";
  if (mode === "ejeep") return "ejeep";
  return variant === "trike" ? "trike" : "ejeep";
}

export function homeTabTitle(mode: DriverMode | null): "Trips" | "Route" | "Home" {
  if (mode === "etrike") return "Route";
  if (mode === "ctrike") return "Home";
  return "Trips";
}

/** The website's download section, where the other driver app is offered. */
export function websiteDownloadUrl(siteBaseUrl: string): string {
  return `${siteBaseUrl.replace(/\/+$/, "")}/#download`;
}
