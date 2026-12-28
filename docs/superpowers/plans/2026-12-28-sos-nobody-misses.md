# An SOS that nobody misses, and the small repairs

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a driver presses SOS, every admin who must know gets an e-mail at once, every office computer says whether it can ring, and the SOS page tells in plain words where the driver is, who is on board and whom to call. Together with it: the small repairs the owner was promised.

**Architecture:** The server sends the e-mail after the SOS is saved and never lets the driver wait for it. It works out the place in words, the people on board and the emergency numbers, so every page and both kinds of admin read the same facts. The admin page gets one line about the sound on top of every page and a new SOS page with four steps. One migration (0036) adds a table and two columns; nothing in the driver apps or the passenger app changes.

**Tech stack:** Express 5, drizzle, Postgres/PostGIS, nodemailer (already there), OpenAPI + orval, React 19, react-query, wouter, Tailwind 4. No new packages.

**Spec:** the page the owner read on 28 December 2026 and answered with "Yes, SOS first". What it promises, word for word:

- "every admin of the province and of the driver's town gets an e-mail at once. The admin page says when it can't ring, and it tells you in words where the driver is, who is in the vehicle and whom to call."
- "This line stands on top of every page, also on a day without an SOS."
- "The place in words comes from your own list of places. A town admin sees how many people are in the vehicle, but not the passenger's name."
- "One sentence in the Privacy Notice changes; I show it to you first."
- Small repairs, before the first town admin gets an account: the passenger's destination is hidden in Earnings and in the two files; an office account can be switched off; the sign-in page gets "Forgot your password?".
- Small repairs for everybody: the fleet map on a phone; "Resolved" asks first, a closed report can be opened again, "All clear" only when no SOS is being handled; no wrong numbers when the server does not answer, and the fare page cannot save then; Audit logs show more than 50 lines and what was changed; plain words, one way to write a date; Shift checks, and Driver wellness while it is off, leave the menu.

Found after the page was sent and part of this work, because the first town admin or the alarm depends on it: the town's file "Incidents, feedback and tracker alerts" holds reports that the owner's rule of 17 December 2026 keeps with the province; a short server restart signs an office computer out without a word; "None active when raised" sounds like an empty vehicle although the system does not know; office accounts need a password of 12 characters, the page for a new password takes 8.

## Global constraints

- Everything stays on this computer: no push, no pull request, nothing on the live server, no Docker.
- The e-mail holds no name of the driver, no plate, no place, no phone number. It goes through another company.
- A town admin never gets a passenger's name, never a passenger's destination, and changes only the own town's numbers.
- What the office writes when closing an SOS never reaches the driver: not in the apps, not in `GET /incidents` for the reporter.
- Words on the pages: short sentences for people who are not technical. "SOS" is one SOS and many SOS. The two actions are called **"I take it"** and **"Close the SOS"** everywhere; "acknowledge" and "resolve" are not shown any more for an SOS.
- Dates and times on the pages come from `artifacts/dashboard/src/lib/dates.ts` only: "28 Dec 2026, 6:05 PM", always Manila time, always with a normal space before PM.
- No OpenStreetMap map pictures on any SOS page (their rules forbid emergency use). Where a name of our own list is shown, the line "© OpenStreetMap" with a link to https://www.openstreetmap.org/copyright stands near it.
- `TERMS_VERSION` stays "2026-12-24" on this branch, `PRIVACY_VERSION` becomes the day of the release (decided in the review: the notice says something new, so it needs a date of its own). The update about the typed words then needs a later date for both and for `SEARCH_WORDS_SINCE`.
- Migration trap: this branch and `feat/typed-words` both carry a migration 0036. The one that goes live second must be made again with a later time, or it is skipped without a word.
- Old admin pages stay open in browsers during an update: `PATCH /incidents/:id` with only `{status:"resolved"}` still closes an SOS.
- Many files have CRLF line ends in the working copy. Change them with an editor that keeps them.
- Generated files (`lib/api-client-react/src/generated`, `lib/api-zod/src/generated`) are never changed by hand. The contract is finished with task 1; nobody else changes `openapi.yaml` or `lib/db`.
- Heavy commands (type check, build, whole test suites) run one at a time: `bash /c/mva/.superpowers/heavy.sh <command>`. One test file with `tsx --test` is not heavy.
- Tests that need a database are files named `*.db.test.ts`; they skip themselves without one.

## Review focus

1. The mail server is slow, refuses one address, or hangs: the driver's phone still gets its answer at once, the other admins still get their e-mail, those that failed get one more try after 30 seconds, and nothing throws.
2. The server is away for a minute while an office page is open or is loaded: the page stays signed in, says that it can't reach the server, and works again by itself.
3. No position, a position of two hours ago, no place of our list within 5 km, three towns without any place in our list: every case has its own honest sentence, and the numbers stay.
4. Two admins press at the same time, or the connection breaks while closing: the second one reads who was first; the typed note is not lost.
5. The browser blocks the sound, the sound was switched off on purpose, the page is on a phone, the tab is in the background: the line on top tells the truth in each case.

---

## Task 1: Contract, tables, dates (done by the coordinator)

**Files:** `lib/api-spec/openapi.yaml`, `lib/db/src/schema/{incidents,emergency-phones,index}.ts`, `lib/db/drizzle/0036_sos_upgrade.sql` + snapshot + journal, generated clients, `artifacts/dashboard/src/lib/dates.ts` + `dates.test.ts`, `artifacts/dashboard/src/lib/sos.ts` (`SOS_REPEAT_MS = 20_000`).

**Produces:**
- `emergencyPhonesTable`, `EMERGENCY_PHONE_KINDS = ["police","rescue","hospital"]`, `EmergencyPhoneKind`, `SOS_CLOSING_RESULTS = ["help_came","driver_safe","false_alarm","other"]`, `SosClosingResult`, `SOS_CLOSING_NOTE_MAX = 300`, columns `closingResult`, `closingNote`.
- Client: `useListEmergencyPhones`, `updateEmergencyPhone(area, kind, {phone})`, `useSendSosTestEmail`, `useSetOfficeAccountAccess({id, data:{active}})`, `AdminSos` with `service`, `walkUp`, `people {count, state: not_picked_up|on_board|ended}`, `orderedBy`, `latestLocation.near {name, municipality, distanceM, direction}`, `resolvedBy`, `closingResult`, `closingNote`; `UpdateIncidentBody` with `closingResult?`, `closingNote?`.
- `dates.ts`: `dateTime(value)` "28 Dec 2026, 6:05 PM", `day(value)` "28 Dec 2026", `clock(value)` "6:05 PM", `when(value, now?)` "Today, 6:05 PM" / "Yesterday, 6:05 PM" / the full form. Each takes a string, a Date, null or undefined; "" when there is nothing or it is no date.

## Task 2: Server: the e-mail

**Files:** create `artifacts/api-server/src/lib/admin-site.ts`, `lib/sos-email.ts`, `lib/sos-notify.ts` with tests beside them; change `lib/mailer.ts`, `lib/sos-db.ts` (`raiseSos` → `notify`, `notifyStaffOfSos`), `routes/sos.ts`.

**Interfaces:**
```ts
// admin-site.ts: from DASHBOARD_DOMAIN (set on the live server, "admin.example.com"); null when it is missing or not a plain host name
export function adminSiteUrl(path: `/${string}`, domain?: string | undefined): string | null
// sos-email.ts, pure
export interface OfficeEmail { subject: string; text: string; html: string }
export function sosEmail(input: { raisedAt: Date; url: string | null }): OfficeEmail
export function sosTestEmail(input: { sentAt: Date; url: string | null }): OfficeEmail
// mailer.ts: throws without a mail account and when the mail server refuses
export async function sendOfficeEmail(to: string, email: OfficeEmail): Promise<void>
// sos-notify.ts, no imports of the database or the mailer
export const SOS_EMAIL_RETRY_MS = 30_000
export async function emailEach(addresses: readonly string[], deps: {
  send(to: string): Promise<void>; stillOpen(): Promise<boolean>; wait(ms: number): Promise<void>
}): Promise<{ sent: number; failed: number }>
```

- [ ] Tests first: `emailEach` sends to all at once; one address that fails does not stop the others and gets exactly one more try after `SOS_EMAIL_RETRY_MS`; no second try when `stillOpen()` is false or throws; two same addresses get one e-mail; it never throws; the numbers it returns are right.
- [ ] Words of the e-mail, exactly. Subject: `SOS from a driver, 6:05 PM`. Heading: `SOS from a driver`. First paragraph: `A driver pressed SOS at 6:05 PM on 28 Dec 2026. On the admin page you see who it is and where, and you can call.` Button: `Open the SOS` → `adminSiteUrl("/sos/<id>")`; without an address: `Open the admin page and look at SOS alerts.` Small: `Other admins may have this e-mail too. On the admin page you see whether somebody has already taken the SOS.` Text and HTML carry the same words; style like the e-mail for a new password (`mailer.ts`). `priority: "high"`.
- [ ] Words of the test. Subject: `Test of the SOS e-mail`. Heading: `This is only a test`. Text: `No driver needs help. When a driver presses SOS, an e-mail like this comes to this address.` and `Did you find it in Spam? Mark it as "Not spam", so that a real one comes to your inbox.` Button `Open the admin page` → `adminSiteUrl("/sos")`.
- [ ] A test proves that neither e-mail can hold a name, a plate or a place: `sosEmail` gets only the time and the link.
- [ ] `notifyStaffOfSos` keeps the push and sends the e-mail to the same people (`sosPushRecipients`), both without waiting for each other. `raiseSos` puts `raisedAt: created.createdAt` into `notify`. When at least one address was tried: one audit row `sos.emailed`, actor and target the driver, metadata `{incidentId, sent, failed}`. Failures are logged with the SOS id, the numbers and the error's `code`, never an address. Without a mail account: one warning, no error.
- [ ] `getTransport`: `connectionTimeout` and `greetingTimeout` 15 s, `socketTimeout` 30 s; the comment at the top of `mailer.ts` says what it is used for today.
- [ ] `POST /admin/sos/test-email`: `requireAuth`, `requireAdminScope()`, `sensitiveActionLimiter`; to the signed-in admin's own address; 200 `{to}`, 503 `SOS_EMAIL_NOT_SET_UP` ("The server can't send e-mails yet."), 502 `SOS_EMAIL_FAILED` ("The e-mail could not be sent. Try again in a minute.").

## Task 3: Server: what the office sees, and how an SOS ends

**Files:** create `lib/sos-place.ts`, `lib/sos-people.ts` with tests; change `lib/places-db.ts` (add `shownPlaces()`), `lib/sos.ts`, `lib/sos-db.ts`, `lib/incident-access.ts`, `routes/incidents.ts` + `incidents.test.ts`, `lib/sos.test.ts`, `lib/sos.db.test.ts`, `lib/reports/safety.ts` + its tests.

**Interfaces:**
```ts
// sos-place.ts, pure
export const NEAR_PLACE_MAX_M = 5_000
export function nearestPlace(places: readonly { name: string; municipality: Municipality; lat: number; lon: number }[], at: { lat: number; lon: number }):
  { name: string; municipality: Municipality; distanceM: number; direction: Direction } | null
// sos-people.ts, pure
export function sosPeople(ride: {
  trip: { status: string; passengerCount: number; startedAt: Date | null; sameDriver: boolean } | null
  walkUp: { status: string; passengerCount: number } | null
  run: { status: string; boarded: number } | null
}): { count: number; state: "not_picked_up" | "on_board" | "ended" } | null
// incident-access.ts
export function withoutOfficeNotes<T extends { closingResult: unknown; closingNote: unknown }>(report: T): T   // both null
```

- [ ] `nearestPlace`: distance on the globe in whole metres; the direction goes from the place to the phone in eight words, each 45° wide ("north" from −22.5° to 22.5°); the nearest place of any kind wins, the first one on a tie; null beyond 5 km and for an empty list. It works across the whole province, so the places come from `shownPlaces()` (all with `shown`, also outside the ride area), read only when an SOS with a position is in the answer.
- [ ] `sosPeople`: a trip that now belongs to another driver → null; `accepted`/`arrived` → `not_picked_up`; `in_progress` → `on_board`; `completed`, or `cancelled` after it had started → `ended`; `cancelled` before → null. No trip: walk-up `in_progress` → `on_board`, else `ended`. No walk-up: run `boarding`/`on_route` → `{count: boarded, state: "on_board"}`, else null. Nothing → null.
- [ ] `adminSosView`/`adminQuery`: the walk-up is the driver's one with `started_at <= created_at` and (`ended_at` null or `>= created_at`), at most one per SOS and never a doubled SOS in the list; `boarded` counts the run's reservations with status `boarded`; `service` from the profile; `orderedBy` = full name of the trip's passenger for the province, always null for a town and when the trip has another driver now; `resolvedBy` with the name.
- [ ] Closing: `UpdateIncidentBody` takes `closingResult` and `closingNote` (trimmed, at most 300, empty = none). Only together with `resolved`; a note needs a result; for a report that is no SOS → 400 "Only an SOS can say how it ended." `adminSosAction` writes both in the same UPDATE; the audit row `sos.resolved` gets `closingResult` and `hasNote`, never the text. Without the fields everything works as before.
- [ ] `GET /incidents` and `GET /incidents/:id` for the view `own` go through `withoutOfficeNotes`. Look at every other place that sends `incident_reports` rows out and say in the report what you found.
- [ ] The town's safety file: for a municipality the sheet "Incidents" and its numbers hold only SOS of drivers registered in the town (the rule of `incident-access.ts`), no other report; `SAFETY_SCOPE_NOTE` says so in one plain sentence. Two new columns after "Resolved by": "How it ended" (Help came / The driver is safe / False alarm / Something else) and "Office note". Ratings, app feedback and tracker alerts stay as they are.
- [ ] DB tests for each rule above that only SQL can prove, written so that they run on the next day with a database.

## Task 4: Server: emergency numbers

**Files:** create `lib/emergency-phone.ts` + test, `lib/emergency-phone-db.ts`, `routes/emergency-phones.ts`, `routes/emergency-phones.db.test.ts`; change `routes/index.ts`. Pattern: `office-phone*.ts`, reuse what fits (`editableOfficePhoneAreas`, `cleanOfficePhone`).

- [ ] `cleanEmergencyPhone(typed)`: what `cleanOfficePhone` takes, or 3 to 4 digits not starting with 0. `BAD_EMERGENCY_PHONE = "Enter a full number, for example 0917 123 4567 or 078 123 4567, or a short number like 911."`
- [ ] `GET /admin/emergency-phones`: all saved numbers for every admin scope, in the order of the areas and kinds, `canEdit` as for the office phones. `PUT /admin/emergency-phones/:area/:kind`: codes `EMERGENCY_PHONE_NOT_FOUND`, `_NOT_YOURS`, `_INVALID`; lock per area and kind; audit `emergency_phone.updated` `{area, kind, before, after, scope}` only when it changes; `no-store`.

## Task 5: Server and website: town admins, accounts, passwords

**Files:** `lib/earnings.ts`, `lib/earnings-db.ts`, `routes/driver-earnings.ts`, `lib/reports/trips.ts`, `lib/trip-export.ts`, `routes/driver-trip-export.ts`, `routes/admin-users.ts` + test, `lib/tokens.ts` only if needed, `routes/auth.ts` + test, `artifacts/landing/src/components/ResetPassword.tsx`; tests beside them.

- [ ] For an admin of a municipality `dropoffLabel` is null in `GET /admin/drivers/:id/earnings`; the driver and the province get it as before. In the trips file and in the file of one driver's trips the column "Drop-off" is left out for a municipality; the driver's own file keeps it.
- [ ] `PATCH /admin/users/:id/access {active}`: superadmin only, `sensitiveActionLimiter`, strict body. Only `admin` and `municipal_admin` (else 409 `ACCOUNT_NOT_OFFICE`), not a deleted account (409 `ACCOUNT_DELETED`), 404 unknown. Off: `is_active = false`, all sessions revoked, open password links used up, the person's push tokens removed, audit `user.access_changed` `{active, role, municipality}` in the same transaction as the change. On: `is_active = true`, audited. The same value again changes and writes nothing.
- [ ] A new password needs 12 characters for `admin`, `superadmin`, `municipal_admin`, `developer`, and 8 for everybody else, in `POST /auth/reset-password` and `POST /auth/change-password`: 400 "Use at least 12 characters for an office account." and the link stays usable after this answer. `reset-password` answers `officeSignInUrl`: `adminSiteUrl("/login")` for office accounts (null when it is not known), null for the others.
- [ ] `ResetPassword.tsx`: shows the server's sentence; after an office account's new password: "Your password has been changed. You can now sign in on the admin page." with a link when the address is known; for the others as today. The hint under the first field: "At least 8 characters. Office accounts need at least 12."

## Task 6: Admin page: the alarm

**Files:** `lib/sos-sound.ts`, `lib/sos-alarm.ts` + test, `lib/awake-tab.ts` + test, `components/sos-banner.tsx`, `components/sos-sound-line.tsx`, `components/sos-email-test.tsx`, `lib/sos.ts` (only `sosBannerLine`, `sosBannerState`, `sosAnnouncement`, `sosTitle` and what belongs to them) + `lib/sos.test.ts`.

**Interfaces:**
```ts
export type AlarmLine = { tone: "good" | "warning"; text: string; button: "Test" | "Turn the sound on" }
export function alarmLine(input: { loaded: boolean; feedOk: boolean; muted: boolean; running: boolean; phone: boolean }): AlarmLine | null
```

- [ ] `alarmLine`: null while nothing is loaded and while the feed is not ok (the feed's own warning stands there). Muted: "The SOS sound is switched off on this computer." Not running: "This computer can't ring for an SOS yet." Running: "This computer rings when an SOS comes. Keep this page open and the computer awake." On a phone or tablet (`(pointer: coarse)`): "The SOS sound is switched off on this phone.", "This phone can't ring for an SOS yet.", "This phone rings only while this page is open on the screen."
- [ ] The line stands on every page when no SOS waits. Yellow `#fdf1d8`/`#ecd9a8`/`#6b3f05` with the crossed loudspeaker, green `#eef7f0`/`#cfe5d6`/`#1b5e3a` with the loudspeaker (through the theme's tokens where they fit, dark mode readable). "Turn the sound on" also ends a mute, starts the sound and plays it once, so that the person hears it; when the browser refuses: "The browser did not allow the sound. Click the button once more." "Test" plays it once.
- [ ] The tone lasts about 3 seconds and is twice as loud as today (volume 0.5); it repeats every 20 seconds (`SOS_REPEAT_MS`) until somebody takes the SOS.
- [ ] `awake-tab.ts`: while the bar is mounted the page holds a Web Lock (`navigator.locks`, mode shared), because browsers do not put a tab to sleep that holds one; does nothing where the browser has no locks, never throws, lets go when the bar goes.
- [ ] The red bar: name, plate, minutes as today, then the place in words when it is known (`placeWords` of task 7), buttons "Open" and "I take it". While one is being handled and none waits, a yellow line: "Rosa Tamayo takes care of the SOS from Wilma Accad." with "View"; for more than one: "2 SOS are being taken care of."
- [ ] `SosEmailTest`: a card for the page SOS alerts: title "The e-mail for an SOS", text "When a driver presses SOS, an e-mail goes to every admin of the province and of the driver's town. This one is yours: <address>.", button "Send me a test". After it: "Sent. Look in your inbox and in Spam." or the server's sentence.

## Task 7: Admin page: the page of one SOS

**Files:** `lib/sos-words.ts` + test, `pages/sos-detail.tsx`, new parts `components/sos-place-card.tsx`, `components/sos-steps.tsx`, `components/sos-outcome.tsx`, `components/sos-action-dialog.tsx`, `components/sos-status-badge.tsx`, `pages/sos-alerts.tsx`, `lib/sos.ts` (only the action words) + tests.

**Interfaces:**
```ts
export function placeWords(near: AdminSosNear | null | undefined): string | null
export function placeToCopy(location: AdminSosLocation): string
export function vehicleWords(sos: Pick<AdminSos, "service" | "plate">): string
export function rideWords(sos: AdminSos): string
export function sosTown(sos: AdminSos): OfficePhoneArea | null            // town of the near place, else the driver's town
export function helpNumbers(list: EmergencyPhone[], town: OfficePhoneArea | null): { kind: EmergencyPhoneKind; label: string; phone: string | null }[]
```

- [ ] `placeWords`: up to 150 m "Near Luna Public Market, Luna"; below 1 km rounded to 50 m "About 450 m north of Tumog, Luna"; else one decimal "About 1.8 km southwest of Tumog, Luna". Nothing near: null, and the page says "No known place is near. Read the numbers below, or open the map."; no position at all: "The phone has not sent a place."
- [ ] Under it, in this order: how old the place is ("The phone sent this place 20 seconds ago." / when `stale`: "This place is old: the phone sent it 2 hours ago." in the warning colour), "Copy the place", then small: the numbers "18.30980, 121.36600", how exact, "Open in Google Maps", the trail, "© OpenStreetMap" when a name is shown. `placeToCopy`: words, numbers, map link, each on its own line; after the click the button says "Copied"; when copying fails, the text is shown in a field, selected.
- [ ] `rideWords`: `trip` on board "Trip #410 with 3 people, ordered by Carla Bangayan" (without the name when `orderedBy` is null), not picked up "Trip #410: the 3 people are not picked up yet, ordered by …", ended "Trip #410 with 3 people. The trip has ended."; walk-up "A ride from the road with 2 people"; e-jeep "E-jeep trip #12 with 7 people, as the driver marked them" and for 0 "E-jeep trip #12. The driver has marked nobody as on board."; e-trike without a ride "The system does not know who is on board of an e-trike."; else "No ride in the system. Somebody can still be on board." One person is "1 person". A trip of the province links to `/trips?find=410` ("Show the ride"); `pages/trips.tsx` reads `find` into its search field once.
- [ ] Head: "SOS from Wilma Accad", a badge ("Nobody has taken it yet" red, "Rosa Tamayo takes care of it" yellow, "Closed" / "The driver ended it" quiet), `when(createdAt)` and minutes.
- [ ] Card "What to do now", four steps while the SOS is open: 1 "Say that you take it" – "Then the others know, and Wilma sees that help is coming." [I take it]; when taken: "Rosa Tamayo took it at 6:07 PM." 2 "Call Wilma" – the number, [Call]; without a number: "No phone number is saved for this driver." 3 "No answer, or help is needed?" – "Call one of these and read the place to them.": police, rescue team, hospital of the town, then "Emergency number 911", each with the number in words and [Call]; a missing number: "No number is saved." with a link to the page Phone numbers for who may change it; a small choice "Numbers for: Luna" to look at another town. 4 "Is the driver safe?" – "Write what happened and close the SOS." [Close the SOS]; for a town admin: "Tell the provincial office. It closes the SOS." with its number from the office phones when there is one.
- [ ] When it is closed the card is called "What happened": who took it and when, who closed it and when (or "The driver ended it: 'I'm safe'"), how it ended, the note.
- [ ] Dialog "I take it": "Do you take the SOS from Wilma Accad?", "The sound stops for everybody, and Wilma's phone shows that the office is responding. Call Wilma now." Buttons "I take it", "Go back". Dialog "Close the SOS": "How did it end?" with four choices (Help came, The driver is safe, False alarm, Something else), "What happened? (if you want)" up to 300 letters with "No health details and no passenger names.", the button works only after a choice; what was typed stays when sending fails. All words in `sosActionErrorCopy`/`sosActionSuccessCopy` follow ("Rosa Tamayo has already taken this SOS.").
- [ ] Page SOS alerts: same words, place in words in the list, the card `SosEmailTest` below it.
- [ ] Robust against an older server for some seconds: missing new fields count as null.

## Task 8: Admin page: numbers, accounts, sign-in

**Files:** `lib/emergency-phones.ts` + test, `components/emergency-phones-card.tsx`, `pages/office-phone.tsx`, `lib/session.ts` + `session.test.ts`, `lib/auth-context.tsx`, `components/forgot-password.tsx`, `pages/login.tsx`, `pages/users.tsx`, `lib/office-accounts.ts` + test.

- [ ] The page is called "Phone numbers" and has two cards: "Office phone" as today, and "Police, rescue team and hospital": "The office sees these numbers on the page of an SOS. 911 is always there." One block per area with three fields and one button "Save"; first the areas this admin may change, then for a town admin the others, only to read. Empty: "Uses the provincial number" or "No number". A saved number shows "Saved" like in the first card; what is typed is not lost while the list is read again; leaving with something unsaved asks.
- [ ] `session.ts`: a renewal that fails because the server can't be reached or answers anything but 401/403 keeps the person and tries again with the next call; only 401/403 ends the session. Loading the page while the server is away: the person stays signed in with the saved account, the pages show their own "could not be loaded" and the SOS line says that it can't check, and all of it works again without a click when the server is back. `session.test.ts` proves it for 401, 403, 429, 500, 502, a broken connection and an answer that is no JSON.
- [ ] Sign-in page: a link "Forgot your password?" opens a small form in the same card: e-mail, "Send me a link", and then for every address the same answer: "If this e-mail belongs to an account, a link is on its way. Look in your inbox and in Spam. The link works for one hour." plus "Back to sign in". Errors: too many attempts, server away. At the bottom, small and with a bell: "This computer can't ring for an SOS until somebody signs in."
- [ ] Users: a superadmin sees "Switch off" / "Switch on again" for `admin` and `municipal_admin` accounts, never for the own one. Question before switching off: "Switch off the account of Rosa Tamayo?", "This person is signed out at once, can't sign in any more and gets no e-mail for an SOS. You can switch the account on again." The badge "Suspended" becomes "Switched off" for office accounts and "Switched off by this person" for the others.

## Task 9: Admin page: repairs of single pages

**Files:** `pages/fleet-map.tsx`, `pages/index.tsx`, `components/attention.tsx`, `pages/incidents.tsx`, `lib/incidents-view.ts`, `pages/fare-policy.tsx`, `components/driver-earnings-tab.tsx`, `lib/nav.ts`, `lib/admin-access.ts`, `components/shell.tsx`, their tests.

- [ ] Fleet map: below `md` the map has a fixed height of 420 px, so it can never be 0 high; from `md` it fills the page as today.
- [ ] First page: "All clear" only when nothing waits **and** no SOS is being taken care of; the words follow "I take it". Numbers that did not load are "—" and the line under them says "Could not be loaded.", never 0.
- [ ] Incidents: "Resolved" asks first ("Close this report?", "It counts as resolved at once."). A resolved report has "Open again" with the question "Open this report again?" and, for a report about a chat, "Messages that were kept for this report may already be deleted." For an SOS the row says who may close it and leads to its page.
- [ ] Fare page: nothing can be saved while the fares of today are not loaded or could not be loaded; a sentence says why, with "Try again".
- [ ] Earnings of a driver: a town admin does not see the column "Drop-off" (no empty column).
- [ ] Menu: "Shift checks" leaves the menu, its page still opens by its address. "Driver wellness" is in the menu only while the wellness function is on; a superadmin always keeps it, because the switch is on that page. "Office phone" becomes "Phone numbers".

## Task 10: Admin page: Audit logs, words, dates

**Files:** `pages/audit-logs.tsx`, `lib/audit-words.ts` + test, `lib/plain-words.test.ts`, and the words and dates in every page and component that no other task owns.

- [ ] Audit logs: a button "Show older lines" loads 50 more each time and says when there are no more; search and filters say how many lines they look at; a line that comes twice because new ones arrived is shown once. Each line says in words what was done, by whom, and what was changed: before and after where the server wrote them ("Office phone of Luna: 0917 123 4567 → 0918 765 4321"). `auditWords(log): { title: string; detail: string | null }` knows every action the server writes today (find them with `git grep -hoE 'action: "[a-z_.]+"'` in `artifacts/api-server/src`, plus the new `sos.emailed`, `emergency_phone.updated`, `user.access_changed`); an unknown one falls back to readable words, never to raw JSON.
- [ ] No page says "API", "demo data", "live values", "endpoint", "metadata", "JSON", "sync". A test reads the visible texts of `pages` and `components` for these words.
- [ ] Every date goes through `lib/dates.ts`; a test finds `toLocaleDateString`, `toLocaleTimeString`, `toLocaleString(` on a date and `DateTimeFormat` outside of `dates.ts` (charts' axis labels and values for date fields are named exceptions in the test).

## Task 11: Texts (coordinator)

**Files:** `lib/legal-content/src/privacy.ts`, `inline.ts` if it speaks of the push, `legal-content.test.ts`.

- [ ] Section "Driver emergency (SOS)": how the admins are told (admin page and e-mail), that the e-mail names neither the driver nor the place, what they see of the ride, and that what the office writes when closing is kept too. The owner reads the new sentences before anything goes to GitHub.

## Task 12: Together

- [ ] All suites, types, builds. Review by people who did not build it: server and privacy, alarm and SOS page, repairs and accounts. Repair. Pictures on PC and phone for the province and a town, with an SOS open, taken and closed, with no place near, with an old place, with a slow server and with none.
- [ ] With the owner's yes for Docker: database tests, the migration on a copy of the live state.
