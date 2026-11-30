import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { PlazaState } from "../src/rooms/schema/PlazaState.js";
import { __resetPlazaForTest } from "../src/rooms/PlazaRoom.js";
import { __setChefsForTest, sanitizeChef } from "../src/chefsave.js";
import { submitBest, validChallenge } from "../src/plaza.js";
import { sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting for condition");
    await sleep(15);
  }
};

describe("plaza rules", () => {
  it("bounds a saved chef snapshot", () => {
    const d = sanitizeChef({ coins: 1e20, owned: { hat_chef: true, "bad key!": true, x2: "yes" }, hat: "hat_top", level: 0, pb: { chop: 7 }, apron: true, hack: 1, prac: { d: "today", earned: 4 } })!;
    assert.strictEqual(d.coins, 1e12);
    assert.deepStrictEqual(d.owned, { hat_chef: true });
    assert.strictEqual(d.hat, null, "an unowned hat is unequipped");
    assert.strictEqual(d.level, 1);
    assert.strictEqual(d.pb!.chop, 1);
    assert.strictEqual(d.apron, true);
    const e = sanitizeChef({ owned: { knife_steel: true }, tier: 9, recipes: { risotto: true, "x y": true }, equip: { knife: "knife_steel", pan: "pan_copper", "bad slot": "x" }, lessons: { chop1: 3, pan2: 7 }, quests: { d: "Mon", base: { auditions: 2 }, claimed: { q_pass: true } }, login: { last: "Mon", n: 3 } })!;
    assert.strictEqual(e.tier, 4);
    assert.deepStrictEqual(e.recipes, { risotto: true });
    assert.deepStrictEqual(e.equip, { knife: "knife_steel" }, "equipped items must be owned");
    assert.deepStrictEqual(e.lessons, { chop1: 3, pan2: 3 });
    assert.deepStrictEqual(e.quests, { d: "Mon", base: { auditions: 2 }, claimed: { q_pass: true } });
    assert.deepStrictEqual(e.login, { last: "Mon", n: 3 });
    assert.ok(!("hack" in d));
    assert.deepStrictEqual(d.prac, { d: "today", earned: 4 });
    assert.strictEqual(sanitizeChef("nope"), null);
  });

  it("keeps the replay fields (win streak, daily first run) bounded", () => {
    const d = sanitizeChef({ winStreak: 3.4, bestStreak: -5, firstRun: "Mon Nov 30 2026" + "x".repeat(40) })!;
    assert.strictEqual(d.winStreak, 3);
    assert.strictEqual(d.bestStreak, 0);
    assert.strictEqual(d.firstRun!.length, 32);
    assert.ok(!("winStreak" in sanitizeChef({ winStreak: "lots" })!));
  });

  it("keeps one best per player on a challenge board", () => {
    let rows = submitBest([], "chop10", { name: "A", value: 9, key: "a" });
    rows = submitBest(rows, "chop10", { name: "B", value: 6, key: "b" });
    rows = submitBest(rows, "chop10", { name: "A", value: 12, key: "a" }); // worse: ignored
    assert.deepStrictEqual(rows.map((r) => [r.key, r.value]), [["b", 6], ["a", 9]]);
    rows = submitBest(rows, "chop10", { name: "A", value: 4, key: "a" });
    assert.deepStrictEqual(rows.map((r) => r.key), ["a", "b"]);
    assert.strictEqual(validChallenge("chop10", 1), false, "faster than humanly possible");
    assert.strictEqual(validChallenge("stir", 16), false);
    assert.strictEqual(validChallenge("nope", 5), false);
    assert.strictEqual(validChallenge("stir", 12.5), true);
  });
});

describe("plaza room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => {
    await colyseus.cleanup();
    __resetPlazaForTest();
  });
  afterEach(() => __setChefsForTest(undefined));

  it("shares one line: join, skip (never ahead of the desk), call, register, leave", async () => {
    const room = await colyseus.createRoom<PlazaState>("plaza", {});
    const a = await colyseus.connectTo(room, { name: "Ann" });
    const b = await colyseus.connectTo(room, { name: "Bo" });
    const c = await colyseus.connectTo(room, { name: "Cy" });
    const calls: any[] = [];
    b.onMessage("calling", (m: any) => calls.push(m));
    let ticket: any = null;
    a.onMessage("ticket", (m: any) => (ticket = m));
    for (const x of [a, b, c]) {
      x.send("joinLine");
      await sleep(20);
    }
    await until(() => room.state.line.length === 3);
    assert.deepStrictEqual([...room.state.line], [a.sessionId, b.sessionId, c.sessionId]);

    // Ann reaches the desk: she gets a number, everyone sees the call
    b.send("atDesk"); // not the front: ignored
    a.send("atDesk");
    await until(() => !!ticket && calls.length === 1);
    assert.strictEqual(ticket.no, 790);
    assert.strictEqual(calls[0].name, "Ann");
    assert.strictEqual(room.state.callNo, 790);

    // Cy buys Skip Line: front of the waiting part, but never ahead of Ann at the desk
    c.send("skipLine");
    await until(() => room.state.line[1] === c.sessionId);
    assert.deepStrictEqual([...room.state.line], [a.sessionId, c.sessionId, b.sessionId]);

    // Ann registers: the line moves up
    a.send("registered");
    await until(() => room.state.line.length === 2);
    assert.strictEqual(room.state.line[0], c.sessionId);

    b.send("leaveLine");
    await until(() => room.state.line.length === 1);
    await c.leave();
    await until(() => room.state.line.length === 0);
  });

  it("relays fun buttons to the others only (cosmetic, rate limited) and keeps challenge boards", async () => {
    const room = await colyseus.createRoom<PlazaState>("plaza", {});
    const a = await colyseus.connectTo(room, { name: "Ann" });
    const b = await colyseus.connectTo(room, { name: "Bo" });
    const gotA: any[] = [];
    const gotB: any[] = [];
    let boards: any = null;
    a.onMessage("fx", (m: any) => gotA.push(m));
    b.onMessage("fx", (m: any) => gotB.push(m));
    b.onMessage("boards", (m: any) => (boards = m));
    b.send("load");
    a.send("fx", { kind: "scare" });
    a.send("fx", { kind: "cheer" }); // too soon: dropped
    a.send("fx", { kind: "hack" });
    await sleep(350);
    a.send("fx", { kind: "emoji", e: "🍳" });
    await until(() => gotB.length === 2);
    assert.deepStrictEqual(gotB.map((m) => m.kind), ["scare", "emoji"]);
    assert.strictEqual(gotB[1].e, "🍳");
    assert.strictEqual(gotB[0].from, a.sessionId);
    assert.strictEqual(gotA.length, 0, "never echoed to the sender");

    a.send("challenge", { id: "chop10", value: 1 }); // implausible: ignored
    a.send("challenge", { id: "chop10", value: 7.123 });
    await until(() => boards?.chop10?.length === 1);
    assert.strictEqual(boards.chop10[0].name, "Ann");
    assert.strictEqual(boards.chop10[0].value, 7.12);

    let reported = false;
    b.onMessage("reported", () => (reported = true));
    b.send("report", { id: a.sessionId, reason: "spam" });
    await until(() => reported);
  });

  it("loads and saves a signed-in chef's progress; guests are never saved", async () => {
    const docs = new Map<string, any>([["u1", { _id: "u1", coins: 900, apron: true, owned: { hat_chef: true }, hat: "hat_chef" }]]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r)); // the load answers once the handlers are on
    __setChefsForTest({
      findOne: async (f: any) => {
        await gate;
        return docs.get(f._id) ?? null;
      },
      updateOne: async (f: any, u: any) => {
        docs.set(f._id, { ...(docs.get(f._id) ?? { _id: f._id }), ...u.$set });
        return { modifiedCount: 1 };
      },
      find: () => ({ sort: () => ({ limit: () => ({ toArray: async (): Promise<any[]> => [] }) }) }),
    } as any);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: any, init: any) => {
      const ok = init?.headers?.authorization === "Bearer good";
      return { ok, json: async () => ({ valid: ok, user: { _id: "u1", displayName: "Ann" } }) } as any;
    }) as any;
    try {
      const room = await colyseus.createRoom<PlazaState>("plaza", {});
      const a = await colyseus.connectTo(room, { name: "x", token: "good" });
      let prog: any = null;
      a.onMessage("progress", (m: any) => (prog = m));
      a.send("load");
      release();
      await until(() => !!prog);
      assert.strictEqual(prog.coins, 900);
      assert.strictEqual(prog.apron, true);
      assert.strictEqual(room.state.players.get(a.sessionId)!.name, "Ann", "the verified name wins");
      a.send("saveProgress", { coins: 1200, xp: 40, hack: true });
      await until(() => docs.get("u1").coins === 1200);
      assert.strictEqual(docs.get("u1").xp, 40);
      assert.ok(!("hack" in docs.get("u1")));

      const g = await colyseus.connectTo(room, { name: "Guest" });
      let none = false;
      g.onMessage("noProgress", () => (none = true));
      g.send("load");
      await until(() => none);
      g.send("saveProgress", { coins: 5 });
      await sleep(80);
      assert.strictEqual(docs.size, 1, "a guest is never saved");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

// Remote players are drawn in their own Bloxity skin: the outfit key is relayed, bad keys are dropped.
describe("plaza outfit relay", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => {
    __resetPlazaForTest();
    await colyseus.cleanup();
  });

  it("relays a valid outfit key from join and from a look message, and rejects junk", async () => {
    const room = await colyseus.createRoom<PlazaState>("plaza", {});
    const a = await colyseus.connectTo(room, { name: "Ann", outfit: "o1" });
    const b = await colyseus.connectTo(room, { name: "Bo", outfit: "bad key!!" });
    await until(() => room.state.players.size === 2);
    assert.strictEqual(room.state.players.get(a.sessionId)!.outfit, "o1");
    assert.strictEqual(room.state.players.get(b.sessionId)!.outfit, "", "an invalid key is dropped");
    b.send("look", { hat: "", apron: false, outfit: "abc-123" });
    await until(() => room.state.players.get(b.sessionId)!.outfit === "abc-123");
    b.send("look", { hat: "", apron: false, outfit: "../../etc" });
    await until(() => room.state.players.get(b.sessionId)!.outfit === "");
  });
});
