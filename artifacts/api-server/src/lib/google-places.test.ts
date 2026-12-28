import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { findPlace, PlacesError, searchPlaces } from "./google-places";

const REAL_FETCH = globalThis.fetch;
const AREA = ["PILOT_SERVICE_AREA_ENABLED", "PILOT_SERVICE_AREA_CENTER_LAT", "PILOT_SERVICE_AREA_CENTER_LON", "PILOT_SERVICE_AREA_RADIUS_KM"] as const;
/** As the app makes it, see newPlacesSessionToken in artifacts/mobile/lib/places.ts. */
const TOKEN = "1798361530610-k3j9x0q2m7d";
let saved: (string | undefined)[] = [];

beforeEach(() => {
  saved = AREA.map((name) => process.env[name]);
  AREA.forEach((name) => delete process.env[name]);
});
afterEach(() => {
  globalThis.fetch = REAL_FETCH;
  AREA.forEach((name, i) => {
    if (saved[i] === undefined) delete process.env[name];
    else process.env[name] = saved[i];
  });
});

interface Asked { url: string; method: string; headers: Headers; body: any }

/** Google answers this; what we asked is kept. */
function google(answer: unknown, status = 200): Asked[] {
  const asked: Asked[] = [];
  globalThis.fetch = (async (url: string | URL, init: RequestInit = {}) => {
    asked.push({ url: String(url), method: init.method ?? "GET", headers: new Headers(init.headers), body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(typeof answer === "string" ? answer : JSON.stringify(answer), { status });
  }) as typeof fetch;
  return asked;
}

const suggestion = (placeId: string, main: string, second?: string) => ({
  placePrediction: { placeId, structuredFormat: { mainText: { text: main }, ...(second ? { secondaryText: { text: second } } : {}) } },
});

test("a search asks Google's new service, in the service area only, and its rows name Google Maps", async () => {
  const asked = google({ suggestions: [suggestion("p1", "Pudtol Municipal Hall", "Pudtol, Apayao, Philippines")] });
  const found = await searchPlaces("KEY", "municipal hall", TOKEN);

  assert.deepEqual(found, [{ placeId: "p1~Pudtol Municipal Hall", primary: "Pudtol Municipal Hall", secondary: "Google Maps · Pudtol, Apayao, Philippines" }]);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.url, "https://places.googleapis.com/v1/places:autocomplete");
  assert.equal(asked[0]!.method, "POST");
  assert.equal(asked[0]!.headers.get("x-goog-api-key"), "KEY");
  assert.deepEqual(asked[0]!.body, {
    input: "municipal hall",
    includedRegionCodes: ["ph"],
    languageCode: "en",
    regionCode: "ph",
    sessionToken: TOKEN,
    locationRestriction: { circle: { center: { latitude: 18.283, longitude: 121.372 }, radius: 20_000 } },
  });
});

test("another service area is searched instead, never more than the 50 km Google allows", async () => {
  process.env.PILOT_SERVICE_AREA_CENTER_LAT = "17.5";
  process.env.PILOT_SERVICE_AREA_CENTER_LON = "121.1";
  process.env.PILOT_SERVICE_AREA_RADIUS_KM = "80";
  const asked = google({});
  await searchPlaces("KEY", "market", undefined);
  assert.deepEqual(asked[0]!.body.locationRestriction, { circle: { center: { latitude: 17.5, longitude: 121.1 }, radius: 50_000 } });
  assert.equal(asked[0]!.body.locationBias, undefined);
});

test("without a service area the province is only preferred", async () => {
  process.env.PILOT_SERVICE_AREA_ENABLED = "false";
  const asked = google({});
  await searchPlaces("KEY", "market", undefined);
  assert.equal(asked[0]!.body.locationRestriction, undefined);
  assert.deepEqual(asked[0]!.body.locationBias, { circle: { center: { latitude: 18.0187, longitude: 121.1699 }, radius: 50_000 } });
});

test("nothing found is an empty list, not an error", async () => {
  google({});
  assert.deepEqual(await searchPlaces("KEY", "xqzzv", TOKEN), []);
});

test("at most six places; one without a second line stays, one without a name or id does not", async () => {
  google({ suggestions: [
    suggestion("a", "Pudtol"),
    { queryPrediction: { text: { text: "pudtol hotels" } } },
    { placePrediction: { placeId: "no-name" } },
    { placePrediction: { structuredFormat: { mainText: { text: "no id" } } } },
    { placePrediction: { placeId: "b", text: { text: "Luna, Apayao" } } },
    ...["c", "d", "e", "f", "g"].map((id) => suggestion(id, id.toUpperCase(), "Luna")),
  ] });
  const found = await searchPlaces("KEY", "p", TOKEN);
  assert.deepEqual(found.map((p) => p.primary), ["Pudtol", "Luna, Apayao", "C", "D", "E", "F"]);
  assert.deepEqual(found[0], { placeId: "a~Pudtol", primary: "Pudtol", secondary: "Google Maps" });
  assert.deepEqual(found[1], { placeId: "b~Luna, Apayao", primary: "Luna, Apayao", secondary: "Google Maps" });
});

test("a session token Google would refuse is left out, the search still works", async () => {
  for (const token of ["x".repeat(37), "with space", "a/b", ""]) {
    const asked = google({});
    await searchPlaces("KEY", "market", token);
    assert.equal("sessionToken" in asked[0]!.body, false, token);
  }
});

test("a chosen place: position, name and address, in the cheapest price group", async () => {
  const asked = google({ location: { latitude: 18.2354, longitude: 121.3733 }, formattedAddress: "69MF+W2J, Pudtol, Apayao" });
  const spot = await findPlace("KEY", "ChIJ/odd?id~Pudtol Municipal Hall", TOKEN);

  assert.deepEqual(spot, { lat: 18.2354, lon: 121.3733, address: "Pudtol Municipal Hall, 69MF+W2J, Pudtol, Apayao" });
  const url = new URL(asked[0]!.url);
  assert.equal(url.origin + url.pathname, "https://places.googleapis.com/v1/places/ChIJ%2Fodd%3Fid");
  assert.deepEqual(Object.fromEntries(url.searchParams), { languageCode: "en", regionCode: "ph", sessionToken: TOKEN }, "no key: addresses end up in logs");
  assert.equal(asked[0]!.method, "GET");
  assert.equal(asked[0]!.headers.get("x-goog-api-key"), "KEY");
  // With the name in it Google charges this call, the end of a search session, in its dearest group.
  assert.equal(asked[0]!.headers.get("x-goog-fieldmask"), "location,formattedAddress");
});

test("a chosen place without an address, or without a name", async () => {
  google({ location: { latitude: 0, longitude: 0 } });
  assert.deepEqual(await findPlace("KEY", "p~Luna", undefined), { lat: 0, lon: 0, address: "Luna" });
  assert.deepEqual(await findPlace("KEY", "p", undefined), { lat: 0, lon: 0, address: "" });
  google({ location: { latitude: 1, longitude: 2 }, formattedAddress: "Luna, Apayao" });
  assert.equal((await findPlace("KEY", "p", undefined)).address, "Luna, Apayao");
});

test("a chosen place: its name comes once, and whole", async () => {
  const address = async (name: string, formattedAddress: string) => {
    google({ location: { latitude: 1, longitude: 2 }, formattedAddress });
    return (await findPlace("KEY", `p~${name}`, undefined)).address;
  };
  assert.equal(await address("Luna", "Luna, Apayao"), "Luna, Apayao");
  assert.equal(await address("Dagupan Gym, Luna", "Dagupan Gym, Luna"), "Dagupan Gym, Luna");
  assert.equal(await address("San Isidro", "San Isidro Sur, Luna"), "San Isidro, San Isidro Sur, Luna");
  assert.equal(await address("Kape ~ Tsaa", "Pudtol, Apayao"), "Kape ~ Tsaa, Pudtol, Apayao");
});

test("a chosen place without a position is an error", async () => {
  google({ formattedAddress: "Luna, Apayao" });
  await assert.rejects(findPlace("KEY", "p", undefined), (err: unknown) => err instanceof PlacesError && err.status === "NO_LOCATION");
});

test("Google says no: its word is kept, for both questions", async () => {
  const no = { error: { code: 403, message: "Places API (New) has not been used in project 1 before", status: "PERMISSION_DENIED" } };
  for (const ask of [() => searchPlaces("KEY", "market", TOKEN), () => findPlace("KEY", "p", TOKEN)]) {
    google(no, 403);
    await assert.rejects(ask(), (err: unknown) => err instanceof PlacesError && err.status === "PERMISSION_DENIED");
    google("<html>Bad gateway</html>", 502);
    await assert.rejects(ask(), (err: unknown) => err instanceof PlacesError && err.status === "HTTP_502");
  }
});

test("the key never gets into the error, which is logged", async () => {
  google({ error: { status: "PERMISSION_DENIED", message: "Permission denied: Consumer 'api_key:AIzaSecret' has been suspended." } }, 403);
  await assert.rejects(searchPlaces("AIzaSecret", "market", TOKEN), (err: unknown) =>
    err instanceof PlacesError && err.message.endsWith("'api_key:[key]' has been suspended.") && !err.stack!.includes("AIzaSecret"));
});

test("an answer that is not JSON is an error, not an empty list", async () => {
  google("<html>sign in to the network</html>", 200);
  await assert.rejects(searchPlaces("KEY", "market", TOKEN), (err: unknown) => err instanceof PlacesError && err.status === "BAD_ANSWER");
});
