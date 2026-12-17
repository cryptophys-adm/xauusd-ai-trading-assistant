#!/usr/bin/env node
// Athena (Nexus Local, RFC #1064), stage 0: the parity fixtures. Runs the local engine of the private repository
// cryptophys-adm/cryptophys-algo-labs-local on the synthetic market of test/support/athena-bars.mjs and writes what it
// decided, so test/athena-parity.test.mjs can check that the port (src/athena-engine.mjs, src/athena-paper.mjs) does
// exactly the same. The private repository is read from a local checkout; nothing of it is copied here but its outputs.
//
//   node scripts/athena/export-parity-fixtures.mjs --engine=<checkout at bc8d439> --study=<checkout at 8362eb1> [--out=<file>]
//     [--engine-label=<commit>] [--study-label=<commit>]
//
// --engine  src/nexus-local-engine.mjs at bc8d439: every decision (the seven cards, the quorum, the stance, the plan).
// --study   scripts/nexus-local-study.mjs at 8362eb1 (branch research/neutral-mark-study): runPeriod, the simulator the
//           RFC's evidence came from (it adds the `spread` option to bc8d439's). Its engine differs from bc8d439's only by
//           `burst_marks`, empty by default; the export checks that both engines decide the same on every bar.
// The rules are the setting in use (the study's BASE): the burst plan, no candle confirmation, the daily trend asked.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { athenaFixtureSeries, athenaBarsHash, ATHENA_FIXTURE_GEN } from "../../test/support/athena-bars.mjs";

const arg = (k) => process.argv.find((x) => x.startsWith(`--${k}=`))?.slice(k.length + 3);
const enginePath = arg("engine"), studyPath = arg("study");
// --out: write elsewhere (to compare a re-export with the committed fixture); the commit labels name the checkouts.
const outPath = arg("out") ?? "test/fixtures/athena/parity.json";
const engineLabel = arg("engine-label") ?? "bc8d439", studyLabel = arg("study-label") ?? "8362eb1";
if (!enginePath || !studyPath) { console.error("usage: --engine=<checkout at bc8d439> --study=<checkout at 8362eb1>"); process.exit(2); }
const load = (root, rel) => import(pathToFileURL(path.resolve(root, rel)).href);
const engine = await load(enginePath, "src/nexus-local-engine.mjs");
const studyEngine = await load(studyPath, "src/nexus-local-engine.mjs");
const study = await load(studyPath, "scripts/nexus-local-study.mjs");

const RULES = { ...engine.LOCAL_RULES, plan: "burst", burst_confirm: false, burst_trend: "d1" };
const STUDY_RULES = { ...studyEngine.LOCAL_RULES, plan: "burst", burst_confirm: false, burst_trend: "d1" };
const series = athenaFixtureSeries();
const { m1, m5, m15, h1, h4 } = series;

// The decisions, as the study's feed sees them: at each 15m close, the last 520 closed 15m and 1H bars and 140 4H bars.
const closedUpTo = (bars, at, n) => { let j = 0; while (j < bars.length && bars[j].close_ms <= at) j++; return bars.slice(Math.max(0, j - n), j); };
const CARD_KEYS = ["D1", "H4", "H1", "M15", "KEY_LEVELS", "REGIME", "TREND_TF"];
const decisions = [];
let mismatches = 0;
for (let i = 0; i < m15.length; i++) {
  const at = m15[i].close_ms;
  const input = { m15: m15.slice(Math.max(0, i - 519), i + 1), h1: closedUpTo(h1, at, 520), h4: closedUpTo(h4, at, 140) };
  const d = engine.localDecision({ ...input, rules: RULES });
  const d2 = studyEngine.localDecision({ ...input, rules: STUDY_RULES });
  if (JSON.stringify(d) !== JSON.stringify(d2)) mismatches++;
  // one compact row per 15m close (DECISION_COLUMNS); a bar without enough history keeps only its buffer lengths
  const lean = (k) => (d.cards ?? []).find((c) => c.key === k)?.lean ?? null;
  decisions.push(d.reason === "not_enough_history"
    ? [at, d.stance, d.reason, null, d.history.m15, d.history.h1, d.history.h4, d.history.d1]
    : [at, d.stance, d.reason, d.bias ?? null, d.quorum.score, d.quorum.long_share, d.quorum.short_share, ...CARD_KEYS.map(lean), d.atr_h1, d.zones, d.trade?.entry ?? null, d.trade?.stop ?? null, d.trade?.tp ?? null]);
}
if (mismatches) { console.error(`bc8d439 and 8362eb1 engines disagree on ${mismatches} bars`); process.exit(1); }

// The simulator: 1 and 5 positions with the 3R day limit, at the backtest spread (0.22) and at 1.5 times it, with fills
// on the 1m bars (the cloud's resolution) and on the 5m bars (the RFC's).
const runs = [];
for (const fills of ["1m", "5m"]) for (const maxPositions of [1, 5]) for (const spread of [0.22, 0.33]) {
  const hist = fills === "1m" ? { m5, m15, h1, h4, m1 } : { m5, m15, h1, h4 };
  const trades = study.runPeriod(hist, { rules: STUDY_RULES, maxPositions, dayCapR: 3, spread });
  runs.push({
    fills, max_positions: maxPositions, spread,
    trades: trades.map((t) => ({ id: t.id, side: t.side, open_ms: t.open_ms, close_ms: t.close_ms, exit: t.exit, r: Math.round(t.r * 1e6) / 1e6 })),
  });
}

const out = {
  schema: "cryptophys.athena.parity-fixture.v1",
  note: "Expected outputs of the local engine (cryptophys-algo-labs-local) on the synthetic market of test/support/athena-bars.mjs. No real price: the bars are generated.",
  engine_commit: engineLabel, study_commit: studyLabel,
  rules: { plan: "burst", burst_confirm: false, burst_trend: "d1", lean: RULES.lean, burst_tp: RULES.burst_tp, burst_stop: RULES.burst_stop, burst_locks: RULES.burst_locks, hours: [RULES.burst_from_hour, RULES.burst_to_hour], min_h1_bars: RULES.min_h1_bars, min_h4_bars: RULES.min_h4_bars, weights: engine.LOCAL_WEIGHTS },
  buffers: { m15: 520, h1: 520, h4: 140 },
  card_keys: CARD_KEYS,
  decision_columns: ["close_ms", "stance", "reason", "bias", "score", "long_share", "short_share", ...CARD_KEYS, "atr_h1", "zones", "entry", "stop", "tp"],
  history_columns: ["close_ms", "stance", "reason", "bias", "m15", "h1", "h4", "d1"],
  generator: ATHENA_FIXTURE_GEN,
  input: { m1: m1.length, m15: m15.length, h1: h1.length, h4: h4.length, sha256: athenaBarsHash(m1) },
  decisions, runs,
};
const file = path.resolve(outPath);
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(out) + "\n");
const count = (pred) => decisions.map((r) => ({ reason: r[2], stance: r[1] })).filter(pred).length;
console.log(JSON.stringify({
  decisions: decisions.length, not_enough_history: count((d) => d.reason === "not_enough_history"), no_quorum: count((d) => d.reason === "no_quorum"),
  trend_not_aligned: count((d) => d.reason === "trend_not_aligned"), outside_hours: count((d) => d.reason === "outside_burst_hours"), entries: count((d) => d.reason === "ok"),
  buy: count((d) => d.stance === "BUY"), sell: count((d) => d.stance === "SELL"),
  runs: runs.map((r) => `${r.fills}/${r.max_positions}p/${r.spread}: ${r.trades.length} trades, exits ${JSON.stringify(r.trades.reduce((m, t) => ({ ...m, [t.exit]: (m[t.exit] ?? 0) + 1 }), {}))}`),
  bytes: fs.statSync(file).size,
}, null, 1));
