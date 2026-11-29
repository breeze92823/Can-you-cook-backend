// Bloxity identity for the Can You Cook? rooms: a signed-in player sends the SDK token; it is
// verified with the Bloxity API and only the verified user is trusted (no token, a 401 or any error
// = guest, who may still play). Never throws.
export interface ChefAuth {
  guest?: boolean;
  userId?: string;
  name?: string;
  outfitKey?: string; // the verified player's current Bloxity outfit key
}

export async function verifyBloxityToken(token: unknown): Promise<ChefAuth> {
  if (typeof token !== "string" || !token) return { guest: true };
  try {
    const base = (process.env.BLOXITY_API_URL || "https://api.bloxity.io").replace(/\/$/, "");
    const res = await fetch(`${base}/v1/auth/game-token/verify`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ gameSlug: process.env.BLOXITY_GAME_SLUG || "can-you-cook" }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { guest: true };
    const body = (await res.json()) as { valid?: boolean; user?: { _id?: string; displayName?: string; username?: string; outfitKey?: string } };
    if (!body?.valid || !body.user?._id) return { guest: true };
    return { userId: String(body.user._id), name: body.user.displayName || body.user.username || "", outfitKey: typeof body.user.outfitKey === "string" ? body.user.outfitKey : "" };
  } catch {
    return { guest: true };
  }
}
