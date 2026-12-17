import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filipinoInstruction,
  nudgeText,
  spokenDistance,
  spokenPrompt,
} from "./navigation-phrases";
import type { NavStepInput } from "./navigation";

function step(
  type: string,
  modifier: string | null,
  extra: { name?: string; ref?: string | null; exit?: number | null; bearingAfter?: number | null; distanceM?: number; instruction?: string } = {},
): NavStepInput {
  return {
    maneuver: {
      type,
      modifier,
      location: { lat: 18, lon: 121 },
      bearingAfter: extra.bearingAfter ?? null,
      exit: extra.exit ?? null,
    },
    distanceM: extra.distanceM ?? 500,
    durationS: 60,
    name: extra.name ?? "",
    ref: extra.ref ?? null,
    instruction: extra.instruction ?? "English from the server",
  };
}

// ── Filipino from the structured fields ──────────────────────────────────────

test("filipinoInstruction: turns, with and without a road label", () => {
  assert.equal(filipinoInstruction(step("turn", "left")), "Kumaliwa");
  assert.equal(filipinoInstruction(step("turn", "right", { name: "Rizal St." })), "Kumanan papunta sa Rizal St.");
  assert.equal(filipinoInstruction(step("turn", "slight left")), "Bahagyang kumaliwa");
  assert.equal(filipinoInstruction(step("turn", "sharp right")), "Kumanan nang matalim");
  assert.equal(filipinoInstruction(step("turn", "straight")), "Dumiretso");
  assert.equal(filipinoInstruction(step("turn", "uturn")), "Mag-U-turn");
  assert.equal(filipinoInstruction(step("turn", null, { name: "Luna St." })), "Lumiko papunta sa Luna St.");
  assert.equal(filipinoInstruction(step("turn", null)), "Magpatuloy");
});

test("filipinoInstruction: the ref is the label when there is no name, joined like the server", () => {
  assert.equal(filipinoInstruction(step("turn", "left", { ref: "N111" })), "Kumaliwa papunta sa N111");
  assert.equal(filipinoInstruction(step("turn", "left", { ref: "N111; N112" })), "Kumaliwa papunta sa N111 / N112");
  assert.equal(filipinoInstruction(step("turn", "left", { name: "  ", ref: "N111" })), "Kumaliwa papunta sa N111");
});

test("filipinoInstruction: continue, new name, bear and keep", () => {
  assert.equal(filipinoInstruction(step("continue", "straight", { distanceM: 1234 })), "Magpatuloy nang 1.2 kilometro");
  assert.equal(filipinoInstruction(step("continue", null, { distanceM: 5 })), "Magpatuloy");
  assert.equal(
    filipinoInstruction(step("continue", "straight", { name: "Rizal St.", distanceM: 200 })),
    "Magpatuloy sa Rizal St. nang 200 metro",
  );
  assert.equal(filipinoInstruction(step("new name", "straight", { name: "Luna St." })), "Magpatuloy papunta sa Luna St.");
  assert.equal(filipinoInstruction(step("continue", "slight left")), "Bahagyang kumaliwa");
  assert.equal(filipinoInstruction(step("new name", "right", { name: "X" })), "Bahagyang kumanan papunta sa X");
  assert.equal(filipinoInstruction(step("continue", "sharp left")), "Kumaliwa nang matalim");
  assert.equal(filipinoInstruction(step("continue", "uturn")), "Mag-U-turn");
  assert.equal(filipinoInstruction(step("fork", "slight right")), "Manatili sa kanan");
  assert.equal(filipinoInstruction(step("fork", "straight")), "Dumiretso lang");
  assert.equal(filipinoInstruction(step("use lane", "left", { name: "X" })), "Manatili sa kaliwa papunta sa X");
  assert.equal(filipinoInstruction(step("use lane", "straight")), "Magpatuloy nang diretso");
});

test("filipinoInstruction: merge, ramps and the end of the road", () => {
  assert.equal(filipinoInstruction(step("merge", "left")), "Sumanib sa kaliwa");
  assert.equal(filipinoInstruction(step("merge", null)), "Sumanib");
  assert.equal(filipinoInstruction(step("on ramp", "right")), "Pumasok sa rampa sa kanan");
  assert.equal(filipinoInstruction(step("off ramp", "left", { name: "X" })), "Lumabas sa exit sa kaliwa papunta sa X");
  assert.equal(filipinoInstruction(step("end of road", "left")), "Sa dulo ng daan, kumaliwa");
  assert.equal(filipinoInstruction(step("end of road", null, { name: "X" })), "Sa dulo ng daan, lumiko papunta sa X");
  assert.equal(filipinoInstruction(step("end of road", null)), "Magpatuloy");
});

test("filipinoInstruction: roundabouts use the exit number, never the English text", () => {
  assert.equal(filipinoInstruction(step("roundabout", "right", { exit: 1 })), "Sa rotonda, lumabas sa unang labasan");
  assert.equal(filipinoInstruction(step("roundabout", "right", { exit: 2 })), "Sa rotonda, lumabas sa ika-2 labasan");
  assert.equal(
    filipinoInstruction(step("rotary", "left", { exit: 3, name: "X" })),
    "Sa rotonda, lumabas sa ika-3 labasan papunta sa X",
  );
  assert.equal(filipinoInstruction(step("roundabout", "right")), "Pumasok sa rotonda");
  assert.equal(filipinoInstruction(step("roundabout turn", "left")), "Sa rotonda, kumaliwa");
  assert.equal(filipinoInstruction(step("exit roundabout", "right")), "Lumabas sa rotonda");
});

test("filipinoInstruction: depart and arrive", () => {
  assert.equal(filipinoInstruction(step("depart", null, { bearingAfter: 0 })), "Tumungo pa-hilaga");
  assert.equal(filipinoInstruction(step("depart", null, { bearingAfter: 135, name: "X" })), "Tumungo pa-timog-silangan sa X");
  assert.equal(filipinoInstruction(step("depart", null)), "Magsimulang magmaneho");
  assert.equal(filipinoInstruction(step("arrive", null), "to_pickup"), "Nakarating ka na sa sunduan");
  assert.equal(filipinoInstruction(step("arrive", null), "to_dropoff"), "Nakarating ka na sa babaan");
  assert.equal(filipinoInstruction(step("arrive", null)), "Nakarating ka na");
});

test("filipinoInstruction: notification and unknown types fall back on the modifier", () => {
  assert.equal(filipinoInstruction(step("notification", "left")), "Kumaliwa");
  assert.equal(filipinoInstruction(step("something new", null, { name: "X" })), "Magpatuloy papunta sa X");
  assert.equal(filipinoInstruction(step("something new", "straight", { distanceM: 300 })), "Magpatuloy nang 300 metro");
});

test("filipinoInstruction never contains the English verbs", () => {
  const types = ["turn", "continue", "new name", "fork", "use lane", "merge", "on ramp", "off ramp", "end of road",
    "roundabout", "rotary", "roundabout turn", "exit roundabout", "notification", "depart", "arrive"];
  const modifiers = [null, "uturn", "sharp right", "right", "slight right", "straight", "slight left", "left", "sharp left"];
  for (const t of types) {
    for (const m of modifiers) {
      const text = filipinoInstruction(step(t, m, { exit: 2, bearingAfter: 90 }), "to_pickup");
      assert.doesNotMatch(text, /\b(Turn|Keep|Continue|Head|Take|Enter|Exit the|You have|Bear|Merge)\b/, `${t}/${m}: ${text}`);
    }
  }
});

// ── Spoken prompts ───────────────────────────────────────────────────────────

const turnLeft = step("turn", "left", { name: "Rizal St.", instruction: "Turn left onto Rizal St." });
const arrive = step("arrive", null, { instruction: "You have arrived at the pickup" });
const depart = step("depart", null, { bearingAfter: 0, instruction: "Head north" });

test("spokenDistance rounds to 50 m below 1 km", () => {
  assert.equal(spokenDistance(290, "en"), "300 metres");
  assert.equal(spokenDistance(120, "en"), "100 metres");
  assert.equal(spokenDistance(20, "en"), "50 metres");
  assert.equal(spokenDistance(1260, "en"), "1.3 kilometres");
  assert.equal(spokenDistance(290, "fil"), "300 metro");
  assert.equal(spokenDistance(1260, "fil"), "1.3 kilometro");
});

test("spokenPrompt: English uses the server instruction", () => {
  assert.equal(spokenPrompt({ kind: "near", step: turnLeft, distanceM: 40, leg: "to_pickup" }, "en"), "Turn left onto Rizal St.");
  assert.equal(
    spokenPrompt({ kind: "far", step: turnLeft, distanceM: 290, leg: "to_pickup" }, "en"),
    "In 300 metres, turn left onto Rizal St.",
  );
  assert.equal(
    spokenPrompt({ kind: "far", step: arrive, distanceM: 280, leg: "to_pickup" }, "en"),
    "In 300 metres, you will reach the pickup",
  );
  assert.equal(spokenPrompt({ kind: "arrive", step: arrive, distanceM: 10, leg: "to_pickup" }, "en"), "You have arrived at the pickup");
  assert.equal(
    spokenPrompt({ kind: "start", step: depart, distanceM: 0, leg: "to_dropoff" }, "en"),
    "Starting the route to the drop-off. Head north",
  );
  assert.equal(spokenPrompt({ kind: "start", step: null, distanceM: 0, leg: "to_pickup" }, "en"), "Starting the route to the pickup");
});

test("spokenPrompt: Filipino is built from the structured fields", () => {
  assert.equal(spokenPrompt({ kind: "near", step: turnLeft, distanceM: 40, leg: "to_pickup" }, "fil"), "Kumaliwa papunta sa Rizal St.");
  assert.equal(
    spokenPrompt({ kind: "far", step: turnLeft, distanceM: 290, leg: "to_pickup" }, "fil"),
    "Pagkalipas ng 300 metro, kumaliwa papunta sa Rizal St.",
  );
  assert.equal(
    spokenPrompt({ kind: "far", step: arrive, distanceM: 280, leg: "to_dropoff" }, "fil"),
    "Pagkalipas ng 300 metro, mararating mo na ang babaan",
  );
  assert.equal(spokenPrompt({ kind: "arrive", step: arrive, distanceM: 5, leg: "to_dropoff" }, "fil"), "Nakarating ka na sa babaan");
  assert.equal(
    spokenPrompt({ kind: "start", step: depart, distanceM: 0, leg: "to_pickup" }, "fil"),
    "Simula na ang ruta papunta sa sunduan. Tumungo pa-hilaga",
  );
});

test("nudgeText in both languages", () => {
  assert.equal(nudgeText("pickup", "en"), "You're at the pickup");
  assert.equal(nudgeText("dropoff", "en"), "You're at the drop-off");
  assert.equal(nudgeText("pickup", "fil"), "Nasa sunduan ka na");
  assert.equal(nudgeText("dropoff", "fil"), "Nasa babaan ka na");
});
