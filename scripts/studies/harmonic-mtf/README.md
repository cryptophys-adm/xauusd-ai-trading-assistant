# harmonic-mtf: HMTF-20261203 (harmonic multi-timeframe confluence, target placement, geometry)

This is a read-only study, approved by the owner on 2026-12-03 under the read-only D1 SELECT grant for the harmonic studies.

What it does not do:
- It changes nothing in src/ and touches no switch or knob (HARMONIC_PRZ_LEVEL_MODE and HARMONIC_NAV_MODE are untouched), and it does not deploy.
- Its output is price-free: counts, rates, R and ATR units only.

Held-out hygiene: harmonic-prz-study-v2 holds out every bar from 2026-12-03T05:00Z (minute_ms 1796274000000) onward. This study reads only bars and decisions before that point, and `study.mjs` throws if a 1m bar at or after it is present.

## Files

| file | what | sha256 |
|---|---|---|
| PLAN.md | Q1 (confluence) + Q2 (TP placement), frozen before any outcome | 279f5e5f04a9df05c92baf2f5c6f28fae89511520e06badbc638db91148c11e3 |
| study.mjs | Q1 + Q2 script, run once | e290d77f3d5a351a7e1232a31c7603b23b30d6b57ecf0cfaf406dabdf875974f |
| result.json | Q1 + Q2 result (price-free) | 5980abb032c3b2341356f9e1e79a6c1fe54485e895098324b0524f03820fd056 |
| PLAN-Q3.md | Q3 (geometry_score vs outcome), a labelled follow-up frozen before any Q3 statistic | 57c6c2fc7ae695d64e11bb9cf4c03b15796979e2695a6b67764b04e9ae00520f |
| q3.mjs | study.mjs + 3 edits (stores geometry_score, Q3 output, seed 20261204) | ecb8c1b9289821d65cc671faf15a361c6259a76b282d5ad0579df006caed8c33 |
| result-q3.json | Q3 result (price-free) | 202db92c787b5ee9706730479aa61eae4da09f1da71be0d49d5c4adbac698679 |
| volume.mjs | events per chart per trading day, for the CTA harmonic alert estimate (prints JSON) | 6feab59af2d797471e41a09150bc7f838e759c8b74df5c76cd7670dbfad03e89 |
| PLAN-TREND.md | HMTF-TREND (with vs against the higher-timeframe SMC trend), labelled follow-up frozen before computing | 4e087108d73ddf90f77c5885a118aff6bf854ad3b303488037420c536a7f1b8e |
| trend.mjs | study.mjs + edits (trend class, first INVALIDATED per identity, output, seed 20261205); run at main b9178b5 | 3ef4fe3a6838e6b3f6169debb0e793c13012daf93119608240951798e8c21cc7 |
| result-trend.json | HMTF-TREND result (price-free) | 0b3f7cfc8eef33445044022ea6690f6268c9d898ab0f6c65c64eb3015aafdd61 |
| PLAN-RETEST.md | HMTF-RETEST (reversals that retest the PRZ), labelled follow-up frozen before computing | 2b5814a6ff84c88fd66d7e240b863e1c1cf3601536dd8d6a242e8413f934bb57 |
| retest.mjs | HMTF-RETEST script (new; reuses HMTF helpers), run once at main b9178b5 | 2223347d332e7bd449419fb3d13c82a2e3b3408d41538268a8725b1cb1c04820 |
| result-retest.json | HMTF-RETEST result (price-free) | eb9c4415f4b61b4bd41bc60c13e373f4ce281a4e0fa756141398f51daf6e7c53 |
| PLAN-CP.md | HMTF-CP (harmonics with chart patterns), labelled follow-up frozen before computing | b4297e0feb930235b61026d3566eb4eecb679a387435df2a271bbc105b5cb2ea |
| cp.mjs | study.mjs + chart-pattern reads (detectPatterns, last 60 closed bars), output, seed 20261207; run once at main b9178b5 | 07bd5845bfd51d50fcfb92121c8700033680e936fb3537d561d9fb7aa0243a37 |
| result-cp.json | HMTF-CP result (price-free) | 8257bf16745c5e3d30907262167dbffd16e7d6a34ddfcb829a71424f0cc722b6 |
| PLAN-CP5.md | HMTF-CP5 (HMTF-CP with a 5m arm; 5m chart patterns are not live and uncalibrated), frozen before computing | f53ad0b18e6f9631f6253ff3397a4a707867bbbaaf128c216c4a95ec72c3d724 |
| cp5.mjs | cp.mjs + 5m arm, Holm over {overall, 5m, 15m}, 5m with-trend table, seed 20261208; run once at main b9178b5 | b299f7f7e6b0d2be1fcb7846ec847c2b6e6c95ddc9460aa8959718e1c3afb9ca |
| result-cp5.json | HMTF-CP5 result (price-free) | 681ed516ab055db40d562599bd35628a64b69b39640394611bb47ea277665aa2 |
| PLAN-CP5C.md | HMTF-CP5C (5m: opposite chart-pattern projections that land in the PRZ, as co-primary; A split by branch), frozen before computing | 1fa879f92860711972f64f07d1e4582702dff4ac77cd168353ef5ea97566e75c |
| cp5c.mjs | cp5.mjs + C − not-C family (5m only), A-line / A-target split, seed 20261209; run once at main b9178b5 | 083d236d2d19065c7f8a6bcbd0b7fc425cff5e14d7d630ecb53869085c1f66e4 |
| result-cp5c.json | HMTF-CP5C result (price-free) | 7a87432d080771e4da8a946c2990aff5593d25633a506c5bdd71ca39aed9621e |
| PLAN-CP-FWD.md | HMTF-CP-FWD forward test (5m: CP target vs T2), frozen 2026-12-03, before any held-out bar was read | 7c7754505c93c55b4cddee4a7ffb433d5172fc67cdfa65b2e0b693c9060a5776 |
| cp-fwd.mjs | forward-test script; refuses to run before 2026-12-24T00:00Z and uses src extracted from b9178b5 | 781cb4abf0b3594dec401533e112f8bc5c6e7571d3ac010d4e5e49cb8e290544 |

Code as run: origin/main 172fd9a.
- src/harmonic-patterns.mjs dab5258b…
- src/harmonic-targets.mjs 9b6f6854…
- src/quant-cost-model.mjs 2b34f253…

## Data (not committed; `data/` is git-ignored)

| file | source | sha256 |
|---|---|---|
| data/bars1m.json | `SELECT minute_ms, o, h, l, c FROM ledger_bars_1m ORDER BY minute_ms`, kept where minute_ms < 1796274000000 (15,063 rows, 11-17 → 12-03T04:59Z) | f1fc92a8f7bd38f434bd64cbca71b592bfb51ea8723f64138d0fd68270d8afaf |
| data/series.json | the feed's closed m15/h1/h4/d1 bars, each as first seen closed in the hourly `strategy_inputs` captures (gunzipJson of inputs_gz), kept where close_time ≤ the cutoff | 53883564b17d3f31901ef54100552deebbd58c063ff4794f116c53b51b23ba16 |
| data/keylevels.json | `SELECT bar_close, json_extract(decision_json,'$.strategy.atr_h1'), json_extract(decision_json,'$.key_levels') FROM engine_decisions WHERE bar_close < '2026-12-03T05:00' ORDER BY bar_close` as [{ bar_close, atr_h1, kl }] | 26fc00cc747d394e6644177f5ad043979b4d20c1f94ac514d94f21a209e11a09 |

## Re-run

Place the three data files in `scripts/studies/harmonic-mtf/data/` and check their hashes. Then run from a checkout of 172fd9a:

    node scripts/studies/harmonic-mtf/study.mjs  scripts/studies/harmonic-mtf .   # writes result.json
    node scripts/studies/harmonic-mtf/q3.mjs     scripts/studies/harmonic-mtf .   # writes result-q3.json
    node scripts/studies/harmonic-mtf/volume.mjs scripts/studies/harmonic-mtf .   # prints the volume JSON
    node scripts/studies/harmonic-mtf/trend.mjs  scripts/studies/harmonic-mtf .   # writes result-trend.json (needs main b9178b5 or later: src/ict-setup.mjs c3745b42…, src/smc-structure.mjs 45883daa…)
    node scripts/studies/harmonic-mtf/retest.mjs scripts/studies/harmonic-mtf .   # writes result-retest.json (same main requirement as trend.mjs)
    node scripts/studies/harmonic-mtf/cp.mjs     scripts/studies/harmonic-mtf .   # writes result-cp.json (same main requirement)
    node scripts/studies/harmonic-mtf/cp5.mjs    scripts/studies/harmonic-mtf .   # writes result-cp5.json (same main requirement)
    node scripts/studies/harmonic-mtf/cp5c.mjs   scripts/studies/harmonic-mtf .   # writes result-cp5c.json (same main requirement)

The result scripts are deterministic (seeded bootstraps).

## Results in brief

- Q1, confluence: every Holm verdict is "insufficient", meaning fewer than 30 test events in at least one group.
  - Two-chart confluence reverses slightly more often but earns no more R.
  - A conflicting opposite-direction PRZ is harmful on test (reversal −0.31, −0.53R), but its test n is 27.
- Q2, take-profit placement: every verdict is "not_proven".
  - T1 and T2 are indistinguishable after costs, and both are negative on test.
  - The engine's key-zone target is the worst on test: it mostly lies beyond T2 (129 of 181).
  - The hybrid collapses to T1.
- Q3, geometry: a weak positive rank relation only.
  - Spearman with net R to T2 is "proven" by the rule (test ρ +0.26, Holm 0.024), but the test window covers only about 5 trading days, so its CI is likely too narrow.
  - The other five tests are not proven or insufficient, and the 0.70 gate is not re-tuned.
- 4H and 1D are insufficient everywhere, and 1H effectively too: 1m coverage starts on 11-17.
- HMTF-TREND, with vs against the higher-timeframe trend: every verdict is "insufficient" (22 with-trend events on test).
  - On test, with-trend events did worse than against-trend ones: reversal −0.15, net R to T1 −0.36, net R to T2 −0.54, all with CIs below 0.
  - On train the reversal sign was the opposite (+0.19).
  - With-trend volume per day (mean / max): 5m 7.3 / 22 events and 4.6 / 12 invalidations; 15m 1.2 / 5 and 0.7 / 3; 1H, 4H and 1D 0.
- HMTF-RETEST, reversals that retest the PRZ (the detector does not track retests):
  - About half of reversals retest (5m 59%, 15m 46%): about 9.6 retests a day overall, 3.6 with-trend. In 89 of the 116 scored retests, T1 had already been reached before the retest.
  - Every Holm verdict is "insufficient" or "not_proven".
  - Entering at the retest does no better than entering at confirmation (paired net R to T1: −0.06 vs +0.09).
- HMTF-CP, harmonics combined with chart patterns (15m, 1H, 4H and 1D; 5m has no chart patterns):
  - Thin: 68 scored events, almost all 15m. Every Holm verdict is "insufficient" or "not_proven".
  - A chart pattern in the harmonic's direction is present at 134 of 140 events, so it does not discriminate.
  - As a take-profit, the measured target lies beyond T2 in 59 of 62 events. It is rarely hit (test hit rate 0.03–0.07) and does no better than T1 or T2.
- HMTF-CP5, with a 5m arm:
  - Every Holm verdict is "not_proven" or "insufficient".
  - On 5m, confluence A reverses more often on train (+0.21) but less often on test (−0.14), with lower net R on test.
  - The chart pattern's measured target as a take-profit has a positive but heavy-tailed mean: it is hit only about 15% of the time, but sits far away (beyond T2 in 261 of 274). Its test CIs include 0.
- HMTF-CP5C, 5m projections into the PRZ:
  - C is present at 197 of 227 scored 5m events, leaving only 7 not-C events on test, so every verdict is "insufficient".
  - The train difference was positive on R (+0.68R to T1) and the test difference negative (−0.65R).
  - The A target branch is rare (13 events); almost all of A is the line branch.
- HMTF-CP-FWD: pre-registered forward test on the v2 held-out window (2026-12-03T05:00Z to 2026-12-24T00:00Z), not yet run.
  - Primary H1: on 5m, CP target net R − T2 net R > 0, paired and one-sided at α 0.05, minimum n 100.
  - Export (on or after 12-24): `SELECT minute_ms, o, h, l, c FROM ledger_bars_1m WHERE minute_ms >= 1795651200000 AND minute_ms < 1798070400000 ORDER BY minute_ms`.
  - Run: `node scripts/studies/harmonic-mtf/cp-fwd.mjs scripts/studies/harmonic-mtf <export.json> .`
