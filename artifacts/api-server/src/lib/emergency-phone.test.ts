import assert from "node:assert/strict";
import test from "node:test";
import { BAD_EMERGENCY_PHONE, cleanEmergencyPhone, emergencyPhoneList, isEmergencyPhoneKind } from "./emergency-phone";

const PROVINCE = { kind: "province" } as const;
const LUNA = { kind: "municipality", municipality: "Luna" } as const;
const AREAS = ["province", "Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"];

test("a mobile number and a landline are taken as for the office phone", () => {
  for (const typed of ["09171234567", "0917 123 4567", "+63 917 123 4567", "(0917) 123-4567"]) {
    assert.equal(cleanEmergencyPhone(typed), "09171234567", typed);
  }
  for (const typed of ["0781234567", "078 123 4567", "+63 78 123 4567"]) assert.equal(cleanEmergencyPhone(typed), "0781234567", typed);
});

test("a short number of 3 or 4 digits is taken too, and kept as digits", () => {
  for (const [typed, kept] of [
    ["911", "911"], ["117", "117"], ["143", "143"], ["8888", "8888"], ["1000", "1000"],
    [" 911 ", "911"], ["9-1-1", "911"], ["9 1 1", "911"], ["(911)", "911"], ["88.88", "8888"], ["9\u00a01\u00a01", "911"],
  ] as const) assert.equal(cleanEmergencyPhone(typed), kept, typed);
});

test("anything else is refused, never guessed", () => {
  for (const typed of [
    "", " ", "- -", "9", "91", "091", "0911", "000", // too short, or a full number that is not finished
    "12345", "161616", "1234567", "123 4567", // no area code
    "0917 123 456", "0917 123 45678", "639171234567",
    "+911", "+63 911", "911 or 117", "911/117", "911a", "call 911", "9,11", "\u0669\u0661\u0661",
  ]) assert.equal(cleanEmergencyPhone(typed), null, `"${typed}"`);
  assert.equal(BAD_EMERGENCY_PHONE, "Enter a full number, for example 0917 123 4567 or 078 123 4567, or a short number like 911.");
});

test("a stored number stays the same when it is cleaned again", () => {
  for (const phone of ["09171234567", "0781234567", "021234567", "911", "8888"]) assert.equal(cleanEmergencyPhone(phone), phone);
});

test("the kinds are police, rescue and hospital, spelled exactly", () => {
  for (const kind of ["police", "rescue", "hospital"]) assert.ok(isEmergencyPhoneKind(kind), kind);
  for (const kind of ["Police", "fire", "", "constructor", null, undefined, 1, ["police"]]) assert.ok(!isEmergencyPhoneKind(kind), String(kind));
});

const updatedAt = new Date("2026-12-28T01:15:00Z");
const row = (area: string, kind: string, phone: string, updatedByArea: string | null = area) => ({ area, kind, phone, updatedAt, updatedByArea });
const SAVED = [
  row("Santa Marcela", "police", "09170000005"),
  row("Luna", "hospital", "0781234567"),
  row("province", "hospital", "8888"),
  row("Luna", "police", "09170000002", "province"),
  row("province", "rescue", "911", null),
];

test("every admin reads all the saved numbers, province first, then police, rescue, hospital; what is empty is left out", () => {
  const { items } = emergencyPhoneList(PROVINCE, SAVED);
  assert.deepEqual(items.map((i) => [i.area, i.kind, i.phone]), [
    ["province", "rescue", "911"],
    ["province", "hospital", "8888"],
    ["Luna", "police", "09170000002"],
    ["Luna", "hospital", "0781234567"],
    ["Santa Marcela", "police", "09170000005"],
  ]);
  assert.deepEqual(items[2], { area: "Luna", kind: "police", phone: "09170000002", updatedAt: "2026-12-28T01:15:00.000Z", updatedByArea: "province" });
  assert.equal(items[0]!.updatedByArea, null);
  assert.deepEqual(emergencyPhoneList(LUNA, SAVED).items, items, "a driver of Luna can need help in another town");
  assert.deepEqual(emergencyPhoneList(LUNA, []), { items: [], canEdit: ["Luna"] });
});

test("the province changes all areas, a town only its own", () => {
  assert.deepEqual(emergencyPhoneList(PROVINCE, SAVED).canEdit, AREAS);
  assert.deepEqual(emergencyPhoneList(LUNA, SAVED).canEdit, ["Luna"]);
});
