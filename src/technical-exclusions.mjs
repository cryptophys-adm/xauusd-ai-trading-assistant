// SW2 addendum 5, the no-dualism rule (owner 2026-12-06: "batal, jangan dikeluarkan" — the pattern agents stay; no
// redundancy while every reading and every TF stays involved): one object, one vote. The strategy agents are the setup voice
// (an agent speaks only with a tradable plan); the Technical card is the chart-reading voice. At each decision the objects
// behind the plans of the live agents that speak now vote there, and the matching Technical part leaves them out: the object
// stays in the part's refs with `excluded_by` (the agent), it does not count, and the rest of the part votes as before.
// An agent that is not live (suspended, AG1) does not speak, so it excludes nothing (speakingSourceRefs keys on status "live"). Pure; ids only, never a price.
//
//   speaking agent                    Technical part     the object left out
//   pattern_*, pattern_inside         patterns           the pattern it trades (chart + catalogue id)
//   sweep_reversal                    liquidity          the sweep it trades (a reclaimed sweep on its side)
//   breakout_retest                   structure, zones   the 15m break on its side, the zone it broke
//   zone_pullback, range_fade         zones              the zone it enters at (range_fade trades a range, no zone)
//   orb_breakout                      session            the opening range it broke (session + date)
//   amd_distribution(_15r)            amd                the distribution on its side
//   ict_sweep_mss                     structure, liq.    the 15m shift and the sweep on its side

/**
 * Pure: a zone's price-free id, the same for the Key Level Agent's zone and the agents' level of it (src/strategy-engine.mjs
 * zoneLevels keeps the edges, not the label): FNV-1a over its two edges, `z` + 8 hex. Opaque: no price can be read from it.
 */
export function zoneId(zone) {
  const s = `${zone?.low}|${zone?.high}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `z${h.toString(16).padStart(8, "0")}`;
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const CHART = Object.freeze({ "15": "15m", "15m": "15m", M15: "15m", "60": "1H", "1H": "1H", H1: "1H", "240": "4H", "4H": "4H", H4: "4H", D: "1D", "1D": "1D", D1: "1D", daily: "1D" });
/** Pure: a chart's name as the Technical refs write it ("15m", "1H", "4H", "1D"), or null. */
export const chartOf = (v) => CHART[String(v ?? "")] ?? null;

/** Pure: the key zone a plan enters at: the zone holding the entry, else the nearest within 0.5 x the 1H ATR; or null. */
export function entryZone(zones, entry, atr = null) {
  if (!isNum(entry)) return null;
  const zs = (zones || []).filter((z) => isNum(z?.low) && isNum(z?.high));
  const inside = zs.find((z) => z.low <= entry && entry <= z.high);
  if (inside) return inside;
  const d = (z) => Math.min(Math.abs(entry - z.low), Math.abs(entry - z.high));
  const near = zs.slice().sort((a, b) => d(a) - d(b))[0];
  return near && isNum(atr) && atr > 0 && d(near) <= 0.5 * atr ? near : null;
}

/**
 * Pure: the objects a plan stands on, ids only ({ view, ... }): its own `source_refs` when the agent set them, else from the
 * plan's fields (the pattern and chart, the opening range, the side). `zones` and `atr` find zone_pullback's zone; `now` the
 * opening range's date.
 */
export function planSourceRefs(agentId, plan, { zones = [], atr = null, now = Date.now(), dir = 0 } = {}) {
  if (!plan || typeof plan !== "object") return [];
  if (Array.isArray(plan.source_refs)) return plan.source_refs;
  const id = String(agentId ?? "");
  if ((id.startsWith("pattern_")) && plan.pattern) return [{ view: "patterns", tf: chartOf(plan.chart) ?? String(plan.chart ?? ""), id: String(plan.pattern) }];
  if (id === "orb_breakout" && typeof plan.pattern === "string") return [{ view: "orb", session: plan.pattern.replace(/^orb_/, ""), date: new Date(now).toISOString().slice(0, 10) }];
  if (id.startsWith("amd_distribution")) return [{ view: "amd", phase: "DISTRIBUTION", dir }];
  if (id === "ict_sweep_mss") return [{ view: "structure", tf: "15m", dir }, { view: "liquidity", dir }];
  if (id === "zone_pullback") { const z = entryZone(zones, plan.entry, atr); return z ? [{ view: "zones", id: zoneId(z) }] : []; }
  return [];
}

/**
 * Pure: the objects the speaking live agents trade at this decision: [{ ...ref, agent, dir }] from the consensus's speakers
 * (consensus.long / consensus.short) and their plans ({ long: { id: { status, plan } }, short }). Only an agent the consensus
 * counts as speaking (live, its setup, its plan passing the guardrail) excludes anything.
 */
export function speakingSourceRefs(plans, consensus) {
  const out = [];
  for (const [k, dir] of [["long", 1], ["short", -1]]) {
    for (const s of consensus?.[k] ?? []) {
      const a = plans?.[k]?.[s.id];
      if (a?.status !== "live" || !a.plan) continue;
      for (const r of a.plan.source_refs ?? []) out.push({ ...r, agent: s.id, dir });
    }
  }
  return out;
}

/** Pure: each part's exclusions from the speaking agents' objects ({ patterns: Map, structure: Map, liquidity, amd, session, zones: Map }). */
export function exclusionsOf(srcs) {
  const ex = { patterns: new Map(), structure: new Map(), zones: new Map(), liquidity: [], amd: [], session: [] };
  for (const r of srcs || []) {
    if (r.view === "patterns") ex.patterns.set(`${r.tf}|${r.id}`, r.agent);
    else if (r.view === "structure") ex.structure.set(`${r.tf}|${r.dir}`, r.agent);
    else if (r.view === "zones") ex.zones.set(r.id, r.agent);
    else if (r.view === "liquidity") ex.liquidity.push(r);
    else if (r.view === "amd") ex.amd.push(r);
    else if (r.view === "orb") ex.session.push(r);
  }
  return ex;
}

/**
 * Pure: a single-object part (liquidity, amd, session) with its object left out when a speaking agent trades it: the refs
 * marked `excluded_by`, the lean gone (the part does not count: `voted_elsewhere`). `match(ref)` picks the agent's object.
 */
export function excludeWhole(part, agent, why) {
  if (!part || !agent) return part;
  const refs = (part.refs?.length ? part.refs : [{ view: why }]).map((r) => ({ ...r, excluded_by: agent }));
  const anchors = Array.isArray(part.anchors) ? part.anchors.map((a) => ({ ...a, excluded_by: agent })) : undefined;
  return { ...part, ...(anchors ? { anchors } : {}), lean: null, voted_elsewhere: agent, refs, reason: `${part.reason} Voted via Strategy agents (${agent}).`.trim() };
}

/** Pure: the agent whose object a single-object part holds (same side; the session's range by session and date), or null. */
export function singleExclusion(name, part, ex) {
  if (!part || !ex) return null;
  const dir = Math.sign(Number(part.lean) || 0);
  if (name === "liquidity") return dir ? ex.liquidity.find((r) => r.dir === dir)?.agent ?? null : null;
  if (name === "amd") return dir ? ex.amd.find((r) => r.dir === dir)?.agent ?? null : null;
  if (name === "session") { const ref = part.ref ?? part.refs?.[0]; return ref ? ex.session.find((r) => r.session === ref.session && r.date === ref.date)?.agent ?? null : null; }
  return null;
}
