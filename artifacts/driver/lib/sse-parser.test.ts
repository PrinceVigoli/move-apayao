import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createSseParser } from "./sse-parser";

describe("createSseParser", () => {
  it("parses events from a growing response text, only once each", () => {
    const p = createSseParser();
    let text = "retry: 3000\n: connected\n\n";
    assert.deepEqual(p.feed(text), []);
    assert.equal(p.retryMs, 3000);
    text += 'id: 5\nevent: message\ndata: {"id":5}\n\n';
    text += 'event: read\ndata: {"lastReadId":4}\n';
    assert.deepEqual(p.feed(text), [{ event: "message", data: '{"id":5}', id: "5" }]);
    text += "\n";
    assert.deepEqual(p.feed(text), [{ event: "read", data: '{"lastReadId":4}', id: null }]);
    assert.equal(p.lastEventId, "5");
  });

  it("joins multi-line data, strips one leading space and defaults the event name", () => {
    const p = createSseParser();
    assert.deepEqual(p.feed("data:  a\ndata:b\n\n"), [{ event: "message", data: " a\nb", id: null }]);
  });

  it("handles CRLF, comments, and events without data", () => {
    const p = createSseParser();
    assert.deepEqual(p.feed(": hi\r\nevent: ping\r\n\r\nevent: x\r\ndata: 1\r\n\r\n"), [
      { event: "x", data: "1", id: null },
    ]);
  });

  it("an event split across chunks waits for its blank line", () => {
    const p = createSseParser();
    let t = "event: closed\nda";
    assert.deepEqual(p.feed(t), []);
    t += 'ta: {"reason":"cancelled"}\n\n';
    assert.deepEqual(p.feed(t), [{ event: "closed", data: '{"reason":"cancelled"}', id: null }]);
  });

  it("reset starts over for a new connection", () => {
    const p = createSseParser();
    p.feed("id: 9\ndata: x\n\n");
    p.reset();
    assert.deepEqual(p.feed("data: y\n\n"), [{ event: "message", data: "y", id: null }]);
    assert.equal(p.lastEventId, "9", "the last event id survives a reconnect");
  });

  it("ignores an invalid retry", () => {
    const p = createSseParser();
    p.feed("retry: soon\n\n");
    assert.equal(p.retryMs, null);
  });
});
