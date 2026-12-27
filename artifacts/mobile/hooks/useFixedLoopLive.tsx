import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { getGetFixedLoopServiceQueryKey, getGetMapLiveQueryKey, type MapLiveResponse } from "@workspace/api-client-react";
import { getAccessToken } from "@/lib/session";
import { API_BASE_URL } from "@/lib/api-config";
import { moveEjeep } from "@/lib/live-map";

/**
 * Live e-jeep updates over Server-Sent Events.
 *
 * - `changed` means "something about a run changed": every /api/fixed-loop
 *   query is invalidated (coalesced for 300 ms) and refetched from the normal
 *   endpoints, so the database stays the only authority on seats. react-query
 *   cancels an older in-flight refetch, so a newer answer always wins.
 * - `location` moves the e-jeep marker straight away, never backwards in time.
 * - Every (re)connect refetches once, so nothing missed while offline is lost.
 * - While connected, screens poll every 60 s as a backup; otherwise they keep
 *   their normal intervals.
 *
 * React Native has no EventSource, so the stream is read with XMLHttpRequest.
 */

const LiveContext = createContext({ connected: false });

const CONNECTED_POLL_MS = 60_000;
const RETRY_MS = 3_000;
const MAX_RETRY_MS = 120_000;
// The server pings every 25 s; silence longer than this means a dead link.
const SILENCE_MS = 40_000;
const COALESCE_MS = 300;

type ServiceCache = { service: null | { location: null | { lat: number; lon: number; updatedAt: string } } & Record<string, unknown> };

export function FixedLoopLiveProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [connected, setConnected] = useState(false);
  const [active, setActive] = useState(AppState.currentState === "active");

  useEffect(() => {
    const sub = AppState.addEventListener("change", state => setActive(state === "active"));
    // A change since the first drawing was told to nobody.
    setActive(AppState.currentState === "active");
    return () => sub.remove();
  }, []);

  const queryClientRef = useRef(queryClient);
  queryClientRef.current = queryClient;

  useEffect(() => {
    if (!enabled || !active || !API_BASE_URL) return;
    const base = API_BASE_URL.replace(/\/+$/, "");
    let stopped = false;
    let xhr: XMLHttpRequest | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let coalesce: ReturnType<typeof setTimeout> | null = null;
    let watchdog: ReturnType<typeof setTimeout> | null = null;
    // Consecutive failures; no published service or a refused ticket also count,
    // so a switched-off loop is retried slowly instead of every 3 s.
    let failures = 0;

    const refetchAll = () => {
      if (coalesce) return;
      coalesce = setTimeout(() => {
        coalesce = null;
        void queryClientRef.current.invalidateQueries({
          predicate: q => String(q.queryKey[0] ?? "").startsWith("/api/fixed-loop"),
        });
      }, COALESCE_MS);
    };

    const moveVehicle = (lat: number, lon: number, ts: number) => {
      queryClientRef.current.setQueryData<ServiceCache>(getGetFixedLoopServiceQueryKey(), old => {
        if (!old?.service) return old;
        const prev = old.service.location ? Date.parse(old.service.location.updatedAt) : 0;
        if (ts <= prev) return old;
        return { ...old, service: { ...old.service, location: { lat, lon, updatedAt: new Date(ts).toISOString() } } };
      });
      // Home's map too. Its answer keeps its age: the other vehicles did not move.
      const liveKey = getGetMapLiveQueryKey();
      const known = queryClientRef.current.getQueryState<MapLiveResponse | null>(liveKey);
      const moved = moveEjeep(known?.data, { lat, lon, ts });
      if (known && moved && moved !== known.data) {
        queryClientRef.current.setQueryData<MapLiveResponse | null>(liveKey, moved, { updatedAt: known.dataUpdatedAt });
      }
    };

    const scheduleReconnect = () => {
      setConnected(false);
      if (watchdog) { clearTimeout(watchdog); watchdog = null; }
      if (stopped || retry) return;
      const delay = Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** Math.min(failures, 6));
      failures += 1;
      retry = setTimeout(() => {
        retry = null;
        void connect();
      }, delay);
    };

    const resetWatchdog = (request: XMLHttpRequest) => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        watchdog = null;
        try { request.abort(); } catch { /* already closed */ }
        if (xhr === request) scheduleReconnect();
      }, SILENCE_MS);
    };

    async function connect() {
      if (stopped) return;
      try {
        const token = await getAccessToken();
        if (!token) return scheduleReconnect();
        const res = await fetch(`${base}/api/fixed-loop/stream/ticket`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) return scheduleReconnect();
        const { ticket } = (await res.json()) as { ticket: string };
        if (stopped) return;

        let seen = 0;
        let buffer = "";
        const request = new XMLHttpRequest();
        xhr = request;
        request.open("GET", `${base}/api/fixed-loop/stream?ticket=${encodeURIComponent(ticket)}`, true);
        request.setRequestHeader("Accept", "text/event-stream");
        request.onreadystatechange = () => {
          if (request.readyState === XMLHttpRequest.HEADERS_RECEIVED && request.status === 200) resetWatchdog(request);
        };
        request.onprogress = () => {
          resetWatchdog(request);
          const text = request.responseText ?? "";
          buffer += text.slice(seen);
          seen = text.length;
          const events = buffer.split("\n\n");
          buffer = events.pop() ?? "";
          for (const raw of events) {
            let name = "message";
            const data: string[] = [];
            for (const line of raw.split("\n")) {
              if (line.startsWith("event:")) name = line.slice(6).trim();
              else if (line.startsWith("data:")) data.push(line.slice(5).trim());
            }
            if (!data.length) continue;
            let payload: { lat?: unknown; lon?: unknown; ts?: unknown };
            try { payload = JSON.parse(data.join("\n")); } catch { continue; }
            if (name === "ready") {
              failures = 0;
              setConnected(true);
              refetchAll(); // catch up on anything missed while disconnected
            } else if (name === "changed") refetchAll();
            else if (name === "location" && typeof payload.lat === "number" && typeof payload.lon === "number") {
              moveVehicle(payload.lat, payload.lon, typeof payload.ts === "number" ? payload.ts : Date.now());
            }
          }
        };
        request.onerror = scheduleReconnect;
        request.onload = scheduleReconnect; // server ended the stream ("end"): reconnect with a new ticket
        request.send();
      } catch {
        scheduleReconnect();
      }
    }

    void connect();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      if (coalesce) clearTimeout(coalesce);
      if (watchdog) clearTimeout(watchdog);
      try { xhr?.abort(); } catch { /* already closed */ }
      setConnected(false);
    };
  }, [enabled, active]);

  return <LiveContext.Provider value={{ connected }}>{children}</LiveContext.Provider>;
}

export function useFixedLoopLiveStatus(): { connected: boolean } {
  return useContext(LiveContext);
}

/** Polling interval for an e-jeep query: a slow backup while the live stream is up. */
export function useFixedLoopPoll(baseMs: number): number {
  return useContext(LiveContext).connected ? Math.max(baseMs, CONNECTED_POLL_MS) : baseMs;
}
