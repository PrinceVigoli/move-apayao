import assert from "node:assert/strict";
import test from "node:test";
import type { NextFunction, Request, Response } from "express";
import { canActOnDriver, type AdminScope, type ScopedRequest } from "../lib/admin-scope";
import { incidentVisibilityFor, townSosTypeMatches } from "../lib/incident-access";
import { requireRole } from "../middlewares/auth";
import { getIncidentHandler, listIncidentsHandler, UpdateIncidentBody, type IncidentReadDeps } from "./incidents";

type Row = Awaited<ReturnType<IncidentReadDeps["byId"]>> & object;

const LUNA: AdminScope = { kind: "municipality", municipality: "Luna" };

/** An incident row; only the fields the handlers read matter. The office has closed every SOS here. */
function incident(id: number, type: string, reporterId: string): Row {
  const closed = type === "sos" ? { closingResult: "false_alarm", closingNote: "He pressed it for fun." } : { closingResult: null, closingNote: null };
  return { id, type, reporterId, createdAt: new Date(2027, 0, id), ...closed } as unknown as Row;
}

// Drivers by id -> the town on their profile.
const TOWN: Record<string, string | null> = { "d-luna": "Luna", "d-pudtol": "Pudtol", "d-none": null, "p-1": null };
const ROWS: Row[] = [
  incident(1, "sos", "d-luna"),
  incident(2, "sos", "d-pudtol"),
  incident(3, "sos", "d-none"),
  incident(4, "flood", "d-luna"),
  incident(5, "accident", "d-luna"),
  incident(6, "sos", "d-luna"),
  incident(7, "sos", "p-1"),
];

type Captured = {
  status: number;
  body: any;
  audits: AdminScope[];
  townListCalls: Array<{ scope: AdminScope; limit: number; offset: number }>;
  allCalls: unknown[][];
  ownCalls: unknown[][];
};

/** Fake reads that apply the SOS routes' town rule (`canActOnDriver`) to ROWS. */
function fakeDeps(captured: Captured): IncidentReadDeps {
  const inTown = (scope: AdminScope) => ROWS.filter((r) => r.type === "sos" && canActOnDriver(scope, TOWN[r.reporterId]));
  return {
    async listAll(type, limit, offset) {
      captured.allCalls.push([type, limit, offset]);
      return ROWS.filter((r) => !type || r.type === type).slice(offset, offset + limit);
    },
    async listOwn(userId, type, limit, offset) {
      captured.ownCalls.push([userId, type, limit, offset]);
      return ROWS.filter((r) => r.reporterId === userId && (!type || r.type === type)).slice(offset, offset + limit);
    },
    async listTownSos(scope, limit, offset) {
      captured.townListCalls.push({ scope, limit, offset });
      return inTown(scope).slice(offset, offset + limit);
    },
    async byId(id) {
      return ROWS.find((r) => r.id === id) ?? null;
    },
    async townSosById(scope, id) {
      return inTown(scope).find((r) => r.id === id) ?? null;
    },
    async audit(req: ScopedRequest) {
      captured.audits.push(req.adminScope);
    },
  };
}

function call(
  handlerFor: (deps: IncidentReadDeps) => (req: Request, res: Response) => Promise<void>,
  user: Record<string, unknown>,
  input: { query?: Record<string, unknown>; params?: Record<string, unknown> } = {},
): Promise<Captured> {
  const captured: Captured = { status: 200, body: null, audits: [], townListCalls: [], allCalls: [], ownCalls: [] };
  const req = { user: { id: "u-1", ...user }, query: input.query ?? {}, params: input.params ?? {} };
  const res = {
    status(code: number) {
      captured.status = code;
      return res;
    },
    json(body: unknown) {
      captured.body = body;
      return res;
    },
  };
  return handlerFor(fakeDeps(captured))(req as unknown as Request, res as unknown as Response).then(() => captured);
}

const list = (user: Record<string, unknown>, query: Record<string, unknown> = {}) =>
  call(listIncidentsHandler, user, { query });
const detail = (user: Record<string, unknown>, id: string) => call(getIncidentHandler, user, { params: { id } });
const ids = (c: Captured) => (c.body.reports as Row[]).map((r) => r.id).sort();

const lunaAdmin = { role: "municipal_admin", municipality: "Luna" };

test("visibility: province sees all, a municipal admin their town's SOS, a townless one nothing, others their own", () => {
  assert.deepEqual(incidentVisibilityFor({ role: "admin" }), { kind: "all" });
  assert.deepEqual(incidentVisibilityFor({ role: "superadmin", municipality: "Luna" }), { kind: "all" });
  assert.deepEqual(incidentVisibilityFor(lunaAdmin), { kind: "town_sos", scope: LUNA });
  assert.deepEqual(incidentVisibilityFor({ role: "municipal_admin", municipality: null }), { kind: "none" });
  assert.deepEqual(incidentVisibilityFor({ role: "municipal_admin", municipality: "Manila" }), { kind: "none" });
  for (const role of ["driver", "driver_applicant", "passenger", "developer"]) {
    assert.deepEqual(incidentVisibilityFor({ role, municipality: "Luna" }), { kind: "own" }, role);
  }
  assert.equal(townSosTypeMatches(undefined), true);
  assert.equal(townSosTypeMatches("sos"), true);
  assert.equal(townSosTypeMatches("crash"), false);
});

test("a municipal admin lists only in-town SOS: no other town, no townless driver, no other type", async () => {
  const got = await list(lunaAdmin);
  assert.equal(got.status, 200);
  assert.deepEqual(ids(got), [1, 6]);
  assert.deepEqual(got.townListCalls, [{ scope: LUNA, limit: 50, offset: 0 }]);
  assert.deepEqual(got.allCalls, []);
  assert.deepEqual(got.ownCalls, []);
});

test("a municipal admin's list is audited as a municipal view of their own town", async () => {
  const got = await list(lunaAdmin);
  assert.deepEqual(got.audits, [LUNA]);
  // Even an empty answer (a non-SOS filter) is a view.
  assert.deepEqual((await list(lunaAdmin, { type: "flood" })).audits, [LUNA]);
});

test("type=sos is the same list; any other type is an empty list, never that type", async () => {
  assert.deepEqual(ids(await list(lunaAdmin, { type: "sos" })), [1, 6]);
  for (const type of ["accident", "flood", "fleet_issue", "safety_report", "chat_report"]) {
    const got = await list(lunaAdmin, { type });
    assert.equal(got.status, 200, type);
    assert.deepEqual(got.body, { reports: [], limit: 50, offset: 0 }, type);
    assert.deepEqual(got.townListCalls, [], `${type} never reads rows`);
  }
  // An unknown type (such as "crash") is still the same 400 as before, not a list.
  for (const type of ["nope", "crash"]) assert.equal((await list(lunaAdmin, { type })).status, 400, type);
});

test("pagination behaves as before for a municipal admin", async () => {
  const got = await list(lunaAdmin, { limit: "1", offset: "1" });
  assert.deepEqual(got.body.reports.map((r: Row) => r.id), [6]);
  assert.equal(got.body.limit, 1);
  assert.equal(got.body.offset, 1);
  assert.deepEqual(got.townListCalls, [{ scope: LUNA, limit: 1, offset: 1 }]);
  // The same cap as everyone: 100.
  assert.equal((await list(lunaAdmin, { limit: "5000" })).townListCalls[0]!.limit, 100);
});

test("query params can't widen a municipal admin's scope", async () => {
  const widening: Record<string, unknown>[] = [
    { municipality: "Pudtol" },
    { municipality: ["Luna", "Pudtol"] },
    { scope: "province" },
    { adminScope: { kind: "province" } },
    { reporterId: "d-pudtol" },
    { kind: "province", mine: "false", all: "true" },
    { type: ["sos", "crash"] },
  ];
  for (const extra of widening) {
    const got = await list(lunaAdmin, extra);
    const label = JSON.stringify(extra);
    if (got.status !== 200) {
      assert.equal(got.status, 400, label);
      continue;
    }
    assert.deepEqual(ids(got), [1, 6], label);
    assert.deepEqual(got.townListCalls.map((c) => c.scope), [LUNA], label);
  }
});

test("a municipal admin without a valid town lists nothing and reads no rows", async () => {
  for (const municipality of [null, "Manila", ""]) {
    const got = await list({ role: "municipal_admin", municipality });
    assert.deepEqual(got.body.reports, [], String(municipality));
    assert.deepEqual([got.townListCalls, got.allCalls, got.ownCalls], [[], [], []], String(municipality));
  }
});

test("a municipal admin's own reports are not a reason to widen: SOS in town only", async () => {
  // A report the admin raised themselves ("u-1") is not listed.
  const got = await list({ ...lunaAdmin, id: "d-luna" });
  assert.deepEqual(ids(got), [1, 6]);
  assert.deepEqual(got.ownCalls, []);
});

test("province lists everything, filtered by type, unchanged and unaudited", async () => {
  for (const role of ["admin", "superadmin"]) {
    const all = await list({ role });
    assert.deepEqual(ids(all), [1, 2, 3, 4, 5, 6, 7], role);
    assert.deepEqual(all.audits, [], role);
    assert.deepEqual(ids(await list({ role }, { type: "flood" })), [4], role);
    assert.deepEqual(ids(await list({ role }, { type: "sos" })), [1, 2, 3, 6, 7], role);
    // A stray municipality on a provincial account narrows nothing.
    assert.deepEqual(ids(await list({ role, municipality: "Luna" })), [1, 2, 3, 4, 5, 6, 7], role);
  }
});

test("ordinary users still list only their own reports", async () => {
  for (const role of ["driver", "passenger", "driver_applicant"]) {
    const got = await list({ role, id: "d-luna", municipality: "Luna" });
    assert.deepEqual(ids(got), [1, 4, 5, 6], role);
    assert.deepEqual(got.ownCalls[0]?.slice(0, 2), ["d-luna", undefined], role);
    assert.deepEqual(got.audits, [], role);
  }
  assert.deepEqual(ids(await list({ role: "driver", id: "d-luna" }, { type: "flood" })), [4]);
});

test("detail: a municipal admin gets an in-town SOS, audited", async () => {
  const got = await detail(lunaAdmin, "1");
  assert.equal(got.status, 200);
  assert.equal(got.body.report.id, 1);
  assert.deepEqual(got.audits, [LUNA]);
});

test("detail: out-of-town, no-town, non-SOS and missing rows are 404 (never 403) and unaudited", async () => {
  for (const id of ["2", "3", "4", "5", "7", "999"]) {
    const got = await detail(lunaAdmin, id);
    assert.equal(got.status, 404, id);
    assert.deepEqual(got.body, { error: "Incident not found" }, id);
    assert.deepEqual(got.audits, [], id);
  }
  // A townless municipal admin gets the same 404, even for a row of their own.
  assert.equal((await detail({ role: "municipal_admin", municipality: null, id: "d-luna" }, "1")).status, 404);
  assert.equal((await detail(lunaAdmin, "abc")).status, 400);
});

test("detail: province unchanged; an ordinary user sees only their own report (403 otherwise)", async () => {
  for (const role of ["admin", "superadmin"]) {
    for (const id of ["2", "4"]) assert.equal((await detail({ role }, id)).status, 200, `${role} ${id}`);
    assert.equal((await detail({ role }, "999")).status, 404, role);
  }
  assert.equal((await detail({ role: "driver", id: "d-luna" }, "4")).status, 200);
  assert.equal((await detail({ role: "driver", id: "d-luna" }, "2")).status, 403);
  assert.equal((await detail({ role: "passenger", id: "p-1" }, "1")).status, 403);
  assert.equal((await detail({ role: "driver", id: "d-luna" }, "999")).status, 404);
});

test("what the office wrote when it closed an SOS never reaches the person who reported it", async () => {
  for (const role of ["driver", "driver_applicant", "passenger", "developer"]) {
    const driver = { role, id: "d-luna" };
    const own = [...(await list(driver)).body.reports, (await detail(driver, "1")).body.report] as Row[];
    assert.deepEqual(own.map((r) => [r.id, r.closingResult, r.closingNote]), [1, 4, 5, 6, 1].map((id) => [id, null, null]), role);
  }
  for (const office of [{ role: "admin" }, lunaAdmin]) {
    const seen = [(await list(office, { type: "sos" })).body.reports[0], (await detail(office, "1")).body.report] as Row[];
    for (const r of seen) assert.deepEqual([r.id, r.closingResult, r.closingNote], [1, "false_alarm", "He pressed it for fun."], office.role);
  }
});

test("closing an SOS: how it ended, and a note if there is one", () => {
  const read = (body: unknown) => {
    const parsed = UpdateIncidentBody.safeParse(body);
    return parsed.success ? parsed.data : parsed.error.issues[0]!.message;
  };
  // A page from before an update sends only the status.
  assert.deepEqual(read({ status: "resolved" }), { status: "resolved", closing: null });
  assert.deepEqual(read({ status: "reviewing" }), { status: "reviewing", closing: null });

  assert.deepEqual(read({ status: "resolved", closingResult: "driver_safe" }), { status: "resolved", closing: { result: "driver_safe", note: null } });
  assert.deepEqual(read({ status: "resolved", closingResult: "help_came", closingNote: "  The police took him home. \n" }), {
    status: "resolved",
    closing: { result: "help_came", note: "The police took him home." },
  });
  assert.deepEqual(read({ status: "resolved", closingResult: "other", closingNote: " \n " }), { status: "resolved", closing: { result: "other", note: null } });
  assert.deepEqual(read({ status: "resolved", closingNote: "" }), { status: "resolved", closing: null });

  assert.equal(read({ status: "resolved", closingNote: "Flat tyre." }), "Choose how the SOS ended.");
  assert.equal(read({ status: "resolved", closingResult: "fine" }), "Choose how the SOS ended.");
  assert.equal(read({ status: "reviewing", closingResult: "other" }), "Say how the SOS ended when you close it.");
  assert.equal(read({ status: "reviewing", closingNote: "On the way." }), "Say how the SOS ended when you close it.");
  const long = { status: "resolved", closingResult: "other", closingNote: "x".repeat(300) };
  assert.deepEqual(read({ ...long, closingNote: ` ${long.closingNote} ` }), { status: "resolved", closing: { result: "other", note: long.closingNote } });
  assert.equal(read({ ...long, closingNote: "x".repeat(301) }), "Write at most 300 letters.");
});

test("resolving stays provincial: PATCH's requireRole('admin') still refuses a municipal admin", () => {
  const guard = requireRole("admin");
  for (const [user, allowed] of [
    [{ role: "admin" }, true],
    [{ role: "superadmin" }, true],
    [lunaAdmin, false],
    [{ role: "municipal_admin", municipality: null }, false],
    [{ role: "driver" }, false],
  ] as const) {
    let status = 0;
    let nexted = false;
    const res = {
      status(code: number) {
        status = code;
        return res;
      },
      json() {
        return res;
      },
    };
    guard({ user } as unknown as Request, res as unknown as Response, (() => {
      nexted = true;
    }) as NextFunction);
    assert.equal(nexted, allowed, JSON.stringify(user));
    assert.equal(status, allowed ? 0 : 403, JSON.stringify(user));
  }
});
