import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const SRC = fileURLToPath(new URL("..", import.meta.url))

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.ts$|^test-support\//.test(file))

const read = (file: string) =>
  ts.createSourceFile(file, readFileSync(join(SRC, file), "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)

const place = (source: ts.SourceFile, node: ts.Node) =>
  `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`

/** Every text that a page can show or a screen reader can say, with the place where it stands. */
function visibleTexts(source: ts.SourceFile): { at: string; text: string }[] {
  const found: { at: string; text: string }[] = []
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return
    if (ts.isJsxAttribute(node) && /class(name)?$/i.test(node.name.getText(source))) return
    const text = ts.isJsxText(node) || ts.isStringLiteralLike(node)
      ? node.text
      : ts.isTemplateExpression(node)
        ? node.head.text + node.templateSpans.map((span) => `…${span.literal.text}`).join("")
        : ""
    // A word without a blank that starts small, or with a slash, is a code or an address.
    if (ts.isJsxText(node) || /\s/.test(text.trim()) || /^[A-Z]/.test(text)) {
      found.push({ at: place(source, node), text: text.replace(/\s+/g, " ").trim() })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found.filter(({ text }) => text)
}

const PROGRAMMERS_WORDS =
  /\bAPIs?\b|\bdemo data\b|\blive values\b|\bplaceholder data\b|\bendpoints?\b|\bmetadata\b|\bJSON\b|\bsync(ed|ing|hron\w+)?\b|\bJWT\b|\bPostGIS\b|\bpnpm\b|\bVITE_/i

test("no page speaks the language of programmers", () => {
  const texts = files.map(read).flatMap(visibleTexts)
  assert.ok(texts.length > 2000, `only ${texts.length} texts found`)
  assert.deepEqual(texts.filter(({ text }) => PROGRAMMERS_WORDS.test(text)).map(({ at, text }) => `${at} ${text}`), [])
})

/** Where a date is written in another way on purpose. */
const OWN_DATES: Record<string, string> = {
  "lib/dates.ts": "the one way to write a date",
  "lib/cancellation.ts": "manilaDate gives 2026-12-28, the value of date fields and of requests to the server",
  "components/ui/calendar.tsx": "a ready-made calendar that no page uses",
}

/** `count.toLocaleString()` groups the digits of a number; on a date it is an own way to write it. */
function isOwnDate(node: ts.Node, source: ts.SourceFile): boolean {
  if (ts.isIdentifier(node) && node.text === "DateTimeFormat") return true
  // The passenger app's way, from the shared client.
  if (ts.isImportSpecifier(node)) return /^formatManila(Time|Day)$/.test((node.propertyName ?? node.name).text)
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false
  const method = node.expression.name.text
  if (method === "toLocaleDateString" || method === "toLocaleTimeString") return true
  if (method !== "toLocaleString") return false
  return (
    /\bnew Date\b|date|time|day|since|\bnow\b|At$/i.test(node.expression.expression.getText(source)) ||
    /\b(year|month|day|hour|minute|dateStyle|timeStyle|timeZone)\b/.test(node.arguments.map((part) => part.getText(source)).join())
  )
}

test("every date is written by lib/dates.ts", () => {
  const found: string[] = []
  const used = new Set<string>()
  for (const source of files.map(read)) {
    const visit = (node: ts.Node) => {
      if (isOwnDate(node, source)) {
        if (Object.hasOwn(OWN_DATES, source.fileName)) used.add(source.fileName)
        else found.push(place(source, node))
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  assert.deepEqual(found, [])
  assert.deepEqual([...used].sort(), Object.keys(OWN_DATES).sort(), "an exception that is not needed any more")
})
