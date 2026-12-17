# MOVE Wellness (Garmin Connect IQ watch app)

Optional heart-rate sharing for MOVE Apayao **e-jeep drivers** who have opted in from the
MOVE E-Jeep Driver app (Profile -> Driver wellness). Monitoring only: the watch never
shows alerts, prompts or verdicts, and never vibrates.

> **Status: untested.** The Connect IQ SDK was not installed on the machine this was
> written on (`monkeyc` is not on PATH), so this project has **never been compiled, run in
> the simulator, or run on a watch**. Treat the first build as a review step: expect to
> fix compiler warnings or errors. Device testing on the pilot Forerunner 55 is a follow-up.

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
`https://<your api host>/api`. Use HTTPS (the Garmin Connect phone app may refuse plain HTTP).

**Never commit the real URL.** To stop Git from picking up your local edit:

```
git update-index --skip-worktree artifacts/wellness-watch/resources/properties/properties.xml
```

(Undo with `--no-skip-worktree`.)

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
2. Build from this folder:

   ```
   monkeyc -f monkey.jungle -d fr55 -o bin/MoveWellness.prg -y <path to developer_key.der>
   ```

   or in VS Code: "Monkey C: Build for Device" and pick `fr55`.
3. Optional: try it in the simulator (`connectiq`, then `monkeydo bin/MoveWellness.prg fr55`).
   The simulator can trigger the background temporal event and fake heart-rate history.

`bin/` and `*.prg` are ignored by Git.

Note: the launcher icon is an SVG (`resources/drawables/launcher_icon.svg`). If your SDK
version rejects SVG bitmaps or warns about the size, export it to a PNG at the launcher
icon size the compiler reports and change `drawables.xml` to point at the PNG.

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

If the code expires or the token was already handed out, the watch simply asks for a new
code. If the server answers "not available" (feature switched off) or the phone is not
reachable, the watch retries every minute while the app is open; press START to retry at
once.

**Unlinking:** long-press UP (menu) on the watch and confirm "Unlink this watch?". This
deletes the token from the watch and stops the background service. It does not revoke the
device on the server; that happens when the driver taps "Turn off and delete my wellness
data" in the driver app, or links another watch (only one watch per driver is active).
If the server ever answers **401 or 403** to a summary, the watch deletes its token by
itself and shows "Not linked".

## 6. What is sent, and when

Once linked, a background service runs **every 5 minutes** (the Connect IQ minimum), even
when the app is closed. Each run:

1. reads the watch's recorded heart-rate history for the **last 5 minutes**;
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
- The screen's "Last sent" time is the last summary the server actually stored.

During pairing the watch also sends `POST <ApiBaseUrl>/wellness/pairings` (empty JSON body)
and polls `GET <ApiBaseUrl>/wellness/pairings/<id>` with the header `x-poll-secret`.

All endpoint paths are in `source/WellnessApi.mc`.

## Things to check on the first real device test

- `Communications.makeWebRequest` sends the `Authorization` and `x-poll-secret` headers and
  the JSON body through the Garmin Connect phone app unchanged (Android and iOS).
- `SensorHistory.getHeartRateHistory` returns readings for the last 5 minutes on the
  Forerunner 55 outside an activity, and how many (it may record less often than once a minute).
- The background service can write to `Application.Storage` (API 3.2+) on the watch's firmware.
- The temporal event keeps firing with the app closed, and battery use over a full shift.
