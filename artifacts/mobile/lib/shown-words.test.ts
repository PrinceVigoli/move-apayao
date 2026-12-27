import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

/** Lines of code of both apps, without comment lines. */
function lines(): { at: string; line: string }[] {
  return ["mobile", "driver"].flatMap((app) =>
    ["app", "components", "lib"].flatMap((folder) => {
      const root = join(import.meta.dirname, "../..", app, folder);
      return readdirSync(root, { recursive: true, encoding: "utf8" })
        .filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".test.ts"))
        .flatMap((file) =>
          readFileSync(join(root, file), "utf8")
            .split(/\r?\n/)
            .map((line, i) => ({ at: `${app}/${folder}/${file}:${i + 1}`, line: line.replace(/ \/\/ .*$/, "") }))
            .filter(({ line }) => !/^\s*(\/\/|\*|\{?\/\*)/.test(line)),
        );
    }),
  );
}

test("in a sentence it is e-jeep, e-trike and c-trike; a capital only begins one", () => {
  const all = lines();
  assert.ok(all.length > 10_000, String(all.length));
  const wrong = all.filter(
    ({ line }) =>
      // The names on a button of Home and of a part of My rides stay as they are written there.
      /[a-z,] (E-jeep|E-trike|C-trike)\b/.test(line.replace(/\b([Tt]ap E-(jeep|trike)|(then|under) E-jeep tickets)\b/g, "")) ||
      /\b[CE]-(Jeep|Trike)s?\b/.test(line),
  );
  assert.deepEqual(wrong.map(({ at, line }) => `${at} ${line.trim()}`), []);
});
