import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { tripSheetMaxHeight } from "./home-view";
import { isFramed, isUncovered } from "./map-camera";
import {
  boundsCorners,
  cameraMove,
  moveCorners,
  movesWithUser,
  NO_FOCUS,
  planFocus,
  routeMapFocus,
  usableInsets,
  type FocusMemory,
  type LatLng,
  type MapFocus,
} from "./map-focus";
import { nextPickupPlace, STREET_ZOOM_DELTA, type PickupPlace } from "./pickup-precision";

const A = { latitude: 18.2, longitude: 121.3 };
const B = { latitude: 18.3, longitude: 121.4 };
const none = { top: 0, right: 0, bottom: 0, left: 0 };
const sheet = { ...none, bottom: 300 };
const fit: MapFocus = { key: "trip", type: "fit", points: [A, B] };
const size = { width: 360, height: 700 };

/**
 * "recenter": a tap on the round button that gives the map back to the page.
 * "look": the map is not framed, but the place the page asks about must be seen.
 */
function replay(steps: ([MapFocus | null, typeof none] | "pan" | "recenter")[]): (boolean | "look")[] {
  let memory: FocusMemory = NO_FOCUS;
  const runs: (boolean | "look")[] = [];
  for (const step of steps) {
    if (step === "pan" || step === "recenter") {
      memory = { ...memory, touched: step === "pan" };
      continue;
    }
    const plan = planFocus(memory, step[0], step[1]);
    memory = plan.memory;
    runs.push(plan.look ? "look" : plan.run);
  }
  return runs;
}

test("a focus runs once per key", () => {
  assert.deepEqual(replay([[fit, none], [fit, none], [{ ...fit, key: "other" }, none], [fit, none]]), [true, false, true, true]);
  assert.deepEqual(replay([[null, none]]), [false]);
  assert.deepEqual(replay([[fit, none], [null, none], [fit, none]]), [true, false, true]);
});

test("a sheet that grows frames again, but never after the person moved the map", () => {
  assert.deepEqual(replay([[fit, none], [fit, sheet], [fit, sheet]]), [true, true, false]);
  assert.deepEqual(replay([[fit, none], "pan", [fit, sheet]]), [true, false]);
  // A new place to show is always shown.
  assert.deepEqual(replay([[fit, none], "pan", [{ ...fit, key: "next" }, sheet]]), [true, true]);
});

test("the trip's road frames again when it arrives, once, and never after a pan", () => {
  const trip = (road: boolean): MapFocus => routeMapFocus({ pickup: A, dropoff: B, road: road ? [A, B] : [] })!;
  assert.deepEqual(replay([[trip(false), none], [trip(true), none], [trip(true), none]]), [true, true, false]);
  // A new passenger count asks the fare again: the road goes away and comes back.
  assert.deepEqual(replay([[trip(true), none], [trip(false), none], [trip(true), none]]), [true, false, false]);
  assert.deepEqual(replay([[trip(true), none], "pan", [trip(false), none], [trip(true), none]]), [true, false, false]);
  assert.deepEqual(replay([[trip(false), none], "pan", [trip(true), none]]), [true, false]);
  // Framed without the road because the sheet changed meanwhile: the road still gets its turn.
  assert.deepEqual(replay([[trip(true), none], [trip(false), sheet], [trip(true), sheet]]), [true, true, true]);
});

test("follow moves with the vehicle until a pan", () => {
  const at = (point: typeof A): MapFocus => ({ key: "follow", type: "follow", point });
  assert.deepEqual(replay([[at(A), none], [at(A), none], [at(B), none], "pan", [at(A), none]]), [true, false, true, false]);
  // A centre focus does not chase its point.
  const center = (point: typeof A): MapFocus => ({ key: "me", type: "center", point });
  assert.deepEqual(replay([[center(A), none], [center(B), none]]), [true, false]);
});

test("a once focus never comes back, even after another focus", () => {
  const me: MapFocus = { key: "me", type: "center", point: A, once: true };
  assert.deepEqual(replay([[me, none], [fit, none], [me, none]]), [true, true, false]);
});

test("a polite focus gives way to the person's own panning", () => {
  const me: MapFocus = { key: "me", type: "center", point: A, once: true, polite: true };
  const all: MapFocus = { ...fit, key: "all", polite: true };
  assert.deepEqual(replay([[all, none], [me, none]]), [true, true]);
  assert.deepEqual(replay([[all, none], "pan", [me, none], [me, sheet]]), [true, false, false]);
  // Passed over is done: it does not come back later.
  assert.deepEqual(replay([[all, none], "pan", [me, none], [fit, none], [me, none]]), [true, false, true, false]);
});

test("a recenter tap lets the map move once; panning after it counts again", () => {
  const at = (key: string): [MapFocus, typeof none] => [{ ...fit, key, polite: true }, none];
  // The e-jeep goes and comes back on a weak signal.
  assert.deepEqual(
    replay([at("0|ride"), "pan", "recenter", at("1|ride"), "pan", at("1|ejeep"), at("1|ride")]),
    [true, true, false, false],
  );
});

test("boundsCorners", () => {
  assert.equal(boundsCorners([]), null);
  assert.deepEqual(boundsCorners([B, A, { latitude: 18.25, longitude: 121.35 }]), [A, B]);
});

test("cameraMove fits the route and keeps one point at street level", () => {
  assert.deepEqual(cameraMove(fit, size, none), { type: "fit", corners: [A, B], edge: 32 });
  const street = { ...A, latitudeDelta: STREET_ZOOM_DELTA, longitudeDelta: STREET_ZOOM_DELTA };
  assert.deepEqual(cameraMove({ ...fit, points: [A] }, size, none), { type: "region", region: street });
  assert.deepEqual(cameraMove({ key: "c", type: "center", point: A }, size, none), { type: "region", region: street });
  assert.deepEqual(cameraMove({ key: "c", type: "center", point: A, delta: 0.02 }, size, none), {
    type: "region",
    region: { ...A, latitudeDelta: 0.02, longitudeDelta: 0.02 },
  });
  assert.equal(cameraMove({ ...fit, points: [] }, size, none), null);
});

test("two points a few metres apart do not zoom in past street level", () => {
  const near = { latitude: A.latitude + 0.0001, longitude: A.longitude };
  const move = cameraMove({ ...fit, points: [A, near] }, size, none);
  assert.equal(move?.type, "region");
  assert.ok(move?.type === "region" && move.region.latitudeDelta === STREET_ZOOM_DELTA);
  // maxZoom 14 shows about 0.03 degrees on a 360 dp wide map.
  const capped = cameraMove({ ...fit, points: [A, { ...A, longitude: A.longitude + 0.01 }], maxZoom: 14 }, size, none);
  assert.ok(capped?.type === "region" && Math.abs(capped.region.longitudeDelta - 0.0309) < 0.001);
});

test("a sheet that covers nearly everything never leaves the map without room", () => {
  // Google throws when the padding is bigger than the map.
  assert.deepEqual(usableInsets(sheet, size), sheet);
  const huge = usableInsets({ top: 200, right: 0, bottom: 680, left: 0 }, size);
  assert.ok(size.height - huge.top - huge.bottom >= 96);
  assert.ok(huge.top >= 0 && huge.bottom >= 0);
  const small = { width: 300, height: 110 };
  const move = cameraMove(fit, small, none);
  assert.ok(move?.type === "fit" && small.height - 2 * move.edge >= 48);
  const tight = usableInsets({ ...none, bottom: 90 }, small);
  const tightMove = cameraMove(fit, small, tight);
  assert.ok(tightMove?.type === "fit" && tightMove.edge >= 0 && tight.bottom + 2 * tightMove.edge < small.height);
});

/** Where Google's map draws a place after a fit or a region: the corners as big as possible in the free part inside the edge, and in its middle. */
function drawnAt(place: typeof A, move: ReturnType<typeof cameraMove>, map: typeof size, insets: typeof none) {
  assert.ok(move && move.type !== "pan");
  const x = (lon: number) => (lon * Math.PI) / 180;
  const y = (lat: number) => -Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const [sw, ne] = moveCorners(move);
  const edge = move.type === "fit" ? move.edge : 0;
  const width = map.width - insets.left - insets.right - 2 * edge;
  const height = map.height - insets.top - insets.bottom - 2 * edge;
  const scale = Math.min(
    width / (x(ne.longitude) - x(sw.longitude)),
    height / (y(sw.latitude) - y(ne.latitude)),
  );
  const middle = { x: (x(sw.longitude) + x(ne.longitude)) / 2, y: (y(sw.latitude) + y(ne.latitude)) / 2 };
  return {
    x: insets.left + edge + width / 2 + scale * (x(place.longitude) - middle.x),
    y: insets.top + edge + height / 2 + scale * (y(place.latitude) - middle.y),
  };
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.5, `${a} instead of ${b}`);

test("a framed line ends above the credit and the round button, which stand on the sheet", () => {
  const free = { top: 200, right: 0, bottom: 150, left: 0 };
  const button = 64;
  // A line from south to north fills the height: its lowest stop stands 20 above the button.
  const long: MapFocus = { ...fit, points: [A, { latitude: 18.4, longitude: 121.32 }] };
  const south = drawnAt(A, cameraMove(long, size, free, button), size, free);
  near(size.height - free.bottom - south.y, button + 20);
  near(drawnAt({ latitude: 18.4, longitude: 121.32 }, cameraMove(long, size, free, button), size, free).y, free.top + 32);
  // A line from west to east fills the width as before, and only stands higher.
  const wide: MapFocus = { ...fit, points: [A, { latitude: 18.22, longitude: 121.6 }] };
  const before = drawnAt(A, cameraMove(wide, size, free), size, free);
  const after = drawnAt(A, cameraMove(wide, size, free, button), size, free);
  near(before.x, 32);
  near(after.x, 32);
  near(before.y - after.y, (button + 20 - 32) / 2);
  // A vehicle that comes to the pickup is framed the same way.
  const coming: MapFocus = { key: "follow", type: "follow", point: A, also: { latitude: 18.4, longitude: 121.32 } };
  near(size.height - free.bottom - drawnAt(A, cameraMove(coming, size, free, button), size, free).y, button + 20);
});

test("coming nearer, the map zooms in evenly, and the lower place stays above the round button", () => {
  const phone = { width: 384, height: 832 };
  const free = { top: 106, right: 0, bottom: 470, left: 0 };
  const pickup = { latitude: 18.02, longitude: 121.18 };
  const metres = (north: number, east: number) => ({
    latitude: pickup.latitude + north / 111_195,
    longitude: pickup.longitude + east / 105_740,
  });
  for (const [from, north, east] of [["north", 1, 0], ["south", -1, 0], ["east", 0, 1], ["north-west", 0.7, -0.7]] as const) {
    let before = 0;
    for (let away = 900; away >= 0; away -= 10) {
      const driver = metres(north * away, east * away);
      const move = cameraMove({ key: "follow", type: "follow", point: driver, also: pickup }, phone, free, 64);
      const y = [pickup, driver].map((place) => drawnAt(place, move, phone, free).y);
      const above = phone.height - free.bottom - Math.max(...y);
      assert.ok(above >= 83.5, `from the ${from}, ${away} m: ${above} dp above the sheet`);
      assert.ok(Math.min(...y) >= free.top + 31.5, `from the ${from}, ${away} m: under the top bar`);
      const hundred = drawnAt(pickup, move, phone, free).y - drawnAt(metres(100, 0), move, phone, free).y;
      if (before > 0) assert.ok(hundred > before * 0.999 && hundred < before * 1.08, `from the ${from}, ${away} m: 100 m were ${before} dp, now ${hundred}`);
      before = hundred;
    }
  }
  // The same with a zoom that a page allows at most.
  for (const away of [0, 300, 900, 1500, 3000]) {
    const both: MapFocus = { ...fit, points: [pickup, metres(away, 200)], maxZoom: 14 };
    const above = phone.height - free.bottom - drawnAt(pickup, cameraMove(both, phone, free, 64), phone, free).y;
    assert.ok(above >= 83.5, `${away} m with maxZoom: ${above} dp above the sheet`);
  }
});

test("over the higher sheet of a priced trip the whole road is in view, with its pins", () => {
  const phone = { width: 411, height: 891 };
  const bars = 163;
  // As high as its list on the owner's phone, and as high as it may be.
  for (const sheetHeight of [600, tripSheetMaxHeight(phone.height, bars)]) {
    const free = usableInsets({ top: bars, right: 0, bottom: sheetHeight, left: 0 }, phone);
    // Nothing is cut down: the map frames in what is really free.
    assert.deepEqual(free, { top: bars, right: 0, bottom: sheetHeight, left: 0 });
    for (const km of [0.2, 1, 5.6, 25]) {
      for (const [north, east] of [[1, 0], [-1, 0], [0, 1], [0.7, -0.7], [0.3, 0.95]] as const) {
        const dropoff = { latitude: A.latitude + (north * km) / 111.2, longitude: A.longitude + (east * km) / 105.6 };
        // The road goes round on one side.
        const bend = { latitude: (A.latitude + dropoff.latitude) / 2 + (0.2 * km) / 111.2, longitude: (A.longitude + dropoff.longitude) / 2 + (0.2 * km) / 105.6 };
        const road = [A, bend, dropoff];
        const focus = routeMapFocus({ pickup: A, dropoff, road });
        const move = cameraMove(focus!, phone, free);
        const name = `${km} km, ${north} north, ${east} east, sheet ${sheetHeight}`;
        for (const place of road) {
          const at = drawnAt(place, move, phone, free);
          assert.ok(isUncovered(at, phone, free), `${name}: ${JSON.stringify(at)}`);
          assert.ok(at.x >= 16 && at.x <= phone.width - 16, name);
        }
        // And the map finds itself there: it does not move again.
        const [southWest, northEast] = moveCorners(move!);
        const edge = move!.type === "fit" ? move!.edge : 0;
        const framedIn = { top: free.top + edge, right: edge, bottom: free.bottom + edge, left: edge };
        assert.ok(isFramed([drawnAt(southWest, move, phone, free), drawnAt(northEast, move, phone, free)], phone, framedIn), name);
      }
    }
  }
});

test("with nothing on the sheet, or on a low map, a line is framed as high as it can be", () => {
  assert.deepEqual(cameraMove(fit, size, none, 0), cameraMove(fit, size, none));
  // A small map in a card: 96 of its height stay for the line.
  const card = { width: 340, height: 200 };
  const long: MapFocus = { ...fit, points: [A, { latitude: 18.4, longitude: 121.32 }] };
  const move = cameraMove(long, card, none, 64);
  near(drawnAt(A, move, card, none).y, 32 + 96);
  // Lower than that: as before.
  const low = { width: 340, height: 150 };
  assert.deepEqual(cameraMove(long, low, none, 64), cameraMove(long, low, none));
});

test("routeMapFocus: following a vehicle comes first", () => {
  const focus = routeMapFocus({ followDriver: true, driver: A, pickup: A, dropoff: B });
  assert.deepEqual(focus, { key: "follow", type: "follow", point: A });
  // No position yet: show the trip meanwhile.
  assert.equal(routeMapFocus({ followDriver: true, driver: null, pickup: A, dropoff: B })?.type, "fit");
});

test("routeMapFocus: a trip fits its whole road", () => {
  const before = routeMapFocus({ pickup: A, dropoff: B });
  const bend = { latitude: 18.5, longitude: 121.2 };
  const after = routeMapFocus({ pickup: A, dropoff: B, road: [A, bend, B] });
  assert.ok(before?.type === "fit" && after?.type === "fit");
  assert.deepEqual(before.points, [A, B]);
  assert.ok(after.points.includes(bend));
  // The same trip: the road is more to show, not a new place.
  assert.equal(before.key, after.key);
  // A refreshed fare for the same trip does not move the map.
  assert.equal(routeMapFocus({ pickup: A, dropoff: B, road: [A, B] })?.key, after.key);
  assert.notEqual(routeMapFocus({ pickup: B, dropoff: A, road: [A, B] })?.key, after.key);
});

test("routeMapFocus: a route shows all its stops and its line", () => {
  const stops = [{ ...A, id: 1 }, { ...B, id: 2 }];
  const focus = routeMapFocus({ stops, path: [A, { latitude: 18.6, longitude: 121 }], user: A });
  assert.ok(focus?.type === "fit" && focus.points.length === 4);
  // Selecting a stop or a new waiting count is not a new place to show.
  assert.equal(routeMapFocus({ stops: stops.map((s) => ({ ...s })) })?.key, focus.key);
});

test("routeMapFocus: one point, then the person, once", () => {
  assert.deepEqual(routeMapFocus({ dropoff: B, user: A }), { key: "point:18.3,121.4", type: "center", point: B });
  assert.deepEqual(routeMapFocus({ pickup: A, user: B }), { key: "point:18.2,121.3", type: "center", point: A });
  assert.deepEqual(routeMapFocus({ user: A }), { key: "user", type: "center", point: A, once: true });
  // A placeholder position is not the person.
  assert.equal(routeMapFocus({ user: A, userIsFallback: true }), null);
  assert.equal(routeMapFocus({}), null);
});

test("a driver who is still coming: the map shows driver and pickup together", () => {
  const pickup = { latitude: 18.02, longitude: 121.18 };
  const far = { latitude: 18.05, longitude: 121.2 };
  const near = { latitude: 18.0201, longitude: 121.1801 };
  const dropoff = { latitude: 18.3, longitude: 121.4 };
  const size = { width: 360, height: 700 };
  const free = { top: 130, right: 0, bottom: 380, left: 0 };
  const coming = (driver: typeof far) => routeMapFocus({ followDriver: true, coming: true, driver, pickup, dropoff })!;

  assert.deepEqual(coming(far), { key: "follow", type: "follow", point: far, also: pickup });
  const move = cameraMove(coming(far), size, free);
  assert.ok(move?.type === "fit");
  assert.deepEqual(move.corners, [pickup, far]);
  // Nearly there: never closer than street zoom, both still in view.
  const close = cameraMove(coming(near), size, free);
  assert.ok(close?.type === "region");
  assert.equal(close.region.latitudeDelta, STREET_ZOOM_DELTA);

  // It frames again as the driver comes nearer, not after the person moved the map.
  const first = planFocus(NO_FOCUS, coming(far), free);
  assert.equal(planFocus(first.memory, coming(far), free).run, false);
  assert.equal(planFocus(first.memory, coming(near), free).run, true);
  assert.equal(planFocus({ ...first.memory, touched: true }, coming(near), free).run, false);

  // On board: the vehicle alone, also when it has not moved since.
  const riding = routeMapFocus({ followDriver: true, coming: false, driver: far, pickup, dropoff })!;
  assert.deepEqual(riding, { key: "follow", type: "follow", point: far });
  assert.equal(planFocus(first.memory, riding, free).run, true);
  assert.equal(planFocus({ ...first.memory, touched: true }, riding, free).run, false);
});

test("a pickup that finds a better position by itself never takes the map back from the person", () => {
  const better = { latitude: 18.2001, longitude: 121.3002 };
  const own = (pickup: typeof A, dropoff?: typeof A, road: (typeof A)[] = []): [MapFocus | null, typeof none] => [
    routeMapFocus({ pickup, pickupMovesByItself: true, dropoff, road, user: pickup }),
    sheet,
  ];
  const chosen = (pickup: typeof A): [MapFocus | null, typeof none] => [routeMapFocus({ pickup, user: A }), sheet];
  const empty: [MapFocus | null, typeof none] = [routeMapFocus({ user: A }), sheet];

  // The first position is always shown. The map goes along with better ones, until the person moves it or taps a c-trike.
  assert.deepEqual(replay([[null, none], "pan", own(A), own(better), own(better)]), [false, true, true, false]);
  assert.deepEqual(replay([own(A), "pan", own(better), own(A)]), [true, false, false]);
  // Also while the sheet changes size.
  assert.deepEqual(replay([[own(A)[0], none], own(A), "pan", own(better), [own(better)[0], none]]), [true, true, false, false]);
  // A destination chosen after that is a new place to show, the pickup that still moves is not.
  assert.deepEqual(replay([own(A), "pan", own(A, B), own(better, B), "pan", own(A, B)]), [true, true, true, false]);
  assert.deepEqual(replay([own(A, B), own(A, B, [A, B]), "pan", own(better, B, [better, B])]), [true, true, false]);
  // 'Use my current location' empties the pickup first: shown again, also at the same place.
  assert.deepEqual(replay([empty, own(A), "pan", empty, own(A)]), [true, true, false, true]);
  // A pin the person placed is always shown.
  assert.deepEqual(replay([own(A), "pan", chosen(A), "pan", chosen(better)]), [true, true, true]);
});

test("after the round button the map goes along with a position that still gets more exact, until the next pan", () => {
  const better = { latitude: 18.2001, longitude: 121.3002 };
  const own = (pickup: typeof A, user = pickup) => routeMapFocus({ pickup, pickupMovesByItself: true, user });
  assert.equal(movesWithUser(own(A), A), true);
  assert.deepEqual(
    replay([[own(A), sheet], "pan", "recenter", [own(better), sheet], "pan", [own(A), sheet]]),
    [true, true, false],
  );
  // The button shows the phone's place. Another place of the page must not take the map from there when the sheet changes size.
  assert.equal(movesWithUser(own(B, A), A), false, "the terminal the person stands at");
  assert.equal(movesWithUser(routeMapFocus({ pickup: A, user: A }), A), false, "a place the person chose");
  assert.equal(movesWithUser(routeMapFocus({ user: A }), A), false, "no pickup");
  assert.equal(movesWithUser(routeMapFocus({ followDriver: true, driver: A }), A), false);
  assert.equal(movesWithUser(null, A), false);
});

test("back in the app at another place, the map goes to the pickup there, also after a pan; at the same place it stays", () => {
  const north = (m: number) => ({ ...A, latitude: A.latitude + m / 111_195 });
  // With a destination there is no round button to find the pin again.
  for (const dropoff of [undefined, B]) {
    const focus = (pickup: typeof A, pickupPlaceNo: number): [MapFocus | null, typeof none] => [
      routeMapFocus({ pickup, pickupMovesByItself: true, pickupPlaceNo, dropoff, user: pickup }),
      sheet,
    ];
    /** The pickup was at A, and these are the positions since the return. */
    const back = (...positions: (typeof A)[]) => {
      let place: PickupPlace = { no: 0, before: { ...A, accuracyM: 0 } };
      return positions.map((pickup) => focus(pickup, (place = nextPickupPlace(place, pickup, 0)).no));
    };
    const [rough, there, exact] = back(north(60), north(300), north(310));
    assert.deepEqual(replay([focus(A, 0), "pan", rough!, there!, exact!]), [true, false, true, true]);
    // Shown once: the next pan counts again.
    assert.deepEqual(replay([focus(A, 0), "pan", there!, "pan", exact!]), [true, true, false]);
    assert.deepEqual(replay([focus(A, 0), "pan", ...back(north(60), north(20))]), [true, false, false]);
    // At the same place, a position far off because it is rough: the map stays, whether a better one comes or not.
    const left: PickupPlace = { no: 0, before: { ...A, accuracyM: 15 } };
    const { no } = nextPickupPlace(left, north(348), 600);
    assert.deepEqual(replay([focus(A, 0), "pan", focus(north(348), no), focus(north(5), no)]), [true, false, false]);
    // Far away a rough one is enough. Who moves the map after that is left alone when the better one comes.
    const far = nextPickupPlace(left, north(3_000), 600);
    const better = nextPickupPlace(far, north(3_100), 15);
    assert.deepEqual(
      replay([focus(A, 0), "pan", focus(north(3_000), far.no), "pan", focus(north(3_100), better.no)]),
      [true, true, false],
    );
  }
});

test("the page asks about the pin: it must be seen, also after a pan, and the zoom the person chose stays", () => {
  const better = { latitude: 18.2001, longitude: 121.3002 };
  for (const dropoff of [undefined, B]) {
    const own = (pickup: typeof A, pickupAsked: number, insets = sheet): [MapFocus | null, typeof none] => [
      routeMapFocus({ pickup, pickupMovesByItself: true, pickupAsked, dropoff, user: pickup }),
      insets,
    ];
    // Once for each question, and again when the sheet folds or the position gets better, until the next pan.
    assert.deepEqual(
      replay([own(A, 0), "pan", own(A, 1), own(A, 1), own(A, 1, none), own(better, 1, none), "pan", own(A, 1), own(A, 2)]),
      [true, "look", false, "look", "look", false, "look"],
    );
    // A map nobody moved is framed again when the sheet folds, like without a question.
    assert.deepEqual(replay([own(A, 0), own(A, 1), own(A, 1, none)]), [true, "look", true]);
    // So is one that the round button gave back to the page.
    assert.deepEqual(replay([own(A, 0), "pan", own(A, 1), "recenter", own(better, 1)]), [true, "look", true]);
    // Another place to show is no new question.
    const next = routeMapFocus({ pickup: A, pickupMovesByItself: true, pickupAsked: 1, dropoff: better });
    assert.deepEqual(replay([own(A, 1), "pan", [next, sheet], [next, sheet], "pan", [next, none]]), [true, true, false, false]);
  }
  const trip = (pickupAsked: number, road: LatLng[] = []) =>
    routeMapFocus({ pickup: A, pickupMovesByItself: true, pickupAsked, dropoff: B, road })!;
  assert.equal(planFocus(planFocus(NO_FOCUS, trip(0), sheet).memory, trip(1), sheet).look, A, "the pin, not the trip");
  // The road that arrives after the question moves no pin.
  assert.deepEqual(
    replay([[trip(0), sheet], "pan", [trip(1), sheet], [trip(1, [A, B]), sheet], [trip(1, [A, B]), sheet]]),
    [true, "look", false, false],
  );
});

test("wiring: the booking page says which pickup moves by itself", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const booking = read("../components/OnDemandBookingScreen.tsx").match(/<RouteMap[\s\S]*?\n\s*\/>/)?.[0] ?? "";
  assert.match(booking, /pickupMovesByItself=\{pickupOrigin === "gps" \|\| pickupOrigin === "terminal"\}/);
  assert.match(read("../components/RouteMap.tsx"), /focus=\{routeMapFocus\(\{[^}]*\n\s*pickup,\n\s*pickupMovesByItself,\n/);
});

test("wiring: the tracking page says until when the driver is coming", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(read("../app/trip/[id]/track.tsx"), /followDriver\n\s*driverComing=\{view\.stage === "accepted" \|\| view\.stage === "arrived"\}/);
  const map = read("../components/RouteMap.tsx");
  assert.match(map, /coming: driverComing,/);
  assert.match(map, /followDriver && driver\n\s*\? driverComing && pickup\n\s*\? firstRegion\(\[driver, pickup\]\)/);
});
