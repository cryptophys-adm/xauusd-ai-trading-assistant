// Per-model confidence calibration (src/confidence-calibration.mjs), pre-registered in
// scripts/studies/council-incident/calibration-prereg.md. No network: an in-memory SQLite D1 and a KV stub.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import {
  CALIBRATION_RULES, CALIBRATION_KV_KEY, calibrationMode, plattFit, plattApply, eceOf, eceQuantile, brierSkill, shrunkProbability, fitModel, fitCalibrations, calibrateFor,
  refreshCalibration, readCalibrationView
} from "../src/confidence-calibration.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";
import { decide } from "../src/decision-engine.mjs";
import { priceKeysIn } from "../scripts/quant-replay-cli.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";

function d1() {
  const db = new DatabaseSync(":memory:");
  return {
    raw: db,
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...a) { params = a.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}
function kv() {
  const m = new Map(), gets = [];
  return { m, gets, async get(k) { gets.push(k); return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, v); } };
}
// A deterministic pseudo-random stream (no Math.random in tests).
function rng(seed = 7) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
// An over-confident model: it says c, it wins at 0.15 + 0.5 (c - 0.5) (so 0.80 wins about 30%).
function overconfident(n, { seed = 7, t0 = Date.parse("2026-11-09T00:00:00Z") } = {}) {
  const r = rng(seed), out = [];
  for (let i = 0; i < n; i++) {
    const c = 0.5 + Math.round(r() * 9) * 0.05;
    out.push({ confidence: c, win: r() < 0.15 + 0.5 * (c - 0.5) ? 1 : 0, at_ms: t0 + i * 900_000 });
  }
  return out;
}

test("CC-1 the switch: off | record | on, default record; an FS1 row; the pre-registered rules", () => {
  assert.equal(calibrationMode({}), "record");
  assert.equal(calibrationMode({ CONFIDENCE_CALIBRATION_MODE: " ON " }), "on");
  assert.equal(calibrationMode({ CONFIDENCE_CALIBRATION_MODE: "off" }), "off");
  assert.equal(calibrationMode({ CONFIDENCE_CALIBRATION_MODE: "maybe" }), "record");
  const row = FEATURE_SWITCHES.find((e) => e.key === "CONFIDENCE_CALIBRATION_MODE");
  assert.deepEqual([row.default_value, row.config_value, row.values], ["record", null, ["off", "record", "on"]]);
  assert.match(row.description, /min_confidence stays 0\.40/);
  assert.deepEqual([CALIBRATION_RULES.method, CALIBRATION_RULES.min_n, CALIBRATION_RULES.holdout_share, CALIBRATION_RULES.bins, CALIBRATION_RULES.ece_target], ["platt", 50, 0.3, 10, 0.05]);
  const prereg = readFileSync(new URL("../scripts/studies/council-incident/calibration-prereg.md", import.meta.url), "utf8");
  for (const s of ["**50**", "Platt scaling", "newest 30%", "10 equal-width bins", "**0.05**", "stays 0.40"]) assert.ok(prereg.includes(s), s);
});

test("CC-2 Platt fixes an over-confident model: calibrated ECE far below raw, held out too; the map is monotone", () => {
  const xs = overconfident(400);
  const f = fitModel(xs);
  assert.equal(f.eligible, true);
  assert.ok(f.ece_raw > 0.2, `raw ECE ${f.ece_raw}`);
  assert.ok(f.ece_in < 0.05, `in-sample ECE ${f.ece_in}`);
  assert.ok(f.ece_holdout < 0.1, `held-out ECE ${f.ece_holdout}`);
  assert.equal(f.holdout_n, 120);
  assert.ok(plattApply(f, 0.8) < 0.45 && plattApply(f, 0.6) < plattApply(f, 0.8), "lowered and monotone");
  // eceOf: a perfectly calibrated set reads 0; bins drop empties.
  assert.equal(eceOf([0.25, 0.25, 0.25, 0.25], [1, 0, 0, 0]).ece, 0);
  assert.deepEqual(eceOf([0.25, 0.25], [1, 0]).bins.map((b) => b.n), [2]);
  // Degenerate input (all one value, all losses) stays finite.
  const g = plattFit(Array(60).fill(0.5), Array(60).fill(0));
  assert.ok(Number.isFinite(g.a) && Number.isFinite(g.b));
});

test("CC-3 fewer than 50 outcomes: refused, nothing fitted, never applied; a model with no fit is left alone", () => {
  const f = fitModel(overconfident(49));
  assert.deepEqual([f.eligible, f.applies, f.reason, f.a], [false, false, "insufficient_n", undefined]);
  const cal = fitCalibrations([...overconfident(49).map((x) => ({ ...x, model: "m-small" })), ...overconfident(300, { seed: 3 }).map((x) => ({ ...x, model: "m-big" }))]);
  const small = calibrateFor(cal, "m-small", 0.8), big = calibrateFor(cal, "m-big", 0.8), none = calibrateFor(cal, "m-new", 0.8);
  assert.deepEqual([small.calibrated, small.applies, small.reason], [null, false, "insufficient_n"]);
  assert.equal(none.reason, "no_fit");
  assert.equal(none.applies, false);
  assert.ok(big.calibrated < 0.5);
  assert.equal(calibrateFor(cal, "m-big", null), null);
  assert.deepEqual(priceKeysIn(cal), [], "price-free");
});

test("CC-4 decide(): no guardConfidence is today's guard; a calibrated value below the floor holds the side", () => {
  const side = { allowed: true, checks: [], cautions: [], plans: {} };
  const guards = { long: side, short: side };
  const answer = { stance: "BUY", bias: "BULLISH", confidence: 0.8, entry_type: "limit", target: "tp1" };
  const base = decide({ answer, guards, quorum: {}, minConfidence: 0.4 });
  assert.deepEqual(decide({ answer, guards, quorum: {}, minConfidence: 0.4, guardConfidence: null }), base);
  const held = decide({ answer, guards, quorum: {}, minConfidence: 0.4, guardConfidence: 0.3 });
  assert.equal(held.overruled?.failed?.[0]?.check, "confidence");
  assert.match(held.overruled.failed[0].detail, /calibrated confidence 30% is below 40%/);
  assert.equal(held.confidence, 0.8, "the recorded confidence stays raw");
  assert.notEqual(held.overruled, null);
});

test("CC-5 the hourly refit: off reads nothing; record fits from the ledger's closed council outcomes into KV; the view is price-free", async () => {
  const off = { DB: d1(), SIGNAL_CACHE: kv(), CONFIDENCE_CALIBRATION_MODE: "off" };
  off.DB.prepare = () => { throw new Error("read while off"); };
  assert.deepEqual(await refreshCalibration(off), { status: "off" });
  const e = { DB: d1(), SIGNAL_CACHE: kv() };
  e.DB.raw.exec("CREATE TABLE engine_decisions (decision_key TEXT PRIMARY KEY, confidence REAL, source TEXT, decision_json TEXT)");
  e.DB.raw.exec("CREATE TABLE signal_ledger (id TEXT PRIMARY KEY, source TEXT, candle_key TEXT, status TEXT, r_tp1 REAL, closed_at TEXT)");
  const ins = (k, conf, src, model, status, r, i) => {
    e.DB.raw.prepare("INSERT INTO engine_decisions VALUES (?, ?, ?, ?)").run(k, conf, src, JSON.stringify({ model }));
    e.DB.raw.prepare("INSERT INTO signal_ledger VALUES (?, 'decision', ?, ?, ?, ?)").run(`decision:${k}`, k, status, r, new Date(Date.parse("2026-11-10T00:00:00Z") + i * 900_000).toISOString());
  };
  overconfident(120).forEach((x, i) => ins(`a${i}`, x.confidence, "council", "model-a", "closed", x.win ? 1.6 : -1, i));
  overconfident(20, { seed: 9 }).forEach((x, i) => ins(`b${i}`, x.confidence, "council", "model-b", "closed", x.win ? 1.6 : -1, i));
  ins("fb", 0.3, "fallback", null, "closed", 1, 0);
  ins("cx", 0.9, "council", "model-a", "cancelled", null, 1);
  const r = await refreshCalibration(e, { now: Date.parse("2026-12-02T17:00:00Z") });
  assert.equal(r.status, "ok");
  assert.deepEqual(Object.keys(r.models), ["model-a", "model-b"]);
  assert.equal(r.models["model-a"].n, 120, "closed council outcomes only (no fallback, no cancelled)");
  assert.equal(r.models["model-b"].eligible, false);
  const cached = JSON.parse(e.SIGNAL_CACHE.m.get(CALIBRATION_KV_KEY));
  assert.equal(cached.models["model-a"].eligible, true);
  const view = await readCalibrationView(e);
  assert.equal(view.mode, "record");
  assert.deepEqual(priceKeysIn(view), [], "the API view is price-free");
});

test("CC-6 Nexus Model page: the Confidence calibration panel shows n, ECE and status per model; null-safe", { skip: NO_UI_DEPS }, async () => {
  const { createRequire } = await import("node:module");
  const req = createRequire(`${UI}package.json`);
  const out = await req("esbuild").build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export { Calibration } from "./src/pages/Model"; export { render } from "./scripts/render-entry";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  const u = m.exports;
  const cal = fitCalibrations([...overconfident(300).map((x) => ({ ...x, model: "@cf/openai/gpt-oss-120b" })), ...overconfident(30, { seed: 5 }).map((x) => ({ ...x, model: "@cf/openai/gpt-oss-20b" }))]);
  const html = u.render(({ d }) => u.Calibration({ c: d }), { mode: "record", rules: CALIBRATION_RULES, fitted_at: cal.fitted_at, models: cal.models });
  assert.match(html, /CONFIDENCE_CALIBRATION_MODE · record/);
  assert.match(html, /gpt-oss-120b/);
  assert.match(html, /refused: n &lt; 50|refused: n < 50/);
  assert.match(html, /min_confidence stays 0\.40/);
  assert.doesNotMatch(html, /\bNaN\b|\bundefined\b|\[object Object\]/);
  const empty = u.render(({ d }) => u.Calibration({ c: d }), {});
  assert.match(empty, /No calibration yet/);
});

test("CC-7 eceQuantile, brierSkill, and shrunkProbability fix sparse-holdout ECE & LLM overconfidence", () => {
  const preds = [0.70, 0.72, 0.74, 0.76, 0.80, 0.82, 0.85, 0.88, 0.90, 0.92, 0.65, 0.68, 0.71, 0.73, 0.75, 0.77, 0.79, 0.81, 0.83, 0.86];
  const ys =    [0,    1,    0,    0,    1,    0,    0,    1,    0,    0,    1,    0,    0,    1,    0,    1,    0,    0,    1,    0];
  const eq = eceQuantile(preds, ys, { minBinSize: 10, maxBins: 4 });
  assert.ok(eq.bins.length >= 2);
  assert.ok(eq.ece > 0.3);

  const bs = brierSkill(preds, ys, 0.35);
  assert.ok(bs.brier > bs.brier_base && bs.skill < 0);

  // Simulate 36% win-rate model claiming 73% raw confidence (n=182, refused by fixed-bin ECE)
  const shrunk = shrunkProbability({ n: 182, win_rate: 0.36, eligible: false }, 0.73);
  assert.ok(shrunk < 0.50, `Expected overconfident 73% raw on 36% WR to shrink < 50%, got ${shrunk}`);

  const cal = fitCalibrations(overconfident(180).map((x) => ({ ...x, model: "gpt-oss-120b" })));
  const c = calibrateFor(cal, "gpt-oss-120b", 0.73);
  assert.ok(c.shrunk != null && c.effective_confidence != null);
  assert.ok(c.overconfidence_gap > 0.20, `Expected positive overconfidence_gap > 0.20, got ${c.overconfidence_gap}`);
});
