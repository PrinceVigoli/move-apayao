# Q17b: municipal admins see their own town's past SOS on the Incidents page

Owner decision (binding): "Yes, own town".

## What changed

Server (artifacts/api-server)
- `src/lib/incident-access.ts` (new, pure): `incidentVisibilityFor(user)` returns `all` (admin, superadmin), `town_sos` (municipal admin with a valid town, scope from `scopeFor`, i.e. from the account), `none` (municipal admin without a valid town, fail closed) or `own` (everyone else). `townSosTypeMatches(type)` is true only for no type or `sos`.
- `src/lib/incidents-read-db.ts` (new): `listTownSos(scope, limit, offset)` and `townSosById(scope, id)`. They select `incident_reports` with `type = 'sos'` LEFT JOIN `driver_profiles` and use the same `driverScopeCondition(scope, driver_profiles.municipality)` the SOS routes use (lib/sos-db.ts `adminQuery`). A NULL town, another town, a missing profile and every non-SOS type fall out.
- `src/routes/incidents.ts`: `GET /incidents` and `GET /incidents/:id` are now `listIncidentsHandler(deps)` and `getIncidentHandler(deps)` (injectable reads, like `reportHandler`).
  - Province and ordinary users behave exactly as before (province all; users own reports, 403 on someone else's detail).
  - Municipal admin: list is in-town SOS, newest first, same limit/offset/cap. Any other valid `type` gives `{ reports: [], limit, offset }` without reading rows. Unknown type is still 400 (so `type=crash`, which is not a real type, is a 400 as before; every real non-SOS type is an empty list).
  - Detail: in-town SOS gives 200; anything else (other town, no-town driver, non-SOS, missing, own report) gives 404, never 403.
  - Each successful list or detail view calls the existing `auditMunicipalView` (list name `incidents`, added to its union in routes/drivers.ts; same 10 minute throttle per admin and list). A 404 detail is not audited, same as the SOS detail route.
  - `PATCH /incidents/:id` untouched: still `requireRole("admin")`, so a municipal admin gets 403.
- OpenAPI: descriptions only for `listIncidents` and `getIncident`; codegen run (api-client-react and api-zod generated files gain 2 comment lines each).

Dashboard (artifacts/dashboard)
- `src/lib/admin-access.ts`: `/incidents` added to `MUNICIPAL_PATHS` between `/fleet` and `/sos` (provincial nav order), so nav and `canOpenPath` allow it (`/incidents?type=sos` yes, `/incidents/5` no).
- `src/App.tsx`: `Route /incidents` in the municipal `Switch`.
- `src/lib/incidents-view.ts` (new, pure): `incidentsViewFor(role, chosenType)`. A municipal admin gets type forced to `sos`, no type filter, no status controls, "SOS history" copy; others unchanged.
- `src/pages/incidents.tsx`: uses the view (forced type in the query, type filter hidden, status select not rendered; SOS rows keep the "Open SOS" link to `/sos/:id`).

## Decisions
1. Own reports: NOT kept for a municipal admin. Rule is SOS in town only; a report they raised themselves is never shown (documented in incident-access.ts, OpenAPI and tests).
2. Municipal admin with no valid town: empty list / 404 (fail closed), not their own reports.
3. Non-SOS `type` filter: 200 with an empty list (not 400/403), because the type is valid but outside their view. Unknown type stays 400.
4. Audit uses a new list name `incidents` instead of reusing `sos`, so SOS-feed polling does not suppress the incident-list audit row through the 10 minute throttle.
5. Detail is audited on success only.
6. Scope never comes from the request: the town is read from the authenticated account; query params (`municipality`, `scope`, `reporterId`, array `type`, ...) are ignored or 400.

## Tests
- `src/routes/incidents.test.ts` (14 new): visibility matrix; municipal list only in-town SOS (out-of-town, no-town, non-SOS excluded); audit; `type=sos` same list and every real non-SOS type empty with no row read; unknown types 400; pagination and cap; widening query params; invalid-town admin reads nothing; own reports not widening; province unchanged and unaudited; ordinary users own only; detail 200 / 404 (never 403) / unaudited; province and user detail unchanged; PATCH `requireRole("admin")` still 403 for a municipal admin.
- `src/lib/incidents-read.db.test.ts` (new, skipped without TEST_DATABASE_URL, typechecks): real SQL against Postgres covering in-town, other town, no town, no profile, non-SOS, own report, pagination, widening params, no-town admin, PATCH 403, audit row count, province, passenger.
- Dashboard: `admin-access.test.ts` updated (nav order, allow matrix, `/incidents` and `/incidents?type=sos` now allowed for municipal, `/incidents/5` not, developer not); `incidents-view.test.ts` (3 new) for page gating.

## Commands and output
- `cd artifacts/api-server && npx tsc -p tsconfig.json --noEmit`: exit 0.
- `npm test` (api-server): tests 873, pass 749, fail 0, skipped 124 (baseline 735 pass; +14).
- `cd lib/api-spec && pnpm run codegen`: orval ok, `tsc --build` (typecheck:libs) ok.
- `cd artifacts/dashboard && npx tsc -p tsconfig.json --noEmit`: exit 0.
- `npm test` (dashboard): tests 197, pass 197, fail 0 (baseline 194; +3 new, existing ones updated).
- `npx vite build --config vite.config.ts`: built in 10.99s.

## Concerns
- The DB test could not be run here (no TEST_DATABASE_URL); it only typechecks.
- The "SOS history" link on the SOS alerts page now works for a municipal admin too (it links to `/incidents?type=sos`).
- Pre-existing untracked `docs/superpowers/2026-12-17-driver-app-split-rulings.md` left out of the commit.
