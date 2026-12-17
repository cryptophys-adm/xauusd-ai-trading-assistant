// Athena (Nexus Local, RFC #1064): holes in the bars (the owner on #1064, 2026-12-17, item 3). A gap that holds trading
// time in the bars a decision reads is a hole when the feed's 1m bars have minutes inside it; the decision is then
// recorded as incomplete (`bar_gap`): no reading, no paper entry. A market-wide stop (no minutes anywhere) is not a hole.
import test from "node:test";
import assert from "node:assert/strict";
import { athenaDecision, athenaInputsAt, dailyBars, trendLean } from "../src/athena-engine.mjs";
import { athenaBufferGaps, athenaRecordCore, athenaRecordState, runAthenaRecord, ATHENA_GAP_READ } from "../src/athena-record.mjs";
import { goldPausedAt } from "../src/market-hours.mjs";
import { athenaMinuteBars, groupBars } from "./support/athena-bars.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const M1 = 60_000, H = 3_600_000;
/** A market on gold's own calendar (src/market-hours.mjs), so the daily break and the weekend fall where the rule expects them. */
const m1 = athenaMinuteBars({ seed: 77, days: 40, start: Date.UTC(2026, 10, 1, 23, 0, 0), open: (t) => !goldPausedAt(t + 30_000) });
const S = { m1, m5: groupBars(m1, 5 * M1), m15: groupBars(m1, 15 * M1), h1: groupBars(m1, H), h4: groupBars(m1, 4 * H) };
/** An in-session 1H bar some days back (Tuesday 14:00 UTC), and the series without it. */
const hole = S.h1.find((b) => new Date(b.open_ms).getUTCDay() === 2 && new Date(b.open_ms).getUTCHours() === 14 && b.open_ms > S.h1.at(-1).open_ms - 12 * 86_400_000);
const without = (bars, a, z) => bars.filter((b) => b.close_ms <= a || b.open_ms >= z);
const holed = { ...S, h1: without(S.h1, hole.open_ms, hole.close_ms) };

test("AG-1 a gap counts only when it holds trading time: the daily break and the weekend do not; a missing in-session bar does", () => {
  const at = S.m15.at(-1).close_ms;
  assert.deepEqual(athenaBufferGaps(athenaInputsAt(S, at)), [], "complete bars on gold's calendar have no gap");
  const gaps = athenaBufferGaps(athenaInputsAt(holed, at));
  assert.deepEqual(gaps.map((g) => [g.tf, g.from_ms, g.to_ms, g.trading_ms]), [["h1", hole.open_ms, hole.close_ms, H]]);
  // the 15m reading reads its last 30 bars only: an older missing 15m bar is outside what the decision reads
  assert.equal(ATHENA_GAP_READ.m15, 30);
  const old15 = S.m15.at(-100), new15 = S.m15.at(-5);
  assert.equal(athenaBufferGaps(athenaInputsAt({ ...S, m15: without(S.m15, old15.open_ms, old15.close_ms) }, at)).length, 0);
  assert.equal(athenaBufferGaps(athenaInputsAt({ ...S, m15: without(S.m15, new15.open_ms, new15.close_ms) }, at)).length, 1);
});

test("AG-2 why it matters: dailyBars reads a missing 1H bar as a daily break and makes a false day", () => {
  const at = S.m15.at(-1).close_ms;
  const full = athenaInputsAt(S, at), cut = athenaInputsAt(holed, at);
  const days = (h1) => dailyBars(h1).filter((d) => d.open_ms >= hole.open_ms - 86_400_000 && d.close_ms <= hole.close_ms + 86_400_000).length;
  assert.equal(days(cut.h1), days(full.h1) + 1, "one more (false) day around the hole");
  assert.notEqual(trendLean(dailyBars(cut.h1)), trendLean(dailyBars(full.h1)), "and the daily reading moves");
});

test("AG-3 a decision whose bars hold a hole is incomplete (bar_gap): no reading, no paper entry; without the hole the same core decides", () => {
  const holes = [{ tf: "h1", from_ms: hole.open_ms, to_ms: hole.close_ms }];
  const fills = S.m1.slice(-3 * 1380);
  const run = (series, h) => { const st = athenaRecordState(fills[0].open_ms - 1, 0); return athenaRecordCore(st, { series, fills, nowMs: fills.at(-1).close_ms, holes: h }); };
  const gapRun = run(holed, holes);
  assert.ok(gapRun.decisions.length > 30);
  for (const d of gapRun.decisions) {
    assert.equal(d.reason, "bar_gap");
    assert.deepEqual([d.history_ok, d.cards, d.trade, d.stance, d.side], [false, [], null, "WAIT", null]);
    assert.deepEqual(d.gaps, [{ tf: "h1", trading_min: 60 }]);
  }
  assert.equal(gapRun.events.filter((e) => e.kind === "open").length, 0, "no paper entry on an incomplete decision");
  // the same bars without the hole being one (a market-wide stop): the engine decides as on any bars
  const stopRun = run(holed, []);
  assert.ok(stopRun.decisions.every((d) => d.reason !== "bar_gap"));
  assert.deepEqual(stopRun.decisions.map((d) => d.at_ms), gapRun.decisions.map((d) => d.at_ms));
  const plain = athenaDecision(athenaInputsAt(holed, stopRun.decisions[0].at_ms));
  assert.equal(stopRun.decisions[0].reason, plain.reason);
});

/** An env whose KV holds `series` and whose 1m archive holds `archive`. */
function env(series, archive) {
  const iso = (ms) => new Date(ms).toISOString();
  const candles = (bars) => JSON.stringify({ candles: bars.map((b) => ({ open_time: iso(b.open_ms), close_time: iso(b.close_ms), open: b.open, high: b.high, low: b.low, close: b.close })) });
  const store = kv();
  for (const [k, iv] of [["m15", "15m"], ["h1", "1h"], ["h4", "4h"], ["m5", "5m"]]) store.m.set(`market-data:v2:series:OANDA:XAUUSD|${iv}`, candles(series[k]));
  store.m.set("market-data:v2:series:OANDA:XAUUSD|1m", candles(series.m1.slice(-600)));
  const db = d1();
  db.raw.exec("CREATE TABLE ledger_bars_1m (minute_ms INTEGER PRIMARY KEY, o REAL NOT NULL, h REAL NOT NULL, l REAL NOT NULL, c REAL NOT NULL)");
  db.raw.exec("CREATE TABLE engine_decisions (decision_key TEXT PRIMARY KEY, bar_close TEXT NOT NULL, decided_at TEXT NOT NULL, stance TEXT NOT NULL, confidence REAL, source TEXT NOT NULL, decision_json TEXT NOT NULL)");
  const ins = db.raw.prepare("INSERT INTO ledger_bars_1m VALUES (?, ?, ?, ?, ?)");
  for (const b of archive) ins.run(b.open_ms, b.open, b.high, b.low, b.close);
  return { ATHENA_MODE: "record", DB: db, SIGNAL_CACHE: store };
}

test("AG-4 the record step tells a hole from a market-wide stop by the feed's 1m minutes inside the gap", async () => {
  // runs in the hours (07:00 to 20:00 UTC) of the last weekday afternoon of the market
  const end = [...S.m15].reverse().find((b) => new Date(b.close_ms).getUTCHours() === 16 && new Date(b.close_ms).getUTCMinutes() === 0).close_ms;
  const times = [end - 2 * H + 2 * M1, end - H + 2 * M1, end + 2 * M1];
  const archiveFrom = hole.open_ms - 2 * 86_400_000;
  // a hole: the 1H bar is missing from the KV series, the feed's minutes for it are in the archive
  const e1 = env(holed, S.m1.filter((b) => b.open_ms >= archiveFrom));
  for (const t of times) await runAthenaRecord(e1, { now: t });
  const rows1 = e1.DB.raw.prepare("SELECT reason, history_ok, d1 FROM athena_decisions").all();
  assert.ok(rows1.length > 0 && rows1.every((r) => r.reason === "bar_gap" && r.history_ok === 0 && r.d1 === null));
  // a market-wide stop: no minutes anywhere in the window (the 15m and 1H series and the 1m feed all stopped)
  const stopped = { ...holed, m1: without(S.m1, hole.open_ms, hole.close_ms), m15: without(S.m15, hole.open_ms, hole.close_ms) };
  const e2 = env(stopped, stopped.m1.filter((b) => b.open_ms >= archiveFrom));
  for (const t of times) await runAthenaRecord(e2, { now: t });
  const rows2 = e2.DB.raw.prepare("SELECT reason FROM athena_decisions").all();
  assert.ok(rows2.length > 0 && rows2.every((r) => r.reason !== "bar_gap"), JSON.stringify(rows2));
});
