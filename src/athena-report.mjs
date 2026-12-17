// Athena (Nexus Local, RFC #1064), NL-2: the report behind the owner's Athena pages. R only: no price, level or account
// figure. Read-only over the record-only tables of src/athena-record.mjs and, for the comparison, ledger_omega4 (Omega's
// realised R). Nothing reads this module but the three owner-only routes:
//   GET /api/athena/reading   the latest 15m reading and the last decisions
//   GET /api/athena/ledger    a variant's paper positions and totals (1 position is the variant of record, NL-D4), or
//                             an experimental arm's (?arm=momentum|atr_stop|momentum_atr; experimental, not the live version)
//   GET /api/athena/compare   weekly R beside Omega and the 1H-trend baseline, and the stage-1 gate's progress (NL-D2)
import { ATHENA_WEIGHTS, ATHENA_TFS, ATHENA_SOURCE } from "./athena-engine.mjs";
import { ATHENA_COST_MULTIPLE, ATHENA_ARMS } from "./athena-paper.mjs";
import { ATHENA_MGMT_LABEL } from "./athena-manage.mjs";
import { athenaMode, ensureAthenaTables } from "./athena-record.mjs";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const r3 = (v) => (isNum(v) ? Math.round(v * 1000) / 1000 : null);
const iso = (ms) => (isNum(ms) ? new Date(ms).toISOString() : null);
const num = (v) => (v === null || v === undefined ? null : Number(v));

export const ATHENA_GATE = Object.freeze({ weeks: 8, resolved_5: 100, variant_of_record: 1, bootstrap: Object.freeze({ resamples: 5000, mean_block_days: 5, seed: 1064 }) });
export const ATHENA_EXITS = Object.freeze(["lock1", "lock2", "lock3", "target", "stop", "time", "opposite", "day_limit"]);
/** The live version the 1-position arm copies (additive field of the ledger and the comparison; #1064, item 4). */
export const ATHENA_LIVE_VERSION = Object.freeze({ variant: 1, tag: ATHENA_SOURCE.live_tag, commit: ATHENA_SOURCE.engine_commit });
/** The experimental management arms by their plan name (the API's `arm`) and their key in the tables. */
export const ATHENA_EXPERIMENTAL = Object.freeze(ATHENA_ARMS.filter((a) => a.experimental).map((a) => Object.freeze({ arm: a.plan, key: a.arm })));
const EXPERIMENTAL_EXITS = ["target_ext", "ext_lock", "atr_trail"];
const CARD_COLS = [["D1", "d1"], ["H4", "h4"], ["H1", "h1"], ["M15", "m15"], ["KEY_LEVELS", "key_levels"], ["REGIME", "regime"], ["TREND_TF", "trend_tf"]];

/** Pure: totals of closed R in close order. */
export function athenaTotals(rs) {
  const r = rs.filter(isNum);
  let cum = 0, peak = 0, dd = 0, run = 0, longest = 0;
  for (const x of r) {
    cum += x; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum);
    run = x < 0 ? run + 1 : 0; longest = Math.max(longest, run);
  }
  const win = r.filter((x) => x > 0).reduce((s, x) => s + x, 0), loss = -r.filter((x) => x < 0).reduce((s, x) => s + x, 0);
  return {
    trades: r.length, win_pct: r.length ? Math.round((100 * r.filter((x) => x > 0).length) / r.length) : null,
    e: r.length ? r3(cum / r.length) : null, pf: loss > 0 ? r2(win / loss) : null,
    net_r: r2(cum) ?? 0, max_dd_r: r2(dd) ?? 0, longest_losing_run: longest,
  };
}

/**
 * Pure: the 95% lower bound of E per trade by a stationary block bootstrap over trading days (the RFC's method: mean
 * block 5 days), deterministic (seeded). `trades` are { r, day } with `day` a UTC day number. Null under 2 days.
 */
export function athenaBootstrapLower(trades, { resamples = ATHENA_GATE.bootstrap.resamples, meanBlock = ATHENA_GATE.bootstrap.mean_block_days, seed = ATHENA_GATE.bootstrap.seed } = {}) {
  const byDay = new Map();
  for (const t of trades) { if (!isNum(t.r)) continue; const d = byDay.get(t.day) ?? { r: 0, n: 0 }; d.r += t.r; d.n += 1; byDay.set(t.day, d); }
  const days = [...byDay.keys()].sort((a, b) => a - b).map((k) => byDay.get(k));
  const n = days.length;
  if (n < 2) return null;
  let s = seed >>> 0;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const p = 1 / meanBlock, es = [];
  for (let k = 0; k < resamples; k++) {
    let sumR = 0, sumN = 0, i = Math.floor(rnd() * n);
    for (let j = 0; j < n; j++) {
      if (j > 0) i = rnd() < p ? Math.floor(rnd() * n) : (i + 1) % n;
      sumR += days[i].r; sumN += days[i].n;
    }
    if (sumN) es.push(sumR / sumN);
  }
  es.sort((a, b) => a - b);
  return es.length ? r3(es[Math.floor(0.025 * (es.length - 1))]) : null;
}

/** The Monday (UTC) of a time, as YYYY-MM-DD. */
export function athenaWeekOf(ms) {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

/** The live tags the record holds (null rows left out). The report groups by tag only when more than one exists. */
async function recordedTags(db) {
  try {
    const rows = (await db.prepare("SELECT source_tag FROM athena_decisions WHERE source_tag IS NOT NULL UNION SELECT source_tag FROM athena_positions WHERE source_tag IS NOT NULL").all()).results ?? [];
    return rows.map((r) => r.source_tag).filter((t) => typeof t === "string").sort();
  } catch { return []; }
}
/** The groups when more than one tag exists: each tag, then the rows from before the column (null) if any. */
const tagGroups = (tags, rows) => (tags.length > 1 ? [...tags, ...(rows.some((x) => x.source_tag == null) ? [null] : [])] : null);

async function tablesOk(env) {
  if (!env?.DB) return false;
  try { await ensureAthenaTables(env.DB); return true; } catch { return false; }
}

/** GET /api/athena/reading */
export async function readAthenaReading(env, { limit = 50 } = {}) {
  const mode = athenaMode(env);
  const empty = { schema: "cryptophys.athena.reading.v1", mode, bar_close: null, in_hours: null, history_ok: null, readings: { D1: null, H4: null, H1: null, M15: null }, cloud_tf: { D1: null, H4: null, H1: null, M15: null }, cards: [], quorum: null, side: null, entry_rule_holds: null, stance: null, reason: null, decisions: [] };
  if (!(await tablesOk(env))) return empty;
  const n = Math.min(200, Math.max(1, Number(limit) || 50));
  const rows = (await env.DB.prepare("SELECT * FROM athena_decisions ORDER BY bar_close_ms DESC LIMIT ?").bind(n).all()).results ?? [];
  if (!rows.length) return empty;
  const d = rows[0];
  const ok = Number(d.history_ok) === 1;
  return {
    ...empty,
    bar_close: iso(num(d.bar_close_ms)), in_hours: true, history_ok: ok,
    readings: Object.fromEntries(ATHENA_TFS.map((k) => [k, num(d[k.toLowerCase()])])),
    cloud_tf: { D1: num(d.cloud_d1), H4: num(d.cloud_h4), H1: num(d.cloud_h1), M15: num(d.cloud_m15) },
    cards: ok ? CARD_COLS.map(([key, col]) => ({ key, weight: ATHENA_WEIGHTS[key], lean: num(d[col]) })) : [],
    quorum: ok ? { score: num(d.score), long_share: num(d.long_share) ?? 0, short_share: num(d.short_share) ?? 0 } : null,
    side: d.side ?? null, entry_rule_holds: Number(d.entry_rule_holds) === 1, stance: d.stance, reason: d.reason,
    decisions: rows.map((x) => ({ bar_close: iso(num(x.bar_close_ms)), side: x.side ?? null, held: Number(x.entry_rule_holds) === 1, stance: x.stance, reason: x.reason, history_ok: Number(x.history_ok) === 1 })),
  };
}

const position = (row, r1x) => ({
  id: row.id, variant: Number(row.variant), side: row.side,
  opened_at: iso(num(row.opened_ms)), closed_at: iso(num(row.closed_ms)), status: row.status,
  r: r3(num(row.r)), r_cost_1x: r1x == null ? null : r3(r1x),
  lock_stage: Number(row.lock_stage) || 0, exit_reason: row.exit_reason ?? null,
  hold_minutes: Math.max(0, Math.round(((num(row.closed_ms) ?? Date.now()) - num(row.opened_ms)) / 60_000)),
});

/**
 * GET /api/athena/ledger?variant=1|5, or ?arm=momentum|atr_stop|momentum_atr: an experimental arm (1 position, the
 * default cost; no 1x arm beside it, so its 1x totals stay blank). Additive: `arm` (null for a variant), `experimental`
 * and `label`; an experimental ledger's exits also count target_ext, ext_lock and atr_trail.
 */
export async function readAthenaLedger(env, { variant = 1, arm: armName = null, limit = 100, now = Date.now() } = {}) {
  const exp = ATHENA_EXPERIMENTAL.find((a) => a.arm === armName) ?? null;
  const v = exp ? 1 : Number(variant) === 5 ? 5 : 1;
  const mode = athenaMode(env);
  const blank = athenaTotals([]);
  const exitKeys = exp ? [...ATHENA_EXITS, ...EXPERIMENTAL_EXITS] : ATHENA_EXITS;
  const out = { schema: "cryptophys.athena.ledger.v1", mode, variant: v, by_tag: null, arm: exp ? exp.arm : null, experimental: !!exp, label: exp ? ATHENA_MGMT_LABEL : null, live_version: !exp && v === ATHENA_LIVE_VERSION.variant ? { tag: ATHENA_LIVE_VERSION.tag, commit: ATHENA_LIVE_VERSION.commit } : null, cost_multiple: ATHENA_COST_MULTIPLE, open: [], closed: [], totals: blank, totals_cost_1x: blank, exits: Object.fromEntries(exitKeys.map((k) => [k, 0])) };
  if (!(await tablesOk(env))) return out;
  const arm = exp ? exp.key : v === 5 ? "p5" : "p1", arm1x = exp ? "" : v === 5 ? "p5_c1" : "p1_c1";
  const rows = (await env.DB.prepare("SELECT arm, id, variant, side, opened_ms, closed_ms, status, r, lock_stage, exit_reason, source_tag FROM athena_positions WHERE arm IN (?, ?) ORDER BY opened_ms").bind(arm, arm1x).all()).results ?? [];
  const main = rows.filter((x) => x.arm === arm), at1x = new Map(rows.filter((x) => x.arm === arm1x).map((x) => [x.id, num(x.r)]));
  const closed = main.filter((x) => x.status === "closed").sort((a, b) => num(a.closed_ms) - num(b.closed_ms));
  const closed1x = rows.filter((x) => x.arm === arm1x && x.status === "closed").sort((a, b) => num(a.closed_ms) - num(b.closed_ms));
  for (const x of closed) if (x.exit_reason in out.exits) out.exits[x.exit_reason] += 1;
  const n = Math.min(500, Math.max(1, Number(limit) || 100));
  const groups = tagGroups(await recordedTags(env.DB), closed);
  return {
    ...out,
    open: main.filter((x) => x.status === "open").map((x) => ({ ...position(x, at1x.get(x.id) ?? null), hold_minutes: Math.max(0, Math.round((now - num(x.opened_ms)) / 60_000)) })),
    closed: closed.slice(-n).reverse().map((x) => position(x, at1x.get(x.id) ?? null)),
    totals: athenaTotals(closed.map((x) => num(x.r))),
    totals_cost_1x: athenaTotals(closed1x.map((x) => num(x.r))),
    // additive: the totals per live tag, only once the record holds more than one (null: the rows from before the tag)
    by_tag: groups ? groups.map((tag) => ({ tag, totals: athenaTotals(closed.filter((x) => (x.source_tag ?? null) === tag).map((x) => num(x.r))) })) : null,
  };
}

/** GET /api/athena/compare?weeks=8 */
export async function readAthenaCompare(env, { weeks = 8, now = Date.now() } = {}) {
  const w = Math.min(26, Math.max(1, Number(weeks) || 8));
  const mode = athenaMode(env);
  const gateBlank = { weeks_done: 0, weeks_needed: ATHENA_GATE.weeks, resolved_5: 0, resolved_needed: ATHENA_GATE.resolved_5, variant_of_record: ATHENA_GATE.variant_of_record, e_1: null, e_1_lb95: null, pf_1: null, max_dd_1: 0, e_5: null, e_5_lb95: null, pf_5: null, max_dd_5: 0, ready: false };
  // additive: the experimental arms' totals (experimental, not the live version; not part of the gate)
  const experimental = { label: ATHENA_MGMT_LABEL, arms: ATHENA_EXPERIMENTAL.map((a) => ({ arm: a.arm, ...athenaTotals([]) })) };
  const out = { schema: "cryptophys.athena.compare.v1", mode, live_version: { ...ATHENA_LIVE_VERSION }, weeks: [], gate: gateBlank, gate_by_tag: null, experimental };
  if (!(await tablesOk(env))) return out;
  const db = env.DB;
  const arms = ["p1", "p5", "base", ...ATHENA_EXPERIMENTAL.map((a) => a.key)];
  const closedRows = (await db.prepare(`SELECT arm, r, closed_ms, source_tag FROM athena_positions WHERE status = 'closed' AND arm IN (${arms.map(() => "?").join(", ")}) ORDER BY closed_ms`).bind(...arms).all()).results ?? [];
  const firstRow = await db.prepare("SELECT MIN(bar_close_ms) AS first FROM athena_decisions").first();
  const first = num(firstRow?.first);
  // the weeks shown: the last `w` Mondays up to now
  const monday = athenaWeekOf(now);
  const list = [];
  for (let i = w - 1; i >= 0; i--) list.push(new Date(Date.parse(monday) - i * 7 * 86_400_000).toISOString().slice(0, 10));
  const start = Date.parse(list[0]);
  let omega = [];
  try {
    omega = ((await db.prepare("SELECT r_omega4 AS r, omega4_closed_at AS closed_at FROM ledger_omega4 WHERE omega4_status = 'closed' AND omega4_closed_at >= ?").bind(new Date(start).toISOString()).all()).results ?? [])
      .map((x) => ({ r: num(x.r), ms: Date.parse(x.closed_at) })).filter((x) => isNum(x.r) && isNum(x.ms));
  } catch { omega = []; }
  const sum = (rows) => ({ r: r2(rows.reduce((s, x) => s + x.r, 0)) ?? 0, n: rows.length });
  const weeksOut = list.map((wk) => {
    const a = Date.parse(wk), b = a + 7 * 86_400_000;
    const inWk = (arm) => closedRows.filter((x) => x.arm === arm && num(x.closed_ms) >= a && num(x.closed_ms) < b).map((x) => ({ r: num(x.r) }));
    const p1 = sum(inWk("p1")), p5 = sum(inWk("p5")), base = sum(inWk("base"));
    const om = omega.filter((x) => x.ms >= a && x.ms < b);
    const recorded = isNum(first) && first < b;
    return {
      week: wk, athena_1: p1.r, athena_5: p5.r, trades_1: p1.n, trades_5: p5.n,
      omega: om.length || recorded ? r2(om.reduce((s, x) => s + x.r, 0)) : null, trades_omega: om.length || recorded ? om.length : null,
      baseline: base.r, trades_baseline: base.n,
      // additive: the experimental arms' weekly R and trades (momentum, trades_momentum, atr_stop, ...)
      ...Object.fromEntries(ATHENA_EXPERIMENTAL.flatMap((x) => { const t = sum(inWk(x.key)); return [[x.arm, t.r], [`trades_${x.arm}`, t.n]]; })),
    };
  });
  // the gate: completed trading weeks (Monday to Sunday, UTC) holding a recorded decision, resolved trades on 5 positions
  const weekIndex = (ms) => Math.floor((Math.floor(ms / 86_400_000) + 3) / 7);
  const wd = await db.prepare("SELECT COUNT(DISTINCT (bar_close_ms / 86400000 + 3) / 7) AS n FROM athena_decisions WHERE (bar_close_ms / 86400000 + 3) / 7 < ?").bind(weekIndex(now)).first();
  const weeksDone = Number(wd?.n) || 0;
  const armRows = (arm) => closedRows.filter((x) => x.arm === arm).map((x) => ({ r: num(x.r), day: Math.floor(num(x.closed_ms) / 86_400_000) }));
  const t1 = athenaTotals(armRows("p1").map((x) => x.r)), t5 = athenaTotals(armRows("p5").map((x) => x.r));
  const gate = {
    ...gateBlank,
    weeks_done: weeksDone, resolved_5: t5.trades,
    e_1: t1.e, e_1_lb95: athenaBootstrapLower(armRows("p1")), pf_1: t1.pf, max_dd_1: t1.max_dd_r,
    e_5: t5.e, e_5_lb95: athenaBootstrapLower(armRows("p5")), pf_5: t5.pf, max_dd_5: t5.max_dd_r,
  };
  gate.ready = gate.weeks_done >= ATHENA_GATE.weeks && gate.resolved_5 >= ATHENA_GATE.resolved_5;
  // additive: the gate per live tag, only once the record holds more than one (null: the rows from before the tag)
  const groups = tagGroups(await recordedTags(db), closedRows);
  let gateByTag = null;
  if (groups) {
    gateByTag = [];
    for (const tag of groups) {
      const rowsOf = (arm) => closedRows.filter((x) => x.arm === arm && (x.source_tag ?? null) === tag).map((x) => ({ r: num(x.r), day: Math.floor(num(x.closed_ms) / 86_400_000) }));
      const a1 = athenaTotals(rowsOf("p1").map((x) => x.r)), a5 = athenaTotals(rowsOf("p5").map((x) => x.r));
      const wdt = await db.prepare(`SELECT COUNT(DISTINCT (bar_close_ms / 86400000 + 3) / 7) AS n FROM athena_decisions WHERE (bar_close_ms / 86400000 + 3) / 7 < ? AND ${tag == null ? "source_tag IS NULL" : "source_tag = ?"}`).bind(...(tag == null ? [weekIndex(now)] : [weekIndex(now), tag])).first();
      const g = {
        tag, weeks_done: Number(wdt?.n) || 0, weeks_needed: ATHENA_GATE.weeks, resolved_5: a5.trades, resolved_needed: ATHENA_GATE.resolved_5,
        e_1: a1.e, e_1_lb95: athenaBootstrapLower(rowsOf("p1")), pf_1: a1.pf, max_dd_1: a1.max_dd_r,
        e_5: a5.e, e_5_lb95: athenaBootstrapLower(rowsOf("p5")), pf_5: a5.pf, max_dd_5: a5.max_dd_r,
      };
      gateByTag.push({ ...g, ready: g.weeks_done >= ATHENA_GATE.weeks && g.resolved_5 >= ATHENA_GATE.resolved_5 });
    }
  }
  const experimentalOut = { label: ATHENA_MGMT_LABEL, arms: ATHENA_EXPERIMENTAL.map((a) => ({ arm: a.arm, ...athenaTotals(armRows(a.key).map((x) => x.r)) })) };
  return { ...out, weeks: weeksOut, gate, gate_by_tag: gateByTag, experimental: experimentalOut };
}
