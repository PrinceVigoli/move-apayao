/**
 * Device clock skew (race review C5, rule 9). A body that carries `sentAt`
 * (the device's clock at send) lets the server measure the device's skew:
 * `skew = serverNow - sentAt`. When it is beyond the tolerance, every
 * `capturedAt` of that body is shifted by it before it is classified or
 * stored, so a phone set minutes fast no longer has its points treated as
 * "in the future". Bodies without `sentAt` (old clients) keep today's
 * behaviour.
 */
export const CLOCK_SKEW_TOLERANCE_MS = 60_000;

export type CorrectedCapture = { capturedAt: Date; skewMs: number; corrected: boolean };

export function correctCapture(capturedAt: Date, sentAt: Date | null | undefined, serverNow: Date): CorrectedCapture {
  if (!sentAt) return { capturedAt, skewMs: 0, corrected: false };
  const skewMs = serverNow.getTime() - sentAt.getTime();
  if (Math.abs(skewMs) <= CLOCK_SKEW_TOLERANCE_MS) return { capturedAt, skewMs, corrected: false };
  return { capturedAt: new Date(capturedAt.getTime() + skewMs), skewMs, corrected: true };
}
