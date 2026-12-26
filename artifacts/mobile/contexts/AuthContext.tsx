import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { AppState } from "react-native";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { setAuthTokenGetter } from "@workspace/api-client-react";
import { clearPersistedCache } from "@/lib/query-persist";
import { clearChatOutbox } from "@/lib/chat-outbox";
import { driverNote } from "@/lib/driver-note-store";
import { startSession, tokenForRequest } from "@/lib/session-core";
import {
  finishSignOuts,
  getAccessToken,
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

/**
 * Authentication for the PASSENGER app.
 *
 * Accounts are held in this project's own Postgres and authenticated by the
 * API server — there is no third-party auth provider. Every account created
 * here registers with the "passenger" role; drivers use the separate driver
 * app.
 */

type PassengerSignUp = Omit<SignUpDetails, "role">;

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  signInWithPassword: (identifier: string, password: string) => Promise<void>;
  signUpWithPassword: (details: PassengerSignUp) => Promise<void>;
  sendPasswordReset: (email: string) => Promise<string>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [authed, setAuthed] = useState(false);
  const queryClient = useQueryClient();

  // Bridge the generated API client to our token store. Called once; the
  // getter refreshes on demand, so hooks never deal with expiry themselves.
  useEffect(() => {
    setAuthTokenGetter(() => tokenForRequest(getAccessToken, hasSession));
    return () => setAuthTokenGetter(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // A saved session stays signed in without signal. Only the server's
      // 401 ends it: now, or later through onSessionChange.
      const signedIn = await startSession({ load: loadStoredSession, refresh: getAccessToken, hasSession });
      if (cancelled) return;
      if (signedIn) {
        setAuthed(true);
      } else {
        // Final review C minor 5: a cold start with no session never fires
        // onSessionChange, so drop a cache a previous user left behind.
        queryClient.clear();
        void clearPersistedCache().catch(() => undefined);
      }
      setIsLoading(false);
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
        // The session died (e.g. the refresh token was revoked): one user's
        // saved data must never be shown to the next one.
        if (!signedIn) {
          queryClient.clear();
          void clearPersistedCache().catch(() => undefined);
        }
      }),
    [queryClient],
  );

  // A sign-out made without signal: the server hears of it now, or when the
  // signal is back. On a weak signal the phone was never offline: then when
  // the app is opened again.
  useEffect(() => {
    void finishSignOuts();
    const stopOnline = onlineManager.subscribe((online) => {
      if (online) void finishSignOuts();
    });
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") void finishSignOuts();
    });
    return () => {
      stopOnline();
      appState.remove();
    };
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isLoading,
      isAuthenticated: authed,
      async signInWithPassword(identifier, password) {
        const u = await apiSignIn(identifier, password);
        if (u.role !== "passenger") {
          await apiSignOut();
          throw new Error("Please use the app assigned to this account.");
        }
        // Final review C minor 5: the persister has no owner stamp, so a
        // new sign-in never starts from another user's restored cache.
        queryClient.clear();
        await clearPersistedCache().catch(() => undefined);
        setUser(u);
        setAuthed(true);
      },
      async signUpWithPassword(details) {
        const u = await apiSignUp({ ...details, role: "passenger" });
        queryClient.clear();
        await clearPersistedCache().catch(() => undefined);
        setUser(u);
        setAuthed(true);
      },
      sendPasswordReset: requestPasswordReset,
      async signOut() {
        // Explicit sign-out forgets unsent chat messages. An involuntary one
        // (the session died) keeps them, owner-tagged (rule 18).
        clearChatOutbox();
        await apiSignOut();
        // The same for the note for the driver. Not before: a booking that is
        // answered while the sign-out takes its time can still save one.
        driverNote.clear();
        // Clear both the in-memory cache and the copy saved on the device.
        queryClient.clear();
        await clearPersistedCache().catch(() => undefined);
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
