# The e-jeep page of the office: implementation plan

**Goal:** The office cancels e-jeep trips, brings them back, ends a trip that nobody ended, changes the driver and switches the e-jeep off, each with one button. Everybody who booked gets a message with the reason.

**Architecture:** Seven new addresses under `/api/admin/fixed-loop` (contract: `lib/api-spec/openapi.yaml`, "Ejeep"). All writes go through one library on the server, which the driver's own buttons use too, so a trip is cancelled in one way only. The admin page reads one answer for a day and asks again every 15 seconds. The apps that are installed (1.1.0) stay as they are: no answer that they read changes its shape.

**Database step 0037:** five empty columns, so an older server can run on: `fixed_loop_runs.cancel_reason_code`, `fixed_loop_runs.cancelled_by`, `fixed_loop_runs.restored_at`, `fixed_loop_reservations.run_cancelled_at`, `loop_vehicles.driver_since`.

## Rules that hold everywhere

- **Locks:** (the lock of the new driver, only for a change of driver) → the service row `FOR UPDATE` → the trips by id `FOR UPDATE` → the bookings, read in a new statement → places → trips → vehicle → activity log. One `now`, taken after the locks. `ensureRuns`, messages and live signals never run inside.
- **Cancel** takes a list of trips. Trips of today or later that are planned, and every trip that people are getting on, are cancelled. What left, is over, or was cancelled by the driver is skipped and named. A trip that the office has cancelled already counts as cancelled and tells nobody again.
- **A booking that lost its ride** has the status `cancelled` and `run_cancelled_at`. The reason stands at the trip, never at the booking: there it would read as if the passenger had cancelled.
- **Who is told:** the newest booking of each passenger on the trip. Nobody is told when it does not help any more: an hour after the time of the trip, after the booking, or after the message that it runs after all, whichever came last; two hours when the trip had left. The answer to the office names the people without a phone for messages.
- **Bring back:** only a trip that never started. When it was cancelled less than 15 minutes ago, the same places come back. Later people must book again. A trip that is more than 20 minutes late can't be booked until people get on: who had lost it before reads that they can get on without a booking.
- **End a trip on the road:** `arrived` counts as done; `cannot_go_on` completes who is on board, cancels who still waits, and marks the trip as ended early (completed, with `cancelled_by`). A trip that was forgotten for more than two hours ends at its last sign, not now.
- **Change of driver:** only the `driver_id` of the same vehicle row changes. Refused while a trip is on the road. The former driver sees the list of a finished trip only when they drove it.
- **Switch off** cancels all coming trips; **switch on** brings back what the switch cancelled. While it is off, no trips are made for new days.
- **Activity log:** one row for each press, with ids only: `fixed_loop.runs_cancelled`, `runs_restored`, `run_ended`, `driver_changed`, `switched_off`, `switched_on`.

## Tasks

- [x] 1. Database step 0037 and its test (`lib/ejeep-office-schema.db.test.ts`).
- [x] 2. Contract and generated code.
- [x] 3. The messages: `lib/ejeep-words.ts`, `manilaWords` in `lib/manila-time.ts`.
- [x] 4. `lib/ejeep-cancel.ts`: cancel, bring back, end; the driver's buttons use it.
- [x] 5. `lib/ejeep-driver.ts`: who may drive, change of driver, who may open a passenger list.
- [x] 6. `lib/ejeep-switch.ts`: off and on; `ensureRuns` makes nothing while off.
- [x] 7. `lib/ejeep-day.ts`: one day for the office, the problems, the part in `GET /admin/waits`.
- [x] 8. `routes/admin-ejeep.ts`: the seven addresses; roles, refusals, `no-store`.
- [x] 9. Reports, SOS, rating and receipt know trips that ended on the way.
- [x] 10. The page, its windows and `/loops/stops`.
- [x] 11. To-do list, menu, Rides, Account deletion, Help, activity log, hosting guide.
- [x] 12. Reviews, all tests with a real database, the example system in a browser on a computer and a phone.

## Changed after the review of the whole

- People can book a trip that is boarding or on the road at any hour, so "too late for a message" counts from their booking too. The page knows the number before the press (`tooLate`).
- A trip that is brought back after its time stays planned: people read "..., but late", the driver reads where it stands in the app.
- One message at a time for each person, so that "runs after all" is never there before "cancelled".
- Who sat in a trip that was cancelled before it left has not ridden (`carried`); the SOS still counts them.
- The office cancels a trip that the switch had cancelled: from then on it is a cancel of the office, and stays one when the e-jeep is switched on.
- The office ends a trip late as "arrived": who booked it after it should have arrived is told to book another one.
- After a breakdown the installed app shows "This trip was cancelled." to those who still waited, and an SOS within two hours still says how many people are there.
- The page: grey lines instead of an alarm for a list that is asked again just now; a window that says so when somebody else was faster; a card that says "Passengers can't book" also when only the driver is missing.

## Changed after the second look at these corrections

- Who read that a late trip runs after all is told when it is cancelled once more, and so is the driver (`restored_at`).
- A ticket from before a trip came back does not say that the trip was cancelled when it ran.
- What the page shows stays while it asks again, and an open window with what it says. The reason of a failure stays too.
- When somebody else was faster, the button in the window does nothing more, but the keyboard keeps its place on it.
- No line about the SOS sound stands above the pages any more.

## What to look at when reviewing

- Two people press at the same moment; a booking in the same second; a trip that leaves while the window is open.
- A group: six people, one phone. Two bookings of one person on one trip, one of them cancelled earlier.
- Midnight in Manila, and a trip that was left open yesterday.
- The answer to the first request is lost and the office presses again.
- An admin page or an app that was opened before the update.
