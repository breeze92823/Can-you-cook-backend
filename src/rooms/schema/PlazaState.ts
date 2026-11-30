import { schema, t, type SchemaType } from "@colyseus/schema";

// One player in the shared plaza. Only what the other clients need to draw them.
export const PlazaPlayer = schema(
  {
    name: t.string().default(""),
    x: t.float32().default(0),
    y: t.float32().default(0),
    z: t.float32().default(0),
    yaw: t.float32().default(0),
    speed: t.float32().default(0),
    away: t.boolean().default(false), // in the holding room / kitchen (not drawn in the plaza)
    hat: t.string().default(""), // equipped hat id ("" = none)
    apron: t.boolean().default(false), // wears the white apron
    tier: t.int8().default(0), // apron ladder tier (0 white .. 4 black), drawn as the apron colour
    outfit: t.string().default(""), // Bloxity outfit key ("" = draw the default chef)
  },
  "PlazaPlayer",
);
export type PlazaPlayer = SchemaType<typeof PlazaPlayer>;

export const PlazaState = schema(
  {
    players: t.map(PlazaPlayer), // keyed by sessionId
    line: t.array("string"), // the shared velvet-rope line, sessionIds, front first
    callNo: t.int32().default(0), // the "NOW CALLING #N" board
    callName: t.string().default(""),
  },
  "PlazaState",
);
export type PlazaState = SchemaType<typeof PlazaState>;
