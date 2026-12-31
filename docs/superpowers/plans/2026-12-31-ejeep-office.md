# The e-jeep page of the office: implementation plan

**Goal:** The office cancels e-jeep trips, brings them back, ends a trip that nobody ended, changes the driver and switches the e-jeep off, each with one button. Everybody who booked gets a message with the reason.

**Architecture:** Seven new addresses under `/api/admin/fixed-loop` (contract: `lib/api-spec/openapi.yaml`, "Ejeep"). All writes go through one library on the server, which the driver's own buttons use too, so a trip is cancelled in one way only. The admin page reads one answer for a day and asks again every 15 seconds. The apps that are installed (1.1.0) stay as they are: no answer that they read changes its shape.

**Database step 0037:** four empty columns, so an older server can run on: `fixed_loop_runs.cancel_reason_code`, `fixed_loop_runs.cancelled_by`, `fixed_loop_reservations.run_cancelled_at`, `loop_vehicles.driver_since`.

## Rules that hold everywhere

- **Locks:** (the lock of the new driver, only for a change of driver) → the service row `FOR UPDATE` → the trips by id `FOR UPDATE` → the bookings, read in a new statement → places → trips → vehicle → activity log. One `now`, taken after the locks. `ensureRuns`, messages and live signals never run inside.
- **Cancel** takes a list of trips. Trips of today or later that are planned, and every trip that people are getting on, are cancelled. What left, is over, or was cancelled by the driver is skipped and named. A trip that the office has cancelled already counts as cancelled and tells nobody again.
- **A booking that lost its ride** has the status `cancelled` and `run_cancelled_at`. The reason stands at the trip, never at the booking: there it would read as if the passenger had cancelled.
- **Who is told:** the newest booking of each passenger on the trip. Nobody is told about a trip that should have left more than 60 minutes ago. The answer to the office names the people without a phone for messages.
- **Bring back:** only a trip that never started. When it was cancelled less than 15 minutes ago, the same places come back. Later people must book again.
- **End a trip on the road:** `arrived` counts as done; `cannot_go_on` completes who is on board, cancels who still waits, and marks the trip as ended early (completed, with `cancelled_by`). A trip that was forgotten for more than two hours ends at its last sign, not now.
- **Change of driver:** only the `driver_id` of the same vehicle row changes. Refused while a trip is on the road. The former driver sees the list of a finished trip only when they drove it.
- **Switch off** cancels all coming trips; **switch on** brings back what the switch cancelled. While it is off, no trips are made for new days.
- **Activity log:** one row for each press, with ids only: `fixed_loop.runs_cancelled`, `runs_restored`, `run_ended`, `driver_changed`, `switched_off`, `switched_on`.

## Tasks

- [x] 1. Database step 0037 and its test (`lib/ejeep-office-schema.db.test.ts`).
- [x] 2. Contract and generated code.
- [x] 3. The messages: `lib/ejeep-words.ts`, `manilaWords` in `lib/manila-time.ts`.
- [ ] 4. `lib/ejeep-cancel.ts`: cancel, bring back, end; the driver's buttons use it.
- [ ] 5. `lib/ejeep-driver.ts`: who may drive, change of driver, who may open a passenger list.
- [ ] 6. `lib/ejeep-switch.ts`: off and on; `ensureRuns` makes nothing while off.
- [ ] 7. `lib/ejeep-day.ts`: one day for the office, the problems, the part in `GET /admin/waits`.
- [ ] 8. `routes/admin-ejeep.ts`: the seven addresses; roles, refusals, `no-store`.
- [ ] 9. Reports, SOS, rating and receipt know trips that ended on the way.
- [ ] 10. The page, its windows and `/loops/stops`.
- [ ] 11. To-do list, menu, Rides, Account deletion, Help, activity log, hosting guide.
- [ ] 12. Reviews, all tests with a real database, the example system in a browser on a computer and a phone.

## What to look at when reviewing

- Two people press at the same moment; a booking in the same second; a trip that leaves while the window is open.
- A group: six people, one phone. Two bookings of one person on one trip, one of them cancelled earlier.
- Midnight in Manila, and a trip that was left open yesterday.
- The answer to the first request is lost and the office presses again.
- An admin page or an app that was opened before the update.
