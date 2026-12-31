import { sendPushToUser } from "./push";

type PushMessage = Parameters<typeof sendPushToUser>[1];
type ToSend = [userId: string, message: PushMessage];

/**
 * Many messages at once, a whole day of e-jeep trips for example. Eight are
 * under way at a time, so that they do not take every connection to the database,
 * and one for each person: "runs after all" must not be there before "cancelled".
 * `send` never fails.
 */
export function pushQueue(send: (...one: ToSend) => Promise<void>, atOnce = 8): (messages: ToSend[]) => void {
  const waiting: ToSend[] = [];
  const underWay = new Set<string>();
  const next = (): void => {
    while (underWay.size < atOnce) {
      const at = waiting.findIndex(([userId]) => !underWay.has(userId));
      if (at < 0) return;
      const [[userId, message]] = waiting.splice(at, 1) as [ToSend];
      underWay.add(userId);
      void send(userId, message).finally(() => { underWay.delete(userId); next(); });
    }
  };
  return (messages) => { waiting.push(...messages); next(); };
}
const sendAll = pushQueue(sendPushToUser);

/**
 * Messages of one change, written while it is being saved. Everything that they
 * need is read inside the transaction, so nothing can fail between "saved" and
 * "sent": a second request for the same change tells nobody again.
 */
export class Outbox {
  private messages: ToSend[] = [];
  add(userId: string, message: PushMessage): void { this.messages.push([userId, message]); }
  /** After the commit. Nobody waits for it. */
  send(): void { sendAll(this.messages.splice(0)); }
}
