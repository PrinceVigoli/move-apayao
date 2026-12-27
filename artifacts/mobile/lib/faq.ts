/**
 * The passenger's "Common questions": the text is inside the app, so it can
 * be read with no signal. Pure, so it is unit tested with node:test.
 */
export type FaqGroupId = "ejeep" | "etrike" | "ctrike" | "account";

export interface FaqItem {
  id: string;
  q: string;
  a: string;
  /** Other words people may search for. */
  keywords?: string[];
}

export interface FaqGroup {
  id: FaqGroupId;
  title: string;
  items: FaqItem[];
}

export const FAQ_GROUPS: FaqGroup[] = [
  {
    id: "ejeep",
    title: "E-jeep",
    items: [
      {
        id: "ejeep-stop",
        q: "Do I have to wait at a stop?",
        a: "No. You can get on anywhere along the e-jeep's route, as long as there's room. Tap “Pick me up here”, choose where you get on and off, then tap “Review reservation” and “Confirm reservation”. Only then can the driver see you. If “Pick me up here” is not showing yet, choose a stop.",
        keywords: ["hop on", "ride", "board"],
      },
      {
        id: "ejeep-off",
        q: "Can I get off anywhere?",
        a: "Yes, anywhere along the route. Choose the spot when you reserve, or just tell the driver.",
        keywords: ["hop off", "drop off", "stop"],
      },
      {
        id: "ejeep-pay",
        q: "How do I pay?",
        a: "Pay the operator in cash on the e-jeep. The app does not take payments.",
        keywords: ["fare", "price", "gcash", "card", "money"],
      },
      {
        id: "ejeep-when",
        q: "How do I know when it's coming?",
        a: "Open Home and tap E-jeep. When it is running you see it move on the map. When it is not, you see the time of the next trip.",
        keywords: ["schedule", "timetable", "departure", "track", "where"],
      },
      {
        id: "ejeep-reserve",
        q: "How do I reserve or cancel a seat?",
        a: "On Home, tap E-jeep, then “Reserve a seat”, “Choose a stop” or “See the e-jeep timetable”, whichever you see. Choose the day, the time and where you get on and off. Then choose your seat, or how many people. There are 19 seats and 10 standing places. To cancel, open My rides, then E-jeep tickets and your ticket. You can cancel until you are on board.",
        keywords: ["book", "booking", "ticket"],
      },
      {
        id: "ejeep-late",
        q: "What if I'm not there when it comes?",
        a: "The driver can mark you as not there and give your place to someone else. If you will be late, cancel so another person can ride.",
        keywords: ["missed", "no show"],
      },
    ],
  },
  {
    id: "etrike",
    title: "E-trike",
    items: [
      {
        id: "etrike-what",
        q: "What is the e-trike?",
        a: "An electric tricycle run by the LGU on fixed routes. No booking is needed. You get on along the route.",
        keywords: ["book", "hop on"],
      },
      {
        id: "etrike-routes",
        q: "Where does it go and how much is it?",
        a: "Tap E-trike on Home and choose a route. You see the road it follows and its stops. Tap “See the stops” for the fare. Each route has one fare. Pay on board.",
        keywords: ["price", "cash", "pay", "map"],
      },
      {
        id: "etrike-wait",
        q: "What does “I'm waiting here” do?",
        a: "It shows the drivers on that route where you are waiting. It is not a booking and does not hold a seat. It ends when an e-trike reaches you, when you cancel, or after 20 minutes.",
        keywords: ["pick me up", "reserve"],
      },
      {
        id: "etrike-discount",
        q: "Do students, seniors and PWDs get a discount?",
        a: "Yes. The discount is given on board, when you pay.",
        keywords: ["student", "senior citizen", "PWD", "fare", "price"],
      },
    ],
  },
  {
    id: "ctrike",
    title: "C-trike",
    items: [
      {
        id: "ctrike-book",
        q: "How do I book?",
        a: "On Home, search a place under “Where to?”. Or tap a place on the map, then “Go here by c-trike”. Check your pickup and the fare, then tap “Book a ride”. The first available driver takes it.",
        keywords: ["booking", "tricycle", "order"],
      },
      {
        id: "ctrike-fare",
        q: "How is the fare counted?",
        a: "From where the driver is, to your pickup, then to where you're going. You see an estimate before you book. The fare is fixed when a driver accepts. You pay it in cash at the end.",
        keywords: ["price", "cost", "how much", "payment", "gcash"],
      },
      {
        id: "ctrike-fare-change",
        q: "Why did the fare change?",
        a: "The nearby driver was busy and one from farther away accepted. If the new fare is more than ₱10 above your estimate, the app asks you first. You can keep the ride or cancel with no charge. If you don't answer in 30 seconds, the ride is kept.",
        keywords: ["price", "higher", "expensive"],
      },
      {
        id: "ctrike-driver",
        q: "How do I know it's my driver?",
        a: "When the driver arrives, the app shows the plate number and colour in big letters. Check the plate before you get in. There is no code to give.",
        keywords: ["color", "safe", "vehicle"],
      },
      {
        id: "ctrike-cancel",
        q: "Can I cancel?",
        a: "Yes, any time before the ride starts. There is no charge. Please cancel early so the driver doesn't come for nothing.",
        keywords: ["fee", "stop"],
      },
      {
        id: "ctrike-area",
        q: "Where can I use it?",
        a: "In the Pudtol and Luna area. Your pickup and destination must both be inside it. Your phone's location must be on.",
        keywords: ["service area", "town", "GPS"],
      },
    ],
  },
  {
    id: "account",
    title: "Account",
    items: [
      {
        id: "account-report",
        q: "How do I report a problem?",
        a: "In an emergency, call 911. For an accident, a flooded road or a problem with a vehicle, open Profile and tap “Report a ride issue”. For a lost item, the fare or the driver, tap “Contact support” there. For a problem with the app, tap “Send feedback”.",
        keywords: ["complain", "complaint", "lost item", "help", "safety"],
      },
      {
        id: "account-location",
        q: "Who can see my location?",
        a: "Your c-trike driver sees your pickup point. E-jeep and e-trike drivers see the spot where you asked to be picked up. Your moving location is only shared if you turn it on, or send it in chat. If you report a problem, your location is sent with the report. If you share a trip link, the people who have it see the ride until the link ends.",
        keywords: ["privacy", "GPS", "safety"],
      },
      {
        id: "account-photo",
        q: "Can I send a photo to my driver?",
        a: "Yes, once a driver accepts. Open Message and tap the camera or gallery. Only you, your driver and authorised staff can see it. It is deleted after 90 days, unless it is part of a report.",
        keywords: ["picture", "chat", "privacy"],
      },
      {
        id: "account-delete",
        q: "How do I delete my account?",
        a: "Open Profile, then “Privacy & security”, then “Delete account and personal data”. You finish it on our website.",
        keywords: ["remove", "close"],
      },
      {
        id: "account-data",
        q: "Do I need mobile data?",
        a: "Yes, to book, cancel, chat and see live rides. With no signal you can still read these answers, your saved rides and the routes.",
        keywords: ["internet", "offline", "wifi", "load"],
      },
    ],
  },
];

/** Lower case, no accents or apostrophes; `join` is what a hyphen or sign becomes. */
function plain(text: string, join: "" | " "): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f'’]/g, "")
    .toLowerCase()
    .replace(/-/g, join)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * The questions where every typed word starts a word of the question, the
 * answer, its keywords or its ride's name. "e jeep", "e-jeep" and "ejeep"
 * find the same. Without words: the whole group, or everything.
 */
export function searchFaq(
  query: string,
  group: FaqGroupId | null,
): { group: FaqGroupId; items: FaqItem[] }[] {
  const words = plain(query, " ").split(" ").filter(Boolean);
  return FAQ_GROUPS.filter(({ id }) => group === null || id === group)
    .map(({ id, title, items }) => ({
      group: id,
      items: items.filter((item) => {
        const text = [title, item.q, item.a, ...(item.keywords ?? [])].join(" ");
        const searched = ` ${plain(text, " ")} ${plain(text, "")}`;
        return words.every((word) => searched.includes(` ${word}`));
      }),
    }))
    .filter(({ items }) => items.length > 0);
}
