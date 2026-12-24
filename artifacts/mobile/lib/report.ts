/**
 * The passenger's report about something that happened at a place: when it is
 * complete, and what the team reads. Pure, so it is unit tested with node:test.
 */
import type { CreateIncidentBody } from "@workspace/api-client-react";

export interface ReportDraft {
  /** Null until they choose: nobody reports an accident by accident. */
  type: CreateIncidentBody["type"] | null;
  severity: CreateIncidentBody["severity"] | null;
  details: string;
  /** The phone knows where it is. */
  located: boolean;
}

const NO_PLACE_NOTE = "(Sent without a location. The point on the map is not where it happened.)";
/** The server takes 2,000 characters; the note must fit too. */
export const REPORT_DETAILS_MAX = 1900;

/** A serious report is only sent with the location. */
export const isSerious = (severity: ReportDraft["severity"]): boolean => severity === "high" || severity === "critical";

/** What is still missing, or null when it can be sent. */
export function reportMissing({ type, severity, details, located }: ReportDraft): string | null {
  if (!type) return "Choose what happened.";
  if (!severity) return "Choose how serious it is.";
  if (!located && !isSerious(severity) && !details.trim()) return "Write where it happened, or turn on location.";
  return null;
}

/** The server needs a point on the map, so without a location the words must say that it means nothing. */
export function reportDescription(details: string, located: boolean): string | undefined {
  return [details.trim(), !located && NO_PLACE_NOTE].filter(Boolean).join("\n\n") || undefined;
}
