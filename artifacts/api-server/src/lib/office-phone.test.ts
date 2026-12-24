import assert from "node:assert/strict";
import test from "node:test";
import {
  BAD_OFFICE_PHONE, cleanOfficePhone, editableOfficePhoneAreas, isOfficePhoneArea, numberForTown, officePhoneList,
} from "./office-phone";

const PROVINCE = { kind: "province" } as const;
const LUNA = { kind: "municipality", municipality: "Luna" } as const;
const AREAS = ["province", "Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"];

test("a mobile number is kept as 09 and nine digits, however it was typed", () => {
  for (const typed of [
    "09171234567", "0917 123 4567", "0917-123-4567", "0917.123.4567", "(0917) 123 4567", "[0917]1234567",
    "+639171234567", "+63 917 123 4567", "+63 (917) 123-4567", "  0917 123 4567  ", "0917\u00a0123\u00a04567", "0917\u2013123\u20114567",
  ]) assert.equal(cleanOfficePhone(typed), "09171234567", typed);
});

test("a landline is 0, an area code and the number: 9 or 10 digits in all", () => {
  for (const typed of ["0781234567", "078 123 4567", "(078) 123-4567", "+63 78 123 4567", "+63781234567"]) {
    assert.equal(cleanOfficePhone(typed), "0781234567", typed);
  }
  assert.equal(cleanOfficePhone("02 8123 4567"), "0281234567");
  assert.equal(cleanOfficePhone("02 123 4567"), "021234567");
  assert.equal(cleanOfficePhone("+63 2 123 4567"), "021234567");
});

test("anything else is refused, never guessed", () => {
  for (const typed of [
    "911", "117", "8888", "143", "", " ", "- -", "+", "+63", "0",
    "1234567", "123 4567", // no area code
    "0917 123 456", "0917 123 45", // a mobile with digits missing is not a landline
    "0917 123 45678", "+63 917 123 456", "+63 917 123 45678",
    "078 123 45", "078 123 45678", "+63 78 123 45678",
    "+63 0917 123 4567", "639171234567", "9171234567", "00 63 917 123 4567", "0017 123 4567",
    "+1 917 123 4567", "0917 123 456O", "0917/123/4567", "0917 123 4567 loc 2", "0917 123 4567 0918 123 4567",
    "0917+1234567", "\u0660\u0669\u0661\u0667\u0661\u0662\u0663\u0664\u0665\u0666\u0667",
  ]) assert.equal(cleanOfficePhone(typed), null, `"${typed}"`);
  assert.equal(BAD_OFFICE_PHONE, "Enter a full number, for example 0917 123 4567 or 078 123 4567.");
});

test("a stored number stays the same when it is cleaned again", () => {
  for (const phone of ["09171234567", "0781234567", "021234567"]) assert.equal(cleanOfficePhone(phone), phone);
});

test("the areas are the province and the seven towns, spelled exactly", () => {
  for (const area of AREAS) assert.ok(isOfficePhoneArea(area), area);
  for (const area of ["Province", "luna", "", "Tuguegarao", "constructor", null, undefined, 1, ["Luna"]]) assert.ok(!isOfficePhoneArea(area), String(area));
});

test("the province sees and changes all eight, province first, towns in list order", () => {
  const updatedAt = new Date("2026-12-24T01:15:00Z");
  const { items, canEdit } = officePhoneList(PROVINCE, [
    { area: "Luna", phone: "09170000002", updatedAt, updatedByArea: "Luna" },
    { area: "province", phone: "09170000001", updatedAt, updatedByArea: "province" },
  ]);
  assert.deepEqual(items.map((i) => i.area), AREAS);
  assert.deepEqual(canEdit, AREAS);
  assert.deepEqual(items[0], { area: "province", phone: "09170000001", updatedAt: "2026-12-24T01:15:00.000Z", updatedByArea: "province" });
  assert.deepEqual(items[5], { area: "Luna", phone: "09170000002", updatedAt: "2026-12-24T01:15:00.000Z", updatedByArea: "Luna" });
  assert.deepEqual(items[6], { area: "Pudtol", phone: null, updatedAt: null, updatedByArea: null });
});

test("a town reads the province's number and its own, and changes only its own", () => {
  const updatedAt = new Date("2026-12-24T01:15:00Z");
  const { items, canEdit } = officePhoneList(LUNA, [
    { area: "province", phone: "09170000001", updatedAt, updatedByArea: "province" },
    { area: "Pudtol", phone: "09170000003", updatedAt, updatedByArea: "Pudtol" },
  ]);
  assert.deepEqual(items.map((i) => [i.area, i.phone]), [["province", "09170000001"], ["Luna", null]]);
  assert.deepEqual(canEdit, ["Luna"]);
  assert.deepEqual(editableOfficePhoneAreas(LUNA), ["Luna"]);
});

test("a driver gets the town's number, else the province's, else none", () => {
  const province = { area: "province", phone: "09170000001" };
  const luna = { area: "Luna", phone: "09170000002" };
  assert.equal(numberForTown("Luna", [province, luna]), "09170000002");
  assert.equal(numberForTown("Pudtol", [province, luna]), "09170000001");
  assert.equal(numberForTown(null, [province, luna]), "09170000001");
  assert.equal(numberForTown("Luna", [luna]), "09170000002");
  assert.equal(numberForTown("Pudtol", [luna]), null);
  assert.equal(numberForTown(null, []), null);
});
