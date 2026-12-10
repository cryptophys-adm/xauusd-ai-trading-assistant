export const ALGO_PAPER_SCHEMA: "cryptophys.algo-labs-paper.v1";
export const ALGO_PAPER_RETENTION_DAYS: number;
export type OmegaGates = { kill: boolean; kill_source?: string; paused: boolean; blackout: boolean; blackout_reason?: string | null };
export function algoPaperEntryBlock(options?: { omegaGates?: OmegaGates | null; evalRes?: unknown }): { reason: string; detail: string } | null;
export function paperPriceTick<T extends { source?: string }>(liveTick: T | null | undefined): T | null;
export function formatAlgoPaperTelegram(eventKind: string, trade: unknown, extra?: Record<string, unknown>): string | null;
export function ensureAlgoPaperSchema(db: unknown): Promise<void>;
export function readAlgoLabsPaperSummary(env: unknown, options?: { now?: number; currentPrice?: number | null }): Promise<Record<string, unknown>>;
export function algoLabsPaperStep(
  env: unknown,
  options?: {
    now?: number;
    evalBundle?: Record<string, unknown> | null;
    liveTick?: { bid: number; ask: number; at_ms: number; source?: "feed" | "bridge" } | null;
    send?: ((text: string) => Promise<void>) | null;
    omegaGates?: OmegaGates | null;
  }
): Promise<Record<string, unknown>>;
export function stepActivePaperOnTick(
  env: unknown,
  options?: {
    now?: number;
    liveTick?: { bid: number; ask: number; at_ms: number } | null;
    closed5m?: unknown[] | null;
    send?: ((text: string) => Promise<void>) | null;
    omegaGates?: OmegaGates | null;
  }
): Promise<Record<string, unknown>>;
export function pruneAlgoLabsPaperTrades(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
export const ALGO_MICRO_LOT_MODEL: "micro_lot_v1";
export const ALGO_EQUITY_THROTTLE: Readonly<{ dd_r: number; multiplier: number }>;
export function algoEquityThrottleState(rows?: unknown[]): { dd_from_peak_r: number; threshold_r: number; active: boolean; multiplier: number };
export function isMicroLotPaperTrade(trade: unknown): boolean;
export function computeCausalTrailStop(trade: unknown, closed5m?: unknown[]): number | null;
export function evaluateMicroLotTp1Action(options: {
  trade: unknown;
  posVolume: number;
  minLot?: number;
  evalSnapshot?: unknown;
  vetoSide?: string | null;
}): { isMicroLot: boolean; action: "PARTIAL_CLOSE" | "CLOSE_TP1" | "EXTEND_SL_PLUS"; sl_plus?: number; reason?: string };
export function computeAtrRatchetStop(options: {
  trade: unknown;
  exitPx?: number | null;
  closed5m?: unknown[];
  atrMult?: number;
  minStep?: number;
}): number | null;
export function evaluateTp2ExtendAction(options: {
  trade: unknown;
  exitPx: number | null;
  evalSnapshot?: unknown;
  vetoSide?: string | null;
  barsHeld?: number;
  maxExtensions?: number;
}): { extend: boolean; step?: number; new_sl?: number; new_tp?: number; reason?: string };
export function stepMicroLotPaperTrade(trade: unknown, closed5mBars?: unknown[], options?: Record<string, unknown>): Record<string, unknown> & { changed: boolean };
export function stepAlgoPaperTrade(trade: unknown, closed5mBars?: unknown[], options?: Record<string, unknown>): Record<string, unknown> & { changed: boolean };
