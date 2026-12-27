# OSRM (road matching and navigation)

Self-hosted [OSRM](https://project-osrm.org/) on OpenStreetMap roads, clipped to
Apayao plus about 15 km around it. Used by the API for:

- `/match`: snapping a trip's GPS trail to roads to measure travelled km (Part 24);
- `/route`: turn-by-turn navigation routes for the Trike Driver app (Part 25), and
  the trip's road for a c-trike fare when Google gives none.

It is free per request and runs on the production VPS as its own compose project
(`move-osrm`), attached to the internal `move-apayao_private` network. Only the API
can reach it, at `http://osrm:5000`; it has no public port.

## First install / monthly refresh (on the VPS)

```sh
cd /opt/move-osrm
./prepare.sh                                    # download, clip, build (a few minutes)
docker compose -f compose.yml up -d --force-recreate
```

Then set `OSRM_URL=http://osrm:5000` for the API service and restart it (needed only
once the API code that uses OSRM is deployed). Put the line in
`deploy/.env.production`, the `env_file` of the `api` service in
`compose.production.yml` (not under its `environment:`, which would override it).

```sh
docker compose --env-file deploy/.env.production -f compose.production.yml up -d api
```

With `OSRM_URL` unset or empty, or OSRM down or slower than 5 s, the API silently
falls back to measuring travelled km from the GPS points alone (source `gps` /
`gps_partial`). Trip completion never waits for OSRM: matching runs after commit.
A c-trike fare then depends on Google alone: when Google gives no road either (its
daily limit, its billing, an outage), nobody can book.

## Check it

```sh
docker exec move-apayao-api-1 wget -qO- \
  'http://osrm:5000/route/v1/driving/121.3438,18.3006;121.3550,18.3100?overview=false'
```

Map data © OpenStreetMap contributors (ODbL). Show the attribution wherever
OSRM-derived routes are displayed.
