export const AL_PM_SHADOW_VERSION: "cryptophys.al-pm-shadow.v1";
export const AL_PM_SHADOW_RETENTION_DAYS: number;
export const AL_PM_BAR_CTX_RETENTION_DAYS: number;
export function barCtxRow(context: unknown): { veto_side: "BUY" | "SELL" | null; trend_dir: number | null; overlays: number | null; climax: string | null; trend_available: 0 | 1 };
export const AL_PM_SHADOW_HORIZON_BARS: number;
export const AL_PM_GATE_FAMILIES: readonly string[];
export const AL_PM_FAMILIES: readonly string[];
export function alTp2R(tp1R: number, rules?: unknown): number;
export function aggregate5m(m1?: unknown[], options?: { fromMs?: number; now?: number }): Array<{ close_ms: number; open: number; high: number; low: number; close: number }>;
export function simulateFamily(family: string, pos: Record<string, unknown>, bars?: unknown[], ctx?: Record<string, unknown>): Record<string, unknown>;
export function signTestP(k: number, n: number): number | null;
export function shadowSummary(outcomes?: unknown[], skips?: unknown[]): Record<string, unknown>;
export function runAlPmShadow(env: unknown, options?: { now?: number; context?: unknown; read?: unknown }): Promise<Record<string, unknown>>;
export function readAlPmShadowSummary(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
export function pruneAlPmShadow(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
export const AL_PM_GATE: Readonly<{ min_acted: number; mean_delta_r_gt: number; sign_p_lt: number; max_added_dd_r: number; decided: boolean }>;
export const AL_PM_POSITIONS_MAX: number;
export function positionKey(seq: number | string | null | undefined): string | null;
export function lastRunOf(res: unknown): { status: string; reason: string | null };
export function shadowGate(outcomes?: unknown[]): { thresholds: Record<string, unknown>; families: Record<string, Record<string, unknown>> };
export function shadowPositions(
  rows?: { closed?: unknown[]; skips?: unknown[]; open?: unknown[]; decisions?: unknown[]; seqs?: Record<string, number> },
  options?: { max?: number }
): Array<Record<string, unknown>>;
export const AL_PM_SOURCES: readonly ["live", "paper", "ledger"];
export const AL_PM_ADDED_SOURCES: readonly ["paper", "ledger"];
export const AL_PM_POOL_RULE: Readonly<{ sources: readonly string[]; min_acted_each: number; mann_whitney_p_gt: number }>;
export const AL_PM_SOURCE_COLUMNS: ReadonlyArray<readonly [string, string]>;
export function sourceTicket(source: string, n: number): number | null;
export function sourceOfTicket(ticket: number): "live" | "paper" | "ledger";
export function mannWhitneyP(a?: number[], b?: number[]): number | null;
export function pooledGate(bySource?: Record<string, unknown[]>): { rule: Record<string, unknown>; families: Record<string, Record<string, unknown>> };
export function sourceBlock(outcomes?: unknown[], skips?: unknown[]): Record<string, unknown>;
export function ensureAlPmShadowSchema(db: unknown): Promise<void>;
