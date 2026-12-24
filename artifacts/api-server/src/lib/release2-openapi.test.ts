import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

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
  optionalFields("Trip", ["pickupLegKm", "pickupLegSource", "pickupLegApproximate", "estimatedFareAmount", "estimatedPickupLegKm", "offerPending", "fareConfirm"]);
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
