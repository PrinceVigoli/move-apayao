export type ServiceChoice = "ejeep" | "etrike" | "ctrike";

/**
 * Reads a stored service choice. Old builds stored "trike" for the private
 * trike service; it is read as "ctrike" and never written back.
 */
export function parseServiceChoice(
  stored: string | null | undefined,
): ServiceChoice | null {
  switch (stored) {
    case "ejeep":
    case "etrike":
    case "ctrike":
      return stored;
    case "trike":
      return "ctrike";
    default:
      return null;
  }
}
