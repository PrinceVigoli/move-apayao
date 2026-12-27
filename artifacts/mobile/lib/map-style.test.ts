import assert from "node:assert/strict";
import { test } from "node:test";
import { LIGHT_MAP_STYLE, MAP_GROUNDS, MAP_LABEL } from "./map-style";
import { contrastRatio } from "./map-tokens";

type Rule = (typeof LIGHT_MAP_STYLE)[number];

/** What Google ends up drawing: the last matching rule wins. */
function resolved(featureType: string | null, elementType: string, key: "color" | "visibility") {
  const matches = (rule: Rule) => {
    const feature = rule.featureType ?? "all";
    const element = rule.elementType ?? "all";
    const featureHit =
      feature === "all" || (featureType !== null && (feature === featureType || featureType.startsWith(`${feature}.`)));
    const elementHit = element === "all" || element === elementType || elementType.startsWith(`${element}.`);
    return featureHit && elementHit;
  };
  let value: string | undefined;
  for (const rule of LIGHT_MAP_STYLE) {
    if (!matches(rule)) continue;
    for (const styler of rule.stylers) if (styler[key] !== undefined) value = styler[key];
  }
  return value;
}

test("the style is never empty and every colour is written out", () => {
  assert.ok(LIGHT_MAP_STYLE.length > 10);
  for (const rule of LIGHT_MAP_STYLE) {
    assert.ok(rule.stylers.length > 0, JSON.stringify(rule));
    for (const styler of rule.stylers) {
      const values = Object.entries(styler);
      assert.ok(values.length > 0, JSON.stringify(rule));
      for (const [key, value] of values) {
        if (key === "color") assert.match(value, /^#[0-9A-F]{6}$/);
        else assert.ok(key === "visibility" && ["on", "off"].includes(value), `${key}: ${value}`);
      }
    }
  }
  // It travels to the native map as JSON text.
  assert.deepEqual(JSON.parse(JSON.stringify(LIGHT_MAP_STYLE)), LIGHT_MAP_STYLE);
});

test("anything the table does not name still gets a light colour", () => {
  assert.equal(resolved(null, "geometry.fill", "color"), "#F3F1EA");
  assert.equal(resolved(null, "geometry.stroke", "color"), "#F3F1EA");
  assert.equal(resolved(null, "labels.text.fill", "color"), "#33413B");
  assert.equal(resolved(null, "labels.text.stroke", "color"), "#FFFFFF");
});

test("each feature has its own light colour", () => {
  const expected: [string, string, string][] = [
    ["landscape", "geometry.fill", "#EEF0E6"],
    ["landscape.natural", "geometry.fill", "#DDE8D3"],
    ["landscape.natural.terrain", "geometry.fill", "#DDE8D3"],
    ["poi.park", "geometry.fill", "#DDE8D3"],
    ["landscape.man_made", "geometry.fill", "#E6E4DC"],
    ["water", "geometry.fill", "#BBD9EA"],
    ["water", "labels.text.fill", "#2F5F7A"],
    ["road.local", "geometry.fill", "#FFFFFF"],
    ["road.local", "geometry.stroke", "#D3D6CF"],
    ["road.arterial", "geometry.fill", "#FFF3CF"],
    ["road.arterial", "geometry.stroke", "#D9C48A"],
    ["road.highway", "geometry.fill", "#FFF3CF"],
    ["road.highway.controlled_access", "geometry.fill", "#FFF3CF"],
    ["road.highway", "geometry.stroke", "#D9C48A"],
  ];
  for (const [feature, element, color] of expected) {
    assert.equal(resolved(feature, element, "color"), color, `${feature} ${element}`);
  }
});

test("business and transit icons are hidden, the useful landmarks are not", () => {
  for (const feature of ["poi", "poi.business", "poi.attraction", "transit.station", "transit.station.bus"]) {
    assert.equal(resolved(feature, "labels.icon", "visibility"), "off", feature);
  }
  for (const feature of ["poi.school", "poi.medical", "poi.government", "poi.place_of_worship"]) {
    assert.equal(resolved(feature, "labels.icon", "visibility"), "on", feature);
  }
});

test("map words are readable on every ground colour", () => {
  for (const [name, ground] of Object.entries(MAP_GROUNDS)) {
    assert.ok(contrastRatio(MAP_LABEL.text, ground) >= 4.5, name);
  }
  assert.ok(contrastRatio(MAP_LABEL.water, MAP_GROUNDS.water) >= 4.5);
});
