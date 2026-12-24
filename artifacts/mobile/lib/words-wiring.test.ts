/** The words a passenger reads, over the whole app. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");

const SOURCES = ["app", "components", "lib", "hooks", "constants", "contexts"].flatMap((folder) => {
  const root = fileURLToPath(new URL(`../${folder}`, import.meta.url));
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.ts$/.test(file))
    .map((file) => ({ file: `${folder}/${file}`, text: readFileSync(`${root}/${file}`, "utf8") }));
});

test("no word that passengers must not see, anywhere in the app", () => {
  assert.ok(SOURCES.length > 150, `only ${SOURCES.length} files found`);
  for (const { file, text } of SOURCES) {
    // The server's codes (OUTSIDE_PILOT_SERVICE_AREA) are not words on a screen.
    assert.doesNotMatch(text, /\bpilots?\b/i, file);
    assert.doesNotMatch(text, /\bPINs?\b/, file);
    assert.doesNotMatch(text, /available in a future update/i, file);
    assert.doesNotMatch(text, /You(?:'|’|&apos;)re offline/i, file);
    assert.doesNotMatch(text, /maps? downloaded/i, file);
    assert.doesNotMatch(text, /operations team|fleet issue|danger zone/i, file);
  }
});

test("the report page: 911 first, plain words, and the truth about what was sent", () => {
  const report = read("../app/report.tsx");
  const at = (needle: string) => {
    const index = report.indexOf(needle);
    assert.notEqual(index, -1, needle);
    return index;
  };
  assert.ok(at('title="Call 911"') < at("What happened?"));
  // The same name as the row in Profile that opens it.
  assert.ok(at('title="Report a ride issue"') > 0);
  assert.match(read("../app/(tabs)/profile.tsx"), /title="Report a ride issue"/);
  // The phone buzzes "done" only when the report has arrived.
  assert.ok(at("NotificationFeedbackType.Success") > at("onSuccess"));
  assert.match(report, /onError: \(error\) =>[\s\S]{0,120}offlineAwareErrorMessage\(error/);
  assert.match(report, /Your report is still here\./);
  assert.match(report, /Linking\.openURL\("tel:911"\)\.catch\(/);
});

test("the account page shows the server's own reason", () => {
  const account = read("../app/account.tsx");
  assert.doesNotMatch(account, /response\?\.data/);
  assert.equal(account.match(/offlineAwareErrorMessage\(error\)/g)?.length, 3);
});
