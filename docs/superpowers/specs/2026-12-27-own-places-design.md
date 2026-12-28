# Our own list of places: design

Written 2026-12-27. Drawing for the owner: `app-review/own-places.html` (not in the repository).

## Why

The owner tried the repaired "Search a place" of the passenger app: "but it does not all the places right". They miss places "just in general". Google knew five of eight schools and churches we picked evenly over the four towns, and it gives at most five answers.

The owner's words: "yes add our own list , can we also pull information in google , also can track what the passengers type when typing ?"

## What we want

1. A passenger who books a c-trike finds the barangays, schools, halls, hospitals, churches, markets and stores of Luna, Pudtol, Flora and Santa Marcela by the names people here use.
2. The office adds or changes a place in under a minute, without a developer, and passengers find it at once.
3. The office sees what people search for and do not find.
4. The passenger app does not change. People with the app of today get the better answers too.

Not wanted:

- Names or addresses from Google in our list. Google's contract forbids it, by program and by hand.
- A record of who searched for what.
- One more thing that uses up the 100 Google map openings a day.

## Ways we looked at

1. **Our list first, Google only when ours has no answer.** The owner's choice, 2026-12-28. Never two lists in one answer, and fewer of the 100 Google searches a day are used.
2. Both lists in one answer, ours on top. As many Google searches as today, doubles nobody can tell apart, and Google wants its rows set apart from others.
3. Only our own list. No Google at all, but everything we don't have yet is lost.

A trial with 322 typed texts compared the ways.

## Two steps

**Step 1: the list.** Table, first places, search, admin page, credit for OpenStreetMap. Can go online as soon as it is built and tested.

**Step 2: the typed words.** Counting them, the list "Not found" on the admin page, the new sentences in the Privacy Notice. Only if the owner says yes; it goes online together with the new Privacy Notice.

## Step 1: the list

### Table `places` (migration 0034)

| Field | Meaning |
|---|---|
| `id` | number; the apps see it as `own:<id>` |
| `name` | as passengers read it, 2 to 100 characters |
| `name_key` | the name as it is searched (`placeKey`); one per town, because a passenger cannot tell two apart |
| `other_names` | what people also call it, at most 10 |
| `kind` | barangay, school, health, office, church, market, store, fuel, terminal, landmark, other |
| `municipality` | one of the seven towns; the office picks it, we have no town borders |
| `position` | point, written with `ST_SetSRID(ST_MakePoint(lon, lat), 4326)` |
| `shown` | off = hidden from passengers. A place is hidden, never deleted |
| `osm_id` | like `node/198492716`; empty for a place the office added |
| `updated_by`, `created_at`, `updated_at` | who changed it last, and when |

### First places (migration 0035, data only)

185 places from OpenStreetMap, their names corrected with government lists. Pudtol Public Market, Dagupan Gym and Apayao State College are missing there. We know them as e-jeep stops, but those pins were set on Google's map, so the office taps the three anew on the free map. Four are hidden until the office says they are right: Calayucay Elementary School, Petron in Flora, Shell in Flora, BGV Jr. Memorial Sports Center.

`insert ... on conflict do nothing`: it runs once and never overwrites what the office changed. A test compares every `name_key` with `placeKey(name)` and counts the rows. The file begins with the licence note (see Credit).

### Rights

As with the office phones: provincial admins see and change every place, a town admin only the places of their own town (town taken from the account, never from the form). Every change writes an audit row in the same transaction: `place.created`, `place.updated` with the changed fields before and after.

### Admin API

- `GET /admin/places` gives `{ items, area }`: the places, hidden ones too, sorted by name, and the middle and radius of the area where rides can be booked.
- `POST /admin/places` adds one, `PUT /admin/places/:id` saves the whole form of one. Both take the same body, so one check fits both.
- Refusals carry a sentence the page can show and a code: `PLACE_INVALID` (400), `PLACE_NOT_FOUND` (404, also for another town's place: a town admin cannot learn that it exists), `PLACE_NAME_TAKEN` (409: "Luna already has a place with this name." and, if that one is hidden, "It is hidden: show it again instead.").

### Admin page "Places"

As drawn: menu entry after "C-trike terminals", list on the left, one map on the right that stays while the form is open. The form opens in the place of the list. Typed coordinates always work, also when the map does not load. A pin outside the area where the app works is allowed, with the note "Passengers can't book there yet"; in the list such a place says "outside the area" and is not counted as shown.

List and form change places under the pointer. The second half of a double click then does nothing, or a double click on "Change" would move the pin or switch "Shown in the app" off. It is known by time and place: within 0.6 seconds of the change and within 40 pixels of the press before. Every other quick press, dragging, and the keyboard work at once.

The form says: "Everybody can see this list. No private homes, nothing copied from Google."

The map is the free OpenStreetMap, drawn by Leaflet (`leaflet` 1.9.4, no further packages; `@types/leaflet` for the type check). Google's map would use up one of the 100 openings a day, and a pin taken from it may not go into a public list. For the same reason this page has no Google map, search or coordinates at all.

Only `components/places-map.tsx` touches Leaflet. What must stay true, each seen going wrong in a trial:

- Leaflet is loaded inside the effect, so the page can be tested without a browser.
- The map lies in its own frame (`isolate`), or it covers dialogs.
- It watches the size of its box, because it doesn't notice the side menu opening.
- A press on it never scrolls the page, or the pin lands elsewhere.
- One flick on a touch pad zooms a level or two, not five.
- Pins are drawn dots. A tap opens the nearest one, a second tap the next at the same spot. With the keyboard the list opens places.
- Place names are never given to Leaflet: it would run code hidden in them (CVE-2025-69993).
- Without pictures from the map server a note says so, and the page still works.
- Tests never load pictures from OpenStreetMap's server; its rules forbid it.

Not taken: react-leaflet (no open-source licence in the usual sense), maplibre-gl (six times bigger), a map of our own (jerky on a slow phone).

### Credit for OpenStreetMap, and the public file

The list is a changed and extended part of OpenStreetMap, so its licence (ODbL) asks two things of us:

- **Name it where the places are shown.** The second line of our own rows in the search is the town and "© OpenStreetMap", like "Luna · © OpenStreetMap". The app of today shows that line as it comes, so nobody needs an update. It never goes into the address, which is saved with a trip. The website gets a line with links to openstreetmap.org/copyright, to the licence and to our file. The apps get the same line with their next version.
- **Offer our list free.** `GET /places/open-data` needs no sign-in and gives a GeoJSON file made live from the table: every place the search can show, with name, other names, kind, town, exact position and `osm_id`, and at the top the licence, the credit, the date, and that we changed the data. Hidden places and who changed a place are not in it. Search and file use the same filter, and a test compares them.

Nothing from Google may get into the list: no names, addresses or positions, not by a detour either (old trips, pins set on our Google maps).

### The search

`GET /places/search` asks our own list first. If it knows at least one place for the typed words, the passenger sees only our places, at most 8, and Google is not asked. If it knows none, Google is asked as today. The two are never mixed: a Google suggestion has no position, so doubles could not be told apart, and Google wants its rows set apart from others.

- Every typed word must begin a word of the place: of its name, another name of it, its town, or what it is ("palengke pudtol"). Short forms and local words count too ("luna nhs", "brgy turod", "munisipyo").
- A word for a kind is used only if it fits every place of that kind. "Health center" and "chapel" are not used: a hospital is no health center, and a wrong row of ours would keep Google from being asked.
- Small words ("ng", "sa", "sa may", "ti", "of", "in", "to") and "apayao" are left out when other words are there.
- First comes exactly this name, then exactly this other name, both with the town before or after it or without. Then names that begin with the typed text, then names with the most of the typed words, then by name.
- "&" is read as "and". The central school is also found as the elementary school of its town, and a church the office calls "INC …" as Iglesia ni Cristo.
- The typed text is cut at 100 letters.
- The word table also makes `name_key`. Who adds a word to it later must calculate the stored keys again; a comment at the table says so.

`GET /places/details` answers an id of ours (`own:<number>`) from the table, without Google. A hidden place, or one outside the area, is not found.

If our own list can't be read, the search asks Google and the error is logged. If Google can't be asked, the answer is an error as today.

### Google's rows

Google's rows stay as Google sends them: all of them, in its order, with its words. The second line begins with "Google Maps", which its rules ask for ("Google Maps · Pudtol, Apayao"; "Google Maps" alone when Google gives no second line).

### Tests

- Word search: the 10 cases of the trial, among them "health center" (none), "Luna, Apayao" and "constructor".
- Search route: ours first and Google not asked; ours empty, Google asked; our list can't be read, Google asked and the error logged; Google's rows marked; an own id answered without Google; a hidden place and one outside the area not found.
- Database: adding, changing, hiding; the same name twice in a town; a town admin and another town's place; the audit row; the first places; search and public file hold the same places.
- Admin page: list, filters, form, refusals, who sees the page; the rules of the map part.
- By hand: the page in a browser at 390 and 1280 px, the search in the passenger app of today.

### Going online

Backup, then migrations 0034 and 0035, then server, admin page and website. After that: three searches in the app, the public file, the page, and one real map picture. Going back: the images from before; the new table then stays unused.

## Step 2: the typed words

A table `place_searches` keeps the words, how many times they were searched, how many times a place was chosen, and the month of the last search. Never the account, the phone, the location, the session token or the day: a rare word with an exact date could be matched with a booking.

**How a search is counted.** The app asks after every short pause, so the server sees half words. It keeps the last text of each session token in its own memory, never in the database:

- the passenger chooses a place: the text counts as found;
- the next text does not continue the last one, or three minutes pass without a new text: the text counts as not found.

**Left out:** texts shorter than 3 letters, texts with "@", texts with five or more digits, everything after 60 characters. The words are stored in small letters.

**Admin page:** a second list "Not found" beside "All places", only for provincial admins. It shows words that were not found at least three times, the most wanted first, with "Add" (opens the form with the name filled in; the office checks it before it becomes public) and "Remove".

**Deletion:** a daily job removes words at most three months after their last search.

**Privacy Notice:** the new sentences and the counting go online together, so no switch is needed. The new date of the texts makes drivers agree again with their next app version; the passenger app gets the new texts with the build for Google Play. The owner and the data protection officer must agree to the sentences.

## Found on the way, not part of this

- Google's rules: trips keep the name and address of a Google place without an end, our Terms don't name Google Maps, and the keyboard can cover the map logo while typing. For the next app version and its texts.
- A c-trike line from our own road service is drawn without the credit for OpenStreetMap. Next app version.
