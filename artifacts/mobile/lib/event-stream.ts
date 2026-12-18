import { createSseParser, type SseEvent } from "@/lib/sse-parser";

/**
 * A Server-Sent Events connection read with XMLHttpRequest.
 *
 * React Native has no built-in EventSource and its fetch streaming support is
 * unreliable across engines, so the stream is read with a plain XHR and its
 * growing `responseText` is parsed (lib/sse-parser.ts). Works in Expo Go and
 * EAS builds without a native dependency. Used by the trip tracking and trip
 * chat streams.
 *
 * It never reconnects by itself: the caller decides from `onOpen` and
 * `onEnd`, because the right answer differs per stream (the chat must stop
 * for good after `closed`, for example).
 */
export interface EventStreamHandlers {
  /** The response headers arrived with this HTTP status. */
  onOpen?: (status: number) => void;
  onEvent: (event: SseEvent) => void;
  /** The connection ended: `error` (network) or `ended` (the server closed it). Not called after close(). */
  onEnd?: (why: "error" | "ended", status: number) => void;
}

export interface EventStreamHandle {
  /** Closes the connection; no handler runs after this. */
  close(): void;
}

export function openEventStream(
  url: string,
  headers: Record<string, string>,
  handlers: EventStreamHandlers,
): EventStreamHandle {
  const parser = createSseParser();
  const xhr = new XMLHttpRequest();
  let closed = false;
  let opened = false;

  const close = () => {
    if (closed) return;
    closed = true;
    try {
      xhr.abort();
    } catch {
      /* noop */
    }
  };

  xhr.open("GET", url, true);
  xhr.setRequestHeader("Accept", "text/event-stream");
  for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);

  const announceOpen = () => {
    // Status 0 is a network failure before any headers (readyState jumps to
    // DONE): not an open. onerror reports it through onEnd instead (review m9).
    if (opened || closed || xhr.status === 0) return;
    opened = true;
    handlers.onOpen?.(xhr.status);
  };

  xhr.onreadystatechange = () => {
    if (xhr.readyState >= XMLHttpRequest.HEADERS_RECEIVED) announceOpen();
  };

  const drain = () => {
    if (closed || !xhr.responseText || xhr.status !== 200) return;
    for (const event of parser.feed(xhr.responseText)) {
      if (closed) return;
      handlers.onEvent(event);
    }
  };

  xhr.onprogress = drain;

  xhr.onerror = () => {
    if (closed) return;
    closed = true;
    handlers.onEnd?.("error", xhr.status);
  };

  xhr.onload = () => {
    if (closed) return;
    announceOpen();
    drain();
    if (closed) return;
    closed = true;
    handlers.onEnd?.("ended", xhr.status);
  };

  xhr.send();
  return { close };
}
