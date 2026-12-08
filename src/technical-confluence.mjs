// SW3 (owner 2026-12-06: "apakah sudah mengutamakan konjungsi?" ... "ya, buatkan PR"): confluence inside the Technical
// voice. SW2's Technical card is a weighted mean of its nine parts, so a zone, a harmonic PRZ, a pattern level, a structure
// break and a sweep that meet at one price add up exactly as if they were spread over five prices. SW3 finds where the
// anchored parts meet (a cluster of price bands within CONFLUENCE_PARAMS.link_atr x ATR(1H)), takes the cluster in play
// (containing the price, or the nearest within in_play_atr x ATR(1H)), and scales the Technical card's lean by how many
// independent parts agree there: up when the cluster is with the lean, down when it is against it, never past the caps.
//
// Step 1 of docs/RFC_SW3_TECHNICAL_CONFLUENCE.md: the pure core only. Nothing imports it yet; the decision engine's wiring
// (TECH_CONFLUENCE_MODE, code default "off", wrangler "record"), the Nexus band and the evaluation are steps 2 to 4.
//
// One object, one vote (SW2 addendum 5): an anchor whose object votes via Strategy agents (`excluded_by`) never counts here.
// One part, one vote: a part with several anchors in a cluster votes once, by the sign of its anchors' sum.
// Price-free record: confluenceRecord() keeps parts, timeframes, ids and ATR multiples, never a price.

import { zoneId } from "./technical-exclusions.mjs";

export const TECH_CONFLUENCE_VERSION = "cryptophys.technical-confluence.v1";

/**
 * The parameters (Aether may tune them later as an RSI-1 loop; the caps are the protocol's immutable core):
 *   link_atr     two bands link when the gap between them is at most this x ATR(1H) (overlap links too);
 *   in_play_atr  the cluster in play contains the price, or its nearest edge is at most this x ATR(1H) away;
 *   pad_atr      a level with no width (a pattern level, a broken swing, a swept high or low, an ORB edge) is a band
 *                this x ATR(1H) wide, centred on the level;
 *   step         each independent agreeing part beyond the first moves the multiplier by this much;
 *   max_mult / min_mult  the caps.
 */
export const CONFLUENCE_PARAMS = Object.freeze({ link_atr: 0.25, in_play_atr: 1.0, pad_atr: 0.1, step: 0.25, max_mult: 1.5, min_mult: 0.5 });

/** The Technical parts that carry a price anchor. trend_tf, regime and amd have none: they never form a cluster. */
export const ANCHOR_PARTS = Object.freeze(["zones", "harmonics", "patterns", "structure", "liquidity", "session"]);

export const TECH_CONFLUENCE_MODES = Object.freeze(["off", "record", "on"]);

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => Math.round(v * 100) / 100;
const clamp1 = (v) => Math.max(-1, Math.min(1, v));

/** TECH_CONFLUENCE_MODE: "off" (the code default) computes nothing; "record" stamps the decision only; "on" applies. */
export function techConfluenceMode(env) {
  const v = String(env?.TECH_CONFLUENCE_MODE ?? "off").trim().toLowerCase();
  return TECH_CONFLUENCE_MODES.includes(v) ? v : "off";
}

/**
 * Pure: the usable anchors. An anchor is { part, tf, id, dir, low, high, excluded_by? }: `part` one of ANCHOR_PARTS, `dir`
 * +1 (bullish: support, a bullish PRZ or pattern, an up break, a sell-side sweep reclaimed) or -1, and a price band (low equal
 * to high for a single level, padded here). Anchors without a finite band, a direction or a known part are dropped, and so
 * is every anchor whose object votes via Strategy agents.
 */
export function usableAnchors(anchors, atr, params = CONFLUENCE_PARAMS) {
  if (!Array.isArray(anchors) || !isNum(atr) || atr <= 0) return [];
  const half = (params.pad_atr * atr) / 2;
  const out = [];
  for (const a of anchors) {
    if (!a || !ANCHOR_PARTS.includes(a.part) || a.excluded_by) continue;
    const dir = Math.sign(Number(a.dir) || 0);
    let low = Number(a.low), high = Number(a.high);
    if (!dir || !isNum(low) || !isNum(high)) continue;
    if (low > high) [low, high] = [high, low];
    if (high - low < 2 * half) { const mid = (low + high) / 2; low = mid - half; high = mid + half; }
    out.push({ part: a.part, tf: a.tf ?? null, id: a.id != null ? String(a.id) : null, dir, low, high });
  }
  return out;
}

/** Pure: single-linkage clusters of the bands (sorted by low): the next band joins when its low is within link_atr x ATR of the cluster's high. */
export function clustersOf(anchors, atr, params = CONFLUENCE_PARAMS) {
  const sorted = [...anchors].sort((a, b) => a.low - b.low || a.high - b.high);
  const gap = params.link_atr * atr;
  const clusters = [];
  for (const a of sorted) {
    const c = clusters.at(-1);
    if (c && a.low - c.high <= gap) { c.members.push(a); c.high = Math.max(c.high, a.high); }
    else clusters.push({ low: a.low, high: a.high, members: [a] });
  }
  return clusters;
}

/** Pure: a cluster's vote: each part once (the sign of its anchors' sum), the cluster's side, and the parts with and against it. */
export function clusterVote(cluster) {
  const byPart = new Map();
  for (const m of cluster.members) byPart.set(m.part, (byPart.get(m.part) ?? 0) + m.dir);
  const votes = [...byPart].map(([part, s]) => [part, Math.sign(s)]).filter(([, s]) => s !== 0);
  const net = votes.reduce((s, [, v]) => s + v, 0);
  const dir = Math.sign(net);
  const withParts = dir ? votes.filter(([, v]) => v === dir).map(([p]) => p).sort() : [];
  const against = dir ? votes.filter(([, v]) => v === -dir).map(([p]) => p).sort() : votes.map(([p]) => p).sort();
  return { dir, parts_with: withParts, parts_against: against, n: withParts.length, m: dir ? against.length : 0 };
}

/**
 * Pure: the confluence at the decision. { status, dir, n, m, parts_with, parts_against, multiplier_with, multiplier_against,
 * distance_atr, in_play (the cluster, with prices: internal only), clusters_n }. status "ok", "no_anchor" (nothing usable) or
 * "no_atr"/"no_price" (inputs missing); "none_in_play" when no cluster is near enough (multipliers 1).
 *   strength k = max(0, n - m - 1): independent agreement beyond the first part, less the parts that disagree;
 *   multiplier_with = min(max_mult, 1 + step x k), multiplier_against = max(min_mult, 1 - step x k).
 * Tie-break for the cluster in play: containing the price first, then the nearest edge, then more parts.
 */
export function confluenceOf(anchors, { price, atr, params = CONFLUENCE_PARAMS } = {}) {
  const base = { status: "ok", dir: 0, n: 0, m: 0, parts_with: [], parts_against: [], multiplier_with: 1, multiplier_against: 1, distance_atr: null, in_play: null, clusters_n: 0 };
  if (!isNum(atr) || atr <= 0) return { ...base, status: "no_atr" };
  if (!isNum(price)) return { ...base, status: "no_price" };
  const usable = usableAnchors(anchors, atr, params);
  if (!usable.length) return { ...base, status: "no_anchor" };
  const clusters = clustersOf(usable, atr, params);
  const scored = clusters.map((c) => {
    const dist = price >= c.low && price <= c.high ? 0 : Math.min(Math.abs(price - c.low), Math.abs(price - c.high));
    return { c, dist, parts: new Set(c.members.map((x) => x.part)).size };
  }).filter((x) => x.dist <= params.in_play_atr * atr)
    .sort((a, b) => a.dist - b.dist || b.parts - a.parts);
  if (!scored.length) return { ...base, status: "none_in_play", clusters_n: clusters.length };
  const { c, dist } = scored[0];
  const v = clusterVote(c);
  const k = Math.max(0, v.n - v.m - 1);
  return {
    ...base, ...v, clusters_n: clusters.length, in_play: c, distance_atr: r2(dist / atr),
    multiplier_with: r2(Math.min(params.max_mult, 1 + params.step * k)),
    multiplier_against: r2(Math.max(params.min_mult, 1 - params.step * k))
  };
}

/**
 * Pure: the Technical lean under the confluence. With the cluster (same sign): x multiplier_with; against it: x
 * multiplier_against; no lean, no cluster side or no cluster in play: unchanged (multiplier 1). Clamped to [-1, 1].
 */
export function applyConfluence(lean, conf) {
  if (!isNum(lean) || lean === 0 || !conf || !conf.dir || !conf.in_play) return { lean: isNum(lean) ? lean : null, multiplier: 1 };
  const multiplier = Math.sign(lean) === conf.dir ? conf.multiplier_with : conf.multiplier_against;
  return { lean: r2(clamp1(lean * multiplier)), multiplier };
}

/**
 * Pure: every cluster with its vote, for the consumers (owner 2026-12-06: "technical juga beri inputan ke key level dan
 * strategy, omega dan position/risk"). Engine-internal (it carries prices; never stored): [{ low, high, dir, n, m,
 * parts_with, parts_against, members }], sorted by low. The Key Level Agent ranks its zones by it, the strategy places a
 * plan against it, the Position Manager reads the clusters as management levels (RFC §2b).
 */
export function confluenceClusters(anchors, { atr, params = CONFLUENCE_PARAMS } = {}) {
  if (!isNum(atr) || atr <= 0) return [];
  return clustersOf(usableAnchors(anchors, atr, params), atr, params).map((c) => ({ low: c.low, high: c.high, ...clusterVote(c), members: c.members }));
}

/** The reduce-only risk scale for an entry against a confluence (RFC §2b Omega): never above 1. */
export const CONFLUENCE_RISK = Object.freeze({ against_scale: 0.5, min_k: 1 });

/**
 * Pure: Omega's risk scale for a new entry on `side` (+1 BUY, -1 SELL) at the confluence in play: an entry against a cluster
 * of strength k >= CONFLUENCE_RISK.min_k (two or more parts net against it) sizes at against_scale; anything else 1. It only
 * ever reduces (Omega combines it with its other scales by the minimum); the profile's hard caps and the daily loss limit
 * are never touched.
 */
export function confluenceRiskScale(side, conf, risk = CONFLUENCE_RISK) {
  const s = Math.sign(Number(side) || 0);
  if (!s || !conf?.in_play || !conf.dir) return 1;
  const k = Math.max(0, conf.n - conf.m - 1);
  return conf.dir === -s && k >= risk.min_k ? risk.against_scale : 1;
}

/**
 * Pure: the price-free stamp for the decision record (decision.technical_confluence) and the Technical card. Members by part,
 * timeframe and id only; the cluster's width and distance in ATR(1H) multiples. `applied` is true only under "on".
 */
export function confluenceRecord(conf, { mode, lean_linear = null, atr = null } = {}) {
  const applied = applyConfluence(lean_linear, conf);
  const c = conf?.in_play ?? null;
  return {
    version: TECH_CONFLUENCE_VERSION, mode: mode ?? "record", status: conf?.status ?? "no_anchor",
    in_play: c ? {
      members: c.members.map((x) => ({ part: x.part, tf: x.tf, id: x.id, dir: x.dir })),
      dir: conf.dir, n: conf.n, m: conf.m, parts_with: conf.parts_with, parts_against: conf.parts_against,
      distance_atr: conf.distance_atr, width_atr: isNum(atr) && atr > 0 ? r2((c.high - c.low) / atr) : null
    } : null,
    clusters_n: conf?.clusters_n ?? 0,
    multiplier: applied.multiplier,
    lean_linear: isNum(lean_linear) ? r2(lean_linear) : null,
    lean_confluence: applied.lean,
    applied: mode === "on"
  };
}

// ---------------------------------------------------------------- step 2: the anchors at the decision
/** Pure: the last closed 15m close at `now` (the confluence's price), or null. */
export function lastClosedClose(bars15, now) {
  const ms = (v) => (typeof v === "number" ? v : Date.parse(v));
  const closed = (Array.isArray(bars15) ? bars15 : []).filter((b) => isNum(b?.close) && isNum(ms(b.close_time)) && ms(b.close_time) <= now);
  return closed.length ? closed.reduce((a, b) => (ms(b.close_time) > ms(a.close_time) ? b : a)).close : null;
}

/**
 * Pure (SW3 step 2, docs/RFC_SW3_TECHNICAL_CONFLUENCE.md §3): the anchors at the decision, from what the engine already
 * holds for the Technical parts. Engine-internal (prices); never stored.
 *   zones      the Key Level Agent's zones the zones part reads (its candidates when it has any), the band low..high, +1
 *              support / -1 resistance by the part's own role rule at `price`, id zoneId;
 *   harmonics, patterns, structure, liquidity  the anchors each part made (src/technical-parts.mjs);
 *   session    the opening range's band on its breakout side (src/session-lean.mjs), London/New York only.
 * excluded_by from the exclusions (SW2 addendum 5): the parts carry their own; zones and the session read the maps here.
 */
export function technicalAnchors({ strategy = null, technical = null, session = null, exclusions = null, price = null } = {}) {
  const out = [];
  const zs = (strategy?.key_levels?.zones ?? []).filter((z) => isNum(z?.low) && isNum(z?.high));
  const major = zs.some((z) => z.candidate) ? zs.filter((z) => z.candidate) : zs;
  if (isNum(price)) {
    for (const z of major) {
      const id = zoneId(z), by = exclusions?.zones?.get?.(id) ?? null;
      const support = z.role === "support" || (z.role === "at price" && price >= (z.price ?? (z.low + z.high) / 2));
      out.push({ part: "zones", tf: null, id, dir: support ? 1 : -1, low: z.low, high: z.high, ...(by ? { excluded_by: by } : {}) });
    }
  }
  for (const name of ["harmonics", "patterns", "structure", "liquidity"]) for (const a of technical?.[name]?.anchors ?? []) out.push(a);
  const sa = session?.anchor ?? null;
  if (sa) {
    const [sess, date] = String(sa.id).split(":");
    const by = (exclusions?.session ?? []).find((r) => r.session === sess && r.date === date)?.agent ?? null;
    out.push({ ...sa, ...(by ? { excluded_by: by } : {}) });
  }
  return out;
}
