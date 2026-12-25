import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { setAuthTokenGetter } from "@workspace/api-client-react";
import { clearPersistedCache } from "@/lib/query-persist";
import { clearNavigationOnSignOut } from "@/lib/navigation-resume";
import { clearChatOutbox } from "@/lib/chat-outbox";
import { resetChatSession } from "@/hooks/useTripChat";
import { forgetEtrikeRoute } from "@/hooks/useSavedEtrikeRoute";
import {
  getAccessToken,
  getSessionIdentity,
  loadStoredSession,
  onSessionChange,
  hasSession,
  signIn as apiSignIn,
  signUp as apiSignUp,
  signOut as apiSignOut,
  requestPasswordReset,
  type AuthUser,
  type SignUpDetails,
} from "@/lib/session";
import type { SessionIdentity } from "@/lib/session-identity";
import { refreshOfficePhone, startOfficePhone } from "@/lib/office-phone";
import { forgetTripsOfThisRun } from "@/lib/trips-this-run";
import { clearRunTaps, setRunTapsOwner, startRunTaps } from "@/lib/run-taps";
import { confirmSignOutWithTaps } from "@/lib/run-taps-sign-out";
import { confirmSignOutWithSos } from "@/lib/sos-sign-out";

/**
 * Authentication for the DRIVER app.
 *
 * Accounts are held in this project's own Postgres and authenticated by the
 * API server — there is no third-party auth provider. Every account created
 * here registers with the "driver" role, along with the vehicle details the
 * driver enters at signup.
 */

type DriverSignUp = Omit<SignUpDetails, "role">;

/**
 * The signed-in account. After an interactive sign-in it is the full login
 * user; after a session restored at app start it is the stored id, role and
 * first letter only (final review B-I2: no name, email or photo is persisted). Screens
 * that show profile details read the profile query instead.
 */
export type AuthContextUser = SessionIdentity & Partial<Omit<AuthUser, "id" | "role">>;

interface AuthContextValue {
  user: AuthContextUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  signInWithPassword: (identifier: string, password: string) => Promise<void>;
  signUpWithPassword: (details: DriverSignUp) => Promise<void>;
  sendPasswordReset: (email: string) => Promise<string>;
  /**
   * Deliberate sign-out. With an SOS on this phone it asks first (Task 44
   * review I4) and does nothing if the driver stays; `sosConfirmed` when the
   * caller already asked (confirmSignOutWithSos).
   *
   * `taps`: the e-jeep driver's taps that were not sent yet. "ask" (default)
   * sends them, and asks when some are left. "delete": the caller already
   * asked. "keep": the session ended without the driver's choice, so they wait
   * for the same driver.
   */
  signOut: (opts?: { sosConfirmed?: boolean; taps?: "ask" | "delete" | "keep" }) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthContextUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [authed, setAuthed] = useState(false);
  const queryClient = useQueryClient();

  // Bridge the generated API client to our token store. Called once; the
  // getter refreshes on demand, so hooks never deal with expiry themselves.
  useEffect(() => {
    setAuthTokenGetter(() => getAccessToken());
    return () => setAuthTokenGetter(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = await loadStoredSession();
      if (cancelled) return;
      if (stored) {
        // Validate by actually obtaining a token. A refused refresh token
        // (401) clears the session, so hasSession() turns false: signed out.
        // A refresh that failed for lack of signal (or a server error) keeps
        // the stored session: the driver stays signed in offline and the
        // refresh is retried when the network returns (lib/network.ts).
        await getAccessToken();
        // Final review B-I2: a restored session knows its account (id and
        // role, from storage; no network), so navigation resume and the SOS
        // owner work after a cold start.
        const identity = hasSession() ? await getSessionIdentity().catch(() => null) : null;
        if (cancelled) return;
        if (identity && hasSession()) setUser((cur) => cur ?? identity);
        setAuthed(hasSession());
      }
      if (!cancelled) setIsLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(
    () =>
      onSessionChange(() => {
        const signedIn = hasSession();
        setAuthed(signedIn);
        // Sign-out or session death (e.g. a revoked refresh token): one
        // account's saved data must never be shown to the next one.
        if (!signedIn) {
          // Final review B-I2: an involuntary session loss forgets the
          // account too, as a deliberate sign-out does.
          setUser(null);
          // Trip chat: forget which chats were fetched this session (rule
          // 16). Unsent messages stay, owner-tagged and unsent (rule 18).
          resetChatSession();
          forgetTripsOfThisRun();
          queryClient.clear();
          void clearPersistedCache().catch(() => undefined);
        }
      }),
    [queryClient],
  );

  // The e-jeep tap list is sent from here, whatever screen is open. A lost
  // session only stops it: the taps stay for the same driver.
  useEffect(() => startRunTaps(queryClient), [queryClient]);
  useEffect(() => {
    setRunTapsOwner(authed ? (user?.id ?? null) : null);
  }, [authed, user?.id]);

  // The office number for the call buttons, in both driver apps.
  useEffect(() => startOfficePhone(), []);
  useEffect(() => {
    if (authed) refreshOfficePhone();
  }, [authed, user?.id]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isLoading,
      isAuthenticated: authed,
      async signInWithPassword(identifier, password) {
        const u = await apiSignIn(identifier, password);
        if (u.role !== "driver") {
          await apiSignOut();
          const reason = u.driverApplicationReason
            ? ` Reason: ${u.driverApplicationReason}`
            : "";
          throw new Error(
            u.driverApplicationStatus === "rejected"
              ? `Your driver application was not approved.${reason}`
              : u.driverApplicationStatus === "revoked"
                ? `Your driver access has been revoked.${reason}`
                : u.role === "driver_applicant"
                  ? "Your driver application is still awaiting approval."
                  : "This account is not approved for the driver app.",
          );
        }
        setUser(u);
        setAuthed(true);
      },
      async signUpWithPassword(details) {
        await apiSignUp({ ...details, role: "driver_applicant" });
        // Applicants cannot enter the driver UI until an administrator grants
        // the driver role. Clear the registration session immediately.
        await apiSignOut();
        setUser(null);
        setAuthed(false);
      },
      sendPasswordReset: requestPasswordReset,
      async signOut(opts) {
        if (!opts?.sosConfirmed && !(await confirmSignOutWithSos())) return;
        if ((opts?.taps ?? "ask") === "ask" && !(await confirmSignOutWithTaps())) return;
        await apiSignOut();
        if (opts?.taps !== "keep") clearRunTaps();
        // Explicit sign-out: unsent chat messages go too (rule 18).
        clearChatOutbox();
        resetChatSession();
        forgetTripsOfThisRun();
        // Clear both the in-memory cache and the copy saved on the device.
        queryClient.clear();
        await clearPersistedCache().catch(() => undefined);
        // Explicit sign-out: the e-trike route kept for a start without signal.
        // An ended session keeps it: it only shows to the same driver.
        await forgetEtrikeRoute();
        // Explicit sign-out only: the navigation resume marker goes too.
        await clearNavigationOnSignOut().catch(() => undefined);
        setUser(null);
        setAuthed(false);
      },
    }),
    [user, isLoading, authed, queryClient],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
