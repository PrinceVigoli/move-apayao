import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, KeyRound } from "lucide-react";
import { resetPassword } from "@/lib/reset-password";

const API_BASE = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "");

export function ResetPassword() {
  const token = useMemo(
    () => new URLSearchParams(window.location.search).get("token") ?? "",
    [],
  );
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [complete, setComplete] = useState<{
    message: string;
    officeSignInUrl: string | null;
  } | null>(null);
  const completeHeading = useRef<HTMLHeadingElement>(null);

  // The form is gone then: a screen reader goes on at the new heading.
  useEffect(() => completeHeading.current?.focus(), [complete]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    if (!token)
      return setError(
        "This link is not complete. Open it again from the email, or ask for a new one where you sign in.",
      );
    if (password.length < 8)
      return setError("Use at least 8 characters for your new password.");
    if (password !== confirm) return setError("The passwords do not match.");

    setSubmitting(true);
    const result = await resetPassword(API_BASE, token, password);
    setSubmitting(false);
    if (result.ok) setComplete(result);
    else setError(result.error);
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-5 py-12">
      <section className="w-full max-w-md rounded-[2rem] border border-border bg-white p-7 shadow-[0_24px_80px_rgba(15,34,26,0.12)] sm:p-10">
        <a
          href="/"
          className="mb-8 inline-flex items-center gap-2 text-sm font-semibold text-primary hover:underline"
        >
          <ArrowLeft size={16} /> MOVE Apayao
        </a>
        {complete ? (
          <div className="text-center">
            <CheckCircle2 className="mx-auto text-primary" size={54} />
            <h1
              ref={completeHeading}
              tabIndex={-1}
              className="mt-5 text-3xl font-extrabold tracking-tight outline-none!"
            >
              Password updated
            </h1>
            <p className="mt-3 leading-7 text-muted-foreground">
              {complete.message}
            </p>
            {complete.officeSignInUrl && (
              <a
                href={complete.officeSignInUrl}
                className="button button-primary mt-6"
              >
                Open the admin page
              </a>
            )}
          </div>
        ) : (
          <>
            <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary text-white">
              <KeyRound size={26} />
            </div>
            <p className="eyebrow text-primary">Account security</p>
            <h1 className="mt-3 text-3xl font-extrabold tracking-tight">
              Create a new password
            </h1>
            <p className="mt-3 leading-7 text-muted-foreground">
              This secure link can be used once and expires after one hour.
            </p>
            <form onSubmit={submit} className="mt-7 space-y-4">
              <div>
                <label className="block text-sm font-semibold">
                  New password
                  <input
                    type="password"
                    autoComplete="new-password"
                    aria-describedby="new-password-hint"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className="mt-2 w-full rounded-xl border bg-background px-4 py-3 outline-none focus:border-primary"
                  />
                </label>
                <p
                  id="new-password-hint"
                  className="mt-2 text-sm text-muted-foreground"
                >
                  At least 8 characters. Office accounts need at least 12.
                </p>
              </div>
              <label className="block text-sm font-semibold">
                Confirm new password
                <input
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                  className="mt-2 w-full rounded-xl border bg-background px-4 py-3 outline-none focus:border-primary"
                />
              </label>
              {error && (
                <p
                  role="alert"
                  className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700"
                >
                  {error}
                </p>
              )}
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-primary px-5 py-3.5 font-bold text-white transition hover:bg-primary-strong disabled:cursor-not-allowed disabled:opacity-60"
              >
                {submitting ? "Updating…" : "Update password"}
              </button>
            </form>
          </>
        )}
      </section>
    </main>
  );
}
