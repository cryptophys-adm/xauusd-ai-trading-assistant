export const RISK_KERNEL_VERSION: string;

export function auditOpenExposure(
  positions: unknown[],
  options?: { equity?: number; atr1h?: number | null; contractSize?: number }
): Record<string, unknown>;

export function computeVarCvar(options?: {
  netLots?: number;
  price?: number | null;
  equity?: number | null;
  atr1h?: number | null;
  contractSize?: number;
  horizonHours?: number;
  skew?: number;
  excessKurtosis?: number;
}): Record<string, unknown> | null;

export function computeRiskThrottle(options?: {
  calibratedProb?: number | null;
  payoffR?: number | null;
  currentDrawdownPct?: number;
  maxDrawdownPct?: number;
  currentAtr?: number | null;
  baselineAtr?: number | null;
  baseRiskPct?: number;
}): Record<string, unknown> | null;

export function computeTcaSummary(items: unknown[], costModel?: unknown): Record<string, unknown>;

export function computeParityAttribution(options?: {
  ledgerNetR?: number;
  ledgerTrades?: number;
  brokerPnlUsd?: number;
  brokerTrades?: number;
  brokerPf?: number | null;
  brokerMaxDdUsd?: number;
  missedBy?: Record<string, number>;
  unprotectedCount?: number;
}): Record<string, unknown>;
