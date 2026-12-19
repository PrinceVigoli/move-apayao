import {
  appLink,
  emailLink,
  storesLive,
  trimmed as value,
  type AppLink,
} from "@/lib/app-links";

export {
  PRIVACY_VERSION as privacyVersion,
  TERMS_VERSION as legalVersion,
} from "@workspace/legal-content";

export const publicContact = {
  operator:
    value(import.meta.env.VITE_SERVICE_OPERATOR) ||
    "Department of Science and Technology (DOST)",
  supportEmail:
    value(import.meta.env.VITE_SUPPORT_EMAIL) || "support@moveapayao.com",
  privacyEmail:
    value(import.meta.env.VITE_PRIVACY_EMAIL) ||
    value(import.meta.env.VITE_SUPPORT_EMAIL) || "support@moveapayao.com",
  phone: value(import.meta.env.VITE_SUPPORT_PHONE),
  address:
    value(import.meta.env.VITE_OFFICE_ADDRESS) ||
    "Apayao, Philippines",
  hours:
    value(import.meta.env.VITE_SUPPORT_HOURS) ||
    "To be confirmed",
};

const appUrls = {
  passengerAndroid: value(import.meta.env.VITE_PASSENGER_ANDROID_URL),
  passengerIos: value(import.meta.env.VITE_PASSENGER_IOS_URL),
  driverAndroid: value(import.meta.env.VITE_DRIVER_ANDROID_URL),
  driverIos: value(import.meta.env.VITE_DRIVER_IOS_URL),
  trikeDriverAndroid: value(import.meta.env.VITE_TRIKE_DRIVER_ANDROID_URL),
};

// Store wording switches on only when the passenger and E-Jeep Driver
// listings are live. The Trike Driver URL is intentionally not required.
export const storesAreLive = storesLive({
  VITE_STORES_LIVE: import.meta.env.VITE_STORES_LIVE,
  VITE_PASSENGER_ANDROID_URL: appUrls.passengerAndroid,
  VITE_DRIVER_ANDROID_URL: appUrls.driverAndroid,
  VITE_TRIKE_DRIVER_ANDROID_URL: appUrls.trikeDriverAndroid,
});

/** Android download links with whether each one is a real download. */
export const appLinks = {
  passengerAndroid: appLink(
    appUrls.passengerAndroid,
    publicContact.supportEmail,
    "MOVE Apayao passenger pilot access",
  ),
  driverAndroid: appLink(
    appUrls.driverAndroid,
    publicContact.supportEmail,
    "MOVE Apayao driver pilot access",
  ),
  trikeDriverAndroid: appLink(
    appUrls.trikeDriverAndroid,
    publicContact.supportEmail,
    "MOVE Apayao Trike Driver pilot access",
  ),
} satisfies Record<string, AppLink>;

export const links = {
  passengerAndroid: appLinks.passengerAndroid.href,
  passengerIos:
    appUrls.passengerIos ||
    emailLink(publicContact.supportEmail, "MOVE Apayao iOS pilot access"),
  driverAndroid: appLinks.driverAndroid.href,
  driverIos:
    appUrls.driverIos ||
    emailLink(
      publicContact.supportEmail,
      "MOVE Apayao Driver iOS pilot access",
    ),
  trikeDriverAndroid: appLinks.trikeDriverAndroid.href,
  documentation: value(import.meta.env.VITE_DOCUMENTATION_URL),
  facebook: value(import.meta.env.VITE_FACEBOOK_URL),
  officialWebsite: "https://www.dost.gov.ph/",
  email: emailLink(publicContact.supportEmail),
  privacyEmail: emailLink(
    publicContact.privacyEmail,
    "MOVE Apayao privacy request",
  ),
  phone: publicContact.phone
    ? `tel:${publicContact.phone.replace(/[^+\d]/g, "")}`
    : "",
};

/* ------------------------------------------------------------------ */
/* Hero                                                                */
/* ------------------------------------------------------------------ */

/**
 * The passenger app is still in closed testing. While this is false the site
 * describes the passenger app but offers no download for it. Set it to true
 * when the passenger app opens to the public.
 */
export const passengerAppPublic = false;

export const hero = {
  eyebrow: "Pudtol–Luna · Apayao",
  title: "Ride the e-jeep loop or book a trike.",
  body: "One passenger app for two pilot services: reserve a seat or standing place on the scheduled Pudtol–Luna e-jeep, or book a c-trike or e-trike for a point-to-point ride now.",
  primaryCta: "Get the passenger app",
  secondaryCta: "All apps",
  note: "Free Android pilot downloads. No passenger account fees.",
  /* Used while the passenger app is not public (passengerAppPublic). */
  comingSoonPrimaryCta: "See the two services",
  comingSoonSecondaryCta: "Driver apps",
  comingSoonNote: "The passenger app is in testing. It will be available here when it opens to the public.",
};

/* ------------------------------------------------------------------ */
/* Two services                                                        */
/* ------------------------------------------------------------------ */

export type ServiceId = "ejeep" | "trike";

export const servicesIntro = {
  eyebrow: "Two services, one app",
  title: "Plan ahead on the e‑jeep. Go now by trike.",
  body: "One passenger app does both. Reserve a place on the scheduled e-jeep loop, or book a trike for a ride right now.",
};

export const services: {
  id: ServiceId;
  label: string;
  name: string;
  summary: string;
  rows: { term: string; detail: string }[];
  note: string;
}[] = [
  {
    id: "ejeep",
    label: "E-jeep · scheduled loop",
    name: "Pudtol–Luna e-jeep",
    summary: "Reserve a numbered place on a daily departure of the fixed loop.",
    rows: [
      { term: "When", detail: "Daily scheduled departures, shown in Philippine time" },
      { term: "Where", detail: "Fixed loop from Pudtol Public Market to Apayao State College and back" },
      { term: "Booking", detail: "Choose a departure, your stops and one of 19 seats or 10 standing places" },
      { term: "Fare", detail: "Confirm the fare with the operator. No online payment in the app" },
    ],
    note: "Run by the assigned pilot e-jeep operator.",
  },
  {
    id: "trike",
    label: "Trike · ride now",
    name: "C-trike or e-trike",
    summary: "Book a direct point-to-point ride with a nearby available trike driver.",
    rows: [
      { term: "When", detail: "On demand, while trike drivers are online" },
      { term: "Where", detail: "Point to point within the Pudtol–Luna pilot service area" },
      { term: "Booking", detail: "Set pickup and drop-off, check the fare estimate, then choose Any trike, E-trike only or C-trike only" },
      { term: "Fare", detail: "Pay the driver in cash at drop-off. No online payment in the app" },
    ],
    note: "C-trike: converted tricycle. E-trike: electric tricycle. The pilot runs both so the project can compare them.",
  },
];

/* ------------------------------------------------------------------ */
/* How it works                                                        */
/* ------------------------------------------------------------------ */

export const howItWorks: Record<
  ServiceId,
  { tab: string; steps: { title: string; body: string }[] }
> = {
  ejeep: {
    tab: "E-jeep",
    steps: [
      { title: "Find the fixed-loop e-jeep", body: "Open the passenger app to see the assigned unit and its latest location when the driver is sharing fresh GPS." },
      { title: "Choose your departure and stops", body: "Select a daily departure and your pickup and drop-off stops in that direction's travel order." },
      { title: "Choose an available place", body: "See 19 numbered seats and 10 standing places separately. Your reservation is confirmed when the server returns your reference." },
      { title: "Show your reference and board", body: "Show your reservation reference to the driver. Confirm the fare with the operator; no online fare payment is collected by the app." },
    ],
  },
  trike: {
    tab: "Trike",
    steps: [
      { title: "Set pickup and drop-off", body: "Choose Trike · ride now, then set where you are and where you are going. Trike booking needs your phone's location." },
      { title: "Check the fare estimate", body: "The app shows an estimated fare for your route before you book." },
      { title: "Choose a trike class", body: "Any trike (the default), E-trike only or C-trike only. If none of your chosen class is nearby, the app offers to try any trike." },
      { title: "Follow your driver live", body: "You are matched with a nearby available driver of that class. Follow the driver on the trip screen and pay in cash at drop-off." },
    ],
  },
};

/* ------------------------------------------------------------------ */
/* Coverage                                                            */
/* ------------------------------------------------------------------ */

export const coverage = {
  eyebrow: "Where the e-jeep runs",
  title: "Pudtol to ASC.",
  titleAccent: "Back through Tumog.",
  body: "The daily pilot travels from Pudtol Public Market via Dagupan Gym, Luna National High School and the Provincial Capitol to Apayao State College, using Payanan Road. The return uses the national highway via Tumog National High School and Dagupan Gym to Pudtol Public Market.",
  stats: [{ value: "19 + 10", label: "Seated + standing places" },{ value: "Daily", label: "Scheduled departures" },{ value: "GPS", label: "When the operator is online" }],
  caveat: "Departure times are shown in Philippine time. Follow the assigned e-jeep's location for intermediate pickup; contact the project team about service changes.",
  trikeNote: "Trikes do not follow this loop. Trike rides go point to point, with pickup and drop-off both inside the Pudtol–Luna pilot service area.",
};

/* ------------------------------------------------------------------ */
/* Features                                                            */
/* ------------------------------------------------------------------ */

export type FeatureTag = "Both" | "E-jeep" | "Trike";

export const features: { icon: string; tag: FeatureTag; title: string; body: string }[] = [
 {icon:"Layers",tag:"Both",title:"Two services in one app",body:"Choose E-jeep · scheduled loop or Trike · ride now from Home. The Book tab switches between them."},
 {icon:"MapPin",tag:"Both",title:"Vehicle location",body:"See the assigned e-jeep's GPS position while its operator is online, and follow your matched trike driver live during a trip."},
 {icon:"Users",tag:"E-jeep",title:"Numbered places",body:"Choose available seats or standing places for your departure and journey. Availability is shared with the driver's walk-in records."},
 {icon:"Receipt",tag:"Trike",title:"Fare estimate first",body:"See the estimated fare for your pickup and drop-off before you confirm a trike booking."},
 {icon:"History",tag:"Both",title:"Reservations and trips",body:"Keep your e-jeep reservation references, cancel eligible bookings before the cutoff, and see your trike trips in your history."},
 {icon:"TriangleAlert",tag:"Both",title:"Report a problem",body:"Send an app bug or suggestion from Profile. Ride and safety reports have a separate reporting path."},
];

/* ------------------------------------------------------------------ */
/* Drivers                                                             */
/* ------------------------------------------------------------------ */

export const drivers = {
 eyebrow:"For drivers",title:"Two driver apps,",titleAccent:"one for each service.",
 body:"E-jeep operators and trike drivers work differently, so each has its own Android app. Each app signs in only drivers of its own service.",
 apps:[
  {
   id:"ejeep",
   name:"MOVE E-Jeep Driver",
   audience:"For the assigned pilot e-jeep operator",
   points:["Confirm reserved passengers have boarded","Record walk-ins against the same available places","Confirm arrival and alighting before places are released","Go online to share the e-jeep's current location"],
  },
  {
   id:"trike",
   name:"MOVE Trike Driver",
   audience:"For registered c-trike and e-trike drivers",
   points:["Go online to receive nearby trip offers","Accept a trip and navigate in the app","Start the trip and complete it at drop-off","See your trips and earnings"],
  },
 ],
 note:"Driver accounts are assigned by the project team.",
};

/* ------------------------------------------------------------------ */
/* Downloads                                                           */
/* ------------------------------------------------------------------ */

export const downloadsIntro = {
  eyebrow: "Download",
  title: "Get the Android apps.",
  body: passengerAppPublic
    ? "The pilot apps are for Android and are downloaded from this site as APK files. Passengers need one app; drivers install the app for their service."
    : "The driver apps are for Android and are downloaded from this site as APK files; drivers install the app for their service. The passenger app is still in testing and will be added here when it opens to the public.",
};

export const apps: {
  id: string;
  name: string;
  audience: string;
  body: string;
  /** The app's own launcher icon, served from public/app-icons. */
  iconSrc: string;
  /** Shown without a download while the app is not public yet. */
  comingSoon?: boolean;
  version: string;
  size: string;
  link: AppLink;
  update: string;
}[] = [
  {
    id: "passenger",
    name: "MOVE Apayao",
    audience: "Passengers",
    body: "Reserve e-jeep places and book trike rides.",
    iconSrc: "/app-icons/passenger.png",
    comingSoon: !passengerAppPublic,
    version: "1.0.1",
    size: "About 93 MB",
    link: appLinks.passengerAndroid,
    update: "Updates install over the previous version.",
  },
  {
    id: "ejeep-driver",
    name: "MOVE E-Jeep Driver",
    audience: "Assigned pilot e-jeep operator",
    body: "Run the scheduled loop, boarding and walk-ins.",
    iconSrc: "/app-icons/driver.png",
    version: "1.0.1",
    size: "About 94 MB",
    link: appLinks.driverAndroid,
    update: "Updates install over the previous version.",
  },
  {
    id: "trike-driver",
    name: "MOVE Trike Driver",
    audience: "Registered trike drivers",
    body: "Receive and complete c-trike and e-trike trips.",
    iconSrc: "/app-icons/driver.png",
    version: "1.0.1",
    size: "About 121 MB",
    link: appLinks.trikeDriverAndroid,
    update: "A separate app from the E-Jeep Driver app.",
  },
];

export const installSteps = [
  "Open this page on your Android phone and tap the download button for your app.",
  "When the download finishes, open the APK file from your notifications or Downloads folder.",
  "If Android asks, allow your browser to install unknown apps, then go back and tap Install.",
  "Open the app and sign in. Driver accounts are assigned by the project team.",
];

export const playNote =
  "Testing through Google Play? Keep the Play version: a website APK cannot install over a Play build.";

/* ------------------------------------------------------------------ */
/* Partners                                                            */
/* ------------------------------------------------------------------ */

export const stakeholders = {
 eyebrow:"For DOST and project partners",title:"A connected pilot service.",
 body:"MOVE Apayao is a project of the Department of Science and Technology (DOST), piloted in Apayao. The operations dashboard supports driver and user administration, fleet oversight, incident reports, app feedback and account-deletion requests.",
 items:[{title:"Driver service classes",body:"Each driver is set as e-jeep, c-trike or e-trike, so trike requests only reach drivers of the requested class."},{title:"Fleet oversight",body:"View available vehicle information and GPS freshness through the operations tools."},{title:"Safety and incident records",body:"Review reports submitted to the project team."},{title:"Passenger feedback",body:"Review app bugs and suggestions in a dedicated inbox."}],
};

/* ------------------------------------------------------------------ */
/* FAQ                                                                 */
/* ------------------------------------------------------------------ */

export const faqGroups: { title: string; items: { q: string; a: string }[] }[] = [
 {
  title:"E-jeep",
  items:[
   {q:"How do I pay for the e-jeep?",a:"Confirm the fare and cash collection with the operator. The fixed-loop app does not collect online fare payments."},
   {q:"Which stops are covered?",a:"Pudtol Public Market, Dagupan Gym, Luna National High School, the Provincial Capitol and ASC are on the outbound leg. The return goes from ASC through Tumog National High School and Dagupan Gym to Pudtol Public Market."},
   {q:"Can I choose a specific time?",a:"Yes. Select a scheduled departure in Philippine time. Reservations close at the terminal departure time; intermediate pickup depends on the vehicle's actual progress."},
   {q:"Can I choose my seat?",a:"Choose available numbered seats or standing places. The pilot has 19 seated and 10 standing places. A selected place is confirmed only after successful reservation."},
  ],
 },
 {
  title:"Trike",
  items:[
   {q:"What do c-trike and e-trike mean?",a:"A c-trike is a converted tricycle. An e-trike is an electric tricycle. The pilot runs both so the project can compare them."},
   {q:"How do I book a trike?",a:"In the passenger app, choose Trike · ride now. Set your pickup and drop-off, check the fare estimate, choose Any trike, E-trike only or C-trike only, and book. You are matched with a nearby available driver and can follow the driver on the trip screen."},
   {q:"How are trike fares paid?",a:"The app shows a fare estimate before you book. Pay the driver in cash at drop-off; the app does not collect online payments."},
   {q:"Where can I book a trike?",a:"Within the Pudtol–Luna pilot service area. Your pickup and drop-off must both be inside it. Trike booking also needs your phone's location to be turned on."},
  ],
 },
 {
  title:"Apps and accounts",
  items:[
   {q:"Which driver app should I install?",a:"The assigned e-jeep operator installs MOVE E-Jeep Driver. C-trike and e-trike drivers install MOVE Trike Driver. Each app signs in only drivers of its own service, and points you to the other app if you picked the wrong one. Driver accounts are assigned by the project team."},
   {q:"Is there an iPhone app?",a:"No. The pilot apps are for Android only."},
   {q:"Do I need mobile data?",a:"An internet connection is needed to book, confirm or cancel, and to see current availability or GPS. A disconnected screen cannot confirm a new place or trip."},
   {q:"How do I report an app problem?",a:"Open Profile and select Send feedback for app bugs and suggestions. Use the separate ride/safety reporting option for incidents."},
   {q:"How do I delete my account?",a:"Open Account & security and select Request account deletion, or visit moveapayao.com/delete-account. The page explains verification, processing and retained records."},
  ],
 },
];

/** Flat list, kept for anything that reads every question. */
export const faqs = faqGroups.flatMap((group) => group.items);

export const footer = {
  org: "MOVE Apayao",
  province: "Province of Apayao · Cordillera Administrative Region",
  support: "A Project of the Department of Science and Technology.",
  contactLabel: publicContact.supportEmail,
  phoneLabel: publicContact.phone,
};
