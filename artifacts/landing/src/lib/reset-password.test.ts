import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resetPassword } from "./reset-password.ts";

/** A server that gives this answer, and what it was sent. */
function server(status: number, body: string) {
  const sent: { url: string; body: unknown }[] = [];
  const send = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return { send, sent };
}
const ask = (send: typeof fetch) =>
  resetPassword("", "tok", "a new password", send);
const answer = (status: number, body: unknown) =>
  ask(server(status, JSON.stringify(body)).send);
/** The new password may be saved already: nobody is told that it did not work. */
const NOT_SURE = {
  ok: false,
  error:
    "We don't know whether that worked. First try to sign in with the new password. If you can't, wait a minute and try again here.",
};
/** What is waiting gets its turn; the clock of a test stands still. */
const soon = () => new Promise((resolve) => setImmediate(resolve));

test("the new password goes to the server with the token of the link", async () => {
  const { send, sent } = server(200, JSON.stringify({ message: "Done." }));
  await resetPassword("https://api.example.test", "tok", "a new password", send);
  assert.deepEqual(sent, [
    {
      url: "https://api.example.test/api/auth/reset-password",
      body: { token: "tok", password: "a new password" },
    },
  ]);
});

test("an office account gets the server's sentence and the way to the admin page", async () => {
  const message =
    "Your password has been changed. You can now sign in on the admin page.";
  const officeSignInUrl = "https://admin.example.test/login";
  assert.deepEqual(await answer(200, { message, officeSignInUrl }), {
    ok: true,
    message,
    officeSignInUrl,
  });
  // The server does not know the address: the sentence stands alone.
  assert.deepEqual(await answer(200, { message, officeSignInUrl: null }), {
    ok: true,
    message,
    officeSignInUrl: null,
  });
});

test("a refused password shows why, in the server's words", async () => {
  const error = "Use at least 12 characters for an office account.";
  assert.deepEqual(await answer(400, { error }), { ok: false, error });
});

test("too many tries: nothing was saved, so the page only asks to wait", async () => {
  const wait = {
    ok: false,
    error: "Too many tries. Wait a minute and try again.",
  };
  assert.deepEqual(await ask(server(429, "Too many requests, please try again later.").send), wait);
  assert.deepEqual(await answer(429, { error: "Too many requests" }), wait);
});

test("the answer is lost on the way: she first tries to sign in with the new password", async () => {
  const lost = (async () => {
    throw new TypeError("Failed to fetch");
  }) as unknown as typeof fetch;
  assert.deepEqual(await ask(lost), NOT_SURE);
});

test("an error in the server can come after the password was saved: she first tries to sign in", async () => {
  assert.deepEqual(await answer(500, { error: "Internal server error" }), NOT_SURE);
  assert.deepEqual(await ask(server(502, "<html>Bad gateway</html>").send), NOT_SURE);
});

test("an answer that can't be read does not say what happened: she first tries to sign in", async () => {
  const answers = {
    "a Wi-Fi that wants a sign-in first": await ask(server(200, "<html>Welcome</html>").send),
    "the page of a proxy": await ask(server(403, "<html>Forbidden</html>").send),
    "no sentence in it": await answer(200, {}),
  };
  for (const [name, given] of Object.entries(answers))
    assert.deepEqual(given, NOT_SURE, name);
});

test("a line that goes quiet is given up after 30 seconds, also in the middle of an answer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const quiet = (signal: AbortSignal) =>
    new Promise<never>((_, refuse) =>
      signal.addEventListener("abort", () => refuse(signal.reason)),
    );
  const lines = {
    "no answer": (_url: string, { signal }: RequestInit) => quiet(signal!),
    "half an answer": async (_url: string, { signal }: RequestInit) => ({
      ok: true,
      status: 200,
      json: () => quiet(signal!),
    }),
  };
  for (const [name, send] of Object.entries(lines)) {
    let given: unknown = "still waiting";
    void ask(send as unknown as typeof fetch).then((result) => (given = result));
    await soon();
    t.mock.timers.tick(29_999);
    await soon();
    assert.equal(given, "still waiting", name);
    t.mock.timers.tick(1);
    await soon();
    assert.deepEqual(given, NOT_SURE, name);
  }
});

test("an answer in time stops the clock", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal: AbortSignal | null | undefined;
  const send = (async (_url: string, init: RequestInit) => {
    signal = init.signal;
    return new Response(JSON.stringify({ message: "Done." }));
  }) as unknown as typeof fetch;
  await ask(send);
  t.mock.timers.tick(60_000);
  assert.equal(signal?.aborted, false);
});

test("a link without its code says where to get a new one: office people have no app", () => {
  const page = readFileSync(new URL("../components/ResetPassword.tsx", import.meta.url), "utf8");
  assert.ok(
    page.includes(
      '"This link is not complete. Open it again from the email, or ask for a new one where you sign in."',
    ),
  );
  assert.doesNotMatch(page, /the app\b/);
});
