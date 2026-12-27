import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { splitServiceNames } from "./keep-names.ts";

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("service names stay on one line", () => {
  it("splits a text around the names and loses nothing", () => {
    const title = "Ride the e-jeep, hop on an e-trike, or book a c-trike.";
    const parts = splitServiceNames(title);
    assert.equal(parts.join(""), title);
    assert.deepEqual(
      parts.filter((_, i) => i % 2 === 1),
      ["e-jeep", "e-trike", "c-trike"],
    );
  });

  it("knows the plural, capitals and a text without a name", () => {
    assert.deepEqual(splitServiceNames("LGU E-Jeep and e-trikes"), [
      "LGU ",
      "E-Jeep",
      " and ",
      "e-trikes",
      "",
    ]);
    assert.deepEqual(splitServiceNames("Before you ride."), ["Before you ride."]);
  });

  it("the big headlines and the labels on the app cards use it", () => {
    const top = read("../components/Top.tsx");
    const body = read("../components/Body.tsx");
    assert.match(top, /<h1[^>]*>\s*<KeepNames text=\{hero\.title\} \/>\s*<\/h1>/);
    for (const text of ["coverage.title", "coverage.titleAccent", "drivers.titleAccent", "app.audience"])
      assert.ok(body.includes(`<KeepNames text={${text}} />`), text);
  });
});

describe("the website on a small phone", () => {
  const css = read("../index.css");
  const phone = css.slice(css.indexOf("@media (max-width: 639px)"), css.indexOf("@media (max-width: 399px)"));

  it("the driver photo starts below the last line of the text", () => {
    const photo = Number(/\.driver-image \{[^}]*height: (\d+)px;/.exec(phone)?.[1]);
    const room = Number(/\.driver-content \{[^}]*padding: \S+ \S+ (\d+)px;/.exec(phone)?.[1]);
    assert.ok(photo > 0 && room >= photo + 16, `photo ${photo}, room under the text ${room}`);
  });

  it("a long label on an app card wraps instead of leaving the card", () => {
    assert.match(css, /\.app-card \.chip \{[^}]*flex: 0 1 auto;/);
  });
});
