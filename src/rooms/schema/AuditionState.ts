import { schema, t, type SchemaType } from "@colyseus/schema";

// One real contestant. Grades and scores stay on the server (AuditionRoom); only what the other
// clients need to draw / list a player is synced.
export const SeatState = schema(
  {
    name: t.string().default(""),
    station: t.int8().default(-1), // 0..7 once the kitchen starts, -1 before
    ready: t.boolean().default(false), // bought Skip Time in the holding room ("Ready")
    connected: t.boolean().default(true),
    served: t.boolean().default(false), // dish handed to the judges
    step: t.int8().default(0), // cooking progress 0..4 (chop, cook, season, plate, served)
    x: t.float32().default(0),
    y: t.float32().default(0),
    z: t.float32().default(0),
    yaw: t.float32().default(0),
    speed: t.float32().default(0),
    look: t.string().default(""), // cosmetic seed / colours so everyone draws the same chef
  },
  "SeatState",
);
export type SeatState = SchemaType<typeof SeatState>;

export const AuditionState = schema(
  {
    phase: t.string().default("holding"), // holding | called | walk | reveal | pantry | cook | handsup | wait | judging | done
    endsAt: t.float64().default(0), // server clock (ms) the current phase ends
    startedAt: t.float64().default(0), // server clock (ms) the current phase began
    npcCount: t.int8().default(0), // seats filled by NPC contestants once the kitchen starts
    npcNames: t.string().default(""), // "a,b,c"
    seats: t.map(SeatState), // keyed by sessionId
  },
  "AuditionState",
);
export type AuditionState = SchemaType<typeof AuditionState>;
