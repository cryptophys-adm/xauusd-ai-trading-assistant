// Athena (Nexus Local, RFC #1064): the experimental management arms (momentum, atr_stop, momentum_atr), one rule at a
// time on hand-made numbers. The port is checked against the local source at nexus-local-live-2026-12-17 (f8c341a) in
// the PR (random inputs, the source's own functions); here the rules are pinned by hand. Prices are made up; 1R is 60.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ATHENA_MGMT_RULES, ATHENA_MGMT_LABEL, ATHENA_MGMT_MAPPING, trendAlignedFor, trend5mReading, causalAtr14, atrRatchetStop, tpExtendAction, athenaManageStep,
} from "../src/athena-manage.mjs";
import { athenaPaperState, athenaPaperStep, ATHENA_ARMS } from "../src/athena-paper.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const UP = { available: true, signal_dir: 1, overlay_alignment: 3, climax_exit: null };
const DOWN = { available: true, signal_dir: -1, overlay_alignment: 4, climax_exit: null };
const buy = (o = {}) => ({ side: "BUY", dir: 1, entry: 1000, stop: 940, tp: 1060, risk: 60, atr5: 4, ext: 0, stage: 0, fill_ms: 0, ...o });
const sell = (o = {}) => ({ side: "SELL", dir: -1, entry: 1000, stop: 1060, tp: 940, risk: 60, atr5: 4, ext: 0, stage: 0, fill_ms: 0, ...o });

test("AM-1 the arms are experimental, not the live version; the rules and the mapping are the ones the PR pre-registers", () => {
  assert.equal(ATHENA_MGMT_LABEL, "experimental, not the live version");
  assert.deepEqual({ ...ATHENA_MGMT_RULES }, { atr_mult: 1.5, min_step: 0.5, spot_buffer: 0.35, max_extensions: 4, extend_r: 2, lock_share: 0.85, near_time_bars: 8, max_hold_bars_5m: 864, trend_bars: 300 });
  assert.ok(Object.isFrozen(ATHENA_MGMT_RULES) && Object.isFrozen(ATHENA_MGMT_MAPPING));
  assert.equal(ATHENA_MGMT_MAPPING.length, 10);
  for (const row of ATHENA_MGMT_MAPPING) assert.ok(row.length === 2 && row.every((s) => typeof s === "string" && s.length > 0));
  const exp = ATHENA_ARMS.filter((a) => a.experimental);
  assert.deepEqual(exp.map((a) => a.manage), ["momentum", "atr_stop", "momentum_atr"]);
  assert.ok(exp.every((a) => !a.live && a.max_positions === 1));
  assert.ok(ATHENA_ARMS.filter((a) => !a.experimental).every((a) => a.manage === undefined), "the live and study arms have no management");
});

test("AM-2 the 5m trend reading is the local engine's: src/trend-signals.mjs is byte for byte engine/trend-signals.mjs at the tag, and imports nothing", () => {
  const src = read("src/trend-signals.mjs");
  assert.equal(createHash("sha256").update(src).digest("hex"), "c3e46c1206e757c51224eb5c117cb9db62eef800cea0a429c989aefbf18e6a22");
  assert.doesNotMatch(src, /^\s*import\b|\bfrom "/m);
  assert.deepEqual([...read("src/athena-manage.mjs").matchAll(/from "\.\/([^"]+)"/g)].map((m) => m[1]), ["trend-signals.mjs"]);
  // a rising 5m series reads up; fewer bars than the reading needs read unavailable; bars after `now` are not read
  const T = Date.UTC(2026, 11, 15, 8), M5 = 300_000;
  const bars = Array.from({ length: 300 }, (_, i) => { const c = 1000 + i * 0.6 + Math.sin(i / 3) * 0.8; return { open_ms: T + i * M5, close_ms: T + (i + 1) * M5, open: c - 0.3, high: c + 0.7, low: c - 0.9, close: c }; });
  const up = trend5mReading(bars, bars.at(-1).close_ms);
  assert.equal(up.available, true);
  assert.equal(up.signal_dir, 1);
  assert.equal(trend5mReading(bars.slice(0, 5), bars[4].close_ms).available, false);
  assert.deepEqual(trend5mReading(bars, bars[199].close_ms), trend5mReading(bars.slice(0, 200), bars[199].close_ms));
});

test("AM-3 the momentum test: the 5m signal on the side, 3 overlays or more, no climax against it", () => {
  assert.equal(trendAlignedFor(UP, 1), true);
  assert.equal(trendAlignedFor(UP, -1), false);
  assert.equal(trendAlignedFor({ ...UP, overlay_alignment: 2 }, 1), false);
  assert.equal(trendAlignedFor({ ...UP, climax_exit: "long_exit" }, 1), false);
  assert.equal(trendAlignedFor({ ...UP, climax_exit: "short_exit" }, 1), true);
  assert.equal(trendAlignedFor({ ...UP, available: false }, 1), false);
  assert.equal(trendAlignedFor(null, 1), false);
  assert.equal(trendAlignedFor(DOWN, -1), true);
});

test("AM-4 causalAtr14: the mean true range of the last 14 closed bars", () => {
  const bars = Array.from({ length: 20 }, (_, i) => ({ high: 101 + i, low: 99 + i, close: 100 + i }));
  // each range is 2 and each gap to the previous close is 1 above/1 below: TR = max(2, 2, 0) = 2
  assert.equal(causalAtr14(bars), 2);
  assert.equal(causalAtr14(bars.slice(0, 1)), null);
  assert.equal(causalAtr14(bars.slice(0, 5)), 2, "fewer than 15 bars: the bars there are");
});

test("AM-5 the extension: within max(0.5 ATR, 0.35R) of the target with momentum and no veto against it; the stop locks at 85% of the target distance and the target moves out 2R", () => {
  // the band is max(2, 21) = 21: 1052 is 8 short of 1060; the lock is min(60 x 0.85, max(60, 59.5)) = 51 above the entry
  assert.deepEqual(tpExtendAction(buy(), { exitPx: 1052, trend5m: UP }), { extend: true, step: 1, new_sl: 1051, new_tp: 1180 });
  // the lock stays 0.35 inside the price: 1045 - 0.35
  assert.equal(tpExtendAction(buy(), { exitPx: 1045, trend5m: UP }).new_sl, 1044.65);
  assert.equal(tpExtendAction(buy(), { exitPx: 1038, trend5m: UP }).extend, false, "22 short: outside the band");
  assert.equal(tpExtendAction(buy(), { exitPx: 1061, trend5m: UP }).extend, false, "past the target");
  assert.equal(tpExtendAction(buy(), { exitPx: 1045, trend5m: DOWN }).reason, "momentum_fading");
  assert.equal(tpExtendAction(buy(), { exitPx: 1045, trend5m: UP, vetoSide: "BUY" }).reason, "momentum_fading", "a veto on the position's side");
  assert.equal(tpExtendAction(buy(), { exitPx: 1045, trend5m: UP, vetoSide: "SELL" }).extend, true, "a veto on the other side does not stop it");
  assert.equal(tpExtendAction(buy(), { exitPx: 1045, trend5m: UP, barsHeld: 856 }).reason, "near_time_stop");
  assert.equal(tpExtendAction(buy(), { exitPx: 1045, trend5m: UP, barsHeld: 855 }).extend, true);
  assert.equal(tpExtendAction(buy({ ext: 4 }), { exitPx: 1045, trend5m: UP }).reason, "max_extensions_reached");
  // a second extension: the target 1180 is 180 out, so the lock is min(180 x 0.85, max(60, 179.5)) = 153 above the entry
  assert.deepEqual(tpExtendAction(buy({ stop: 1051, tp: 1180, ext: 1 }), { exitPx: 1170, trend5m: UP }), { extend: true, step: 2, new_sl: 1153, new_tp: 1300 });
  // the stop never widens
  assert.equal(tpExtendAction(buy({ stop: 1055 }), { exitPx: 1045, trend5m: UP }).new_sl, 1055);
  // a sell mirrors it
  assert.deepEqual(tpExtendAction(sell(), { exitPx: 948, trend5m: DOWN }), { extend: true, step: 1, new_sl: 949, new_tp: 820 });
  assert.equal(tpExtendAction(sell(), { exitPx: 955, trend5m: DOWN }).new_sl, 955.35);
  // without an ATR the band is the risk's 0.35R
  assert.equal(tpExtendAction(buy({ atr5: null }), { exitPx: 1040, trend5m: UP }).extend, true);
});

test("AM-6 the ATR trail: the peak since the entry less 1.5 ATR, kept only if it improves the stop by 0.5, lies beyond the entry and stays 0.35 inside the price", () => {
  const since = [{ high: 1030, low: 1010 }, { high: 1042, low: 1025 }];
  // peak 1042 - 6 = 1036
  assert.equal(atrRatchetStop(buy({ stop: 1008 }), { exitPx: 1040, m5Since: since }), 1036);
  assert.equal(atrRatchetStop(buy({ stop: 1035.6 }), { exitPx: 1040, m5Since: since }), null, "an improvement under 0.5");
  assert.equal(atrRatchetStop(buy({ stop: 1035.5 }), { exitPx: 1040, m5Since: since }), 1036);
  assert.equal(atrRatchetStop(buy({ stop: 1008 }), { exitPx: 1036.2, m5Since: since }), null, "within 0.35 of the price");
  assert.equal(atrRatchetStop(buy({ stop: 940, atr5: 30 }), { exitPx: 1040, m5Since: since }), null, "not beyond the entry: 1042 - 45");
  assert.equal(atrRatchetStop(sell({ stop: 992 }), { exitPx: 960, m5Since: [{ high: 975, low: 958 }] }), 964);
  // without a price the peak is the bars' and the entry
  assert.equal(atrRatchetStop(buy({ stop: 1008 }), { m5Since: since }), 1036);
});

test("AM-7 one step: momentum extends only; atr_stop trails only after the first lock; momentum_atr extends first, else trails", () => {
  const ctx = { exitPx: 1052, clockMs: 0, trend5m: UP, vetoSide: null, m5Since: [{ high: 1046, low: 1030 }] };
  const m = buy();
  assert.deepEqual(athenaManageStep("momentum", m, ctx), { kind: "extend", step: 1 });
  assert.deepEqual([m.stop, m.tp, m.ext, m.set_by], [1051, 1180, 1, "ext_lock"]);
  assert.equal(athenaManageStep("momentum", buy({ stage: 2, stop: 1008 }), { ...ctx, trend5m: DOWN }), null, "momentum never trails");
  assert.equal(athenaManageStep("atr_stop", buy({ stage: 0 }), ctx), null, "no trail before the first lock");
  const a = buy({ stage: 1, stop: 1001 });
  assert.deepEqual(athenaManageStep("atr_stop", a, ctx), { kind: "trail" });
  assert.deepEqual([a.stop, a.tp, a.set_by], [1046, 1060, "atr_trail"], "the peak (the price, 1052) - 6; the target stays");
  const both = buy({ stage: 2, stop: 1008 });
  assert.deepEqual(athenaManageStep("momentum_atr", both, ctx), { kind: "extend", step: 1 });
  assert.equal(both.set_by, "ext_lock");
  const fade = buy({ stage: 2, stop: 1008 });
  assert.deepEqual(athenaManageStep("momentum_atr", fade, { ...ctx, trend5m: DOWN }), { kind: "trail" });
  assert.equal(fade.set_by, "atr_trail");
});

const M1 = 60_000, T0 = Date.UTC(2026, 11, 15, 10, 0, 0);
const bar = (i, o, h, l, c) => ({ open_ms: T0 + i * M1, close_ms: T0 + (i + 1) * M1, open: o, high: h, low: l, close: c });
const sig = { id: "S", side: "BUY", entry: 1000, stop: 940, tp: 1060, issued_ms: T0 + M1, expires_ms: T0 + M1 + 900_000 };
function runArm(bars, manage, ctx) {
  const st = athenaPaperState({ spread: 0, manage });
  const decide = () => ({ close_ms: T0 + M1, signal: sig });
  const events = [];
  for (const b of bars) events.push(...athenaPaperStep(st, b, decide, ctx).events);
  return { st, closes: events.filter((e) => e.kind === "close") };
}

test("AM-8 in the paper step: an extension carries the target past 1R and names the exit; the live arm on the same bars is untouched", () => {
  const ctx = () => ({ trend5m: UP, vetoSide: null, m5Since: [], atr5: 4 });
  const bars = [bar(0, 1000, 1000, 1000, 1000), bar(1, 1000, 1046, 999, 1045), bar(2, 1045, 1100, 1046, 1095), bar(3, 1095, 1181, 1094, 1170)];
  const live = runArm(bars, null, ctx);
  assert.deepEqual(live.closes.map((e) => [e.exit_reason, e.r]), [["target", 1]], "the live arm: 1R at bar 2");
  const mom = runArm(bars, "momentum", ctx);
  // bar 1 closes 15 short of 1060: the target moves to 1180 (the stop to 1044.65, 0.35 under the price); bar 3 reaches 1180
  assert.deepEqual(mom.closes.map((e) => [e.exit_reason, e.r]), [["target_ext", 3]]);
  // the extension's lock, hit
  const back = runArm([bars[0], bars[1], bar(2, 1045, 1049, 1046, 1048), bar(3, 1048, 1050, 1040, 1041)], "momentum", ctx);
  assert.deepEqual(back.closes.map((e) => [e.exit_reason, Math.round(e.r * 100) / 100]), [["ext_lock", 0.74]]);
  // an arm with management but no context runs as the live arm does
  assert.deepEqual(runArm(bars, "momentum", null).closes.map((e) => [e.exit_reason, e.r]), [["target", 1]]);
});

test("AM-9 in the paper step: the ATR trail after the first lock names its exit", () => {
  const ctx = (clock) => ({ trend5m: DOWN, vetoSide: null, m5Since: clock >= T0 + 2 * M1 ? [{ high: 1050, low: 1020 }] : [], atr5: 4 });
  // bar 1 reaches +20 (the second lock: stop 1008) and closes at 1048; the peak 1050 trails the stop to 1044; bar 2 falls to it
  const { closes } = runArm([bar(0, 1000, 1000, 1000, 1000), bar(1, 1000, 1050, 999, 1048), bar(2, 1048, 1049, 1040, 1041)], "atr_stop", ctx);
  assert.deepEqual(closes.map((e) => [e.exit_reason, Math.round(e.r * 1000) / 1000]), [["atr_trail", Math.round((44 / 60) * 1000) / 1000]]);
});
