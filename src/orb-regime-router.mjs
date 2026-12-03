// RFC2c follow-up (owner #798 directive, issuecomment-7354114466, Layer 2: "Dynamic Regime & Playbook Router"; the owner chose a
// follow-up PR to #818): ORB_REGIME_ROUTER_MODE (off | record | on, default "record"; FS1 group plans, not an era switch).
//
// The regime, from fields the decision already has (no new feed):
//   defensive          the 1H and the 15m HUD both read chaotic (kinetic_engine.is_chaos, as riskChecks counts it);
//   rotation           the open session's opening range is wider than ORB_ROUTER.rotation_atr x ATR(1H), or the 1H regime
//                      ranges (market-regime.mjs "<vol>-ranging", htf-cells isRanging);
//   compression_trend  the range is narrower than ORB_ROUTER.compression_atr x ATR(1H) and the 1H regime trends;
//   neutral            otherwise, or outside a London / New York window, or before the range is formed.
// The width is sessionRangeReading's range.width_atr (src/opening-range.mjs, the first three closed 15m bars of the
// session, in the strategy's 1H ATR), computed here whatever orb_breakout's own switch says.
//
// "on" (decision-side only; no Omega, EA or sizing change): in rotation and defensive, a BUY or SELL at market becomes a
// limit at the same prices (Omega rests it at the zone's edge, EZ1b): no breakout chasing in a wide or ranging session, no
// market entry in a dual-chaotic one. compression_trend and neutral change nothing. The directive's 0.5x risk in defensive
// is recorded (risk_scale_would) and never applied: sizing is Omega's and the EA's, outside this PR.
// "record" stores the regime and what "on" would do in decision.execution_gating.orb_regime (price-free); the stance, the
// trade, the EA signal and Omega are byte-equal to "off". "off" computes nothing. Pure.
import { sessionRangeReading } from "./opening-range.mjs";

export const ORB_ROUTER = Object.freeze({ compression_atr: 1.2, rotation_atr: 2.0, defensive_risk_scale: 0.5 });
export const ORB_REGIMES = Object.freeze(["compression_trend", "rotation", "defensive", "neutral"]);
/** ORB_REGIME_ROUTER_MODE: "record" unless set to "off" or "on". */
export const orbRegimeRouterMode = (env) => { const v = String(env?.ORB_REGIME_ROUTER_MODE ?? "record").trim().toLowerCase(); return v === "off" || v === "on" ? v : "record"; };

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const chaotic = (snap) => snap?.huds?.kinetic_engine?.fields?.is_chaos === true;

/**
 * Pure: the session's regime. { regime, width_atr, session, range_status, h1_regime, chaos: { h1, m15 }, why }.
 * `inputs`: the decision's inputs (m15Bars, h1Snapshot, m15Snapshot, calendar); `atrH1`: the strategy's 1H ATR;
 * `h1Regime`: the 1H regime label at the close (loaded.regime).
 */
export function orbRegimeOf({ inputs = {}, atrH1 = null, h1Regime = null } = {}) {
  const chaos = { h1: chaotic(inputs?.h1Snapshot), m15: chaotic(inputs?.m15Snapshot) };
  let reading = null;
  try { reading = sessionRangeReading(inputs?.m15Bars ?? [], { atr: atrH1, events: inputs?.calendar?.events ?? [] }); } catch { reading = null; }
  const width = isNum(reading?.range?.width_atr) ? reading.range.width_atr : null;
  const label = typeof h1Regime === "string" ? h1Regime : null;
  const ranging = Boolean(label && label.endsWith("-ranging")), trending = Boolean(label && label.endsWith("-trending"));
  const base = { width_atr: width, session: reading?.session ?? null, range_status: reading?.range?.status ?? null, h1_regime: label, chaos };
  if (chaos.h1 && chaos.m15) return { ...base, regime: "defensive", why: "the 1H and the 15m both read chaotic" };
  if (width != null && width > ORB_ROUTER.rotation_atr) return { ...base, regime: "rotation", why: `the opening range is ${width} ATR(1H) wide, above ${ORB_ROUTER.rotation_atr}` };
  if (ranging) return { ...base, regime: "rotation", why: "the 1H regime ranges" };
  if (width != null && width < ORB_ROUTER.compression_atr && trending) return { ...base, regime: "compression_trend", why: `the opening range is ${width} ATR(1H) wide, under ${ORB_ROUTER.compression_atr}, and the 1H regime trends` };
  return { ...base, regime: "neutral", why: width == null ? "no formed opening range in an open session window" : "neither a compressed trend nor a wide or ranging session" };
}

/**
 * Pure: the router's record for a decision and, under "on", its trade. { stamp, trade }: stamp null under "off"; the
 * trade the record's own unless "on" turns a market entry into a limit (rotation, defensive).
 */
export function orbRegimeStamp(record, { env, inputs = {}, atrH1 = null, h1Regime = null } = {}) {
  const mode = orbRegimeRouterMode(env);
  if (mode === "off") return { stamp: null, trade: record?.trade ?? null };
  const r = orbRegimeOf({ inputs, atrH1, h1Regime });
  const t = record?.trade ?? null;
  const market = Boolean(t && (t.side === "BUY" || t.side === "SELL") && t.action === "ENTER_MARKET");
  const limits = (r.regime === "rotation" || r.regime === "defensive") && market;
  const stamp = { mode, ...r, would: limits ? "ENTER_LIMIT" : null, risk_scale_would: r.regime === "defensive" ? ORB_ROUTER.defensive_risk_scale : 1 };
  const trade = mode === "on" && limits ? { ...t, action: "ENTER_LIMIT", trigger_required: false, orb_regime: r.regime } : t;
  return { stamp, trade };
}
