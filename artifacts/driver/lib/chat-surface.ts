/**
 * Which trip's chat is on screen right now (Part 26, Trike Driver app): the
 * chat screen itself, or the navigation screen, which shows its own message
 * banner. Used to hide the system banner for that chat's pushes, and to not
 * stack a second chat screen when one of its pushes is tapped (review m4).
 * Plain TypeScript, unit tested in lib/chat-surface.test.ts.
 */

export type ChatSurfaceKind = "chat" | "nav";

let surface: { tripId: number; kind: ChatSurfaceKind } | null = null;
let claims = 0;

/**
 * Marks `tripId`'s chat as on screen; the returned release clears it only if
 * no other screen claimed since (the chat screen opening over the navigation
 * screen claims before the navigation screen's blur releases).
 */
export function claimChatSurface(tripId: number, kind: ChatSurfaceKind): () => void {
  const claim = ++claims;
  surface = { tripId, kind };
  return () => {
    if (claims === claim) surface = null;
  };
}

export function chatSurface(): { tripId: number; kind: ChatSurfaceKind } | null {
  return surface;
}

/** A foreground chat push for this trip shows no system banner. */
export function chatPushOnScreen(tripId: number | null): boolean {
  return tripId !== null && surface?.tripId === tripId;
}

/** That trip's chat screen is already the one showing: a tap on its push opens nothing new. */
export function chatScreenShowing(tripId: number): boolean {
  return surface?.tripId === tripId && surface.kind === "chat";
}

// A chat push was tapped this launch: it takes precedence over reopening the
// navigation screen after a cold start, which would otherwise land on top of
// the chat the driver tapped into (review m5). The navigation marker stays,
// and the chat's trip screen offers navigation anyway.
let chatPushTapped = false;

export function noteChatPushTapped(): void {
  chatPushTapped = true;
}

export function chatPushTappedThisLaunch(): boolean {
  return chatPushTapped;
}

/** Tests. */
export function resetChatSurface(): void {
  surface = null;
  claims = 0;
  chatPushTapped = false;
}
