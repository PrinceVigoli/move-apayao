import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { MapLiveCtrike, MapLiveEjeep, MapLiveEtrike, MapLiveResponse, MapRoutesResponse } from "@workspace/api-client-react";
import { followVehicle, openVehicle, pointPopup, vehiclePopup, type OpenVehicle } from "./home-popup";
import { homeVehicles } from "./live-map";
import { pinsTogether } from "./map-pins";

// 07:00 in Manila on 24 December 2026.
const NOW = "2026-12-23T23:00:00.000Z";
const later = (seconds: number) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const ejeep = (over: Partial<MapLiveEjeep> = {}): MapLiveEjeep => ({
  id: 1, unitLabel: "E-jeep 1", lat: 18.25, lon: 121.35, capturedAt: NOW, runId: 40, direction: "to_asc",
  status: "on_route", nextStopName: "Luna NHS", placesFree: 17, capacity: 29, ...over,
});
const etrike = (over: Partial<MapLiveEtrike> = {}): MapLiveEtrike => ({
  id: 7, routeId: 12, routeName: "Luna Centro", plateNumber: "AB 123", lat: 18.33, lon: 121.37, capturedAt: NOW,
  full: false, directionLabel: "towards Luna", ...over,
});
const ctrike = (over: Partial<MapLiveCtrike> = {}): MapLiveCtrike => ({
  driverId: "a", firstName: "Ramon", plateNumber: "ABC 123", vehicleColor: "Blue", rating: 4.9, isNewDriver: false,
  lat: 18.3, lon: 121.36, capturedAt: NOW, ...over,
});
type Vehicles = { ejeep?: MapLiveEjeep[]; etrikes?: MapLiveEtrike[]; ctrikes?: MapLiveCtrike[] };
const live = (v: Vehicles, over: Partial<MapLiveResponse> = {}): MapLiveResponse => {
  const part = <T>(vehicles: T[] = []) => ({ online: vehicles.length, vehicles });
  return {
    generatedAt: NOW, staleAfterSeconds: 180, ejeep: part(v.ejeep), etrikes: part(v.etrikes), ctrikes: part(v.ctrikes),
    nextEjeepDeparture: { runId: 41, departureAt: "2026-12-23T23:30:00.000Z", direction: "to_asc", fromStopName: "Market", toStopName: "ASC" },
    unavailable: [], ...over,
  };
};
const line = { polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@", lengthM: 1, stopMeasuresM: [0, 1], stopPinned: [true, true] };
const routes = (hasLine = true): MapRoutesResponse => ({
  version: "v", hopRadiusM: 100, attribution: "",
  ejeep: {
    serviceId: 1, name: "Pudtol–Luna loop", unitLabel: "",
    directions: [
      { direction: "to_asc", stops: [], line: hasLine ? line : null, noLineReason: hasLine ? null : "stops_missing" },
      { direction: "to_pudtol", stops: [], line: null, noLineReason: "stops_missing" },
    ],
  },
  etrikeRoutes: [12, 13].map((id) => ({
    id, name: `Route ${id}`, fare: 15, municipality: null, stopsVersion: 1, stops: [], line: hasLine ? line : null,
  })),
});
const popup = (l: MapLiveResponse, pinId: string, over: Partial<Parameters<typeof vehiclePopup>[1]> = {}) =>
  vehiclePopup(openVehicle(l, pinId)!, { live: l, routes: routes(), user: null, ...over });
const ejeepPopup = (v: Partial<MapLiveEjeep>, r = routes(), l: Partial<MapLiveResponse> = {}) =>
  popup(live({ ejeep: [ejeep(v)] }, l), "ejeep-1", { routes: r });
const titles = (p: { buttons: { title: string }[] }) => p.buttons.map((b) => b.title);

describe("e-jeep", () => {
  it("where it goes, the places, and both ways to get on", () => {
    const p = ejeepPopup({});
    assert.equal(p.title, "Pudtol–Luna loop");
    assert.deepEqual(p.lines, ["Now heading to Luna NHS · 17 of 29 places free"]);
    assert.equal(p.note, null);
    assert.deepEqual(p.buttons, [
      { title: "Pick me up here", pathname: "/ejeep", params: { pickup: "1", runId: "40" } },
      { title: "Reserve a seat", pathname: "/ejeep", params: {} },
    ]);
  });

  it("no road line: choose a stop", () => {
    for (const p of [ejeepPopup({}, routes(false)), ejeepPopup({ direction: "to_pudtol" })]) {
      assert.deepEqual(titles(p), ["Choose a stop"]);
      assert.equal(p.note, "Pick a stop to get on. Pick-up along the road is not ready yet.");
      assert.equal(p.buttons[0]!.pathname, "/ejeep");
    }
  });

  it("full, or no trip to book: no pick-up on the road", () => {
    const full = ejeepPopup({ placesFree: 0 });
    assert.deepEqual(full.lines, ["Now heading to Luna NHS · Full right now"]);
    assert.deepEqual(titles(full), ["Reserve a seat"]);
    assert.deepEqual(titles(ejeepPopup({ placesFree: 0 }, routes(false))), ["Reserve a seat"]);
    assert.deepEqual(titles(ejeepPopup({ runId: null })), ["Reserve a seat"]);
    // An unknown number of places is not "full".
    const unknown = ejeepPopup({ placesFree: null });
    assert.deepEqual([unknown.lines, titles(unknown)[0]], [["Now heading to Luna NHS"], "Pick me up here"]);
  });

  it("boarding: it has not left yet", () => {
    assert.deepEqual(ejeepPopup({ status: "boarding" }).lines, ["Boarding now · 17 of 29 places free"]);
  });

  it("between trips: the next trip, and the pick-up books that one", () => {
    const rest = { status: "between_trips", runId: null, direction: null, nextStopName: null, placesFree: null } as const;
    const p = ejeepPopup(rest);
    assert.deepEqual(p.lines, ["Next trip leaves Pudtol at 7:30 AM"]);
    assert.equal(p.buttons[0]!.params.runId, "41");
    const none = ejeepPopup(rest, routes(), { nextEjeepDeparture: null });
    assert.deepEqual([none.lines, titles(none)], [["No more e-jeep trips today."], ["Reserve a seat"]]);
  });
});

describe("e-trike", () => {
  const one = (v: Partial<MapLiveEtrike>, r = routes()) => popup(live({ etrikes: [etrike(v)] }), "etrike-7", { routes: r });
  it("route, fare, direction and plate", () => {
    const p = one({});
    assert.deepEqual([p.title, p.lines, p.note], ["Luna Centro", ["₱15, pay on board · towards Luna", "AB 123"], null]);
    assert.deepEqual(p.buttons, [
      { title: "Pick me up here", pathname: "/etrike/[id]", params: { id: "12", pickup: "1" } },
      { title: "See the stops", pathname: "/etrike/[id]", params: { id: "12" } },
    ]);
  });
  it("leaves out what is not known, and says when it is full", () => {
    assert.deepEqual(one({ plateNumber: null, directionLabel: null }).lines, ["₱15, pay on board"]);
    assert.deepEqual(one({ full: true }).lines[1], "Full right now");
    assert.deepEqual(one({ routeId: 99 }).lines, ["towards Luna", "AB 123"]);
  });
  it("a fare that is not known is left out, never \"₱0\"", () => {
    const saved = routes();
    for (const route of saved.etrikeRoutes) route.fare = 0;
    assert.deepEqual(one({}, saved).lines, ["towards Luna", "AB 123"]);
  });
  it("a route the phone does not know yet: only its stops, no promise of a pick-up on the road", () => {
    assert.deepEqual(titles(one({ routeId: 99 })), ["See the stops"]);
    const p = popup(live({ etrikes: [etrike()] }), "etrike-7", { routes: undefined });
    assert.deepEqual([titles(p), p.note], [["See the stops"], null]);
  });
  it("no road line: choose a stop", () => {
    const p = one({}, routes(false));
    assert.deepEqual([titles(p), p.buttons[0]!.pathname], [["Choose a stop"], "/etrike/[id]"]);
    assert.match(p.note!, /not ready yet/);
  });
});

describe("c-trike", () => {
  const user = { latitude: 18.3054, longitude: 121.36 };
  const one = (v: Partial<MapLiveCtrike>, at: typeof user | null = user) => popup(live({ ctrikes: [ctrike(v)] }), "ctrike-a", { user: at });
  it("driver, vehicle, distance and who really comes", () => {
    const p = one({});
    assert.equal(p.title, "Ramon · ★ 4.9");
    assert.deepEqual(p.lines, ["Blue c-trike · ABC 123 · 0.6 km away"]);
    const { lat, lon } = ctrike({});
    assert.deepEqual(one({}, { latitude: lat, longitude: lon }).lines, ["Blue c-trike · ABC 123 · under 0.1 km away"]);
    assert.equal(p.note, "The first available driver will take your ride. It may not be this one.");
    assert.deepEqual(p.buttons, [{ title: "Book a c-trike", pathname: "/ctrike", params: {} }]);
  });
  it("a new driver has no 0.0 stars", () => {
    assert.equal(one({ isNewDriver: true, rating: 0 }).title, "Ramon · New driver");
    assert.equal(one({ rating: 0 }).title, "Ramon · New driver");
    assert.equal(one({ firstName: null }).title, "C-trike driver · ★ 4.9");
  });
  it("no distance without a real position", () => {
    assert.deepEqual(one({}, null).lines, ["Blue c-trike · ABC 123"]);
    assert.deepEqual(one({ vehicleColor: "blue ", plateNumber: null }, null).lines, ["Blue c-trike"]);
    assert.deepEqual(one({ vehicleColor: null }, null).lines, ["C-trike · ABC 123"]);
  });
});

describe("while a pop-up is open", () => {
  const first = live({ ejeep: [ejeep()] });
  const empty = (seconds: number, over: Partial<MapLiveResponse> = {}) => live({}, { generatedAt: later(seconds), ...over });
  const context = (l: MapLiveResponse | null) => ({ live: l, routes: routes(), user: null });

  it("a vehicle that left stays for one poll, then is no longer online", () => {
    let open: OpenVehicle = openVehicle(first, "ejeep-1")!;
    assert.equal(followVehicle(open, first), open, "nothing new: the same object, so no redraw");
    open = followVehicle(open, empty(10));
    assert.equal(vehiclePopup(open, context(empty(10))).title, "Pudtol–Luna loop");
    assert.equal(followVehicle(open, empty(10)), open, "the same answer counts once");
    open = followVehicle(open, empty(20));
    const gone = vehiclePopup(open, context(empty(20)));
    assert.deepEqual([gone.gone, gone.title, gone.buttons], [true, "This ride is no longer online.", []]);
    // It is back.
    const back = live({ ejeep: [ejeep({ placesFree: 3 })] }, { generatedAt: later(30) });
    open = followVehicle(open, back);
    assert.match(vehiclePopup(open, context(back)).lines[0]!, /3 of 29/);
  });

  it("no signal: nothing old is shown as true, and the timetable still opens", () => {
    const open = openVehicle(first, "ejeep-1")!;
    assert.equal(followVehicle(open, null), open);
    const p = vehiclePopup(open, context(null));
    assert.deepEqual([p.title, p.lines, titles(p)], ["Pudtol–Luna loop", ["Can't update live rides"], ["Reserve a seat"]]);
    // The same when only the e-jeep part could not be read: that is not "gone".
    const unread = empty(10, { unavailable: ["ejeep"] });
    assert.equal(followVehicle(open, unread), open);
    assert.deepEqual(vehiclePopup(open, context(unread)).lines, ["Can't update live rides"]);
    const c = live({ ctrikes: [ctrike()] });
    assert.deepEqual(vehiclePopup(openVehicle(c, "ctrike-a")!, context(null)).buttons, []);
  });

  it("every pin on the map can be opened", () => {
    const all = live({ ejeep: [ejeep()], etrikes: [etrike()], ctrikes: [ctrike()] });
    const pins = homeVehicles(all, { filter: "all", routeId: null });
    assert.equal(pins.length, 3);
    for (const pin of pins) assert.ok(openVehicle(all, pin.id), pin.id);
    assert.equal(openVehicle(all, "ctrike-gone"), null);
  });
});

describe("a tap on the map", () => {
  const point = { latitude: 18.3, longitude: 121.4 };
  const tap = (over: Partial<Parameters<typeof pointPopup>[0]> = {}) =>
    pointPopup({ filter: "all", routes: routes(), routeId: null, point, name: null, key: "k1", ...over });

  it("all or c-trike: go here by c-trike", () => {
    for (const filter of ["all", "ctrike"] as const) {
      const p = tap({ filter, name: "Luna Market" });
      assert.deepEqual([p.title, p.pin], ["Luna Market", "dropoff"]);
      assert.deepEqual(p.buttons, [{
        title: "Go here by c-trike", pathname: "/ctrike",
        params: { destLat: "18.3", destLon: "121.4", destLabel: "Luna Market", key: "k1" },
      }]);
    }
    const plain = tap();
    assert.equal(plain.title, "Pinned spot");
    assert.equal("destLabel" in plain.buttons[0]!.params, false);
  });

  it("e-jeep or e-trike: pick me up here, with that point", () => {
    const e = tap({ filter: "ejeep" });
    assert.equal(e.pin, "board");
    assert.deepEqual(e.buttons, [{ title: "Pick me up here", pathname: "/ejeep", params: { pickup: "1", lat: "18.3", lon: "121.4" } }]);
    const t = tap({ filter: "etrike", routeId: 12 });
    assert.deepEqual(t.buttons[0], { title: "Pick me up here", pathname: "/etrike/[id]", params: { id: "12", pickup: "1", lat: "18.3", lon: "121.4" } });
  });

  it("lines saved from an old server cannot be picked on", () => {
    const old = routes();
    for (const route of old.etrikeRoutes) route.line = { ...line, stopMeasuresM: [], stopPinned: [] };
    assert.deepEqual(titles(tap({ filter: "etrike", routeId: 12, routes: old })), ["Choose a stop"]);
    assert.deepEqual(titles(popup(live({ etrikes: [etrike()] }), "etrike-7", { routes: old })), ["Choose a stop"]);
  });

  it("no road line: choose a stop; several routes: which one first", () => {
    assert.deepEqual(titles(tap({ filter: "ejeep", routes: routes(false) })), ["Choose a stop"]);
    assert.deepEqual(titles(tap({ filter: "etrike", routeId: 12, routes: routes(false) })), ["Choose a stop"]);
    const which = tap({ filter: "etrike" });
    assert.deepEqual([which.chooseRoute, which.buttons], [true, []]);
    // Nothing to choose from: a way on, not an empty question.
    for (const none of [undefined, { ...routes(), etrikeRoutes: [] }]) {
      const p = tap({ filter: "etrike", routes: none });
      assert.deepEqual([p.chooseRoute, p.buttons], [false, [{ title: "See the e-trike routes", pathname: "/etrike", params: {} }]]);
    }
  });
});

describe("pins on top of each other", () => {
  it("lists the ones closer than 24 dp, the tapped one first", () => {
    const at = [{ id: "a", x: 100, y: 100 }, { id: "b", x: 110, y: 110 }, { id: "c", x: 124, y: 100 }, { id: "d", x: 100, y: 77 }];
    assert.deepEqual(pinsTogether("d", at), ["d", "a"]);
    assert.deepEqual(pinsTogether("a", at), ["a", "b", "d"]);
    assert.deepEqual(pinsTogether("c", at), ["c", "b"]);
    assert.deepEqual(pinsTogether("gone", at), ["gone"]);
  });
});

describe("the screen", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const home = read("../app/(tabs)/index.tsx");
  it("the buttons stay in view when large text makes the pop-up scroll", () => {
    const card = read("../components/home/HomePopup.tsx").match(/export function PopupCard[\s\S]*?\n\}\n/)?.[0] ?? "";
    const [scrolls, pinned] = card.split("</ScrollView>");
    assert.match(scrolls!, /\{children\}/);
    assert.match(pinned ?? "", /buttons\.map/);
  });
  it("Android Back closes the pop-up first", () => {
    assert.match(home, /BackHandler\.addEventListener\("hardwareBackPress", \(\) => \{\s*setPopup\(null\);\s*return true;/);
  });
  it("the ride whose card is open has a ring on the map, as long as the card is open", () => {
    assert.match(
      home,
      /vehicles=\{withSelected\(homeVehicles\(live, view\), popup\?\.kind === "vehicle" \? popup\.open\.pinId : null\)\}/,
    );
  });
  it("the photo is asked for only when a c-trike is open, and a 404 means it left", () => {
    const card = read("../components/home/HomePopup.tsx");
    assert.match(card, /useGetMapCtrike\(driverId, \{/);
    assert.match(card, /status === 404/);
    assert.match(card, /This ride is no longer online\.|GONE_COPY/);
    // A driver's photo is not kept on the phone.
    assert.match(card, /cachePolicy="memory"/);
  });
  it("the map tells which pins lie together", () => {
    const map = read("../components/map/AppMap.tsx");
    assert.match(map, /pointForCoordinate\(/);
    assert.match(map, /pinsTogether\(/);
    assert.match(home, /together\.length > 1 \? setPopup\(\{ kind: "which", pinIds: together \}\)/);
    assert.match(read("../components/home/HomePopup.tsx"), /title="Which one\?"/);
  });
});
