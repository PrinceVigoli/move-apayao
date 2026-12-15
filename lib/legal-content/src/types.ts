/**
 * Structured legal documents shared by the website and both apps.
 *
 * Text inside a block may use two inline markers (see parseInline):
 *   **bold**               a bold run
 *   [label](target)        a link; target is a LegalLinkTarget or a URL in
 *                          EXTERNAL_LINK_ALLOWLIST
 */

export type LegalBlock =
  | { type: "p"; text: string }
  | { type: "ul"; items: string[] };

export interface LegalSection {
  /** Unique within the document. Used as the page anchor. */
  id: string;
  /** Unnumbered; renderers number sections with sectionHeading(). */
  title: string;
  blocks: LegalBlock[];
  /** Renderers add the contact details for this audience after the blocks. */
  contact?: "support" | "privacy";
}

export interface LegalDocument {
  key: LegalDocumentKey;
  title: string;
  description: string;
  /** ISO date (YYYY-MM-DD). Equals TERMS_VERSION or PRIVACY_VERSION. */
  version: string;
  lead: string;
  sections: LegalSection[];
}

export type LegalDocumentKey = "terms" | "privacy";

/** Internal link targets a renderer must know how to open. */
export type LegalLinkTarget = "terms" | "privacy" | "delete-account";

export type InlineNode =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "link"; text: string; target: string };
