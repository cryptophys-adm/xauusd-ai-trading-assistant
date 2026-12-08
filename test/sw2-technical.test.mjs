// SW2 (owner 2026-12-06): the Technical card, the one rule-based chart-reading voice: "trend tf diganti technical sekarang
// suara gabungan dari trend tf dan semua technical", TECHNICAL = TREND_TF + KEY_LEVELS + REGIME + SESSION, "sertakan agent
// technical yang ada di group technical analysis" (the card's total kept), and SW2c, the session part ("Session harusnya
// menentukan arah karena terkait volatilitas dan session clock"). No network: synthetic 15m bars, pure cards.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as de from "../src/decision-engine.mjs";
import * as cw from "../src/composite-witness.mjs";
import { sessionLean, SESSION_V_BOUNDS } from "../src/session-lean.mjs";
import { sessionWindow } from "../src/market-hours.mjs";
import { roomWaiverFor } from "../src/room-waive.mjs";

const LIVE = JSON.parse(readFileSync(new URL("./fixtures/witness-state-live-2026-12-04.json", import.meta.url), "utf8")).active;
const BAR = 15 * 60_000, DAY = 86_400_000;
/** Synthetic 15m bars from `from` for `n` bars: a flat market at base (100) with a step `move(i)`; range `rng`. */
function bars(from, n, move = () => 0, rng = 1) {
  const out = [];
  let prev = 100;
  for (let i = 0; i < n; i++) {
    const t = from + i * BAR, c = 100 + move(i);
    out.push({ open_time: new Date(t).toISOString(), close_time: new Date(t + BAR).toISOString(), open: prev, high: Math.max(prev, c) + rng / 2, low: Math.min(prev, c) - rng / 2, close: c });
    prev = c;
  }
  return out;
}
// A Wednesday in December (no DST mismatch): London opens 08:00 UTC, New York 13:00 UTC.
const WED = Date.parse("2026-12-02T00:00:00Z");
const lon = sessionWindow("London", WED + 9 * 3_600_000), ny = sessionWindow("New York", WED + 14 * 3_600_000);

test("ST-1 the session part: London and New York only; Asia, the weekend and closed hours give no part", () => {
  const b = bars(WED - 2 * DAY, 2 * 96 + 96, (i) => 0);
  const at = (ms) => sessionLean(b.filter((x) => Date.parse(x.close_time) <= ms), ms);
  assert.equal(at(WED + 2 * 3_600_000), null, "Asia (02:00 UTC): no part");
  assert.ok(at(lon.open_ms + 4 * BAR), "London, the range formed");
  assert.equal(at(lon.open_ms + 4 * BAR).session, "london");
  assert.equal(at(ny.open_ms + 4 * BAR).session, "new_york", "New York's when both are open");
  assert.equal(sessionLean(b, Date.parse("2026-12-05T12:00:00Z")), null, "Saturday: closed");
  // London is silent in the weeks the US and the UK changed clocks on different dates (session_clock_mismatch).
  const mismatch = Date.parse("2026-03-10T00:00:00Z");
  const lw = sessionWindow("London", mismatch + 9 * 3_600_000);
  const mb = bars(mismatch - DAY, 96 + 60, () => 0);
  const r = sessionLean(mb.filter((x) => Date.parse(x.close_time) <= lw.open_ms + 6 * BAR), lw.open_ms + 6 * BAR);
  assert.ok(r == null || r.session !== "london", JSON.stringify(r));
});

test("ST-2 the blend: London 0.5 orb + 0.3 drift + 0.2 asia, New York 0.6 orb + 0.4 drift, before the range 0.5 drift; clamps; no price", () => {
  // A session drifting up after its range: close far above the range (orb +1), drift capped at +1, above the Asia range (+1).
  const up = (open_ms) => bars(open_ms - 3 * DAY, 3 * 96 + Math.round((open_ms + 12 * BAR - (open_ms - 3 * DAY)) / BAR) - 3 * 96, (i) => 0).concat(bars(open_ms + 0, 12, (i) => (i < 3 ? 0 : (i - 2) * 3), 1));
  const L = sessionLean(up(lon.open_ms), lon.open_ms + 12 * BAR);
  assert.deepEqual([L.session, L.status, L.inputs.orb, L.inputs.asia], ["london", "ok", 1, 1]);
  assert.equal(L.lean, Math.round(Math.min(1, L.inputs.v * (0.5 * 1 + 0.3 * L.inputs.drift + 0.2 * 1)) * 100) / 100);
  const N = sessionLean(up(ny.open_ms), ny.open_ms + 12 * BAR);
  assert.deepEqual([N.session, N.inputs.asia], ["new_york", null]);
  assert.equal(N.lean, Math.round(Math.min(1, N.inputs.v * (0.6 * 1 + 0.4 * N.inputs.drift)) * 100) / 100);
  for (const x of [L, N]) for (const v of [x.lean, x.inputs.orb, x.inputs.drift]) assert.ok(v >= -1 && v <= 1);
  // Before the range forms (two bars in): drift only, at half weight.
  const pre = sessionLean(up(ny.open_ms).filter((b) => Date.parse(b.close_time) <= ny.open_ms + 2 * BAR), ny.open_ms + 2 * BAR);
  assert.deepEqual([pre.status, pre.inputs.orb], ["pre_range", null]);
  assert.equal(pre.lean, Math.round(0.5 * pre.inputs.drift * pre.inputs.v * 100) / 100);
  // The SW3 anchor (the opening range's band, engine-internal) carries prices by design; the card never copies it.
  assert.doesNotMatch(JSON.stringify([L, N, pre], (k, v) => (k === "anchor" ? undefined : v)), /\d{3,}\.\d|100\.|"close"|"high"|"low"/, "ratios only, no price");
  assert.deepEqual(L.ref, { view: "orb", session: "london", date: "2026-12-02" });
});

test("ST-3 range_event gives 0 with the part there; v at its bounds (0.5, 1.2) and 1 with too little history", () => {
  const b = bars(lon.open_ms - 3 * DAY, 3 * 96 + 8, () => 0);
  const ev = [{ time: new Date(lon.open_ms + BAR).toISOString(), impact: "High", currency: "USD" }];
  const r = sessionLean(b.filter((x) => Date.parse(x.close_time) <= lon.open_ms + 5 * BAR), lon.open_ms + 5 * BAR, { events: ev });
  assert.deepEqual([r.lean, r.status], [0, "range_event"]);
  assert.equal(SESSION_V_BOUNDS.min, 0.5);
  assert.equal(SESSION_V_BOUNDS.max, 1.2);
  // History: 25 quiet days (range 1), then today's session ten times as wide: v caps at 1.2; the reverse floors at 0.5.
  const hist = (todayRng, pastRng) => bars(lon.open_ms - 25 * DAY, 25 * 96, () => 0, pastRng).concat(bars(lon.open_ms, 8, (i) => (i < 3 ? 0 : i), todayRng));
  const hi = sessionLean(hist(10, 1), lon.open_ms + 8 * BAR), lo = sessionLean(hist(0.1, 50), lon.open_ms + 8 * BAR);
  assert.ok(hi.v_sessions >= SESSION_V_BOUNDS.min_sessions, String(hi.v_sessions));
  assert.deepEqual([hi.inputs.v, lo.inputs.v], [1.2, 0.5]);
  const short = sessionLean(bars(lon.open_ms - 30 * BAR, 38, (i) => i), lon.open_ms + 8 * BAR);
  assert.deepEqual([short.inputs.v, short.v_sessions], [1, 0], "fewer than 5 sessions of history: v = 1");
});

test("ST-4 the Technical card: trend_tf, zones & key levels, regime, session and the Technical group's parts; the four cards retire", () => {
  const ind = { trend_tf: { lean: 0.6, summary: "above the averages" }, key_levels: { lean: 0.4, summary: "above demand" }, regime: { lean: null, summary: "chaos" } };
  const b = bars(ny.open_ms - 3 * DAY, 3 * 96 + Math.round((ny.open_ms + 12 * BAR - (ny.open_ms - 3 * DAY)) / BAR) - 3 * 96, () => 0).concat(bars(ny.open_ms, 12, (i) => (i < 3 ? 0 : i), 1));
  const now = ny.open_ms + 12 * BAR;
  const cards = de.witnessCards({ global: { timeframes: [] }, strategy: null, context: { now, m15Bars: b, independent: ind, technical: { structure: { lean: -0.5, at: new Date(now).toISOString(), reason: "a 1H CHoCH down", tf: ["1H"], refs: [{ view: "structure", tf: "1H", event: "CHoCH", bar_time: new Date(now - 3 * BAR).toISOString() }] } } }, env: { GLOBAL_DECISION_WEIGHTED: "true", DYNAMIC_WITNESS_WEIGHTS: LIVE } });
  assert.deepEqual(cards.filter((c) => ["TREND_TF", "KEY_LEVELS", "REGIME", "SESSION"].includes(c.key)), []);
  const t = cards.find((c) => c.key === "TECHNICAL");
  assert.deepEqual(Object.keys(t.parts), ["trend_tf", "zones", "regime", "session", "structure", "liquidity", "amd", "patterns", "harmonics"]);
  const W = cw.sw2Weights(LIVE);
  assert.deepEqual([t.parts.trend_tf.weight, t.parts.zones.weight, t.parts.session.weight, t.parts.structure.weight], [W.TREND_TF, W.KEY_LEVELS, W.SESSION, W.TECH_STRUCTURE]);
  assert.deepEqual([t.parts.regime.status, t.parts.liquidity.status, t.parts.session.status], ["absent", "absent", "fresh"]);
  const on = ["trend_tf", "zones", "session", "structure"];
  assert.equal(t.weight, Math.round(on.reduce((s, n) => s + t.parts[n].weight, 0) * 10000) / 10000, "the card weighs its counting parts");
  assert.equal(t.lean, Math.round(on.reduce((s, n) => s + t.parts[n].weight * t.parts[n].lean, 0) / on.reduce((s, n) => s + t.parts[n].weight, 0) * 100) / 100);
  assert.deepEqual(t.parts.session.refs, [{ view: "orb", session: "new_york", date: "2026-12-02" }]);
  // room-waive reads the trend from the card's trend part (it read the TREND_TF card before).
  assert.equal(cw.witnessByKey(cards, "TREND_TF").lean, 0.6);
  assert.equal(typeof roomWaiverFor, "function");
});

test("ST-5 the weights: the card keeps its total; six new parts start at 1.00 % (zones on KEY_LEVELS), the four scaled; tuner keys kept", () => {
  const s = cw.sw2Weights(LIVE);
  const before = cw.sw2MacroWeights(LIVE);
  const T = ["TREND_TF", "KEY_LEVELS", "REGIME", "SESSION"].reduce((t, k) => t + before[k], 0);
  assert.ok(Math.abs(Object.values(cw.TECHNICAL_PARTS).reduce((t, k) => t + s[k], 0) - T) < 1e-9, "the Technical total kept");
  for (const k of ["TECH_STRUCTURE", "TECH_LIQUIDITY", "TECH_AMD", "TECH_PATTERNS", "TECH_HARMONICS"]) assert.equal(s[k], 0.01);
  const f = (T - 0.06) / T;
  for (const k of ["TREND_TF", "REGIME", "SESSION"]) assert.ok(Math.abs(s[k] - before[k] * f) <= 0.0001, k);
  assert.ok(Math.abs(s.KEY_LEVELS - (before.KEY_LEVELS * f + 0.01)) <= 0.0002, "zones join the key levels");
  assert.equal(cw.sw2TechnicalWeights(s), s, "folded once");
  assert.ok(cw.PART_KEYS.includes("TECH_HARMONICS") && cw.keyFloor("TECH_HARMONICS", 0.02) === 0.005, "a part's own floor");
  // The card cap: Technical parts above 0.28 together are scaled down.
  const big = cw.compositeCard({ key: "TECHNICAL", label: "Technical", role: "r", parts: { a: cw.partOf("TREND_TF", 0.2, { lean: 1 }), b: cw.partOf("KEY_LEVELS", 0.2, { lean: 1 }) } });
  assert.equal(big.weight, 0.28);
  // The live set's Technical parts pushed to twice their weight (0.3648 together): the card holds the cap, never above it.
  const parts = Object.fromEntries(Object.entries(cw.TECHNICAL_PARTS).map(([n, k]) => [n, cw.partOf(k, s[k] * 2, { lean: 0.5 })]));
  const pushed = cw.compositeCard({ key: "TECHNICAL", label: "Technical", role: "r", parts });
  assert.ok(pushed.weight <= 0.28 && pushed.weight >= 0.2795, String(pushed.weight));
  assert.ok(Math.abs(Object.values(pushed.parts).reduce((t, p) => t + p.share, 0) - 1) < 1e-9);
});

test("ST-6 Risk Management (owner: \"position diubah jadi Risk Management\"): the POSITIONING card's label and role; the key and its reading stay. witness_rule sw2 and the mode evidence's restart token", async () => {
  const { positioningCard } = await import("../src/positioning-lens.mjs");
  const { WITNESS_RULE, WITNESS_RULE_TOKEN } = await import("../src/strategy-witness.mjs");
  const { ruleVersionOf } = await import("../src/mode-shadow.mjs");
  const c = positioningCard(null, { weight: 0.03 });
  assert.deepEqual([c.key, c.label, c.role, c.weight, c.lean], ["POSITIONING", "Risk Management", "crowding and flow risk (CFTC COT)", 0.03, null]);
  assert.deepEqual([WITNESS_RULE, WITNESS_RULE_TOKEN], ["sw2", "witness_rule@sw2"]);
  assert.match(ruleVersionOf({}), /\+witness_rule@sw2$/);
});
