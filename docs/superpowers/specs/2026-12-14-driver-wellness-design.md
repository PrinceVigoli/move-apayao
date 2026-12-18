# Driver wellness monitoring (Garmin Forerunner 55) — design

Date: 2026-12-14 · Status: draft for approval

## Intent

MOVE Apayao is a DOST project and the system is still subject to DOST approval. The project wants to *see* how its e-jeep drivers are doing during runs, using a Garmin Forerunner 55 worn by the driver, so that people (operators and the project team) can check on a driver if something looks off.

The system **only shows** wellness information. It never acts on it by itself.

## Goals

- Core-team admins and superadmins who have been granted wellness access can see, for each online driver who opted in: latest heart rate, a short heart-rate trend for the current shift, how old the last reading is, and how long the driver has been driving continuously.
- Drivers opt in explicitly, can opt out at any time, and can see what is collected.
- Works with the pilot's existing setup: the driver's Android phone with the MOVE Driver app, and the Forerunner 55 paired to that phone through Garmin Connect.

## Non-goals

- No automatic alerts, notifications, warnings or "take a break" prompts, to drivers or to operators.
- No blocking or changing runs based on wellness data.
- No medical judgement: the dashboard never labels a driver "fatigued", "unwell" or similar. It shows numbers and plain trends.
- No passenger-facing display.
- No Garmin Health API / Garmin Connect cloud integration (needs a business partnership).

## Anti-goals (a failure even if it works)

- Wellness data visible to anyone other than admins/superadmins and the driver themself.
- Readings collected while the driver is off shift or has not consented.
- The watch app getting in the way of driving (on-screen interaction during a run, buzzing, draining the battery before the shift ends).
- Raw second-by-second health data piling up indefinitely.

## Constraints

- **Privacy:** heart rate is sensitive personal information under the Philippine Data Privacy Act (RA 10173). Collection needs the driver's informed consent, a stated purpose, limited retention and access control. Consent text should be reviewed by the project (and DOST if required) before rollout.
- **Watch:** Forerunner 55 runs Connect IQ apps with small memory. It has no Wi-Fi or mobile data; web requests go through the Garmin Connect app on the paired phone over Bluetooth. A background Connect IQ service can run at most once every 5 minutes.
- **Approval:** the feature must be switchable off system-wide by a superadmin without a new app build.

## Approaches considered

1. **Background watch app, 5-minute summaries (chosen).** The driver starts the watch app once per shift; a background service wakes every 5 minutes, reads the watch's recorded heart-rate history for the last 5 minutes, and sends one summary through the phone. Readings are up to ~5 minutes old. Light on the driver and the battery.
2. Foreground watch app sending every minute. Fresher, but occupies the watch screen all shift and risks the battery not lasting.
3. Import from Garmin Connect after the shift. Needs the Garmin Health API partnership and is next-day only. Ruled out.

Chosen by the project owner: **option 1**.

## Design

### What each person sees and does

**Driver (driver app, Profile → Driver wellness)**
1. Reads a short consent note: what is collected (heart-rate summaries from the watch, only while online), why (so the project team can check on drivers' wellbeing during the pilot), who sees it (MOVE Apayao admins), how long it's kept (30 days), and that it is optional and can be turned off.
2. Taps "Turn on wellness sharing". The app shows a **watch link code** (a long token) and short steps: open Garmin Connect → the MOVE Wellness app's settings → paste the code.
3. Can see their own last 24 hours of summaries and a "Turn off and delete my wellness data" button.

**Watch (MOVE Wellness Connect IQ app)**
- One screen: "MOVE Wellness — sharing" or "not linked", plus last-sent time. No other interaction needed during a shift.
- Background service every 5 minutes: if linked, reads heart-rate history for the last 5 minutes, computes average / min / max and sample count, and posts it with the watch link token. If the phone is out of reach, the summary is dropped (no backlog in v1).

**Core-team admins / superadmins with wellness access (dashboard → Driver wellness page)**
- Table of opted-in drivers who are currently online: name, latest average HR, min–max in the last summary, time since last summary ("3 min ago", greyed when over 15 min), continuous driving time (from the current run's start, or since the driver went online if no run is active), and a small line chart of the shift's summaries.
- Clicking a driver shows the last 24 hours.
- Neutral wording and colours: no red/green verdicts.
- Superadmin-only switch: "Driver wellness monitoring: on/off". Off = the API rejects new summaries and the page shows "turned off".

### Server

- **Linking:** reuse the existing device-token pattern used for IoT GPS units (`lib/device-auth.ts`: random token, only its hash stored, sent as `Authorization: Device <token>`). New table `wellness_devices` (driver id, token hash, created, revoked). Issuing a new code revokes the old one.
- **Ingest:** `POST /api/wellness/summaries` with device auth. Body: window start/end, avgBpm, minBpm, maxBpm, sampleCount. Accepted only if the feature is on, the driver has consented, the driver is currently online (on shift), values are plausible (30–220 bpm, window ≤ 10 min, not in the future). Otherwise 2xx-with-ignored or 4xx as appropriate, without storing.
- **Storage:** table `wellness_summaries` (driver id, window start/end, avg, min, max, sample count, received at). A daily cleanup deletes rows older than 30 days.
- **Consent:** on `driver_profiles` (or a small `wellness_consents` table): consentedAt, withdrawnAt, consent text version. Withdrawal deletes that driver's summaries and revokes the watch token.
- **Read APIs:** admin/superadmin-only list + per-driver history; driver-only "my wellness" history. All reads are written to the audit log (who viewed whose data).
- **Feature switch:** a system setting, default **off**.

### Retention and access

- 30-day retention, summaries only.
- Only accounts granted wellness access by a superadmin (core team); drivers see their own. No exports in v1.
- Every admin view is audit-logged.

## Decided by the project owner

- Monitoring only; the system takes no action (DOST approval).
- Option 1: background watch app with 5-minute summaries.
- **Access:** only the core project team sees wellness data. Admin and superadmin accounts are held by the core team only; wellness pages and read APIs stay limited to those roles (plus each driver's own data). If an admin account is ever given to anyone outside the core team (cooperative or fleet staff, evaluators), wellness access must be revisited first; to make that safe, wellness access is a separate per-account permission granted by a superadmin, not automatic for every admin.
- **Feature switch off = hidden but kept (option a):** while off, no new summaries are accepted, nothing is visible to admins or drivers, existing summaries are still deleted on the normal 30-day schedule, and consents and watch links stay valid, so turning it back on resumes sharing for drivers who already agreed.

## Builder's calls (proposed, can be changed)

- 30-day retention; 15-minute "stale" threshold on the dashboard; plausibility range 30–220 bpm.
- Feature ships switched off; turning it on is a superadmin action.
- No backlog of missed summaries on the watch in v1.
- **Who it's for:** e-jeep (fixed-loop) drivers only, i.e. drivers assigned to a loop vehicle. The wellness entry and consent don't appear for other drivers.
- **Driving time shown:** two numbers. "On shift" = time since the driver went online (needs a new `shift_started_at`, set when going online, cleared when going offline). "Since last break" = time since the last gap of 15 minutes or more with no run underway (status `on_route`), so back-to-back one-way legs count as continuous driving.
- **Getting the watch app onto the pilot watches:** sideload it (USB copy of the built app, signed with a locally generated Connect IQ developer key), so no Connect IQ Store listing or Garmin review is needed for the pilot. A store (beta/unlisted) listing is a later step and would need a privacy policy and the project's sign-off.
- **Linking the watch** (replaces "paste the code in Garmin Connect", which only works for store-installed apps): when not linked, the watch asks the server for a short one-time pairing code and shows it on screen; the driver types it into the driver app (Profile → Driver wellness), which links that watch to their account. The server then gives the watch its device token on its next check. Pairing codes expire after 10 minutes. The device-token scheme stays as described above.

## Left to the builder

- Exact Connect IQ API level and permissions for Forerunner 55 (Background, SensorHistory, Communications), verified against Garmin's device list before starting.
- How the token is pasted (Connect IQ app settings in Garmin Connect) and confirming it works on the pilot's phone.
- Chart library on the dashboard (reuse what the analytics page already uses).
- Migration details and tests.
