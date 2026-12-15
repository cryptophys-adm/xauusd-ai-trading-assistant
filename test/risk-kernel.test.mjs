import test from "node:test";
import assert from "node:assert/strict";
import {
  RISK_KERNEL_VERSION, auditOpenExposure, computeVarCvar, computeRiskThrottle, computeTcaSummary, computeParityAttribution
} from "../src/risk-kernel.mjs";
import { DEFAULT_REALISTIC_COST_MODEL } from "../src/quant-cost-model.mjs";
import { ledgerView } from "../src/signal-ledger.mjs";

test("RK-1 auditOpenExposure detects naked manual positions and computes 2*ATR failsafe SL", () => {
  const res = auditOpenExposure([
    { ticket: 100000000, source: "manual", side: "BUY", lots: 0.05, entry: 100000, stop_loss: null, current: 100000 },
    { ticket: 100000000, source: "omega", side: "SELL", lots: 0.02, entry: 100000, stop_loss: 100000, current: 100000 }
  ], { equity: 595, atr1h: 15 });

  assert.equal(res.positions_count, 2);
  assert.equal(res.manual_count, 1);
  assert.equal(res.unprotected_count, 1);
  assert.equal(res.status, "critical_unprotected");
  assert.equal(res.net_lots, 0.03);
  assert.equal(res.gross_lots, 0.07);
  assert.equal(res.positions[0].unprotected, true);
  assert.equal(res.positions[0].reason, "missing_stop_loss");
  assert.equal(res.positions[0].advisory_failsafe_sl, 100000);
  assert.equal(res.positions[1].unprotected, false);
  assert.equal(res.positions[1].protected_risk_usd, 30);
});

test("RK-2 computeVarCvar satisfies Cornish-Fisher 99% > 95% and CVaR > VaR monotonicity", () => {
  const v = computeVarCvar({ netLots: 0.05, price: 1000, equity: 600, atr1h: 15, horizonHours: 24 });
  assert.ok(v.var_95_usd > 0);
  assert.ok(v.cvar_95_usd > v.var_95_usd, `CVaR95 (${v.cvar_95_usd}) > VaR95 (${v.var_95_usd})`);
  assert.ok(v.var_99_usd > v.var_95_usd, `VaR99 (${v.var_99_usd}) > VaR95 (${v.var_95_usd})`);
  assert.ok(v.cvar_99_usd > v.var_99_usd, `CVaR99 (${v.cvar_99_usd}) > VaR99 (${v.var_99_usd})`);
  assert.ok(v.var_95_pct > 0);
});

test("RK-3 computeRiskThrottle enforces Quarter-Kelly, vol scaling, and progressive DD circuit breaker", () => {
  const normal = computeRiskThrottle({ calibratedProb: 0.55, payoffR: 1.5, currentDrawdownPct: 1, maxDrawdownPct: 10, currentAtr: 15, baselineAtr: 15, baseRiskPct: 1.0 });
  assert.equal(normal.state, "normal");
  assert.ok(normal.effective_risk_pct > 0 && normal.effective_risk_pct <= 1.0);

  const highVol = computeRiskThrottle({ calibratedProb: 0.55, payoffR: 1.5, currentDrawdownPct: 1, maxDrawdownPct: 10, currentAtr: 30, baselineAtr: 15, baseRiskPct: 1.0 });
  assert.equal(highVol.vol_scale, 0.5);
  assert.ok(highVol.effective_risk_pct < normal.effective_risk_pct);

  const negEdge = computeRiskThrottle({ calibratedProb: 0.36, payoffR: 1.5, currentDrawdownPct: 0, maxDrawdownPct: 10, baseRiskPct: 1.0 });
  assert.equal(negEdge.state, "throttled");
  assert.equal(negEdge.effective_risk_pct, 0);

  const halted = computeRiskThrottle({ calibratedProb: 0.60, payoffR: 2.0, currentDrawdownPct: 8.6, maxDrawdownPct: 10, baseRiskPct: 1.0 });
  assert.equal(halted.state, "halted");
  assert.equal(halted.dd_throttle, 0);
  assert.equal(halted.effective_risk_pct, 0);
});

test("RK-4 computeTcaSummary and ledgerView compute realistic post-cost drag and parity attribution", () => {
  const items = [
    {
      id: "decision:1", source: "decision", status: "closed", side: "BUY",
      entry: 1000, stop: 1000, tp1: 1000, r_tp1: 1.5,
      opened_at: "2026-12-10T10:00:00Z", filled_at: "2026-12-10T10:05:00Z", closed_at: "2026-12-10T14:00:00Z"
    },
    {
      id: "decision:2", source: "decision", status: "closed", side: "SELL",
      entry: 1000, stop: 1000, tp1: 1000, r_tp1: -1.0,
      opened_at: "2026-12-11T10:00:00Z", filled_at: "2026-12-11T10:05:00Z", closed_at: "2026-12-12T02:00:00Z"
    }
  ];
  const tca = computeTcaSummary(items, DEFAULT_REALISTIC_COST_MODEL);
  assert.equal(tca.trades, 2);
  assert.equal(tca.gross_r, 0.5);
  assert.ok(tca.net_r < tca.gross_r, `net_r (${tca.net_r}) must be < gross_r (${tca.gross_r})`);
  assert.ok(tca.cost_drag_r > 0);
  assert.ok(tca.cost_decomposition_usd.commission_usd > 0);

  const view = ledgerView(items, { days: 30 });
  assert.equal(view.tca_realistic.trades, 2);
  assert.ok(view.tca_realistic.cost_drag_r > 0);

  const attr = computeParityAttribution({
    ledgerNetR: 28.6,
    ledgerTrades: 187,
    brokerPnlUsd: -928.80,
    brokerTrades: 56,
    brokerPf: 0.22,
    brokerMaxDdUsd: 1000000,
    missedBy: { limit_through_price: 18 },
    unprotectedCount: 1
  });
  assert.equal(attr.severity, "critical");
  assert.equal(attr.flags.length, 4);
  assert.ok(RISK_KERNEL_VERSION.includes("risk-kernel"));
});
