/**
 * The passenger's messages over the directions: which ones stand there when
 * the page opens, and what comes after what. One at a time, each of them once.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
import type { ChatMessage } from "./chat-core";

/** What stands on the map at one time: a message, or some that came together. */
export interface MessageTurn {
  messages: readonly ChatMessage[];
  /** Unread when the page opened: it keeps its whole time. */
  fromBefore: boolean;
}

/** For each ride, the newest message that stood on the map in this app run. */
const shownUpTo = new Map<number, number>();

export function noteShown(tripId: number, turn: MessageTurn): void {
  shownUpTo.set(tripId, Math.max(shownUpTo.get(tripId) ?? 0, ...turn.messages.map((m) => m.id)));
}

/** Tests. */
export function forgetShownMessages(): void {
  shownUpTo.clear();
}

/** After "Start trip" the words from before it are about a pickup that is done. */
function stillCounts(trip: { status: string; startedAt?: string | null }, message: ChatMessage): boolean {
  if (trip.status === "accepted") return true;
  return (
    trip.status === "in_progress" && !!trip.startedAt && Date.parse(message.createdAt) >= Date.parse(trip.startedAt)
  );
}

/** When the page opens: the first and the newest unread message that did not stand there yet. */
export function turnsAtOpening(
  trip: { id: number; status: string; startedAt?: string | null },
  chat: { messages: readonly ChatMessage[]; myLastReadId: number },
): readonly MessageTurn[] {
  const after = Math.max(chat.myLastReadId, shownUpTo.get(trip.id) ?? 0);
  const unread = chat.messages
    .filter((m) => !m.mine && m.kind !== "deleted" && m.id > after && stillCounts(trip, m))
    .sort((a, b) => a.id - b.id);
  const ends = unread.length > 1 ? [unread[0], unread[unread.length - 1]] : unread;
  return ends.map((m) => ({ messages: [m], fromBefore: true }));
}

/**
 * Messages that arrive while the page is open. They wait behind those from
 * before the opening, and are told together with others that still wait. An
 * arrival that was told already (`begun`) makes room.
 */
export function withArrivals(
  turns: readonly MessageTurn[],
  arrivals: readonly ChatMessage[],
  begun: MessageTurn | null,
): readonly MessageTurn[] {
  if (arrivals.length === 0) return turns;
  const before = turns.filter((turn) => turn.fromBefore);
  const waiting = turns.filter((turn) => !turn.fromBefore && turn !== begun).flatMap((turn) => turn.messages);
  return [...before, { messages: [...waiting, ...arrivals], fromBefore: false }];
}

/** `turn` had its time, or the driver closed it. */
export function without(turns: readonly MessageTurn[], turn: MessageTurn): readonly MessageTurn[] {
  return turns[0] === turn ? turns.slice(1) : turns;
}
