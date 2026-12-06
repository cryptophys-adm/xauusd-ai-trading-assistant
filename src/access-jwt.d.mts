// Types for src/access-jwt.mjs (N1b).
export const ACCESS_JWT_HEADER: string;
export const OWNER_READ_PATHS: readonly string[];
export type AccessIdentity = { subject: string; type: "user"; sub: string | null } | { subject: string; type: "service_token" };
export function resetKeyCacheForTests(): void;
export function verifyAccessJwt(token: string, env: Record<string, unknown>, options?: { now?: number; fetchImpl?: typeof fetch }): Promise<{ ok: true; identity: AccessIdentity } | { ok: false; reason: string }>;
export function ownerReaderOf(env: Record<string, unknown>, identity: AccessIdentity | null | undefined): boolean;
export function ownerReader(request: Request, env: Record<string, unknown>, options?: { now?: number; fetchImpl?: typeof fetch }): Promise<{ reader: boolean; reason: string }>;
