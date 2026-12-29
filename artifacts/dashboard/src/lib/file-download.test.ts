import test from "node:test"
import assert from "node:assert/strict"
import { DownloadError, downloadFile } from "./file-download"

const msg = (status: number | null, body: unknown) => `msg:${status}:${JSON.stringify(body)}`

function opts(fetchFn: typeof fetch, token: string | null = "tok") {
  return {
    url: "https://x/api/file",
    fallbackFilename: "fallback.pdf",
    errorMessage: msg,
    getToken: async () => token,
    fetchFn,
  }
}

test("sends the bearer token and returns the server's filename", async () => {
  let seen: { url: string; init: RequestInit | undefined } | null = null
  const fetchFn = (async (url: string, init?: RequestInit) => {
    seen = { url, init }
    return new Response("data", {
      status: 200,
      headers: { "Content-Disposition": 'attachment; filename="move-trips-20261201-20261217.xlsx"' },
    })
  }) as unknown as typeof fetch
  const out = await downloadFile(opts(fetchFn))
  assert.equal(out.filename, "move-trips-20261201-20261217.xlsx")
  assert.equal(await out.blob.text(), "data")
  assert.equal(seen!.url, "https://x/api/file")
  assert.deepEqual((seen!.init!.headers as Record<string, string>).Authorization, "Bearer tok")
})

test("uses the fallback name without a header and no auth header without a token", async () => {
  let headers: Record<string, string> = { a: "b" }
  const fetchFn = (async (_u: string, init?: RequestInit) => {
    headers = init?.headers as Record<string, string>
    return new Response("x")
  }) as unknown as typeof fetch
  const out = await downloadFile(opts(fetchFn, null))
  assert.equal(out.filename, "fallback.pdf")
  assert.deepEqual(headers, {})
})

test("a JSON error body reaches the message builder", async () => {
  const fetchFn = (async () =>
    new Response(JSON.stringify({ error: "Too many" }), { status: 429 })) as unknown as typeof fetch
  await assert.rejects(downloadFile(opts(fetchFn)), (e: unknown) => {
    assert.ok(e instanceof DownloadError)
    assert.equal((e as Error).message, 'msg:429:{"error":"Too many"}')
    return true
  })
})

test("a non-JSON error body and a network failure", async () => {
  const bad = (async () => new Response("<html>", { status: 502 })) as unknown as typeof fetch
  await assert.rejects(downloadFile(opts(bad)), { message: "msg:502:null" })
  const down = (async () => {
    throw new TypeError("Failed to fetch")
  }) as unknown as typeof fetch
  await assert.rejects(downloadFile(opts(down)), { message: "msg:null:null" })
  // The connection breaks in the middle of the file.
  const broken = (async () =>
    new Response(new ReadableStream({ start: (stream) => stream.error(new TypeError("network error")) }))) as unknown as typeof fetch
  await assert.rejects(downloadFile(opts(broken)), { message: "msg:null:null" })
})
