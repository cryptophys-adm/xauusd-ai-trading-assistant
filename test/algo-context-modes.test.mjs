// F6 (#932, #901, #902): TREND_SIGNALS_MODE and LEI_CONTEXT_MODE gate the engines Algo Labs runs every 5 minutes.
//   off     the engine does not run (no reading anywhere);
//   record  it runs and its reading is stored (the view; a paper trade's meta) but does not feed Algo Labs;
//   on      (Trend Signals only) it feeds the trend validator and the 0.01-lot TP1 momentum. LEI has no "on" (LEI-D4).
import test from "node:test";
import assert from "node:assert/strict";
import { generateSynthetic5mBars } from "../scripts/algo-labs-study.mjs";
import { algoContextRecord, contextRecordOf, readAlgoLabsView } from "../src/algo-labs-view.mjs";
import { algoLabsPaperStep, resetAlgoPaperSchemaForTests } from "../src/algo-labs-paper.mjs";
import { priceKeysIn } from "../src/cfc-pack.mjs";

const bars5m = generateSynthetic5mBars(400, 902);
const bars4h = generateSynthetic5mBars(160, 901);
const now = Date.parse(bars5m.at(-1).close_time) + 1000;

test("F6-1: off runs neither engine; record runs and does not feed; only Trend Signals 'on' feeds", () => {
  const off = algoContextRecord({}, { raw5m: bars5m, raw4h: bars4h, now });
  assert.deepEqual(
    [off.trend_signals.mode, off.trend_signals.raw, off.trend_signals.reading, off.lei_context.mode, off.lei_context.raw, off.lei_context.reading],
    ["off", null, null, "off", null, null],
  );
  const rec = algoContextRecord({ TREND_SIGNALS_MODE: "record", LEI_CONTEXT_MODE: "record" }, { raw5m: bars5m, raw4h: bars4h, now });
  assert.equal(rec.trend_signals.mode, "record");
  assert.ok(rec.trend_signals.raw, "the trend engine ran");
  assert.equal(rec.trend_signals.reading.schema, "cryptophys.trend-signals.v1");
  assert.equal(rec.trend_signals.fed, false);
  assert.equal(rec.lei_context.mode, "record");
  assert.ok(rec.lei_context.raw, "the LEI engine ran");
  assert.equal(rec.lei_context.reading.schema, "cryptophys.lei-context.v1");
  assert.equal(rec.lei_context.fed, false);
  const on = algoContextRecord({ TREND_SIGNALS_MODE: "on", LEI_CONTEXT_MODE: "on" }, { raw5m: bars5m, raw4h: bars4h, now });
  assert.equal(on.trend_signals.fed, true);
  assert.equal(on.lei_context.mode, "off", "LEI has no 'on': an unknown value is off");
  assert.equal(on.lei_context.raw, null);
  // The stored part carries no raw analysis and no price.
  const stored = contextRecordOf(rec);
  assert.deepEqual(Object.keys(stored.trend_signals), ["mode", "fed", "reading"]);
  assert.deepEqual(priceKeysIn(stored), []);
});

const kvOf = () => ({
  async get(key) {
    if (key.endsWith("|5m")) return JSON.stringify(bars5m);
    if (key.endsWith("|4h")) return JSON.stringify(bars4h);
    return JSON.stringify(bars5m.filter((_, i) => i % 3 === 0));
  },
});

test("F6-2: the view shows each switch, and off and record leave Algo Labs' evaluation identical (not fed)", async () => {
  const view = async (extra) => readAlgoLabsView({ SIGNAL_CACHE: kvOf(), ALGO_LABS_MODE: "paper", ...extra }, { now });
  const off = await view({});
  assert.deepEqual(off.mtf.trend_5m, { mode: "off", fed: false, reading: null });
  assert.deepEqual(off.mtf.lei_h4, { mode: "off", fed: false, reading: null });
  assert.equal(off.liquidity_streamline.lei_h4_bias, "off");
  const rec = await view({ TREND_SIGNALS_MODE: "record", LEI_CONTEXT_MODE: "record" });
  assert.equal(rec.mtf.trend_5m.mode, "record");
  assert.ok(rec.mtf.trend_5m.reading);
  assert.ok(rec.mtf.lei_h4.reading);
  assert.deepEqual(rec.validators, off.validators, "a recorded reading feeds no validator");
  assert.deepEqual(rec.evaluation.reading, off.evaluation.reading);
});

test("F6-3: a paper trade opened under record stores the readings in its meta; under off it stores none", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const gates = { kill: false, kill_source: "", paused: false, blackout: false, blackout_reason: null };
  const bundle = (contextRecord) => ({
    atr5m: 4,
    closed5m: [{ close_ms: now, high: 12, low: 8, close: 10 }],
    contextRecord,
    evalRes: { action: "BUY", candidate_pattern: "support_confluence", risk_multiplier: 1, mtf: {}, ea_guard: { spread_to_sl_ratio: 0.04 }, plan: { order_type: "MARKET", entry: 10, stop: 8, tp1: 14, tp2: 18, risk_pct: 0.5 } },
  });
  for (const [label, rec] of [["record", contextRecordOf(algoContextRecord({ TREND_SIGNALS_MODE: "record", LEI_CONTEXT_MODE: "record" }, { raw5m: bars5m, raw4h: bars4h, now }))], ["off", null]]) {
    resetAlgoPaperSchemaForTests();
    const raw = new DatabaseSync(":memory:");
    const stmt = (sql, params = []) => ({
      bind: (...a) => stmt(sql, a),
      async run() { const r = raw.prepare(sql).run(...params); return { success: true, meta: { changes: r.changes } }; },
      async first() { return raw.prepare(sql).get(...params) ?? null; },
      async all() { return { results: raw.prepare(sql).all(...params) }; },
    });
    const step = await algoLabsPaperStep({ DB: { prepare: (sql) => stmt(sql) }, ALGO_LABS_MODE: "paper" }, { now, evalBundle: bundle(rec), omegaGates: gates });
    assert.ok(step.opened, label);
    const meta = JSON.parse(raw.prepare("SELECT meta_json FROM algo_labs_paper_trades").get().meta_json);
    if (rec) {
      assert.equal(meta.context_record.trend_signals.mode, "record");
      assert.equal(meta.context_record.lei_context.fed, false);
    } else assert.equal(meta.context_record, undefined);
  }
});
