-- Data-only: no schema change. Replaces the untouched 0016 seed set (fuel
-- emission factors only) with published default factors, so the environmental
-- impact estimate shows numbers before DOST or the LGU supply their own.
-- The row is updated only while it is still exactly the 0016 seed: same
-- effective_from, no author (created_by IS NULL) and the original factors.
-- An admin-entered set, or an edited seed row, never matches, so it is never
-- touched. Re-running is a no-op: once updated, factors no longer equal the
-- old seed.
UPDATE "environmental_factor_sets"
SET
	"factors" = '{"classes":{"ejeep":{"kwhPerKm":0.296,"baselineFuel":"diesel","baselineLitresPerKm":0.1282},"ctrike":{"kwhPerKm":0.0875,"baselineFuel":"gasoline","baselineLitresPerKm":0.0427},"etrike":{"kwhPerKm":0.0875,"baselineFuel":"gasoline","baselineLitresPerKm":0.0427}},"fuelEmissionKgPerLitre":{"gasoline":2.31,"diesel":2.68},"gridEmissionKgPerKwh":0.8173}'::jsonb,
	"source_note" = 'Published defaults, not measured for this project; replace with DOST, LGU or supplier figures when available. Grid 0.8173 kg CO2/kWh: DOE 2019-2021 national grid combined margin (Philippine Energy Plan 2023-2050); DOE''s newer 2022-2024 value of 0.7582 is to be confirmed. E-trike and C-trike (converted) 0.0875 kWh/km: ADB e-trike project (7 kWh per 80 km); C-trike uses the E-trike figure, as no published figure exists for converted trikes. Trike baseline: gasoline tricycle at 23.4 km/L = 0.0427 L/km (Tuguegarao City two-stroke tricycle study). E-jeep 0.296 kWh/km (Mercado and Quiros 2018). E-jeep baseline: diesel jeepney at 7.8 km/L = 0.1282 L/km (Clean Air Asia jeepney cost-benefit study, long routes; conservative). Fuel 2.31 kg CO2/L gasoline and 2.68 kg CO2/L diesel (IPCC-based).'
WHERE "effective_from" = '2020-01-01'
	AND "created_by" IS NULL
	AND "factors" = '{"classes":{"ejeep":{"kwhPerKm":null,"baselineFuel":null,"baselineLitresPerKm":null},"ctrike":{"kwhPerKm":null,"baselineFuel":null,"baselineLitresPerKm":null},"etrike":{"kwhPerKm":null,"baselineFuel":null,"baselineLitresPerKm":null}},"fuelEmissionKgPerLitre":{"gasoline":2.31,"diesel":2.68},"gridEmissionKgPerKwh":null}'::jsonb;
