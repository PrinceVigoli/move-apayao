# Our own list of places: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Passengers find the places of Luna, Pudtol, Flora and Santa Marcela by the names people here use, and the office adds and changes them on a new admin page.

**Architecture:** A table `places` filled by migration with 185 places from OpenStreetMap. The search asks it first, in memory, with the word rules of `place-match.ts`, and asks Google only when it has no answer. The admin page works like the Fleet map (list left, one map right) and like Office phone (one page for provincial and municipal admins, the server decides).

**Tech stack:** Express 5, drizzle, Postgres/PostGIS, zod; React 19, Vite, Tailwind, react-query; Leaflet 1.9.4 for the free map.

**Spec:** `docs/superpowers/specs/2026-12-27-own-places-design.md` (step 1 only). Approved by the owner on 2026-12-28: "Yes, build it".

## Global Constraints

- Step 2 of the spec (typed words) is not approved. Nothing of it is built: no table, no counting, no log of typed text.
- No names, addresses or positions from Google in our list. The Places page has no Google map, search or coordinates.
- `artifacts/mobile` and `artifacts/driver` stay as they are. Their old versions must work with the new answers.
- New packages: `leaflet` ^1.9.4 (dependencies) and `@types/leaflet` ^1.9.23 (devDependencies) of `artifacts/dashboard`, nothing else. The lock file shows only these two.
- Automated tests never load pictures from OpenStreetMap's server and never ask Google.
- Place names are shown as plain text and never given to Leaflet.
- Every search row of ours: `placeId` `own:<id>`, second line `<Town> · © OpenStreetMap`. Every Google row: second line begins with `Google Maps`. Never both kinds in one answer.
- Refusals of the admin routes: `{ error, code }`, `error` a sentence for the page. Codes `PLACE_INVALID` 400, `PLACE_NOT_FOUND` 404, `PLACE_NAME_TAKEN` 409.
- A municipal admin's town comes from the account (`adminScope`), never from the form.
- Texts in plain English, sentence case: "c-trike", "Add place", "Place added".
- No pnpm command in `C:/mvb` or `C:/mvp`. Heavy commands through `bash /c/mva/.superpowers/heavy.sh`.

## Review Focus

1. A name with signs that mean something elsewhere (`<b>Nena's "Store"</b>`, `100% Pinoy`, `Niño`) is saved and shown as typed, also in the map box, the audit row and the public file. (Tasks 2, 4)
2. Two admins add the same place at the same moment: one gets it, the other the sentence "already has a place with this name", never an error 500. (Task 2)
3. The list is read again while the form is open (the admin comes back to the tab): the typed text and the pin stay. (Task 4)
4. Odd questions to the search: only small words, signs or an emoji, 5,000 letters, `own:0`, `own:-1`, `own:1e3`, `own:99999999999`, `own:`: never a 500, and an id of ours never reaches Google. (Task 2)
5. The answer to "Add place" is lost on the way and the admin presses the button again: the sentence says the place is there already; after the list is read again it is shown. (Task 4)

## Files

| File | Holds |
|---|---|
| `lib/db/src/schema/places.ts` | the table, `PLACE_KINDS` |
| `lib/db/drizzle/0034_places.sql`, `0035_first_places.sql` | the table; the first 185 places |
| `artifacts/api-server/src/lib/place-match.ts` | word search, `placeKey` (pure) |
| `artifacts/api-server/src/lib/places.ts` | cleaning the form, answers, ids, public file (pure) |
| `artifacts/api-server/src/lib/places-db.ts` | reading and saving |
| `artifacts/api-server/src/routes/places.ts` | search, details, public file |
| `artifacts/api-server/src/routes/admin-places.ts` | the admin routes |
| `artifacts/dashboard/src/lib/places-map.ts`, `components/places-map.tsx` | the map; the only files that know Leaflet |
| `artifacts/dashboard/src/lib/places.ts` | list, filters, form rules, words (pure) |
| `artifacts/dashboard/src/components/place-list.tsx`, `place-form.tsx` | the left panel, without hooks |
| `artifacts/dashboard/src/pages/places.tsx` | state, map, saving |

---

### Task 1: Table, first places, contract

**Files:**
- Create: `lib/db/src/schema/places.ts`, `lib/db/drizzle/0034_places.sql` and `0035_first_places.sql` with snapshots and journal, `artifacts/api-server/src/lib/place-match.ts`
- Modify: `lib/db/src/schema/index.ts`, `lib/api-spec/openapi.yaml`, generated clients, `artifacts/dashboard/package.json`, `pnpm-lock.yaml`, `artifacts/api-server/src/lib/service-area.ts`
- Test: `place-match.test.ts`, `first-places.test.ts`, `release2-openapi.test.ts`, `service-area.test.ts` (all in `artifacts/api-server/src/lib`)

**Interfaces, produced:**
- `@workspace/db`: `placesTable`, `PLACE_KINDS`, `type PlaceKind`, `type Place`
- `place-match.ts`: `interface OwnPlace { id: number; name: string; otherNames: string[]; kind: PlaceKind; municipality: string }`, `placeKey(name: string): string`, `prepareForSearch<T extends OwnPlace>(places: readonly T[]): SearchablePlace<T>[]`, `findOwnPlaces<T extends OwnPlace>(places: readonly SearchablePlace<T>[], typed: string, limit: number): T[]`
- `service-area.ts`: `isInServiceArea(point: { lat: number; lon: number }, area?: PilotServiceArea): boolean` (same rule as a booking), `serviceCircle(area?: PilotServiceArea): { lat: number; lon: number; radiusKm: number }` (the whole province, 18.0187, 121.1699, 50 km, when no area is set)
- `@workspace/api-client-react`: `useListPlaces`, `getListPlacesQueryKey`, `createPlace(body)`, `updatePlace(id, body)`, types `Place`, `PlaceBody`, `PlaceKind`, `PlacesResponse`, `PlacesArea`, `Municipality`

- [ ] **Step 1:** The 10 tests of the trial in `place-match.test.ts`; run, they fail; bring in the word search; they pass.
- [ ] **Step 2:** Generate 0034 (`--name places`), make 0035 (`--custom --name first_places`), one place per line, `ON CONFLICT DO NOTHING`, licence note at the head.
- [ ] **Step 3:** `first-places.test.ts`: 185 lines; each `name_key` is `placeKey(name)`; no town has a key twice, no `osm_id` twice; exactly four hidden (Calayucay Elementary School; Petron, Poblacion; Shell, Tamalunog; BGV Jr. Memorial Sports Center); every kind and town is a known one; every place inside the service area; the note names OpenStreetMap contributors and the ODbL; 0034 only adds the table `places`, 0035 only inserts into it.
- [ ] **Step 4:** OpenAPI: tag `places`, `/admin/places` (get `listPlaces`, post `createPlace`), `/admin/places/{id}` (put `updatePlace`); codegen; a test for the operations, the refusals and that `PlaceKind` lists `PLACE_KINDS` in the same order. The public file is described in its route, like `/places/search`: no client is generated for it.
- [ ] **Step 5:** Packages for the map; look at the lock file's diff.
- [ ] **Step 6:** Type check, tests, commit.

### Task 2: Server

**Files:**
- Create: `lib/places.ts`, `lib/places-db.ts`, `routes/admin-places.ts` and tests `lib/places.test.ts`, `routes/admin-places.db.test.ts` (all in `artifacts/api-server/src`)
- Modify: `routes/places.ts`, `routes/places.test.ts`, `routes/index.ts`, `lib/google-places.ts`, `lib/google-places.test.ts`, `lib/admin-scope.test.ts`

**Interfaces, produced** (consumed only inside the server):

```ts
// lib/places.ts
export interface PlaceFields { name: string; otherNames: string[]; kind: PlaceKind; municipality: Municipality; lat: number; lon: number; shown: boolean }
export interface StoredPlace extends PlaceFields { id: number; osmId: string | null; updatedAt: Date }
export function cleanPlace(body: unknown, scope: AdminScope): { ok: true; place: PlaceFields } | { ok: false; error: string }
export function nameTakenText(town: Municipality, hidden: boolean): string
export function placeView(place: StoredPlace): /* schema Place */
/** undefined: not an id of ours. null: ours, but no place can have it. */
export function ownPlaceId(placeId: string): number | null | undefined
export function searchRow(place: StoredPlace): FoundPlace
export function placeSpot(place: StoredPlace): PlaceSpot
export function placesFile(places: readonly StoredPlace[], now: Date): object

// lib/places-db.ts
/** What a passenger can find: shown, and where rides can be booked. */
export async function findablePlaces(): Promise<StoredPlace[]>
export async function findablePlace(id: number): Promise<StoredPlace | null>
export async function listPlaces(scope: AdminScope): Promise<StoredPlace[]>
export async function createPlace(actorId: string, scope: AdminScope, place: PlaceFields): Promise<StoredPlace>
/** null: no such place, or another town's. */
export async function updatePlace(actorId: string, scope: AdminScope, id: number, place: PlaceFields): Promise<StoredPlace | null>

// routes/places.ts
export interface OwnList { all(): Promise<StoredPlace[]>; one(id: number): Promise<StoredPlace | null> }
export function createPlacesRouter(own?: OwnList): IRouter // default export: with the database
```

**Rules:**
- `cleanPlace`: name and other names with single spaces, trimmed; name 2 to 100 letters with at least one letter or digit ("Enter a name of 2 to 100 letters."); signs that cannot be shown refused ("The name has signs that cannot be shown."); other names: empty ones and doubles (by `placeKey`, also of the name) dropped, at most 10 ("Enter at most 10 other names."), at most 100 letters each ("Another name can have at most 100 letters."); kind ("Choose what kind of place it is."); town, for a provincial admin only ("Choose a town."); pin ("Tap the map where the place is.") inside Apayao (`isInsideApayao`, `OUTSIDE_APAYAO_MESSAGE`), rounded to 7 decimals; `shown` true or false ("Say if the place is shown in the app.").
- `nameTakenText("Luna", false)` = "Luna already has a place with this name."; with `true` it ends with " It is hidden: show it again instead."
- `GET /admin/places` = `{ items, area: serviceCircle() }`, by name, then town. All three routes send `Cache-Control: no-store`.
- Not found: "This place was not found. Load the page again."
- Audit in the same transaction: `place.created` `{ placeId, after, scope }`; `place.updated` `{ placeId, before, after, scope }` with only the changed fields. Nothing changed: no audit row, `updated_at` stays.
- `updatePlace` locks the row (`for update`).
- Search: fewer than 2 letters → empty list as today; text cut at 100 letters; at least one own place → at most 8 own rows and Google is not asked; own list empty or unreadable (`logger.error`, no typed words in it) → today's way to Google, also today's answers without a key and after a failure.
- Details: an id of ours is answered before the key is looked at: `{ lat, lon, address: "<name>, <town>, Apayao" }`; unknown, hidden or outside → 404 `{ error: "Place not found" }`; list unreadable → 502 as a Google failure.
- `GET /places/open-data`: no sign-in, `application/geo+json`, `placesFile(await own.all(), new Date())`: `type: "FeatureCollection"`, `title`, `license`, `attribution`, `changes`, `generatedAt`, features with `id`, point `[lon, lat]` and properties `name`, `other_names`, `kind`, `town`, `osm_id`.
- `lib/google-places.ts` puts the mark into `secondary`: `Google Maps · Pudtol, Apayao`, or `Google Maps` alone.

- [ ] **Step 1:** `lib/places.test.ts`: every rule of `cleanPlace` with its sentence; both scopes (a municipal admin of Luna who sends Pudtol gets Luna); ids `own:12` → 12, `own:0`, `own:-1`, `own:1e3`, `own:99999999999`, `own:` → null, `ChIJ…~Name` → undefined; row, spot and file for a place with `<b>`, quotes and `ñ`; the address begins with the name.
- [ ] **Step 2:** `routes/places.test.ts` with a fake `OwnList`: ours first and Google not asked; none of ours → Google asked with the same text and token; ours unreadable → logged, Google asked; never both; at most 8; 5,000 letters → 100 reach the search and Google; the marks; details of an own id without a key and without Google; hidden or unknown → 404; public file without sign-in holds exactly the places of `own.all()`; the sign-in and the limit of the two old routes stay.
- [ ] **Step 3:** `lib/admin-scope.test.ts`: `GET /admin/places`, `POST /admin/places`, `PUT /admin/places/:id` in `MUNICIPAL_ROUTES`.
- [ ] **Step 4:** Write the code until the tests without a database pass.
- [ ] **Step 5:** `routes/admin-places.db.test.ts` after `routes/office-phone.db.test.ts`: who may (401, 403 for passenger, driver, developer); a provincial admin adds, changes, hides and shows again; a municipal admin sees and changes only their town, another town's place is 404 and unchanged; the same name twice in a town 409, with the hint when hidden, and allowed in another town; two at the same moment 201 and 409; audit rows; nothing changed → no audit row; the first places are there; hidden and outside places in neither search, details nor file; a new place is found at once. The tests add places named `Test <random>` and delete only those.
- [ ] **Step 6:** Type check, all tests, commit.

### Task 3: Map, menu and rights on the admin page

**Files:**
- Create: `src/lib/places-map.ts`, `src/lib/places-map.test.ts`, `src/components/places-map.tsx`
- Modify: `src/lib/nav.ts`, `src/lib/nav.test.ts`, `src/lib/admin-access.ts`, `src/lib/admin-access.test.ts`, `src/components/nav-icons.ts`, `src/App.tsx`, `src/pages/users.tsx`, `src/components/shell.tsx` (all in `artifacts/dashboard`)

**Interfaces, produced:** `PlacesMap` with `PlacesMapProps`, `MapPin { id: string; lat: number; lon: number; tone: PinTone }`, `PinTone = "barangay" | "school" | "other" | "hidden"`, `PIN_FILL: Record<PinTone, string>` (for the legend and the list dots).

- [ ] **Step 1:** The tested map part of the trial comes in as it is (`C:/mva/.superpowers/own-places/plan/map-part`); its 5 tests pass.
- [ ] **Step 2:** Menu row "Places", icon `MapPin`, after "C-trike terminals"; `/places` in `PROVINCIAL_PATHS` after `/terminals`, in `MUNICIPAL_PATHS` between `/reports` and `/office-phone`, in `FULL_BLEED_PATHS`; a `Route` in both Switches. Tests first: the exact lists, "network" as a group of a municipal admin, a test like the one for Office phone.
- [ ] **Step 3:** Users page: "A municipal admin works for one town only: its drivers, shift checks, fleet map, SOS alerts and history, reports, places, and office phone number." Line on every page: "You see and act only on this town's drivers, places and office phone number."

### Task 4: List, form and page

**Files:**
- Create: `src/lib/places.ts`, `src/lib/places.test.ts`, `src/components/place-list.tsx`, `src/components/place-form.tsx`, `src/pages/places.tsx` (all in `artifacts/dashboard`)

**Interfaces, consumed:** the client of Task 1, `PlacesMap` of Task 3, `useToast`, `useUnsavedChangesGuard`, `PageHeader`, `SearchInput`, `Select`, `Switch`, `EmptyState`, `ErrorState`, `LoadingState`.

**Rules, as drawn (`app-review/own-places.html`):**
- Title "Places", "Places passengers can search for when they book a c-trike.", button "Add place" (off while the form is open).
- List: "All places" and the count (`185`, filtered `12 of 185`), search "Name, kind or town…", filters "All towns" (not for a municipal admin) and "All kinds". Every typed word must be in the name, another name, the kind, the town or the word "hidden"; accents and capitals don't matter. Row: dot, name, `School · Flora`, `· hidden`, and a pencil ("Change <name>"). A press on the row chooses the place and moves the map there; the pencil opens the form. Foot: "181 shown in the app, 4 hidden"; "4 hidden" searches for "hidden". A shown place outside the area says "outside the area" in the same two spots. A new search or filter starts at its first hit.
- Kinds: Barangay, School, Hospital or clinic, Office, Church, Market, Store, Fuel station, Terminal, Landmark, Other.
- Map: the pins of the list; all pins while the form is open, without the one that is changed. Box at the top left: "Tap a pin to open the place", or the chosen place with "Change", or "Tap the map where the place is. Drag the pin to move it." A tap on a pin chooses the place and shows its row, without moving the page. Legend: Barangay, School, Other, Hidden.
- Form in the place of the list: "Add a place" or "Change a place", "Everybody can see this list. No private homes, nothing copied from Google.", Name, "Other names people use" (not needed, comma between two), Kind, Town (a municipal admin sees their town as text), "No pin yet. Tap the map." / "Pin at 18.32412, 121.37098" / "Pin moved to …", "Type it" opens latitude and longitude, "Passengers can't book there yet" for a pin outside the area, switch "Shown in the app" with "Switch off to hide a place. Nothing is lost.", "Cancel", "Add place" or "Save changes", "Saving…".
- The first thing that is missing is said above the buttons (`role="alert"`): "Enter a name.", "Choose a kind.", "Choose a town.", "Tap the map where the place is, or type its position.", "Latitude and longitude must be numbers, like 18.32412 and 121.37098." A refusal of the server is shown there with its own sentence; anything else is "The place could not be saved. Check your connection and try again."
- Saved: "Place added" or "Place updated", the form closes, the place is chosen, the list is read again. Leaving the page with an unsaved form asks first.
- Not loaded: "The places could not be loaded" with "Try again".
- On a phone the map comes first, then the list or the form.

- [ ] **Step 1:** `lib/places.test.ts` for the pure rules, one test for each rule above, then the code.
- [ ] **Step 2:** List and form drawn with `renderToStaticMarkup` and their buttons pressed with `elementsIn`, as in `office-phone.test.ts`: labels belong to fields, the error is an alert, a second press while saving sends nothing, a name with `<b>` stays text.
- [ ] **Step 3:** The page: loading, list, town admin without the town filter; the source keeps the form apart from the list data.
- [ ] **Step 4:** Type check, all tests, build, commit.

### Task 5: Website and guides

**Files:** `artifacts/landing/src/content/site.ts`, `artifacts/landing/src/components/Body.tsx`, `artifacts/landing/src/content/site-copy.test.ts`, `HOSTING_GUIDE.md`, `README.md`

- [ ] **Step 1:** Test, then the line at the bottom of the home page: "The places you can search in our app come from OpenStreetMap, © OpenStreetMap contributors, changed and extended by us. Our list is free for everyone under the Open Database License." with links to `https://www.openstreetmap.org/copyright`, `<API>/api/places/open-data` and `https://opendatacommons.org/licenses/odbl/1-0/`.
- [ ] **Step 2:** Guide: what 0034 and 0035 do, and that going back needs nothing. README: our own list is asked first; Google's trial key is not allowed for a live service.

### Task 6: Check and review

- [ ] All tests, type checks and builds of the repository; the database tests (Docker, with the owner's yes).
- [ ] Independent review of the whole branch: server, page, licence and Google rules, tests.
- [ ] The page in a browser at 390 and 1280 px with map pictures of our own; pictures for the owner.
