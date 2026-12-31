import type {
  EjeepDayResponse,
  EjeepDayRun,
  EjeepPersonToCall,
  EjeepProblem,
  EjeepTold,
} from "@workspace/api-client-react"

/** Thursday, 31 December 2026, 11:42 AM in Manila: the day of the approved drawing. */
export const EJEEP_NOW = Date.parse("2026-12-31T11:42:00+08:00")
export const TODAY = "2026-12-31"

const HOURS = [
  ...["06:00", "06:30", "07:00", "07:30", "08:00", "08:30"],
  ...["11:00", "11:30", "12:00", "12:30"],
  ...["16:00", "16:30", "17:00", "17:30", "18:00", "18:30"],
]
const HALF_AN_HOUR_MS = 30 * 60_000

/** A planned trip that nobody has booked. `hour` is one of the timetable: "11:30". */
export function aTrip(hour: string, over: Partial<EjeepDayRun> = {}): EjeepDayRun {
  const { serviceDate = TODAY } = over
  const n = HOURS.indexOf(hour)
  const at = Date.parse(`${serviceDate}T${hour}:00+08:00`)
  return {
    // Today's trips are 101 to 116, those of 2 January 201 to 216.
    id: (serviceDate === TODAY ? 101 : Number(serviceDate.slice(-2)) * 100 + 1) + n,
    serviceDate,
    direction: n % 2 === 0 ? "to_pudtol" : "to_asc",
    departureAt: new Date(at).toISOString(),
    arrivalAt: new Date(at + HALF_AN_HOUR_MS).toISOString(),
    state: "planned",
    startedAt: null,
    endedAt: null,
    booked: 0,
    onBoard: 0,
    waiting: 0,
    carried: 0,
    lost: 0,
    tooLate: 0,
    free: 29,
    cancelReason: null,
    cancelledBy: null,
    left: true,
    canCancel: true,
    canEnd: false,
    comeBack: null,
    toCall: [],
    distanceKm: null,
    distanceSource: null,
    ...over,
  }
}

const OVER = { left: false, canCancel: false, free: null } as const
export const bookedTrip = (hour: string, booked: number, over: Partial<EjeepDayRun> = {}) =>
  aTrip(hour, { booked, waiting: booked, free: 29 - booked, ...over })
export const doneTrip = (
  hour: string,
  carried: number,
  km: number | null,
  source: EjeepDayRun["distanceSource"],
  over: Partial<EjeepDayRun> = {},
) => aTrip(hour, { ...OVER, state: "completed", carried, distanceKm: km, distanceSource: source, ...over })
export const cancelledTrip = (hour: string, lost: number, over: Partial<EjeepDayRun> = {}) =>
  aTrip(hour, { ...OVER, state: "cancelled", lost, cancelReason: "broken", cancelledBy: "office", ...over })
/** The 11:00 AM trip to Pudtol, which left at 11:04 AM. */
export const roadTrip = (over: Partial<EjeepDayRun> = {}) =>
  aTrip("11:00", {
    ...OVER,
    state: "on_route",
    startedAt: "2026-12-31T03:04:00.000Z",
    booked: 12,
    onBoard: 14,
    waiting: 3,
    carried: 14,
    canEnd: true,
    ...over,
  })

/** 7 trips are over, 6 done and 1 cancelled. 9 are left, and 23 people booked them. */
export const todaysTrips = (): EjeepDayRun[] => [
  doneTrip("06:00", 9, 14.2, "gps"),
  doneTrip("06:30", 14, 14.1, "gps"),
  cancelledTrip("07:00", 2, { cancelReason: "weather" }),
  doneTrip("07:30", 3, 13.9, "gps_partial"),
  doneTrip("08:00", 1, 14.3, "osrm_match"),
  doneTrip("08:30", 0, null, "no_gps"),
  doneTrip("11:00", 12, 14.2, "gps"),
  bookedTrip("11:30", 6),
  bookedTrip("12:00", 11),
  bookedTrip("12:30", 2),
  aTrip("16:00"),
  aTrip("16:30"),
  bookedTrip("17:00", 3),
  aTrip("17:30"),
  bookedTrip("18:00", 1),
  aTrip("18:30"),
]

/** Another day: 16 planned trips. `booked` says how many people booked which one: { "16:00": 4 }. */
export const tripsOn = (serviceDate: string, booked: Record<string, number> = {}): EjeepDayRun[] =>
  HOURS.map((hour) => bookedTrip(hour, booked[hour] ?? 0, { serviceDate }))

/** Nobody pressed Start on the 11:30 AM trip, and the driver's phone stands at the first stop. */
export const lateProblem = (over: Partial<EjeepProblem> = {}): EjeepProblem => ({
  kind: "not_left",
  runId: 108,
  serviceDate: TODAY,
  direction: "to_asc",
  departureAt: "2026-12-31T03:30:00.000Z",
  startedAt: null,
  people: 6,
  more: 0,
  atFirstStop: true,
  ...over,
})

export const BENJIE = { id: "11111111-1111-4111-8111-111111111111", name: "Benjie Siababa", phone: "09170001107" }
export const NESTOR = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Nestor Pagulayan",
  phone: "09170001108",
  onDuty: false,
}
export const ROMY = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "Romy Ventura",
  phone: "09170001109",
  onDuty: false,
}

/** What the office page gets for today. */
export const anEjeepDay = (over: Partial<EjeepDayResponse> = {}): EjeepDayResponse => ({
  date: TODAY,
  today: TODAY,
  lastDay: "2027-01-06",
  now: new Date(EJEEP_NOW).toISOString(),
  enabled: true,
  driver: { ...BENJIE, onDutySince: "2026-12-30T21:48:00.000Z", problem: null },
  place: {
    at: "2026-12-31T03:41:00.000Z",
    near: { name: "Pudtol terminal", municipality: "Pudtol", distanceM: 40, direction: "north" },
  },
  coming: {
    people: 27,
    tooLate: 0,
    first: { serviceDate: TODAY, direction: "to_asc", departureAt: "2026-12-31T03:30:00.000Z" },
  },
  runAgain: 0,
  problems: [],
  runs: todaysTrips(),
  open: [],
  ...over,
})

/** She had booked the 11:30 AM trip and has no phone for messages. */
export const MARIA: EjeepPersonToCall = {
  runId: 108,
  direction: "to_asc",
  departureAt: "2026-12-31T03:30:00.000Z",
  name: "Maria Cruz",
  phone: "09170001203",
  people: 1,
  stop: "Capitol",
}
export const NOBODY_TOLD: EjeepTold = { people: 0, told: 0, tooLate: 0, toCall: [], driver: null }
/** 6 people had booked, 1 of them has no phone for messages. */
export const toldSix = (over: Partial<EjeepTold> = {}): EjeepTold => ({
  people: 6,
  told: 5,
  tooLate: 0,
  toCall: [MARIA],
  driver: { name: BENJIE.name, phone: BENJIE.phone, onDuty: true, told: true },
  ...over,
})
