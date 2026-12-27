/** What most callers need of an answer. */
export interface BackgroundAnswer {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface BackgroundRequest {
  method: string;
  headers: Record<string, string>;
  body?: string;
  /** For the whole request, also while it waits for its turn on the phone. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type BackgroundFetch = (url: string, request: BackgroundRequest) => Promise<BackgroundAnswer>;

/** Throws when what came is no answer of a server. */
function answerOf(xhr: XMLHttpRequest): Response {
  const headers = new Headers();
  for (const line of (xhr.getAllResponseHeaders() ?? "").split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
  }
  // Some answers (204) must not have a body, not even an empty one.
  return new Response(xhr.responseText || null, { status: xhr.status, headers });
}

/**
 * A request whose answer also arrives while the app is not in front. For
 * answers in JSON or text.
 *
 * React Native's fetch hands every answer over with setTimeout, and Android
 * stops the app's timers behind the lock screen and behind other apps. There
 * each answer waited until the driver was back in the app: an SOS sent one
 * more place and then none, and when the 15 minutes of an access token were
 * over, the passengers lost the vehicle. XMLHttpRequest needs no timer.
 */
export function backgroundFetch(url: string, request: BackgroundRequest): Promise<Response> {
  return new Promise((resolve, reject) => {
    const { signal, timeoutMs } = request;
    const xhr = new XMLHttpRequest();
    const stop = () => xhr.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    };
    const failed = () => {
      settle();
      // Stopped by the one who asked: as with fetch, that says nothing about the line.
      reject(
        signal?.aborted
          ? Object.assign(new Error("Aborted"), { name: "AbortError" })
          : new TypeError("Network request failed"),
      );
    };
    if (signal?.aborted) {
      failed();
      return;
    }
    xhr.onload = () => {
      settle();
      try {
        resolve(answerOf(xhr));
      } catch {
        failed();
      }
    };
    xhr.onerror = failed;
    xhr.ontimeout = failed;
    xhr.onabort = failed;
    xhr.open(request.method, url);
    for (const [name, value] of Object.entries(request.headers)) xhr.setRequestHeader(name, value);
    signal?.addEventListener("abort", stop);
    if (timeoutMs) {
      // The phone's own limit also works behind the lock screen, but it starts
      // only when the request leaves, and a sixth one to the same server waits
      // for its turn. The timer counts from now, while the app is in front.
      xhr.timeout = timeoutMs;
      timer = setTimeout(stop, timeoutMs);
    }
    xhr.send(request.body ?? null);
  });
}
