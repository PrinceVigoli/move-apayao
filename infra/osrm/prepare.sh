#!/usr/bin/env bash
# Builds the OSRM road graph for Apayao (+ ~15 km buffer) from OpenStreetMap.
# Run on the VPS from /opt/move-osrm. Safe to re-run (monthly refresh): it
# builds into data.new/ and swaps only after every step succeeds.
set -euo pipefail

OSRM_IMAGE="${OSRM_IMAGE:-ghcr.io/project-osrm/osrm-backend:v6.0.0}"
PBF_URL="https://download.geofabrik.de/asia/philippines-latest.osm.pbf"
# Apayao bounding box plus about 15 km on each side: minLon,minLat,maxLon,maxLat
BBOX="120.70,17.50,121.80,18.70"

cd "$(dirname "$0")"
mkdir -p downloads data.new
rm -f data.new/*

echo "Downloading Philippines OSM extract..."
curl -fL --retry 3 -o downloads/philippines-latest.osm.pbf.part "$PBF_URL"
mv downloads/philippines-latest.osm.pbf.part downloads/philippines-latest.osm.pbf

echo "Clipping to Apayao ($BBOX)..."
docker run --rm -v "$PWD:/w" debian:bookworm-slim sh -c \
  "apt-get update -qq && apt-get install -y -qq osmium-tool >/dev/null && \
   osmium extract --overwrite -b $BBOX -s smart /w/downloads/philippines-latest.osm.pbf -o /w/data.new/apayao.osm.pbf"

echo "Building road graph (car profile, MLD)..."
docker run --rm -v "$PWD/data.new:/data" "$OSRM_IMAGE" osrm-extract -p /opt/car.lua /data/apayao.osm.pbf
docker run --rm -v "$PWD/data.new:/data" "$OSRM_IMAGE" osrm-partition /data/apayao.osrm
docker run --rm -v "$PWD/data.new:/data" "$OSRM_IMAGE" osrm-customize /data/apayao.osrm

echo "Swapping in the new graph..."
rm -rf data.old
[ -d data ] && mv data data.old
mv data.new data
echo "Done. Restart with: docker compose -p move-osrm -f compose.yml up -d --force-recreate"
