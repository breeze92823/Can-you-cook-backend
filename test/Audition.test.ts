import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

// Shrink every timer 50x so a whole audition runs in a few seconds (read by AuditionRoom.onCreate).
process.env.AUDITION_SCALE = "0.02";

import type appConfig from "../src/app.config.js";
import { AuditionState } from "../src/rooms/schema/AuditionState.js";
import { board, categories, freshGrades, passMinFor, verdicts } from "../src/audition.js";
import { cleanDish, dishBonus, pickEvents } from "../src/dish.js";
import { sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

const until = async (cond: () => boolean, ms = 8000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting for condition");
    await sleep(15);
  }
};

describe("audition rules", () => {
  it("scores three categories and clamps", () => {
    const perfect = categories({ chop: 1, cook: 1, season: 1, plate: 1 }, 1, 0);
    assert.ok(perfect.total > 0.99);
    const bad = categories(freshGrades(), 0, 0.1);
    assert.ok(bad.total < 0.2);
  });

  it("passes the top half of the REAL players (min score), NPCs rank below", () => {
    const v = verdicts([
      { id: "a", name: "A", total: 0.9 },
      { id: "b", name: "B", total: 0.7 },
      { id: "c", name: "C", total: 0.6 },
      { id: "d", name: "D", total: 0.2 },
    ]);
    assert.strictEqual(v.get("a")!.pass, true);
    assert.strictEqual(v.get("b")!.pass, true);
    assert.strictEqual(v.get("c")!.pass, false, "only the top half passes");
    assert.strictEqual(v.get("d")!.pass, false);
    assert.strictEqual(v.get("a")!.passCount, 2);
    assert.strictEqual(v.get("c")!.closeCall, true, "first spot under the cut is a close call");
    assert.strictEqual(v.get("d")!.closeCall, false);
    assert.ok(v.get("c")!.payout > v.get("d")!.payout, "better placement pays more");
    // a lone real player still needs the minimum score
    assert.strictEqual(verdicts([{ id: "x", name: "X", total: 0.3 }]).get("x")!.pass, false);
    assert.strictEqual(verdicts([{ id: "x", name: "X", total: 0.6 }]).get("x")!.pass, true);
    // ties: faster serve first, then better technique
    const tie = verdicts([
      { id: "slow", name: "S", total: 0.7, speed: 0.2, technique: 0.9 },
      { id: "fast", name: "F", total: 0.7, speed: 0.6, technique: 0.5 },
      { id: "tech", name: "T", total: 0.7, speed: 0.6, technique: 0.8 },
      { id: "low", name: "L", total: 0.6 },
    ]);
    assert.deepStrictEqual(["tech", "fast", "slow", "low"].map((id) => tie.get(id)!.rank), [1, 2, 3, 4]);
    const rows = board([{ id: "a", name: "A", total: 0.4 }], ["n1", "n2", "n3"], () => 0.5);
    assert.strictEqual(rows.length, 4);
    assert.ok(rows.slice(1).every((r) => r.npc && r.score < 0.4), "NPCs score below the lowest real player");
  });

  it("scores recipes, cook-method fit, the Judge's Twist and a missing mystery ingredient", () => {
    const d = dishBonus(["Salmon", "Lemon", "Herbs", "Rice"], "pan", "Salmon", "fruit");
    assert.strictEqual(d.recipe, "citrus_salmon");
    assert.strictEqual(d.recipeBonus, 0.08);
    assert.ok(d.fit > 0, "pan suits salmon");
    assert.strictEqual(d.twistOk, true);
    assert.strictEqual(dishBonus(["Salmon", "Lemon", "Herbs"], "oven", "Salmon", "").recipeBonus, 0.04, "wrong method = half the recipe bonus");
    assert.ok(dishBonus(["Chicken"], "raw", "Chicken", "").fit < -0.1, "raw chicken is a disaster");
    assert.strictEqual(dishBonus(["Wagyu"], "oven", "Wagyu", "veg").twistOk, false);
    const q = { chop: 0.8, cook: 0.8, season: 0.8, plate: 0.8 };
    const plain = categories(q, 0.5, 0);
    const extra = categories(q, 0.5, 0, { fit: 0.08, bonus: 0.1, recipe: "x" });
    assert.ok(extra.total > plain.total && extra.mystery > plain.mystery);
    assert.strictEqual(categories(q, 0.5, 0, { fit: 0, bonus: 0, noMystery: true }).total, 0);
    const clean = cleanDish({ items: ["Salmon", "Salmon", "Bogus", 4, "Lemon", "A", "B", "C", "Rice", "Corn", "Oats", "Egg"], method: "nuke" })!;
    assert.deepStrictEqual(clean.items, ["Salmon", "Lemon", "Rice", "Corn", "Oats", "Egg"]);
    assert.strictEqual(clean.method, "raw");
    const ev = pickEvents();
    assert.strictEqual(ev.length, 2);
    assert.notStrictEqual(ev[0].kind, ev[1].kind);
    assert.ok(ev[0].at < ev[1].at);
  });

  it("needs a higher score to pass at a higher apron tier", () => {
    assert.strictEqual(passMinFor(0), 0.5);
    assert.strictEqual(passMinFor(4), 0.7);
    assert.strictEqual(passMinFor(99), 0.7);
    const v = verdicts([{ id: "x", name: "X", total: 0.62, passMin: passMinFor(3) }]);
    assert.strictEqual(v.get("x")!.pass, false, "gold apron needs 65%");
    assert.strictEqual(verdicts([{ id: "x", name: "X", total: 0.62, passMin: passMinFor(1) }]).get("x")!.pass, true);
  });
});

describe("audition lobby", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  it("runs a shared 2-player audition: ready -> kitchen -> cook -> verdict", async () => {
    const room = await colyseus.createRoom<AuditionState>("audition", { events: ["power", "fire"] });
    const a = await colyseus.connectTo(room, { name: "Ann" });
    const b = await colyseus.connectTo(room, { name: "Bo", assist: 3 });
    const log: Record<string, any[]> = { a: [], b: [] };
    for (const [k, c] of [["a", a], ["b", b]] as const) {
      c.onMessage("phase", (m: any) => log[k].push(m));
      c.onMessage("event", (m: any) => log[k].push({ event: m.kind }));
      c.onMessage("results", (m: any) => log[k].push({ results: m }));
      c.onMessage("guessResult", (m: any) => log[k].push({ guess: m }));
    }
    await sleep(50);
    assert.strictEqual(room.state.seats.size, 2);
    assert.strictEqual(room.state.phase, "holding");

    // Skip Time is buyer only and never shortens the shared wait: even with everyone Ready the
    // group waits the full holding time.
    a.send("guess", { name: "Carrot" });
    a.send("ready");
    b.send("ready");
    await sleep(80);
    assert.strictEqual(room.state.phase, "holding", "Ready players still wait for the shared timer");
    assert.ok([...room.state.seats.values()].every((s) => s.ready));
    await until(() => room.state.phase === "called", 12000);
    assert.strictEqual(room.state.npcCount, 0, "no NPC contestants");
    const stations = [...room.state.seats.values()].map((s) => s.station);
    assert.strictEqual(new Set(stations).size, 2);
    assert.ok(stations.every((s) => s >= 0 && s < 8));

    await until(() => room.state.phase === "cook");
    const mystery = log.a.find((m) => m.phase === "pantry")?.mystery;
    assert.ok(mystery, "the mystery ingredient arrives with the kitchen phases");

    // A forged instant run: all four grades at once is rejected (too fast)
    b.send("grade", { step: "chop", q: 1 });
    b.send("grade", { step: "cook", q: 1 });
    await sleep(30);
    assert.strictEqual([...room.state.seats.entries()].find(([id]) => id === b.sessionId)![1].step, 0, "grades sent faster than a real run are ignored");

    // Ann plays a good run with realistic pauses; Bo serves with nothing done
    for (const step of ["chop", "cook", "season", "plate"]) {
      await sleep(220);
      a.send("grade", { step, q: 0.95 });
    }
    // Both shared kitchen events reach everyone while the kitchen is still cooking
    await until(() => log.a.some((m) => m.event === "fire") && log.b.some((m) => m.event === "fire"));
    a.send("fireOut");
    a.send("serve");
    b.send("serve");
    await until(() => room.state.phase === "wait" || room.state.phase === "handsup");
    await until(() => room.state.phase === "wait");
    a.send("waitReady");
    b.send("waitReady");
    await sleep(80);
    assert.strictEqual(room.state.phase, "wait", "the balcony wait is never shortened");
    await until(() => log.a.some((m) => m.results) && log.b.some((m) => m.results), 12000);

    const ra = log.a.find((m) => m.results).results;
    const rb = log.b.find((m) => m.results).results;
    assert.strictEqual(ra.rank, 1);
    assert.strictEqual(rb.rank, 2);
    assert.strictEqual(ra.of, 2);
    assert.strictEqual(ra.pass, true, "the top half passes");
    assert.strictEqual(rb.pass, false);
    assert.ok(ra.score > rb.score);
    assert.strictEqual(ra.board.length, 2, "only the 2 real players are on the board");
    assert.ok(log.a.some((m) => m.guess), "guess result is sent at the reveal");
    assert.strictEqual(log.a.find((m) => m.guess).guess.ok, log.a.find((m) => m.guess).guess.mystery === "Carrot");
    assert.ok(log.a.some((m) => m.event === "power") && log.a.some((m) => m.event === "fire"), "shared kitchen events reach everyone");
  });

  it("starts after the holding timer and locks the room against late joiners", async () => {
    const room = await colyseus.createRoom<AuditionState>("audition", {});
    await colyseus.connectTo(room, { name: "Solo" });
    await until(() => room.state.phase === "called", 12000);
    assert.strictEqual(room.state.npcCount, 0);
    assert.strictEqual(room.locked, true);
  });
});
