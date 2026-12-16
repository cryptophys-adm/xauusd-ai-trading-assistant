// RFC #943 stage A widening, PR 3 (the owner 2026-12-16 via the orchestrator: "Perluas definisi posisi"; the orchestrator's
// go of 09:57Z): the paper arm. Algo Labs' closed paper trades (#949, `algo_labs_paper_trades`) feed the same families as
// the live arm, against a plain baseline, into `al_pm_shadow` with source 'paper' (PR 2). Record only: nothing here
// commands Omega, the EA or the paper ledger; algo_labs_paper_trades, ledger_bars_1m and al_pm_bar_ctx are only read.
//
// Baseline (the "actual" of this arm): the trade's original stop, or a full close at its TP1; no breakeven, no time stop,
// no veto. Paper trades already run Algo Labs' own management (their VETO_EXIT, TIME_STOP, BE_HIT and TP1_TRAIL exits),
// so their realised R would be the families' own outcome; the plain baseline is how stage A reads Omega's single TP.
// Bars: the feed's 1m archive (ledger_bars_1m; paper trades are on the feed's scale) aggregated to 5m from the fill
// minute; a 5m bar touching both the stop and TP1 is stopped first. The families are stage A's own simulateFamily.
// Context: veto, tp1_hybrid, trail, tp_extend and combined read Algo Labs' per-bar veto_side and trend_5m, which exist
// only from the per-bar log (al_pm_bar_ctx, PR 1) on. A family that needs a bar the log lacks is skipped with reason
// `no_ctx`, never computed on missing context (a missing trend would read as "no momentum" and fake an outcome).
// be_1r and time_36 read bars only, so every closed paper trade in the bar archive is replayed for them (a backfill).
// R is gross, as the baseline is. Prices live in memory only: every stored field is an R value, a time, a side or a
// label; the ticket is the paper trade's id in the paper range (sourceTicket("paper", id), a negative number).
import { simulateFamily, aggregate5m, sourceTicket, ensureAlPmShadowSchema, AL_PM_FAMILIES, AL_PM_SHADOW_HORIZON_BARS } from "./al-pm-shadow.mjs";
import { alIntegrationMode } from "./al-integration.mjs";

export const AL_PM_PAPER_VERSION = "cryptophys.al-pm-paper-arm.v1";
/** Families that read Algo Labs' per-bar context (the rest read bars only). */
export const AL_PM_CTX_FAMILIES = Object.freeze(["veto", "tp1_hybrid", "trail", "tp_extend", "combined"]);
/** How far past the fill the plain baseline may run before the trade is skipped as unresolved. */
export const AL_PM_PAPER_BASELINE_MAX_MS = 48 * 3_600_000;
/** Paper trades processed per run (bounded work at each 5m bar). */
export const AL_PM_PAPER_PER_RUN = 3;
const M1 = 60_000, M5 = 300_000;
const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r3 = (v) => (finite(v) ? Math.round(v * 1000) / 1000 : null);

/**
 * Pure: the plain baseline over 5m bars from the fill: { status: "closed", r, close_ms (inside its exit bar), exit_bar_ms,
 * mae_r, bars_held } at the stop (first when a bar touches both) or TP1, else { status: "pending" }.
 */
export function plainBaseline(pos, bars = []) {
  const dir = pos.side === "BUY" ? 1 : -1;
  const stop = pos.entry - dir * pos.r;
  let mae = 0;
  for (let i = 0; i < bars.length; i += 1) {
    const b = bars[i];
    const worst = dir === 1 ? b.low : b.high, best = dir === 1 ? b.high : b.low;
    mae = Math.max(mae, (dir * (pos.entry - worst)) / pos.r);
    const out = (px, exit) => ({ status: "closed", exit, r: r3((dir * (px - pos.entry)) / pos.r), close_ms: b.close_ms - 1, exit_bar_ms: b.close_ms, mae_r: r3(mae), bars_held: i + 1 });
    if (dir * (worst - stop) <= 0) return out(stop, "stopped");
    if (dir * (best - pos.tp) >= 0) return out(pos.tp, "target_hit");
  }
  return { status: "pending", mae_r: r3(mae), bars_held: bars.length };
}

/** Pure: the baseline's MAE in R over its bars up to its exit bar (the cf MAE of a family that took the baseline). */
const baselineMae = (base) => base.mae_r ?? 0;

/**
 * Pure: one paper trade's rows: { done, rows: [{ kind, family, ... }] }. `bars` are the 5m bars from the fill on; `ctx` is
 * { [bar_close_ms]: { veto_side, trend } } from the per-bar log. Not done while the baseline or a family is still pending.
 */
export function paperTradeRows(trade, bars = [], ctx = {}) {
  const side = trade.side === "BUY" || trade.side === "SELL" ? trade.side : null;
  const entry = Number(trade.entry_price), stopPx = Number(trade.stop_price), tp = Number(trade.tp1_price);
  const dir = side === "BUY" ? 1 : -1;
  const r = side ? dir * (entry - stopPx) : NaN;
  if (!side || !(r > 0) || !(dir * (tp - entry) > 0)) return { done: true, rows: [{ kind: "skip", family: "*", side, reason: "no_r" }] };
  const pos = { side, entry, r, tp, atr: Number(trade.atr_5m) > 0 ? Number(trade.atr_5m) : r };
  const base = plainBaseline(pos, bars);
  if (base.status !== "closed") return { done: false, rows: [], baseline: base };
  pos.actual = { closed: true, close_ms: base.close_ms };
  const sims = AL_PM_FAMILIES.map((f) => simulateFamily(f, pos, bars, ctx));
  if (sims.some((s) => s.status === "pending")) return { done: false, rows: [], baseline: base };
  const rows = [];
  for (const s of sims) {
    if (s.status === "skipped") { rows.push({ kind: "skip", family: s.family, side, reason: s.reason }); continue; }
    if (AL_PM_CTX_FAMILIES.includes(s.family)) {
      // every bar the family read (up to its own exit, or the baseline's exit bar) must be in the per-bar log
      const used = bars.slice(0, s.status === "exit" ? s.bars_held : Math.max(s.bars_held, base.bars_held));
      if (!used.length || used.some((b) => !ctx[b.close_ms])) { rows.push({ kind: "skip", family: s.family, side, reason: "no_ctx" }); continue; }
    }
    const cf = s.status === "exit" ? s.exit_r : base.r;
    const cfMae = s.status === "exit" ? s.mae_r : baselineMae(base);
    rows.push({
      kind: "outcome", family: s.family, side, bars_held: s.status === "exit" ? s.bars_held : base.bars_held, actual_r: base.r, cf_r: cf,
      delta_r: r3(cf - base.r), actual_mae_r: baselineMae(base), cf_mae_r: cfMae, added_dd_r: r3(Math.max(0, cfMae - baselineMae(base))),
      reason: s.status === "exit" ? "acted" : "actual",
    });
  }
  return { done: true, rows, baseline: base };
}

/** Pure: the per-bar log rows as simulateFamily's context map. */
export function ctxMapOf(rows = []) {
  const out = {};
  for (const c of rows) out[Number(c.bar_ms)] = { veto_side: c.veto_side ?? null, trend: Number(c.trend_available) === 1 && c.trend_dir != null ? { available: true, signal_dir: Number(c.trend_dir), overlay_alignment: Number(c.overlays ?? 0), climax_exit: c.climax ?? null } : null };
  return out;
}

/**
 * The paper arm's runner: called beside runAlPmShadow at each 5m bar close. Off (AL_INTEGRATION pm_shadow off): returns
 * at once, reads nothing. Up to AL_PM_PAPER_PER_RUN unprocessed closed paper trades, oldest fill first. Never throws.
 */
export async function runAlPmPaperArm(env, { now = Date.now() } = {}) {
  if (alIntegrationMode(env, "pm_shadow") === "off") return { status: "off" };
  const db = env?.DB;
  if (!db?.prepare) return { status: "no_db" };
  try {
    await ensureAlPmShadowSchema(db);
    const done = new Set(((await db.prepare("SELECT DISTINCT ticket FROM al_pm_shadow WHERE source = 'paper' AND kind IN ('outcome', 'skip') AND family IN ('combined', '*')").all()).results ?? []).map((x) => Number(x.ticket)));
    const firstBar = Number((await db.prepare("SELECT MIN(minute_ms) AS t FROM ledger_bars_1m").first())?.t) || null;
    if (!firstBar) return { status: "idle", reason: "no_bars" };
    const cands = ((await db.prepare("SELECT id, side, entry_price, stop_price, tp1_price, atr_5m, filled_at FROM algo_labs_paper_trades WHERE status = 'CLOSED' AND filled_at IS NOT NULL ORDER BY filled_at").all()).results ?? [])
      .filter((t) => Number(t.id) > 0 && !done.has(sourceTicket("paper", Number(t.id))) && Date.parse(t.filled_at) >= firstBar + 75 * M1);
    const out = [];
    let outcomes = 0, pending = 0, n = 0;
    for (const t of cands) {
      if (n >= AL_PM_PAPER_PER_RUN) break;
      n += 1;
      const ticket = sourceTicket("paper", Number(t.id));
      const fill = Math.floor(Date.parse(t.filled_at) / M1) * M1;
      const to = Math.min(now, fill + AL_PM_PAPER_BASELINE_MAX_MS);
      const m1 = ((await db.prepare("SELECT minute_ms AS t, o, h, l, c FROM ledger_bars_1m WHERE minute_ms >= ? AND minute_ms < ? ORDER BY minute_ms").bind(fill, to).all()).results ?? [])
        .map((b) => ({ t: Number(b.t), o: Number(b.o), h: Number(b.h), l: Number(b.l), c: Number(b.c) }));
      const bars = aggregate5m(m1, { fromMs: fill, now: to });
      const ctxRows = (await db.prepare("SELECT bar_ms, veto_side, trend_dir, overlays, climax, trend_available FROM al_pm_bar_ctx WHERE bar_ms > ? AND bar_ms <= ?").bind(fill, fill + (AL_PM_SHADOW_HORIZON_BARS + 2) * M5 + AL_PM_PAPER_BASELINE_MAX_MS).all().catch(() => ({ results: [] }))).results ?? [];
      const res = paperTradeRows(t, bars, ctxMapOf(ctxRows));
      if (!res.done) {
        if (now - fill < AL_PM_PAPER_BASELINE_MAX_MS) { pending += 1; continue; }
        res.rows = [{ kind: "skip", family: "*", side: t.side, reason: "baseline_unresolved_48h" }];
      }
      for (const row of res.rows) {
        if (row.kind === "skip") {
          out.push(db.prepare("INSERT OR IGNORE INTO al_pm_shadow (kind, ticket, family, side, owner_modified, reason, at_ms, source) VALUES ('skip', ?, ?, ?, 0, ?, ?, 'paper')").bind(ticket, row.family, row.side, row.reason, now));
          continue;
        }
        out.push(db.prepare("INSERT OR IGNORE INTO al_pm_shadow (kind, ticket, family, bar_ms, action, side, bars_held, actual_r, cf_r, delta_r, actual_mae_r, cf_mae_r, added_dd_r, owner_modified, reason, at_ms, source) VALUES ('outcome', ?, ?, 0, '', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'paper')")
          .bind(ticket, row.family, row.side, row.bars_held, row.actual_r, row.cf_r, row.delta_r, row.actual_mae_r, row.cf_mae_r, row.added_dd_r, row.reason, now));
        outcomes += 1;
      }
    }
    if (out.length) {
      if (typeof db.batch === "function") await db.batch(out);
      else for (const s of out) await s.run();
    }
    return { status: n ? "recorded" : "idle", trades: n, outcomes, pending };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message.slice(0, 200) : String(e) };
  }
}
