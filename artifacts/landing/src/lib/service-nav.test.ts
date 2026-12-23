import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isModifiedClick, serviceFromHash, serviceHash } from "./service-nav.ts";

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
