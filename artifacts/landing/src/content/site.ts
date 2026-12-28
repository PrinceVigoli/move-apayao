import {
  appLink,
  emailLink,
  accessSubject,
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
    "MOVE Apayao passenger app access",
  ),
  driverAndroid: appLink(
    appUrls.driverAndroid,
    publicContact.supportEmail,
    accessSubject(APP_NAMES.lguDriver),
  ),
  trikeDriverAndroid: appLink(
    appUrls.trikeDriverAndroid,
    publicContact.supportEmail,
    accessSubject(APP_NAMES.ctrikeDriver),
  ),
} satisfies Record<string, AppLink>;

export const links = {
  passengerAndroid: appLinks.passengerAndroid.href,
  passengerIos:
    appUrls.passengerIos ||
    emailLink(publicContact.supportEmail, "MOVE Apayao iOS app access"),
  driverAndroid: appLinks.driverAndroid.href,
  driverIos:
    appUrls.driverIos ||
    emailLink(
      publicContact.supportEmail,
      "MOVE Apayao Driver iOS app access",
    ),
  trikeDriverAndroid: appLinks.trikeDriverAndroid.href,
  documentation: value(import.meta.env.VITE_DOCUMENTATION_URL),
  facebook: value(import.meta.env.VITE_FACEBOOK_URL),
  officialWebsite: "https://www.dost.gov.ph/",
  // Our list of places is made from OpenStreetMap. Its license asks for these three.
  osmCopyright: "https://www.openstreetmap.org/copyright",
  openDatabaseLicense: "https://opendatacommons.org/licenses/odbl/1-0/",
  placesFile: `${value(import.meta.env.VITE_API_URL).replace(/\/+$/, "")}/api/places/open-data`,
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
  body: "One passenger app for three services: ride the scheduled Pudtol–Luna e-jeep, hop on an LGU e-trike along its route, or book a private c-trike for a ride now.",
  primaryCta: "Get the passenger app",
  secondaryCta: "All apps",
  note: "Free Android downloads. No passenger account fees.",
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
  body: "Reserve a place on the scheduled e-jeep, hop on an LGU e-trike along its route, or book a private c-trike for a ride right now.",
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
    summary: "A daily timetable on a fixed loop. Get on at a stop or anywhere along the route.",
    rows: [
      { term: "When", detail: "Daily scheduled departures, shown in Philippine time" },
      { term: "Where", detail: "Fixed loop from Pudtol Public Market to Apayao State College and back" },
      { term: "Booking", detail: "Tap Pick me up here or choose a stop, then choose one of 19 seats or 10 standing places" },
      { term: "Fare", detail: "Pay the operator in cash on the e-jeep. No online payment in the app" },
    ],
    note: "Run by the assigned e-jeep operator.",
  },
  {
    id: "etrike",
    label: "E-trike · Hop on · LGU",
    name: "LGU e-trike routes",
    summary: "Hop on an electric tricycle along a route the LGU runs. No timetable, no booking.",
    rows: [
      { term: "When", detail: "While LGU e-trikes are on duty" },
      { term: "Where", detail: "Along LGU e-trike routes, at a stop or anywhere on the road they follow" },
      { term: "Booking", detail: "None needed. Open the route, choose where you wait and tap I'm waiting here, so the drivers see you" },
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
      { term: "Where", detail: "Point to point within the Pudtol–Luna service area" },
      { term: "Booking", detail: "Search a place or tap it on the map, check your pickup and the fare, then book. A driver in the terminal queue or the nearest free c-trike gets the ride" },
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
      { title: "Find the e-jeep", body: "Open the app and tap E-jeep. When it is running you see it move on the map. When it is not, you see the time of the next trip." },
      { title: "Choose where you get on and off", body: "Tap Pick me up here to get on along the route, or choose a stop. For a later trip, choose the day and the time." },
      { title: "Choose an available place", body: "There are 19 numbered seats and 10 standing places. Your place is reserved when the app shows your reference." },
      { title: "Show your reference and board", body: "Show your reference to the driver and pay the operator in cash. The app does not take payments." },
    ],
  },
  etrike: {
    tab: "E-trike",
    steps: [
      { title: "Pick a route", body: "Open E-trike and choose a route. You see the road it follows, its stops and the e-trikes on it." },
      { title: "Choose where you wait", body: "Wait at a stop or anywhere along the route. The app shows when the next e-trike should reach you." },
      { title: "Tap I'm waiting here", body: "The drivers on that route see where you wait. Your wait ends when an e-trike reaches you, when you cancel, or after 20 minutes." },
      { title: "Hop on and pay", body: "Wave the e-trike down and pay the route fare on board." },
    ],
  },
  ctrike: {
    tab: "C-trike",
    steps: [
      { title: "See c-trikes near you", body: "The map shows the private tricycles near you that are online and free. Tap one to see the driver, the plate and the fare." },
      { title: "Book your ride", body: "Search a place or tap it on the map. Check your pickup and the fare estimate, then book." },
      { title: "Get matched", body: "A driver in the terminal queue, or the nearest free c-trike, gets the request." },
      { title: "Ride and pay in cash", body: "Follow your driver on the map. Check the plate before you get in, and pay in cash at drop-off." },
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
  body: "The daily e-jeep travels from Pudtol Public Market via Dagupan Gym, Luna National High School and the Provincial Capitol to Apayao State College, using Payanan Road. The return uses the national highway via Tumog National High School and Dagupan Gym to Pudtol Public Market. E-trike routes are set by the LGU and shown on the map with their stops.",
  stats: [{ value: "19 + 10", label: "Seated + standing places" },{ value: "Daily", label: "Scheduled departures" },{ value: "GPS", label: "When the operator is online" }],
  caveat: "Departure times are shown in Philippine time. Follow the e-jeep on the map when you get on along the route; contact the project team about service changes.",
  ctrikeNote: "C-trikes do not follow these routes. C-trike rides go point to point, with pickup and drop-off both inside the Pudtol–Luna service area.",
};

/* ------------------------------------------------------------------ */
/* Features                                                            */
/* ------------------------------------------------------------------ */

export type FeatureTag = "All" | "E-jeep" | "E-trike" | "C-trike";

export const features: { icon: string; tag: FeatureTag; title: string; body: string }[] = [
 {icon:"Layers",tag:"All",title:"Three services in one app",body:"Choose E-jeep, E-trike or C-trike from Home."},
 {icon:"MapPin",tag:"All",title:"Vehicle location",body:"See the e-jeep, the e-trikes and the free c-trikes near you on one map, and follow your c-trike driver live during a ride."},
 {icon:"Users",tag:"E-jeep",title:"Numbered places",body:"Choose available seats or standing places for your departure and journey. Availability is shared with the driver's walk-in records."},
 {icon:"MapPin",tag:"E-trike",title:"When the next e-trike comes",body:"See the live e-trikes on a route and about how many minutes until the next one reaches you."},
 {icon:"Receipt",tag:"C-trike",title:"Fare estimate first",body:"See the estimated fare for your pickup and drop-off before you confirm a trike booking."},
 {icon:"History",tag:"All",title:"Reservations and trips",body:"Keep your e-jeep tickets, cancel one until you are on board, and see your c-trike rides in your history."},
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
    ? "The apps are for Android and are downloaded from this site as APK files. Passengers need one app; drivers install the app for their service."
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
    version: "1.1.0",
    size: "About 52 MB",
    link: appLinks.driverAndroid,
    update: "Updates install over the previous version.",
  },
  {
    id: "trike-driver",
    name: APP_NAMES.ctrikeDriver,
    audience: APP_AUDIENCES.ctrikeDriver,
    body: "Receive and complete c-trike ride requests.",
    iconSrc: "/app-icons/driver.png",
    version: "1.1.0",
    size: "About 53 MB",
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
 eyebrow:"For DOST and project partners",title:"One connected service.",
 body:"MOVE Apayao is a project of the Department of Science and Technology (DOST) in Apayao. The operations dashboard supports driver and user administration, fleet oversight, incident reports, app feedback and account-deletion requests.",
 items:[{title:"Driver service classes",body:"Each driver is set as e-jeep, e-trike or c-trike. Ride requests reach c-trike drivers only; e-trike drivers serve LGU routes set in the operations dashboard."},{title:"Fleet oversight",body:"View available vehicle information and GPS freshness through the operations tools."},{title:"Safety and incident records",body:"Review reports submitted to the project team."},{title:"Passenger feedback",body:"Review app bugs and suggestions in a dedicated inbox."}],
};

/* ------------------------------------------------------------------ */
/* FAQ                                                                 */
/* ------------------------------------------------------------------ */

export const faqGroups: { title: string; items: { q: string; a: string }[] }[] = [
 {
  title:"E-jeep",
  items:[
   {q:"Do I have to wait at a stop?",a:"No. You can get on anywhere along the e-jeep's route, as long as there's room. Tap Pick me up here, choose where you get on and off, and confirm your reservation, so the driver can see you."},
   {q:"How do I pay for the e-jeep?",a:"Pay the operator in cash on the e-jeep. The app does not take payments."},
   {q:"Which stops are covered?",a:"Pudtol Public Market, Dagupan Gym, Luna National High School, the Provincial Capitol and ASC are on the outbound leg. The return goes from ASC through Tumog National High School and Dagupan Gym to Pudtol Public Market."},
   {q:"Can I choose a specific time?",a:"Yes. Choose a day and a departure, shown in Philippine time. While the e-jeep is running you can still reserve a place at a point it has not passed yet."},
   {q:"Can I choose my seat?",a:"Yes, any seat or standing place that is still free. There are 19 seats and 10 standing places. Your place is reserved when the app shows your reference."},
  ],
 },
 {
  title:"E-trike",
  items:[
   {q:"What is an LGU e-trike?",a:"An electric tricycle the LGU runs along fixed routes with marked stops. There is no timetable and no booking: you hop on anywhere along the route."},
   {q:"How do I know when one is coming?",a:"Open E-trike, pick the route and where you wait. The app shows the live e-trikes and about how many minutes until the next one reaches you."},
   {q:"What does I'm waiting here do?",a:"It tells the drivers on that route that someone is waiting at your stop or at your point on the road. It ends when an e-trike with room reaches you, when you cancel, when you book a c-trike, or after 20 minutes."},
   {q:"How do I pay?",a:"Pay the route's flat fare on board. Student, senior and PWD discounts apply on board."},
  ],
 },
 {
  title:"C-trike",
  items:[
   {q:"What is a c-trike?",a:"A privately run tricycle registered with the project."},
   {q:"How do I book a c-trike?",a:"In the passenger app, search a place under Where to?, or tap a place on the map. Check your pickup and the fare estimate, then book. A driver in the terminal queue, or the nearest free c-trike, gets the ride."},
   {q:"How is the c-trike fare counted?",a:"From where the driver is, to your pickup, then to where you're going. You see an estimate before you book, and the fare is fixed when a driver accepts. If it is more than ₱10 above your estimate, the app asks you first. Pay the driver in cash at drop-off; the app does not take payments."},
   {q:"Where can I book a c-trike?",a:"Within the Pudtol–Luna service area. Your pickup and drop-off must both be inside it. C-trike booking also needs your phone's location to be turned on."},
  ],
 },
 {
  title:"Apps and accounts",
  items:[
   {q:"Which driver app should I install?",a:"LGU e-jeep and e-trike drivers install MOVE LGU Driver. Private c-trike drivers install MOVE C-trike Driver. Each app signs in only its own drivers and points you to the other app if you picked the wrong one. Driver accounts are approved by the project team."},
   {q:"Is there an iPhone app?",a:"No. The apps are for Android only."},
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
