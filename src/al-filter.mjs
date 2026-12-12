// RFC #943, AL_INTEGRATION surface `filter` (owner 2026-12-11; record first): the owner's manual all-agree checklist,
// stamped per decision side (BUY and SELL). Code default "off".
//
// Veto only, like the guard (src/al-guard.mjs). Under "on" a side whose checklist is not all-pass gets one failing
// guardrail check, `al_filter`, naming the failing items, before the council; it never opens a side. "record" stores
// `decision.al_filter` (price-free, with `would_hold`) and changes nothing. "off" reads and writes nothing. "on" is the
// owner's flip, never a session's.
//
// The items, per side (each true, false, or null when it could not be read; `why` says why):
//   a  Algo Labs MTF allows the side (evaluateMtfHierarchy `allowed` for that direction; a divergence OB zone pointing
//      that way counts as the divergence the counter-trend rule asks for).
//   b  no Algo Labs veto_side against the side and no hard block for it (Lens B, AMD manipulation): the guard's fields.
//   c  the seven validators pass for the side, strict: none with pass:false (the opposing RSI12 climax and the opposing
//      harmonic fit/PRZ included).
//   d  the decision's entry sits inside an Algo Labs formed zone (OB/breaker) whose volume cell points the side's way
//      (pattern_dir); the zone's sd_confirmed is recorded beside it.
//   e  TP1 sits within AL_FILTER_TOL_ATR of an Algo Labs target-confluence level ahead of the entry.
//   f  a forming (or confirmed) chart pattern, or a live harmonic (PRZ projected, D in PRZ, reversal confirmed), points
//      the side's way.
//   g  news: outside a calendar news window (EVENT_GATE: a high-impact USD event from 2 hours before to 30 minutes after)
//      it passes; inside one, the released surprise's gold direction (inputs.releases gold_direction) must match the
//      side, else it passes only as a max-zone reversal. Before the release, or with no released figure, it is null.
//   h  the fundamentals verdict does not lean against the side: the MACRO composite card (the decision's one fundamental
//      voice: dollar and yields, the economic calendar, News Daily) leans the side's way or is neutral (why stays
//      `macro_neutral`, pass true; owner 2026-12-12); only a card leaning against the side fails; absent or stale null.
//   i  ORB, a direction bias only: the active session's opening range (src/opening-range.mjs). side_vs_orb with_held,
//      against_invalidated (the owner's fade of a failed breakout) and none pass; against_held fails.
//   j  exhaustion: the entry's 15m P/E/D (dealing range pd, 0 to 100) is >= 90 for a SELL or <= 10 for a BUY. Stamped
//      beside it: beyond_pdh_pdl and al_zone_beyond.
//   k  session volume profile (1m tick volume): the entry sits in the side's low-volume tail (owner 2026-12-12): below
//      VAL for a BUY, above VAH for a SELL; inside the 70% value area fails. Stamped: the entry against POC, VAH and VAL
//      in 1H ATR, and in_low_volume_tail (outside the value area, either side).
//   l  TP1 sits within AL_FILTER_TOL_ATR of a forming chart pattern's edge or a confirmed pattern's measured target.
//   Max-zone reversal, both readings, and either one rescues (g) (owner 2026-12-12: A or B): A, the entry's 15m P/E/D
//   >= 80 (SELL) or <= 20 (BUY) at an Algo Labs zone; B, the entry in the far third of an Algo Labs zone (the stop side).
//   Both are stamped.
// all_pass (owner 2026-12-12: a null item is skipped): every item that could be read is true, (g) with the max-zone
// fallback; a null item is not counted (`nulls` counts them and `why` says why). With no item read the side is
// unavailable: all_pass null, nothing failing, never held.
//
// Closed bars only, and no second frame build: the Algo Labs 5m run stores a price-free snapshot (src/al-filter-snapshot.mjs,
// which only the Algo Labs run imports) in a ring at KV AL_FILTER_SNAPSHOT_KEY; the decision takes the newest one at or
// before its 15m close and at most ten minutes old (the guard's alGuardSnapshotAt). Levels in the snapshot are offsets
// from an anchor, the close of the 15m bar at or before the snapshot's 5m close, in units of the 1H ATR of the 15m bars
// up to it (alFilterAnchor); the decision rebuilds the same anchor from its own 15m bars to place its entry and TP1, so
// neither the snapshot nor the stamp carries a price.
//
// Hash impact: none. The decision engine and Algo Labs are outside ENGINE_CODE (src/ledger-omega4.mjs).
import { alIntegrationMode } from "./al-integration.mjs";
import { alGuardRingWith, alGuardSnapshotAt } from "./al-guard.mjs";
import { h1AtrOf15 } from "./opening-range.mjs";
import { EVENT_GATE } from "./econ-calendar.mjs";

export const AL_FILTER_SNAPSHOT_KEY = "al:filter:snapshot:v1";
export const AL_FILTER_SCHEMA = "cryptophys.al-filter.v1";
/** MS2's rule version under "on" (src/mode-shadow.mjs ruleVersionOf): the filter closes sides, so the mode evidence restarts. */
export const AL_FILTER_RULE_TOKEN = "al_filter@1";
export const AL_FILTER_CHECK = "al_filter";
export const AL_FILTER_ITEMS = Object.freeze(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"]);
/** TP1's tolerance to a target-confluence level (e) or a pattern level (l), in 1H ATR. */
export const AL_FILTER_TOL_ATR = 0.25;
/** The anchor's ATR: the 1H ATR of the 15m bars of the 12 hours up to the anchor, over its last 10 hours. */
export const AL_FILTER_UNIT = Object.freeze({ window_ms: 12 * 3_600_000, n: 10 });
const KV_TTL_S = 6 * 3600;
const M15 = 900_000;

const SIDES = ["long", "short"];
const sideWord = (k) => (k === "long" ? "BUY" : "SELL");
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const toMs = (v) => (typeof v === "number" ? v : Date.parse(v));
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);

/** The filter surface's mode ("off" | "record" | "on"). */
export const alFilterMode = (env) => alIntegrationMode(env, "filter");

/** Pure: the close time of the 15m bar at or before `ms` (the snapshot's anchor bar). */
export const alFilterAnchorMs = (ms) => (finite(ms) ? Math.floor(ms / M15) * M15 : null);

/**
 * Pure: the anchor both sides share: { close, unit } from the closed 15m bars, the close of the bar closing at
 * `anchorCloseMs` and the 1H ATR (h1AtrOf15) of the bars of the AL_FILTER_UNIT window up to it. Null when that bar is
 * missing or the ATR cannot be read.
 */
export function alFilterAnchor(bars15, anchorCloseMs) {
  if (!finite(anchorCloseMs)) return null;
  const list = (Array.isArray(bars15) ? bars15 : []).filter((b) => b && finite(b.close) && finite(toMs(b.close_time)) && finite(toMs(b.open_time)));
  const bar = list.find((b) => toMs(b.close_time) === anchorCloseMs);
  if (!bar) return null;
  const win = list.filter((b) => toMs(b.close_time) <= anchorCloseMs && toMs(b.open_time) >= anchorCloseMs - AL_FILTER_UNIT.window_ms);
  const unit = h1AtrOf15(win, AL_FILTER_UNIT.n);
  return finite(unit) && unit > 0 ? { close: bar.close, unit } : null;
}

/** Stores the snapshot into the ring (surface "off": nothing read or written). Never throws; returns a status. */
export async function writeAlFilterSnapshot(env, snap) {
  if (alFilterMode(env) === "off") return "off";
  const kv = env?.SIGNAL_CACHE;
  if (!kv?.put || !snap) return "skipped";
  try {
    let ring = [];
    try { ring = JSON.parse((await kv.get(AL_FILTER_SNAPSHOT_KEY)) ?? "[]"); } catch { ring = []; }
    await kv.put(AL_FILTER_SNAPSHOT_KEY, JSON.stringify(alGuardRingWith(ring, snap)), { expirationTtl: KV_TTL_S });
    return "written";
  } catch {
    return "failed";
  }
}

/** The snapshot for the decision that closed at `closeMs` ("off" reads nothing: undefined; none usable: null). Never throws. */
export async function readAlFilterSnapshot(env, { closeMs } = {}) {
  if (alFilterMode(env) === "off") return undefined;
  try {
    const v = JSON.parse((await env?.SIGNAL_CACHE?.get?.(AL_FILTER_SNAPSHOT_KEY)) ?? "[]");
    return alGuardSnapshotAt(Array.isArray(v) ? v : [], closeMs);
  } catch {
    return null;
  }
}

/** Pure: the side against the session's opening-range breakout: with_held | against_held | against_invalidated | none. */
export function sideVsOrb(dir, orb) {
  const d = orb?.dir === 1 || orb?.dir === -1 ? orb.dir : 0;
  if (!(dir === 1 || dir === -1) || !d || (orb.state !== "held" && orb.state !== "invalidated")) return "none";
  if (orb.state === "held") return d === dir ? "with_held" : "against_held";
  // A breakout closed back through the middle: fading it is the owner's pattern; trading its way has no bias left.
  return d === dir ? "none" : "against_invalidated";
}

/** Pure: (g)'s raw reading at `closeMs` for a side: { pass: bool|null, why }. */
export function newsItem(dir, { events = [], releases = [], closeMs } = {}) {
  const inWin = (Array.isArray(events) ? events : []).filter((e) => {
    const t = toMs(e?.time);
    return finite(t) && EVENT_GATE.currencies.includes(String(e?.currency ?? "").toUpperCase()) && EVENT_GATE.impacts.includes(e?.impact) && closeMs >= t - EVENT_GATE.before_ms && closeMs <= t + EVENT_GATE.after_ms;
  });
  if (!inWin.length) return { pass: true, why: "no_news_window" };
  const released = inWin.filter((e) => toMs(e.time) <= closeMs);
  if (!released.length) return { pass: null, why: "pre_release_no_actual" };
  const dirs = new Set();
  for (const e of released) {
    const t = toMs(e.time);
    for (const r of Array.isArray(releases) ? releases : []) {
      const rt = toMs(r?.time), g = Math.sign(Number(r?.gold_direction) || 0);
      if (finite(rt) && Math.abs(rt - t) <= 5 * 60_000 && g) dirs.add(g);
    }
  }
  if (!dirs.size) return { pass: null, why: "no_consensus_or_actual" };
  if (dirs.size > 1) return { pass: null, why: "mixed_surprise" };
  const g = [...dirs][0];
  return { pass: g === dir, why: g === dir ? "with_surprise" : "against_surprise" };
}

/** Pure: (h) from the MACRO composite card: { pass: bool|null, why }. Neutral passes (owner 2026-12-12); only a card leaning
 * against the side fails; absent, unavailable or stale is null (skipped). */
export function macroItem(dir, card) {
  if (!card || card.available === false || card.stale === true) return { pass: null, why: "macro_unread" };
  const s = card.side;
  if (s !== "BULLISH" && s !== "BEARISH" && s !== "NEUTRAL") return { pass: null, why: "macro_unread" };
  if (s === "NEUTRAL") return { pass: true, why: "macro_neutral" };
  return { pass: (s === "BULLISH" ? 1 : -1) === dir, why: s === "BULLISH" ? "macro_bullish" : "macro_bearish" };
}

/** Pure: the max-zone reversal readings at offset `E` for direction `dir`: { a, b } (null without an entry). */
export function maxZoneReadings(dir, E, { zones = [], pd = null } = {}) {
  if (!finite(E)) return { a: null, b: null };
  const inside = (Array.isArray(zones) ? zones : []).filter((z) => finite(z?.lo) && finite(z?.hi) && z.hi > z.lo && E >= z.lo && E <= z.hi);
  const a = inside.length > 0 && finite(pd) && (dir > 0 ? pd <= 20 : pd >= 80);
  // The far edge is the stop side: the zone's low for a BUY, its high for a SELL.
  const b = inside.some((z) => { const f = (E - z.lo) / (z.hi - z.lo); return dir > 0 ? f <= 1 / 3 : f >= 2 / 3; });
  return { a, b };
}

/**
 * Pure: one side's checklist. `snap`: the stored snapshot; `anchor`: alFilterAnchor's; `plan`: the side's key-level plan
 * (entry, tp1). Returns { items, details, all_pass, nulls, failing }.
 */
export function alFilterSide(dir, snap, { anchor = null, plan = null, events = [], releases = [], closeMs = null, macroCard = null } = {}) {
  const S = dir > 0 ? "BUY" : "SELL";
  const sd = snap?.sides?.[S] ?? null;
  const why = {};
  const lv = snap?.levels ?? null;
  const at = (x) => (anchor && finite(x) ? (x - anchor.close) / anchor.unit : null);
  const E = lv ? at(plan?.entry) : null, T = lv ? at(plan?.tp1) : null;
  const noPlace = !lv ? (snap?.levels_why ?? "levels_unread") : !anchor ? "no_anchor" : !finite(plan?.entry) ? "no_plan" : null;
  const zones = Array.isArray(lv?.zones) ? lv.zones : [];

  // (a) MTF
  const a = typeof sd?.mtf === "boolean" ? sd.mtf : null;
  if (a === null) why.a = "mtf_unread";
  // (b) veto side and hard blocks (the guard's fields)
  const hb = Array.isArray(snap?.hard_blocks?.[S]) ? snap.hard_blocks[S] : null;
  const b = hb === null ? null : snap.veto_side !== S && hb.length === 0;
  if (b === null) why.b = "validators_unread";
  // (c) validators strict
  const vf = Array.isArray(sd?.vfail) ? sd.vfail : null;
  const c = vf === null ? null : vf.length === 0;
  if (c === null) why.c = "validators_unread";
  // (d) entry inside a formed zone whose volume cell points the side's way
  let d = null, zoneSd = null;
  if (finite(E)) {
    const z = zones.filter((x) => x.d === dir && E >= x.lo && E <= x.hi).sort((p, q) => Number(Boolean(q.sd)) - Number(Boolean(p.sd)))[0];
    d = Boolean(z);
    zoneSd = z ? Boolean(z.sd) : null;
  } else why.d = noPlace;
  // (e) TP1 at a target-confluence level ahead
  let e = null, tcDist = null;
  if (finite(T)) {
    const ds = (Array.isArray(lv.targets) ? lv.targets : []).filter((x) => finite(x) && dir * (x - E) > 0).map((x) => Math.abs(x - T));
    tcDist = ds.length ? r2(Math.min(...ds)) : null;
    e = tcDist !== null && tcDist <= AL_FILTER_TOL_ATR;
  } else why.e = finite(E) ? "no_tp1" : noPlace;
  // (f) a pattern points the side's way
  const f = typeof sd?.pat === "boolean" ? sd.pat : null;
  if (f === null) why.f = "patterns_unread";
  // Max-zone reversal (both readings)
  const dr = lv?.dr15 ?? null;
  const pd = finite(E) && dr && finite(dr.lo) && finite(dr.hi) && dr.hi > dr.lo ? r2(((E - dr.lo) / (dr.hi - dr.lo)) * 100) : null;
  const mz = maxZoneReadings(dir, E, { zones, pd });
  // (g) news, with the max-zone fallback
  const news = newsItem(dir, { events, releases, closeMs });
  const g = news.pass === true ? true : news.pass === false ? Boolean(mz.a || mz.b) : null;
  if (g === null) why.g = news.why;
  // (h) the MACRO card
  const macro = macroItem(dir, macroCard);
  const h = macro.pass;
  if (h === null) why.h = macro.why;
  // (i) ORB bias
  const orb = snap?.orb ?? null;
  const svo = orb ? sideVsOrb(dir, orb) : null;
  const i = svo === null ? null : svo !== "against_held";
  if (i === null) why.i = "orb_unread";
  // (j) exhaustion
  let j = null;
  if (pd !== null) j = dir > 0 ? pd <= 10 : pd >= 90;
  else why.j = finite(E) ? "dealing_range_unread" : noPlace;
  const beyondPdhPdl = finite(E) ? (dir < 0 ? (finite(lv?.pdh) ? E > lv.pdh : null) : (finite(lv?.pdl) ? E < lv.pdl : null)) : null;
  const zoneBeyond = finite(E) ? zones.some((z) => (dir < 0 ? z.lo > E : z.hi < E)) : null;
  // (k) session volume profile
  const vp = lv?.vp ?? null;
  let k = null, vpPos = null;
  if (finite(E) && vp && finite(vp.poc) && finite(vp.vah) && finite(vp.val)) {
    vpPos = { poc: r2(E - vp.poc), vah: r2(E - vp.vah), val: r2(E - vp.val), tail: E > vp.vah || E < vp.val, anchor: vp.anchor ?? null };
    k = dir > 0 ? E < vp.val : E > vp.vah; // owner 2026-12-12: the side's low-volume tail; inside the value area fails
  } else why.k = !finite(E) ? noPlace : (snap?.levels?.vp_why ?? "vp_unread");
  // (l) TP1 at a pattern edge or measured target
  let l = null, patDist = null;
  if (finite(T)) {
    const ds = (Array.isArray(lv.pattern_levels) ? lv.pattern_levels : []).filter(finite).map((x) => Math.abs(x - T));
    patDist = ds.length ? r2(Math.min(...ds)) : null;
    l = patDist !== null && patDist <= AL_FILTER_TOL_ATR;
  } else why.l = finite(E) ? "no_tp1" : noPlace;

  const items = { a, b, c, d, e, f, g, h, i, j, k, l };
  // Owner 2026-12-12: a null item is skipped, not counted. all_pass: every item that could be read is true; with none
  // read the side is unavailable (all_pass null, nothing failing, no hold).
  const failing = AL_FILTER_ITEMS.filter((x) => items[x] === false);
  const nulls = AL_FILTER_ITEMS.filter((x) => items[x] === null).length;
  const allPass = nulls === AL_FILTER_ITEMS.length ? null : failing.length === 0;
  return {
    items,
    details: {
      mtf: sd?.mtf_reason ?? null, vfail: vf, zone_sd: zoneSd, tc_atr: tcDist, news: news.why, macro: macro.why,
      side_vs_orb: svo, pd, beyond_pdh_pdl: beyondPdhPdl, al_zone_beyond: zoneBeyond, vp: vpPos, pat_atr: patDist, mz,
      ...(Object.keys(why).length ? { why } : {}),
    },
    all_pass: allPass,
    nulls,
    failing,
  };
}

/**
 * Pure: the filter's reading at a decision. `snap`: the snapshot at the close (null: none); `bars15`: the decision's 15m
 * bars (the anchor); `plans`: { long, short }. Returns { available, snapshot_bar_close_ms, age_ms, sides, held, checks }.
 */
export function alFilterReading(snap, { closeMs = null, bars15 = [], plans = {}, events = [], releases = [], macroCard = null } = {}) {
  const checks = { long: [], short: [] };
  if (!snap) return { available: false, snapshot_bar_close_ms: null, age_ms: null, sides: null, held: { long: [], short: [] }, checks };
  const anchor = alFilterAnchor(bars15, snap.anchor_close_ms);
  const sides = {};
  for (const k of SIDES) {
    const dir = k === "long" ? 1 : -1;
    const s = alFilterSide(dir, snap, { anchor, plan: plans?.[k] ?? null, events, releases, closeMs, macroCard });
    sides[k] = s;
    if (s.all_pass === false) checks[k].push({ id: AL_FILTER_CHECK, pass: false, detail: `Algo Labs filter: the ${sideWord(k)} checklist fails (${s.failing.join(", ")}${s.nulls ? `; ${s.nulls} unread, skipped` : ""}): no ${sideWord(k)} entry` });
  }
  return {
    available: true,
    snapshot_bar_close_ms: snap.bar_close_ms,
    age_ms: finite(closeMs) ? closeMs - snap.bar_close_ms : null,
    orb: snap.orb ?? null,
    sides,
    held: { long: checks.long.length ? sides.long.failing : [], short: checks.short.length ? sides.short.failing : [] },
    checks,
  };
}

/**
 * Pure: "on": a failing side gets the `al_filter` check (a copy of `guards`; that side is not allowed). Veto only: a side
 * that was not allowed stays not allowed, and nothing is made allowed. Other modes, or unavailable: `guards` itself.
 */
export function withAlFilterChecks(guards, r, mode) {
  if (mode !== "on" || !r?.available) return guards;
  const out = { ...guards };
  for (const k of SIDES) {
    if (!r.checks[k].length || !guards?.[k]) continue;
    out[k] = { ...guards[k], checks: [...(guards[k].checks || []), ...r.checks[k]], allowed: false };
  }
  return out;
}

/** Pure: the decision's `al_filter` stamp (price-free), or null when "off". `stance`: the decision's. */
export function alFilterStamp(r, { mode, stance } = {}) {
  if (!r || mode === "off" || !mode) return null;
  const k = stance === "BUY" ? "long" : stance === "SELL" ? "short" : null;
  const per = (f) => (r.sides ? { BUY: f(r.sides.long), SELL: f(r.sides.short) } : null);
  return {
    schema: AL_FILTER_SCHEMA,
    mode,
    available: Boolean(r.available),
    snapshot_bar_close: finite(r.snapshot_bar_close_ms) ? new Date(r.snapshot_bar_close_ms).toISOString() : null,
    age_s: finite(r.age_ms) ? Math.round(r.age_ms / 1000) : null,
    // The session's opening-range reading (one for both sides): direction, state, minutes since the breakout, width class.
    orb: r.orb ? { dir: r.orb.dir ?? 0, state: r.orb.state ?? "none", minutes_since_breakout: r.orb.minutes_since_breakout ?? null, width_class: r.orb.width_class ?? null, release_in_range: r.orb.release_in_range ?? null, session: r.orb.session ?? null } : null,
    items: per((s) => s.items),
    details: per((s) => s.details),
    all_pass: per((s) => s.all_pass),
    nulls: per((s) => s.nulls),
    held: r.held ?? { long: [], short: [] },
    // A BUY or SELL decided while its checklist fails (an item read false; record; under "on" that side is closed before
    // the council). A side with no item read (all_pass null) is unavailable and never held.
    would_hold: k && r.available && r.sides?.[k] && r.sides[k].all_pass === false ? r.sides[k].failing : null,
    applied: mode === "on" && Boolean(r.available) && (r.held.long.length > 0 || r.held.short.length > 0),
  };
}

/** Pure: the message line under "on" when the filter held a side (null otherwise). */
export function alFilterLine(stamp) {
  if (!stamp?.applied) return null;
  const parts = SIDES.filter((k) => stamp.held?.[k]?.length).map((k) => `${sideWord(k)} (fails ${stamp.held[k].join(", ")})`);
  return parts.length ? `Algo Labs filter: ${parts.join("; ")} held before the council.` : null;
}

/**
 * Pure (measurement helper; record only): splits closed outcomes by item. `rows`: [{ al_filter (the stored stamp), stance,
 * r (the realised R the signal ledger joined by decision key) }]. Returns { item: { pass: { n, mean_r }, fail: {...},
 * null: {...} } } for the decided side. Nothing decides on it.
 */
export function alFilterRByItem(rows) {
  const out = Object.fromEntries(AL_FILTER_ITEMS.map((x) => [x, { pass: [], fail: [], null: [] }]));
  for (const row of Array.isArray(rows) ? rows : []) {
    const items = row?.al_filter?.items?.[row?.stance];
    if (!items || !finite(row?.r)) continue;
    for (const x of AL_FILTER_ITEMS) out[x][items[x] === true ? "pass" : items[x] === false ? "fail" : "null"].push(row.r);
  }
  const sum = (a) => ({ n: a.length, mean_r: a.length ? r2(a.reduce((s, v) => s + v, 0) / a.length) : null });
  return Object.fromEntries(AL_FILTER_ITEMS.map((x) => [x, { pass: sum(out[x].pass), fail: sum(out[x].fail), null: sum(out[x].null) }]));
}
