/**
 * Sends the new password for the link of an email and says what the page
 * shows next. No `import.meta.env` and no DOM, so plain Node can test it.
 */
export type ResetResult =
  /** `message` is the server's: only it knows whether this is an office account. */
  | { ok: true; message: string; officeSignInUrl: string | null }
  | { ok: false; error: string };

const ANSWER_LIMIT_MS = 30_000;

export async function resetPassword(
  apiBase: string,
  token: string,
  password: string,
  send: typeof fetch = fetch,
): Promise<ResetResult> {
  // Not AbortSignal.timeout: older browsers don't have it.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ANSWER_LIMIT_MS);
  try {
    const response = await send(`${apiBase}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password }),
      signal: controller.signal,
    });
    if (response.status === 429)
      return {
        ok: false,
        error: "Too many tries. Wait a minute and try again.",
      };
    const body = await response.json();
    if (response.ok && typeof body.message === "string") {
      const { message, officeSignInUrl = null } = body;
      return { ok: true, message, officeSignInUrl };
    }
    if (response.status < 500 && typeof body.error === "string")
      return { ok: false, error: body.error };
  } catch {
    // No signal, no answer in time or the page of a proxy.
  } finally {
    clearTimeout(timer);
  }
  // The server saves the new password before it answers.
  return {
    ok: false,
    error:
      "We don't know whether that worked. First try to sign in with the new password. If you can't, wait a minute and try again here.",
  };
}
