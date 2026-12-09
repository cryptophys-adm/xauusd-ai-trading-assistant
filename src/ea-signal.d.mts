export const EA_SIGNAL_VERSION: string;
export const EA_HEARTBEAT_KEY: string;
export function eaSignalFrom(input: Record<string, any>): Record<string, any>;
export function eaSignal(env: unknown, options?: { now?: number; control?: Record<string, any> | null }): Promise<Record<string, any>>;
export function heartbeatFrom(body: unknown, options?: { now?: number }): Record<string, any> | null;
export function storeHeartbeat(env: unknown, body: unknown, options?: { now?: number }): Promise<{ ok: boolean; error?: string }>;
export function eaStatus(env: unknown, options?: { now?: number }): Promise<Record<string, any>>;
export const EA_CONTROL_KEY: string;
export const CONTROL_MODES: readonly string[];
export const HEARTBEAT_MAX_POSITIONS: number;
export function positionFrom(p: unknown): Record<string, any> | null;
export function readControl(env: unknown): Promise<{ mode: string; reason: string; actor: string; at: string | null }>;
export const HEARTBEAT_FIELD_NAMES: readonly string[];
export function eaSignalFromDecision(input: Record<string, any>): Record<string, any>;
export function entryTriggerFor(decision: any, options?: { live?: any; broker?: any }): { required: boolean; fired: boolean; source: string | null; note: string | null; at_ms?: number | null };
export function blackoutWindow(env: unknown): { beforeMs: number; afterMs: number };
export function applyArmGate(signal: Record<string, any>, arms: { known?: boolean; ids?: string[] } | null): Record<string, any>;
export const EA_TAIL_KEY: string;
export const EA_SERIES_KEY: string;
export const EA_TAIL_MAX_AGE_MS: number;
export const EA_TAIL_COMPARE_BARS: number;
export function eaSignalTailMode(env: unknown): "on" | "shadow" | "off";
export const tailShadowStats: { compared: number; mismatched: number };
export function readFeedCandles(env: unknown, options?: { now?: number }): Promise<Array<Record<string, any>>>;
export function killPauseOf(env: unknown, control: { mode?: string } | null): { kill: boolean; kill_source: string; paused: boolean };
export function blackoutNow(env: unknown, options?: { now?: number }): Promise<{ blackout: boolean; blackout_reason: string | null }>;
export function readOmegaGates(
  env: unknown,
  options?: { now?: number; control?: { mode?: string } | null; blackout?: boolean }
): Promise<{ kill: boolean; kill_source: string; paused: boolean; blackout: boolean; blackout_reason: string | null }>;
