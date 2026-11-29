import { Room, Client } from "colyseus";
import { AuditionState, SeatState } from "./schema/AuditionState.js";
import { MYSTERY, SEATS, STEPS, T, MIN_STEP_MS, board, categories, clamp, freshGrades, verdicts, type Grades, type Step } from "../audition.js";
import { NAME_MAX, POSE_BOUNDS } from "../constants.js";

const NPC_NAMES = ["Yuyuk_379", "dddaaappp", "its_aarshiya", "eccie", "riczzzzz", "fell", "Shinwaa", "Rafwww", "qRaphvv", "Chris", "Excol", "Kangker", "invFlyz", "ilovethaitea", "raindeer842", "frost_sammyyy"];

// Per-seat server-only data (never synced): the grades are the server's own record, so the final
// score cannot be forged by sending a number at the end.
interface Run {
  guess: string;
  assist: number; // comeback-assist level 0..3 (extra cook seconds)
  grades: Grades;
  stepAt: number[]; // server time each grade arrived
  cookStart: number;
  cookEnd: number; // this player's own deadline
  serveAt: number;
  fireOutAt: number;
  waitReady: boolean;
  total: number;
  cats?: unknown;
}

/**
 * The shared Audition lobby (up to 8 real contestants; NPCs backfill the rest of the kitchen).
 * Server-authoritative: it owns every clock (holding wait, pantry dash, cook, balcony), the shared
 * kitchen events (power cut, grease fire), the mystery ingredient, step plausibility, the scoring
 * and the verdict (top half of the REAL players, NPCs rank below). Clients only report timing.
 *
 * Phases: holding -> called -> walk -> reveal -> pantry -> cook -> handsup -> wait -> judging -> done.
 * Client messages: pose, ready, guess, grade, serve, fireOut, waitReady.
 * Server messages: phase { phase, endsAt, now, ... }, event { kind }, results (private), guessResult (private).
 */
export class AuditionRoom extends Room<{ state: AuditionState }> {
  state = new AuditionState();
  maxClients = SEATS;

  private runs = new Map<string, Run>();
  private mystery = "";
  private scale = 1; // AUDITION_SCALE: shrinks every timer so tests run in seconds
  private fireAt = 0;
  private powerSent = false;
  private fireSent = false;
  private resultsSent = false;

  private ms = (sec: number) => Math.round(sec * 1000 * this.scale);

  messages = {
    pose: (client: Client, msg: unknown) => {
      const s = this.state.seats.get(client.sessionId);
      const m = msg as Record<string, unknown>;
      if (!s || !m || typeof m !== "object") return;
      const num = (v: unknown, lim: number) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, -lim, lim) : undefined);
      const x = num(m.x, POSE_BOUNDS.xy);
      const y = num(m.y, POSE_BOUNDS.xy);
      const z = num(m.z, POSE_BOUNDS.xy);
      if (x !== undefined) s.x = x;
      if (y !== undefined) s.y = y;
      if (z !== undefined) s.z = z;
      if (typeof m.yaw === "number" && Number.isFinite(m.yaw)) s.yaw = Math.atan2(Math.sin(m.yaw), Math.cos(m.yaw));
      if (typeof m.speed === "number" && Number.isFinite(m.speed)) s.speed = clamp(m.speed, 0, 40);
    },
    // Holding room: "Skip Time" (bought by this player only). The group starts early only once
    // every connected real player is Ready.
    ready: (client: Client) => {
      const s = this.state.seats.get(client.sessionId);
      if (!s || this.state.phase !== "holding") return;
      s.ready = true;
      this.checkAllReady();
    },
    // Holding-room vote: a right guess pays a bonus at the reveal (answered with guessResult).
    guess: (client: Client, msg: { name?: unknown }) => {
      const r = this.runs.get(client.sessionId);
      if (!r || this.state.phase !== "holding" || typeof msg?.name !== "string") return;
      r.guess = msg.name.slice(0, 24);
    },
    // One cooking step finished: { step, q }. Accepted in order, only while cooking, and only after
    // the step's minimum plausible duration since the previous one.
    grade: (client: Client, msg: { step?: unknown; q?: unknown }) => {
      const r = this.runs.get(client.sessionId);
      const s = this.state.seats.get(client.sessionId);
      if (!r || !s || this.state.phase !== "cook" || s.served) return;
      const idx = STEPS.indexOf(msg?.step as Step);
      const q = msg?.q;
      if (idx < 0 || idx !== s.step || typeof q !== "number" || !Number.isFinite(q)) return;
      const now = Date.now();
      const since = now - (idx === 0 ? r.cookStart : r.stepAt[idx - 1]);
      if (since < MIN_STEP_MS[STEPS[idx]] * this.scale) return; // too fast to be a real run
      r.grades[STEPS[idx]] = clamp(q);
      r.stepAt[idx] = now;
      s.step = idx + 1;
    },
    // The dish is plated and handed over (also forced at the player's own deadline).
    serve: (client: Client) => this.serveSeat(client.sessionId),
    // The grease fire was put out.
    fireOut: (client: Client) => {
      const r = this.runs.get(client.sessionId);
      if (r && this.fireSent && !r.fireOutAt) r.fireOutAt = Date.now();
    },
    // Balcony: this player is done waiting (Skip Time, bought by them). Judging starts once every
    // connected player is, or when the shared timer ends.
    waitReady: (client: Client) => {
      const r = this.runs.get(client.sessionId);
      if (!r || this.state.phase !== "wait") return;
      r.waitReady = true;
      if ([...this.runs.entries()].every(([id, x]) => x.waitReady || !this.state.seats.get(id)?.connected)) this.startJudging();
    },
  };

  onCreate() {
    this.scale = Number(process.env.AUDITION_SCALE) > 0 ? Number(process.env.AUDITION_SCALE) : 1;
    this.setPhase("holding", T.hold);
    this.clock.setInterval(() => this.tick(), 100);
  }

  onJoin(client: Client, options?: { name?: string; assist?: number; look?: string }) {
    const s = new SeatState();
    const raw = typeof options?.name === "string" ? options.name.trim().slice(0, NAME_MAX) : "";
    s.name = raw || "Chef_" + Math.floor(1000 + Math.random() * 9000);
    s.look = typeof options?.look === "string" ? options.look.slice(0, 64) : "";
    this.state.seats.set(client.sessionId, s);
    const assist = Number.isInteger(options?.assist) ? clamp(options!.assist as number, 0, 3) : 0;
    this.runs.set(client.sessionId, { guess: "", assist, grades: freshGrades(), stepAt: [], cookStart: 0, cookEnd: 0, serveAt: 0, fireOutAt: 0, waitReady: false, total: 0 });
    client.send("phase", this.phaseMsg());
  }

  onLeave(client: Client) {
    const s = this.state.seats.get(client.sessionId);
    if (!s) return;
    if (this.state.phase === "holding") {
      // Not started yet: the seat is simply freed.
      this.state.seats.delete(client.sessionId);
      this.runs.delete(client.sessionId);
      if (this.state.seats.size === 0) this.disconnect();
      else this.checkAllReady();
    } else {
      // Mid-run: the dish is forfeited (scored 0, left out of the ranking) but the seat stays.
      s.connected = false;
      if (![...this.state.seats.values()].some((x) => x.connected)) this.disconnect();
    }
  }

  // --- phases ----------------------------------------------------------------------------------
  private setPhase(phase: string, seconds: number) {
    this.state.phase = phase;
    this.state.startedAt = Date.now();
    this.state.endsAt = Date.now() + this.ms(seconds);
    const extra: Record<string, unknown> = {};
    if (phase === "reveal") extra.mystery = this.mystery;
    this.broadcast("phase", { ...this.phaseMsg(), ...extra });
  }

  private phaseMsg() {
    return { phase: this.state.phase, endsAt: this.state.endsAt, startedAt: this.state.startedAt, now: Date.now(), scale: this.scale, npcNames: this.state.npcNames, ...(["reveal", "pantry", "cook"].includes(this.state.phase) ? { mystery: this.mystery } : {}) };
  }

  private connectedSeats() {
    return [...this.state.seats.entries()].filter(([, s]) => s.connected);
  }

  private checkAllReady() {
    const seats = this.connectedSeats();
    if (this.state.phase === "holding" && seats.length > 0 && seats.every(([, s]) => s.ready)) this.endHolding();
  }

  private endHolding() {
    // Lock the group: stations for the real players, NPC contestants fill the rest.
    void this.lock();
    const order = [...Array(SEATS).keys()].sort(() => Math.random() - 0.5);
    let i = 0;
    for (const s of this.state.seats.values()) s.station = order[i++];
    const npcCount = SEATS - this.state.seats.size;
    const names = NPC_NAMES.slice().sort(() => Math.random() - 0.5).slice(0, npcCount);
    this.state.npcCount = npcCount;
    this.state.npcNames = names.join(",");
    this.mystery = MYSTERY[Math.floor(Math.random() * MYSTERY.length)];
    this.setPhase("called", T.called);
  }

  private serveSeat(id: string) {
    const s = this.state.seats.get(id);
    const r = this.runs.get(id);
    if (!s || !r || s.served || this.state.phase !== "cook") return;
    s.served = true;
    s.step = 4;
    r.serveAt = Date.now();
    if (this.connectedSeats().every(([, x]) => x.served)) this.setPhase("handsup", T.handsUp);
  }

  private startJudging() {
    if (this.state.phase === "judging" || this.resultsSent) return;
    this.resultsSent = true;
    const real: { id: string; name: string; total: number }[] = [];
    for (const [id, s] of this.state.seats.entries()) {
      const r = this.runs.get(id)!;
      if (!s.connected) continue; // forfeited
      const span = Math.max(1, r.cookEnd - r.cookStart);
      const timeFrac = s.served ? clamp(1 - (r.serveAt - r.cookStart) / span) : 0;
      const fireScorched = this.fireSent && (!r.fireOutAt || r.fireOutAt - this.fireAt > this.ms(T.firePenaltyAfter));
      const cats = categories(r.grades, timeFrac, fireScorched ? 0.1 : 0);
      r.total = cats.total;
      real.push({ id, name: s.name, total: cats.total });
      r.cats = cats;
    }
    const v = verdicts(real);
    const npcNames = this.state.npcNames ? this.state.npcNames.split(",") : [];
    const rows = board(real, npcNames);
    this.setPhase("judging", T.judging);
    for (const e of real) {
      const client = this.clients.find((c) => c.sessionId === e.id);
      const r = this.runs.get(e.id)!;
      const verdict = v.get(e.id)!;
      client?.send("results", { ...verdict, score: e.total, cats: r.cats, q: r.grades, perfects: STEPS.filter((k) => r.grades[k] >= 0.9).length, board: rows.map((row) => ({ ...row, you: row.id === e.id })) });
    }
  }

  // --- the clock ---------------------------------------------------------------------------------
  private tick() {
    const now = Date.now();
    const st = this.state;
    switch (st.phase) {
      case "holding":
        if (now >= st.endsAt) this.endHolding();
        else if (st.endsAt - now < this.ms(20) && !this.locked) void this.lock(); // too late for newcomers
        break;
      case "called":
        if (now >= st.endsAt) this.setPhase("walk", T.walk);
        break;
      case "walk":
        if (now >= st.endsAt) this.setPhase("reveal", T.reveal);
        break;
      case "reveal":
        if (now >= st.endsAt) {
          this.setPhase("pantry", T.pantry);
          // Guess results are paid at the reveal.
          for (const [id, r] of this.runs) this.clients.find((c) => c.sessionId === id)?.send("guessResult", { guessed: r.guess, mystery: this.mystery, ok: !!r.guess && r.guess === this.mystery, bonus: r.guess === this.mystery ? 30 : 0 });
        }
        break;
      case "pantry":
        if (now >= st.endsAt) {
          for (const r of this.runs.values()) {
            r.cookStart = now;
            r.cookEnd = now + this.ms(T.cook + T.assist * r.assist);
          }
          this.powerSent = this.fireSent = false;
          this.setPhase("cook", T.cook + T.assist * 3);
        }
        break;
      case "cook": {
        const start = [...this.runs.values()][0]?.cookStart ?? now;
        if (!this.powerSent && now - start >= this.ms(T.powerAt)) {
          this.powerSent = true;
          this.broadcast("event", { kind: "power", now });
        }
        if (!this.fireSent && now - start >= this.ms(T.fireAt)) {
          this.fireSent = true;
          this.fireAt = now;
          this.broadcast("event", { kind: "fire", now });
        }
        for (const [id, r] of this.runs) if (now >= r.cookEnd) this.serveSeat(id); // own deadline
        if (now >= st.endsAt) for (const id of this.runs.keys()) this.serveSeat(id);
        if (st.phase === "cook" && now >= st.endsAt) this.setPhase("handsup", T.handsUp);
        break;
      }
      case "handsup":
        if (now >= st.endsAt) this.setPhase("wait", T.wait);
        break;
      case "wait":
        if (now >= st.endsAt) this.startJudging();
        break;
      case "judging":
        if (now >= st.endsAt) {
          this.setPhase("done", 5);
          this.clock.setTimeout(() => this.disconnect(), this.ms(5) + 500);
        }
        break;
    }
  }
}
