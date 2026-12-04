# Rules for every coding agent (Claude, Codex, OpenCode, Copilot, …)

Read `docs/SSOT.md` first. It is the only canonical description of this system. Any other document that disagrees with it is historical.

These rules bind every agent on every machine: a cloud session, a local checkout and the owner's trading VPS alike (2026-11-21: an old checkout on the VPS deployed an old build of the AI Worker twice). The VPS runs the bridge and the EA only.

## Hard rules
1. **Deploy only by merging a PR into `main`.** The GitHub Actions workflows deploy the five Workers.
2. **Never run `wrangler deploy`, `wrangler delete` or `wrangler secret put` against production by hand or from a VPS.**
3. **Never create, deploy or redeploy a Worker that is not one of these five:**
   - `xauusd-ai-trading-assistant`
   - `xauusd-fundamental-news-ingestion`
   - `xauusd-tradingview-pull-adapter`
   - `xauusd-nexus-dashboard`
   - `xauusd-omega` (Omega Execution Engine, owner decisions 2026-11-09)
4. **Never recreate the removed Workers:** `xauusd-mizan-engine`, `xauusd-prophet-engine`, `xauusd-gmi-engine`, `xauusd-market-data-normalizer`, `xauusd-pull-orchestrator` and `xauusd-confluence-controller`. The "8 + 1 Workers" plan in older documents is cancelled.
5. **Start from the latest `main`.** Do not revive, merge or deploy branches cut from an old base.
6. **Do not edit `pinescript/ssot/*`.** Local engine trust comes from the frozen identity table (`src/trusted-identities.mjs`); a change per `docs/SSOT.md` §3 (a behaviour-identical refactor by review; a behaviour change or a new engine with a shadow-agreement report and the owner's explicit OK). Owner 2026-11-26: "Kita akan remove parity karena efeknya kecil dan sudah terbukti". Never mark an engine verified or `production_ready` by hand.
7. **Inter-Worker calls use RPC Service Bindings.** Do not add shared secrets between Workers. Nexus reaches the AI Worker's read API only through its `AI_WORKER` binding, never the public URL (docs/SSOT.md §2).
   - Two bindings reach outside this repository, both on the production AI Worker only (docs/SSOT.md §2):
     - `AGENTS` to the Cryptophys Platform `cryptophys-ai-kernel` (`AgentRpc`, `props.host_worker = "xauusd-ai-trading-assistant"`);
     - `AETHER` to `cryptophys-aether` (`KnowledgeIngress`), which receives decision cards only.
   - Never copy either one to another Worker or to the preview config, and never change `host_worker`.
   - The pull adapter's `TV_GATEWAY` binding to the news Worker's `TvGateway` is retired (TV-exit #7, 2026-11-30): no Worker binds it again, and the news Worker exports no gateway (`test/ssot-topology.test.mjs` guards both).
   - Kernel denials are final: no retry loops, and no switching agent ids. The one documented exception is a backoff, not a loop: an agent the kernel denies waits (one hour) and one `whoami` decides whether it tries again (`src/platform-reports.mjs`, `src/owner-corrections.mjs`).
8. **Trading only through the owner's terminal, with the owner's switches.** No broker credential in plain text anywhere in this repository's Workers. Since the owner's decisions of 2026-11-09 ("Langsung siap live", execution by an EA on the owner's terminal), the owner's own MetaTrader 5 Expert Advisor (`ea/mt5/CryptophysXAUUSD.mq5`) may execute the decision it reads from `GET /api/ea/signal` (behind Cloudflare Access): since 2026-11-09 the Decision Engine's 15m decision, the single SSOT (`src/decision-engine.mjs`; the AI council decides within deterministic guardrails, prices only from the key-level plan; `DECISION_ENGINE = "off"` restores the H1 decision); it sizes each trade from the owner's risk input on the owner's terminal, and a live account trades only with `AllowLiveAccount`. The kill switch is `EA_SIGNALS_ENABLED = "false"`. Omega (`workers/xauusd-omega`, `omega.cryptophys.work` and `nexus.cryptophys.work/omega`) shows the EA and lets a signed-in person pause it or kill it (audited). Since the owner's decisions of 2026-11-09 ("Omega memegang akses broker", "Bridge di host ini", "Mati sampai Anda aktifkan"), the **Omega broker engine** (`src/omega-engine.mjs`, `src/omega-broker.mjs`) also plans and sizes trades that the Omega bridge on the owner's MT5 host executes (`bridge/omega-bridge`, `ea/mt5/OmegaExecutor.mq5`, `docs/OMEGA_BRIDGE_PROTOCOL.md`):
   - the broker login and password are encrypted in the owner's browser to the bridge's public key; the Workers store only that envelope and can never read them; the bridge only makes outbound requests;
   - the engine is off unless both `OMEGA_ENGINE_ENABLED = "true"` (AI Worker) and the Omega page toggle are on; a real account also needs the typed `LIVE` arm; a kill (`EA_SIGNALS_ENABLED = "false"` or Omega `killed`) closes the engine's positions;
   - never run the EA and the Omega executor on the same account (double execution).
   - the EA signal's own gates (`src/ea-signal.mjs`: the kill, Omega's pause, the event blackout, the range mode, the cell gate, the strategy arm, the SMC 5m confirmation) and Omega's checks are the last line and are never removed or weakened; `PRE_COUNCIL_GATES_MODE` (`src/pre-council-gates.mjs`, owner 2026-12-03) only reads the ones knowable at the 15m close earlier, before the council (record by default; only the owner sets "on").
   Kernel reports and decision cards still never carry a price.
9. **Everything built or emitted is English (owner 2026-11-17: "all in english, hanya percakapan owner dengan sesi claude yang bahasa indonesia").** The Nexus and Omega UI, Telegram texts (Nexus and the relays to Cerebrum), agent, room and council outputs (Call for Councils cards, the moderator, verdicts), reports and docs. Only the owner's chats with Claude sessions are Indonesian. Text the owner types (a free council topic such as "Evaluasi Strategy") may be any language; the agents answer in English. Comments may quote the owner's own words as provenance; detection rules may match both languages because they read text and never show it.

## Record-only stores
- A table written "record only" is read by no decision, guardrail, council, Omega, EA or mode-selector path until a later PR, with the owner's OK, says otherwise. Today: `mode_shadow_record` (MS3, `src/mode-shadow-record.mjs`; the mode selector and the plan learner do not read it, test/mode-shadow-record.test.mjs MSR-9). Such a table keeps a retention rule in the cron's retention line and no price. Record-only decision fields follow the same rule: `decision.harmonic_nav` and `decision.harmonic_nav_outcome` (PR-H2, `src/harmonic-nav.mjs`; HARMONIC_NAV_MODE "record") are read only by their ledger step, metrics reader and the Gating page, never by a decision, guardrail, council, Omega, EA or mode-selector path (test/harmonic-nav.test.mjs HN12); the stamp is price-free except its shadow arm's trade, which keeps its prices in decision_json beside the decision's own trade, as the ledger step needs to score it. `decision.harmonic_1m` and `decision.harmonic_1m_outcome` (PR-H5, `src/harmonic-1m-prz.mjs`; HARMONIC_1M_PRZ_MODE "record") follow the same rule: read only by their ledger step (`src/harmonic-1m-step.mjs`), never by a decision, guardrail, council, Omega, EA or mode-selector path (test/harmonic-1m-prz.test.mjs H5-10), price-free except the shadow arm's trade.

## Before opening a PR
- `npm test` (it includes `test/ssot-topology.test.mjs`) and `npx tsc --noEmit -p .`.
- A dry-run of the affected Worker: `npx wrangler@4.45.0 deploy --dry-run --config <wrangler.jsonc>`.
- If you change the topology, update `docs/SSOT.md`, this file and the topology test together, and get the owner's approval.
