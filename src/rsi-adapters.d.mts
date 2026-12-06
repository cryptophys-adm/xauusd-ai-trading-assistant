export const RSI_SEEN_KEY: string;
export type RsiLoop =
  | "weighting" | "witness_tuning" | "room_tuning" | "council_knobs" | "lens_floor" | "agent_policy" | "agent_breaker"
  | "pm_line_breaker" | "omega_policy" | "learned_promotion" | "shadow_closures" | "confidence_calibration"
  | "pattern_calibration" | "plan_learning";
export function rsiOpsOf(loop: string, result: unknown): Array<Record<string, any>>;
export function recordLoopResult(env: unknown, loop: RsiLoop, result: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
