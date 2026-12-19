# MOVE Wellness (Garmin Connect IQ watch app)

Optional heart-rate sharing for MOVE Apayao **e-jeep drivers** who have opted in from the
MOVE E-Jeep Driver app (Profile -> Driver wellness). Monitoring only: the watch never
shows alerts, prompts or verdicts, and never vibrates.

> **Status: untested.** The Connect IQ SDK was not installed on the machine this was
> written on (`monkeyc` is not on PATH), so this project has **never been compiled, run in
> the simulator, or run on a watch**, and its unit tests have never been run. Treat the
> first build as a review step: expect to fix compiler warnings or errors. Device testing
> on the pilot Forerunner 55 is a follow-up (see "Things to check on the first real device
> test" at the end).

- Target device: Garmin Forerunner 55 (`fr55`). Minimum Connect IQ API level 3.2.0.
- Permissions: `Background`, `SensorHistory`, `Communications`.
- This folder is deliberately **not** part of the pnpm workspace: it has no `package.json`,
  so pnpm's `artifacts/*` glob skips it, and the root `tsc --build` never references it.

## Files

| Path | What it is |
| --- | --- |
| `manifest.xml` | App id, type (`watch-app`), product `fr55`, permissions, min API level |
| `monkey.jungle` | Build file for the SDK |
| `source/WellnessApi.mc` | **All server endpoint paths, header names, storage keys and limits** (one place; the server contract is under review) |
| `source/WellnessSummary.mc` | Reads the last 5 minutes of `SensorHistory` heart rate and builds the summary |
| `source/WellnessSummaryTest.mc` | `(:test)` unit tests for the summary maths (only compiled with `-t`; see §3) |
| `source/WellnessServiceDelegate.mc` | Background service: runs every 5 minutes, sends one summary |
| `source/WellnessController.mc` | Foreground state and the pairing flow |
| `source/MoveWellnessView.mc`, `source/MoveWellnessDelegate.mc` | The single screen and its buttons |
| `source/MoveWellnessApp.mc` | App entry point |
| `resources/properties/properties.xml` | Build-time `ApiBaseUrl` (placeholder) |
| `resources/strings/strings.xml`, `resources/drawables/` | Text and launcher icon |

## 1. Set the server URL (build time)

`resources/properties/properties.xml` holds `ApiBaseUrl`. The committed value is a
placeholder on the reserved `.invalid` domain (`https://api.example.invalid/api`). While it
is in place the app sends **nothing** and shows "Server not set in this build".

Before building, set it locally to the API base **including `/api`**, for example
`https://<your api host>/api`.

A watch linked against one server must be linked again after you install a build with a
different `ApiBaseUrl` (e.g. switching between staging and production). It keeps its old
token, the new server answers its first summary with 401, and the watch shows "Not
linked"; open the app on the watch and pair it again (§5).

**TLS notes.** Web requests leave the watch through the Garmin Connect app on the phone,
and the phone's TLS stack makes the HTTPS connection:

- Use HTTPS. iOS refuses plain HTTP, and Android builds of Garmin Connect may as well.
- The server needs a certificate from a public CA, with the **full chain** served
  (intermediates included). Self-signed or private-CA certificates fail.
- Use TLS 1.2 or newer with a modern cipher suite. Test from the actual pilot phone.
- A TLS or connection failure shows on the watch as "Phone not reachable" (negative
  response code) during pairing, and silently drops the summary in the background.

**Never commit the real URL.** To stop Git from picking up your local edit:

```
git update-index --skip-worktree artifacts/wellness-watch/resources/properties/properties.xml
```

(Undo with `--no-skip-worktree`.)

Caveat: `skip-worktree` only hides your local edit. If someone later changes this file
upstream, `git pull` / `git checkout` will refuse to overwrite it ("Your local changes would
be overwritten"). Then undo the flag, stash or copy your URL, pull, re-apply the URL and set
the flag again. `git status` never shows the file while the flag is set, so remember it is
there.

## 2. Developer key (not in this repo)

Connect IQ apps must be signed with a developer key. **No key is generated or committed
here**, and `.gitignore` in this folder ignores `*.der`, `*.pem` and `developer_key*`.

Generate one yourself, outside the repository, either:

- in VS Code with the Monkey C extension: Command Palette -> "Monkey C: Generate a Developer
  Key", saving it somewhere like `%USERPROFILE%\.garmin\developer_key.der`; or
- with OpenSSL:

  ```
  openssl genrsa -out developer_key.pem 4096
  openssl pkcs8 -topk8 -inform PEM -outform DER -in developer_key.pem -out developer_key.der -nocrypt
  ```

Keep the key safe and reuse it: a sideloaded app can only be updated with the same key.

## 3. Build with the Connect IQ SDK

1. Install the Connect IQ SDK Manager from Garmin's developer site, install a current SDK,
   and download the **Forerunner 55** device in the SDK Manager.
2. Run the unit tests in the simulator. `source/WellnessSummaryTest.mc` holds `(:test)`
   functions for the summary maths (`WellnessSummary.windowStartSec` and
   `WellnessSummary.aggregate`: sample filter, window bounds, rounding, ISO times, the seven
   body fields). From this folder:

   ```
   monkeyc -f monkey.jungle -d fr55 -o bin/MoveWellnessTest.prg -y <path to developer_key.der> -t
   connectiq
   monkeydo bin/MoveWellnessTest.prg fr55 -t
   ```

   (`connectiq` starts the simulator; leave it running.) Expected: all tests PASS. Like the
   rest of this app the tests have **never been run**; if the first SDK build reports
   compile errors, fix those before trusting the results.
3. Build the release app from this folder:

   ```
   monkeyc -f monkey.jungle -d fr55 -o bin/MoveWellness.prg -y <path to developer_key.der> -r
   ```

   or in VS Code: "Monkey C: Build for Device" and pick `fr55`. `-r` makes a release build
   (debug information stripped). The tests are not in it
   either way: `(:test)` code is only compiled with `-t`.
4. Optional: try it in the simulator (`connectiq`, then `monkeydo bin/MoveWellness.prg fr55`).
   The simulator can trigger the background temporal event and fake heart-rate history.

`bin/` and `*.prg` are ignored by Git.

Note: the launcher icon is a 40x40 8-bit RGB PNG (`resources/drawables/launcher_icon.png`).
If the compiler warns that fr55 expects another launcher size, it rescales it; replace the
PNG with one at the reported size if the result looks poor.

## 4. Sideload over USB

1. Connect the Forerunner 55 to the computer with its USB cable. It mounts as a drive
   (`GARMIN`).
2. Copy `bin/MoveWellness.prg` into `GARMIN/APPS/` on the watch.
3. Eject the watch safely and unplug it. "MOVE Wellness" appears in the watch's app list.

The watch must already be paired with the driver's phone in the Garmin Connect app: the
watch has no Wi-Fi or mobile data, so every web request goes through the phone over
Bluetooth.

## 5. Pairing (linking the watch to a driver)

Before pairing, a superadmin must have switched wellness monitoring **on**, and the
driver must have turned on wellness sharing in the E-Jeep Driver app (consent).

1. On the watch, open **MOVE Wellness**. It shows "Not linked" and asks the server for a
   pairing code.
2. The watch shows a **6-character code** (letters and digits without look-alikes). It is
   valid for 10 minutes.
3. In the E-Jeep Driver app: Profile -> Driver wellness -> type the code.
4. Keep the watch app open. Within a few seconds it collects its device token and shows
   **"Sharing"**. The token is stored in `Application.Storage` on the watch.
5. Then **close MOVE Wellness** with the Back button. Summaries are sent by the background
   service while the app is closed. Connect IQ generally does not run background events
   while a watch app is open in the foreground, and the open app only handles pairing, so
   leaving it open during a shift may send nothing. (Unverified on the Forerunner 55; see
   check (c) below.)

If the code expires or the token was already handed out, the watch simply asks for a new
code. If the server answers "not available" (feature switched off) or the phone is not
reachable, the watch retries every minute while the app is open; press START to retry at
once.

**Unlinking:** long-press UP (menu) on the watch and confirm "Unlink this watch?". This
deletes the token from the watch and stops the background service. It does not revoke the
device on the server; that happens when the driver taps "Turn off and delete my wellness
data" in the driver app, or links another watch (only one watch per driver is active).
If the server ever answers **401** to a summary (token revoked, e.g. another watch was
linked or the driver turned sharing off), the watch deletes its token, stops the background
service and shows "Not linked". To link again the driver must **open the app** on the
watch: pairing never runs in the background. A **403** does not unlink (it may come from a
proxy in front of the API); that summary is dropped and the next run tries again.

Tip: enter the code in the driver app promptly. If the watch returns to the watch face,
reopen MOVE Wellness; it keeps the same code while it is still valid in that session, or
asks for a new one.

## 6. What is sent, and when

Once linked, a background service runs **every 5 minutes** (the Connect IQ minimum), even
when the app is closed. Each run:

1. reads the watch's recorded heart-rate history for the **last 5 minutes**, but never
   earlier than the end of the last window the server answered, so windows don't overlap
   (a run with less than 1 minute of new window is skipped);
2. skips readings outside 30-220 bpm (sensor noise; the server rejects summaries outside that range);
3. sends **one summary** and nothing else:

```
POST <ApiBaseUrl>/wellness/summaries
Authorization: Device <device token>
Content-Type: application/json

{ "windowStart": "2026-12-16T01:54:00Z", "windowEnd": "2026-12-16T01:59:00Z",
  "avgBpm": 82.4, "minBpm": 70, "maxBpm": 101, "sampleCount": 60,
  "sentAt": "2026-12-16T01:59:01Z" }
```

- **No raw beat-by-beat or second-by-second data** ever leaves the watch: only average,
  minimum, maximum and the number of readings in the window.
- No location, no step count, no other sensor data.
- If there is no reading in the window, nothing is sent.
- If the phone is out of reach or the request fails, that summary is **dropped**. There is
  no backlog.
- The server decides whether to keep a summary. It keeps it only while the feature is on,
  the driver has consented, and the driver is **online (on shift)** in the driver app;
  otherwise it answers 202 "not stored" and the watch carries on. Kept summaries are
  deleted after 30 days.
- **Idle back-off:** when the server answers 202 with one of these reasons, the watch
  re-registers its background event at **15 minutes**:
  - `disabled`: a superadmin switched wellness monitoring off;
  - `no_consent`: the driver's consent is missing or out of date (e.g. after a new consent
    version);
  - `not_eligible`: the driver is not an e-jeep driver;
  - `offline`: the driver is not on shift.

  It goes back to 5 minutes after the next summary the server stores (201), so sharing
  resumes within about 15 minutes of the switch going back on, the driver agreeing again or
  going online. `implausible` and `duplicate` concern a single summary and keep the
  5-minute interval. The background tries to re-register itself; the app also re-applies
  the stored interval every time it is opened. So while idle a summary still leaves the
  watch every 15 minutes and is discarded by the server; unlink the watch to stop it
  completely.
- The screen's "Last sent" time is the last summary the server actually stored.

During pairing the watch also sends `POST <ApiBaseUrl>/wellness/pairings` (empty JSON body)
and polls `GET <ApiBaseUrl>/wellness/pairings/<id>` with the header `x-poll-secret`.

All endpoint paths are in `source/WellnessApi.mc`.

## Things to check on the first real device test

- `Communications.makeWebRequest` sends the `Authorization` and `x-poll-secret` headers and
  the JSON body through the Garmin Connect phone app unchanged (Android and iOS).
- `SensorHistory.getHeartRateHistory` returns readings for the last 5 minutes on the
  Forerunner 55 outside an activity, and how many (it may record less often than once a
  minute). Measure it with procedure (b) below.
- The background service can write to `Application.Storage` (API 3.2+) on the watch's firmware.
  As a safeguard the background also passes its result to `Background.exit` (the last-sent
  time after a 201, the cleared token after a 401), and the app applies it in
  `onBackgroundData`, so the screen's "Last sent" and "Not linked" stay right even if the
  foreground does not see the background's writes. Check with the app open and with it
  closed: after a 201 "Last sent" updates; after a 401 the screen shows "Not linked".
- The temporal event keeps firing with the app closed, and battery use over a full shift
  (procedures (c) and (d) below).
- `Background.registerForTemporalEvent` (15-minute idle back-off and return to 5 minutes) and
  `Background.deleteTemporalEvent` (after a 401) work when called from the background
  process. If not, the foreground start-up sync applies both the next time the app opens.
- Idle back-off: with the watch linked and the driver online, have a superadmin switch
  wellness monitoring off. Requests from the watch (server log) should go from every 5 to
  every 15 minutes. Switch it back on: after the next stored summary (201) they return to
  every 5 minutes.
- The two-line hints fit the round 208x208 screen.

### Procedures (one Forerunner 55 and the pilot phone)

- [ ] **(a) Pairing end to end.**
  - Fresh install -> the watch shows a 6-character code -> type it in the E-Jeep Driver
    app -> the watch shows **Sharing** within a few seconds.
  - Let a code expire (10 minutes) with the app open: the watch shows a new code.
  - In the driver app tap "Turn off and delete my wellness data": the watch shows **Not
    linked** after its next send (that send gets a 401). Linking a different watch does the
    same to the old one.
- [ ] **(b) Heart-rate sample density.** Outside an activity the watch may store heart-rate
  history only every minute or two. Measure it on the pilot Forerunner 55; the result is
  needed for the open decision on whether a summary should require a minimum number of
  samples (the app currently sends any window with at least one usable reading).
  1. With the driver **online** (summaries are stored only on shift) and not in an
     activity, wear the watch for about an hour with the app closed.
  2. On the dashboard wellness page, read the **Samples** column for each summary, and
     count the gaps in the 5-minute cadence (a window with no reading sends nothing).
  3. Write down the typical, lowest and highest samples per 5-minute window and how many
     windows were missing, and record them with the pilot notes.
  4. Fallback, to see windows that sent nothing: add a temporary
     `Toybox.System.println("hr samples: " + times.size());` (fully qualified, because
     `WellnessSummary.mc` does not import `Toybox.System`) in `WellnessSummary.build` just
     before `aggregate`, build without `-r`, sideload, create an empty file
     `GARMIN/APPS/LOGS/MoveWellness.TXT` (same base name as the `.prg`), wear the watch as
     above and read the file over USB. Remove the `println` before the pilot build.

  If counts are low, raise `TEMPORAL_INTERVAL_SEC` and `SUMMARY_WINDOW_SEC` together, by
  the same amount (for example both to 600), in `source/WellnessApi.mc`, and re-test. Keep
  `SUMMARY_WINDOW_SEC` at most 600 (the server's window limit) and below
  `BACKOFF_INTERVAL_SEC` (900). Raising `SUMMARY_WINDOW_SEC` alone changes nothing: each
  window starts at the end of the last one sent, so its length is set by how often the
  event fires.
- [ ] **(c) Sending with the app closed.** After linking, close the app (Back button) and
  check that summaries keep arriving on the dashboard. Then try once with the app left
  open for 15 minutes, to confirm whether the "close the app" step in §5 is needed.
- [ ] **(d) Battery.** Fully charge the watch, link it, and wear it through one normal shift
  with the app closed. Note the battery percentage at the start and end of the shift, and
  again after the next night (which includes the 15-minute idle back-off). Compare with the
  same watch on a day without MOVE Wellness.
