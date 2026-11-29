// Pure rules of the shared plaza (no Colyseus here, so they are unit-testable).

// Mini challenges played while queued (client src/hub/hub.js CHALLENGES, keep ids in step).
//  chop10: seconds to chop 10 carrots (lower is better, at least 0.25 s per chop)
//  stir:   seconds of perfect stir held in one 15 s run (higher is better)
export const CHALLENGES: Record<string, { lower: boolean; min: number; max: number }> = {
  chop10: { lower: true, min: 2.5, max: 120 },
  stir: { lower: false, min: 0, max: 15 },
};
export const BOARD_SIZE = 10;

export interface BoardRow {
  name: string;
  value: number;
  key: string; // userId, or "s:<sessionId>" for guests (one row per player)
}

// Keeps a player's best on the board (one row per key), sorted best first, capped.
export function submitBest(rows: BoardRow[], id: string, row: BoardRow): BoardRow[] {
  const c = CHALLENGES[id];
  const better = (a: number, b: number) => (c.lower ? a < b : a > b);
  const old = rows.find((r) => r.key === row.key);
  if (old && !better(row.value, old.value)) {
    old.name = row.name;
    return rows;
  }
  const next = rows.filter((r) => r.key !== row.key);
  next.push(row);
  next.sort((a, b) => (c.lower ? a.value - b.value : b.value - a.value));
  return next.slice(0, BOARD_SIZE);
}

export function validChallenge(id: unknown, value: unknown): boolean {
  if (typeof id !== "string" || !CHALLENGES[id] || typeof value !== "number" || !Number.isFinite(value)) return false;
  const c = CHALLENGES[id];
  return value >= c.min && value <= c.max;
}

// Cosmetic fun buttons relayed to everyone (they never change scores, timers or places).
export const FX_KINDS: readonly string[] = ["kill", "scare", "emoji", "tomato", "chaos", "shuffle", "cheer", "throw"];
export const FX_EMOJI = /^[\p{Extended_Pictographic}‍️]{1,8}$/u;

// The front of the line has this long (s) to finish registering before the line moves on without them.
export const FRONT_MAX_S = 90;
