// Dev tool: a headless second chef for the Audition lobby.
//   node scripts/bot.mjs [name] [skill 0..1] [url]
// Joins the `audition` room, wanders the holding room (relaying its pose), goes Ready when asked via
// stdin line "ready", then plays the kitchen with realistic pauses and prints its verdict.
import { Client } from "@colyseus/sdk";

const name = process.argv[2] || "BotBo";
const skill = Number(process.argv[3] ?? 0.9);
const url = process.argv[4] || "ws://localhost:2567";
const log = (...a) => console.log(`[${name}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const room = await new Client(url).joinOrCreate("audition", { name, partyKey: "" });
log("joined", room.sessionId);
let scale = 1;
let phase = "holding";
room.onMessage("phase", (m) => {
  phase = m.phase;
  scale = m.scale || 1;
  log("phase", m.phase, m.mystery ? `mystery=${m.mystery}` : "");
});
room.onMessage("event", (m) => log("event", m.kind));
room.onMessage("guessResult", (m) => log("guess", JSON.stringify(m)));
room.onMessage("results", (m) => {
  log("RESULTS rank", m.rank, "of", m.of, "pass", m.pass, "score", m.score.toFixed(2), "payout", m.payout);
  log("board", m.board.map((r) => `${r.name}${r.npc ? "*" : ""}:${Math.round(r.score * 100)}`).join(" "));
});

// wander in the holding room (its aisle) so the human can see it move
const hold = { x: 300 + 5, z: 0 };
let t = 0;
const pose = setInterval(() => {
  t += 0.1;
  const z = Math.sin(t * 0.5) * 9;
  const dz = Math.cos(t * 0.5) * 4.5 * 0.5;
  if (phase === "holding" || phase === "called") room.send("pose", { x: hold.x, y: 0.05, z, yaw: dz > 0 ? 0 : Math.PI, speed: 2 });
}, 100);

process.stdin.on("data", (d) => {
  if (String(d).trim() === "ready") room.send("ready");
});
if (process.env.BOT_READY_AFTER) setTimeout(() => room.send("ready"), Number(process.env.BOT_READY_AFTER));

// kitchen: grade each step after a believable pause, then serve and be ready for judging
let played = false;
const play = setInterval(async () => {
  if (phase !== "cook" || played) return;
  played = true;
  for (const step of ["chop", "cook", "season", "plate"]) {
    await sleep(Math.max(1500, 5000 * scale) + Math.random() * 300);
    room.send("grade", { step, q: Math.min(1, Math.max(0, skill + (Math.random() - 0.5) * 0.2)) });
  }
  room.send("serve");
}, 200);
const waiter = setInterval(() => {
  if (phase === "wait") room.send("waitReady");
}, 500);

room.onLeave(() => {
  log("left");
  clearInterval(pose);
  clearInterval(play);
  clearInterval(waiter);
  process.exit(0);
});
