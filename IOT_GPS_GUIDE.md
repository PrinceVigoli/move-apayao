# Hardware-neutral IoT GPS guide

The IoT foundation does not depend on a tracker brand. The future device only
needs to send coordinates over HTTPS, or have a small adapter translate its
vendor protocol into the MOVE JSON contract.

## Architecture

```text
GPS tracker or vendor cloud
          |
          | HTTPS JSON (vendor adapter when required)
          v
POST /api/iot/v1/locations
          |
          +-- fleet_vehicles                  latest position
          +-- vehicle_location_points         complete raw history
          +-- driver_location_points          sampled GIS history
          +-- Redis vehicle location channel live passenger tracking
```

The smartphone GPS remains a separate source. It controls driver availability,
nearby-driver matching, and booking dispatch. For an assigned trip, fresh IoT
coordinates are preferred because they represent the physical vehicle; the
smartphone coordinates automatically take over if IoT updates stop.

The tracker never receives a driver email, password, access token, or refresh
token. It gets a revocable per-device token whose SHA-256 hash is stored in
Postgres. Device management is restricted to `developer` and `superadmin`;
provincial administrators cannot use those endpoints.

## When the e-jeepney arrives

Confirm these capabilities before buying or activating a SIM plan:

- Configurable HTTPS endpoint or a documented vendor-cloud webhook/API.
- Latitude, longitude, UTC capture time, and a unique message/event ID.
- Preferably accuracy, speed, heading, battery, and cellular signal.
- TLS support and a way to store an API token securely.
- A moving update interval around 10–15 seconds and a slower idle interval.
- Local buffering and later upload during temporary signal loss.

If the tracker speaks MQTT, TCP, SMS, or a proprietary payload, keep the core
API unchanged. Add a small vendor adapter that validates the vendor message and
then calls the HTTPS endpoint below.

## Provisioning sequence

Run the API, sign in as a developer or superadmin, and keep the returned bearer
access token in `$accessToken` for the examples below.

### 1. Register the vehicle

```powershell
$headers = @{ Authorization = "Bearer $accessToken" }
$vehicle = Invoke-RestMethod -Method Post `
  -Uri "http://localhost:5000/api/iot/vehicles" `
  -Headers $headers `
  -ContentType "application/json" `
  -Body '{"plateNumber":"APY-1001","label":"Pilot E-Jeepney 1","capacity":15}'
```

### 2. Assign an approved driver

Replace the driver ID with the approved driver's UUID.

```powershell
$assignmentBody = @{
  vehicleId = $vehicle.vehicle.id
  driverId = "REPLACE-WITH-DRIVER-UUID"
} | ConvertTo-Json

Invoke-RestMethod -Method Post `
  -Uri "http://localhost:5000/api/iot/assignments" `
  -Headers $headers `
  -ContentType "application/json" `
  -Body $assignmentBody
```

Assignments are historical records. Assigning a new driver closes the old
assignment instead of overwriting it.

### 3. Provision the tracker

```powershell
$deviceBody = @{
  vehicleId = $vehicle.vehicle.id
  label = "Cabin tracker"
  protocol = "https_json_v1"
} | ConvertTo-Json

$provisioned = Invoke-RestMethod -Method Post `
  -Uri "http://localhost:5000/api/iot/devices/provision" `
  -Headers $headers `
  -ContentType "application/json" `
  -Body $deviceBody
```

Save `$provisioned.token` immediately in the tracker or vendor secret vault.
The API stores only its hash and cannot show the raw token again. Provisioning
a replacement tracker automatically revokes the previous tracker for that
vehicle.

## Telemetry contract

Send:

```http
POST /api/iot/v1/locations
X-Device-ID: <provisioned externalId>
Authorization: Device <one-time provisioning token>
Content-Type: application/json
```

```json
{
  "eventId": "fix-20260820-000001",
  "capturedAt": "2026-08-20T08:30:00.000Z",
  "lat": 18.2340899,
  "lon": 121.3670283,
  "accuracyM": 6.5,
  "speedMps": 8.2,
  "headingDegrees": 42,
  "batteryPercent": 93,
  "signalDbm": -81
}
```

Each `eventId` must be unique per device. Repeated events are accepted as
duplicates without creating another history row. By default, buffered
observations up to seven days old are accepted (configure
`IOT_MAX_BACKFILL_AGE_HOURS`); points more than five minutes in the future are
rejected. Delayed observations are retained in history and GIS processing but
cannot replace a newer live position.

## Operational notes

- Use HTTPS in every non-local environment; never expose this endpoint over
  plain HTTP to a real tracker.
- Redis carries live updates but Postgres/PostGIS remains the durable source.
- A GPS unit can record points without cellular signal only if it supports
  local/offline buffering. Those points become visible after connectivity
  returns; no device can provide live server updates while it has no data link.
- Passenger trip tracking prefers the assigned vehicle's IoT channel while it
  is fresh, then falls back to the assigned driver's smartphone channel.
- Revoke a lost/compromised device with
  `PATCH /api/iot/devices/{device-uuid}/revoke`.
- Do not log device tokens, passenger phone numbers, or raw precise location
  payloads in application logs.
- Define a retention policy before a large rollout; raw 10-second telemetry is
  about 8,640 observations per continuously reporting vehicle per day.

## Traccar bridge (e-trike hardware trackers)

Hard-wired trackers (Teltonika class) don't speak the JSON contract above.
[Traccar](https://www.traccar.org/) (self-hosted) receives their protocol and
forwards each position as JSON to the API. Traccar is **not deployed yet**;
the steps below are the rollout plan and need the operator's go-ahead.

1. Register each tracker in the dashboard (Trackers page, under More) or with
   `POST /api/admin/trackers` `{ "vehicleId", "imei", "label?" }`. The 15-digit
   IMEI becomes the device `externalId` with protocol `traccar`. No device
   token is issued: Traccar authenticates with a shared secret instead, and it
   can only post for devices registered with protocol `traccar`.
2. Run Traccar on the VPS and open its Teltonika port (5027/TCP).
3. In Traccar's `traccar.xml`:

   ```xml
   <entry key='forward.enable'>true</entry>
   <entry key='forward.json'>true</entry>
   <entry key='forward.url'>https://<api-host>/api/iot/traccar/positions</entry>
   <entry key='forward.header'>x-traccar-secret: <secret></entry>
   ```

4. Set the same secret as `TRACCAR_FORWARD_SECRET` in the API environment.
   Use at least 24 random characters (for example `openssl rand -hex 24`).
   While it is unset or shorter, the bridge answers 503 "Traccar bridge not
   configured", and a short secret logs a warning at startup.
5. Configure every tracker to report at least every **10 minutes while
   parked** (Teltonika: "Min period" on stop ≤ 600 s). Otherwise the
   30-minute "tracker silent" alert fires on parked e-trikes.

> **Never reset or recreate the Traccar database once trackers are live.**
> Each forwarded position is stored under `eventId = "traccar-" + position.id`,
> which is unique per tracker. A fresh Traccar database restarts position ids
> at 1. Every new position then collides with an old one, is answered
> `duplicate: true`, and is **silently dropped**: no history and no live
> position.
>
> To avoid this:
> - Back up Traccar's database and restore it on reinstall or migration,
>   rather than starting empty.
> - If a reset is unavoidable, first raise the new database's position id
>   counter above the old maximum. Check the old maximum in MOVE with
>   `select max(substring(event_id from 9)::bigint) from vehicle_location_points where event_id like 'traccar-%'`.
>   Then use `ALTER SEQUENCE ... RESTART WITH` (PostgreSQL),
>   `ALTER TABLE tc_positions AUTO_INCREMENT = ...` (MySQL) or
>   `ALTER TABLE tc_positions ALTER COLUMN id RESTART WITH ...` (H2).
> - Alternatively, deactivate the affected trackers and register them again.
>   A new device row has its own event ids, but it loses the link to the old
>   history.

Bridge behaviour (`POST /api/iot/traccar/positions`):

- Wrong or missing `x-traccar-secret`: 401.
- Unknown, inactive or non-Traccar tracker (protocol other than `traccar`):
  202 `{ accepted: false, reason: "unknown_device" }`. The 202 stops Traccar
  retrying forever. This is logged at warn, at most once per IMEI every
  10 minutes.
- Fix time outside the backfill window: 202
  `{ accepted: false, reason: "out_of_window" }`. The tracker still counts as
  seen, but its voltage and battery are not used.
- `valid: false` or 0/0 coordinates: health only (last seen, voltage,
  battery), no location stored.
- Valid positions go through the same storage, live update and GIS path as
  `/iot/v1/locations`. Speed is converted from knots, `accuracy: 0` is
  treated as unknown, and `batteryLevel` becomes `batteryPercent`.
- Voltage and battery are applied in fix-time order, with the fix time capped
  at the server's "now". A packet without a value never clears the stored one.

Alerts (`tracker_alerts`, swept every 5 minutes, one open alert per device
and kind):

- **Silent** (e-trike Traccar trackers only, protocol `traccar`): an active
  tracker last seen 30 minutes ago or more, or never seen and registered 30
  or more minutes ago. It closes as soon as a position arrives. `https_json_v1`
  devices never raise it.
- **Power cut:** external supply (`attributes.power`) below 9.0 V. Closed
  only at 9.5 V or above, so a supply hovering near 9 V doesn't flap. Late,
  buffered positions never overwrite a newer voltage reading.
- Deactivating or replacing a tracker closes its open alerts.
- Acknowledging an open alert (`POST /api/admin/tracker-alerts/{id}/acknowledge`)
  doesn't close it; it stays open until the condition clears. Acknowledging a
  closed alert returns 409.
