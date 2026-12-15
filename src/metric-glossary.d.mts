export interface MetricEntry { readonly field: string; readonly fields: readonly string[]; readonly label: string; readonly computes: string; readonly formerly: string | null; readonly source: string; }
export interface VocabularyEntry { readonly term: string; readonly formerly: string; readonly meaning: string; }
export const METRIC_GLOSSARY_VERSION: string;
export const WIKI_METRICS_VERSION: string;
export const METRIC_GLOSSARY: Readonly<Record<string, readonly MetricEntry[]>>;
export const COUNCIL_VOCABULARY: readonly VocabularyEntry[];
export function metricsOf(id: string): readonly MetricEntry[];
export function wikiMetrics(): { version: string; glossary_version: string; agents: Array<{ id: string; name: string; formerly: string | null; kind: string; family: string; rooms: string[]; dismantled: { on: string; why: string } | null; source: Record<string, any>; metrics: Array<{ field: string; fields: string[]; label: string; computes: string; formerly: string | null; source: string }> }>; vocabulary: Array<{ term: string; formerly: string; meaning: string }> };
