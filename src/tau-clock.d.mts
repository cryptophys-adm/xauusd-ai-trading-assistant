export declare const TAU_CLOCK_VIEW_SCHEMA: string;
export declare const TAU_CLOCK_MODES: readonly string[];
export declare function tauClockMode(env: unknown): "off" | "record";
export declare function tauClockStamp(candles15: unknown, options?: { barCloseMs: number; cards?: unknown[]; now?: number }): Record<string, unknown>;
export declare function tauClockDecisionStamp(env: unknown, options?: { barCloseMs: number; cards?: unknown[]; now?: number }): Promise<Record<string, unknown>>;
export declare function readTauClockView(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
