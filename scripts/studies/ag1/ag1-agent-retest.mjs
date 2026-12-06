#!/usr/bin/env node
// AG1 Part A (the orchestrator, 2026-12-06, relaying the owner: "tidak ada lagi agent shadow ... kecuali aether tuning";
// "biarkan dinamis selanjutnya dikelola aether"). Offline and read-only: it reads saved query results (D1 engine_decisions
// and plan_setups SELECTs, the KV 15m series GET), never KV, D1 or the network, and changes nothing live.
//
// It re-tests the non-live strategy agents on fresh data (from 2026-12-02) in PR-RFC1's format (scripts/studies/rfc1):
//   - each agent's own plans (every decision bar, both sides, joined into setups, simulated with the Signal Ledger's
//     simulateSignal and DEFAULT_REALISTIC_COST_MODEL) and its plan_setups ledger record (live source, re-simulated);
//   - "add one": what the agent would have changed in agentsConsensus had it been live (a differential replay of the
//     quorum, the A6 lean veto and the selection, as RFC1's leave-one-out, with the agent switched live instead of out);
//   - the leave-one-out table for the current live set on the same window.
// It also reports, per agent, the rolling records the AG1 policy reads (src/agent-policy.mjs): the cumulative record,
// the last 30 setups and the last N setups for N in {10, 15, 20, 30}, to choose the return-to-live window.
// The output holds counts, R statistics, times and labels only (assertPriceFree).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateQuantBars } from "../../../src/quant-dataset.mjs";
import { DEFAULT_REALISTIC_COST_MODEL, applyExecutionCosts } from "../../../src/quant-cost-model.mjs";
import { simulateSignal, FILL_WINDOW_MS } from "../../../src/signal-ledger.mjs";
import { AGENT_IDS, DEFAULT_AGENT, agentsConsensus } from "../../../src/strategy-agents.mjs";
import { summarizeTradeR, assertPriceFree } from "../../quant-replay-cli.mjs";
import { evaluateSignals } from "../amd/amd-structure-replay.mjs";
import { decisionRows, baselineSignals, signalOf, requorum, quorumPasses, recordsAt, ownPlanSetups, setupFillWindow, agentClass } from "../rfc1/rfc1-replay.mjs";
import { policyStep, policySeries, agentPolicyKnobs, policyView } from "../../../src/agent-policy.mjs";

export const AG1_STUDY = "cryptophys.ag1-agent-retest.v1";
const M15_MS = 900_000;
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (finite(x) ? Math.round(x * 1e4) / 1e4 : null);
const iso = (ms) => new Date(ms).toISOString();
const sideDir = (s) => (s === "BUY" ? 1 : s === "SELL" ? -1 : 0);
const sideKey = (d) => (d > 0 ? "long" : "short");

/** The agents the orchestrator named as non-live (static shadow, or off) on 2026-12-06. */
export const AG1_NON_LIVE = Object.freeze(["range_fade", "pattern_inside", "orb_breakout", "pattern_curve", "pattern_bars", "amd_distribution", "amd_distribution_15r", "ict_sweep_mss"]);
export const AG1_WINDOWS = Object.freeze([10, 15, 20, 30]);

/** Pure: the decision extract's own overrule fields as rfc1's `overruled` rows. */
export const overruledOf = (decisions) => decisions.map((d) => ({ k: d.decision_key, by: d.overruled?.by ?? null, wanted: d.overruled?.wanted ?? null, se: d.strategy_execution ? 1 : null, cand: d.selection?.candidates ?? null }));

/** Pure: a decision's plans with one agent's status forced (live to add it, or removed with `drop`). */
export function plansWith(plans, id, { status = "live", drop = false } = {}) {
  const out = {};
  for (const side of ["long", "short"]) {
    out[side] = {};
    for (const [k, p] of Object.entries(plans?.[side] ?? {})) {
      if (k === id && drop) continue;
      out[side][k] = { status: k === id ? status : p.status, plan: p };
    }
  }
  return out;
}

/** Pure: the per-setup R of an agent's resolved live setups, oldest first (the plan learner's control arm). */
export function agentSeries(setups, id, { until = Infinity } = {}) {
  return setups.filter((s) => s.agent === id && s.source === "live" && finite(s.control_r) && finite(s.resolved_ms) && s.resolved_ms <= until)
    .sort((a, b) => a.resolved_ms - b.resolved_ms).map((s) => ({ r: s.control_r, opened_ms: s.opened_ms, resolved_ms: s.resolved_ms }));
}

export async function runAg1Study({ series, d1, from = "2026-12-02T00:00:00.000Z", pins = "" }) {
  const asOfMs = Math.max(...series["15m"].bars.map((b) => Date.parse(b.close_time))) + 120_000;
  const m15 = validateQuantBars(series["15m"].bars, { timeframe: "M15", asOfMs }).bars;
  const nowMs = Date.parse(m15.at(-1).close_time);
  const fromMs = Date.parse(from);
  const rowsAll = decisionRows(d1.decisions, overruledOf(d1.decisions));
  const rows = rowsAll.filter((r) => r.close_ms >= fromMs);
  const setups = (d1.setups ?? []).map((s) => {
    let c = null; try { c = s.control ? JSON.parse(s.control) : null; } catch { c = null; }
    return { ...s, opened_ms: Date.parse(s.opened_at), last_ms: Date.parse(s.last_seen_at), resolved_ms: s.resolved_at ? Date.parse(s.resolved_at) : null, control_r: finite(c?.r) ? c.r : null };
  });
  const net = (t) => applyExecutionCosts({ ...t, lots: 0.1 }, DEFAULT_REALISTIC_COST_MODEL).net_r;
  const simulate = (s, fillWindowMs) => {
    const res = simulateSignal({ side: s.side, entry: s.entry, stop: s.stop, tp1: s.tp1, opened_at: iso(s.opened_ms) }, m15, { now: nowMs, fillWindowMs });
    if (res.status !== "closed") return { status: res.status === "cancelled" ? res.exit_reason ?? "cancelled" : res.status };
    return { status: "closed", net_r: net({ side: s.side, entry: s.entry, exit: res.exit_price, stop: s.stop, open_ms: Date.parse(res.filled_at), close_ms: Date.parse(res.closed_at) }) };
  };
  const st = (xs) => { const s = summarizeTradeR(xs.map((r) => ({ net_r: r }))); return { n: s.count, win_rate: s.win_rate, mean_net_r: s.expectancy_r, net_r: s.net_r }; };
  const own = ownPlanSetups(rows).map((s) => ({ ...s, sim: simulate(s, setupFillWindow(s)) }));
  const ledger = setups.filter((s) => s.source === "live" && s.opened_ms >= fromMs && [s.entry, s.stop, s.tp1].every(finite))
    .map((s) => ({ ...s, sim: simulate(s, Math.min(FILL_WINDOW_MS, Math.max(M15_MS, s.last_ms + M15_MS - s.opened_ms))) }));

  // The baseline: the engine's decisions on the window, one open per side.
  const signals = baselineSignals(rows);
  const sigOfRow = new Map(signals.map((s) => [s.key, s]));
  const portfolio = (sigs) => { const ev = evaluateSignals(sigs, m15, nowMs); return ev.trades.map((t) => net(t)); };
  const baseR = portfolio(signals);
  const baseNet = baseR.reduce((a, b) => a + b, 0);
  const nowOf = (r) => r.close_ms + 90_000;

  /** The differential replay (RFC1's leave-one-out), for a change of the agents' plans: `with0` and `with1` map a row's plans. */
  const replay = (id, with0, with1) => {
    const blocked = new Set(), replace = new Map(), extra = [];
    const c = { rows_with_plan: 0, blocked_quorum: 0, blocked_lean_veto: 0, blocked_no_agent: 0, switched_agent: 0, unblocked_quorum_not_replayable: 0, unblocked_lean_veto: 0, newly_vetoed_none: 0 };
    for (const r of rows) {
      if (!r.plans?.long?.[id] && !r.plans?.short?.[id]) continue;
      c.rows_with_plan += 1;
      const recs = recordsAt(setups, r.close_ms);
      const c0 = agentsConsensus(with0(r.plans), { records: recs }), c1 = agentsConsensus(with1(r.plans), { records: recs });
      const q0 = requorum(r.witnesses, nowOf(r), { agentsLean: c0.lean }), q1 = requorum(r.witnesses, nowOf(r), { agentsLean: c1.lean });
      const lean = finite(r.rules?.lean) ? r.rules.lean : 0.15;
      const veto = (L, d) => r.strategy_execution && finite(L) && d * L <= -lean;
      const speakers = (cons, d) => [...(d > 0 ? cons.long : cons.short)].sort((a, b) => b.voice - a.voice || (a.id === DEFAULT_AGENT ? -1 : b.id === DEFAULT_AGENT ? 1 : 0));
      const planSignal = (d, agentId, opened) => {
        const p = r.plans?.[sideKey(d)]?.[agentId];
        if (!p) return null;
        const tp = r.target_rule === "tp2" && finite(p.tp2) ? p.tp2 : p.tp1;
        return signalOf({ side: d > 0 ? "BUY" : "SELL", entry: p.entry, stop: p.stop, tp, opened_ms: opened, key: r.key, agent: agentId });
      };
      const s = sigOfRow.get(r.key);
      if (s) {
        const d = sideDir(s.side);
        if (quorumPasses(q0, d, r.rules) && !quorumPasses(q1, d, r.rules)) { blocked.add(s); c.blocked_quorum += 1; continue; }
        if (!veto(c0.lean, d) && veto(c1.lean, d)) { blocked.add(s); c.blocked_lean_veto += 1; continue; }
        const inside1 = speakers(c1, d).map((x) => x.id);
        if (s.agent !== DEFAULT_AGENT && !inside1.includes(s.agent) && s.agent === id) {
          const next = [...(r.candidates ?? []).filter((x) => x.eligible !== false && x.id !== id).map((x) => x.id), ...inside1].map((x) => planSignal(d, x, s.opened_ms)).find(Boolean);
          if (next) { replace.set(s, next); c.switched_agent += 1; } else { blocked.add(s); c.blocked_no_agent += 1; }
        }
        continue;
      }
      if (r.stance === "WAIT" && r.overruled?.by === "strategy_agents" && ["BUY", "SELL"].includes(r.overruled.wanted)) {
        const d = sideDir(r.overruled.wanted);
        if (veto(c0.lean, d) && !veto(c1.lean, d)) {
          const next = speakers(c1, d).map((x) => planSignal(d, x.id, r.close_ms)).find(Boolean);
          if (next) { extra.push(next); c.unblocked_lean_veto += 1; }
        }
      }
      if (r.stance === "WAIT") for (const [d, g] of [[1, r.guards.long], [-1, r.guards.short]]) {
        const others = Boolean(g && (g.checks ?? []).filter((x) => x.id !== "quorum").every((x) => x.pass));
        if (!quorumPasses(q0, d, r.rules) && quorumPasses(q1, d, r.rules) && others) c.unblocked_quorum_not_replayable += 1;
      }
    }
    const kept = signals.filter((s) => !blocked.has(s)).map((s) => replace.get(s) ?? s);
    const rs = portfolio([...kept, ...extra]);
    const changed = c.blocked_quorum + c.blocked_lean_veto + c.blocked_no_agent + c.switched_agent + c.unblocked_lean_veto;
    return { ...c, decisions_changed: changed, net_r: r4(rs.reduce((a, b) => a + b, 0)), net_r_delta: r4(rs.reduce((a, b) => a + b, 0) - baseNet), trades: rs.length };
  };

  const liveNow = AGENT_IDS.filter((id) => rows.some((r) => r.plans?.long?.[id]?.status === "live" || r.plans?.short?.[id]?.status === "live"));
  const statusSeen = (id) => { const o = {}; for (const r of rows) for (const side of ["long", "short"]) { const p = r.plans?.[side]?.[id]; if (p) o[p.status] = (o[p.status] ?? 0) + 1; } return o; };
  const rolling = (id) => {
    const s = agentSeries(setups, id);
    const fresh = s.filter((x) => x.opened_ms >= fromMs);
    const lastN = (xs, n) => (xs.length >= n ? r4(xs.slice(-n).reduce((a, x) => a + x.r, 0) / n) : null);
    return {
      cumulative: { n: s.length, mean_r: s.length ? r4(s.reduce((a, x) => a + x.r, 0) / s.length) : null },
      fresh: { n: fresh.length, mean_r: fresh.length ? r4(fresh.reduce((a, x) => a + x.r, 0) / fresh.length) : null },
      last_n: Object.fromEntries(AG1_WINDOWS.map((n) => [`last_${n}`, lastN(s, n)]))
    };
  };
  const table = {};
  for (const id of AGENT_IDS) {
    const mine = own.filter((s) => s.agent === id), led = ledger.filter((s) => s.agent === id);
    const closedR = (xs) => xs.filter((x) => x.sim.status === "closed").map((x) => x.sim.net_r);
    table[id] = {
      class: agentClass(id), live_on_window: liveNow.includes(id), plan_bars_by_status: statusSeen(id),
      own_plans: { setups: mine.length, ...st(closedR(mine)) },
      ledger: { setups: led.length, ...st(closedR(led)) },
      records: rolling(id),
      ...(liveNow.includes(id) || id === DEFAULT_AGENT
        ? { leave_one_out: replay(id, (p) => plansWith(p, null), (p) => plansWith(p, id, { drop: true })) }
        : { add_as_live: replay(id, (p) => plansWith(p, null), (p) => plansWith(p, id, { status: "live" })) })
    };
  }
  // The AG1 policy on this data, as record would store it at the data's end (the production pins as given).
  const pseries = policySeries((d1.setups ?? []).filter((x) => x.source === "live" && x.status === "resolved" && x.resolved_at).map((x) => { let c = null; try { c = x.control ? JSON.parse(x.control) : null; } catch { c = null; } return { agent: x.agent, opened_at: x.opened_at, resolved_at: x.resolved_at, r: c?.r }; }));
  const policy = policyStep({ env: { STRATEGY_AGENTS_LIVE: pins }, series: pseries, knobs: agentPolicyKnobs(), now: nowMs });
  const view = policyView(policy.state);
  // A null-id "with0" keeps every recorded status (plansWith with an id no plan carries).
  const report = {
    schema: AG1_STUDY, created_at_utc: iso(asOfMs), window: { from: iso(fromMs), to: iso(nowMs) }, live_change: "none",
    data: { decisions: rows.length, non_wait: rows.filter((r) => r.stance !== "WAIT").length, signals: signals.length, plan_setups_live_on_window: ledger.length, live_agents_on_window: liveNow },
    baseline: { trades: baseR.length, ...st(baseR) },
    non_live: AG1_NON_LIVE, windows: AG1_WINDOWS, agents: table,
    policy_record: { pins: pins.split(",").filter(Boolean), knobs: policy.state.knobs, statuses: Object.fromEntries(Object.entries(view).map(([id, v]) => [id, { status: v.status, pinned: v.pinned, reason: v.reason }])), moves_at_first_step: policy.moves.length },
    notes: [
      "own_plans: every plan the agent recorded on a decision bar of the window, both sides, joined into setups and simulated on its own (no one-per-side rule), net of costs.",
      "ledger: its live plan_setups opened on the window (the decided side only), re-simulated with costs.",
      "records: the plan learner's control-arm R (gross) of its resolved live setups, cumulative and over the last N, as the AG1 policy reads them.",
      "add_as_live / leave_one_out: RFC1's differential replay (agentsConsensus with and without the change; the quorum and the A6 veto re-run; the selection replaced by the next candidate or speaker). A WAIT side that newly passes the quorum is counted, not traded (the council's choice is not replayable)."
    ]
  };
  return assertPriceFree(report);
}

const fmt = (s) => `${s.n} | ${s.n ? `${Math.round(s.win_rate * 100)}%` : "-"} | ${s.mean_net_r} | ${s.net_r}`;
export function renderMarkdown(rep) {
  const L = [`# AG1 Part A: agent re-test on fresh data (${rep.schema})`, "", `Window ${rep.window.from} to ${rep.window.to}. ${rep.data.decisions} decisions (${rep.data.non_wait} non-WAIT, ${rep.data.signals} valid plans). Live on the window: ${rep.data.live_agents_on_window.join(", ")}. Read-only; no live change.`, ""];
  L.push(`Baseline (the engine's decisions, one open per side): ${fmt(rep.baseline)} (n, win, mean R, net R).`, "");
  L.push("| Agent | class | plan bars (status) | own setups | own n / win / mean R / net R | ledger setups | ledger n / win / mean R / net R | record n, mean R | last 10 / 15 / 20 / 30 |", "|---|---|---|---|---|---|---|---|---|");
  for (const [id, a] of Object.entries(rep.agents)) {
    const ln = a.records.last_n;
    L.push(`| ${id} | ${a.class} | ${Object.entries(a.plan_bars_by_status).map(([k, v]) => `${k} ${v}`).join(", ") || "none"} | ${a.own_plans.setups} | ${fmt(a.own_plans)} | ${a.ledger.setups} | ${fmt(a.ledger)} | ${a.records.cumulative.n}, ${a.records.cumulative.mean_r ?? "-"} | ${ln.last_10 ?? "-"} / ${ln.last_15 ?? "-"} / ${ln.last_20 ?? "-"} / ${ln.last_30 ?? "-"} |`);
  }
  const head = "| Agent | rows with a plan | changed | blocked quorum | blocked lean veto | blocked no agent | switched | unblocked veto | WAIT sides newly passing (not replayed) | net R Δ |";
  const line = (id, x) => `| ${id} | ${x.rows_with_plan} | ${x.decisions_changed} | ${x.blocked_quorum} | ${x.blocked_lean_veto} | ${x.blocked_no_agent} | ${x.switched_agent} | ${x.unblocked_lean_veto} | ${x.unblocked_quorum_not_replayable} | ${x.net_r_delta} |`;
  L.push("", "## Each non-live agent switched live (what it would have changed)", "", head, "|---|---|---|---|---|---|---|---|---|---|");
  for (const [id, a] of Object.entries(rep.agents)) if (a.add_as_live) L.push(line(id, a.add_as_live));
  L.push("", "## Leave-one-out for the current live set", "", head, "|---|---|---|---|---|---|---|---|---|---|");
  for (const [id, a] of Object.entries(rep.agents)) if (a.leave_one_out) L.push(line(id, a.leave_one_out));
  if (rep.policy_record) {
    L.push("", `## The AG1 policy in record on this data (return window ${rep.policy_record.knobs.return_window}, at most ${rep.policy_record.knobs.max_moves_per_week} returns a week)`, "", "| Agent | status | pinned | reason |", "|---|---|---|---|");
    for (const [id, v] of Object.entries(rep.policy_record.statuses)) L.push(`| ${id} | ${v.status} | ${v.pinned ? "yes" : "no"} | ${v.reason} |`);
  }
  L.push("", ...rep.notes.map((n) => `- ${n}`), "");
  return L.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n, d = null) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  if (!arg("--series") || !arg("--d1")) { console.error("Usage: node scripts/studies/ag1/ag1-agent-retest.mjs --series <file> --d1 <file> [--from <ISO>] [--out <json>] [--md <md>]"); process.exit(1); }
  const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
  const rep = await runAg1Study({ series: read(arg("--series")).series, d1: read(arg("--d1")), from: arg("--from", "2026-12-02T00:00:00.000Z"), pins: arg("--pins", "") });
  if (arg("--out")) fs.writeFileSync(arg("--out"), JSON.stringify(rep, null, 2) + "\n");
  if (arg("--md")) fs.writeFileSync(arg("--md"), renderMarkdown(rep));
  if (!arg("--out") && !arg("--md")) process.stdout.write(renderMarkdown(rep));
}
