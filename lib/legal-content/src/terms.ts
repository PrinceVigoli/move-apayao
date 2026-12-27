import type { LegalDocument } from "./types";
import { TERMS_VERSION } from "./versions";

export const terms: LegalDocument = {
  key: "terms",
  title: "Terms of Service",
  description:
    "The rules that apply when passengers and drivers use MOVE Apayao.",
  version: TERMS_VERSION,
  lead:
    "These Terms govern the MOVE Apayao passenger app, the MOVE LGU Driver and MOVE C-trike Driver apps, the website, and related transport-dispatch services in the Pudtol–Luna area of Apayao, a project of the Department of Science and Technology (DOST).",
  sections: [
    {
      id: "acceptance",
      title: "Accepting these Terms",
      blocks: [
        {
          type: "p",
          text: "By creating an account or using the service, you confirm that the information you provide is accurate and that you agree to these Terms and the [Privacy Notice](privacy). Do not use the service if you do not agree.",
        },
      ],
    },
    {
      id: "service",
      title: "What the service provides",
      blocks: [
        {
          type: "p",
          text: "MOVE Apayao offers three kinds of service in the Pudtol–Luna area:",
        },
        {
          type: "ul",
          items: [
            "**E-jeep seat reservations** on scheduled runs along a fixed loop.",
            "**E-trike hop-on rides** along routes set by the LGU: wait at a stop or beside the road on the route, and ride the next e-trike that has room.",
            "**C-trike rides**, point-to-point, requested in the app and matched with an approved available driver.",
          ],
        },
        {
          type: "p",
          text: "The apps also provide estimated fares and arrival information and record trip status. Payment is currently in cash to the driver or operator.",
        },
        {
          type: "p",
          text: "Availability, arrival times, routes, schedules and map estimates can change because of connectivity, weather, road conditions, demand, GPS accuracy, or driver availability. An estimate is not a guarantee. Trip distance is measured by matching GPS to roads on MOVE Apayao’s own server using OpenStreetMap data (Map data © OpenStreetMap contributors).",
        },
      ],
    },
    {
      id: "accounts",
      title: "Accounts and eligibility",
      blocks: [
        {
          type: "ul",
          items: [
            "You must be 18 or older, or have the permission of a parent or legal guardian, to use the service. A parent or legal guardian is responsible for a minor who uses the service under their authority.",
            "Keep your sign-in credentials private and promptly report suspected account misuse.",
            "Provide a reachable contact method and keep account details current.",
            "Do not create fraudulent accounts, impersonate another person, or misuse another person’s contact or location data.",
          ],
        },
      ],
    },
    {
      id: "bookings",
      title: "C-trike rides",
      blocks: [
        {
          type: "p",
          text: "Confirm the pickup point, destination, passenger count, and estimated fare before requesting a ride. The fare is set when a driver accepts and includes the driver’s way to you. If it is more than ₱10 above the estimate, the app then asks whether you keep the ride or cancel for free. If you do not answer within 30 seconds, also when you have no signal, the ride is kept at the new fare. Older versions of the app do not ask, and the new fare counts. So keep your app up to date. Be ready at a safe pickup location and treat the driver, vehicle, and other riders respectfully. Repeated no-shows, unsafe conduct, fraud, or misuse may lead to restrictions or account suspension after appropriate review.",
        },
      ],
    },
    {
      id: "reservations",
      title: "E-jeep reservations",
      blocks: [
        {
          type: "ul",
          items: [
            "A reservation holds a numbered seat or a standing place on one departure.",
            "Show your ticket in the app when you board.",
            "A reservation is recorded as a no-show when the driver marks that you were not there, or when the trip ends and the driver has not marked you on board. Make sure that the driver marks you when you get on.",
            "If you cannot make it, cancel in the app so the place can go to someone else.",
            "Walk-ins are accepted only when there is space on the run.",
            "Repeated no-shows may lead to limits on booking, after review.",
          ],
        },
      ],
    },
    {
      id: "ratings",
      title: "Ratings and feedback",
      blocks: [
        {
          type: "p",
          text: "After each completed trip, passengers are asked to rate it before continuing in the app. Ratings and comments must be honest and respectful. They are used to monitor service quality and safety, and may be reviewed by operations staff. Do not use a rating or comment to harass, threaten, or share another person’s private information.",
        },
      ],
    },
    {
      id: "drivers",
      title: "Driver responsibilities",
      blocks: [
        {
          type: "p",
          text: "Driver access requires review and approval. Drivers must maintain valid licences, vehicle documents, and any permits required by law or the program; use only the approved vehicle and account; follow traffic and safety rules; protect passenger information; accurately update trip status and cash fare collection; and never operate while impaired or otherwise unfit.",
        },
        {
          type: "p",
          text: "Approval may be revoked or suspended for documented safety, eligibility, fraud, or policy concerns. The operations team records the reason and provides the review process available under the program.",
        },
      ],
    },
    {
      id: "driver-apps",
      title: "Driver apps",
      blocks: [
        {
          type: "p",
          text: "E-jeep and e-trike drivers use **MOVE LGU Driver**, and c-trike drivers use **MOVE C-trike Driver**. Each driver must use the app that matches their approved vehicle class. An account cannot be used in the other driver app.",
        },
      ],
    },
    {
      id: "trackers",
      title: "LGU vehicles and trackers",
      blocks: [
        {
          type: "p",
          text: "Some vehicles provided by the project carry a fixed GPS tracker that reports the vehicle’s location and power status to the operator.",
        },
        {
          type: "ul",
          items: [
            "Do not disconnect, cover, move, or tamper with a tracker or its power supply.",
            "Tampering and unexplained loss of power are detected and may lead to suspension of the driver or vehicle after review.",
          ],
        },
      ],
    },
    {
      id: "location-contact",
      title: "Location, calls, messages, and trip chat",
      blocks: [
        {
          type: "p",
          text: "Location is used for pickup, matching, navigation, trip tracking, safety, fleet visibility, and service planning as explained in the [Privacy Notice](privacy). Passenger and driver contact details are exposed only when needed for an active ride and must not be retained or used afterward for unrelated contact, marketing, harassment, or personal purposes.",
        },
        {
          type: "p",
          text: "Where a trip chat is available, use it only for the trip. Keep messages and photos respectful, and do not send photos of other people without their permission. Chats and photos are kept and can be seen by MOVE Apayao administrators as described in the Privacy Notice.",
        },
      ],
    },
    {
      id: "offline-data",
      title: "Offline use and saved data",
      blocks: [
        {
          type: "p",
          text: "The apps keep some information on your phone so they can work with a weak or missing signal, for example your sign-in, recent trips, tickets, and saved settings. If you share a phone, or give your phone to someone else, sign out first so that your information is not left on it.",
        },
      ],
    },
    {
      id: "charging-stations",
      title: "Charging stations",
      blocks: [
        {
          type: "p",
          text: "Charging station locations, availability, and opening details are provided for convenience and may change or be out of date. Check on arrival where you can; MOVE Apayao does not guarantee that a station is open, working, or free.",
        },
      ],
    },
    {
      id: "safety",
      title: "Safety and emergencies",
      blocks: [
        {
          type: "p",
          text: "Choose a safe place to board or leave the vehicle, use available restraints, and follow lawful safety instructions. MOVE Apayao is not an emergency-response service. For immediate danger, contact the appropriate local emergency service first, then report the incident in the app when safe.",
        },
      ],
    },
    {
      id: "prohibited",
      title: "Prohibited use",
      blocks: [
        {
          type: "p",
          text: "You must not interfere with the app or GPS devices, falsify a location or trip, scrape personal data, probe security controls, introduce malicious code, threaten or discriminate against another person, transport unlawful or dangerous items, or use the service for illegal activity.",
        },
      ],
    },
    {
      id: "changes",
      title: "Changes, suspension, and ending use",
      blocks: [
        {
          type: "p",
          text: "You may stop using the service and request account deactivation. Some trip, incident, financial, and audit records may still be kept when necessary for safety, legal obligations, dispute handling, or public accountability. You can also ask for your account to be permanently deleted: see [Delete your account](delete-account).",
        },
        {
          type: "p",
          text: "Material changes to these Terms will be identified by a new version and communicated through the app or website before they apply when practicable. When the Terms change, the apps ask you to review and agree again.",
        },
      ],
    },
    {
      id: "law",
      title: "Applicable law and contact",
      blocks: [
        {
          type: "p",
          text: "These Terms are governed by applicable Philippine law. Concerns should first be sent to MOVE Apayao so the operator can investigate and document the response; this does not remove any right or remedy available under law.",
        },
      ],
      contact: "support",
    },
  ],
};
