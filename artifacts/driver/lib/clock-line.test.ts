/** What scrolls stops below the phone's clock line; it never runs through it. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8").replace(/\r\n/g, "\n");
const files = ["app", "components"].flatMap((dir) =>
  readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => `${dir}/${name.replace(/\\/g, "/")}`),
);

/** Each `contentContainerStyle={…}` of a page, whole. */
function contentStyles(source: string): string[] {
  return source.split("contentContainerStyle={").slice(1).map((rest) => {
    let depth = 1;
    let end = 0;
    while (depth > 0) depth += { "{": 1, "}": -1 }[rest[end++]!] ?? 0;
    return rest.slice(0, end);
  });
}

test("no page keeps clear of the clock inside what scrolls: that scrolls away", () => {
  for (const file of files) {
    for (const style of contentStyles(read(file))) assert.doesNotMatch(style, /insets\.top/, file);
  }
});

test("the page around it keeps clear of the clock instead", () => {
  const pages = [
    "app/(auth)/login.tsx",
    "app/(auth)/signup.tsx",
    "components/EtrikeRoutePanel.tsx",
    "components/LocationGate.tsx",
    "components/MunicipalityGate.tsx",
    "components/NotAssignedView.tsx",
    "components/ReconsentGate.tsx",
    "components/SosScreen.tsx",
    "components/ui/TabScreen.tsx",
  ];
  for (const page of pages) {
    // A view with the clock's height above it, still open where the scrolling part begins.
    assert.match(
      read(page),
      /\bpaddingTop: (insets\.top( \+ barHeight)?|top) \}(?:(?!<\/View>|<\/KeyboardAvoidingView>)[\s\S])*?<(Form)?ScrollView\b/,
      page,
    );
  }
});
