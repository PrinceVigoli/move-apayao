# MOVE Apayao VPS hosting guide

This deploys the landing site, admin dashboard, protected documentation, API,
GIS service, PostGIS, Redis, and automatic HTTPS. Use Ubuntu 24.04 LTS with at
least 2 vCPU, 4 GB RAM, 60 GB SSD, and a separate backup destination.

## 1. DNS and firewall

Create DNS A records for the four hostnames in `deploy/.env.production` and
point them to the VPS public IP. Allow inbound SSH, TCP 80, TCP 443, and UDP
443. PostgreSQL, Redis, API, and GIS are intentionally not published directly.

## 2. Install Docker

Install Docker Engine from Docker's official Ubuntu repository and install the
Compose plugin. Add the deployment user to the `docker` group, reconnect, then
confirm:

```bash
docker version
docker compose version
```

Do not run the application as the root login. Create a dedicated deployment
user with SSH-key authentication and disable password SSH after confirming the
key works.

## 3. Upload the repository

Clone the private repository into `/opt/move-apayao` and check out the reviewed
release commit. Do not upload local `.env.local`, Firebase JSON, JKS files, or
downloaded service-account keys.

```bash
sudo mkdir -p /opt/move-apayao
sudo chown "$USER":"$USER" /opt/move-apayao
git clone YOUR_PRIVATE_REPOSITORY_URL /opt/move-apayao
cd /opt/move-apayao
```

## 4. Configure secrets

```bash
cp deploy/.env.production.example deploy/.env.production
chmod 600 deploy/.env.production
```

Replace every example value. Generate independent random values for the
database, Redis, JWT, and GIS token. Do not reuse an Android/browser Maps key
on the server. Ensure `DATABASE_URL` and `REDIS_URL` contain URL-encoded forms
of their passwords.

Road-snapped travelled distance uses the self-hosted OSRM in `infra/osrm/` (its
own compose project on the private network). Once it is running, set
`OSRM_URL=http://osrm:5000` in `deploy/.env.production`; compose passes it to the
API. Leave it unset and the API measures travelled km from GPS points only, and
nobody can book a c-trike while Google gives no road (its daily limit, its
billing, an outage).

## 5. Build and start private dependencies

```bash
docker compose --env-file deploy/.env.production -f compose.production.yml build
docker compose --env-file deploy/.env.production -f compose.production.yml up -d db redis
docker compose --env-file deploy/.env.production -f compose.production.yml ps
```

## 6. Apply database migrations

Back up before every later migration. For the initial empty database:

```bash
docker compose --env-file deploy/.env.production -f compose.production.yml --profile tools run --rm migrate
```

Never use `drizzle-kit push` against production. Production changes must be
reviewed migrations committed under `lib/db/drizzle`.

## 7. Start the application

```bash
docker compose --env-file deploy/.env.production -f compose.production.yml up -d
docker compose --env-file deploy/.env.production -f compose.production.yml ps
docker compose --env-file deploy/.env.production -f compose.production.yml logs --tail=100 api gis caddy
```

Caddy requests and renews TLS certificates automatically after DNS resolves and
ports 80/443 are reachable.

## 8. Verify before installing APKs

```bash
curl -fsS "https://YOUR_API_DOMAIN/api/livez"
curl -fsS "https://YOUR_API_DOMAIN/api/healthz"
```

Then test landing, dashboard login, documentation login, password email,
driver approval, one complete booking, driver GPS, IoT fallback, incident
reporting, audit logs, and analytics. Keep the pilot private until all checks
pass.

## 9. Back up PostGIS

Create an encrypted off-server backup at least daily. A manual logical backup:

```bash
mkdir -p backups
docker compose --env-file deploy/.env.production -f compose.production.yml exec -T db \
  pg_dump -U move_apayao -d move_apayao -Fc > "backups/move_apayao-$(date +%F-%H%M).dump"
```

Test restoration into a separate database before the pilot. A backup that has
never been restored is not yet a verified backup.

## 10. Deploy an update

```bash
git rev-parse --short HEAD
git pull --ff-only
docker compose --env-file deploy/.env.production -f compose.production.yml --profile tools build
docker compose --env-file deploy/.env.production -f compose.production.yml stop api
docker compose --env-file deploy/.env.production -f compose.production.yml --profile tools run --rm migrate
docker compose --env-file deploy/.env.production -f compose.production.yml up -d
docker compose --env-file deploy/.env.production -f compose.production.yml ps
```

Write down what the first command prints: it is the version that runs now, and
you need it to go back. `--profile tools` belongs in the build line too. Without
it `migrate` is not built again: it then runs with the old migrations, reports no
error, and the new version starts on a database that is not ready for it.

Back up first (section 9). The apps cannot reach the server between `stop api`
and `up -d`, so do it at a quiet time and run the commands one after the other.
Not in the minutes after somebody cancelled, ended or switched something on the
page E-jeep: messages that are still on their way to the phones would be lost.
The API is stopped because a ride offer made during the migration can end in a
deadlock with it. If `migrate` says `deadlock detected`, nothing was changed:
run the same `migrate` command again before `up -d`.

Nobody has to load the dashboard again after an update. A page that is open takes
the new version by itself when somebody opens another page in it, or comes back to
it after a minute or more. Only a computer that shows the same page day and night,
with a screen that never goes dark, needs F5 once after an update. It waits while
somebody types, while a window is open and while there is an SOS (one that somebody
took more than two hours ago no longer counts, but words that somebody wrote to
close it and did not send keep the page for four days). In Firefox and Safari a
page that somebody clicked keeps its version until it is opened again: there a new
page makes no sound before the next click. So use Chrome or Edge on the computers
that must ring for an SOS. A page from before this was built (January 2027) needs
the new version once by hand (F5).

After the update to release 2, open Office phone in the dashboard and type the
MOVE office number. All numbers start empty, and without one the new driver apps
show no "Call the office" button.

Then open E-jeep in the dashboard and press "Open" beside "Stops and road". Click
"Use the saved loop road", check the line on the map, and click "Yes, this is the
road" for each direction. Until then passengers can only choose an e-jeep stop,
not a spot on the road. An e-trike route without a road line needs its stops saved
once: move one pin a little and click "Save changes" (the button stays grey
without a change). That makes its road line.

Since `0034_places` and `0035_first_places` passengers search our own list of
places first. Open Places in the dashboard and search for "hidden": four places
wait there. Ask somebody who knows them, then switch on the ones that are right.
Pudtol Public Market, Dagupan Gym and Apayao State College are not in the list
yet: add them by tapping the map, and copy nothing from Google.

After the update with `0036_sos_upgrade` do five things, so that an SOS is heard:

- Set `SMTP_DAILY_LIMIT` in `deploy/.env.production` to the number of emails the
  mail account may send in a day (300 when it is not set). The last 100 are kept
  for an SOS, or half of them when the account sends fewer than 200; a few of
  these can still go to links for a new password of office accounts. Then run
  `docker compose --env-file deploy/.env.production -f compose.production.yml up -d api`:
  a restart does not read the file again.
- Open SOS in the dashboard and press "Send me a test". The email must arrive.
- Open Office phone. In the card "Police, rescue team and hospital" type the
  numbers of each town. Call each number first.
- Ask every office to load the page once again (F5), to open SOS and to press
  "Test the alarm": the computer must ring. A page that was open before the update
  still has the old alarm.
- On each computer that must ring, keep the page and the computer awake. Chrome:
  Settings, Performance, "Always keep these sites active", add the address of the
  dashboard (Edge: "Never put these sites to sleep"). Windows: Settings, System,
  Power, never sleep while plugged in. Turn the sound of the computer on.

When the new server starts, each SOS of the last 12 hours that is still open brings
the offices one email: the version before sent none.

After the permanent HTTPS API passes staging tests, set `EXPO_PUBLIC_API_URL`
in both EAS projects and rebuild passenger and driver Android apps. Production
build guards intentionally reject localhost and ngrok URLs.

### Go back from the e-jeep update

Leave the database as it is: `0037_ejeep_office` only adds five empty columns, and
the older version does not use them. It shows a trip that ended on the way as
completed.

The older dashboard has no switch for the e-jeep. Is the e-jeep switched off, and
should it run again? Then open E-jeep in the dashboard and press "Switch on"
before you go back. The coming trips that the switch cancelled come back too.

Then copy this guide. The next step also puts back the old guide, and that one does
not have these steps. Read the copy, `~/ejeep-guide.md`:

```bash
cp HOSTING_GUIDE.md ~/ejeep-guide.md
```

`OLD_COMMIT` is the version you wrote down before this update:

```bash
git checkout OLD_COMMIT
docker compose --env-file deploy/.env.production -f compose.production.yml build api dashboard
docker compose --env-file deploy/.env.production -f compose.production.yml up -d --no-deps api dashboard
```

Is the e-jeep still switched off now, although it should run? This command switches
it on without the page. It must print `UPDATE 1`:

```bash
docker compose --env-file deploy/.env.production -f compose.production.yml exec -T db \
  psql -U move_apayao -d move_apayao -c "UPDATE fixed_loop_services SET enabled = true WHERE key = 'pudtol-luna';"
```

The switch also cancelled the trips of today and of up to six more days. They stay
cancelled, and nobody can book them. This command brings back the ones that are
still to come, and prints how many they are. People must book again, and they get
no message:

```bash
docker compose --env-file deploy/.env.production -f compose.production.yml exec -T db \
  psql -U move_apayao -d move_apayao -c "UPDATE fixed_loop_runs SET status = 'scheduled', ended_at = NULL, cancel_reason_code = NULL, cancelled_by = NULL WHERE status = 'cancelled' AND cancelled_by = 'switch' AND departure_at > now();"
```

Before the next update run `git checkout main`; `git pull` needs it.

### Go back from the SOS update to our own list of places

Leave the database as it is: `0036_sos_upgrade` only adds the table
`emergency_phones` and two empty columns, and the older version does not use them.
What the offices wrote is kept.

First copy this guide. The next step also puts back the old guide, and that one
does not have these steps. Read the copy, `~/sos-guide.md`:

```bash
cp HOSTING_GUIDE.md ~/sos-guide.md
```

`OLD_COMMIT` is the version you wrote down before this update:

```bash
git checkout OLD_COMMIT
```

Is an app with the newer Privacy Notice out already? Then keep the newer dates of
the texts. With the older ones the server refuses the agreement of everybody who
has that app, and they cannot get past the page about the new texts:

```bash
git show main:lib/legal-content/src/versions.ts > lib/legal-content/src/versions.ts
```

Then build and start. The website stays as it is: it shows the texts that people
agreed to.

```bash
docker compose --env-file deploy/.env.production -f compose.production.yml build api dashboard
docker compose --env-file deploy/.env.production -f compose.production.yml up -d --no-deps api dashboard
```

Before the next update run `git restore lib/legal-content/src/versions.ts`, then
`git checkout main`; `git pull` needs it.

### Go back from our own list of places to release 2

Leave the database as it is: `0034_places` and `0035_first_places` only add the
table `places`, and release 2 does not use it. `OLD_COMMIT` is the version you
wrote down before this update. It must be built again: the names of the images
are always the same, and without `build` the new version starts again.

```bash
git checkout OLD_COMMIT
docker compose --env-file deploy/.env.production -f compose.production.yml build api dashboard landing
docker compose --env-file deploy/.env.production -f compose.production.yml up -d --no-deps api dashboard landing
```

Before the next update run `git checkout main`; `git pull` needs it.

### Go back from release 2 to the version before it

Release 2 is the version with the migrations `0032_release2` and
`0033_office_phones`. Leave the database as it is: they only add to it, and the
old version does not use the new tables and columns. Two things must be put right
for the rides that are open at that moment. Keep this order.

First copy this guide. Step 1 also puts back the old guide, and that one does not
have these steps. From step 1 on, read the copy, `~/release2-guide.md`:

```bash
cp HOSTING_GUIDE.md ~/release2-guide.md
```

1. Build the old version while the new one still runs. `OLD_COMMIT` is the version
   you wrote down before the update to release 2, not a later one:

   ```bash
   git checkout OLD_COMMIT
   ```

   Now open `lib/legal-content/src/versions.ts` and set both dates to those of the
   newest app that is out (`2026-12-24` for release 2). With older dates the server
   refuses the agreement of everybody who has the new apps, and they cannot get past
   the page about the new terms. Then build the server and the dashboard. The website stays
   as it is: it shows the texts that people agreed to. Only its link "Our list"
   leads nowhere until the new server runs again.

   ```bash
   docker compose --env-file deploy/.env.production -f compose.production.yml build api dashboard
   ```

2. Stop the new API and give the open rides a pickup code. Release 2 has no
   pickup codes, but the old version does not start a ride without one. The
   passenger's app then shows 0000. Without this step the rides that were booked
   on release 2 and have not started can only be cancelled.

   ```bash
   docker compose --env-file deploy/.env.production -f compose.production.yml stop api
   docker compose --env-file deploy/.env.production -f compose.production.yml exec -T db \
     psql -U move_apayao -d move_apayao -c "UPDATE trips SET pickup_code = '0000' WHERE pickup_code IS NULL AND status IN ('requested','matched','accepted','arrived');"
   ```

3. Start the old version, and right after that take the drivers' fares off the
   rides that nobody has accepted yet. Otherwise the next driver gets the fare
   that was worked out for the road of the driver before.

   ```bash
   docker compose --env-file deploy/.env.production -f compose.production.yml up -d --no-deps api dashboard
   docker compose --env-file deploy/.env.production -f compose.production.yml exec -T db \
     psql -U move_apayao -d move_apayao -c "UPDATE trips SET fare_amount = coalesce(estimated_fare_amount, fare_amount), pickup_leg_km = NULL, pickup_leg_source = NULL WHERE status IN ('requested','matched');"
   ```

To go to release 2 again later, run `git restore lib/legal-content/src/versions.ts`,
then `git checkout main`, and then the normal update steps. `migrate` then has
nothing to do.
