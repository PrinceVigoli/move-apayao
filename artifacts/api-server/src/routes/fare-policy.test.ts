import assert from "node:assert/strict";
import { test } from "node:test";
import router from "./fare-policy";

const FARES = { name: "Fares of 2027", baseFare: 40, perKmFare: 8, minimumFare: 40, extraPassengerFare: 10 };

/** PUT /admin/fare-policy with something that never comes as far as the database. */
async function save(body: unknown) {
  type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...args: unknown[]) => Promise<void> }[] } };
  const { stack } = router as unknown as { stack: Layer[] };
  const got = { status: 200, body: null as unknown };
  const res = {
    status(code: number) { got.status = code; return res; },
    json(answer: unknown) { got.body = answer; return res; },
  };
  const route = stack.find((layer) => layer.route?.path === "/admin/fare-policy" && layer.route.methods.put)!.route!;
  await route.stack.at(-1)!.handle({ body, user: { id: "admin-1" } }, res);
  return got;
}

test("fares that are not allowed: the office reads a plain sentence, whatever is wrong with them", async () => {
  for (const wrong of [{ baseFare: 10_001 }, { perKmFare: -1 }, { minimumFare: "40" }, { extraPassengerFare: undefined }, { name: "x" }]) {
    assert.deepEqual(await save({ ...FARES, ...wrong }), { status: 400, body: { error: "These fares can't be saved." } }, JSON.stringify(wrong));
  }
  assert.equal((await save(undefined)).status, 400);
});
