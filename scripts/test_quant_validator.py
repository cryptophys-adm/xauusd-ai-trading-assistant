import unittest
from scripts.quant_validator import (
    classifier_metrics,
    deflated_sharpe_ratio,
    evaluate_adr0021_gates,
    experiment_gate_report,
    held_out_trades,
    parameter_sensitivity_check,
    pbo_from_splits,
    purged_kfold_splits,
    sample_adequacy,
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


    def test_cli_report_oos_pf_from_held_out_trades_and_sensitivity_from_perturbations(self):
        # 10 winning in-sample trades, then 5 losing held-out trades (the #721 review, P2)
        trades = [{"net_r": 1.0, "close_ms": i} for i in range(10)] + [{"net_r": -1.0, "close_ms": 100 + i} for i in range(5)]
        exp = {"trades": trades, "stress_ladder": [{"summary": {"net_r": 5.0}}]}
        rep = experiment_gate_report(exp, oos_ratio=1 / 3)
        self.assertEqual(rep["oos_trades"], 5)
        self.assertEqual(rep["oos_profit_factor"], 0.0, "the held-out losers, not the whole series' PF")
        self.assertGreater(rep["metrics"]["profit_factor"], 1.2)
        self.assertFalse(rep["sensitivity_pass"], "no perturbations: fails closed, whatever the cost ladder says")
        self.assertEqual(rep["sensitivity_source"], "missing")
        self.assertTrue(rep["cost_stress_pass"])
        # an explicit split wins over the ratio
        marked = [dict(t, split="is") for t in trades[:10]] + [dict(t, split="oos") for t in trades[10:]]
        self.assertEqual(len(held_out_trades(marked, 0.9)), 5)
        # perturbations decide the gate: a collapse fails it, a stable set passes, with or without cost stress
        collapse = dict(exp, parameter_sensitivity={"base_expectancy": 0.4, "perturbed_expectancies": [0.35, -0.1]})
        stable = dict(exp, stress_ladder=[{"summary": {"net_r": -1.0}}], parameter_sensitivity={"base_expectancy": 0.4, "perturbed_expectancies": [0.35, 0.3]})
        self.assertFalse(experiment_gate_report(collapse)["sensitivity_pass"])
        self.assertTrue(experiment_gate_report(stable)["sensitivity_pass"])

    def test_experiment_gate_report_emits_dsr_bootstrap_and_optional_gates(self):
        # Healthy positive held-out series vs high-trial snooping penalty
        oos = [{"net_r": 0.55 if i % 4 != 0 else -1.15, "close_ms": 1000 + i} for i in range(180)]
        is_part = [{"net_r": 1.0, "close_ms": i} for i in range(180)]
        trades = is_part + oos
        rep1 = experiment_gate_report({"trades": trades, "n_trials": 1, "parameter_sensitivity": {"base_expectancy": 0.4, "perturbed_expectancies": [0.35, 0.3]}})
        rep200 = experiment_gate_report({"trades": trades, "n_trials": 200, "parameter_sensitivity": {"base_expectancy": 0.4, "perturbed_expectancies": [0.35, 0.3]}})
        self.assertEqual(rep1["n_trials"], 1)
        self.assertEqual(rep200["n_trials"], 200)
        self.assertGreater(rep1["oos_sharpe"], 0.0)
        self.assertGreater(rep1["deflated_sharpe"], rep200["deflated_sharpe"])
        self.assertGreater(rep1["bootstrap"]["ci_low"], 0.0)

        # Default ADR-0021 bounds stay unchanged and ignore opt-in gates when unset
        base_report = {
            "metrics": {"n_trades": 140, "profit_factor": 1.45, "net_r": 22.0},
            "min_mode_samples": 60,
            "oos_profit_factor": 1.45,
            "walk_forward": {"positive_windows": 4},
            "sensitivity_pass": True,
            "regime_no_severe_loss": True,
            "deflated_sharpe": 0.25,
            "bootstrap": {"ci_low": -0.05, "ci_high": 0.8},
        }
        self.assertEqual(evaluate_adr0021_gates(base_report, proposer_id="research-a")["verdict"], "PASS")
        strict = evaluate_adr0021_gates(
            base_report,
            proposer_id="research-a",
            bounds={"min_dsr": 0.9, "require_bootstrap_positive": True},
        )
        self.assertEqual(strict["verdict"], "FAIL")
        self.assertTrue(any("min_dsr failed" in r for r in strict["reasons"]))
        self.assertTrue(any("bootstrap_ci_low failed" in r for r in strict["reasons"]))

    def test_experiment_gate_report_emits_pbo_when_split_scores_provided_and_opt_in_max_pbo(self):
        trades = [{"net_r": 0.4, "close_ms": i} for i in range(40)]
        base = experiment_gate_report({"trades": trades})
        self.assertIsNone(base["pbo"])
        rep = experiment_gate_report({
            "trades": trades,
            "split_scores": {
                "is_scores_per_split": [[2.0, 1.0], [2.0, 1.0], [2.0, 1.0], [2.0, 1.0]],
                "oos_scores_per_split": [[-0.5, 1.2], [-0.4, 1.1], [-0.3, 1.0], [1.1, 0.2]],
            },
        })
        self.assertEqual(rep["pbo"], 0.75)

        good_report = {
            "metrics": {"n_trades": 140, "profit_factor": 1.45, "net_r": 22.0},
            "min_mode_samples": 60,
            "oos_profit_factor": 1.45,
            "walk_forward": {"positive_windows": 4},
            "sensitivity_pass": True,
            "regime_no_severe_loss": True,
            "pbo": rep["pbo"],
        }
        self.assertEqual(evaluate_adr0021_gates(good_report, proposer_id="research-a")["verdict"], "PASS")
        fail_pbo = evaluate_adr0021_gates(good_report, proposer_id="research-a", bounds={"max_pbo": 0.4})
        self.assertEqual(fail_pbo["verdict"], "FAIL")
        self.assertTrue(any("max_pbo failed" in r for r in fail_pbo["reasons"]))
        pass_pbo = evaluate_adr0021_gates({**good_report, "pbo": 0.2}, proposer_id="research-a", bounds={"max_pbo": 0.4})
        self.assertEqual(pass_pbo["verdict"], "PASS")

    def test_sample_adequacy_states_insufficient_n_without_changing_the_gates(self):
        self.assertEqual(sample_adequacy(140, 60)["verdict"], "adequate")
        self.assertEqual(sample_adequacy(140, 49)["verdict"], "insufficient_n")
        self.assertEqual(sample_adequacy(99, 60)["verdict"], "insufficient_n")
        trades = [{"net_r": 0.5 if i % 2 else -0.4, "close_ms": i, "open_ms": i} for i in range(20)]
        rep = experiment_gate_report({"trades": trades})
        self.assertEqual(rep["sample_adequacy"]["verdict"], "insufficient_n")
        out = evaluate_adr0021_gates(rep, proposer_id="research-a")
        self.assertEqual(out["sample_adequacy"]["n_trades"], 20)
        self.assertIn("deflated_sharpe", out)
        # A report built by hand (no sample_adequacy) keeps its earlier output keys.
        plain = evaluate_adr0021_gates({"metrics": {"n_trades": 1}}, proposer_id="research-a")
        self.assertNotIn("sample_adequacy", plain)


if __name__ == "__main__":
    unittest.main()
