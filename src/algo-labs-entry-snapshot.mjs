// Algo Labs entry snapshot (orchestrator 2026-12-11, after the evidence report: "Persist the AL entry snapshot ... Without
// this, none of the owner's cues can ever be measured"). Record only: no behaviour changes.
//
// The paper ledger kept only the OB cell, sd_confirmed, the MTF regime tag and boost_count at entry; veto_side and the 5m
// trend in meta_json.mgmt are overwritten on every bar step. This is the evaluation's reading at entry, stored once as
// meta_json.entry_snapshot and never rewritten (the bar steps spread the stored meta and change only mgmt):
//   validators   each of the seven: pass, boost, hard_block, caution, reason
//   veto_side    as the evaluation gave it at entry
//   mtf          regime tag, aligned, allowed, risk multiplier; the 15m and 1H swing direction and dealing-range
//                position (P/E/D as pd_pct, 0 to 100)
//   ob           the OB volume cell, divergence, sd_confirmed, rel_vol_ratio, formation and retest buy %, formation source
//   plan         net_rrr and risk_atr
//   amd          the AMD validator's reason, direction and caution
//   ahead        harmonic and chart-pattern targets ahead, a harmonic fit in the side's direction, an opposing PRZ
// Price-free: no level, only ratios, percentages, counts and labels.

export const ALGO_ENTRY_SNAPSHOT_SCHEMA = "cryptophys.algo-entry-snapshot.v1";

const num = (x) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null);
const bool = (x) => (typeof x === "boolean" ? x : null);
const str = (x, n = 80) => (typeof x === "string" && x ? x.slice(0, n) : null);
const side = (x) => (x === "BUY" || x === "SELL" ? x : null);

/** Pure: the price-free entry snapshot of one evaluation (evaluateAlgoLabs5m's result); null without one. */
export function algoEntrySnapshot(ev) {
  if (!ev || typeof ev !== "object") return null;
  const v = ev.validators && typeof ev.validators === "object" ? ev.validators : {};
  const validators = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, {
    pass: bool(x?.pass), boost: bool(x?.boost), hard_block: bool(x?.hard_block), caution: bool(x?.caution) ?? false, reason: str(x?.reason),
  }]));
  const h = v.harmonic ?? {};
  const cp = v.chart_pattern ?? {};
  return {
    schema: ALGO_ENTRY_SNAPSHOT_SCHEMA,
    validators,
    validators_all_pass: Object.keys(validators).length ? Object.values(validators).every((x) => x.pass === true) : null,
    boost_count: num(ev.boost_count),
    veto_side: side(ev.veto_side),
    mtf: {
      regime_tag: str(ev.mtf?.regime_tag),
      aligned: bool(ev.mtf?.aligned),
      allowed: bool(ev.mtf?.allowed),
      risk_multiplier: num(ev.mtf?.risk_multiplier),
      dir_15m: num(ev.htf?.dir_15m),
      dir_1h: num(ev.htf?.dir_1h),
      pd_15m: num(ev.htf?.pd_15m),
      pd_1h: num(ev.htf?.pd_1h),
    },
    ob: {
      pattern: str(ev.candidate_pattern),
      is_divergence: bool(ev.is_divergence),
      sd_confirmed: bool(ev.sd_confirmed),
      rel_vol_ratio: num(ev.rel_vol_ratio),
      formation_buy_pct: num(ev.formation_buy_pct),
      retest_buy_pct: num(ev.retest_buy_pct),
      formation_source: str(ev.formation_source, 24),
    },
    plan: { net_rrr: num(ev.plan?.net_rrr), risk_atr: num(ev.plan?.risk_atr) },
    amd: { reason: str(v.amd?.reason), direction: num(v.amd?.direction), caution: bool(v.amd?.caution) ?? false },
    ahead: {
      harmonic_targets: num(h.targets_ahead),
      harmonic_fit_in_dir: bool(h.fit_in_dir),
      opposing_prz: bool(h.opposing_exhaustion_or_prz),
      pattern_targets: num(cp.targets_ahead),
      pattern_confirmed_aligned: bool(cp.confirmed_aligned),
    },
  };
}
