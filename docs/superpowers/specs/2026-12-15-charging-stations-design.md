# Charging stations (drivers only)

Date: 2026-12-15. Status: approved by user ("Drivers only").

## Why
E-jeep and e-trike drivers need to know where they can charge. The LGU/DOST team
manages the list; passengers do not see it.

## Goals
- Admins manage charging stations on the dashboard: add, edit and switch off.
  Stations are never deleted, so history stays.
- Drivers see the active stations that serve their vehicle class, nearest first,
  on a map and a list, with a "Directions" button that opens Google Maps.

## Non-goals
- Passenger app: no stations.
- Live charger availability, booking a charging slot, payments.
- Battery-low alerts. These come later, once the hardware trackers report
  battery level.

## Data: `charging_stations`
- id, name, `position` (PostGIS point, the same convention as other GIS tables)
- `serves`: one or more of ejeep / etrike / ctrike
- connector or charger type (free text), number of spots (int, optional)
- opening hours (free text), contact name and phone (optional), notes
- is_active, created_at, updated_at, plus an audit row on every change

## API
- Admin: list all, create, update (including switching it off).
- Driver: `GET /drivers/charging-stations?lat&lon` returns the active stations
  for the driver's service class, with distance in km, sorted nearest first.
  Without lat and lon the list is sorted by name.

## Apps
- Dashboard: a "Charging stations" page with a table and an add/edit dialog. The
  location is set by typing lat/lon or clicking a map. Coordinates are checked
  against the Apayao area so a swapped lat/lon is caught.
- Driver app: a "Charging" screen with a map and a list. Today's single driver
  app filters by the driver's class, and after the split each driver app gets
  the same screen.
- Offline: the last list is kept on the phone, so stations still show without
  signal (fits the offline work).

## Open
- The station list (names, coordinates, which vehicles) comes from the user and
  is entered through the dashboard.
