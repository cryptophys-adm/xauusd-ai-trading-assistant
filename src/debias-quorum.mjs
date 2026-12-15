// Anti-Bias Decision Kernel (src/debias-quorum.mjs):
// Eliminates proven echo-chamber collinearity (docs/studies/agent-contribution/reading.md:
// h1|prophet r=0.965, h4|prophet r=0.976, m15|prophet r=0.904) and detects structural decision
// biases (echo chambers, single-family dominance, LLM overconfidence, high decide-time latency,
// and quorum flips under debiasing). Strictly price-free.
//
// Modes (DEBIAS_QUORUM_MODE):
//   off     no debiasing or stamp added (byte-for-byte compatible with legacy decisions)
//   record  computes debiased weights, N_eff, bias flags, and stamps decision.debias_audit
//           without altering the live quorum, the council's prompt or its evidence
//   on      applies debiased weights to quorum evaluation AND stamps decision.debias_audit; the council's prompt gains
//           the anti-bias sentence and, with a calibration fit, context.calibration_anchor

export const DEBIAS_QUORUM_VERSION = "debias-quorum.v1";
export const DEBIAS_QUORUM_MODES = Object.freeze(["off", "record", "on"]);
/** The MS2 rule-version token while the mode is "on" (src/mode-shadow.mjs ruleVersionOf): "on" changes the quorum. */
export const DEBIAS_QUORUM_RULE_TOKEN = "debias_quorum@1";

const DEFAULT_LEAN_THRESHOLD = 0.15;
const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * Symmetric pairwise correlation priors grounded in empirical D1 redundancy studies
 * (docs/studies/agent-contribution/reading.md, 2026-12-13). Keys are canonicalized as
 * sorted "A|B".
 */
export const DEFAULT_REDUNDANCY_MATRIX = Object.freeze({
  "H1|M15": 0.65,
  "H1|H4": 0.72,
  "D1|H4": 0.68,
  "M15|STRATEGY": 0.90,
  "H1|STRATEGY": 0.96,
  "H4|STRATEGY": 0.97,
  "M15|TECHNICAL": 0.60,
  "H1|TECHNICAL": 0.65,
  "AGENTS|TECHNICAL": 0.55,
  "LIQUIDITY|M15": 0.50,
  "MACRO|POSITIONING": 0.45
});

function pairKey(a, b) {
  const x = String(a ?? "").toUpperCase();
  const y = String(b ?? "").toUpperCase();
  return x < y ? `${x}|${y}` : `${y}|${x}`;
}

/** Reads DEBIAS_QUORUM_MODE from env; defaults to "off" unless "record" or "on". */
export function debiasQuorumMode(env) {
  const v = String(env?.DEBIAS_QUORUM_MODE ?? "").trim().toLowerCase();
  return DEBIAS_QUORUM_MODES.includes(v) ? v : "off";
}

/**
 * Pure: discounts collinear witnesses voting in the same direction so overlapping
 * timeframe/indicator cards are not double-counted as independent votes.
 *
 * Returns `{ cards, factors, n_raw, n_eff, redundancy_ratio, echo_pairs }`.
 */
export function debiasWeights(cards, { correlations = DEFAULT_REDUNDANCY_MATRIX, minFactor = 0.25, leanThreshold = DEFAULT_LEAN_THRESHOLD } = {}) {
  const list = Array.isArray(cards) ? cards : [];
  const directional = list.filter((c) => c?.available && !c?.stale && isNum(c?.lean) && c?.quorum !== false && Math.abs(c.lean) >= leanThreshold && isNum(c?.weight) && c.weight > 0);
  const factors = {};
  const echoPairs = [];
  const seenPairs = new Set();

  let sumRaw = 0;
  let sumEff = 0;
  let sumEffSq = 0;

  for (const ci of directional) {
    const wi = ci.weight;
    const signI = ci.lean >= 0 ? 1 : -1;
    let redundancyLoad = 0;

    for (const cj of directional) {
      if (ci === cj || ci.key === cj.key) continue;
      const signJ = cj.lean >= 0 ? 1 : -1;
      if (signI !== signJ) continue;
      const pk = pairKey(ci.key, cj.key);
      const rho = Number(correlations?.[pk] ?? 0);
      if (!(rho > 0)) continue;
      const wj = cj.weight;
      redundancyLoad += rho * (wj / Math.max(wi, wj));
      if (rho >= 0.5 && !seenPairs.has(pk)) {
        seenPairs.add(pk);
        echoPairs.push({ pair: pk, rho: r4(rho), direction: signI > 0 ? "BULLISH" : "BEARISH" });
      }
    }

    const factor = r4(Math.max(minFactor, 1 / (1 + redundancyLoad)));
    const wEff = wi * factor;
    factors[String(ci.key)] = {
      raw_weight: r4(wi),
      factor,
      effective_weight: r4(wEff),
      redundancy_load: r4(redundancyLoad)
    };
    sumRaw += wi;
    sumEff += wEff;
    sumEffSq += wEff * wEff;
  }

  const debiasedCards = list.map((c) => {
    const f = factors[String(c?.key)];
    if (!f) return c;
    return { ...c, weight: f.effective_weight, debias_factor: f.factor };
  });

  const kishNeff = sumEffSq > 0 ? (sumEff * sumEff) / sumEffSq : 0;
  const redundancyRatio = sumRaw > 0 ? clamp(1 - sumEff / sumRaw, 0, 1) : 0;

  return {
    cards: debiasedCards,
    factors,
    n_raw: directional.length,
    n_eff: r4(kishNeff) ?? 0,
    redundancy_ratio: r4(redundancyRatio) ?? 0,
    echo_pairs: echoPairs.sort((a, b) => b.rho - a.rho || (a.pair < b.pair ? -1 : 1))
  };
}

/**
 * Pure: detects structural cognitive/statistical biases on the current decision cycle.
 * Returns an array of price-free `{ code, severity, detail }`.
 */
export function detectDecisionBiases({ cards = [], quorumRaw = null, quorumDebiased = null, quorumMin = 0.5, debiasStats = null, calibration = null, latencySec = null } = {}) {
  const flags = [];
  const stats = debiasStats ?? debiasWeights(cards);

  if ((stats.redundancy_ratio ?? 0) >= 0.30 || ((stats.n_raw ?? 0) >= 4 && (stats.n_eff ?? 0) < 2.2)) {
    flags.push({
      code: "echo_chamber_high",
      severity: "warn",
      detail: `Effective independent witnesses N_eff=${stats.n_eff} vs ${stats.n_raw} raw directional witnesses (${Math.round((stats.redundancy_ratio ?? 0) * 100)}% collinearity redundancy).`
    });
  }

  const entries = Object.entries(stats.factors || {});
  const totalEff = entries.reduce((s, [, f]) => s + (f.effective_weight ?? 0), 0);
  if (totalEff > 0) {
    let topKey = null, topShare = 0;
    for (const [k, f] of entries) {
      const share = (f.effective_weight ?? 0) / totalEff;
      if (share > topShare) { topShare = share; topKey = k; }
    }
    if (topShare > 0.45 && entries.length >= 2) {
      flags.push({
        code: "single_family_dominance",
        severity: "warn",
        detail: `${topKey} holds ${Math.round(topShare * 100)}% of effective directional weight after debiasing.`
      });
    }
  }

  if (isNum(calibration?.raw) && isNum(calibration?.shrunk) && (calibration.raw - calibration.shrunk) >= 0.15) {
    flags.push({
      code: "overconfident_model",
      severity: "critical",
      detail: `Raw model confidence ${Math.round(calibration.raw * 100)}% exceeds Empirical-Bayes shrunk probability ${Math.round(calibration.shrunk * 100)}% by ${Math.round((calibration.raw - calibration.shrunk) * 100)} pts.`
    });
  }

  if (isNum(latencySec) && latencySec > 120) {
    flags.push({
      code: "stale_latency_risk",
      severity: latencySec > 300 ? "critical" : "warn",
      detail: `Decision latency ${Math.round(latencySec)}s exceeds 120s adverse-selection threshold (DPG-1 study).`
    });
  }

  if (quorumRaw && quorumDebiased) {
    const thresholdRaw = isNum(quorumRaw.quorum_min) ? quorumRaw.quorum_min : quorumMin;
    const thresholdDeb = isNum(quorumDebiased.quorum_min) ? quorumDebiased.quorum_min : quorumMin;
    const rawMet = Math.max(quorumRaw.long_share ?? 0, quorumRaw.short_share ?? 0) > thresholdRaw;
    const debMet = Math.max(quorumDebiased.long_share ?? 0, quorumDebiased.short_share ?? 0) > thresholdDeb;
    if (quorumRaw.bias !== quorumDebiased.bias || rawMet !== debMet) {
      flags.push({
        code: "quorum_flip_on_debias",
        severity: "warn",
        detail: `Debiasing changes quorum from ${quorumRaw.bias} (met=${rawMet}) to ${quorumDebiased.bias} (met=${debMet}).`
      });
    }
  }

  return flags;
}

const slimQuorum = (q) => (q ? {
  score: q.score ?? null,
  bias: q.bias ?? null,
  long_share: q.long_share ?? null,
  short_share: q.short_share ?? null,
  neutral_share: q.neutral_share ?? null
} : null);

/** Pure: price-free decision.debias_audit stamp. */
export function debiasStamp({ mode = "off", stats = null, quorumRaw = null, quorumDebiased = null, biasFlags = [] } = {}) {
  return {
    version: DEBIAS_QUORUM_VERSION,
    mode,
    n_raw: stats?.n_raw ?? 0,
    n_eff: stats?.n_eff ?? 0,
    redundancy_ratio: stats?.redundancy_ratio ?? 0,
    echo_pairs: stats?.echo_pairs ?? [],
    factors: stats?.factors ?? {},
    quorum_raw: slimQuorum(quorumRaw),
    quorum_debiased: slimQuorum(quorumDebiased),
    bias_flags: Array.isArray(biasFlags) ? biasFlags : []
  };
}
