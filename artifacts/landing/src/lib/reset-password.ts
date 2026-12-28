/**
 * Sends the new password for the link of an e-mail and says what the page
 * shows next. No `import.meta.env` and no DOM, so plain Node can test it.
 */
export type ResetResult =
  /** `message` is the server's: only it knows whether this is an office account. */
  | { ok: true; message: string; officeSignInUrl: string | null }
  | { ok: false; error: string };

export async function resetPassword(
  apiBase: string,
  token: string,
  password: string,
  send: typeof fetch = fetch,
): Promise<ResetResult> {
  try {
    const response = await send(`${apiBase}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password }),
    });
    const body = await response.json();
    if (response.ok && typeof body.message === "string") {
      const { message, officeSignInUrl = null } = body;
      return { ok: true, message, officeSignInUrl };
    }
    if (response.status < 500 && typeof body.error === "string")
      return { ok: false, error: body.error };
  } catch {
    // No signal, too many tries (plain text) or the error page of a proxy.
  }
  return {
    ok: false,
    error:
      "That did not work. Check your connection, wait a minute and try again.",
  };
}
