/**
 * A browser shows nothing before the style sheets in the head of a page have arrived. The opening screen in index.html
 * brings its own colours, so the big style sheet is only asked for in the head and used at the end of the page: the
 * opening screen is there at once, and the program still waits for the style sheet.
 */
export function openingFirst(html: string): string {
  const sheet = /<link rel="stylesheet" crossorigin href="[^"]+">/.exec(html)?.[0]
  if (!sheet)
    throw new Error("index.html: the style sheet of the page is not where Vite used to put it (opening-first.ts)")
  return html
    .replace(sheet, sheet.replace('rel="stylesheet"', 'rel="preload" as="style"'))
    .replace("</body>", `  ${sheet}\n  </body>`)
}
