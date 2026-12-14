// Neuron allocation by reputation (owner 2026-11-14: "setuju poin 4", then "Setuju" to the thresholds). A room
// agent whose 30-day record in a room fell measurably below the line was benched in that room: it left the room's
// bus, quorum and discussion. Every move was logged (D1 agent_allocation_events), sent to the owner on Telegram and
// shown on the Nexus "Neuron allocation" page. `AGENT_ALLOCATION` "off" keeps everyone live.
//
// FROZEN both ways since 2026-12-14 (owner 2026-12-13, option (c) of the shadow removal: "semua shadow yang
// menggunakan Ai Worker" terminated). The roster is the stored state as it stands: no agent is demoted and none is
// promoted any more, and a benched agent no longer answers in shadow (the `shadow:<agent>` turn on every fourth bar,
// the only thing that moved its record, is gone). So the hourly sweep no longer re-scores anyone, and the stored
// state (KV agent-allocation:state:v1) and the event log are left as they are: read, never written. The lines below
// are the ones that moved seats until the freeze; the Nexus pages still colour a record against them.
//   live -> shadow  when at least 60 calls were decided and fewer than 45% were right;
//   shadow -> live  when the record was back to 50% or more;
//   never           the moderator (it concludes the room), and never below 4 live agents with a record.

export const ALLOCATION_RULES = Object.freeze({ frozen: true, frozen_since: "2026-12-14", demote_below: 0.45, promote_at: 0.5, min_scored: 60, min_live: 4, exempt: Object.freeze(["moderator"]) });
export const ALLOCATION_STATE_KEY = "agent-allocation:state:v1";
export const ROOM_TIMEFRAME = Object.freeze({ M15: "15", H1: "60", H4: "240", D1: "1D" });
const EVENTS_SQL = `CREATE TABLE IF NOT EXISTS agent_allocation_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, room TEXT NOT NULL, agent TEXT NOT NULL,
  from_status TEXT NOT NULL, to_status TEXT NOT NULL, hit_rate REAL, scored INTEGER, reason TEXT NOT NULL)`;

export function allocationEnabled(env) {
  return String(env?.AGENT_ALLOCATION ?? "").trim().toLowerCase() !== "off";
}

/** The stored state: { rooms: { M15: { risk: { status, since, hit_rate, scored, reason } } } }. Never throws. */
export async function readAllocationState(env) {
  if (!allocationEnabled(env)) return { rooms: {} };
  try {
    const s = JSON.parse((await env?.SIGNAL_CACHE?.get?.(ALLOCATION_STATE_KEY)) || "null");
    return s && typeof s.rooms === "object" ? s : { rooms: {} };
  } catch { return { rooms: {} }; }
}

/**
 * Pure: a room's roster split for one bar. `live` meets as before; `benched` are the agents the frozen state keeps
 * out of the room, and none of them answers. If the split would leave the room with fewer than two live agents,
 * everyone stays live (a room must still meet).
 */
export function rosterSplit(roster, roomState) {
  const shadowed = new Set(Object.entries(roomState || {}).filter(([, s]) => s?.status === "shadow").map(([a]) => a));
  const live = (roster || []).filter((a) => !shadowed.has(a));
  if (live.length < 2) return { live: [...(roster || [])], benched: [] };
  return { live, benched: (roster || []).filter((a) => shadowed.has(a)) };
}

/** The allocation changes up to the freeze, newest first (the Nexus timeline). Never throws. */
export async function readAllocationEvents(db, { limit = 50 } = {}) {
  try {
    await db.prepare(EVENTS_SQL).run();
    return ((await db.prepare("SELECT at, room, agent, from_status, to_status, hit_rate, scored, reason FROM agent_allocation_events ORDER BY id DESC LIMIT ?").bind(Math.min(200, Math.max(1, limit))).all()).results || [])
      .map((r) => ({ at: r.at, room: r.room, agent: r.agent, from: r.from_status, to: r.to_status, hit_rate: r.hit_rate, scored: r.scored, reason: r.reason }));
  } catch { return []; }
}
