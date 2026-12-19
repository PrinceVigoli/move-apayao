# Anonymous wellness statistics for DOST reporting — design

Status: approved by the project owner on 2026-12-18 (conversation). Builds on
`docs/superpowers/specs/2026-12-14-driver-wellness-design.md` (the wellness
feature) and on branch `feat/wellness-gaps`.

## Intent and the why

MOVE Apayao is a DOST-funded pilot. The project needs evidence from the driver
wellness pilot for its DOST reporting: how driving the e-jeep loop affects
drivers' heart rate over the day and over a shift. Today that evidence
disappears: raw wellness summaries are deleted after 30 days, or immediately
when a driver turns sharing off, as the drivers were promised.

The project owner decided: keep **anonymous, grouped statistics** computed from
the raw summaries before they are deleted, never anything that identifies a
driver, and keep the raw-data promise exactly as it is.

About **4 drivers** will wear a watch during the pilot. That size drives the
privacy rules below.

## Goals

1. A **"Wellness statistics" report** in the dashboard's existing Reports
   (Excel and PDF, like the other reports), per calendar month (Manila time),
   for the whole pilot together:
   - **Time of day:** average heart rate and typical range for the bands
     morning 05:00–10:00, midday 10:00–14:00, afternoon 14:00–18:00,
     evening 18:00–22:00, and night 22:00–05:00 (Manila).
   - **Shift length:** the same figures for the 1st, 2nd, 3rd, 4th, 5th and
     "6th and later" hour of a shift.
   - **High readings:** share of 5-minute periods whose highest reading was
     120 bpm or more, per time-of-day band and per shift hour.
   - **Participation:** days in the month with enough drivers, and hours of
     shift time covered by watch data (see the 3-driver rule below).
   - A short **method note**: how figures are made, the 3-driver rule, that
     statistics are anonymous and kept after raw data is deleted, and that
     only data shared under the new consent counts.
2. Statistics are **kept indefinitely** (for the project's DOST records), even
   after the raw summaries are deleted.
3. **Consent:** the wellness consent note gains a line saying anonymous,
   grouped statistics may be kept for the project's DOST reporting. The
   consent version is bumped, so every driver is asked again (sharing pauses
   until they agree, as the app already does for a new version). Only data
   shared under the new version feeds the statistics.

## Non-goals

- No per-driver, per-vehicle, per-municipality or per-day breakdowns.
- No change to the raw data: still deleted after 30 days and on withdrawal;
  still visible only to the driver and to granted admins.
- No alerts or actions (the wellness feature stays monitoring-only).
- No "share of online time with watch data": the system keeps no history of
  online time, only the current shift's start. (Builder's call, recorded here.)

## Anti-goals (failure even if it works)

- Any stored statistic, file or log line from which a driver could be
  identified or linked across rows: no driver IDs, device IDs, names, hashed
  or pseudonymous IDs, exact timestamps, or per-shift rows. Pseudonymous data
  is still personal data under RA 10173.
- A published figure based on fewer than **3 distinct drivers**. With 4
  drivers in the pilot this rule is what prevents "the only driver on nights"
  being identified. Such a cell shows "too few drivers" instead of numbers.
- Statistics that include data shared before the driver agreed to the new
  consent wording.
- Keeping raw summaries longer than 30 days in order to compute statistics.

## Constraints

- RA 10173: heart rate is sensitive personal information. Anonymous
  aggregates are the only form kept past 30 days.
- The 3-distinct-driver rule must be **guaranteed**, not approximated
  upwards: a conservative rule that hides some cells which might have had 3
  drivers is acceptable; one that could show a cell with 2 is not.
- Statistics must be computed from raw summaries **before** the daily
  retention job deletes them, and before a withdrawal deletes them where that
  is practical (a withdrawal deletes immediately; data not yet aggregated is
  simply lost to the statistics — that is acceptable and privacy-positive).
- Access: the report is shown and downloadable only for superadmins and
  admins with wellness access (`can_view_wellness`), province scope. Municipal
  admins and developers do not get it. Downloads are audited like the other
  reports (`report.downloaded`).
- Fit the existing structure: the reports module
  (`artifacts/api-server/src/lib/reports/*`, `REPORT_KEYS`, the report route,
  `render-xlsx` / `render-pdf`), the wellness retention job
  (`lib/wellness-db.ts`, `runExclusive`, `sweeper_runs`), migrations in
  `lib/db/drizzle`, OpenAPI + codegen, the dashboard Reports page.
- Consent: bump `WELLNESS_CONSENT_VERSION` on the server
  (`artifacts/api-server/src/lib/wellness.ts`) and in the driver app
  (`artifacts/driver/lib/wellness-view.ts`) together, and add the new line to
  `WELLNESS_CONSENT_NOTE`. Update the privacy notice's wellness section
  (`lib/legal-content/src/privacy.ts`), which currently says "Wellness data
  is not included in routine reports". Do **not** bump `PRIVACY_VERSION`:
  that would ask every passenger and driver to re-accept the whole notice,
  while the drivers concerned are already asked again through the wellness
  consent. (Builder's call; the DPO may overrule.)

## Approaches considered

1. **Grouped statistics computed nightly, stored without IDs** (chosen).
   Anonymous by construction, survives raw deletion, fits the retention job.
2. **Keep raw readings longer with driver IDs replaced by codes.** Rejected:
   still personal data, breaks the 30-day promise, and with 4 drivers codes
   are easily re-identified.
3. **Compute statistics on demand from the raw data.** Rejected: only covers
   the last 30 days and nothing survives withdrawal or retention.

## Decided

- Monthly, whole-pilot granularity; bands and shift hours as above; high
  threshold 120 bpm on the window's highest reading.
- Minimum 3 distinct drivers per published figure.
- New consent version; only new-version data counts.
- Report in the existing Reports page, Excel and PDF, superadmins and granted
  admins only.
- Raw-data rules unchanged.

## Decided after the builder check (project owner, 2026-12-18)

**Only days with 3 or more drivers count.** The system keeps who drove each
e-jeep run indefinitely (`fixed_loop_runs`), so any stored per-day figure
built from 1 or 2 drivers is effectively a named driver's heart rate. Rule:

- The unit of aggregation is a **(Manila day, cell)** pair, where a cell is a
  time-of-day band or an hour of the working day.
- A driver **counts toward** that day-cell only if they contributed at least
  **30 minutes** of summaries to it (by window length), so one driver cannot
  make up almost all of a figure while two others add a few minutes.
- A day-cell is **kept only if at least 3 drivers count toward it**. All of
  its summaries are then included (from counting and non-counting drivers
  alike). Otherwise **nothing** from that day-cell is stored: it is discarded
  at aggregation and never written anywhere.
- Kept day-cells store only sums (no IDs): see "Left to the builder".
  Monthly figures add up the kept day-cells. A month cell with no kept
  day-cells shows "too few drivers".
- "Drivers who contributed" per month is replaced by **"days with enough
  drivers"** and **hours covered** (counting distinct drivers across days
  would need IDs). The report notes that about 4 drivers take part.
- This also removes the need for any monthly 3-driver check: every stored
  number already comes from 3 or more drivers.

The 30-minute floor and the 3-driver minimum are constants in one place.

## Calls made after the builder check (2026-12-18)

- **"Hour of shift" means hours into the driver's working day:** time since
  the driver first went online that Manila day, not since the last time they
  went online. A lunch break or a brief offline toggle must not restart the
  count, because the question is how heart rate changes over a long working
  day. Today `shift_started_at` resets on every offline/online, so the builder
  records a separate working-day start (set on the first going-online of a
  Manila day, kept through breaks) and stores the hour of the working day with
  each summary at ingest. (Builder's call.)
- **Months:** the report covers whole, finished Manila months only. The
  existing `from`/`to` range is kept (no route or OpenAPI change); the report
  includes only the months that lie wholly inside the range and have ended,
  one block or column per month, and its notes say which months were left
  out. The month in progress is never shown, so two downloads a day apart
  cannot be subtracted to reveal a single day. (Builder's call.)

## Left to the builder

- **What a kept day-cell stores** (no IDs): window count, covered minutes, sum and sum of squares of average bpm, a coarse histogram of average bpm (for the typical range), and the count of high windows. Exact field list and histogram buckets are the builder's.
- **Recording shift hour.** Raw summaries do not store which shift they
  belong to; only the driver's current shift start is known, at ingest. Add
  the needed field (for example the shift start, or minutes into shift) to
  `wellness_summaries` at ingest so the nightly job can bucket by shift hour.
- **Which summaries count.** Only summaries from a driver whose current
  consent is the new version, and recorded after they agreed to it.
- **"Typical range"** definition (for example 10th–90th percentile from the
  histogram) and histogram bucket size.
- Job ordering and idempotency (a day aggregated once; reruns safe; days
  missed while the API was down are caught up while raw data still exists).
- Tests at the same standard as the rest of the wellness feature (unit, DB,
  route wiring, report rendering) and a short section in `LOCAL_VALIDATION.md`.
