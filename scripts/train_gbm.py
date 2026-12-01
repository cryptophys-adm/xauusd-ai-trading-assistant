#!/usr/bin/env python3
"""The decision model's training (docs/RFC_CUSTOM_MODEL.md step 3; owner 2026-11-13: "1-3").

Reads the labeled rows of the custom model's dataset (src/model-dataset.mjs, fetched by
scripts/fetch-dataset.mjs into a file outside the repository) and trains one LightGBM classifier per
label set and side: does price reach the target before the stop from this decision's close?

  - Features known before the council answers only (never the decision's stance, bias, confidence or
    plan), present in at least 20 % of the rows; a missing value stays missing (LightGBM's own handling).
    A one-hot key (session_*, mode_*, regime_*, w_<witness>_state_*, w_<witness>_phase_*) reads 0 where
    its group is present and it is not (MA1; src/model-gbm.mjs withOneHotZeros, mirrored exactly).
  - Walk-forward check: trained on the oldest 70 % of the decisive rows, judged on the newest 30 %
    (Brier score against the training base rate and against the test period's own, AUC, the mean R of
    the rows it would pick); training rows whose label window (4 h tight, 12 h wide) reaches the test
    period are purged from the check (MA1). Then trained on all.
  - The trees are written as compact JSON that the AI Worker evaluates itself (src/model-gbm.mjs); the
    script checks that its own evaluation of that JSON equals LightGBM's on every row before it writes.

The repository is public (RFC section 2): this script prints aggregate scores only, never a row, a
feature value or a tree. Deterministic: fixed seeds, LightGBM's deterministic mode.
"""
import argparse
import hashlib
import json
import math
import re
import sys
from datetime import datetime, timezone

try:
    import lightgbm as lgb
except ImportError:
    lgb = None

try:
    import numpy as np
except ImportError:
    np = None

VERSION = "cryptophys.model-gbm.v1"
DECISION_OUTPUTS = re.compile(r"^(stance|bias|confidence|plan_)")
LABEL_SETS = ("tight", "wide")
SIDES = ("long", "short")
RULES = {"min_rows": 150, "min_test": 40, "train_share": 0.7, "feature_presence": 0.2, "purge_hours": {"tight": 4, "wide": 12}, "embargo_hours": {"tight": 1, "wide": 2}}
ONE_HOT = re.compile(r"^(session|mode|regime)_|^(w_[a-z0-9]+(?:_[a-z0-9]+)*?_(?:state|phase))_")
PARAMS = {
    "objective": "binary", "num_leaves": 7, "learning_rate": 0.05, "min_data_in_leaf": 20,
    "feature_fraction": 0.8, "bagging_fraction": 0.8, "bagging_freq": 1, "lambda_l2": 1.0,
    "seed": 7, "deterministic": True, "force_row_wise": True, "num_threads": 1, "verbose": -1,
}
ROUNDS = 150
MISSING = {"None": 0, "Zero": 1, "NaN": 2}


def num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def label(row, label_set, side):
    """(y, r) of a decisive row for one label set and side, or None."""
    if label_set == "tight":
        outcome, r = row.get(f"{side}_outcome"), row.get(f"{side}_r")
    else:
        lab = ((row.get("wide") or {}).get(side)) or {}
        outcome, r = lab.get("outcome"), lab.get("r")
    if outcome not in ("target", "stop"):
        return None
    y = 1 if outcome == "target" else 0
    return y, (r if num(r) else (1.5 if y else -1.0))


def one_hot_group(key):
    m = ONE_HOT.match(str(key))
    return (m.group(1) or m.group(2)) if m else None


def with_one_hot_zeros(features, keys):
    """src/model-gbm.mjs withOneHotZeros: a missing one-hot key of a present group reads 0."""
    f = features if isinstance(features, dict) else {}
    groups = {g for k, v in f.items() if num(v) and (g := one_hot_group(k))}
    if not groups:
        return f
    out = None
    for k in keys:
        if num(f.get(k)):
            continue
        g = one_hot_group(k)
        if g and g in groups:
            if out is None:
                out = dict(f)
            out[k] = 0
    return f if out is None else out


def select_features(rows):
    one_hot = sorted({k for row in rows for k in (row.get("features") or {}) if one_hot_group(k) and not DECISION_OUTPUTS.match(k)})
    filled = [with_one_hot_zeros(row.get("features"), one_hot) for row in rows]
    count = {}
    for f in filled:
        for k, v in f.items():
            if num(v) and not DECISION_OUTPUTS.match(k):
                count[k] = count.get(k, 0) + 1
    keys = sorted(k for k, n in count.items() if n >= RULES["feature_presence"] * len(rows))
    out = []
    for k in keys:
        vals = {f[k] for f in filled if num(f.get(k))}
        if len(vals) > 1:
            out.append(k)
    return out


def matrix(rows, features):
    filled = [with_one_hot_zeros(row.get("features"), features) for row in rows]
    return np.array([[float(f[k]) if num(f.get(k)) else np.nan for k in features] for f in filled], dtype=np.float64)


def close_ms(row):
    try:
        return datetime.fromisoformat(str(row.get("bar_close")).replace("Z", "+00:00")).timestamp() * 1000
    except ValueError:
        return None


def compact(node):
    """LightGBM's dumped tree as nested lists: a leaf is its value, a split [feature, threshold, default_left, missing, left, right]."""
    if "leaf_value" in node:
        return node["leaf_value"]
    if node.get("decision_type") != "<=":
        raise ValueError("only numerical splits are expected")
    return [node["split_feature"], node["threshold"], 1 if node["default_left"] else 0, MISSING[node["missing_type"]], compact(node["left_child"]), compact(node["right_child"])]


def walk(node, x):
    """The Worker's evaluation of one compact tree (src/model-gbm.mjs), mirrored to check the export."""
    while isinstance(node, list):
        f, t, default_left, missing, left, right = node
        v = x[f]
        if math.isnan(v) and missing != 2:
            v = 0.0
        if (missing == 1 and v == 0.0) or (missing == 2 and math.isnan(v)):
            node = left if default_left else right
        else:
            node = left if v <= t else right
    return node


def raw_score(trees, x):
    return sum(walk(t, x) for t in trees)


def sigmoid(z):
    return 1 / (1 + math.exp(-z)) if z >= 0 else math.exp(z) / (1 + math.exp(z))


def auc(ps, ys):
    pos = [p for p, y in zip(ps, ys) if y]
    neg = [p for p, y in zip(ps, ys) if not y]
    if not pos or not neg:
        return None
    s = sum(1.0 if a > b else 0.5 if a == b else 0.0 for a in pos for b in neg)
    return round(s / (len(pos) * len(neg)), 4)


def fit(x, y):
    return lgb.train(PARAMS, lgb.Dataset(x, label=y, free_raw_data=False), num_boost_round=ROUNDS)


def expected_calibration_error(probs, ys, n_bins=10):
    """Weighted absolute calibration gap across `n_bins` probability buckets (#728)."""
    pairs = [(float(p), int(y)) for p, y in zip(probs, ys) if num(p)]
    if not pairs or n_bins < 1:
        return None
    n = len(pairs)
    ece = 0.0
    for b in range(n_bins):
        lo, hi = b / n_bins, (b + 1) / n_bins
        bucket = [(p, y) for p, y in pairs if (lo <= p <= hi if b == n_bins - 1 else lo <= p < hi)]
        if not bucket:
            continue
        acc = sum(y for _, y in bucket) / len(bucket)
        conf = sum(p for p, _ in bucket) / len(bucket)
        ece += (len(bucket) / n) * abs(acc - conf)
    return round(ece, 4)


def judge(booster, x, y, r, base):
    ps = booster.predict(x)
    brier = float(np.mean((ps - y) ** 2))
    brier_base = float(np.mean((base - y) ** 2))
    hit = float(np.mean(y))
    brier_test = float(np.mean((hit - y) ** 2))
    picked = ps >= 0.5
    return {
        "n": int(len(y)), "hit_rate": round(float(np.mean(y)), 4), "brier": round(brier, 4), "brier_base": round(brier_base, 4),
        "skill": round(1 - brier / brier_base, 4) if brier_base > 0 else None,
        "brier_test_base": round(brier_test, 4), "skill_test_base": round(1 - brier / brier_test, 4) if brier_test > 0 else None,
        "auc": auc(list(ps), list(y)), "ece": expected_calibration_error(list(ps), list(y)),
        "picked": int(picked.sum()), "picked_mean_r": round(float(np.mean(r[picked])), 4) if picked.any() else None,
        "all_mean_r": round(float(np.mean(r)), 4),
    }


def validate_no_decision_leakage(features):
    """Raises ValueError if any selected feature leaks post-council decision outputs."""
    leaked = [k for k in features if DECISION_OUTPUTS.match(str(k))]
    if leaked:
        raise ValueError(f"decision output features leaked: {leaked}")
    return True


LABEL_FIELDS = ("long_outcome", "long_r", "short_outcome", "short_r", "wide")


def dataset_sha256(rows):
    """Order-invariant SHA-256 digest over `(bar_close, sorted features, labels)` rows for experiment provenance. The
    label fields `label()` reads (the tight outcomes and R, the wide set) are part of it, so a corrected outcome or R
    changes the digest even when the features do not (the #725 review, P2)."""
    canonical = sorted(
        json.dumps(
            {
                "bar_close": row.get("bar_close"),
                "features": dict(sorted((row.get("features") or {}).items())),
                "labels": {k: row.get(k) for k in LABEL_FIELDS},
            },
            sort_keys=True,
            separators=(",", ":"),
        )
        for row in rows
    )
    return hashlib.sha256("\n".join(canonical).encode("utf-8")).hexdigest()


def purged_split_indices(timestamps_ms, train_share=0.7, purge_ms=0, embargo_ms=0):
    """Returns `(train_indices, test_indices, purged_count)` enforcing strict purge before test start and optional post-test embargo."""
    n = len(timestamps_ms)
    cut = int(n * train_share)
    if n == 0 or cut <= 0 or cut >= n:
        return [], list(range(cut, n)), 0
    test_start = timestamps_ms[cut]
    test_end = timestamps_ms[-1]
    if test_start is None:
        return list(range(cut)), list(range(cut, n)), 0
    train_idx = [
        i for i in range(cut)
        if not ((timestamps_ms[i] or 0) > test_start - purge_ms and (timestamps_ms[i] or 0) <= (test_end or test_start) + embargo_ms)
    ]
    return train_idx, list(range(cut, n)), cut - len(train_idx)


def purged_kfold_indices(timestamps_ms, n_splits=5, purge_ms=0, embargo_ms=0):
    """Returns `[(train_idx, test_idx), ...]` enforcing both pre-test purge and post-test embargo (#728)."""
    n = len(timestamps_ms)
    if n_splits < 2 or n < n_splits:
        raise ValueError("Require n >= n_splits >= 2")
    fold_sizes = [n // n_splits + (1 if i < n % n_splits else 0) for i in range(n_splits)]
    splits = []
    cur = 0
    for sz in fold_sizes:
        test_idx = list(range(cur, cur + sz))
        t_start = timestamps_ms[test_idx[0]]
        t_end = timestamps_ms[test_idx[-1]]
        train_idx = [
            i for i in range(n)
            if (i < test_idx[0] and (timestamps_ms[i] or 0) < (t_start or 0) - purge_ms)
            or (i > test_idx[-1] and (timestamps_ms[i] or 0) > (t_end or 0) + embargo_ms)
        ]
        splits.append((train_idx, test_idx))
        cur += sz
    return splits


def train(rows, now):
    if lgb is None or np is None:
        raise RuntimeError("lightgbm and numpy are required for train()")
    rows = sorted(rows, key=lambda row: row.get("bar_close") or "")
    features = select_features(rows)
    validate_no_decision_leakage(features)
    data_hash = dataset_sha256(rows)
    models, checks = {}, {}
    for label_set in LABEL_SETS:
        for side in SIDES:
            mid = f"{label_set}_{side}"
            data = [(row, lab) for row in rows if (lab := label(row, label_set, side))]
            cut = int(len(data) * RULES["train_share"])
            if len(data) < RULES["min_rows"] or len(data) - cut < RULES["min_test"] or not features:
                checks[mid] = {"status": "not_enough_rows", "rows": len(data), "needed": RULES["min_rows"]}
                continue
            x = matrix([row for row, _ in data], features)
            y = np.array([lab[0] for _, lab in data], dtype=np.float64)
            r = np.array([lab[1] for _, lab in data], dtype=np.float64)
            # MA1 purge + post-test embargo (#728): exclude rows overlapping test horizon or post-test embargo window.
            purge = RULES["purge_hours"][label_set] * 3_600_000
            embargo = RULES["embargo_hours"][label_set] * 3_600_000
            timestamps = [close_ms(row) for row, _ in data]
            train_idx, test_idx, purged_count = purged_split_indices(timestamps, RULES["train_share"], purge_ms=purge, embargo_ms=embargo)
            if len(train_idx) < RULES["min_test"]:
                checks[mid] = {"status": "not_enough_rows", "rows": len(data), "needed": RULES["min_rows"]}
                continue
            base_train = float(np.clip(np.mean(y[train_idx]), 0.01, 0.99))
            check = judge(fit(x[train_idx], y[train_idx]), x[test_idx], y[test_idx], r[test_idx], base_train)
            checks[mid] = {"status": "ok", "train": len(train_idx), "purged": purged_count, **check}
            booster = fit(x, y)
            trees = [compact(t["tree_structure"]) for t in booster.dump_model()["tree_info"]]
            # The export must score exactly as LightGBM does, or nothing is written.
            ours = np.array([sigmoid(raw_score(trees, row)) for row in x])
            if not np.allclose(ours, booster.predict(x), atol=1e-9):
                raise SystemExit(f"{mid}: the compact trees do not reproduce LightGBM's predictions")
            gain = booster.feature_importance(importance_type="gain")
            top = sorted(((features[i], round(float(g), 3)) for i, g in enumerate(gain) if g > 0), key=lambda t: -t[1])[:12]
            models[mid] = {"base_rate": round(float(np.clip(np.mean(y), 0.01, 0.99)), 4), "n": int(len(y)), "trees": trees, "top_features": [{"feature": f, "gain": g} for f, g in top]}
    return {
        "version": VERSION, "model_id": f"gbm@{now.strftime('%Y-%m-%dT%H:%M')}Z", "trained_at": now.isoformat().replace("+00:00", "Z"),
        "dataset_sha256": data_hash,
        "rows": len(rows), "features": features, "params": {**PARAMS, "rounds": ROUNDS}, "rules": RULES,
        "models": models, "checks": checks, "status": "ok" if models else "not_enough_rows",
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--output", required=True)
    args = ap.parse_args()
    with open(args.input, encoding="utf-8") as fh:
        rows = json.load(fh)
    model = train(rows, datetime.now(timezone.utc))
    with open(args.output, "w", encoding="utf-8") as fh:
        json.dump(model, fh, separators=(",", ":"))
    # Aggregate scores only (a public log).
    print(json.dumps({"model_id": model["model_id"], "rows": model["rows"], "features": len(model["features"]), "status": model["status"],
                      "checks": {k: {kk: v.get(kk) for kk in ("status", "n", "purged", "skill", "skill_test_base", "auc", "picked", "picked_mean_r", "all_mean_r")} for k, v in model["checks"].items()}}))
    return 0 if model["status"] == "ok" else 3


if __name__ == "__main__":
    sys.exit(main())
