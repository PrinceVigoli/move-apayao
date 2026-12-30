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
const phone = read("../components/ProductPhone.tsx");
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

  it("has a picture for shared links and a square icon for iPhones, in the sizes that the page names", () => {
    const size = (file: string) => {
      const png = readFileSync(new URL(`../../public/${file}`, import.meta.url));
      return [png.readUInt32BE(16), png.readUInt32BE(20)];
    };
    const named = (part: string) => Number(html.match(new RegExp(`og:image:${part}" content="(\\d+)"`))?.[1]);
    assert.deepEqual(html.match(/__SITE_URL__\/share\.png/g)?.length, 2);
    assert.deepEqual(size("share.png"), [named("width"), named("height")]);
    assert.match(html, /rel="apple-touch-icon" href="\/apple-touch-icon\.png"/);
    assert.deepEqual(size("apple-touch-icon.png"), [180, 180]);
  });

  it("does not call the service a pilot", () => {
    for (const text of [site, top, body, phone, html])
      assert.doesNotMatch(text, /pilot/i);
  });

  it("says what the apps do since release 2: get on anywhere, reserve while it runs, no cutoff", () => {
    assert.match(site, /Do I have to wait at a stop\?",a:"No\. You can get on anywhere along the e-jeep's route/);
    assert.match(site, /at a stop or anywhere on the road they follow/);
    assert.match(site, /cancel one until you are on board/);
    for (const stale of [/reservations close/i, /before the cutoff/i, /at their marked stops/i, /wait at a stop for/i, /tap I'm waiting(?! here)/i])
      assert.doesNotMatch(site, stale);
  });

  it("says our places come from OpenStreetMap, and links its rights page, our list and the license", () => {
    const line = body.slice(body.indexOf("The places you can search")).split("</p>")[0]!;
    assert.equal(
      line.replace(/\{" "\}|<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
      "The places you can search in our app come from OpenStreetMap, © OpenStreetMap contributors, changed and extended by us. Our list is free for everyone under the Open Database License.",
    );
    assert.deepEqual(
      [...line.matchAll(/<a href=\{links\.(\w+)\}[^>]*>\s*([^<]+?)\s*<\/a>/g)].map((link) => [link[1], link[2]]),
      [
        ["osmCopyright", "© OpenStreetMap contributors"],
        ["placesFile", "Our list"],
        ["openDatabaseLicense", "Open Database License"],
      ],
    );
    assert.match(site, /osmCopyright: "https:\/\/www\.openstreetmap\.org\/copyright"/);
    assert.match(site, /openDatabaseLicense: "https:\/\/opendatacommons\.org\/licenses\/odbl\/1-0\/"/);
    assert.match(site, /placesFile: `\$\{value\(import\.meta\.env\.VITE_API_URL\)\.replace\(\/\\\/\+\$\/, ""\)\}\/api\/places\/open-data`/);
  });

  it("keeps the #download anchor the driver apps' wrong-app screen opens (Plan C ruling C1, contract §5)", () => {
    assert.match(body, /<section id="download"/);
  });
});
