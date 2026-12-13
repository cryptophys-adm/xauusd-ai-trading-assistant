import { ArrowUpRight, ChevronDown, ChevronRight, Route, Send } from "lucide-react";
import clsx from "clsx";
import { Fragment, useState, type ReactNode } from "react";
import { Badge, Dot, Empty, ErrorBox, Hint, Panel, PollBody, PollError, phaseOf } from "./ui";
import { CHIP, TEXT, type Tone } from "../lib/tokens";
import { readDated, usePoll, type Poll } from "../lib/usePoll";
import { wallOf } from "../lib/pollState";
import {
  MODEL_ROUTER_EVERY_MS, MODEL_ROUTER_PATH, NO_DATA_TEXT, PROVIDER_FILL, PROVIDER_NAME, PROVIDER_SHORT, PROVIDERS, answerOfError, routerStateOf, ruleWords,
  type Cell, type ChainStep, type GroupKey, type GroupView, type Meter, type Mix, type ProviderKey, type RoleView, type RouterAnswer, type RouterState, type RouterView, type ShareSeg, type Stats
} from "../lib/modelRouter";

/**
 * MR1, the Model router card on System status (owner-approved mockup, 2026-11-28): the chain each routed call walks
 * (Beam, then Claude Haiku 5.5, then Workers AI), the decision and text role groups, today's spend against the caps,
 * Claude's breaker and the auto-rollback per role and provider (a role row expands in place), the decision council's
 * stance beside the 7 days before the switch, and the switches, read-only. One read, GET /api/model-router?days=1
 * (CL1 PR2, #687: before it deploys the AI Worker's 404 is "no data yet"); every field comes through lib/modelRouter.ts.
 */

const titleHint = (v: RouterView | null) => `Each routed call tries Beam first, then Claude Haiku 5.5, then Workers AI. A step that fails, times out, is invalid or is out of quota falls through to the next; Workers AI is today's path.${v ? ` Timeouts: ${v.timeouts}.` : ""}`;
const groupsHint = (v: RouterView) => `The ${v.window} (GET /api/model-router). Share: who answered each routed call; Workers AI is the remainder (it has no row of its own). Calls: routed calls. Validity: Beam's and Haiku's answers that passed the role's checks. Fallbacks: calls Beam did not answer. USD: Haiku spend. Seats and rebuttals are not routed.`;
const spendHint = (v: RouterView) => `Today (UTC). Haiku in USD against its daily cap (amber from 80%, red at the cap); Beam in tokens against xauusd's share a day. At a cap the router skips that step until the reset. Rate limits: ${v.spend.limits}.`;
const STANCE_HINT = "The council's BUY / SELL / WAIT mix today, beside the 7 days before ROUTER_DECISION last turned on. A shift here is a reason to look, not a verdict.";
const SWITCHES_HINT = "Read-only here. Change them on Model Lab's Setup tab.";
const PROVIDERS_HINT = "Per role and provider: calls asked, share of the routed calls, validity, fallbacks (asked calls passed to the next step), timeouts, p50 / p95, USD and output tokens per call. Workers AI is the remainder: it has no row of its own.";
const BREAKER_HINT = "Claude's breaker (shared with the Haiku shadow): a billing or auth error holds Haiku until the next UTC day, a rate limit for an hour. While it is open every role skips Haiku.";
const rolesHint = (v: RouterView) => `Auto-rollback, per role and provider: takes that provider out of the role on ${ruleWords(v.rule)}; it re-arms only when the owner turns the group switch off and on again. Since: when the provider was rolled back (or when the decision group last turned on). Telegram: when the notice was sent. Claude's breaker is one for every role.`;

/** SVG fills, written out whole so Tailwind finds each class in the source. */
const PROVIDER_SVG: Record<ProviderKey, string> = { beam: "fill-[#8f9ce0]", claude: "fill-[#c7ad84]", workers_ai: "fill-[#6d8aa0]" };
const TONE_SVG: Record<Tone, string> = { ok: "fill-ok-fill", late: "fill-late-fill", fault: "fill-fault-fill", off: "fill-off-fill", plain: "fill-fg-2", bull: "fill-bull-fill", bear: "fill-bear-fill", neutral: "fill-neutral-fill", shadow: "fill-ghost-fill" };

/** A number's text in its tone: the text colour when ok or unknown, else the tone's own. */
const toneText = (t: Tone) => (t === "ok" || t === "plain" ? "text-fg" : TEXT[t]);
const callsText = (n: number | null) => (n == null ? "—" : String(n));

function Chip({ c, dot = false }: { c: Cell; dot?: boolean }) {
  return <span className={clsx("chip whitespace-nowrap", CHIP[c.tone])}>{dot ? <Dot tone={c.tone} /> : null}{c.text}</span>;
}

function Swatch({ k, className }: { k: ProviderKey; className?: string }) {
  return <span aria-hidden="true" className={clsx("inline-block h-[9px] w-[9px] shrink-0 rounded-[2px]", PROVIDER_FILL[k], className)} />;
}

const SWITCHES_LINK = (
  <a href="/#/model/setup" className="inline-flex min-h-11 items-center gap-1 text-[12px] text-cyan-300 hover:text-cyan-200 sm:min-h-0">Model Lab › Setup <ArrowUpRight className="h-3 w-3" aria-hidden="true" /></a>
);

/** A bar of segments, drawn as SVG rects (attributes, never a style string: the CSP). */
function SegBar({ segs, label, h = "h-2" }: { segs: { pct: number; fill: string; title: string }[]; label: string; h?: string }) {
  let x = 0;
  const shown = segs.filter((s) => s.pct > 0);
  return (
    <svg role="img" aria-label={label} viewBox="0 0 100 10" preserveAspectRatio="none" className={clsx("block w-full overflow-hidden rounded-[4px] bg-white/7", h)}>
      {shown.map((s, i) => {
        const w = Math.max(0, s.pct - (i < shown.length - 1 ? 0.4 : 0));
        const r = <rect key={s.title} x={x} y={0} width={w} height={10} className={s.fill}><title>{s.title}</title></rect>;
        x += s.pct;
        return r;
      })}
    </svg>
  );
}

function ShareBar({ shares, off = false }: { shares: ShareSeg[]; off?: boolean }) {
  if (off) return <SegBar label="Router off: every call is Workers AI" segs={[{ pct: 100, fill: "fill-off-fill/55", title: "Workers AI 100%" }]} />;
  return <SegBar label={`Answered by: ${shares.map((s) => `${s.name} ${s.pct}%`).join(", ")}`} segs={shares.map((s) => ({ pct: s.pct, fill: PROVIDER_SVG[s.key], title: `${s.name} ${s.pct}%` }))} />;
}

function ShareNums({ shares, off = false }: { shares: ShareSeg[]; off?: boolean }) {
  if (off) return <div className="mono mt-1.5 text-[11px] text-off">router off now · every call is Workers AI</div>;
  return (
    <div className="mono mt-1.5 flex gap-2.5 text-[11px] text-fg-2">
      {shares.map((s) => <span key={s.key} className="inline-flex items-center gap-1"><Swatch k={s.key} />{s.pct}%</span>)}
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap gap-3.5 text-[11px] text-fg-2">
      {PROVIDERS.map((p) => <span key={p} className="inline-flex items-center gap-1.5"><Swatch k={p} />{PROVIDER_NAME[p]}</span>)}
    </div>
  );
}

function H3({ children, hint, className }: { children: ReactNode; hint?: string; className?: string }) {
  return <h3 className={clsx("flex items-center gap-1.5 text-[12px] font-semibold text-slate-300", className)}>{children}{hint ? <Hint text={hint} /> : null}</h3>;
}

// ------------------------------------------------------------------ the chain

function Chain({ steps }: { steps: ChainStep[] }) {
  const state = (s: ChainStep) => <span className={clsx("mono inline-flex items-center gap-1.5 whitespace-nowrap text-[11px]", TEXT[s.state.tone])}><Dot tone={s.state.tone} />{s.state.text}</span>;
  return (
    <>
      <div className="glass-inner hidden items-center gap-3.5 px-3.5 py-2.5 md:flex" aria-label="Route order: Beam, then Claude Haiku 5.5, then Workers AI">
        {steps.map((s, i) => (
          <Fragment key={s.key}>
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span className="mono w-2.5 text-[11px] text-muted">{s.n}</span>
              <Swatch k={s.key} className="h-2.5 w-2.5" />
              <div className="flex min-w-0 flex-col"><span className="whitespace-nowrap text-[12px] font-semibold text-fg">{s.name}</span><span className="whitespace-nowrap text-[11px] text-muted">{s.sub}</span></div>
              <span className="ml-auto">{state(s)}</span>
            </div>
            {i < steps.length - 1 ? <ChevronRight className="h-4 w-4 shrink-0 text-dim" aria-hidden="true" /> : null}
          </Fragment>
        ))}
      </div>
      <div className="glass-inner overflow-hidden md:hidden" aria-label="Route order: Beam, then Claude Haiku 5.5, then Workers AI">
        {steps.map((s, i) => (
          <div key={s.key} className={clsx("flex items-center gap-2.5 px-3 py-2", i > 0 && "border-t border-white/5")}>
            <span className="mono w-2.5 text-[11px] text-muted">{s.n}</span><Swatch k={s.key} />
            <div className="flex min-w-0 flex-col"><span className="text-[12px] font-semibold text-fg">{s.name}</span><span className="text-[11px] text-muted">{s.sub}</span></div>
            <span className="ml-auto shrink-0">{state(s)}</span>
          </div>
        ))}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ role groups

function StatsCells({ s }: { s: Stats }) {
  return (
    <>
      <td className="mono">{callsText(s.calls)}</td>
      <td className={clsx("mono", toneText(s.validity.tone))}>{s.validity.text}</td>
      <td className="mono">{s.fallbacks}</td>
      <td className={clsx("mono", toneText(s.timeouts.tone))}>{s.timeouts.text}</td>
      <td className="mono">{s.usd}</td>
    </>
  );
}

function Stat({ label, value, tone = "plain" }: { label: string; value: string; tone?: Tone }) {
  return <div className="flex flex-col gap-0.5"><span className="text-[11px] font-medium text-muted">{label}</span><span className={clsx("mono whitespace-nowrap text-[11.5px]", toneText(tone))}>{value}</span></div>;
}

function Groups({ v, off, openGroup, toggleGroup }: { v: RouterView; off: boolean; openGroup: GroupKey | null; toggleGroup: (g: GroupKey) => void }) {
  const roleRows = (g: GroupView) => v.roles.filter((r) => r.group === g.key);
  const toggle = (g: GroupView, phone: boolean) => (
    <button type="button" onClick={() => toggleGroup(g.key)} aria-expanded={openGroup === g.key} aria-label={`${openGroup === g.key ? "Hide" : "Show"} the roles of ${g.name}`}
      className={phone ? "-my-2 -mr-1.5 inline-flex h-11 w-11 items-center justify-center rounded-md border border-white/10 bg-white/4" : "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/4 hover:border-white/20"}>
      {phone ? <ChevronDown className={clsx("h-3.5 w-3.5 text-fg-2 transition", openGroup === g.key && "rotate-180")} aria-hidden="true" />
        : openGroup === g.key ? <ChevronDown className="h-3 w-3 text-slate-300" aria-hidden="true" /> : <ChevronRight className="h-3 w-3 text-fg-2" aria-hidden="true" />}
    </button>
  );
  return (
    <div className="glass-inner overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 pb-1.5 pt-3"><H3 hint={groupsHint(v)}>Role groups · {v.window}</H3><Legend /></div>
      <div className="table-wrap hidden md:block">
        <table className="tbl">
          <thead><tr><th>Group</th><th>Answered by</th><th>Calls</th><th>Validity</th><th>Fallbacks</th><th>Timeouts</th><th>USD</th></tr></thead>
          <tbody>
            {v.groups.map((g) => (
              <Fragment key={g.key}>
                <tr>
                  <td className="min-w-[150px]">
                    <div className="flex items-center gap-1.5">
                      {toggle(g, false)}
                      <div><div className="font-semibold text-fg">{g.name}</div><div className="mono max-w-[220px] whitespace-normal text-[10px] leading-snug text-muted">{g.roles.join(", ")}</div></div>
                    </div>
                  </td>
                  <td className="min-w-[170px]"><ShareBar shares={g.shares} off={off} /><ShareNums shares={g.shares} off={off} /></td>
                  <StatsCells s={g} />
                </tr>
                {openGroup === g.key ? roleRows(g).map((r) => (
                  <tr key={r.role} className="bg-white/2">
                    <td className="mono pl-10 text-[11.5px] text-fg">{r.role}</td>
                    <td><ShareBar shares={r.shares} off={off} /></td>
                    <StatsCells s={r.stats} />
                  </tr>
                )) : null}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <div className="md:hidden">
        {v.groups.map((g) => (
          <div key={g.key} className="flex flex-col gap-2 border-t border-white/5 px-3 py-2.5">
            <div className="flex items-center justify-between"><span className="text-[12.5px] font-semibold text-fg">{g.name}</span>{toggle(g, true)}</div>
            <div><ShareBar shares={g.shares} off={off} /><ShareNums shares={g.shares} off={off} /></div>
            <div className="grid grid-cols-3 gap-x-2.5 gap-y-2">
              <Stat label="Calls" value={callsText(g.calls)} /><Stat label="Validity" value={g.validity.text} tone={g.validity.tone} /><Stat label="Fallbacks" value={g.fallbacks} />
              <Stat label="Timeouts" value={g.timeouts.text} tone={g.timeouts.tone} /><Stat label="USD" value={g.usd} />
            </div>
            {openGroup === g.key ? (
              <div className="flex flex-col gap-1.5 border-t border-white/5 pt-2">
                {roleRows(g).map((r) => (
                  <div key={r.role} className="flex items-center gap-2 text-[11px]"><span className="mono min-w-0 flex-1 truncate text-fg">{r.role}</span><span className="mono text-fg-2">{callsText(r.stats.calls)} · <span className={toneText(r.stats.validity.tone)}>{r.stats.validity.text}</span></span></div>
                ))}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ spend

function MeterRow({ m }: { m: Meter }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2"><span className="text-[12px] text-slate-300">{m.label}</span><span className="mono text-[12px]"><span className={toneText(m.tone)}>{m.value}</span><span className="text-muted"> / {m.cap}</span></span></div>
      <SegBar label={`${m.label}: ${m.value} of ${m.cap}`} h="h-1.5" segs={[{ pct: m.pct, fill: TONE_SVG[m.tone], title: `${m.value} of ${m.cap}` }]} />
      <div className="mono text-[11px] text-muted">{m.sub}</div>
    </div>
  );
}

function Spend({ v }: { v: RouterView }) {
  const s = v.spend;
  return (
    <div className="glass-inner flex flex-col gap-3.5 px-3.5 py-3">
      <H3 hint={spendHint(v)}>Spend today</H3>
      <MeterRow m={s.haiku} />
      <div className="border-t border-white/5" />
      <MeterRow m={s.beamIn} />
      <MeterRow m={s.beamOut} />
      <div className="flex items-baseline justify-between gap-2 text-[12px]"><span className="shrink-0 text-slate-300">Rate limits</span><span className="mono text-right text-[11px] text-fg-2">{s.limits}</span></div>
    </div>
  );
}

// ------------------------------------------------------------------ the breaker and the rollbacks

function Telegram({ t }: { t: string | null }) {
  if (!t) return <span className="mono text-muted">—</span>;
  return <span className="mono inline-flex items-center gap-1.5 whitespace-nowrap text-ok"><Send className="h-3 w-3" aria-hidden="true" />{t}</span>;
}

function Rearm({ switches }: { switches: string[] }) {
  if (!switches.length) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-fg-2">
      <span>Re-arms when the owner turns {switches.join(" or ")} off and on again.</span>{SWITCHES_LINK}
    </div>
  );
}

function ProviderTable({ r }: { r: RoleView }) {
  return (
    <div className="table-wrap">
      <table className="tbl text-[11.5px] [&_td]:px-2 [&_th]:px-2">
        <thead><tr><th>Provider</th><th>Calls</th><th>Share</th><th>Validity</th><th>Fallbacks</th><th>Timeouts</th><th>p50 / p95</th><th>USD</th><th>Output / call</th></tr></thead>
        <tbody>
          {r.providers.map((p) => (
            <tr key={p.key}>
              <td className="whitespace-nowrap"><span className="inline-flex items-center gap-2"><Swatch k={p.key} /><span className="text-fg">{p.name}</span>{p.derived ? <span className="text-[10.5px] text-muted">the remainder</span> : null}</span></td>
              <td className="mono">{callsText(p.calls)}</td><td className="mono">{p.share}</td>
              <td className={clsx("mono", toneText(p.validity.tone))}>{p.validity.text}</td><td className="mono">{p.fallbacks}</td>
              <td className={clsx("mono", toneText(p.timeouts.tone))}>{p.timeouts.text}</td><td className="mono whitespace-nowrap">{p.latency}</td>
              <td className="mono">{p.usd}</td><td className="mono">{p.outPerCall}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FellThrough({ r }: { r: RoleView }) {
  const rows = r.providers.filter((p) => p.fellThrough);
  if (!rows.length) return null;
  return (
    <div className="flex flex-col gap-1 px-2.5 pt-2.5 text-[11px]">
      <span className="font-medium text-muted">Why calls fell through</span>
      {rows.map((p) => <div key={p.key} className="flex gap-2"><span className="inline-flex w-[118px] shrink-0 items-center gap-1.5 text-fg-2"><Swatch k={p.key} />{p.name}</span><span className="mono min-w-0 break-words text-slate-300">{p.fellThrough}</span></div>)}
    </div>
  );
}

function RulePanel({ r, v }: { r: RoleView; v: RouterView }) {
  if (!r.rollbacks.length) {
    return <><H3 className="mb-1.5" hint={`The provider leaves the role on ${ruleWords(v.rule)}.`}>Rollback rule</H3><p className="text-[12px] text-fg-2">Nothing rolled back for {r.role}: every provider is armed.</p></>;
  }
  return (
    <>
      {r.rollbacks.map((rb) => {
        const live = !rb.cleared;
        return (
          <div key={rb.provider} className="mb-3.5 last:mb-0">
            <H3 className="mb-2" hint={`Per role and provider: the provider leaves the role on ${ruleWords(v.rule)}. The condition that fired is red.`}>Rollback rule · {PROVIDER_SHORT[rb.provider]} on {r.role}, over {v.rule.windowHours} h</H3>
            {rb.cleared ? <p className="mb-2 text-[12px] text-fg-2">{rb.text}.</p> : null}
            <div className="mb-2.5 flex flex-col gap-1.5">
              {rb.conditions.map((c) => (
                <div key={c.key} className={clsx("flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2", c.fired && live ? "border-fault-fill/30 bg-fault-fill/8" : "border-white/6")}>
                  <span className={clsx("text-[12px]", c.fired && live ? "text-fg" : "text-slate-300")}>{c.label}</span>
                  <span className={clsx("mono inline-flex items-center gap-1.5 text-[12px]", c.fired && live ? "text-fault" : "text-slate-300")}><Dot tone={c.fired && live ? "fault" : live ? "ok" : "off"} />{c.value} · {c.fired ? "fired" : "not fired"}</span>
                </div>
              ))}
            </div>
            <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-fg-2"><span className="mono">rolled back {rb.at} · {rb.calls} calls</span><Telegram t={rb.telegram} /></div>
            <Rearm switches={rb.rearmSwitch ? [rb.rearmSwitch] : []} />
          </div>
        );
      })}
    </>
  );
}

function RoleDetail({ r, v }: { r: RoleView; v: RouterView }) {
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="glass-inner bg-black/30 px-1 pb-2.5 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 pb-1.5"><H3 hint={PROVIDERS_HINT}><span className="mono font-medium">{r.role}</span> by provider · {v.window}</H3><Legend /></div>
        <ProviderTable r={r} />
        <FellThrough r={r} />
      </div>
      <div className="glass-inner bg-black/30 px-3.5 py-3"><RulePanel r={r} v={v} /></div>
    </div>
  );
}

function Breaker({ v }: { v: RouterView }) {
  return (
    <div className={clsx("flex flex-wrap items-center gap-2 border-b border-white/5 px-3.5 py-2 text-[11.5px]", v.breaker.chip.tone === "fault" && "bg-fault-fill/5")}>
      <Chip c={v.breaker.chip} dot /><span className={v.breaker.chip.tone === "fault" ? "text-slate-200" : "text-fg-2"}>{v.breaker.text}</span><Hint text={BREAKER_HINT} />
    </div>
  );
}

function Roles({ v, open, toggle }: { v: RouterView; open: string | null; toggle: (role: string) => void }) {
  const button = (r: RoleView) => (
    <button type="button" onClick={() => toggle(r.role)} aria-expanded={open === r.role} aria-label={`${open === r.role ? "Hide" : "Show"} ${r.role} detail`}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/4 hover:border-white/20">
      {open === r.role ? <ChevronDown className="h-3 w-3 text-slate-300" aria-hidden="true" /> : <ChevronRight className="h-3 w-3 text-fg-2" aria-hidden="true" />}
    </button>
  );
  return (
    <div className="glass-inner overflow-hidden">
      <div className="flex items-center justify-between px-3.5 pb-1.5 pt-3"><H3 hint={rolesHint(v)}>Breaker and rollback, per role</H3><span className="text-[11px] font-medium text-muted md:hidden">rollback</span></div>
      <Breaker v={v} />
      {!v.roles.length ? <p className="px-3.5 py-3 text-[12px] text-muted">No routed role in the {v.window}.</p> : null}
      {v.roles.length ? (
        <div className="table-wrap hidden md:block">
          <table className="tbl">
            <thead><tr><th>Role</th><th>Group</th><th>Calls</th><th>Auto-rollback</th><th>Reason</th><th>Since</th><th>Telegram</th></tr></thead>
            <tbody>
              {v.roles.map((r) => (
                <Fragment key={r.role}>
                  <tr className={r.flagged ? "bg-fault-fill/5" : undefined}>
                    <td className="mono text-fg"><span className="inline-flex items-center gap-1.5">{button(r)}{r.role}</span></td>
                    <td className="text-fg-2">{r.groupWord}</td>
                    <td className="mono">{callsText(r.stats.calls)}</td>
                    <td><Chip c={r.rollback} /></td>
                    <td className="max-w-[340px] text-[11.5px]">{r.reasons.length ? r.reasons.map((x, i) => <div key={i} className={x.tone === "fault" ? "text-fault" : "text-fg-2"}>{x.text}</div>) : <span className="text-muted">—</span>}</td>
                    <td className="mono whitespace-nowrap text-[11px] text-fg-2">{r.since}</td>
                    <td className="text-[11px]"><Telegram t={r.telegram} /></td>
                  </tr>
                  {open === r.role ? <tr><td colSpan={7} className={clsx("px-2.5 pb-3.5 pt-0", r.flagged && "bg-fault-fill/3")}><RoleDetail r={r} v={v} /></td></tr> : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <div className="md:hidden">
        {v.roles.map((r) => (
          <div key={r.role} className={clsx("border-t border-white/5", r.flagged && "bg-fault-fill/5")}>
            <button type="button" onClick={() => toggle(r.role)} aria-expanded={open === r.role} aria-label={`${open === r.role ? "Hide" : "Show"} ${r.role} detail`} className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left">
              <span className="mono min-w-0 flex-1 truncate text-[11.5px] text-fg">{r.role}</span><Chip c={r.rollback} />
            </button>
            {open === r.role ? (
              <div className="flex flex-col gap-3 px-3 pb-3">
                <div className="grid grid-cols-[62px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[11px]">
                  <span className="text-muted">reason</span><span className="flex flex-col">{r.reasons.length ? r.reasons.map((x, i) => <span key={i} className={x.tone === "fault" ? "text-fault" : "text-fg-2"}>{x.text}</span>) : <span className="text-muted">—</span>}</span>
                  <span className="text-muted">since</span><span className="mono text-fg-2">{r.since}</span>
                  <span className="text-muted">Telegram</span><span><Telegram t={r.telegram} /></span>
                </div>
                <div className="flex flex-col gap-1.5">
                  {r.providers.map((p) => (
                    <div key={p.key} className="flex items-center gap-2 text-[11px]"><Swatch k={p.key} /><span className="min-w-0 flex-1 truncate text-fg">{p.name}</span><span className="mono text-fg-2">{callsText(p.calls)} · {p.share} · <span className={toneText(p.validity.tone)}>{p.validity.text}</span></span></div>
                  ))}
                </div>
                <FellThrough r={r} />
                {r.rollbacks.length ? <div className="rounded-lg border border-white/5 bg-black/20 px-3 py-2.5"><RulePanel r={r} v={v} /></div> : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {v.rearm.length ? <div className="border-t border-white/5 px-3.5 py-2"><Rearm switches={v.rearm} /></div> : null}
    </div>
  );
}

// ------------------------------------------------------------------ the council's stance and the switches

function MixBar({ m, label }: { m: Mix; label: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex justify-between gap-2 text-[11.5px]"><span className="text-fg-2">{label}</span><span className="mono shrink-0 whitespace-nowrap text-muted">n {m.n}</span></div>
      <SegBar label={`${label}: BUY ${m.buy}%, SELL ${m.sell}%, WAIT ${m.wait}%`} h="h-2.5" segs={[
        { pct: m.buy, fill: "fill-bull-fill", title: `BUY ${m.buy}%` }, { pct: m.sell, fill: "fill-bear-fill", title: `SELL ${m.sell}%` }, { pct: m.wait, fill: "fill-neutral-fill", title: `WAIT ${m.wait}%` }
      ]} />
      <div className="mono flex gap-3.5 text-[11px] text-slate-300"><span><span className="text-bull">▲</span> BUY {m.buy}%</span><span><span className="text-bear">▼</span> SELL {m.sell}%</span><span><span className="text-neutral">·</span> WAIT {m.wait}%</span></div>
    </div>
  );
}

function Stance({ v }: { v: RouterView }) {
  const c = v.council;
  return (
    <div className="glass-inner flex flex-col gap-3 px-3.5 py-3">
      <H3 hint={STANCE_HINT}><span className="mono font-medium">decision_council</span> stance</H3>
      {c.today ? <MixBar m={c.today} label="Today" /> : <p className="text-[12px] text-muted">No council decision yet today.</p>}
      {c.before ? <MixBar m={c.before} label={c.window} /> : <p className="text-[12px] text-muted">No council decision in the {c.window}.</p>}
      {c.switchAt || c.change ? (
        <div className="mono flex flex-wrap gap-x-3.5 gap-y-1 border-t border-white/5 pt-2 text-[11px] text-fg-2">
          {c.switchAt ? <span className="basis-full">switch time: ROUTER_DECISION on {c.switchAt}</span> : null}
          {c.change ? <><span>change</span><span>BUY {c.change.buy}</span><span>SELL {c.change.sell}</span><span>WAIT {c.change.wait}</span></> : null}
        </div>
      ) : null}
    </div>
  );
}

function Switches({ v }: { v: RouterView }) {
  return (
    <div className="glass-inner flex flex-col gap-1 px-3.5 py-3">
      <div className="flex items-center justify-between gap-2"><H3 hint={SWITCHES_HINT}>Switches</H3>{SWITCHES_LINK}</div>
      {v.switches.map((s) => (
        <div key={s.key} className="border-t border-white/5 py-2">
          <div className="flex items-center gap-2.5">
            <span className="mono min-w-[132px] text-[12px] text-fg">{s.key}</span>
            <span className="hidden min-w-0 flex-1 text-[11.5px] text-fg-2 sm:block">{s.label}</span>
            <span className="ml-auto shrink-0"><Chip c={s.chip} /></span>
          </div>
          <div className="mt-0.5 text-[11px] text-fg-2 sm:hidden">{s.label}</div>
          {s.meta ? <div className="mono mt-0.5 text-[10.5px] text-muted">{s.meta}</div> : null}
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ the card

function RouterBody({ v, off, initialOpen = null, initialGroup = null }: { v: RouterView; off: boolean; initialOpen?: string | null; initialGroup?: GroupKey | null }) {
  const [open, setOpen] = useState<string | null>(initialOpen);
  const [openGroup, setOpenGroup] = useState<GroupKey | null>(initialGroup);
  return (
    <div className="flex flex-col gap-3">
      <Chain steps={v.chain} />
      <div className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Groups v={v} off={off} openGroup={openGroup} toggleGroup={(g) => setOpenGroup((x) => (x === g ? null : g))} />
        <Spend v={v} />
      </div>
      <Roles v={v} open={open} toggle={(role) => setOpen((x) => (x === role ? null : role))} />
      <div className={clsx("grid gap-3", !off && "lg:grid-cols-2")}>
        {off ? null : <Stance v={v} />}
        <Switches v={v} />
      </div>
    </div>
  );
}

/** The card over one state (pure; the render check's and the tests' view). `poll` gives the read's tag and error box. */
export function ModelRouterPanel({ state, poll, initialOpen = null, initialGroup = null }: { state: RouterState; poll: Poll; initialOpen?: string | null; initialGroup?: GroupKey | null }) {
  const shown = state.kind === "ready" || state.kind === "off";
  const right = phaseOf(poll) === "loading" ? null
    : state.kind === "no_data" ? <Badge tone="off">no data yet</Badge>
      : shown ? <Badge tone={state.view.badge.tone}>{state.view.badge.text}</Badge>
        : state.kind === "error" && state.view ? <Badge tone="fault">read failed</Badge> : null;
  let body: ReactNode;
  if (state.kind === "error") {
    // A failed read is the poll's error box; a payload's own error is the same box, over the switches it still holds (the
    // chain's states would read as healthy without the rows, so they are not drawn).
    body = state.view
      ? <div className="flex flex-col gap-3"><div role="alert"><ErrorBox error={state.error} lastOk={wallOf(poll.lastOk)} intervalMs={poll.intervalMs} onRetry={poll.refresh} /></div><Switches v={state.view} /></div>
      : <PollError poll={poll} />;
  } else if (state.kind === "no_data") body = <Empty when={NO_DATA_TEXT[state.reason].when}>{NO_DATA_TEXT[state.reason].title}</Empty>;
  else body = <RouterBody v={state.view} off={state.kind === "off"} initialOpen={initialOpen} initialGroup={initialGroup} />;
  // PollBody: the skeleton on the first load, the error box when the read failed with nothing on screen.
  const content = <PollBody poll={poll} skeleton={4}>{() => body}</PollBody>;
  return (
    <Panel title="Model router" icon={<Route className="h-3.5 w-3.5 text-cyan-300" />} hint={shown ? titleHint(state.view) : undefined} poll={poll} live={state.kind === "ready"} right={right}>
      {state.kind === "error" && !state.view ? <div role="alert">{content}</div> : content}
    </Panel>
  );
}

/** The one read: a 404 (the route is not served yet) is an answer, "no data yet"; any other failure is the poll's error. */
export function readModelRouter(): Promise<RouterAnswer> {
  return readDated(MODEL_ROUTER_PATH).then((r) => ({ http: 200, body: r.data }), (e) => {
    const a = answerOfError(e);
    if (a) return a;
    throw e;
  });
}

export default function ModelRouterCard() {
  const poll = usePoll<RouterAnswer>(readModelRouter, MODEL_ROUTER_EVERY_MS);
  return <ModelRouterPanel state={routerStateOf({ answer: poll.data, error: poll.error })} poll={poll} />;
}
