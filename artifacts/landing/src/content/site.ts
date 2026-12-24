import {
  appLink,
  emailLink,
  pilotAccessSubject,
  storesLive,
  trimmed as value,
  type AppLink,
} from "@/lib/app-links";
import { APP_AUDIENCES, APP_NAMES } from "@/content/app-names";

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

// Store wording switches on only when the passenger and LGU Driver
// listings are live. The C-trike Driver URL is intentionally not required.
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
    pilotAccessSubject(APP_NAMES.lguDriver),
  ),
  trikeDriverAndroid: appLink(
    appUrls.trikeDriverAndroid,
    publicContact.supportEmail,
    pilotAccessSubject(APP_NAMES.ctrikeDriver),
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
  title: "Ride the e-jeep, hop on an e-trike, or book a c-trike.",
  body: "One passenger app for three pilot services: reserve a place on the scheduled Pudtol–Luna e-jeep, hop on an LGU e-trike along its route, or book a private c-trike for a ride now.",
  primaryCta: "Get the passenger app",
  secondaryCta: "All apps",
  note: "Free Android pilot downloads. No passenger account fees.",
  /* Used while the passenger app is not public (passengerAppPublic). */
  comingSoonPrimaryCta: "See the three services",
  comingSoonSecondaryCta: "Driver apps",
  comingSoonNote: "The passenger app is in testing. It will be available here when it opens to the public.",
};

/* ------------------------------------------------------------------ */
/* Three services                                                      */
/* ------------------------------------------------------------------ */

export type ServiceId = "ejeep" | "etrike" | "ctrike";

export const servicesIntro = {
  eyebrow: "Three services, one app",
  title: "Plan ahead, hop on, or go now.",
  body: "Reserve a place on the scheduled e-jeep, wait at a stop for an LGU e-trike, or book a private c-trike for a ride right now.",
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
    label: "E-jeep · Timetable · LGU",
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
    id: "etrike",
    label: "E-trike · Hop on · LGU",
    name: "LGU e-trike routes",
    summary: "Hop on an electric tricycle along a route the LGU runs. No timetable, no booking.",
    rows: [
      { term: "When", detail: "While LGU e-trikes are on duty" },
      { term: "Where", detail: "Along LGU e-trike routes, at their marked stops" },
      { term: "Booking", detail: "Open the route, see when the next e-trike reaches your stop, and tap I'm waiting" },
      { term: "Fare", detail: "A flat fare per route, paid on board. Student, senior and PWD discounts apply on board" },
    ],
    note: "Run by the LGU on fixed routes.",
  },
  {
    id: "ctrike",
    label: "C-trike · Ride now · Private",
    name: "Private c-trike",
    summary: "Book a point-to-point ride with a nearby private tricycle.",
    rows: [
      { term: "When", detail: "On demand, while c-trike drivers are online" },
      { term: "Where", detail: "Point to point within the Pudtol–Luna pilot service area" },
      { term: "Booking", detail: "Tap a c-trike on the map or set pickup and drop-off, check the fare, then book. A driver in the terminal queue or the nearest free c-trike gets the ride" },
      { term: "Fare", detail: "Pay the driver in cash at drop-off. No online payment in the app" },
    ],
    note: "Run by private tricycle drivers registered with the project.",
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
  etrike: {
    tab: "E-trike",
    steps: [
      { title: "Pick a route", body: "Open E-trike to see the LGU routes, their fares and how many e-trikes are on each." },
      { title: "Choose your stop", body: "The app picks the stop nearest you, or tap one. It shows when the next e-trike should reach it." },
      { title: "Tap I'm waiting", body: "The driver sees that someone is waiting at your stop. Your wait ends after 20 minutes or when an e-trike reaches the stop." },
      { title: "Hop on and pay", body: "Wave the e-trike down and pay the route fare on board." },
    ],
  },
  ctrike: {
    tab: "C-trike",
    steps: [
      { title: "See c-trikes near you", body: "Open C-trike to see the private tricycles near you that are online and free. Tap one to see the driver, plate and starting fare." },
      { title: "Book your ride", body: "Set pickup and drop-off and check the fare estimate before you book." },
      { title: "Get matched", body: "A driver in the terminal queue, or the nearest free c-trike, gets the request." },
      { title: "Ride and pay in cash", body: "Follow your driver on the trip screen and pay in cash at drop-off." },
    ],
  },
};

/* ------------------------------------------------------------------ */
/* Coverage                                                            */
/* ------------------------------------------------------------------ */

export const coverage = {
  eyebrow: "Where the services run",
  title: "The e-jeep loop",
  titleAccent: "and the e-trike routes.",
  body: "The daily pilot travels from Pudtol Public Market via Dagupan Gym, Luna National High School and the Provincial Capitol to Apayao State College, using Payanan Road. The return uses the national highway via Tumog National High School and Dagupan Gym to Pudtol Public Market. E-trike routes are set by the LGU and shown on the map with their stops.",
  stats: [{ value: "19 + 10", label: "Seated + standing places" },{ value: "Daily", label: "Scheduled departures" },{ value: "GPS", label: "When the operator is online" }],
  caveat: "Departure times are shown in Philippine time. Follow the assigned e-jeep's location for intermediate pickup; contact the project team about service changes.",
  ctrikeNote: "C-trikes do not follow these routes. C-trike rides go point to point, with pickup and drop-off both inside the Pudtol–Luna pilot service area.",
};

/* ------------------------------------------------------------------ */
/* Features                                                            */
/* ------------------------------------------------------------------ */

export type FeatureTag = "All" | "E-jeep" | "E-trike" | "C-trike";

export const features: { icon: string; tag: FeatureTag; title: string; body: string }[] = [
 {icon:"Layers",tag:"All",title:"Three services in one app",body:"Choose E-jeep, E-trike or C-trike from Home."},
 {icon:"MapPin",tag:"All",title:"Vehicle location",body:"See the assigned e-jeep's GPS position while its operator is online, and follow your matched trike driver live during a trip."},
 {icon:"Users",tag:"E-jeep",title:"Numbered places",body:"Choose available seats or standing places for your departure and journey. Availability is shared with the driver's walk-in records."},
 {icon:"MapPin",tag:"E-trike",title:"Next e-trike at your stop",body:"See the live e-trikes on a route and about how many minutes until the next one reaches your stop."},
 {icon:"Receipt",tag:"C-trike",title:"Fare estimate first",body:"See the estimated fare for your pickup and drop-off before you confirm a trike booking."},
 {icon:"History",tag:"All",title:"Reservations and trips",body:"Keep your e-jeep reservation references, cancel eligible bookings before the cutoff, and see your trike trips in your history."},
 {icon:"TriangleAlert",tag:"All",title:"Report a problem",body:"Send an app bug or suggestion from Profile. Ride and safety reports have a separate reporting path."},
];

/* ------------------------------------------------------------------ */
/* Drivers                                                             */
/* ------------------------------------------------------------------ */

export const drivers = {
 eyebrow:"For drivers",title:"Two driver apps,",titleAccent:"one for LGU drivers, one for c-trike drivers.",
 body:"LGU drivers and private c-trike drivers work differently, so each has its own Android app. Each app signs in only its own drivers.",
 apps:[
  {
   id:"lgu",
   name:APP_NAMES.lguDriver,
   audience:APP_AUDIENCES.lguDriver,
   points:["E-jeep: run the timetable, boarding and walk-ins","E-trike: see your route, its stops and who is waiting","Go online to share your location","Mark the e-trike full so passing stops stay waiting"],
  },
  {
   id:"ctrike",
   name:APP_NAMES.ctrikeDriver,
   audience:APP_AUDIENCES.ctrikeDriver,
   points:["Go online to receive nearby ride requests","Join a terminal queue or take walk-ups","Navigate, start and complete the trip","See your trips and earnings"],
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
    name: APP_NAMES.passenger,
    audience: "Passengers",
    body: "Reserve e-jeep places, wait for e-trikes and book c-trikes.",
    iconSrc: "/app-icons/passenger.png",
    comingSoon: !passengerAppPublic,
    version: "1.0.1",
    size: "About 93 MB",
    link: appLinks.passengerAndroid,
    update: "Updates install over the previous version.",
  },
  {
    id: "ejeep-driver",
    name: APP_NAMES.lguDriver,
    audience: APP_AUDIENCES.lguDriver,
    body: "E-jeep runs and boarding, or your e-trike route and waiting passengers.",
    iconSrc: "/app-icons/driver.png",
    version: "1.0.1",
    size: "About 94 MB",
    link: appLinks.driverAndroid,
    update: "Updates install over the previous version.",
  },
  {
    id: "trike-driver",
    name: APP_NAMES.ctrikeDriver,
    audience: APP_AUDIENCES.ctrikeDriver,
    body: "Receive and complete c-trike ride requests.",
    iconSrc: "/app-icons/driver.png",
    version: "1.0.1",
    size: "About 121 MB",
    link: appLinks.trikeDriverAndroid,
    update: "A separate app from the LGU Driver app.",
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
 items:[{title:"Driver service classes",body:"Each driver is set as e-jeep, e-trike or c-trike. Ride requests reach c-trike drivers only; e-trike drivers serve LGU routes set in the operations dashboard."},{title:"Fleet oversight",body:"View available vehicle information and GPS freshness through the operations tools."},{title:"Safety and incident records",body:"Review reports submitted to the project team."},{title:"Passenger feedback",body:"Review app bugs and suggestions in a dedicated inbox."}],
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
  title:"E-trike",
  items:[
   {q:"What is an LGU e-trike?",a:"An electric tricycle the LGU runs along fixed routes with marked stops. There is no timetable and no booking: you hop on along the route."},
   {q:"How do I know when one is coming?",a:"Open E-trike, pick the route and your stop. The app shows the live e-trikes and about how many minutes until the next one reaches your stop."},
   {q:"What does I'm waiting do?",a:"It tells the drivers on that route that someone is waiting at your stop or at your point on the road. It ends when an e-trike with room reaches you, when you cancel, when you book a c-trike, or after 20 minutes."},
   {q:"How do I pay?",a:"Pay the route's flat fare on board. Student, senior and PWD discounts apply on board."},
  ],
 },
 {
  title:"C-trike",
  items:[
   {q:"What is a c-trike?",a:"A privately run tricycle registered with the project."},
   {q:"How do I book a c-trike?",a:"In the passenger app, choose C-trike. Tap a c-trike on the map or set your pickup and drop-off, check the fare estimate and book. A driver in the terminal queue, or the nearest free c-trike, gets the ride."},
   {q:"How are c-trike fares paid?",a:"The app shows a fare estimate before you book. Pay the driver in cash at drop-off; the app does not collect online payments."},
   {q:"Where can I book a c-trike?",a:"Within the Pudtol–Luna pilot service area. Your pickup and drop-off must both be inside it. C-trike booking also needs your phone's location to be turned on."},
  ],
 },
 {
  title:"Apps and accounts",
  items:[
   {q:"Which driver app should I install?",a:"LGU e-jeep and e-trike drivers install MOVE LGU Driver. Private c-trike drivers install MOVE C-trike Driver. Each app signs in only its own drivers and points you to the other app if you picked the wrong one. Driver accounts are approved by the project team."},
   {q:"Is there an iPhone app?",a:"No. The pilot apps are for Android only."},
   {q:"Do I need mobile data?",a:"An internet connection is needed to book, confirm or cancel, and to see current availability or GPS. A disconnected screen cannot confirm a new place or trip."},
   {q:"How do I report an app problem?",a:"Open Profile and select Send feedback for app bugs and suggestions. Use the separate ride/safety reporting option for incidents."},
   {q:"How do I delete my account?",a:"In the passenger app, open Profile, then Privacy & security. In a driver app, open Profile, then Account & security. Select Request account deletion, or visit moveapayao.com/delete-account. The page explains verification, processing and retained records."},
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
