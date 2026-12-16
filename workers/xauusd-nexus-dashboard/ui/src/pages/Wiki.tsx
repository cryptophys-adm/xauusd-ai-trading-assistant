import { useState, type ReactNode } from "react";
import { BookOpen, Search } from "lucide-react";
import clsx from "clsx";
import { Empty, Panel, PollError, Skeleton } from "../components/ui";
import { CHIP, T, rgba } from "../lib/tokens";
import { usePoll } from "../lib/usePoll";
import {
  BINDINGS, CONTROL_MODES, COUNCIL, DECISION_RECORD, EXECUTION_PARTS, FLOW, GATES_AFTER, GUARDRAILS, HELD, INTENT_KINDS, INTENT_LIFE,
  MAJORITY, NEIGHBOURS, PRE_COUNCIL_GATES, PUSH_TOPICS, RECORD_ONLY, ROOMS, ROOM_PHASES, SAFEGUARDS, SIGNAL_GATES, STORES,
  SWITCH_FAMILIES, SWITCH_RULES, SWITCH_SOURCES, SWITCH_STATES, TERMS, WIKI_PAGES, WORKERS, type WikiFact, type WikiPageKey, type WikiStep
} from "../lib/wikiContent";
import { WIKI_READS, byFamily, formerlyText, heading, readWikiMetrics, sourceParts, type WikiAgent, type WikiAnswer, type WikiMetrics, type WikiTerm } from "../lib/wikiMetrics";

// The Wiki (owner 2026-12-15: "Grup Wiki sendiri, lengkap"; docs/METRIC_NAMING.md decision 4): six read-only pages that
// explain the platform. Architecture, Decision Pipeline, Execution and Switches render lib/wikiContent.ts (static, typed,
// pinned to the code by test/nexus-wiki.test.mjs); Agents & Metrics and the Glossary's vocabulary render what
// GET /api/wiki/metrics returns (lib/wikiMetrics.ts). No control, no write, no price or account figure on any of them.

const BODY = "text-[12.5px] leading-relaxed text-slate-300";
const LINK = "text-ok underline-offset-2 hover:underline";

/** The page frame: the title, "Wiki · Read-only", the lead, the body and the links to the pages before and after. */
function Shell({ page, children }: { page: WikiPageKey; children: ReactNode }) {
  const i = WIKI_PAGES.findIndex((p) => p.key === page);
  const p = WIKI_PAGES[i], prev = WIKI_PAGES[i - 1], next = WIKI_PAGES[i + 1];
  return (
    <div className="mx-auto flex max-w-[1180px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5" data-wiki={page}>
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg"><BookOpen className="h-[18px] w-[18px] text-cyan-300" aria-hidden="true" />{p.label}</h1>
          <span className="text-[11px] text-muted">Wiki · Read-only</span>
        </div>
        <p className="max-w-[78ch] text-[13px] leading-relaxed text-fg-2">{p.lead}</p>
      </div>
      {children}
      <nav aria-label="Wiki pages" className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px]">
        {prev ? <a href={`/#/${prev.key}`} className={clsx(LINK, "inline-flex min-h-[44px] items-center sm:min-h-0")}>← {prev.label}</a> : <span aria-hidden="true" />}
        {next ? <a href={`/#/${next.key}`} className={clsx(LINK, "inline-flex min-h-[44px] items-center sm:min-h-0")}>{next.label} →</a> : <span aria-hidden="true" />}
      </nav>
    </div>
  );
}

/** Terms and their explanations: a definition list, two columns from a tablet up. */
function Facts({ items, mono = false }: { items: readonly WikiFact[]; mono?: boolean }) {
  return (
    <dl className="flex flex-col divide-y divide-white/5">
      {items.map((f) => (
        <div key={f.term} className="grid grid-cols-1 gap-1 py-2.5 first:pt-0 last:pb-0 sm:grid-cols-[minmax(150px,230px)_1fr] sm:gap-4">
          <dt className="flex flex-col gap-0.5">
            <span className={clsx("text-[12.5px] text-fg", mono ? "mono" : "font-semibold")}>{f.term}</span>
            {f.code ? <span className="mono break-all text-[11px] text-muted">{f.code}</span> : null}
          </dt>
          <dd className={BODY}>{f.text}</dd>
        </div>
      ))}
    </dl>
  );
}

const MODE_CHIP: Record<NonNullable<WikiStep["mode"]>, { text: string; cls: string; title: string } | null> = {
  always: null,
  switch: { text: "by switch", cls: CHIP.off, title: "Present or acting only while its switch says so." },
  record: { text: "record", cls: CHIP.shadow, title: "It stamps what it would have done and does not block." }
};

/** An ordered list: the position, the label, the code's id (with `ids`) and, for a rule, how it applies today. */
function Steps({ items, ids = false }: { items: readonly WikiStep[]; ids?: boolean }) {
  return (
    <ol className="flex flex-col gap-1.5">
      {items.map((s, i) => {
        const chip = s.mode ? MODE_CHIP[s.mode] : null;
        return (
          <li key={s.id} className="glass-inner flex items-start gap-3 px-3 py-2.5">
            <span className="mono mt-px inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-white/10 text-[11px] text-fg-2" aria-hidden="true">{i + 1}</span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-[12.5px] font-semibold text-fg">{s.label}</span>
                {ids ? <span className="mono text-[11px] text-muted">{s.id}</span> : null}
                {chip ? <span className={clsx("chip", chip.cls)} title={chip.title}>{chip.text}</span> : null}
              </div>
              <p className={BODY}>{s.text}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** "See it live": links to the pages that show the values in force. */
function SeeLive({ links }: { links: [label: string, href: string][] }) {
  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-fg-2">
      <span>See it live:</span>
      {links.map(([label, href]) => <a key={href} href={href} className={LINK}>{label}</a>)}
    </p>
  );
}

const Para = ({ children }: { children: ReactNode }) => <p className={clsx(BODY, "max-w-[82ch]")}>{children}</p>;

// ---------------------------------------------------------------- Architecture

type Box = { x: number; y: number; w: number; h: number; title: string; lines: string[]; tone?: "ok" | "plain" };
const BOXES: Record<string, Box> = {
  terminal: { x: 16, y: 112, w: 176, h: 116, title: "Owner's terminal", lines: ["feed bridge", "execution bridge", "executor EA"] },
  omega: { x: 284, y: 112, w: 150, h: 116, title: "Omega", lines: ["control page", "bridge endpoints"] },
  ai: { x: 504, y: 92, w: 196, h: 156, title: "AI Worker", lines: ["rooms → council → gates", "ledger · position manager", "Omega planner", "database · cache · queue"], tone: "ok" },
  market: { x: 740, y: 16, w: 160, h: 84, title: "Market data Worker", lines: ["bar series", "local engines"] },
  news: { x: 740, y: 262, w: 160, h: 68, title: "News Worker", lines: ["hourly news pull"] },
  nexus: { x: 300, y: 292, w: 250, h: 76, title: "Nexus", lines: ["pages · read-only proxy", "push hub"] }
};
type Arrow = { d: string; label: string; lx: number; ly: number; anchor?: "start" | "middle" | "end" };
const ARROWS: Arrow[] = [
  { d: "M192 146 H280", label: "bars, results", lx: 238, ly: 138 },
  { d: "M284 194 H196", label: "intents", lx: 238, ly: 212 },
  { d: "M434 146 H500", label: "sync", lx: 469, ly: 138 },
  { d: "M504 194 H438", label: "plan", lx: 469, ly: 212 },
  { d: "M740 74 L704 106", label: "snapshots", lx: 716, ly: 78, anchor: "end" },
  { d: "M700 226 L736 270", label: "news reads", lx: 708, ly: 272, anchor: "end" },
  { d: "M510 292 L546 252", label: "GET /api", lx: 536, ly: 282, anchor: "start" },
  { d: "M359 228 V288", label: "push", lx: 367, ly: 262, anchor: "start" }
];

/** The five Workers and the owner's terminal, with what flows between them. Scrolls sideways on a phone. */
export function ArchitectureDiagram() {
  return (
    <div className="overflow-x-auto" tabIndex={0} role="group" aria-label="System diagram, scrolls sideways on a narrow screen">
      <svg viewBox="0 0 916 384" className="w-full min-w-[720px]" role="img"
        aria-label="Diagram: the owner's terminal exchanges bars, results and intents with Omega; Omega syncs with the AI Worker and receives the plan; the Market data Worker sends snapshots to the AI Worker; the AI Worker reads news from the News Worker; Nexus reads the AI Worker and receives pushes.">
        <defs>
          <marker id="wiki-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 L8 4 L0 8 z" fill={T.fg2} />
          </marker>
        </defs>
        {ARROWS.map((a) => (
          <g key={a.d}>
            <path d={a.d} fill="none" stroke={T.fg2} strokeWidth={1.2} markerEnd="url(#wiki-arrow)" />
            <text x={a.lx} y={a.ly} textAnchor={a.anchor ?? "middle"} fontSize="10.5" fill={T.fg2}>{a.label}</text>
          </g>
        ))}
        {Object.entries(BOXES).map(([id, b]) => (
          <g key={id}>
            <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={10} fill={b.tone === "ok" ? rgba(T.okFill, 0.07) : T.borderSoft} stroke={b.tone === "ok" ? rgba(T.okFill, 0.4) : T.border} />
            <text x={b.x + 12} y={b.y + 22} fontSize="12.5" fontWeight={600} fill={T.fg}>{b.title}</text>
            {b.lines.map((l, i) => <text key={l} x={b.x + 12} y={b.y + 42 + i * 16} fontSize="10.5" fill={T.fg2}>{l}</text>)}
          </g>
        ))}
      </svg>
    </div>
  );
}

const titleOf = (name: string) => WORKERS.find((w) => w.name === name)?.title ?? name;

export function ArchitectureView() {
  return (
    <Shell page="wiki-architecture">
      <Panel title="The whole system">
        <ArchitectureDiagram />
        <p className="mb-2 text-[11px] text-muted sm:hidden">Scroll the diagram sideways to see all of it.</p>
        <Para>Exactly five Workers run in production. They reach each other through private bindings, never over the public internet, and share no secret. Orders are placed in one place only: the owner's own terminal.</Para>
      </Panel>
      <Panel title="The five Workers">
        <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
          {WORKERS.map((w) => (
            <div key={w.name} className="glass-inner flex flex-col gap-1.5 p-3" data-worker={w.name}>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-[13px] font-semibold text-fg">{w.title}</span>
                <span className="mono break-all text-[11px] text-muted">{w.name}</span>
              </div>
              <p className={BODY}>{w.role}</p>
              <p className="text-[12px] leading-relaxed text-fg-2"><span className="text-fg">Owns:</span> {w.owns}</p>
            </div>
          ))}
        </div>
      </Panel>
      <Panel title="From a bar to an order">
        <Steps items={FLOW} />
        <SeeLive links={[["War Room", "/#/"], ["Decision Journal", "/#/audit"], ["System Health", "/#/status"]]} />
      </Panel>
      <Panel title="Bindings">
        <ul className="flex flex-col divide-y divide-white/5">
          {BINDINGS.map((b) => (
            <li key={`${b.from}:${b.binding}`} className="grid grid-cols-1 gap-1 py-2.5 first:pt-0 last:pb-0 sm:grid-cols-[minmax(220px,300px)_1fr] sm:gap-4">
              <div className="flex flex-col gap-0.5">
                <span className="text-[12.5px] font-semibold text-fg">{titleOf(b.from)} → {titleOf(b.to)}</span>
                <span className="mono text-[11px] text-muted">{b.binding} · {b.kind}</span>
              </div>
              <span className={BODY}>{b.carries}</span>
            </li>
          ))}
        </ul>
      </Panel>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Stores">
          <ul className="flex flex-col divide-y divide-white/5">
            {STORES.map((s) => (
              <li key={`${s.kind}:${s.name}`} className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={clsx("chip", CHIP.plain)}>{s.kind}</span>
                  <span className="mono text-[12px] text-fg">{s.name}</span>
                  <span className="text-[11px] text-muted">{s.owner}</span>
                </div>
                <span className={BODY}>{s.holds}</span>
              </li>
            ))}
          </ul>
        </Panel>
        <div className="flex flex-col gap-4">
          <Panel title="Push topics"><Facts items={PUSH_TOPICS} mono /></Panel>
          <Panel title="What is record only"><Facts items={RECORD_ONLY} /></Panel>
          <Panel title="Neighbours outside this repository"><Facts items={NEIGHBOURS} /></Panel>
        </div>
      </div>
    </Shell>
  );
}

// ---------------------------------------------------------------- Decision Pipeline

export function PipelineView() {
  return (
    <Shell page="wiki-pipeline">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Rooms"><Facts items={ROOMS} /></Panel>
        <Panel title="How a room meets"><Steps items={ROOM_PHASES} /></Panel>
      </div>
      <Panel title="The council"><Facts items={COUNCIL} /></Panel>
      <Panel title="Weighted majority rule">
        <div className="flex flex-col gap-2">
          <Para>{MAJORITY.rule}</Para>
          <Para>{MAJORITY.shares}</Para>
          <Para>{MAJORITY.decay}</Para>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[420px] text-left text-[12px]">
            <thead>
              <tr className="text-[11px] text-muted">
                <th scope="col" className="py-1.5 pr-3 font-medium">Trading mode</th>
                <th scope="col" className="py-1.5 pr-3 font-medium">Vote share above</th>
                <th scope="col" className="py-1.5 pr-3 font-medium">Or score at least</th>
                <th scope="col" className="py-1.5 font-medium">Reward-to-risk minimum</th>
              </tr>
            </thead>
            <tbody className="mono text-fg">
              {MAJORITY.modes.map((m) => (
                <tr key={m.mode} className="border-t border-white/5">
                  <th scope="row" className="py-1.5 pr-3 font-normal">{m.mode}</th>
                  <td className="py-1.5 pr-3">{m.share.toFixed(2)}</td>
                  <td className="py-1.5 pr-3">{m.score.toFixed(2)}</td>
                  <td className="py-1.5">{m.reward > 0 ? `${m.reward}R` : "none"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[12px] leading-relaxed text-fg-2">{MAJORITY.note}</p>
      </Panel>
      <Panel title="Guardrails and gates, in order">
        <div className="flex flex-col gap-4">
          <section className="flex flex-col gap-2">
            <h3 className="text-[12px] font-semibold text-fg">1 · Before the council is asked</h3>
            <Steps items={PRE_COUNCIL_GATES} ids />
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="text-[12px] font-semibold text-fg">2 · Guardrails of the chosen side</h3>
            <Steps items={GUARDRAILS} ids />
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="text-[12px] font-semibold text-fg">3 · After the guardrails</h3>
            <Steps items={GATES_AFTER} ids />
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="text-[12px] font-semibold text-fg">4 · When the signal is read for execution</h3>
            <Steps items={SIGNAL_GATES} />
          </section>
        </div>
        <div className="mt-3"><Facts items={[HELD]} /></div>
        <SeeLive links={[["Risk Gates", "/#/gating"], ["Decision Journal", "/#/audit"]]} />
      </Panel>
      <Panel title="What a decision record holds"><Facts items={DECISION_RECORD} /></Panel>
    </Shell>
  );
}

// ---------------------------------------------------------------- Execution

export function ExecutionView() {
  return (
    <Shell page="wiki-execution">
      <Panel title="Who does what"><Facts items={EXECUTION_PARTS} /></Panel>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Intents"><Facts items={INTENT_KINDS} mono /></Panel>
        <div className="flex flex-col gap-4">
          <Panel title="Life of an intent"><Steps items={INTENT_LIFE} /></Panel>
          <Panel title="Execution control"><Facts items={CONTROL_MODES} mono /></Panel>
        </div>
      </div>
      <Panel title="What can stop a trade">
        <Facts items={SAFEGUARDS} />
        <p className="mt-3 text-[12px] leading-relaxed text-fg-2">This page describes. The controls themselves are on <a href="/#/omega" className={LINK}>Omega</a> and <a href="/#/strategy" className={LINK}>Strategy Agents</a>, for the owner only.</p>
      </Panel>
    </Shell>
  );
}

// ---------------------------------------------------------------- Switches

export function SwitchesWikiView() {
  return (
    <Shell page="wiki-switches">
      <Panel title="Off, record, on">
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {SWITCH_STATES.map((s) => (
            <li key={s.value} className="glass-inner flex flex-col gap-1.5 p-3">
              <span className={clsx("chip mono self-start", CHIP[s.tone])}>{s.value}</span>
              <span className={BODY}>{s.text}</span>
            </li>
          ))}
        </ul>
      </Panel>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Where a value comes from"><Steps items={SWITCH_SOURCES} /></Panel>
        <Panel title="Rules"><Facts items={SWITCH_RULES} /></Panel>
      </div>
      <Panel title="Families">
        <Facts items={SWITCH_FAMILIES.map((f) => ({ term: f.label, text: f.text }))} />
        <p className="mt-3 text-[12px] leading-relaxed text-fg-2">Each switch, its value now and where that value comes from: <a href="/#/switches" className={LINK}>Master Switch</a>.</p>
      </Panel>
    </Shell>
  );
}

// ---------------------------------------------------------------- Agents & Metrics

const NOT_SERVED = "The dictionary is generated from the code by the AI Worker. It appears here once that route is deployed.";
const has = (s: string | null | undefined, q: string) => (s ?? "").toLowerCase().includes(q);

/** The agents matching `query` (in the agent's names or id, or in a metric's label, field or meaning), each with its matching metrics. */
export function filterAgents(agents: WikiAgent[], query: string): WikiAgent[] {
  const q = query.trim().toLowerCase();
  if (!q) return agents;
  return agents.flatMap((a) => {
    if (has(a.name, q) || has(a.formerly, q) || has(a.id, q) || has(a.family, q) || has(a.kind, q)) return [a];
    const metrics = a.metrics.filter((m) => has(m.label, q) || has(m.field, q) || m.fields.some((f) => has(f, q)) || has(m.computes, q) || has(m.formerly, q));
    return metrics.length ? [{ ...a, metrics }] : [];
  });
}

function AgentCard({ a, open }: { a: WikiAgent; open: boolean }) {
  const was = formerlyText(a.name, a.formerly);
  const src = sourceParts(a.source);
  return (
    <details className="glass-inner group" open={open} data-agent={a.id || a.name}>
      <summary className="flex min-h-[44px] cursor-pointer list-none flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-2.5 marker:hidden">
        <span className="text-[13px] font-semibold text-fg">{a.name}</span>
        {was ? <span className="text-[11px] text-muted">{was}</span> : null}
        {a.dismantled ? <span className={clsx("chip", CHIP.off)} title="No longer speaks in a room. Its stored messages and scores keep its name.">dismantled{a.dismantled.on ? ` ${a.dismantled.on}` : ""}</span> : null}
        <span className="ml-auto mono text-[11px] text-fg-2">{a.metrics.length ? `${a.metrics.length} ${a.metrics.length === 1 ? "metric" : "metrics"}` : a.kind ?? ""}</span>
      </summary>
      <div className="flex flex-col gap-2.5 border-t border-white/5 px-3 py-3">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {a.id ? <span className={clsx("chip mono font-normal", CHIP.plain)} title="The stored id. It does not change with the name.">{a.id}</span> : null}
          {a.kind ? <span className={clsx("chip", CHIP.plain)}>{a.kind}</span> : null}
          {a.rooms.map((r) => <span key={r} className={clsx("chip", CHIP.plain)}>{r}</span>)}
        </div>
        {a.dismantled?.why ? <p className="max-w-[82ch] text-[12px] text-fg-2">{a.dismantled.why}</p> : null}
        {a.metrics.length ? (
          <ul className="flex flex-col divide-y divide-white/5">
            {a.metrics.map((m, i) => {
              const old = formerlyText(m.label, m.formerly);
              return (
                <li key={`${m.field}:${i}`} className="grid grid-cols-1 gap-1 py-2 first:pt-0 last:pb-0 sm:grid-cols-[minmax(180px,280px)_1fr] sm:gap-4">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[12.5px] font-semibold text-fg">{m.label}</span>
                    {(m.fields.length ? m.fields : m.field ? [m.field] : []).map((f) => <code key={f} className="mono break-all text-[11px] text-muted" title="The stored field name. It does not change with the label.">{f}</code>)}
                  </div>
                  <div className="flex flex-col gap-0.5">
                    {m.computes ? <span className={BODY}>{m.computes}</span> : <span className="text-[12px] text-muted">No description in the dictionary.</span>}
                    {old ? <span className="text-[11px] text-muted">{old}</span> : null}
                    {m.source ? <span className="break-words text-[11px] text-muted">{m.source}</span> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : <p className="text-[12px] text-muted">No metric listed for this agent.</p>}
        {src.length ? (
          <dl className="flex flex-col gap-0.5 text-[11px] text-muted">
            {src.map((r) => <div key={r.k} className="flex flex-wrap gap-x-1.5"><dt>{r.k}</dt><dd className={clsx("break-all text-fg-2", r.code && "mono")}>{r.v}</dd></div>)}
          </dl>
        ) : null}
      </div>
    </details>
  );
}

/** The dictionary as it was answered: every agent by family, its metrics inside. `query` filters; a filter opens the matches. */
export function AgentsBody({ data, query = "" }: { data: WikiMetrics; query?: string }) {
  const shown = filterAgents(data.agents, query);
  const metrics = data.agents.reduce((n, a) => n + a.metrics.length, 0);
  const gone = data.agents.filter((a) => a.dismantled).length;
  if (!data.agents.length) return <Empty when="The answer lists none. Nothing is filled in here by hand.">No agent in the dictionary</Empty>;
  return (
    <div className="flex flex-col gap-4">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-fg-2">
        <span><span className="mono text-fg">{data.agents.length}</span> agents</span>
        <span><span className="mono text-fg">{metrics}</span> metrics</span>
        {gone ? <span><span className="mono text-fg">{gone}</span> dismantled</span> : null}
        {data.version ? <span className="mono">version {data.version}</span> : null}
      </p>
      {shown.length ? byFamily(shown).map((g) => (
        <Panel key={g.family} title={heading(g.family)} right={<span className="mono text-[11px] text-fg-2">{g.agents.length}</span>}>
          <div className="flex flex-col gap-1.5">{g.agents.map((a) => <AgentCard key={a.id || a.name} a={a} open={query.trim() !== ""} />)}</div>
        </Panel>
      )) : <Empty>No agent or metric matches “{query.trim()}”.</Empty>}
    </div>
  );
}

export function AgentsView({ answer, query = "", onQuery, error }: { answer: WikiAnswer | null; query?: string; onQuery?: (q: string) => void; error?: ReactNode }) {
  return (
    <Shell page="wiki-agents">
      {answer?.kind === "ready" && answer.data.agents.length ? (
        <label className="glass-inner flex min-h-[44px] items-center gap-2 px-3 sm:max-w-[420px]">
          <Search className="h-4 w-4 shrink-0 text-fg-2" aria-hidden="true" />
          <span className="sr-only">Filter agents and metrics</span>
          <input type="search" value={query} onChange={(e) => onQuery?.(e.target.value)} placeholder="Filter by agent, metric or field"
            className="w-full bg-transparent py-2 text-[13px] text-fg outline-hidden placeholder:text-muted" />
        </label>
      ) : null}
      {error}
      {answer == null ? (error ? null : <Panel><Skeleton rows={6} /></Panel>)
        : answer.kind === "unavailable" ? <Panel title="Agents and metrics"><Empty when={NOT_SERVED}>Not available yet</Empty></Panel>
        : <AgentsBody data={answer.data} query={query} />}
    </Shell>
  );
}

// ---------------------------------------------------------------- Glossary

const byTerm = <X extends { term: string }>(xs: readonly X[]): X[] => [...xs].sort((a, b) => a.term.localeCompare(b.term, "en", { sensitivity: "base" }));

function Vocabulary({ terms }: { terms: WikiTerm[] }) {
  if (!terms.length) return <Empty when="The answer lists none. Nothing is filled in here by hand.">No term in the dictionary</Empty>;
  return (
    <dl className="flex flex-col divide-y divide-white/5">
      {terms.map((t) => (
        <div key={t.term} className="grid grid-cols-1 gap-1 py-2.5 first:pt-0 last:pb-0 sm:grid-cols-[minmax(150px,230px)_1fr] sm:gap-4">
          <dt className="flex flex-col gap-0.5">
            <span className="text-[12.5px] font-semibold text-fg">{t.term}</span>
            {formerlyText(t.term, t.formerly) ? <span className="text-[11px] text-muted">{formerlyText(t.term, t.formerly)}</span> : null}
          </dt>
          <dd className={BODY}>{t.meaning ?? <span className="text-muted">No meaning in the dictionary.</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

export function GlossaryView({ answer, error }: { answer: WikiAnswer | null; error?: ReactNode }) {
  return (
    <Shell page="wiki-glossary">
      <Panel title="Council vocabulary" hint="From the same generated dictionary as Agents & Metrics.">
        {error}
        {answer == null ? (error ? null : <Skeleton rows={4} />)
          : answer.kind === "unavailable" ? <Empty when={NOT_SERVED}>Not available yet</Empty>
          : <Vocabulary terms={answer.data.vocabulary} />}
      </Panel>
      <Panel title="Terms"><Facts items={byTerm(TERMS)} /></Panel>
    </Shell>
  );
}

// ---------------------------------------------------------------- the routed pages

/** The dictionary read, shared by Agents & Metrics and the Glossary (one GET, every 10 minutes). */
function useWikiMetrics() {
  const poll = usePoll(readWikiMetrics, WIKI_READS.metrics.everyMs);
  // A failed read with nothing on screen is the page's error; with an answer on screen the answer stays.
  const error = poll.error && poll.data == null ? <PollError poll={poll} /> : null;
  return { answer: poll.data, error };
}

export function WikiArchitecture() { return <ArchitectureView />; }
export function WikiPipeline() { return <PipelineView />; }
export function WikiExecution() { return <ExecutionView />; }
export function WikiSwitches() { return <SwitchesWikiView />; }
export function WikiAgents() {
  const { answer, error } = useWikiMetrics();
  const [query, setQuery] = useState("");
  return <AgentsView answer={answer} query={query} onQuery={setQuery} error={error} />;
}
export function WikiGlossary() {
  const { answer, error } = useWikiMetrics();
  return <GlossaryView answer={answer} error={error} />;
}
