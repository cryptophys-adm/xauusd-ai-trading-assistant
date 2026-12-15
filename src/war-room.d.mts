export function warRoomEnabled(env: unknown): boolean;
export function warRoomMaxRebuttals(env: unknown): number;
export function runWarRoomBar(env: unknown, task: unknown, options?: { clock?: () => number; deferFinalPublish?: boolean }): Promise<Record<string, unknown>>;
export function readWarRoom(db: unknown, options?: { barTime?: string | null; metrics?: boolean; reputation?: unknown; includeReputation?: boolean }): Promise<Record<string, any> | null>;
export function readTldr(db: unknown): Promise<Record<string, any>>;
export function agentName(id: string): string;
export const MISSED_ROOM_AFTER_MS: number;
export const MISSED_ROOM_CRON: string;
export function earlySweepDecides(result: unknown): boolean;
export function runMissedWarRoom(env: any, options?: { now?: number; clock?: () => number }): Promise<Record<string, any>>;
/** B16: the label of lens B's liquidity conditions in the 15m and 1H moderators' prompts. */
export const LIQUIDITY_CONDITIONS_LABEL: string;
