/**
 * Who a restored session belongs to (final review B-I2), without the network.
 *
 * AuthContext's `user` used to be set only by an interactive sign-in, so after
 * a cold start it stayed null and navigation resume and other user-keyed
 * features did nothing. The session store now keeps the
 * account id and role (never the name, email, phone or photo: the profile is
 * not persisted on purpose) and the restore rebuilds this minimal identity.
 * Of the name only its first letter is kept, for the round profile button.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
export interface SessionIdentity {
  id: string;
  role: string;
  /** First letter of the name. Missing in a session an older build saved. */
  initial?: string;
}

/** Reads a string claim of a JWT without verifying it (the server already did). */
export function jwtStringClaim(token: string | null | undefined, claim: string): string | null {
  if (!token) return null;
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const value = (JSON.parse(globalThis.atob(padded)) as Record<string, unknown>)[claim];
    return typeof value === "string" && value ? value : null;
  } catch {
    return null;
  }
}

/**
 * The identity of a restored session. The stored id and role win; the access
 * token's claims fill gaps (a session saved by an older build has no role
 * stored until its first refresh). A token for a different account than the
 * stored id is ignored. Null when the account id is unknown.
 */
export function restoredSessionIdentity(state: {
  storedId: string | null;
  storedRole: string | null;
  accessToken: string | null;
  storedInitial?: string | null;
}): SessionIdentity | null {
  const tokenId = jwtStringClaim(state.accessToken, "sub");
  const id = state.storedId ?? tokenId;
  if (!id) return null;
  const tokenRole = tokenId === id ? jwtStringClaim(state.accessToken, "role") : null;
  const role = state.storedRole ?? tokenRole;
  if (!role) return null;
  // Saved beside the id: without that nobody can say whose letter it is.
  return state.storedId && state.storedInitial ? { id, role, initial: state.storedInitial } : { id, role };
}
