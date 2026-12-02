# AMD Calibration & Walk-Forward Study (`xauusd#707` PR 2)

Read-only offline calibration suite for [`src/amd-analyzer.mjs`](../../../src/amd-analyzer.mjs) (`AMD_DEFAULTS`).

## Design Rules
- Uses closed-bar validation (`validateQuantBars`), realistic execution costs (`DEFAULT_REALISTIC_COST_MODEL` + `[1x, 1.5x, 2x]` stress ladder), and point-in-time no-lookahead checks (`verifyNoLookahead`) from Workstream `xauusd#716`.
- Tunes parameters strictly on the chronological **In-Sample (60%)** split and freezes them before evaluating **Out-of-Sample (40%)** against both baseline `AMD_DEFAULTS` and the legacy `sweep_reversal` benchmark.
- **Never modifies `AMD_DEFAULTS` automatically**: candidate parameters emitted from real extracted data require Owner review before updating `src/amd-analyzer.mjs`.

## Usage

1. Export real historical bars read-only from Cloudflare KV (`MARKET_DATA_CACHE` key `OANDA:XAUUSD|15m` / `OANDA:XAUUSD|1h`) or D1 into a temporary data directory:

```bash
node scripts/studies/amd/amd-extract.mjs <data_dir> <exported_json_files...>
```

2. Run chronological IS/OOS calibration:

```bash
node scripts/studies/amd/amd-replay.mjs --data <data_dir> --is-ratio 0.60 --out amd-calibration-report.json
```

3. Run deterministic seeded smoke verification (for CI / unit check only — not market calibration):

```bash
node scripts/studies/amd/amd-replay.mjs --smoke
```

## AMD structure replay (`amd-structure-replay.mjs`)

Owner 2026-12-02. This replays the AMD structure reading point-in-time over the stored history and tests whether the Decision Engine should use it, against the real engine decisions. There are three rules: A, a conflict guard; B, an early entry on the MSS confirmation; and A+B combined. It also measures AMD × SMC premium/discount confluence (C, A2 and a location-only block L) on the 15m and 1H swing ranges, plus an HTF agree/neutral/oppose split. It is read-only and changes nothing live. The report is in [`amd-structure-replay-report.md`](amd-structure-replay-report.md).

**SMC_TOOLKIT re-test.** `--profile toolkit` (the Toolkit's P/E/D and 5m internal k 5) and `--profile toolkit_ped` (the Toolkit's P/E/D only) re-run the cells under the owner's Price Action Toolkit anchoring. Pre-registered in [`smc-toolkit-retest-prereg.md`](smc-toolkit-retest-prereg.md); results in [`smc-toolkit-retest-report.md`](smc-toolkit-retest-report.md). The default is `v1`, the measured profile, pinned by value.

1. Save the read-only inputs to a scratch directory, never the repository. The script's header lists the KV GETs (`market-data:v2:series:OANDA:XAUUSD|15m`, `|1h`, `|4h`) and the D1 SELECTs (`engine_decisions`, `plan_setups`).
2. Run it:

```bash
node scripts/studies/amd/amd-structure-replay.mjs --series <series.json> --decisions <decisions.json> \
  --out <report.json> --md <report.md> --experiments <dir>
python3 scripts/quant_validator.py --experiment <dir>/experiment-A.json --max-pbo 0.5 --require-bootstrap-positive
```

`--smoke` runs it on deterministic synthetic input to check the plumbing; its verdicts are always `synthetic_input`. The report and the experiments are price-free (`assertPriceFree`): they hold R, times and labels only.

### Rule D (5m confirmation) and rule E

Add `--m5 <file>`, a saved GET of `market-data:v2:series:OANDA:XAUUSD|5m` in the same `{ series: { "5m": { bars } } }` shape, to run rules D1, D2 and D3 on closed 5m structure events. Rule E always runs. `--until <ISO>` limits every input to closes at or before that time.
