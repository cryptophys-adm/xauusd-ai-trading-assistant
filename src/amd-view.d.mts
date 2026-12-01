export declare const AMD_VIEW_SCHEMA: string;
export declare const AMD_VIEW_BARS: number;
export declare const AMD_RECENT_SETUPS: number;
export declare function readAmdView(env: unknown, options?: { now?: number; strategy?: Record<string, any> | null }): Promise<Record<string, any>>;
export declare function amdInputsOf(options?: { strategy?: Record<string, any> | null; liquidityState?: Record<string, any> | null; m15Snapshot?: Record<string, any> | null; now?: number }): { htfBias: "BULLISH" | "BEARISH" | "NEUTRAL"; corroboration: { lens_b_sweep: boolean; gmi_absorption: boolean } };
