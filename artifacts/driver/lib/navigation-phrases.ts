/**
 * The spoken words for in-app navigation (Part 25), English and Filipino.
 * Pure, so node:test covers it.
 *
 * English speaks the server's `instruction` (Task 64's `stepInstruction`),
 * so the voice and the banner always say the same thing.
 *
 * Filipino is built here from the structured step fields (maneuver type,
 * modifier, exit, the road name or ref, and the leg), mirroring the server's
 * English rules branch for branch. It never translates the English text,
 * which has road names embedded in it.
 *
 * NEEDS NATIVE-SPEAKER REVIEW: every Filipino string below (Part 25). They
 * were written for clarity at driving speed, not checked by a native speaker
 * or against local Apayao usage (Ilocano is also common there).
 */
import { type NavLeg, type NavStepInput, type VoicePromptKind } from "./navigation";

export type NavVoiceLanguage = "en" | "fil";

/** Below this a "Continue for …" distance is noise (as on the server). */
const MIN_CONTINUE_M = 10;

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** The road to name: the OSM name, else its ref (";" joined as " / "), else null. Same as the server. */
function roadLabel(step: NavStepInput): string | null {
  const name = step.name.trim();
  if (name) return name;
  const ref = step.ref?.trim();
  return ref ? ref.split(/\s*;\s*/).join(" / ") : null;
}

function side(modifier: string | null): "left" | "right" | null {
  if (!modifier) return null;
  if (modifier.endsWith("left")) return "left";
  if (modifier.endsWith("right")) return "right";
  return null;
}

// ── Distances ────────────────────────────────────────────────────────────────

/** A distance for speech: to the nearest 50 m below 1 km (at least 50 m), else to 0.1 km. */
export function spokenDistance(meters: number, lang: NavVoiceLanguage): string {
  const m = Math.max(0, meters);
  const fifty = Math.max(50, Math.round(m / 50) * 50);
  if (fifty < 1000) return lang === "fil" ? `${fifty} metro` : `${fifty} metres`;
  const km = Number((m / 1000).toFixed(1));
  return lang === "fil" ? `${km} kilometro` : `${km} kilometres`;
}

/** A step distance in Filipino, at the server's "200 m" / "1.2 km" precision. */
function filDistance(meters: number): string {
  const m = Math.max(0, meters);
  const tens = Math.round(m / 10) * 10;
  if (tens < 1000) return `${tens} metro`;
  const km = m / 1000;
  return km >= 10 ? `${Math.round(km)} kilometro` : `${Number(km.toFixed(1))} kilometro`;
}

// ── Filipino instruction from the structured fields ──────────────────────────

const FIL_TURN: Record<string, string> = {
  uturn: "Mag-U-turn",
  straight: "Dumiretso",
  "slight left": "Bahagyang kumaliwa",
  "slight right": "Bahagyang kumanan",
  "sharp left": "Kumaliwa nang matalim",
  "sharp right": "Kumanan nang matalim",
  left: "Kumaliwa",
  right: "Kumanan",
};

const FIL_SIDE = { left: "kaliwa", right: "kanan" } as const;

const FIL_COMPASS = [
  "hilaga",
  "hilagang-silangan",
  "silangan",
  "timog-silangan",
  "timog",
  "timog-kanluran",
  "kanluran",
  "hilagang-kanluran",
];

function filCompass(bearing: number): string {
  return FIL_COMPASS[Math.round((((bearing % 360) + 360) % 360) / 45) % 8]!;
}

/** "unang labasan", "ika-2 labasan", ... */
function filExit(n: number): string {
  return n === 1 ? "unang labasan" : `ika-${n} labasan`;
}

/**
 * The Filipino instruction for one step. Same branches as the server's
 * English `stepInstruction`: "papunta sa X" stands for "onto X".
 */
export function filipinoInstruction(step: NavStepInput, leg?: NavLeg): string {
  const { type, modifier, exit, bearingAfter } = step.maneuver;
  const label = roadLabel(step);
  const onto = label ? ` papunta sa ${label}` : "";

  if (type === "arrive") {
    if (leg === "to_pickup") return "Nakarating ka na sa sunduan";
    if (leg === "to_dropoff") return "Nakarating ka na sa babaan";
    return "Nakarating ka na";
  }
  if (type === "depart") {
    const head = bearingAfter === null ? "Magsimulang magmaneho" : `Tumungo pa-${filCompass(bearingAfter)}`;
    return label ? `${head} sa ${label}` : head;
  }
  if (modifier === "uturn") return `Mag-U-turn${onto}`;

  const straightOn = modifier === null || modifier === "straight";
  const continueFor = () => {
    if (label) return `Magpatuloy sa ${label} nang ${filDistance(step.distanceM)}`;
    return step.distanceM < MIN_CONTINUE_M ? "Magpatuloy" : `Magpatuloy nang ${filDistance(step.distanceM)}`;
  };
  const turnSide = side(modifier);
  const turnPhrase = modifier ? FIL_TURN[modifier] ?? null : null;

  const turn = (prefix = "") => {
    if (turnPhrase) return `${prefix}${prefix ? lowerFirst(turnPhrase) : turnPhrase}${onto}`;
    return label ? `${prefix}${prefix ? "lumiko" : "Lumiko"}${onto}` : "Magpatuloy";
  };
  const bear = () => {
    if (!turnSide) return continueFor();
    if (modifier?.startsWith("sharp ")) return `${turnPhrase}${onto}`;
    return `Bahagyang ${turnSide === "left" ? "kumaliwa" : "kumanan"}${onto}`;
  };

  switch (type) {
    case "turn":
      return turn();
    case "end of road":
      return turn("Sa dulo ng daan, ");
    case "continue":
      return straightOn ? continueFor() : bear();
    case "new name":
      if (!straightOn) return bear();
      return label ? `Magpatuloy${onto}` : continueFor();
    case "fork":
      return `${turnSide ? `Manatili sa ${FIL_SIDE[turnSide]}` : "Dumiretso lang"}${onto}`;
    case "use lane":
      return turnSide ? `Manatili sa ${FIL_SIDE[turnSide]}${onto}` : `Magpatuloy nang diretso${onto}`;
    case "merge":
      return `${turnSide ? `Sumanib sa ${FIL_SIDE[turnSide]}` : "Sumanib"}${onto}`;
    case "on ramp":
      return `${turnSide ? `Pumasok sa rampa sa ${FIL_SIDE[turnSide]}` : "Pumasok sa rampa"}${onto}`;
    case "off ramp":
      return `${turnSide ? `Lumabas sa exit sa ${FIL_SIDE[turnSide]}` : "Lumabas sa exit"}${onto}`;
    case "roundabout":
    case "rotary":
      return exit !== null && exit > 0
        ? `Sa rotonda, lumabas sa ${filExit(exit)}${onto}`
        : `Pumasok sa rotonda${onto}`;
    case "roundabout turn":
      return turnPhrase ? `Sa rotonda, ${lowerFirst(turnPhrase)}${onto}` : `Pumasok sa rotonda${onto}`;
    case "exit roundabout":
    case "exit rotary":
      return `Lumabas sa rotonda${onto}`;
    default:
      return straightOn ? (modifier === null && label ? `Magpatuloy${onto}` : continueFor()) : turn();
  }
}

// ── Prompts ──────────────────────────────────────────────────────────────────

const PLACE = {
  en: { to_pickup: "the pickup", to_dropoff: "the drop-off" },
  fil: { to_pickup: "sunduan", to_dropoff: "babaan" },
} as const;

/**
 * The words for a voice prompt from `voicePrompt`. `step` is the prompt's
 * step (for "start", the first step, or null when the route has none).
 */
export function spokenPrompt(
  prompt: { kind: VoicePromptKind; step: NavStepInput | null; distanceM: number; leg: NavLeg },
  lang: NavVoiceLanguage,
): string {
  const { kind, step, distanceM, leg } = prompt;
  const instruction = (s: NavStepInput) => (lang === "fil" ? filipinoInstruction(s, leg) : s.instruction);
  switch (kind) {
    case "start": {
      const intro =
        lang === "fil" ? `Simula na ang ruta papunta sa ${PLACE.fil[leg]}` : `Starting the route to ${PLACE.en[leg]}`;
      return step ? `${intro}. ${instruction(step)}` : intro;
    }
    case "far": {
      if (!step) return "";
      const d = spokenDistance(distanceM, lang);
      if (step.maneuver.type === "arrive") {
        return lang === "fil"
          ? `Pagkalipas ng ${d}, mararating mo na ang ${PLACE.fil[leg]}`
          : `In ${d}, you will reach ${PLACE.en[leg]}`;
      }
      return lang === "fil" ? `Pagkalipas ng ${d}, ${lowerFirst(instruction(step))}` : `In ${d}, ${lowerFirst(instruction(step))}`;
    }
    case "near":
      return step ? instruction(step) : "";
    case "arrive":
      if (step) return instruction(step);
      return lang === "fil" ? `Nakarating ka na sa ${PLACE.fil[leg]}` : `You have arrived at ${PLACE.en[leg]}`;
  }
}

/** The arrival nudge, spoken and shown. */
export function nudgeText(kind: "pickup" | "dropoff", lang: NavVoiceLanguage): string {
  if (lang === "fil") return kind === "pickup" ? "Nasa sunduan ka na" : "Nasa babaan ka na";
  return kind === "pickup" ? "You're at the pickup" : "You're at the drop-off";
}
