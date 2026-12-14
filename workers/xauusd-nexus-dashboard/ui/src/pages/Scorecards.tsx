import { Trophy, ShieldAlert } from "lucide-react";
import { Badge, Empty, Hint, Panel, PollError, PollStrip, Skeleton, phaseOf } from "../components/ui";
import { Bezel, Cockpit, DrawerChip, Rail, Readout } from "../components/Cockpit";
import { AccuracyStrip, HitCluster } from "../components/ScoreInstruments";
import { dialsOf, pc, scoreStatusOf, subjectDialsOf, summaryOf } from "../lib/scorecardCockpit";
import { get } from "../lib/api";
import { usePoll } from "../lib/usePoll";

const CHECK: Record<string, string> = { order_wording: "order or size wording", stance_bias_conflict: "stance against its bias", calibration_talk: "talks about calibration", natural_language: "field names in text", data_scope: "outside its own HUD" };
const CHART: Record<string, string> = { "15": "15m", "60": "1H", "240": "4H", "1D": "D1" };

/** Agent compliance (RFC_AETHER_KNOWLEDGE_GUARDIAN A1): deterministic rule breaks per 100 room messages. */
function Compliance({ data }: { data: unknown }) {
  const c = (data as any)?.compliance;
  if (!c) return null;
  const rows = (c.agents as any[]).filter((a) => a.violations > 0).slice(0, 20);
  return (
    <Panel title="Rule compliance, 7d" icon={<ShieldAlert className="h-3.5 w-3.5 text-amber-300" />} right={<Badge tone={c.total.violations ? "late" : "ok"}>{c.total.rate_per_100 ?? 0} per 100 msgs</Badge>}>
      {!rows.length ? <Empty>No rule breaks in {c.total.messages} messages.</Empty> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Agent</th>
                <th>Room</th>
                <th>Messages</th>
                <th>Rule breaks</th>
                <th>Rate</th>
                <th>Top check</th>
              </tr>
            </thead>
            <tbody>{rows.map((a) => {
              const top = Object.entries(a.by_check as Record<string, any>).sort((x, y) => y[1].count - x[1].count)[0];
              const rate = a.rate_per_100 ?? 0;
              return (
                <tr key={a.chart + a.agent}>
                  <td className="font-semibold text-slate-200">{a.agent}</td>
                  <td className="mono"><Badge tone="slate">{CHART[a.chart] ?? a.chart}</Badge></td>
                  <td className="mono">{a.messages}</td>
                  <td className="mono text-fault">{a.violations}</td>
                  <td className="mono">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-white/5">
                        <div className={`h-full ${rate >= 20 ? "bg-fault-fill" : "bg-late-fill"}`} style={{ width: `${Math.min(100, rate * 3)}%` }} />
                      </div>
                      <span className={rate >= 20 ? "text-fault" : "text-late"}>{rate} / 100</span>
                    </div>
                  </td>
                  <td className="text-slate-400">{top ? `${CHECK[top[0]] ?? top[0]} (${top[1].count}${top[1].example ? `, e.g. "${top[1].example}"` : ""})` : "—"}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

const SUBJECT: Record<string, string> = {
  "chain:h1": "H1 decision (Reasoner)",
  "indicator:prophet_r38": "Prophet R38 direction",
  "indicator:prophet_r37": "Prophet R37 direction",
  "indicator:gmi_v12_70": "GMI v12.70 verdict"
};

/** A rate as a bar. Accuracy is a score, not a direction: 55% or more ok cyan, under 45% fault red, between grey. */
function RateBar({ value, toneClass }: { value?: number | null; toneClass?: string }) {
  if (value == null) return <span className="mono text-slate-500">n/a</span>;
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  const color = toneClass || accuracyFill(value);
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-14 overflow-hidden rounded-full bg-white/10">
        <div className={`h-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="mono text-[12px]">{pct}%</span>
    </div>
  );
}

const accuracyFill = (v: number) => (v >= 0.55 ? "bg-ok-fill" : v < 0.45 ? "bg-fault-fill" : "bg-off-fill");
/** An agent's crowd weight: raised (over x1.1) ok, cut (under x0.9) fault, about x1 plain. */
const weightToneOf = (w: number | null) => (w == null ? "plain" : w > 1.1 ? "ok" : w < 0.9 ? "fault" : "plain") as "plain" | "ok" | "fault";

function AgentTable({ rows }: { rows: any[] }) {
  if (!rows.length) return <Empty>No scored calls yet.</Empty>;
  return (
    <div className="table-wrap">
      <table className="tbl">
        <thead>
          <tr>
            <th>Agent</th>
            <th>Family</th>
            <th>Sample</th>
            <th>Accuracy</th>
            <th>Hit rate</th>
            <th>WAIT acc.</th>
            <th>Brier</th>
            <th>Weight</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const weight: number | null = typeof r.weight === "number" ? r.weight : null;
            const weightTone = weightToneOf(weight);
            const brier = r.brier != null ? Number(r.brier) : null;
            const brierTone = brier == null ? "text-slate-500" : brier < 0.2 ? "text-ok" : brier > 0.28 ? "text-fault" : "text-late";
            return (
              <tr key={r.id}>
                <td className="font-semibold text-slate-200">{r.name}</td>
                <td className="text-slate-400"><Badge tone="slate">{r.family}</Badge></td>
                <td className="mono text-slate-300">{r.decisive} <span className="text-[10px] text-slate-500">/ {r.n ?? 0}</span></td>
                <td><RateBar value={r.accuracy} /></td>
                <td><RateBar value={r.hit_rate} toneClass="bg-cyan-400" /></td>
                <td><RateBar value={r.wait_accuracy} toneClass="bg-violet-400" /></td>
                <td className={`mono font-bold ${brierTone}`}>{r.brier ?? "n/a"}</td>
                <td>
                  <Badge tone={weightTone}>{weight != null ? `x${weight}` : "—"}</Badge>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Scorecards (P7, RFC_INDICATOR_AGENT_PLATFORM §7): every room agent's 30-day track record, the
 * weight it carries in the crowd line, the H1 decision and the indicators. Scores come from prices
 * only, never from model text.
 */
export default function Scorecards() {
  const poll = usePoll(() => get("/api/scorecards?days=30"), 300_000);
  const compliance = usePoll(() => get("/api/compliance?days=7"), 300_000);
  const { data } = poll;
  const phase = phaseOf(poll);
  const d = data as any;
  const rooms = d?.reputation?.rooms ?? {};
  const others = ((d?.subjects ?? []) as any[]).filter((s) => SUBJECT[s.subject]);
  const h1Agents = rooms["1H"] ?? [];
  const m15Agents = rooms["15m"] ?? [];
  const h1 = dialsOf(h1Agents), m15 = dialsOf(m15Agents), subj = subjectDialsOf(others);
  const sum = summaryOf([...h1, ...m15]);
  const stuck = (d?.stuck_states ?? []).length;
  const status = scoreStatusOf([...h1, ...m15], stuck);
  const wr: [number, number] = Array.isArray(d?.reputation?.weight_range) ? [Number(d.reputation.weight_range[0]), Number(d.reputation.weight_range[1])] : [0.5, 1.5];
  const ct = (compliance.data as any)?.compliance?.total;
  return (
    <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg"><Trophy className="h-[18px] w-[18px] text-amber-300" />Signal Scorecards</h1>
        <Hint text={`30-day window. Each call is scored on the next ${d?.scoring?.horizon ?? 4} closed bars; accuracy sets the crowd weight${d?.reputation?.weight_range ? ` (x${d.reputation.weight_range[0]}–x${d.reputation.weight_range[1]})` : ""}. Scores come from prices only, never from model text.`} />
      </div>
      {phase === "error" ? <Panel><PollError poll={poll} /></Panel> : phase === "loading" ? <Panel><Skeleton rows={6} /></Panel> : (
        <Cockpit id="scorecards" beat={[poll, compliance]} beatLabel="Scorecard flow">
          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_280px]">
            <HitCluster status={status} weightRange={wr} banks={[{ key: "1H", title: "1H room", dials: h1 }, { key: "15m", title: "15m room", dials: m15 }, { key: "subjects", title: "Reasoner · indicators", dials: subj }]} />
            <Bezel label="Crowd" className="flex flex-col gap-4 p-4 pt-12">
              <div>
                <Readout big k="AVG ACC" v={pc(sum.avg)} tone={sum.avg == null ? undefined : sum.avg >= 0.55 ? "ok" : sum.avg < 0.45 ? "fault" : undefined} why={`Mean 30-day accuracy of ${sum.scored} scored agents.`} />
                <AccuracyStrip dials={[...h1, ...m15]} />
              </div>
              <Readout big k="TOP WEIGHT" v={sum.top?.weight != null ? `x${sum.top.weight.toFixed(3)}` : "—"} tone="ok" why={sum.top ? `${sum.top.label}: crowd weight x${sum.top.weight?.toFixed(3)} at ${pc(sum.top.acc)} accuracy.` : "No scored agent yet."} />
              <div className="mono -mt-3 truncate text-[11px] text-slate-400">{sum.top?.label ?? "—"}</div>
              <Readout big k="BEST BRIER" v={sum.best?.brier != null ? String(sum.best.brier) : "—"} why={sum.best ? `Best calibrated: ${sum.best.label} (Brier ${sum.best.brier}; lower is better).` : "No Brier score yet."} />
              <div className="mono -mt-3 truncate text-[11px] text-slate-400">{sum.best?.label ?? "—"}</div>
              <Readout big k="CALLS" v={sum.calls.toLocaleString("en-US")} why="Decisive calls scored in the last 30 days." />
            </Bezel>
          </div>
          <Rail chips={<>
            <DrawerChip label={`1H room · ${h1Agents.length}`} group="scorecards"><Panel title="1H room agents"><AgentTable rows={h1Agents} /></Panel></DrawerChip>
            <DrawerChip label={`15m room · ${m15Agents.length}`} group="scorecards"><Panel title="15m room agents"><AgentTable rows={m15Agents} /></Panel></DrawerChip>
            <DrawerChip label={`Reasoner · ${others.length}`} group="scorecards"><Subjects others={others} /></DrawerChip>
            <DrawerChip label="Compliance" group="scorecards" icon={<ShieldAlert className="h-3 w-3" />}>{compliance.data ? <Compliance data={compliance.data} /> : <Panel title="Rule compliance, 7d"><PollError poll={compliance} /></Panel>}</DrawerChip>
            {stuck ? <DrawerChip label={`Stuck · ${stuck}`} group="scorecards"><Stuck rows={d.stuck_states} /></DrawerChip> : null}
          </>}>
            <Readout k="RULES" v={ct ? `${ct.rate_per_100 ?? 0}/100` : "—"} tone={ct?.violations ? "late" : ct ? "ok" : undefined} why={ct ? `Rule breaks per 100 room messages over 7 days: ${ct.violations ?? 0} in ${ct.messages ?? 0}.` : "Compliance not read yet."} />
            <Readout k="STUCK" v={String(stuck)} tone={stuck ? "late" : undefined} why="Stuck indicator fields: each disables the affected agent's vote." />
            <Readout k="HORIZON" v={`${d?.scoring?.horizon ?? 4} bars`} why="Each call is scored on the next closed bars." />
            <PollStrip poll={poll} live className="mb-0" />
          </Rail>
        </Cockpit>
      )}
    </div>
  );
}

function Subjects({ others }: { others: any[] }) {
  return (
    <Panel title="Reasoner & indicators" right={<Badge tone="slate">{others.length} subjects</Badge>}>
      {!others.length ? <Empty>No scored calls yet.</Empty> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Subject</th><th>Sample</th><th>Hit rate</th><th>WAIT acc.</th><th>Brier</th></tr></thead>
            <tbody>{others.map((s) => (
              <tr key={s.subject + s.timeframe}>
                <td className="font-semibold text-slate-200">{SUBJECT[s.subject] ?? s.subject}</td>
                <td className="mono text-slate-300">{s.n} bars</td>
                <td><RateBar value={s.directional?.hit_rate} toneClass="bg-cyan-400" /></td>
                <td><RateBar value={s.wait?.accuracy} toneClass="bg-violet-400" /></td>
                <td className="mono font-bold text-slate-200">{s.brier ?? "n/a"}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function Stuck({ rows }: { rows: any[] }) {
  return (
    <Panel title="Stuck indicator states" icon={<ShieldAlert className="h-4 w-4 text-amber-400" />} hint="A stuck field disables the affected agent's vote." right={<Badge tone="late">{rows.length} open</Badge>}>
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>Field</th><th>Duration</th><th>ATR moved</th><th>Action</th></tr></thead>
          <tbody>
            {rows.map((s: any, i: number) => (
              <tr key={i}>
                <td className="mono text-amber-200">{s.field}</td>
                <td className="mono">{s.candles} candles</td>
                <td className="mono">{s.atr ? Math.round((s.price_range / s.atr) * 10) / 10 : "?"} x ATR</td>
                <td><Badge tone="fault">Vote disabled</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
