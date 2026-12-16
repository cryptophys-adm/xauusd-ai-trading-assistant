// RFC #943 stage A widening, PR 4 (the owner 2026-12-16 via the orchestrator: "Perluas definisi posisi"; the backfill
// study scripts/studies/stage-a-ledger/report.md first: be_1r +0.296 R on 20 acted, p 0.006; time_36 flat): the ledger
// arm. The Decision Engine's own closed signals (the decision ledger, `signal_ledger` source 'decision') feed the same
// families as the live arm, against the paper arm's plain baseline (src/al-pm-paper-arm.mjs paperTradeRows: the original
// stop or a full close at TP1), into `al_pm_shadow` with source 'ledger'. Record only: signal_ledger, omega_intents,
// ledger_bars_1m and al_pm_bar_ctx are only read; nothing here commands Omega, the EA or the ledger.
//
// Omega trades many of these same decisions live, so a ledger trade that a live position also took is flagged
// `overlaps_live` (kept, left out of the ledger arm's gate; the orchestrator, 2026-12-16): exactly where the live entry
// intent carries the decision key (the ledger id is "decision:" + that key), else when a done live open / place_limit on
// the same side was issued within the signal's 15m bar (the study's rule, for intents from before the key was stored).
// Bars, context, the context families' `no_ctx` skips, the 48h baseline bound and gross R are the paper arm's. The ATR
// the micro-lot rules read is the 14-bar ATR of the 5m bars before the fill (the ledger stores none). The ticket is the
// ledger row's rowid in the ledger range (sourceTicket("ledger", rowid), a negative number); prices live in memory only.
import { aggregate5m, atrOf, sourceTicket, ensureAlPmShadowSchema, AL_PM_SHADOW_HORIZON_BARS } from "./al-pm-shadow.mjs";
import { paperTradeRows, ctxMapOf, AL_PM_PAPER_BASELINE_MAX_MS } from "./al-pm-paper-arm.mjs";
import { alIntegrationMode } from "./al-integration.mjs";

export const AL_PM_LEDGER_VERSION = "cryptophys.al-pm-ledger-arm.v1";
/** Ledger trades processed per run (bounded work at each 5m bar). */
export const AL_PM_LEDGER_PER_RUN = 3;
const M1 = 60_000, M5 = 300_000, M15 = 900_000;
const finite = (v) => typeof v === "number" && Number.isFinite(v);

/** Pure: whether a ledger signal overlaps a live position (by its decision key, else by side and its 15m bar). */
export function overlapsLive(signal, intents = []) {
  const key = typeof signal?.id === "string" && signal.id.startsWith("decision:") ? signal.id.slice("decision:".length) : null;
  if (key && intents.some((i) => i.decision_key === key)) return true;
  const at = Date.parse(signal?.opened_at);
  if (!finite(at)) return false;
  const bar = Math.floor(at / M15) * M15;
  return intents.some((i) => !i.decision_key && i.side === signal.side && finite(Number(i.signal_issued_ms)) && Number(i.signal_issued_ms) >= bar - M15 && Number(i.signal_issued_ms) < bar + 2 * M15);
}

/**
 * The ledger arm's runner: called beside the paper arm at each 5m bar close. Off (AL_INTEGRATION pm_shadow off): returns
 * at once, reads nothing. Up to AL_PM_LEDGER_PER_RUN unprocessed closed decision signals, oldest fill first. Never throws.
 */
export async function runAlPmLedgerArm(env, { now = Date.now() } = {}) {
  if (alIntegrationMode(env, "pm_shadow") === "off") return { status: "off" };
  const db = env?.DB;
  if (!db?.prepare) return { status: "no_db" };
  try {
    await ensureAlPmShadowSchema(db);
    const done = new Set(((await db.prepare("SELECT DISTINCT ticket FROM al_pm_shadow WHERE source = 'ledger' AND kind IN ('outcome', 'skip') AND family IN ('combined', '*')").all()).results ?? []).map((x) => Number(x.ticket)));
    const firstBar = Number((await db.prepare("SELECT MIN(minute_ms) AS t FROM ledger_bars_1m").first())?.t) || null;
    if (!firstBar) return { status: "idle", reason: "no_bars" };
    const cands = ((await db.prepare("SELECT rowid AS seq, id, side, entry, stop, tp1, filled_at, opened_at FROM signal_ledger WHERE source = 'decision' AND status = 'closed' AND filled_at IS NOT NULL ORDER BY filled_at").all()).results ?? [])
      .filter((t) => Number(t.seq) > 0 && !done.has(sourceTicket("ledger", Number(t.seq))) && Date.parse(t.filled_at) >= firstBar + 75 * M1);
    if (!cands.length) return { status: "idle" };
    const intents = ((await db.prepare("SELECT json_extract(payload, '$.side') AS side, json_extract(payload, '$.signal_issued_ms') AS signal_issued_ms, json_extract(payload, '$.decision_key') AS decision_key FROM omega_intents WHERE kind IN ('open', 'place_limit') AND status = 'done'").all().catch(() => ({ results: [] }))).results ?? []);
    const out = [];
    let outcomes = 0, pending = 0, n = 0, overlaps = 0;
    for (const t of cands) {
      if (n >= AL_PM_LEDGER_PER_RUN) break;
      n += 1;
      const ticket = sourceTicket("ledger", Number(t.seq));
      const fill = Math.floor(Date.parse(t.filled_at) / M1) * M1;
      const to = Math.min(now, fill + AL_PM_PAPER_BASELINE_MAX_MS);
      const m1 = ((await db.prepare("SELECT minute_ms AS t, o, h, l, c FROM ledger_bars_1m WHERE minute_ms >= ? AND minute_ms < ? ORDER BY minute_ms").bind(fill - 75 * M1, to).all()).results ?? [])
        .map((b) => ({ t: Number(b.t), o: Number(b.o), h: Number(b.h), l: Number(b.l), c: Number(b.c) }));
      const bars = aggregate5m(m1, { fromMs: fill, now: to });
      const pre = aggregate5m(m1.filter((b) => b.t < fill), { now: fill });
      const ctxRows = (await db.prepare("SELECT bar_ms, veto_side, trend_dir, overlays, climax, trend_available FROM al_pm_bar_ctx WHERE bar_ms > ? AND bar_ms <= ?").bind(fill, fill + (AL_PM_SHADOW_HORIZON_BARS + 2) * M5 + AL_PM_PAPER_BASELINE_MAX_MS).all().catch(() => ({ results: [] }))).results ?? [];
      const trade = { side: t.side, entry_price: Number(t.entry), stop_price: Number(t.stop), tp1_price: Number(t.tp1), atr_5m: atrOf(pre) };
      const res = paperTradeRows(trade, bars, ctxMapOf(ctxRows));
      if (!res.done) {
        if (now - fill < AL_PM_PAPER_BASELINE_MAX_MS) { pending += 1; continue; }
        res.rows = [{ kind: "skip", family: "*", side: t.side, reason: "baseline_unresolved_48h" }];
      }
      const ov = overlapsLive(t, intents) ? 1 : 0;
      overlaps += ov;
      for (const row of res.rows) {
        if (row.kind === "skip") {
          out.push(db.prepare("INSERT OR IGNORE INTO al_pm_shadow (kind, ticket, family, side, owner_modified, reason, at_ms, source, overlaps_live) VALUES ('skip', ?, ?, ?, 0, ?, ?, 'ledger', ?)").bind(ticket, row.family, row.side, row.reason, now, ov));
          continue;
        }
        out.push(db.prepare("INSERT OR IGNORE INTO al_pm_shadow (kind, ticket, family, bar_ms, action, side, bars_held, actual_r, cf_r, delta_r, actual_mae_r, cf_mae_r, added_dd_r, owner_modified, reason, at_ms, source, overlaps_live) VALUES ('outcome', ?, ?, 0, '', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'ledger', ?)")
          .bind(ticket, row.family, row.side, row.bars_held, row.actual_r, row.cf_r, row.delta_r, row.actual_mae_r, row.cf_mae_r, row.added_dd_r, row.reason, now, ov));
        outcomes += 1;
      }
    }
    if (out.length) {
      if (typeof db.batch === "function") await db.batch(out);
      else for (const s of out) await s.run();
    }
    return { status: n ? "recorded" : "idle", trades: n, outcomes, pending, overlaps };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message.slice(0, 200) : String(e) };
  }
}
