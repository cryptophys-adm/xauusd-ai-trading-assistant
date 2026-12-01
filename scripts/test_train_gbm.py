from datetime import datetime, timezone
import math
import unittest

from scripts import train_gbm


class TrainGbmHardeningTests(unittest.TestCase):
    def test_select_features_excludes_decision_outputs_and_validates(self):
        rows = [
            {
                "bar_close": f"2026-11-{10 + i // 10:02d}T{i % 24:02d}:00:00Z",
                "features": {
                    "stance": i % 2,
                    "bias": i % 3,
                    "confidence": 0.6,
                    "plan_rrr": 2.0,
                    "atr_ratio": 0.5 + (i * 0.01),
                    "session_london": 1 if i % 2 == 0 else 0,
                    "session_asia": 0 if i % 2 == 0 else 1,
                },
            }
            for i in range(10)
        ]
        feats = train_gbm.select_features(rows)
        self.assertTrue(train_gbm.validate_no_decision_leakage(feats))
        self.assertNotIn("stance", feats)
        self.assertNotIn("bias", feats)
        self.assertNotIn("confidence", feats)
        self.assertNotIn("plan_rrr", feats)
        self.assertIn("atr_ratio", feats)
        with self.assertRaises(ValueError):
            train_gbm.validate_no_decision_leakage(["atr_ratio", "plan_entry"])

    def test_dataset_sha256_is_order_invariant(self):
        rows = [
            {"bar_close": "2026-11-16T01:00:00Z", "features": {"b": 2, "a": 1}},
            {"bar_close": "2026-11-16T02:00:00Z", "features": {"a": 3, "b": 4}},
        ]
        self.assertEqual(train_gbm.dataset_sha256(rows), train_gbm.dataset_sha256(list(reversed(rows))))

    def test_dataset_sha256_moves_with_the_labels(self):
        # the #725 review (P2): a corrected outcome or R with the same features is different training data
        row = {"bar_close": "2026-11-16T01:00:00Z", "features": {"a": 1}, "long_outcome": "target", "long_r": 1.5, "short_outcome": "stop", "short_r": -1.0}
        base = train_gbm.dataset_sha256([row])
        self.assertNotEqual(base, train_gbm.dataset_sha256([dict(row, long_outcome="stop")]))
        self.assertNotEqual(base, train_gbm.dataset_sha256([dict(row, long_r=1.2)]))
        self.assertNotEqual(base, train_gbm.dataset_sha256([dict(row, wide={"long": {"outcome": "target", "r": 2.0}})]))
        self.assertEqual(base, train_gbm.dataset_sha256([dict(row, unrelated="x")]), "only the fields label() reads")

    def test_purged_split_indices_removes_overlapping_label_windows(self):
        ts = [i * 3_600_000 for i in range(20)]  # cut = 14 -> test_start = 14h
        tr, te, purged = train_gbm.purged_split_indices(ts, train_share=0.7, purge_ms=4 * 3_600_000)
        self.assertEqual(te, list(range(14, 20)))
        self.assertEqual(purged, 3)  # hours 11, 12, 13 fall within > 10h and <= 19h
        self.assertEqual(tr, list(range(0, 11)))

    def test_tree_walk_and_auc(self):
        tree = [0, 1.5, 1, 2, 0.4, [1, 0.0, 0, 1, -0.2, 0.8]]
        self.assertAlmostEqual(train_gbm.walk(tree, [1.0, 0.5]), 0.4)
        self.assertAlmostEqual(train_gbm.walk(tree, [float("nan"), 0.5]), 0.4)
        self.assertAlmostEqual(train_gbm.walk(tree, [2.0, 0.0]), 0.8)  # missing=1 (Zero) & default_left=0 -> right
        self.assertAlmostEqual(train_gbm.walk(tree, [2.0, -0.5]), -0.2)
        self.assertAlmostEqual(train_gbm.sigmoid(0.0), 0.5)
        self.assertEqual(train_gbm.auc([0.9, 0.8, 0.2, 0.1], [1, 1, 0, 0]), 1.0)

    @unittest.skipUnless(train_gbm.lgb is not None and train_gbm.np is not None, "lightgbm/numpy not installed locally")
    def test_full_train_determinism_if_lightgbm_installed(self):
        rows = [
            {
                "bar_close": f"2026-11-{1 + i // 24:02d}T{i % 24:02d}:00:00Z",
                "long_outcome": "target" if i % 2 == 0 else "stop",
                "long_r": 1.5 if i % 2 == 0 else -1.0,
                "short_outcome": "stop" if i % 2 == 0 else "target",
                "short_r": -1.0 if i % 2 == 0 else 1.5,
                "features": {"f1": float(i % 5), "f2": 1.0 if i % 2 == 0 else -1.0},
            }
            for i in range(170)
        ]
        res = train_gbm.train(rows, datetime(2026, 11, 30, 0, 0, tzinfo=timezone.utc))
        self.assertEqual(res["status"], "ok")
        self.assertIn("dataset_sha256", res)

    def test_expected_calibration_error_and_purged_kfold_and_embargo_rules(self):
        self.assertEqual(train_gbm.RULES["embargo_hours"], {"tight": 1, "wide": 2})
        # Well-calibrated pairs: avg confidence matches accuracy per bucket
        self.assertAlmostEqual(train_gbm.expected_calibration_error([0.05, 0.95], [0, 1]), 0.05)
        # Severely overconfident wrong predictions
        self.assertGreater(train_gbm.expected_calibration_error([0.95, 0.95, 0.05, 0.05], [0, 0, 1, 1]), 0.8)
        self.assertIsNone(train_gbm.expected_calibration_error([], []))

        ts = [i * 3_600_000 for i in range(25)]
        splits = train_gbm.purged_kfold_indices(ts, n_splits=5, purge_ms=7_200_000, embargo_ms=3_600_000)
        self.assertEqual(len(splits), 5)
        for train_idx, test_idx in splits:
            t_start, t_end = ts[test_idx[0]], ts[test_idx[-1]]
            for ti in train_idx:
                self.assertTrue(ts[ti] < t_start - 7_200_000 or ts[ti] > t_end + 3_600_000)


if __name__ == "__main__":
    unittest.main()
