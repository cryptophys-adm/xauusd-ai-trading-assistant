import { useState } from "react";
import { BookOpenCheck } from "lucide-react";
import { Badge, Empty, Panel, PollError, Skeleton, phaseOf } from "../components/ui";
import { get } from "../lib/api";
import { usePoll } from "../lib/usePoll";
import { stanceColor } from "../components/Stance";
import SmcZoneAheadPanel from "../components/SmcZoneAhead";
import { AMD_METRIC_ROWS, RFC1_CELL_C_REFERENCE, rText, switchesOf, type SwitchRow } from "../lib/featureSwitches";
import HarmonicPrzPanel from "../components/HarmonicPrz";
import SwitchCard from "../components/SwitchCard";

const CHARTS: [string, string][] = [["15", "M15"], ["60", "H1"], ["240", "H4"], ["1D", "D1"]];
const pc = (x?: number | null) => (x == null ? "" : `${Math.round(x * 100)}%`);
const when = (t?: string | null) => (t ? `${t.slice(5, 16).replace("T", " ")} UTC` : "");
// Direction: green bullish, red bearish, amber neutral (WAIT, HOLD, NEUTRAL); no stance in the text colour.
const stanceTone = (s?: string | null) => (!s ? "text-fg" : stanceColor(s));
// A scored call: hit ok, miss fault, open plain.
const resultTone = (r?: string) => (r === "hit" ? "text-ok" : r === "miss" || r === "missed_opportunity" ? "text-fault" : "text-fg-2");

function Card({ c }: { c: any }) {
  const outcomes = Object.entries(c.outcomes ?? {}) as [string, any][];
  return (
    <Panel title={`${when(c.bar_open)} · ${c.session ?? ""}`} right={<span className="flex gap-1">{c.conclusion?.reconvened ? <Badge tone="shadow">reconvened</Badge> : null}{c.compliance?.length ? <Badge tone="late">{c.compliance.length} rule break{c.compliance.length > 1 ? "s" : ""}</Badge> : <Badge tone="ok">clean</Badge>}</span>}>
      <div className="mb-2 flex flex-wrap gap-x-5 gap-y-1 text-[12px]">
        <span>Conclusion: <b className={stanceTone(c.conclusion?.stance)}>{c.conclusion?.stance ?? "none"}</b>{c.conclusion?.bias ? <> · bias <b className={stanceTone(c.conclusion.bias)}>{c.conclusion.bias}</b></> : null} {pc(c.conclusion?.confidence)}</span>
        {c.crowd ? <span>Crowd: <b className={stanceTone(c.crowd.weighted_bias)}>{c.crowd.weighted_bias ?? "n/a"}</b>, disagreement {c.crowd.disagreement ?? "n/a"}</span> : null}
        {c.h1 ? <span>H1 decision: <b className={stanceTone(c.h1.decision)}>{c.h1.decision ?? "n/a"}</b> {pc(c.h1.confidence)}</span> : null}
        {c.stuck_open?.length ? <span className="text-late">Stuck: {c.stuck_open.map((s: any) => `${s.field} ${s.candles}`).join(", ")}</span> : null}
      </div>
      {c.conclusion?.summary ? <p className="mb-2 text-[12px] leading-relaxed text-slate-300">{c.conclusion.summary}</p> : null}
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>Agent</th><th>Stance</th><th>Bias</th><th>Confidence</th><th>Claim</th><th>Outcome</th></tr></thead>
          <tbody>
            {(c.agents ?? []).map((a: any) => {
              const o = c.outcomes?.[`agent:${a.id}`];
              return (
                <tr key={a.id}>
                  <td className="mono">{a.id}</td><td><span className={stanceTone(a.stance)}>{a.stance ?? ""}</span></td><td><span className={stanceTone(a.bias)}>{a.bias ?? ""}</span></td>
                  <td className="mono">{pc(a.confidence)}</td><td className="max-w-[460px] text-[11px] text-slate-400">{a.claim ?? ""}</td>
                  <td><span className={resultTone(o?.result)}>{(o?.result ?? "open").replace("_", " ")}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {c.compliance?.length ? (
        <ul className="mt-2 list-disc pl-5 text-[11px] text-late">
          {c.compliance.map((x: any, i: number) => <li key={i}><span className="mono">{x.agent}</span> · {x.check}{x.detail ? `: ${x.detail}` : ""}</li>)}
        </ul>
      ) : null}
      {outcomes.some(([k]) => k === "chain:h1") ? <p className="mt-2 text-[11px] text-slate-400">H1 chain: <span className={resultTone(c.outcomes["chain:h1"].result)}>{c.outcomes["chain:h1"].result}</span></p> : null}
    </Panel>
  );
}

function ComplianceTable() {
  const { data } = usePoll(() => get("/api/compliance?days=7"), 300_000);
  const v = (data as any)?.compliance;
  if (!v) return null;
  const rows: any[] = (v.agents ?? []).filter((a: any) => a.violations > 0);
  return (
    <Panel title="Rule breaks, 7d" hint={(v.checks ?? []).length ? `Checks: ${(v.checks ?? []).join(", ")}` : undefined} right={<span className="flex gap-1"><Badge tone="plain">{v.total?.violations ?? 0} / {v.total?.messages ?? 0} msgs</Badge><Badge tone={v.total?.violations ? "late" : "ok"}>{v.total?.rate_per_100 ?? 0} per 100</Badge></span>}>
      {!rows.length ? <Empty>No rule breaks.</Empty> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Room</th><th>Agent</th><th>Messages</th><th>Breaks</th><th>Per 100</th><th>Checks</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.chart + r.agent}>
                  <td className="mono">{r.chart}</td><td className="mono">{r.agent}</td><td className="mono">{r.messages}</td><td className="mono">{r.violations}</td><td className="mono">{r.rate_per_100 ?? ""}</td>
                  <td className="text-[11px] text-slate-400">{Object.entries(r.by_check ?? {}).map(([k, x]: [string, any]) => `${k} ${x.count}`).join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function AetherStatus() {
  const { data } = usePoll(() => get("/api/aether/status"), 300_000);
  const a = (data as any)?.aether;
  if (!a) return null;
  const charts = Object.entries(a.charts ?? {}) as [string, any][];
  return (
    <Panel title="Aether sync" right={<Badge tone={a.binding === "present" ? "ok" : "off"}>{a.binding === "present" ? "connected" : "not connected"}</Badge>}>
      <p className="mb-2 text-[12px] text-slate-400">24h: {Object.entries(a.last_24h ?? {}).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}{a.learned_pack?.status ? ` · Learned pack: ${a.learned_pack.status}` : ""}</p>
      {charts.length ? (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Room</th><th>Accepted</th><th>Rejected</th><th>Last push</th></tr></thead>
            <tbody>{charts.map(([k, x]) => <tr key={k}><td className="mono">{k}</td><td className="mono">{x.accepted ?? 0}</td><td className="mono">{x.rejected ?? 0}</td><td className="mono">{when(x.last_pushed_at)}</td></tr>)}</tbody>
          </table>
        </div>
      ) : null}
    </Panel>
  );
}

const modeTone = (v: unknown) => (v === "on" ? "ok" : v === "record" ? "shadow" : "off");
/** The AMD switches' rows (PR-RFC2a), in AMD_METRIC_ROWS' order, from the read-only GET /api/feature-switches. */
export function amdRowsOf(d: any): SwitchRow[] {
  const rows = switchesOf(d).rows;
  return Object.keys(AMD_METRIC_ROWS).map((k) => rows.find((r) => r.key === k)).filter((r): r is SwitchRow => r != null);
}

/**
 * PR-RFC2a: the AMD MANIPULATION_ACTIVE guard (RFC1 Cell C) and the AMD corroboration, each switch's state and its live
 * record from stored data (the decisions' stamps and the ledger's closed outcome): counts and R, never a price.
 */
export function AmdGuardAuditView({ d }: { d: any }) {
  const rows = amdRowsOf(d);
  const g = rows.find((r) => r.key === "AMD_MANIPULATION_GUARD_MODE") ?? null, c = rows.find((r) => r.key === "AMD_CORROBORATION_MODE") ?? null;
  const gm = g?.amd_metrics ?? null, cm = c?.amd_metrics ?? null;
  return (
    <Panel title="AMD guard and corroboration" hint="RFC1 Cell C and the AMD corroboration: what each switch blocked or would have blocked, scored from the ledger's closed outcome. No price."
      right={<span className="flex gap-1">{rows.map((r) => <Badge key={r.key} tone={modeTone(r.value)}>{r.key === "AMD_MANIPULATION_GUARD_MODE" ? "guard" : "corroboration"} {String(r.value ?? "unread")}</Badge>)}</span>}>
      {!rows.length ? <Empty>The AMD switches could not be read.</Empty> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Switch</th><th>Mode</th><th>Decisions</th><th>Would block</th><th>Held (on)</th><th>Saved</th><th>Missed</th><th>Net</th><th>Per trade</th><th>Unscored</th></tr></thead>
            <tbody>
              {[[g, gm], [c, cm]].filter(([r]) => r != null).map(([r, m]: any[]) => (
                <tr key={r.key}>
                  <td className="mono">{r.key}</td><td className="mono">{String(r.value ?? "")}{r.source ? ` · ${r.source}` : ""}</td>
                  {m ? <>
                    <td className="mono">{m.decisions}</td><td className="mono">{m.would_block}</td><td className="mono">{m.kind === "guard" ? m.applied : "—"}</td>
                    <td className="mono">{rText(m.saved_r)}</td><td className="mono">{rText(m.missed_r)}</td><td className="mono">{rText(m.net_r, true)}</td><td className="mono">{rText(m.per_trade_r, true)}</td><td className="mono">{m.unscored}</td>
                  </> : <td className="text-[11px] text-slate-400" colSpan={8}>No record read (the store is unreadable or the switch is off).</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cm ? (
        <p className="mt-2 text-[12px] text-slate-400">
          Corroboration: <b className="text-fg">{cm.corroborated_count}</b> corroborated, <b className="text-fg">{cm.uncorroborated_count}</b> uncorroborated of {cm.traded} BUY/SELL decisions; <b className="text-late">{cm.counter_absorption_caution}</b> with a counter-absorption caution; amd_distribution_15r plans {cm.distribution_15r.corroborated} corroborated, {cm.distribution_15r.uncorroborated} uncorroborated.
        </p>
      ) : null}
      {gm || cm ? <p className="mt-1 text-[11px] text-slate-500">Last {(gm ?? cm)?.days ?? 30} days. Each blocked decision is scored on its own by the ledger's simulation, net of costs ({(gm ?? cm)?.outcome ?? "rfc1_cell_c_own_net"}): a loss is R saved, a win R missed; a decision held back by on is a WAIT with no trade to score. {RFC1_CELL_C_REFERENCE}</p> : null}
    </Panel>
  );
}

function AmdGuardAudit() {
  const { data } = usePoll(() => get("/api/feature-switches"), 120_000);
  if (!data) return null;
  return <AmdGuardAuditView d={data} />;
}

const fx = (x?: number | null, d = 2) => (x == null ? "—" : Number(x).toFixed(d));
const yn = (b?: boolean | null) => (b == null ? "—" : b ? "yes" : "no");
/**
 * RFC2c: the execution-gating record of the latest Decision Engine decisions (GET /api/gating's execution_gating, read only
 * and price-masked by the server): the stop beyond a liquidity pool, the limit-first discipline and the scalp horizon
 * weights, each as its switch recorded it (record changes nothing; on applied it). Words, ATR, R and weights only.
 */
export function ExecutionGatingAudit({ rows }: { rows: any[] | null | undefined }) {
  if (!Array.isArray(rows)) return null;
  const list = rows.filter((r: any) => r && typeof r === "object");
  return (
    <Panel title="Execution gating (RFC2c)" hint="The latest decisions' record outcomes: stop beyond liquidity pools, limit-first discipline, scalp horizon weights. Record mode changes nothing; no prices." right={<Badge tone="plain">{list.length} decisions</Badge>}>
      {!list.length ? <Empty>No execution-gating record yet.</Empty> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Bar</th><th>Decision</th><th>Stop vs liquidity</th><th>Limit-first discipline</th><th>Scalp weights</th><th>ORB regime</th></tr></thead>
            <tbody>
              {list.map((r: any, i: number) => {
                const sl = r.sl_buffer, lf = r.limit_first_discipline, sw = r.scalp_weights, orb = r.orb_regime;
                return (
                  <tr key={r.decision_key ?? i}>
                    <td className="mono">{when(r.bar_close)}</td>
                    <td><span className={stanceTone(r.stance)}>{r.stance ?? ""}</span> <span className="text-[11px] text-slate-400">{[r.trading_mode, r.action, r.agent].filter(Boolean).join(" · ")}</span></td>
                    <td className="text-[11px] text-slate-300">{!sl ? "—" : sl.applies ? `${sl.mode}: ${sl.applied ? "moved" : "would move"} ${fx(sl.move_atr)} ATR past ${(Array.isArray(sl.pools) ? sl.pools : []).join(", ")}; RRR ${fx(sl.rrr_from)} → ${fx(sl.rrr_to)} (needs ${fx(sl.min_rrr, 1)}: ${sl.reward_passes_after ? "passes" : "fails"})` : `${sl.mode}: clear of every pool`}</td>
                    <td className="text-[11px] text-slate-300">{!lf ? "—" : `${lf.mode}: ${lf.fires ? (lf.mode === "on" ? "made a limit" : "would make a limit") : "no change"} · edge ${fx(lf.edge_away_atr)} ATR away, tested ${yn(lf.tested)}${lf.breakout ? `, breakout ${lf.breakout}` : ""}`}</td>
                    <td className="text-[11px] text-slate-300">{!sw ? "—" : `${sw.mode}: D1 ${fx(sw.d1_weight_from, 3)} → ${fx(sw.d1_weight_to, 3)} (15m ${fx(sw.m15_weight, 3)}); weighted vote ${sw.changes ? "changes" : "unchanged"}`}</td>
                    <td className="text-[11px] text-slate-300">{!orb ? "—" : `${orb.mode}: ${orb.regime ?? "—"}${orb.width_atr != null ? ` (range ${fx(orb.width_atr)} ATR)` : ""}${orb.would ? `; ${orb.mode === "on" ? "made a limit" : "would make a limit"}` : ""}`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function ExecutionGatingPanel() {
  const { data } = usePoll(() => get("/api/gating"), 300_000);
  return <ExecutionGatingAudit rows={(data as any)?.execution_gating} />;
}

/**
 * Decision audit (RFC_AETHER_KNOWLEDGE_GUARDIAN A1): the decision card of each room conclusion, with
 * every agent's final stance, the crowd line, the rule breaks and the outcomes once scored. Cards
 * carry no level of any kind. Read-only.
 */
export default function Audit() {
  const [chart, setChart] = useState("60");
  const poll = usePoll(() => get(`/api/decision-cards?chart=${chart}&limit=8`), 300_000, [chart]);
  const { data } = poll;
  const phase = phaseOf(poll);
  const cards: any[] = (data as any)?.cards ?? [];
  return (
    <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">
      <Panel title="Decision Journal" icon={<BookOpenCheck className="h-3.5 w-3.5 text-cyan-300" />} poll={poll} live hint="Each room conclusion with agent stances, rule breaks and scored outcomes.">
        <div className="flex flex-wrap gap-2">
          {CHARTS.map(([k, label]) => (
            <button key={k} onClick={() => setChart(k)} className={`rounded-sm border px-2 py-1 text-[12px] ${chart === k ? "border-white/30 bg-white/8 text-fg" : "border-white/10 text-fg-2 hover:text-fg"}`}>{label}</button>
          ))}
        </div>
      </Panel>
      {/* The page's own switch (owner 2026-12-11: every switch on its page's card): OWNER_CORRECTIONS (METRIC_REBUTTAL left
          with the metric shadow arm, owner 2026-12-13), the same row, confirm and single write as System › Master Switch
          had, all inside components/SwitchCard.tsx. */}
      <SwitchCard page="audit" id="journal-switches" title="Switches" />
      {/* PR-RFC2b: the latest decision's harmonic PRZ record (lib/harmonicPrz.ts; no price). */}
      <HarmonicPrzPanel />
      {phase === "error" ? <Panel><PollError poll={poll} /></Panel> : phase === "loading" ? <Panel><Skeleton rows={6} /></Panel>
        : !cards.length ? <Panel><Empty>No decisions yet.</Empty></Panel> : cards.map((c) => <Card key={c.card_id} c={c} />)}
      {/* PR-RFC2b-SMC: the SMC order-block zone_ahead record (components/SmcZoneAhead.tsx; the Gating payload, no price). */}
      <SmcZoneAheadPanel />
      <AmdGuardAudit />
      <ExecutionGatingPanel />
      <ComplianceTable />
      <AetherStatus />
    </div>
  );
}
