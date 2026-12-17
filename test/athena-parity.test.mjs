// Athena (Nexus Local, RFC #1064): the port reproduces the local engine exactly. The fixture
// (test/fixtures/athena/parity.json) is the local engine's own output at bc8d439 (decisions) and its study simulator at
// 8362eb1 (paper trades), exported by scripts/athena/export-parity-fixtures.mjs on the synthetic market of
// test/support/athena-bars.mjs. No real price is involved.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { athenaDecision, athenaInputsAt, ATHENA_RULES, ATHENA_WEIGHTS, ATHENA_SOURCE } from "../src/athena-engine.mjs";
import { runAthenaPaper } from "../src/athena-paper.mjs";
import { athenaRecordCore, athenaRecordState } from "../src/athena-record.mjs";
import { athenaFixtureSeries, athenaBarsHash } from "./support/athena-bars.mjs";

const FX = JSON.parse(readFileSync(new URL("./fixtures/athena/parity.json", import.meta.url), "utf8"));
const S = athenaFixtureSeries(FX.generator);

/** The port's decision as the fixture's compact row. */
function row(d) {
  if (d.reason === "not_enough_history") return [d.at_ms, d.stance, d.reason, null, d.history.m15, d.history.h1, d.history.h4, d.history.d1];
  const lean = (k) => d.cards.find((c) => c.key === k)?.lean ?? null;
  return [d.at_ms, d.stance, d.reason, d.bias ?? null, d.quorum.score, d.quorum.long_share, d.quorum.short_share, ...FX.card_keys.map(lean), d.atr_h1, d.zones, d.trade?.entry ?? null, d.trade?.stop ?? null, d.trade?.tp ?? null];
}
const memo = new Map();
function decisionAt(clock) {
  let j = S.m15.length;
  while (j > 0 && S.m15[j - 1].close_ms > clock) j--;
  if (!j) return null;
  const close = S.m15[j - 1].close_ms;
  if (!memo.has(close)) memo.set(close, athenaDecision(athenaInputsAt(S, clock)));
  return { close_ms: close, decision: memo.get(close) };
}
const tradeRow = (t) => ({ id: t.id.replace(/^ATHENA:/, "LOCAL:"), side: t.side, open_ms: t.open_ms, close_ms: t.close_ms, exit: t.exit, r: Math.round(t.r * 1e6) / 1e6 });

test("PAR-1 the fixture names its source and input: the generated bars hash to the fixture's, the rules and weights are the port's", () => {
  // exported at bc8d439; the live tag's engine (f8c341a) is byte for byte the same, and a re-export at the tag differs
  // only in this label (scripts/athena/export-parity-fixtures.mjs --engine-label)
  assert.equal(FX.engine_commit, ATHENA_SOURCE.fixture_commit);
  assert.deepEqual([ATHENA_SOURCE.live_tag, ATHENA_SOURCE.engine_commit], ["nexus-local-live-2026-12-17", "f8c341a"]);
  assert.equal(FX.study_commit, ATHENA_SOURCE.study_commit);
  assert.equal(athenaBarsHash(S.m1), FX.input.sha256);
  assert.deepEqual([S.m1.length, S.m15.length, S.h1.length, S.h4.length], [FX.input.m1, FX.input.m15, FX.input.h1, FX.input.h4]);
  assert.deepEqual(FX.rules.weights, { ...ATHENA_WEIGHTS });
  assert.deepEqual(FX.rules.burst_locks, ATHENA_RULES.burst_locks.map((l) => [...l]));
  assert.deepEqual([FX.rules.lean, FX.rules.burst_tp, FX.rules.burst_stop, FX.rules.min_h1_bars, FX.rules.min_h4_bars], [ATHENA_RULES.lean, ATHENA_RULES.burst_tp, ATHENA_RULES.burst_stop, ATHENA_RULES.min_h1_bars, ATHENA_RULES.min_h4_bars]);
  assert.deepEqual(FX.rules.hours, [ATHENA_RULES.burst_from_hour, ATHENA_RULES.burst_to_hour]);
  assert.deepEqual(FX.buffers, { ...ATHENA_RULES.buffers });
  assert.equal(FX.rules.burst_confirm, false, "the setting in use: no candle confirmation");
});

test("PAR-2 every decision is the local engine's: the seven cards, the readings, the quorum, the stance, the reason and the plan", () => {
  assert.ok(FX.decisions.length > 5000);
  let mismatches = 0, first = null;
  for (const want of FX.decisions) {
    const got = row(athenaDecision(athenaInputsAt(S, want[0])));
    if (JSON.stringify(got) !== JSON.stringify(want)) { mismatches++; first ??= { want, got }; }
  }
  assert.equal(mismatches, 0, first ? `first difference ${JSON.stringify(first)}` : "");
  // the fixture covers every branch
  const reasons = new Set(FX.decisions.map((d) => d[2]));
  for (const r of ["not_enough_history", "no_quorum", "trend_not_aligned", "outside_burst_hours", "ok"]) assert.ok(reasons.has(r), r);
  assert.ok(FX.decisions.some((d) => d[1] === "BUY") && FX.decisions.some((d) => d[1] === "SELL"));
});

test("PAR-3 every paper trade is the local study's: 1m and 5m fills, 1 and 5 positions, the backtest spread and 1.5 times it", () => {
  assert.equal(FX.runs.length, 8);
  for (const run of FX.runs) {
    const { trades } = runAthenaPaper(run.fills === "1m" ? S.m1 : S.m5, { decisionAt, maxPositions: run.max_positions, spread: run.spread, dayCapR: 3 });
    assert.deepEqual(trades.map(tradeRow), run.trades, `${run.fills}, ${run.max_positions} positions, spread ${run.spread}`);
  }
  // every way out is covered
  const exits = new Set(FX.runs.flatMap((r) => r.trades.map((t) => t.exit)));
  for (const e of ["stop", "sl_plus", "target", "time", "opposite"]) assert.ok(exits.has(e), e);
});

test("PAR-4 the record step's core, run in pieces with its state saved as JSON between runs, books the same trades", () => {
  const want = (fills, n, spread) => FX.runs.find((r) => r.fills === fills && r.max_positions === n && r.spread === spread).trades;
  let state = athenaRecordState(S.m15[0].close_ms - 1, 0);
  const closed = {};
  const chunk = 997; // odd-sized pieces, so runs end mid-bar-group
  for (let i = 0; i < S.m1.length; i += chunk) {
    state = JSON.parse(JSON.stringify(state));
    const { events } = athenaRecordCore(state, { series: S, fills: S.m1.slice(i, i + chunk), nowMs: S.m1[Math.min(S.m1.length, i + chunk) - 1].close_ms });
    for (const e of events) if (e.kind === "close") (closed[e.arm] ??= []).push(tradeRow({ id: e.pos.id, side: e.pos.side, open_ms: e.pos.fill_ms, close_ms: e.close_ms, exit: e.exit, r: e.r }));
  }
  assert.deepEqual(closed.p1, want("1m", 1, 0.33));
  assert.deepEqual(closed.p5, want("1m", 5, 0.33));
  assert.deepEqual(closed.p1_c1, want("1m", 1, 0.22));
  assert.deepEqual(closed.p5_c1, want("1m", 5, 0.22));
  assert.ok(closed.base?.length > 0, "the 1H-trend baseline trades too");
});
