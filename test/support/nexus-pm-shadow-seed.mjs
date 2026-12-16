// The Algo Labs PM shadow section's fixtures (test/fixtures/nexus-pm-shadow/*.json): GET /api/algo-labs → pm_shadow,
// composed exactly as readAlPmShadowSummary composes it (src/al-pm-shadow.mjs, PR-ALI1b) from the shadow's own pure
// functions (shadowSummary, shadowPositions, shadowGate, lastRunOf) over synthetic al_pm_shadow rows from a seeded
// generator. The rows are stated here (a seed, not a capture); the R values are illustrative. No ticket and no price
// reach a fixture: the tickets below exist only as the generator's row keys, as in D1.
//   pm-shadow.json            record, 40 closed positions in the window (3 owner-modified, 1 skipped whole for no_r,
//                             2 with no TP), 2 open and tracking; trail with enough acted rows inside the draft thresholds,
//                             tp_extend outside on its added drawdown, time_36 worse than Omega, the rest collecting.
//   pm-shadow-collecting.json the first 7 positions only: every gate family collecting.
//   pm-shadow-run-failed.json the same rows, the last run no_broker_bars (a run status, not a skip).
//   pm-shadow-off.json        AL_INTEGRATION pm_shadow off: readAlPmShadowSummary's own empty body.
// Regenerate: node test/support/nexus-pm-shadow-seed.mjs --write
import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AL_PM_FAMILIES, AL_PM_SHADOW_RETENTION_DAYS, AL_PM_SOURCES, lastRunOf, pooledGate, readAlPmShadowSummary, shadowGate, shadowPositions, shadowSummary, sourceBlock } from "../../src/al-pm-shadow.mjs";

export const PM_SHADOW_FILES = { "pm-shadow.json": "mixed", "pm-shadow-collecting.json": "collecting", "pm-shadow-run-failed.json": "runFailed", "pm-shadow-off.json": "off" };
export const PM_SEED_NOW = Date.parse("2026-12-10T10:40:00.000Z");
const M5 = 300_000;

function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const r3 = (x) => Math.round(x * 1000) / 1000;
// Per family: the share of positions where it acts, its mean change when it acts, the spread, and its usual added drawdown.
const PLAN = {
  veto: { act: 0.3, mean: 0.12, sd: 0.3, dd: 0.18 },
  be_1r: { act: 0.6, mean: 0.28, sd: 0.45, dd: 0.25 },
  time_36: { act: 0.3, mean: -0.12, sd: 0.25, dd: 0.17 },
  tp1_hybrid: { act: 0.55, mean: 0.1, sd: 0.4, dd: 0.6 },
  trail: { act: 0.9, mean: 0.29, sd: 0.22, dd: 0.95 },
  tp_extend: { act: 0.85, mean: 0.17, sd: 0.35, dd: 1.33 },
  combined: { act: 0.95, mean: 0.25, sd: 0.5, dd: 1.48 },
};
const TP_FAMILIES = new Set(["tp1_hybrid", "trail", "tp_extend"]);

/** The synthetic shadow rows: outcome and skip rows of closed positions, the open positions' context and decision rows. */
export function pmShadowRows({ count = 40 } = {}) {
  const rnd = mulberry32(20261210);
  const outcomes = [], skips = [], seqs = {};
  let seq = 1;
  for (let i = 0; i < count; i += 1) {
    const ticket = 900_001 + i;
    const at = PM_SEED_NOW - (count - i) * 7 * 3_600_000;
    const side = rnd() < 0.5 ? "BUY" : "SELL";
    const owner = i % 13 === 5 ? 1 : 0;
    seqs[ticket] = seq; seq += 3;
    if (i === 11) { skips.push({ ticket, side, family: "*", reason: "no_r", owner_modified: owner, at_ms: at }); continue; }
    const noTp = i === 4 || i === 23;
    const actual = r3(rnd() < 0.42 ? -1 + rnd() * 0.1 : -0.3 + rnd() * 2.6);
    const closeBar = 3 + Math.floor(rnd() * 32);
    let bumped = false;
    for (const f of AL_PM_FAMILIES) {
      if (noTp && TP_FAMILIES.has(f)) { skips.push({ ticket, side, family: f, reason: "no_tp", owner_modified: owner, at_ms: at }); continue; }
      const p = PLAN[f];
      const acted = rnd() < p.act;
      if (!acted) { outcomes.push({ ticket, side, family: f, bars_held: closeBar, actual_r: actual, cf_r: actual, delta_r: 0, added_dd_r: 0, owner_modified: owner, reason: "actual", at_ms: at }); continue; }
      const z = (rnd() + rnd() + rnd() - 1.5) * 2;
      let delta = r3(p.mean + z * p.sd);
      if (f === "trail" && delta < 0 && rnd() < 0.85) delta = r3(Math.abs(delta) * 0.5);
      const runner = TP_FAMILIES.has(f) || f === "combined";
      const bars = runner ? Math.min(36, closeBar + Math.floor(rnd() * 10)) : Math.max(1, Math.floor(closeBar * (0.3 + rnd() * 0.6)));
      let dd = r3(rnd() * p.dd * 0.7);
      if (!bumped && (f === "tp_extend" || f === "combined") && i === 17) { dd = p.dd; bumped = true; }
      if (f === "trail" && i === 29) dd = p.dd;
      outcomes.push({ ticket, side, family: f, bars_held: bars, actual_r: actual, cf_r: r3(actual + delta), delta_r: delta, added_dd_r: dd, owner_modified: owner, reason: "acted", at_ms: at });
    }
  }
  const open = [
    { ticket: 900_101, side: "BUY", owner_modified: 0, bars: 14, last_bar_ms: PM_SEED_NOW - M5 },
    { ticket: 900_102, side: "SELL", owner_modified: 0, bars: 5, last_bar_ms: PM_SEED_NOW - 2 * M5 },
  ];
  seqs[900_101] = seq; seq += 2; seqs[900_102] = seq;
  const decisions = [
    { ticket: 900_101, family: "be_1r", action: "stop_to_be", would_stop_r: 0, bar_ms: PM_SEED_NOW - 6 * M5 },
    { ticket: 900_101, family: "tp1_hybrid", action: "lock_sl_plus", would_stop_r: 0.4, bar_ms: PM_SEED_NOW - 3 * M5 },
    { ticket: 900_101, family: "trail", action: "trail_stop", would_stop_r: 0.7, bar_ms: PM_SEED_NOW - M5 },
    { ticket: 900_101, family: "combined", action: "trail_stop", would_stop_r: 0.7, bar_ms: PM_SEED_NOW - M5 },
  ];
  return { outcomes, skips, open, decisions, seqs };
}

/** The pm_shadow body of a set of rows, as readAlPmShadowSummary builds it (mode record). */
export function pmShadowBody({ outcomes, skips, open, decisions, seqs }, lastRun = { status: "recorded" }) {
  return {
    mode: "record", ...shadowSummary(outcomes, skips), tracking: open.length, window_days: AL_PM_SHADOW_RETENTION_DAYS,
    positions: shadowPositions({ closed: outcomes, skips, open, decisions, seqs }),
    last_run: { ...lastRunOf(lastRun), at: new Date(PM_SEED_NOW - 5 * 60_000).toISOString() },
    gate: shadowGate(outcomes),
    // the widening's per-source blocks (PR 2): these rows are all live; the added arms are empty until their PRs
    by_source: Object.fromEntries(AL_PM_SOURCES.map((src) => [src, src === "live" ? sourceBlock(outcomes, skips) : sourceBlock([], [])])),
    pooled: pooledGate({}),
  };
}

export async function seedPmShadow() {
  const all = pmShadowRows();
  const firstTickets = new Set([...new Set([...all.outcomes, ...all.skips].map((r) => r.ticket))].slice(0, 7));
  const few = { ...all, outcomes: all.outcomes.filter((r) => firstTickets.has(r.ticket)), skips: all.skips.filter((r) => firstTickets.has(r.ticket)), open: all.open.slice(0, 1), decisions: all.decisions.filter((d) => d.ticket === all.open[0].ticket) };
  return {
    mixed: pmShadowBody(all),
    collecting: pmShadowBody(few),
    runFailed: pmShadowBody(all, { status: "skipped", reason: "no_broker_bars" }),
    off: await readAlPmShadowSummary({}, { now: PM_SEED_NOW }),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const dir = new URL("../fixtures/nexus-pm-shadow/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  const out = await seedPmShadow();
  for (const [name, key] of Object.entries(PM_SHADOW_FILES)) writeFileSync(new URL(name, dir), JSON.stringify(out[key], null, 2) + "\n");
}
