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
