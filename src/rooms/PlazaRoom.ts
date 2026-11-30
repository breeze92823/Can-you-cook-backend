import { Room, Client } from "colyseus";
import { PlazaPlayer, PlazaState } from "./schema/PlazaState.js";
import { NAME_MAX, POSE_BOUNDS, OUTFIT_PATTERN } from "../constants.js";
import { verifyBloxityToken, type ChefAuth } from "../auth.js";
import { chefs, loadChef, saveChef, sanitizeChef } from "../chefsave.js";
import { CHALLENGES, FRONT_MAX_S, FX_EMOJI, FX_KINDS, submitBest, validChallenge, type BoardRow } from "../plaza.js";

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const ID = /^[A-Za-z0-9_-]{0,32}$/;

// Process-wide (shared by every plaza room on this server): the NOW CALLING counter and the
// mini-challenge leaderboards (seeded from the saved bests when a database is connected).
let callNo = 789;
const boards: Record<string, BoardRow[]> = Object.fromEntries(Object.keys(CHALLENGES).map((k) => [k, [] as BoardRow[]]));
let boardsSeeded = false;
async function seedBoards() {
  if (boardsSeeded) return;
  boardsSeeded = true;
  const col = chefs();
  if (!col) return;
  for (const [id, c] of Object.entries(CHALLENGES)) {
    try {
      const docs = await col
        .find({ [`chal.${id}`]: { $exists: true } } as any, { projection: { name: 1, chefName: 1, chal: 1 } })
        .sort({ [`chal.${id}`]: c.lower ? 1 : -1 })
        .limit(10)
        .toArray();
      for (const d of docs) boards[id] = submitBest(boards[id], id, { name: d.name || d.chefName || "Chef", value: d.chal![id], key: d._id });
    } catch {}
  }
}
export function __resetPlazaForTest() {
  callNo = 789;
  for (const k of Object.keys(boards)) boards[k] = [];
  boardsSeeded = false;
}

interface Session {
  userId?: string;
  loaded: boolean; // the saved progress has been answered (saves are ignored before)
  loadAsked: boolean;
  frontSince: number; // ms this player reached the front of the line (0 = not front)
  ticket: number; // contestant number handed out at the desk (0 = none yet)
  fxAt: number; // last relayed fun button (rate limit)
  chalAt: number;
  saveAt: number;
  reports: number;
}

/**
 * The shared plaza: everyone in it sees the same velvet-rope line, the same NOW CALLING board,
 * each other's avatars and fun buttons. The server owns the line order and the call number; each
 * client walks its own avatar. Also the save channel for Can You Cook? progress (signed-in players)
 * and the mini-challenge leaderboards.
 *
 * Client -> server: load (once, after the handlers are on), pose, away { away }, look { hat, apron, tier }, joinLine, leaveLine, skipLine (bought
 * on the client with Wins), atDesk (the front of the line reached the booth), registered (done: the
 * line moves), fx { kind, e? }, report { id, reason }, challenge { id, value }, saveProgress.
 * Server -> client: progress (saved doc) | noProgress | serverError, ticket { no }, calling { no, name },
 * fx { from, kind, e? }, boards { id: rows }, reported { id }, lineTimeout.
 */
export class PlazaRoom extends Room<{ state: PlazaState }> {
  state = new PlazaState();
  maxClients = 40;
  private sessions = new Map<string, Session>();

  messages = {
    // The client's handlers are on: answer with the saved progress (or noProgress) and the boards.
    load: (client: Client) => {
      const s = this.sessions.get(client.sessionId);
      if (s) void this.loadFor(client, s);
    },
    pose: (client: Client, m: any) => {
      const p = this.state.players.get(client.sessionId);
      if (!p || !m || typeof m !== "object") return;
      const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, -POSE_BOUNDS.xy, POSE_BOUNDS.xy) : undefined);
      const x = n(m.x);
      const y = n(m.y);
      const z = n(m.z);
      if (x !== undefined) p.x = x;
      if (y !== undefined) p.y = y;
      if (z !== undefined) p.z = z;
      if (typeof m.yaw === "number" && Number.isFinite(m.yaw)) p.yaw = Math.atan2(Math.sin(m.yaw), Math.cos(m.yaw));
      if (typeof m.speed === "number" && Number.isFinite(m.speed)) p.speed = clamp(m.speed, 0, 40);
    },
    away: (client: Client, m: any) => {
      const p = this.state.players.get(client.sessionId);
      if (p) p.away = !!m?.away;
    },
    look: (client: Client, m: any) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      p.hat = typeof m?.hat === "string" && ID.test(m.hat) ? m.hat : "";
      p.apron = !!m?.apron;
      p.tier = Number.isInteger(m?.tier) ? Math.max(0, Math.min(4, m.tier)) : 0;
      if (typeof m?.outfit === "string") p.outfit = OUTFIT_PATTERN.test(m.outfit) ? m.outfit : "";
    },
    joinLine: (client: Client) => {
      if (!this.state.players.has(client.sessionId)) return;
      if (this.state.line.includes(client.sessionId)) return;
      this.state.line.push(client.sessionId);
      this.markFront();
    },
    leaveLine: (client: Client) => this.removeFromLine(client.sessionId),
    // Skip Line (bought by this player with Wins on the client): to the front, but never ahead of
    // the contestant already registering at the desk.
    skipLine: (client: Client) => {
      const line = this.state.line;
      const i = line.indexOf(client.sessionId);
      if (i <= 0) return;
      const frontBusy = (this.sessions.get(line[0])?.ticket ?? 0) > 0;
      const to = frontBusy ? 1 : 0;
      if (i <= to) return;
      line.splice(i, 1);
      line.splice(to, 0, client.sessionId);
      this.markFront();
    },
    // The front of the line reached the booth: it gets its contestant number and the board calls it.
    atDesk: (client: Client) => {
      const s = this.sessions.get(client.sessionId);
      const p = this.state.players.get(client.sessionId);
      if (!s || !p || this.state.line[0] !== client.sessionId || s.ticket) return;
      s.ticket = ++callNo;
      this.state.callNo = s.ticket;
      this.state.callName = p.name;
      client.send("ticket", { no: s.ticket });
      this.broadcast("calling", { no: s.ticket, name: p.name });
    },
    // Registration finished: the line moves up.
    registered: (client: Client) => {
      if (this.state.line[0] !== client.sessionId) return;
      this.removeFromLine(client.sessionId);
    },
    fx: (client: Client, m: any) => {
      const s = this.sessions.get(client.sessionId);
      if (!s || !m || !FX_KINDS.includes(m.kind)) return;
      const now = Date.now();
      if (now - s.fxAt < 300) return;
      s.fxAt = now;
      const e = typeof m.e === "string" && FX_EMOJI.test(m.e) ? m.e : undefined;
      this.broadcast("fx", { from: client.sessionId, kind: m.kind, ...(e ? { e } : {}) }, { except: client });
    },
    report: (client: Client, m: any) => {
      const s = this.sessions.get(client.sessionId);
      const target = typeof m?.id === "string" ? this.state.players.get(m.id) : undefined;
      if (!s || !target || m.id === client.sessionId || s.reports >= 20) return;
      s.reports++;
      const reason = typeof m.reason === "string" ? m.reason.slice(0, 64) : "";
      console.warn(`[report] ${this.state.players.get(client.sessionId)?.name} reported ${target.name} (${this.sessions.get(m.id)?.userId ?? "guest"}): ${reason}`);
      client.send("reported", { id: m.id });
    },
    challenge: (client: Client, m: any) => {
      const s = this.sessions.get(client.sessionId);
      const p = this.state.players.get(client.sessionId);
      if (!s || !p || !validChallenge(m?.id, m?.value)) return;
      const now = Date.now();
      if (now - s.chalAt < 2000) return; // one run every 2 s at most
      s.chalAt = now;
      boards[m.id] = submitBest(boards[m.id], m.id, { name: p.name, value: Math.round(m.value * 100) / 100, key: s.userId ?? "s:" + client.sessionId });
      this.broadcast("boards", boards);
    },
    saveProgress: (client: Client, m: any) => {
      const s = this.sessions.get(client.sessionId);
      if (!s?.userId || !s.loaded) return;
      const now = Date.now();
      if (now - s.saveAt < 1500) return;
      s.saveAt = now;
      const doc = sanitizeChef(m);
      if (!doc) return;
      doc.name = this.state.players.get(client.sessionId)?.name;
      void saveChef(s.userId, doc).catch((err) => console.warn("[plaza] save failed", err));
    },
  };

  onCreate(options?: { private?: boolean }) {
    if (options?.private) void this.setPrivate(true);
    void seedBoards();
    this.clock.setInterval(() => this.tick(), 1000);
  }

  async onAuth(_client: Client, options?: { token?: string }) {
    return verifyBloxityToken(options?.token);
  }

  onJoin(client: Client, options?: { name?: string; hat?: string; apron?: boolean; tier?: number; outfit?: string }) {
    const auth = ((client as any).auth ?? {}) as ChefAuth;
    const p = new PlazaPlayer();
    const raw = typeof options?.name === "string" ? options.name.trim().slice(0, NAME_MAX) : "";
    p.name = (auth.name || "").trim().slice(0, NAME_MAX) || raw || "Chef_" + Math.floor(1000 + Math.random() * 9000);
    p.hat = typeof options?.hat === "string" && ID.test(options.hat) ? options.hat : "";
    p.apron = !!options?.apron;
    p.tier = Number.isInteger(options?.tier) ? Math.max(0, Math.min(4, options!.tier as number)) : 0;
    // Bloxity skin + accessories: the verified account's own key, else the (validated) key the client sent.
    const key = auth.outfitKey || options?.outfit;
    p.outfit = typeof key === "string" && OUTFIT_PATTERN.test(key) ? key : "";
    this.state.players.set(client.sessionId, p);
    const s: Session = { userId: auth.userId, loaded: false, loadAsked: false, frontSince: 0, ticket: 0, fxAt: 0, chalAt: 0, saveAt: 0, reports: 0 };
    this.sessions.set(client.sessionId, s);
    // The progress answer waits for the client's `load` (sent once its handlers are registered).
  }

  // Answers the join with the saved progress (after the join, so it never holds the seat up).
  private async loadFor(client: Client, s: Session) {
    if (s.loadAsked) return;
    s.loadAsked = true;
    client.send("boards", boards);
    if (!s.userId) {
      s.loaded = true;
      client.send("noProgress", {});
      return;
    }
    try {
      const doc = await loadChef(s.userId!);
      if (!this.sessions.has(client.sessionId)) return;
      s.loaded = true;
      if (doc) {
        const { _id, updatedAt, ...rest } = doc;
        void _id;
        void updatedAt;
        client.send("progress", rest);
      } else client.send("noProgress", {});
    } catch (err) {
      console.warn("[plaza] load failed", err);
      client.send("serverError", {}); // saving stays off so the save is never overwritten
    }
  }

  onLeave(client: Client) {
    this.removeFromLine(client.sessionId);
    this.state.players.delete(client.sessionId);
    this.sessions.delete(client.sessionId);
  }

  private removeFromLine(id: string) {
    const i = this.state.line.indexOf(id);
    if (i < 0) return;
    this.state.line.splice(i, 1);
    const s = this.sessions.get(id);
    if (s) {
      s.frontSince = 0;
      s.ticket = 0;
    }
    this.markFront();
  }

  private markFront() {
    const id = this.state.line[0];
    const s = id ? this.sessions.get(id) : undefined;
    if (s && !s.frontSince) s.frontSince = Date.now();
  }

  // The line never stalls: a front player who does not finish registering in time steps out.
  private tick() {
    const id = this.state.line[0];
    const s = id ? this.sessions.get(id) : undefined;
    if (id && s?.frontSince && Date.now() - s.frontSince > FRONT_MAX_S * 1000) {
      this.clients.find((c) => c.sessionId === id)?.send("lineTimeout", {});
      this.removeFromLine(id);
    }
  }
}
