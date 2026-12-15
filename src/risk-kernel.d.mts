export const RISK_KERNEL_VERSION: string;

export function auditOpenExposure(
  positions: unknown[],
  options?: { equity?: number; atr1h?: number; contractSize?: number }
): Record<string, unknown>;

export function computeVarCvar(options?: {
  netLots?: number;
  price?: number;
  equity?: number;
  atr1h?: number;
  contractSize?: number;
  horizonHours?: number;
  skew?: number;
  excessKurtosis?: number;
}): Record<string, unknown>;

export function computeRiskThrottle(options?: {
  calibratedProb?: number;
  payoffR?: number;
  currentDrawdownPct?: number;
  maxDrawdownPct?: number;
  currentAtr?: number;
  baselineAtr?: number;
  baseRiskPct?: number;
}): Record<string, unknown>;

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
