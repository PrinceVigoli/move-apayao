import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("a call that failed and that nobody waited for does not end the server", () => {
  const server = (first: string) => `
    ${first}
    void Promise.reject(new Error("made up"));
    setTimeout(() => console.log("still here"), 50);
  `;
  const run = (code: string) =>
    spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { encoding: "utf8", env: { ...process.env, NODE_ENV: "production" } });
  assert.doesNotMatch(run(server("")).stdout, /still here/, "what Node does by itself");
  const { stdout, status } = run(server(`(await import(${JSON.stringify(new URL("./stay-up.ts", import.meta.url).href)})).stayUp();`));
  assert.match(stdout, /"msg":"A call failed that nobody waited for".*\n(.*\n)*still here/);
  assert.equal(status, 0);
});
