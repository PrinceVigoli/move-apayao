import assert from "node:assert/strict";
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
const answer = (status: number, body: unknown) =>
  resetPassword("", "tok", "a new password", server(status, JSON.stringify(body)).send);
const TRY_AGAIN =
  "That did not work. Check your connection, wait a minute and try again.";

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

test("when the server can't be asked, nobody is told that the link is bad", async () => {
  const offline = (async () => {
    throw new TypeError("Failed to fetch");
  }) as unknown as typeof fetch;
  const answers = {
    "no signal": await resetPassword("", "tok", "a new password", offline),
    "too many tries": await resetPassword("", "tok", "a new password", server(429, "Too many requests, please try again later.").send),
    "the server is down": await resetPassword("", "tok", "a new password", server(502, "<html>Bad gateway</html>").send),
    "an error in the server": await answer(500, { error: "Internal server error" }),
    "a Wi-Fi that wants a sign-in first": await resetPassword("", "tok", "a new password", server(200, "<html>Welcome</html>").send),
  };
  for (const [name, given] of Object.entries(answers))
    assert.deepEqual(given, { ok: false, error: TRY_AGAIN }, name);
});
