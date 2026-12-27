import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { onlineManager } from "@tanstack/react-query";
import { getAccessToken } from "@/lib/session";
import { API_BASE_URL } from "@/lib/api-config";
import { openEventStream } from "@/lib/event-stream";
import { isForegroundAppState } from "@/lib/screen-visibility";
import { createTrackingLink, NO_TRACKING, type TicketAnswer, type TrackingSnapshot } from "@/lib/tracking-retry";

/**
 * The access token is exchanged for a short-lived, trip-scoped ticket because
 * SSE requests can't carry an Authorization header. The access token itself
 * is never placed in a URL.
 */
async function askTicket(url: string): Promise<TicketAnswer> {
  const accessToken = await getAccessToken();
  if (!accessToken) return { status: 401 };
  const response = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) return { status: response.status };
  const { ticket } = (await response.json()) as { ticket?: string };
  const serverNowMs = Date.parse(response.headers.get("date") ?? "");
  return { status: 200, ticket, serverNowMs: Number.isFinite(serverNowMs) ? serverNowMs : null };
}

/**
 * The driver's live position over the server's tracking stream. It keeps
 * trying while `enabled` (lib/tracking-retry.ts), at once when the signal is
 * back or the app comes to the front, and stops for good when the ride ends.
 */
export function useTripTracking(
  tripId: number | null,
  enabled: boolean,
): TrackingSnapshot & { connected: boolean } {
  const [snapshot, setSnapshot] = useState<TrackingSnapshot>(NO_TRACKING);

  useEffect(() => {
    if (!enabled || !tripId || !API_BASE_URL) return;
    const track = `${API_BASE_URL.replace(/\/+$/, "")}/api/trips/${tripId}/track`;
    const link = createTrackingLink({
      ticket: () => askTicket(`${track}/ticket`),
      open: (ticket, handlers) =>
        openEventStream(`${track}/stream?ticket=${encodeURIComponent(ticket)}`, {}, handlers),
      now: () => performance.now(),
      onChange: setSnapshot,
    });
    link.start();
    const offOnline = onlineManager.subscribe((online) => {
      if (online) link.nudge();
    });
    const appState = AppState.addEventListener("change", (state) => {
      if (isForegroundAppState(state)) link.nudge();
    });
    return () => {
      offOnline();
      appState.remove();
      link.stop();
      setSnapshot((last) => ({ ...last, state: "stopped" }));
    };
  }, [enabled, tripId]);

  return { ...snapshot, connected: snapshot.state === "live" };
}
