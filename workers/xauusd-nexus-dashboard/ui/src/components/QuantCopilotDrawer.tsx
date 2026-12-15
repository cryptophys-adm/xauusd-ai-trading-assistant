import { useEffect, useMemo, useState, type MouseEvent } from "react";
import clsx from "clsx";
import { Bot, Command, ExternalLink, Search, ShieldAlert, Sparkles, X } from "lucide-react";
import { get } from "../lib/api";
import { ownerView, type Role } from "../lib/access";
import { pct } from "../lib/format";

export type CopilotNavItem = { label: string; href: string; key: string; group: string };

const WORKSPACES: { id: string; label: string; desc: string; href: string; match: string[] }[] = [
  { id: "war-room", label: "War Room", desc: "Live price, council quorum, guardrails & risk", href: "/#/", match: ["", "councils", "audit"] },
  { id: "exec", label: "Execution & Risk", desc: "Omega MT5 terminal, risk gates & positions", href: "/#/omega", match: ["omega", "gating"] },
  { id: "alpha", label: "Alpha & Model Lab", desc: "Model calibration, ML gates, scorecards & shadow", href: "/#/model", match: ["model", "scorecards", "shadow", "performance", "algo-labs"] },
  { id: "gov", label: "Governance & Audit", desc: "Aether doctrine, decision journal & councils", href: "/#/aether", match: ["aether", "councils", "audit", "strategy", "neurons"] },
  { id: "health", label: "System Health", desc: "Workers, model router, alerts & data feeds", href: "/#/status", match: ["status", "feeds", "alerts", "switches"] }
];

type PromptKey = "stance" | "bias" | "calibration" | "tca" | "health";
const PROMPTS: { key: PromptKey; label: string }[] = [
  { key: "stance", label: "Why current stance?" },
  { key: "bias", label: "Audit decision biases & echoes" },
  { key: "calibration", label: "Check calibration & overconfidence" },
  { key: "tca", label: "Audit TCA cost drag & risk throttle" },
  { key: "health", label: "System & feed health check" }
];

function buildBriefing(
  prompt: PromptKey,
  { decision, riskKernel, alerts }: { decision: any; riskKernel: any; alerts: any }
): { title: string; tone: "ok" | "late" | "fault"; bullets: string[]; conclusion: string } {
  const d = decision ?? null;
  const rk = riskKernel ?? null;
  const openAlerts = Array.isArray(alerts?.open) ? alerts.open : [];

  if (prompt === "stance") {
    const stance = d?.stance ?? "WAIT";
    const bias = d?.bias ?? "NEUTRAL";
    const conf = typeof d?.confidence === "number" ? pct(d.confidence) : "—";
    const eff = typeof rk?.calibration_health?.decision_calibration?.effective_confidence === "number"
      ? pct(rk.calibration_health.decision_calibration.effective_confidence)
      : null;
    const reasons = Array.isArray(d?.reasons) ? d.reasons.slice(0, 3) : [];
    const failedLong = (d?.guardrails?.long?.checks || []).filter((c: any) => !c.pass).map((c: any) => c.id);
    const failedShort = (d?.guardrails?.short?.checks || []).filter((c: any) => !c.pass).map((c: any) => c.id);
    return {
      title: `Decision Briefing: ${stance} (${bias})`,
      tone: stance === "WAIT" ? "late" : "ok",
      bullets: [
        `Raw council confidence: ${conf}${eff ? ` · Effective (shrunk): ${eff}` : ""}.`,
        `Quorum score: ${d?.quorum?.score != null ? Math.round(d.quorum.score * 100) : "—"} (long ${pct(d?.quorum?.long_share)} vs short ${pct(d?.quorum?.short_share)}).`,
        failedLong.length ? `BUY blocked by: ${failedLong.join(", ")}.` : "BUY guardrails: all clear.",
        failedShort.length ? `SELL blocked by: ${failedShort.join(", ")}.` : "SELL guardrails: all clear.",
        ...reasons.map((r: string) => `Reason: ${r}`)
      ],
      conclusion: d?.summary ?? "Waiting for decision record from /api/engine/decision."
    };
  }

  if (prompt === "bias") {
    const db = rk?.debias_summary ?? d?.debias_audit ?? null;
    const flags: any[] = Array.isArray(db?.bias_flags) ? db.bias_flags : [];
    const pairs: any[] = Array.isArray(db?.echo_pairs) ? db.echo_pairs : [];
    const hasCrit = flags.some((f) => f.severity === "critical");
    const hasWarn = flags.some((f) => f.severity === "warn");
    return {
      title: "Anti-Bias & Echo-Chamber Audit",
      tone: hasCrit ? "fault" : hasWarn ? "late" : "ok",
      bullets: [
        `Independent witnesses (Kish N_eff): ${db?.n_eff ?? "—"} out of ${db?.n_raw ?? "—"} raw directional witnesses.`,
        `Collinearity redundancy ratio: ${db?.redundancy_ratio != null ? `${Math.round(db.redundancy_ratio * 100)}%` : "—"}.`,
        pairs.length
          ? `Top collinear echo pairs: ${pairs.slice(0, 3).map((p) => `${p.pair} (r=${p.rho}, ${p.direction})`).join("; ")}.`
          : "No high-correlation echo pairs (>0.50) voting together.",
        ...(flags.length ? flags.map((f) => `[${String(f.severity).toUpperCase()}] ${f.detail}`) : ["No structural bias flags triggered on this cycle."])
      ],
      conclusion: flags.length
        ? "Apply debiased quorum weights and verify at least 2 independent signal families before sizing up."
        : "Witness diversity is healthy on this bar."
    };
  }

  if (prompt === "calibration") {
    const ch = rk?.calibration_health ?? null;
    const dc = ch?.decision_calibration ?? null;
    const rawC = dc?.raw ?? ch?.mean_confidence ?? null;
    const wr = ch?.win_rate ?? null;
    const gap = dc?.overconfidence_gap ?? (rawC != null && wr != null ? rawC - wr : null);
    return {
      title: `Model Calibration: ${ch?.active_model ?? "Unknown"}`,
      tone: ch?.applies ? "ok" : (gap != null && gap > 0.15 ? "fault" : "late"),
      bullets: [
        `Mode: ${ch?.mode ?? "record"} · Gate status: ${ch?.applies ? "PASSED (ECE <= 0.05)" : ch?.applies_adaptive ? "ADAPTIVE PASS" : "REFUSED (using Empirical-Bayes shrinkage)"}.`,
        `Empirical win rate: ${wr != null ? pct(wr) : "—"} across n=${ch?.n ?? 0} closed trades vs mean raw confidence ${ch?.mean_confidence != null ? pct(ch.mean_confidence) : "—"}.`,
        `Holdout ECE (10-bin): ${ch?.ece_holdout ?? "—"} · Adaptive Quantile ECE: ${ch?.ece_quantile_holdout ?? "—"} · Brier Skill: ${ch?.brier_skill_holdout ?? "—"}.`,
        dc ? `Current decision: raw ${pct(dc.raw)} -> shrunk ${pct(dc.shrunk)} -> effective ${pct(dc.effective_confidence)}.` : "No active decision confidence to calibrate."
      ],
      conclusion: ch?.applies
        ? "Platt calibration is active and reliable for position sizing."
        : "Do NOT size on raw LLM confidence; use Empirical-Bayes shrunk probability for Kelly sizing."
    };
  }

  if (prompt === "tca") {
    const tca = rk?.tca_realistic ?? null;
    const th = rk?.risk_throttle ?? null;
    const v = rk?.var_template_per_001_lot ?? null;
    return {
      title: "Realistic TCA & Risk Kernel Audit",
      tone: th?.state === "halted" ? "fault" : th?.state === "throttled" || (tca?.net_r ?? 0) < 0 ? "late" : "ok",
      bullets: [
        `Signal Ledger gross R: ${tca?.gross_r != null ? `${tca.gross_r}R` : "—"} (${tca?.trades ?? 0} trades) vs Realistic Post-Cost Net R: ${tca?.net_r != null ? `${tca.net_r}R` : "—"}.`,
        `Realistic cost drag: ${tca?.cost_drag_r != null ? `${tca.cost_drag_r}R total (${tca.avg_cost_r_per_trade}R/trade)` : "—"} (spread, 8-pt slippage, $7/lot comm, swap).`,
        `Risk Throttle: ${String(th?.state ?? "normal").toUpperCase()} (${th?.multiplier ?? 1}x) -> Effective risk ${th?.effective_risk_pct ?? "—"}% (Quarter-Kelly ${th?.kelly_quarter_pct ?? "—"}%, Vol scale ${th?.vol_scale ?? "—"}x).`,
        v ? `24h 95% Cornish-Fisher VaR per 0.01 lot: $${v.var_95_usd} (CVaR $${v.cvar_95_usd}).` : "VaR estimate unavailable."
      ],
      conclusion: th?.reason ? `Throttle rule: ${th.reason}.` : "Risk kernel telemetry nominal."
    };
  }

  return {
    title: "System & Feed Health Diagnostics",
    tone: openAlerts.length ? "late" : "ok",
    bullets: [
      `Open priority alerts: ${openAlerts.length}.`,
      ...openAlerts.slice(0, 4).map((a: any) => `[${a.severity ?? "warn"}] ${a.subject ?? a.kind ?? "alert"}`),
      `Decision latency on latest bar: ${d?.latency_seconds != null ? `${d.latency_seconds}s` : "—"}.`
    ],
    conclusion: openAlerts.length
      ? "Review Priority Queue in System Health before scaling automated execution."
      : "No open system or feed alerts reported."
  };
}

export function QuantCopilotDrawer({
  open,
  onClose,
  navItems,
  role,
  current,
  navigate
}: {
  open: boolean;
  onClose: () => void;
  navItems: CopilotNavItem[];
  role: Role;
  current: string;
  navigate: (e: MouseEvent<HTMLAnchorElement>, href: string) => void;
}) {
  const [tab, setTab] = useState<"copilot" | "command">("copilot");
  const [query, setQuery] = useState("");
  const [prompt, setPrompt] = useState<PromptKey>("bias");
  const [ctx, setCtx] = useState<{ decision: any; riskKernel: any; alerts: any; loading: boolean; error: string | null }>({
    decision: null,
    riskKernel: null,
    alerts: null,
    loading: false,
    error: null
  });

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setCtx((c) => ({ ...c, loading: true, error: null }));
    Promise.all([
      get<any>("/api/engine/decision").catch(() => null),
      get<any>("/api/risk-kernel").catch(() => null),
      get<any>("/api/health/alerts").catch(() => null)
    ]).then(([dec, rk, al]) => {
      if (!alive) return;
      setCtx({
        decision: dec?.decision ?? null,
        riskKernel: rk ?? null,
        alerts: al ?? null,
        loading: false,
        error: !dec && !rk ? "Live telemetry unavailable" : null
      });
    });
    return () => { alive = false; };
  }, [open]);

  const filteredNav = useMemo(() => {
    const q = query.trim().toLowerCase();
    const visible = navItems.filter((item) => ownerView(role) || (item.key !== "omega" && item.key !== "gating"));
    if (!q) return visible;
    return visible.filter((item) => item.label.toLowerCase().includes(q) || item.group.toLowerCase().includes(q) || item.key.toLowerCase().includes(q));
  }, [navItems, query, role]);

  const briefing = useMemo(() => buildBriefing(prompt, ctx), [prompt, ctx]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/65" role="dialog" aria-modal="true" aria-label="Quant OS Copilot and Command Bar" onClick={onClose}>
      <aside
        className="flex h-full w-full max-w-[460px] flex-col border-l border-white/15 bg-obsidian-panel shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-cyan-300" />
            <span className="text-[13.5px] font-semibold text-white">Quant OS Copilot</span>
            <span className="mono rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-400">⌘K</span>
          </div>
          <button type="button" onClick={onClose} aria-label="Close Copilot" className="rounded-md p-1.5 text-slate-400 hover:bg-white/10 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex gap-1 border-b border-white/10 px-4 py-2">
          <button
            type="button"
            onClick={() => setTab("copilot")}
            className={clsx("flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-semibold transition",
              tab === "copilot" ? "border border-cyan-400/40 bg-cyan-400/10 text-cyan-200" : "text-slate-400 hover:text-white")}
          >
            <Bot className="h-3.5 w-3.5" />Live Copilot
          </button>
          <button
            type="button"
            onClick={() => setTab("command")}
            className={clsx("flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-semibold transition",
              tab === "command" ? "border border-cyan-400/40 bg-cyan-400/10 text-cyan-200" : "text-slate-400 hover:text-white")}
          >
            <Command className="h-3.5 w-3.5" />Workspaces & Routes
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {tab === "copilot" ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-1.5">
                {PROMPTS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => setPrompt(p.key)}
                    className={clsx("rounded-md border px-2.5 py-1 text-[11px] font-medium transition",
                      prompt === p.key ? "border-cyan-400/50 bg-cyan-400/15 text-cyan-100" : "border-white/10 bg-white/4 text-slate-300 hover:border-white/25 hover:text-white")}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="glass-inner flex flex-col gap-2.5 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-white">{briefing.title}</span>
                  <span className={clsx("mono rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase",
                    briefing.tone === "fault" ? "bg-fault-fill/15 text-fault" : briefing.tone === "late" ? "bg-late-fill/15 text-late" : "bg-ok-fill/15 text-ok")}>
                    {ctx.loading ? "SYNCING" : briefing.tone === "fault" ? "CRITICAL" : briefing.tone === "late" ? "CAUTION" : "NOMINAL"}
                  </span>
                </div>
                {ctx.error ? (
                  <p className="flex items-center gap-1.5 text-[11.5px] text-fault"><ShieldAlert className="h-3.5 w-3.5" />{ctx.error}</p>
                ) : null}
                <ul className="space-y-1.5 text-[12px] leading-relaxed text-slate-300">
                  {briefing.bullets.map((b, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="text-cyan-400">•</span>
                      <span>{b}</span>
                    </li>
                  ))}
                </ul>
                <div className="border-t border-white/10 pt-2 text-[11.5px] text-slate-200">
                  <span className="font-semibold text-cyan-300">Verdict: </span>{briefing.conclusion}
                </div>
              </div>

              <div className="glass-inner flex items-center justify-between gap-3 p-3">
                <div>
                  <div className="text-[12px] font-semibold text-white">Deep Research & AI Ask</div>
                  <div className="text-[11px] text-slate-400">Escalate to Cryptophys Cerebrum Mission Control</div>
                </div>
                <a
                  href="https://nexus.cryptophys.work/console/#/ask"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-approve text-[11px]"
                >
                  Open Cerebrum <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Jump to workspace, model, risk, or feed..."
                  className="field pl-8 text-[12px]"
                  autoFocus
                />
              </div>

              {!query.trim() && (
                <div>
                  <div className="eyebrow mb-1.5">5 Core Workspaces</div>
                  <div className="grid grid-cols-1 gap-1.5">
                    {WORKSPACES.filter((w) => ownerView(role) || w.id !== "exec").map((w) => (
                      <a
                        key={w.id}
                        href={w.href}
                        onClick={(e) => { navigate(e, w.href); onClose(); }}
                        className={clsx("flex flex-col rounded-lg border px-3 py-2 transition",
                          w.match.includes(current) ? "border-cyan-400/40 bg-cyan-400/10" : "border-white/10 bg-white/3 hover:border-white/25 hover:bg-white/5")}
                      >
                        <span className="text-[12.5px] font-semibold text-white">{w.label}</span>
                        <span className="text-[11px] text-slate-400">{w.desc}</span>
                      </a>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="eyebrow mb-1.5">All Routes ({filteredNav.length})</div>
                <div className="flex flex-col gap-1">
                  {filteredNav.map((item) => (
                    <a
                      key={item.key || "war-room"}
                      href={item.href}
                      onClick={(e) => { navigate(e, item.href); onClose(); }}
                      className={clsx("flex items-center justify-between rounded-md px-2.5 py-1.5 text-[12px] transition",
                        item.key === current ? "bg-cyan-400/15 text-cyan-200" : "text-slate-300 hover:bg-white/5 hover:text-white")}
                    >
                      <span className="font-medium">{item.label}</span>
                      <span className="mono text-[10px] text-slate-500">{item.group}</span>
                    </a>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
