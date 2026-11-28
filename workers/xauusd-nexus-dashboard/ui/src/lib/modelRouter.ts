// MR1, the Model router card on System status (the owner approved the mockup on 2026-11-28, "MR1 ok"). The card's one
// adapter over GET /api/model-router?days=1, which CL1 PR2 (#687, src/provider-router.mjs readModelRouter; src/index.ts
// wraps it in { status: "ok", … }) adds to the AI Worker. Every field the card reads is read here and only here, so a
// rename touches this file alone (src/model-router.mjs is SB1, the older news_compare shadow router: not this API).
// Before #687 deploys the AI Worker answers 404 ({ error: "Not found" }) and the card says "no data yet".
//
// The raw fields read (CL1 PR2 at 1cdb4de; #687 was not merged when this was written):
//   status, version, error (beside the top-level fields when the read failed, e.g. "unavailable" without D1), days
//   switches.{ ROUTER_DECISION, ROUTER_TEXT } ("on" | "off"); groups.{ decision, text } (role lists)
//   limits.{ beam.{ tokens_in_day, tokens_out_day, rpm }, claude_usd_per_day, claude_rpm_per_role, timeouts_ms.{ beam, claude } }
//   rollback_rule.{ window_ms, min_calls, min_validity, max_timeout_share }
//   by_role[].{ role, provider ("beam" | "claude"; "router" for a call the outbound guard kept home), attempts, calls, ok,
//     invalid, timeouts, reasons, validity_rate, fallbacks, p50_latency_ms, p95_latency_ms, usd, output_per_call }
//   today.{ day, resets_at, claude.{ usd, cap_usd }, beam.{ tokens_in, tokens_out, limit_in, limit_out, exhausted_at } | null }
//   breaker.{ reason, until, since } | null (Claude's breaker, shared with the shadow: not per role)
//   rollbacks[].{ role, provider, rolled_back_at, validity, timeout_share, calls, telegram_sent_at, cleared }
//   council.{ switch_on_at, today.{ BUY, SELL, WAIT }, before_switch_7d.{ BUY, SELL, WAIT } }
// Workers AI has no row: every routed call Beam and Claude did not answer went to it, so its count is the remainder
// (the role's routed calls, one Beam row each plus the guard's "router" rows, less Beam's and Claude's answers).
//
// Pure and null-safe: any body, null included, gives a state, never a throw. It returns "no_data" (a 404, or a 200 with
// nothing usable), "error" (a failed read: network, 5xx, not JSON, or the payload's own error, with what it still holds),
// "off" (both group switches off: every call is Workers AI) or "ready". No price, no prompt and no email.
import { ApiError } from "./api";
import { maskEmail, whenText } from "./councilArchive";
import type { Tone } from "./tokens";

export const MODEL_ROUTER_ROUTE = "/api/model-router";
/** One day: the rollback rule's own window, and the closest to the card's "today". */
export const MODEL_ROUTER_PATH = `${MODEL_ROUTER_ROUTE}?days=1`;
export const MODEL_ROUTER_EVERY_MS = 60_000;

// ------------------------------------------------------------------ readers
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, any> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {});
const ms = (iso: unknown): number | null => { const t = typeof iso === "string" ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };
const pos = (v: unknown, fallback: number): number => { const n = num(v); return n != null && n > 0 ? n : fallback; };
/** A server word as shown: emails masked as "owner", at most 80 characters. */
const safe = (v: unknown): string | null => { const s = maskEmail(v); return s ? s.slice(0, 80) : null; };

// ------------------------------------------------------------------ providers and groups
export type ProviderKey = "beam" | "claude" | "workers_ai";
/** The order of every routed call: Beam, then Claude Haiku 5.5, then Workers AI (today's path). */
export const PROVIDERS: ProviderKey[] = ["beam", "claude", "workers_ai"];
export const PROVIDER_NAME: Record<ProviderKey, string> = { beam: "Beam", claude: "Claude Haiku 5.5", workers_ai: "Workers AI" };
export const PROVIDER_SHORT: Record<ProviderKey, string> = { beam: "Beam", claude: "Haiku", workers_ai: "Workers AI" };
export const PROVIDER_SUB: Record<ProviderKey, string> = { beam: "Reflection · free", claude: "paid credit", workers_ai: "today's models" };
/** Provider swatches: neutral and told apart (muted indigo, sand, steel), never a status or direction colour. */
export const PROVIDER_FILL: Record<ProviderKey, string> = { beam: "bg-[#8f9ce0]", claude: "bg-[#c7ad84]", workers_ai: "bg-[#6d8aa0]" };
const providerOf = (v: unknown): ProviderKey | null => (PROVIDERS.includes(v as ProviderKey) ? (v as ProviderKey) : null);

export type GroupKey = "decision" | "text";
/** The groups as CL1 PR2 defines them (AU1: the text group is News Daily's TLDR and the plain-language rewrite). */
export const GROUPS: { key: GroupKey; name: string; word: string; switchKey: string; switchLabel: string; roles: string[] }[] = [
  { key: "decision", name: "Decision roles", word: "decision", switchKey: "ROUTER_DECISION", switchLabel: "Decision roles on the router", roles: ["decision_council", "war_room_conclusion", "tf_room_conclusion", "macro_room_conclusion"] },
  { key: "text", name: "Text roles", word: "text", switchKey: "ROUTER_TEXT", switchLabel: "Text roles on the router", roles: ["news_daily_tldr", "plain_decision"] }
];

// ------------------------------------------------------------------ the fallbacks when a field is missing (PR2's values)
export const DEFAULTS = { claudeCapUsd: 1, claudeRpm: 4, beamIn: 6_000_000, beamOut: 600_000, beamRpm: 30, windowMs: 86_400_000, minCalls: 20, minValidity: 0.95, maxTimeoutShare: 0.02 } as const;
/** Amber from 80% of a cap (the approved mockup's rule; not a server field). */
export const WARN_SHARE = 0.8;

// ------------------------------------------------------------------ tones and formatting
export type Cell = { text: string; tone: Tone };

/** A use against its cap: fault at or over the cap, late from `warnShare` of it (80%), else ok; plain when unknown. */
export function capTone(used: number | null, cap: number | null, warnShare: number = WARN_SHARE): Tone {
  if (used == null || cap == null || cap <= 0) return "plain";
  const share = used / cap;
  if (share >= 1 - 1e-9) return "fault";
  if (share >= warnShare - 1e-9) return "late";
  return "ok";
}
/** A share in 0..1 as "98.3%" ("100%" and "0%" whole), "—" when unknown. */
export function pctText(x: number | null): string {
  if (x == null) return "—";
  const p = x * 100;
  if (p >= 99.95) return "100%";
  if (p <= 0) return "0%";
  return `${p.toFixed(1)}%`;
}
/** A rule threshold: 0.95 → "95%", 0.025 → "2.5%". */
export const ruleText = (x: number): string => { const p = Math.round(x * 1000) / 10; return `${Number.isInteger(p) ? p.toFixed(0) : p.toFixed(1)}%`; };
/** Milliseconds as "4.2 s" (or "850 ms" under a second), "—" when unknown. */
export function secText(v: number | null): string {
  if (v == null || v < 0) return "—";
  return v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(1)} s`;
}
export const latencyText = (p50: number | null, p95: number | null): string => (p50 == null && p95 == null ? "—" : `${secText(p50)} / ${secText(p95)}`);
export const usdText = (v: number | null): string => (v == null ? "—" : v.toFixed(2));
/** Tokens as "2.41M", "296k", "512", "—". */
export function tokenText(v: number | null): string {
  if (v == null) return "—";
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${Math.round(v / 1_000)}k`;
  return String(Math.round(v));
}
export const countText = (v: number | null): string => (v == null ? "—" : String(Math.round(v)));
/** Whole-percent shares that add up to 100 (largest remainder); all 0 when the total is 0 or unknown. */
export function shares(counts: (number | null)[]): number[] {
  const xs = counts.map((c) => Math.max(0, c ?? 0));
  const total = xs.reduce((a, b) => a + b, 0);
  if (!total) return xs.map(() => 0);
  const raw = xs.map((x) => (x / total) * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) { if (left <= 0) break; out[i] += 1; left -= 1; }
  return out;
}
const clock = (t: number) => new Date(t).toISOString().slice(11, 16);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const windowText = (hours: number) => (hours % 24 === 0 && hours > 24 ? `${hours / 24} days` : `${hours} h`);

// ------------------------------------------------------------------ the view types
export type Stats = { calls: number | null; validity: Cell; fallbacks: string; timeouts: Cell; usd: string };
export type ShareSeg = { key: ProviderKey; name: string; pct: number };
export type ProviderRow = Stats & { key: ProviderKey; name: string; share: string; latency: string; outPerCall: string; derived: boolean; fellThrough: string | null };
export type Condition = { key: "validity" | "timeouts"; label: string; value: string; fired: boolean };
export type RollbackView = { role: string; provider: ProviderKey; chip: Cell; text: string; at: string; atMs: number | null; conditions: Condition[]; calls: string; telegram: string | null; telegramMs: number | null; cleared: boolean; rearmSwitch: string | null };
export type RoleView = {
  role: string; group: GroupKey; groupWord: string; rollback: Cell; flagged: boolean;
  reasons: { text: string; tone: Tone }[]; since: string; telegram: string | null;
  stats: Stats; shares: ShareSeg[]; providers: ProviderRow[]; rollbacks: RollbackView[];
};
export type GroupView = Stats & { key: GroupKey; name: string; on: boolean; roles: string[]; shares: ShareSeg[] };
export type Meter = { label: string; value: string; cap: string; pct: number; tone: Tone; sub: string };
export type SpendView = { haiku: Meter; beamIn: Meter; beamOut: Meter; limits: string };
export type Mix = { buy: number; sell: number; wait: number; n: number };
export type CouncilView = { today: Mix | null; before: Mix | null; window: string; switchAt: string | null; change: { buy: string; sell: string; wait: string } | null };
export type SwitchView = { key: string; label: string; chip: Cell; meta: string | null };
export type ChainStep = { key: ProviderKey; n: number; name: string; sub: string; state: Cell };
export type BreakerView = { chip: Cell; text: string };
export type Rule = { windowHours: number; minCalls: number; minValidity: number; maxTimeoutShare: number };
export type RouterView = {
  badge: Cell; chain: ChainStep[]; groups: GroupView[]; spend: SpendView; roles: RoleView[]; council: CouncilView; breaker: BreakerView;
  switches: SwitchView[]; rearm: string[]; window: string; rule: Rule; timeouts: string;
};
export type RouterState =
  | { kind: "no_data"; reason: "not_served" | "empty" }
  | { kind: "error"; error: string; view: RouterView | null }
  | { kind: "off"; view: RouterView }
  | { kind: "ready"; view: RouterView };

/** A read's answer: its HTTP status and its body (a 404 included). */
export type RouterAnswer = { http: number; body: unknown };

/**
 * A failed read as an answer: a 404 (the AI Worker does not serve the route yet) is an answer, "no data yet"; any other
 * failure (network, 5xx, a body that is not JSON) is null, so the poll keeps it as its error.
 */
export function answerOfError(e: unknown): RouterAnswer | null {
  return e instanceof ApiError && e.status === 404 ? { http: 404, body: null } : null;
}

// ------------------------------------------------------------------ the model
const ruleOf = (raw: Record<string, any>): Rule => {
  const r = obj(raw.rollback_rule);
  const v = num(r.min_validity), t = num(r.max_timeout_share);
  return {
    windowHours: Math.round(pos(r.window_ms, DEFAULTS.windowMs) / 3_600_000), minCalls: Math.round(pos(r.min_calls, DEFAULTS.minCalls)),
    minValidity: v != null && v > 0 && v <= 1 ? v : DEFAULTS.minValidity, maxTimeoutShare: t != null && t > 0 && t < 1 ? t : DEFAULTS.maxTimeoutShare
  };
};
/** The rule in words, from the answer's rollback_rule: "validity under 95% or timeouts over 2%, over 24 h (at least 20 calls)". */
export const ruleWords = (r: Rule) => `validity under ${ruleText(r.minValidity)} or timeouts over ${ruleText(r.maxTimeoutShare)}, over ${windowText(r.windowHours)} (at least ${r.minCalls} calls)`;

const statTones = (validity: number | null, timeouts: number | null, calls: number | null, rule: Rule, fired: { validity?: boolean; timeouts?: boolean } = {}) => {
  const rate = timeouts != null && calls ? timeouts / calls : null;
  return {
    validity: { text: pctText(validity), tone: (validity == null ? "plain" : fired.validity ? "fault" : validity < rule.minValidity ? "late" : "ok") as Tone },
    timeouts: { text: countText(timeouts), tone: (timeouts == null ? "plain" : fired.timeouts ? "fault" : rate != null && rate > rule.maxTimeoutShare ? "late" : "ok") as Tone }
  };
};

type Raw = { beam: Record<string, any> | null; claude: Record<string, any> | null; router: Record<string, any> | null };
const NO_ROWS: Raw = { beam: null, claude: null, router: null };
/** One role's routed calls by provider: Beam's and Claude's answers, the rest Workers AI. */
function routedOf(rows: Raw) {
  const att = (r: Record<string, any> | null) => num(r?.attempts) ?? 0;
  const okOf = (r: Record<string, any> | null) => num(r?.ok) ?? 0;
  const routed = rows.beam ? att(rows.beam) + att(rows.router) : rows.claude ? att(rows.claude) + att(rows.router) : att(rows.router);
  const beam = okOf(rows.beam), claude = okOf(rows.claude);
  return { routed, counts: { beam, claude, workers_ai: Math.max(0, routed - beam - claude) } as Record<ProviderKey, number> };
}

/** Totals over roles' rows: routed calls, validity over the answers, the calls Beam did not answer, timeouts, USD. */
function totalsOf(list: Raw[], rule: Rule): { stats: Stats; counts: Record<ProviderKey, number> } {
  const counts: Record<ProviderKey, number> = { beam: 0, claude: 0, workers_ai: 0 };
  let routed = 0, ok = 0, invalid = 0, timeouts = 0, usd = 0, any = false;
  for (const rows of list) {
    const r = routedOf(rows);
    routed += r.routed;
    for (const p of PROVIDERS) counts[p] += r.counts[p];
    for (const x of [rows.beam, rows.claude]) {
      if (!x) continue;
      any = true;
      ok += num(x.ok) ?? 0; invalid += num(x.invalid) ?? 0; timeouts += num(x.timeouts) ?? 0; usd += num(x.usd) ?? 0;
    }
  }
  const t = statTones(ok + invalid ? ok / (ok + invalid) : null, any ? timeouts : null, routed || null, rule);
  return { stats: { calls: any ? routed : null, validity: t.validity, fallbacks: any ? String(routed - counts.beam) : "—", timeouts: t.timeouts, usd: any ? usdText(usd) : "—" }, counts };
}

const segs = (counts: Record<ProviderKey, number>): ShareSeg[] => {
  const pct = shares(PROVIDERS.map((p) => counts[p]));
  return PROVIDERS.map((p, i) => ({ key: p, name: PROVIDER_NAME[p], pct: pct[i] }));
};

function rollbackOf(raw: unknown, rule: Rule, now: number | null, switchKey: string | null): RollbackView | null {
  const r = obj(raw);
  const p = providerOf(r.provider), role = str(r.role);
  if (!p || !role) return null;
  const validity = num(r.validity), share = num(r.timeout_share);
  const vFired = validity != null && validity < rule.minValidity;
  const tFired = share != null && share > rule.maxTimeoutShare;
  const w = windowText(rule.windowHours);
  const vMin = ruleText(rule.minValidity), tMax = ruleText(rule.maxTimeoutShare);
  const parts = [vFired ? `validity ${pctText(validity)} over ${w}, under ${vMin}` : null, tFired ? `timeouts ${pctText(share)} over ${w}, over ${tMax}` : null].filter(Boolean);
  const cleared = r.cleared === true;
  const sent = ms(r.telegram_sent_at);
  return {
    role, provider: p, cleared, atMs: ms(r.rolled_back_at), telegramMs: sent,
    chip: cleared ? { text: "armed", tone: "ok" } : { text: `${PROVIDER_SHORT[p]} rolled back`, tone: "fault" },
    text: cleared ? `${PROVIDER_SHORT[p]} re-armed after its rollback at ${whenText(r.rolled_back_at, now)}` : `${PROVIDER_SHORT[p]} rolled back for ${role}${parts.length ? `: ${parts.join(" and ")}` : ""}`,
    at: whenText(r.rolled_back_at, now),
    conditions: [
      { key: "validity", label: `Validity under ${vMin}`, value: pctText(validity), fired: vFired },
      { key: "timeouts", label: `Timeouts over ${tMax}`, value: pctText(share), fired: tFired }
    ],
    calls: countText(num(r.calls)),
    telegram: sent != null ? `sent ${clock(sent)}` : null,
    rearmSwitch: cleared ? null : switchKey
  };
}

/** The reasons a provider's calls fell through, most first: "limit_rpm 28 · schema 3". */
function reasonsText(raw: unknown): string | null {
  const list = Object.entries(obj(raw)).map(([k, v]) => [safe(k), num(v)] as const).filter((x): x is readonly [string, number] => x[0] != null && x[1] != null && x[1] > 0);
  if (!list.length) return null;
  return list.sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, n]) => `${k} ${n}`).join(" · ");
}

function meter(label: string, used: number | null, cap: number, text: (v: number | null) => string, sub: string, forceFault = false): Meter {
  const tone = forceFault ? "fault" : capTone(used, cap);
  return { label, value: text(used), cap: text(cap), pct: used != null && cap > 0 ? Math.max(0, Math.min(100, (used / cap) * 100)) : 0, tone, sub };
}

function spendOf(raw: Record<string, any>, now: number | null, off: boolean): SpendView {
  const today = obj(raw.today), limits = obj(raw.limits);
  const c = obj(today.claude), b = today.beam == null ? null : obj(today.beam);
  const capUsd = pos(c.cap_usd, pos(limits.claude_usd_per_day, DEFAULTS.claudeCapUsd));
  const usd = num(c.usd);
  const resets = ms(today.resets_at);
  const resetText = resets != null ? `${clock(resets)} UTC · ${clock(resets + 7 * 3_600_000)} GMT+7` : "00:00 UTC · 07:00 GMT+7";
  const hTone = capTone(usd, capUsd);
  const haiku = meter("Claude Haiku 5.5", usd, capUsd, (v) => (v == null ? "—" : `USD ${usdText(v)}`), hTone === "fault" ? `cap reached · skipped until ${resetText}` : `amber from ${(capUsd * WARN_SHARE).toFixed(2)} · resets ${resetText}`);
  haiku.cap = capUsd.toFixed(2);
  const lb = obj(limits.beam);
  const capIn = pos(b?.limit_in, pos(lb.tokens_in_day, DEFAULTS.beamIn)), capOut = pos(b?.limit_out, pos(lb.tokens_out_day, DEFAULTS.beamOut));
  const tin = b ? num(b.tokens_in) : null, tout = b ? num(b.tokens_out) : null;
  const exhaustedAt = b ? ms(b.exhausted_at) : null;
  const usedUp = exhaustedAt != null ? `used up at ${whenText(b?.exhausted_at, now)}` : null;
  const outFirst = exhaustedAt != null && tout != null && tout >= capOut && !(tin != null && tin >= capIn);
  const beamIn = meter("Beam in", tin, capIn, tokenText, usedUp && !outFirst ? usedUp : "input tokens", exhaustedAt != null && !outFirst);
  const beamOut = meter("Beam out", tout, capOut, tokenText, usedUp && outFirst ? usedUp : "output tokens", exhaustedAt != null && outFirst);
  const limitsText = `Beam ${pos(lb.rpm, DEFAULTS.beamRpm)} rpm · Haiku ${pos(limits.claude_rpm_per_role, DEFAULTS.claudeRpm)} a minute per role`;
  const view: SpendView = { haiku, beamIn, beamOut, limits: limitsText };
  if (off) for (const m of [view.haiku, view.beamIn, view.beamOut]) m.tone = "off";
  return view;
}

function mixOf(raw: unknown): Mix | null {
  const m = obj(raw);
  const b = num(m.BUY), s = num(m.SELL), w = num(m.WAIT);
  if (b == null && s == null && w == null) return null;
  const n = (b ?? 0) + (s ?? 0) + (w ?? 0);
  if (!n) return null;
  const [buy, sell, wait] = shares([b, s, w]);
  return { buy, sell, wait, n };
}
const delta = (a: number, b: number) => `${a - b > 0 ? "+" : a - b < 0 ? "−" : "±"}${Math.abs(a - b)} pts`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayClock = (t: number) => { const d = new Date(t); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${clock(t)}`; };

function councilOf(raw: Record<string, any>): CouncilView {
  const c = obj(raw.council);
  const today = mixOf(c.today), before = mixOf(c.before_switch_7d);
  const sw = ms(c.switch_on_at);
  return {
    today, before,
    window: sw != null ? `7 days before the switch · ${dayClock(sw - 7 * 86_400_000)} – ${dayClock(sw)} UTC` : "7 days before now (ROUTER_DECISION has not turned on)",
    switchAt: sw != null ? whenText(c.switch_on_at, null) : null,
    change: today && before ? { buy: delta(today.buy, before.buy), sell: delta(today.sell, before.sell), wait: delta(today.wait, before.wait) } : null
  };
}

function switchesOf(raw: Record<string, any>): SwitchView[] {
  const sw = obj(raw.switches);
  const lastOn = ms(obj(raw.council).switch_on_at) != null ? whenText(obj(raw.council).switch_on_at, null) : null;
  return GROUPS.map((g) => {
    const on = sw[g.switchKey] === "on";
    return { key: g.switchKey, label: g.switchLabel, chip: { text: on ? "on" : "off", tone: on ? "ok" : "off" }, meta: g.key === "decision" && lastOn ? `last turned on ${lastOn}` : null };
  });
}

function breakerOf(raw: Record<string, any>, now: number | null, off: boolean): BreakerView & { open: boolean; untilMs: number | null } {
  const b = raw.breaker == null ? null : obj(raw.breaker);
  const until = b ? ms(b.until) : null;
  if (!b || until == null) return { open: false, untilMs: null, chip: off ? { text: "off", tone: "off" } : { text: "closed", tone: "ok" }, text: "Claude's breaker is closed." };
  const reason = (safe(b.reason) ?? "open").replace(/_/g, " ");
  const since = ms(b.since) != null ? `since ${whenText(b.since, now)}, ` : "";
  return { open: true, untilMs: until, chip: { text: "open", tone: "fault" }, text: `Claude's breaker: ${reason} · ${since}until ${whenText(b.until, now)}` };
}

const knownSwitches = (raw: Record<string, any>) => GROUPS.some((g) => obj(raw.switches)[g.switchKey] === "on" || obj(raw.switches)[g.switchKey] === "off");

/** The view of a body (also a payload that carries an error: whatever fields it still has). */
export function routerViewOf(body: unknown): { off: boolean; view: RouterView } {
  const raw = obj(body);
  const rule = ruleOf(raw);
  const now = ms(`${str(obj(raw.today).day) ?? ""}T12:00:00Z`);
  const sw = obj(raw.switches);
  const groupsRaw = obj(raw.groups);
  const groupDefs = GROUPS.map((g) => {
    const own = arr(groupsRaw[g.key]).map(str).filter((x): x is string => x != null);
    return { ...g, roles: own.length ? own : g.roles };
  });
  const groupOfRole = (role: string) => groupDefs.find((g) => g.roles.includes(role)) ?? null;
  const on = Object.fromEntries(GROUPS.map((g) => [g.key, sw[g.switchKey] === "on"])) as Record<GroupKey, boolean>;
  const off = !on.decision && !on.text;
  const switchAt = obj(raw.council).switch_on_at;

  // Rows by role and provider.
  const rows = new Map<string, Raw>();
  for (const x of arr(raw.by_role)) {
    const r = obj(x);
    const role = str(r.role);
    if (!role || !groupOfRole(role)) continue;
    const p = r.provider === "beam" || r.provider === "claude" || r.provider === "router" ? (r.provider as keyof Raw) : null;
    if (!p) continue;
    const cur = rows.get(role) ?? { ...NO_ROWS };
    if (!cur[p]) cur[p] = r;
    rows.set(role, cur);
  }
  const rbs = arr(raw.rollbacks).map((x) => rollbackOf(x, rule, now, groupOfRole(str(obj(x).role) ?? "")?.switchKey ?? null)).filter((x): x is RollbackView => x != null);
  const standing = rbs.filter((x) => !x.cleared);

  const roles: RoleView[] = [];
  for (const g of groupDefs) for (const role of g.roles) {
    const raws = rows.get(role) ?? NO_ROWS;
    const mine = rbs.filter((x) => x.role === role);
    if (raws === NO_ROWS && !mine.length) continue;
    const { routed, counts } = routedOf(raws);
    const pct = shares(PROVIDERS.map((p) => counts[p]));
    const stand = mine.filter((x) => !x.cleared).sort((a, z) => (z.atMs ?? 0) - (a.atMs ?? 0));
    const providers: ProviderRow[] = PROVIDERS.map((p, i) => {
      if (p === "workers_ai") {
        return { key: p, name: PROVIDER_NAME[p], calls: routed ? counts.workers_ai : null, share: routed ? `${pct[i]}%` : "—", validity: { text: "—", tone: "plain" }, fallbacks: "—", timeouts: { text: "—", tone: "plain" }, latency: "—", usd: "—", outPerCall: "—", derived: true, fellThrough: null };
      }
      const x = raws[p];
      const fired = stand.find((y) => y.provider === p);
      const calls = x ? num(x.calls) : null;
      const t = statTones(x ? num(x.validity_rate) : null, x ? num(x.timeouts) : null, calls, rule, { validity: fired?.conditions[0].fired, timeouts: fired?.conditions[1].fired });
      return {
        key: p, name: PROVIDER_NAME[p], calls, share: routed ? `${pct[i]}%` : "—", validity: t.validity, fallbacks: countText(x ? num(x.fallbacks) : null), timeouts: t.timeouts,
        latency: latencyText(x ? num(x.p50_latency_ms) : null, x ? num(x.p95_latency_ms) : null), usd: x ? usdText(num(x.usd)) : "—",
        outPerCall: countText(x ? num(x.output_per_call) : null), derived: false, fellThrough: x ? reasonsText(x.reasons) : null
      };
    });
    const tg = stand.map((x) => x.telegramMs).filter((x): x is number => x != null).sort((a, z) => z - a)[0];
    roles.push({
      role, group: g.key, groupWord: g.word,
      rollback: !on[g.key] ? { text: "off", tone: "off" } : stand.length ? (stand.length === 1 ? stand[0].chip : { text: `${stand.length} rolled back`, tone: "fault" }) : { text: "armed", tone: "ok" },
      flagged: on[g.key] && stand.length > 0,
      reasons: [...stand.map((x) => ({ text: x.text, tone: "fault" as Tone })), ...mine.filter((x) => x.cleared).map((x) => ({ text: x.text, tone: "plain" as Tone }))],
      since: stand.length ? stand[0].at : on[g.key] && g.key === "decision" && ms(switchAt) != null ? whenText(switchAt, now) : "—",
      telegram: tg != null ? `sent ${clock(tg)}` : null,
      stats: totalsOf([raws], rule).stats, shares: segs(counts), providers, rollbacks: mine
    });
  }

  const groups: GroupView[] = groupDefs.map((g) => {
    const t = totalsOf(g.roles.map((role) => rows.get(role)).filter((x): x is Raw => x != null), rule);
    return { key: g.key, name: g.name, on: on[g.key], roles: g.roles, ...t.stats, shares: segs(t.counts) };
  });
  const spend = spendOf(raw, now, off);
  const breaker = breakerOf(raw, now, off);
  const beamOutAt = off ? null : ms(obj(obj(raw.today).beam).exhausted_at);
  const haikuTone: Tone = off ? "off" : spend.haiku.tone;
  const chain = PROVIDERS.map((p, i): ChainStep => {
    const n = standing.filter((x) => x.provider === p).length;
    let state: Cell;
    if (off) state = p === "workers_ai" ? { text: "all calls", tone: "off" } : { text: "off", tone: "off" };
    else if (p === "beam") state = beamOutAt != null ? { text: `used up at ${clock(beamOutAt)}`, tone: "fault" } : n ? { text: `off for ${plural(n, "role")}`, tone: "late" } : { text: "first", tone: "ok" };
    else if (p === "claude") {
      state = haikuTone === "fault" ? { text: "at cap", tone: "fault" }
        : breaker.open && breaker.untilMs != null ? { text: `breaker · until ${clock(breaker.untilMs)}`, tone: "fault" }
          : n ? { text: `off for ${plural(n, "role")}`, tone: "late" }
            : beamOutAt != null ? { text: "taking Beam's calls", tone: "ok" }
              : haikuTone === "late" ? { text: "near cap", tone: "late" } : { text: "ok", tone: "ok" };
    } else state = haikuTone === "fault" || breaker.open ? { text: "taking Haiku's calls", tone: "ok" } : beamOutAt != null || standing.length ? { text: "ok", tone: "ok" } : { text: "standby", tone: "ok" };
    return { key: p, n: i + 1, name: PROVIDER_NAME[p], sub: PROVIDER_SUB[p], state };
  });
  const onCount = GROUPS.filter((g) => on[g.key]).length;
  const badge: Cell = off ? { text: "router off", tone: "off" }
    : standing.length ? { text: plural(standing.length, "rollback"), tone: "fault" }
      : breaker.open ? { text: "Haiku breaker open", tone: "fault" }
        : haikuTone === "fault" ? { text: "Haiku at cap", tone: "fault" }
          : beamOutAt != null ? { text: "Beam out of quota", tone: "late" }
            : haikuTone === "late" ? { text: "Haiku near cap", tone: "late" }
              : { text: `routing · ${onCount} of ${GROUPS.length} groups`, tone: "ok" };
  const days = Math.round(pos(raw.days, 1));
  const tm = obj(obj(raw.limits).timeouts_ms);
  return {
    off,
    view: {
      badge, chain, groups, spend, roles, council: councilOf(raw), breaker: { chip: breaker.chip, text: breaker.text },
      switches: switchesOf(raw), rearm: [...new Set(standing.map((x) => x.rearmSwitch).filter((x): x is string => x != null))],
      window: days === 1 ? "last 24 h" : `last ${days} days`, rule,
      timeouts: `Beam ${secText(pos(tm.beam, 20_000))}, Haiku ${secText(pos(tm.claude, 20_000))}`
    }
  };
}

/**
 * The card's state from the poll: the answer on screen (a 200 or the 404 of a route not served yet) and the poll's
 * error. A failed read with nothing on screen is "error"; old data under a failed read stays (the panel's stale tag says
 * so). A payload with its own `error` is "error" too, with the fields it still carries.
 */
export function routerStateOf({ answer, error }: { answer: RouterAnswer | null; error: string | null }): RouterState {
  if (answer == null) return error != null ? { kind: "error", error, view: null } : { kind: "no_data", reason: "empty" };
  if (answer.http === 404) return { kind: "no_data", reason: "not_served" };
  const raw = obj(answer.body);
  if (raw.status === "not_found") return { kind: "no_data", reason: "not_served" };
  const own = safe(raw.error);
  if (own && str(raw.version)) return { kind: "error", error: `${MODEL_ROUTER_ROUTE} ${own}`, view: knownSwitches(raw) ? routerViewOf(raw).view : null };
  if (!knownSwitches(raw)) return { kind: "no_data", reason: "empty" };
  const { off, view } = routerViewOf(raw);
  if (off) return { kind: "off", view };
  return arr(raw.by_role).some((r) => str(obj(r).role)) ? { kind: "ready", view } : { kind: "no_data", reason: "empty" };
}

/** The words of the no-data state: what is missing and what fills it (no number). */
export const NO_DATA_TEXT: Record<"not_served" | "empty", { title: string; when: string }> = {
  not_served: { title: "No router data yet", when: "The AI Worker does not serve GET /api/model-router yet. The card fills once it does." },
  empty: { title: "No routed calls yet", when: "Fills with the first call after ROUTER_DECISION or ROUTER_TEXT turns on." }
};
