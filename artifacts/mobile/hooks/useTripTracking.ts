import { useEffect, useRef, useState, useCallback } from "react";
import { getAccessToken } from "@/lib/session";
import { API_BASE_URL } from "@/lib/api-config";
import { openEventStream, type EventStreamHandle } from "@/lib/event-stream";

export type DriverLocation = {
  driverId: string;
  vehicleId?: string | null;
  lat: number;
  lon: number;
  ts: number;
  source?: "iot_gps" | "smartphone_gps";
  stale?: boolean;
};

export type TrackingState = {
  location: DriverLocation | null;
  tripStatus: string | null;
  connected: boolean;
  error: string | null;
};

/**
 * Subscribes to the server's Server-Sent Events tracking stream for a trip and
 * returns the driver's latest live position.
 *
 * The stream is read with the shared XHR client (lib/event-stream.ts), since
 * React Native has no EventSource.
 *
 * The access token is exchanged for a short-lived, trip-scoped ticket because
 * SSE requests can't carry an Authorization header. The access token itself
 * is never placed in a URL.
 */
export function useTripTracking(
  tripId: number | null,
  enabled: boolean,
): TrackingState {
  const [location, setLocation] = useState<DriverLocation | null>(null);
  const [tripStatus, setTripStatus] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const streamRef = useRef<EventStreamHandle | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cleanup = useCallback((allowRetry: boolean) => {
    streamRef.current?.close();
    streamRef.current = null;
    if (!allowRetry && retryRef.current) {
      clearTimeout(retryRef.current);
      retryRef.current = null;
    }
    setConnected(false);
  }, []);

  const connect = useCallback(async () => {
    if (!tripId || !enabled || !API_BASE_URL) return;

    const accessToken = await getAccessToken();
    if (!accessToken) {
      setError("Not authenticated");
      return;
    }

    const ticketResponse = await fetch(
      `${API_BASE_URL.replace(/\/+$/, "")}/api/trips/${tripId}/track/ticket`,
      { method: "POST", headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!ticketResponse.ok) {
      setError("Tracking authorization failed");
      return;
    }
    const { ticket } = (await ticketResponse.json()) as { ticket: string };

    const url =
      `${API_BASE_URL.replace(/\/+$/, "")}/api/trips/${tripId}/track/stream` +
      `?ticket=${encodeURIComponent(ticket)}`;

    streamRef.current = openEventStream(url, {}, {
      onOpen: (status) => {
        if (status === 200) {
          setConnected(true);
          setError(null);
        } else {
          setError(`Tracking unavailable (${status})`);
        }
      },
      onEvent: ({ event, data }) => {
        let payload: any = {};
        try {
          payload = JSON.parse(data);
        } catch {
          return;
        }
        if (event === "location") {
          setLocation({
            driverId: payload.driverId,
            vehicleId: payload.vehicleId ?? null,
            lat: payload.lat,
            lon: payload.lon,
            ts: payload.ts ?? Date.now(),
            source: payload.source,
            stale: payload.stale === true,
          });
        } else if (event === "status") {
          setTripStatus(payload.status ?? null);
        } else if (event === "end") {
          // Stream is closing server-side; stop retrying.
          cleanup(false);
        }
      },
      onEnd: (why) => {
        if (why === "error") setError("Connection lost");
        // The server closed the stream or the network dropped: reconnect.
        scheduleReconnect();
      },
    });
  }, [tripId, enabled, cleanup]);

  const scheduleReconnect = useCallback(() => {
    cleanup(true);
    if (!enabled) return;
    if (retryRef.current) clearTimeout(retryRef.current);
    retryRef.current = setTimeout(() => {
      void connect();
    }, 3000);
  }, [cleanup, connect, enabled]);

  useEffect(() => {
    if (enabled && tripId) {
      void connect();
    }
    return () => cleanup(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, tripId]);

  return { location, tripStatus, connected, error };
}
