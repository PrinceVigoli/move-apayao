import {
  Armchair,
  ArrowRight,
  CalendarClock,
  CarFront,
  CheckCircle2,
  Download,
  Hand,
  Info,
  MapPin,
  Menu,
  Navigation,
  Receipt,
  ShieldCheck,
  Signpost,
  Smartphone,
  Ticket,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  hero,
  howItWorks,
  links,
  services,
  servicesIntro,
  storesAreLive,
  passengerAppPublic,
  type ServiceId,
} from "@/content/site";
import { ILOCANO_READY, LANGUAGES } from "@/content/i18n";
import { BrandLockup } from "@/components/Brand";
import { KeepNames } from "@/components/KeepNames";
import { Reveal } from "@/components/Motion";
import { ProductPhone } from "@/components/ProductPhone";
import {
  isModifiedClick,
  pageAnchorFromHash,
  serviceFromHash,
  serviceHash,
  SHOW_SERVICE_EVENT,
} from "@/lib/service-nav";

const NAV = [
  { href: "#services", label: "Services" },
  { href: "#how", label: "How it works" },
  { href: "#coverage", label: "Coverage" },
  { href: "#drivers", label: "For drivers" },
  { href: "#faq", label: "FAQ" },
  { href: "#contact", label: "Contact" },
];

const SERVICE_ICONS: Record<ServiceId, LucideIcon> = {
  ejeep: CalendarClock,
  etrike: Signpost,
  ctrike: Navigation,
};

const STEP_ICONS: Record<ServiceId, LucideIcon[]> = {
  ejeep: [Smartphone, CalendarClock, Armchair, Ticket],
  etrike: [Signpost, MapPin, Hand, Ticket],
  ctrike: [MapPin, Receipt, Users, Navigation],
};

const SERVICE_ORDER: ServiceId[] = ["ejeep", "etrike", "ctrike"];

const SERVICE_LINK_TEXT: Record<ServiceId, string> = {
  ejeep: "How e-jeep booking works",
  etrike: "How e-trike hop-on works",
  ctrike: "How c-trike booking works",
};

export function Nav() {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Close the mobile menu on Escape (returning focus to the toggle) and when
  // the viewport grows to the desktop layout, where the menu is not shown.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      toggleRef.current?.focus();
    };
    const desktop = window.matchMedia("(min-width: 1024px)");
    const onResize = () => {
      if (desktop.matches) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    desktop.addEventListener("change", onResize);
    return () => {
      window.removeEventListener("keydown", onKey);
      desktop.removeEventListener("change", onResize);
    };
  }, [open]);

  return (
    <header className={`site-header ${scrolled || open ? "is-scrolled" : ""}`}>
      <nav
        aria-label="Main"
        className="mx-auto flex max-w-7xl items-center justify-between px-5 py-3.5 sm:px-8"
      >
        <a href="#top" aria-label="MOVE Apayao home" className="shrink-0">
          <BrandLockup />
        </a>

        <ul className="hidden items-center gap-7 lg:flex">
          {NAV.map((item) => (
            <li key={item.href}>
              <a href={item.href} className="nav-link">
                {item.label}
              </a>
            </li>
          ))}
          {ILOCANO_READY && (
            <li>
              <LangToggle />
            </li>
          )}
          <li>
            <a href="#download" className="button button-primary button-sm">
              Get the app
              <ArrowRight size={15} aria-hidden="true" />
            </a>
          </li>
        </ul>

        <button
          ref={toggleRef}
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="menu-toggle lg:hidden"
          aria-expanded={open}
          aria-controls="mobile-navigation"
          aria-label={open ? "Close menu" : "Open menu"}
        >
          {open ? <X size={21} /> : <Menu size={21} />}
        </button>
      </nav>

      <div
        id="mobile-navigation"
        className={`mobile-nav lg:hidden ${open ? "is-open" : ""}`}
        inert={!open}
      >
        <div className="mobile-nav-panel">
          {NAV.map((item) => (
            <a
              key={item.href}
              href={item.href}
              onClick={() => setOpen(false)}
              className="mobile-nav-link"
            >
              {item.label}
              <ArrowRight size={15} aria-hidden="true" />
            </a>
          ))}
          <a
            href="#download"
            onClick={() => setOpen(false)}
            className="button button-primary mt-2 w-full justify-center"
          >
            Get the app <ArrowRight size={16} aria-hidden="true" />
          </a>
        </div>
      </div>
    </header>
  );
}

export function Hero() {
  const sceneRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const scene = sceneRef.current;
    if (
      !scene ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    let frame = 0;
    const update = () => {
      frame = 0;
      const shift = Math.min(window.scrollY * 0.08, 42);
      scene.style.setProperty("--hero-shift", `${shift}px`);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <section id="top" className="hero-section">
      <div className="hero-stage">
        <img
          ref={sceneRef}
          src="/images/move-apayao-hero.webp"
          alt="A green electric tricycle overlooking the mountain landscape of Apayao"
          className="hero-scene"
          fetchPriority="high"
        />
        <div className="hero-wash" aria-hidden="true" />
        <div className="topo-pattern" aria-hidden="true" />

        <div className="hero-layout relative z-10 mx-auto grid min-h-[680px] max-w-7xl items-center gap-10 px-5 pb-16 pt-32 sm:px-8 lg:grid-cols-[1.12fr_0.88fr] lg:pb-20 lg:pt-36">
          <div className="hero-copy max-w-2xl">
            <div className="hero-eyebrow">
              <span className="status-dot" aria-hidden="true" />
              {hero.eyebrow}
              <span>{passengerAppPublic ? "Now open" : "In testing"}</span>
            </div>

            <h1 className="display mt-6 text-[clamp(3rem,5.4vw,5rem)] text-foreground">
              <KeepNames text={hero.title} />
            </h1>

            <p className="mt-7 max-w-xl text-lg leading-8 text-muted-foreground sm:text-xl">
              {hero.body}
            </p>

            <div className="hero-actions mt-9 flex flex-wrap gap-3">
              <a
                href={passengerAppPublic ? links.passengerAndroid : "#services"}
                className="button button-primary"
              >
                {passengerAppPublic ? hero.primaryCta : hero.comingSoonPrimaryCta}
                <span className="button-orb" aria-hidden="true">
                  <ArrowRight size={17} />
                </span>
              </a>
              <a href="#download" className="button button-secondary">
                {passengerAppPublic ? hero.secondaryCta : hero.comingSoonSecondaryCta}
                <Download size={17} aria-hidden="true" />
              </a>
            </div>

            <p className="hero-note mt-4 flex items-center gap-2 text-sm text-muted-foreground">
              <CheckCircle2 size={15} className="text-primary" aria-hidden="true" />
              {passengerAppPublic ? (
                <>
                  {hero.note}
                  {!storesAreLive && " Currently in testing."}
                </>
              ) : (
                hero.comingSoonNote
              )}
            </p>

            <ul className="hero-trust mt-10 grid max-w-xl grid-cols-3 gap-2 border-t border-foreground/10 pt-6 sm:gap-5">
              {[
                { Icon: ShieldCheck, label: "DOST project" },
                { Icon: CalendarClock, label: "Scheduled e-jeep" },
                { Icon: Signpost, label: "Hop-on e-trikes" },
              ].map(({ Icon, label }) => (
                <li key={label} className="hero-trust-item">
                  <Icon size={20} aria-hidden="true" />
                  <span>{label}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="hero-product" aria-hidden="true">
            <div className="hero-halo" />
            <ProductPhone />
            <div className="arrival-pill arrival-pill-trike">
              <span className="arrival-icon arrival-icon-trike">
                <Navigation size={18} />
              </span>
              <span>
                <strong>C-trike · ride now</strong>Private c-trikes near you
              </span>
            </div>
            <div className="arrival-pill">
              <span className="arrival-icon">
                <CarFront size={18} />
              </span>
              <span>
                <strong>E-jeep · scheduled loop</strong>19 seats + 10 standing
                places
              </span>
              <span className="arrival-live">DAILY</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function Services() {
  return (
    <section id="services" className="section-space services-section">
      <div className="mx-auto max-w-7xl px-5 sm:px-8">
        <Reveal className="section-head">
          <p className="eyebrow text-primary">{servicesIntro.eyebrow}</p>
          <h2 className="display section-title">{servicesIntro.title}</h2>
          <p className="section-lede">{servicesIntro.body}</p>
        </Reveal>

        <div className="mt-12 grid gap-5 lg:grid-cols-3">
          {services.map((service, index) => {
            const Icon = SERVICE_ICONS[service.id];
            const headingId = `service-${service.id}-title`;
            return (
              <Reveal key={service.id} delay={index * 90}>
                <article
                  className={`service-card service-card-${service.id}`}
                  aria-labelledby={headingId}
                >
                  <div className="service-card-head">
                    <span className="service-icon" aria-hidden="true">
                      <Icon size={22} />
                    </span>
                    <div>
                      <p className="service-label">{service.label}</p>
                      <h3 id={headingId} className="service-name">
                        {service.name}
                      </h3>
                    </div>
                  </div>
                  <p className="service-summary">{service.summary}</p>
                  <dl className="service-rows">
                    {service.rows.map((row) => (
                      <div key={row.term}>
                        <dt>{row.term}</dt>
                        <dd>{row.detail}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="service-note">
                    <Info size={16} aria-hidden="true" />
                    {service.note}
                  </p>
                  <a
                    href={serviceHash(service.id)}
                    className="text-link"
                    onClick={(event) => {
                      if (isModifiedClick(event)) return;
                      // Handle the click here: a second click on the same
                      // link leaves the hash unchanged, so "hashchange"
                      // would not fire again.
                      event.preventDefault();
                      const hash = serviceHash(service.id);
                      if (window.location.hash !== hash) {
                        window.history.pushState(null, "", hash);
                      }
                      window.dispatchEvent(
                        new CustomEvent<ServiceId>(SHOW_SERVICE_EVENT, {
                          detail: service.id,
                        }),
                      );
                    }}
                  >
                    {SERVICE_LINK_TEXT[service.id]}
                    <ArrowRight size={15} aria-hidden="true" />
                  </a>
                </article>
              </Reveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function HowItWorks() {
  const [active, setActive] = useState<ServiceId>("ejeep");
  const tabRefs = useRef<Record<ServiceId, HTMLButtonElement | null>>({
    ejeep: null,
    etrike: null,
    ctrike: null,
  });

  // Open a service's tab and bring the section into view (no element carries
  // the #how-<service> ids, so the browser does not scroll by itself).
  // A deep link on page load jumps straight there; clicks scroll smoothly
  // unless the visitor prefers reduced motion.
  const showService = useCallback((service: ServiceId, jump = false) => {
    setActive(service);
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    document
      .getElementById("how")
      ?.scrollIntoView({ behavior: jump || reduced ? "instant" : "smooth" });
  }, []);

  useEffect(() => {
    // Card clicks arrive as an event (works on every click, even when the
    // hash is already set); the hash covers deep links on load and
    // back/forward navigation.
    const followHash = (jump = false) => {
      const service = serviceFromHash(window.location.hash, SERVICE_ORDER);
      if (service) {
        showService(service, jump);
        return;
      }
      // Other deep links (such as the driver apps' "/#download"): the page
      // renders client-side, so on a fresh load the browser found no element
      // to jump to. Later hash changes are left to the browser.
      if (!jump) return;
      const anchor = pageAnchorFromHash(window.location.hash);
      if (anchor) {
        document
          .getElementById(anchor)
          ?.scrollIntoView({ behavior: "instant" });
      }
    };
    const onHashChange = () => followHash();
    const onShow = (event: Event) => {
      const service = (event as CustomEvent<unknown>).detail;
      if (SERVICE_ORDER.includes(service as ServiceId)) {
        showService(service as ServiceId);
      }
    };
    followHash(true);
    window.addEventListener("hashchange", onHashChange);
    window.addEventListener(SHOW_SERVICE_EVENT, onShow);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      window.removeEventListener(SHOW_SERVICE_EVENT, onShow);
    };
  }, [showService]);

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = SERVICE_ORDER.indexOf(active);
    let next: ServiceId | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowDown")
      next = SERVICE_ORDER[(index + 1) % SERVICE_ORDER.length];
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp")
      next = SERVICE_ORDER[(index - 1 + SERVICE_ORDER.length) % SERVICE_ORDER.length];
    else if (event.key === "Home") next = SERVICE_ORDER[0];
    else if (event.key === "End") next = SERVICE_ORDER[SERVICE_ORDER.length - 1];
    if (!next) return;
    event.preventDefault();
    setActive(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <section id="how" className="section-space how-section">
      <div className="mx-auto max-w-7xl px-5 sm:px-8">
        <div className="flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
          <Reveal className="section-head">
            <p className="eyebrow text-primary">How it works</p>
            <h2 className="display section-title">Your ride in four steps.</h2>
          </Reveal>

          <Reveal delay={80}>
            <div
              role="tablist"
              aria-label="Choose a service"
              className="segmented"
            >
              {SERVICE_ORDER.map((id) => {
                const Icon = SERVICE_ICONS[id];
                const selected = active === id;
                return (
                  <button
                    key={id}
                    ref={(node) => {
                      tabRefs.current[id] = node;
                    }}
                    type="button"
                    role="tab"
                    id={`how-tab-${id}`}
                    aria-selected={selected}
                    aria-controls={`how-panel-${id}`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setActive(id)}
                    onKeyDown={onTabKey}
                    className="segmented-option"
                  >
                    <Icon size={16} aria-hidden="true" />
                    {howItWorks[id].tab}
                  </button>
                );
              })}
            </div>
          </Reveal>
        </div>

        {SERVICE_ORDER.map((id) => {
          const icons = STEP_ICONS[id];
          return (
            <div
              key={id}
              role="tabpanel"
              id={`how-panel-${id}`}
              aria-labelledby={`how-tab-${id}`}
              hidden={active !== id}
              className="tab-panel mt-10"
            >
              <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {howItWorks[id].steps.map((step, index) => {
                  const Icon = icons[index] ?? MapPin;
                  return (
                    <li key={step.title} className="step-card">
                      <div className="flex items-center justify-between">
                        <span className="step-icon" aria-hidden="true">
                          <Icon size={21} />
                        </span>
                        <span className="step-number">
                          <span className="sr-only">Step </span>
                          {index + 1}
                        </span>
                      </div>
                      <h3 className="mt-5 font-bold leading-snug">
                        {step.title}
                      </h3>
                      <p className="mt-2 text-sm leading-6 text-muted-foreground">
                        {step.body}
                      </p>
                    </li>
                  );
                })}
              </ol>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function LangToggle() {
  const [lang, setLang] = useState<string>(
    () => localStorage.getItem("moveapayao.lang") ?? "en",
  );

  const choose = (code: string) => {
    setLang(code);
    localStorage.setItem("moveapayao.lang", code);
    document.documentElement.lang = code;
  };

  return (
    <div className="flex items-center gap-1 rounded-full border border-border bg-white p-1">
      {LANGUAGES.map((language) => (
        <button
          key={language.code}
          type="button"
          onClick={() => choose(language.code)}
          aria-pressed={lang === language.code}
          className={`rounded-full px-2 py-1 font-mono text-[11px] ${
            lang === language.code
              ? "bg-primary text-white"
              : "text-muted-foreground"
          }`}
        >
          {language.short}
        </button>
      ))}
    </div>
  );
}
