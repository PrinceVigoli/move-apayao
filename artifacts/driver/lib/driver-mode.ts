import type { AppVariant } from "./app-variant";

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
 * unknown: show "waiting", never the e-jeep "No service assigned" screen to an
 * e-trike account. The one exception is an e-jeep driver whose run list for
 * today was saved to the device: that list holds a service, so the saved runs
 * show as before. A profile fetch under way always shows the neutral loading.
 */
export function lguHomeView(input: {
  profileLoaded: boolean;
  serviceClass: string | null | undefined;
  profileFailed: boolean;
  profilePaused: boolean;
  savedEjeepService: boolean;
}): LguHomeView {
  // A loaded profile with no e-trike class is not an e-trike account; any
  // class for the other app is blocked by the wrong-app gate.
  if (input.profileLoaded) return driverModeFor("ejeep", input.serviceClass) === "etrike" ? "etrike" : "ejeep";
  if (input.profileFailed) return "error";
  if (!input.profilePaused) return "loading";
  return input.savedEjeepService ? "ejeep" : "waiting";
}

export function workVariantFor(mode: DriverMode | null, variant: AppVariant): WorkVariant {
  if (mode === "etrike") return "etrike";
  if (mode === "ctrike") return "trike";
  if (mode === "ejeep") return "ejeep";
  return variant === "trike" ? "trike" : "ejeep";
}

export function homeTabTitle(mode: DriverMode | null): "Runs" | "Route" | "Home" {
  if (mode === "etrike") return "Route";
  if (mode === "ctrike") return "Home";
  return "Runs";
}

/** The website's download section, where the other driver app is offered. */
export function websiteDownloadUrl(siteBaseUrl: string): string {
  return `${siteBaseUrl.replace(/\/+$/, "")}/#download`;
}
