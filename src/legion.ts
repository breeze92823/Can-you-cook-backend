import { matchMaker } from "colyseus";

// Server side of the Bloxity (Legion) integration: leaderboard reports, badge awards, rewarded-ad
// verification and the Open Rooms reporter. Everything is a no-op outside a Boxity deployment (the
// env vars below are injected by Boxity hosting) and never throws: a failed call only logs.
const API = () => (process.env.BLOXITY_API_URL || "https://api.bloxity.io").replace(/\/$/, "");
const GAME_ID = () => process.env.BLOXITY_GAME_ID || "";
const TOKEN = () => process.env.BLOXITY_REPORT_TOKEN || "";
export const GAME_SLUG = () => process.env.BLOXITY_GAME_SLUG || GAME_ID() || "can-you-cook";
// Hosted request bodies carry gameSlug only when hosting injected one (as the Bloxity docs say).
const slugField = () => (process.env.BLOXITY_GAME_SLUG ? { gameSlug: process.env.BLOXITY_GAME_SLUG } : {});
const hosted = () => !!(GAME_ID() && TOKEN());

async function post(url: string, body: unknown, auth = true, timeoutMs = 6000): Promise<any | null> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${TOKEN()}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      console.warn(`[legion] ${url} -> ${res.status}`);
      return null;
    }
    return await res.json().catch(() => ({}));
  } catch (err) {
    console.warn("[legion] request failed", url, (err as Error).message);
    return null;
  }
}

// Account ids from /v1/auth/game-token/verify (`user._id`); reports use `legion_<id>`.
export const legionId = (userId: string) => `legion_${userId}`;

// --- Leaderboards -----------------------------------------------------------------------------
// Boards are declared by the client's leaderboard.define(); `best-score` and `weekly-auditions` are
// server-owned (scores come from the audition verdict, never from client packets). Batched.
// Declared with every report too (same ids as the client's leaderboard.define), so a board exists even
// before any client has declared it.
export const BOARDS = [
  { id: "wins", label: "Most Wins", order: "desc", mode: "best", format: "compact", reset: "none" },
  { id: "chef-level", label: "Chef Level", order: "desc", mode: "best", format: "number", reset: "none" },
  { id: "best-score", label: "Best Audition", order: "desc", mode: "best", format: "number", reset: "none" },
  { id: "weekly-auditions", label: "Weekly Auditions", order: "desc", mode: "sum", format: "number", reset: "weekly" },
];
const REPORT_EVERY_MS = 15_000;
const pendingScores: { board: string; userId: string; score: number }[] = [];
let reportTimer: NodeJS.Timeout | null = null;

export function reportScore(userId: string, board: string, score: number) {
  if (!hosted() || !userId || !Number.isFinite(score) || score <= 0) return;
  pendingScores.push({ board, userId: legionId(userId), score: Math.floor(score) });
  reportTimer ??= setTimeout(flushScores, REPORT_EVERY_MS);
  reportTimer.unref?.();
}

export async function flushScores() {
  if (reportTimer) clearTimeout(reportTimer);
  reportTimer = null;
  const scores = pendingScores.splice(0, 200);
  if (pendingScores.length) reportTimer = setTimeout(flushScores, 1000);
  if (!scores.length || !hosted()) return;
  const out = await post(`${API()}/v1/leaderboards/hosted/${GAME_ID()}/report`, { ...slugField(), boards: BOARDS, scores });
  if (out?.dropped && Object.values(out.dropped).some((n) => Number(n) > 0)) console.warn("[legion] leaderboard dropped", out.dropped);
}

// --- Badges / ribbons ---------------------------------------------------------------------------
export const BADGES = [
  { key: "first-audition", name: "First Audition", description: "Finish your first audition", icon: "🎟️", rarity: "common" },
  { key: "white-apron", name: "White Apron", description: "Pass an audition and win the white apron", icon: "🥋", rarity: "uncommon" },
  { key: "perfectionist", name: "Perfectionist", description: "Get a perfect grade on every cooking step", icon: "⭐", rarity: "rare" },
  { key: "top-chef", name: "Top Chef", description: "Score 90% or more in an audition", icon: "👨‍🍳", rarity: "epic" },
  { key: "mystery-master", name: "Mystery Master", description: "Guess the mystery ingredient", icon: "🔮", rarity: "common" },
];

export async function declareBadges() {
  if (!hosted()) return;
  await post(`${API()}/v1/game-badges/hosted/${GAME_ID()}/declare`, { ...slugField(), badges: BADGES });
}

// Called for every joining player: it also feeds the rarity share ("owned by x%").
export async function badgesOwned(userIds: string[]): Promise<Record<string, string[]>> {
  if (!hosted() || !userIds.length) return {};
  const out = await post(`${API()}/v1/game-badges/hosted/${GAME_ID()}/owned`, { ...slugField(), userIds: userIds.slice(0, 100).map(legionId) });
  return out?.owned ?? {};
}

export async function awardBadges(awards: { userId: string; key: string }[]) {
  if (!hosted() || !awards.length) return;
  const out = await post(`${API()}/v1/game-badges/hosted/${GAME_ID()}/award`, {
    ...slugField(),
    awards: awards.slice(0, 200).map((a) => ({ userId: legionId(a.userId), key: a.key })),
  });
  if (out?.rejected && Object.values(out.rejected).some((l) => Array.isArray(l) && l.length)) console.warn("[legion] badge awards rejected", out.rejected);
}

// --- Rewarded ads -------------------------------------------------------------------------------
// POST /v1/ads/reward/verify (no auth header). A token verifies once, for this game, within 5 minutes.
export async function verifyRewardToken(rewardToken: string): Promise<{ valid: boolean; userId?: string | null; placement?: string; test?: boolean; reason?: string }> {
  if (typeof rewardToken !== "string" || !rewardToken) return { valid: false, reason: "no-token" };
  const out = await post(`${API()}/v1/ads/reward/verify`, { gameSlug: GAME_SLUG(), rewardToken }, false);
  return out ?? { valid: false, reason: "unreachable" };
}

// --- Open Rooms -----------------------------------------------------------------------------------
// Reports public rooms every 2 s so the game page's Open Rooms list works. Private rooms never listed.
export function installRoomReporter() {
  const url = process.env.MATCHMAKER_REPORT_URL;
  if (!url || !hosted()) return;
  const podName = process.env.POD_NAME || process.env.HOSTNAME || "pod";
  const tick = async () => {
    try {
      const rooms = (await matchMaker.query({})) as any[];
      const list = rooms
        .filter((r) => !r.private)
        .map((r) => ({
          colyseusRoomId: r.roomId,
          name: r.name,
          clients: r.clients,
          maxClients: r.maxClients,
          locked: !!r.locked,
          private: false,
          started: !!r.metadata?.started,
          metadata: r.metadata ?? {},
        }));
      await post(`${url.replace(/\/$/, "")}/${GAME_ID()}/rooms`, { podName, players: list.reduce((n, r) => n + r.clients, 0), rooms: list }, true, 4000);
    } catch (err) {
      console.warn("[legion] room report failed", (err as Error).message);
    }
  };
  setInterval(tick, 2000).unref?.();
  void tick();
}
