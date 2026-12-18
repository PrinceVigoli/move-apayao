# E-jeep Live Updates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The passenger and driver apps see e-jeep position, seat and run changes within about 2 s, through a Server-Sent Events stream.

**Architecture:**
- The API publishes a "changed" signal on Redis after each committed e-jeep change. Driver phone GPS already publishes on `driver:location:<id>`.
- One shared subscriber per API process (a hub) fans both out to open SSE streams.
- Apps refetch their existing queries on `changed`, patch the vehicle position on `location`, and keep slower polling as a backup.

**Tech stack:** Express + ioredis + jose (API); Expo React Native + @tanstack/react-query (apps); node:test via tsx.

**Spec:** `docs/superpowers/specs/2026-12-15-ejeep-live-updates-design.md`

## Global constraints

- **Events:**
  - `location { lat, lon, ts, source }`
  - `changed { runId }`
  - `ping {}` every 25 s
  - `end { reason }`
- **Ticket:** 2-minute JWT with audience `fixed-loop-live`, type `fixed-loop-live`. The stream closes after 15 min.
- **Publish timing:** publish only after the transaction commits.
- **Channel:** `fixedloop:updates:<serviceId>`.
- **Assignment re-check:** every 10 s. It also re-sends the location if it changed (covers the IoT tracker).
- **Client behaviour:**
  - Coalesce `changed` events for 300 ms, then call `invalidateQueries` (react-query cancels the older in-flight refetch, so a newer answer always wins).
  - On every (re)connect, invalidate once.
  - Retry after 3 s.
- **Polling:** 60 s while connected; today's intervals otherwise.
- **Driver upload cadence:** 5 s during a `boarding` / `on_route` run, otherwise 15 s with distance 0. Cadence switches are serialised.
- **Backwards compatible:** old apps keep polling, and no existing response changes.

## Review focus

1. A Redis outage at start-up must not crash the API. The stream still opens and sends location from DB re-checks.
2. A client disconnect must remove its hub listener. No leaked listeners or intervals (test: listener count back to 0).
3. A loop with no published service: the stream sends `end { reason: "no_service" }` and closes.
4. A location message with a non-number lat/lon, or for another driver, is ignored (test).
5. A publish failure (Redis down) after a successful booking must not turn the booking into a 500 (test: `publishFixedLoopChange` swallows and logs).

---

### Task 1: Live hub and publisher (API)

**Files:**
- Create: `artifacts/api-server/src/lib/fixed-loop-live.ts`
- Test: `artifacts/api-server/src/lib/fixed-loop-live.test.ts`

**Interfaces (produces):**
- `fixedLoopChannel(serviceId: number): string` → `"fixedloop:updates:" + serviceId`
- `publishFixedLoopChange(serviceId: number, runId: number, pub?: { publish(c: string, m: string): Promise<unknown> }): Promise<void>`. Never throws; it logs on failure.
- `parseDriverLocation(message: string, driverId: string): { lat: number; lon: number; ts: number } | null`
- `class FixedLoopLiveHub`:
  - `constructor(sub: SubscriberLike)`
  - `addListener(l: HubListener): () => void`
  - `setWatchedDriver(driverId: string | null): Promise<void>`
  - `listenerCount(): number`
  - `HubListener = { serviceId: number; driverId: string | null; onChanged(runId: number): void; onLocation(loc): void }`
  - `SubscriberLike = Pick<Redis, "psubscribe" | "subscribe" | "unsubscribe" | "on">`
- `getFixedLoopHub(): FixedLoopLiveHub`: a lazy singleton built on `getRedisSub().duplicate()`, or a no-op subscriber when `REDIS_URL` is unset.

- [ ] Step 1: write the tests:
  - channel name;
  - `publishFixedLoopChange` calls `publish("fixedloop:updates:3", '{"runId":9}')`;
  - a rejecting publish resolves without throwing;
  - `parseDriverLocation` returns null for bad JSON, non-number lat, or a mismatched driverId;
  - the hub with a fake subscriber delivers a `pmessage` on `fixedloop:updates:3` to a listener with serviceId 3 and not to serviceId 4;
  - the unsubscribe function returned by `addListener` brings `listenerCount()` to 0.
- [ ] Step 2: `npm test`. Expect the new tests to FAIL (module missing).
- [ ] Step 3: implement:
  - The hub `psubscribe`s `fixedloop:updates:*` once.
  - `setWatchedDriver` swaps a single `driver:location:<id>` subscription.
  - `pmessage` and `message` handlers fan out to listeners.
- [ ] Step 4: `npm test`. Expect PASS.

### Task 2: Ticket, stream route and publish points (API)

**Files:**
- Modify: `artifacts/api-server/src/lib/tokens.ts`. Add `signFixedLoopTicket(userId)` and `verifyFixedLoopTicket(token): Promise<{ userId: string }>`.
- Create: `artifacts/api-server/src/routes/fixed-loop-live.ts`. Mount it next to `fixed-loop` in `routes/index.ts`.
- Modify: `artifacts/api-server/src/routes/fixed-loop.ts`. After the commit of each of these, call `void publishFixedLoopChange(run.serviceId, run.id)`:
  - reservation create;
  - cancel;
  - walk-in;
  - check-in;
  - run control.
- Test: `artifacts/api-server/src/lib/tokens.fixed-loop.test.ts`.

**Endpoints:**
- `POST /fixed-loop/stream/ticket` (`requireAuth`, any role) → `{ ticket, expiresIn: 120 }`.
- `GET /fixed-loop/stream?ticket=`:
  - Verify the ticket and that the user is active, or return 401.
  - Run `loadService()`. If it isn't published, send `end { reason: "no_service" }`.
  - Write SSE headers as in `routes/tracking.ts`.
  - Send the current location from `serviceResponse()` if present.
  - Register a hub listener and call `hub.setWatchedDriver(row.driverId)`.
  - Every 10 s, re-check `loadService()` and the location. Resubscribe on driver change, and send `location` if it moved.
  - Heartbeat every 25 s. Close after 15 min with `end { reason: "rotate" }`.
  - On `req.close`, remove the listener and clear the timers.

- [ ] Step 1: tests:
  - the ticket round-trips the userId;
  - a trip-tracking ticket is rejected by `verifyFixedLoopTicket`;
  - an expired or garbage ticket throws.
- [ ] Step 2: `npm test`. Expect FAIL.
- [ ] Step 3: implement the tokens, the route and the five publish calls (after `await db.transaction(...)` returns, never inside).
- [ ] Step 4: `npm test` and `npx tsc --noEmit -p .`. Expect PASS.

### Task 3: Passenger app live hook

**Files:**
- Create: `artifacts/mobile/hooks/useFixedLoopLive.ts`. It exports:
  - `FixedLoopLiveProvider({ children })`: opens the stream while the user is signed in and the app is active (`AppState`);
  - `useFixedLoopPoll(base: number): number`: returns 60 000 when connected, otherwise `base`;
  - `useFixedLoopLiveStatus(): { connected: boolean }`.
- Modify: `artifacts/mobile/app/(tabs)/_layout.tsx` (wrap in the provider).
- Modify these screens, replacing every fixed-loop `refetchInterval: N` with `useFixedLoopPoll(N)`:
  - `app/(tabs)/index.tsx`
  - `app/(tabs)/routes.tsx`
  - `app/reservation/[id].tsx`
  - `app/reservations.tsx`
  - `components/FixedLoopBookingScreen.tsx`
- Modify: `components/FixedLoopVehicleCard.tsx`. The location line reads "Live e-jeep location" when connected, or "Updating…" when not connected and a point exists.

**Behaviour:**
- Same XHR SSE parsing as `hooks/useTripTracking.ts`. It parses only new text since the last index.
- `changed` → a 300 ms debounce, then `queryClient.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith("/api/fixed-loop") })`.
- `location` → `setQueryData(getGetFixedLoopServiceQueryKey(), …)` replacing `service.location`, only if `ts` is newer than the cached `updatedAt`.
- On open, invalidate once. On error or end, retry after 3 s with a fresh ticket.

- [ ] Step 1: implement.
- [ ] Step 2: `pnpm --filter @workspace/mobile run typecheck`. Expect PASS.

### Task 4: Driver app live hook and upload cadence

**Files:**
- Create: `artifacts/driver/hooks/useFixedLoopLive.ts`. Same API as Task 3. The invalidate predicate matches `/api/fixed-loop`.
- Modify: `artifacts/driver/app/(tabs)/_layout.tsx` (the provider).
- Modify: `artifacts/driver/components/FixedLoopOperatorPanel.tsx` and `app/(tabs)/index.tsx`. Use `useFixedLoopPoll` for the fixed-loop intervals.
- Modify: `artifacts/driver/lib/location-task.ts`. Add `setLocationCadence(mode: "run" | "idle"): Promise<void>`:
  - `run` = `timeInterval: 5000`;
  - `idle` = `15000`;
  - `distanceInterval: 0` in both;
  - restart only if running and the mode changed, serialised through a promise chain.
- `FixedLoopOperatorPanel` calls `setLocationCadence("run")` while its active run's status is `boarding` or `on_route`, and `"idle"` otherwise.

- [ ] Step 1: implement.
- [ ] Step 2: `pnpm --filter @workspace/driver run typecheck`. Expect PASS.

### Task 5: Verification and review

- [ ] Run `npm test` and `npx tsc --noEmit -p .` in the API.
- [ ] Run typechecks: `pnpm -w run typecheck:libs`, mobile, driver and dashboard.
- [ ] Fresh reviewer on the whole diff, focused on the race table in the spec and the review focus above.
- [ ] End-to-end on the emulators after deploy (needs the user's go-ahead):
  - reserve on the passenger app → it appears on the driver manifest in ≤ 2 s;
  - open boarding → it appears on the passenger app in ≤ 2 s.
