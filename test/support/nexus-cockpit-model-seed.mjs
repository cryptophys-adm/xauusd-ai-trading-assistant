// Nexus › Model Lab (workers/xauusd-nexus-dashboard/ui/src/pages/Model.tsx): the page's six fixtures
// (test/fixtures/nexus-cockpit/model/*.json) are the bodies the AI Worker's routes return, produced by the routes' REAL
// readers (and, upstream of them, the real writers) over a seeded, in-memory D1 (node:sqlite with the repository's
// schema and migrations) and a KV stub. Four weeks of the pipeline are replayed on a fixed clock:
//   dataset-summary.json         GET /api/model/dataset/summary  readModelDatasetSummary after runModelDataset ran every
//                                hour from 2026-11-13 over seeded Decision Engine decisions and seeded 15m bars (the
//                                labels are the real triple barrier on those bars; a feed gap leaves rows unavailable);
//   baseline.json                GET /api/model/baseline         baselineStatus(readBaseline) after runModelBaseline retrained
//                                daily (and 07:05 / 13:05 on the last day) from loadLabeledRows: its walk-forward checks,
//                                prospective record and gate are the real code's;
//   gbm.json                     GET /api/model/gbm              the route's own composition (loadLabeledRows, prospectiveRecord
//                                on shadow.gbm, gbmStatus, readGbmPromotion). The KV `model:gbm:v1` record it reads is the
//                                one input built here: LightGBM runs in GitHub Actions, so a small deterministic gradient
//                                boosting (the trainer's rules: features, 70/30 purged split, judge, compact trees, gain)
//                                writes it daily at 04:17 from readModelDataset; the AI Worker then evaluates those trees
//                                itself for the shadow predictions, as live;
//   tuning.json                  GET /api/tuning                 tuningView(readShadowVersions, crowd/strategy/knowledge
//                                replays) + strategyInputsStatus + readLearnedLive, over seeded H1 shadow scores, an Aether
//                                pack stored by pullLearnedPack (two approved grid points) and three learned_live rows;
//   council-shadow.json          GET /api/council-shadow         readCouncilShadow after runCouncilShadowModel answered the
//                                decisions since 2026-12-02 through the real Anthropic SDK with an injected fetch (canned,
//                                seeded answers and usage: no network);
//   confidence-calibration.json  GET /api/confidence-calibration readCalibrationView after refreshCalibration fitted the
//                                council's closed Signal Ledger outcomes (three models: one applies, one above target,
//                                one refused).
// Deterministic: a fixed clock (NOW, 2026-12-11T14:00Z), seeded generators, no Math.random, no Date.now in any reader
// call (each takes `now`), so running it twice gives identical bytes. Regenerate the files with
//   node test/support/nexus-cockpit-model-seed.mjs --write
// No price in any body: labels are in R, features are named, the spend is the AI models' USD. The synthetic bars behind
// the labels (an arbitrary scale) stay inside the in-memory D1.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import Anthropic from "@anthropic-ai/sdk";
import { DECISION_SCHEMA_SQL } from "../../src/decision-engine.mjs";
import { atrAt } from "../../src/signal-ledger.mjs";
import { runModelDataset, readModelDataset, readModelDatasetSummary, loadLabeledRows, resetModelDatasetSchemaForTests } from "../../src/model-dataset.mjs";
import { runModelBaseline, readBaseline, baselineStatus, prospectiveRecord, selectFeatures } from "../../src/model-baseline.mjs";
import { readGbm, gbmStatus, readGbmPromotion, resetGbmCacheForTests, withOneHotZeros, MODEL_GBM_KEY, MODEL_GBM_VERSION } from "../../src/model-gbm.mjs";
import { readShadowVersions, resetShadowSchemaCacheForTests, resetShadowReadCacheForTests } from "../../src/shadow-versions.mjs";
import { resetOutcomeSchemaCacheForTests, SCORING_VERSION } from "../../src/outcome-scoring.mjs";
import { pullLearnedPack, shadowCandidates, resetAetherPackSchemaCacheForTests } from "../../src/aether-pack.mjs";
import { tuningView } from "../../src/tuning.mjs";
import { readCrowdReplay, resetCrowdReplayCacheForTests } from "../../src/tuning-replay.mjs";
import { strategyInputsStatus, resetStrategyInputsSchemaCacheForTests } from "../../src/strategy-inputs.mjs";
import { readStrategyReplay, resetStrategyReplaySchemaCacheForTests, resetStrategyReplayCacheForTests } from "../../src/strategy-replay.mjs";
import { readShadowKnowledge, resetShadowKnowledgeSchemaCacheForTests } from "../../src/shadow-knowledge.mjs";
import { readLearnedLive, resetLearnedLiveForTests } from "../../src/learned-live.mjs";
import { runCouncilShadowModel, readCouncilShadow, COUNCIL_SHADOW_MODELS, resetCouncilShadowSchemaForTests } from "../../src/council-shadow.mjs";
import { resetAiUsageSchemaCacheForTests } from "../../src/ai-usage.mjs";
import { refreshCalibration, readCalibrationView } from "../../src/confidence-calibration.mjs";

/** The page's clock: the 14:00 UTC 15m bar has just closed. */
export const NOW = Date.parse("2026-12-11T14:00:00.000Z");
export const FILES = Object.freeze({
  "dataset-summary.json": "dataset",
  "baseline.json": "baseline",
  "gbm.json": "gbm",
  "tuning.json": "tuning",
  "council-shadow.json": "councilShadow",
  "confidence-calibration.json": "calibration"
});

const M15 = 15 * 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const BARS_FROM = Date.parse("2026-11-09T00:00:00Z");        // history for the bar features (96 bars back)
const DECISIONS_FROM = Date.parse("2026-11-13T07:00:00Z");   // the dataset's first decision (RFC step 1)
const GAP = [Date.parse("2026-11-25T09:00:00Z"), Date.parse("2026-11-25T10:30:00Z")]; // a feed gap: no 15m bars cached
const HAIKU_FROM = Date.parse("2026-11-30T00:00:00Z");       // the live council moved to Claude Haiku
const GBM_FROM = Date.parse("2026-11-26T00:00:00Z");         // the daily training workflow's first run
const SHADOW_FROM = Date.parse("2026-12-02T10:00:00Z");      // COUNCIL_SHADOW_MODELS "sonnet"
const OPUS_FROM = Date.parse("2026-12-04T00:00:00Z");        // ... then "both"
const MODELS = Object.freeze({ gptoss: "@cf/openai/gpt-oss-120b", haiku: "anthropic:claude-haiku-5-5", gemma: "@cf/google/gemma-4-26b-a4b-it" });
const FAKE_KEY = ["seed", "only", "not", "a", "key"].join("-");
const iso = (ms) => new Date(ms).toISOString();
const r4 = (x) => Math.round(x * 10_000) / 10_000;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

/** mulberry32: a small seeded generator (no Math.random anywhere). */
function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  next.normal = () => { const u = Math.max(1e-12, next()), v = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  next.pick = (xs) => xs[Math.floor(next() * xs.length)];
  return next;
}

// ---------------------------------------------------------------- the bindings: an in-memory D1 and KV stubs

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../../schema.sql", import.meta.url), "utf8"));
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => n.endsWith(".sql")).sort()) db.exec(readFileSync(new URL("../../migrations/" + name, import.meta.url), "utf8"));
  for (const sql of DECISION_SCHEMA_SQL) db.exec(sql);
  return {
    raw: db,
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...a) { params = a.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = db.prepare(sql).run(...params); return { success: true, meta: { changes: Number(r.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}
function kv() {
  const m = new Map();
  return { m, async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, String(v)); }, async delete(k) { m.delete(k); },
    async list({ prefix = "" } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })) }; } };
}
function resetModuleState() {
  resetModelDatasetSchemaForTests(); resetGbmCacheForTests(); resetShadowSchemaCacheForTests(); resetShadowReadCacheForTests();
  resetOutcomeSchemaCacheForTests(); resetAetherPackSchemaCacheForTests(); resetCrowdReplayCacheForTests(); resetStrategyInputsSchemaCacheForTests();
  resetStrategyReplaySchemaCacheForTests(); resetStrategyReplayCacheForTests(); resetShadowKnowledgeSchemaCacheForTests(); resetLearnedLiveForTests();
  resetCouncilShadowSchemaForTests(); resetAiUsageSchemaCacheForTests();
}

// ---------------------------------------------------------------- the market: seeded 15m bars and a persistent drift

/** The market's week: Sunday 22:00 to Friday 21:00 UTC, with the daily break from 21:00 to 22:00. */
const tradable = (openMs) => { const d = new Date(openMs), wd = d.getUTCDay(), h = d.getUTCHours(); return wd === 6 ? false : wd === 0 ? h >= 22 : wd === 5 ? h < 21 : h !== 21; };
const sessionSigma = (openMs) => { const h = new Date(openMs).getUTCHours(); return h < 7 ? 0.8 : h < 13 ? 1.15 : h < 21 ? 1.35 : 0.7; };

/**
 * The 15m series on an arbitrary scale (never served) and the drift state behind it: `s` follows an AR(1) with a
 * half-life of about seven hours, so what the witnesses see of it now still holds over a label's horizon.
 */
function marketSeries() {
  const r = rng(11);
  const bars = [], drift = new Map();
  let close = 1000, s = 0;
  for (let open = BARS_FROM; open + M15 <= NOW; open += M15) {
    if (!tradable(open)) continue;
    s = 0.975 * s + 0.22 * r.normal();
    const sig = sessionSigma(open), o = close;
    const c = o + sig * (0.24 * s + r.normal());
    const hi = Math.max(o, c) + Math.abs(r.normal()) * 0.45 * sig, lo = Math.min(o, c) - Math.abs(r.normal()) * 0.45 * sig;
    close = c;
    drift.set(open + M15, s);
    if (open >= GAP[0] && open < GAP[1]) continue; // the feed gap: the decisions happen, the bars are never cached
    bars.push({ open_time: iso(open), close_time: iso(open + M15), open: r4(o), high: r4(hi), low: r4(lo), close: r4(c) });
  }
  return { bars, drift };
}

// ---------------------------------------------------------------- the Decision Engine's decisions

const WITNESSES = Object.freeze([
  // [key, weight, quality (how much of the drift it reads), states or phases]
  ["D1", 0.07, 0.35], ["H4", 0.1, 0.8], ["H1", 0.1469, 1.1], ["M15", 0.11, 0.65], ["NEWS", 0.05, 0.15], ["MACRO", 0.06, 0.25],
  ["STRATEGY", 0.0735, 0.55, ["SETUP_READY", "WATCHING", "NO_SETUP"]], ["KEY_LEVELS", 0.06, 0.3], ["REGIME", 0.05, 0.3, ["TRENDING", "RANGING", "VOLATILE"]],
  ["TREND_TF", 0.08, 0.75], ["MACRO_DRIVERS", 0.04, 0.2], ["SESSION", 0.03, 0.1], ["MACRO_CALENDAR", 0.03, 0.05, null, ["quiet", "pre_release", "post_release"]],
  ["STRATEGY_AGENTS", 0.05, 0.5, ["AGREE", "SPLIT"]]
]);
const keyOf = (closeMs) => `XAUUSD:15:${closeMs - M15}`;
const councilModel = (closeMs, r) => (r() < 0.04 ? MODELS.gemma : closeMs < HAIKU_FROM ? MODELS.gptoss : MODELS.haiku);

/** One decision as engine_decisions stores it (decision_json), point in time, from the drift it can see. */
function decisionAt(closeMs, s, atr, r) {
  const witnesses = WITNESSES.map(([key, weight, q, states, phases]) => {
    const available = r() > 0.04, stale = available && r() < 0.05;
    const lean = available ? r4(Math.tanh(q * s + 0.6 * r.normal())) : null;
    const w = { key, weight, available, stale, lean, confidence: available ? r4(0.45 + 0.45 * r()) : null, decision: lean == null ? "WAIT" : lean > 0.3 ? "BUY" : lean < -0.3 ? "SELL" : "WAIT" };
    if (states) w.state = Math.abs(lean ?? 0) > 0.5 ? states[0] : r.pick(states.slice(1));
    if (phases) w.phase = r.pick(phases);
    return w;
  });
  const counted = witnesses.filter((w) => w.available && !w.stale);
  const wsum = counted.reduce((t, w) => t + w.weight, 0) || 1;
  const score = counted.reduce((t, w) => t + w.weight * w.lean, 0) / wsum;
  const share = (pred) => r4(counted.filter(pred).reduce((t, w) => t + w.weight, 0) / wsum);
  const quorum = { score: r4(score), long_share: share((w) => w.lean > 0.2), short_share: share((w) => w.lean < -0.2), neutral_share: share((w) => Math.abs(w.lean) <= 0.2), weight: r4(wsum), witnesses: counted.length };
  const side = (dir) => {
    const checks = [
      { id: "fresh", pass: r() > 0.03 }, { id: "quorum", pass: dir * score > 0.15 }, { id: "structure", pass: dir * s + 0.6 * r.normal() > -0.2 },
      { id: "session", pass: new Date(closeMs).getUTCHours() !== 22 }, { id: "news_window", pass: r() > 0.08 }
    ];
    return { allowed: checks.every((c) => c.pass), checks, entry_trigger: { fired: dir * score > 0.3 && r() > 0.3 } };
  };
  const guardrails = { long: side(1), short: side(-1) };
  const stance = score > 0.22 && guardrails.long.allowed ? "BUY" : score < -0.22 && guardrails.short.allowed ? "SELL" : "WAIT";
  const confidence = r4(clamp(0.42 + 0.55 * Math.abs(score) + 0.08 * r.normal(), 0.3, 0.92));
  const trend = (q) => { const v = q * s + 0.7 * r.normal(); return v > 0.25 ? "up" : v < -0.25 ? "down" : "range"; };
  const model = councilModel(closeMs, r);
  return {
    bar_close: iso(closeMs), stance, bias: score > 0.1 ? "BULLISH" : score < -0.1 ? "BEARISH" : "NEUTRAL", confidence, source: "council", model,
    trading_mode: r.pick(["scalp", "intraday", "intraday", "swing"]), feed: atr == null ? "mt5_fallback" : "tradingview",
    witnesses, quorum, guardrails,
    trade: stance === "WAIT" ? {} : { side: stance, action: r() < 0.7 ? "ENTER_LIMIT" : "ENTER_MARKET", risk: atr == null ? null : r4(atr * (3.4 + r())), rrr: r4(1.1 + 1.4 * r()), rrr_all: { tp2: r4(2.2 + 1.5 * r()) }, at_level: r() < 0.55 },
    structure: { h4: { trend: trend(0.6) }, h1: { trend: trend(0.9) }, m15: { trend: trend(0.5) } },
    context: {
      regime_1h: r.pick(["high-trending", "low-trending", "ranging", "volatile"]),
      events: { active: r() < 0.06 ? [{ title: "release" }] : [], next: [{ title: "release", time: iso(closeMs + Math.round((1 + 30 * r()) * HOUR)) }] },
      cross_assets: [
        { name: "US Dollar Index", change_1d: r4(-0.25 * s + 0.3 * r.normal()), correlation_with_gold: r4(-0.3 + 0.1 * r.normal()) },
        { name: "US 10Y Yield", change_1d: r4(-0.6 * s + 1.5 * r.normal()), correlation_with_gold: r4(-0.2 + 0.1 * r.normal()) },
        { name: "Silver", change_1d: r4(0.8 * s + 1.2 * r.normal()), correlation_with_gold: r4(0.85 + 0.05 * r.normal()) }
      ],
      market: { sentiment: { weighted_lean: r4(Math.tanh(0.3 * s + 0.8 * r.normal())), composite: r4(Math.tanh(0.2 * s + 0.8 * r.normal())) }, calendar: { consensus_lean: r4(0.4 * r.normal()), surprise_lean: r() < 0.8 ? 0 : r4(0.5 * r.normal()) } }
    }
  };
}

// ---------------------------------------------------------------- the daily decision model (LightGBM's stand-in)

const GBM_PARAMS = Object.freeze({ objective: "binary", num_leaves: 7, learning_rate: 0.1, min_data_in_leaf: 20, feature_fraction: 0.8, bagging_fraction: 0.8, bagging_freq: 1, lambda_l2: 1, seed: 7, deterministic: true, rounds: 60 });
const GBM_RULES = Object.freeze({ min_rows: 150, min_test: 40, train_share: 0.7, feature_presence: 0.2, purge_hours: { tight: 4, wide: 12 }, embargo_hours: { tight: 1, wide: 2 } });
const sigmoid = (z) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
const mean = (xs) => (xs.length ? xs.reduce((t, x) => t + x, 0) / xs.length : null);

function aucOf(ps, ys) {
  const pos = [], neg = [];
  ps.forEach((p, i) => (ys[i] ? pos : neg).push(p));
  if (!pos.length || !neg.length) return null;
  let t = 0;
  for (const a of pos) for (const c of neg) t += a > c ? 1 : a === c ? 0.5 : 0;
  return r4(t / (pos.length * neg.length));
}
function eceOf(ps, ys, bins = 10) {
  const acc = Array.from({ length: bins }, () => [0, 0, 0]);
  ps.forEach((p, i) => { const k = Math.min(bins - 1, Math.floor(p * bins)); acc[k][0] += 1; acc[k][1] += p; acc[k][2] += ys[i]; });
  return r4(acc.reduce((t, [n, sp, sy]) => t + (n ? (n / ps.length) * Math.abs(sy / n - sp / n) : 0), 0));
}
/** (y, r) of a decisive row for one label set and side (scripts/train_gbm.py label()). */
function labelOf(row, set, side) {
  const l = set === "tight" ? { outcome: row[`${side}_outcome`], r: row[`${side}_r`] } : row.wide?.[side] ?? {};
  if (l.outcome !== "target" && l.outcome !== "stop") return null;
  const y = l.outcome === "target" ? 1 : 0;
  return [y, Number.isFinite(l.r) ? l.r : y ? 1.5 : -1];
}

/** Gradient-boosted trees (leaf-wise, histogram splits, NaN to the left), exported in model-gbm.mjs's compact form. */
function fitBoosted(X, y, nf, r) {
  const n = y.length, P = GBM_PARAMS;
  // Bins per feature: up to 31 cut points (quantiles of the training values).
  const edges = [];
  for (let f = 0; f < nf; f++) {
    const vs = [];
    for (let i = 0; i < n; i++) { const v = X[i * nf + f]; if (!Number.isNaN(v)) vs.push(v); }
    vs.sort((a, b) => a - b);
    const uniq = [...new Set(vs)];
    edges.push(uniq.length <= 32 ? uniq.slice(0, -1) : [...new Set(Array.from({ length: 31 }, (_, j) => vs[Math.floor(((j + 1) / 32) * vs.length)]))].filter((e) => e < vs.at(-1)));
  }
  const NB = 33, MISS = 32;
  const B = new Uint8Array(n * nf);
  for (let i = 0; i < n; i++) for (let f = 0; f < nf; f++) {
    const v = X[i * nf + f], e = edges[f];
    if (Number.isNaN(v)) { B[i * nf + f] = MISS; continue; }
    let lo = 0, hi = e.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (v <= e[mid]) hi = mid; else lo = mid + 1; }
    B[i * nf + f] = lo;
  }
  const base = clamp(mean(y), 0.01, 0.99), init = Math.log(base / (1 - base));
  const F = new Float64Array(n).fill(init), g = new Float64Array(n), h = new Float64Array(n), gain = new Float64Array(nf);
  const trees = [];
  const best = (rows, feats) => {
    let G = 0, H = 0; for (const i of rows) { G += g[i]; H += h[i]; }
    const parent = (G * G) / (H + P.lambda_l2);
    let top = null;
    const hg = new Float64Array(NB), hh = new Float64Array(NB), hc = new Int32Array(NB);
    for (const f of feats) {
      const m = edges[f].length; if (!m) continue;
      hg.fill(0); hh.fill(0); hc.fill(0);
      for (const i of rows) { const b = B[i * nf + f]; hg[b] += g[i]; hh[b] += h[i]; hc[b] += 1; }
      let gl = hg[MISS], hl = hh[MISS], cl = hc[MISS];
      for (let j = 0; j < m; j++) {
        gl += hg[j]; hl += hh[j]; cl += hc[j];
        const cr = rows.length - cl;
        if (cl < P.min_data_in_leaf || cr < P.min_data_in_leaf) continue;
        const gr = G - gl, hr = H - hl;
        const v = (gl * gl) / (hl + P.lambda_l2) + (gr * gr) / (hr + P.lambda_l2) - parent;
        if (v > 1e-9 && (!top || v > top.gain)) top = { f, j, gain: v };
      }
    }
    return { G, H, split: top };
  };
  for (let round = 0; round < P.rounds; round++) {
    for (let i = 0; i < n; i++) { const p = sigmoid(F[i]); g[i] = p - y[i]; h[i] = Math.max(1e-6, p * (1 - p)); }
    const rows = []; for (let i = 0; i < n; i++) if (r() < P.bagging_fraction) rows.push(i);
    const feats = []; for (let f = 0; f < nf; f++) if (r() < P.feature_fraction) feats.push(f);
    // Leaf-wise growth: always split the leaf with the largest gain, up to num_leaves.
    const root = { rows, ...best(rows, feats) };
    const leaves = [root];
    while (leaves.length < P.num_leaves) {
      let k = -1; leaves.forEach((l, i) => { if (l.split && (k < 0 || l.split.gain > leaves[k].split.gain)) k = i; });
      if (k < 0) break;
      const node = leaves[k], { f, j } = node.split;
      const left = node.rows.filter((i) => { const b = B[i * nf + f]; return b === MISS || b <= j; }), right = node.rows.filter((i) => { const b = B[i * nf + f]; return b !== MISS && b > j; });
      gain[f] += node.split.gain;
      node.children = [{ rows: left, ...best(left, feats) }, { rows: right, ...best(right, feats) }];
      leaves.splice(k, 1, ...node.children);
    }
    const toTree = (node) => (node.children
      ? [node.split.f, edges[node.split.f][node.split.j], 1, 2, toTree(node.children[0]), toTree(node.children[1])]
      : r4(-(node.G / (node.H + P.lambda_l2)) * P.learning_rate + (round === 0 ? init : 0)) );
    const tree = toTree(root);
    trees.push(tree);
    for (let i = 0; i < n; i++) {
      let t = tree;
      while (Array.isArray(t)) { const v = X[i * nf + t[0]]; t = Number.isNaN(v) || v <= t[1] ? t[4] : t[5]; }
      // The first tree's leaves carry the initial score (LightGBM's boost_from_average), so F starts from them.
      F[i] = round === 0 ? t : F[i] + t;
    }
  }
  return { trees, gain };
}
function scoreTrees(trees, X, nf, i) {
  let z = 0;
  for (const tree of trees) { let t = tree; while (Array.isArray(t)) { const v = X[i * nf + t[0]]; t = Number.isNaN(v) || v <= t[1] ? t[4] : t[5]; } z += t; }
  return sigmoid(z);
}

/** The workflow's daily run: the dataset rows (readModelDataset, paged) to the stored model record. */
function trainGbm(rows, now, r) {
  rows = [...rows].sort((a, b) => (a.bar_close < b.bar_close ? -1 : 1));
  const features = Object.keys(selectFeatures(rows.map((x) => ({ features: x.features }))));
  const nf = features.length;
  const canonical = rows.map((x) => JSON.stringify({ bar_close: x.bar_close, features: Object.fromEntries(Object.entries(x.features).sort(([a], [b]) => (a < b ? -1 : 1))), labels: { long_outcome: x.long_outcome, long_r: x.long_r, short_outcome: x.short_outcome, short_r: x.short_r, wide: x.wide } })).sort();
  const models = {}, checks = {};
  for (const set of ["tight", "wide"]) for (const side of ["long", "short"]) {
    const id = `${set}_${side}`;
    const data = rows.map((x) => [x, labelOf(x, set, side)]).filter(([, l]) => l);
    const cut = Math.floor(data.length * GBM_RULES.train_share);
    if (data.length < GBM_RULES.min_rows || data.length - cut < GBM_RULES.min_test) { checks[id] = { status: "not_enough_rows", rows: data.length, needed: GBM_RULES.min_rows }; continue; }
    const X = new Float64Array(data.length * nf);
    data.forEach(([x], i) => { const f = withOneHotZeros(x.features, features); features.forEach((k, j) => { X[i * nf + j] = Number.isFinite(f[k]) ? f[k] : NaN; }); });
    const y = data.map(([, l]) => l[0]), rr = data.map(([, l]) => l[1]);
    const ts = data.map(([x]) => Date.parse(x.bar_close)), testFrom = ts[cut], purge = GBM_RULES.purge_hours[set] * HOUR;
    const trainIdx = [], testIdx = [];
    for (let i = 0; i < data.length; i++) (i < cut ? (ts[i] > testFrom - purge ? null : trainIdx) : testIdx)?.push(i);
    if (trainIdx.length < GBM_RULES.min_test) { checks[id] = { status: "not_enough_rows", rows: data.length, needed: GBM_RULES.min_rows }; continue; }
    const sub = (idx) => { const out = new Float64Array(idx.length * nf); idx.forEach((i, k) => out.set(X.subarray(i * nf, (i + 1) * nf), k * nf)); return out; };
    const Xtr = sub(trainIdx), Xte = sub(testIdx), ytr = trainIdx.map((i) => y[i]), yte = testIdx.map((i) => y[i]), rte = testIdx.map((i) => rr[i]);
    const fitted = fitBoosted(Xtr, ytr, nf, r);
    const ps = testIdx.map((_, k) => scoreTrees(fitted.trees, Xte, nf, k));
    const baseTrain = clamp(mean(ytr), 0.01, 0.99), hit = mean(yte);
    const brier = mean(ps.map((p, k) => (p - yte[k]) ** 2)), brierBase = mean(yte.map((v) => (baseTrain - v) ** 2)), brierTest = mean(yte.map((v) => (hit - v) ** 2));
    const picked = ps.map((p, k) => (p >= 0.5 ? k : -1)).filter((k) => k >= 0);
    checks[id] = {
      status: "ok", train: trainIdx.length, purged: cut - trainIdx.length,
      n: yte.length, hit_rate: r4(hit), brier: r4(brier), brier_base: r4(brierBase), skill: brierBase > 0 ? r4(1 - brier / brierBase) : null,
      brier_test_base: r4(brierTest), skill_test_base: brierTest > 0 ? r4(1 - brier / brierTest) : null, auc: aucOf(ps, yte), ece: eceOf(ps, yte),
      picked: picked.length, picked_mean_r: picked.length ? r4(mean(picked.map((k) => rte[k]))) : null, all_mean_r: r4(mean(rte))
    };
    const full = fitBoosted(X, y, nf, r);
    const top = [...full.gain].map((v, j) => [features[j], Math.round(v * 1000) / 1000]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 12);
    models[id] = { base_rate: r4(clamp(mean(y), 0.01, 0.99)), n: y.length, trees: full.trees, top_features: top.map(([feature, v]) => ({ feature, gain: v })) };
  }
  const at = new Date(now);
  return {
    version: MODEL_GBM_VERSION, model_id: `gbm@${at.toISOString().slice(0, 16)}Z`, trained_at: at.toISOString().replace(".000Z", "Z"),
    dataset_sha256: createHash("sha256").update(canonical.join("\n")).digest("hex"),
    rows: rows.length, features, params: { ...GBM_PARAMS }, rules: GBM_RULES, models, checks, status: Object.keys(models).length ? "ok" : "not_enough_rows"
  };
}

// ---------------------------------------------------------------- the shadow council's canned API

/** The real SDK client with an injected fetch: each request answered from `reply(body)` ({ status, body }). */
function sdkClient(reply) {
  const fetch = async (_url, init) => { const r = reply(JSON.parse(init.body)); return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } }); };
  return new Anthropic({ apiKey: FAKE_KEY, fetch, maxRetries: 0 });
}
const message = (model, text, usage, stop = "end_turn") => ({ status: 200, body: {
  id: "msg_seed", type: "message", role: "assistant", model, stop_reason: stop, stop_sequence: null,
  content: [{ type: "thinking", thinking: "", signature: "sig" }, ...(text == null ? [] : [{ type: "text", text }])], usage
} });
const COUNCIL_SCHEMA = { type: "object", additionalProperties: false, properties: { stance: { type: "string", enum: ["BUY", "SELL", "WAIT"] }, bias: { type: "string" }, confidence: { type: "number" }, strategy: { type: "string" }, target: { type: "string", enum: ["tp1", "tp2"] }, entry_type: { type: "string" } }, required: ["stance", "bias", "confidence"] };
const validateAnswer = (o) => (o && ["BUY", "SELL", "WAIT"].includes(o.stance) && Number.isFinite(o.confidence) ? { valid: true } : { valid: false, errors: ["bad_stance"] });

// ---------------------------------------------------------------- the seed

export async function seedModel() {
  resetModuleState();
  const env = { DB: d1(), SIGNAL_CACHE: kv(), WEBHOOK_BUFFER: kv(), ANTHROPIC_API_KEY: FAKE_KEY, COUNCIL_SHADOW_MODELS: "off", CONFIDENCE_CALIBRATION_MODE: "record" };
  const raw = env.DB.raw;
  const { bars, drift } = marketSeries();
  const series = { bars, m15: bars };
  const barIndex = new Map(bars.map((b, i) => [Date.parse(b.close_time), i]));

  // 1. The decisions, one per 15m close since the dataset began (the gap's closes included: their bars never came).
  const dr = rng(23);
  const decisions = [];
  for (const [closeMs, s] of drift) {
    if (closeMs < DECISIONS_FROM) continue;
    const k = barIndex.get(closeMs);
    const atr = k != null && k >= 1 ? atrAt(bars, k, 14) : null;
    const d = decisionAt(closeMs, s, atr, dr);
    decisions.push({ key: keyOf(closeMs), closeMs, s, k, d: { ...d, decision_key: keyOf(closeMs) } });
  }
  const insertDecision = raw.prepare("INSERT INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES (?, ?, ?, ?, ?, ?, ?)");

  // 2. Four weeks of the pipeline, hour by hour: decisions in, runModelDataset (rows, labels, shadow predictions), the
  //    hourly baseline retrain (here daily, and twice on the last day) and the 04:17 decision-model workflow.
  const gr = rng(7);
  let next = 0;
  const steps = [];
  for (let t = DECISIONS_FROM + HOUR; t <= NOW; t += HOUR) steps.push(t);
  for (const t of steps) {
    while (next < decisions.length && decisions[next].closeMs <= t) {
      const x = decisions[next++];
      insertDecision.run(x.key, iso(x.closeMs), iso(x.closeMs + 41_000), x.d.stance, x.d.confidence, "council", JSON.stringify(x.d));
    }
    const hour = new Date(t).getUTCHours();
    if (hour === 4 && t >= GBM_FROM) {
      // The workflow reads GET /api/model/dataset (readModelDataset, paged) and writes KV model:gbm:v1.
      const rows = [];
      for (let since = ""; ;) { const page = await readModelDataset(env, { since, limit: 2000 }); rows.push(...page.rows); if (!page.next) break; since = page.next; }
      await env.SIGNAL_CACHE.put(MODEL_GBM_KEY, JSON.stringify(trainGbm(rows, t + 17 * 60_000 + 30_000, gr)));
      resetGbmCacheForTests();
    }
    await runModelDataset(env, { now: t, series });
    const lastDay = t >= NOW - 8 * HOUR;
    if (hour === 1 || (lastDay && (hour === 7 || hour === 13))) {
      resetGbmCacheForTests();
      await runModelBaseline(env, { now: t + 5 * 60_000, loadRows: () => loadLabeledRows(env, { limit: 2000 }), loadLiveNotes: async () => (await readLearnedLive(env))?.items ?? [], loadGbm: () => readGbm(env, { now: t + 5 * 60_000 }) });
    }
  }

  // 3. The council's trades in the Signal Ledger, closed with their R (the calibration's outcomes). Each model wins as it
  //    did: gpt-oss-120b close to its word, Haiku over-confident and worse in December, the fallback rarely used.
  const lr = rng(31);
  let gptossTrades = 0;
  const insertTrade = raw.prepare("INSERT INTO signal_ledger (id, source, candle_key, opened_at, side, entry, stop, tp1, tp2, confidence, status, filled_at, closed_at, exit_reason, r_tp1, updated_at) VALUES (?, 'decision', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const x of decisions) {
    if (x.d.stance === "WAIT" || x.k == null) continue;
    const c = x.d.confidence, model = x.d.model;
    const p = model === MODELS.gptoss ? clamp(c - 0.03, 0.05, 0.95)
      : model === MODELS.haiku ? clamp(0.3 - 0.012 * ((x.closeMs - HAIKU_FROM) / DAY) + 0.35 * (c - 0.55), 0.03, 0.9)
      : clamp(c - 0.12, 0.05, 0.9);
    // gpt-oss-120b's wins on a low-discrepancy stream (its record is as close to its word as 475 trades allow).
    const win = model === MODELS.gptoss ? ((gptossTrades++ * 0.6180339887 + 0.137) % 1) < p : lr() < p;
    const opened = x.closeMs + 41_000, closed = opened + Math.round((0.75 + 7 * lr()) * HOUR);
    const done = closed <= NOW - 25 * 60_000;
    const ref = bars[x.k].close, risk = x.d.trade.risk ?? 4, dir = x.d.stance === "BUY" ? 1 : -1;
    insertTrade.run(`decision:${x.key}`, x.key, iso(opened), x.d.stance, ref, r4(ref - dir * risk), r4(ref + dir * risk * 1.2), r4(ref + dir * risk * 2.4), c,
      done ? "closed" : "open", iso(opened + 5 * 60_000), done ? iso(closed) : null, done ? (win ? "tp1" : "stop") : null, done ? (win ? r4(1 + 0.4 * lr()) : -1) : null, iso(done ? closed : opened));
  }
  await refreshCalibration(env, { now: NOW - 25 * 60_000 });

  // 4. The shadow council: every decision since 2026-12-02 10:00, answered by each named model a few minutes after it.
  const sr = rng(41);
  const answerOf = (live, model) => {
    const agreeP = model.name === "opus" ? 0.71 : 0.63;
    const stance = sr() < agreeP ? live : sr.pick(["BUY", "SELL", "WAIT"].filter((s) => s !== live));
    return { stance, bias: stance === "BUY" ? "BULLISH" : stance === "SELL" ? "BEARISH" : "NEUTRAL", confidence: r4(clamp(0.5 + 0.18 * sr.normal(), 0.2, 0.95)),
      strategy: sr.pick(["breakout_retest", "trend_pullback", "range_fade", "liquidity_sweep"]), target: sr() < 0.7 ? "tp1" : "tp2", entry_type: sr() < 0.75 ? "limit" : "market", summary: "s", reasons: ["r"], risks: ["k"], weighed: ["H1"] };
  };
  for (const x of decisions) {
    if (x.closeMs < SHADOW_FROM) continue;
    env.COUNCIL_SHADOW_MODELS = x.closeMs >= OPUS_FROM ? "both" : "sonnet";
    for (const model of Object.values(COUNCIL_SHADOW_MODELS)) {
      const start = x.closeMs + 41_000 + Math.round((60 + 180 * sr()) * 1000);
      const latency = Math.round((model.name === "opus" ? 38_000 : 21_000) + 14_000 * sr());
      if (start + latency > NOW) continue;
      const roll = sr();
      const usage = { input_tokens: Math.round(2300 + 600 * sr()), output_tokens: Math.round((model.name === "opus" ? 2400 : 1700) + 900 * sr()), cache_read_input_tokens: 9100, cache_creation_input_tokens: new Date(start).getUTCMinutes() < 15 ? 9100 : 0 };
      const answer = answerOf(x.d.stance, model);
      const reply = () => (roll < 0.006 ? { status: 529, body: { type: "error", error: { type: "overloaded_error", message: "Overloaded" } } }
        : roll < 0.009 ? message(model.id, null, usage, "refusal")
          : roll < 0.035 ? message(model.id, '{"stance": "BUY", "bias": "BULL', usage, "max_tokens")
            : roll < 0.05 ? message(model.id, JSON.stringify({ ...answer, stance: "HOLD" }), usage)
              : message(model.id, JSON.stringify(answer), usage));
      let calls = 0;
      const clock = () => (calls++ < 2 ? start : start + latency);
      await runCouncilShadowModel(env, model, {
        candleKey: x.key, statementClose: iso(x.closeMs), decidedAt: iso(x.closeMs + 41_000),
        messages: [{ role: "system", content: "You are the council. Answer in JSON." }, { role: "user", content: "Evidence." }], schema: COUNCIL_SCHEMA, validate: validateAnswer,
        // decide(): the live guardrails turn the answer into the decided stance (a blocked side is a WAIT).
        decideFor: (o) => { const g = x.d.guardrails[o.stance === "BUY" ? "long" : "short"]; return o.stance === "WAIT" || g.allowed ? { stance: o.stance, trade: o.stance === "WAIT" ? null : { side: o.stance }, overruled: null } : { stance: "WAIT", trade: null, overruled: { by: "guardrail" } }; },
        live: { model: x.d.model, stance: x.d.stance }, clock, client: sdkClient(reply), log: () => {}
      });
    }
  }
  env.COUNCIL_SHADOW_MODELS = "both";

  // 5. Tuning: the Aether pack (two approved grid points) through pullLearnedPack, H1 shadow scores of every version over
  //    the window, and the learned notes that went live by themselves (and one retired).
  const pack = { version: "cryptophys.learned-pack.v1", sha256: createHash("sha256").update("nexus-model-seed-pack").digest("hex"), items: [
    { item_id: "aether.latch16.prophet", version: 1, label: "learned", kind: "param_candidate", audience: { agents: ["council"] }, proposal_id: "prop-0141",
      params: { family: "prophet_r37", values: { stateMaxAge: 16 }, hypothesis: "a 16-bar latch removes most of the stuck time with fewer flips than 8", metric: "paired sign test on H1 outcomes" } },
    { item_id: "aether.latch16.gmi", version: 1, label: "learned", kind: "param_candidate", audience: { agents: ["council"] },
      params: { family: "gmi_v12_70", values: { stateMaxAge: 16 }, hypothesis: "the risk hold clears sooner after a failed breakdown", metric: "paired sign test on H1 outcomes" } }
  ] };
  await pullLearnedPack({ ...env, AETHER: { learnedPack: async () => pack } }, { now: Date.parse("2026-11-27T09:00:00Z") });
  const candidates = await shadowCandidates(env, { now: NOW });
  await readShadowVersions(env, { now: NOW, days: 30, candidates, cache: false }); // the schemas
  const tr = rng(53);
  const insertScore = raw.prepare("INSERT INTO outcome_scores (subject, source, timeframe, candle_key, statement_close, stance, result, scoring_version, scored_at) VALUES (?, 'shadow', '60', ?, ?, ?, ?, ?, ?)");
  const scoreOf = (stance, s) => {
    if (stance === "WAIT") return Math.abs(s) > 0.9 && tr() < 0.6 ? "missed_opportunity" : "hit";
    return tr() < 0.12 ? "neutral" : (stance === "BUY" ? 1 : -1) * s + 0.9 * tr.normal() > 0 ? "hit" : "miss";
  };
  const resultOf = (stance, right) => (stance === "WAIT" ? (right ? "hit" : "missed_opportunity") : right ? "hit" : "miss");
  const stanceOf = (s, noise, waitBand) => { const v = s + noise * tr.normal(); return Math.abs(v) < waitBand ? "WAIT" : v > 0 ? "BUY" : "SELL"; };
  // [version, first bar, how often its latch expiry changes the stance, how often it is then the right one]
  const VERSIONS = [
    ["prophet_r37@latch8", null, { flip: 0.08, edge: 0.57 }], ["prophet_r37@latch16", Date.parse("2026-11-27T10:00:00Z"), { flip: 0.06, edge: 0.62 }],
    ["gmi_v12_70@latch16", Date.parse("2026-11-27T10:00:00Z"), { flip: 0.05, edge: 0.55 }]
  ];
  for (let open = NOW - 30 * DAY; open + HOUR <= NOW; open += HOUR) {
    if (!tradable(open)) continue;
    const close = open + HOUR, key = `XAUUSD:60:${open}`, s = drift.get(close) ?? 0;
    const stance = { prophet_r37: stanceOf(s, 0.8, 0.35), prophet_r38: stanceOf(s, 0.6, 1.6), gmi_v12_70: stanceOf(s, 0.8, 1.1) };
    const result = Object.fromEntries(Object.entries(stance).map(([f, st]) => [f, scoreOf(st, s)]));
    const rows = [];
    for (const [id, from, { flip, edge }] of VERSIONS) {
      if (from && open < from) continue;
      const f = id.split("@")[0];
      if (tr() >= flip) { rows.push([id, stance[f], result[f]]); continue; }
      // The latch expired: the version takes the other view on this bar, and exactly one of the two is right.
      const st = stance[f] === "WAIT" ? (s > 0 ? "BUY" : "SELL") : "WAIT", win = tr() < edge;
      result[f] = resultOf(stance[f], !win);
      rows.push([id, st, resultOf(st, win)]);
    }
    for (const [f, st] of Object.entries(stance)) insertScore.run(`shadow:${f}@active`, key, iso(close), st, result[f], SCORING_VERSION, iso(close));
    for (const [id, st, res] of rows) insertScore.run(`shadow:${id}`, key, iso(close), st, res, SCORING_VERSION, iso(close));
  }
  const insertLive = raw.prepare("INSERT INTO learned_live (item_id, version, status, item_json, verdict_json, promoted_at, retired_at, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  await readLearnedLive(env); // the schema
  const note = (item_id, version, agents, chart, text) => ({ item_id, version, label: "learned", kind: "caution", audience: { agents, charts: [chart] }, text });
  const verdict = (p) => JSON.stringify({ verdict: "better_than_active: ready for owner review", discovery: { p_holm: p }, holdout: { complete: true } });
  insertLive.run("risk.friday-late-thin", 2, "live", JSON.stringify(note("risk.friday-late-thin", 2, ["risk"], "60", "Late Friday hours after the New York close are thin: treat a fresh break there as unconfirmed until the next session opens.")), verdict(0.0214), "2026-11-21T09:00:00.000Z", null, null);
  insertLive.run("council.post-release-wait", 1, "live", JSON.stringify(note("council.post-release-wait", 1, ["council"], "15", "In the first 15 minutes after a high-impact release the first bar often reverses; let one bar close before reading the quorum.")), verdict(0.0318), "2026-12-03T14:00:00.000Z", null, null);
  insertLive.run("chronos_matrix.asia-range", 1, "retired", JSON.stringify(note("chronos_matrix.asia-range", 1, ["chronos_matrix"], "60", "The Asian range rarely holds into London; weigh a London break of it above the range itself.")), verdict(0.0402), "2026-11-18T08:00:00.000Z", "2026-12-08T11:00:00.000Z", "worse live than its own control in the test (p 0.031, 44 decided calls)");

  // 6. The routes' bodies, as src/index.ts composes them, through JSON as dashboardJson sends them.
  const body = (x) => JSON.parse(JSON.stringify(x));
  resetGbmCacheForTests();
  const dataset = body({ status: "ok", dataset: await readModelDatasetSummary(env) });
  const baseline = body({ status: "ok", baseline: baselineStatus(await readBaseline(env)) });
  const rows = await loadLabeledRows(env, { limit: 2000 });
  const prospective = prospectiveRecord(rows.map((r) => ({ ...r, shadow: r.shadow?.gbm ?? null })));
  const gbm = body({ status: "ok", gbm: gbmStatus(await readGbm(env, { now: NOW }), prospective, await readGbmPromotion(env)) });
  const shadow = await readShadowVersions(env, { days: 30, now: NOW, candidates: await shadowCandidates(env, { now: NOW }), cache: false });
  const crowd = await readCrowdReplay(env, { days: 30, now: NOW, useCache: false });
  const strategyInputs = await strategyInputsStatus(env);
  const strategy = await readStrategyReplay(env, { now: NOW, useCache: false });
  const knowledge = await readShadowKnowledge(env, { now: NOW });
  const learnedLive = await readLearnedLive(env);
  const tuning = body({ status: "ok", ...tuningView(shadow, { crowd, strategy, knowledge }), strategy_inputs: strategyInputs, learned_live: learnedLive });
  const councilShadow = body({ status: "ok", ...(await readCouncilShadow(env, { days: 14, now: NOW })) });
  const calibration = body({ status: "ok", ...(await readCalibrationView(env)) });
  return { dataset, baseline, gbm, tuning, councilShadow, calibration };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const dir = fileURLToPath(new URL("../fixtures/nexus-cockpit/model/", import.meta.url));
  mkdirSync(dir, { recursive: true });
  const seed = await seedModel();
  for (const [name, key] of Object.entries(FILES)) writeFileSync(`${dir}${name}`, `${JSON.stringify(seed[key], null, 2)}\n`);
  console.log(`wrote ${Object.keys(FILES).length} files to ${dir}`);
}
