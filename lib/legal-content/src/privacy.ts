import type { LegalDocument } from "./types";
import { PRIVACY_VERSION } from "./versions";

export const privacy: LegalDocument = {
  key: "privacy",
  title: "Privacy Notice",
  description:
    "How MOVE Apayao collects, uses, shares, retains, and protects personal data.",
  version: PRIVACY_VERSION,
  lead:
    "MOVE Apayao is a project of the Department of Science and Technology (DOST). The responsible project privacy contact will be identified here once confirmed. This notice explains the processing performed across the passenger app, the MOVE LGU Driver and MOVE C-trike Driver apps, the public site, the operations dashboard, the API, vehicle GPS trackers, and support channels.",
  sections: [
    {
      id: "collection",
      title: "Personal data we collect",
      blocks: [
        {
          type: "ul",
          items: [
            "**Account and contact data:** name, email address, phone number, credentials in protected form, role, account status, the versions of the Terms and this notice you agreed to, and notification token.",
            "**Driver and vehicle data:** licence number, plate number, vehicle type and colour, capacity, application review, approval or revocation details, and supporting records supplied for verification.",
            "**Booking and trip data:** pickup and destination, route and stops, passenger count, fare, timestamps, status events, driver assignment, e-jeep reservations and tickets, the points on the road where you ask to get on or off, e-trike waiting records, trip chat messages and photos, boarding and no-show records, ratings, feedback, and cash collection records.",
            "**Location and telemetry:** precise passenger location while needed for booking or an active trip; smartphone driver location while online; and vehicle tracker GPS points, accuracy, speed, heading, device state, source, and timestamps.",
            "**Safety, support, and technical data:** incident reports and attachments, service requests, security and audit events, IP and device-related diagnostics, and records needed to investigate errors or misuse.",
          ],
        },
      ],
    },
    {
      id: "purposes",
      title: "Why we process it",
      blocks: [
        {
          type: "p",
          text: "We process only data reasonably needed to create and protect accounts; verify drivers and vehicles; receive, match, navigate, complete, and support rides and e-jeep reservations; calculate and report fares; show live vehicle positions; send service notifications; respond to incidents; prevent fraud and abuse; maintain auditability; improve route, fleet, and transport planning; and meet legal and public-service obligations.",
        },
        {
          type: "p",
          text: "The applicable lawful basis may include your consent, steps needed to provide the requested service, compliance with law, protection of life and safety, performance of a public function, or a legitimate interest that does not override your rights. Consent can be withdrawn where processing relies on consent, but this does not undo lawful processing already performed.",
        },
      ],
    },
    {
      id: "sharing",
      title: "Who receives data",
      blocks: [
        {
          type: "p",
          text: "Access is limited by role and purpose. A matched passenger and driver receive only the trip and contact information needed to complete the ride. Authorized operations, safety, finance, and system-administration staff receive the minimum information needed for their duties.",
        },
        {
          type: "p",
          text: "Signed-in passengers see on the map the c-trikes that are online and free: the driver’s first name, photo, rating or “new driver”, plate, vehicle colour and live location. They also see e-trikes on duty (plate, route and live location) and the e-jeep (live location and free places), without the driver’s name. An e-jeep receipt shows the driver’s first name and last initial. After a c-trike ride, the passenger can still open that trip and see the driver’s full name, photo, rating, number of trips and plate, but not the phone number.",
        },
        {
          type: "p",
          text: "The driver of an e-jeep sees the passenger list of that trip: names, places booked, where people get on and off, who is on board, who was not there, and who cancelled, with the reason if they chose one. After the trip, the driver can open the list only on that day and the day after. The reservations are kept, and MOVE Apayao provincial administrators and superadmins can still open the list.",
        },
        {
          type: "p",
          text: "Service providers may process data under appropriate agreements, including hosting and database providers, Google Maps Platform for maps, routing, and navigation, Expo services for mobile delivery and notifications, and Brevo for transactional email. Data may also be disclosed to another government body or lawful authority when authorized or required by law. We do not sell personal data.",
        },
      ],
    },
    {
      id: "location-trips",
      title: "Location during trips",
      blocks: [
        {
          type: "p",
          text: "While a driver is online or on a trip, the driver app reports the phone’s location. After a trip, the driver’s GPS trail is matched to the road network on MOVE Apayao’s own server, which uses OpenStreetMap data. This is done to draw the route taken and to check distance. No third party receives trip trails for this purpose. For e-jeep pickup, a passenger may choose to share their live position with the assigned driver, as described under Security and location controls.",
        },
        {
          type: "p",
          text: "For e-trike drivers, the distance driven while online on an assigned route, including driving to and from it, is recorded with the driver, the route and the times for the project’s DOST statistics. For e-jeeps and c-trikes, the distance of each trip is recorded. These records stay, without the driver’s name, if the account is deleted.",
        },
        {
          type: "p",
          text: "Trip distance is measured by matching GPS to roads on MOVE Apayao’s own server using OpenStreetMap data (Map data © OpenStreetMap contributors).",
        },
      ],
    },
    {
      id: "ratings-feedback",
      title: "Ratings and comments",
      blocks: [
        {
          type: "p",
          text: "After a completed trip, passengers are asked to rate the trip and may add a comment. We keep the rating and comment with the trip record. Ratings and comments are visible to operations staff and are used to monitor service quality and safety.",
        },
      ],
    },
    {
      id: "trackers",
      title: "Vehicle tracker data",
      blocks: [
        {
          type: "p",
          text: "Some vehicles provided by the project carry a fixed GPS tracker. It reports the vehicle’s location and power status (for example, when the power is disconnected or the battery is low). This data is linked to the driver assigned to the vehicle at that time and is seen by operations staff to run the fleet, respond to incidents, and detect tampering. Because a tracker belongs to the vehicle, it may report while the vehicle is powered, whether or not a trip is in progress.",
        },
      ],
    },
    {
      id: "trip-sharing",
      title: "Trip sharing",
      blocks: [
        {
          type: "p",
          text: "A passenger on a c-trike ride can create a link and send it to family or friends so they can follow the ride. The link works without an account. Anyone who has it can see the passenger’s first name, the driver’s first name and last initial, the vehicle type and plate, the pickup and drop-off places (including their map positions), and the trip’s status. From the time a driver accepts the trip until it ends, they can also see the vehicle’s live location. After the trip ends, the link stops showing the vehicle’s location but still shows the other details until it stops working, 30 minutes after the trip ends, and never more than 6 hours after it was created. The link never shows a phone number, email, fare, rating or photo. Sharing again makes a new link and ends the old one, and the passenger can stop sharing at any time in the app. We keep a record of each link (when it was made, ended and last viewed, and about how often it was opened, but not the link itself) for safety and support, and delete it with the trip or the account.",
        },
      ],
    },
    {
      id: "trip-chat",
      title: "Trip chat",
      blocks: [
        {
          type: "p",
          text: "Passenger and driver can exchange messages from the time a driver accepts a c-trike ride until 30 minutes after the ride is completed. If the ride is cancelled, the chat closes at once. Both can still read the messages and see the photos in that trip until they are deleted. A chat can also include a location pin that the passenger chooses to share, and photos that either person takes or chooses to send. Location details inside a photo file are removed before we store it. Messages and photos are kept for 90 days after the trip ends, and longer while an incident or report about the trip is open. Backups can hold them longer, until the backup itself is deleted. If a location pin is reported, its place stays in the report after the chat is deleted. MOVE Apayao provincial administrators and superadmins can read trip chats and open their photos for safety, support, and dispute handling. Each time an administrator opens a chat or a photo, the access is recorded in the audit log.",
        },
      ],
    },
    {
      id: "etrike-waits",
      title: "E-trike waiting records",
      blocks: [
        {
          type: "p",
          text: "When you tell us in the app that you are waiting for an e-trike, at a stop or at a point on the map, we keep a record of that wait.",
        },
        {
          type: "ul",
          items: [
            "**What is stored:** your account, the route, the stop or the point on the road you chose, when you started waiting, when and why the wait ended, and which e-trike driver reached you. The point is the nearest point on the road, not the exact position of your phone. If you stand beside the road, it can be very close to where you are.",
            "**Who sees it:** e-trike drivers on the route see where people are waiting and how many, not who. Signed-in passengers see how many people are waiting at each stop. MOVE Apayao provincial administrators and superadmins see how many people wait or waited at each stop, not who.",
            "**Why:** to show drivers where people are waiting, and for service planning.",
            "**How long:** a wait ends after 20 minutes, when you cancel it, when you book a c-trike, when an e-trike that is not full reaches you, or when the LGU closes the stop or the route. The records are kept after that for service planning. They have no fixed end date yet.",
            "**If your account is deleted:** an active wait ends. The record stays without your name, with the stop and the times, and a point on the road is rounded to about one kilometre.",
          ],
        },
      ],
    },
    {
      id: "driver-sos",
      title: "Driver emergency (SOS)",
      blocks: [
        {
          type: "p",
          text: "A driver can send an SOS from the driver app in an emergency. While the SOS is open, the app keeps sending the phone’s location to MOVE Apayao, even if the driver is offline or off shift, until the driver cancels it or staff close it. MOVE Apayao administrators are alerted on the admin page and by email (the provincial administrators, the superadmins and the municipal administrators of the driver’s town). The email says only that a driver sent an SOS and when, not who or where. On the admin page these administrators see the SOS, its location trail and how many people are on the ride, to send help and review what happened. The provincial administrators and superadmins also see the name of the passenger who ordered the ride. To send help, the office may tell the police, a rescue team or a hospital who the driver is and where.",
        },
        {
          type: "p",
          text: "An SOS, its location trail and what the office writes when it closes the SOS are kept as safety evidence with the driver’s other incident reports. If the driver’s account is deleted, an open SOS is closed and the SOS record is kept, with a documented retention reason and end date, as described under Retention and deletion.",
        },
      ],
    },
    // DRAFT 2026-12-18 (anonymous statistics, spec 2026-12-18): the project team and
    // the DPO approve the wording. The drivers concerned are asked through the
    // wellness consent, which has its own version. PRIVACY_VERSION was raised on
    // 2026-12-24 for the release 2 texts, not for this section.
    {
      id: "wellness",
      title: "Driver wellness (optional, e-jeep drivers)",
      blocks: [
        {
          type: "p",
          text: "E-jeep drivers can choose to share heart-rate summaries from a compatible smartwatch. It is optional, it is off unless you agree in the MOVE LGU Driver app, and declining has no effect on your approval or access to the app.",
        },
        {
          type: "ul",
          items: [
            "**What is collected:** while you are online and have agreed, the watch sends a summary about every 5 minutes: the average, lowest and highest heart rate and the number of readings in that window, with the time. We also use your shift time (when you went online and your last break). The watch app sends only these summaries.",
            "**Why:** so operations staff can see driver fatigue and shift length patterns and support safe operation. The data is for monitoring only. It does not trigger automatic alerts, warnings to you, or automatic action on your account.",
            "**Who sees it:** you, in the app, and only those MOVE Apayao administrators who have been given wellness access, and superadmins. Each time an administrator views wellness data, the access is recorded in the audit log. Individual wellness data is not included in routine reports. Before deletion, summaries from at least three drivers are combined into anonymous monthly statistics for the project’s DOST reporting; these contain no names or identifiers and are kept after the summaries are deleted.",
            "**How long:** summaries are deleted after 30 days.",
            "**Your choice:** you can turn sharing off at any time in the app. Turning it off deletes your wellness data and disconnects your watch.",
          ],
        },
      ],
    },
    {
      id: "device-data",
      title: "Data saved on your device",
      blocks: [
        {
          type: "p",
          text: "The apps save some information on your phone so they work with a weak or missing signal: your sign-in, your profile, recent trips and tickets, recent trip chat messages, queued actions waiting to be sent, and settings. A chat photo that is not sent yet is kept until it is sent, you delete it or you sign out. After one day it is removed the next time the app runs. Driver apps may also keep recent location points until they can be sent, and the MOVE office’s phone number. The passenger app may keep the driver’s name, photo and plate from recent c-trike trips, and the driver’s phone number from a current trip. The MOVE C-trike Driver app may keep the passenger’s name, pickup, destination and chat from recent trips, and the passenger’s phone number and profile photo from a current trip. The MOVE LGU Driver app may keep the passenger lists of trips until the day after the trip. After that they are removed the next time the app runs. This information is removed when you sign out or uninstall the app, and some of it earlier. A few things stay after you sign out: settings, such as the voice language; without signal, the key that tells our server that you signed out, until it is sent; and an SOS that could not be sent, with its location, until the same driver signs in again and it is sent. If the app signs you out by itself, messages, photos and location points that were not sent yet stay on the phone until somebody signs in again. The apps tell Android not to put this information in your online backup. Sign out on a shared phone.",
        },
      ],
    },
    {
      id: "admin-reports",
      title: "Reports and analytics",
      blocks: [
        {
          type: "p",
          text: "Operations staff receive daily and periodic reports on trips, reservations, ridership, ratings, vehicles, and incidents. Reports are built from trip records using the least passenger data needed: they are mainly totals, routes and times, and avoid passenger names, phone numbers, and email addresses.",
        },
      ],
    },
    {
      id: "automated",
      title: "Matching and analytics",
      blocks: [
        {
          type: "p",
          text: "The service uses location, availability, route compatibility, and vehicle capacity to recommend or assign an eligible driver. Operations staff retain review and override controls. Aggregated or de-identified trip and GPS patterns may be used for route proposals, demand forecasting, fleet planning, safety analysis, and public-service reports; candidate GIS routes do not become published routes without authorized human review.",
        },
      ],
    },
    {
      id: "retention",
      title: "Retention and deletion",
      blocks: [
        {
          type: "p",
          text: "Data is kept only for as long as needed for the declared purpose and the project’s approved records-retention, audit, safety, dispute, and legal requirements. Retention varies by record: live operational cache data is short-lived; trip chats are kept 90 days and wellness summaries 30 days, as described above; GPS points are kept as described below; account data is kept while the account is active; and trip, incident, financial, approval, security, and government records may need longer retention. At the end of the applicable period, records are securely deleted, anonymized, or archived as required by law. Backups can still hold deleted data until the backup itself is deleted.",
        },
        {
          type: "p",
          text: "GPS points from driver phones and vehicle trackers, and the road taken on each c-trike trip, are kept for route planning, distances and safety. They are not deleted because of their age. When a driver’s account is deleted, the points from the driver’s phone are deleted, the tracker points stay without the driver’s name, and the location trail of an SOS stays as safety evidence. The road taken on a trip is deleted when the passenger’s or the driver’s account is deleted.",
        },
        {
          type: "p",
          text: "A deactivated account is not the same as immediate deletion. You may request erasure or blocking, and the operator will explain any record that must lawfully be retained.",
        },
        {
          type: "p",
          text: "[Request permanent account deletion](delete-account) from our website, including after uninstalling the app. The page explains identity verification, removed data, required retained records and how to check your request. This is separate from recoverable deactivation.",
        },
      ],
    },
    {
      id: "security",
      title: "Security and location controls",
      blocks: [
        {
          type: "p",
          text: "Profile photos are optional. You can upload, replace or remove your photo in Edit profile. Photos are resized before upload and stored with your account until replaced, removed or deleted with your account. On a c-trike ride, the driver who accepted your trip sees your photo from acceptance until the trip ends, to recognise you at pickup.",
        },
        {
          type: "p",
          text: "For e-jeep pickup, you may choose to share your current position and profile photo with the driver assigned to your confirmed reservation. They are shown with your name, which the driver also sees in the passenger list when you do not share. Sharing is available from one hour before departure, while your reservation screen is open. It stops when you leave that screen, stop sharing or cancel, when the driver marks you on board or not there, when the trip ends, and at the latest one hour after the planned arrival. It does not stop when the e-jeep passes your stop, so the driver can still find you. Live pickup points expire from the live map within one minute without updates and are not added to a passenger trip-location history. An interrupted connection may leave the last pin visible until it expires. The points on the map where you ask to get on or off are different: they are saved with your reservation as the nearest point on the road.",
        },
        {
          type: "p",
          text: "MOVE Apayao uses role-based access, protected authentication, encrypted network connections in deployment, audit logs, restricted infrastructure access, and monitoring appropriate to the data and risk. No system can promise absolute security; suspected privacy or security incidents are investigated and notified as required by applicable law.",
        },
        {
          type: "p",
          text: "Passenger location is requested for booking and active-trip features. Driver smartphone background location may continue while the driver is online or on a trip. A vehicle tracker can upload stored points after connectivity returns. Device permissions can be changed in system settings, but disabling required location access can prevent matching or live-tracking features.",
        },
        {
          type: "p",
          text: "The passenger app and the MOVE C-trike Driver app use the camera only when you tap the camera button in a trip chat. You can refuse and choose a photo from your phone instead, or send no photo.",
        },
      ],
    },
    {
      id: "rights",
      title: "Your privacy rights",
      blocks: [
        {
          type: "p",
          text: "Subject to the Data Privacy Act of 2012 and its implementing rules, you may ask to be informed, access your data, object to processing, correct inaccurate data, request erasure or blocking, obtain portable data where applicable, claim damages, and file a complaint with the National Privacy Commission. We may verify identity before acting on a request to protect the account.",
        },
        {
          type: "p",
          text: "Read the official [Data Privacy Act](https://privacy.gov.ph/data-privacy-act/) and the National Privacy Commission guidance on [data-subject rights](https://privacy.gov.ph/data-subject-rights/).",
        },
      ],
    },
    {
      id: "contact",
      title: "Exercise your rights or ask a question",
      blocks: [
        {
          type: "p",
          text: "Send a request with your name, account email or phone, the right you want to exercise, and enough detail to locate the relevant record. Do not email passwords, one-time codes, or unnecessary identity documents. The privacy contact will acknowledge, verify, and handle the request under the operator’s privacy procedure.",
        },
      ],
      contact: "privacy",
    },
    {
      id: "updates",
      title: "Updates to this notice",
      blocks: [
        {
          type: "p",
          text: "Material changes will be shown by a new version and effective date and, when appropriate, communicated in the apps or by another available contact channel. The apps ask you to review the updated [Terms of Service](terms) and this notice when either changes. A privacy notice provides transparency; it is not a substitute for consent where the law specifically requires consent.",
        },
      ],
    },
  ],
};
