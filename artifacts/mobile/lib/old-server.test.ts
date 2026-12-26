import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  askLiveAgain,
  chatPhotosAllowed,
  OLD_SERVER_RETRY_MS,
  OLD_SERVER_ROUTES,
  orOldRatingWords,
  orOldServer,
  pickupsOpen,
  routesFromServiceMap,
  ticketCancellable,
} from "./old-server";
import { buildRouteLine } from "./route-point";

const NOW = Date.parse("2026-12-24T00:00:00.000Z");
const failing = (status?: number) => async () => {
  throw Object.assign(new Error("failed"), status === undefined ? {} : { status });
};

it("chat photos: only for a server that said it takes them", () => {
  assert.equal(chatPhotosAllowed({ photosAllowed: true }), true);
  assert.equal(chatPhotosAllowed({ photosAllowed: false }), false);
  assert.equal(chatPhotosAllowed({}), false);
  assert.equal(chatPhotosAllowed(undefined), false);
});

it("e-jeep pick-ups: only for a server that said they are open", () => {
  assert.equal(pickupsOpen({ pickupOpen: true }), true);
  assert.equal(pickupsOpen({ pickupOpen: false }), false);
  assert.equal(pickupsOpen({}), false);
});

it("cancelling a ticket: by the server's word, on an old server until it leaves", () => {
  const ticket = (status: "confirmed" | "boarded", bookingOpen: boolean, canCancel?: boolean) => ({ status, canCancel, run: { bookingOpen } });
  // Booking closes when the trip leaves; cancelling does not any more.
  assert.equal(ticketCancellable(ticket("confirmed", false, true)), true);
  assert.equal(ticketCancellable(ticket("confirmed", true, false)), false);
  assert.equal(ticketCancellable(ticket("confirmed", true)), true);
  assert.equal(ticketCancellable(ticket("confirmed", false)), false);
  assert.equal(ticketCancellable(ticket("boarded", true)), false);
});

describe("a rating with words an old server does not know", () => {
  const RATING = {
    rating: 1,
    comment: "50 pesos more",
    tags: ["Asked for more than the fare", "Unsafe driving", "Not polite"],
  };
  /** Sends it to a server that gives these answers one after the other, null for saved. */
  const rate = async (rating: Parameters<typeof orOldRatingWords>[0], answers: (number | null)[]) => {
    const sent: unknown[] = [];
    const answer = await orOldRatingWords(rating, async (body) => {
      const status = answers[sent.length];
      sent.push(body);
      if (status !== null) throw Object.assign(new Error("failed"), { status });
      return "saved";
    }).catch((error: { status: number }) => error.status);
    return { answer, sent };
  };

  it("goes once more without them, and they stand before the comment", async () => {
    assert.deepEqual(await rate(RATING, [400, null]), {
      answer: "saved",
      sent: [RATING, { rating: 1, tags: ["Unsafe driving"], comment: "Asked for more than the fare, Not polite. 50 pesos more" }],
    });
    const { sent } = await rate({ rating: 2, comment: undefined, tags: ["Not polite"] }, [400, null]);
    assert.deepEqual(sent[1], { rating: 2, tags: [], comment: "Not polite" });
  });

  it("a comment that leaves no room for them stays whole", async () => {
    // 500 characters is what a server takes.
    const second = async (comment: string) => (await rate({ ...RATING, comment }, [400, null])).sent[1] as typeof RATING;
    assert.equal((await second("a".repeat(458))).comment.length, 500);
    assert.equal((await second("a".repeat(459))).comment, "a".repeat(459));
  });

  it("is sent once to a server that takes them, and when they are not the reason", async () => {
    assert.deepEqual(await rate(RATING, [null]), { answer: "saved", sent: [RATING] });
    for (const status of [401, 403, 409, 429, 500]) {
      assert.deepEqual(await rate(RATING, [status]), { answer: status, sent: [RATING] });
    }
    const known = { rating: 5, tags: ["Polite", "Good route"] };
    assert.deepEqual(await rate(known, [400]), { answer: 400, sent: [known] });
    // The second answer is the last word.
    assert.equal((await rate(RATING, [400, 409])).answer, 409);
  });
});

describe("an old server without the map calls", () => {
  it("404 gives the fallback; every other failure stays a failure", async () => {
    assert.equal(await orOldServer(failing(404), () => null), null);
    assert.equal(await orOldServer(async () => "new", () => null), "new");
    for (const status of [undefined, 401, 403, 429, 500, 503]) {
      await assert.rejects(orOldServer(failing(status), () => null), /failed/, String(status));
    }
  });

  it("is not asked again for 10 minutes", () => {
    assert.equal(OLD_SERVER_RETRY_MS, 600_000);
    assert.equal(askLiveAgain(null, NOW, NOW + 10_000), false);
    assert.equal(askLiveAgain(null, NOW, NOW + OLD_SERVER_RETRY_MS - 1), false);
    assert.equal(askLiveAgain(null, NOW, NOW + OLD_SERVER_RETRY_MS), true);
    // The phone's clock was turned back: ask rather than wait for hours.
    assert.equal(askLiveAgain(null, NOW, NOW - 3_600_000), true);
    // A new server, or no answer yet, is asked at every poll.
    assert.equal(askLiveAgain({}, NOW, NOW + 10_000), true);
    assert.equal(askLiveAgain(undefined, 0, NOW), true);
  });

  it("the public service map gives the lines and stops, but no picking on the road", () => {
    const polyline = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";
    const routes = routesFromServiceMap({
      ejeep: { name: "Loop", stops: [{ name: "Payanan", lat: 18.2, lon: 121.3 }, { name: "Market", lat: null, lon: null }] },
      etrikeRoutes: [
        { id: 12, name: "Luna loop", polyline, stops: [{ name: "Plaza", lat: 18.3, lon: 121.4 }, { name: "School", lat: 18.31, lon: 121.41 }] },
        { id: 13, name: "No road", polyline: null, stops: [] },
      ],
    });
    assert.equal(routes.version, OLD_SERVER_ROUTES);
    assert.deepEqual(routes.etrikeRoutes.map((r) => [r.id, r.name, r.line?.polyline ?? null]), [[12, "Luna loop", polyline], [13, "No road", null]]);
    const luna = routes.etrikeRoutes[0]!;
    assert.deepEqual(luna.stops.map((s) => [s.name, s.sequence]), [["Plaza", 1], ["School", 2]]);
    assert.equal(buildRouteLine(luna.line, luna.stops.map((s) => String(s.id)), true), null);
    assert.deepEqual(routes.ejeep?.directions.map((d) => [d.line, d.stops.map((s) => s.name)]), [[null, ["Payanan", "Market"]]]);
    assert.equal(new Set(routes.ejeep!.directions[0]!.stops.map((s) => s.key)).size, 2);
    assert.equal(routesFromServiceMap({ ejeep: null, etrikeRoutes: [] }).ejeep, null);
  });

  it("only old-server.ts knows about the fallback calls", () => {
    const root = new URL("..", import.meta.url);
    const users = ["app", "components", "hooks", "lib"].flatMap((dir) =>
      readdirSync(new URL(`${dir}/`, root), { recursive: true, encoding: "utf8" })
        .filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".test.ts"))
        .map((name) => `${dir}/${name.replaceAll("\\", "/")}`)
        .filter((path) => /getPublicServiceMap|routesFromServiceMap/.test(readFileSync(new URL(path, root), "utf8"))),
    );
    assert.deepEqual(users, ["lib/old-server.ts"]);
  });
});
