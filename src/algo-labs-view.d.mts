export const ALGO_LABS_VIEW_SCHEMA: "cryptophys.algo-labs-view.v1";
export function extractAlgoTick(
  state: unknown,
  options?: { source?: "feed" | "bridge"; now?: number }
): { symbol: string; bid: number; ask: number; mid: number; spread: number; at_ms: number; source: "feed" | "bridge" } | null;
export function readAlgoLabsView(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
export function runAlgoLabsPaperCron(
  env: unknown,
  options?: {
    now?: number;
    liveTick?: { bid: number; ask: number; at_ms: number } | null;
    send?: ((text: string) => Promise<void>) | null;
  }
): Promise<Record<string, unknown>>;
export function runAlgoLabsTickCheck(
  env: unknown,
  options?: {
    now?: number;
    liveTick?: { bid: number; ask: number; at_ms: number } | null;
    send?: ((text: string) => Promise<void>) | null;
  }
): Promise<Record<string, unknown>>;
