import cors from "cors";
import { defineServer, defineRoom, monitor, playground, WebSocketTransport } from "colyseus";

import { WorldRoom } from "./rooms/WorldRoom.js";
import { AuditionRoom } from "./rooms/AuditionRoom.js";
import { AdRewardRoom } from "./rooms/AdRewardRoom.js";
import { PlazaRoom } from "./rooms/PlazaRoom.js";
import { MAX_PAYLOAD_BYTES } from "./constants.js";

const server = defineServer({
  // saveProgress carries the owned boats/engines/trails/pets, over the default 4 KB message cap.
  transport: new WebSocketTransport({ maxPayload: MAX_PAYLOAD_BYTES }),

  rooms: {
    // The client calls joinOrCreate("world", ...). Progress is shared across rooms via Mongo.
    world: defineRoom(WorldRoom),
    // The shared Audition lobby (Can You Cook?): up to 8 real contestants, server-owned clocks + scoring.
    // filterBy(partyKey): a Bloxity party (own-server party play) is seated together in one room and
    // never mixed with strangers; players without a party all share the default (undefined) key.
    audition: defineRoom(AuditionRoom).filterBy(["partyKey"]),
    // The shared plaza (Can You Cook?): the velvet-rope line, NOW CALLING board, fun buttons,
    // mini-challenge boards and the progress save channel.
    plaza: defineRoom(PlazaRoom).filterBy(["partyKey"]),
    // Throwaway room that verifies a Bloxity rewarded-ad token server-side.
    rewards: defineRoom(AdRewardRoom),
  },

  express: (app) => {
    // Readiness/liveness probe required by Bloxity Legion.
    app.get("/health", (_req, res) => {
      res.sendStatus(200);
    });

    // Bloxity injects CLIENT_ORIGIN in deployed environments; wildcard
    // remains for local dev where the var isn't set.
    app.use(cors({
      origin: process.env.CLIENT_ORIGIN || "*",
    }));

    // Dev-only tooling -- never expose in production.
    if (process.env.NODE_ENV !== "production") {
      app.use("/monitor", monitor());
      app.use("/", playground());
    }
  },
});

export default server;
