import type { Collection } from "mongodb";
import { getDb } from "./db.js";

// Can You Cook? progress, one document per signed-in Bloxity user in the `chefs` collection.
// The economy is client-side (like the rest of the game), so the server only bounds what it stores:
// a forged payload can never store a bogus number, an odd key or a huge object. Guests are never saved.
export interface ChefDoc {
  _id: string;
  name?: string;
  coins?: number; // Wins
  owned?: Record<string, boolean>; // shop item ids
  hat?: string | null; // equipped hat (an owned shop id) or null
  daily?: number; // epoch ms the daily chest was last claimed
  stats?: Record<string, number>;
  awards?: Record<string, boolean>;
  contestant?: number; // next contestant number
  xp?: number;
  level?: number;
  apron?: boolean; // passed the audition: the white apron (main competition unlocked)
  failStreak?: number; // consecutive fails (comeback assist)
  winStreak?: number; // consecutive top-half finishes (streak bonus)
  bestStreak?: number; // longest win streak ever
  firstRun?: string; // client date string of the last audition that got the daily first-run bonus
  pb?: Record<string, number>; // personal bests per minigame (0..1)
  prac?: { d: string; earned: number }; // practice Wins today (daily cap)
  chal?: Record<string, number>; // best mini-challenge results (see CHALLENGES)
  chefName?: string;
  updatedAt?: Date;
}

const ID = /^[A-Za-z0-9_-]{1,32}$/;
const MAP_MAX = 128;
const num = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined);
const int = (v: unknown, lo: number, hi: number) => {
  const n = num(v, lo, hi);
  return n === undefined ? undefined : Math.round(n);
};
function numMap(v: unknown, lo: number, hi: number): Record<string, number> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, number> = {};
  let n = 0;
  for (const [k, x] of Object.entries(v)) {
    if (n >= MAP_MAX || !ID.test(k)) continue;
    const val = num(x, lo, hi);
    if (val === undefined) continue;
    out[k] = val;
    n++;
  }
  return out;
}
function boolMap(v: unknown): Record<string, boolean> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, boolean> = {};
  let n = 0;
  for (const [k, x] of Object.entries(v)) {
    if (n >= MAP_MAX || !ID.test(k) || x !== true) continue;
    out[k] = true;
    n++;
  }
  return out;
}
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);

// Bounds a client snapshot. Unknown fields are dropped; a missing or malformed field stays unchanged.
export function sanitizeChef(raw: unknown): Partial<ChefDoc> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: Partial<ChefDoc> = {};
  const set = <K extends keyof ChefDoc>(k: K, v: ChefDoc[K] | undefined) => {
    if (v !== undefined) out[k] = v;
  };
  set("coins", int(r.coins, 0, 1e12));
  set("owned", boolMap(r.owned));
  if (r.hat === null) out.hat = null;
  else if (typeof r.hat === "string" && ID.test(r.hat)) out.hat = r.hat;
  set("daily", int(r.daily, 0, 1e14));
  set("stats", numMap(r.stats, 0, 1e9));
  set("awards", boolMap(r.awards));
  set("contestant", int(r.contestant, 0, 1e9));
  set("xp", int(r.xp, 0, 1e9));
  set("level", int(r.level, 1, 10000));
  if (typeof r.apron === "boolean") out.apron = r.apron;
  set("failStreak", int(r.failStreak, 0, 1000));
  set("winStreak", int(r.winStreak, 0, 1e6));
  set("bestStreak", int(r.bestStreak, 0, 1e6));
  set("firstRun", str(r.firstRun, 32));
  set("pb", numMap(r.pb, 0, 1));
  set("chal", numMap(r.chal, 0, 1e6));
  set("chefName", str(r.chefName, 32));
  const p = r.prac as Record<string, unknown> | undefined;
  if (p && typeof p === "object") {
    const d = str(p.d, 32);
    const earned = int(p.earned, 0, 1e6);
    if (d !== undefined && earned !== undefined) out.prac = { d, earned };
  }
  // the equipped hat must be owned
  if (out.hat && out.owned && !out.owned[out.hat]) out.hat = null;
  return out;
}

let fake: Collection<ChefDoc> | null | undefined;
export function chefs(): Collection<ChefDoc> | null {
  if (fake !== undefined) return fake;
  return getDb()?.collection<ChefDoc>("chefs") ?? null;
}
export function __setChefsForTest(c: Collection<ChefDoc> | null | undefined) {
  fake = c;
}

export async function loadChef(userId: string): Promise<ChefDoc | null> {
  const col = chefs();
  if (!col) return null;
  return await col.findOne({ _id: userId });
}

export async function saveChef(userId: string, doc: Partial<ChefDoc>): Promise<boolean> {
  const col = chefs();
  if (!col) return false;
  await col.updateOne({ _id: userId }, { $set: { ...doc, updatedAt: new Date() } }, { upsert: true });
  return true;
}
