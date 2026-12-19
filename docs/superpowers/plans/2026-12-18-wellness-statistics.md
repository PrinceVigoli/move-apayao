# Anonymous Wellness Statistics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep anonymous, grouped monthly heart-rate statistics for DOST reporting, computed nightly from raw wellness summaries before they are deleted, and offer them as a "Wellness statistics" report.

**Architecture:** Ingest records each summary's hour of the driver's working day. A nightly step, run inside the existing wellness retention job before its purge, aggregates each finished Manila day into day-cells (time-of-day band, working-day hour), keeps only day-cells with at least 3 drivers who each contributed 30 minutes, and adds their sums into monthly rows that hold no identifiers. A new report reads the monthly rows for whole, finished months.

**Tech Stack:** TypeScript, Express, drizzle-orm + drizzle-kit (PostgreSQL 16), node:test via tsx, React dashboard, Expo driver app, OpenAPI + orval codegen.

**Spec:** `docs/superpowers/specs/2026-12-18-wellness-statistics-design.md` (read it first; it binds every task).

## Global Constraints

- No driver ID, device ID, name, hashed/pseudonymous ID, exact timestamp or per-day figure is ever stored in a statistics table, written to a report, or logged by the statistics code.
- A day-cell is kept only if at least `STATS_MIN_DRIVERS = 3` drivers each contributed at least `STATS_MIN_DRIVER_SECONDS = 1800` seconds (sum of window lengths) to it; otherwise nothing from it is stored.
- High reading: a window whose `max_bpm >= STATS_HIGH_BPM = 120`.
- Time-of-day bands by the window's start in Manila time: `morning` 05:00–10:00, `midday` 10:00–14:00, `afternoon` 14:00–18:00, `evening` 18:00–22:00, `night` 22:00–05:00. A window belongs to the Manila date and band of its `window_start`.
- Working-day hour: `floor((window_start − workday_started_at) / 1 h) + 1`, capped at 6 ("6th and later"); stored per summary as `workday_hour` (1–6, or null when unknown).
- Only summaries from drivers whose consent row has `consent_version >= WELLNESS_STATS_CONSENT_VERSION = "2026-12-18"`, `withdrawn_at is null`, and `window_start >= consented_at` count.
- Raw-data rules unchanged: 30-day retention, deletion on withdrawal. Statistics are never deleted by retention.
- The report shows only whole Manila months inside the requested range that ended at least `STATS_REPORT_LAG_DAYS = 3` days before today (Manila).
- Report access: superadmins and admins with wellness access (`hasWellnessAccess`), province scope only; everyone else gets 403 before anything is loaded or audited.
- New consent version `"2026-12-18"` on server (`artifacts/api-server/src/lib/wellness.ts`) and driver app (`artifacts/driver/lib/wellness-view.ts`) together. Do not bump `PRIVACY_VERSION`.
- No `pnpm install`/downloads. Regenerate clients with `pnpm --filter ./lib/api-spec run codegen`; generate the migration with `pnpm --filter @workspace/db run generate`.
- Commits on `feat/wellness-stats` only, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push.

## Review Focus

1. A driver still online after midnight, then going offline and online again the next Manila day: the working-day start resets on the new day's first going-online only (Task 1 test).
2. The API down for several days: each missed day still within raw retention is aggregated exactly once on the next run (Task 3 test).
3. Two job runs at once, or a rerun of the same day: no day counted twice (Task 3 test: the day marker is inserted in the same transaction, and a second run adds nothing).
4. A report range that includes the current or a partial month, or no finished month at all: those months are left out and named in the notes; the download still succeeds (Task 5 test).
5. One driver contributing most of a day-cell while two others contribute 20 minutes each: the day-cell is discarded (Task 2 test).

---

### Task 1: Working-day start and per-summary working-day hour

**Files:**
- Modify: `lib/db/src/schema/driver-profiles.ts` (add `workdayStartedAt: timestamp("workday_started_at", { withTimezone: true })`, nullable)
- Modify: `lib/db/src/schema/wellness.ts` (add `workdayHour: smallint("workday_hour")` to `wellnessSummariesTable`, nullable, CHECK `workday_hour between 1 and 6`)
- Create: migration `0028_wellness_workday_hour` via `pnpm --filter @workspace/db run generate --name wellness_workday_hour`
- Modify: `artifacts/api-server/src/lib/driver-availability.ts` (`startDriverShift`)
- Modify: `artifacts/api-server/src/lib/wellness.ts` (pure helper), `artifacts/api-server/src/lib/wellness-db.ts` (ingest INSERT…SELECT)
- Test: `artifacts/api-server/src/lib/wellness.test.ts`, `artifacts/api-server/src/lib/wellness.db.test.ts`

**Interfaces:**
- Produces: `export function workdayHour(windowStart: Date, workdayStartedAt: Date | null): number | null` in `lib/wellness.ts`; column `wellness_summaries.workday_hour`; column `driver_profiles.workday_started_at`.

- [ ] **Step 1: Failing unit tests** in `wellness.test.ts`:
  `workdayHour` returns `null` for a null start; `1` for 0 and 59 min 59 s after the start; `2` at exactly 60 min; `6` at 5 h, 9 h and 20 h; `null` when `windowStart` is before the start.
- [ ] **Step 2: Failing DB tests** in `wellness.db.test.ts`:
  (a) going online twice in one Manila day (with an offline in between) keeps `workday_started_at` from the first; (b) with `workday_started_at` set to a previous Manila date, going online sets it to now; (c) a stored summary whose window starts 2 h 10 min after `workday_started_at` has `workday_hour = 3`.
- [ ] **Step 3: Implement.** `startDriverShift` sets `workday_started_at` to `now()` when it is null or its Manila date differs from today's Manila date, else keeps it (one SQL `case`; DB time). `endDriverShift` does not clear it. The ingest INSERT…SELECT writes `workday_hour` computed in SQL from `p.workday_started_at` with the same rule as `workdayHour` (null if the start is null or after the window start).
- [ ] **Step 4: Run** `cd artifacts/api-server && npx tsc -p tsconfig.json --noEmit && npx tsx --test src/lib/wellness.test.ts` (PASS) and the DB test with `TEST_DATABASE_URL` set (see Task 7).
- [ ] **Step 5: Commit** `feat(wellness): record the hour of the driver's working day with each summary`.

### Task 2: Pure statistics core

**Files:**
- Create: `artifacts/api-server/src/lib/wellness-stats.ts`
- Test: `artifacts/api-server/src/lib/wellness-stats.test.ts`

**Interfaces:**
- Produces (all exported from `lib/wellness-stats.ts`):
  - constants `STATS_MIN_DRIVERS = 3`, `STATS_MIN_DRIVER_SECONDS = 1800`, `STATS_HIGH_BPM = 120`, `STATS_REPORT_LAG_DAYS = 3`, `WELLNESS_STATS_CONSENT_VERSION = "2026-12-18"`, `STATS_HIST_MIN = 30`, `STATS_HIST_WIDTH = 10`, `STATS_HIST_BUCKETS = 19`
  - `type StatsDimension = "time_of_day" | "workday_hour"`; `TIME_OF_DAY_BANDS = ["morning","midday","afternoon","evening","night"] as const`; `WORKDAY_HOURS = ["1","2","3","4","5","6"] as const`
  - `timeOfDayBand(at: Date): (typeof TIME_OF_DAY_BANDS)[number]` (Manila time)
  - `interface StatsInputRow { driverId: string; windowStart: Date; windowEnd: Date; avgBpm: number; maxBpm: number; workdayHour: number | null }`
  - `interface StatsCellSums { windowCount: number; coveredSeconds: number; sumAvg: number; sumAvgSq: number; highCount: number; histogram: number[] }` (histogram length `STATS_HIST_BUCKETS`)
  - `interface KeptDayCell { dimension: StatsDimension; cell: string; sums: StatsCellSums }`
  - `keptDayCells(rows: readonly StatsInputRow[]): KeptDayCell[]` — rows are one Manila day's summaries; groups by band and by working-day hour (rows with null `workdayHour` only feed the band dimension); applies the 3-driver/1800-s rule; returns sums with no driver IDs
  - `addSums(a: StatsCellSums, b: StatsCellSums): StatsCellSums`
  - `interface CellFigures { avgBpm: number; p10Bpm: number; p90Bpm: number; highShare: number; hoursCovered: number }`
  - `cellFigures(sums: StatsCellSums): CellFigures | null` — null when `windowCount` is 0; percentiles by linear interpolation inside the histogram bucket; `avgBpm` is the window-weighted mean of `avgBpm`.

- [ ] **Step 1: Failing tests** in `wellness-stats.test.ts`:
  - `timeOfDayBand`: Manila 04:59 → night, 05:00 → morning, 09:59 → morning, 10:00 → midday, 14:00 → afternoon, 18:00 → evening, 22:00 → night (build the instants as UTC = Manila − 8 h).
  - Three drivers with 6 × 5-min windows each (1800 s) in the morning band → one kept `time_of_day/morning` cell with `windowCount 18`, `coveredSeconds 5400`; the result JSON contains none of the driver IDs.
  - Two drivers with 2 h each → `[]` for that band.
  - Review Focus 5: driver A 3 h, B and C 20 min each → that cell is discarded.
  - Four drivers where D has 10 min: cell kept (A, B, C count), and D's windows are included in the sums.
  - `workday_hour` cells: rows with `workdayHour` 1 for three drivers × 30 min → kept `workday_hour/1`; rows with null `workdayHour` appear in no `workday_hour` cell.
  - `highCount` counts `maxBpm >= 120` (119 no, 120 yes); histogram: avgBpm 30 → bucket 0, 39.9 → 0, 40 → 1, 220 → 18.
  - `cellFigures`: mean of avgBpm 70, 80, 90 = 80; `highShare` 1/3 for one high of three; `hoursCovered` = 5400/3600; percentiles fall inside the occupied buckets; `null` for empty sums.
- [ ] **Step 2: Run** `npx tsx --test src/lib/wellness-stats.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement** the module (pure; no DB, no logger).
- [ ] **Step 4: Run** tests and `tsc` — PASS.
- [ ] **Step 5: Commit** `feat(wellness): pure core for anonymous wellness statistics`.

### Task 3: Storage and the nightly aggregation step

**Files:**
- Modify: `lib/db/src/schema/wellness.ts` (two tables, below) and generate migration `0029_wellness_statistics` (`--name wellness_statistics`)
- Create: `artifacts/api-server/src/lib/wellness-stats-db.ts`
- Modify: `artifacts/api-server/src/lib/wellness-db.ts` (`runWellnessRetention` calls the aggregation before `purgeWellnessData`)
- Test: `artifacts/api-server/src/lib/wellness-stats.db.test.ts`

**Interfaces:**
- Tables (no identifier columns of any kind):
  - `wellness_stats_monthly`: `month text not null` (`YYYY-MM`, Manila), `dimension text not null`, `cell text not null`, `kept_days integer not null`, `window_count integer not null`, `covered_seconds integer not null`, `sum_avg double precision not null`, `sum_avg_sq double precision not null`, `high_count integer not null`, `histogram integer[] not null`, `updated_at timestamptz not null default now()`; primary key `(month, dimension, cell)`; CHECK `dimension in ('time_of_day','workday_hour')`.
  - `wellness_stats_days`: `manila_date date primary key`, `processed_at timestamptz not null default now()` (marks a processed day, kept or not).
- Produces: `export async function aggregateWellnessStats(database?: typeof db): Promise<{ days: number; keptCells: number }>` in `lib/wellness-stats-db.ts`.

- [ ] **Step 1: Failing DB tests** in `wellness-stats.db.test.ts` (seed consents at version `"2026-12-18"` with `consented_at` before the windows; seed summaries directly):
  - three drivers × 40 min in one morning two Manila days ago → after one run, `wellness_stats_monthly` has the morning row with `kept_days 1`, `window_count 24`; `wellness_stats_days` has that date; no column in either table holds a driver id (assert the table columns from `information_schema.columns` are exactly the listed ones).
  - two drivers only → the day is marked processed and no monthly row changes.
  - a second run adds nothing (Review Focus 3); calling it twice concurrently with `Promise.all` also adds the day once.
  - yesterday and today are not processed (lag: only days `<= today − 2`); days older than `today − 27` are not processed.
  - Review Focus 2: three unprocessed days within the window are all processed by one run.
  - summaries from a driver whose consent is version `"2026-12-15"`, or whose window starts before `consented_at`, are excluded (the cell then has only 2 drivers and is discarded).
  - `runWellnessRetention` aggregates before purging: a qualifying day whose summaries are 29 days old is aggregated in the same run that later purges 31-day-old rows.
- [ ] **Step 2: Run** with `TEST_DATABASE_URL` — FAIL.
- [ ] **Step 3: Implement** `aggregateWellnessStats`: read today's Manila date from the DB; for each date `D` from `today − 27` to `today − 2` not in `wellness_stats_days`, in one transaction per day: insert the day marker first (`on conflict do nothing`; if no row was inserted, skip the day), select that day's eligible summaries (consent filter from Global Constraints), call `keptDayCells`, and upsert each kept cell into its month row (add sums and histograms element-wise, `kept_days + 1`). Never log driver IDs; log only counts.
- [ ] **Step 4: Run** DB tests, unit tests, `tsc` — PASS.
- [ ] **Step 5: Commit** `feat(wellness): nightly anonymous statistics before raw data is deleted`.

### Task 4: Consent wording and version

**Files:**
- Modify: `artifacts/api-server/src/lib/wellness.ts` (`WELLNESS_CONSENT_VERSION = "2026-12-18"`)
- Modify: `artifacts/driver/lib/wellness-view.ts` (`WELLNESS_CONSENT_VERSION = "2026-12-18"`; consent note)
- Modify: `lib/legal-content/src/privacy.ts` (wellness section)
- Test: existing `wellness-view.test.ts`, `legal-content.test.ts`, server wellness tests that pin the version

- [ ] **Step 1: Update tests first**: any test pinning `"2026-12-15"` for the wellness consent now expects `"2026-12-18"`; add a legal-content test that the wellness section no longer says "not included in routine reports" and mentions anonymous statistics; add a driver test that `WELLNESS_CONSENT_NOTE` has a point labelled `"Anonymous statistics"`.
- [ ] **Step 2: Implement.** Add to `WELLNESS_CONSENT_NOTE.points`, after "How long it is kept":
  `{ label: "Anonymous statistics", text: "Before your summaries are deleted, they may be combined with at least two other drivers' data into anonymous monthly statistics (for example, average heart rate by time of day) for the project's DOST reporting. These statistics never name or identify you, are kept after your data is deleted, and cannot be traced back to you." }`
  In the privacy notice's wellness list, replace "Wellness data is not included in routine reports." with "Individual wellness data is not included in routine reports. Before deletion, summaries from at least three drivers are combined into anonymous monthly statistics for the project's DOST reporting; these contain no names or identifiers and are kept after the summaries are deleted." Mark both DRAFT as today (project team and DPO approve wording). Do not change `PRIVACY_VERSION`.
- [ ] **Step 3: Run** `cd artifacts/api-server && npx tsx --test "src/**/*.test.ts"`, `cd lib/legal-content && npx tsx --test src/*.test.ts`, `cd artifacts/driver && npx tsx --test "lib/**/*.test.ts"`, and `pnpm run typecheck` — PASS.
- [ ] **Step 4: Commit** `feat(wellness): consent and privacy wording for anonymous statistics (new consent version)`.

### Task 5: The "Wellness statistics" report

**Files:**
- Create: `artifacts/api-server/src/lib/reports/wellness-stats.ts`
- Modify: `artifacts/api-server/src/lib/reports/index.ts` (`REPORT_KEYS` gains `"wellness-stats"`; `REPORTS` entry)
- Modify: `artifacts/api-server/src/routes/reports.ts` (access check)
- Modify: `lib/api-spec/openapi.yaml` (enum and 403 description), then codegen
- Test: `artifacts/api-server/src/lib/reports/wellness-stats.test.ts`, `artifacts/api-server/src/routes/reports.test.ts`, a case in `reports.db.test.ts`

**Interfaces:**
- Consumes: `cellFigures`, `StatsCellSums`, constants from Task 2; table `wellness_stats_monthly` from Task 3.
- Produces: `WELLNESS_STATS_REPORT = { key: "wellness-stats", title: "Wellness statistics (anonymous)" } as const`; `export function reportableMonths(range: ManilaRange, today: string): { included: string[]; excluded: string[] }` (`YYYY-MM`); `export function wellnessStatsDocument(input: { range: ManilaRange; months: string[]; excluded: string[]; rows: MonthlyStatsRow[] }): ReportDocument`; `export async function loadWellnessStatsReport(range, now, database?)`; `export function canDownloadReport(key: ReportKey, user: { role: string; canViewWellness?: boolean | null }, scope: AdminScope): boolean`.

- [ ] **Step 1: Failing unit tests** (`wellness-stats.test.ts`):
  - `reportableMonths` (a month is included when it lies wholly inside the range and its last day is on or before `today − 3`):
    - range 2027-01-01..2027-03-31, today 2027-03-15 → included `["2027-01","2027-02"]`, excluded `["2027-03"]`;
    - range 2027-01-10..2027-02-28, today 2027-03-03 → included `["2027-02"]`, excluded `["2027-01"]` (partial);
    - same range, today 2027-03-02 → included `[]`, excluded `["2027-01","2027-02"]`.
  - document: sheets "By time of day" and "By hour of working day", one row per (month, cell) in band order and hours 1–6 ("6+" label); columns Month, Group, Days with enough drivers, Hours covered, Average bpm, Typical low (10th pct), Typical high (90th pct), Share of high readings (≥120 bpm), Status; a (month, cell) with no stored row shows Status "Too few drivers" and blank figures; notes include the method note (3 drivers, 30 minutes, anonymous, kept after deletion, only data under the 2026-12-18 consent, about 4 drivers take part) and name excluded months; Review Focus 4: no included month → a document with one note "No finished months in the selected range" and empty sheets.
  - `canDownloadReport`: `"wellness-stats"` → true for superadmin (province), admin with `canViewWellness`, false for admin without, `municipal_admin`, developer; other keys unchanged (always true here).
- [ ] **Step 2: Failing route tests** (`reports.test.ts`): the handler returns 403 for `wellness-stats` without access and calls neither `load` nor `audit`; with access it loads and audits as other reports.
- [ ] **Step 3: Implement.** `loadWellnessStatsReport` reads `wellness_stats_monthly` rows for the included months in one read-only snapshot (`REPORT_SNAPSHOT`). The route calls `canDownloadReport(definition.key, user, scope)` after resolving the request and before loading (403 `{ error: "WELLNESS_ACCESS_REQUIRED" }`). OpenAPI: add `wellness-stats` to the enum and to the description; document the 403. Run codegen.
- [ ] **Step 4: DB test** in `reports.db.test.ts`: seed `wellness_stats_monthly` for a finished month, download as a superadmin → XLSX renders with the figures; as a municipal admin → 403.
- [ ] **Step 5: Run** api-server unit + DB tests, `pnpm run typecheck` — PASS.
- [ ] **Step 6: Commit** `feat(reports): anonymous wellness statistics report`.

### Task 6: Dashboard Reports card

**Files:**
- Modify: `artifacts/dashboard/src/lib/reports.ts` (`ReportKey` gains `"wellness-stats"`; card; `visibleReports(user)`)
- Modify: `artifacts/dashboard/src/pages/reports.tsx` (use `visibleReports`)
- Test: `artifacts/dashboard/src/lib/reports.test.ts`

**Interfaces:**
- Produces: `export function visibleReports(user: { role: string; canViewWellness?: boolean }): readonly ReportCard[]`.

- [ ] **Step 1: Failing tests**: `visibleReports` includes `wellness-stats` for a superadmin and for an admin with `canViewWellness`, not for an admin without, a municipal admin, or a developer; the other five cards are unchanged for everyone who sees Reports.
- [ ] **Step 2: Implement.** Card: title "Wellness statistics (anonymous)", description "Monthly heart-rate statistics across e-jeep drivers, for DOST reporting. Whole, finished months only; groups with fewer than 3 drivers are hidden." The page shows only `visibleReports(user)`.
- [ ] **Step 3: Run** `cd artifacts/dashboard && npx tsc -p tsconfig.json --noEmit && npx tsx --test "src/**/*.test.ts"` — PASS.
- [ ] **Step 4: Commit** `feat(dashboard): wellness statistics report card for wellness viewers`.

### Task 7: Validation notes and full verification

**Files:**
- Modify: `LOCAL_VALIDATION.md` (wellness section: "Anonymous statistics")

- [ ] **Step 1:** Add a short subsection: how statistics are made (nightly, before the 30-day deletion, 3 drivers × 30 minutes per day-cell), how to check on a disposable database (seed three drivers' summaries two days back, delete the `sweeper_runs` row `wellness-retention`, restart the API, check `wellness_stats_monthly` and `wellness_stats_days`), that the report hides the current month, and that existing drivers must agree to the new consent before their data counts.
- [ ] **Step 2: Full verification:** `pnpm run typecheck`; `pnpm run test`; database tests: start a throwaway `postgis/postgis:16-3.5` container on port 55432, `pnpm --filter @workspace/db run migrate`, then `cd artifacts/api-server && TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/move_dbtest npx tsx --test "src/**/*.db.test.ts"` — all PASS; remove the container.
- [ ] **Step 3: Commit** `docs(wellness): validation notes for anonymous statistics`.

---

## Changes made during the build (rulings from the final review)

These supersede the task text above where they differ; code and tests follow them.

- **Rows with no working-day hour count in neither grouping** (Task 2's interface said they feed the time-of-day bands). Both groupings now start from the same rows, so subtracting one grouping's totals from the other cannot isolate a small group.
- **`wellness_stats_monthly` has no `updated_at`** (dropped by migration `0030_wellness_stats_drop_updated_at`): it dated each month's last kept day.
- **A month is shown only once it can no longer change:** besides the 3-day lag, every day from max(month start, today − 28) to the month's last day must be marked in `wellness_stats_days`. Held-back months are named in the notes.
- **Each driver's 30 minutes is the union of their windows,** not the plain sum, so overlapping duplicate windows cannot push a driver over the floor.
- **Hours covered are shown in whole hours.**
- **Statistics DB tests share an advisory lock** (`src/lib/fixtures/wellness-stats-lock.ts`) because the identifier-free tables and the retention job state are global.
