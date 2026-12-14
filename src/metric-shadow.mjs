// Metric interpretations, not prose (owner 2026-11-14: "perbaikan Ai seharusnya tidak berprosa tapi justru membawa
// interpretasi metrics yang dia propose bukan narasi"). What is left here is LIVE: the metric opening of the agents the
// owner promoted (METRIC_LIVE_AGENTS, Order Blocks since 2026-11-19), its prompt, its menu and its check, and metricMenu,
// which every live opening's room-memo evidence key reads. The shadow arm that tested the format (runMetricShadow,
// runMetricRebuttals, their scoring and reads, METRIC_SHADOW / METRIC_REBUTTAL, D1 metric_shadow_outputs and
// metric_shadow_rebuttals) was removed on 2026-12-14 (owner 2026-12-13: "yg diterminate semua shadow yang menggunakan
// Ai Worker"); its tables are left, orphaned.
import { ROOM_STANCES } from "./agent-threads.mjs";
import { chatMessages } from "./model-text.mjs";

export const METRIC_SHADOW_VERSION = "cryptophys.metric-shadow.v1";
export const IMPLICATIONS = Object.freeze(["bullish", "bearish", "neutral"]);
const MAX_MENU = 40;
const MAX_METRICS = 6;

export const METRIC_OPENING_SCHEMA = Object.freeze({
  type: "object", additionalProperties: false,
  properties: {
    stance: { type: "string", enum: [...ROOM_STANCES] },
    confidence: { type: "number" },
    metrics: { type: "array", items: { type: "object", additionalProperties: false, properties: { id: { type: "string" }, value: { type: ["number", "string", "boolean", "null"] }, reading: { type: "string" }, implication: { type: "string", enum: [...IMPLICATIONS] }, weight: { type: "number" } }, required: ["id", "reading", "implication", "weight"] } },
    invalidation: { type: ["object", "null"], additionalProperties: false, properties: { metric_id: { type: "string" }, level: { type: ["number", "string", "null"] } } }
  },
  required: ["stance", "confidence", "metrics"]
});

const num = (x) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const isCandle = (c) => c && typeof c === "object" && ["o", "h", "l", "c"].every((k) => typeof c[k] === "number");

/** Pure: plain summaries of a candle series, as distances and ratios only: never a price level (rooms state none). */
export function candleSummary(prefix, candles) {
  const c = (candles || []).filter(isCandle);
  if (!c.length) return [];
  const last = c.at(-1), prev = c.at(-2), back4 = c.at(-5);
  const ranges = c.map((x) => x.h - x.l);
  const avg20 = ranges.slice(-20).reduce((s, x) => s + x, 0) / Math.min(20, ranges.length);
  const last20 = c.slice(-20), last8 = c.slice(-8);
  return [
    [`${prefix}.change_1`, prev ? num(last.c - prev.c) : null],
    [`${prefix}.change_4`, back4 ? num(last.c - back4.c) : null],
    [`${prefix}.range_last`, num(last.h - last.l)],
    [`${prefix}.range_avg_20`, num(avg20)],
    [`${prefix}.range_ratio`, avg20 > 0 ? num((last.h - last.l) / avg20) : null],
    [`${prefix}.below_high_20`, num(Math.max(...last20.map((x) => x.h)) - last.c)],
    [`${prefix}.above_low_20`, num(last.c - Math.min(...last20.map((x) => x.l)))],
    [`${prefix}.up_bars_of_8`, last8.filter((x) => x.c > x.o).length],
    [`${prefix}.body_ratio_last`, last.h > last.l ? num(Math.abs(last.c - last.o) / (last.h - last.l)) : null]
  ].filter(([, v]) => v !== null).map(([id, value]) => ({ id, value }));
}

/** Price-like numbers (3 to 5 digits) in text become "[level]"; a number of 1,000 or more is not kept as a value. */
export function noLevels(v) {
  if (typeof v === "number") return Math.abs(v) >= 1000 ? null : v;
  if (typeof v === "string") return v.replace(/\$?\b(?:\d{1,2},\d{3}|\d{3,5})(?:\.\d+)?\b/g, "[level]");
  return v;
}

/**
 * Pure: the menu of metrics an agent's own data holds: text statements as L1..Ln, primitive fields by their path,
 * candle series by their summaries. At most 40 entries; the same data always gives the same menu.
 */
export function metricMenu(data) {
  const menu = [];
  const walk = (v, path) => {
    if (menu.length >= MAX_MENU) return;
    if (Array.isArray(v)) {
      if (v.length && v.every(isCandle)) { menu.push(...candleSummary(path || "bars", v)); return; }
      if (v.every((x) => typeof x === "string")) { v.forEach((text, i) => menu.push({ id: path === "reading" || !path ? `L${i + 1}` : `${path}.L${i + 1}`, value: text.slice(0, 160) })); return; }
      if (v.every((x) => typeof x === "number")) { menu.push({ id: `${path}.last`, value: num(v.at(-1)) }); return; }
      return;
    }
    if (v && typeof v === "object") { for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k); return; }
    if (["number", "boolean"].includes(typeof v) || (typeof v === "string" && v.length <= 80)) menu.push({ id: path, value: typeof v === "number" ? num(v) : v });
  };
  walk(data, "");
  return menu.slice(0, MAX_MENU).map((m) => ({ id: m.id, value: noLevels(m.value) }));
}

/** Pure: the answer checked against the agent's menu: valid, how many metrics it cited, how many are on the menu. */
export function checkMetricAnswer(o, menu) {
  const ids = new Set((menu || []).map((m) => m.id));
  const metrics = (Array.isArray(o?.metrics) ? o.metrics.slice(0, MAX_METRICS) : []).map((m) => (m && typeof m === "object" ? { ...m, value: noLevels(m.value), reading: typeof m.reading === "string" ? noLevels(m.reading) : m.reading } : m));
  const valid = ROOM_STANCES.includes(o?.stance) && typeof o?.confidence === "number" && o.confidence >= 0 && o.confidence <= 1 && metrics.length > 0
    && metrics.every((m) => typeof m?.id === "string" && typeof m?.reading === "string" && m.reading.length <= 60 && IMPLICATIONS.includes(m?.implication) && typeof m?.weight === "number");
  const grounded = metrics.filter((m) => ids.has(m?.id)).length;
  return { valid, cited: metrics.length, grounded, metrics };
}

/**
 * The agents whose LIVE 15m War Room opening is the metric format (promoted by the owner, 2026-11-19: "Promosi Order
 * Blocks sekarang"). Order Blocks was the one agent better than its prose control in both slices: discovery 36 vs 20
 * (sign test p 0.022) and holdout 24 vs 16, though its discovery slice had 175 of the 200 bars the rule asks for. The
 * prompt is the one tested in shadow (metricMessages); the answer becomes a room opening by metricToOpening.
 * METRIC_LIVE "off" puts every agent back on the prose opening at once; a comma list of agent ids replaces the set.
 */
export const METRIC_LIVE_AGENTS = Object.freeze(["order_blocks"]);
export function metricLiveAgents(env) {
  const v = String(env?.METRIC_LIVE ?? "").trim().toLowerCase();
  if (v === "off") return [];
  // An explicit comma list replaces the promoted set (tests, or a step the owner takes by config).
  if (v && v !== "on") return v.split(",").map((x) => x.trim()).filter((x) => /^[a-z0-9_]+$/.test(x));
  return [...METRIC_LIVE_AGENTS];
}

const plainReading = (r) => String(r ?? "").replace(/_+/g, " ").replace(/([a-z])\.(?=[a-z])/gi, "$1 ").replace(/=/g, " at ").replace(/[<>]/g, (c) => (c === "<" ? " below " : " above ")).replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Pure: a metric answer ({ stance, confidence, metrics: [{ id, reading, implication, weight }] }) turned, in place,
 * into a War Room opening: the agent, its bias from the weighted implications, a plain claim built from the readings
 * (no ids, so it reads as language), and one plain line per metric. The metric table itself is kept as metric_table.
 * Idempotent: an answer already turned is checked again as it is. Returns { valid, errors }.
 */
export function metricToOpening(o, agent, menu) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return { valid: false, errors: ["not_an_object"] };
  if (Array.isArray(o.metric_table) && typeof o.claim === "string") return { valid: true, errors: [] };
  const check = checkMetricAnswer(o, menu);
  if (!check.valid) return { valid: false, errors: ["metric_answer_invalid"] };
  const score = check.metrics.reduce((sum, m) => sum + (m.implication === "bullish" ? 1 : m.implication === "bearish" ? -1 : 0) * (Number(m.weight) || 0), 0);
  const lines = check.metrics.map((m) => `${plainReading(m.reading)}, ${m.implication}`.slice(0, 80)).filter((t) => t.length > 2);
  o.agent = agent;
  o.bias = score > 0.1 ? "BULLISH" : score < -0.1 ? "BEARISH" : "NEUTRAL";
  o.claim = `My readings: ${lines.join("; ")}.`.slice(0, 400);
  o.metric_table = check.metrics.map((m) => ({ id: m.id, value: m.value ?? null, reading: m.reading, implication: m.implication, weight: m.weight }));
  o.metrics = lines;
  return { valid: true, errors: [] };
}

/** The shadow prompt: the agent's role line and data, its metric menu, and the answer form (no prose). */
export function metricMessages(roleLine, data, menu) {
  return chatMessages([
    [
      roleLine,
      "Answer with metric readings only, never sentences. Cite only metric ids from the METRIC MENU; a metric not on the menu is not in your data. Never give a price level.",
      "Each metric: its id, its value, a short reading label (for example above_upper_band, divergence_bear, z_gt_2, rising_3_bars; at most 60 characters), its implication (bullish, bearish or neutral) and its weight (0 to 1, the weights of your metrics summing to about 1).",
      `Give 1 to ${MAX_METRICS} metrics, your stance (${ROOM_STANCES.join(", ")}) and confidence (0 to 1), and optionally the metric whose change would invalidate your view.`,
      'Required JSON: {"stance":"BUY|SELL|HOLD|WAIT|CLOSE","confidence":0..1,"metrics":[{"id":"<menu id>","value":<value>,"reading":"<label>","implication":"bullish|bearish|neutral","weight":0..1}],"invalidation":{"metric_id":"<menu id>","level":<value>}}'
    ].join("\n"),
    // Static instructions first, the bar's evidence last (prefix caching, the proposal's point 5).
    `METRIC MENU:\n${JSON.stringify(menu)}`,
    `YOUR DATA:\n${JSON.stringify(data)}`
  ]);
}
