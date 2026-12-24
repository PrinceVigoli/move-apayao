import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

// The photo screens need React Native, which these node tests cannot load, so
// their wiring is checked in source.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const chat = read("../app/trip/[id]/chat.tsx");
const image = read("../components/ChatPhotoImage.tsx");
const bubble = read("../components/ChatPhotoBubble.tsx");
const preview = read("../components/ChatPhotoPreview.tsx");
const viewer = read("../components/ChatPhotoViewer.tsx");
const draft = read("../hooks/useChatPhotoDraft.ts");

test("no camera or gallery button unless the server said it takes photos", () => {
  assert.match(chat, /const photosAllowed = chatPhotosAllowed\(snapshot\);/);
  const buttons = chat.match(/\{photosAllowed && \(([\s\S]*?)\n {14}\)\}/)?.[1] ?? "";
  assert.match(buttons, /icon="camera"/);
  assert.match(buttons, /icon="image"/);
  assert.equal(chat.match(/icon="camera"/g)?.length, 1, "nowhere else");
  assert.equal(chat.match(/icon="image"/g)?.length, 1, "nowhere else");
});

test("the buttons are left of the message box, say what they do, and are off with the quick replies", () => {
  const row = chat.slice(chat.indexOf("<View style={styles.inputRow}>"));
  const at = (what: string) => {
    const i = row.indexOf(what);
    assert.ok(i >= 0, what);
    return i;
  };
  assert.ok(at('accessibilityLabel="Take a photo"') < at('accessibilityLabel="Choose a photo"'));
  assert.ok(at('accessibilityLabel="Choose a photo"') < at("<TextInput"));
  assert.equal(row.match(/disabled=\{!composer\.canSendPhoto\}/g)?.length, 2);
  assert.match(row, /\{CAMERA_WORKS && \(\s*<IconButton\s+icon="camera"/, "Android 9 and older only choose a photo");
});

test("a message is a photo before anything else: no link, no old-app sentence", () => {
  assert.match(chat, /const segments = m\.kind === "text" && m\.body && !m\.photo \? splitLinks\(m\.body\) : null;/);
  assert.ok(chat.indexOf("if (m.photo) {") < chat.indexOf("onPress={isLocation ?"), "before the text bubble");
  assert.match(chat, /arrivalAnnouncement\(driverLabel, newest\)/);
  assert.doesNotMatch(chat, /says: /);
});

test("received photos stay in memory only and need the passenger's own token", () => {
  assert.match(image, /cachePolicy="memory"/);
  assert.match(image, /Authorization: `Bearer \$\{token\}`/);
  for (const src of [image, bubble, preview, viewer, draft, chat]) {
    assert.doesNotMatch(src, /cachePolicy="(?:disk|memory-disk)"/);
    assert.doesNotMatch(src, /downloadAsync|prefetch|writeAsStringAsync/);
  }
  assert.doesNotMatch(read("./chat-photo.ts"), /downloadAsync|writeAsStringAsync/);
  for (const src of [bubble, preview, viewer]) assert.doesNotMatch(src, /from "expo-image"/, "only ChatPhotoImage loads");
});

test("a photo whose token cannot be read does not keep loading", () => {
  assert.match(image, /const next = await getToken\(\)\.catch\(\(\) => null\);/);
});

test("a photo that needed signal follows the phone's signal, and leftovers wait at most a day for the camera", () => {
  assert.match(image, /watchSignal\(signal\.current, offline, state\);\s*signal\.current = watch;\s*if \(again\) retry\(\);\s*\}, \[offline, state, retry\]\);/);
  const photo = read("./chat-photo.ts");
  assert.match(photo, /setItem\(PICK_KEY, JSON\.stringify\(\{ \.\.\.mark, atMs: Date\.now\(\) \}\)\)/);
  assert.match(photo, /waiting: async \(\) => photoStillComing\(await AsyncStorage\.getItem\(PICK_KEY\), Date\.now\(\)\)/);
});

test("nothing is sent before 'Send photo', in the approved words and order", () => {
  const words = ["Send this photo?", '"Send photo"', '"Retake" : "Choose another"', '"Cancel"'].map((w) => preview.indexOf(w));
  assert.ok(words.every((i) => i >= 0), String(words));
  assert.deepEqual([...words].sort((a, b) => a - b), words);
  assert.match(preview, /<BottomSheet>/, "a tap beside the sheet does not lose the photo");
  // Into the outbox at one place, reached from "Send photo" only.
  assert.equal(draft.match(/enqueueChatPhoto\(/g)?.length, 1);
  const queue = draft.slice(draft.indexOf("const queue = async"), draft.indexOf("const send = async"));
  assert.match(queue, /enqueueChatPhoto\(/);
  assert.equal(draft.match(/\bqueue\(/g)?.length, 1);
  assert.match(draft.slice(draft.indexOf("const send = async")), /await queue\(photo\)/);
  assert.equal(chat.match(/draft\.send\(\)/g)?.length, 1);
  assert.match(chat, /<ChatPhotoPreview[\s\S]*?onSend=\{\(\) => void draft\.send\(\)\}/);
  assert.match(preview, /label="Send photo"[^>]*onPress=\{props\.onSend\}/);
});

test("leaving the chat right after 'Send photo' does not lose the photo", () => {
  // Android's Back button while it is being made small; "Cancel" still cancels.
  assert.match(preview, /onRequestClose=\{\(\) => !preparing && onCancel\(\)\}/);
  assert.match(preview, /label="Cancel"[^>]*onPress=\{onCancel\}/);
  assert.match(draft, /return \(\) => \{\s*mounted\.current = false;[^}]*if \(!sending\.current\) show\(null\);\s*\};/);
  assert.match(draft, /enqueueChatPhoto\(tripId, ownerId, small, wanted\)/);
  // The chat is gone: a photo that could not be queued says so, unless they cancelled or signed out.
  const send = draft.slice(draft.indexOf("const send = async"));
  assert.match(send, /const wanted = shown\.current === photo;[\s\S]*show\(null\);\s*if \(wanted && failed\) Alert\.alert\("Photo not sent", failed\);/);
  assert.match(draft, /case "signed_out":\s*return mounted\.current \? NO_ACCOUNT_TEXT : null;/);
});

test("a photo or text that gave up can be sent again or deleted", () => {
  const press = chat.match(/const pendingPress = [\s\S]*?\n  \};/)?.[0] ?? "";
  assert.doesNotMatch(press, /gave_up"\) \{\s*retryChatMessage/, "a tap does not send it at once");
  assert.match(press, /text: `Delete \$\{what\}`, style: "destructive", onPress: \(\) => discardChatMessage\(item\.clientMessageId\)/);
  assert.match(press, /\{ text: "Keep", style: "cancel" \}/);
  assert.match(press, /\.\.\.\(gaveUp \? \[\{ text: "Send again", onPress: \(\) => retryChatMessage\(item\.clientMessageId\) \}\] : \[\]\)/);
  assert.match(chat, /const unsentHint = "Double tap for options";/);
});

test("two quick taps on Send photo send it once: the second tap is stopped before any redraw", () => {
  const send = draft.slice(draft.indexOf("const send = async"));
  assert.match(send, /if \(!photo \|\| sending\.current \|\| !allowed\.current\) return;\s*sending\.current = true;/);
  assert.ok(send.indexOf("sending.current = true") < send.indexOf("await"), "set before the first wait");
});

test("the camera is asked for only when it is tapped, and a refusal shows the way", () => {
  const photo = read("./chat-photo.ts");
  assert.equal(photo.match(/requestCameraPermissionsAsync/g)?.length, 1);
  assert.match(photo, /if \(mark\.source === "camera" && !\(await ImagePicker\.requestCameraPermissionsAsync\(\)\)\.granted\)/);
  assert.match(draft, /"Turn on the camera in your phone settings, or choose a photo instead\."/);
  assert.match(draft, /text: "Open settings", onPress: \(\) => void Linking\.openSettings\(\)/);
});

test("a photo Android brings back after a restart shows only in the chat it was taken for", () => {
  const photo = read("./chat-photo.ts");
  assert.match(photo, /if \(!mark \|\| mark\.tripId !== tripId \|\| mark\.ownerId !== ownerId\) return null;/);
  assert.ok(photo.indexOf("AsyncStorage.setItem(PICK_KEY") < photo.indexOf("ImagePicker.launchCameraAsync"), "saved before the camera opens");
  assert.match(draft, /photoFromBeforeRestart\(tripId, ownerId\)/);
});

test("the photo preview never covers a new fare to answer; without signal a saved question does not hide it", () => {
  assert.match(chat, /\{draft\.photo && \(offline \|\| fareQuestionKey\(trip\) === null\) && \(\s*<ChatPhotoPreview/);
});

test("the full screen photo can be pinched on Android, where a Modal needs its own gesture root", () => {
  assert.match(viewer, /<Modal[\s\S]*<GestureHandlerRootView[\s\S]*<GestureDetector/);
  assert.match(viewer, /Gesture\.Pinch\(\)/);
  assert.match(viewer, /title="Close"/);
});

test("app permissions: the camera, but no microphone and no access to all photos", async () => {
  const { expo } = JSON.parse(read("../app.json"));
  const options = expo.plugins.find((p: unknown) => Array.isArray(p) && p[0] === "expo-image-picker")[1];
  assert.deepEqual(options, {
    photosPermission: "Choose a photo for your profile or to send to your driver.",
    cameraPermission: "Take a photo to send to your driver.",
    microphonePermission: false,
  });
  // The real plugin of the installed package: what it takes out of the app beside app.json's own list.
  const { withAndroidImagePickerPermissions } = createRequire(import.meta.url)("expo-image-picker/plugin/build/withImagePicker");
  const out = withAndroidImagePickerPermissions(expo, options);
  const written = await out.mods.android.manifest({
    ...out,
    modResults: { manifest: { $: {} } },
    modRequest: { platform: "android", modName: "manifest", nextMod: (x: unknown) => x },
  });
  const removed: string[] = written.modResults.manifest["uses-permission"]
    .filter((p: { $: Record<string, string> }) => p.$["tools:node"] === "remove")
    .map((p: { $: Record<string, string> }) => p.$["android:name"]);
  const blocked = [...expo.android.blockedPermissions, ...removed].map((p) => p.replace("android.permission.", ""));
  assert.equal(blocked.includes("CAMERA"), false);
  for (const name of ["RECORD_AUDIO", "READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO", "READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE"]) {
    assert.ok(blocked.includes(name), name);
  }
});

test("Android makes no backup of trips, chat and unsent photos", () => {
  // They are deleted at sign-out; a copy in the Google account would stay.
  const config = createRequire(import.meta.url)("../app.config.js")();
  assert.equal(config.android.allowBackup, false);
});
