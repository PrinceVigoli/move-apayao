import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { CreateAdminBody, OfficeAccountAccessBody } from "./admin-users";
import { requireRole } from "../middlewares/auth";

const valid = { fullName: "Operations Admin", email: "operations@example.com", password: "A strong admin password!" };

test("admin creation validates identity and password and accepts only admin or municipal_admin", () => {
  assert.deepEqual(CreateAdminBody.parse({ ...valid, email: " Operations@Example.com " }).email, valid.email);
  // Part 14: the role defaults to admin; municipal_admin needs a municipality.
  assert.equal(CreateAdminBody.parse(valid).role, "admin");
  assert.equal(CreateAdminBody.parse({ ...valid, role: "admin" }).role, "admin");
  const municipal = CreateAdminBody.parse({ ...valid, role: "municipal_admin", municipality: "Luna" });
  assert.deepEqual([municipal.role, municipal.municipality], ["municipal_admin", "Luna"]);
  assert.equal(CreateAdminBody.safeParse({ ...valid, role: "municipal_admin" }).success, false);
  assert.equal(CreateAdminBody.safeParse({ ...valid, role: "municipal_admin", municipality: "Manila" }).success, false);
  assert.equal(CreateAdminBody.safeParse({ ...valid, municipality: "Luna" }).success, false, "an admin has no municipality");
  for (const role of ["superadmin", "developer", "passenger", "driver"]) {
    assert.equal(CreateAdminBody.safeParse({ ...valid, role }).success, false);
  }
  for (const patch of [{ password: "short" }, { email: "invalid" }, { fullName: "  " }, { isActive: false }]) {
    assert.equal(CreateAdminBody.safeParse({ ...valid, ...patch }).success, false);
  }
});

test("an office account is switched with exactly on or off", () => {
  assert.deepEqual(OfficeAccountAccessBody.parse({ active: false }), { active: false });
  assert.deepEqual(OfficeAccountAccessBody.parse({ active: true }), { active: true });
  for (const body of [{}, { active: "false" }, { active: 0 }, { active: null }, { active: true, role: "superadmin" }]) {
    assert.equal(OfficeAccountAccessBody.safeParse(body).success, false, JSON.stringify(body));
  }
});

test("only a superadmin passes the admin-creation middleware", () => {
  for (const role of ["superadmin", "admin", "developer", "driver", "passenger"]) {
    let passed = false;
    let status = 0;
    const response = { status(code: number) { status = code; return this; }, json() {} };
    requireRole("superadmin")({ user: { role } } as unknown as Request, response as unknown as Response, () => { passed = true; });
    assert.equal(passed, role === "superadmin");
    assert.equal(status, role === "superadmin" ? 0 : 403);
  }
});
