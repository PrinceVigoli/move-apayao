import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ETRIKE_WAIT_STATUSES } from "@workspace/db";

const spec = readFileSync(new URL("../../../../lib/api-spec/openapi.yaml", import.meta.url), "utf8").replace(/\r\n/g, "\n");

const OPS: [string, string, string][] = [
  ["listEtrikeRoutes", "get", "/etrike/routes"], ["getEtrikeRoute", "get", "/etrike/routes/{id}"],
  ["createEtrikeWait", "post", "/etrike/waits"], ["cancelEtrikeWait", "post", "/etrike/waits/{id}/cancel"],
  ["getCurrentEtrikeWait", "get", "/etrike/waits/current"], ["getMyEtrikeRoute", "get", "/drivers/me/etrike-route"],
  ["setMyEtrikeFull", "put", "/drivers/me/etrike-full"], ["adminListEtrikeRoutes", "get", "/admin/etrike/routes"],
  ["adminCreateEtrikeRoute", "post", "/admin/etrike/routes"], ["adminUpdateEtrikeRoute", "patch", "/admin/etrike/routes/{id}"],
  ["adminReplaceEtrikeStops", "put", "/admin/etrike/routes/{id}/stops"], ["adminAssignEtrikeDriver", "post", "/admin/etrike/routes/{id}/drivers"],
  ["adminUnassignEtrikeDriver", "delete", "/admin/etrike/routes/{id}/drivers/{vehicleId}"],
  ["adminGetEtrikeWaitStats", "get", "/admin/etrike/routes/{id}/waits"], ["getPublicServiceMap", "get", "/public/service-map"],
];

test("every contract operation is in the spec under its path and method", () => {
  for (const [op, method, path] of OPS) {
    const at = spec.indexOf(`\n  ${path}:\n`);
    assert.ok(at >= 0, `path ${path}`);
    const block = spec.slice(at, spec.indexOf(`\n  /`, at + 3));
    assert.ok(block.includes(`\n    ${method}:`) && block.includes(`operationId: ${op}`), `${op} ${method} ${path}`);
  }
});

test("EtrikeWait.status is the schema's status list", () => {
  const start = spec.indexOf("\n    EtrikeWait:\n");
  assert.ok(start >= 0);
  const block = spec.slice(start + 1).split(/\n    (?=[A-Za-z])/)[0]; // up to the next schema at 4 spaces
  const values: string[] = [];
  for (const line of block.slice(block.indexOf("enum:")).split("\n").slice(1)) {
    const m = /^\s+- "?([a-z_]+)"?$/.exec(line);
    if (!m) break;
    values.push(m[1]);
  }
  assert.deepEqual(values, [...ETRIKE_WAIT_STATUSES]);
});
