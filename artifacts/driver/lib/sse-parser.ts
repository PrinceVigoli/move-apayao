/**
 * Server-Sent Events parser for a stream read with XMLHttpRequest.
 *
 * React Native has no EventSource, so the app reads `text/event-stream` with
 * a plain XHR and parses its growing `responseText` (see lib/event-stream.ts).
 * Plain TypeScript with no React Native imports so it can be unit tested with
 * node:test.
 */

export interface SseEvent {
  /** `event:` field; "message" when absent. */
  event: string;
  /** `data:` lines joined with "\n". */
  data: string;
  /** `id:` field of this event, if it had one. */
  id: string | null;
}

export interface SseParser {
  /**
   * Feeds the whole response text received so far (XHR `responseText`); only
   * the part not seen yet is parsed. Returns the events completed by it.
   */
  feed(responseText: string): SseEvent[];
  /** Starts over for a new connection. `lastEventId` is kept for the reconnect. */
  reset(): void;
  /** The last `id:` seen on any connection (for Last-Event-ID). */
  readonly lastEventId: string | null;
  /** The server's last `retry:` value in ms, if any. */
  readonly retryMs: number | null;
}

export function createSseParser(): SseParser {
  let seen = 0;
  let buffer = "";
  let lastEventId: string | null = null;
  let retryMs: number | null = null;

  const parseBlock = (block: string): SseEvent | null => {
    let event = "message";
    let id: string | null = null;
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line === "" || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
      else if (field === "id") {
        if (!value.includes("\0")) {
          id = value;
          lastEventId = value;
        }
      } else if (field === "retry") {
        if (/^\d+$/.test(value)) retryMs = Number(value);
      }
    }
    // Per the SSE rules, a block with no data dispatches nothing.
    if (data.length === 0) return null;
    return { event, data: data.join("\n"), id };
  };

  return {
    feed(responseText: string): SseEvent[] {
      if (responseText.length < seen) {
        // A new response on the same parser: start over.
        seen = 0;
        buffer = "";
      }
      buffer += responseText.slice(seen);
      seen = responseText.length;
      // CRLF or CR line ends; a CR at the very end waits for a possible LF.
      buffer = buffer.replace(/\r\n|\r(?!$)/g, "\n");
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      const events: SseEvent[] = [];
      for (const block of blocks) {
        const ev = parseBlock(block);
        if (ev) events.push(ev);
      }
      return events;
    },
    reset() {
      seen = 0;
      buffer = "";
    },
    get lastEventId() {
      return lastEventId;
    },
    get retryMs() {
      return retryMs;
    },
  };
}
