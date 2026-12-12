import { useEffect, useState, type ReactNode } from "react";
import clsx from "clsx";
import { ArrowRight, BookOpen, Brain, Database, FlaskConical, Gauge, GitBranch, Layers, Lightbulb, ShieldCheck, Trees } from "lucide-react";
import { Badge, Empty, Hint, Kpi, Panel, PollBody, Skeleton, type BadgeTone } from "../components/ui";
import { C, DivergingBar } from "../components/charts";
import { get } from "../lib/api";
import { ago, utc } from "../lib/format";
import { usePoll } from "../lib/usePoll";
import SwitchCard from "../components/SwitchCard";

// Model & Learning (owner 2026-11-13: "pastikan semua ada visualisasi, sehingga owner/user mengetahui dan
// memahami"): how the platform learns from its own decisions, on one page. Read-only, from the AI Worker:
//   - the dataset (/api/model/dataset/summary): one row per Decision Engine decision, labeled by what price did next;
//   - the baseline (/api/model/baseline): retrained every hour, connects itself to the council once it passes its gate;
//   - the decision model (/api/model/gbm): LightGBM, trained daily by GitHub Actions, shadow only;
//   - the learned notes that went live by themselves (/api/tuning → learned_live).
// No price anywhere: labels are in R (multiples of the stop) and features are named, never valued.

const IDS = ["tight_long", "tight_short", "wide_long", "wide_short"] as const;
const ID_TEXT: Record<string, string> = { tight_long: "Tight · long", tight_short: "Tight · short", wide_long: "Wide · long", wide_short: "Wide · short" };
const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const sgn = (x: number | null | undefined, d = 3) => (num(x) ? `${x > 0 ? "+" : ""}${x.toFixed(d)}` : "—");
const r2 = (x: number | null | undefined) => (num(x) ? `${x > 0 ? "+" : ""}${x.toFixed(2)}R` : "—");

/**
 * The four steps of the loop, each with its live state, so the owner sees where the platform is. A step whose read
 * failed with nothing on screen shows "—" (or "baseline error" / "gbm error") in the fault tone, its error as the
 * tooltip, and the panel below carries the error box (review of #520): never "not yet" or "shadow only" from a
 * failed read.
 */
type Failed = { dataset: string | null; baseline: string | null; gbm: string | null; tuning: string | null };
function Pipeline({ dataset, baseline, gbm, live, failed }: { dataset: any; baseline: any; gbm: any; live: any; failed: Failed }) {
  const labeled = (dataset?.by_status ?? []).find((s: any) => s.label_status === "labeled")?.n ?? 0;
  const promoted = baseline?.promotion?.status === "promoted";
  const liveNotes = (live?.items ?? []).filter((i: any) => i.status === "live").length;
  const learnFailed = failed.baseline ?? failed.gbm;
  const part = (name: string, model: any, err: string | null) => (err ? `${name} error` : model?.model_id ? `${name} ok` : `no ${name}`);
  const steps: { icon: JSX.Element; title: string; text: string; state: string; tone: BadgeTone; error?: string | null }[] = [
    { icon: <Database className="h-4 w-4" />, title: "Record", text: "Each 15m decision is saved with its features and labeled in R.", ...(failed.dataset ? { state: "—", tone: "fault", error: failed.dataset } : { state: `${labeled} labeled`, tone: labeled ? "ok" : "off" }) },
    { icon: <Brain className="h-4 w-4" />, title: "Learn", text: "Hourly baseline and daily LightGBM learn which setups hit target.", state: `${part("baseline", baseline, failed.baseline)} · ${part("gbm", gbm, failed.gbm)}`, tone: learnFailed ? "fault" : baseline?.model_id || gbm?.model_id ? "ok" : "off", error: [failed.baseline, failed.gbm].filter(Boolean).join(" · ") || null },
    { icon: <ShieldCheck className="h-4 w-4" />, title: "Validate", text: "Scored on unseen live decisions; must beat the base rate.", ...(failed.baseline ? { state: "—", tone: "fault", error: failed.baseline } : { state: promoted ? `passed (${baseline.promotion.set})` : "not yet", tone: promoted ? "ok" : "late" }) },
    { icon: <Lightbulb className="h-4 w-4" />, title: "Apply", text: "Passing models advise the council; proven notes go live.", ...(failed.baseline || failed.tuning ? { state: "—", tone: "fault", error: [failed.baseline, failed.tuning].filter(Boolean).join(" · ") } : { state: `${promoted ? "advising" : "shadow only"} · ${liveNotes} live note${liveNotes === 1 ? "" : "s"}`, tone: promoted || liveNotes ? "ok" : "off" }) }
  ];
  return (
    <div className="grid gap-2 md:grid-cols-4">
      {steps.map((s, i) => (
        <div key={s.title} className="glass relative p-3">
          <div className="flex items-center gap-2 text-[12px] font-semibold text-slate-200"><span className="text-cyan-300">{s.icon}</span>{s.title}</div>
          <p className="mt-1.5 text-[11px] leading-snug text-slate-400">{s.text}</p>
          <div className="mt-2" title={s.error ?? undefined}><Badge tone={s.tone}>{s.state}</Badge></div>
          {i < steps.length - 1 && <ArrowRight className="absolute -right-2.5 top-1/2 hidden h-4 w-4 -translate-y-1/2 text-slate-600 md:block" />}
        </div>
      ))}
    </div>
  );
}

/** Rows of the dataset by label status, and what price did after each decision (both sides, tight labels). */
function Dataset({ d }: { d: any }) {
  if (!d) return <Empty>No data yet.</Empty>;
  const by = Object.fromEntries((d.by_status ?? []).map((s: any) => [s.label_status, s]));
  const total = (d.by_status ?? []).reduce((s: number, x: any) => s + (x.n ?? 0), 0);
  const first = (d.by_status ?? []).map((s: any) => s.first).filter(Boolean).sort()[0];
  const out = (side: string) => {
    const rows = (d.outcomes ?? []).filter((o: any) => o.side === side);
    const n = rows.reduce((s: number, o: any) => s + (o.n ?? 0), 0);
    return { n, rows };
  };
  const OUT_COLOR: Record<string, string> = { target: C.bull, stop: C.bear, expired: C.muted };
  const wide = Object.fromEntries((d.wide_by_status ?? []).map((s: any) => [s.status ?? "pending", s.n]));
  return (
    <>
      <div className="grid gap-2 sm:grid-cols-4">
        <Kpi label="Decisions" value={String(total)} sub={first ? `since ${utc(first)}` : undefined} color={C.cyan} />
        <Kpi label="Labeled (tight)" value={String(by.labeled?.n ?? 0)} sub={`${by.pending?.n ?? 0} pending (${d.rules ? d.rules.horizon_ms / 3_600_000 : 4}h)`} color={C.bull} />
        <Kpi label="Labeled (wide)" value={String(wide.labeled ?? 0)} sub={`${wide.pending ?? 0} pending (${d.wide_rules ? d.wide_rules.horizon_ms / 3_600_000 : 12}h)`} color={C.violet} />
        <Kpi label="Features" value={String(d.latest_feature_count ?? "—")} sub={`${d.shadow_predictions ?? 0} with predictions`} color={C.wait} />
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {["long", "short"].map((side) => {
          const o = out(side);
          return (
            <div key={side} className="glass-inner p-3">
              <div className="mb-1.5 flex items-center justify-between text-[11px]">
                <span className="font-semibold capitalize text-slate-200">{side} outcomes</span>
                <span className="text-slate-500">{o.n} labeled</span>
              </div>
              <div className="flex h-3 w-full overflow-hidden rounded-full" style={{ background: C.track }}>
                {o.rows.map((r: any) => <div key={r.outcome} title={`${r.outcome} ${r.n}`} style={{ width: `${o.n ? (r.n / o.n) * 100 : 0}%`, background: OUT_COLOR[r.outcome] ?? C.muted }} className="h-full border-r border-black/30 last:border-r-0" />)}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-3 text-[10.5px] text-slate-400">
                {o.rows.map((r: any) => <span key={r.outcome}><span style={{ color: OUT_COLOR[r.outcome] ?? C.muted }}>■</span> {r.outcome} {r.n} ({o.n ? Math.round((r.n / o.n) * 100) : 0}%) · mean {r2(r.mean_r)}</span>)}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

/** One model's scores per label set and side: walk-forward (old rows → newer rows) and prospective (live). */
function ModelTable({ checks, prospective, top, gate, importance }: { checks: any; prospective: any; top: any; gate?: any; importance: "weight" | "gain" }) {
  const minN = gate?.min_n ?? 300;
  return (
    <div className="table-wrap">
      <table className="tbl">
        <thead>
          <tr>
            <th>Model</th>
            <th title="Trained on the oldest 70 % of rows, judged on the newest 30 %. Skill > 0 = better than always guessing the base rate.">Walk-forward</th>
            <th title="Area under the ROC curve: 0.5 = no ranking ability, 1 = perfect.">AUC</th>
            <th title="Mean R of the rows the model would pick (p ≥ 0.5) against the mean R of all rows.">Picked vs all</th>
            <th title="Predicted before each decision, scored once the outcome is known.">Live</th>
            <th>Top features</th>
          </tr>
        </thead>
        <tbody>
          {IDS.map((id) => {
            const c = checks?.[id], p = prospective?.[id];
            const feats = (top?.[id] ?? []).slice(0, 4);
            return (
              <tr key={id}>
                <td className="whitespace-nowrap font-semibold text-slate-200">{ID_TEXT[id]}</td>
                <td className="min-w-[150px]">
                  {c?.status === "ok" ? (
                    <div className="flex items-center gap-2">
                      <div className="w-20"><DivergingBar value={c.skill} max={0.3} height={6} /></div>
                      <span className="mono text-[11px]" style={{ color: num(c.skill) && c.skill > 0 ? C.bull : C.bear }}>{sgn(c.skill)}</span>
                      <span className="text-[10px] text-slate-500">n {c.n}</span>
                    </div>
                  ) : c ? <span className="text-[11px] text-slate-500">{c.rows ?? 0} of {c.needed ?? 150} rows</span> : <span className="text-slate-600">—</span>}
                </td>
                <td className="mono text-[11px]">{c?.status === "ok" ? (num(c.auc) ? c.auc.toFixed(2) : "—") : "—"}</td>
                <td className="mono whitespace-nowrap text-[11px]">{c?.status === "ok" ? <><span style={{ color: num(c.picked_mean_r) && num(c.all_mean_r) && c.picked_mean_r > c.all_mean_r ? C.bull : C.bear }}>{r2(c.picked_mean_r)}</span> <span className="text-slate-500">vs {r2(c.all_mean_r)} · {c.picked} picked</span></> : "—"}</td>
                <td className="min-w-[170px]">
                  {p ? (
                    <div>
                      <div className="flex items-center gap-2 text-[11px]">
                        <span className="mono" style={{ color: num(p.skill) && p.skill > 0 ? C.bull : C.bear }}>{sgn(p.skill)}</span>
                        <span className="text-slate-500">AUC {num(p.auc) ? p.auc.toFixed(2) : "—"}{num(p.p_value) ? ` · p ${p.p_value}` : ""}</span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full" style={{ background: C.track }} title={`${p.n} of ${minN} decisions the gate needs`}>
                        <div className="h-full rounded-full" style={{ width: `${Math.min(100, (p.n / minN) * 100)}%`, background: p.n >= minN ? C.bull : C.cyan }} />
                      </div>
                      <div className="mt-0.5 text-[10px] text-slate-500">{p.n} / {minN} decisions</div>
                    </div>
                  ) : <span className="text-[11px] text-slate-500">pending</span>}
                </td>
                <td className="text-[10.5px] text-slate-400">{feats.length ? feats.map((f: any) => <span key={f.feature} className="mr-1.5 inline-block mono" title={`${importance} ${f[importance]}`}>{f.feature}</span>) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The baseline's gate: connected to the council or not, why, and the rules it must pass. */
function Gate({ b }: { b: any }) {
  const pr = b?.promotion, g = b?.gate;
  const on = pr?.status === "promoted";
  return (
    <div className={`glass-inner mb-3 flex flex-wrap items-start gap-3 p-3 ${on ? "border-ok-fill/30" : ""}`}>
      <Badge tone={on ? "ok" : "late"}>{on ? `CONNECTED · ${pr.set}` : "NOT CONNECTED"}</Badge>
      <div className="min-w-0 flex-1 text-[11px] text-slate-300">
        <div className="flex items-center gap-1.5">{on ? `Advising the council since ${utc(pr.since)}` : "Shadow only"}{g && <Hint text={`Gate: both sides, ≥ ${g.min_n} unseen decisions, p < ${g.alpha}, AUC ≥ ${g.min_auc}.`} />}</div>
        {pr?.reason && <div className="mt-1 text-[10.5px] text-slate-500">{pr.reason}</div>}
      </div>
    </div>
  );
}

function LearnedLive({ l }: { l: any }) {
  const items = l?.items ?? [];
  return (
    <>
      {!items.length ? <Empty>No notes live yet.</Empty> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Note</th><th>For</th><th>Status</th><th>Since</th><th>Text</th></tr></thead>
            <tbody>
              {items.map((n: any) => (
                <tr key={`${n.item_id}@${n.version}`}>
                  <td className="mono text-[11px] text-slate-200">{n.item_id} v{n.version}</td>
                  <td className="text-[11px]">{(n.agents ?? []).join(", ") || "—"} · {n.chart === "15" ? "15m" : n.chart === "60" ? "1H" : n.chart ?? "—"}</td>
                  <td>{n.status === "live" ? <Badge tone="ok">live</Badge> : <Badge tone="off">retired</Badge>}{n.status !== "live" && n.reason && <div className="mt-0.5 text-[10px] text-slate-500">{n.reason}</div>}</td>
                  <td className="whitespace-nowrap text-[11px] text-slate-400">{n.status === "live" ? ago(n.promoted_at) : `${ago(n.promoted_at)} → ${ago(n.retired_at)}`}</td>
                  <td className="max-w-[420px] text-[11px] text-slate-400">{n.text ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/**
 * The shadow council (GET /api/council-shadow): Claude Sonnet 5.5 and Opus 5.5 answer the live council's evidence after it,
 * never executed. Per model: today's spend against its hard cap, the answers, the stance mix after the guardrails and the
 * agreement with the live stance. Price-free.
 */
export function ShadowCouncil({ c }: { c: any }) {
  const models: any[] = Array.isArray(c?.models) ? c.models : [];
  const usd = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? `$${x.toFixed(2)}` : "—");
  const pct = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? `${Math.round(x * 100)}%` : "—");
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={c?.mode && c.mode !== "off" ? "shadow" : "off"}>COUNCIL_SHADOW_MODELS · {c?.mode ?? "off"}</Badge>
        <Badge tone="late">Never executed</Badge>
        {c?.breaker ? <Badge tone="fault">Claude stopped: {c.breaker.reason} until {utc(c.breaker.until)}</Badge> : null}
        {c?.key_configured === false ? <Badge tone="off">No API key</Badge> : null}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-[12px]">
          <thead>
            <tr className="text-left text-[11px] text-muted">
              <th className="py-1 pr-3 font-normal">Model</th><th className="py-1 pr-3 font-normal">Today / cap</th><th className="py-1 pr-3 font-normal">Answers</th>
              <th className="py-1 pr-3 font-normal">Valid</th><th className="py-1 pr-3 font-normal">BUY / SELL / WAIT</th><th className="py-1 pr-3 font-normal">Agrees with live</th>
            </tr>
          </thead>
          <tbody>
            {models.map((m) => (
              <tr key={m.id} className="border-t border-white/5">
                <td className="mono py-1.5 pr-3 text-slate-300">{m.id}{m.named ? "" : " (off)"}</td>
                <td className="mono py-1.5 pr-3">{usd(m.today?.usd)} / {usd(m.today?.cap_usd)}{m.today?.capped ? " · capped" : ""}</td>
                <td className="mono py-1.5 pr-3">{m.answers ?? 0}</td>
                <td className="mono py-1.5 pr-3">{pct(m.validity_rate)}</td>
                <td className="mono py-1.5 pr-3">{m.stances?.buy ?? 0} / {m.stances?.sell ?? 0} / {m.stances?.wait ?? 0}</td>
                <td className="mono py-1.5 pr-3">{pct(m.agreement_rate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Per-model confidence calibration (GET /api/confidence-calibration): each council model's raw confidence calibrated on
 * its own closed outcomes (Platt; at least 50 or refused; newest 30% held out; target ECE 0.05). Per model: n, win rate,
 * ECE raw / calibrated / held out, whether "on" would apply it, and the reliability bins. Price-free.
 */
export function Calibration({ c }: { c: any }) {
  const rules = c?.rules ?? {};
  const models: Array<[string, any]> = c?.models && typeof c.models === "object" ? Object.entries(c.models) : [];
  const num = (x: unknown, d = 3) => (typeof x === "number" && Number.isFinite(x) ? x.toFixed(d) : "—");
  const pct = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? `${Math.round(x * 100)}%` : "—");
  const bins = (xs: any[] | undefined) => (Array.isArray(xs) && xs.length ? xs.map((b) => `${num(b.lo, 1)}–${num(b.hi, 1)}: ${b.n} · ${pct(b.mean_pred)} → ${pct(b.win_rate)}`).join("  ") : "—");
  const status = (m: any) => (!m?.eligible ? `refused: n < ${rules.min_n ?? 50}` : m.applies ? "applies" : "ECE above target");
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={c?.mode === "on" ? "ok" : c?.mode === "record" ? "shadow" : "off"}>CONFIDENCE_CALIBRATION_MODE · {c?.mode ?? "record"}</Badge>
        <Badge tone="slate">min_confidence stays 0.40</Badge>
        {c?.fitted_at ? <Badge tone="slate">fitted {ago(c.fitted_at)}</Badge> : <Badge tone="off">Not fitted yet</Badge>}
      </div>
      {models.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-[12px]">
            <thead>
              <tr className="text-left text-[11px] text-muted">
                <th className="py-1 pr-3 font-normal">Model</th><th className="py-1 pr-3 font-normal">n</th><th className="py-1 pr-3 font-normal">Win rate</th>
                <th className="py-1 pr-3 font-normal">Mean conf</th><th className="py-1 pr-3 font-normal">ECE raw</th><th className="py-1 pr-3 font-normal">ECE cal / held out</th>
                <th className="py-1 pr-3 font-normal">Status</th>
              </tr>
            </thead>
            <tbody>
              {models.map(([id, m]) => (
                <tr key={id} className="border-t border-white/5 align-top">
                  <td className="mono py-1.5 pr-3 text-slate-300">{id}<div className="mt-0.5 text-[10.5px] text-muted">raw bins {bins(m?.bins_raw)}</div>{m?.eligible ? <div className="text-[10.5px] text-muted">calibrated bins {bins(m?.bins_cal)}</div> : null}</td>
                  <td className="mono py-1.5 pr-3">{m?.n ?? 0}</td>
                  <td className="mono py-1.5 pr-3">{pct(m?.win_rate)}</td>
                  <td className="mono py-1.5 pr-3">{num(m?.mean_confidence, 2)}</td>
                  <td className="mono py-1.5 pr-3">{num(m?.ece_raw)}</td>
                  <td className="mono py-1.5 pr-3">{num(m?.ece_in)} / {num(m?.ece_holdout)}</td>
                  <td className="py-1.5 pr-3"><Badge tone={m?.applies ? "ok" : m?.eligible ? "late" : "off"}>{status(m)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty when="Refitted hourly from the council's closed outcomes.">No calibration yet</Empty>}
    </div>
  );
}

// ---------------------------------------------------------------- the tabs (owner 2026-12-11: "Tab hanya untuk halaman besar")

/** Models (the panels below) and Setup (the page's 9 switch rows). `#/model/setup` opens Setup; Master Switch and the
 * router card on Status link there. */
export type ModelTab = "models" | "setup";
export const MODEL_SETUP_HREF = "/#/model/setup";
export const modelTabOfHash = (hash: string): ModelTab => (/^#\/model\/setup(?:$|\/)/.test(hash) ? "setup" : "models");

export function ModelTabs({ tab, onPick }: { tab: ModelTab; onPick: (t: ModelTab) => void }) {
  return (
    <div role="tablist" aria-label="Model Lab" className="inline-flex w-fit gap-0.5 rounded-lg border border-white/10 bg-black/30 p-0.5">
      {(["models", "setup"] as const).map((t) => <button key={t} type="button" role="tab" id={`model-tab-${t}`} aria-selected={t === tab} onClick={() => onPick(t)}
        className={clsx("h-11 rounded-md px-3.5 text-[12.5px] font-semibold sm:h-8", t === tab ? "bg-white/10 text-fg ring-1 ring-white/20" : "text-fg-2 hover:text-fg")}>{t === "models" ? "Models" : "Setup"}</button>)}
    </div>
  );
}

/** Setup: the tabs and the model switches on the shared SwitchCard (the same rows, confirm and single write as System ›
 * Master Switch). `fs` holds a payload still (the render check). */
export function ModelSetup({ tabs, fs }: { tabs?: ReactNode; fs?: unknown }) {
  return (
    <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">
      {tabs}
      <SwitchCard page="model" id="model-switches" title="Model switches" fs={fs} />
    </div>
  );
}

export default function Model() {
  const [tab, setTab] = useState<ModelTab>(() => (typeof window === "undefined" ? "models" : modelTabOfHash(window.location.hash)));
  useEffect(() => {
    const on = () => setTab(modelTabOfHash(window.location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  // The tab writes its own hash without a hashchange, so the next link to #/model/setup opens Setup again.
  const pick = (t: ModelTab) => { setTab(t); if (typeof window !== "undefined") window.history.replaceState(null, "", t === "setup" ? "#/model/setup" : "#/model"); };
  const tabs = <ModelTabs tab={tab} onPick={pick} />;
  // Setup stands on its own and reads only the switches: the model panels' six reads are not made there.
  if (tab === "setup") return <ModelSetup tabs={tabs} />;
  return <ModelPanels tabs={tabs} />;
}

function ModelPanels({ tabs }: { tabs: ReactNode }) {
  const dataset = usePoll(() => get("/api/model/dataset/summary"), 300_000);
  const baseline = usePoll(() => get("/api/model/baseline"), 300_000);
  const gbm = usePoll(() => get("/api/model/gbm"), 300_000);
  const tuning = usePoll(() => get("/api/tuning"), 300_000);
  const shadow = usePoll(() => get("/api/council-shadow"), 300_000);
  const calibration = usePoll(() => get("/api/confidence-calibration"), 300_000);
  const d = (dataset.data as any)?.dataset ?? null;
  const b = (baseline.data as any)?.baseline ?? null;
  const g = (gbm.data as any)?.gbm ?? null;
  const l = (tuning.data as any)?.learned_live ?? null;
  const loading = dataset.loading && !dataset.data;
  // A read that failed with nothing on screen (a failed refresh keeps its data, under the panel's stale tag).
  const failedOf = (p: { data: unknown; error: string | null }) => (p.data == null ? p.error : null);
  const failedNow: Failed = { dataset: failedOf(dataset), baseline: failedOf(baseline), gbm: failedOf(gbm), tuning: failedOf(tuning) };
  const hrs = (r: any, dflt: number) => (r ? r.horizon_ms / 3_600_000 : dflt);
  const labelHint = d ? `Tight: ${d.rules?.target_atr ?? 1.5} ATR target / ${d.rules?.stop_atr ?? 1} ATR stop, ${hrs(d.rules, 4)}h. Wide: ${d.wide_rules?.target_atr ?? 4.5} / ${d.wide_rules?.stop_atr ?? 3} ATR, ${hrs(d.wide_rules, 12)}h.` : undefined;
  return (
    <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">
      {tabs}
      <Panel title="Learning pipeline" icon={<GitBranch className="h-3.5 w-3.5 text-cyan-300" />}>
        {loading ? <Skeleton rows={3} /> : <Pipeline dataset={d} baseline={b} gbm={g} live={l} failed={failedNow} />}
      </Panel>

      {/* Four polls, four panels: each carries its own state tag (mockup "Nexus data states"). A failed read shows its
          route and code; "No … yet" is only for a good read with nothing in it. */}
      <Panel title="Dataset" icon={<Database className="h-3.5 w-3.5 text-cyan-300" />} hint={labelHint} poll={dataset} live>
        <PollBody poll={dataset} skeleton={4}>{() => <Dataset d={d} />}</PollBody>
      </Panel>

      <Panel title="Baseline model" icon={<Layers className="h-3.5 w-3.5 text-cyan-300" />} hint="Logistic regression, retrained hourly. The bar other models must beat."
        poll={baseline} live
        right={b ? <Badge tone="slate">{b.model_id} · {b.rows} rows · trained {ago(b.trained_at)}</Badge> : null}>
        <PollBody poll={baseline} skeleton={4} empty={!b && <Empty when="Retrained every hour once the dataset has labeled decisions.">No baseline yet</Empty>}>
          {() => (
            <>
              <Gate b={b} />
              <ModelTable checks={b.checks} prospective={b.prospective} top={b.top_features} gate={b.gate} importance="weight" />
            </>
          )}
        </PollBody>
      </Panel>

      <Panel title="Decision model" icon={<Trees className="h-3.5 w-3.5 text-violet-300" />} hint="LightGBM, trained daily at 04:17 UTC. Shadow only until it passes the gate."
        poll={gbm} live
        right={g ? <div className="flex gap-1.5"><Badge tone="slate">{g.model_id} · {g.rows} rows · {g.features} features · trained {ago(g.trained_at)}</Badge><Badge tone="shadow">SHADOW</Badge></div> : null}>
        <PollBody poll={gbm} skeleton={4} empty={!g && <Empty when="Trained daily at 04:17 UTC from the labeled dataset.">No decision model yet</Empty>}>
          {() => <ModelTable checks={g.checks} prospective={g.prospective} top={g.top_features} importance="gain" />}
        </PollBody>
      </Panel>

      <Panel title="Live knowledge notes" icon={<BookOpen className="h-3.5 w-3.5 text-cyan-300" />}
        hint={`Shadow-tested notes go live when better than active${l?.rules ? `; retired if worse live (p < ${l.rules.alpha}, ${l.rules.min_decided} calls)` : ""}.`}
        poll={tuning} live
        right={l ? <Badge tone={l.mode === "on" ? "ok" : "off"}>mode {l.mode ?? "—"}</Badge> : null}>
        <PollBody poll={tuning} skeleton={3}>{() => <LearnedLive l={l} />}</PollBody>
      </Panel>

      <Panel title="Shadow council" icon={<FlaskConical className="h-3.5 w-3.5 text-violet-300" />}
        hint="Claude Sonnet 5.5 and Opus 5.5 answer the live council's evidence after it; recorded, never executed. Hard daily caps: Sonnet $5, Opus $10 (UTC)."
        poll={shadow} live>
        <PollBody poll={shadow} skeleton={3}>{() => <ShadowCouncil c={shadow.data} />}</PollBody>
      </Panel>

      <Panel title="Confidence calibration" icon={<Gauge className="h-3.5 w-3.5 text-cyan-300" />}
        hint="Each council model's confidence against its own closed outcomes (Platt, refitted hourly; at least 50 or refused; target ECE 0.05). record stores it beside the raw value; on lets the confidence guard read it."
        poll={calibration} live>
        <PollBody poll={calibration} skeleton={3}>{() => <Calibration c={calibration.data} />}</PollBody>
      </Panel>
    </div>
  );
}
