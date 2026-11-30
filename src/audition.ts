// Pure rules of the Audition (no Colyseus here, so they are unit-testable). Keep the numbers in
// step with the client's src/hub/cooking.js by hand.
export const SEATS = 8; // contestants per kitchen: one per numbered station
export const PASS_MIN = 0.5; // a real player must clear this on top of the top-half rule
export const STEPS = ["chop", "cook", "season", "plate"] as const;
export type Step = (typeof STEPS)[number];

// Phase lengths in seconds (scaled by AUDITION_SCALE for tests, see AuditionRoom).
export const T = {
  hold: 300, // the holding-room wait ("Until Your Audition 5:00")
  called: 10, // doors open, "NOW CALLING #N", walk to the door
  walk: 26, // the backstage cutscene
  reveal: 4.5, // mystery ingredient reveal
  pantry: 15, // Pantry Dash
  cook: 180, // cooking
  assist: 10, // extra cook seconds per comeback-assist level (max 3)
  handsUp: 3,
  wait: 60, // balcony wait before judging (Veggie Catch on the balcony)
  judging: 24, // judges taste (the client plays this out: three judge close-ups + the verdict drumroll)
  firePenaltyAfter: 16, // seconds a grease fire may burn before it scorches the dish
  powerAt: 45, // (legacy fixed times; the room now picks two events from dish.ts pickEvents)
  fireAt: 100,
};

// The apron ladder: each run is at the player's next tier (client-sent, clamped). A higher tier
// needs a higher score to pass (the client also narrows the green zones). Keep in step with the
// client's src/hub/content.js TIERS.
export const TIER_PASS = [0.5, 0.55, 0.6, 0.65, 0.7];
export const passMinFor = (tier: number) => TIER_PASS[Math.max(0, Math.min(TIER_PASS.length - 1, Math.round(tier) || 0))];

export const MYSTERY = ["Mushroom", "Lobster", "Salmon", "Wagyu", "Rice", "Carrot", "Lemon", "Honey", "Shrimp", "Octopus", "Chocolate", "Truffle", "Coconut", "Durian"];

export const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));

export type Grades = Record<Step, number>;
export const freshGrades = (): Grades => ({ chop: 0.2, cook: 0.2, season: 0.2, plate: 0.2 });

export interface Cats {
  mystery: number;
  technique: number;
  presentation: number;
  total: number;
  recipe?: string;
  recipeBonus?: number;
  fit?: number;
  twistOk?: boolean;
  rush?: boolean;
}

// What the basket / method / events add on top of the four grades (see dish.ts).
export interface Extras {
  fit: number; // cook-method fit for the mystery ingredient (lifts / lowers the mystery category)
  bonus: number; // recipe + diversity + twist + rush, added to the total
  recipe?: string;
  recipeBonus?: number;
  twistOk?: boolean;
  rush?: boolean;
  noMystery?: boolean; // the dish left out the mystery ingredient: it fails
}

// Three judged categories: mystery ingredient, technique, presentation + speed.
export function categories(q: Grades, timeFrac: number, penalty: number, x?: Extras): Cats {
  const mystery = clamp((q.cook + q.plate) / 2 + (x?.fit ?? 0));
  const technique = clamp((q.chop + q.cook + q.season + q.plate) / 4);
  const presentation = clamp(q.plate * 0.65 + clamp(timeFrac) * 0.35);
  const total = clamp(mystery * 0.3 + technique * 0.45 + presentation * 0.25 + (x?.bonus ?? 0) - penalty);
  const info = x ? { recipe: x.recipe ?? "", recipeBonus: x.recipeBonus ?? 0, fit: x.fit, twistOk: !!x.twistOk, rush: !!x.rush } : {};
  if (x?.noMystery) return { mystery: 0, technique, presentation, total: 0, ...info };
  return { mystery, technique, presentation, total, ...info };
}

export interface Entry {
  id: string; // sessionId
  name: string;
  total: number;
  speed?: number; // tie-break 1: share of the cook clock left when served (0..1)
  technique?: number; // tie-break 2: the technique category
  passMin?: number; // the score this player's apron tier needs (default PASS_MIN)
}

export interface Verdict {
  rank: number; // among the real players, 1 = best
  of: number; // how many real players were judged
  passCount: number; // top half: ceil(real / 2)
  pass: boolean;
  closeCall: boolean;
  payout: number;
}

// Top half of the REAL players passes (NPC contestants always rank below every real player) and
// must also clear PASS_MIN so an empty plate never passes in a quiet lobby. Ties are broken by
// speed, then technique.
export const rankOrder = (a: Entry, b: Entry) => b.total - a.total || (b.speed ?? 0) - (a.speed ?? 0) || (b.technique ?? 0) - (a.technique ?? 0);
export function verdicts(real: Entry[]): Map<string, Verdict> {
  const sorted = real.slice().sort(rankOrder);
  const passCount = Math.ceil(sorted.length / 2);
  const out = new Map<string, Verdict>();
  sorted.forEach((e, i) => {
    const pass = i < passCount && e.total >= (e.passMin ?? PASS_MIN);
    // "Close call!": the first spot under the cut (5th of 8).
    const closeCall = !pass && i === passCount;
    // Placement payout: a better placement pays more (10 Wins per chef beaten), on top of the score pay.
    const placement = (sorted.length - 1 - i) * 10;
    const payout = (pass ? 100 + Math.round(e.total * 120) : 15 + Math.round(e.total * 45) + (closeCall ? 25 : 0)) + placement;
    out.set(e.id, { rank: i + 1, of: sorted.length, passCount, pass, closeCall, payout });
  });
  return out;
}

export interface BoardRow {
  name: string;
  score: number;
  npc?: boolean;
  id?: string;
}

// The 8-row leaderboard: real players by score, then the NPC contestants, each below the lowest
// real player.
export function board(real: Entry[], npcNames: string[], rnd: () => number = Math.random): BoardRow[] {
  const rows: BoardRow[] = real
    .slice()
    .sort(rankOrder)
    .map((e) => ({ name: e.name, score: e.total, id: e.id }));
  const floor = rows.length ? rows[rows.length - 1].score : 0.5;
  const npc = npcNames
    .map((name) => ({ name, score: clamp(floor - (0.03 + rnd() * 0.25), 0.05), npc: true }))
    .sort((a, b) => b.score - a.score);
  return [...rows, ...npc];
}

// Plausibility: a client may report a step's grade only after its minimum plausible duration.
// Chop needs five taps, a bake/sear/stir takes seconds, seasoning a handful of shakes, plating
// one ring per ingredient (the most ingredients are 6).
export const MIN_STEP_MS: Record<Step, number> = { chop: 3000, cook: 2500, season: 1500, plate: 6000 };
