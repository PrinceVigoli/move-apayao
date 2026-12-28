import {
  ArrowRight,
  BarChart3,
  Building2,
  CalendarClock,
  Check,
  ChevronDown,
  Download,
  ExternalLink,
  FileSpreadsheet,
  History,
  Info,
  Layers,
  Leaf,
  Mail,
  MapPin,
  Navigation,
  Radio,
  Receipt,
  ShieldCheck,
  Smartphone,
  TriangleAlert,
  Users,
  Phone,
  type LucideIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  apps,
  coverage,
  downloadsIntro,
  drivers,
  faqGroups,
  features,
  footer,
  installSteps,
  links,
  appLinks,
  playNote,
  publicContact,
  storesAreLive,
  passengerAppPublic,
  stakeholders,
  type FeatureTag,
} from "@/content/site";
import type { AppLink } from "@/lib/app-links";
import { BrandLockup } from "@/components/Brand";
import { COVERAGE_LINE_STYLE, CoverageMap } from "@/components/CoverageMap";
import { KeepNames } from "@/components/KeepNames";
import { Reveal } from "@/components/Motion";
import { RouteStrip } from "@/components/RouteStrip";
import { coverageLayers } from "@/lib/service-map";
import { useServiceMap } from "@/lib/use-service-map";

const ICONS: Record<string, LucideIcon> = {
  Layers,
  MapPin,
  Users,
  Receipt,
  History,
  TriangleAlert,
};

const TAG_CLASS: Record<FeatureTag, string> = {
  All: "chip",
  "E-jeep": "chip chip-ejeep",
  "E-trike": "chip chip-trike",
  "C-trike": "chip chip-trike",
};


const PARTNER_METRICS = [
  { icon: Radio, value: "Live", label: "Fleet status" },
  { icon: BarChart3, value: "Daily", label: "Service insights" },
  { icon: FileSpreadsheet, value: "CSV", label: "Report exports" },
  { icon: ShieldCheck, value: "Trip-linked", label: "Incident records" },
];

/**
 * Button text for an app link: a download when configured, else a request.
 * Screen readers get the app name through the button's aria-label.
 */
function appCtaLabel(link: AppLink): string {
  if (!link.direct) return "Ask for this app";
  return storesAreLive ? "Get the app" : "Download APK";
}

export function Coverage() {
  const { data, error } = useServiceMap();
  const layers = useMemo(() => coverageLayers(data), [data]);
  const etrikeCount = layers.filter((layer) => layer.kind === "etrike").length;

  return (
    <section id="coverage" className="section-space overflow-hidden bg-background">
      <div className="mx-auto max-w-7xl px-5 sm:px-8">
        <div className="grid gap-12 lg:grid-cols-[0.78fr_1.22fr] lg:items-end">
          <Reveal>
            <p className="eyebrow text-primary">{coverage.eyebrow}</p>
            <h2 className="display section-title max-w-xl">
              <KeepNames text={coverage.title} />{" "}
              <span className="text-primary">
                <KeepNames text={coverage.titleAccent} />
              </span>
            </h2>
            <p className="mt-6 max-w-xl text-base leading-7 text-muted-foreground">
              {coverage.body}
            </p>

            <dl className="coverage-stats mt-10 grid grid-cols-3 gap-3">
              {coverage.stats.map((stat) => (
                <div key={stat.label} className="stat-card">
                  <dt>{stat.label}</dt>
                  <dd>{stat.value}</dd>
                </div>
              ))}
            </dl>

            <p className="callout mt-8">
              <Leaf size={19} aria-hidden="true" />
              {coverage.caveat}
            </p>
            <p className="callout callout-trike mt-3">
              <Navigation size={19} aria-hidden="true" />
              {coverage.ctrikeNote}
            </p>
          </Reveal>

          <Reveal delay={100} className="relative">
            <div className="map-glow" aria-hidden="true" />
            <div className="coverage-shell">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border px-5 py-4 sm:px-6">
                <div>
                  <p className="eyebrow text-primary">
                    E-jeep and e-trike routes
                  </p>
                  <h3 className="mt-1 text-xl font-bold">
                    {data?.ejeep?.name ?? "E-jeep route"}
                    {etrikeCount > 0 &&
                      ` · ${etrikeCount} e-trike route${etrikeCount === 1 ? "" : "s"}`}
                  </h3>
                </div>
                <span className="live-badge">
                  <span aria-hidden="true" />{" "}
                  {error
                    ? "Map unavailable"
                    : layers.length
                      ? "Published routes"
                      : "Not configured"}
                </span>
              </div>
              <CoverageMap layers={layers} />
              <ul
                className="flex flex-wrap gap-x-6 gap-y-2 border-b border-border bg-background px-5 py-3 text-xs font-semibold text-muted-foreground sm:px-6"
                aria-label="Map legend"
              >
                <li className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-6 rounded-full"
                    style={{
                      backgroundColor: COVERAGE_LINE_STYLE.ejeep.color,
                      boxShadow: `0 0 0 1px ${COVERAGE_LINE_STYLE.ejeep.edge}`,
                    }}
                  />
                  E-jeep
                </li>
                <li className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-6 rounded-full"
                    style={{
                      backgroundColor: COVERAGE_LINE_STYLE.etrike.color,
                    }}
                  />
                  E-trike
                </li>
              </ul>
              <div className="bg-background px-5 py-5 sm:px-6">
                <RouteStrip
                  tone="light"
                  name={data?.ejeep?.name ?? null}
                  stops={data?.ejeep?.stops.map((s) => s.name) ?? []}
                />
              </div>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}

export function Features() {
  return (
    <section className="section-space bg-muted/45">
      <div className="mx-auto max-w-7xl px-5 sm:px-8">
        <Reveal className="section-head">
          <p className="eyebrow text-primary">What the app does</p>
          <h2 className="display section-title">
            The passenger app,{" "}
            <span className="text-primary">for all three services.</span>
          </h2>
        </Reveal>

        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((feature, index) => {
            const Icon = ICONS[feature.icon] ?? MapPin;
            return (
              <Reveal key={feature.title} delay={(index % 3) * 80}>
                <article className="feature-card group">
                  <div className="flex items-start justify-between gap-3">
                    <span className="feature-icon" aria-hidden="true">
                      <Icon size={21} />
                    </span>
                    <span className={TAG_CLASS[feature.tag]}>
                      {feature.tag === "All" ? "All services" : feature.tag}
                    </span>
                  </div>
                  <h3 className="mt-8 text-lg font-bold">{feature.title}</h3>
                  <p className="mt-3 text-[15px] leading-7 text-muted-foreground">
                    {feature.body}
                  </p>
                  <span className="feature-line" aria-hidden="true" />
                </article>
              </Reveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function Drivers() {
  const driverLinks: Record<string, AppLink> = {
    lgu: appLinks.driverAndroid,
    ctrike: appLinks.trikeDriverAndroid,
  };

  return (
    <section id="drivers" className="section-space bg-background">
      <div className="mx-auto max-w-7xl px-5 sm:px-8">
        <Reveal>
          <div className="driver-panel on-dark">
            <img
              src="/images/move-apayao-driver.webp"
              alt="A MOVE Apayao e-trike driver standing beside his vehicle on a mountain road"
              className="driver-image"
              loading="lazy"
            />
            <div className="driver-wash" aria-hidden="true" />
            <div
              className="topo-pattern topo-pattern-dark"
              aria-hidden="true"
            />

            <div className="driver-content relative z-10 px-6 py-14 sm:px-12 sm:py-16 lg:px-16 lg:py-20">
              <p className="eyebrow text-accent">{drivers.eyebrow}</p>
              <h2 className="display section-title mt-4 max-w-2xl text-white">
                {drivers.title}{" "}
                <span className="text-accent">
                  <KeepNames text={drivers.titleAccent} />
                </span>
              </h2>
              <p className="mt-6 max-w-xl text-base leading-7 text-white/75">
                {drivers.body}
              </p>

              <div className="driver-apps mt-10 grid gap-4 md:grid-cols-2">
                {drivers.apps.map((app) => {
                  const link = driverLinks[app.id]!;
                  const headingId = `driver-app-${app.id}`;
                  return (
                    <article
                      key={app.id}
                      className="driver-app-card"
                      aria-labelledby={headingId}
                    >
                      <p className="driver-app-audience">{app.audience}</p>
                      <h3 id={headingId}>{app.name}</h3>
                      <ul className="mt-5 grid gap-3">
                        {app.points.map((point) => (
                          <li key={point} className="driver-point">
                            <span aria-hidden="true">
                              <Check size={13} strokeWidth={3} />
                            </span>
                            {point}
                          </li>
                        ))}
                      </ul>
                      <a
                        href={link.href}
                        className="button button-accent mt-6 w-full"
                        aria-label={
                          link.direct
                            ? undefined
                            : `${appCtaLabel(link)}: ${app.name}`
                        }
                      >
                        {link.direct
                          ? `Download ${app.name.replace(/^MOVE /, "")}`
                          : appCtaLabel(link)}
                        <ArrowRight size={17} aria-hidden="true" />
                      </a>
                    </article>
                  );
                })}
              </div>

              <p className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm leading-6 text-white/75">
                {drivers.note}
                <a href="#download" className="text-link text-link-dark">
                  Install steps and app sizes
                  <ArrowRight size={14} aria-hidden="true" />
                </a>
              </p>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

export function Downloads() {
  return (
    <section id="download" className="section-space bg-muted/45">
      <div className="mx-auto max-w-7xl px-5 sm:px-8">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <Reveal className="section-head">
            <p className="eyebrow text-primary">{downloadsIntro.eyebrow}</p>
            <h2 className="display section-title">{downloadsIntro.title}</h2>
            <p className="section-lede">{downloadsIntro.body}</p>
          </Reveal>
          <Reveal delay={80}>
            <p className="chip chip-lg">
              <Smartphone size={15} aria-hidden="true" /> Android only
            </p>
          </Reveal>
        </div>

        <div className="mt-12 grid gap-5 md:grid-cols-3">
          {apps.map((app, index) => {
            const headingId = `app-${app.id}-title`;
            const primary = index === 0 && !app.comingSoon;
            return (
              <Reveal key={app.id} delay={index * 80}>
                <article
                  className={`app-card ${primary ? "app-card-primary" : ""}`}
                  aria-labelledby={headingId}
                >
                  <div className="flex items-start justify-between gap-3">
                    <img
                      src={app.iconSrc}
                      alt=""
                      width={56}
                      height={56}
                      loading="lazy"
                      decoding="async"
                      className="app-icon"
                    />
                    <span className="chip">
                      {/* one child, so the label wraps as one text */}
                      <span>
                        <KeepNames text={app.audience} />
                      </span>
                    </span>
                  </div>
                  <h3 id={headingId} className="mt-6 text-xl font-bold tracking-tight">
                    {app.name}
                  </h3>
                  <p className="mt-2 text-[15px] leading-6 text-muted-foreground">
                    {app.body}
                  </p>
                  {app.comingSoon ? (
                    <p className="app-coming-soon mt-auto">
                      <span className="app-coming-soon-title">Coming soon</span>
                      The passenger app is in testing. It will be available
                      here when it opens to the public.
                    </p>
                  ) : (
                    <>
                      <dl className="app-meta">
                        <div>
                          <dt>Version</dt>
                          <dd>{app.version}</dd>
                        </div>
                        <div>
                          <dt>Size</dt>
                          <dd>{app.size}</dd>
                        </div>
                      </dl>
                      <p className="app-update">{app.update}</p>
                      <a
                        href={app.link.href}
                        className={`button mt-auto w-full ${primary ? "button-primary" : "button-outline"}`}
                        aria-label={`${appCtaLabel(app.link)}: ${app.name}`}
                      >
                        {app.link.direct ? (
                          <Download size={17} aria-hidden="true" />
                        ) : (
                          <Mail size={17} aria-hidden="true" />
                        )}
                        {appCtaLabel(app.link)}
                      </a>
                      {!app.link.direct && (
                        <p className="app-fallback">
                          The download link is not published yet. This button opens
                          an email to the project team.
                        </p>
                      )}
                    </>
                  )}
                </article>
              </Reveal>
            );
          })}
        </div>

        <Reveal delay={60}>
          <div className="install-panel mt-6">
            <div>
              <h3 className="text-xl font-bold tracking-tight">
                How to install an APK
              </h3>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                Installing an APK needs your browser to be allowed to install
                unknown apps.
              </p>
            </div>
            <ol className="install-steps">
              {installSteps.map((step, index) => (
                <li key={step}>
                  <span className="step-number" aria-hidden="true">
                    {index + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
            <p className="install-note">
              <Info size={17} aria-hidden="true" />
              {playNote}
            </p>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

export function Stakeholders() {
  return (
    <section
      id="partners"
      className="section-space on-dark overflow-hidden bg-foreground text-white"
    >
      <div className="mx-auto max-w-7xl px-5 sm:px-8">
        <div className="grid gap-12 lg:grid-cols-[0.82fr_1.18fr] lg:gap-20">
          <Reveal>
            <p className="eyebrow text-accent">{stakeholders.eyebrow}</p>
            <h2 className="display section-title mt-4">
              {stakeholders.title}
            </h2>
            <p className="mt-6 max-w-xl text-base leading-7 text-white/70">
              {stakeholders.body}
            </p>
          </Reveal>

          <div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {PARTNER_METRICS.map((metric, index) => (
                <Reveal key={metric.label} delay={index * 70}>
                  <div className="partner-metric">
                    <metric.icon size={18} aria-hidden="true" />
                    <strong>{metric.value}</strong>
                    <span>{metric.label}</span>
                  </div>
                </Reveal>
              ))}
            </div>

            <div className="mt-4 grid gap-px overflow-hidden rounded-3xl border border-white/10 bg-white/10 sm:grid-cols-2">
              {stakeholders.items.map((item, index) => (
                <Reveal key={item.title} delay={(index % 2) * 70}>
                  <article className="partner-card">
                    <span aria-hidden="true">0{index + 1}</span>
                    <h3>{item.title}</h3>
                    <p>{item.body}</p>
                  </article>
                </Reveal>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function Faq() {
  const [open, setOpen] = useState<string | null>("0-0");

  return (
    <section id="faq" className="section-space bg-muted/45">
      <div className="mx-auto grid max-w-7xl gap-12 px-5 sm:px-8 lg:grid-cols-[0.7fr_1.3fr]">
        <Reveal>
          <div className="lg:sticky lg:top-28">
            <p className="eyebrow text-primary">Questions</p>
            <h2 className="display section-title mt-4">Before you ride.</h2>
            <p className="mt-5 max-w-sm leading-7 text-muted-foreground">
              Straight answers about the e-jeep, trikes, fares, the apps and
              your account.
            </p>
            <nav aria-label="FAQ topics" className="mt-8 flex flex-wrap gap-2">
              {faqGroups.map((group, groupIndex) => (
                <a
                  key={group.title}
                  href={`#faq-group-${groupIndex}`}
                  className="chip chip-link"
                >
                  {group.title}
                </a>
              ))}
            </nav>
          </div>
        </Reveal>

        <div className="grid gap-10">
          {faqGroups.map((group, groupIndex) => (
            <Reveal key={group.title} delay={groupIndex * 60}>
              <div>
                <h3 id={`faq-group-${groupIndex}`} className="faq-group-title">
                  {group.title}
                </h3>
                <div className="faq-list mt-4">
                  {group.items.map((faq, index) => {
                    const key = `${groupIndex}-${index}`;
                    const isOpen = open === key;
                    const panelId = `faq-panel-${key}`;
                    return (
                      <article
                        key={faq.q}
                        className={`faq-item ${isOpen ? "is-open" : ""}`}
                      >
                        <h4>
                          <button
                            type="button"
                            onClick={() => setOpen(isOpen ? null : key)}
                            aria-expanded={isOpen}
                            aria-controls={panelId}
                          >
                            <span>{faq.q}</span>
                            <ChevronDown size={18} aria-hidden="true" />
                          </button>
                        </h4>
                        <div
                          id={panelId}
                          className="faq-answer-grid"
                          style={{ gridTemplateRows: isOpen ? "1fr" : "0fr" }}
                          inert={!isOpen}
                        >
                          <div>
                            <p>{faq.a}</p>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Contact() {
  return (
    <section id="contact" className="section-space bg-background">
      <div className="mx-auto max-w-7xl px-5 sm:px-8">
        <Reveal>
          <div className="contact-panel">
            <div>
              <p className="eyebrow text-primary">Contact and support</p>
              <h2 className="display section-title mt-4 max-w-xl">
                A DOST project for Apayao.
              </h2>
              <p className="mt-5 max-w-xl leading-7 text-muted-foreground">
                Ask about the apps, driver accounts, reservations, trike
                trips, incidents, or your personal data. Never send a password
                or one-time code by email.
              </p>
            </div>
            <div className="contact-grid">
              {publicContact.supportEmail ? <a href={links.email} className="contact-card">
                <span aria-hidden="true">
                  <Mail size={20} />
                </span>
                <small>Service support</small>
                <strong>{publicContact.supportEmail}</strong>
              </a> : <div className="contact-card"><span aria-hidden="true"><Mail size={20} /></span><small>Project support</small><strong>Contact details to be announced</strong></div>}
              {links.phone ? (
                <a href={links.phone} className="contact-card">
                  <span aria-hidden="true">
                    <Phone size={20} />
                  </span>
                  <small>Phone</small>
                  <strong>{publicContact.phone}</strong>
                </a>
              ) : (
                <div className="contact-card">
                  <span aria-hidden="true">
                    <Building2 size={20} />
                  </span>
                  <small>Service area</small>
                  <strong>{publicContact.address}</strong>
                </div>
              )}
              <a
                href={links.officialWebsite}
                target="_blank"
                rel="noreferrer"
                className="contact-card"
              >
                <span aria-hidden="true">
                  <ExternalLink size={20} />
                </span>
                <small>Official DOST website</small>
                <strong>
                  dost.gov.ph
                  <span className="sr-only"> (opens in a new tab)</span>
                </strong>
              </a>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

export function Footer() {
  return (
    <footer className="bg-background">
      <div className="mx-auto max-w-7xl px-5 py-14 sm:px-8">
        <Reveal>
          <div className="download-banner on-dark">
            <div>
              <p className="eyebrow text-accent">Ready when you are</p>
              <h2 className="display mt-3 text-3xl text-white sm:text-4xl">
                {passengerAppPublic
                  ? "One app for the e-jeep, e-trikes and c-trikes."
                  : "Driver apps are ready. The passenger app is coming soon."}
              </h2>
            </div>
            <div className="download-actions flex flex-wrap gap-3">
              {passengerAppPublic ? (
                <>
                  <a href={links.passengerAndroid} className="button button-accent">
                    <Download size={17} aria-hidden="true" />{" "}
                    Passenger app
                  </a>
                  <a href="#download" className="button button-dark-outline">
                    All three apps <ArrowRight size={17} aria-hidden="true" />
                  </a>
                </>
              ) : (
                <a href="#download" className="button button-accent">
                  <Download size={17} aria-hidden="true" /> Driver apps
                </a>
              )}
            </div>
          </div>
        </Reveal>

        <div className="grid gap-10 py-14 md:grid-cols-[1.25fr_0.75fr_0.75fr_0.75fr]">
          <div>
            <BrandLockup />
            <p className="mt-5 max-w-sm text-sm leading-6 text-muted-foreground">
              {footer.support}
            </p>
          </div>

          <nav aria-label="Explore">
            <p className="eyebrow text-foreground">Explore</p>
            <ul className="mt-4 space-y-2 text-sm text-muted-foreground">
              <li>
                <a href="#services">Services</a>
              </li>
              <li>
                <a href="#how">How it works</a>
              </li>
              <li>
                <a href="#coverage">Coverage</a>
              </li>
              <li>
                <a href="#drivers">For drivers</a>
              </li>
              <li>
                <a href="#download">Download</a>
              </li>
              <li>
                <a href="#partners">DOST and partners</a>
              </li>
            </ul>
          </nav>

          <div>
            <p className="eyebrow text-foreground">Contact</p>
            <ul className="mt-4 space-y-2 text-sm text-muted-foreground">
              <li>{footer.org}</li>
              {footer.contactLabel && (
                <li>
                  <a href={links.email}>{footer.contactLabel}</a>
                </li>
              )}
              {footer.phoneLabel && (
                <li>
                  <a href={links.phone}>{footer.phoneLabel}</a>
                </li>
              )}
            </ul>
          </div>

          <div>
            <p className="eyebrow text-foreground">Legal</p>
            <ul className="mt-4 space-y-2 text-sm text-muted-foreground">
              <li>
                <a href="/terms">Terms of Service</a>
              </li>
              <li>
                <a href="/privacy">Privacy Notice</a>
              </li>
              {links.documentation && (
                <li>
                  <a href={links.documentation}>Documentation</a>
                </li>
              )}
            </ul>
          </div>
        </div>

        <div className="flex flex-col gap-2 border-t border-border pt-7 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
          <p>{footer.province}</p>
          <p>
            © {new Date().getFullYear()} {footer.org}. All rights reserved.
          </p>
        </div>
        {/* "!", because index.css takes the underline off every link. */}
        <p className="mt-4 text-xs leading-5 text-muted-foreground [&_a]:underline! [&_a]:underline-offset-2">
          The places you can search in our app come from OpenStreetMap,{" "}
          <a href={links.osmCopyright}>© OpenStreetMap contributors</a>, changed
          and extended by us. <a href={links.placesFile}>Our list</a> is free for
          everyone under the{" "}
          <a href={links.openDatabaseLicense}>Open Database License</a>.
        </p>
      </div>
    </footer>
  );
}
