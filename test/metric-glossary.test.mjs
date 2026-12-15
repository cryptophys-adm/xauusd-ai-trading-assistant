// MN1 (owner 2026-12-15, docs/METRIC_NAMING.md): the metric glossary cannot drift from the readings. Every snapshot field
// readHud uses has a glossary entry under its agent, and no entry names a field the reading does not use.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { METRIC_GLOSSARY, METRIC_GLOSSARY_VERSION, COUNCIL_VOCABULARY, metricsOf } from "../src/metric-glossary.mjs";
import { HUD_IDS, HUD_READING_VERSION, readHud } from "../src/hud-reading.mjs";
import { MANIFESTS } from "../src/indicator-manifests.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// The fields a `case "<id>"` block of readHud reads: `f.name`, `"name" in f`, and the keys it builds in a loop
// (`f["buy_" + key]` over a literal [["price_confirm", ...], ...] list; `f[key]` over [["daily_cpr", ...], ...]).
function fieldsReadBy(source) {
  const body = source.slice(source.indexOf("  switch (agentId) {"), source.indexOf("    default:\n      break;"));
  const out = {};
  for (const m of body.matchAll(/ {4}case "([a-z0-9_]+)": \{\n([\s\S]*?)\n {6}break;\n {4}\}/g)) {
    const [, id, block] = m;
    const fields = new Set([...block.matchAll(/\bf\.([a-z_0-9]+)/g)].map((x) => x[1]));
    for (const x of block.matchAll(/"([a-z_0-9]+)" in f\b/g)) fields.add(x[1]);
    for (const loop of block.matchAll(/for \(const \[key(?:, \w+)?\] of (\[\[[\s\S]*?\]\])\) \{([\s\S]*?)\n {6}\}/g)) {
      const keys = [...loop[1].matchAll(/\["([a-z_0-9]+)"/g)].map((x) => x[1]);
      const prefixes = [...loop[2].matchAll(/f\["([a-z_]+)" \+ key\]/g)].map((x) => x[1]);
      if (/\bf\[key\]/.test(loop[2])) for (const k of keys) fields.add(k);
      for (const p of prefixes) for (const k of keys) fields.add(p + k);
    }
    assert.equal(/f\[/.test(block.replace(/f\["[a-z_]+" \+ key\]|f\[key\]/g, "")), false, `${id}: a dynamic field read the test does not understand`);
    out[id] = fields;
  }
  return out;
}

test("MG-1 every field readHud reads has a glossary entry under its agent, and every entry names a field it reads", () => {
  const used = fieldsReadBy(read("src/hud-reading.mjs"));
  assert.deepEqual(Object.keys(used).sort(), [...HUD_IDS].sort(), "one case per HUD agent");
  assert.deepEqual(Object.keys(METRIC_GLOSSARY).sort(), [...HUD_IDS].sort(), "one glossary list per HUD agent");
  for (const id of HUD_IDS) {
    const listed = new Set(METRIC_GLOSSARY[id].flatMap((x) => x.fields));
    assert.deepEqual([...used[id]].filter((f) => !listed.has(f)), [], `${id}: read by readHud, missing from the glossary`);
    assert.deepEqual([...listed].filter((f) => !used[id].has(f)), [], `${id}: in the glossary, not read by readHud`);
    assert.equal(listed.size, METRIC_GLOSSARY[id].reduce((n, x) => n + x.fields.length, 0), `${id}: a field is listed twice`);
  }
  // The loops the extractor expands, pinned so a change of their shape fails here and not silently.
  assert.ok(["buy_price_confirm", "sell_structure_confirm", "buy_volume_pass"].every((f) => used.r37_funnel.has(f)));
  assert.ok(["daily_cpr", "weekly_cpr"].every((f) => used.chronos_matrix.has(f)));
});

test("MG-2 an entry is complete: a label, one sentence of what the code computes, a source; formerly is a string or null", () => {
  assert.equal(METRIC_GLOSSARY_VERSION, "cryptophys.metric-glossary.v1");
  for (const [id, list] of Object.entries(METRIC_GLOSSARY)) {
    for (const x of list) {
      assert.deepEqual(Object.keys(x), ["field", "fields", "label", "computes", "formerly", "source"], id);
      assert.equal(x.field, x.fields.join(" / "));
      assert.ok(x.label.length >= 4 && x.label.length <= 60, `${id}.${x.field}: label`);
      assert.match(x.computes, /^[A-Z0-9+(].{20,330}\.$/, `${id}.${x.field}: one sentence`);
      assert.ok(x.formerly === null || (typeof x.formerly === "string" && x.formerly.length > 2), `${id}.${x.field}: formerly`);
      assert.match(x.source, /docs\/metrics\/(PROPHET|GMI|MACRO_MIZAN)\.md|the chart's closed bars/, `${id}.${x.field}: source`);
      assert.ok(Object.isFrozen(x) && Object.isFrozen(x.fields));
    }
  }
  assert.deepEqual(metricsOf("moderator"), [], "an agent with no HUD reading has no metrics");
  assert.equal(metricsOf("prophet"), METRIC_GLOSSARY.prophet);
});

test("MG-3 the council vocabulary: the six terms of the spec and the composite score; for the UI and Wiki only", () => {
  assert.deepEqual(COUNCIL_VOCABULARY.map((v) => [v.term, v.formerly]), [
    ["Signal source", "witness"], ["Directional score", "lean"], ["Weighted average score", "quorum score / weighted lean"],
    ["Long / short vote share", "long_share / short_share"], ["Abstention share", "neutral_share"], ["Weighted majority rule", "quorum (the gate)"],
    ["Rule-Based Composite Score (15m)", "Mizan Oracle / Mizan witness"]
  ]);
  for (const v of COUNCIL_VOCABULARY) assert.deepEqual(Object.keys(v), ["term", "formerly", "meaning"]);
  // The council prompt and its evidence keys are not renamed (the moderator's input stays as it is).
  const de = read("src/decision-engine.mjs");
  for (const term of ["Signal source", "Directional score", "Weighted majority rule", "Abstention share"]) assert.equal(de.includes(term), false, `decision-engine.mjs must not say "${term}"`);
  assert.doesNotMatch(de, /metric-glossary/);
});

test("MG-4 the glossary carries no price, account or decision data, and the reading sentences use its terms", () => {
  const text = JSON.stringify({ METRIC_GLOSSARY, COUNCIL_VOCABULARY });
  assert.doesNotMatch(text, /\b\d{4}\.\d{2}\b/, "no price-like number");
  assert.doesNotMatch(text, /\b(account|balance|equity|lot size)\b|@/i);
  // Owner 2026-12-15: the zones are "volume-pivot zones", never "supply / demand" (another page's key-level zones).
  assert.doesNotMatch(text, /supply|demand/i);
  assert.deepEqual(METRIC_GLOSSARY.order_blocks.map((x) => x.label).slice(0, 3), ["Active bullish / bearish volume-pivot zones", "Best bullish volume-pivot zone", "Best bearish volume-pivot zone"]);
  assert.equal(METRIC_GLOSSARY.aegis_footprint.find((x) => x.fields.includes("in_bull_order_block")).label, "Touching bullish / bearish volume-pivot zone");
  assert.equal(HUD_READING_VERSION, "cryptophys.hud-reading.v3");
  // The old terms are gone from the sentences an agent receives (docs/METRIC_NAMING.md section 2).
  const all = (id, fields) => readHud(id, { fields }).lines.map((l) => l.text).join(" ");
  const samples = [
    all("kinetic_engine", { theta: 12, omega: 1, alpha: 0.1, entropy: 0.9, is_chaos: true }),
    all("fabio_amt", { vah: 2, val: 1, poc: 1.5, close: 1.2, footprint_status: "BUY CONTROL" }),
    all("decision_matrix", { verdict: 3, gate: 2, branch: "entropy_trap", is_chaos: false, conflict: false }),
    all("trade_management", { prophet_dir: 1, gmi_dir: -1, conflict: true, gate: -1, cycle_intensity: 3, ob_filter_status: "BULL OB PASS", active_bull_ob: 1, active_bear_ob: 0, buy_trade_ready: true }),
    all("order_blocks", { active_bull: 1, active_bear: 1, bull_top: 2, bull_bottom: 1, close: 1.5, filter_status: "BEAR OB PASS", in_bull_order_block: true }),
    all("aegis_footprint", { d_enc: 3, footprint_status: "NEUTRAL", in_bull_order_block: false, volume_veto: true }),
    all("prophet", { buy_confirmed: true, buy_high_quality: true, prophet_dir: 1, d_enc: -3, structure_subtype: 2, t_enc: 5, cycle_intensity: 3, hurst: 0.5 })
  ].join(" ");
  for (const gone of [/entropy/i, /footprint/i, /verdict/i, /order[- ]block/i, /chaos|chaotic/i, /\bProphet\b/, /\bGMI\b/, /three .*cycles/i, /system guard/i, /higher-timeframe filter/i, /mitigation/i, /high-quality/i, /supply|demand/i]) assert.doesNotMatch(samples, gone);
  for (const term of ["Return dispersion", "volume-delta state", "composite signal", "bullish volume-pivot zone", "zone filter", "confluence gate", "Confirmed signal", "divergence state", "management state"]) assert.ok(samples.toLowerCase().includes(term.toLowerCase()), term);
  // Every manifest the glossary covers exists, and the ids are unchanged.
  for (const id of Object.keys(METRIC_GLOSSARY)) assert.ok(MANIFESTS.some((m) => m.id === id), id);
});

// Owner 2026-12-15 (decision 7, "Ganti label tanpa kata itu"): the public page's filter drops a sentence that carries an
// order word or a price-like number, so nothing this rename adds may carry one. The filter itself is not changed.
test("MG-5 no agent name, metric label, vocabulary term or v3 reading sentence matches the public filter (ORDER_WORDING, PRICE_LIKE)", async () => {
  const { ORDER_WORDING, PRICE_LIKE } = await import("../src/public-projection.mjs");
  const hits = (s) => [ORDER_WORDING.exec(s)?.[0], PRICE_LIKE.exec(s)?.[0]].filter(Boolean);
  for (const m of MANIFESTS) assert.deepEqual(hits(m.name), [], `name of ${m.id}: ${m.name}`);
  for (const [id, list] of Object.entries(METRIC_GLOSSARY)) for (const x of list) assert.deepEqual(hits(x.label), [], `label ${id}.${x.field}: ${x.label}`);
  for (const v of COUNCIL_VOCABULARY) assert.deepEqual(hits(v.term), [], v.term);
  assert.equal(MANIFESTS.find((m) => m.id === "trade_management").name, "Confluence & Setup Readiness");
  assert.deepEqual(["buy_confirmed", "buy_trade_ready", "bull_target"].map((f) => Object.values(METRIC_GLOSSARY).flat().find((x) => x.fields.includes(f)).label), ["Confirmed signal", "Zone setup ready", "Opposing zone edge (long / short)"]);
  // The filter is the one the public page uses, unchanged: it still refuses the words.
  for (const w of ["entry", "target", "stop", "order", "plan", "lot"]) assert.match(w, ORDER_WORDING);
  // The reading sentences: every text literal of hud-reading.mjs with its interpolations blanked. The ones listed are
  // older sentences that state a real level or use the word for the thing itself; the rule is for what v3 adds.
  const src = read("src/hud-reading.mjs").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const kept = [];
  for (const m of src.matchAll(/(["`])((?:\\.|(?!\1).)*)\1/g)) {
    const s = m[2].replace(/\$\{[^}]*\}/g, " x ");
    if (s.length > 12 && /\s/.test(s) && hits(s).length) kept.push(s);
  }
  assert.deepEqual(kept, [], "a reading sentence carries an order word or a price-like number");
  // And the rendered sentences of representative snapshots without real price fields.
  const lines = [
    ["prophet", { buy_confirmed: true, buy_high_quality: true, prophet_dir: 1, d_enc: -3, structure_subtype: 2, t_enc: 1, gate_status: "BUY_CONFIRMED", cycle_intensity: 3, kww_zscore: 1.2, hurst: 0.62, efficiency_ratio: 0.6, volume_ratio: 1.4, oscillator_fast: 0.2, oscillator_slow: 0.1 }],
    ["trade_management", { prophet_dir: 1, gmi_dir: 1, conflict: false, gate: 2, cycle_intensity: 3, kww_zscore: 0.4, ob_filter_status: "BULL OB PASS", active_bull_ob: 2, active_bear_ob: 1, buy_trade_ready: true }],
    ["kinetic_engine", { theta: 12, omega: 1, alpha: 0.1, entropy: 0.4, is_chaos: false }],
    ["aegis_footprint", { d_enc: 1, footprint_status: "BULL ABSORPTION", in_bull_order_block: true, in_bear_order_block: false, volume_veto: true }],
    ["tactical_muscles", { pct_rank: 95 }],
    ["decision_matrix", { verdict: 3, gate: 2, branch: "fabio_m2_buy", is_chaos: true, conflict: false }],
    ["macro_aether", { weighted_global_z: 0.4, alignment_code: 1, z_by_timeframe: { H1: 0.2 }, global_hurst: 0.7, macro_cycle: "risk_off", macro_shift: "reversal_due", macro_shift_bars_4h: 4, asset_gravity: "neutral", oil_rsi: 50, consolidation_gravity: "balanced", consolidation_gravity_pct: 1, kinetic_spread_pct: 0.3, q_gravity: "pull_down", q_gravity_pct: -20, smr_phase: "mark_up", smri: 80 }],
    ["r37_funnel", { buy_confirmed: true, buy_high_quality: true, gate_status: "BUY_CONFIRMED", buy_candidate: true, buy_price_confirm: true, buy_structure_confirm: true, buy_volume_pass: true, sell_volume_pass: true }],
    ["playbook_execution", { htf_state: 1, mtf_state: 1, ltf_state: 2, ext_state: 2 }],
    ["grid_bot_protocol", { cshi_viability: 55, deploy_status: "optimal_on" }]
  ].flatMap(([id, fields]) => readHud(id, { fields }).lines.map((l) => [id, l.text]));
  assert.ok(lines.length > 30);
  for (const [id, text] of lines) assert.deepEqual(hits(text), [], `${id}: ${text}`);
});
