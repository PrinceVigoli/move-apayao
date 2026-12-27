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
    assert.doesNotMatch(text, /shares GPS|GPS update|GPS fix\./i, file);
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
  // Nothing chosen beforehand: a quick "Send" must not say "accident".
  assert.match(report, /setType\] = useState<[^;]*\| null>\(null\)/);
  assert.match(report, /setSeverity\] = useState<[^;]*\| null>\(null\)/);
  assert.match(report, /disabled=\{missing !== null\}/);
  assert.match(report, /reportDescription\(description, !isFallback\)/);
  assert.match(report, /maxLength=\{REPORT_DETAILS_MAX\}/);
  // Location turned on in the phone's settings counts when they come back.
  assert.match(report, /AppState\.addEventListener\("change"/);
  assert.match(report, /turnOnLocation\(location\)/);
  // A dead connection says "not sent", it does not spin for ever.
  assert.match(report, /answerWithin\(createIncident\(data\), ANSWER_TIMEOUT_MS\)/);
  // For what is not in the list: a lost item, the fare, the driver.
  assert.match(report, /onPress=\{contactSupport\}/);
});

test("the two lists have the names of their rows in My rides, on the page and on every way to it", () => {
  const rides = read("../app/(tabs)/rides.tsx");
  assert.match(rides, /title="E-jeep tickets"[^/]*router\.push\("\/reservations"/);
  assert.match(rides, /title="C-trike trips"[^/]*router\.push\("\/history"/);
  assert.match(read("../app/reservations.tsx"), /<ScreenHeader title="E-jeep tickets" /);
  assert.match(read("../app/history.tsx"), /<ScreenHeader title="C-trike trips" /);
  assert.match(
    read("../app/reservation/[id].tsx"),
    /<Button\s+title="E-jeep tickets"\s+variant="outline"\s+onPress=\{\(\) => router\.push\("\/reservations" as never\)\}/,
  );
  assert.match(
    read("../components/OnDemandBookingScreen.tsx"),
    /accessibilityLabel="C-trike trips"\s+onPress=\{\(\) => router\.push\("\/history"/,
  );
  for (const { file, text } of SOURCES) {
    assert.doesNotMatch(text, /My reservations|(title|Label)="Trip history"/, file);
  }
});

test("the keyboard does not cover a box to write in or its button", () => {
  // Android draws the app behind the keyboard too (edge to edge).
  for (const path of ["../app/report.tsx", "../app/feedback.tsx"]) {
    assert.match(read(path), /<KeyboardAvoidingView[^>]*behavior="padding"/, path);
  }
});

test("signing in, and the cancel and rating sheets, make room for the keyboard on Android too", () => {
  // The app's own window does not get smaller (edge to edge), and the keyboard
  // library switches that off for every Modal. Its view measures both.
  const views = {
    "../app/(auth)/login.tsx": 1,
    "../app/(auth)/signup.tsx": 1,
    "../app/trip/[id].tsx": 2,
    "../app/reservation/[id].tsx": 1,
    "../components/RequiredRatingPrompt.tsx": 1,
  };
  for (const [path, count] of Object.entries(views)) {
    const source = read(path);
    assert.match(source, /import \{ KeyboardAvoidingView \} from "react-native-keyboard-controller";/, path);
    assert.equal(source.match(/<KeyboardAvoidingView\s[^>]*behavior="padding"/g)?.length, count, path);
    assert.doesNotMatch(source, /behavior=\{Platform\.OS/, path);
  }
});

test("the account page shows the server's own reason", () => {
  const account = read("../app/account.tsx");
  assert.doesNotMatch(account, /response\?\.data/);
  assert.equal(account.match(/offlineAwareErrorMessage\(error\)/g)?.length, 3);
  const photo = read("../components/ProfilePhotoEditor.tsx");
  assert.doesNotMatch(photo, /error\.message/);
  assert.match(photo, /offlineAwareErrorMessage\(error\)/);
});
