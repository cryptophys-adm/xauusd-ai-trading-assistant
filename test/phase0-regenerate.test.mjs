// F5 (#932): the Phase 0 summaries of #899 can be regenerated (scripts/studies/phase0-regenerate.mjs). Synthetic KV values
// only (generateSyntheticBars), no network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { regenerate, diffNumbers, windowOf, runCli, PHASE0_SERIES, PHASE0_END, COMMITTED } from "../scripts/studies/phase0-regenerate.mjs";
import { generateSyntheticBars } from "../scripts/price-projection-study.mjs";

const SECS = { "15m": 900, "1h": 3600, "4h": 14400, "1D": 86400 };
const END = Date.parse(PHASE0_END);
// A KV-like value per timeframe: `n` candles (the rolling series' fixed size) ending at PHASE0_END, or `shift` bars later
// (the same series read later: later candles in, the earliest out).
function kvValue(tf, { n = 260, shift = 0, seed = 7 } = {}) {
  const s = SECS[tf];
  const bars = generateSyntheticBars({ count: n, intervalS: s, seed });
  const lastClose = Math.floor(END / (s * 1000)) * s * 1000 + shift * s * 1000;
  const first = lastClose - n * s * 1000;
  return { series: `OANDA:XAUUSD|${tf}`, candles: bars.map((b, i) => ({ ...b, open_time: new Date(first + i * s * 1000).toISOString(), close_time: new Date(first + (i + 1) * s * 1000).toISOString() })) };
}
const seriesOf = (opts) => Object.fromEntries(PHASE0_SERIES.map((x) => [x.kv, kvValue(x.kv, opts)]));

test("F5-1 the regenerated summaries have the committed summaries' shape (timeframes, keys, study fields)", () => {
  const out = regenerate(seriesOf({}));
  const committed = { lei: JSON.parse(fs.readFileSync(COMMITTED.lei, "utf8")), projection: JSON.parse(fs.readFileSync(COMMITTED.projection, "utf8")) };
  for (const k of ["lei", "projection"]) {
    assert.deepEqual(Object.keys(out[k]).sort(), Object.keys(committed[k]).sort(), k);
    assert.deepEqual(Object.keys(out[k].timeframes), Object.keys(committed[k].timeframes), `${k} timeframes`);
  }
  for (const tf of Object.keys(committed.lei.timeframes)) {
    assert.deepEqual(Object.keys(out.lei.timeframes[tf]).sort(), Object.keys(committed.lei.timeframes[tf]).sort(), tf);
    assert.deepEqual(Object.keys(out.lei.timeframes[tf].reclaim_only.summary).sort(), Object.keys(committed.lei.timeframes[tf].reclaim_only.summary).sort());
  }
  for (const tf of Object.keys(committed.projection.timeframes)) {
    assert.deepEqual(Object.keys(out.projection.timeframes[tf].report).sort(), Object.keys(committed.projection.timeframes[tf].report).sort(), tf);
  }
});

test("F5-2 the same input reproduces itself exactly (complete windows, no number differs); a rolled input is flagged incomplete and differs", () => {
  const first = regenerate(seriesOf({}));
  const needed = { lei: first.lei, projection: first.projection };
  const again = regenerate(seriesOf({}), { needed });
  assert.ok(Object.values(again.reproduction).every((r) => r.complete), JSON.stringify(again.reproduction));
  assert.deepEqual(diffNumbers(first.lei.timeframes, again.lei.timeframes), []);
  assert.deepEqual(diffNumbers(first.projection.timeframes, again.projection.timeframes), []);
  // KV read a day later: the series rolled (later candles in, the earliest out). Cut at the same end, the window is short.
  const rolled = regenerate(seriesOf({ shift: 30 }), { needed });
  assert.ok(Object.values(rolled.reproduction).every((r) => !r.complete), "a rolled window is incomplete");
  assert.ok(diffNumbers(first.lei.timeframes, rolled.lei.timeframes).length > 0, "and its figures differ");
});

test("F5-3 windowOf: candles closed by the end, the last N, in order; the output carries no price", () => {
  const v = kvValue("15m", { n: 50, shift: 10 });
  const w = windowOf(v, { endIso: PHASE0_END, count: 20 });
  assert.equal(w.length, 20);
  assert.ok(w.every((c) => Date.parse(c.close_time) <= END));
  assert.ok(w.every((c, i) => !i || Date.parse(c.open_time) > Date.parse(w[i - 1].open_time)));
  const out = regenerate(seriesOf({ n: 120 }));
  const text = JSON.stringify(out);
  for (const k of ['"open"', '"high"', '"low"', '"close"', '"price"']) assert.ok(!text.includes(k), k);
});

test("F5-4 the CLI: refused without an input; --kv-dir reads the four files, writes the summaries and --check counts the differences", async () => {
  const logs = [];
  assert.equal((await runCli([], { log: (x) => logs.push(x) })).status, 1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phase0-"));
  for (const [tf, v] of Object.entries(seriesOf({ n: 120 }))) fs.writeFileSync(path.join(dir, `${tf}.json`), JSON.stringify(v));
  const outDir = path.join(dir, "out");
  const r = await runCli(["--kv-dir", dir, "--out-dir", outDir, "--check"], { log: (x) => logs.push(x) });
  assert.equal(r.status, 0);
  for (const f of ["lei-phase0-summary.json", "projection-phase0-summary.json", "reproduction.json"]) assert.ok(fs.existsSync(path.join(outDir, f)), f);
  assert.ok(Object.values(r.reproduction).every((x) => !x.complete), "synthetic input never covers #899's windows");
  assert.ok(r.differing.lei.length > 0 && r.differing.projection.length > 0);
  assert.ok(logs.some((l) => l.includes("INCOMPLETE")));
});
