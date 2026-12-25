import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import {
  appForServiceClass,
  appFromRequest,
  requireDriverApp,
  signInText,
  wrongAppBody,
} from "./app-variant";
import { serviceClassForVehicleType } from "./service-class";

function fakeReq(header?: string | string[], role?: string): Request {
  const headers: Record<string, string | string[]> = {};
  if (header !== undefined) headers["x-move-app"] = header;
  return { headers, user: role ? { id: "u1", role } : undefined } as unknown as Request;
}

function fakeRes() {
  const state: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      state.status = code;
      return res;
    },
    json(body: unknown) {
      state.body = body;
      return res;
    },
  };
  return { res: res as unknown as Response, state };
}

function run(app: "ejeep-driver" | "trike-driver", req: Request) {
  const { res, state } = fakeRes();
  let nextCalled = false;
  requireDriverApp(app)(req, res, () => {
    nextCalled = true;
  });
  return { state, nextCalled };
}

test("appFromRequest returns null for a missing or unknown header", () => {
  assert.equal(appFromRequest(fakeReq()), null);
  assert.equal(appFromRequest(fakeReq("")), null);
  assert.equal(appFromRequest(fakeReq("passenger")), null);
  assert.equal(appFromRequest(fakeReq("ejeep-driver-extra")), null);
});

test("appFromRequest parses both values in any case", () => {
  assert.equal(appFromRequest(fakeReq("ejeep-driver")), "ejeep-driver");
  assert.equal(appFromRequest(fakeReq("EJEEP-Driver")), "ejeep-driver");
  assert.equal(appFromRequest(fakeReq("trike-driver")), "trike-driver");
  assert.equal(appFromRequest(fakeReq(" Trike-Driver ")), "trike-driver");
});

test("appForServiceClass maps all three classes", () => {
  assert.equal(appForServiceClass("ejeep"), "ejeep-driver");
  assert.equal(appForServiceClass("ctrike"), "trike-driver");
  assert.equal(appForServiceClass("etrike"), "ejeep-driver");
});

test("wrongAppBody has the exact shape", () => {
  assert.deepEqual(wrongAppBody("trike-driver"), {
    error: "This account is for MOVE C-trike Driver.",
    code: "WRONG_SERVICE_APP",
    app: "trike-driver",
  });
  assert.deepEqual(wrongAppBody("ejeep-driver"), {
    error: "This account is for MOVE LGU Driver.",
    code: "WRONG_SERVICE_APP",
    app: "ejeep-driver",
  });
});

test("signInText names the app of the driver's class, and none when the class is not known", () => {
  for (const lgu of ["ejeep", "etrike"]) assert.equal(signInText(lgu), "You can now sign in to the MOVE LGU Driver app.");
  assert.equal(signInText("ctrike"), "You can now sign in to the MOVE C-trike Driver app.");
  for (const unknown of [null, undefined, "", "jeepney"]) assert.equal(signInText(unknown), "You can now sign in to your MOVE driver app.");
});

test("requireDriverApp passes when there is no header", () => {
  const { state, nextCalled } = run("ejeep-driver", fakeReq(undefined, "driver"));
  assert.equal(nextCalled, true);
  assert.equal(state.status, undefined);
});

test("requireDriverApp passes when the header matches the guard", () => {
  const { nextCalled } = run("trike-driver", fakeReq("trike-driver", "driver"));
  assert.equal(nextCalled, true);
});

test("requireDriverApp passes for admins on a mismatch", () => {
  for (const role of ["admin", "superadmin"]) {
    const { state, nextCalled } = run("ejeep-driver", fakeReq("trike-driver", role));
    assert.equal(nextCalled, true, role);
    assert.equal(state.status, undefined, role);
  }
});

test("requireDriverApp returns 403 for a driver on a mismatch", () => {
  const { state, nextCalled } = run("ejeep-driver", fakeReq("trike-driver", "driver"));
  assert.equal(nextCalled, false);
  assert.equal(state.status, 403);
  assert.deepEqual(state.body, wrongAppBody("ejeep-driver"));

  const second = run("trike-driver", fakeReq("ejeep-driver", "driver"));
  assert.equal(second.state.status, 403);
  assert.deepEqual(second.state.body, wrongAppBody("trike-driver"));
});

test("requireDriverApp ignores an unknown header value", () => {
  const { nextCalled } = run("ejeep-driver", fakeReq("something-else", "driver"));
  assert.equal(nextCalled, true);
});

test("c-trike vehicle type maps to the ctrike class", () => {
  assert.equal(serviceClassForVehicleType("c-trike"), "ctrike");
  assert.equal(serviceClassForVehicleType("C-Trike"), "ctrike");
});
