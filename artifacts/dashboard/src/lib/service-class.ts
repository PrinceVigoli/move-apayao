/**
 * Display names for the three driver service classes, the same on every page.
 * Agreed spelling: "E-jeep", "C-trike", "E-trike" (in prose: "E-jeep",
 * "E-trikes").
 */
export const SERVICE_CLASS_LABEL: Readonly<Record<string, string>> = {
  ejeep: "E-jeep",
  ctrike: "C-trike",
  etrike: "E-trike",
}

/** A service class's label; an unknown value is shown as it came. */
export function serviceClassLabel(value: string): string {
  return SERVICE_CLASS_LABEL[value] ?? value
}

export type DriverClass = "ejeep" | "etrike" | "ctrike"

/** The driver app each class signs in to (contract §5 display names). */
export const DRIVER_APP_FOR_CLASS: Readonly<Record<DriverClass, string>> = {
  ejeep: "MOVE LGU Driver",
  etrike: "MOVE LGU Driver",
  ctrike: "MOVE C-trike Driver",
}

const MODE_LABEL: Readonly<Record<DriverClass, string>> = {
  ejeep: "e-jeep",
  etrike: "e-trike",
  ctrike: "c-trike",
}

/**
 * What the admin must know before changing a driver's service class: which app
 * the driver uses from now on, and the effect on their e-trike route. Only a
 * change of app ends an open shift (A1 R12); e-jeep and e-trike share one app.
 */
export function classChangeWarnings(from: DriverClass, to: DriverClass, name: string): string[] {
  if (from === to) return []
  const fromApp = DRIVER_APP_FOR_CLASS[from]
  const toApp = DRIVER_APP_FOR_CLASS[to]
  const warnings: string[] = []
  if (fromApp !== toApp) {
    warnings.push(`${name} must sign in to the ${toApp} app from now on, not the ${fromApp} app.`)
    warnings.push("If they are online, they are taken offline now.")
  } else {
    warnings.push(`${name} keeps the ${toApp} app, which switches to its ${MODE_LABEL[to]} mode.`)
  }
  if (from === "etrike") warnings.push("They are removed from their e-trike route.")
  if (to === "etrike") warnings.push("Assign them to a route on the E-trike routes page. Until then the app shows them no route.")
  return warnings
}
