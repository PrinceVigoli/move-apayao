# LGU Redesign Plan B: Terms and Privacy Notice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Update the shared Terms of Service and Privacy Notice for the LGU redesign (new driver app names, e-trike hop-on routes, "I'm waiting" records, c-trike details shown before booking), bump both versions, and hand the owner a review copy before release step 2.

**Architecture:** All legal text lives in `lib/legal-content` (`terms.ts`, `privacy.ts`, `versions.ts`). The API server, both apps and the website import from it, so a version bump there is the whole re-consent mechanism: the server refuses a version newer than its own (`isVersionNewerThanServer` in `artifacts/api-server/src/lib/consent.ts`), and apps ask again when stored < bundled. The server checks two of the notice's claims against its own constants. A small markdown renderer produces the review copy, and a test keeps that copy equal to the text that ships.

**Tech Stack:** TypeScript, node:test via tsx, pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-12-22-lgu-etrike-ctrike-redesign-design.md` (§5.9, §5.10 step 2) and contract `docs/superpowers/plans/2026-12-22-lgu-redesign-contract.md`

## Global Constraints

- Branch `feat/lgu-legal`, cut from `main` **after Plan A is merged** (A1 server and A2 admin/website). Task 1 and Task 2 check the text against Plan A1's `app-variant.ts` labels and `ETRIKE_WAIT_TTL_MS`.
- No new dependencies. No DB migration. No OpenAPI change. If one ever became necessary: change `lib/api-spec/openapi.yaml` first, then `pnpm --filter @workspace/api-spec run codegen`.
- Installed apps must keep working: passenger vc6, trike v5 and driver v8. They bundle `2026-12-15`, which is older than the server's version, so the server accepts it. The server never enforces re-consent; only new builds ask again.
- `/fixed-loop/*` responses stay byte-identical. This plan touches no route.
- The `X-Move-App` header values `ejeep-driver` and `trike-driver` are unchanged.
- App names come from contract §5: `MOVE LGU Driver` and `MOVE C-trike Driver`. The old names appear only as `(formerly MOVE E-Jeep Driver)` and `(formerly MOVE Trike Driver)`, in the Terms' `driver-apps` section. Installed v8 and v5 apps still show their old names until they update.
- Draft versions: `TERMS_VERSION = "2026-12-22"` and `PRIVACY_VERSION = "2026-12-22"`, both bumped together. The final value is the date of the step-2 deploy (Manila). The website shows it as "Effective and last updated" (`artifacts/landing/src/components/LegalPage.tsx`).
- Release order (spec §5.10): the step-2 deploy covers the server and website only. It follows step 1 and comes before any LGU Driver, C-trike Driver or passenger build that bundles the new version. A build made earlier gets 400 "Unsupported terms or privacy version. Please update the app." on sign-up and re-consent.
- The wording is a DRAFT by the developer. Every changed file carries `// DRAFT 2026-12-22 (LGU redesign, spec §5.9): owner or LGU reviews before release. Review copy: docs/legal-review/2026-12-22-lgu-redesign-terms-privacy.md`. Nothing is deployed until the review copy is signed.
- Section ids never change, because they are website anchors and app tests depend on them. Only titles and text change, and two sections are added.
- House style: typographic `’` and `–`, as in the existing text. Bold and links use only the `**…**` and `[label](target)` markers. Never use the word "commission" (existing test).
- The trip-sharing facts asserted in `artifacts/mobile/lib/trip-share.test.ts` (lines 264–273) stay word for word.
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Never push, merge or deploy, and never contact production. The owner runs the step-2 deploy.
- Merge gate: do not merge `feat/lgu-legal` into `main` until step 1 is deployed from a `main` without it and the review copy is signed (`**Status: APPROVED**` with its hash, Task 4). The step-2 deploy is the first deploy of a `main` that contains this branch. Plans C and D cut release builds only from a `main` that contains it.

## Review Focus

1. **An app bundling the new version reaches users before the server has it:** sign-up and re-consent fail with "Please update the app", and drivers cannot get past the re-consent gate. → Task 3 pins both versions to one value, and the `LOCAL_VALIDATION.md` step-2 checklist (Task 4) blocks app builds until the deploy is live.
2. **The owner approves text that differs from what ships**, for example an edit made after review that nobody re-reads, or a date changed after signing. → Task 4's tests `the owner's review copy carries the text that ships` (copy = current render) and `an approved review copy is the text that was signed` (current render = the SHA-256 the owner signed).
3. **The notice promises behaviour the server does not have** (wait expiry, app names). → Task 1 test `the Terms name each driver app as the server does` and Task 2 test `the privacy notice states the server's wait expiry` (both in `artifacts/api-server/src/lib/legal-content-match.test.ts`). The remaining claims are listed in the review copy's "Claims checked against the code" table (Task 4).
4. **Drivers on installed v8/v5 read a notice that names apps they do not recognise.** → Task 1 test `terms names both driver apps with their old names`.
5. **The website shows a stale effective date:** the draft `2026-12-22` is deployed on a later day. → the "After sign-off" step sets the final date. Task 3's pinned-version test and Task 4's review-copy test then both fail until the version and the copy are updated together.

---

### Task 1: Terms of Service

**Files:**
- Modify: `lib/legal-content/src/terms.ts`
- Test: `lib/legal-content/src/legal-content.test.ts`
- Create: `artifacts/api-server/src/lib/legal-content-match.test.ts`

**Interfaces:**
- Consumes: `LegalDocument`, `LegalSection` and `LegalBlock` (`lib/legal-content/src/types.ts`); `wrongAppBody(app: DriverApp)` (`artifacts/api-server/src/lib/app-variant.ts`, whose labels Plan A1 changes to the contract §5 names).
- Produces: `terms` with every existing section id plus a new `etrike-routes` (title `"E-trike routes"`), placed after `bookings`. The `bookings` title becomes `"C-trike rides"`.

- [ ] **Step 1: Write failing tests.** In `legal-content.test.ts` (`required content`):
  - Add `"etrike-routes"` to the terms id list.
  - Replace `terms names the pilot area, both driver apps and the age rule` with the tests below.
  - Add these helpers inside the `required content` describe, after `fullText` and `sectionText`. Add `type LegalDocument` to the `./index` import.

```ts
function assertNoOldNames(doc: LegalDocument) {
  const text = fullText(doc).replace(/\(formerly MOVE (E-Jeep|Trike) Driver\)/g, "");
  assert.doesNotMatch(text, /MOVE E-Jeep Driver|MOVE Trike Driver/, doc.key);
  assert.doesNotMatch(text, /(?<!-)\btrike (ride|trip)/i, doc.key); // "c-trike ride" only
}
const includesAll = (text: string, phrases: string[]) => {
  for (const p of phrases) assert.ok(text.includes(p), p);
};

it("terms names the pilot area, the age rule and the new app names", () => {
  assert.match(fullText(terms), /Pudtol–Luna/);
  assert.match(fullText(terms), /18 or older/);
  assert.ok(terms.lead.includes("the MOVE LGU Driver and MOVE C-trike Driver apps"));
  assertNoOldNames(terms);
});
it("terms names both driver apps with their old names", () => {
  includesAll(sectionText(terms, "driver-apps"), [
    "LGU e-jeep and e-trike drivers use **MOVE LGU Driver** (formerly MOVE E-Jeep Driver)",
    "private c-trike drivers use **MOVE C-trike Driver** (formerly MOVE Trike Driver)",
  ]);
});
it("terms describes three services", () => {
  includesAll(sectionText(terms, "service"), [
    "three kinds of service", "**E-trike hop-on rides** along routes set by the LGU", "**C-trike rides**",
  ]);
  assert.doesNotMatch(sectionText(terms, "service"), /C-Trike and E-Trike/);
});
it("terms explains e-trike hop-on rides", () => {
  assert.equal(terms.sections.find((s) => s.id === "etrike-routes")?.title, "E-trike routes");
  includesAll(sectionText(terms, "etrike-routes"), [
    "no timetable and no seat reservations", "**I’m waiting**", "is not a booking", "20 minutes",
    "An e-trike that is full may pass your stop",
    "pay on board. Student, senior and PWD discounts apply on board.",
  ]);
});
it("terms says what a passenger sees before booking a c-trike", () => {
  assert.equal(terms.sections.find((s) => s.id === "bookings")?.title, "C-trike rides");
  includesAll(sectionText(terms, "bookings"), [
    "first name, photo, rating and plate", "does not reserve that driver",
    "terminal queue first, then the nearest free c-trike",
  ]);
});
it("terms says hop-on rides are not rated", () => {
  assert.ok(sectionText(terms, "ratings").includes("E-trike hop-on rides are not rated in the app."));
});
```

  Create `legal-content-match.test.ts`:
  - It imports `terms` and `privacy` from `@workspace/legal-content` (already a server dependency) and `wrongAppBody` from `./app-variant`.
  - It defines its own `fullText` and `sectionText` helpers, copied from the legal test, because the server cannot import the legal package's test file.

```ts
test("the Terms name each driver app as the server does", () => {
  for (const app of ["ejeep-driver", "trike-driver"] as const) {
    const label = /^This account is for (.+)\.$/.exec(wrongAppBody(app).error)![1]!;
    assert.ok(fullText(terms).includes(`**${label}**`), label); // "MOVE LGU Driver", "MOVE C-trike Driver"
  }
});
```

- [ ] **Step 2: Run, expect FAIL.**
  - `pnpm --filter @workspace/legal-content test`: FAIL. Expect "missing section etrike-routes", the old lead, and "Trike rides" matched by `assertNoOldNames`.
  - `pnpm --filter @workspace/api-server exec tsx --test src/lib/legal-content-match.test.ts`: FAIL on `MOVE LGU Driver`.
- [ ] **Step 3: Implement** in `terms.ts`. Draft the wording; it must contain the pinned phrases above and the DRAFT comment from Global Constraints. Content per section:
  - `lead`: the new app names.
  - `service`:
    - three bullets: e-jeep reservations (unchanged), e-trike hop-on along LGU routes, c-trike rides requested in the app and matched with an approved private c-trike driver;
    - say that passengers must be signed in to see live e-trikes and arrival times and to use **I’m waiting**; routes and stops are also shown on the website.
  - `bookings`:
    - c-trike only;
    - the map pop-up shows first name, photo, rating and plate before booking;
    - tapping does not reserve that driver;
    - matching sends a pickup at a c-trike terminal to the terminal queue first, then to the nearest free c-trike.
  - `etrike-routes`:
    - no timetable and no seat reservations;
    - arrival times are estimates;
    - **I’m waiting** is a signal, not a booking, and it ends after 20 minutes or when cancelled;
    - one wait at a time, and not during a c-trike trip;
    - a full e-trike may pass;
    - the fare line from contract §5.
  - `ratings`: add the hop-on sentence.
  - `driver-apps`: the two pinned sentences, then keep the matching-class rule.
  - `location-contact`: add "showing e-trikes on their routes" to the uses.
- [ ] **Step 4: Run both commands from Step 2.** Expect PASS. Also run `pnpm --filter @workspace/mobile test` and expect PASS: `legal-view.test.ts` depends on the section structure.
- [ ] **Step 5: Commit.**

```bash
git add lib/legal-content/src/terms.ts lib/legal-content/src/legal-content.test.ts artifacts/api-server/src/lib/legal-content-match.test.ts
git commit -m "feat(legal): terms for LGU e-trike routes, c-trike rides and the new driver app names (draft)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 2: Privacy Notice

**Files:**
- Modify: `lib/legal-content/src/privacy.ts`
- Test: `lib/legal-content/src/legal-content.test.ts`, `artifacts/api-server/src/lib/legal-content-match.test.ts`

**Interfaces:**
- Consumes: `ETRIKE_WAIT_TTL_MS` (contract §2), imported in `legal-content-match.test.ts` as `import { ETRIKE_WAIT_TTL_MS } from "./etrike";`, i.e. from `artifacts/api-server/src/lib/etrike.ts` (contract §2: "The §2 constants are exported from `artifacts/api-server/src/lib/etrike.ts`"; Plan A1 Task 4). That module must export the constant and open no DB or Redis connection at import (it imports `@workspace/db`, whose `pg` Pool is lazy and connects only on the first query, as in other pure api-server tests). If Plan A1 merged the constant elsewhere, stop and report instead of adapting. Also contract §3 field lists: `EtrikeVehicle` has `plateNumber` and no driver name; `EtrikeStop.waitingCount`; `POST /etrike/waits` sends no position.
- Produces: `privacy` with a new section `etrike-waits` (title `"E-trike waiting records"`), placed after `trip-chat`.

- [ ] **Step 1: Write failing tests.** In `legal-content.test.ts`:
  - Add `"etrike-waits"` to the privacy id list.
  - Add:

```ts
it("privacy uses the new app names", () => {
  assert.ok(privacy.lead.includes("the MOVE LGU Driver and MOVE C-trike Driver apps"));
  assert.ok(sectionText(privacy, "wellness").includes("MOVE LGU Driver app"));
  assertNoOldNames(privacy);
});
it("privacy describes e-trike waiting records", () => {
  assert.equal(privacy.sections.find((s) => s.id === "etrike-waits")?.title, "E-trike waiting records");
  includesAll(sectionText(privacy, "etrike-waits"), [
    "**I’m waiting**", "your account, the route, the stop", "when you started waiting",
    "Your location is not stored with it", "how many people are waiting", "not who",
    "service planning", "20 minutes", "not sent with a wait",
    "stay linked to the anonymized account, with the stop and times",
  ]);
  assert.doesNotMatch(sectionText(privacy, "etrike-waits"), /non-identifying/);
  assert.ok(sectionText(privacy, "collection").includes("e-trike waiting records"));
  assert.ok(sectionText(privacy, "retention").includes(
    "e-trike waiting records are kept as history for service planning (period to be confirmed at review)",
  ));
});
it("privacy says what passengers see about drivers", () => {
  includesAll(sectionText(privacy, "sharing"), [
    "Before booking a c-trike", "first name, photo, rating and plate",
    "plate and route, not the driver’s name",
  ]);
});
it("privacy covers e-trike location on duty and c-trike-only matching", () => {
  includesAll(sectionText(privacy, "location-trips"), ["online on an assigned route", "DOST statistics"]);
  assert.ok(sectionText(privacy, "automated").includes("E-jeep and e-trike drivers are not matched to ride requests."));
});
```

  In `legal-content-match.test.ts`, add:

```ts
test("the privacy notice states the server's wait expiry", () => {
  const minutes = `${ETRIKE_WAIT_TTL_MS / 60_000} minutes`; // "20 minutes"
  assert.ok(sectionText(privacy, "etrike-waits").includes(minutes));
  assert.ok(sectionText(terms, "etrike-routes").includes(minutes));
});
```

- [ ] **Step 2: Run** the two commands from Task 1 Step 2. Expect FAIL with "missing section etrike-waits" and old names in the lead and wellness.
- [ ] **Step 3: Implement** in `privacy.ts`. Draft the wording with the pinned phrases and the DRAFT comment. In the wellness DRAFT comment, delete the sentence "PRIVACY_VERSION is deliberately not bumped…", because it is now false.
  - `lead`: the new app names.
  - `collection`: the booking bullet adds "e-trike waiting records (route, stop and times)".
  - `sharing`, a new paragraph:
    - before booking a c-trike, signed-in passengers nearby see each available c-trike driver’s first name, photo, rating and plate, plus vehicle colour and distance;
    - e-trikes are shown with plate and route, not the driver’s name.
  - `location-trips`, a new paragraph:
    - while an e-trike driver is online on an assigned route, the phone (or the vehicle tracker, if one is fitted) reports location;
    - signed-in passengers see the e-trike on the route map, and the server detects stops reached;
    - the distance driven while online on the route is recorded for the project’s DOST statistics.
  - `trip-sharing`, `trip-chat`, `security`: "trike ride/trip" becomes "c-trike ride/trip". Keep the trip-sharing facts verbatim.
  - `etrike-waits`:
    - what is stored: your account, the route, the stop, when you started waiting, when and why the wait ended, and which e-trike reached the stop. Your location is not stored with it. When location is allowed, the app uses it on your phone to pick the nearest stop; it is not sent with a wait.
    - who sees it: e-trike drivers on the route see how many people are waiting at each stop, not who. The admin system shows counts per stop and per day.
    - why: to show where people wait, and for service planning.
    - how long: a wait ends after 20 minutes, on cancel, when served, or when the stop or route is retired. The records are kept as history for service planning.
    - account deletion: an active wait ends, and the records stay linked to the anonymized account, with the stop and times. Do not call that account non-identifying: one person’s waits at one stop can point to their home, the same risk `account-deletion-erase.ts` coarsens trip points for (reviewer question 5).
  - `wellness`: "MOVE LGU Driver app".
  - `device-data`: "the MOVE C-trike Driver app may keep a passenger’s profile photo".
  - `automated`: matching recommends an eligible c-trike driver; add the pinned sentence.
  - `retention`: in the "Retention varies by record" sentence, after the wellness clause, add "e-trike waiting records are kept as history for service planning (period to be confirmed at review)". "After sign-off" replaces the parenthesis with the approved period.
- [ ] **Step 4: Run.**
  - The two commands from Task 1 Step 2: expect PASS.
  - `pnpm --filter @workspace/mobile test`: expect PASS. This includes `trip-share.test.ts`, which checks the trip-sharing facts.
- [ ] **Step 5: Commit.**

```bash
git add lib/legal-content/src/privacy.ts lib/legal-content/src/legal-content.test.ts artifacts/api-server/src/lib/legal-content-match.test.ts
git commit -m "feat(legal): privacy notice for e-trike waiting records, route positions and c-trike details (draft)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 3: Version bump

**Files:**
- Modify: `lib/legal-content/src/versions.ts`
- Test: `lib/legal-content/src/legal-content.test.ts`

**Interfaces:**
- Produces: `TERMS_VERSION = "2026-12-22"` and `PRIVACY_VERSION = "2026-12-22"`. They are consumed unchanged by:
  - `artifacts/api-server/src/lib/consent.ts`;
  - the two apps' `lib/legal-versions.ts`;
  - `artifacts/landing/src/content/site.ts`.

- [ ] **Step 1: Write failing test.**
  - In the `versions` describe, add:

```ts
it("are the LGU redesign versions, bumped together (spec 2026-12-22 §5.9)", () => {
  assert.equal(TERMS_VERSION, "2026-12-22");
  assert.equal(PRIVACY_VERSION, TERMS_VERSION);
});
```

  - Delete `assert.equal(PRIVACY_VERSION, "2026-12-15");` and its comment from the wellness test. It guarded the wellness change only. Rename that test from `privacy's wellness section describes the anonymous statistics, without a new notice version` to `privacy's wellness section describes the anonymous statistics`.
- [ ] **Step 2: Run** `pnpm --filter @workspace/legal-content test`. Expect FAIL: `'2026-12-15' !== '2026-12-22'`.
- [ ] **Step 3: Implement.** Set both constants in `versions.ts`.
- [ ] **Step 4: Run every consumer.** Expect PASS for each:
  - `pnpm --filter @workspace/legal-content test`;
  - `pnpm --filter @workspace/api-server exec tsx --test src/lib/consent.test.ts src/lib/legal-content-match.test.ts`;
  - `src/lib/consent.db.test.ts` with `TEST_DATABASE_URL` set (it skips without it);
  - `pnpm --filter @workspace/mobile test`;
  - from `artifacts/driver`: `../api-server/node_modules/.bin/tsx --test "lib/**/*.test.ts"` (every driver test is under `lib`);
  - `pnpm --filter @workspace/landing test`;
  - `npx tsc --build` at the repo root;
  - `pnpm --filter @workspace/landing run typecheck`.
- [ ] **Step 5: Commit.**

```bash
git add lib/legal-content/src/versions.ts lib/legal-content/src/legal-content.test.ts
git commit -m "feat(legal): bump terms and privacy versions to 2026-12-22 (draft, pending review)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 4: Review copy for the owner and step-2 release notes

**Files:**
- Create:
  - `lib/legal-content/src/markdown.ts`
  - `lib/legal-content/src/markdown.test.ts`
  - `lib/legal-content/scripts/review-copy.ts`
  - `docs/legal-review/2026-12-22-lgu-redesign-terms-privacy.md`
- Modify: `LOCAL_VALIDATION.md` (new section at the end)

**Interfaces:**
- Produces, in `markdown.ts` (not exported from `index.ts`, so app bundles are unchanged):
  - `renderLegalMarkdown(doc: LegalDocument): string`
  - `REVIEW_COPY_MARKER = "<!-- Generated below by lib/legal-content/scripts/review-copy.ts. Do not edit by hand. -->"`
- Produces the script `review-copy.ts <path>`:
  - It keeps the file up to and including the marker line. If the marker is missing, it exits 1 with "Write the review header and the marker line first".
  - It then writes `renderLegalMarkdown(terms)`, `\n---\n\n`, and `renderLegalMarkdown(privacy)`.
  - The "generated part" is everything after the marker line (`copy.split(REVIEW_COPY_MARKER + "\n")[1]`, with `\r\n` read as `\n`). The script prints `Approved text SHA-256: {hex}`, the `node:crypto` sha256 of that part, for the owner to copy into the sign-off. The hash stays out of `markdown.ts` (`tsconfig.base.json` has `"types": []`, so `src` cannot use `node:crypto`).
  - The script is outside `src`, so `npx tsc --build` does not check it. It is checked by running it in Step 3 and by the two review-copy tests.
- Render format:
  - `# {title}\n\nVersion {version}\n\n{lead}\n\n`;
  - each section as `## {sectionHeading(i, s)}\n\n`;
  - `p` blocks as the paragraph text, and `ul` blocks as `- item` lines;
  - a `contact` section ends with `_Contact details ({contact}) are added here on the website and in the apps._`;
  - internal link targets `terms`, `privacy` and `delete-account` become `https://moveapayao.com/{target}`, and other text is unchanged.

- [ ] **Step 1: Write failing tests** in `markdown.test.ts` (imports: `readFileSync` from `node:fs`, `createHash` from `node:crypto`, `terms`, `privacy`, `TERMS_VERSION` from `./index`, and `renderLegalMarkdown`, `REVIEW_COPY_MARKER` from `./markdown`):

```ts
it("renders headings, version, lists and website links", () => {
  const md = renderLegalMarkdown(terms);
  assert.ok(md.startsWith("# Terms of Service\n\nVersion " + TERMS_VERSION + "\n\n"));
  assert.ok(md.includes("## 1. Accepting these Terms\n\n"));
  assert.ok(md.includes("[Privacy Notice](https://moveapayao.com/privacy)"));
  assert.ok(md.includes("\n- **E-jeep seat reservations**"));
});
const readCopy = () => readFileSync(new URL("../../../docs/legal-review/2026-12-22-lgu-redesign-terms-privacy.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
it("the owner's review copy carries the text that ships", () => {
  const copy = readCopy();
  assert.ok(copy.includes(REVIEW_COPY_MARKER));
  for (const doc of [terms, privacy]) {
    assert.ok(copy.includes(renderLegalMarkdown(doc)), `${doc.key} changed: run scripts/review-copy.ts`);
  }
});
it("an approved review copy is the text that was signed", () => {
  const [header, generated] = readCopy().split(REVIEW_COPY_MARKER + "\n");
  if (!header!.includes("**Status: APPROVED**")) return; // draft: nothing signed yet
  const signed = /Approved text SHA-256: `?([0-9a-f]{64})`?/.exec(header!)?.[1];
  assert.ok(signed, "approved copy has no Approved text SHA-256");
  assert.equal(createHash("sha256").update(generated!).digest("hex"), signed, "text changed after sign-off: the owner must re-sign");
});
```

- [ ] **Step 2: Run** `pnpm --filter @workspace/legal-content test`. Expect FAIL: `markdown.ts` cannot be found.
- [ ] **Step 3: Implement** `markdown.ts` and the script. Hand-write the header of the review copy, ending with the marker line:
  - Title: `# Terms and Privacy Notice update for the LGU redesign: review copy`.
  - Status: `**Status: DRAFT, not approved.** Drafted by the developer from spec §5.9. The owner or the LGU reviews and signs below before release step 2. Do not deploy, and do not build the driver or passenger apps for release, until this is signed.`
  - Versions: Terms and Privacy `2026-12-22` (draft). The final value is the step-2 deploy date.
  - What changed: a table of section id → one-line change, covering every section edited in Tasks 1–2, with `etrike-routes` and `etrike-waits` marked new.
  - Questions for the reviewer:
    1. How long are e-trike waiting records kept? The spec says "kept for service planning" and gives no period. The draft says "period to be confirmed at review".
    2. The effective date.
    3. The c-trike driver’s first name, photo, rating and plate are shown to nearby signed-in passengers before booking. Drivers re-accept the notice through the version bump. Is that enough?
    4. E-trike on-duty GPS distance is used for DOST statistics (spec §5.7).
    5. After account deletion, should waits be unlinked or deleted (Plan A1’s handling of `ended_reason='account_deleted'`)? The draft says they stay linked to the anonymized account, with the stop and times.
  - Claims checked against the code: claim → file, after Plan A1 is merged:
    - account deletion → Plan A1’s deletion step for `etrike_waits`;
    - 20 minutes → `ETRIKE_WAIT_TTL_MS` in `artifacts/api-server/src/lib/etrike.ts`;
    - no location in a wait → the `etrike_waits` columns;
    - drivers see counts → `EtrikeStop.waitingCount`;
    - plate, not name → `EtrikeVehicle`;
    - c-trike-only matching → `ON_DEMAND_CLASSES`;
    - app names → `app-variant.ts`.
  - Sign-off: Reviewed by / Role / Date / Approved version date / Approved text SHA-256 / Changes requested. On approval the owner also changes the status line to `**Status: APPROVED**`.

  Then run `pnpm --filter @workspace/legal-content exec tsx scripts/review-copy.ts ../../docs/legal-review/2026-12-22-lgu-redesign-terms-privacy.md`.

  In `LOCAL_VALIDATION.md`, add `## LGU redesign: legal text deploy (release step 2)`:
  - Before:
    - step 1 is live, deployed from a `main` that does not contain `feat/lgu-legal`;
    - the review copy says `**Status: APPROVED**` with an Approved text SHA-256, and `pnpm --filter @workspace/legal-content test` passes (so `an approved review copy is the text that was signed` ran and passed);
    - the "After sign-off" steps below are done, and only then is `feat/lgu-legal` merged into `main`.
  - Scope: server and website deploy only. No migration and no app build.
  - Check after: `/terms` and `/privacy` show "Version {final date}". An installed passenger v6 and driver v8 still sign in and book as before.
  - Only then: step 3 builds.
- [ ] **Step 4: Run** `pnpm --filter @workspace/legal-content test`. Expect PASS. Also run `npx tsc --build` and expect PASS.
- [ ] **Step 5: Commit.**

```bash
git add lib/legal-content/src/markdown.ts lib/legal-content/src/markdown.test.ts lib/legal-content/scripts/review-copy.ts docs/legal-review/2026-12-22-lgu-redesign-terms-privacy.md LOCAL_VALIDATION.md
git commit -m "docs(legal): review copy of the LGU redesign terms and privacy notice, step-2 release notes" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

## After sign-off (not part of the implementation run; needs the owner's signed review copy)

0. Merge gate (Global Constraints): `feat/lgu-legal` stays unmerged until step 1 is deployed from a `main` without it and step 4 below is done.
1. Apply the requested edits with the same test loop: update a pinned phrase first, then the text. Replace "(period to be confirmed at review)" in `retention` and its pinned phrase with the approved period, and the account-deletion wording with the answer to question 5.
2. Set both constants and Task 3's pinned value to the planned step-2 deploy date (Manila), even if it is still `2026-12-22`.
3. Rerun `review-copy.ts` and note the printed `Approved text SHA-256`. Replace each DRAFT comment with `// Reviewed by {name} ({role}) on {date}; review copy docs/legal-review/2026-12-22-lgu-redesign-terms-privacy.md` (comments are not rendered, so the hash does not change).
4. The owner reads this final copy, fills in the sign-off with that hash, and sets `**Status: APPROVED**`. Run all of Task 3 Step 4 (the hash test now runs and must PASS), then commit with `feat(legal): reviewed terms and privacy notice, version {date}`. If the deploy date then moves, repeat steps 2–4: a new date is new text and needs a new signature.
5. Merge into `main`. The owner deploys the server and website (step 2). Plans C and D make their release builds only after that, from a `main` that contains this branch.
