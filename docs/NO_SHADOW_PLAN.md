# NS1: the no-shadow plan (inventory, evidence, waves)

The owner decided on 2026-12-06 (~04:20Z, relayed by the orchestrator):

- *"tidak ada lagi agent shadow, target sebelum 20 dec semua tidak ada shadow, kecuali aether tuning"* (no more shadow agents; nothing in shadow by 20 Dec except Aether tuning);
- items with negative evidence: *"biarkan dinamis selanjutnya dikelola aether"* (leave them dynamic, managed by Aether from here on);
- the circuit breaker stays as an automatic safeguard;
- for switches that touch real-money execution, the owner flips, per wave.

This document lists every item still in `record` or `shadow` on main (a13ecf4 and later, read at a99b212). For each, it gives:

- what "on" does;
- its execution impact;
- the record evidence;
- readiness;
- a proposed wave;
- whether an Aether-managed dynamic setting fits better than a fixed on.

It changes nothing: no switch is flipped and no config is edited. The owner flips.

## Sources and method

- **Inventory.**
  - `wrangler.jsonc`: every `record` or `shadow` value, plus the shadow switches that are `on`.
  - The FS1 registry (`src/feature-switches.mjs`): each switch's effective value, `config_value ?? default_value`.
  - Every exported `*Mode(env)` function in `src/`, evaluated against the production vars, to catch code-default record arms that neither wrangler nor FS1 lists.
- **Production state.** FS1 owner overrides live in KV with actor fields, which this plan does not read. Production state is instead read from the mode each decision stamps on itself (`decision_json.<field>.mode`). **Most items the brief lists as record are already `on` in production through the owner's FS1 overrides**; main's config still says record. For these, the remaining work is to make main match production, so the record branch can go.
- **Evidence.** Read-only D1 `SELECT`s on `engine_decisions`, `signal_ledger`, `plan_setups`, `event_triggers` and `council_shadow_outputs`, from the start of each record through the last decision before the weekend (2026-12-04 22:00Z).
  - Over that window: 1,041 decisions since 2026-11-20, 308 with a trade.
  - Output is price-free: counts, shares and R. No actor column was selected and nothing was written.
- **Impact classes.**
  - `none`: a witness, display or record that nothing live reads.
  - `council/decision`: changes what the council sees or what the decision says (stance, plan, guardrails), not how an order is placed.
  - `real-money execution`: changes orders, gates, sizing, SL/TP or entry type on the account.

## Waves

| Wave | Date | Scope |
|---|---|---|
| W1 | Wed 9 Dec | No execution impact: retire shadows and dead record arms; promote display-only items. |
| W2 | Mon 14 Dec | Council and decision. |
| W3 | Thu 17 Dec | Real-money execution (orders, gates, SL/TP, entry type). The owner flips each one. |
| Buffer | Fri 18 – Sat 19 Dec | Roll-forward or rollback only. |

Nothing lands or flips between Sun 22:00Z and Mon 01:00Z (the market open).

## A. Already `on` in production (owner FS1), still `record` in main's config

The behaviour is already live. The action is a config PR that sets the wrangler value to the live value, followed by a later code PR that deletes the record branch. No behaviour change, so each goes in the wave of its impact class as a no-op.

| Item | What "on" does | Impact | On since (first "on" decision) | Record evidence (n, would change) | Readiness | Wave | Aether-dynamic? |
|---|---|---|---|---|---|---|---|
| AMD_MANIPULATION_GUARD_MODE | Blocks new entries while the AMD phase is an unreclaimed MANIPULATION (both sides fail `amd_manipulation_active`). | council/decision (a WAIT) | 2026-12-02 20:30Z | 203 stamped; would block 1; applied 0 since on. One scored counterfactual. | ready (config only) | W2 | No: it rarely fires. A fixed on is fine. |
| AMD_CORROBORATION_MODE | GMI footprint and lens B sweep: a counter-absorption caution for the council; the distribution plan only on a corroborated side. | council/decision | 2026-12-02 20:30Z | 203; would block 0; counter-absorption 0 | ready (config only) | W2 | No |
| PRE_COUNCIL_GATES_MODE | The EA's kill, pause, blackout, arm, range-mode and cell gates are read before the council; a held side gets a failing `pre_*` check. | council/decision (the EA keeps its own gates) | 2026-12-04 09:15Z | 124; record: 1 hold (cell_gate). On: 10 blackout WAITs, 6 council calls removed. | ready (config only) | W2 | No: deterministic gates |
| DECIDE_PRICE_GATE_MODE | A BUY/SELL whose limit is already past price at decide time becomes WAIT. | council/decision | 2026-12-04 16:15Z | 31; would WAIT 12 (39%). Record-mode would-WAIT trades: 2 closed on Omega, −0.92R total. | ready (config only) | W2 | No |
| LIMIT_SIGNAL_MODE | A limit entry passes the 5m confirmation, and the signal lives its mode's limit life. | **real-money execution** (order life) | 2026-12-04 09:45Z | 53; would place 0 in record | ready (config only) | W3 (no-op: already live) | No |
| LIMIT_RR_MODE | A limit's target follows the 1H+ key level paying at least 1R, else WAIT. | **real-money execution** (TP) | on in all 15 stamped decisions (since 2026-12-04 16:15Z) | 15; outcomes keep or wait | ready (config only) | W3 (no-op) | Possibly later: the R floor could be an Aether knob |
| ICT_SETUP_MODE | A caution or confluence note to the council from the 15m ICT setup; never a block. | council/decision | 2026-12-03 04:00Z | 196; agreement `none` on all 196. No setup got past a liquidity sweep (171 state none, 13 swept, 12 invalidated), so it has never cautioned or confirmed. | ready (config only); no observed effect yet | W2 (no-op) | No |
| MSS_WITNESS_MODE | Adds the MSS witness to the quorum at the fitted weight (0). | council/decision (at weight 0: none) | 2026-12-04 09:15Z | 163; would change 0. The MSS study verdict: weight 0. | ready (config only) | W1 (no effect at weight 0) | **Yes**: a weight Aether refits (the study's re-fit trigger) |
| KEY_LEVEL_SET | `smc_ict`: only SMC/ICT supply and demand as key levels. | **real-money execution** (entry, SL, TP levels) | 2026-12-04 09:15Z | 60; would change the decision on 16 (27%) | ready (config only) | W3 (no-op) | No |
| WORN_ZONE_OBSTACLE_MODE | A worn zone no longer blocks zone_ahead, smc_zone_ahead or room, plus the strong-trend exemption. | council/decision | 2026-12-04 14:15Z | 40; would change 2. ZA-WORN-20261203: worn blocks lost when released (guard net +2.0R first-bar, +9.7R every-bar; insufficient). | ready, but the evidence is **negative** | W2 (no-op) | **Yes**: the owner's rule for negative evidence. Aether decides whether worn blocks. |
| HARMONIC_PRZ_LEVEL_MODE | Harmonic PRZ as key levels and cautions. | council/decision | 2026-12-03 17:00Z | 197; cautions 0 | ready (config only) | W2 (no-op) | No |
| HARMONIC_NAV_MODE | Harmonic with/against reads per side: a caution or support, and T1/T2 targets. | council/decision | 2026-12-03 17:00Z | 119; cautions/supports 0 | needs a fix: **drop its built-in shadow arm** (both modes keep "the other arm as a shadow") | W2 | No |
| HARMONIC_1M_PRZ_MODE | 1m harmonic PRZ levels and cautions. | council/decision | 2026-12-04 09:15Z | 74; cautions/supports 0 | needs a fix: **drop its shadow arm** (as NAV) | W2 | No |
| SMC_ZONE_AHEAD_MODE | No trade right in front of a strong opposing SMC order block. | council/decision | 2026-12-03 04:30Z | 198; a side blocked on 43 (22%); the trade itself on 1. The outcome field was never scored. | ready (config only). The unused `outcome` field can go. | W2 (no-op) | Possibly: the min_score threshold as an Aether knob |
| SL_LIQUIDITY_BUFFER_MODE | A stop inside a liquidity pool moves beyond it, and the RRR is recomputed. | **real-money execution** (SL) | 2026-12-03 01:00Z | 62; applies 0 | ready (code default `record` → `on`) | W3 (no-op) | No |
| SCALP_HORIZON_WEIGHTS_MODE | In scalp, the Daily weight is capped at the 15m weight. | council/decision | 2026-12-04 09:15Z | 202; quorum check changed on 2 | ready (code default) | W2 (no-op) | Yes: fold into Aether's witness-weight tuning |
| ORB_REGIME_ROUTER_MODE | Rotation/defensive sessions turn market entries into limits. | **real-money execution** (entry type) | 2026-12-04 09:45Z | 195; would convert 1. Rotation/defensive trades (Omega R): 15 closed, +0.69R; compression: 3, −1.7R. | ready (code default) | W3 (no-op) | **Yes**: regime thresholds are a natural Aether knob (thin and mixed evidence) |

## B. Still `record` or `shadow` in production

| Item | What "on" does | Impact | Record evidence | Readiness | Wave | Aether-dynamic? |
|---|---|---|---|---|---|---|
| TREND_CONTINUATION_MODE | A limit left behind by a strong trend becomes a market entry after 5m structure confirms. | **real-money execution** (entry type, SL, TP) | 14 stamped (since 2026-12-04 16:15Z); all 14 eligible. Ledger conversion R not yet scored. | needs a fix: too little evidence (n=14, no scored conversion) | W3, or stay off | **Yes**: the share threshold and the conversion as Aether-managed |
| LIMIT_FIRST_DISCIPLINE_MODE | A mid-range council market entry becomes a limit at the zone's edge (limit_first plus edge). | **real-money execution** (entry type) | 0 records since 2026-12-02: the council took no market entry while limit_first applied. | ready in code; no evidence. Flip on (it only converts market entries to limits) or retire. | W3 | No |
| CONFIDENCE_CALIBRATION_MODE | The confidence guard reads the calibrated value for a model with at least 50 outcomes and ECE ≤ 0.05. | council/decision | 78 stamped; applies 0: no model met the bar | ready; inert until a model qualifies | W2 | **Yes**: inherently dynamic (refits hourly). Aether-managed |
| DECIDE_PRICE_CHECK (EP1, code default `record`) | Record only: price vs entry at decide time. | none | 70; wrong side on 33 (47%) | **retire**: superseded by DECIDE_PRICE_GATE_MODE, which records and gates the same thing | W1 | — |
| EVENT_TRIGGER_MODE | Records a 5m confirmation after a WAIT, with counterfactual R. Its values are `record` or `off`: there is no on. | none | 1 event, −1.0R | **retire**: no live arm, one row in 2 weeks | W1 | — |
| CELL_GATE_EVIDENCE_MODE | The cell gate counts the range strategies' all-stance replays with live setups. | **real-money execution** (the EA's cell gate) | range_all: 511 scored, mean −0.16R, win 12% | ready, but the evidence is **negative**: counting it would mostly hold cells | W3 | **Yes**: Aether decides whether the evidence counts |
| NEWS_GEOPOLITICS_MODE | Geopolitical headlines enter the hour's articles, News Daily's tags and TLDR, and the News Analyst. | council/decision (via the TLDR the strategy engine reads) | Not in engine_decisions: the news Worker's own store. Since 2026-12-05. | needs evidence: under 1 trading day | W2 | No |
| AMD_MODE | Also exposes the AMD phase to the 15m Technical room. | council/decision | 331 decisions carry `amd` (since 2026-12-01); no "on" stamp | ready | W2 | No |
| SD_LEVELS (`signal`) | Supply and demand boxes as key levels sent to the EA (Omega reads them only while zone_sd is on). | real-money execution via Omega's zone_sd | Not separately scored | Already at its live value (`signal`); not a shadow. **No action.** | — | — |
| CORPUS_ORACLE_MODE (`shadow`) | Feeds the broker's M1 corpus into the local lane instead of the TradingView feed. | council/decision (indicator inputs) | Its basis is already read by the EA signal (readCorpusBars); the local lane still runs on TradingView | needs a fix: the local-lane switch to broker bars needs its parity check (docs/SSOT.md §3) | W2 at the earliest, else retire the shadow label | No |
| CMC_USDT_SHADOW (`on`) | Samples CoinMarketCap USDT hourly (CoinGecko when CoinMarketCap fails) into KV `cmc:usdt:shadow:v1`. Despite its name it is a **live input**: under USDT_SOURCE `cmc` (market-data-ingestion's wrangler) that Worker builds the USDT market cap 4h series (`CRYPTOCAP:USDT|4h`, read by the GMI macro kinematics and the macro room) from these samples (market-data-ingestion/src/cmc-usdt-series.mjs, TV-exit #3). | council/decision (macro inputs) | KV only (not in D1) | **keep**: the USDT series' source since the TradingView exit. Rename it off "shadow" in a code PR; never retire it while USDT_SOURCE is `cmc`. | — | No |
| Council shadow, COUNCIL_SHADOW_MODELS (Sonnet 5.5 and Opus 5.5) | Each council prompt is also sent to Sonnet and Opus and recorded; never executed. | none | 78 bars each since 2026-12-03. Agreement with live: Opus 67%, Sonnet 59%. Shadow BUY/SELL: Opus 43, Sonnet 37 (live 53). Cost about USD 11 in 2 days. | **retire** (owner: no shadow agents), or promote one model to the live council (a separate decision) | W1 | — |
| CLAUDE_SHADOW (Haiku, CL1) | Records Haiku beside the live council and War Room. | none | 917 rows to 2026-12-04 | **retire** | W1 | — |
| MODEL_BASELINE_MODE and MODEL_GBM_MODE (on, shadow models) | Logistic and GBM probabilities on each dataset row; never fed to a decision. | none | Their own prospective records (/api/model/…) | **retire** the shadow scoring, or hand it to Aether as tuning evidence | W1 | **Yes**: Aether tuning is the owner's exception |
| SHADOW_MODEL_ROUTER / news_shadow_compare | Routes the news shadow comparison to Beam. | none | 15 rows | **retire** | W1 | — |
| MODEL_ARENA, METRIC_SHADOW (both `off`) | Challenger-model and metric shadows. | none | Off: no rows | **retire** (dead code) | W1 | — |
| Benched agents' shadow turns (neuron allocation, `src/agent-allocation.mjs`) and the Projection Agent seat | A benched agent answered beside its room on every fourth bar (`shadow:<agent>`), which alone moved its record back toward live. | none (record only) | Benched at the freeze: 12 seats in M15, H1 and H4, plus projection in all three | **done 2026-12-14** (owner 2026-12-13): option (c), the allocation frozen both ways (no demotion, no promotion, no shadow turn; the stored roster stands), and the `projection` agent removed from every room ("setuju, hapus projection"). The HUD chart plane's and the Key Level Agent's projection levels stay. | W1 | — |
| SHADOW_KNOWLEDGE_ENABLED (Aether A7) | Tests a learned note by one extra council call; the result goes to Aether. | none | Aether's own record | **keep**: this is Aether tuning, the owner's exception | — | It *is* Aether |
| PLAN_LEARNING_MODE (`shadow`, code default) | The plan learner: records and replays setups; the breaker and the cells read it. | none itself, but it feeds the circuit breaker | live 1,040 scored (mean +0.09R); pattern_fresh 14 | **keep**: the circuit breaker's evidence. Rename the mode word off "shadow" in the code PR. | — | It is automatic tuning |
| MODE_SHADOW_EVIDENCE (MS2/MS3) | Replays the other modes' deterministic decisions for the mode selector (no model call). | **real-money execution** via the mode selector: its evidence decides the live trading-mode switch (KV trading:mode, new orders) and the probation's half-risk sizing on a newly switched mode | shadow setups: 969 scored, mean −0.06R, win 14% | Keep it as the automatic mode selector's evidence, or retire it with the selector | — | **Yes**: the mode selector is automatic tuning; Aether-managed |
| RANGE_SHADOW_MODE | Range strategies' plans on both sides while the 1H ranges (no model call), counted in the mode selector's range evidence (n_both). | **real-money execution** via the mode selector, as above: the live mode switch and probation sizing (never the cell gate, which reads live setups) | range_both: 247 scored, mean −0.05R, win 20% | As above: the selector's range evidence. Keep under Aether, or retire with range mode. | — | **Yes** |

## C. Cross-reference

| Item | Note |
|---|---|
| Strategy agents in shadow (`STRATEGY_AGENTS_LIVE` excludes them) and the ICT shadow agent `ict_sweep_mss` | Out of scope here. They are AG1 (another worker): the per-agent evidence and promote/retire calls are there. |

## Summary

- **Already on in production, main still record (A):** 17. The config catch-up is a no-op per wave.
  - W1: 1 (MSS_WITNESS_MODE).
  - W2: 11.
  - W3: 5 (LIMIT_SIGNAL, LIMIT_RR, KEY_LEVEL_SET, SL_LIQUIDITY_BUFFER, ORB_REGIME_ROUTER).
  - Fix before the record branch goes: HARMONIC_NAV and HARMONIC_1M's built-in shadow arms.
- **Still record or shadow (B):**
  - Proposed flips: W2 3 (CONFIDENCE_CALIBRATION, NEWS_GEOPOLITICS, AMD_MODE); W3 3 (TREND_CONTINUATION, LIMIT_FIRST_DISCIPLINE, CELL_GATE_EVIDENCE).
  - Needs a fix first: CORPUS_ORACLE_MODE (the local-lane parity check).
  - Keep, as Aether tuning or the breaker's evidence: SHADOW_KNOWLEDGE_ENABLED, PLAN_LEARNING_MODE, MODE_SHADOW_EVIDENCE, RANGE_SHADOW_MODE.
  - No action: SD_LEVELS (already at its live value).
- **Proposed to retire (W1):**
  - DECIDE_PRICE_CHECK, EVENT_TRIGGER_MODE, CMC_USDT_SHADOW;
  - the council shadow (Sonnet/Opus) and CLAUDE_SHADOW;
  - the MODEL_BASELINE/GBM shadow scoring (or hand it to Aether);
  - SHADOW_MODEL_ROUTER and news_shadow_compare;
  - MODEL_ARENA and METRIC_SHADOW.
- **Aether-dynamic rather than a fixed on (mixed or negative evidence):**
  - WORN_ZONE_OBSTACLE, CELL_GATE_EVIDENCE, ORB_REGIME_ROUTER and TREND_CONTINUATION;
  - CONFIDENCE_CALIBRATION, the MSS_WITNESS weight and SCALP_HORIZON_WEIGHTS;
  - MODE_SHADOW_EVIDENCE and RANGE_SHADOW_MODE.
