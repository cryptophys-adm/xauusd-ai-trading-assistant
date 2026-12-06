// SW1 (owner 2026-12-06: "keluarkan dan distribusi ke masing masing TF"): STRATEGY_WITNESS_MODE off | record | on takes the
// STRATEGY witness card's vote out of the quorum and gives its weight to D1/H4/H1/M15 by their own weights. The strategy
// engine and everything that reads it are untouched. No network: the decision runs over the frozen 2026-11-20 capture.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as sw from "../src/strategy-witness.mjs";
import { switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { ruleVersionOf, STRATEGY_WITNESS_RULE_TOKEN } from "../src/mode-shadow.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ERA_SWITCHES } from "../src/ledger-omega4.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const PRICE_LIKE = /\d{3,}\.\d/;
const DAY = 86_400_000, M15 = 900_000;
const RFC2C_OFF = { SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off" };
const card = (key, weight, lean, extra = {}) => ({ key, label: key, weight, available: lean != null, stale: false, lean, side: null, ...extra });
const sum = (cards) => cards.reduce((s, c) => s + (Number.isFinite(c.weight) ? c.weight : 0), 0);

test("SW-1 the switch: off | record | on, off in code and record in wrangler; an FS1 row that restarts the mode evidence only when on; not an era switch", () => {
  assert.deepEqual([sw.strategyWitnessMode({}), sw.strategyWitnessMode({ STRATEGY_WITNESS_MODE: " ON " }), sw.strategyWitnessMode({ STRATEGY_WITNESS_MODE: "record" }), sw.strategyWitnessMode({ STRATEGY_WITNESS_MODE: "bogus" })], ["off", "on", "record", "off"]);
  const e = switchByKey("STRATEGY_WITNESS_MODE");
  assert.deepEqual([e.default_value, e.config_value, [...e.values], e.group, e.restarts_mode_evidence, e.era_switch, e.emergency_stop], ["off", "record", ["on", "record", "off"], "plans", true, false, false]);
  for (const raw of [undefined, "", "on", "record", "off", "x", " Record "]) assert.equal(readSwitch(e, raw), sw.strategyWitnessMode({ STRATEGY_WITNESS_MODE: raw }), String(raw));
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"STRATEGY_WITNESS_MODE": "record"/);
  assert.equal(ERA_SWITCHES.includes("STRATEGY_WITNESS_MODE"), false);
  assert.equal(ruleVersionOf({ STRATEGY_WITNESS_MODE: "record" }), ruleVersionOf({}), "record: the evidence keeps its version");
  assert.equal(ruleVersionOf({ STRATEGY_WITNESS_MODE: "on" }), `${ruleVersionOf({})}+${STRATEGY_WITNESS_RULE_TOKEN}`);
});

test("SW-2 on: the STRATEGY card stays (counts: false) but leaves the quorum; each TF weight w x (1 + wS / sum TF); the total weight unchanged", () => {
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
  // The record's checks use guardrailsFor's rule.
  assert.deepEqual([sw.quorumMet({ long_share: 0.6, short_share: 0.2, score: 0.1 }, 1, { quorum_min: 0.5, lean: 0.15 }), sw.quorumMet({ long_share: 0.45, short_share: 0.3, score: 0.2 }, 1, { quorum_min: 0.5, lean: 0.15 }), sw.quorumMet({ long_share: 0.45, short_share: 0.5, score: 0.2 }, 1, { quorum_min: 0.5, lean: 0.15 })], [true, true, false]);
});

// The frozen production capture of 2026-11-20 through runDecisionEngine, with the rooms leaning bearish.
async function captureRun() {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY, close = new Date(Math.floor(now / M15) * M15).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = (leans) => ({ inputs: slim, strategy, global: { timeframes: [row("D1", leans[0]), row("H4", leans[1]), row("H1", leans[2]), row("M15", leans[3], "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending" });
  const answer = (stance, entry) => ({ stance, bias: stance === "BUY" ? "BULLISH" : "BEARISH", confidence: 0.7, entry_type: entry, target: "tp1", summary: `Decision ${stance}, the witnesses lean that way.`, reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] });
  const run = async ({ mode = "intraday", ans, swMode, leans = [-0.5, -0.45, -0.4, -0.35], extra = {} }) => {
    de.resetDecisionSchemaCacheForTests();
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => ({ response: JSON.stringify(ans) }) }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", ...RFC2C_OFF, ...(swMode ? { STRATEGY_WITNESS_MODE: swMode } : {}), ...extra };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, mode);
    const warn = console.warn; console.warn = () => {};
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(leans), send: async () => {} }); } finally { console.warn = warn; }
    return JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
  };
  return { run, answer };
}
const without = (o, ...keys) => JSON.parse(JSON.stringify(o, (k, v) => (keys.includes(k) ? undefined : v)));

test("SW-3 the real capture: off is the unset switch byte for byte; record changes nothing but adds strategy_witness (price-free)", async () => {
  const { run, answer } = await captureRun();
  for (const mode of ["scalp", "intraday", "swing"]) {
    for (const ans of [answer("SELL", "market"), answer("BUY", "limit")]) {
      for (const leans of [[-0.5, -0.45, -0.4, -0.35], [0.3, -0.2, 0.1, -0.05]]) {
        const tag = `${mode} ${ans.stance} ${leans.join(",")}`;
        const base = await run({ mode, ans, leans }), off = await run({ mode, ans, swMode: "off", leans }), rec = await run({ mode, ans, swMode: "record", leans });
        assert.deepEqual(off, base, `${tag}: off`);
        assert.equal("strategy_witness" in off, false);
        assert.deepEqual(without(rec, "strategy_witness"), base, `${tag}: record moves nothing else (stance, quorum, guards, confidence, trade)`);
        const s = rec.strategy_witness;
        assert.deepEqual(Object.keys(s), ["mode", "w_strategy", "alt"]);
        assert.deepEqual(Object.keys(s.alt), ["score", "long_share", "short_share", "long_met", "short_met"]);
        assert.equal(s.mode, "record");
        assert.ok(s.w_strategy > 0, tag);
        assert.doesNotMatch(JSON.stringify(s), PRICE_LIKE);
      }
    }
  }
});

test("SW-4 on: the STRATEGY card does not count and the TF weights scale; record's alt is on's live quorum; the strategy engine and plans are untouched", async () => {
  const { run, answer } = await captureRun();
  for (const mode of ["scalp", "intraday"]) {
    for (const leans of [[-0.5, -0.45, -0.4, -0.35], [0.3, -0.2, 0.1, -0.05]]) {
      const ans = answer("SELL", "market");
      const base = await run({ mode, ans, leans }), rec = await run({ mode, ans, swMode: "record", leans }), on = await run({ mode, ans, swMode: "on", leans });
      const tag = `${mode} ${leans.join(",")}`;
      const w = (d, k) => d.witnesses.find((c) => c.key === k);
      // The card stays for the council, at its weight, with counts: false.
      assert.deepEqual([w(on, "STRATEGY").counts, w(on, "STRATEGY").weight, w(on, "STRATEGY").lean], [false, w(base, "STRATEGY").weight, w(base, "STRATEGY").lean], tag);
      const wS = w(base, "STRATEGY").weight, tf = sw.TF_WITNESS_KEYS.reduce((s, k) => s + w(base, k).weight, 0);
      for (const k of sw.TF_WITNESS_KEYS) assert.equal(w(on, k).weight, Math.round(w(base, k).weight * (1 + wS / tf) * 10000) / 10000, `${tag} ${k}`);
      for (const c of base.witnesses.filter((c) => !["STRATEGY", ...sw.TF_WITNESS_KEYS].includes(c.key))) assert.equal(w(on, c.key).weight, c.weight, `${tag} ${c.key}`);
      // record's alt is exactly on's live quorum (same inputs).
      assert.deepEqual([rec.strategy_witness.alt.score, rec.strategy_witness.alt.long_share, rec.strategy_witness.alt.short_share], [on.quorum.score, on.quorum.long_share, on.quorum.short_share], tag);
      assert.deepEqual(on.strategy_witness.alt, rec.strategy_witness.alt, tag);
      assert.equal(on.strategy_witness.mode, "on");
      // The strategy engine's output is the same (it never reads the card).
      assert.deepEqual(on.strategy, base.strategy, `${tag}: strategy`);
      assert.deepEqual(on.strategy_plans, base.strategy_plans, `${tag}: strategy_plans`);
    }
  }
  // The A6 / strategy-agents path (STRATEGY_EXECUTION on) still decides under on.
  const agents = await run({ ans: answer("SELL", "market"), swMode: "on", extra: { STRATEGY_EXECUTION: "on" } });
  assert.ok(["BUY", "SELL", "WAIT"].includes(agents.stance));
  assert.equal(agents.witnesses.find((c) => c.key === "STRATEGY_AGENTS").counts === false, false, "the strategy agents' card still counts when it speaks");
});

test("SW-5 the engine hashes: the decision engine is outside ENGINE_CODE, so neither moves under the code default", () => {
  assert.deepEqual([ENGINE_CODE_HASH.slice(0, 8), ENGINE_BEHAVIOUR_HASH.slice(0, 8)], ["f655bd9f", "88a589e8"]);
});
