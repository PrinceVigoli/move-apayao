import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { ListAccountDeletionRequestsResponse } from "@workspace/api-zod";
import { db } from "@workspace/db";
import router from "./account-deletion";

const reference = (digit: number) => `${String(digit).repeat(8)}-1111-4111-8111-${"1".repeat(12)}`;

/** Who asked to be deleted, in no order: the number of the request, where it stands, and the day in December. */
const REQUESTS = [
  { number: 3, status: "pending", day: 22 },
  { number: 1, status: "reviewing", day: 20 },
  { number: 5, status: "pending", day: 28 },
  { number: 2, status: "completed", day: 21 },
  { number: 4, status: "completed", day: 24 },
];

/** GET /account-deletion/requests as an admin. The table is played: it keeps what the server asks for, in the order that it asks for. */
async function list(t: TestContext, status?: string) {
  const client = (db as unknown as { $client: { query: unknown } }).$client as { query(asked: { text: string }, params: unknown[]): Promise<unknown> };
  t.mock.method(client, "query", async ({ text }: { text: string }, params: unknown[]) => {
    const wanted = REQUESTS.filter((request) => !/ where /.test(text) || params.includes(request.status));
    const direction = / order by "account_deletion_requests"."requested_at" (asc|desc)/.exec(text)?.[1];
    assert.ok(direction, text);
    wanted.sort((a, b) => (direction === "asc" ? a.day - b.day : b.day - a.day));
    return {
      rows: wanted.map(({ number, status: stands, day }) => [
        reference(number), reference(9), stands, `2026-12-${day} 06:00:00+00`, stands === "completed" ? "2026-12-29 06:00:00+00" : null, null, null, null, "Joel Malana", "joel@example.test", "passenger",
      ]),
    };
  });

  type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...args: unknown[]) => Promise<void> }[] } };
  const { stack } = router as unknown as { stack: Layer[] };
  const got = { status: 200, body: null as any };
  const res = {
    setHeader() {},
    status(code: number) { got.status = code; return res; },
    json(answer: unknown) { got.body = JSON.parse(JSON.stringify(answer)); return res; },
  };
  const route = stack.find((layer) => layer.route?.path === "/account-deletion/requests" && layer.route.methods.get)!.route!;
  await route.stack.at(-1)!.handle({ query: status === undefined ? {} : { status } }, res, (error: unknown) => { throw error; });
  return got;
}

test("open is what the office still has to do, the one that waits longest first", async (t) => {
  const { status, body } = await list(t, "open");
  assert.equal(status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(ListAccountDeletionRequestsResponse.parse(body))), body);
  assert.deepEqual(body.requests.map((request: { reference: string }) => request.reference), [1, 3, 5].map(reference));
});

test("every other choice stays newest first", async (t) => {
  for (const [choice, numbers] of [
    [undefined, [5, 4, 3, 2, 1]],
    ["pending", [5, 3]],
    ["reviewing", [1]],
    ["completed", [4, 2]],
  ] as const) {
    const { body } = await list(t, choice);
    assert.deepEqual(body.requests.map((request: { reference: string }) => request.reference), numbers.map(reference), choice);
  }
  assert.deepEqual(await list(t, "closed"), { status: 400, body: { error: "Invalid status." } });
});
