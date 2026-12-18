# E-jeep live updates: design

Date: 2026-12-15 · Status: draft for approval

## Why

Today the e-jeep screens poll the server, so changes take up to 25–35 s to show. A passenger can see a seat that's already gone, or a driver can miss a fresh reservation at boarding. Trike trips already update live. The e-jeep screens should too.

## Approach (chosen: B, live stream)

| Approach | Result |
|---|---|
| A. Faster polling (3–5 s) | Still delayed. Server load grows with every open phone. Rejected. |
| **B. Live stream (Server-Sent Events) over the existing Redis pub/sub** | About 1–2 s from change to screen. Reuses what trike tracking already does. **Chosen.** |

## Design

- **Stream:** `GET /api/fixed-loop/stream?ticket=…`, authenticated like trip tracking. A short-lived ticket, exchanged from the access token, is signed for the "fixed-loop" scope.
- **Events:**
  - `location { lat, lon, ts, source }`: the loop vehicle's position. The vehicle tracker (IoT) is preferred while fresh, otherwise the driver's phone, as for trips.
  - `changed { runId, version }`: "something about this run changed". It carries no data.
  - `ping`: a heartbeat every 25 s.
- **Clients refetch on `changed`.** Data always comes from the existing endpoints. The stream never carries seat counts or reservations, so it can't disagree with them and leaks nothing.
- **Server publishes** `fixedloop:updates:<serviceId>` after every reservation, cancellation, board / no-show and run status change.
- **Driver app:**
  - Sends its position every 5 s during an active run (boarding or on route), and every 15 s otherwise.
  - Listens to the same stream, so new reservations appear on the manifest immediately.
- **Polling stays as a backup:**
  - 60 s while the stream is connected;
  - today's intervals while it isn't.

## Race conditions and how each is handled

The stream only says "refetch". The database stays the only authority on seats, and it already serialises bookings:
- the run row is locked `FOR UPDATE`;
- there's a unique index per seat and segment;
- there's one active reservation per passenger per run;
- an idempotency `requestId` guards repeated taps;
- there's one active run per vehicle.

| Race | What could go wrong | Rule |
|---|---|---|
| Event sent before the database commit | A client refetches and still sees the old data | Publish only **after** the transaction commits. Never inside it. |
| Two passengers take the last seat | Both screens showed it free | The database locks decide. The loser gets `409`, the app says the seat was just taken, then refreshes. The stream makes this rarer, not impossible. |
| Events arrive out of order, or a slow refetch lands after a newer one | An older screen overwrites a newer one | `changed` carries the run's `version` (its updated-at). The client ignores a version older than what it shows. Location events with an older `ts` are dropped. |
| Phone loses signal on the highway and misses events | The screen silently goes stale | On every (re)connect the client refetches everything once. Backup polling continues. A "Live" / "Updating…" marker shows the state. |
| Driver or vehicle reassigned while a passenger is watching | The map follows the wrong vehicle | The stream re-checks the loop assignment from the database every 10 s and resubscribes, like trip tracking. |
| Phone GPS and vehicle tracker both send | The marker jumps between two sources | Prefer the tracker while it's under 45 s old, as for trips. |
| Several API servers | An event published on one server never reaches clients on another | Publish through Redis, which every server instance subscribes to. Nothing in-memory only. |
| Many phones refetch at once on each event | Server spikes at boarding time | Clients coalesce events for 300 ms before refetching. Redis uses one shared subscriber per server, not one per phone. |
| Driver app switches 5 s ↔ 15 s cadence while the task restarts | Two location tasks, or none | Cadence changes are serialised: one at a time, and stop completes before start. |
| Ticket expires during a long ride | The stream is rejected on reconnect | The client asks for a fresh ticket on every reconnect. The server closes streams after 15 min so tickets and assignments are re-checked. |

## Out of scope

- Trike streams (already live).
- Push notifications.
- Changing how seats are booked or locked.

## Rollout

1. Server, backwards compatible: old apps keep polling.
2. New passenger and driver builds.
3. Check on the two emulators: reserve on the passenger app and see it on the driver manifest within 2 s; open boarding and see it on the passenger app within 2 s.
