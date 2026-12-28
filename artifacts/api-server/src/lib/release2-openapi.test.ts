import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { APAYAO_MUNICIPALITIES, PLACE_KINDS } from "@workspace/db/schema";

/** Release 2 contract in the OpenAPI file: old apps and an old server must keep working against it. */
const spec = readFileSync(new URL("../../../../lib/api-spec/openapi.yaml", import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** From `start` to the next line that is indented no deeper than it. */
function blockAt(start: number): string {
  const rest = spec.slice(start).split("\n");
  const indent = rest[0].search(/\S/);
  const end = rest.findIndex((line, i) => i > 0 && line.trim() !== "" && !/^\s*#/.test(line) && line.search(/\S/) <= indent);
  return rest.slice(0, end < 0 ? undefined : end).join("\n");
}

function schema(name: string): string {
  const at = spec.indexOf(`\n    ${name}:\n`, spec.indexOf("\n  schemas:\n"));
  assert.ok(at >= 0, `schema ${name}`);
  return blockAt(at + 1);
}

function operation(method: string, path: string): string {
  const at = spec.indexOf(`\n  ${path}:\n`);
  assert.ok(at >= 0, `path ${path}`);
  const block = blockAt(at + 1);
  const op = block.indexOf(`\n    ${method}:\n`);
  assert.ok(op >= 0, `${method} ${path}`);
  return blockAt(at + 1 + op + 1);
}

/** Every name in every `required` list of the block, inline or one per line. */
function requiredNames(block: string): string[] {
  const names = [...block.matchAll(/\brequired: \[([^\]]*)\]/g)].flatMap((m) => m[1].split(",").map((n) => n.trim()));
  for (const m of block.matchAll(/\n(\s*)required:\n((?:\s*- \w+(?:\n|$))+)/g)) names.push(...[...m[2].matchAll(/- (\w+)/g)].map((n) => n[1]));
  return names;
}

function optionalFields(name: string, fields: string[]) {
  const block = schema(name);
  const required = requiredNames(block);
  for (const field of fields) {
    assert.match(block, new RegExp(`\\n\\s+${field}:( |\\n)`), `${name}.${field} is in the spec`);
    assert.ok(!required.includes(field), `${name}.${field} is optional`);
  }
}

function operations(ops: [id: string, method: string, path: string][]) {
  for (const [id, method, path] of ops) assert.ok(operation(method, path).includes(`operationId: ${id}\n`), `${id} ${method} ${path}`);
}

test("trips: the new operations are under their path and method", () => {
  operations([
    ["confirmTripFare", "post", "/trips/{id}/fare-confirm"],
    ["sendTripMessagePhoto", "post", "/trips/{id}/messages/photo"],
    ["getTripMessagePhoto", "get", "/trips/{id}/messages/{messageId}/photo"],
    ["getAdminTripMessagePhoto", "get", "/admin/trips/{id}/messages/{messageId}/photo"],
  ]);
});

test("trips: every new response field is optional, so an old server still fits", () => {
  optionalFields("Trip", ["pickupLegKm", "pickupLegSource", "pickupLegApproximate", "estimatedFareAmount", "estimatedPickupLegKm", "offerPending", "offerSecondsLeft", "fareConfirm"]);
  assert.match(schema("Trip"), /offerSecondsLeft:\n\s+type: integer\n\s+nullable: true\n/);
  optionalFields("TripFarePreviewResponse", ["tripKm", "pickupLegKm", "pickupLegApproximate", "tripOnlyFareAmount"]);
  optionalFields("NearbyDriver", ["fareEstimate"]);
  optionalFields("FareBreakdown", ["pickupDistance"]);
  optionalFields("EarningsTotals", ["pickupDistance"]);
  optionalFields("EarningsTrip", ["pickupKm"]);
  optionalFields("TripReceipt", ["pickupKm"]);
  optionalFields("PendingRatingItem", ["fareAmount"]);
  optionalFields("TripChatMessagesResponse", ["photosAllowed"]);
  optionalFields("TripChatMessage", ["photo"]);
  optionalFields("AdminTripChatMessage", ["photo"]);
});

test("trips: every new request field is optional", () => {
  optionalFields("CreateTripBody", ["shownFareAmount", "shownPickupLegKm", "canConfirmFare"]);
  optionalFields("LogoutBody", ["pushToken"]);
  assert.match(operation("post", "/auth/logout"), /schemas\/LogoutBody"/);
  const nearby = operation("get", "/drivers/nearby");
  for (const name of ["tripKm", "passengerCount"]) {
    const at = nearby.indexOf(`- name: ${name}\n`);
    assert.ok(at >= 0, name);
    assert.ok(!nearby.slice(at).split(/\n\s+- name: /)[0].includes("required: true"), name);
  }
});

test("a null shown pickup leg is a value of its own: the screen showed a trip-only fare", () => {
  assert.match(schema("CreateTripBody"), /shownPickupLegKm:\n\s+type: number\n\s+nullable: true\n/);
});

test("start needs no body and no code; the old field may still be sent", () => {
  const start = operation("post", "/trips/{id}/start");
  assert.match(start, /requestBody:\n(\s+description: .*\n)?\s+required: false\n/);
  const body = schema("StartTripBody");
  assert.deepEqual(requiredNames(body), []);
  assert.match(body, /pickupCode:\n\s+type: string\n\s+deprecated: true\n/);
  assert.ok(!body.includes("pattern:"), "the content is ignored, so nothing in it is checked");
  assert.match(start, /"409":/);
});

test("the server's own cancel reason is in no list an app may send", () => {
  assert.ok(spec.includes("fare_change_declined"), "documented");
  for (const m of spec.matchAll(/enum:\s*\[([^\]]*)\]/g)) assert.ok(!m[1].includes("fare_change_declined"), m[0]);
  assert.doesNotMatch(spec, /^\s*- "?fare_change_declined/m);
});

test("a photo is a text message, not a new kind", () => {
  assert.match(schema("TripChatMessageKind"), /enum: \[text, quick_reply, location, deleted\]/);
  const send = operation("post", "/trips/{id}/messages/photo");
  assert.match(send, /image\/jpeg:/);
  assert.match(send, /- name: clientMessageId\n\s+in: query\n\s+required: true/);
});

test("LGU and map: the new operations are under their path and method", () => {
  operations([
    ["getMapRoutes", "get", "/map/routes"],
    ["getMapLive", "get", "/map/live"],
    ["getMapCtrike", "get", "/map/live/c-trikes/{driverId}"],
    ["createFixedLoopPickup", "post", "/fixed-loop/pickups"],
    ["recordFixedLoopHop", "post", "/fixed-loop/runs/{id}/hops"],
    ["buildFixedLoopRoadLineFromSavedLoop", "post", "/admin/fixed-loop/service/road-line/from-saved-loop"],
    ["rebuildFixedLoopRoadLine", "post", "/admin/fixed-loop/service/road-line/rebuild"],
    ["confirmFixedLoopRoadLine", "post", "/admin/fixed-loop/service/road-line/confirm"],
  ]);
  assert.ok(!spec.includes("/undo:\n"), "undo stays on the phone");
});

test("LGU: every new field on a shape old servers already send is optional", () => {
  optionalFields("FixedLoopRun", ["pickupOpen", "hasRoadLine"]);
  optionalFields("FixedLoopReservation", ["pickup", "dropoff", "canCancel", "boardedAt", "noShowSource"]);
  optionalFields("FixedLoopManifestResponse", ["load"]);
  optionalFields("AdminFixedLoopService", ["roadLines"]);
  optionalFields("EtrikeStop", ["spotWaitingCount"]);
  optionalFields("EtrikeVehicle", ["etaToMySpotSeconds"]);
  optionalFields("EtrikeWait", ["spot"]);
  optionalFields("DriverEtrikeRoute", ["stopsVersion", "spotWaits"]);
  optionalFields("EtrikeConflictResponse", ["nearest", "options"]);
});

test("LGU: a refusal the apps act on is described with its code and its reasons", () => {
  assert.match(operation("post", "/fixed-loop/runs/{id}/hops"), /'404':\n\s+description: .*RUN_NOT_FOUND/);
  for (const path of ["/fixed-loop/runs/{id}/manifest", "/fixed-loop/reservations/{id}"]) {
    assert.match(operation("get", path), /'403':\n\s+description: .*RUN_TOO_OLD/, path);
  }
  const savedLoop = operation("post", "/admin/fixed-loop/service/road-line/from-saved-loop");
  assert.match(savedLoop, /more than one saved loop passes the stops or the loop does not match them \(SAVED_LOOP_UNCLEAR/);
});

test("LGU: new request fields are optional and the old requests still fit", () => {
  assert.deepEqual(requiredNames(schema("CreateEtrikeWaitBody")).filter((n) => !["lat", "lon"].includes(n)).sort(), ["clientRequestId", "routeId"]);
  assert.deepEqual(requiredNames(schema("ControlFixedLoopRunBody")), ["action"]);
  assert.match(schema("ControlFixedLoopRunBody"), /- cancel\n\s+- finish\n/);
  optionalFields("ControlFixedLoopRunBody", ["keepBoarded"]);
  assert.doesNotMatch(schema("CheckInFixedLoopReservationBody"), /- undo/);
  assert.ok(operation("get", "/fixed-loop/reservations").includes("- name: active\n"));
  assert.match(operation("get", "/fixed-loop/runs/{id}/manifest"), /`\?view=driver`/);
});

test("the live map never names a passenger or a driver in full", () => {
  for (const name of ["MapLiveResponse", "MapLiveCtrike", "MapLiveEtrike", "MapLiveEjeep", "MapCtrike"]) {
    assert.doesNotMatch(schema(name), /\b(fullName|phone|passengerId|driverName):/, name);
  }
  assert.doesNotMatch(schema("MapLiveCtrike"), /avatarUrl:/, "photos are too big for a 10 second poll");
  for (const name of ["MapRoutesResponse", "MapLine"]) assert.doesNotMatch(schema(name), /\b(vehicles|plateNumber|driverId):/, name);
});

/** The client package has no test script of its own; it is loaded by URL because it is outside this package. */
const clientFile = () => import(new URL("../../../../lib/api-client-react/src/fixed-loop.ts", import.meta.url).href);

test("the driver's manifest call asks for the small view", async (t) => {
  const { getDriverManifest } = await clientFile();
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ reservations: [] }), { headers: { "content-type": "application/json" } });
  });
  const { signal } = new AbortController();
  assert.deepEqual(await getDriverManifest(7, { signal }), { reservations: [] });
  assert.equal(calls[0].url, "/api/fixed-loop/runs/7/manifest?view=driver");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.signal, signal);
});

test("direction words shared by both apps", async () => {
  const { directionShort, directionTown, fixedLoopDirection } = await clientFile();
  assert.equal(directionTown("to_asc"), "Luna");
  assert.equal(directionTown("to_pudtol"), "Pudtol");
  assert.equal(directionShort("to_asc"), "Pudtol → ASC");
  assert.equal(directionShort("to_pudtol"), "ASC → Pudtol");
  assert.equal(fixedLoopDirection("to_asc"), "Pudtol → ASC · Payanan Road");
  assert.equal(fixedLoopDirection("to_pudtol"), "ASC → Pudtol · National highway");
});

test("office phone numbers: the operations, their refusals and a number that may be empty", () => {
  operations([
    ["listOfficePhones", "get", "/admin/office-phones"],
    ["updateOfficePhone", "put", "/admin/office-phones/{area}"],
    ["getDriverOfficePhone", "get", "/driver/office-phone"],
  ]);
  const save = operation("put", "/admin/office-phones/{area}");
  for (const status of ["400", "403", "404"]) assert.match(save, new RegExp(`"${status}":`), status);
  assert.match(schema("OfficePhoneArea"), /enum: \[province, Calanasan, Conner, Flora, Kabugao, Luna, Pudtol, Santa Marcela\]/);
  for (const name of ["OfficePhone", "OfficePhoneBody", "DriverOfficePhoneResponse"]) {
    assert.match(schema(name), /\bphone:\n\s+type: string\n\s+nullable: true\n/, name);
  }
});

test("our own places: the operations, a sentence for every refusal, and the lists of the table", () => {
  operations([
    ["listPlaces", "get", "/admin/places"],
    ["createPlace", "post", "/admin/places"],
    ["updatePlace", "put", "/admin/places/{id}"],
  ]);
  const refusals = (block: string) => [...block.matchAll(/"(4\d\d)":\n\s+description: [^\n]*\((\w+)\)[^\n]*\n\s+content:\n\s+application\/json:\n\s+schema:\n\s+\$ref: "#\/components\/schemas\/ErrorResponse"/g)].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(refusals(operation("post", "/admin/places")), ["400 PLACE_INVALID", "409 PLACE_NAME_TAKEN"]);
  assert.deepEqual(refusals(operation("put", "/admin/places/{id}")), ["400 PLACE_INVALID", "404 PLACE_NOT_FOUND", "409 PLACE_NAME_TAKEN"]);
  assert.ok(schema("PlaceKind").includes(`enum: [${PLACE_KINDS.join(", ")}]`));
  assert.ok(schema("Municipality").includes(`enum: [${APAYAO_MUNICIPALITIES.join(", ")}]`));
  // The form is sent whole, so no field can be forgotten silently.
  assert.deepEqual(requiredNames(schema("PlaceBody")), ["name", "otherNames", "kind", "municipality", "lat", "lon", "shown"]);
  assert.deepEqual(requiredNames(schema("Place")), ["id", "inServiceArea", "updatedAt"]);
  assert.deepEqual(requiredNames(schema("PlacesResponse")), ["items", "area"]);
});
