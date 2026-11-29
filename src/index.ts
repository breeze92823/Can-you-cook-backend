import { listen } from "@colyseus/tools";

import app from "./app.config.js";
import { connectDb } from "./db.js";
import { declareBadges, installRoomReporter } from "./legion.js";

// Player-progress persistence (src/db.ts) connects before the room accepts
// players; connectDb() itself never throws or hangs (degrades to "no persistence").
await connectDb();

// Listens on PORT (or 2567).
await listen(app);

// Bloxity: Open Rooms list + the badge catalogue (both no-ops outside a Boxity deployment).
installRoomReporter();
void declareBadges();
