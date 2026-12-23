import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { APP_NAMES } from "../content/app-names.ts";
import {
  appLink,
  emailLink,
  pilotAccessSubject,
  storesLive,
  trimmed,
} from "./app-links.ts";

const SUPPORT = "support@moveapayao.com";
const TRIKE_SUBJECT = pilotAccessSubject(APP_NAMES.ctrikeDriver);

describe("pilotAccessSubject", () => {
  it("names the app the pilot access is for", () => {
    assert.equal(
      pilotAccessSubject("MOVE C-trike Driver"),
      "MOVE C-trike Driver pilot access",
    );
  });
});

describe("trimmed", () => {
  it("trims and treats a missing value as empty", () => {
    assert.equal(trimmed("  https://x.test/a.apk \n"), "https://x.test/a.apk");
    assert.equal(trimmed(undefined), "");
    assert.equal(trimmed("   "), "");
  });
});

describe("emailLink", () => {
  it("encodes the subject", () => {
    assert.equal(
      emailLink(SUPPORT, TRIKE_SUBJECT),
      "mailto:support@moveapayao.com?subject=MOVE%20C-trike%20Driver%20pilot%20access",
    );
  });

  it("omits the subject when none is given", () => {
    assert.equal(emailLink(SUPPORT), "mailto:support@moveapayao.com");
  });

  it("falls back to the contact section without an email address", () => {
    assert.equal(emailLink("", TRIKE_SUBJECT), "#contact");
  });
});

describe("appLink", () => {
  it("uses the configured download URL", () => {
    assert.deepEqual(
      appLink(" https://moveapayao.com/downloads/move-apayao-trike-driver.apk ", SUPPORT, TRIKE_SUBJECT),
      { href: "https://moveapayao.com/downloads/move-apayao-trike-driver.apk", direct: true },
    );
  });

  it("falls back to a pilot-access email when the URL is missing or blank", () => {
    const expected = {
      href: `mailto:${SUPPORT}?subject=${encodeURIComponent(TRIKE_SUBJECT)}`,
      direct: false,
    };
    assert.deepEqual(appLink(undefined, SUPPORT, TRIKE_SUBJECT), expected);
    assert.deepEqual(appLink("   ", SUPPORT, TRIKE_SUBJECT), expected);
  });

  it("falls back to the contact section when no support email is set either", () => {
    assert.deepEqual(appLink("", "", TRIKE_SUBJECT), {
      href: "#contact",
      direct: false,
    });
  });
});

describe("storesLive", () => {
  const both = {
    VITE_PASSENGER_ANDROID_URL: "https://play.example/passenger",
    VITE_DRIVER_ANDROID_URL: "https://play.example/driver",
  };

  it("needs the flag and both passenger and LGU Driver URLs", () => {
    assert.equal(storesLive({ VITE_STORES_LIVE: "true", ...both }), true);
    assert.equal(storesLive({ VITE_STORES_LIVE: "false", ...both }), false);
    assert.equal(storesLive({ ...both }), false);
    assert.equal(
      storesLive({ VITE_STORES_LIVE: "true", VITE_PASSENGER_ANDROID_URL: both.VITE_PASSENGER_ANDROID_URL }),
      false,
    );
    assert.equal(
      storesLive({ VITE_STORES_LIVE: "true", ...both, VITE_DRIVER_ANDROID_URL: "  " }),
      false,
    );
  });

  it("does not require the C-trike Driver URL", () => {
    assert.equal(
      storesLive({ VITE_STORES_LIVE: "true", ...both, VITE_TRIKE_DRIVER_ANDROID_URL: "" }),
      true,
    );
    assert.equal(
      storesLive({ VITE_STORES_LIVE: "false", ...both, VITE_TRIKE_DRIVER_ANDROID_URL: "https://play.example/trike" }),
      false,
    );
  });
});
