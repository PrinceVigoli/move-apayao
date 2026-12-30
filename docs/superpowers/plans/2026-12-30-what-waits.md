# One list of everything that waits, and a shorter menu

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The first page of the admin system shows everything that waits for the office in one list, the most urgent on top, each line with one button that opens exactly those things. The menu has 14 entries instead of 24, shows the same numbers, and keeps the rest behind "More".

**Architecture:** One small route `GET /admin/waits` answers only counts and dates. The page frame asks it once a minute; the list, the numbers in the menu and the number cards read that one answer, so they can't differ. The SOS lines come from the list that every page already asks for every 10 seconds. Which lines there are, in which order and with which words is decided in one file without React. What a page shows stands in its address, so every button can open exactly what was counted. No migration, no new package, nothing changes in the apps or on the website.

**Tech stack:** Express 5, drizzle, Postgres/PostGIS, OpenAPI + orval, React 19, react-query 5, wouter 3, Tailwind 4, `node:test` with tsx.

**Spec:** the page the owner read on 28 December 2026 and answered on 30 December 2026 with "Yes, build it". The drawing is binding: `C:/mvq/.superpowers/waits/shots/drawing.png`. Its words:

- "Then: everything that waits stands on the first page, the most urgent on top. The menu shows the same numbers and only what the office needs often." "The other pages are behind 'More'."
- First page: title "Overview", under it only the date "Monday, 28 December 2026"; one white card over the full width, "To do today", on the right "Updated a moment ago"; each line has a coloured sign, a bold sentence, a small grey sentence and one white button; the last line on grey ground with a tick: "Nothing waits for you: trackers."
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

## Review focus

1. The server answers only a part, answers nothing, or is an older one without the route (404 after an update was taken back): no 0, no "Nothing waits", the SOS lines stay, the rest says that it is not known.
2. The office approves a driver, closes a report, ends a deletion or saves a number: line, menu number and tab go down at once, not a minute later; the button opens a page that shows just what was counted, also when there are more than 50 newer things.
3. A town admin: only the own town, no number for reports, no line that leads to a closed page; an account of another town that signs in on the same computer never sees the old numbers.
4. Low and narrow windows: 1366 × 650 shows the whole menu without scrolling; "More" opened stays reachable; the narrow menu with signs only (up to 1280 px) and a phone of 360 px.
5. Time: midnight in Manila, the turn of the year, an office computer whose clock is wrong, a page that stays open over night ("today" becomes "yesterday", the date under the title changes).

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
/** After every change that can take a line away or bring one. */
export function askWaitsAgain(queryClient: QueryClient): void
/** Page frame only: asks every minute. */
export function useWaitsFeed(enabled: boolean): void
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

## Task 4: Admin page: rules and words of the list

**Files:** create `artifacts/dashboard/src/lib/what-waits.ts` + test.

**Interfaces:**
```ts
export type WaitKind = "sos" | "officePhone" | "reports" | "sosTaken" | "rides" | "applications" | "emergencyPhones" | "trackers" | "deletions" | "feedback"
export interface WaitLine { key: string; kind: WaitKind; tone: "danger" | "warning" | "neutral"; title: string; detail: string; action: string; href: string }
export interface NotChecked { key: string; kind: WaitKind; notChecked: true; title: string }
export interface ToDo { lines: (WaitLine | NotChecked)[]; nothing: string[]; allClear: boolean }
export interface WhatWaits {
  waits: WaitsResponse | undefined; waitsState: LoadState; time: Date          // the server's clock now
  sos: readonly AdminSos[] | undefined; sosState: LoadState; sosTime: Date      // the server's clock now, by the SOS list
  sosReadAt: Date                                                                // the server's clock when the list was read
}
export function toDoList(input: WhatWaits): ToDo
export interface MenuNumber { count: number; tone: "danger" | "warning"; label: string }
export function menuNumbers(waits: WaitsResponse | undefined, sosNotTaken: number): Readonly<Partial<Record<string, MenuNumber>>>   // by address
export function numberBehind(numbers: ReturnType<typeof menuNumbers>, addresses: readonly string[]): MenuNumber | null
export function deletionDeadline(requestedAt: string | Date): Date     // 30 days, also used by pages/account-deletion.tsx
```

**The lines.** Order: red, then yellow, then grey; inside a colour the order of this table. One thing = the sentence for one, never "1 reports".

| kind | colour | bold sentence | grey sentence | button |
|---|---|---|---|---|
| sos, one line each, at most 3 | red | `SOS from Wilma Accad, CT-122` (without a plate no comma, without a name "SOS from a driver") | `2 minutes ago. Nobody has taken it yet.`; while the list is old: `12 minutes ago. At 6:05 PM nobody had taken it.` | Open → `/sos/7` |
| the 4th and further | red | `2 more SOS wait` | `Nobody has taken them yet.` | Open → `/sos` |
| officePhone | red | every town: `Drivers can't call the office`; some: `Drivers from 5 towns can't call the office`, `Drivers from Conner can't call the office` | `The number of the provincial office is empty.`; for a town admin `There is no number for Luna and none for the provincial office.` | Add it → `/office-phone` |
| reports | red | `2 reports from passengers are open`, `1 report from a passenger is open`, the same with driver(s); from both: `3 reports from people are open` | `The oldest is from today, 9:07 AM.`; one: `It is from today, 9:07 AM.` | Read → `/incidents?status=open` |
| sosTaken | yellow | one: `SOS from Wilma Accad, CT-122`; more: `2 SOS are being taken care of` | one: `Rosa Tamayo took it at 6:07 PM. It is not closed yet.` (`takenWords`); more: `They are not closed yet.` | Open → `/sos/7` or `/sos` |
| rides | yellow | `1 ride has not ended`, `3 rides have not ended` | `Trip #409, in progress since 10:45 AM.`; more: `The oldest: trip #409, in progress since 10:45 AM.` | Look → `/trips?show=not-ended` |
| applications | yellow | `3 new drivers wait for your yes`, `1 new driver waits for your yes` | `The oldest has waited since 22 December.`; one: `Waiting since 22 December.` | Check → `/drivers?tab=applications` |
| emergencyPhones | yellow | `Emergency numbers are missing` | all kinds for every town: `There is no number for the police, the rescue team and the hospital.`; else by kind: `Police: Conner and Kabugao. Hospital: 5 towns.`; town admin: `There is no number for the police and the hospital in Luna.` | Add them → `/office-phone` |
| trackers | yellow | `1 tracker alert waits`, `2 tracker alerts wait` | `A tracker in a vehicle is silent or has no power, since 9:07 AM.`; more: `The oldest is from today, 9:07 AM.` | Look → `/trackers` |
| deletions | grey; 7 days or less left: yellow; too late: red | `2 people want their account deleted`, `1 person wants their account deleted` | `The first one must be done by 21 January.`; one: `It must be done by 21 January.`; too late: `The first one should have been done by 21 January.` | Look → `/account-deletion` |
| feedback | grey | `2 new messages about the app`, `1 new message about the app` | `From passengers, since 27 December.`, `From a driver, since 9:07 AM.`, `From passengers and drivers, since 27 December.` | Read → `/feedback?status=open` |

The oldest ride by kind and state, always "…, <state> since <time>.": trip `in_progress`, `completing` "in progress"; `requested` "looking for a driver"; every other open state "waiting to start"; a ride from the road `A ride from the road, since 10:45 AM.`; e-jeep `E-jeep trip #12, on the road since …`; one that is still boarding `E-jeep trip #12, it should have left at 7:00 AM.` (with the day when that was not today), because `since` is then the time of the timetable.

Not checked, in the place where the line would stand: `Could not check for SOS.`, `Could not check the office phone.`, `… the reports.`, `… the rides.`, `… the new drivers.`, `… the emergency numbers.`, `… the trackers.`, `… the account deletions.`, `… the messages.`

`nothing` holds the names of what was checked just now and is empty, in the order of the table: SOS, office phone, reports, rides, new drivers, emergency numbers, trackers, account deletion, messages. SOS is named only when nobody waits and nobody is being taken care of. Nothing from an old answer is named. `allClear` = everything this account can see was checked just now and is empty.

Menu numbers: `/sos` red `1 SOS not taken yet`; `/trips` yellow; `/incidents` red `2 reports are open`; `/drivers`, `/trackers`, `/account-deletion`, `/feedback` yellow; the words are the bold sentences. A count of 0, `null` or a missing part gives no number. `numberBehind`: the sum, red as soon as one of them is red, `4 things wait here`.

- [ ] Tests first, one per line of the table with one thing and with several, the drawing's example word for word, every state of both sources, a town admin's answer, dates at midnight and at the turn of the year, an unknown state of a ride (a newer server) still gives a sentence.
- [ ] A test proves that no line of a town admin leads to a page that `canOpenPath("municipal_admin", …)` closes, and the same for the province.

## Task 5: Admin page: the card and the first page

**Files:** create `components/to-do-card.tsx` + `to-do-card.test.ts` + `to-do-card-live.test.ts`; change `components/attention.tsx` + test, `pages/index.tsx` + test, `index.css` when a soft colour is new.

**Interfaces:** `export function ToDoCard(): JSX.Element` (reads both sources itself); `export function TodayLine(): JSX.Element` ("Monday, 28 December 2026", follows the clock). `attention.tsx` keeps `useSosAttention`, `useSosFeedOk`; `AttentionPanel`, `sosAttentionText`, `useTrackerAlertAttention`, `ATTENTION_ICONS` go.

- [ ] `SectionCard` with the title "To do today", on the right "Updated a moment ago" (under 90 seconds), then "Updated 3 minutes ago". A `<ul>`; per line the sign (36 px, `TONE_SOFT`), title, small sentence, and one link that looks like the white button (`outline`, small; 44 px high on a phone). The whole line can be pressed, there is one stop for the keyboard, and a screen reader hears "Open: SOS from Wilma Accad, CT-122". On a phone the button stands under the words. Signs: Siren, Phone, TriangleAlert, Siren, Clock, UserCheck, PhoneMissed, Radio, UserX, MessageSquare.
- [ ] States. Loading: three grey rows ("Checking what waits"), SOS lines at once. Failed and never loaded: the SOS lines, then a small `ErrorState` "It is not known what else waits" / "Reports, rides, new drivers and the other lines could not be checked. The page tries again by itself." with "Try again". Old: `NotUpToDate` above the lines, the old lines stay, nothing is called empty. One part not checked: its line with "Try again". All clear: a tick, "Nothing waits for you", and "Checked: SOS, office phone, …".
- [ ] "Try again" asks only the source that failed, shows that it is trying, and puts the keyboard on the card's title when it worked.
- [ ] The clock: `useSosNow` only inside the card. Nothing here asks the server for SOS.
- [ ] `pages/index.tsx`: title, `TodayLine`, `ToDoCard`, then the four number cards in one row, the chart and the totals as today. "Some numbers could not be loaded" stands above the cards, not on top. "Active trips" → "Rides now"; "Open incidents" → "Open reports", its number comes from `useWaits()`, its link is `/incidents?status=open`; the other words from `words.txt` (rides instead of trips, total "Reports and SOS").
- [ ] Tests: the cases of `pages/index.test.ts` stay true for the new card (no 0 while loading, failed is not "nothing", a known SOS stays while the server is away); with the clock: asked again after a minute, server lost and back, "today" becomes "yesterday" while the page is open; a page with an older server (404).

## Task 6: Admin page: the menu, "More" and Help

**Files:** `lib/nav.ts` + test, `components/shell.tsx` + test, create `components/nav-more.tsx` + test, `components/nav-icons.ts` + test, `components/count-badge.tsx`, `index.css`, `lib/admin-access.ts` + test, `App.tsx`, create `lib/help.ts` + test, `pages/help.tsx`, `pages/not-available.tsx`, `hooks/use-menu-paths.test.ts` when needed.

**Interfaces:**
```ts
export interface NavItemDef { href: string; label: string; townLabel?: string; also?: readonly string[] }
export interface NavGroupDef { id: "daily" | "service" | "numbers"; label: string; items: readonly NavItemDef[] }
export interface MenuDef { groups: NavGroupDef[]; more: NavItemDef[]; help: NavItemDef | null }
export function menuFor(role: string | null | undefined, allowed: Iterable<string>): MenuDef     // words already right for the role
export function isItemActive(location: string, item: NavItemDef): boolean
export function menuWordFor(location: string, role: string | null | undefined): string | null
export function NavMore(props: { items: NavItemDef[]; location: string; collapsed: boolean; numbers: MenuNumbers; onNavigate?: () => void }): JSX.Element
```
- [ ] Entries and words as drawn. `/drivers` "People" also stands for `/users`; for a town "Drivers". `/incidents` "Reports from people", town "SOS history". `/reports` "Files for DOST", town "Files to download". Behind More, in this order: Trackers, Account deletion, App feedback, Charging stations, Subscriptions, Environmental factors, Driver wellness, Audit logs, GIS intelligence. Every page an account may open is reached by exactly one entry (not `/shift-checks`). A developer has only GIS: one entry, no heading, no More, no Help. A group or More without entries is not shown.
- [ ] `NavMore`: a real button with `aria-expanded` and `aria-controls`, "More", three dots, an arrow that turns; closed it shows the number behind it, open it shows none because the entries carry their own. Open by itself when the shown page lies behind it; pressing it changes that until the page changes: `const behind = items.some(i => isItemActive(location, i)); const open = pressed?.at === location ? pressed.open : behind`. Nothing is stored. After opening by hand the new entries are scrolled into view. The same part serves the wide menu, the narrow one (a sign with a tooltip) and the phone.
- [ ] Headings in normal letters (no capitals, no wide spacing). No second line under "MOVE Apayao". More and Help stand at the bottom of the menu when there is room, inside the one scroll area.
- [ ] Numbers: red as today; yellow is the bright yellow of the drawing (`bg-sidebar-primary text-sidebar-primary-foreground`). `CountBadge` gets a `title` with its words, so the mouse shows them. The shell's question for tracker alerts goes; `useWaitsFeed(may see waits)` takes its place: provincial and town admins, never a developer.
- [ ] Low windows: `@custom-variant short (@media (min-width: 48rem) and (max-height: 860px) and (pointer: fine));` rows and gaps get smaller there, never under 28 px, so that the whole menu stands on 1366 × 650. Everywhere else the sizes of today. "Reports from people" is not cut off beside its number.
- [ ] Help: `/help` for the province and the towns (`PROVINCIAL_PATHS`, `MUNICIPAL_PATHS`; GIS stays last), imported directly like the SOS pages. Title "Help", "What each page is for, and what to do when an SOS comes." Two cards. "When an SOS comes": 1 "Press Open in the red line on top of the page, or SOS in the menu." 2 `Press "I take it". Then everybody sees that you take care of it.` 3 "Call the driver. The page shows the phone number, where the driver is and who is in the vehicle." 4 "The numbers of the police, the rescue team and the hospital stand on the same page." 5 `When it is over, press "Close the SOS" and say how it ended.` and `No sound? The line on top of every page says whether this computer can ring.` (a town reads for 5: `The provincial office closes the SOS when it is over.`). "What each page is for": every entry of this account's menu with its link, one sentence, and "Before: Trips" where the word changed. The sentences stand in `lib/help.ts`; a test demands one for every page of every role.
- [ ] `not-available.tsx`: "Go to Overview" for both.
- [ ] Tests: `nav.test.ts` with the exact lists per role; `nav-more.test.ts` (closed, pressed, behind, sum, part not checked); `shell.test.ts` (44 px on phones for More and Help, no question of the shell for a developer, the numbers of the drawing); `page-layout.test.ts` stays green (two scroll areas).

## Task 7: Admin page: People

**Files:** create `components/people-tabs.tsx` + test; change `components/page-header.tsx` (new `tabs?: React.ReactNode` right under the title), `pages/drivers.tsx`, `pages/users.tsx`, `pages/driver-detail.tsx`, `components/driver-approval-dialog.tsx`, `components/driver-municipality-dialog.tsx`, `lib/driver-approval.ts` when words change; tests `pages/old-lists.test.ts` (drivers), `pages/users.test.ts`, `lib/office-accounts.test.ts`, `lib/page-copy.test.ts` line 65.

- [ ] One row of links that look like tabs: "Drivers" → `/drivers`, "New drivers" with the number of the menu → `/drivers?tab=applications`, "All accounts" → `/users`; only what the account may open, so a town has the first two. `<nav aria-label="People">`, `aria-current="page"`, `replace` on the current one, 44 px on phones, no sideways scrolling at 360 px. After a press the keyboard stands on the new current tab.
- [ ] `drivers.tsx`: the tab comes from the address; the Radix tabs go. Title "People", for a town "Drivers". Words from `tests-people.txt`, part "proposal". The yellow box stays on "Drivers", its button is a link to the second tab with the filter on "Waiting for your yes".
- [ ] `users.tsx`: title "People" and the row, nothing else changes; no address hook inside `Users()` itself. The sentence at line 247: "A municipal admin works for one town only: its drivers, map, SOS and SOS history, files, places and phone numbers."
- [ ] `driver-detail.tsx`: back to "New drivers" while the driver is not approved, else "Drivers".
- [ ] After approving, rejecting, revoking and after a change of the town: `askWaitsAgain`.

## Task 8: Admin page: the pages behind the buttons

**Files:** `pages/incidents.tsx`, `lib/incidents-view.ts` + test, `lib/incident-save.ts` + test, `pages/trips.tsx` + test, create `components/rides-not-ended.tsx` + test, `pages/feedback.tsx` + test, `pages/account-deletion.tsx` + test, `pages/trackers.tsx`, `pages/office-phone.tsx`, `components/office-phone-card.tsx`; tests `incidents.test.ts`, `incidents-live.test.ts`, `old-lists.test.ts` (not the drivers part), `office-phone.test.ts`, `emergency-phones.test.ts`.

- [ ] Reports: type and status stand in the address and are asked from the server. The page keeps its own filter on type and status on top of the server's: a report that was just closed leaves the open list at once, and an older server, which ignores the new words, shows nothing wrong. "All reports" is everything without SOS; the kind "SOS history" shows the SOS (`?type=sos`), title "SOS history" for both roles whenever only SOS are shown, else "Reports from people". Up to 100. `?status=open` shows every open report also when 50 newer ones are closed.
- [ ] Rides: `?show=` holds the status; new choice "Not ended": the card `RidesNotEnded` takes the place of the table, fed by `listStuckTrips`. Title "Rides that have not ended", "They began more than 3 hours ago, and nobody has ended them." One line per ride: "Trip #409", "In progress since 10:45 AM", the driver's name as a link to the driver's page ("No driver yet" only when `driverId` is null; a driver without a saved name is the link "The driver"); an e-jeep trip that is still boarding: "It should have left at 7:00 AM". When `ejeepRuns` is missing (an older server) the other two kinds are shown with "Could not check the e-jeep trips.", and never "Every ride has ended". Below: "Call the driver and ask them to end the ride in the app. If that does not work, the technical team can close it." Empty: "Every ride has ended". Loading, failed and old as on every page. A button "Show all rides" goes back.
- [ ] Messages: `?status=`. Account deletion: a first choice "Open" (pending and reviewing, oldest first) is the normal one; the day "must be done by" comes from `deletionDeadline`.
- [ ] `askWaitsAgain` after: a report changes its status (`incident-save.ts`), a message, a deletion request, an acknowledged tracker alert, a saved or removed office number and emergency number; also when no answer came.
- [ ] Page "Office phone": the title, and the first card "The number that drivers call". The rest of the words from `words.txt` for these files.

## Task 9: Words on the other pages and in the guides

**Files:** `pages/fleet-map.tsx`, `pages/analytics.tsx` + test, `pages/reports.tsx`, `lib/reports.ts` + test, `pages/fare-policy.tsx`, `pages/sos-alerts.tsx`, `pages/sos-detail.tsx` + test, `components/sos-steps.tsx` + test, `lib/audit-words.ts` + test, `lib/status-display.ts`, `pages/environment.tsx`, `components/environment-impact-card.tsx`, `lib/wellness.ts`, `lib/page-copy.test.ts` (not line 65), `artifacts/dashboard/index.html`, `artifacts/documentation/src/App.tsx`, `HOSTING_GUIDE.md`, `LOCAL_VALIDATION.md`, `IOT_GPS_GUIDE.md`, `ACCOUNT_DELETION.md`.

- [ ] Everything `words.txt` marks for the first step in these files, and nothing it marks as "stays" or "second step". The link from the map to a ride opens that ride (`/trips?find=%23410`).
- [ ] Where a sentence sends somebody to a page behind More, it says so once ("Audit logs, under More").
- [ ] `page-copy.test.ts`: a table of pages whose title is the word of the menu, for the province and for a town, compared with `menuWordFor`.
- [ ] The documentation site: only the names, plus the two passages that describe things the pages do not have (demand by hour, an effective date for fares).

## Task 10: The first page of a town

**Files:** create `pages/town-overview.tsx` + test; change `lib/admin-access.ts` + test, `App.tsx`, `lib/nav.test.ts`.

- [ ] `/` opens for a town admin: title "Overview", date, `ToDoCard`, nothing else, and no question that only the province may ask. `homePathFor` gives "/" for a town; the redirect in `App.tsx` goes. The first entry of the town's menu is "Overview".
- [ ] Done after tasks 5 and 6. It can be left out without touching anything else.

## Task 11: Example system, looking at it, tests as a whole (coordinator)

- [ ] `C:/mvq/.superpowers/sos/look`: the new route, the new filters, states "as drawn", "one part not checked", "only the phone is missing", presses that take a line away.
- [ ] Walks: province at 1366 × 768 and 1366 × 650, narrow menu at 1280, phone 390 and 360; superadmin; town; developer. Each button leads to exactly what was counted; approve, close, save, and the number goes down.
- [ ] All tests, type checks and builds; the database tests with Docker after the owner's yes.
- [ ] Reviews: against the drawing and this plan, React and accessibility, server and privacy, words, and one that tries to break it. Then pictures for the owner.

## Task 12: The sign of MOVE Apayao in the browser tab, in the menu and on the sign-in page (coordinator)

**Owner, 30 December 2026, about 9:40 AM, with a picture of the live page:** "what about the icon at the top and also the logo for move apayao". Drawing with three choices: `app-review/logo-choices.png` (1 the road in the shape of an M from the app icons, my advice; 2 the same in orange; 3 the mountains of the website). Built after the owner has chosen.

**Files:** `artifacts/dashboard/public/favicon.svg`, `components/brand-mark.tsx` + a test, `index.html` (icon for a phone's home screen). Task 6 leaves `brand-mark.tsx` alone. The shapes stand in `C:/mvq/.superpowers/waits/logo/sign.mjs`.

- [ ] The tab shows the simple form (no pin, no dashes), readable at 16 pixels on a light and on a dark tab bar. The menu and the sign-in page show the form with the pin.
- [ ] The website and the guide get the same sign with their next update, each shown to the owner first. The apps keep their icons with choice 1 or 2.

## Not in this upgrade

"End ride" (upgrade 6), cancelling an e-jeep trip (upgrade 3), a page for each report (upgrade 5), one page for each person (upgrade 9), search over all accounts on the server, the browser tab's title, the second step of ride instead of trip. Things that also wait but have no page of their own yet are noted in `C:/mva/.superpowers/admin-upgrade/later.md`: an e-jeep trip with bookings that did not leave, an approved e-trike driver without a route, a c-trike plan that ends, a report that is being looked at for more than a week.
