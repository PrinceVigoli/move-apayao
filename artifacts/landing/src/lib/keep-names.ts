const SERVICE_NAME = /((?:e-jeep|e-trike|c-trike)s?)/i;

/**
 * The parts of a text in order; every second part is a service name. A browser
 * may end a line after the hyphen of "e-trike", so a name is kept together.
 */
export function splitServiceNames(text: string): string[] {
  return text.split(SERVICE_NAME);
}
