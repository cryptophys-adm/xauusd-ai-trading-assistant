export const SMC_CONFIRM_STEP_LOOKBACK_MS: number;
export const SMC_CONFIRM_FINAL: readonly string[];
export function smcConfirmStep(env: unknown, options?: { now?: number }): Promise<{ status: string; decisions?: { decision_key: string; status: string }[]; error?: string }>;
