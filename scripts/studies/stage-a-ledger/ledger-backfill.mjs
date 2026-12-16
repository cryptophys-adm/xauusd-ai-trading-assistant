#!/usr/bin/env node
// RFC #943 stage A, widening study (the owner 2026-12-16 via the orchestrator: "Perluas definisi posisi"; the
// orchestrator's go of 09:57Z: "First: the read-only ledger backfill study ... It also tells us whether the ledger arm is
// worth building"). Offline and read-only: nothing in src, no writes. It reads saved query results (D1 signal_ledger,
// ledger_bars_1m and omega_intents SELECTs) and prints R, counts, times and labels only (assertPriceFree).
//
// The question: on the Decision Engine's own closed signals (the decision ledger), how often would the two stage A
// families that need no Algo Labs context have acted, and with what effect, against a plain baseline?
//   baseline  the original stop and a full close at TP1; no breakeven, no time stop, no veto (how stage A reads
//             Omega's single TP). The ledger's own management (progressive stop, TP2, SL+) is not used as "actual".
//   be_1r     the baseline with the stop moved to entry once the trade has reached +1R (from the next 1m bar on)
//   time_36   the baseline closed at the end of the 36th 5m bar (Algo Labs' max hold; bar 1 holds the fill)
// The other four families (veto, tp1_hybrid, trail, tp_extend) need Algo Labs' per-bar veto_side and trend_5m, which no
// table keeps, so they cannot be backfilled (the proposal's PR 1 starts that log).
//
// Conventions, as stage A (src/al-pm-shadow.mjs): R is the trade's own entry and stop distance; a family "acted" when its
// own trigger made the exit; delta = family R - baseline R; added drawdown = max(0, family MAE - baseline MAE); the gate
// reads the acted rows only (AL_PM_GATE: 30 acted, mean delta > 0, one-sided sign-test p < 0.05, added DD <= 1R).
// Bars are the feed's 1m bars (ledger_bars_1m), scanned from the minute after the fill; a bar that touches both the
// stop and the target counts as stopped first. R is gross (no spread or commission), as the baseline is too.
// `overlaps_live`: a done live open / place_limit intent on the same side issued within the signal's 15m bar; those rows
// are reported but left out of the ledger arm's gate (the orchestrator, 2026-12-16).
//
// Usage:
//   node scripts/studies/stage-a-ledger/ledger-backfill.mjs --ledger <ledger.json> --bars <bars.json> --intents <intents.json> [--md <out.md>]
// ledger.json: signal_ledger rows {id, side, entry, stop, tp1, filled_at, opened_at, ambiguous, trading_mode}
// bars.json: ledger_bars_1m rows {minute_ms, o, h, l, c}; intents.json: {side, signal_issued_ms} of done open/place_limit.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { assertPriceFree } from "../../quant-replay-cli.mjs";

// ---- PURE BLOCK START (self-contained: no imports; the same text ran in the Cloudflare API sandbox) ----
const STUDY = "cryptophys.stage-a-ledger-backfill.v1";
const M1 = 60000, M5 = 300000, M15 = 900000;
const HORIZON_BARS_5M = 36;
const MAX_HOLD_MS = 7 * 86400000;
const GATE = { min_acted: 30, mean_delta_r_gt: 0, sign_p_lt: 0.05, max_added_dd_r: 1 };
const fin = (x) => typeof x === "number" && Number.isFinite(x);
const r3 = (x) => (fin(x) ? Math.round(x * 1000) / 1000 : null);

function signTestP(k, n) {
  if (!(n > 0)) return null;
  let p = 0, c = 1;
  for (let i = 0; i <= n; i += 1) { if (i > 0) c = (c * (n - i + 1)) / i; if (i >= k) p += c; }
  return r3(p / 2 ** n);
}

/** Pure: the plain baseline and the be_1r and time_36 arms of one trade over its 1m bars (sorted by minute_ms). */
function replayTrade(t, bars) {
  const dir = t.side === "BUY" ? 1 : t.side === "SELL" ? -1 : 0;
  const entry = Number(t.entry), stop = Number(t.stop), tp1 = Number(t.tp1);
  const fillMs = Date.parse(t.filled_at);
  const risk = dir * (entry - stop);
  if (!dir || !(risk > 0) || !fin(fillMs) || !(dir * (tp1 - entry) > 0)) return { ok: false, reason: "geometry" };
  const fillMin = Math.floor(fillMs / M1) * M1;
  const horizonEnd = Math.floor(fillMs / M5) * M5 + HORIZON_BARS_5M * M5;
  const toR = (px) => (dir * (px - entry)) / risk;
  const fav = (b) => (dir === 1 ? b.h : b.l), adv = (b) => (dir === 1 ? b.l : b.h);
  const hits = (b, level) => (dir === 1 ? b.l <= level : b.h >= level);
  const reaches = (b, level) => (dir === 1 ? b.h >= level : b.l <= level);
  const arms = {
    baseline: { stop, done: false, r: null, exit: null, mae: 0, acted: false, ms: null },
    be_1r: { stop, done: false, r: null, exit: null, mae: 0, acted: false, ms: null, armed: false },
    time_36: { stop, done: false, r: null, exit: null, mae: 0, acted: false, ms: null },
  };
  const oneR = entry + dir * risk;
  let n = 0;
  for (const b of bars) {
    if (b.minute_ms <= fillMin) continue;
    if (b.minute_ms - fillMin > MAX_HOLD_MS) break;
    n += 1;
    for (const [name, a] of Object.entries(arms)) {
      if (a.done) continue;
      // the time stop: the bar that would start at or after the horizon is never entered; out at the last close before it
      if (name === "time_36" && b.minute_ms >= horizonEnd) { a.done = true; a.acted = true; a.exit = "time_36"; a.r = a.lastClose; a.ms = b.minute_ms; continue; }
      a.mae = Math.max(a.mae, -toR(adv(b)));
      if (hits(b, a.stop)) { a.done = true; a.r = toR(a.stop); a.exit = a.armed && a.stop === entry ? "breakeven" : "stopped"; a.acted = a.exit === "breakeven"; a.ms = b.minute_ms; continue; }
      if (reaches(b, tp1)) { a.done = true; a.r = toR(tp1); a.exit = "target_hit"; a.ms = b.minute_ms; continue; }
      a.lastClose = toR(b.c);
      if (name === "be_1r" && !a.armed && reaches(b, oneR)) { a.armed = true; a.stop = entry; }
    }
    if (arms.baseline.done && arms.be_1r.done && arms.time_36.done) break;
  }
  if (!arms.baseline.done) return { ok: false, reason: n ? "unresolved" : "no_bars" };
  // A family that did not act takes the baseline's outcome (as stage A: no trigger, the actual R).
  for (const name of ["be_1r", "time_36"]) {
    const a = arms[name];
    if (!a.done || !a.acted) { a.r = arms.baseline.r; a.exit = arms.baseline.exit; a.mae = arms.baseline.mae; a.acted = false; }
  }
  const row = (a) => ({ r: r3(a.r), exit: a.exit, acted: a.acted, mae_r: r3(a.mae) });
  const base = row(arms.baseline);
  const fam = (name) => { const x = row(arms[name]); return { ...x, delta_r: r3(x.r - base.r), added_dd_r: r3(Math.max(0, x.mae_r - base.mae_r)) }; };
  return { ok: true, tp1_r: r3(toR(tp1)), baseline: base, be_1r: { ...fam("be_1r"), armed: arms.be_1r.armed }, time_36: fam("time_36"), bars: n };
}

/** Pure: the overlap flag: a live open / place_limit on the same side issued inside the signal's 15m bar. */
function overlapsLive(t, intents) {
  const at = Date.parse(t.opened_at);
  if (!fin(at)) return false;
  const bar = Math.floor(at / M15) * M15;
  return intents.some((i) => i.side === t.side && fin(Number(i.signal_issued_ms)) && Number(i.signal_issued_ms) >= bar - M15 && Number(i.signal_issued_ms) < bar + 2 * M15);
}

/** Pure: per family over rows, stage A's summary fields and the gate over the acted rows. */
function familySummary(rows, family) {
  const all = rows.map((x) => x[family]);
  const acted = all.filter((x) => x.acted);
  const d = acted.map((x) => x.delta_r);
  const pos = d.filter((x) => x > 1e-9).length, neg = d.filter((x) => x < -1e-9).length;
  const mean = d.length ? r3(d.reduce((s, x) => s + x, 0) / d.length) : null;
  const p = pos + neg > 0 ? signTestP(pos, pos + neg) : null;
  const dd = acted.length ? r3(Math.max(...acted.map((x) => x.added_dd_r))) : null;
  const enough = acted.length >= GATE.min_acted;
  return {
    n: all.length, n_acted: acted.length, acted_rate: all.length ? r3(acted.length / all.length) : null,
    mean_delta_r_acted: mean, mean_delta_r_all: all.length ? r3(all.reduce((s, x) => s + x.delta_r, 0) / all.length) : null,
    better: pos, worse: neg, sign_p: p, worst_added_dd_r: dd,
    passes: enough ? mean > GATE.mean_delta_r_gt && p != null && p < GATE.sign_p_lt && dd <= GATE.max_added_dd_r : null,
  };
}

/** Pure: the whole study from the three extracts. Output: R, counts, times and labels only. */
function runStudy(ledger, bars, intents, { since = null } = {}) {
  const sorted = [...bars].map((b) => ({ minute_ms: Number(b.minute_ms), h: Number(b.h), l: Number(b.l), c: Number(b.c) })).sort((a, b) => a.minute_ms - b.minute_ms);
  const startIdx = (ms) => { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m].minute_ms < ms) lo = m + 1; else hi = m; } return lo; };
  const firstBar = sorted.length ? sorted[0].minute_ms : null;
  const rows = [], dropped = {};
  for (const t of ledger) {
    const fillMs = Date.parse(t.filled_at);
    if (since && !(fillMs >= Date.parse(since))) { dropped.before_window = (dropped.before_window ?? 0) + 1; continue; }
    if (!fin(fillMs) || firstBar == null || Math.floor(fillMs / M1) * M1 < firstBar - M1) { dropped.no_bars = (dropped.no_bars ?? 0) + 1; continue; }
    const i = startIdx(Math.floor(fillMs / M1) * M1);
    const res = replayTrade(t, sorted.slice(i, i + MAX_HOLD_MS / M1 + 2));
    if (!res.ok) { dropped[res.reason] = (dropped[res.reason] ?? 0) + 1; continue; }
    rows.push({ fill: new Date(fillMs).toISOString(), side: t.side, mode: t.trading_mode ?? null, ambiguous: Number(t.ambiguous) === 1, overlaps_live: overlapsLive(t, intents), ...res });
  }
  const arm = rows.filter((x) => !x.overlaps_live);
  const out = { study: STUDY, units: "R (gross)", bars_from: firstBar == null ? null : new Date(firstBar).toISOString(), trades_in: ledger.length, replayed: rows.length, dropped, overlaps_live: rows.length - arm.length, gate: GATE, families: {}, families_with_overlap: {}, baseline: {} };
  for (const f of ["be_1r", "time_36"]) { out.families[f] = familySummary(arm, f); out.families_with_overlap[f] = familySummary(rows, f); }
  const exits = {};
  for (const x of arm) exits[x.baseline.exit] = (exits[x.baseline.exit] ?? 0) + 1;
  const tp1s = arm.map((x) => x.tp1_r).sort((a, b) => a - b);
  out.baseline = { n: arm.length, mean_r: arm.length ? r3(arm.reduce((s, x) => s + x.baseline.r, 0) / arm.length) : null, exits, median_tp1_r: tp1s.length ? tp1s[Math.floor(tp1s.length / 2)] : null, be_armed: arm.filter((x) => x.be_1r.armed).length };
  out.rows = rows.map((x) => ({ fill: x.fill, side: x.side, mode: x.mode, overlaps_live: x.overlaps_live, tp1_r: x.tp1_r, baseline_r: x.baseline.r, baseline_exit: x.baseline.exit, be_1r: [x.be_1r.r, x.be_1r.acted, x.be_1r.delta_r, x.be_1r.added_dd_r], time_36: [x.time_36.r, x.time_36.acted, x.time_36.delta_r, x.time_36.added_dd_r] }));
  return out;
}
// ---- PURE BLOCK END ----

export { STUDY, signTestP, replayTrade, overlapsLive, familySummary, runStudy };

/** The pure block's text and its sha256, so a run elsewhere (the API sandbox) can show it ran the same code. */
export function pureBlock() {
  const src = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const a = src.indexOf("// ---- PURE BLOCK START"), b = src.indexOf("// ---- PURE BLOCK END ----");
  const text = src.slice(a, b + "// ---- PURE BLOCK END ----".length);
  return { text, sha256: createHash("sha256").update(text).digest("hex") };
}

/** Pure: the report as Markdown (R and counts only). */
export function toMarkdown(out) {
  const L = [`# Stage A widening: decision-ledger backfill (${out.study})`, "", `Trades in: ${out.trades_in}; replayed: ${out.replayed}; overlapping a live position: ${out.overlaps_live}; dropped: ${JSON.stringify(out.dropped)}. Bars from ${out.bars_from}.`, "", `Baseline (stop or a full close at TP1), ledger arm: n ${out.baseline.n}, mean ${out.baseline.mean_r} R, exits ${JSON.stringify(out.baseline.exits)}, median TP1 ${out.baseline.median_tp1_r} R, reached +1R ${out.baseline.be_armed}.`, "", "| Family | n | acted | rate | mean ΔR (acted) | mean ΔR (all) | better / worse | sign p | worst added DD | passes |", "|---|---|---|---|---|---|---|---|---|---|"];
  for (const [f, s] of Object.entries(out.families)) L.push(`| ${f} | ${s.n} | ${s.n_acted} of ${out.gate.min_acted} | ${s.acted_rate} | ${s.mean_delta_r_acted} | ${s.mean_delta_r_all} | ${s.better} / ${s.worse} | ${s.sign_p} | ${s.worst_added_dd_r} | ${s.passes} |`);
  L.push("", "With the overlapping rows (information only):", "");
  for (const [f, s] of Object.entries(out.families_with_overlap)) L.push(`- ${f}: n ${s.n}, acted ${s.n_acted}, mean ΔR (acted) ${s.mean_delta_r_acted}, better / worse ${s.better} / ${s.worse}, sign p ${s.sign_p}`);
  return L.join("\n") + "\n";
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n, d = null) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
  const out = assertPriceFree(runStudy(read(arg("--ledger")), read(arg("--bars")), read(arg("--intents")), { since: arg("--since") }), "ledger backfill");
  out.pure_block_sha256 = pureBlock().sha256;
  const md = arg("--md");
  if (md) fs.writeFileSync(md, toMarkdown(out));
  process.stdout.write(JSON.stringify({ ...out, rows: undefined }, null, 2) + "\n");
}
