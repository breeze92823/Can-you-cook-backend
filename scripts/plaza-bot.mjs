// Dev tool: a headless second player in the shared plaza.
//   node scripts/plaza-bot.mjs [name] [url]
// Joins the `plaza` room, walks to the line and queues (walking its own slot like a client), fires a
// fun button now and then, and prints the line / calls it sees. Stdin: "kill", "emoji", "leave", "skip".
import { Client } from "@colyseus/sdk";

const name = process.argv[2] || "PlazaBo";
const url = process.argv[3] || "ws://localhost:2567";
const log = (...a) => console.log(`[${name}]`, ...a);
const room = await new Client(url).joinOrCreate("plaza", { name, hat: "hat_top", partyKey: "" });
for (const t of ["progress", "noProgress", "ticket", "boards", "lineTimeout", "reported"]) room.onMessage(t, (m) => log(t, JSON.stringify(m).slice(0, 160)));
room.onMessage("calling", (m) => log("calling", m.no, m.name));
room.onMessage("fx", (m) => log("fx from", m.from, m.kind, m.e ?? ""));
room.send("load");
log("joined", room.sessionId);

let pos = { x: 6, z: 4 };
const slot = (i) => ({ x: 0, z: -33.4 + i * 1.7 });
setInterval(() => {
  const i = [...room.state.line].indexOf(room.sessionId);
  const tg = i >= 0 ? slot(i) : { x: 6, z: 4 };
  const dx = tg.x - pos.x;
  const dz = tg.z - pos.z;
  const d = Math.hypot(dx, dz);
  const step = Math.min(d, 0.5);
  if (d > 0.01) pos = { x: pos.x + (dx / d) * step, z: pos.z + (dz / d) * step };
  room.send("pose", { x: pos.x, y: 0.05, z: pos.z, yaw: d > 0.01 ? Math.atan2(dx, dz) : Math.PI, speed: d > 0.01 ? 5 : 0 });
}, 100);
let lastLine = "";
setInterval(() => {
  const l = [...room.state.line].map((id) => room.state.players.get(id)?.name).join(",");
  if (l !== lastLine) log("line:", l || "(empty)", "callNo", room.state.callNo);
  lastLine = l;
}, 500);
setTimeout(() => room.send("joinLine"), 1500);
// At the front it "registers" like a client (desk call, ~8 s of dialogue), then rejoins the back.
let frontAt = 0;
setInterval(() => {
  if (room.state.line[0] !== room.sessionId) return (frontAt = 0);
  if (!frontAt) {
    frontAt = Date.now();
    room.send("atDesk");
  } else if (Date.now() - frontAt > 8000) {
    room.send("registered");
    frontAt = 0;
    setTimeout(() => room.send("joinLine"), Number(process.env.BOT_REJOIN ?? 5000));
  }
}, 250);
process.stdin.on("data", (d) => {
  const c = String(d).trim();
  if (c === "kill") room.send("fx", { kind: "kill" });
  if (c === "emoji") room.send("fx", { kind: "emoji", e: "🍳" });
  if (c === "leave") room.send("leaveLine");
  if (c === "skip") room.send("skipLine");
});
if (process.env.BOT_FX) setInterval(() => room.send("fx", { kind: "emoji", e: "🍳" }), 4000);
