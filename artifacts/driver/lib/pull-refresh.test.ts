import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { QueryClient, QueryObserver, onlineManager } from "@tanstack/react-query";

import { doneOrOffline } from "./pull-refresh";

/** A list that is open on the screen, and what its server does. */
function openList(answer: () => Promise<string>) {
  const client = new QueryClient();
  // As the app's provider does it: the client hears when the signal is back.
  client.mount();
  client.setQueryData(["trips"], "old");
  // Three more tries, as on the phone. Under node there would be none.
  const list = new QueryObserver(client, { queryKey: ["trips"], queryFn: answer, staleTime: Infinity, retry: 3, retryDelay: 1 });
  const close = list.subscribe(() => undefined);
  return { list, close: () => (close(), client.unmount(), client.clear()) };
}
const settled = async (promise: Promise<unknown>) => {
  let done = false;
  void promise.then(() => (done = true));
  await new Promise((r) => setTimeout(r, 30));
  return done;
};

afterEach(() => onlineManager.setOnline(true));

test("without signal the spinner goes away at once, and the list still comes when the signal is back", { timeout: 5_000 }, async () => {
  const { list, close } = openList(async () => "new");
  onlineManager.setOnline(false);
  const pulled = list.refetch();
  assert.equal(await settled(doneOrOffline(pulled)), true);
  // React Query itself waits for the signal.
  assert.equal(await settled(pulled), false);
  onlineManager.setOnline(true);
  await pulled;
  assert.equal(list.getCurrentResult().data, "new");
  close();
});

test("the signal goes while the list loads: the spinner goes too", async () => {
  let lose!: (error: Error) => void;
  const { list, close } = openList(() => new Promise((_, reject) => (lose = reject)));
  const pulled = list.refetch();
  const spinner = doneOrOffline(pulled);
  assert.equal(await settled(spinner), false);
  onlineManager.setOnline(false);
  lose(new TypeError("Network request failed"));
  assert.equal(await settled(spinner), true);
  assert.equal(await settled(pulled), false);
  close();
});

test("with signal it turns until the answer is there, also a bad one", async () => {
  let answer!: (list: string) => void;
  const { list, close } = openList(() => new Promise((resolve) => (answer = resolve)));
  const spinner = doneOrOffline(list.refetch());
  assert.equal(await settled(spinner), false);
  answer("new");
  assert.equal(await settled(spinner), true);
  assert.equal(await settled(doneOrOffline(Promise.reject(new Error("500")))), true);
  close();
});

test("wiring: every pull ends that way", () => {
  const hook = readFileSync(new URL("../hooks/usePullToRefresh.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(hook, /void doneOrOffline\(Promise\.resolve\(\)\.then\(refetch\)\)\.then\(\(\) => \{\n\s*if \(mounted\.current\) setRefreshing\(false\);/);
});
