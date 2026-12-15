import test from "node:test";
import assert from "node:assert/strict";
import { readHud, verifiedFields, HUD_IDS, HUD_NAMES, calibrationCounts, calibrationNote, calibratedLines } from "../src/hud-reading.mjs";
import { naturalLanguageErrors } from "../src/natural-language.mjs";
import { buildHudSnapshot } from "../local-engines/producer/src/hud-snapshot.mjs";
import { buildH1LocalCalculations } from "../local-engines/producer/src/h1-producer.mjs";

function series(count, minutes, endOpenMs) {
  const step = minutes * 60_000;
  return Array.from({ length: count }, (_, i) => {
    const openMs = endOpenMs - (count - 1 - i) * step;
    const open = 3900 + Math.sin(i / 9) * 15 + i * 0.02;
    const close = open + Math.sin(i / 3) * 3;
    return { time: openMs / 1000, open_time: new Date(openMs).toISOString(), close_time: new Date(openMs + step).toISOString(), open, high: Math.max(open, close) + 1.5, low: Math.min(open, close) - 1.2, close, volume: 1000 + (i % 17) * 40 };
  });
}
const last = Date.parse("2026-11-03T09:00:00Z");
const now = Date.parse("2026-11-03T10:03:00Z");
const bundle = { timeframes: {
  H1: { candles: series(1000, 60, last) }, M15: { candles: series(2000, 15, last + 45 * 60_000) }, M1: { candles: series(3000, 1, last + 59 * 60_000) },
  H4: { candles: series(500, 240, Date.parse("2026-11-03T04:00:00Z")) }, D1: { candles: series(500, 1440, Date.parse("2026-11-01T22:00:00Z")) }, W1: { candles: series(260, 10080, Date.parse("2026-10-25T21:00:00Z")) }
} };
const snapshot = buildHudSnapshot(bundle, { now });
const h1 = buildH1LocalCalculations(bundle, { now });
const approved = { ...h1.records.find(r => r.engine === "prophet").values.comparable, ...h1.records.find(r => r.engine === "gmi").values.comparable };

test("14 HUDs and the P6 indicator agents (Supertrend, Order Blocks) are named, and all are computed locally (Grid Bot Protocol ported 2026-11-07)", () => {
  assert.equal(HUD_IDS.length, 16, "14 Pine HUD sections + Supertrend + Order Blocks (P6, 2026-11-07)");
  assert.equal(HUD_NAMES.prophet, "Momentum & Divergence (Composite Stochastic)", "standard terms since 2026-12-15 (MN1); the id is unchanged");
  assert.deepEqual(Object.keys(snapshot.huds).sort(), [...HUD_IDS].sort());
  assert.deepEqual(snapshot.not_computed, []);
  assert.ok(["muddy_waters_on", "toxic_chop_off", "optimal_on", "trending_off"].includes(snapshot.huds.grid_bot_protocol.fields.deploy_status));
  assert.equal(snapshot.candle_key, h1.candle_key);
});

test("every computed HUD reads as plain natural language, with no raw codes or tokens", () => {
  for (const id of Object.keys(snapshot.huds)) {
    const reading = readHud(id, { ...snapshot.huds[id], verified: verifiedFields(snapshot.huds[id], approved) });
    assert.equal(reading.available, true, id);
    for (const line of reading.lines) {
      assert.deepEqual(naturalLanguageErrors(line.text), [], `${id}: ${line.text}`);
      assert.doesNotMatch(line.text, /[A-Z]{3,}_[A-Z]|\bBLOCK_|\bundefined\b|\bnull\b|NaN/, `${id}: ${line.text}`);
    }
  }
});

test("verified marks only fields equal to the approved record, and only lines built from them", () => {
  const prophet = snapshot.huds.prophet;
  assert.deepEqual(verifiedFields(prophet, approved).sort(), ["d_enc", "structure_subtype", "t_enc"]);
  const reading = readHud("prophet", { ...prophet, verified: verifiedFields(prophet, approved) });
  assert.equal(reading.lines[0].verified, true, "structure line is verified");
  assert.ok(reading.lines.slice(2).every(l => l.verified === false), "regime and cycle internals stay unverified");
  // A tampered value is never verified.
  const tampered = { ...prophet, fields: { ...prophet.fields, d_enc: prophet.fields.d_enc + 1 } };
  assert.ok(!verifiedFields(tampered, approved).includes("d_enc"));
  // Without an approved record nothing is verified.
  assert.deepEqual(verifiedFields(prophet, null), []);
  assert.ok(readHud("prophet", prophet).lines.every(l => l.verified === false));
});

test("computed from verified bars: only pure bar formulas, and only when the candle's bar is verified", () => {
  const chronos = { fields: { session_london: true, session_new_york: true, daily_cpr: { position: "above_tc", pivot: 4000, bc: 3990, tc: 4010 }, weekly_cpr: { position: "inside", pivot: 3980, bc: 3970, tc: 3990 }, verdict: 3 }, parity: { verdict: "gmi_v12_70.verdict" } };
  const eyes = { fields: { close: 4050, camarilla: { D: { h4: 4100, h3: 4070, l3: 4010, l4: 3990 }, W: { h4: 4200, h3: 4150, l3: 3950, l4: 3900 } }, band: { D: "l3_h3", W: "l3_h3" } } };
  const fabio = { fields: { close: 4050, vah: 4071, val: 3894, poc: 3948, footprint_status: "NEUTRAL" } };

  const withBars = readHud("chronos_matrix", { ...chronos, verified: ["verdict"], bars_verified: true });
  assert.deepEqual(withBars.lines.map(l => [l.verified, l.derived]), [[false, true], [false, true], [false, true], [true, false]], "sessions and both pivot lines are bar formulas; the verdict stays parity verified");
  assert.deepEqual(calibrationCounts(withBars.lines), { verified_lines: 1, derived_lines: 3, total_lines: 4 });
  assert.equal(calibrationNote(calibrationCounts(withBars.lines)), "1 verified by parity, 3 computed from verified bars (of 4 statements)");

  assert.ok(readHud("interstellar_eyes", { ...eyes, bars_verified: true }).lines.every(l => l.derived && !l.verified));
  assert.ok(readHud("fabio_amt", { ...fabio, bars_verified: true }).lines.every(l => !l.derived), "the value area is a GMI volume-profile internal, not a bar formula");

  // Without a verified bar nothing is derived, and the counts fall back to the old two tiers.
  const noBars = readHud("chronos_matrix", { ...chronos, verified: ["verdict"] });
  assert.ok(noBars.lines.every(l => l.derived === false));
  assert.equal(calibratedLines(calibrationCounts(readHud("interstellar_eyes", eyes).lines)), 0);
  assert.equal(calibrationNote({ verified_lines: 0, derived_lines: 0, total_lines: 3 }), "not yet calibrated");
  assert.equal(calibrationNote({ verified_lines: 2, total_lines: 5 }, "x"), "2 verified by parity (of 5 statements)");
});

test("the momentum agent reads its signal window and the range-position alignment in one line (Prophet audit 2026-11-06; standard terms since MN1)", () => {
  const base = { d_enc: 0, structure_subtype: 0, t_enc: 0 };
  const bull = readHud("prophet", { fields: { ...base, cycle_intensity: 3, gate_status: "BUY_WAIT_STRUCTURE" } });
  assert.ok(bull.lines.some(l => l.text === "Signal window: a buy setup is waiting for its divergence-state confirmation, and price is above the midpoint of its 13-, 34- and 55-bar ranges."), bull.lines.map(l => l.text).join(" | "));
  const mixed = readHud("prophet", { fields: { ...base, cycle_intensity: 1, gate_status: "NO_ACTIVE_SETUP" } });
  assert.ok(mixed.lines.some(l => l.text === "Signal window: no buy or sell setup is active, and price is not on one side of the midpoint of its 13-, 34- and 55-bar ranges."));
  const risk = readHud("prophet", { fields: { ...base, t_enc: 4, cycle_intensity: -3, gate_status: "SELL_CONFIRMED" } });
  assert.ok(risk.lines.some(l => /^Signal window: the sell setup is confirmed, and price is below the midpoint of its 13-, 34- and 55-bar ranges; the management state calls for cutting longs, as the divergence resolved bearish\.$/.test(l.text)));
  // Without the signal window the alignment has its own line. Item 4: it states the range position, with no "all three
  // cycles agree" strength claim.
  assert.ok(readHud("prophet", { fields: { ...base, cycle_intensity: 3 } }).lines.some(l => l.text === "On the range-position alignment, price is above the midpoint of its 13-, 34- and 55-bar ranges."));
  for (const r of [bull, mixed, risk]) for (const l of r.lines) assert.deepEqual(naturalLanguageErrors(l.text), [], l.text);
});

test("the momentum agent reads as one indicator: the confirmed signal, the momentum direction, the divergence state, management, the signal window (owner decision 2026-11-06)", () => {
  const fields = { buy_confirmed: false, sell_confirmed: false, prophet_dir: 1, d_enc: -1, structure_subtype: 0, t_enc: 3, cycle_intensity: 3, gate_status: "BUY_WAIT_PRICE" };
  const r = readHud("prophet", { fields, verified: ["buy_confirmed", "sell_confirmed", "prophet_dir", "d_enc", "structure_subtype", "t_enc"] });
  const texts = r.lines.map(l => l.text);
  assert.equal(texts[0], "Confirmed signal: no buy or sell confirmation on this closed candle.");
  assert.equal(texts[1], "The momentum direction is bullish: the composite stochastic's sign, with no divergence against it.");
  assert.equal(texts[2], "The divergence state shows a bearish divergence.");
  assert.equal(texts[3], "The management state is a possible reversal.");
  assert.equal(r.lines.slice(0, 4).every(l => l.verified), true, "signal, direction, structure and management are alert fields");
  assert.ok(texts.some(t => /^Signal window: a buy setup is waiting for price confirmation, and price is above the midpoint of its 13-, 34- and 55-bar ranges; a reversal is being watched\.$/.test(t)));
  const sell = readHud("prophet", { fields: { ...fields, sell_confirmed: true, sell_high_quality: true, prophet_dir: 0 } });
  assert.equal(sell.lines[0].text, "Confirmed signal: a confirmed SELL on this closed candle that also passed the volume and depth filter.");
  assert.equal(sell.lines[1].text, "The momentum direction is neutral: the composite stochastic is flat, or a divergence contradicts its sign.");
  for (const t of [...texts, ...sell.lines.map(l => l.text)]) assert.deepEqual(naturalLanguageErrors(t), [], t);
});

test("all enum tokens decode to sentences", () => {
  const tokens = {
    r37_funnel: ["NO_ACTIVE_SETUP", "BUY_CONFIRMED", "BUY_WAIT_PRICE", "BUY_WAIT_STRUCTURE", "BUY_WAIT_VOLUME", "BUY_WAIT", "SELL_CONFIRMED", "SELL_WAIT_PRICE", "SELL_WAIT_STRUCTURE", "SELL_WAIT_VOLUME", "SELL_WAIT"].map(gate_status => ({ gate_status })),
    trade_management: ["BULL OB PASS", "BEAR OB PASS", "BLOCK_NO_ACTIVE_BULL_OB", "BLOCK_NO_ACTIVE_BEAR_OB", "BLOCK_NO_QUALIFIED_BULL_OB", "BLOCK_NO_QUALIFIED_BEAR_OB", "BLOCK_TREND_UNRESOLVED"].map(ob_filter_status => ({ ob_filter_status, cycle_intensity: 0 })),
    fabio_amt: ["NO LTF DATA", "BULL SQUEEZE", "BEAR SQUEEZE", "BUY WALL LIMIT", "SELL WALL LIMIT", "BULL ABSORPTION", "BEAR ABSORPTION", "BULLISH CVD DIV", "BEARISH CVD DIV", "BUY CONTROL", "SELL CONTROL", "NEUTRAL"].map(footprint_status => ({ footprint_status })),
    decision_matrix: ["initial", "entropy_trap", "volume_veto", "gabfx_buy", "gabfx_sell", "fabio_m1_buy", "fabio_m1_sell", "fabio_m2_buy", "fabio_m2_sell", "jma_long", "jma_short", "kin_rev_long", "kin_rev_short"].map(branch => ({ branch }))
  };
  for (const [id, cases] of Object.entries(tokens)) {
    for (const fields of cases) {
      const lines = readHud(id, { fields }).lines.map(l => l.text);
      const token = Object.values(fields)[0];
      assert.ok(lines.length > 0, `${id} ${token}`);
      assert.ok(lines.every(t => !t.includes(token) || token === "NEUTRAL"), `${id} must not echo ${token}`);
      assert.ok(lines.every(t => naturalLanguageErrors(t).length === 0), `${id} ${token}: ${lines}`);
    }
  }
  for (const band of ["above_h6", "h5_h6", "h4_h5", "h3_h4", "l3_h3", "l4_l3", "l5_l4", "l6_l5", "below_l6"]) {
    const levels = { h4: 4, h3: 3, l3: 2, l4: 1 };
    const text = readHud("interstellar_eyes", { fields: { close: 3, camarilla: { "60": levels }, band: { "60": band } } }).lines[0].text;
    assert.ok(!text.includes(band) && naturalLanguageErrors(text).length === 0, band);
  }
});

test("unknown or empty HUDs are unavailable, never invented", () => {
  assert.equal(readHud("grid_bot_protocol", { fields: {} }).available, false);
  assert.equal(readHud("not_a_hud", { fields: { foo: 1 } }).available, false);
});

test("Macro & Aether carries every Pine row when the macro series exist, and reads as natural language", () => {
  const macroBundle = { ...bundle, external_series: {
    "TVC:DXY": { H4: { candles: series(500, 240, Date.parse("2026-11-03T04:00:00Z")) } },
    "CRYPTOCAP:USDT": { H4: { candles: series(500, 240, Date.parse("2026-11-03T04:00:00Z")) } },
    "TVC:USOIL": { H1: { candles: series(500, 60, last) } }
  } };
  const f = buildHudSnapshot(macroBundle, { now }).huds.macro_aether.fields;
  for (const key of ["consolidation_gravity", "kinetic_spread", "macro_cycle", "macro_shift", "asset_gravity", "oil_rsi", "q_gravity", "smri", "smr_phase"]) assert.ok(f[key] !== null && f[key] !== undefined, key);
  const lines = readHud("macro_aether", { fields: f }).lines.map(l => l.text);
  assert.ok(lines.length >= 8, lines.join(" | "));
  for (const t of lines) assert.deepEqual(naturalLanguageErrors(t), [], t);
  // Every enum decodes; none is echoed.
  for (const fields of [
    ...["risk_on", "risk_off"].map(macro_cycle => ({ macro_cycle })),
    ...["reversal_due", "stagnant", "accelerating_dollar_up", "accelerating_dollar_down", "neutral"].map(macro_shift => ({ macro_shift, macro_shift_bars_4h: 3 })),
    ...["bias_price_down", "bias_price_up", "neutral"].map(asset_gravity => ({ asset_gravity, oil_rsi: 55 })),
    ...["bullish_pull", "bearish_pull", "balanced"].map(consolidation_gravity => ({ consolidation_gravity, consolidation_gravity_pct: 4 })),
    ...["pull_up", "pull_down", "balanced"].map(q_gravity => ({ q_gravity, q_gravity_pct: 2 })),
    ...["mark_up", "mark_down", "equilibrium"].map(smr_phase => ({ smr_phase, smri: 50 }))
  ]) {
    const text = readHud("macro_aether", { fields }).lines.map(l => l.text);
    const token = Object.values(fields)[0];
    assert.equal(text.length, 1, JSON.stringify(fields));
    assert.ok(!token.includes("_") || !text[0].includes(token), `${token} must not be echoed: ${text[0]}`);
    assert.deepEqual(naturalLanguageErrors(text[0]), [], text[0]);
  }
  // Without the macro series the macro rows are absent, never invented.
  const plain = snapshot.huds.macro_aether.fields;
  assert.equal(plain.macro_cycle, null);
  assert.equal(plain.asset_gravity, null);
});

// MN1 (owner 2026-12-15, docs/METRIC_NAMING.md section 3): the readings say what the code computes.
test("MN1 corrections 1 to 9: each reading states the code's own condition", async () => {
  const { TRADE_MANAGEMENT, describeStructure } = await import("../src/webhook-interpretation.mjs");
  const text = (id, fields) => readHud(id, { fields }).lines.map((l) => l.text).join(" | ");
  // 1. t_enc 5 is a chart-timeframe test (Hurst > 0.60 and |z| >= 1.0), not a higher-timeframe filter.
  assert.equal(TRADE_MANAGEMENT[5], "a hold: the divergence resolved bearish while this chart's own Hurst exponent is above 0.60 and its price z-score is at least 1.0 from the mean");
  assert.doesNotMatch(text("prophet", { d_enc: 3, structure_subtype: 4, t_enc: 5 }), /higher-timeframe/);
  // 2. t_enc 2 and -2 are never assigned in R38: no decoded sentence for them.
  assert.equal(TRADE_MANAGEMENT[2], undefined);
  assert.equal(TRADE_MANAGEMENT["-2"], undefined);
  // A code the indicator does not assign reads as "not reported" (as the alert reading does), on a verifiable line.
  assert.match(text("prophet", { d_enc: 0, t_enc: 2 }), /The management state is not reported: its code is not one the indicator assigns\./);
  assert.doesNotMatch(text("prophet", { d_enc: 0, t_enc: 2 }), /overbought|take-profit/);
  assert.deepEqual(readHud("prophet", { fields: { d_enc: 0, structure_subtype: 0, t_enc: 2 }, verified: ["d_enc", "structure_subtype", "t_enc"] }).lines.filter((l) => l.verified).length, 2, "the divergence and management lines stay verifiable (preview-e2e counts them)");
  assert.doesNotMatch(text("prophet", { d_enc: 0 }), /management state/, "no code, no line");
  assert.deepEqual(Object.keys(TRADE_MANAGEMENT).sort(), ["-1", "-6", "0", "1", "3", "4", "5", "6"]);
  // 3. Hurst: the band a random walk reads in (about 0.52) is never called a trend, on the chart or across timeframes.
  assert.match(text("prophet", { hurst: 0.52 }), /Hurst exponent \(rescaled-range estimate\) is 0\.52 \(near what a random walk reads, so no persistence either way\)/);
  assert.match(text("prophet", { hurst: 0.61 }), /0\.61 \(persistent, a trending regime\)/);
  assert.match(text("prophet", { hurst: 0.44 }), /0\.44 \(anti-persistent, a mean-reverting regime\)/);
  assert.match(text("macro_aether", { global_hurst: 0.55 }), /multi-timeframe Hurst estimate \(rescaled-range, 50 bars\) is 0\.55, near what a random walk reads/);
  assert.match(text("macro_aether", { global_hurst: 0.66 }), /0\.66, persistent, a trending regime/);
  assert.doesNotMatch(text("macro_aether", { global_hurst: 0.55 }), /macro regime|persistent, trending/);
  // 4. cycle_intensity: the range position, with no "all three cycles agree" strength claim.
  assert.match(text("prophet", { cycle_intensity: 3 }), /price is above the midpoint of its 13-, 34- and 55-bar ranges/);
  assert.doesNotMatch(text("trade_management", { cycle_intensity: -3 }), /cycles|agree/);
  // 5. A dispersion measure, not entropy; the flag is informational and does not change the composite signal.
  assert.equal(text("kinetic_engine", { entropy: 0.85, is_chaos: true }), "Return dispersion (the coefficient of variation of absolute returns, 50 bars) is 0.85, at or above 0.80, the high-dispersion regime.");
  assert.equal(text("kinetic_engine", { entropy: 0.3, is_chaos: false }), "Return dispersion (the coefficient of variation of absolute returns, 50 bars) is 0.30, below 0.80, so not the high-dispersion regime.");
  assert.match(text("decision_matrix", { is_chaos: true }), /high-dispersion regime flag is set \(return dispersion at or above 0\.80\); it is informational and does not change the composite signal by itself\.$/);
  assert.doesNotMatch(text("decision_matrix", { is_chaos: true }) + text("kinetic_engine", { entropy: 0.9, is_chaos: true }), /entropy|chaos|guard/i);
  // 6. d_enc +/-3 with no breakout class is read by its sign (-3 resolved bullish, +3 bearish), never "not resolved yet".
  assert.match(text("aegis_footprint", { d_enc: -3 }), /^The divergence state shows a divergence that resolved bullish\./);
  assert.match(text("aegis_footprint", { d_enc: 3 }), /^The divergence state shows a divergence that resolved bearish\./);
  assert.deepEqual(describeStructure(3, null), { text: "a divergence that resolved bearish, with no breakout class reported", lean: 0 });
  assert.deepEqual(describeStructure(-3, 0), { text: "a divergence that resolved bullish, with no breakout class reported", lean: 0 }, "the lean stays 0: only the wording changed");
  assert.match(text("prophet", { d_enc: -3, structure_subtype: 3 }), /divergence resolved by a suspect breakdown \(a rejection wick or no volume expansion on the break bar\), so it resolved bullish/);
  // 7. macro_cycle: flat also qualifies, and the 14 bars are the chart's.
  assert.match(text("macro_aether", { macro_cycle: "risk_on" }), /14-bar rate of change, on this chart's bars, of the 4-hour dollar index and USDT market cap\) reads neither rising \(falling or flat\)/);
  assert.match(text("macro_aether", { macro_cycle: "risk_off" }), /reads at least one rising, a headwind for gold/);
  assert.doesNotMatch(text("macro_aether", { macro_cycle: "risk_on" }), /both falling|risk on/);
  // 8. The percent's base is the lower band; the FVG imbalance tops out at 61.8.
  assert.match(text("macro_aether", { kinetic_spread: 12.3, kinetic_spread_pct: 0.3 }), /is 12\.30 wide, 0\.30% of its lower band\.$/);
  assert.match(text("macro_aether", { q_gravity: "pull_up", q_gravity_pct: 20 }), /\(20\.0 on a scale that tops out at 61\.8\)/);
  assert.doesNotMatch(text("macro_aether", { kinetic_spread: 12.3, kinetic_spread_pct: 0.3 }), /% of price/);
  // 9. The gate's stage flags are raw per-bar tests, true with or without an active setup.
  assert.match(text("r37_funnel", { gate_status: "NO_ACTIVE_SETUP", buy_price_confirm: true }), /Its signal window says no buy or sell setup is active\. \| Per-bar tests on this candle \(each is true on its own, with or without an active setup\): the price test is true for buys\.$/);
  assert.match(text("r37_funnel", {}), /None of the per-bar confirmation tests is true on this candle\.$/);
  assert.doesNotMatch(text("r37_funnel", { buy_price_confirm: true, sell_volume_pass: true }), /stage passes/);
});
