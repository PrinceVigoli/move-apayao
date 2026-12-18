/**
 * The one HTTP client for the self-hosted OSRM (infra/osrm, Part 24/25).
 * OSRM sits on the private network; only the API calls it. Road matching
 * (`road-match.ts`) and the navigation route proxy (`navigation.ts`) share
 * the base URL lookup, the timeout and the error type here.
 */

/** Per request; a slower answer counts as a failure. */
export const OSRM_TIMEOUT_MS = 5_000;

export class OsrmError extends Error {}

/**
 * The OSRM origin without a trailing slash, e.g. http://osrm:5000. `override`
 * (tests) wins over `OSRM_URL`, which is read at call time. Empty or blank
 * means not configured: null.
 */
export function osrmBaseUrl(override?: string | null): string | null {
  const raw = (override === undefined ? process.env.OSRM_URL : override)?.trim();
  return raw ? raw.replace(/\/+$/, "") : null;
}

export interface OsrmResponse {
  status: number;
  ok: boolean;
  body: unknown;
}

/**
 * GET an OSRM URL and parse its JSON body, whatever the HTTP status (OSRM
 * explains errors such as NoMatch in a JSON body with a 400). Throws on a
 * network failure, a timeout, or a body that is not JSON.
 */
export async function fetchOsrmJson(
  url: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = OSRM_TIMEOUT_MS,
): Promise<OsrmResponse> {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new OsrmError(`HTTP ${response.status}, body is not JSON`);
  }
  return { status: response.status, ok: response.ok, body };
}
