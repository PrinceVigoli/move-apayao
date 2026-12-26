import assert from "node:assert/strict";
import { test } from "node:test";
import { MAP_GROUNDS } from "./map-style";
import {
  ASSIGNED_PIN,
  ASSIGNED_PIN_OLD,
  contrastRatio,
  MAP_LINES,
  pinAnchorY,
  PIN_BADGE,
  POINT_PINS,
  SELECTED_RING,
  STOP_PINS,
  TERMINAL_PIN,
  VEHICLE_PINS,
  vehiclePinSizes,
} from "./map-tokens";

test("contrastRatio follows WCAG", () => {
  assert.equal(contrastRatio("#000000", "#FFFFFF"), 21);
  assert.equal(contrastRatio("#FFFFFF", "#FFFFFF"), 1);
  // The old tracked pin: white on lime (finding U34).
  assert.ok(contrastRatio("#FFFFFF", "#C6F15A") < 1.5);
});

test("every icon and number is readable on its pin", () => {
  for (const [kind, pin] of Object.entries(VEHICLE_PINS)) {
    assert.ok(contrastRatio(pin.icon, pin.fill) >= 4.5, kind);
    assert.equal(pin.size, 40, kind);
  }
  for (const [name, pin] of Object.entries({ ASSIGNED_PIN, ASSIGNED_PIN_OLD, TERMINAL_PIN })) {
    assert.ok(contrastRatio(pin.icon, pin.fill) >= 4.5, name);
  }
  assert.equal(ASSIGNED_PIN.size, 48);
  for (const [line, pin] of Object.entries(STOP_PINS)) {
    assert.ok(contrastRatio(pin.number, pin.fill) >= 4.5, line);
    assert.ok(contrastRatio(pin.selectedNumber, pin.ring) >= 4.5, line);
    assert.ok(contrastRatio(pin.ring, pin.fill) >= 3, line);
  }
  for (const [id, pin] of Object.entries(POINT_PINS)) {
    if (pin.iconName) assert.ok(contrastRatio(pin.icon, pin.fill) >= 4.5, id);
    assert.ok(contrastRatio(pin.fill, MAP_GROUNDS.base) >= 3, id);
  }
  assert.ok(contrastRatio(PIN_BADGE.text, PIN_BADGE.fill) >= 4.5);
});

test("the ride whose card is open has a thick green ring with a white line between", () => {
  assert.deepEqual(vehiclePinSizes(40, false), { size: 40, disc: 40, line: 3 });
  assert.deepEqual(vehiclePinSizes(40, true), { size: 56, disc: 46, line: 6 });
  // Its coloured part, and so its icon, keep their size.
  assert.equal(46 - 2 * 6, 40 - 2 * 3);
  assert.equal(SELECTED_RING.fill, VEHICLE_PINS.ctrike.fill);
  for (const [name, ground] of Object.entries({ line: "#FFFFFF", ...MAP_GROUNDS })) {
    assert.ok(contrastRatio(SELECTED_RING.fill, ground) >= 3, name);
  }
  // The middle of the pin stays on its place, also under "Full".
  const above = PIN_BADGE.height + PIN_BADGE.gap;
  assert.equal(pinAnchorY(56, false), 0.5);
  assert.equal(pinAnchorY(56, true) * (above + 56), above + 28);
});

test("each kind of ride has its own colour, and pickup and drop-off differ", () => {
  const fills = [VEHICLE_PINS.ejeep.fill, VEHICLE_PINS.etrike.fill, VEHICLE_PINS.ctrike.fill, ASSIGNED_PIN.fill, ASSIGNED_PIN_OLD.fill];
  assert.equal(new Set(fills).size, 5);
  assert.notEqual(POINT_PINS.pickup.fill, POINT_PINS.dropoff.fill);
  assert.notEqual(POINT_PINS.pickup.square, POINT_PINS.dropoff.square);
});

test("every line has an edge or fill that stands out on every ground colour", () => {
  for (const [kind, line] of Object.entries(MAP_LINES)) {
    for (const [name, ground] of Object.entries(MAP_GROUNDS)) {
      const best = Math.max(
        contrastRatio(line.fill, ground),
        line.edge ? contrastRatio(line.edge, ground) : 0,
      );
      assert.ok(best >= 3, `${kind} on ${name}: ${best}`);
    }
    if (line.edge) assert.ok(line.edgeWidth > line.width, kind);
  }
  assert.equal(MAP_LINES.walk.dotted, true);
  assert.equal(MAP_LINES.trip.dotted, false);
});

test("the driven part of the road is grey, and as wide as the way ahead", () => {
  const { driven, trip } = MAP_LINES;
  const parts = [1, 3, 5].map((i) => parseInt(driven.fill.slice(i, i + 2), 16));
  assert.ok(Math.max(...parts) - Math.min(...parts) <= 16, driven.fill);
  assert.ok(contrastRatio(driven.fill, trip.fill) >= 1.5);
  assert.deepEqual([driven.width, driven.edge, driven.edgeWidth], [trip.width, trip.edge, trip.edgeWidth]);
});

test("a badge above a pin does not move the pin off its place", () => {
  assert.equal(pinAnchorY(30, false), 0.5);
  // The disc's centre is still the anchor once the badge sits on top.
  const total = PIN_BADGE.height + PIN_BADGE.gap + 30;
  assert.equal(pinAnchorY(30, true) * total, PIN_BADGE.height + PIN_BADGE.gap + 15);
});
