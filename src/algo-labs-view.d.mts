export const ALGO_LABS_VIEW_SCHEMA: "cryptophys.algo-labs-view.v1";
export const ALGO_TICK_FRESH_MS: number;
export function lensBHealthOf(
  liqState: unknown,
  options?: { now?: number }
): { measured: boolean; spread_spike: boolean; thin_market: boolean; rollover: boolean; reclaimed_sweep: boolean; sweep_dir: number; reason: string };
export function liveSpreadOf(liveTick: unknown, options?: { now?: number }): number | null;
export function extractAlgoTick(
  state: unknown,
  options?: { source?: "feed" | "bridge"; now?: number }
): { symbol: string; bid: number; ask: number; mid: number; spread: number; at_ms: number; source: "feed" | "bridge" } | null;
export function readAlgoLabsView(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
export function runAlgoLabsPaperCron(
  env: unknown,
  options?: {
    now?: number;
    liveTick?: { bid: number; ask: number; at_ms: number; source?: "feed" | "bridge" } | null;
    send?: ((text: string) => Promise<void>) | null;
  }
): Promise<Record<string, unknown>>;
export function runAlgoLabsTickCheck(
  env: unknown,
  options?: {
    now?: number;
    liveTick?: { bid: number; ask: number; at_ms: number; source?: "feed" | "bridge" } | null;
    send?: ((text: string) => Promise<void>) | null;
  }
): Promise<Record<string, unknown>>;
type AlgoContextPart = { mode: string; fed: boolean; reading: Record<string, unknown> | null };
export function algoContextRecord(
  env: unknown,
  options?: { raw5m?: unknown[]; raw4h?: unknown[]; now?: number }
): { trend_signals: AlgoContextPart & { raw: unknown }; lei_context: AlgoContextPart & { raw: unknown } };
export function contextRecordOf(rec: unknown): { trend_signals: AlgoContextPart; lei_context: AlgoContextPart };
export function zoneDistAtr(zone: { low?: number; high?: number } | null | undefined, price: number | null, atr: number | null): number | null;
export function planRForm(
  plan: { entry?: number; stop?: number; tp1?: number; tp2?: number } | null | undefined,
  options?: { ref?: number | null; atr?: number | null; refAgeS?: number | null }
): (import("./algo-labs-paper.mjs").AlgoRForm & { ref_age_s: number | null }) | null;
