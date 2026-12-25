import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const field = (page: string, label: string) => {
  const at = page.indexOf(`label="${label}"`);
  return page.slice(page.lastIndexOf("<", at), page.indexOf("/>", at));
};

test("sign-in: Next goes to the password, and Go signs in", () => {
  const login = read("../app/(auth)/login.tsx");
  const name = field(login, "Email or phone");
  assert.match(name, /returnKeyType="next"/);
  assert.match(name, /submitBehavior="submit"/, "the keyboard stays open");
  assert.match(name, /onSubmitEditing=\{\(\) => passwordField\.current\?\.focus\(\)\}/);
  const password = field(login, "Password");
  assert.match(password, /ref=\{passwordField\}/);
  assert.match(password, /returnKeyType="go"/);
  assert.match(password, /onSubmitEditing=\{handleLogin\}/);
  // The keyboard and the button together still sign in once.
  assert.match(login, /if \(inFlight\.current\) return;/);
});

test("sign-in: an old error goes away when the person types again", () => {
  const login = read("../app/(auth)/login.tsx");
  for (const label of ["Email or phone", "Password"]) assert.match(field(login, label), /typed\(set\w+\)|setError\(null\)/, label);
  assert.match(login, /const typed = [\s\S]{0,160}setError\(null\);/);
});

test("sign-up: an old error goes away when the person corrects it", () => {
  const page = read("../app/(auth)/signup.tsx");
  for (const label of ["Full name", "Email", "Phone (optional)", "Password"]) {
    assert.match(field(page, label), /onChangeText=\{typed\(set\w+\)\}/, label);
  }
  assert.doesNotMatch(page, /onChangeText=\{set/);
  assert.match(page, /const typed = [\s\S]{0,160}setError\(null\);/);
});

test("the shared field hands its ref to the box itself", () => {
  const shared = read("../components/ui/FormField.tsx");
  assert.match(shared, /ref\?: React\.Ref<TextInput>;/);
  assert.match(shared, /<TextInput[^>]*\{\.\.\.props\}/);
});
