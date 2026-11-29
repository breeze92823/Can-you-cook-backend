import { Room, Client } from "colyseus";
import { verifyRewardToken } from "../legion.js";

// A tiny throwaway room for rewarded ads. The plaza has no lobby connection, so the client joins this
// room just long enough to have the server check a Bloxity reward token (POST /v1/ads/reward/verify;
// each token verifies once, for this game, within 5 minutes) and then leaves. The client grants the
// Wins only when `verified.valid` is true.
export class AdRewardRoom extends Room {
  maxClients = 8;
  private lastAt = new Map<string, number>();

  onCreate() {
    this.onMessage("verify", async (client: Client, msg?: { token?: string }) => {
      const now = Date.now();
      if (now - (this.lastAt.get(client.sessionId) ?? 0) < 1000) return client.send("verified", { valid: false, reason: "rate-limited" });
      this.lastAt.set(client.sessionId, now);
      const token = typeof msg?.token === "string" ? msg.token.slice(0, 4096) : "";
      const out = await verifyRewardToken(token);
      client.send("verified", { valid: !!out.valid, reason: out.reason ?? "" });
    });
  }

  onLeave(client: Client) {
    this.lastAt.delete(client.sessionId);
  }
}
