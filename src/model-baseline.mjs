// The baseline model (owner 2026-11-13: "strengthen autonomous learning & knowledge looping";
// docs/RFC_CUSTOM_MODEL.md step 2). It learns by itself, every hour, from the custom model's dataset
// (src/model-dataset.mjs): one L2-regularised logistic regression per label set and side, predicting
// whether price reaches the target before the stop from the decision's point-in-time features.
//   - Walk-forward check every hour: trained on the oldest 70 % of the decisive rows, judged on the
//     newest 30 % (Brier score against the base rate, AUC, and the mean R of the rows it would pick);
//     then trained again on every row for the next hour's predictions.
//   - Shadow only: each new decision gets the model's probabilities when its dataset row is written
//     (the model trained before it, so point in time), and once the row is labeled the predictions are
//     scored against what happened (the prospective record, the honest verdict).
//   - It never feeds a room, a decision or Omega; promotion needs the verdict of RFC §4 and the owner.
// Deterministic (batch gradient descent, fixed steps), a few hundred milliseconds of CPU. Its report goes
// to Aether as knowledge (src/aether-push.mjs pushModelReport). KV `model:baseline:v1`; switch
// MODEL_BASELINE_MODE = "on" (default) | "off".
import { gbmReport, oneHotGroup, withOneHotZeros, gbmUnusable, modelGbmConnectMode, readGbmPromotion, MODEL_GBM_PROMOTION_KEY } from "./model-gbm.mjs";

export const MODEL_BASELINE_VERSION = "cryptophys.model-baseline.v1";
export const MODEL_BASELINE_KEY = "model:baseline:v1";
export const MODEL_REPORT_SCHEMA = "cryptophys.model-report.v1";
// purge_ms (MA1): the walk-forward check drops the training rows whose label window (the label set's horizon,
// src/model-dataset.mjs LABEL_RULES 4 h, WIDE_RULES 12 h) reaches into the test period, so no test outcome leaks
// into training. The final model still trains on every row.
export const BASELINE = Object.freeze({ min_rows: 150, min_test: 40, train_share: 0.7, feature_presence: 0.2, steps: 300, learning_rate: 0.3, l2: 0.02, retrain_ms: 55 * 60_000, top_features: 12, purge_ms: Object.freeze({ tight: 4 * 3_600_000, wide: 12 * 3_600_000 }) });
/** The walk-forward scores Aether's model report accepts (cryptophys-aether src/model.mjs SCORE_KEYS); the rest stay in KV and the API. */
export const REPORT_SCORE_KEYS = Object.freeze(["n", "train", "hit_rate", "brier", "brier_base", "skill", "p_value", "auc", "picked", "picked_hit_rate", "picked_mean_r", "all_mean_r"]);
/** The label sets a model learns: the dataset's columns for each. */
export const LABEL_SETS = Object.freeze(["tight", "wide"]);
const SIDES = Object.freeze(["long", "short"]);

const num = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => Math.round(x * 10_000) / 10_000;
const sigmoid = (z) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
/** P(Z > z) for a standard normal (Abramowitz-Stegun 26.2.17, error below 1e-7). */
function upperTail(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const poly = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI) * poly;
  return z >= 0 ? tail : 1 - tail;
}

/** Switch of the autonomous connection to the council: MODEL_AUTO_CONNECT = "on" (default) | "off". */
export function modelGateMode(env) {
  return String(env?.MODEL_AUTO_CONNECT ?? "on").trim().toLowerCase() === "off" ? "off" : "on";
}

export function modelBaselineMode(env) {
  return String(env?.MODEL_BASELINE_MODE ?? "on").trim().toLowerCase() === "off" ? "off" : "on";
}

/** Switch for regularized collinearity-pruned + purged CV ridge trainer: MODEL_BASELINE_REGULARIZED = "off" (default) | "on". */
export function modelBaselineRegularizedMode(env) {
  return String(env?.MODEL_BASELINE_REGULARIZED ?? "").trim().toLowerCase() === "on" ? "on" : "off";
}

/**
 * Features a model never uses: the decision's own outputs (its stance, bias, confidence and the plan it
 * chose). The model must read only what was known before the council answered, so the council can be
 * given its advice (promotionGate, modelAdvice) on the same footing as it was trained.
 */
export const DECISION_OUTPUTS = /^(stance|bias|confidence|plan_)/;

/**
 * Pure: the features a model uses: known before the decision, present in at least `presence` of the rows, not
 * constant. A one-hot key counts as present wherever its group is (withOneHotZeros), so it is kept as a 0/1 feature.
 */
export function selectFeatures(rows, { presence = BASELINE.feature_presence } = {}) {
  const oneHot = [...new Set(rows.flatMap((r) => Object.keys(r.features || {}).filter((k) => oneHotGroup(k) && !DECISION_OUTPUTS.test(k))))];
  const filled = rows.map((r) => withOneHotZeros(r.features, oneHot));
  const count = new Map();
  for (const f of filled) for (const [k, v] of Object.entries(f)) if (num(v) && !DECISION_OUTPUTS.test(k)) count.set(k, (count.get(k) || 0) + 1);
  const keys = [...count.entries()].filter(([, n]) => n >= presence * rows.length).map(([k]) => k).sort();
  const scale = {};
  for (const k of keys) {
    const xs = filled.map((f) => f[k]).filter(num);
    const m = mean(xs), sd = Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
    if (sd > 1e-9) scale[k] = [r4(m), r4(sd)];
  }
  return scale;
}

/** Pure: a row's standardised feature vector (a missing feature reads as its mean; a missing one-hot of a present group as 0). */
function vector(features, keys, scale) {
  const f = withOneHotZeros(features, keys);
  return keys.map((k) => { const v = f[k]; const [m, sd] = scale[k]; return num(v) ? Math.max(-6, Math.min(6, (v - m) / sd)) : 0; });
}

/** Pure: fit a logistic regression on `rows` ({ features, y }) with fixed steps. */
export function fitLogistic(rows, { scale = selectFeatures(rows), steps = BASELINE.steps, lr = BASELINE.learning_rate, l2 = BASELINE.l2 } = {}) {
  const keys = Object.keys(scale);
  const X = rows.map((r) => vector(r.features, keys, scale)), y = rows.map((r) => r.y);
  const base = Math.min(0.99, Math.max(0.01, mean(y) ?? 0.5));
  let b = Math.log(base / (1 - base));
  const w = new Array(keys.length).fill(0);
  const n = rows.length;
  for (let s = 0; s < steps; s++) {
    const g = new Array(keys.length).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b;
      for (let j = 0; j < keys.length; j++) z += w[j] * X[i][j];
      const e = sigmoid(z) - y[i];
      gb += e;
      for (let j = 0; j < keys.length; j++) g[j] += e * X[i][j];
    }
    b -= (lr * gb) / n;
    for (let j = 0; j < keys.length; j++) w[j] -= lr * (g[j] / n + l2 * w[j]);
  }
  return { keys, scale, weights: w.map(r4), bias: r4(b), base_rate: r4(base), n };
}

/**
 * Pure: greedily drops collinear features with |Pearson r| > maxCorr across `rows`,
 * preferring features with higher presence and variance.
 */
export function pruneCollinearFeatures(rows, scale, { maxCorr = 0.92 } = {}) {
  const keys = Object.keys(scale || {});
  if (keys.length <= 1 || !rows?.length) return scale;
  const presence = new Map();
  for (const k of keys) {
    let cnt = 0;
    for (const r of rows) if (num(r?.features?.[k])) cnt += 1;
    presence.set(k, cnt);
  }
  // Order candidates by higher presence first, then deterministic name.
  const ordered = [...keys].sort((a, b) => (presence.get(b) - presence.get(a)) || (a < b ? -1 : 1));
  const vecs = new Map();
  for (const k of ordered) {
    const [m, sd] = scale[k];
    const xs = rows.map((r) => { const v = r?.features?.[k]; return num(v) ? Math.max(-6, Math.min(6, (v - m) / sd)) : 0; });
    const xm = mean(xs) ?? 0;
    const norm = Math.sqrt(xs.reduce((s, x) => s + (x - xm) ** 2, 0));
    vecs.set(k, { xs, xm, norm });
  }
  const kept = [];
  for (const k of ordered) {
    const vk = vecs.get(k);
    if (!(vk.norm > 1e-9)) continue;
    let collinear = false;
    for (const prev of kept) {
      const vp = vecs.get(prev);
      let dot = 0;
      for (let i = 0; i < rows.length; i++) dot += (vk.xs[i] - vk.xm) * (vp.xs[i] - vp.xm);
      const corr = Math.abs(dot / (vk.norm * vp.norm));
      if (corr > maxCorr) { collinear = true; break; }
    }
    if (!collinear) kept.push(k);
  }
  const out = {};
  for (const k of kept.sort()) out[k] = scale[k];
  return out;
}

/**
 * Pure: trains collinearity-pruned L2-regularized logistic regression using a purged
 * chronological validation split to select L2 and optimal shrinkage alpha toward base_rate.
 */
export function fitRegularizedLogistic(rows, {
  l2Grid = [0.2, 1.0, 3.0, 10.0, 25.0],
  valShare = 0.2,
  purgeMs = 4 * 3_600_000,
  maxCorr = 0.92,
  presence = BASELINE.feature_presence,
  steps = BASELINE.steps,
  lr = BASELINE.learning_rate
} = {}) {
  const fullScale = selectFeatures(rows, { presence });
  const beforeCount = Object.keys(fullScale).length;
  const prunedScale = pruneCollinearFeatures(rows, fullScale, { maxCorr });
  const afterCount = Object.keys(prunedScale).length;

  const n = rows.length;
  const cut = Math.floor(n * (1 - valShare));
  const valRows = rows.slice(cut);
  const valFrom = valRows[0]?.bar_close ? Date.parse(valRows[0].bar_close) : NaN;
  const trainRows = Number.isFinite(valFrom)
    ? rows.slice(0, cut).filter((r) => !(Date.parse(r.bar_close) > valFrom - purgeMs))
    : rows.slice(0, cut);

  if (trainRows.length < 20 || valRows.length < 10 || !afterCount) {
    const m = fitLogistic(rows, { scale: prunedScale, steps, lr, l2: 3.0 });
    return {
      ...m,
      l2_selected: 3.0,
      shrink_alpha: 0.5,
      features_before_prune: beforeCount,
      features_after_prune: afterCount,
      val_brier_skill: null
    };
  }

  const subScale = pruneCollinearFeatures(trainRows, selectFeatures(trainRows, { presence }), { maxCorr });
  const activeSubScale = Object.keys(subScale).length ? subScale : prunedScale;

  let bestL2 = l2Grid[0];
  let bestValBrier = Infinity;
  let bestValPreds = null;
  let bestBase = 0.5;

  for (const l2 of l2Grid) {
    const cand = fitLogistic(trainRows, { scale: activeSubScale, steps, lr, l2 });
    const ps = valRows.map((r) => predict(cand, r.features));
    const brier = mean(ps.map((p, i) => (p - valRows[i].y) ** 2)) ?? Infinity;
    if (brier < bestValBrier) {
      bestValBrier = brier;
      bestL2 = l2;
      bestValPreds = ps;
      bestBase = cand.base_rate;
    }
  }

  // Fit optimal shrinkage alpha in [0, 1] on validation set: p_shrunk = base + alpha * (p - base).
  let bestAlpha = 1.0;
  let bestShrunkBrier = bestValBrier;
  const baseBrier = mean(valRows.map((r) => (bestBase - r.y) ** 2)) ?? 0;
  if (bestValPreds) {
    for (const alpha of [0, 0.1, 0.25, 0.5, 0.75, 1.0]) {
      const brier = mean(bestValPreds.map((p, i) => (bestBase + alpha * (p - bestBase) - valRows[i].y) ** 2)) ?? Infinity;
      if (brier < bestShrunkBrier - 1e-6) {
        bestShrunkBrier = brier;
        bestAlpha = alpha;
      }
    }
  }

  const finalModel = fitLogistic(rows, { scale: prunedScale, steps, lr, l2: bestL2 });
  return {
    ...finalModel,
    l2_selected: bestL2,
    shrink_alpha: bestAlpha,
    features_before_prune: beforeCount,
    features_after_prune: afterCount,
    val_brier_skill: baseBrier > 0 ? r4(1 - bestShrunkBrier / baseBrier) : null
  };
}

/** Pure: a fitted model's probability for one feature set (supports regularized shrink_alpha). */
export function predict(model, features) {
  if (!model?.keys?.length) return null;
  const x = vector(features, model.keys, model.scale);
  let z = model.bias;
  for (let j = 0; j < x.length; j++) z += model.weights[j] * x[j];
  const raw = sigmoid(z);
  // A plain model's probability as before #1036 (no clamp: MODEL_BASELINE_REGULARIZED off is byte for byte). Only a
  // regularized model (it carries shrink_alpha) is shrunk toward its base rate and clamped to 0.01..0.99.
  if (!(num(model.shrink_alpha) && num(model.base_rate))) return r4(raw);
  return r4(Math.min(0.99, Math.max(0.01, model.base_rate + model.shrink_alpha * (raw - model.base_rate))));
}

/** Pure: the area under the ROC curve (ties count half), or null without both classes. */
export function auc(ps, ys) {
  const pos = [], neg = [];
  ps.forEach((p, i) => (ys[i] ? pos : neg).push(p));
  if (!pos.length || !neg.length) return null;
  let s = 0;
  for (const a of pos) for (const c of neg) s += a > c ? 1 : a === c ? 0.5 : 0;
  return r4(s / (pos.length * neg.length));
}

/**
 * Pure: the model's scores on held-out rows ({ features, y, r }) against the base rate it was trained with
 * (`skill`, what the gate reads), and (MA1) against the test period's own hit rate (`skill_test_base`): a model
 * whose skill comes only from a base rate that moved between the periods shows skill but no test-base skill.
 */
export function judge(model, rows) {
  const ps = rows.map((r) => predict(model, r.features)), ys = rows.map((r) => r.y);
  const brier = mean(ps.map((p, i) => (p - ys[i]) ** 2)), brierBase = mean(ys.map((y) => (model.base_rate - y) ** 2));
  const hit = mean(ys), brierTest = mean(ys.map((y) => (hit - y) ** 2));
  const picked = rows.filter((r, i) => ps[i] >= 0.5);
  return {
    n: rows.length, hit_rate: r4(mean(ys)), brier: r4(brier), brier_base: r4(brierBase),
    skill: brierBase > 0 ? r4(1 - brier / brierBase) : null, brier_test_base: r4(brierTest), skill_test_base: brierTest > 0 ? r4(1 - brier / brierTest) : null, auc: auc(ps, ys),
    picked: picked.length, picked_hit_rate: picked.length ? r4(mean(picked.map((r) => r.y))) : null,
    picked_mean_r: picked.length ? r4(mean(picked.map((r) => r.r))) : null, all_mean_r: r4(mean(rows.map((r) => r.r)))
  };
}

/** Pure: the rows of one label set and side that a model learns from (decisive: target or stop), oldest first. */
export function decisiveRows(rows, set, side) {
  return rows.map((r) => ({ bar_close: r.bar_close, features: r.features, ...r.labels?.[set]?.[side] }))
    .filter((r) => r.outcome === "target" || r.outcome === "stop")
    .map((r) => ({ bar_close: r.bar_close, features: r.features, y: r.outcome === "target" ? 1 : 0, r: num(r.r) ? r.r : r.outcome === "target" ? 1.5 : -1 }))
    .sort((a, b) => (a.bar_close < b.bar_close ? -1 : 1));
}

/**
 * The trainer that fitted a baseline (MODEL_BASELINE_REGULARIZED). A baseline and its shadow predictions carry it, and the
 * promotion gate reads only the current trainer's prospective record: a model fitted another way never inherits the old
 * trainer's record (2026-12-15). A shadow prediction without the field predates it and is the fixed-L2 trainer's.
 */
export const TRAINER_FIXED_L2 = "fixed_l2";
export const TRAINER_REGULARIZED = "regularized";
export const trainerOf = (x) => (x?.trainer === TRAINER_REGULARIZED ? TRAINER_REGULARIZED : TRAINER_FIXED_L2);

/** Pure: the whole baseline from the labeled rows ({ bar_close, features, labels: { tight: { long, short }, wide } }). */
export function trainBaseline(rows, { now = Date.now(), rules = BASELINE, regularized = false } = {}) {
  const models = {}, checks = {};
  for (const set of LABEL_SETS) for (const side of SIDES) {
    const id = `${set}_${side}`;
    const data = decisiveRows(rows, set, side);
    const cut = Math.floor(data.length * rules.train_share);
    if (data.length < rules.min_rows || data.length - cut < rules.min_test) { checks[id] = { status: "not_enough_rows", rows: data.length, needed: rules.min_rows }; continue; }
    // MA1 purge: a training row whose label window reaches the test period's first close is left out of the check.
    const testFrom = Date.parse(data[cut].bar_close), purge = rules.purge_ms?.[set] ?? 0;
    const train = Number.isFinite(testFrom) ? data.slice(0, cut).filter((r) => !(Date.parse(r.bar_close) > testFrom - purge)) : data.slice(0, cut);
    if (train.length < rules.min_test) { checks[id] = { status: "not_enough_rows", rows: data.length, needed: rules.min_rows }; continue; }
    const check = regularized ? fitRegularizedLogistic(train, { purgeMs: purge }) : fitLogistic(train);
    checks[id] = { status: "ok", train: train.length, purged: cut - train.length, train_from: data[0].bar_close, test_from: data[cut].bar_close, ...judge(check, data.slice(cut)) };
    const model = regularized ? fitRegularizedLogistic(data, { purgeMs: purge }) : fitLogistic(data);
    const top = model.keys.map((k, j) => ({ feature: k, weight: model.weights[j] })).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)).slice(0, rules.top_features);
    models[id] = { ...model, top_features: top };
  }
  const trained = Object.keys(models);
  return {
    version: MODEL_BASELINE_VERSION, model_id: `baseline@${new Date(now).toISOString().slice(0, 16)}Z`, trained_at: new Date(now).toISOString(),
    trainer: regularized ? TRAINER_REGULARIZED : TRAINER_FIXED_L2, rows: rows.length, models, checks, status: trained.length ? "ok" : "not_enough_rows"
  };
}

/** Pure: collinearity-pruned & purged CV ridge baseline trainer. */
export function trainRegularizedBaseline(rows, opts = {}) {
  return trainBaseline(rows, { ...opts, regularized: true });
}

/** Pure: the shadow predictions of a baseline for one feature set ({ tight: { long, short }, wide: ... }). */
export function shadowPredictions(baseline, features) {
  if (!baseline?.models || !Object.keys(baseline.models).length) return null;
  const out = { model_id: baseline.model_id, trainer: trainerOf(baseline) };
  for (const [id, m] of Object.entries(baseline.models)) {
    const [set, side] = id.split("_");
    out[set] = { ...(out[set] || {}), [side]: predict(m, features), [`${side}_base`]: m.base_rate };
  }
  return out;
}

/**
 * Pure: the prospective record: the shadow predictions made before each decision, scored once its labels
 * arrived ({ shadow, labels } rows). Per model: Brier against the base rate it knew, and the R of its picks.
 * With `trainer`, only that trainer's predictions count (see trainerOf); without it, every row (the GBM's record).
 */
export function prospectiveRecord(rows, { trainer = null } = {}) {
  const out = {};
  const own = trainer ? (rows || []).filter((r) => r?.shadow && trainerOf(r.shadow) === trainer) : rows;
  for (const set of LABEL_SETS) for (const side of SIDES) {
    const scored = own.map((r) => ({ p: r.shadow?.[set]?.[side], base: r.shadow?.[set]?.[`${side}_base`], l: r.labels?.[set]?.[side] }))
      .filter((x) => num(x.p) && num(x.base) && (x.l?.outcome === "target" || x.l?.outcome === "stop"));
    if (!scored.length) continue;
    const y = (x) => (x.l.outcome === "target" ? 1 : 0), rOf = (x) => (num(x.l.r) ? x.l.r : y(x) ? 1.5 : -1);
    const brier = mean(scored.map((x) => (x.p - y(x)) ** 2)), brierBase = mean(scored.map((x) => (x.base - y(x)) ** 2));
    // Paired gain per decision (the base rate's squared error minus the model's): a one-sided z test.
    const gains = scored.map((x) => (x.base - y(x)) ** 2 - (x.p - y(x)) ** 2);
    const g = mean(gains), sd = Math.sqrt(mean(gains.map((d) => (d - g) ** 2)) * (gains.length / Math.max(1, gains.length - 1)));
    const z = sd > 0 ? g / (sd / Math.sqrt(gains.length)) : 0;
    const picked = scored.filter((x) => x.p >= 0.5);
    out[`${set}_${side}`] = {
      n: scored.length, brier: r4(brier), brier_base: r4(brierBase), skill: brierBase > 0 ? r4(1 - brier / brierBase) : null, p_value: r4(upperTail(z)),
      auc: auc(scored.map((x) => x.p), scored.map(y)), picked: picked.length,
      picked_mean_r: picked.length ? r4(mean(picked.map(rOf))) : null, all_mean_r: r4(mean(scored.map(rOf)))
    };
  }
  return out;
}

/**
 * The gate that connects the model to the decision by itself (owner 2026-11-13: "Apakah menyambungkan ini
 * masih manual? Jika iya, buat agar autonomous"). A label set's model is promoted when, on its
 * prospective record (decisions it had not seen), BOTH sides hold at least 300 decisive decisions, beat
 * the base rate significantly (paired Brier gain, one-sided p < 0.05), and rank outcomes better than
 * chance (AUC at least 0.55). It is demoted as soon as that no longer holds. Promoted, its probabilities
 * go to the Decision Engine council as advice (context.model); the guardrails stay the gate.
 */
export const GATE = Object.freeze({ min_n: 300, alpha: 0.05, min_auc: 0.55 });

/** Pure: the promotion state from a baseline's prospective record. */
export function promotionGate(prospective, { gate = GATE } = {}) {
  const passing = [];
  const reasons = [];
  for (const set of LABEL_SETS) {
    const l = prospective?.[`${set}_long`], s = prospective?.[`${set}_short`];
    const fail = [];
    for (const [side, r] of [["long", l], ["short", s]]) {
      if (!r) { fail.push(`${side}: no prospective record`); continue; }
      if (r.n < gate.min_n) fail.push(`${side}: ${r.n} of ${gate.min_n} decisions`);
      else {
        if (!(r.skill > 0) || !(r.p_value < gate.alpha)) fail.push(`${side}: not better than the base rate (skill ${r.skill}, p ${r.p_value})`);
        if (!(r.auc >= gate.min_auc)) fail.push(`${side}: AUC ${r.auc}`);
      }
    }
    if (!fail.length) passing.push({ set, skill: Math.min(l.skill, s.skill) });
    else reasons.push(`${set}: ${fail.join("; ")}`);
  }
  if (!passing.length) return { status: "not_promoted", set: null, reason: reasons.join(" | ") };
  const best = passing.sort((a, b) => b.skill - a.skill)[0];
  return { status: "promoted", set: best.set, reason: `${best.set}: both sides beat the base rate on ${gate.min_n}+ decisions it had not seen` };
}

/** Pure: a prospective record's sides for the advice and the promotion key (decisions, skill, AUC; no price). */
function recordOf(prospective, set) {
  const rec = (side) => prospective?.[`${set}_${side}`] ?? {};
  return { long: { decisions: rec("long").n ?? null, skill: rec("long").skill ?? null, auc: rec("long").auc ?? null }, short: { decisions: rec("short").n ?? null, skill: rec("short").skill ?? null, auc: rec("short").auc ?? null } };
}

/**
 * Pure (MA1 (b), orchestrator 2026-11-26): the GBM's gate. The same promotionGate and GATE as the baseline, on the
 * GBM's own prospective record (its shadow predictions, `shadow_json.gbm`). A stored model that is stale (48 h) or
 * invalid, a set without both side models, or MODEL_AUTO_CONNECT off: not_promoted. A pass while MODEL_GBM_CONNECT is
 * not "on" (the owner's word) is recorded as "would_promote" and reaches no council. `since` carries over while the
 * status and set hold.
 */
export function gbmGate(gbm, prospective, { now = Date.now(), previous = null, autoConnect = "on", connect = "off", gate = GATE } = {}) {
  const at = new Date(now).toISOString();
  const base = { model_id: gbm?.model_id ?? null, checked_at: at, set: null, skill: null, record: null, since: null };
  if (autoConnect === "off") return { ...base, status: "not_promoted", reason: "MODEL_AUTO_CONNECT is off" };
  const unusable = gbmUnusable(gbm, { now });
  if (unusable) return { ...base, status: "not_promoted", reason: unusable };
  const g = promotionGate(prospective, { gate });
  if (g.status !== "promoted") return { ...base, status: "not_promoted", reason: g.reason };
  if (!gbm.models?.[`${g.set}_long`] || !gbm.models?.[`${g.set}_short`]) return { ...base, status: "not_promoted", reason: `${g.set}: no trained model` };
  const status = connect === "on" ? "promoted" : "would_promote";
  const skill = Math.min(prospective[`${g.set}_long`].skill, prospective[`${g.set}_short`].skill);
  const since = previous?.status === status && previous?.set === g.set && previous?.since ? previous.since : at;
  return { ...base, status, set: g.set, skill, record: recordOf(prospective, g.set), since, reason: status === "promoted" ? g.reason : `${g.reason}; MODEL_GBM_CONNECT is off (the owner's word connects it)` };
}

/** Pure: the owner's Telegram line when the GBM's connection changed (null otherwise; would_promote is not a connection). */
export function gbmGateMessage(previous, next) {
  const was = previous?.status === "promoted" ? previous.set : null, now = next?.status === "promoted" ? next.set : null;
  if (was === now) return null;
  if (now) return `🤖 Decision model (GBM) connected (autonomous): its ${now} probabilities can now go to the Decision Engine council as advice. ${next.reason}. The guardrails still decide what can trade.`;
  return `🤖 Decision model (GBM) disconnected: the council no longer receives its advice. ${next?.reason ?? ""}`.trim();
}

/** Pure: the owner's Telegram line when the gate changed (null otherwise). */
export function gateMessage(previous, next) {
  const was = previous?.status === "promoted" ? previous.set : null, now = next?.status === "promoted" ? next.set : null;
  if (was === now) return null;
  if (now) return `🤖 Baseline model connected (autonomous): its ${now} probabilities now go to the Decision Engine council as advice. ${next.reason}. The guardrails still decide what can trade.`;
  return `🤖 Baseline model disconnected (autonomous): the council no longer receives its advice. ${next?.reason ?? ""}`.trim();
}

/** Pure: the report for Aether (cryptophys.model-report.v1): measures and feature names only, never a price. */
export function modelReport(baseline, prospective, { now = Date.now(), liveNotes = [], gbm = null } = {}) {
  if (!baseline || baseline.status !== "ok") return null;
  const models = {};
  for (const [id, check] of Object.entries(baseline.checks || {})) {
    if (check.status !== "ok") continue;
    const scores = Object.fromEntries(REPORT_SCORE_KEYS.filter((k) => k in check).map((k) => [k, check[k]]));
    models[id] = { ...scores, top_features: (baseline.models[id]?.top_features || []).map((f) => ({ feature: f.feature, weight: f.weight })) };
  }
  // For Cerebrum (owner 2026-11-13: "Pastikan Modul training ini punya visualisasi di cerebrum"): whether the
  // model is connected to the council and the gate it must pass, and the learned notes live by themselves.
  const promotion = baseline.promotion ? { status: baseline.promotion.status, set: baseline.promotion.set ?? null, reason: String(baseline.promotion.reason ?? "").slice(0, 400), since: baseline.promotion.since ?? null } : null;
  const live_notes = (liveNotes || []).slice(0, 20).map((n) => ({ item_id: String(n.item_id), version: Number(n.version), status: String(n.status), agents: (n.agents || []).map(String).slice(0, 8), chart: n.chart ?? null, promoted_at: n.promoted_at ?? null, retired_at: n.retired_at ?? null, reason: n.reason ? String(n.reason).slice(0, 300) : null }));
  return { schema: MODEL_REPORT_SCHEMA, generated_at: new Date(now).toISOString(), model_id: baseline.model_id, rows: baseline.rows, label_sets: LABEL_SETS, walk_forward: models, prospective: prospective || {}, promotion, gate: { ...GATE }, live_notes, ...(gbm ? { gbm } : {}) };
}

/** The daily decision model and its prospective record on the same rows ({ gbm: null } without one). */
async function gbmOf(rows, loadGbm) {
  try {
    const gbm = await loadGbm();
    return gbm ? { gbm, prospective: prospectiveRecord(rows.map((r) => ({ ...r, shadow: r.shadow?.gbm ?? null }))) } : { gbm: null, prospective: {} };
  } catch { return { gbm: null, prospective: {} }; }
}

/** The stored baseline, or null (mode off, none yet, unreadable). */
export async function readBaseline(env) {
  if (modelBaselineMode(env) === "off") return null;
  try { return JSON.parse((await env?.SIGNAL_CACHE?.get?.(MODEL_BASELINE_KEY)) || "null"); } catch { return null; }
}

/** The status for the API: the walk-forward checks, the prospective record and the top features (no weights table). */
export function baselineStatus(baseline) {
  if (!baseline) return null;
  const top = Object.fromEntries(Object.entries(baseline.models || {}).map(([id, m]) => [id, m.top_features]));
  return { version: baseline.version, model_id: baseline.model_id, trained_at: baseline.trained_at, rows: baseline.rows, status: baseline.status, checks: baseline.checks, prospective: baseline.prospective || {}, promotion: baseline.promotion ?? null, gate: { ...GATE }, top_features: top };
}

/**
 * Hourly (from the ledger step): retrain from every labeled row when the stored model is older than
 * BASELINE.retrain_ms, keep it in KV, and return the report for Aether. `loadRows` gives the labeled rows.
 * Never throws.
 */
export async function runModelBaseline(env, { now = Date.now(), loadRows, loadLiveNotes = async () => [], loadGbm = async () => null } = {}) {
  if (modelBaselineMode(env) === "off") return { status: "disabled" };
  if (!env?.SIGNAL_CACHE || typeof loadRows !== "function") return { status: "unavailable" };
  try {
    const current = await readBaseline(env);
    if (current?.trained_at && now - Date.parse(current.trained_at) < BASELINE.retrain_ms) return { status: "fresh", model_id: current.model_id };
    const rows = await loadRows();
    const regularized = modelBaselineRegularizedMode(env) === "on";
    const baseline = trainBaseline(rows, { now, regularized });
    // The gate reads only this trainer's own predictions: a regularized model never passes on the fixed-L2 record.
    baseline.prospective = prospectiveRecord(rows, { trainer: baseline.trainer });
    const gate = modelGateMode(env) === "off" ? { status: "not_promoted", set: null, reason: "MODEL_AUTO_CONNECT is off" } : promotionGate(baseline.prospective);
    // A promoted set needs its model; without one (too few rows now) it is not connected.
    baseline.promotion = gate.status === "promoted" && !baseline.models[`${gate.set}_long`] ? { status: "not_promoted", set: null, reason: `${gate.set}: no trained model` } : { ...gate, since: gate.status === "promoted" && current?.promotion?.set === gate.set ? current.promotion.since : gate.status === "promoted" ? baseline.trained_at : null };
    await env.SIGNAL_CACHE.put(MODEL_BASELINE_KEY, JSON.stringify(baseline), { expirationTtl: 7 * 86_400 });
    const skills = Object.fromEntries(Object.entries(baseline.checks).map(([id, c]) => [id, c.status === "ok" ? c.skill : c.status]));
    // MA1 (b): the GBM's gate, in the AI Worker's own key (never model:gbm:v1, which only the training workflow writes).
    const { gbm, prospective: gbmProspective } = await gbmOf(rows, loadGbm);
    const gbmPrevious = await readGbmPromotion(env);
    const gbmPromotion = gbmGate(gbm, gbmProspective, { now, previous: gbmPrevious, autoConnect: modelGateMode(env), connect: modelGbmConnectMode(env) });
    await env.SIGNAL_CACHE.put(MODEL_GBM_PROMOTION_KEY, JSON.stringify(gbmPromotion), { expirationTtl: 7 * 86_400 });
    const gateLines = [gateMessage(current?.promotion, baseline.promotion), gbmGateMessage(gbmPrevious, gbmPromotion)].filter(Boolean);
    return {
      status: baseline.status, model_id: baseline.model_id, rows: rows.length, skills, promotion: baseline.promotion.status, gbm_promotion: gbmPromotion.status,
      gbm_would_promote_first: gbmPromotion.status === "would_promote" && gbmPrevious?.status !== "would_promote",
      gate_message: gateLines.length ? gateLines.join("\n") : null,
      report: modelReport(baseline, baseline.prospective, { now, liveNotes: await loadLiveNotes().catch(() => []), gbm: gbm ? gbmReport(gbm, gbmProspective) : null })
    };
  } catch (e) { return { status: "failed", error: String(e?.message ?? e).slice(0, 200) }; }
}
