import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isModifiedClick,
  pageAnchorFromHash,
  serviceFromHash,
  serviceHash,
} from "./service-nav.ts";

const IDS = ["ejeep", "etrike", "ctrike"] as const;

describe("serviceHash", () => {
  it("builds the How it works hash", () => {
    assert.equal(serviceHash("trike"), "#how-trike");
    assert.equal(serviceHash("ejeep"), "#how-ejeep");
  });
});

describe("serviceFromHash", () => {
  it("reads a known service", () => {
    assert.equal(serviceFromHash("#how-ejeep", IDS), "ejeep");
    assert.equal(serviceFromHash("#how-trike", IDS), "ctrike");
    assert.equal(serviceFromHash("#how-etrike", IDS), "etrike");
  });

  it("keeps old #how-trike links working: they open the C-trike tab", () => {
    assert.equal(serviceFromHash("#how-trike", IDS), "ctrike");
    assert.equal(serviceFromHash("#how-etrike", IDS), "etrike");
    assert.equal(serviceFromHash("#how-ctrike", IDS), "ctrike");
    assert.equal(serviceFromHash("#how-trike", ["ejeep"] as const), null);
  });

  it("ignores other hashes", () => {
    assert.equal(serviceFromHash("", IDS), null);
    assert.equal(serviceFromHash("#how", IDS), null);
    assert.equal(serviceFromHash("#how-", IDS), null);
    assert.equal(serviceFromHash("#how-bus", IDS), null);
    assert.equal(serviceFromHash("#download", IDS), null);
    assert.equal(serviceFromHash("how-trike", IDS), null);
  });
});

describe("pageAnchorFromHash", () => {
  it("returns the section id a load-time hash points at, such as the driver apps' /#download link", () => {
    assert.equal(pageAnchorFromHash("#download"), "download");
    assert.equal(pageAnchorFromHash("#coverage"), "coverage");
  });

  it("leaves service tab hashes to serviceFromHash", () => {
    assert.equal(pageAnchorFromHash("#how-ejeep"), null);
    assert.equal(pageAnchorFromHash("#how-trike"), null);
  });

  it("ignores empty or malformed hashes", () => {
    assert.equal(pageAnchorFromHash(""), null);
    assert.equal(pageAnchorFromHash("#"), null);
    assert.equal(pageAnchorFromHash("download"), null);
    assert.equal(pageAnchorFromHash("#%E0%A4%A"), null);
  });

  it("decodes an encoded id", () => {
    assert.equal(pageAnchorFromHash("#how%20it"), "how it");
  });
});

describe("isModifiedClick", () => {
  const plain = {
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
  };

  it("handles a plain left click in the page", () => {
    assert.equal(isModifiedClick(plain), false);
  });

  it("leaves new-tab and other clicks to the browser", () => {
    assert.equal(isModifiedClick({ ...plain, button: 1 }), true);
    assert.equal(isModifiedClick({ ...plain, ctrlKey: true }), true);
    assert.equal(isModifiedClick({ ...plain, metaKey: true }), true);
    assert.equal(isModifiedClick({ ...plain, shiftKey: true }), true);
    assert.equal(isModifiedClick({ ...plain, altKey: true }), true);
  });
});
