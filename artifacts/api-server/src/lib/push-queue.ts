import { sendPushToUser } from "./push";

/**
 * Many messages at once, a whole day of e-jeep trips for example. Eight are
 * under way at a time, so that they do not take every connection to the database.
 */
const AT_ONCE = 8;
type PushMessage = Parameters<typeof sendPushToUser>[1];
const waiting: [userId: string, message: PushMessage][] = [];
let sending = 0;

function next(): void {
  while (sending < AT_ONCE && waiting.length > 0) {
    sending += 1;
    // sendPushToUser never fails.
    void sendPushToUser(...waiting.shift()!).finally(() => { sending -= 1; next(); });
  }
}

/**
 * Messages of one change, written while it is being saved. Everything that they
 * need is read inside the transaction, so nothing can fail between "saved" and
 * "sent": a second request for the same change tells nobody again.
 */
export class Outbox {
  private messages: [userId: string, message: PushMessage][] = [];
  add(userId: string, message: PushMessage): void { this.messages.push([userId, message]); }
  /** After the commit. Nobody waits for it. */
  send(): void {
    waiting.push(...this.messages.splice(0));
    next();
  }
}
