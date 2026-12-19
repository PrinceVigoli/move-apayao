import { Nav, Hero, Services, HowItWorks } from "@/components/Top";
import {
  Coverage,
  Features,
  Drivers,
  Downloads,
  Stakeholders,
  Faq,
  Contact,
  Footer,
} from "@/components/Body";
import { ResetPassword } from "@/components/ResetPassword";
import { DeleteAccount } from "@/components/DeleteAccount";
import { PrivacyPage, TermsPage } from "@/components/LegalPage";
import { TripShare } from "@/components/TripShare";
import { isTripSharePath } from "@/lib/trip-share";

export default function App() {
  const pathname = window.location.pathname.replace(/\/+$/, "") || "/";

  if (pathname === "/reset-password") {
    return <ResetPassword />;
  }
  if (isTripSharePath(pathname)) return <TripShare />;
  if (pathname === "/terms") return <TermsPage />;
  if (pathname === "/privacy") return <PrivacyPage />;
  if (pathname === "/delete-account") return <DeleteAccount />;

  return (
    <>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <Nav />
      <main id="main" tabIndex={-1}>
        <Hero />
        <Services />
        <HowItWorks />
        <Coverage />
        <Features />
        <Drivers />
        <Downloads />
        <Stakeholders />
        <Faq />
        <Contact />
      </main>
      <Footer />
    </>
  );
}
