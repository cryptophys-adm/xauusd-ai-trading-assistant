#!/usr/bin/env python3
"""Isolated Python Statistical Validator & ADR-0021 Code Gate (`xauusd#716` Q4).

Stdlib-only by design so deterministic statistical gates run in CI and offline environments without
external package side-effects or production Cloudflare/broker credentials.
"""
import argparse
import hashlib
import json
import math
import random
import statistics
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

RESEARCH_REPORT_SCHEMA = "cryptophys.research-report.v1"

ADR0021_DEFAULTS: Dict[str, Any] = {
    "min_sim_samples": 100,
    "min_sim_samples_per_mode": 50,
    "min_oos_pf": 1.2,
    "min_wf_windows_positive": 3,
    "wf_windows": 4,
    "sensitivity_pct": 20,
}

FORBIDDEN_KEYS = frozenset({
    "entry",
    "exit",
    "stop",
    "tp",
    "tp1",
    "tp2",
    "entry_price",
    "exit_price",
    "stop_loss",
    "take_profit",
    "lots",
    "volume",
    "balance",
    "equity",
    "account_number",
})


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _norm_ppf(p: float) -> float:
    """Acklam's rational approximation to standard normal inverse CDF for p in (0, 1)."""
    if p <= 0.0:
        return -10.0
    if p >= 1.0:
        return 10.0
    a = [-3.969683028665376e01, 2.209460984245205e02, -2.759285104469687e02,
         1.383577518672690e02, -3.066479806614716e01, 2.506628277459239e00]
    b = [-5.447609879822406e01, 1.615858368580409e02, -1.556989798598866e02,
         6.680131188771972e01, -1.328068155288572e01]
    c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e00,
         -2.549732539343734e00, 4.374664141464968e00, 2.938163982698783e00]
    d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e00,
         3.754408661907416e00]
    plow = 0.02425
    phigh = 1.0 - plow
    if p < plow:
        q = math.sqrt(-2.0 * math.log(p))
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
            (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
        )
    if p <= phigh:
        q = p - 0.5
        r = q * q
        return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (
            ((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0
        )
    q = math.sqrt(-2.0 * math.log(1.0 - p))
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
        (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
    )


def classifier_metrics(y_true: Sequence[int], y_prob: Sequence[float], n_bins: int = 10) -> Dict[str, Any]:
    """Tier 1 metrics (signal/classifier validity only, separated from strategy PnL)."""
    n = len(y_true)
    if n == 0 or len(y_prob) != n:
        raise ValueError("y_true and y_prob must be non-empty sequences of equal length")
    ys = [1 if int(y) > 0 else 0 for y in y_true]
    ps = [min(1.0, max(0.0, float(p))) for p in y_prob]
    base_rate = sum(ys) / n
    brier = sum((p - y) ** 2 for y, p in zip(ys, ps)) / n
    brier_ref = sum((base_rate - y) ** 2 for y in ys) / n
    brier_skill = 1.0 - (brier / brier_ref) if brier_ref > 0 else 0.0
    hit_rate = sum(1 for y, p in zip(ys, ps) if (p >= 0.5) == (y == 1)) / n

    # Exact ROC AUC via Mann-Whitney rank statistic
    pairs = sorted(zip(ps, ys), key=lambda x: x[0])
    pos_total = sum(ys)
    neg_total = n - pos_total
    if pos_total > 0 and neg_total > 0:
        rank_sum = 0.0
        i = 0
        while i < n:
            j = i + 1
            while j < n and pairs[j][0] == pairs[i][0]:
                j += 1
            avg_rank = (i + 1 + j) / 2.0
            pos_in_tie = sum(y for _, y in pairs[i:j])
            rank_sum += pos_in_tie * avg_rank
            i = j
        roc_auc = (rank_sum - pos_total * (pos_total + 1) / 2.0) / (pos_total * neg_total)
    else:
        roc_auc = 0.5

    # Expected Calibration Error (ECE)
    ece = 0.0
    for b in range(n_bins):
        lo, hi = b / n_bins, (b + 1) / n_bins
        idx = [k for k, p in enumerate(ps) if (p >= lo and (p < hi or (b == n_bins - 1 and p <= hi)))]
        if idx:
            avg_p = sum(ps[k] for k in idx) / len(idx)
            avg_y = sum(ys[k] for k in idx) / len(idx)
            ece += (len(idx) / n) * abs(avg_p - avg_y)

    return {
        "n": n,
        "base_rate": round(base_rate, 4),
        "brier": round(brier, 6),
        "brier_skill": round(brier_skill, 6),
        "roc_auc": round(roc_auc, 6),
        "hit_rate": round(hit_rate, 4),
        "ece": round(ece, 6),
    }


def _pf(rs: Sequence[float]) -> float:
    gw = sum(r for r in rs if r > 0)
    gl = sum(abs(r) for r in rs if r < 0)
    if gl > 0:
        return gw / gl
    return 999.0 if gw > 0 else 0.0


def strategy_metrics(
    r_values: Sequence[float],
    mfe_r: Optional[Sequence[float]] = None,
    mae_r: Optional[Sequence[float]] = None,
    regimes: Optional[Sequence[str]] = None,
    sessions: Optional[Sequence[str]] = None,
    periods_per_year: float = 252.0,
) -> Dict[str, Any]:
    """Tier 2 strategy profitability metrics in post-cost R multiples."""
    rs = [float(x) for x in r_values]
    n = len(rs)
    if n == 0:
        return {
            "n_trades": 0, "net_r": 0.0, "expectancy_r": 0.0, "win_rate": 0.0,
            "profit_factor": 0.0, "sharpe": 0.0, "sortino": 0.0, "calmar": 0.0,
            "max_dd_r": 0.0, "max_dd_duration": 0, "ulcer_index": 0.0, "cvar_95_r": 0.0,
            "mfe_mean_r": None, "mae_mean_r": None, "by_regime": {}, "by_session": {},
        }
    mean_r = sum(rs) / n
    wins = sum(1 for r in rs if r > 0)
    sd = statistics.stdev(rs) if n > 1 else 0.0
    downside_sq = [min(0.0, r) ** 2 for r in rs]
    down_dev = math.sqrt(sum(downside_sq) / n)
    sharpe = (mean_r / sd) * math.sqrt(periods_per_year) if sd > 0 else 0.0
    sortino = (mean_r / down_dev) * math.sqrt(periods_per_year) if down_dev > 0 else 0.0

    eq = 0.0
    peak = 0.0
    max_dd = 0.0
    cur_dur = 0
    max_dur = 0
    dds: List[float] = []
    for r in rs:
        eq += r
        if eq >= peak:
            peak = eq
            cur_dur = 0
        else:
            cur_dur += 1
            if cur_dur > max_dur:
                max_dur = cur_dur
        dd = peak - eq
        dds.append(dd)
        if dd > max_dd:
            max_dd = dd

    ulcer = math.sqrt(sum(d * d for d in dds) / n)
    calmar = (eq / max_dd) if max_dd > 0 else (999.0 if eq > 0 else 0.0)
    sorted_r = sorted(rs)
    tail_k = max(1, int(math.floor(0.05 * n)))
    cvar_95 = sum(sorted_r[:tail_k]) / tail_k

    def _slice_stats(labels: Optional[Sequence[str]]) -> Dict[str, Any]:
        if not labels or len(labels) != n:
            return {}
        buckets: Dict[str, List[float]] = {}
        for lbl, val in zip(labels, rs):
            buckets.setdefault(str(lbl), []).append(val)
        return {
            k: {
                "n": len(v),
                "net_r": round(sum(v), 4),
                "expectancy_r": round(sum(v) / len(v), 4),
                "profit_factor": round(_pf(v), 4),
            }
            for k, v in sorted(buckets.items())
        }

    return {
        "n_trades": n,
        "net_r": round(eq, 4),
        "expectancy_r": round(mean_r, 4),
        "win_rate": round(wins / n, 4),
        "profit_factor": round(_pf(rs), 4),
        "sharpe": round(sharpe, 4),
        "sortino": round(sortino, 4),
        "calmar": round(calmar, 4),
        "max_dd_r": round(max_dd, 4),
        "max_dd_duration": max_dur,
        "ulcer_index": round(ulcer, 4),
        "cvar_95_r": round(cvar_95, 4),
        "mfe_mean_r": round(sum(mfe_r) / len(mfe_r), 4) if mfe_r else None,
        "mae_mean_r": round(sum(mae_r) / len(mae_r), 4) if mae_r else None,
        "by_regime": _slice_stats(regimes),
        "by_session": _slice_stats(sessions),
    }


def walk_forward_windows(r_values: Sequence[float], n_windows: int = 4) -> Dict[str, Any]:
    rs = [float(x) for x in r_values]
    n = len(rs)
    if n < n_windows or n_windows < 1:
        return {"windows": [], "positive_windows": 0, "total_windows": n_windows}
    step = n // n_windows
    windows = []
    pos = 0
    for w in range(n_windows):
        start = w * step
        end = n if w == n_windows - 1 else (w + 1) * step
        chunk = rs[start:end]
        net = sum(chunk)
        pf = _pf(chunk)
        is_pos = net > 0 and pf >= 1.0
        if is_pos:
            pos += 1
        windows.append({"window": w + 1, "n": len(chunk), "net_r": round(net, 4), "profit_factor": round(pf, 4), "positive": is_pos})
    return {"windows": windows, "positive_windows": pos, "total_windows": n_windows}


def purged_kfold_splits(
    timestamps_ms: Sequence[int],
    n_splits: int = 5,
    purge_ms: int = 0,
    embargo_ms: int = 0,
) -> List[Tuple[List[int], List[int]]]:
    """Chronological Purged K-Fold indices with explicit purge + embargo exclusion around each test fold."""
    n = len(timestamps_ms)
    if n_splits < 2 or n < n_splits:
        raise ValueError("Require n >= n_splits >= 2")
    fold_sizes = [n // n_splits + (1 if i < n % n_splits else 0) for i in range(n_splits)]
    splits: List[Tuple[List[int], List[int]]] = []
    cur = 0
    for sz in fold_sizes:
        test_idx = list(range(cur, cur + sz))
        t_start = timestamps_ms[test_idx[0]]
        t_end = timestamps_ms[test_idx[-1]]
        train_idx = [
            i for i in range(n)
            if i < test_idx[0] and timestamps_ms[i] < t_start - purge_ms
            or i > test_idx[-1] and timestamps_ms[i] > t_end + embargo_ms
        ]
        splits.append((train_idx, test_idx))
        cur += sz
    return splits


def deflated_sharpe_ratio(
    sharpe: float,
    n_obs: int,
    n_trials: int = 1,
    skew: float = 0.0,
    kurt: float = 3.0,
) -> float:
    """Bailey & Lopez de Prado Deflated Sharpe Ratio probabilistic score in [0, 1]."""
    if n_obs < 3:
        return 0.0
    euler_gamma = 0.5772156649015329
    if n_trials <= 1:
        sr_bench = 0.0
    else:
        z1 = _norm_ppf(1.0 - 1.0 / n_trials)
        z2 = _norm_ppf(1.0 - 1.0 / (n_trials * math.e))
        sr_bench = (1.0 - euler_gamma) * z1 + euler_gamma * z2
    denom_inner = max(1e-6, 1.0 - skew * sharpe + ((kurt - 1.0) / 4.0) * (sharpe ** 2))
    stat = ((sharpe - sr_bench) * math.sqrt(n_obs - 1)) / math.sqrt(denom_inner)
    return round(_norm_cdf(stat), 6)


def pbo_from_splits(is_scores_per_split: Sequence[Sequence[float]], oos_scores_per_split: Sequence[Sequence[float]]) -> float:
    """Probability of Backtest Overfitting across K validation splits in [0, 1]."""
    if not is_scores_per_split or len(is_scores_per_split) != len(oos_scores_per_split):
        raise ValueError("IS and OOS split matrices must match in split count")
    overfit_count = 0
    for is_row, oos_row in zip(is_scores_per_split, oos_scores_per_split):
        best_cfg = max(range(len(is_row)), key=lambda i: is_row[i])
        oos_sorted = sorted(oos_row)
        median_oos = statistics.median(oos_sorted)
        if oos_row[best_cfg] < median_oos:
            overfit_count += 1
    return round(overfit_count / len(is_scores_per_split), 4)


def stationary_block_bootstrap(
    values: Sequence[float],
    block_mean: float = 5.0,
    n_boot: int = 1000,
    seed: int = 7,
    alpha: float = 0.05,
) -> Dict[str, Any]:
    """Politis-Romano stationary block bootstrap preserving serial dependence."""
    xs = [float(x) for x in values]
    n = len(xs)
    if n == 0:
        return {"mean": 0.0, "ci_low": 0.0, "ci_high": 0.0, "block_mean": block_mean, "n_boot": n_boot}
    p_restart = min(1.0, max(1e-6, 1.0 / max(1.0, block_mean)))
    rng = random.Random(seed)
    means: List[float] = []
    for _ in range(n_boot):
        sample_sum = 0.0
        idx = rng.randrange(n)
        for k in range(n):
            if k > 0:
                if rng.random() < p_restart:
                    idx = rng.randrange(n)
                else:
                    idx = (idx + 1) % n
            sample_sum += xs[idx]
        means.append(sample_sum / n)
    means.sort()
    lo_idx = max(0, int(math.floor((alpha / 2.0) * n_boot)))
    hi_idx = min(n_boot - 1, int(math.floor((1.0 - alpha / 2.0) * n_boot)))
    return {
        "mean": round(sum(xs) / n, 4),
        "ci_low": round(means[lo_idx], 4),
        "ci_high": round(means[hi_idx], 4),
        "block_mean": block_mean,
        "n_boot": n_boot,
    }


def parameter_sensitivity_check(
    base_expectancy: float,
    perturbed_expectancies: Sequence[float],
    min_ratio: float = 0.5,
) -> bool:
    """Checks +/-sensitivity_pct parameter stability without cliff-edge collapse."""
    if not perturbed_expectancies or base_expectancy <= 0:
        return False
    floor = base_expectancy * min_ratio
    return all(x > 0 and x >= floor for x in perturbed_expectancies)


def has_forbidden_keys(obj: Any) -> List[str]:
    found: List[str] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            if str(k) in FORBIDDEN_KEYS:
                found.append(str(k))
            found.extend(has_forbidden_keys(v))
    elif isinstance(obj, list):
        for item in obj:
            found.extend(has_forbidden_keys(item))
    return sorted(set(found))


def evaluate_adr0021_gates(
    report: Dict[str, Any],
    proposer_id: str,
    validator_id: str = "cryptophys-code-validator",
    bounds: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Deterministic ADR-0021 code validator (`no AI approves what it proposed`, zero LLM calls)."""
    b = {**ADR0021_DEFAULTS, **(bounds or {})}
    reasons: List[str] = []

    separation_ok = bool(proposer_id) and proposer_id != validator_id
    if not separation_ok:
        reasons.append("independence_violation: proposer_id cannot equal validator_id")

    model_calls = int(report.get("model_calls_in_validator", 0) or 0)
    zero_models_ok = model_calls == 0
    if not zero_models_ok:
        reasons.append("ai_call_violation: validator must execute zero model calls")

    metrics = report.get("metrics") or {}
    n_trades = int(metrics.get("n_trades", 0) or 0)
    min_mode_n = int(report.get("min_mode_samples", 0) or 0)
    oos_pf = float(report.get("oos_profit_factor", metrics.get("profit_factor", 0.0)) or 0.0)
    wf_pos = int((report.get("walk_forward") or {}).get("positive_windows", 0) or 0)
    sens_ok = bool(report.get("sensitivity_pass", False))
    regime_ok = bool(report.get("regime_no_severe_loss", True))
    forbidden = has_forbidden_keys(report.get("export_payload") or {})

    if n_trades < b["min_sim_samples"]:
        reasons.append(f"min_sim_samples failed: {n_trades} < {b['min_sim_samples']}")
    if min_mode_n < b["min_sim_samples_per_mode"]:
        reasons.append(f"min_sim_samples_per_mode failed: {min_mode_n} < {b['min_sim_samples_per_mode']}")
    if oos_pf < b["min_oos_pf"]:
        reasons.append(f"min_oos_pf failed: {oos_pf} < {b['min_oos_pf']}")
    if wf_pos < b["min_wf_windows_positive"]:
        reasons.append(f"min_wf_windows_positive failed: {wf_pos} < {b['min_wf_windows_positive']}")
    if not sens_ok:
        reasons.append(f"sensitivity_{b['sensitivity_pct']}pct failed")
    if not regime_ok:
        reasons.append("regime_stability failed")
    if forbidden:
        reasons.append(f"forbidden_keys_present: {','.join(forbidden)}")
    if b.get("min_dsr") is not None:
        dsr_val = report.get("deflated_sharpe")
        if dsr_val is None or float(dsr_val) < float(b["min_dsr"]):
            reasons.append(f"min_dsr failed: {dsr_val} < {b['min_dsr']}")
    if bool(b.get("require_bootstrap_positive", False)):
        ci_low = (report.get("bootstrap") or {}).get("ci_low")
        if ci_low is None or not math.isfinite(float(ci_low)) or float(ci_low) <= 0.0:
            reasons.append(f"bootstrap_ci_low failed: {ci_low} <= 0")
    if b.get("max_pbo") is not None:
        pbo_val = report.get("pbo")
        if pbo_val is None or not math.isfinite(float(pbo_val)) or float(pbo_val) > float(b["max_pbo"]):
            reasons.append(f"max_pbo failed: {pbo_val} > {b['max_pbo']}")

    verdict = "PASS" if not reasons else "FAIL"
    out = {
        "schema": RESEARCH_REPORT_SCHEMA,
        "verdict": verdict,
        "reasons": reasons,
        "proposer_id": proposer_id,
        "validator_id": validator_id,
        "model_calls": model_calls,
        "gates": b,
        "metrics": metrics,
    }
    if report.get("sample_adequacy") is not None:
        out["sample_adequacy"] = report["sample_adequacy"]
    for key in ("deflated_sharpe", "pbo", "oos_trades", "n_trials"):
        if key in report and "sample_adequacy" in report:
            out[key] = report[key]
    digest =hashlib.sha256(json.dumps(out, sort_keys=True).encode("utf-8")).hexdigest()
    out["output_sha256"] = digest
    return out


def held_out_trades(trades: Sequence[Dict[str, Any]], oos_ratio: float = 0.4) -> List[Dict[str, Any]]:
    """The out-of-sample trades: those marked `split: "oos"` when any trade carries a split, else the chronologically
    last `oos_ratio` of them (by close time, then open time, then the given order). Never the whole series."""
    marked = [t for t in trades if "split" in t]
    if marked:
        return [t for t in trades if str(t.get("split")).lower() == "oos"]
    ordered = sorted(enumerate(trades), key=lambda it: (float(it[1].get("close_ms") or it[1].get("open_ms") or 0), it[0]))
    n = len(ordered)
    k = int(math.ceil(n * max(0.0, min(1.0, oos_ratio)))) if n else 0
    return [t for _, t in ordered[n - k:]] if k else []


def experiment_gate_report(exp: Dict[str, Any], oos_ratio: float = 0.4) -> Dict[str, Any]:
    """The gate inputs from a `cryptophys.quant-experiment.v1` artifact (the #721 review, P2).
    - `oos_profit_factor` is the profit factor of the held-out trades only (`held_out_trades`), not of the whole series.
    - `sensitivity_pass` comes from the artifact's parameter perturbations (`parameter_sensitivity`:
      {base_expectancy, perturbed_expectancies}, the ADR-0021 +/-sensitivity_pct criterion); without them it fails
      closed. The cost-stress ladder is reported beside it as `cost_stress_pass`, never as the sensitivity gate."""
    trades = exp.get("trades") or []
    r_vals = [float(t["net_r"]) for t in trades]
    regimes = [str(t.get("regime", "unknown")) for t in trades]
    sessions = [str(t.get("session", "unknown")) for t in trades]
    mode_counts: Dict[str, int] = {}
    for t in trades:
        m = str(t.get("mode", "intraday"))
        mode_counts[m] = mode_counts.get(m, 0) + 1
    strat = strategy_metrics(r_vals, regimes=regimes, sessions=sessions)
    wf = walk_forward_windows(r_vals, n_windows=ADR0021_DEFAULTS["wf_windows"])
    oos = held_out_trades(trades, oos_ratio)
    oos_r = [float(t["net_r"]) for t in oos]
    oos_strat = strategy_metrics(oos_r)
    oos_sharpe = float(oos_strat["sharpe"])
    n_trials = max(1, int(exp.get("n_trials") or (exp.get("meta") or {}).get("n_trials") or 1))
    bootstrap_seed = int(exp.get("bootstrap_seed", 7))
    dsr = deflated_sharpe_ratio(oos_sharpe, n_obs=len(oos_r), n_trials=n_trials) if len(oos_r) >= 3 else 0.0
    boot = stationary_block_bootstrap(oos_r, seed=bootstrap_seed, n_boot=500)
    split_scores = exp.get("split_scores") or (exp.get("meta") or {}).get("split_scores") or {}
    is_splits = split_scores.get("is_scores_per_split") or []
    oos_splits = split_scores.get("oos_scores_per_split") or []
    pbo = pbo_from_splits(is_splits, oos_splits) if (is_splits and oos_splits and len(is_splits) == len(oos_splits)) else None
    sens = exp.get("parameter_sensitivity") or {}
    perturbed = [float(x) for x in (sens.get("perturbed_expectancies") or [])]
    sensitivity_pass = parameter_sensitivity_check(float(sens.get("base_expectancy") or 0.0), perturbed) if perturbed else False
    ladder = exp.get("stress_ladder") or []
    return {
        "metrics": strat,
        "min_mode_samples": min(mode_counts.values()) if mode_counts else 0,
        "oos_profit_factor": _pf(oos_r) if oos_r else 0.0,
        "oos_trades": len(oos_r),
        "oos_sharpe": round(oos_sharpe, 4),
        "n_trials": n_trials,
        "deflated_sharpe": dsr,
        "pbo": pbo,
        "bootstrap": boot,
        "walk_forward": wf,
        "sensitivity_pass": sensitivity_pass,
        "sensitivity_source": "parameter_perturbation" if perturbed else "missing",
        "cost_stress_pass": bool(ladder) and ladder[-1]["summary"]["net_r"] > 0,
        "regime_no_severe_loss": all(v["net_r"] > -5.0 for v in strat["by_regime"].values()),
        "sample_adequacy": sample_adequacy(len(r_vals), len(oos_r)),
    }


def sample_adequacy(n_trades: int, n_oos: int, bounds: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Whether the sample can decide anything at all, stated beside the gates (the AMD structure study): below
    `min_sim_samples` trades, or `min_sim_samples_per_mode` held-out trades, the verdict is `insufficient_n` whatever the
    statistics say. Informational: the ADR-0021 gates are unchanged and already fail on the same counts."""
    b = {**ADR0021_DEFAULTS, **(bounds or {})}
    enough = n_trades >= b["min_sim_samples"] and n_oos >= b["min_sim_samples_per_mode"]
    return {
        "n_trades": n_trades,
        "n_oos": n_oos,
        "min_trades": b["min_sim_samples"],
        "min_oos": b["min_sim_samples_per_mode"],
        "verdict": "adequate" if enough else "insufficient_n",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Validate cryptophys.quant-experiment.v1 against ADR-0021 gates")
    parser.add_argument("--experiment", required=True, help="Path to quant-replay-cli JSON output")
    parser.add_argument("--proposer", default="research-hypotheses", help="Proposer identity")
    parser.add_argument("--oos-ratio", type=float, default=0.4, help="Held-out share when trades carry no split")
    parser.add_argument("--min-dsr", type=float, default=None, help="Optional opt-in minimum Deflated Sharpe Ratio")
    parser.add_argument("--max-pbo", type=float, default=None, help="Optional opt-in maximum PBO threshold")
    parser.add_argument("--require-bootstrap-positive", action="store_true", help="Optional opt-in bootstrap CI > 0 gate")
    args = parser.parse_args()
    with open(args.experiment, "r", encoding="utf-8") as fh:
        exp = json.load(fh)
    extra_bounds: Dict[str, Any] = {}
    if args.min_dsr is not None:
        extra_bounds["min_dsr"] = args.min_dsr
    if args.max_pbo is not None:
        extra_bounds["max_pbo"] = args.max_pbo
    if args.require_bootstrap_positive:
        extra_bounds["require_bootstrap_positive"] = True
    verdict = evaluate_adr0021_gates(
        experiment_gate_report(exp, oos_ratio=args.oos_ratio),
        proposer_id=args.proposer,
        bounds=extra_bounds or None,
    )
    print(json.dumps(verdict, indent=2))
