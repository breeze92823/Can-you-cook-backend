import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { testServer } from "./server.js";

// The rewarded-ad room answers every verify request; with no (or a bogus) token the answer is a
// refusal, never a grant. (No network is needed: an empty token is refused before any call.)
describe("rewarded ad room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  it("refuses a missing token", async () => {
    const room = await colyseus.createRoom("rewards", {});
    const client = await colyseus.connectTo(room, {});
    const answer = new Promise<any>((resolve) => client.onMessage("verified", resolve));
    client.send("verify", {});
    const out = await answer;
    assert.strictEqual(out.valid, false);
  });
});

// Own-server party play: players sharing a partyKey land in one room, strangers in another.
describe("party play seating", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  it("seats a party together and apart from other players", async () => {
    const a = await colyseus.sdk.joinOrCreate("audition", { name: "A", partyKey: "p1" });
    const b = await colyseus.sdk.joinOrCreate("audition", { name: "B", partyKey: "p1" });
    const c = await colyseus.sdk.joinOrCreate("audition", { name: "C", partyKey: "" });
    assert.strictEqual(a.roomId, b.roomId, "party members share a room");
    assert.notStrictEqual(a.roomId, c.roomId, "a stranger is not seated with the party");
    await Promise.all([a.leave(), b.leave(), c.leave()]);
  });
});
