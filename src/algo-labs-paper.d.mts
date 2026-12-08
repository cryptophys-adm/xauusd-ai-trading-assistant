export const ALGO_PAPER_SCHEMA: "cryptophys.algo-labs-paper.v1";
export const ALGO_PAPER_RETENTION_DAYS: number;
export function ensureAlgoPaperSchema(db: unknown): Promise<void>;
export function readAlgoLabsPaperSummary(env: unknown, options?: { now?: number; currentPrice?: number | null }): Promise<Record<string, unknown>>;
export function algoLabsPaperStep(
  env: unknown,
  options?: {
    now?: number;
    evalBundle?: Record<string, unknown> | null;
    liveTick?: { bid: number; ask: number; at_ms: number } | null;
    send?: ((text: string) => Promise<void>) | null;
  }
): Promise<Record<string, unknown>>;
export function stepActivePaperOnTick(
  env: unknown,
  options?: {
    now?: number;
    liveTick?: { bid: number; ask: number; at_ms: number } | null;
    closed5m?: unknown[] | null;
    send?: ((text: string) => Promise<void>) | null;
  }
): Promise<Record<string, unknown>>;
export function pruneAlgoLabsPaperTrades(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
