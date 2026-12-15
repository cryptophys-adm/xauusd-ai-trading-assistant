export const DEBIAS_QUORUM_VERSION: string;
export const DEBIAS_QUORUM_MODES: readonly string[];
export const DEFAULT_REDUNDANCY_MATRIX: Record<string, number>;
export const STALE_LATENCY_WARN_S: number;
export const STALE_LATENCY_CRITICAL_S: number;
export function debiasQuorumMode(env: unknown): string;
export function debiasWeights(
  cards: unknown[],
  options?: { correlations?: Record<string, number>; minFactor?: number; leanThreshold?: number }
): {
  cards: unknown[];
  factors: Record<string, { raw_weight: number; factor: number; effective_weight: number; redundancy_load: number }>;
  n_raw: number;
  n_eff: number;
  redundancy_ratio: number;
  echo_pairs: Array<{ pair: string; rho: number; direction: string }>;
};
export function detectDecisionBiases(options?: {
  cards?: unknown[];
  quorumRaw?: unknown;
  quorumDebiased?: unknown;
  quorumMin?: number;
  debiasStats?: unknown;
  calibration?: { raw?: number | null; shrunk?: number | null } | null;
  latencySec?: number | null;
}): Array<{ code: string; severity: string; detail: string }>;
export function debiasStamp(options?: {
  mode?: string;
  stats?: unknown;
  quorumRaw?: unknown;
  quorumDebiased?: unknown;
  biasFlags?: Array<{ code: string; severity: string; detail: string }>;
}): Record<string, unknown>;
export const DEBIAS_QUORUM_RULE_TOKEN: string;
