// SW1 (owner 2026-12-06: "keluarkan dan distribusi ke masing masing TF", then "langsung on saja tidak perlu switch"): the
// STRATEGY witness card is context only (counts: false, out of the quorum) and its weight goes to D1/H4/H1/M15 by their own
// weights. The strategy engine and everything that reads it are untouched. No network: the frozen 2026-11-20 capture.
import test from "node:test";
import assert from "node:assert/strict";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as sw from "../src/strategy-witness.mjs";
import { replayDecision } from "../src/witness-tuning.mjs";
import { switchByKey } from "../src/feature-switches.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const PRICE_LIKE = /\d{3,}\.\d/;
const DAY = 86_400_000, M15 = 900_000;
const RFC2C_OFF = { SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off" };
const card = (key, weight, lean, extra = {}) => ({ key, label: key, weight, available: lean != null, stale: false, lean, side: null, ...extra });
const sum = (cards) => cards.reduce((s, c) => s + (Number.isFinite(c.weight) ? c.weight : 0), 0);

test("SW-1 the STRATEGY card stays (counts: false) but leaves the quorum; each TF weight w x (1 + wS / sum TF); the total weight unchanged", () => {
  const cards = [card("D1", 0.1263, -0.5), card("H4", 0.1263, -0.4), card("H1", 0.1263, -0.3), card("M15", 0.0947, -0.2), card("NEWS", 0.0632, 0.1), card("MACRO", 0.0315, null), card("STRATEGY", 0.0632, -0.6), card("STRATEGY_AGENTS", 0.1263, -0.5)];
  const out = sw.withoutStrategyWitness(cards);
  const by = (k, l = out) => l.find((c) => c.key === k);
  const tfSum = 0.1263 * 3 + 0.0947, factor = 1 + 0.0632 / tfSum;
  for (const k of sw.TF_WITNESS_KEYS) assert.equal(by(k).weight, Math.round(by(k, cards).weight * factor * 10000) / 10000, k);
  assert.deepEqual([by("STRATEGY").weight, by("STRATEGY").counts, by("STRATEGY").quorum, by("STRATEGY").lean], [0.0632, false, false, -0.6], "kept for the council, weight shown, not counted");
  for (const k of ["NEWS", "MACRO", "STRATEGY_AGENTS"]) assert.equal(by(k), by(k, cards), `${k} untouched`);
  // The counted weight is unchanged: the TF cards gained exactly what STRATEGY held (to the rounding of 4 decimals).
  const counted = (l) => sum(l.filter((c) => c.quorum !== false));
  assert.ok(Math.abs(counted(out) - sum(cards)) < 0.0005, `${counted(out)} vs ${sum(cards)}`);
  // The quorum: STRATEGY never counts; it equals the quorum of the same cards with the card removed.
  const now = Date.now();
  assert.deepEqual(de.quorumOf(out, { now }), de.quorumOf(out.filter((c) => c.key !== "STRATEGY"), { now }));
  assert.notDeepEqual(de.quorumOf(out, { now }), de.quorumOf(cards, { now }), "not vacuous");
  // A missing or stale room is the quorum's normal renormalisation: the weights still scale, the room simply does not count.
  const stale = sw.withoutStrategyWitness(cards.map((c) => (c.key === "H4" ? { ...c, stale: true } : c)));
  assert.equal(by("H4", stale).weight, by("H4").weight);
  assert.equal(de.quorumOf(stale, { now }).witnesses, de.quorumOf(out, { now }).witnesses - 1);
  // No STRATEGY card: the cards as they are; and no card but STRATEGY ever carries quorum: false.
  const none = cards.filter((c) => c.key !== "STRATEGY");
  assert.equal(sw.withoutStrategyWitness(none), none);
  assert.deepEqual(out.filter((c) => c.quorum === false).map((c) => c.key), ["STRATEGY"]);
});

// The frozen production capture of 2026-11-20 through runDecisionEngine, with the rooms leaning bearish.
async function captureRun() {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY, close = new Date(Math.floor(now / M15) * M15).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = (leans) => ({ inputs: slim, strategy, global: { timeframes: [row("D1", leans[0]), row("H4", leans[1]), row("H1", leans[2]), row("M15", leans[3], "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending" });
  const answer = (stance, entry) => ({ stance, bias: stance === "BUY" ? "BULLISH" : "BEARISH", confidence: 0.7, entry_type: entry, target: "tp1", summary: `Decision ${stance}, the witnesses lean that way.`, reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] });
  const run = async ({ mode = "intraday", ans, leans = [-0.5, -0.45, -0.4, -0.35], extra = {} }) => {
    de.resetDecisionSchemaCacheForTests();
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => ({ response: JSON.stringify(ans) }) }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", ...RFC2C_OFF, ...extra };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, mode);
    const warn = console.warn; console.warn = () => {};
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(leans), send: async () => {} }); } finally { console.warn = warn; }
    return JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
  };
  return { run, answer, slim, strategy, loaded, now };
}
const without = (o, ...keys) => JSON.parse(JSON.stringify(o, (k, v) => (keys.includes(k) ? undefined : v)));

test("SW-2 the real capture: the record's STRATEGY card does not count, the TF weights follow the formula, the quorum is the cards' own", async () => {
  const { run, answer } = await captureRun();
  const W = de.EXTENDED_WITNESS_WEIGHTS;
  const tf = sw.TF_WITNESS_KEYS.reduce((s, k) => s + W[k], 0);
  for (const mode of ["scalp", "intraday", "swing"]) {
    for (const leans of [[-0.5, -0.45, -0.4, -0.35], [0.3, -0.2, 0.1, -0.05]]) {
      const d = await run({ mode, ans: answer("SELL", "market"), leans });
      const w = (k) => d.witnesses.find((c) => c.key === k);
      const tag = `${mode} ${leans.join(",")}`;
      assert.deepEqual([w("STRATEGY").counts, w("STRATEGY").quorum, w("STRATEGY").weight], [false, false, W.STRATEGY], tag);
      // The scalp cap (SCALP_HORIZON_WEIGHTS_MODE) is off here: the weights are B-11's, then the redistribution.
      for (const k of sw.TF_WITNESS_KEYS) assert.equal(w(k).weight, Math.round(W[k] * (1 + W.STRATEGY / tf) * 10000) / 10000, `${tag} ${k}`);
      assert.deepEqual(d.quorum, de.quorumOf(d.witnesses, { now: Date.parse(d.decided_at) - 5_000 }), `${tag}: the stored quorum is its cards'`);
      assert.doesNotMatch(JSON.stringify(d.witnesses.filter((c) => c.quorum === false).map((c) => c.key)), /[^"[\],STRATEGY]/, "only STRATEGY is marked");
    }
  }
});

test("SW-3 the strategy engine, the plans and the guards' inputs are untouched; only the quorum check reads the new quorum", async () => {
  const { loaded } = await captureRun();
  const env = { GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", ...RFC2C_OFF };
  for (const leans of [[-0.5, -0.45, -0.4, -0.35], [0.3, -0.2, 0.1, -0.05], [0.4, 0.35, 0.3, 0.2]]) {
    const L = loaded(leans);
    const now = L.inputs.now - DAY;
    const live = de.assess(L, { now, env });
    // Today's main: the same cards with the STRATEGY card counting at its weight and the TF rooms at theirs (the given
    // witnesses path keeps the cards as they are).
    const old = live.cards.map((c) => (c.key === "STRATEGY" ? (({ counts, quorum, ...rest }) => rest)(c) : sw.TF_WITNESS_KEYS.includes(c.key) ? { ...c, weight: de.EXTENDED_WITNESS_WEIGHTS[c.key] } : c));
    const before = de.assess(L, { now, env, witnesses: { cards: old, quorum: de.quorumOf(old, { now }), market: live.market } });
    const tag = leans.join(",");
    for (const side of ["long", "short"]) {
      assert.deepEqual(live.guards[side].plan, before.guards[side].plan, `${tag} ${side}: the base plan`);
      assert.deepEqual(live.guards[side].plans, before.guards[side].plans, `${tag} ${side}: the agents' plans`);
      const nonQuorum = (g) => g[side].checks.filter((c) => c.id !== "quorum");
      assert.deepEqual(nonQuorum(live.guards), nonQuorum(before.guards), `${tag} ${side}: every other check`);
    }
    assert.notDeepEqual([live.quorum.long_share, live.quorum.short_share, live.quorum.score], [before.quorum.long_share, before.quorum.short_share, before.quorum.score], `${tag}: not vacuous`);
  }
});

test("SW-4 the A6 / strategy-agents path decides; the witness tuner replays under the same rule; no switch was added", async () => {
  const { run, answer } = await captureRun();
  const agents = await run({ ans: answer("SELL", "market"), extra: { STRATEGY_EXECUTION: "on" } });
  assert.ok(["BUY", "SELL", "WAIT"].includes(agents.stance));
  assert.notEqual(agents.witnesses.find((c) => c.key === "STRATEGY_AGENTS").quorum, false, "the strategy agents' card still counts when it speaks");
  // The tuner's replay reads the quorum as the live engine does: STRATEGY out, its weight to the TF rooms.
  const W = de.EXTENDED_WITNESS_WEIGHTS;
  const witnesses = ["D1", "H4", "H1", "M15", "NEWS", "MACRO", "STRATEGY", "STRATEGY_AGENTS"].map((k) => ({ key: k, weight: W[k], available: true, stale: false, lean: k === "STRATEGY" ? 0.9 : k === "NEWS" ? 0.3 : -0.3 }));
  const ok = [{ id: "quorum", pass: true }, { id: "fresh", pass: true }];
  const replay = (lean) => replayDecision({ witnesses: witnesses.map((c) => (c.key === "STRATEGY" ? { ...c, lean } : c)), checks: { long: ok, short: ok }, mode: "intraday", decided_ms: Date.now() }, W);
  assert.deepEqual(replay(0.9), replay(-0.9), "the STRATEGY lean no longer moves a replayed quorum");
  assert.deepEqual([replay(0.9).quorum.long, replay(0.9).quorum.short], [false, true]);
  assert.equal(switchByKey("STRATEGY_WITNESS_MODE") ?? null, null, "the owner: no switch");
});
