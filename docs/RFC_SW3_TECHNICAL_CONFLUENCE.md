# RFC SW3: confluence inside the Technical voice (2026-12-06)

Owner, 2026-12-06: "apakah sudah mengutamakan konjungsi?", then "ya, buatkan PR karena kemungkinan kuota weekly claude akan
habis jadi akan diteruskan anti gravity". This RFC is written as a **handoff**: any agent (a Claude session, Antigravity or
another) can finish SW3 from it alone, together with `AGENTS.md` and `docs/SSOT.md`, which bind every agent.

Status: step 1 merged (#891, the pure core). **Step 2 is wired in record** (`TECH_CONFLUENCE_MODE`, code "off", wrangler "record"; `technicalAnchors`, the card's `confluence`, `decision.technical_confluence`). Steps 3, 3b and 4 are open.

## 1. The problem

SW2 (#882) made Technical one witness of nine parts. Its lean is a **weighted mean**:
`lean = Σ share_i × lean_i` (`compositeCard`, `src/composite-witness.mjs`).

So a support zone, a bullish harmonic PRZ, a pattern breakout level, a 15m BOS and a reclaimed sell-side sweep that all sit
at **one price** add up exactly as they would spread over five prices. Confluence is used elsewhere:
- in the strategy pick (`pickStrategy`: score = confidence × confluence);
- in the quorum;
- in record-only modes (KEY_LEVEL_SET "smc_ict_confluence", ICT_SETUP_MODE).

It is not used inside the Technical voice, and Technical › Analysis does not show where the parts meet.

## 2. The rule (implemented in step 1: `src/technical-confluence.mjs`)

1. **Anchors.** Each part that has a price makes anchors `{ part, tf, id, dir, low, high, excluded_by? }`.
   - The anchor parts (`ANCHOR_PARTS`) are zones, harmonics, patterns, structure, liquidity and session (ORB). trend_tf, regime
     and AMD have no price and never form a cluster.
   - A single level is padded to a band of `pad_atr` × ATR(1H).
2. **One object, one vote.** An anchor whose object votes via Strategy agents (`excluded_by`, SW2 addendum 5) is dropped.
3. **Clusters.** Single-linkage on the bands: a band joins the cluster when its gap is at most `link_atr` × ATR(1H). An
   overlap links too.
4. **In play.** The cluster that contains the price. Otherwise the nearest cluster whose edge is at most `in_play_atr` ×
   ATR(1H) away; a tie goes to the cluster with more parts. If none is that close: no confluence, multiplier 1.
5. **One part, one vote.** Inside the cluster each part votes once, by the sign of the sum of its anchors.
   - The cluster's side is the sign of the votes.
   - n is the number of parts with that side, m the number against it.
6. **Multiplier.** k = max(0, n − m − 1).
   - with = min(max_mult, 1 + step × k);
   - against = max(min_mult, 1 − step × k).
7. **Apply.**
   - If the Technical lean has the cluster's side: lean × with.
   - If it has the opposite side: lean × against.
   - If there is no lean or no side: unchanged.
   - The result is clamped to [−1, 1]. **The card's weight is unchanged.** Only its lean moves, so the per-witness cap
     (0.28) and the quorum's arithmetic stay as they are.

`CONFLUENCE_PARAMS` defaults:

| Parameter | Default |
|---|---|
| link_atr | 0.25 |
| in_play_atr | 1.0 |
| pad_atr | 0.1 |
| step | 0.25 |
| max_mult | 1.5 |
| min_mult | 0.5 |

Examples:

| Parts in the cluster | Multiplier with | Multiplier against |
|---|---|---|
| 1 part | ×1.00 | ×1.00 |
| 2 parts agreeing | ×1.25 | ×0.75 |
| 3 parts agreeing | ×1.50 | ×0.50 |
| 2 with, 1 against | ×1.00 | ×1.00 |

The record (`confluenceRecord`) is **price-free**:
- the members as part, timeframe, id and dir;
- n, m, parts_with, parts_against;
- distance and width in ATR(1H) multiples;
- the multiplier, lean_linear, lean_confluence and `applied`.

## 2b. The consumers

Owner, 2026-12-06: "technical juga beri inputan ke key level dan strategy, omega dan position/risk."

The clusters are an input for four consumers as well as the Technical lean. All four read the same clusters
(`confluenceClusters`, with prices, engine-internal) or the confluence in play (`confluenceOf`), so every consumer sees one
picture.

**Switches.** Each consumer has **its own FS1 switch**:
- code default "off", wrangler "record";
- "record" stamps what the consumer would do and changes nothing;
- the owner flips them **one at a time**, as RSI-1 §2.6 requires (one change per subsystem, a clean attribution window).

**The consumers:**

1. **Key Level Agent** (`TC_KEY_LEVEL_MODE`; `src/key-level-set.mjs`, `src/key-level-confluence.mjs`).
   - Every key-level zone gets `confluence: { n, m, dir, parts_with }` from the cluster it falls in.
   - **"on":** zones in a cluster of n ≥ 2 rank first in the reading (`reading.candidates` order). A cluster of n ≥ 2 that
     no zone covers becomes a candidate level of its own, with `source: "confluence"`.
   - The SMC/ICT set (`smcIctSet`) and KEY_LEVEL_SET are unchanged; this only ranks and adds.
   - Record: `decision.key_levels_confluence` (price-free: zone ids, n, m, dir).
2. **Strategy** (`TC_STRATEGY_MODE`; `pickStrategy` in `src/decision-engine.mjs`, `tradeLevels` in `src/strategy-engine.mjs`).
   - **(a) The confluence score.** It gets a fourth term, averaged with the three it has: the plan's entry is inside an
     agreeing cluster of n ≥ 2 (1 or 0). Confidence × confluence still picks the one strategy.
   - **(b) Placement, risk-reducing or neutral only:**
     - an entry inside an agreeing cluster puts the SL beyond the cluster's far edge plus the existing SL buffer, if that is
       not wider than the agent's own SL plus 0.25 × ATR(1H);
     - TP1 is capped at the near edge of the first opposing cluster of n ≥ 2;
     - a plan that then fails the mode's minimum R is skipped, as today.
   - Record: `decision.strategy_confluence` with each candidate's score with and without the term, and the moved SL or TP1
     in R multiples, never prices.
3. **Omega** (`TC_OMEGA_RISK_MODE`; `src/omega-engine.mjs`, the `riskScale` block).
   - The signal carries `confluence_risk_scale` = `confluenceRiskScale(side, conf)`. It is 0.5 for an entry against a
     cluster of strength k ≥ 1, and 1 otherwise.
   - Omega takes the **minimum** with its other scales (reversal probation, mode probation). They do not compound.
   - **It never raises risk.** The profile's `risk_pct` stays the ceiling. The hard cap, the daily loss limit, the minimum
     lot rule and every Omega hard limit are untouched; they are the immutable core (RSI-1 §2.3).
   - Record: the signal stamps the scale it would apply. Omega's sizing is unchanged until the flip.
   - This is a **real-money** change: the flip is the owner's alone, and only after the Strategy flip has its own evidence.
4. **Position Manager / risk** (`TC_PM_MODE`; `src/position-manager.mjs`).
   - Clusters of n ≥ 2 join the management levels (`levels` / `managementLevels` of `positionFacts`) as
     `{ kind: "confluence", low, high, dir, n }`.
   - **"on"**, risk-reducing only, as every PM rule already is:
     - **Lock at an opposing cluster.** The first opposing cluster ahead of an open position is a lock point: move the SL to
       break-even, or take the partial the PM already supports.
     - **Trail behind a new agreeing cluster.** An agreeing cluster that forms behind the position after the entry is a
       trail point: SL behind its far edge, never looser than the current SL.
   - The PM never widens an SL, never adds to a position and never opens one.
   - Record: the PM's lines carry the action it would take (`pm_lines`), price-free.

0. **Confidence drop** (`TC_CONF_DROP_MODE`, consumer "3b-0"; owner 2026-12-06: "aturan confidence drop perlu diadjust dengan adanya technical confluence juga seharusnya tidak hanya memperhatikan momentum"; `src/tc-conf-drop.mjs`).
   - **Where:** Omega's strategy exit `confidence_drop` (with cd_gate's log), the entry council's skip reason `confidence_drop`, and the Position Manager's target nearer (A8) and cut_loss confidence reason.
   - **Rule:** k = max(0, n − m − 1) of the confluence in play. With the side and k ≥ 1, "held_by_confluence": under "on" the drop acts only beside one more measured reason that holds (quorum_share_drop, htf_against, a cluster against). Against the side and k ≥ 1, "confirmed_by_confluence": as today, labelled. No cluster in play, no anchor or "off": today's rule.
   - **Plumbing:** the decision's `tc_conf_drop` ({ mode, dir, n, m, k }, price-free); the EA signal mirrors it as `tc_conf_drop`, `tc_dir`, `tc_k` for Omega. Record: cd_gate's `omega_cd_holds` gains `tc_label` and `tc_k` beside its hold-to-plan counterfactual R.
   - **Switch:** a wrangler var, code "off", wrangler "record"; the owner flips.

**Flip order (proposal; each one the owner's):**

| Order | Switch | Earliest |
|---|---|---|
| 1 | `TECH_CONFLUENCE_MODE` (the Technical lean) and `TC_KEY_LEVEL_MODE` | G3, Thu 17 Dec |
| 2 | `TC_STRATEGY_MODE` | after a week of its own evidence |
| 3 | `TC_PM_MODE` (risk-reducing) | after order 2 |
| 4 | `TC_OMEGA_RISK_MODE` (sizing, reduce-only) | last |

Each later flip waits for the earlier one's attribution window.

## 3. Steps

### Step 1: the pure core (this PR)

Files:
- `src/technical-confluence.mjs` and its `.d.mts`;
- `test/sw3-technical-confluence.test.mjs` (SW3-1 to SW3-13).

Nothing imports the module yet; SW3-11 pins that. It also holds the consumers' helpers, `confluenceClusters` and `confluenceRiskScale` (§2b). No switch is registered, wrangler is unchanged, and there is no
behaviour change.

### Step 2: the engine wiring, in record (next PR)

1. **The switch.** Register `TECH_CONFLUENCE_MODE` as an FS1 switch in `src/feature-switches.mjs`:
   - code default "off", wrangler.jsonc "record";
   - follow the pattern of `HARMONIC_NAV_MODE`;
   - update the FS1 pins and the Nexus fixtures as #890 did (`test/feature-switches.test.mjs`, `test/nexus-feature-switches.test.mjs`,
     `test/fixtures/nexus-*/feature-switches*.json`, regenerated from their seeds).
2. **The anchors.** Add `technicalAnchors(context)` (new, pure; in `src/technical-confluence.mjs` or a sibling). It builds
   the anchors from what the decision engine already loads for the Technical parts:

   | Part | Source | Band | dir |
   |---|---|---|---|
   | zones | `strategy.key_levels.zones` | low, high | support +1, resistance −1 (the zones part's own role rule) |
   | | | | id: `zoneId` from `src/technical-exclusions.mjs` (Nexus already matches it) |
   | harmonics | the harmonic detections behind `harmonicsPart` (`harmonicsFromBars` in `src/technical-parts.mjs`) | the PRZ band, `prz_low`/`prz_high` (see `src/harmonic-1m-prz.mjs`) | bullish +1 |
   | | | | stages D_IN_PRZ, PRZ_PROJECTED and REVERSAL_CONFIRMED only |
   | patterns | the detections behind `patternsPart` | the pattern's breakout/neckline level (`src/chart-patterns.mjs` / `chart-patterns-view.mjs` `level`) | the pattern's direction |
   | | | | confirmed and forming only |
   | structure | the last confirmed break behind `structurePart` (`src/mss-witness.mjs`) | the broken swing's level | the break direction |
   | | | | 15m only while the break is at most `STRUCTURE_EXCLUDE_MAX_BARS` old |
   | liquidity | lens B's reclaimed sweep (`liquidityPart`) | the swept high or low | as the part's dir |
   | session | the London/NY opening range (`src/session-lean.mjs`) | the ORB high and low edges | the breakout side |
   | | | | none on a range_event |

   Copy each part's `excluded_by` from the same exclusions map (`context.exclusions`) so the rule in §2.2 holds.
3. **Price and ATR.** The last closed 15m close is the price. ATR(1H) is the one `src/key-level-confluence.mjs` uses for
   `CONFLUENCE_RULES`.
4. **Where it runs.** In `src/decision-engine.mjs`, after `technicalCard` is built:
   - **"record":** stamp `decision.technical_confluence = confluenceRecord(conf, { mode, lean_linear: technicalCard.lean, atr })`
     and `technicalCard.confluence` (the same object). **Do not change the lean.**
   - **"on":** set `technicalCard.lean` and `.side` from `applyConfluence`, keep `lean_linear` in the stamp, and add
     `+tech_confluence@v1` to `ruleVersionOf` (the SW1b/SW2 `witness_rule` pattern), so the mode evidence restarts.
   - **"off":** compute nothing.
5. **The types.** Add `confluence?: ConfluenceRecord` to the Technical card in `src/witness-parts.d.mts`. Expose it through
   `GET /api/decision/parts` (it is viewer-safe: price-free).
6. **Tests.** Cover each mode's effect on the card. Pin that "record" leaves every SW2 fixture and the quorum unchanged,
   that there is no price in the stamp, and that a CPU budget holds (SW2's parts took p50 2.0 ms and p95 4.1 ms; keep the
   added time under 1 ms p95).
7. **Not in this step:** any change to weights, the quorum, Strategy agents, the guardrails, Omega or the EA.

### Step 3: Nexus (Technical › Analysis)

- Draw the in-play cluster as a band on each chart whose timeframe has a member. The UI computes the band from the members'
  own objects, joined by id as N3 does for zones: zones by `zoneId`, harmonics and patterns by id, structure by bar_time,
  ORB by session and date. The record carries no price.
- Legend example: "Confluence ×1.25 with BULLISH: zones 1H + harmonics 4H (against: patterns 15m)".
- The Technical card shows lean_linear → lean_confluence, and "record: not applied" while the mode is record.

### Step 3b: the consumers, in record (one PR each, in the §2b order)

- **3b-0, the confidence drop, is done first** (`TC_CONF_DROP_MODE`, §2b item 0), ahead of Key Level, Strategy, Position Manager and Omega.
- **3b-2 flip review (TC_STRATEGY_MODE "on"; orchestrator 2026-12-08).** The SL rule can tighten as well as widen: in TST-1 the stop moves from 0.5 to 0.2 × ATR(1H) from the entry (sl_r +0.6), which under risk-based sizing multiplies the lot by 2.5 and puts the stop inside ordinary noise. "Risk-reducing or neutral" holds in price distance only. The flip review shows the distribution of `sl_r` from the record stamps and the resulting stop distance in ATR, and the rule likely needs a minimum stop distance before "on". The 0.1 × ATR(1H) buffer stays a review point.
- **3b-3, the Position Manager** (`TC_PM_MODE`, `src/tc-pm.mjs`): the clusters reach the PM through the decision (`confluence_levels`) and the EA signal's management fields (`tc_pm`, `tc_levels`), on the broker's scale by the feed basis as key_levels are. "on" acts only where the fixed rules hold and never past a closed profit-lock gate (SLG1); "formed after the entry" is read as lying wholly between the entry and the price (the record keeps no cluster history). The take-the-partial option is left out: the PM's actions have no partial close today.
- **3b-2, the Strategy** (`TC_STRATEGY_MODE`, `src/tc-strategy.mjs`): the SL buffer beyond the cluster is 0.1 × ATR(1H) (the confluence's own pad); the clusters keep the objects the agents trade (no exclusions) and reach `decide()` on the assessment's guards under a symbol key. Only the strategy-execution path with the arm live (`pickStrategy`) reads it.
- **3b-1, the Key Level Agent** (`TC_KEY_LEVEL_MODE`, `src/tc-key-level.mjs`): the clusters are built at the start of `assess`, before the agents' plans, from the Technical anchors without the exclusions (the exclusions come from those plans; a level stays a level whoever trades it). Under "on" the plans and the guards read the ranked set; the record's `key_levels` and the post-council stamps keep the agent's own set.
  - **Cost (record).** The exclusion-free Technical reading is made once per decision run, before the plans; the live reading reuses its harmonics, AMD and liquidity (the parts the exclusions never touch), and the shadow passes (MS2's modes, the arms) compute nothing under "record". Measured on a full-size input (the live technicalBars windows: 1m 240, 5m 192, 15m/1H/4H/D1 160): about +0.5 ms p50 per decision run of about 21 ms (deterministic part).
  - **The borrowed AMD part under "on".** The base reading is made from the agent's strategy and the live reading from the ranked one, and the live reading borrows the base's AMD part. That holds only while `amdInputsOf` and `analyzeAmd` read nothing the ranking changes (today: the direction and the 1H ATR, never the key zones; TKL-5 pins it). If either ever reads the key zones, drop the borrow under "on".
  - **What the flip review must look at.** A zone the traded plan itself sits in ranks first by construction (its own object is in the cluster). The G3-style report shows how often `first` holds the traded plan's own zone against other zones, and only the other-zone cases count as evidence for "on".

- **One PR per consumer**, built on step 2's anchors and in the order of §2b: Key Level, Strategy, Position Manager, Omega.
- **Each PR:**
  - registers its switch (FS1; code "off", wrangler "record");
  - writes its price-free stamp;
  - tests that "record" changes nothing: the decision, the plan, the PM action and Omega's lot;
  - tests what "on" would do, against hand-built fixtures with round numbers.
- **Omega's PR** also pins that the scale is never above 1, and that the hard cap and the daily loss limit are untouched.
- **The PM's PR** pins that an SL never widens.

`confluenceClusters` and `confluenceRiskScale` are already in step 1 (SW3-12, SW3-13).

### Step 4: evaluation and the flip

- **Run.** Leave it in "record" from deploy until **Wed 16 Dec 12:00Z**.
- **Read-only study.** For decisions where multiplier ≠ 1:
  - would the side or the quorum have changed under "on";
  - the outcome per mode, as net R after costs (the RSI-1 objective, `src/outcome-scoring.mjs`).
- **Report.** Send it to the orchestrator and the owner with the G3 wave (Thu 17 Dec).
- **The flip is the owner's** (FS1). No session flips a switch.
- **Later.** Aether may tune `CONFLUENCE_PARAMS` as an RSI-1 loop, inside the caps; the caps are the immutable core. Add
  the loop to `docs/RSI_LOOP_INVENTORY.md` when it exists.

## 4. Constraints (from AGENTS.md and the owner's standing rules)

- **Tests and checks.** Full `npm test` with 0 skipped, `npx tsc --noEmit -p .`, the UI tsc, and the Worker dry-run before
  every PR.
- **ENGINE hashes.** `ENGINE_CODE_HASH` / `ENGINE_BEHAVIOUR_HASH` (`src/ledger-omega4.mjs`) stay unchanged.
- **No prices.** No raw price in a record, a PR, a test fixture taken from the market, or chat.
- **Forbidden actions:**
  - no `.github` changes;
  - no D1 or KV writes by hand;
  - no manual deploys;
  - no workflow_dispatch;
  - no empty commits or close/reopen to re-run CI.
- **No data-path merges or deploys** from Sun 22:00Z to Mon 01:00Z.
- **Switches.** New switches ship with code default "off" and wrangler "record". Only the owner flips.
- **Text.** Everything built is English. CHANGELOG gets one line per PR.

## 5. Rollback

- Step 1: revert the PR; nothing reads it.
- From step 2: set `TECH_CONFLUENCE_MODE` to "off" (the owner, FS1). "record" never changes a decision.
