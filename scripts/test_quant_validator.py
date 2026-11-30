import unittest
from scripts.quant_validator import (
    classifier_metrics,
    deflated_sharpe_ratio,
    evaluate_adr0021_gates,
    parameter_sensitivity_check,
    pbo_from_splits,
    purged_kfold_splits,
    stationary_block_bootstrap,
    strategy_metrics,
    walk_forward_windows,
)


class QuantValidatorTests(unittest.TestCase):
    def test_classifier_metrics_separated_from_pnl(self):
        y = [1, 1, 0, 0, 1, 0, 1, 0]
        p = [0.85, 0.75, 0.25, 0.15, 0.70, 0.30, 0.90, 0.20]
        m = classifier_metrics(y, p)
        self.assertEqual(m["n"], 8)
        self.assertGreater(m["roc_auc"], 0.95)
        self.assertGreater(m["brier_skill"], 0.5)
        self.assertEqual(m["hit_rate"], 1.0)

    def test_strategy_metrics_and_walk_forward(self):
        r = [1.5, -0.8, 1.2, 1.8, -0.9, 1.1, 2.0, -0.7, 1.3, 1.4, -0.6, 1.6]
        sm = strategy_metrics(r, regimes=["trend"] * 6 + ["range"] * 6, sessions=["london"] * 12)
        self.assertEqual(sm["n_trades"], 12)
        self.assertGreater(sm["profit_factor"], 2.0)
        self.assertGreater(sm["sharpe"], 0.0)
        self.assertGreater(sm["max_dd_r"], 0.0)
        self.assertLess(sm["cvar_95_r"], 0.0)
        wf = walk_forward_windows(r, n_windows=4)
        self.assertEqual(wf["positive_windows"], 4)

    def test_purged_kfold_removes_overlap_and_embargo(self):
        ts = [i * 3_600_000 for i in range(20)]
        splits = purged_kfold_splits(ts, n_splits=4, purge_ms=7_200_000, embargo_ms=3_600_000)
        for train_idx, test_idx in splits:
            t_start = ts[test_idx[0]]
            t_end = ts[test_idx[-1]]
            for ti in train_idx:
                self.assertTrue(ts[ti] < t_start - 7_200_000 or ts[ti] > t_end + 3_600_000)

    def test_dsr_pbo_bootstrap_and_sensitivity(self):
        dsr_1 = deflated_sharpe_ratio(1.5, n_obs=120, n_trials=1)
        dsr_50 = deflated_sharpe_ratio(1.5, n_obs=120, n_trials=50)
        self.assertGreater(dsr_1, dsr_50)

        pbo = pbo_from_splits([[2.0, 1.0], [2.0, 1.0]], [[0.2, 1.5], [1.6, 0.4]])
        self.assertEqual(pbo, 0.5)

        b1 = stationary_block_bootstrap([1.0, -0.5, 1.2, 0.8, -0.3, 1.4], seed=7, n_boot=300)
        b2 = stationary_block_bootstrap([1.0, -0.5, 1.2, 0.8, -0.3, 1.4], seed=7, n_boot=300)
        self.assertEqual(b1, b2)
        self.assertLess(b1["ci_low"], b1["ci_high"])
        self.assertTrue(parameter_sensitivity_check(0.5, [0.35, 0.40]))
        self.assertFalse(parameter_sensitivity_check(0.5, [0.10, 0.40]))

    def test_adr0021_gates_enforce_independence_zero_ai_and_forbidden_keys(self):
        passing_report = {
            "metrics": {"n_trades": 140, "profit_factor": 1.45, "net_r": 22.0},
            "min_mode_samples": 60,
            "oos_profit_factor": 1.45,
            "walk_forward": {"positive_windows": 4},
            "sensitivity_pass": True,
            "regime_no_severe_loss": True,
            "model_calls_in_validator": 0,
            "export_payload": {"schema": "ok", "net_r": 22.0},
        }
        ok = evaluate_adr0021_gates(passing_report, proposer_id="proposer-agent")
        self.assertEqual(ok["verdict"], "PASS")
        self.assertEqual(ok["reasons"], [])

        same_agent = evaluate_adr0021_gates(passing_report, proposer_id="cryptophys-code-validator")
        self.assertEqual(same_agent["verdict"], "FAIL")

        ai_used = evaluate_adr0021_gates({**passing_report, "model_calls_in_validator": 1}, proposer_id="proposer-agent")
        self.assertEqual(ai_used["verdict"], "FAIL")

        leaked_price = evaluate_adr0021_gates(
            {**passing_report, "export_payload": {"entry_price": 2650.0}},
            proposer_id="proposer-agent",
        )
        self.assertEqual(leaked_price["verdict"], "FAIL")


if __name__ == "__main__":
    unittest.main()
