/**
 * How long a waiting ride has been searching for a driver, and when that
 * stops. The server counts both; the phone only adds the time since that
 * answer came, so it goes on without signal and does not need the right time.
 */
import type { Trip } from "@workspace/api-client-react";
import { minutesText } from "./trip-minutes";

type SearchFields = Pick<Trip, "searchElapsedSeconds" | "searchLimitSeconds">;

/** An older server does not say it. */
export function hasSearchTime<T extends SearchFields>(
  trip: T,
): trip is T & { searchElapsedSeconds: number; searchLimitSeconds: number } {
  return typeof trip.searchElapsedSeconds === "number" && typeof trip.searchLimitSeconds === "number";
}

export interface SearchTime {
  text: string;
  /** How much of the time is over, 0 to 1. */
  share: number;
}

/** Null when it is not known, and over the limit: a last driver may still be asked then. */
export function searchTime(trip: SearchFields, sinceAnswerMs: number): SearchTime | null {
  if (!hasSearchTime(trip)) return null;
  const limit = trip.searchLimitSeconds;
  const seconds = trip.searchElapsedSeconds + Math.max(0, sinceAnswerMs) / 1000;
  if (seconds >= limit) return null;
  const minutes = Math.floor(seconds / 60);
  return {
    text: `Searching${minutes > 0 ? ` for ${minutesText(minutes)}` : ""}. We stop after about ${minutesText(Math.round(limit / 60))}.`,
    share: seconds / limit,
  };
}
