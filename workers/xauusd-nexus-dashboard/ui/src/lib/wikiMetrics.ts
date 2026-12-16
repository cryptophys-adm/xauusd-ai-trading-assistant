// The Wiki's one read: GET /api/wiki/metrics (the AI Worker's generated dictionary of the agents, their metrics and the
// council vocabulary, docs/METRIC_NAMING.md). The Agents & Metrics page and the Glossary's vocabulary table show what it
// returns and nothing else: no agent, metric or term is written in the UI, so the pages cannot drift from the code.
// Pure and null-safe: any body, null included, gives a model, never a throw. Until the AI Worker serves the route it
// answers 404, which is an answer here ("not available yet"), not an error.
import { ApiError, get } from "./api";
import { arr, obj, str } from "./intel";

/** The Wiki's read allow-list: this one GET, every 10 minutes (the dictionary changes only with a deploy). */
export const WIKI_READS = { metrics: { path: "/api/wiki/metrics", everyMs: 600_000 } } as const;

/**
 * One metric of an agent: the display key (a pair is joined by " / "), the stored field names behind it (unchanged wire
 * names, shown as code), the label shown, what the code computes, its earlier label, and the indicator it comes from.
 */
export type WikiMetric = { field: string; fields: string[]; label: string; computes: string | null; formerly: string | null; source: string | null };
/** Where an agent's readings come from: the indicator, and where the dictionary names them its script, section or built-in. */
export type WikiSource = { indicator: string | null; pine: string | null; section: string | null; builtin: string | null; candidate: string | null };
/**
 * One agent: its id (a stored key, unchanged), display name, earlier name, kind, family, the rooms it speaks in, the day
 * it was dismantled and why (null while it speaks; `on` or `why` is null when the dictionary does not give it), and its source.
 */
export type WikiAgent = {
  id: string; name: string; formerly: string | null; kind: string | null; family: string | null;
  rooms: string[]; dismantled: { on: string | null; why: string | null } | null; source: WikiSource | null; metrics: WikiMetric[];
};
/** One vocabulary term: the term now, the earlier term, and its meaning. */
export type WikiTerm = { term: string; formerly: string | null; meaning: string | null };
export type WikiMetrics = { version: string | null; agents: WikiAgent[]; vocabulary: WikiTerm[] };

/** A read's state: not served yet (404), or the dictionary. */
export type WikiAnswer = { kind: "unavailable" } | { kind: "ready"; data: WikiMetrics };

const text = (x: unknown): string | null => (typeof x === "number" && Number.isFinite(x) ? String(x) : str(x));

function metricOf(raw: unknown): WikiMetric | null {
  const m = obj(raw);
  const field = str(m?.field), label = str(m?.label);
  // A metric needs a name to be listed: its label, or failing that its field.
  if (!m || (!field && !label)) return null;
  const fields = arr(m.fields).map(text).filter((f): f is string => f != null);
  return { field: field ?? "", fields, label: label ?? field ?? "", computes: str(m.computes), formerly: str(m.formerly), source: str(m.source) };
}

/** The source of any value: the dictionary's object, or a bare string read as the indicator's name. */
function sourceOf(raw: unknown): WikiSource | null {
  const none = { indicator: null, pine: null, section: null, builtin: null, candidate: null };
  if (typeof raw === "string") return str(raw) ? { ...none, indicator: str(raw) } : null;
  const s = obj(raw);
  if (!s) return null;
  const out = { indicator: str(s.indicator), pine: str(s.pine), section: str(s.section), builtin: str(s.builtin), candidate: str(s.candidate) };
  return Object.values(out).some((v) => v != null) ? out : null;
}

/** Dismantled: the dictionary's { on, why }, or a bare true. */
function dismantledOf(raw: unknown): { on: string | null; why: string | null } | null {
  if (raw === true) return { on: null, why: null };
  const d = obj(raw);
  return d ? { on: str(d.on), why: str(d.why) } : null;
}

function agentOf(raw: unknown): WikiAgent | null {
  const a = obj(raw);
  const id = str(a?.id), name = str(a?.name);
  if (!a || (!id && !name)) return null;
  return {
    id: id ?? "", name: name ?? id ?? "", formerly: str(a.formerly), kind: str(a.kind), family: str(a.family),
    rooms: arr(a.rooms).map(text).filter((r): r is string => r != null), dismantled: dismantledOf(a.dismantled), source: sourceOf(a.source),
    metrics: arr(a.metrics).map(metricOf).filter((m): m is WikiMetric => m != null)
  };
}

function termOf(raw: unknown): WikiTerm | null {
  const t = obj(raw);
  const term = str(t?.term);
  return t && term ? { term, formerly: str(t.formerly), meaning: str(t.meaning) } : null;
}

/** The dictionary of any body: malformed entries are skipped, missing lists are empty. */
export function wikiMetricsOf(body: unknown): WikiMetrics {
  const b = obj(body);
  return {
    version: text(b?.version),
    agents: arr(b?.agents).map(agentOf).filter((a): a is WikiAgent => a != null),
    vocabulary: arr(b?.vocabulary).map(termOf).filter((t): t is WikiTerm => t != null)
  };
}

/** The read: the dictionary, or "unavailable" on a 404; any other failure throws and is the poll's error. */
export async function readWikiMetrics(): Promise<WikiAnswer> {
  try {
    return { kind: "ready", data: wikiMetricsOf(await get(WIKI_READS.metrics.path)) };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return { kind: "unavailable" };
    throw e;
  }
}

/** The agents by family, in the order the dictionary lists them; an agent without a family is under "Other". */
export function byFamily(agents: WikiAgent[]): { family: string; agents: WikiAgent[] }[] {
  const out: { family: string; agents: WikiAgent[] }[] = [];
  for (const a of agents) {
    const family = a.family ?? "Other";
    const g = out.find((x) => x.family === family);
    if (g) g.agents.push(a); else out.push({ family, agents: [a] });
  }
  return out;
}

/** A source as labelled parts, in reading order, only those the dictionary gives. */
export function sourceParts(s: WikiSource | null): { k: string; v: string; code: boolean }[] {
  if (!s) return [];
  const rows: [string, string | null, boolean][] = [["Indicator", s.indicator, false], ["Built-in", s.builtin, true], ["Section", s.section, true], ["Script", s.pine, true], ["Candidate script", s.candidate, true]];
  return rows.flatMap(([k, v, code]) => (v ? [{ k, v, code }] : []));
}

/** A family or kind as a heading: the dictionary's word, first letter upper-cased ("order flow" is "Order flow"). */
export const heading = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** "formerly <old name>", or null when there is no earlier name or it is the same. */
export const formerlyText = (now: string, was: string | null): string | null => (was && was !== now ? `formerly ${was}` : null);
