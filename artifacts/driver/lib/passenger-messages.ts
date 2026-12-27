/**
 * What the passenger wrote, for the ride's page. The first message often says
 * where to find them, the newest one what is new.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
import type { ChatMessage } from "./chat-core";
import { messageText } from "./chat-copy";

export interface PassengerMessage {
  id: number;
  text: string;
  /** The most lines it takes; the chat has all of it. */
  lines: number;
  a11y: string;
}

const FIRST_LINES = 3;
const NEWEST_LINES = 2;

function wordsOf(message: ChatMessage): string {
  if (message.photo) return "Sent a photo";
  if (message.kind === "location") return "Shared their location";
  return messageText(message).replace(/\s+/g, " ").trim();
}

export function passengerMessages(
  messages: readonly ChatMessage[],
  fullName: string | null | undefined,
): PassengerMessage[] {
  const from = fullName?.trim().split(/\s+/)[0] || "your passenger";
  const theirs = messages
    .filter((m) => !m.mine && m.kind !== "deleted")
    .map((m) => ({ id: m.id, text: wordsOf(m) }))
    .filter((m) => m.text !== "")
    .sort((a, b) => a.id - b.id);
  const rows = theirs.length > 1 ? [theirs[0], theirs[theirs.length - 1]] : theirs;
  return rows.map((row, i) => ({
    ...row,
    lines: i === 0 ? FIRST_LINES : NEWEST_LINES,
    a11y: `Message from ${from}: ${row.text}`,
  }));
}
