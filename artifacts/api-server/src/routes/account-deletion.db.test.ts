import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ListAccountDeletionRequestsResponse } from "@workspace/api-zod";
import { accountTestSkip as skip, createAccountKit, type AccountKit } from "../lib/account-test-kit";

/** GET /account-deletion/requests: the list of the office. Needs TEST_DATABASE_URL. */
let kit: AccountKit;

before(async () => {
  if (!skip) kit = await createAccountKit();
});
after(async () => {
  if (!skip) await kit.close();
});

test("open is what still has to be done, the longest wait first; every other choice stays newest first", { skip }, async () => {
  const admin = await kit.createAccount("admin");
  const ids: string[] = [];
  const request = async (status: string, requestedAt: string) => {
    const { id } = await kit.createAccount("passenger");
    const { rows } = await kit.db.execute<{ id: string }>(kit.sql`
      insert into account_deletion_requests (user_id, status, requested_at, completed_at)
      values (${id}, ${status}, ${requestedAt}, ${status === "completed" ? requestedAt : null}) returning id`);
    ids.push(rows[0]!.id);
    return rows[0]!.id;
  };
  const list = async (query: string): Promise<string[]> => {
    const { status, json } = await kit.call("GET", `/account-deletion/requests?${query}`, admin);
    assert.equal(status, 200, query);
    assert.deepEqual(JSON.parse(JSON.stringify(ListAccountDeletionRequestsResponse.parse(json))), json);
    return json.requests.map((r: { reference: string }) => r.reference);
  };
  try {
    const done = await request("completed", "2001-01-01T00:00:00Z");
    const second = await request("pending", "2001-03-03T00:00:00Z");
    const first = await request("reviewing", "2001-02-02T00:00:00Z");
    const today = await request("pending", new Date().toISOString());

    assert.deepEqual(await list("status=open&limit=1"), [first], "whoever has waited longest is never cut off");
    for (const [query, expected] of [
      ["status=open", [first, second, today]],
      ["status=pending", [today, second]],
      ["status=reviewing", [first]],
      ["status=completed", [done]],
      ["", [today, second, first, done]],
    ] as const) {
      const got = await list(`limit=100&${query}`);
      assert.deepEqual(got.filter((id) => ids.includes(id)), expected, query);
    }
    assert.equal((await kit.call("GET", "/account-deletion/requests?status=closed", admin)).status, 400);
  } finally {
    for (const id of ids) await kit.db.execute(kit.sql`delete from account_deletion_requests where id = ${id}`);
  }
});
