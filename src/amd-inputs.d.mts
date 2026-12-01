export declare function amdInputsOf(options?: { strategy?: Record<string, any> | null; liquidityState?: Record<string, any> | null; m15Snapshot?: Record<string, any> | null; now?: number }): { htfBias: "BULLISH" | "BEARISH" | "NEUTRAL"; corroboration: { lens_b_sweep: -1 | 0 | 1; gmi_absorption: -1 | 0 | 1 } };
export declare const AMD_FOOTPRINT_SIDE: Readonly<Record<string, -1 | 1>>;
export declare function footprintStatusOf(snapshot: Record<string, any> | null | undefined): string | null;
