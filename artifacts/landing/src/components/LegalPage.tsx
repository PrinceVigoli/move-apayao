import {
  ArrowLeft,
  ExternalLink,
  Mail,
  MapPin,
  ShieldCheck,
} from "lucide-react";
import { Fragment, useEffect } from "react";
import {
  isExternalLinkTarget,
  parseInline,
  privacy,
  sectionHeading,
  terms,
  type LegalBlock,
  type LegalDocument,
  type LegalSection,
} from "@workspace/legal-content";
import { BrandLockup } from "@/components/Brand";
import { links, publicContact } from "@/content/site";

/** Internal link targets used in the shared legal text, mapped to site paths. */
const internalPaths: Record<string, string> = {
  terms: "/terms",
  privacy: "/privacy",
  "delete-account": "/delete-account",
};

function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((node, index) => {
        if (node.type === "bold") return <strong key={index}>{node.text}</strong>;
        if (node.type === "link") {
          if (isExternalLinkTarget(node.target)) {
            return (
              <a key={index} href={node.target} target="_blank" rel="noreferrer">
                {node.text} <ExternalLink size={14} />
              </a>
            );
          }
          return (
            <a key={index} href={internalPaths[node.target] ?? "/"}>
              {node.text}
            </a>
          );
        }
        return <Fragment key={index}>{node.text}</Fragment>;
      })}
    </>
  );
}

function Block({ block }: { block: LegalBlock }) {
  if (block.type === "ul") {
    return (
      <ul>
        {block.items.map((item) => (
          <li key={item}>
            <Inline text={item} />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <p>
      <Inline text={block.text} />
    </p>
  );
}

function Section({ index, section }: { index: number; section: LegalSection }) {
  return (
    <section id={section.id} className="legal-section">
      <h2>{sectionHeading(index, section)}</h2>
      {section.blocks.map((block, blockIndex) => (
        <Block key={blockIndex} block={block} />
      ))}
      {section.contact ? <ContactCard privacy={section.contact === "privacy"} /> : null}
    </section>
  );
}

function LegalDocumentPage({ doc }: { doc: LegalDocument }) {
  const kind = doc.key;
  const isPrivacy = kind === "privacy";
  const effectiveVersion = doc.version;
  const lastUpdated = new Intl.DateTimeFormat("en-PH", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Manila" }).format(new Date(`${effectiveVersion}T00:00:00+08:00`));
  const { title, description } = doc;

  useEffect(() => {
    document.title = `${title} | MOVE Apayao`;
    document
      .querySelector<HTMLMetaElement>('meta[name="description"]')
      ?.setAttribute("content", description);
    document
      .querySelector<HTMLLinkElement>('link[rel="canonical"]')
      ?.setAttribute("href", `${window.location.origin}/${kind}`);
  }, [description, kind, title]);

  return (
    <div className="legal-page">
      <header className="legal-header">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <a href="/" aria-label="MOVE Apayao home">
            <BrandLockup />
          </a>
          <a href="/" className="button button-secondary button-sm">
            <ArrowLeft size={16} /> Home
          </a>
        </div>
      </header>
      <main>
        <div className="legal-hero">
          <div className="mx-auto max-w-5xl px-5 py-14 sm:px-8 sm:py-20">
            <p className="eyebrow text-primary">Public legal information</p>
            <h1 className="display mt-4 text-4xl sm:text-6xl">{title}</h1>
            <p className="mt-5 max-w-2xl text-base leading-7 text-muted-foreground sm:text-lg">
              {description}
            </p>
            <div className="legal-meta mt-7">
              <ShieldCheck size={18} /> Effective and last updated {lastUpdated}{" "}
              · Version {effectiveVersion}
            </div>
          </div>
        </div>
        <div className="mx-auto grid max-w-5xl gap-8 px-5 py-10 sm:px-8 lg:grid-cols-[220px_1fr] lg:py-14">
          <aside className="legal-sidebar" aria-label="Legal navigation">
            <a className={!isPrivacy ? "is-active" : ""} href="/terms">
              Terms of Service
            </a>
            <a className={isPrivacy ? "is-active" : ""} href="/privacy">
              Privacy Notice
            </a>
            <a href="/#contact">Contact</a>
            <a href="/delete-account">Delete your account</a>
          </aside>
          <article className="legal-card">
            <p className="legal-lead">
              <Inline text={doc.lead} />
            </p>
            {doc.sections.map((section, index) => (
              <Section key={section.id} index={index} section={section} />
            ))}
          </article>
        </div>
      </main>
      <footer className="border-t border-border bg-background">
        <div className="mx-auto flex max-w-5xl flex-col gap-3 px-5 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p>© {new Date().getFullYear()} MOVE Apayao</p>
          <div className="flex gap-5">
            <a href="/terms">Terms</a>
            <a href="/privacy">Privacy</a>
          </div>
        </div>
      </footer>
    </div>
  );
}

function ContactCard({ privacy = false }: { privacy?: boolean }) {
  const email = privacy
    ? publicContact.privacyEmail
    : publicContact.supportEmail;
  return (
    <div className="legal-contact">
      <strong>{privacy ? "Privacy requests" : "Service support"}</strong>
      <p>{publicContact.operator}</p>
      <p className="flex items-start gap-2">
        <MapPin size={16} /> {publicContact.address}
      </p>
      {email ? (
        <a href={privacy ? links.privacyEmail : links.email}>
          <Mail size={16} /> {email}
        </a>
      ) : (
        <p>
          Project support and privacy contact details will be announced here
          once confirmed.
        </p>
      )}
      <p>Office availability: {publicContact.hours}</p>
    </div>
  );
}

export function TermsPage() {
  return <LegalDocumentPage doc={terms} />;
}

export function PrivacyPage() {
  return <LegalDocumentPage doc={privacy} />;
}
