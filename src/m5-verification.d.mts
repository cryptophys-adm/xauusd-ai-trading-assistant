import type { TrustedIdentity } from "./trusted-identities.mjs";
export const M5_VERIFIED_LABEL: string;
export const M5_UNVERIFIED_LABEL: string;
export function m5CandleKeyForClose(closeIso: string, symbol?: string): string | null;
export function verifiedM5Reading(env: unknown, closeIso: string): Promise<Record<string, unknown> & { verified: boolean }>;
export function m5ParityApproved(db: unknown, table?: readonly TrustedIdentity[]): Promise<boolean>;
export function verifiedM5Confirmation(env: unknown, closeIso: string, options?: { now?: () => number }): Promise<{ verified: boolean; reason: string | null; candle_key: string | null; read_ms_after_close: number | null }>;
