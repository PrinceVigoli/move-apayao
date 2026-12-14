import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { CreateAdminBody } from "./admin-users";
import { requireRole } from "../middlewares/auth";

const valid = { fullName: "Operations Admin", email: "operations@example.com", password: "A strong admin password!" };

test("admin creation validates identity and password without accepting a supplied role", () => {
  assert.deepEqual(CreateAdminBody.parse({ ...valid, email: " Operations@Example.com " }).email, valid.email);
  for (const role of ["admin", "superadmin", "developer", "passenger"]) {
    assert.equal(CreateAdminBody.safeParse({ ...valid, role }).success, false);
  }
  for (const patch of [{ password: "short" }, { email: "invalid" }, { fullName: "  " }, { isActive: false }]) {
    assert.equal(CreateAdminBody.safeParse({ ...valid, ...patch }).success, false);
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
