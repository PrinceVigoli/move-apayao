import type { InlineNode, LegalLinkTarget } from "./types";

export const LEGAL_LINK_TARGETS: readonly LegalLinkTarget[] = [
  "terms",
  "privacy",
  "delete-account",
];

/** External URLs a legal document may link to. */
export const EXTERNAL_LINK_ALLOWLIST: readonly string[] = [
  "https://privacy.gov.ph/data-privacy-act/",
  "https://privacy.gov.ph/data-subject-rights/",
];

export function isKnownLinkTarget(target: string): boolean {
  return (
    (LEGAL_LINK_TARGETS as readonly string[]).includes(target) ||
    EXTERNAL_LINK_ALLOWLIST.includes(target)
  );
}

export function isExternalLinkTarget(target: string): boolean {
  return target.startsWith("https://");
}

const MARKER = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

/** Splits marked-up text into text, bold and link runs. */
export function parseInline(text: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let last = 0;
  for (const match of text.matchAll(MARKER)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push({ type: "text", text: text.slice(last, index) });
    if (match[1] !== undefined) {
      nodes.push({ type: "bold", text: match[1] });
    } else {
      nodes.push({ type: "link", text: match[2]!, target: match[3]! });
    }
    last = index + match[0].length;
  }
  if (last < text.length) nodes.push({ type: "text", text: text.slice(last) });
  return nodes;
}
