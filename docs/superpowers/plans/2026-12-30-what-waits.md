# One list of everything that waits, and a shorter menu

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The first page of the admin system shows everything that waits for the office in one list, the most urgent on top, each line with one button that opens exactly those things. The menu has 14 entries instead of 24, shows the same numbers, and keeps the rest behind "More".

**Architecture:** One small route `GET /admin/waits` answers only counts and dates. The page frame asks it once a minute; the list, the numbers in the menu and the number cards read that one answer, so they can't differ. The SOS lines come from the list that every page already asks for every 10 seconds. Which lines there are, in which order and with which words is decided in one file without React. What a page shows stands in its address, so every button can open exactly what was counted. No migration, no new package, nothing changes in the apps or on the website.

**Tech stack:** Express 5, drizzle, Postgres/PostGIS, OpenAPI + orval, React 19, react-query 5, wouter 3, Tailwind 4, `node:test` with tsx.

**Spec:** the page the owner read on 28 December 2026 and answered on 30 December 2026 with "Yes, build it". The drawing is binding: `C:/mvq/.superpowers/waits/shots/drawing.png`. Its words:

- "Then: everything that waits stands on the first page, the most urgent on top. The menu shows the same numbers and only what the office needs often." "The other pages are behind 'More'."
- First page: title "Overview", under it only the date "Monday, 28 December 2026"; one white card over the full width, "To do today", on the right "Updated a moment ago"; each line has a coloured sign, a bold sentence, a small grey sentence and one white button; the last line on grey ground with a tick: "Nothing waits for you: trackers."
- The green line around the card in the drawing only marks what is new and is not built. The menu beside the card is the old one; the new menu is the right one below it.
- Menu: **Every day** Overview, SOS, Map, Rides, Reports from people, People. **The service** E-jeep, E-trike routes, C-trike terminals, Places, C-trike fare, Office phone. **Numbers** Statistics, Files for DOST. At the bottom **More** with an arrow and **Help**. Headings in normal letters, nothing under "MOVE Apayao".

My calls where the drawing is silent are in `C:/mvq/.superpowers/waits/brief.md`; facts about the code with file and line are in `words.txt`, `tests-people.txt` and `readers.json` in the same folder. Read the part for your task before you start.

## Global constraints

- Everything stays on this computer: no push, no pull request, nothing on the live server, no Docker. Tests that need a database are files named `*.db.test.ts`; they skip themselves without one. GitHub does not run them either; the coordinator runs them later with the owner's yes.
- Plain English for people who are not technical: short sentences, no jargon, straight apostrophes, no em dashes in new texts. "SOS" is one SOS and many SOS.
- Words: a **report** is only what a person sent; what is downloaded is a **file**. In a sentence it is a **ride**; the number stays "Trip #409", the e-jeep stays "E-jeep trip #12".
- **Never a 0 and never "Nothing waits" for something that was not checked.** A part that could not be checked says so and has "Try again".
- The number in the menu, the line in the list and the page behind the button show the same things, also right after the office changed something.
- A town admin (`municipal_admin`) sees only the own town and never a link to a page that is closed for them. The route takes no input at all; the town comes from the account.
- Only counts, dates and the number of the oldest ride leave the new route. No names, no phone numbers, no texts of reports.
- Dates and times on the pages come from `artifacts/dashboard/src/lib/dates.ts` only, always Manila time. Ages and "today" are counted from the server's clock, not from the clock of the office computer.
- The addresses of the pages stay as they are. No legal text changes. The titles inside the files for DOST stay.
- No new packages. `TERMS_VERSION`, `PRIVACY_VERSION`, `lib/db` and its migrations are not touched.
- Many files have CRLF line ends in the working copy. Change them with an editor that keeps them. Generated files (`lib/api-client-react/src/generated`, `lib/api-zod/src/generated`) are never changed by hand; the contract is finished with task 1 and nobody else changes `openapi.yaml`.
- Heavy commands (type check, build, whole test suites) run one at a time: `bash /c/mva/.superpowers/heavy.sh <command>`. One test file with `tsx --test` is not heavy.
- Several builders work in the same folder at the same time. Each one changes only the files of the own task. Nobody commits; the coordinator commits after the review.
- **Two rounds.** The owner sees every new screen as a drawing before it is built. Four parts were never drawn: the page Help (6b), the row of tabs on People (7), the list of rides that have not ended (8b) and the first page of a town (10). They are built only after the owner's yes to `app-review/new-page-1 to 4`. First round, side by side: 5, 6, 8, 9. Second round: 6b, 7, 8b, then 10 alone. Task 4 is finished before the first round starts.
- Files that two tasks would need: `index.css` only task 6 (the card uses the colours of `TONE_SOFT`, they exist); `lib/page-copy.test.ts`, `lib/status-display.ts` and the text in `artifacts/dashboard/index.html` only task 9; `pages/old-lists.test.ts` task 8 in the first round; `components/page-header.tsx` only task 7.

## Review focus

1. An answer that is old counts as not checked: older than 3 minutes for what waits, older than 30 seconds for SOS (the rule of the red line). After a night asleep the page never says "Nothing waits for you" from yesterday.
2. The server answers only a part, answers nothing, or is an older one without the route (404 after an update was taken back): no 0, no "Nothing waits", the SOS lines stay, the rest says that it is not known.
3. The office approves a driver, closes a report, ends a deletion or saves a number: line, menu number and tab go down at once, not a minute later; the button opens a page that shows just what was counted, also when there are more than 50 newer things.
4. A town admin: only the own town, no number for reports, no line that leads to a closed page; an account of another town that signs in on the same computer never sees the old numbers.
5. Low and narrow windows: 1366 × 650 shows the whole menu without scrolling; "More" opened stays reachable; the narrow menu with signs only (up to 1280 px) and a phone of 360 px.
6. Time: midnight in Manila, the turn of the year, an office computer whose clock is wrong, a page that stays open over night ("today" becomes "yesterday", the date under the title changes).

---

## Task 1: Contract and shared parts (done by the coordinator)

**Files:** `lib/api-spec/openapi.yaml`, generated clients; create `artifacts/dashboard/src/lib/waits-query.ts` + test, `hooks/use-address-choices.ts` + test; change `lib/dates.ts` + test.

**Produces, in the API:**
- `GET /admin/waits` (`getAdminWaits`) → `WaitsResponse`: `checkedAt`, `municipality` (null for the province) and the parts. **A part that is `null` could not be checked. A part that is missing is not for this account.**
  - province: `reports {count, oldestAt, fromPassengers, fromDrivers}`, `rides {count, oldestAt, oldest: {kind: "trip" | "walk_up" | "ejeep", id, status} | null}`, `applications {count, oldestAt}`, `deletions {count, oldestAt}`, `feedback {count, oldestAt, fromPassengers, fromDrivers}`, `trackers {count, oldestAt}`, `officePhone {townsWithout: Municipality[]}`, `emergencyPhones {missing: {kind, towns: Municipality[]}[]}`
  - town: only `applications`, `officePhone`, `emergencyPhones`
- `GET /incidents`: new `status` (`open | reviewing | resolved`) and `withoutSos` (boolean).
- `GET /account-deletion/requests`: `status` may be `open` = pending and reviewing, oldest first.
- `GET /admin/trips/stuck`: `driverName` in each row and a third list `ejeepRuns {id, status, unitLabel, driverId, driverName, since}`. Both are optional in the contract, because an older server does not send them.

**Produces, in the admin page:**
```ts
// lib/waits-query.ts, same form as lib/sos-list-query.ts
export const WAITS_POLL_MS = 60_000
export const WAITS_QUERY   // queryKey, queryFn (gives up after 15 s), retry: false, networkMode: "always", refetchOnWindowFocus, refetchOnReconnect
/** After every change that can take a line away or bring one, also when it was refused or no answer came. A question that is on its way is stopped and asked anew. */
export function askWaitsAgain(queryClient: QueryClient): void
/** Page frame only: asks every minute, and when another page is opened and the last answer is older than 10 seconds. */
export function useWaitsFeed(enabled: boolean, page: string): void
/** As loadState, but an answer older than 3 minutes is "old" too: a tab that nobody looks at is not asked for. */
export function waitsState(query: LoadLike & { dataUpdatedAt: number }, now: number): LoadState
/** Everybody else: reads the last answer and never asks. */
export function useWaits(): UseQueryResult<WaitsResponse>

// hooks/use-address-choices.ts: what a page shows stands in its address, the first value of each list is the normal one
export function useAddressChoices<D extends Record<string, readonly [string, ...string[]]>>(choices: D):
  [{ [K in keyof D]: D[K][number] }, (next: Partial<{ [K in keyof D]: D[K][number] }>) => void]

// lib/dates.ts, each takes string | Date | null | undefined and gives "" for no date
export function longDay(value): string                    // "Monday, 28 December 2026"
export function dayWords(value, now: Date): string        // "22 December"; with the year only when it is more than half a year away
export function fromWords(value, now: Date): string       // "today, 9:07 AM", "yesterday, 9:07 AM", else dayWords
export function sinceWords(value, now: Date): string      // "10:45 AM", "yesterday, 10:45 AM", else dayWords
```
- [ ] Tests: an unknown value in the address gives the normal one; choosing the normal value takes the word out of the address; other parts of the address (`?find=`) stay; two choices in one call are both kept; the address is replaced, so "Back" leaves the page. Dates: 11:59 PM and midnight in Manila, 22 December seen on 5 January, a deadline on 21 January seen in December, no date.

## Task 2: Server: what waits, and the rides that have not ended

**Files:** create `artifacts/api-server/src/lib/waits.ts` + test, `lib/waits-db.ts`, `lib/rides-not-ended-db.ts`, `routes/waits.ts`, `routes/waits.test.ts`, `routes/waits.db.test.ts`, `lib/waits-openapi.test.ts`; change `routes/index.ts`, `routes/trips.ts` (only `GET /admin/trips/stuck`), `lib/admin-scope.test.ts`.

**Interfaces:**
```ts
// waits.ts, pure
export function townsWithoutOffice(rows: readonly { area: string; phone: string }[], towns: readonly Municipality[]): Municipality[]
export function missingEmergencyNumbers(rows: readonly { area: string; kind: EmergencyPhoneKind; phone: string }[], towns: readonly Municipality[]): { kind: EmergencyPhoneKind; towns: Municipality[] }[]
export async function gather<T extends Record<string, () => Promise<unknown>>>(parts: T, deps: { budgetMs: number; failed(part: string, error: unknown): void }):
  Promise<{ [K in keyof T]: Awaited<ReturnType<T[K]>> | null }>
export function waitsHandler(deps?: WaitsDeps): RequestHandler      // in routes/waits.ts, deps for the test, as in routes/incidents.ts
// rides-not-ended-db.ts: one condition, used by the route of the list and by the count
export async function listRidesNotEnded(cutoff: Date): Promise<{ trips: …; walkUps: …; ejeepRuns: … }>     // at most 200 each, oldest first
export async function countRidesNotEnded(cutoff: Date): Promise<{ count: number; oldestAt: Date | null; oldest: { kind; id; status } | null }>
```
- [ ] The parts run in this order, the most urgent first: officePhone, reports, rides, applications, emergencyPhones, trackers, deletions, feedback.
- [ ] `gather` runs the parts one after another (the server has 10 database connections), a part that throws is `null` and logged with its name, and when the budget of 5 seconds is used up the running part and the rest are `null`; the running part is given to `failed` too ("no answer in time"), the rest are not started, and the timer is cleared after each part. It never throws. Tests with a part that hangs, one that throws and one behind it.
- [ ] Conditions. reports: `incident_reports` with type other than `sos` and status `open`; `fromPassengers` and `fromDrivers` from `users.role` of the reporter (a driver is every role that is not `passenger`). rides: as `GET /admin/trips/stuck` today (3 hours, `FORCE_CLOSABLE`, `WALK_UP_OPEN`), plus `fixed_loop_runs` with status `boarding` or `on_route` whose `coalesce(started_at, departure_at)` is older than 3 hours; the driver of an e-jeep trip is `coalesce(fixed_loop_runs.driver_id, loop_vehicles.driver_id)` (join on `vehicle_id`), because `driver_id` is written only when the trip starts. applications: `approval_status = 'pending'`, also of accounts that are switched off, as the page counts them; for a town only the own town (`driverScopeCondition`). deletions: status `pending` or `reviewing`, oldest `requested_at`. feedback: status `open`. trackers: open and not acknowledged, the rule of `unacknowledgedOpenCount`. officePhone: a town waits when it has no own number and the province has none (`numberForTown`). emergencyPhones: a kind waits for the towns that have no own number while the province has none (`numberForTown` with the rows of one kind).
- [ ] `oldestAt` is the smallest `created_at` for reports, applications and feedback, the smallest `requested_at` for deletions and the smallest `started_at` for trackers. Every date is a real `Date` before it leaves the function: `min(column)` of drizzle or `.mapWith(<timestamp column>)` as in `trips.ts:1276`; `min()` around a `coalesce` gives the text of Postgres, and the type check does not see it.
- [ ] The route: `requireAuth`, `requireAdminScope()`, `Cache-Control: no-store`, always 200 for an admin, no audit line (nothing about a person leaves it), no input. A town gets exactly the keys `checkedAt, municipality, applications, officePhone, emergencyPhones`.
- [ ] `MUNICIPAL_ROUTES` in `admin-scope.test.ts` gets `GET /admin/waits` with a reason in one line.
- [ ] `GET /admin/trips/stuck` answers from `listRidesNotEnded`; the driver's name is `users.full_name`; the old fields stay as they are.
- [ ] `routes/waits.test.ts` (no database): 401 without a sign-in, 403 for a driver, a passenger and a developer, the keys of a town and of the province, one part fails and the others stay, no-store.
- [ ] `routes/waits.db.test.ts`: every condition with one row that counts and one that does not; the oldest date with two rows; a second town that must not leak into the first; the count of the rides equals the length of the list for the same data, with a trip, a ride from the road and an e-jeep trip; an e-jeep trip that is still boarding carries the name of the driver of its vehicle; every date in the answer is ISO (`new Date(x).toISOString() === x`). `lib/waits-openapi.test.ts` demands that `ejeepRuns` and `driverName` stay optional. Pattern: `routes/incidents.db.test.ts`, `routes/office-phone.db.test.ts`, `lib/municipal-admin.db.test.ts`; delete the own rows in `finally`.

## Task 3: Server: pages can ask for exactly what was counted

**Files:** `routes/incidents.ts` + `incidents.test.ts` + `incidents.db.test.ts`, `lib/incidents-read-db.ts` + `lib/incidents-read.db.test.ts`, `routes/account-deletion.ts` + a test, `lib/sos-email.ts` + `sos-email.test.ts`, `lib/rate-limit.ts`, `routes/fare-policy.ts`.

- [ ] `GET /incidents?status=open`: filters in SQL for all three views (all, own, town); an unknown value is 400 with the possible values, as for `type`. `withoutSos=true` leaves out `sos`; for a town it gives an empty list; anything but `true` or `false` is 400 (read the word itself, as `parseWithoutTracker` in `lib/fleet-vehicles.ts` does; `z.coerce.boolean()` and the generated `ListIncidentsQueryParams` read "false" as true; test: `withoutSos=false` still shows the SOS). Both narrow a view and never widen it. Without them every answer is as today.
- [ ] `GET /account-deletion/requests?status=open`: pending and reviewing, oldest first. The other values stay newest first.
- [ ] Sentences the office reads: `sos-email.ts:68` "Open the admin page and press SOS in the menu."; `incidents.ts` "This report was not found."; `rate-limit.ts:122` "Too many downloads. Wait a minute and try again."; `fare-policy.ts:56` "These fares can't be saved."

## Task 4: Admin page: rules and words of the list (coordinator, before the first round)

**Files:** create `artifacts/dashboard/src/lib/what-waits.ts` + test; `lib/load-state.ts` (`export type LoadState`); `lib/waits-query.ts` + test (see task 1); `lib/dates.ts` + test: `atWords` ("at 7:00 AM", "yesterday at 7:00 AM"), `sinceDay` ("9:07 AM" today, else "27 December"). It also exports `listed(names)` ("SOS, reports and trackers").

**Interfaces:**
```ts
export type WaitKind = "sos" | "officePhone" | "reports" | "sosTaken" | "rides" | "applications" | "emergencyPhones" | "trackers" | "deletions" | "feedback"
export type WaitTone = "danger" | "warning" | "neutral"
export interface WaitLine { key: string; kind: WaitKind; tone: WaitTone; title: string; detail: string; action: string; href: string }
/** A line without a page behind it: its button asks this source again. */
export interface NotChecked { key: string; ask: "sos" | "waits"; tone: WaitTone; title: string }
export interface ToDo { lines: (WaitLine | NotChecked)[]; nothing: string[]; allClear: boolean }
export interface WhatWaits {
  waits: WaitsResponse | undefined; waitsState: LoadState      // by waitsState()
  sos: readonly AdminSos[] | undefined; sosState: LoadState    // by the rule of the red line, see task 5
  sosReadAt: Date                                              // the server's clock when the list of SOS was read
  now: Date                                                    // the server's clock now
}
export function toDoList(input: WhatWaits): ToDo
export interface MenuNumber { count: number; tone: "danger" | "warning"; label: string }
export type MenuNumbers = Readonly<Partial<Record<string, MenuNumber>>>                       // by address
export function menuNumbers(waits: WaitsResponse | undefined, sos: { open: number; handling: number }): MenuNumbers
export function numberBehind(numbers: MenuNumbers, addresses: readonly string[]): MenuNumber | null
export function deletionDeadline(requestedAt: string | Date): Date                            // 30 days
export function deletionDaysLeft(requestedAt: string | Date, now: Date): number               // in days of Manila; 0 on the last day, -1 the day after
export type RideKind = "trip" | "walk_up" | "ejeep"
export function rideName(kind: RideKind, id: number): string                                  // "Trip #409", "A ride from the road", "E-jeep trip #12"
export function rideState(ride: { kind: RideKind; status: string; since: string | Date }, now: Date): string
export function updatedWords(readAt: Date, now: Date): string                                 // "Updated a moment ago" (under 90 seconds), "Updated 3 minutes ago"
```

**The lines.** Order: red, then yellow, then grey; inside a colour the order of this table. One thing = the sentence for one, never "1 reports".

| kind | colour | bold sentence | grey sentence | button |
|---|---|---|---|---|
| sos, one line each, at most 3, the newest first as in the red line | red | `SOS from Wilma Accad, CT-122` (without a plate no comma, without a name "SOS from a driver") | `2 minutes ago. Nobody has taken it yet.`, `Just now. Nobody has taken it yet.`; while the list is old: `12 minutes ago. At 6:05 PM nobody had taken it.` | Open → `/sos/7` |
| the 4th and further | red | `1 more SOS waits`, `2 more SOS wait` | `Nobody has taken it yet.`, `Nobody has taken them yet.`; old: `At 6:05 PM nobody had taken them.` | Open → `/sos` |
| officePhone | red | every town: `Drivers can't call the office`; some: `Drivers from 5 towns can't call the office`, `Drivers from Conner can't call the office`; for a town admin always with the town | `The number of the provincial office is empty.`; for a town admin `There is no number for Luna and none for the provincial office.` | Add it → `/office-phone` |
| reports | red | `2 reports from passengers are open`, `1 report from a passenger is open`, the same with driver(s); from both: `3 reports from people are open` | `The oldest is from today, 9:07 AM.`; one: `It is from today, 9:07 AM.` | Read → `/incidents?status=open` |
| sosTaken | yellow | one: `SOS from Wilma Accad, CT-122, is not closed`; more: `2 SOS are not closed` | one: `Rosa Tamayo took it at 6:07 PM.` (`takenWords`); more: `Somebody takes care of them.`; old: one more sentence `At 6:12 PM it was not closed yet.` / `At 6:12 PM they were not closed yet.` | Open → `/sos/7` or `/sos` |
| rides | yellow | `1 ride has not ended`, `3 rides have not ended` | `Trip #409, in progress since 10:45 AM.`; more: `The oldest: trip #409, in progress since 10:45 AM.` | Look → `/trips?show=not-ended` |
| applications | yellow | `3 new drivers wait for your yes`, `1 new driver waits for your yes` | `The oldest has waited since 22 December.`; one: `Waiting since 22 December.` | Check → `/drivers?tab=applications` |
| emergencyPhones | yellow | `Emergency numbers are missing` | kinds that are empty in every town: `The numbers of the police, the rescue team and the hospital are empty.`, `The number of the hospital is empty.`; kinds that are empty only in some: `Some towns have no number for the police or the hospital.`, one town: `Conner has no number for the police.`; both sentences when there are both; town admin: `The numbers of the police and the hospital in Luna are empty.` | Add them → `/office-phone?show=emergency` |
| trackers | yellow | `1 tracker alert waits`, `2 tracker alerts wait` | `A tracker in a vehicle is silent or has no power. The alert is from today, 9:07 AM.`; more: `The oldest is from today, 9:07 AM.` | Look → `/trackers` |
| deletions | grey; 7 days or less left: yellow; the day after the last day: red | `2 people want their account deleted`, `1 person wants their account deleted` | `The first one must be done by 21 January.`; one: `It must be done by 21 January.`; late: `The first one is late. The last day was 21 January.`, `It is late. The last day was 21 January.` | Look → `/account-deletion` |
| feedback | grey | `2 new messages about the app`, `1 new message about the app` | `From passengers, since 27 December.`, `From passengers and drivers, since 27 December.`; one: `From a passenger, today, 9:07 AM.` | Read → `/feedback?status=open` |

A ride by kind and state (`rideState`): trip `in_progress`, `completing` and every ride from the road "in progress since 10:45 AM"; `requested` "looking for a driver since …"; every other open state "waiting to start since …"; e-jeep "on the road since …"; an e-jeep trip that is still boarding "it should have left at 7:00 AM", "it should have left yesterday at 7:00 AM", "it should have left on 22 December at 7:00 AM", because `since` is then the time of the timetable.

Not checked: `Could not check for SOS.` on top, red, when the list of SOS is old or could not be read and no SOS is known that waits. One line for everything else, first among the yellow ones: `Could not check: office phone, reports and rides.` "Office phone" stands for both cards of that page when both could not be checked; when only the emergency numbers could not, they are named "emergency numbers", because the line about the office number is true then.

`nothing` holds the names of what was checked just now and is empty, in the order of the table: SOS, office phone, reports, rides, new drivers, trackers, account deletion, messages. SOS only when nobody waits and nobody is being taken care of. Office phone only when both the office number and the emergency numbers were checked and none is missing, so the drawn state gives exactly "trackers". Nothing from an old answer is named. `allClear` = everything this account can see was checked just now and is empty.

Menu numbers: `/sos` red `1 SOS not taken yet`, and when every SOS is taken yellow `1 SOS is not closed yet`, `2 SOS are not closed yet`; `/trips` yellow; `/incidents` red; `/drivers`, `/trackers`, `/feedback` yellow; `/account-deletion` yellow, red when the first one is late; the words are the bold sentences. No number for the two lines about phone numbers, as drawn. A count of 0, `null` or a missing part gives no number. `numberBehind`: the sum, red as soon as one of them is red, `4 things wait here`, `1 thing waits here`.

- [ ] Tests: every line of the table with one thing and with several, the drawing's example word for word (seven lines and "trackers"), every state of both sources, a town admin's answer, dates at midnight and at the turn of the year, an unknown state of a ride (a newer server) still gives a sentence.
- [ ] A test proves that no line of a town admin leads to a page that `canOpenPath("municipal_admin", …)` closes, and the same for the province.

## Task 5: Admin page: the card and the first page (first round)

**Files:** create `components/to-do-card.tsx` + `to-do-card.test.ts` + `to-do-card-live.test.ts`; change `components/attention.tsx` + test, `pages/index.tsx` + test.

**Interfaces:** `export function ToDoCard(): JSX.Element` (reads both sources itself); `export function TodayLine(): JSX.Element` ("Monday, 28 December 2026", a `<span>`, because the description of `PageHeader` is a `<p>`). `attention.tsx` keeps `useSosAttention` and `useSosFeedOk`; `AttentionPanel`, `sosAttentionText`, `useTrackerAlertAttention`, `ATTENTION_ICONS` go.

- [ ] `SectionCard` with the title "To do today", on the right `updatedWords`, counted from the older of the two readings. A `<ul>`; per line the sign (36 px, `TONE_SOFT`), title, small sentence, and one link that looks like the white button (`outline`, small; 44 px high on a phone). Title and sentence wrap and are never cut off. The whole line can be pressed, there is one stop for the keyboard, and a screen reader hears "Open: SOS from Wilma Accad, CT-122". On a phone the button stands under the words. Signs: Siren, Phone, TriangleAlert, Siren, Clock, UserCheck, PhoneMissed, Radio, UserX, MessageSquare; for a line that was not checked CircleHelp.
- [ ] The last line is the grey `footer` of `SectionCard` with a tick: "Nothing waits for you: SOS, reports and trackers." It is left out when nothing is named, while something is still loading, and when all is clear. All clear: a tick, "Nothing waits for you", and "Checked: SOS, office phone, …".
- [ ] State of the SOS list, by the rule of `components/sos-feed.tsx:35-39`, which `useSosFeedOk` gets too: "failed" = no list after a failed try or after 30 seconds; "old" = there is one, but the newest try failed or it is older than 30 seconds.
- [ ] States of the card. Loading: three grey rows ("Checking what waits"), SOS lines at once; SOS alone still loading: one grey row on top. What waits could not be read and there is no old answer: the SOS lines, then a small `ErrorState` "It is not known what else waits", or "It is not known what waits" when no SOS line stands above, with "The page could not check it. It tries again by itself." and "Try again". Old after a failed try: `NotUpToDate` above the lines, with a `message` whose time is the server's; the old lines stay, nothing is called empty. Old only by its age (the tab was hidden, the computer slept): the same lines, no red box, the right side says how old it is.
- [ ] "Try again" asks only the source that failed (`refetch` of the shared question, also for the list of SOS). The buttons in the lines are not `disabled` while they try; they show it, and each has its own name ("Try again: SOS"). When a try that somebody pressed is over, the keyboard goes to the card's title (`<span tabIndex={-1}>` in the title of `SectionCard`), also when it failed. The question of every minute never moves the keyboard.
- [ ] The clock: `useSosNow` only inside `ToDoCard` and `TodayLine`. Both take the server's time from the newest answer (`checkedAt`, or `serverTime` by `serverNow`), the computer's time only while there is no answer. Nothing here asks for SOS by itself; only "Try again" does.
- [ ] `pages/index.tsx`: title with its sign, under it only `TodayLine` (the description and the small lines of index.tsx:78-85 go), `ToDoCard`, then the four number cards in one row, the chart and the totals as today. "Some numbers could not be loaded" stands above the cards, not on top; the question for what waits is not part of it, the list says it. "Active trips" → "Rides now"; "Open incidents" → "Open reports", its number comes from `useWaits()`, its link is `/incidents?status=open`; while its answer is old the card keeps the old number like the list and the menu, but an old 0 is "—". The other words from `words.txt` (rides instead of trips, total "Reports and SOS").
- [ ] Tests: the cases of `pages/index.test.ts` stay true for the new card (no 0 while loading, failed is not "nothing", a known SOS stays while the server is away); with the clock: asked again after a minute, server lost and back, the tab was hidden for an hour, "today" becomes "yesterday" while the page is open; a page with an older server (404).

## Task 6: Admin page: the menu and "More" (first round)

**Files:** `lib/nav.ts` + test, `components/shell.tsx` + test, create `components/nav-row.tsx` (`NavRow` moves there from shell.tsx), create `components/nav-more.tsx` + test, `components/nav-icons.ts` + test, `components/count-badge.tsx`, `index.css`, `hooks/use-menu-paths.test.ts` when needed. `components/brand-mark.tsx` belongs to the coordinator.

**Interfaces:**
```ts
export interface NavItemDef { href: string; label: string; townLabel?: string; also?: readonly string[] }
export interface NavGroupDef { id: "daily" | "service" | "numbers"; label: string | null; items: readonly NavItemDef[] }   // null: no heading and no role="group"
export interface MenuDef { groups: NavGroupDef[]; more: NavItemDef[]; help: NavItemDef | null }
export function menuFor(role: string | null | undefined, allowed: Iterable<string>): MenuDef     // words already right for the role
export function isItemActive(location: string, item: NavItemDef): boolean
export function menuWordFor(location: string, role: string | null | undefined): string | null
export function NavMore(props: { items: NavItemDef[]; location: string; collapsed: boolean; numbers: MenuNumbers; onNavigate?: () => void; onSwitched?: () => void }): JSX.Element
```
- [ ] Entries and words as drawn. `/drivers` "People" also stands for `/users`; for a town "Drivers". `/incidents` "Reports from people", town "SOS history". `/reports` "Files for DOST", town "Files to download". Behind More, in this order: Trackers, Account deletion, App feedback, Charging stations, Subscriptions, Environmental factors, Driver wellness, Audit logs, GIS intelligence. Every page an account may open is reached by exactly one entry (not `/shift-checks`). A developer has only GIS: one entry, no heading, no More, no Help. A group or More without entries is not shown. `help` is there as soon as `/help` is among the allowed pages (task 6b opens it).
- [ ] Signs: `/drivers` gets `Users` (two persons, as drawn) for everybody, also on the pages of the drivers; More three dots; `/help` a question mark in a circle. Map keeps its sign of today, so that no two signs are the same. A page without a sign is an error of the test, not the sign of Overview.
- [ ] `NavMore`: a real button, "More", three dots, an arrow that turns; `aria-expanded`, and `aria-controls` only while it is open. Closed it shows the number behind it, open it shows none because the entries carry their own. Open by itself when the shown page lies behind it; pressing it changes that until another page is shown: `const [page, setPage] = useState(location); const [pressed, setPressed] = useState<boolean | null>(null); if (page !== location) { setPage(location); setPressed(null) } const open = pressed ?? behind`. Nothing is stored. Closed by hand while its page is shown, More itself has the look of the current entry. After opening, by hand or by itself, the new entries (or the entry of the shown page) are scrolled into view inside the menu only. The same part serves the wide menu, the narrow one (a sign with a tooltip) and the phone. Test: pages A, B, A.
- [ ] A double click on More opens nothing that slid under the pointer: the `<nav>` in shell.tsx carries the two handlers of `doubleClickGuard` (`lib/double-click.ts`, as `pages/places.tsx` does), and `NavMore` calls `onSwitched` in a layout effect when it opens or closes.
- [ ] Headings in normal letters (no capitals, no wide spacing). No second line under "MOVE Apayao": the prop `subtitle` at shell.tsx:273 is left out. More and Help stand at the bottom of the menu when there is room, inside the one scroll area. The `<nav>` with its scroll area stays in shell.tsx (`page-layout.test.ts` reads it there). Its scroll bar gets a colour that can be seen, `hsl(var(--sidebar-foreground)/.35)`.
- [ ] Numbers from `menuNumbers(waits, useSosAttention())`: red as today; yellow is the bright yellow of the drawing (`bg-sidebar-primary text-sidebar-primary-foreground`). In the wide menu `CountBadge` gets a `title` with its words; in the narrow menu the words stand in the sign's own tooltip ("People. 3 new drivers wait for your yes"), without `title`. The shell's question for tracker alerts goes; `useWaitsFeed(may see what waits, location)` takes its place: provincial and town admins, never a developer.
- [ ] Low windows: `@custom-variant short (@media (min-width: 48rem) and (max-height: 860px) and (pointer: fine));` the head, the headings, the rows (exactly 28 px), the gaps and the sign-out block get smaller there, so that the whole menu stands on 1366 × 650; the classes are worked out in `readers.json`, `menu.fits` (wide menu 621 px, narrow menu 608 px). Everywhere else the sizes of today. "Reports from people" is not cut off beside its number.
- [ ] The sentence in shell.tsx:484 for a town admin stays.
- [ ] Tests: `nav.test.ts` with the exact lists per role; `nav-more.test.ts` (closed, pressed, behind, sum, the second half of a double click); `shell.test.ts` (44 px on phones for More, no question of the shell for a developer, the numbers of the drawn list: SOS red 1, Rides yellow 1, Reports from people red 2, People yellow 3, More yellow 4); `page-layout.test.ts` stays green (two scroll areas).

## Task 6b: Help (second round, after the owner's yes to the drawing)

**Files:** create `lib/help.ts` + test, `pages/help.tsx` + test; change `lib/admin-access.ts` + test, `App.tsx`, `pages/not-available.tsx`, `lib/nav.test.ts`, `components/shell.test.ts` where Help changes them.

- [ ] `/help` for the province and the towns (`PROVINCIAL_PATHS`, `MUNICIPAL_PATHS`; GIS stays last), imported directly like the SOS pages. Not for a developer. Title "Help", "What each page is for, and what to do when an SOS comes." Two cards.
- [ ] "When an SOS comes", five numbered steps:
  1. `Press "Open" in the red line on top of the page, or "SOS" in the menu.`
  2. `Press "I take it", and once more in the window that opens. Then everybody sees that you take care of it.`
  3. `Call the driver. The page shows what is known: the phone number, the last place that the phone sent, and the ride.`
  4. `No answer, or help is needed? Call the police, the rescue team, the hospital or 911. The numbers stand on the same page. Where one is missing, call 911.`
  5. `When the driver is safe or help has come, press "Close the SOS" and choose how it ended.` For a town: `When the driver is safe or help has come, tell the provincial office. Only that office can close the SOS.`

  Below them: `Before an SOS comes: the line on top of every page says if this computer can ring. Press "Test" to hear the alarm.` and `No sound while the red line is there? Click on the page, or press "Turn the sound on".`
- [ ] "What each page is for": every entry of this account's menu, in its order and with its headings, each with its sign, its link, one sentence, and `Before: Trips` where the word changed (the old words are those of `lib/nav.ts` in commit 44b4ed1). People: `Before: Drivers and Users`. The sentences stand in `lib/help.ts`; a test demands one for every page of every role. Look at what a town really sees on a page before you take its sentence.

| page | sentence |
|---|---|
| Overview | `Everything that waits for the office, the most urgent on top.` |
| SOS | `Every SOS that is not closed yet. Take it here and call the driver.` |
| Map | `Where every driver is now, and who is free, on a ride or offline.` |
| Rides | `The rides that passengers order, and why some were cancelled.` |
| Reports from people | `Accidents, floods, vehicle problems, safety reports and messages from a chat, sent by drivers and passengers.` |
| People | `The drivers, new drivers who wait for your yes, and everybody else who has an account.` |
| E-jeep | `The trips of the e-jeep for each day, and its stops.` |
| E-trike routes | `The routes of the e-trikes with their stops, drivers and waiting passengers.` |
| C-trike terminals | `Where c-trike drivers wait in line.` |
| Places | `The places that passengers can search for when they book a c-trike.` |
| C-trike fare | `What a ride with a c-trike costs.` |
| Office phone | `The number that drivers call, and the numbers of the police, the rescue team and the hospital.` |
| Statistics | `How many rides there were, the fares and the kilometers, day by day.` |
| Files for DOST | `Excel and PDF files with the numbers of a period.` |
| Trackers | `The GPS trackers in the e-trikes, and which one is silent or has no power.` |
| Account deletion | `People who want their account deleted. Each one must be done within 30 days.` |
| App feedback | `What people write about the app.` |
| Charging stations | `Where e-jeeps and trikes can charge.` |
| Subscriptions | `The plans of passengers and drivers, and when each one ends.` |
| Environmental factors | `The numbers behind the estimates of energy, fuel and CO₂.` |
| Driver wellness | `The heart rate of e-jeep drivers who agreed to it, from their watches.` |
| Audit logs | `Who did what in this admin system, and when.` |
| GIS intelligence | `Roads that drivers often take, found from the positions of their phones.` |
| town: SOS | `Every SOS from a driver of your town that is not closed yet. Take it here and call the driver.` |
| town: Map | `Where the drivers of your town are now, and who is free, on a ride or offline.` |
| town: SOS history | `Past and current SOS from drivers of your town.` |
| town: Drivers | `The drivers of your town, and new drivers who wait for your yes.` |
| town: Files to download | `Excel and PDF files about the drivers of your town.` |

- [ ] `not-available.tsx`: "Go to Overview" when `homePathFor` gives "/", else "Go to Drivers" as today. So the words follow by themselves with task 10.

## Task 7: Admin page: People (second round, after the owner's yes to the drawing)

**Files:** create `components/people-tabs.tsx` + test, `components/new-drivers.tsx` + test, `components/initials.tsx`, `pages/drivers.test.ts`, `components/driver-dialogs.test.ts`; change `components/page-header.tsx` (new `tabs?: React.ReactNode` right under the title), `pages/drivers.tsx`, `pages/users.tsx`, `pages/driver-detail.tsx`, `components/driver-approval-dialog.tsx`, `components/driver-municipality-dialog.tsx`; tests `pages/old-lists.test.ts` (the entry `drivers` moves to `drivers.test.ts`), `pages/users.test.ts`, `lib/office-accounts.test.ts`, `lib/page-copy.test.ts` (line 65 and the titles of these pages).

- [ ] One row of links that look like tabs: "Drivers" → `/drivers`, "New drivers" with the number of the menu → `/drivers?tab=applications`, "All accounts" → `/users`; only what the account may open, so a town has the first two. `<nav aria-label="People">`, `aria-current="page"`, `replace` on the current one, 44 px on phones, no sideways scrolling at 360 px. After a press the keyboard stands on the new current tab, also between `/drivers` and `/users`: a variable in `people-tabs.tsx` that the press sets and the next row uses once, not `history.state`, which stays after a reload and after Back.
- [ ] `drivers.tsx`: the tab comes from the address; the Radix tabs go. The search field moves into the card of the shown tab; the number of approved drivers stays in the footer of its card. Title "People", for a town "Drivers". Words from `tests-people.txt`, part "proposal"; the rows and the driver's page show "Waiting for your yes" through the `label` of `StatusBadge`.
- [ ] The yellow box stays on "Drivers" (`WaitsBox` of task 8): "3 new drivers wait for your yes" / "They can't take rides until you say yes." [Check]. Its link opens the second tab with the filter on "Waiting for your yes" and an empty search field, so that exactly the counted ones are shown. The town filter stays, and with a town chosen the box names it: "1 new driver from Luna waits for your yes". The tab "New drivers" also puts the filter on "Waiting for your yes" but keeps a typed name, because people look for one person in both lists.
- [ ] The tab "New drivers" is the drawn list, one for computer and phone, in place of the old wide table and its cards: initials, name (a link to the driver's page, pressed on the whole line), "C-trike, CT-131" or "C-trike, no plate number", town, "Waiting since 22 December", an orange "Approve" and a white "Reject". The other states show their badge, the day and the reason, with "Approve", "Restore access" or "Revoke access". Nothing stands below the list: the four number cards go, the choice above the list does the same. Licence, plate, phone, vehicle and town, which had their own columns, stand in the windows that "Approve" and "Reject" open, and what is missing is red there. Whoever writes a reason reads before and after that the driver gets it by email and in the app.
- [ ] With the filter "Waiting for your yes" the one who has waited longest stands first (sorted on the page), and the page says so. Empty: "Nobody waits for your yes" / "New drivers appear here when they have signed up."
- [ ] `users.tsx`: title "People" and the row, nothing else changes; no address hook inside `Users()` itself. The sentence at line 247: "A municipal admin works for one town only: its drivers, map, SOS and SOS history, files, places and phone numbers."
- [ ] `driver-detail.tsx`: back to "New drivers" while the driver is not approved, else "Drivers".
- [ ] After approving, rejecting, revoking and after a change of the town: `askWaitsAgain`, also when the server refused or no answer came (`driver-approval-dialog.tsx` at both places that read the lists again, `driver-municipality-dialog.tsx` in `onSettled`).
- [ ] `drivers.test.ts`: both tabs with an old list, a failed list, "The new drivers could not be loaded" on both (the yellow box can still show the number of the menu), the yellow box and what its link shows.

## Task 8: Admin page: the pages behind the buttons (first round)

**Files:** create `components/waits-box.tsx` + test; change `pages/incidents.tsx`, `lib/incidents-view.ts` + test, `lib/incident-save.ts` + test, `pages/feedback.tsx` + test, `pages/account-deletion.tsx` + test, `pages/trackers.tsx`, `pages/office-phone.tsx`, `components/office-phone-card.tsx`; tests `incidents.test.ts`, `incidents-live.test.ts`, `old-lists.test.ts` (not the parts about drivers and trips), `office-phone.test.ts`, `emergency-phones.test.ts`.

**Interfaces:**
```ts
/** What waits at this address, in the words of the menu; null when nothing waits or it is not known. */
export function useWaiting(address: string): MenuNumber | null
/** The box above a list, in the look of the yellow one on Drivers (red for a red number). Nothing when `waiting` is null. */
export function WaitsBox(props: { waiting: MenuNumber | null; detail?: string; href: string; action: string }): JSX.Element | null
```
- [ ] The number in the menu leads to what it counts: while something waits and the page shows another choice than exactly these, `WaitsBox` stands above the list: "2 reports are open" [Read] → `/incidents?status=open`, "2 new messages about the app" [Read] → `/feedback?status=open`. No box when the number is 0 or not known. The page Account deletion opens with the waiting ones, Trackers has its number on top: no box there.
- [ ] Reports: type and status stand in the address (`useAddressChoices`) and are asked from the server, up to 100. The page keeps its own filter on type and status on top of the server's: a report that was just closed leaves the open list at once, and an older server, which ignores the new words, shows nothing wrong. "All reports" is everything without SOS; the kind "SOS history" shows the SOS (`?type=sos`), title "SOS history" for both roles whenever only SOS are shown, else "Reports from people".
- [ ] Only the province sends `withoutSos=true`, and only for "All reports". A town always asks the same question (`type=sos`, up to 100, never `withoutSos`); its status is filtered in the browser as today, because each of its questions is written into the audit logs.
- [ ] Words of this page: description `Accidents, floods, vehicle problems, safety reports and messages from a chat, sent by drivers and passengers. Past SOS stand under "SOS history".`; "SOS history" of the province: `Past and current SOS from all drivers.`, without any `No SOS yet`; the card is called `Reports`, or `SOS` when only SOS are shown. With a status chosen the line under the card's title only counts ("3 reports", "1 SOS"), and "The status filter looks only at these 40." goes. With `?status=open` one sentence says how a report leaves the first page: `Choose "Reviewing" when you start with a report and "Resolved" when it is done.` Empty with `?status=open`: `No open reports` and the button `Show all reports`. These sentences take the place of those in `words.txt`; "Vehicle problem" instead of "Fleet issue" (`incidents-view.ts:14`).
- [ ] When a change takes a report or a message out of the shown list, a small message says where it is: `Accident #30` / `It stands under "Reviewing" now.`, and the keyboard goes to the status filter, as after the window for closing.
- [ ] Messages: `?status=`; the same small message (`The message stands under "Reviewing" now.`); with `?status=open` the sentence `When you have read a message, choose "Resolved". Then it no longer waits on the first page.`; empty: `No new messages` and the button `Show all messages`.
- [ ] Account deletion: `?status=` with "Open" (pending and reviewing, oldest first, the normal one), "Pending", "Reviewing", "Completed". A request that is marked as reviewing stays in "Open". The hint where else to look names under "Open" only “Completed”, under the three others the same chips as today, never “Open”. Empty "Open": "No open requests. New requests from the apps and the website appear here." The day "must be done by" comes from `deletionDeadline`, "Overdue" from `deletionDaysLeft` with the server's rule of days. An older server refuses the word `open`: the page then shows its honest error.
- [ ] Messages and Account deletion: the page number belongs to the choice. As soon as the word in the address is another one (chip, menu entry, Back), both start at the first page and an open deletion request is closed, as `turnTo(0)` does today. No `key` on the page: the message of a refused deletion must stay (account-deletion.test.ts:157-182). Test with `memoryLocation`: page 2 of "Completed", then `/account-deletion` asks for "Open" with offset 0; the same for `/feedback`.
- [ ] `askWaitsAgain` after: a report changes its status (`incident-save.ts`), a message, a deletion request, an acknowledged tracker alert, a saved or removed office number and emergency number; also when no answer came. Trackers: `refreshAll()` and `askWaitsAgain` both stand in `onSettled`, so that list and number change together.
- [ ] A list and the number in the menu come from two questions, 30 and 60 seconds apart, and may differ for a moment (`hooks/use-list-state.ts`, used by reports, messages, account deletion, trackers, new drivers and the rides that have not ended). When they differ, the older one is asked for again at once; the number only once for the same difference, so that the two never ask for each other for ever. An empty list next to a number, or one that is only remembered from an earlier visit, never says "nothing": it is loading, or could not be loaded. A list that does not hold everything the number counts (another type, another status, a second page) is not compared.
- [ ] Page "Office phone": the title, and the first card "The number that drivers call". With `?show=emergency` the card with the police, the rescue team and the hospital stands above it, so that nobody types the police number into the field for the drivers' calls.
- [ ] `feedback.test.ts` and `account-deletion.test.ts` get a Router with `memoryLocation` around the page, as in `hooks/use-address-choices.test.ts`. The pretend server and the expectations in `account-deletion.test.ts` change with the new word. The rest of the words from `words.txt` for these files.

## Task 8b: Admin page: Rides, and the rides that have not ended (second round, after the owner's yes to the drawing)

**Files:** `pages/trips.tsx` + test, create `components/rides-not-ended.tsx` + test, `pages/old-lists.test.ts` (trips), `lib/cancellation.ts` + test when needed, `lib/page-copy.test.ts` (title of this page).

- [ ] `?show=` holds the status. The two filters for cancelled rides count only while `?show=cancelled`; choosing one of them sets it. The search field takes over `?find=` whenever that part of the address changes, also when it goes away. "Clear search and filters" and "Show all rides" go to `/trips` itself with `replace`, because the address hook leaves `?find=` standing. Tests with `memoryLocation`: "Cancelled by driver" and then the menu entry; `?find=%23410` and then the menu entry; "Clear" and then a reload.
- [ ] While rides wait and another choice is shown, `WaitsBox` stands above the list: "1 ride has not ended" [Look] → `/trips?show=not-ended`.
- [ ] New choice "Not ended": the card `RidesNotEnded` takes the place of the whole card with the table, its search field and its filters; the way back is the button "Show all rides". Nothing of the table is asked for then, and the word `not-ended` never goes to the server. It is fed by `listStuckTrips` and asks again every 30 seconds. "Newest first", "The latest 50 rides" and "The e-jeep has its own page." are not said in this view.
- [ ] Title "Rides that have not ended", "These rides have been open for more than 3 hours, and nobody has ended them." One line per ride, oldest first: `rideName` bold, `rideState` with a large first letter, the driver's name as a link to the driver's page ("No driver yet" only when `driverId` is null; a driver without a saved name is the link "The driver"). An e-jeep trip from before yesterday has the sentence "The driver can't see this trip in the app any more. The technical team can close it." When `ejeepRuns` is missing (an older server) the other two kinds are shown with "Could not check the e-jeep trips."
- [ ] Below: "Press the driver's name to see the phone number. Ask the driver to end the ride in the app. If that does not work, or if there is no driver yet, ask the technical team to close it." Empty: "No ride has been open for more than 3 hours", never when `ejeepRuns` is missing. Loading, failed and old as on every page.

## Task 9: Words on the other pages and in the guides (first round)

**Files:** `pages/fleet-map.tsx`, `pages/analytics.tsx` + test, `pages/reports.tsx`, `lib/reports.ts` + test, `pages/fare-policy.tsx`, `pages/sos-alerts.tsx`, `pages/sos-detail.tsx` + test, `components/sos-steps.tsx` + test, `lib/audit-words.ts` + test, `lib/status-display.ts` (only line 53), `pages/environment.tsx`, `components/environment-impact-card.tsx`, `lib/wellness.ts`, `lib/page-copy.test.ts`, `artifacts/dashboard/index.html` (only the text), `artifacts/documentation/src/App.tsx`, `HOSTING_GUIDE.md`, `LOCAL_VALIDATION.md`, `IOT_GPS_GUIDE.md`, `ACCOUNT_DELETION.md`.

- [ ] Everything `words.txt` marks for the first step in these files, and nothing it marks as "stays" or "second step". Of the words marked "optional": yes to `fare-policy.tsx:180`, `index.html` and the three lists of topics in the documentation; no, they stay: the CSV heading "Trips", `lib/reports.ts:41-42` (the same title stands in the file) and the tab "Overview" of one driver.
- [ ] The link from the map to a ride opens that ride (`/trips?find=%23410`). The link to the emergency numbers in `sos-steps.tsx:214` goes to `/office-phone?show=emergency`.
- [ ] Audit logs: "Report downloaded" becomes "File downloaded" (it is also what a town downloads), "Fleet map" becomes "Map of the drivers" (test line 128: "Map of the drivers, Luna").
- [ ] Where a sentence sends somebody to a page behind More, it says so once ("Audit logs, under More").
- [ ] `page-copy.test.ts`: a table of pages whose title is the word of the menu, for the province and for a town, compared with `menuWordFor`. Written last, for the pages of the first round; the second round adds People and Rides.
- [ ] The documentation site: only the names, plus the two passages that describe things the pages do not have (demand by hour, an effective date for fares).

## Task 10: The first page of a town (second round, alone at the end, after the owner's yes to the drawing)

**Files:** create `pages/town-overview.tsx` + test; change `lib/admin-access.ts` + test, `App.tsx`, `lib/nav.test.ts`, the tests that open the town's start page.

- [ ] `/` opens for a town admin: title "Overview", date, `ToDoCard`, nothing else, and no question that only the province may ask. `homePathFor` gives "/" for a town; in `App.tsx` the redirect (lines 69-72) and the `null` for "/" (line 105) go, and `<Route path="/" component={TownOverview} />` comes into the town's `Switch`. The first entry of the town's menu is "Overview", and "Go to Overview" on the page that is closed follows by itself.
- [ ] It can be left out without touching anything else.

## Task 11: Example system, looking at it, tests as a whole (coordinator)

- [ ] `C:/mvq/.superpowers/sos/look`: the new route, the new filters, states "as drawn", "one part not checked", "only the phone is missing", presses that take a line away.
- [ ] Walks: province at 1366 × 768 and 1366 × 650, narrow menu at 1280, phone 390 and 360; superadmin; town; developer. Each button leads to exactly what was counted; approve, close, save, and the number goes down.
- [ ] All tests, type checks and builds; the database tests with Docker after the owner's yes.
- [ ] Before the update, with reading only: are there e-jeep trips on the live system that nobody can end any more? Then the first morning would start with a line that stays.
- [ ] Reviews: against the drawing and this plan, React and accessibility, server and privacy, words, and one that tries to break it. Then pictures for the owner.
- [ ] The second half of a double click does nothing where something else comes under the pointer (`hooks/use-double-click-guard.ts`): in every window that asks a question (`components/ui/alert-dialog.tsx`, measured: on a phone a double tap on "Approve" approved the driver before the papers could be read, and "Switch off" closed an office account), on the alerts of Trackers and on the requests of Account deletion, where the next button moves up. Never on a plain window (`ui/dialog.tsx`): a press that is stopped there counts as a press beside it and closes it.
- [ ] The same where nothing is asked and the next line moves up: the drivers of an e-trike route (`components/etrike-route-panels.tsx`, measured: one double click on "Remove" took two drivers off the route). The message names the driver, and the buttons are off until the list has been read again. A press that begins before the screen changes and ends after it counts as such a second half too.
- [ ] A window that was answered takes no press any more while it fades out (`stopWhileClosing` in `lib/double-click.ts`, for both `ui/dialog.tsx` and `ui/alert-dialog.tsx`, also from the keyboard; measured: a double click on "Add terminal" saved two terminals).

## Task 12: The sign of MOVE Apayao in the browser tab, in the menu and on the sign-in page (coordinator, after the owner's choice)

**Owner, 30 December 2026, about 9:40 AM, with a picture of the live page:** "what about the icon at the top and also the logo for move apayao". Drawing with three choices: `app-review/logo-choices.png` (1 the road in the shape of an M from the app icons, my advice; 2 the same in orange; 3 the mountains of the website). Built after the owner has chosen.

**Files:** `artifacts/dashboard/public/favicon.svg`, `public/apple-touch-icon.png`, create `components/move-sign.tsx`, `components/brand-mark.tsx` + a test, `index.html` (the icons, after task 9). Task 6 leaves `brand-mark.tsx` alone. `C:/mvq/.superpowers/waits/logo/make-ready.mjs <number>` writes the files.

- [ ] The tab shows the simple form (no pin, no dashes), readable at 16 pixels on a light and on a dark tab bar. The menu and the sign-in page show the form with the pin.
- [ ] The website and the guide get the same sign, and the website a new picture for shared links (`artifacts/landing/public/share.png`, drawn by `.superpowers/waits/logo/share.mjs`), each shown to the owner first. The guide does not go online with this update: it stands open for everybody, and a new build would show many more server functions and texts about things that are gone (own task). The apps keep their icons with choice 1 or 2.

## Not in this upgrade

"End ride" (upgrade 6), cancelling an e-jeep trip (upgrade 3), a page for each report (upgrade 5), one page for each person (upgrade 9), search over all accounts on the server, the browser tab's title, the second step of ride instead of trip. Things that also wait but have no page of their own yet are noted in `C:/mva/.superpowers/admin-upgrade/later.md`: an e-jeep trip with bookings that did not leave, an approved e-trike driver without a route, a c-trike plan that ends, a report that is being looked at for more than a week.
