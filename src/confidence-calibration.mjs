// Per-model confidence calibration (owner-approved P0, 2026-12-02, after the council incident since 11-30:
// scripts/studies/council-incident/diagnosis.md). Pre-registered before this code in
// scripts/studies/council-incident/calibration-prereg.md: Platt scaling of each council model's raw confidence on its own
// closed outcomes in the Signal Ledger (a win is r_tp1 > 0), at least 50 outcomes or the model is refused, the newest 30%
// held out, 10-bin ECE with a target of 0.05.
// FS1 switch CONFIDENCE_CALIBRATION_MODE: off | record (default) | on.
//   off     nothing read, computed or recorded: the Decision Engine as before.
//   record  the calibrated value is recorded beside the raw one (decision_json.confidence_calibration); nothing changes.
//   on      the confidence guard reads the calibrated value, only for a model with n >= 50 and held-out ECE <= 0.05.
// decision.min_confidence stays as it is (0.40) in every mode; the recorded `confidence` stays the raw value.
// The fit is refreshed hourly by the 5-minute cron (refreshCalibration, KV confidence-calibration:v1); the decision only
// reads the cached fit. Everything here is price-free: confidences, counts, rates.

export const CALIBRATION_VERSION = "confidence-calibration-v1";
export const CALIBRATION_MODES = Object.freeze(["off", "record", "on"]);
export const CALIBRATION_KV_KEY = "confidence-calibration:v1";
/** As pre-registered; changing one is a new pre-registration. */
export const CALIBRATION_RULES = Object.freeze({ method: "platt", min_n: 50, holdout_share: 0.3, bins: 10, ece_target: 0.05, ridge: 1e-3, max_iter: 50, clip: 0.01 });

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const logit = (c) => { const p = Math.min(1 - CALIBRATION_RULES.clip, Math.max(CALIBRATION_RULES.clip, c)); return Math.log(p / (1 - p)); };

/** Pure: the owner's FS1 switch; anything unknown reads as the default, record. */
export function calibrationMode(env) {
  const v = String(env?.CONFIDENCE_CALIBRATION_MODE ?? "").trim().toLowerCase();
  return CALIBRATION_MODES.includes(v) ? v : "record";
}

/**
 * Pure: Platt scaling by damped Newton (step halving until the penalised log loss falls) with a weak ridge pulling toward
 * the identity map (a = 1, b = 0). `cs` raw confidences, `ys` 1 win / 0 loss.
 */
export function plattFit(cs, ys, { ridge = CALIBRATION_RULES.ridge, maxIter = CALIBRATION_RULES.max_iter } = {}) {
  const xs = cs.map(logit);
  const loss = (a, b) => {
    let l = 0.5 * ridge * ((a - 1) ** 2 + b ** 2);
    for (let i = 0; i < xs.length; i++) { const z = a * xs[i] + b; l += Math.max(z, 0) - z * ys[i] + Math.log1p(Math.exp(-Math.abs(z))); }
    return l;
  };
  let a = 1, b = 0, cur = loss(a, b);
  for (let it = 0; it < maxIter; it++) {
    let ga = ridge * (a - 1), gb = ridge * b, haa = ridge, hab = 0, hbb = ridge;
    for (let i = 0; i < xs.length; i++) {
      const p = sigmoid(a * xs[i] + b), w = p * (1 - p), e = p - ys[i];
      ga += e * xs[i]; gb += e; haa += w * xs[i] * xs[i]; hab += w * xs[i]; hbb += w;
    }
    const det = haa * hbb - hab * hab;
    if (!(Math.abs(det) > 1e-12)) break;
    const da = (hbb * ga - hab * gb) / det, db = (haa * gb - hab * ga) / det;
    let t = 1, next = loss(a - da, b - db);
    while (!(next <= cur) && t > 1e-6) { t /= 2; next = loss(a - t * da, b - t * db); }
    if (!(next <= cur)) return { a, b, converged: true };
    a -= t * da; b -= t * db;
    const done = Math.abs(cur - next) < 1e-10;
    cur = next;
    if (done) return { a, b, converged: true };
  }
  return { a, b, converged: false };
}

/** Pure: the calibrated P(win) of a raw confidence. */
export function plattApply(fit, c) {
  return isNum(c) && fit && isNum(fit.a) && isNum(fit.b) ? sigmoid(fit.a * logit(c) + fit.b) : null;
}

/** Pure: expected calibration error over equal-width bins on [0, 1], and the reliability bins (empty bins omitted). */
export function eceOf(preds, ys, bins = CALIBRATION_RULES.bins) {
  const n = preds.length;
  const acc = Array.from({ length: bins }, (_, i) => ({ lo: i / bins, hi: (i + 1) / bins, n: 0, sp: 0, sy: 0 }));
  for (let i = 0; i < n; i++) {
    const k = Math.min(bins - 1, Math.max(0, Math.floor(preds[i] * bins)));
    acc[k].n += 1; acc[k].sp += preds[i]; acc[k].sy += ys[i];
  }
  const ece = n ? acc.reduce((s, b) => s + (b.n ? (b.n / n) * Math.abs(b.sp / b.n - b.sy / b.n) : 0), 0) : null;
  return { ece: r4(ece), bins: acc.filter((b) => b.n).map((b) => ({ lo: r4(b.lo), hi: r4(b.hi), n: b.n, mean_pred: r4(b.sp / b.n), win_rate: r4(b.sy / b.n) })) };
}

/**
 * Pure: equal-mass (quantile) adaptive binning ECE. Avoids the finite-sample upward bias of
 * 10 fixed-width bins when holdout rows are sparse (~30-80 outcomes).
 */
export function eceQuantile(preds, ys, { minBinSize = 15, maxBins = 5 } = {}) {
  const n = preds.length;
  if (!n) return { ece: null, bins: [] };
  const k = Math.max(2, Math.min(maxBins, Math.floor(n / minBinSize) || 2));
  const pairs = preds.map((p, i) => ({ p, y: ys[i] })).sort((a, b) => a.p - b.p);
  const outBins = [];
  let weighted = 0;
  for (let b = 0; b < k; b++) {
    const loIdx = Math.floor((b * n) / k);
    const hiIdx = Math.floor(((b + 1) * n) / k);
    const slice = pairs.slice(loIdx, hiIdx);
    if (!slice.length) continue;
    const bn = slice.length;
    const meanPred = slice.reduce((s, x) => s + x.p, 0) / bn;
    const winRate = slice.reduce((s, x) => s + x.y, 0) / bn;
    weighted += (bn / n) * Math.abs(meanPred - winRate);
    outBins.push({ lo: r4(slice[0].p), hi: r4(slice[bn - 1].p), n: bn, mean_pred: r4(meanPred), win_rate: r4(winRate) });
  }
  return { ece: r4(weighted), bins: outBins };
}

/** Pure: Brier score and Brier skill against a baseline win probability. */
export function brierSkill(preds, ys, baseRate) {
  const n = preds.length;
  if (!n) return { brier: null, brier_base: null, skill: null };
  const base = isNum(baseRate) ? baseRate : ys.reduce((s, y) => s + y, 0) / n;
  const brier = preds.reduce((s, p, i) => s + (p - ys[i]) ** 2, 0) / n;
  const brierBase = ys.reduce((s, y) => s + (base - y) ** 2, 0) / n;
  return {
    brier: r4(brier),
    brier_base: r4(brierBase),
    skill: brierBase > 0 ? r4(1 - brier / brierBase) : null
  };
}

/**
 * Pure: conservative Empirical-Bayes shrinkage pulling raw or Platt-calibrated probability
 * toward the model's empirical win rate (or neutral prior 0.40 when unseen), weighted by n / (n + priorStrength).
 */
export function shrunkProbability(fit, raw, { priorStrength = 25, minP = 0.05, maxP = 0.85, neutralPrior = 0.40 } = {}) {
  if (!isNum(raw)) return null;
  const clampP = (x) => Math.min(maxP, Math.max(minP, x));
  const n = Number(fit?.n) || 0;
  const prior = isNum(fit?.win_rate) ? fit.win_rate : neutralPrior;
  const platt = fit?.eligible ? plattApply(fit, raw) : null;
  const baseEst = isNum(platt) ? platt : raw;
  const wModel = n > 0 ? n / (n + priorStrength) : 0;
  // Blend model estimate with empirical win rate; even at large n, pull heavily overconfident raw values if Platt isn't fitted.
  const blended = isNum(platt)
    ? wModel * platt + (1 - wModel) * prior
    : 0.35 * raw + 0.65 * prior;
  return r4(clampP(blended));
}

/**
 * Pure: one model's calibration from its outcomes ([{ confidence, win, at_ms }], any order). Refused below min_n. The
 * newest holdout_share is held out for the judging ECE; the applied fit uses every outcome.
 */
export function fitModel(outcomes, rules = CALIBRATION_RULES) {
  const xs = (outcomes || []).filter((o) => isNum(o?.confidence) && (o.win === 0 || o.win === 1 || o.win === true || o.win === false))
    .map((o) => ({ c: o.confidence, y: o.win ? 1 : 0, at: isNum(o.at_ms) ? o.at_ms : 0 })).sort((p, q) => p.at - q.at);
  const n = xs.length, wins = xs.filter((x) => x.y).length;
  const raw = eceOf(xs.map((x) => x.c), xs.map((x) => x.y), rules.bins);
  const qRaw = eceQuantile(xs.map((x) => x.c), xs.map((x) => x.y));
  const rawBs = brierSkill(xs.map((x) => x.c), xs.map((x) => x.y), n ? wins / n : 0.4);
  const base = {
    method: rules.method, n, wins, win_rate: n ? r4(wins / n) : null,
    mean_confidence: n ? r4(xs.reduce((s, x) => s + x.c, 0) / n) : null,
    ece_raw: raw.ece, ece_quantile_raw: qRaw.ece, brier_raw: rawBs.brier, bins_raw: raw.bins
  };
  if (n < rules.min_n) return { ...base, eligible: false, applies: false, applies_adaptive: false, reason: "insufficient_n" };
  const cut = Math.floor(n * (1 - rules.holdout_share));
  const train = xs.slice(0, cut), test = xs.slice(cut);
  const f0 = plattFit(train.map((x) => x.c), train.map((x) => x.y), rules);
  const testPreds = test.map((x) => plattApply(f0, x.c));
  const testYs = test.map((x) => x.y);
  const held = eceOf(testPreds, testYs, rules.bins);
  const qHeld = eceQuantile(testPreds, testYs);
  const trainWinRate = train.length ? train.reduce((s, x) => s + x.y, 0) / train.length : (wins / n);
  const heldBs = brierSkill(testPreds, testYs, trainWinRate);
  const fit = plattFit(xs.map((x) => x.c), xs.map((x) => x.y), rules);
  const cal = eceOf(xs.map((x) => plattApply(fit, x.c)), xs.map((x) => x.y), rules.bins);
  const applies = isNum(held.ece) && held.ece <= rules.ece_target;
  const appliesAdaptive = isNum(qHeld.ece) && qHeld.ece <= 0.08 && isNum(heldBs.skill) && heldBs.skill > 0;
  return {
    ...base, eligible: true, applies, applies_adaptive: appliesAdaptive, reason: applies ? null : "ece_above_target",
    a: r4(fit.a), b: r4(fit.b), converged: fit.converged, holdout_n: test.length,
    ece_in: cal.ece, ece_holdout: held.ece, ece_quantile_holdout: qHeld.ece,
    brier_holdout: heldBs.brier, brier_base_holdout: heldBs.brier_base, brier_skill_holdout: heldBs.skill,
    bins_cal: cal.bins
  };
}

/** Pure: every model's calibration from outcome rows ({ model, confidence, win, at_ms }). */
export function fitCalibrations(rows, { now = Date.now() } = {}) {
  const by = new Map();
  for (const r of rows || []) {
    if (!r?.model) continue;
    if (!by.has(r.model)) by.set(r.model, []);
    by.get(r.model).push(r);
  }
  const models = Object.fromEntries([...by.keys()].sort().map((m) => [m, fitModel(by.get(m))]));
  return { version: CALIBRATION_VERSION, rules: CALIBRATION_RULES, fitted_at: new Date(now).toISOString(), models };
}

/**
 * Pure: the calibration of one decision's raw confidence for `model` under `cal` (the cached fits). null without a raw
 * value or a model. `applies` is whether `on` would use it (n >= min_n and held-out ECE <= target).
 */
export function calibrateFor(cal, model, raw) {
  if (!isNum(raw) || !model) return null;
  const f = cal?.models?.[model] ?? null;
  const calibrated = f?.eligible ? plattApply(f, raw) : null;
  const shrunk = shrunkProbability(f, raw);
  const applies = Boolean(f?.eligible && f?.applies && isNum(calibrated));
  const effective = applies ? r4(calibrated) : (shrunk ?? r4(raw));
  return {
    model, raw: r4(raw), calibrated: r4(calibrated), shrunk, effective_confidence: effective,
    overconfidence_gap: isNum(effective) ? r4(raw - effective) : null,
    n: f?.n ?? 0, ece_holdout: f?.ece_holdout ?? null, ece_quantile_holdout: f?.ece_quantile_holdout ?? null,
    applies, applies_adaptive: Boolean(f?.eligible && f?.applies_adaptive && isNum(calibrated)),
    reason: !f ? "no_fit" : f.reason ?? null, fitted_at: cal?.fitted_at ?? null
  };
}

/** The outcomes: each council decision's own closed trade in the Signal Ledger (read-only). */
export async function readCalibrationOutcomes(db) {
  const rows = (await db.prepare(
    "SELECT json_extract(e.decision_json, '$.model') AS model, e.confidence AS confidence, s.r_tp1 AS r, s.closed_at AS closed_at FROM signal_ledger s JOIN engine_decisions e ON e.decision_key = s.candle_key " +
    "WHERE s.source = 'decision' AND s.status = 'closed' AND e.source = 'council' AND json_extract(e.decision_json, '$.model') IS NOT NULL"
  ).all()).results || [];
  return rows.filter((r) => isNum(Number(r.confidence)) && r.r != null).map((r) => ({ model: String(r.model), confidence: Number(r.confidence), win: Number(r.r) > 0 ? 1 : 0, at_ms: Date.parse(r.closed_at ?? "") || 0 }));
}

/** Cron step (hourly): refit and cache in KV. Off: nothing read or written. Never throws. */
export async function refreshCalibration(env, { now = Date.now() } = {}) {
  if (calibrationMode(env) === "off") return { status: "off" };
  if (!env?.DB || !env?.SIGNAL_CACHE?.put) return { status: "unavailable" };
  try {
    const cal = fitCalibrations(await readCalibrationOutcomes(env.DB), { now });
    await env.SIGNAL_CACHE.put(CALIBRATION_KV_KEY, JSON.stringify(cal), { expirationTtl: 6 * 3600 });
    return { status: "ok", models: Object.fromEntries(Object.entries(cal.models).map(([m, f]) => [m, { n: f.n, eligible: f.eligible, applies: f.applies, ece_holdout: f.ece_holdout ?? null }])) };
  } catch (e) {
    return { status: "error", message: String(e?.message ?? e).slice(0, 200) };
  }
}

/** The cached fits, or null. Never throws. */
export async function readCalibration(env) {
  try { const raw = await env?.SIGNAL_CACHE?.get?.(CALIBRATION_KV_KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
}

/** GET /api/confidence-calibration: the switch, the rules and per model n, ECE (raw, in-sample, held out) and bins. */
export async function readCalibrationView(env) {
  const cal = await readCalibration(env);
  return { version: CALIBRATION_VERSION, mode: calibrationMode(env), rules: CALIBRATION_RULES, fitted_at: cal?.fitted_at ?? null, models: cal?.models ?? {} };
}
