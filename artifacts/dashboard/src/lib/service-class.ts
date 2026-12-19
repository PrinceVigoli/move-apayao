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
