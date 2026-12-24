import { dataView, type DataQuery } from "./lgu-signal";
import { OFFLINE_ACTION_MESSAGE } from "./offline-errors";

/** An LGU driver the office has not given a route or an e-jeep. Pure, so it runs under node:test. */
export interface NotAssigned {
  title: string;
  body: string;
  /** `url` null: write to the office's email address (lib/legal.ts). `failed`: the phone has no app for it. */
  contact: { title: string; url: string | null; failed: string };
  endDuty: boolean;
}

export function notAssignedView(input: {
  mode: "ejeep" | "etrike";
  supportPhone: string | null;
  onDuty: boolean;
}): NotAssigned {
  return {
    title: input.mode === "etrike" ? "No route yet" : "No e-jeep yet",
    body: "Ask the MOVE office to assign you.",
    contact: input.supportPhone
      ? {
          title: "Call the office",
          url: `tel:${input.supportPhone}`,
          failed: `Could not open the phone app. The number is ${input.supportPhone}.`,
        }
      : { title: "Email the office", url: null, failed: "This phone has no email app. Please go to the MOVE office." },
    endDuty: input.onDuty,
  };
}

/** What "Check again" found, when it did not find an assignment. */
export function checkAnswer(q: DataQuery, deviceOffline: boolean): string {
  const view = dataView(q, deviceOffline);
  if (view === "saved" || view === "no_signal") return OFFLINE_ACTION_MESSAGE;
  return view === "fresh" && !q.isError ? "Checked just now. Still not assigned." : "Could not check. Try again.";
}
