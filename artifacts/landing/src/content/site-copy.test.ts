import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { APP_AUDIENCES, APP_NAMES } from "./app-names.ts";

// site.ts and the components read import.meta.env and "@/" aliases, so the
// copy is checked as source text rather than imported.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

const site = read("./site.ts");
const top = read("../components/Top.tsx");
const body = read("../components/Body.tsx");
const html = read("../../index.html");

describe("site copy", () => {
  it("uses the contract app names and audiences", () => {
    assert.deepEqual(APP_NAMES, {
      passenger: "MOVE Apayao",
      lguDriver: "MOVE LGU Driver",
      ctrikeDriver: "MOVE C-trike Driver",
    });
    assert.deepEqual(APP_AUDIENCES, {
      lguDriver: "LGU e-jeep and e-trike drivers",
      ctrikeDriver: "Private c-trike drivers",
    });
  });

  it("no page text still describes on-demand e-trikes or the old app names", () => {
    for (const text of [site, top, body, html])
      for (const stale of [
        /MOVE Trike Driver/,
        /MOVE E-Jeep Driver/,
        /Any trike/,
        /E-trike only/,
        /C-trike only/,
        /c-trike or e-trike/i,
      ])
        assert.doesNotMatch(text, stale);
    assert.match(
      html,
      /<meta\s+name="description"\s+content="[^"]*hop on[^"]*c-trike[^"]*"/s,
    );
    assert.match(site, /id: "etrike"/);
    assert.match(site, /id: "ctrike"/);
  });

  it("frames drivers as two apps for three services: one for LGU drivers, one for c-trike drivers (spec §5.8)", () => {
    assert.doesNotMatch(site, /one for each service/i);
    assert.match(
      site,
      /title:"Two driver apps,",titleAccent:"one for LGU drivers, one for c-trike drivers\."/,
    );
  });

  it("keeps the #download anchor the driver apps' wrong-app screen opens (Plan C ruling C1, contract §5)", () => {
    assert.match(body, /<section id="download"/);
  });
});
