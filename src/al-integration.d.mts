export type AlIntegrationSurface = "pm_shadow" | "signal_stamp" | "witness";
export type AlIntegrationMode = "off" | "record" | "on";
export const AL_INTEGRATION_SURFACES: readonly AlIntegrationSurface[];
export const AL_INTEGRATION_MODES: readonly AlIntegrationMode[];
export function parseAlIntegration(raw: unknown): Record<AlIntegrationSurface, AlIntegrationMode>;
export function alIntegrationMode(env: unknown, surface: string): AlIntegrationMode;
export function formatAlIntegration(parsed: Partial<Record<AlIntegrationSurface, AlIntegrationMode>> | null | undefined): string;
