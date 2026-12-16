// FS1, one owner control surface for every feature switch (owner 2026-11-25, relayed by the orchestrator: "supaya bisa
// dikontrol perlu panel khusus pengaturan on off untuk semua fitur ini"). Pure: the registry of the switches the owner's
// panel shows, how each reads its raw value (the same rule as the switch's own accessor in the code), and how an owner
// override becomes the env value the code reads. No I/O here: the store, the env copy, the GET payload and the owner's
// POST are in src/feature-switch-store.mjs.
//
// Two kinds of row ("write"):
//   "feature-switch"   an AI Worker variable (wrangler.jsonc vars). The owner's override lives in KV
//                      FEATURE_SWITCH_OVERRIDE_KEY (SIGNAL_CACHE) as { KEY: { value, actor, at } }, `value` in the env form
//                      (exactly what wrangler.jsonc would hold, e.g. ZONE_AIM_OFF "tp,stop"). Resolution: the override,
//                      then the env (wrangler) value, then the code default; applied once per run onto a copy of env.
//   "omega-settings"   one of the owner's Omega settings (D1 omega_settings, src/omega-engine.mjs settingsFrom). FS1 does
//                      not store these: a POST goes through the Omega settings page's own write path (writeSettings).
//
// AGENT_VETO_RULE (SV1b) is a "feature-switch" row whose override is the owner's force (src/agent-veto.mjs): it is not
// copied onto env; resolveAgentVetoRule reads it before the automatic revert and the env value, as the force did.
// ROOM_BREAKOUT_WAIVE (RM1b, src/room-waive.mjs) is an ordinary env row with its own automatic revert (`hold`): the
// override is copied onto env as any other, and the copy names the keys it overrode (FEATURE_SWITCH_OVERRIDDEN), so the
// order owner override > auto-revert > env is decided from the resolved env alone.

import { parseAlIntegration, formatAlIntegration, alIntegrationEffective, alIntegrationEffectiveValue, AL_INTEGRATION_SURFACES, AL_INTEGRATION_MODES } from "./al-integration.mjs";
import { PM_LINE_IDS } from "./pm-line-breaker.mjs";
import { STRATEGY_VETO_IDS } from "./strategy-engine.mjs";

export const FEATURE_SWITCHES_VERSION = "cryptophys.feature-switches.v1";
/** The owner's overrides: { KEY: { value, actor, at } } (actor a role word). Written only by the AI Worker's owner POST. */
export const FEATURE_SWITCH_OVERRIDE_KEY = "feature-switch:override:v1";
/** The one-time move of SV1b's agent-veto:owner:v1 into the override store: written once the move ran. */
export const FEATURE_SWITCH_VETO_MIGRATION_KEY = "feature-switch:migrated:agent-veto-owner:v1";
/** A run's env copy is re-read from KV at most this often per isolate (KV itself takes up to about a minute to spread). */
export const FEATURE_SWITCH_MEMO_MS = 30_000;
/**
 * RM1b: the keys whose value on a resolved env copy is the owner's override (an enumerable symbol, so it rides along when
 * a run spreads the copy into its own; never in JSON). A switch with an automatic revert (ROOM_BREAKOUT_WAIVE) reads it
 * for the order owner override > auto-revert > env without reading the store a second time.
 */
export const FEATURE_SWITCH_OVERRIDDEN = Symbol.for("cryptophys.feature-switches.overridden");
/** Pure: the keys the owner's override set on this env copy ([] for env itself or a copy without one). */
export function overriddenKeys(env) {
  const v = env && typeof env === "object" ? env[FEATURE_SWITCH_OVERRIDDEN] : null;
  return Array.isArray(v) ? v : [];
}

export const FEATURE_SWITCH_GROUPS = Object.freeze([
  Object.freeze({ id: "zones", label: "Demand and supply zones" }),
  Object.freeze({ id: "plans", label: "Plans, entries and targets" }),
  Object.freeze({ id: "agents", label: "Strategy agents and councils" }),
  Object.freeze({ id: "modes", label: "Trading-mode evidence" }),
  Object.freeze({ id: "lens", label: "Liquidity lens and calendar" }),
  Object.freeze({ id: "knowledge", label: "Knowledge and shadow arms" }),
  Object.freeze({ id: "omega", label: "Omega engine (owner settings)" })
]);

const s = (v) => String(v ?? "").trim().toLowerCase();
/** Pure: a raw value that is set (unset, null and undefined read as the code default). */
export const isSet = (raw) => raw !== undefined && raw !== null;

// Readers: each mirrors its switch's accessor in the code (test/feature-switches.test.mjs pins every one against it).
const onUnlessOff = (raw) => (s(raw) === "off" ? "off" : "on");
const offUnlessOn = (raw) => (s(raw) === "on" ? "on" : "off");
const ZONE_AIM_TOKENS = Object.freeze(["tp", "stop", "factor"]);
const ZONE_SOURCES = Object.freeze(["prophet_zone", "prophet_best", "whale", "gabfx", "gmi_flag", "gmi_ob"]);
const CHANGE_TOKENS = Object.freeze(["conf", "tpw", "limit", "skip", "stance"]);
// PR-RFC3: the strategy agents the owner may set live, src/strategy-agents.mjs AGENT_IDS without the default agent
// (zone_pullback is always live), in its order. A literal, not an import: strategy-agents.mjs imports fresh-pattern.mjs,
// which imports this file (test/rfc3-agent-pruning.test.mjs pins the list against AGENT_IDS).
const LIVE_AGENT_TOKENS = Object.freeze(["sweep_reversal", "breakout_retest", "range_fade", "pattern_peaks", "pattern_lines", "pattern_curve", "pattern_bars", "pattern_pole", "pattern_gaps", "pattern_legs", "pattern_event", "pattern_inside", "orb_breakout", "amd_distribution", "amd_distribution_15r", "ict_sweep_mss"]);
const tokensGiven = (raw) => new Set(String(raw ?? "").split(/[\s,]+/).map((t) => t.trim().toLowerCase()).filter(Boolean));

/**
 * PR-G2.1 (Gating phase 2): the number row. `values: { type: "number", min, max, step, unit }` becomes the list of the
 * values the owner may set, as text ("30", "45", ... "240"), so the panel offers them like any other list, and the row
 * keeps `number` ({ min, max, step, unit }) for a control that wants a slider. The env form is the number as text.
 */
const numberSteps = ({ min, max, step }) => Array.from({ length: Math.floor((max - min) / step + 1e-9) + 1 }, (_, i) => String(Math.round((min + i * step) * 1e6) / 1e6));
/** Pure: a number from a raw value: a set, non-empty, finite number (at least 0), else `fallback` (src/ea-signal.mjs blackoutMinutesOf's rule). */
const minutesOf = (raw, fallback) => { const t = raw == null ? "" : String(raw).trim(); const n = t === "" ? NaN : Number(t); return Number.isFinite(n) ? Math.max(0, n) : fallback; };

/** Pure (PR-G2.4): a bar value inside its bounds and on its steps, as text, else `fallback` (src/htf-cells.mjs cellBarValueOf's rule). */
const barOf = (raw, { min, max, step }, fallback) => {
  const t = raw == null ? "" : String(raw).trim();
  const n = t === "" ? NaN : Number(t);
  if (!Number.isFinite(n) || n < min - 1e-9 || n > max + 1e-9) return fallback;
  const k = (n - min) / step;
  return Math.abs(k - Math.round(k)) < 1e-6 ? String(Math.round(n * 1e6) / 1e6) : fallback;
};

// AL_INTEGRATION lists no values (every combination was 3^N, about 143 KB in the payload at seven surfaces): a write is
// checked by `accepts` (alIntegrationAccepts), so every canonical combination stays writable, and the Nexus rack offers
// every surface × mode for a row that lists none (#989).
/** Pure: is `v` an AL_INTEGRATION value the panel may set: "off" or a canonical list (parsed and re-formatted, unchanged)? */
export function alIntegrationAccepts(v) {
  if (typeof v !== "string") return false;
  if (v === "off") return true;
  const parts = v.split(",");
  if (parts.some((p) => { const [k, m, ...rest] = p.split("="); return rest.length || !AL_INTEGRATION_SURFACES.includes(k) || !AL_INTEGRATION_MODES.includes(m) || m === "off"; })) return false;
  return formatAlIntegration(parseAlIntegration(v)) === v;
}

const entry = (e) => Object.freeze({
  era_switch: false, restarts_mode_evidence: false, emergency_stop: false, read_only: false, worker: "ai", write: "feature-switch", resolve: "env", config_only: [], hold: null, hold_value: "off", zone_hold: null, amd_metrics: null, number: null,
  ...e,
  ...(e.values?.type === "number" ? { number: Object.freeze({ min: e.values.min, max: e.values.max, step: e.values.step, unit: e.values.unit ?? null }) } : {}),
  values: Array.isArray(e.values) ? Object.freeze([...e.values]) : e.values?.type === "number" ? Object.freeze(numberSteps(e.values)) : Object.freeze({ type: "tokens", tokens: Object.freeze([...e.values.tokens]) })
});

/**
 * The registry, one entry per switch. Internal fields (not in the GET payload): `read` (raw value → panel value, the
 * accessor's rule), `toEnv` (panel value → the env form; the identity when absent), `config_only` (values the code reads
 * but the panel never sets), `resolve` ("env": copied onto the run's env; "agent-veto": the owner's force of SV1b;
 * "omega-settings": D1 omega_settings), `hold` ("room-waive": an env row with its own automatic revert, RM1b; "fresh-pattern": FP1's; null), `hold_value`
 * (the value the row reads while its revert holds: "off", FP1's "record").
 */
export const FEATURE_SWITCHES = Object.freeze([
  // ---- Demand and supply zones (Z0, Z2, Z2b; src/zone-types.mjs)
  entry({
    key: "ZONE_PRIORITY", label: "Zone priority", group: "zones", emergency_stop: true, restarts_mode_evidence: true,
    description: "Z2: the guardrails' zone_ahead check and the zone aims, all under this switch; off behaves as before Z2 (no zone rule anywhere).",
    values: ["on", "off"], default_value: "off", config_value: "on", read: offUnlessOn
  }),
  entry({
    key: "ZONE_AHEAD_MODE", label: "Zone-ahead check", group: "zones", restarts_mode_evidence: true, zone_hold: "zone_ahead",
    description: "Z2: no trade into a decisive opposing zone inside max(1R, 0.75 ATR(1H)); trend exempts a with-trend plan, all exempts none (owner-set only, one warning line per decision). record and off are config-only.",
    values: ["trend", "all"], config_only: ["record", "off"], default_value: "trend", config_value: null,
    read: (raw) => { const v = s(isSet(raw) ? raw : "trend"); return ["trend", "all", "record", "off"].includes(v) ? v : "trend"; }
  }),
  entry({
    // PR-RFC2b-SMC (the 2026-12-02 16:45Z incident; src/smc-zone-ahead.mjs smcZoneAheadMode). Its own check, never held by
    // the zone-priority breaker (not in ZONE_HOLDABLE), and no rule_version token: the breaker's holds are untouched.
    key: "SMC_ZONE_AHEAD_MODE", label: "SMC order-block zone-ahead", group: "zones",
    description: "PR-RFC2b-SMC: the active SMC Demand and Supply order blocks (the Structure view's analysis of the 15m, 1H, 4H and daily bars), quality-weighted by mitigation, tier and buy/sell volume dominance. on: no trade right in front of a strong opposing OB inside max(1R, 0.75 ATR(1H)) (no trend exemption; the smc_zone_ahead check and the trade itself), and the OBs join the key levels in the order block family. record writes what it would decide on each decision (decision.smc_zone_ahead) with the key levels, stance, trade, EA signal and Omega as off. off computes nothing. Never an entry level.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  entry({
    key: "KEY_LEVEL_ZONE_TYPES", label: "Typed key-level zones", group: "zones", emergency_stop: true, restarts_mode_evidence: true,
    description: "Z0: demand/supply type, strength and freshness on the Key Level Agent's zones; off removes every typed field, and every zone rule then behaves as before.",
    values: ["on", "off"], default_value: "on", config_value: null, read: onUnlessOff
  }),
  entry({
    key: "ZONE_AIM_OFF", label: "Zone aims", group: "zones", restarts_mode_evidence: true, zone_hold: "aim",
    description: "Z2b: the execution plans aimed by zone type; the tokens listed are the rules ON (tp: TP2 at the next decisive opposing zone; stop: the stop past a decisive opposing zone; factor: pickStrategy's zone factor). Note: stop on with tp off, the reward gate holds stop_skip back more often (the stop widens, the target stays); ZONE_AIM_TP only matters while tp is on.",
    values: { tokens: ZONE_AIM_TOKENS }, default_value: [...ZONE_AIM_TOKENS], config_value: [],
    // The env holds the rules left OFF; the panel shows the rules ON.
    read: (raw) => { const off = tokensGiven(raw); return ZONE_AIM_TOKENS.filter((t) => !off.has(t)); },
    toEnv: (on) => ZONE_AIM_TOKENS.filter((t) => !on.includes(t)).join(",")
  }),
  entry({
    key: "ZONE_SOURCES_OFF", label: "Zone typing sources", group: "zones", restarts_mode_evidence: true,
    description: "Z1a/Z1b: the evidence sources the zone typing reads; the tokens listed are the sources ON (prophet_zone, prophet_best, whale, gabfx, gmi_flag, gmi_ob). Taking gmi_ob off restores Z1a's typing (gmi_flag back on the 15m); taking prophet_zone off too restores Z0's. Not set in the config: every source on.",
    values: { tokens: ZONE_SOURCES }, default_value: [...ZONE_SOURCES], config_value: null,
    // The env holds the sources left OFF (src/zone-types.mjs zoneSourcesOffMode); the panel shows the sources ON.
    read: (raw) => { const off = tokensGiven(raw); return ZONE_SOURCES.filter((t) => !off.has(t)); },
    toEnv: (on) => ZONE_SOURCES.filter((t) => !on.includes(t)).join(",")
  }),
  entry({
    key: "ZONE_AIM_TP", label: "Zone aim: TP1", group: "zones", restarts_mode_evidence: true,
    description: "Z2b: label keeps TP1's price (its words only); qualified moves TP1 to a nearer decisive opposing qualified zone at or beyond ZONE_NEED, owner-set only and only after the owner's TP1-KZ amendment (tp1_kz@2). Matters only while the tp aim is on.",
    values: ["label", "qualified"], default_value: "label", config_value: null, read: (raw) => (s(raw) === "qualified" ? "qualified" : "label")
  }),
  entry({
    key: "ZONE_READINGS", label: "Zone readings and breaker", group: "zones",
    description: "Z5: the zone readings, the counterfactual tables (zone_blocked_setups, zone_rule_arms) and the decision-side zone breaker, which holds Z2/Z2b's rules back by itself when their own record turns against them; off writes nothing, the breaker is idle and GET /api/zones answers 404.",
    values: ["on", "off"], default_value: "on", config_value: null, read: onUnlessOff
  }),
  entry({
    // Z6 (owner 2026-11-26: "Langsung signal + zone_sd"; src/zone-types.mjs sdLevels): not an era switch (Omega's
    // zone_sd is); no decision, plan or guardrail reads the box levels, so no mode-evidence restart.
    key: "SD_LEVELS", label: "Supply/demand boxes as key levels (Z6)", group: "zones",
    description: "Z6: the supply and demand boxes as their own key levels beside the 12 clusters (each box one zone, a window and a cap per timeframe, at most 8); record writes them in the decision only, signal also sends the medium-or-stronger ones in key_levels with a /sd token (Omega reads them only while its zone_sd is on); off computes nothing.",
    values: ["off", "record", "signal"], default_value: "off", config_value: "signal",
    read: (raw) => { const v = s(raw); return v === "record" || v === "signal" ? v : "off"; }
  }),
  // ---- Plans, entries and targets (src/strategy-engine.mjs, src/grid-adapt.mjs, src/chart-patterns.mjs)
  entry({
    key: "ENTRY_ZONE_MODE", label: "Entry zone", group: "plans",
    description: "EZ1: the band beside the plan's entry where Omega may rest its limit; edge also uses the zone's near edge when the plan's level is out of the placement band, on is EZ1 alone, off sends no zone.",
    values: ["edge", "on", "off"], default_value: "edge", config_value: null, read: (raw) => { const v = s(isSet(raw) ? raw : "edge"); return v === "off" ? "off" : v === "on" ? "on" : "edge"; }
  }),
  entry({
    key: "TP1_KEY_ZONE_MODE", label: "TP1 at the nearest key zone", group: "plans", restarts_mode_evidence: true,
    description: "TP1-KZ: TP1 at the nearest key zone at least 1R away; off restores the earlier targets and gates.",
    values: ["on", "off"], default_value: "on", config_value: null, read: onUnlessOff
  }),
  entry({
    key: "CHART_PATTERNS_MODE", label: "Chart patterns", group: "plans",
    description: "The chart patterns in the strategy, the patterns view and the public patterns page; off leaves them out.",
    values: ["on", "off"], default_value: "on", config_value: null, read: onUnlessOff
  }),
  entry({
    // Owner 2026-12-02, relayed by the orchestrator: "nyalakan harmonic pattern mode". The rule is harmonicPatternsMode's
    // (src/harmonic-patterns.mjs), written here so this pure registry loads no detector; test HPM-2 pins the two equal.
    key: "HARMONIC_PATTERNS_MODE", label: "Harmonic patterns", group: "plans",
    description: "xauusd#710: the XABCD harmonic patterns (Gartley, Bat, Butterfly, Crab, Deep Crab, Cypher, Shark) on the feed's closed bars, display only: record and on serve the read-only /api/harmonics view (the Harmonics page) and the harmonic_patterns section of /api/chart-patterns (the Chart patterns overlay); off computes nothing. Never read by the Decision Engine or Omega.",
    values: ["on", "record", "off"], default_value: "off", config_value: "on", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  entry({
    // PR-RFC2b (xauusd#798 Addendum, owner-ratified; src/harmonic-prz-levels.mjs harmonicPrzLevelMode).
    key: "HARMONIC_PRZ_LEVEL_MODE", label: "Harmonic PRZ as key levels", group: "plans",
    description: "xauusd#798 PR-RFC2b: the 1H, 4H and daily harmonic PRZ (geometry >= 0.70, no disjoint projections, width <= 1.2 ATR) in the Key Level Agent at weight 0.6 (projection family): PRZ_PROJECTED a target waypoint and a Caution against the side trading into it within 0.75 ATR; D_IN_PRZ and REVERSAL_CONFIRMED a key level only with GMI absorption, a lens B sweep or a 15m CHoCH+ on its side; INVALIDATED and EXPIRED never. record writes what would change on each decision (decision.harmonic_prz) with the key levels, stance, trade, EA signal and Omega as off; on applies it; off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  // PR-H2 (owner 2026-12-03: "ya", then "jadikan live dan shadow"; src/harmonic-nav.mjs). The rule is harmonicNavMode's,
  // written here so this pure registry loads no detector; test HN-FS pins the two equal. Not an era switch (ERA_SWITCHES
  // are the Omega settings only) and no mode-evidence restart (the rule version does not read it), as HARMONIC_PRZ_LEVEL_MODE
  // and ICT_SETUP_MODE: it changes the AI Worker's cautions, council evidence and key levels, never Omega or the EA signal.
  entry({
    key: "HARMONIC_NAV_MODE", label: "Harmonic navigator", group: "plans",
    description: "PR-H2: the 1H, 4H and daily harmonic patterns that pass the HARMONIC_PRZ gate, read per side of each 15m decision: with (a confirmed reversal in the side's direction, not yet at T2), against (a live reversal zone ahead nearer than the R the side needs) or none. on informs and never blocks: one caution on an against side, one support line for the council on a with side, and the with pattern's T1/T2 as harmonic key levels (target candidates); no stop is moved. record stamps decision.harmonic_nav and what on would decide, with everything else as off. Both record and on keep the other arm as a shadow, scored by the ledger step. off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  // PR-H5 (owner 2026-12-04: "jadikan harmonic 1m PRZ sebagai inputan council untuk menentukan entry key level dan TP,
  // termasuk reversal"; src/harmonic-1m-prz.mjs). The rule is harmonic1mPrzMode's, written here so this pure registry loads
  // no detector; test H5-FS pins the two equal. Not an era switch and no mode-evidence restart, as HARMONIC_NAV_MODE: it
  // changes the AI Worker's key levels, cautions and council evidence, never Omega or the EA signal.
  entry({
    key: "HARMONIC_1M_PRZ_MODE", label: "Harmonic 1m PRZ", group: "plans",
    description: "PR-H5: the 1m harmonic patterns (the feed's closed 1m bars, the Harmonics page's 240-bar window) that pass the gate (geometry >= 0.70, no disjoint projections, width <= 1.2 in the 1m ATR), with D formed at most 15 closed 1m bars ago; INVALIDATED and EXPIRED never count, and a stale or failed 1m chart gives nothing. on: a D_IN_PRZ or confirmed reversal with GMI absorption, a lens B sweep or a 15m CHoCH+ on its side adds its PRZ low, mid and high as key levels (weight 0.6 x the 1m weight 0.5), a confirmed reversal adds its T1/T2 as target candidates, and per side one support line (a confirmed 1m reversal with it) or one caution (a live 1m PRZ against it, nearer than the R it needs) for the council; it informs and never blocks, and no stop is moved. record stamps decision.harmonic_1m and what on would change, with everything else as off; both keep the other arm as a shadow, scored by the ledger step. off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  // SW3 step 2 (owner 2026-12-06: "apakah sudah mengutamakan konjungsi?", "kerjakan sekarang";
  // docs/RFC_SW3_TECHNICAL_CONFLUENCE.md, src/technical-confluence.mjs). The rule is techConfluenceMode's, written here so
  // this pure registry loads nothing; test TC-FS pins the two equal. Not an era switch (no ENGINE_CODE module reads it);
  // "on" moves the Technical card's lean and so every mode's quorum: it restarts the mode evidence ("+tech_confluence@v1").
  entry({
    key: "TECH_CONFLUENCE_MODE", label: "Technical confluence", group: "plans", restarts_mode_evidence: true,
    description: "SW3: where the Technical card's anchored parts meet (zones & key levels, harmonic PRZs, pattern levels, structure breaks, the reclaimed sweep, the session's opening range) within 0.25 x ATR(1H), the cluster in play (around the price or within 1 x ATR(1H)) scales the Technical card's directional score: each independent part agreeing beyond the first x1.25 (capped x1.5) with the score, /0.75 (floored x0.5) against it; the card's weight never moves. An object that votes via Strategy agents never counts here. record stamps decision.technical_confluence (price-free) and the card's confluence, with the score as off; on applies the multiplier. off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  // SW3 consumer 3b-0 (owner 2026-12-06: "aturan confidence drop perlu diadjust dengan adanya technical confluence juga
  // seharusnya tidak hanya memperhatikan momentum"; src/tc-conf-drop.mjs). The rule is tcConfDropMode's, written here so this
  // pure registry loads nothing; test TCD-FS pins the two equal. The decision stamp is the only reader of the env (Omega, the
  // entry council and the Position Manager read the stamp), and every decision run resolves FS1 first, so an override here
  // reaches all four consumers. Not an era switch and no mode-evidence restart: it never moves the quorum.
  entry({
    key: "TC_CONF_DROP_MODE", list: { var: "SW3_CONSUMERS", name: "conf_drop" }, label: "Confidence drop and the technical confluence", group: "plans",
    description: "SW3 3b-0: an agent's confidence drop at a Technical confluence in play with the side (at least one independent part beyond the first) is held_by_confluence: on, it no longer acts on its own in Omega's confidence_drop exit, the entry council's skip, the Position Manager's nearer target and cut_loss; it still acts beside another measured reason (the side's vote share falling, the 4H against, a cluster against). Against the side it is confirmed_by_confluence and acts as today. record stamps the label (decision.tc_conf_drop, the cd_gate log's tc_label and tc_k) with everything as off. off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  // SW3 consumer 3b-1 (owner 2026-12-06: "technical juga beri inputan ke key level dan strategy, omega dan position/risk";
  // src/tc-key-level.mjs). The rule is tcKeyLevelMode's, written here so this pure registry loads nothing; test TKL-FS pins
  // the two equal. Not an era switch (no ENGINE_CODE module reads it); "on" changes the key zones the plans read, so it
  // restarts the mode evidence ("+tc_key_level@v1").
  entry({
    key: "TC_KEY_LEVEL_MODE", list: { var: "SW3_CONSUMERS", name: "key_level" }, label: "Key levels and the technical confluence", group: "plans", restarts_mode_evidence: true,
    description: "SW3 3b-1: every key zone carries the Technical confluence it sits in (the agreeing parts n, the parts against m, the side). on: the zones in a confluence of two or more agreeing parts rank first among the key levels the plans and guards read, and a confluence of two or more parts no zone covers becomes a candidate level of its own (source confluence); the SMC/ICT set is unchanged. record stamps decision.key_levels_confluence (zone ids, n, m, side; price-free) with everything as off. off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  // SW3 consumer 3b-2 (owner 2026-12-06: "technical juga beri inputan ke key level dan strategy, omega dan position/risk";
  // src/tc-strategy.mjs). The rule is tcStrategyMode's, written here so this pure registry loads nothing; test TST-FS pins
  // the two equal. Not an era switch (no ENGINE_CODE module reads it); "on" moves the strategy arm's pick and the traded
  // plan's SL and TP1, so it restarts the mode evidence ("+tc_strategy@v1").
  entry({
    key: "TC_STRATEGY_MODE", list: { var: "SW3_CONSUMERS", name: "strategy" }, label: "Strategy pick and the technical confluence", group: "plans", restarts_mode_evidence: true,
    description: "SW3 3b-2: the strategy arm's pick reads the Technical confluence. on: the confluence score gets a fourth term (the plan's entry inside a confluence of two or more parts agreeing with the side), averaged with its three; an entry inside such a confluence puts the SL beyond its far edge plus 0.1 x ATR(1H) when that is at most 0.25 x ATR(1H) wider than the agent's own SL, and TP1 is capped at the near edge of the first opposing confluence of two or more parts before it; a plan that then pays too little is skipped, as today. record stamps decision.strategy_confluence (each candidate's score with and without the term, the SL and TP1 moves in R; price-free) with everything as off. off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  // SW3 consumer 3b-3 (owner 2026-12-06: "technical juga beri inputan ke key level dan strategy, omega dan position/risk";
  // src/tc-pm.mjs). The rule is tcPmMode's, written here so this pure registry loads nothing; test TPM-FS pins the two
  // equal. The decision is its only env reader (the Position Manager reads the levels through the EA signal), and every
  // decision run resolves FS1 first. Not an era switch and no mode-evidence restart: it moves no decision.
  entry({
    key: "TC_PM_MODE", list: { var: "SW3_CONSUMERS", name: "pm" }, label: "Position Manager and the technical confluence", group: "plans",
    description: "SW3 3b-3: the Technical confluences of two or more agreeing parts reach the Position Manager as management levels. on, risk-reducing only and only where the fixed rules hold: the first opposing confluence ahead of a position, once the price reaches it in profit, moves the stop to break-even (the costs covered); an agreeing confluence wholly between the entry and the price trails the stop behind it; only ever a tighter stop on the right side of the price, never a wider one, never an added or opened position. record stamps what it would do in the action's lines (price-free) with every action as off. off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  entry({
    key: "GRID_ADAPT_MODE", label: "Grid adaptation", group: "plans",
    description: "The grid's automatic entry and stop per strategy and regime, chosen once a UTC day; off keeps every plan's own entry and stop.",
    values: ["live", "off"], default_value: "off", config_value: "live", read: (raw) => (s(raw) === "live" ? "live" : "off")
  }),
  entry({
    // RM1b (owner 2026-11-25, relayed: "Turn variant (d) on now"; src/room-waive.mjs). Its own automatic revert
    // (`hold`): the GET row carries auto_revert as AGENT_VETO_RULE's does; the owner's override wins over the hold.
    key: "ROOM_BREAKOUT_WAIVE", label: "Room waiver on a with-trend breakout", group: "plans", hold: "room-waive",
    description: "RM1b: the room check passes when it alone holds a side back, the 15m close is beyond the facing edge of a corridor recorded in the last hour, and the trend is with the side; it goes off by itself for 7 days when its waived trades lose. The owner's choice here wins over that revert; reset hands it back to the revert and the config.",
    values: ["on", "off"], default_value: "off", config_value: "on", read: offUnlessOn
  }),
  entry({
    // FP1 (owner 2026-11-28 via the orchestrator, "setuju semua"; src/fresh-pattern.mjs). Its own automatic revert
    // (`hold` "fresh-pattern", to "record" once): the GET row carries auto_revert; the owner's override wins over it.
    key: "FRESH_PATTERN_MODE", label: "Fresh 15m pattern exception", group: "plans", hold: "fresh-pattern", hold_value: "record",
    description: "FP1: a pattern agent whose 15m pattern broke out within the last 2 closed bars gets a plan that ignores TP1-KZ (TP1 the measured target, only when it pays at least 1R with the agent's own stop), on a side the guardrails allow; on offers it to the council even alone and trades it at market; record only records it; off nothing. It goes to record by itself when its first 30 trades average below +0.10R at the broker. The owner's choice here wins over that revert; reset hands it back to the revert and the config.",
    values: ["on", "record", "off"], default_value: "off", config_value: "on", read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    key: "AMD_MODE", label: "AMD phase analysis", group: "plans",
    description: "ICT/SMC Accumulation-Manipulation-Distribution phase analysis: record persists price-free phase summaries on decisions; on also exposes them to the 15m Technical room; off disables AMD evaluation.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    // PR-RFC2a (xauusd#798, src/amd-guard.mjs): RFC1 Cell C in the live path. Not an era switch and no mode-evidence
    // restart: the decision engine is outside ENGINE_CODE and v4 replays each recorded signal (record changes nothing; on
    // makes a decision WAIT, which is then no signal anywhere). RFC1's verdict for C is hold: the owner alone moves it on.
    key: "AMD_MANIPULATION_GUARD_MODE", label: "AMD manipulation guard (RFC1 C)", group: "plans", amd_metrics: "guard",
    description: "RFC1 Cell C: while the point-in-time AMD phase is MANIPULATION with the sweep not reclaimed (either direction), on blocks new entries (both sides fail the amd_manipulation_active check, so a BUY or SELL becomes WAIT; open positions are untouched); record changes nothing and records what would have been blocked, scored later from the ledger (saved R, missed R); off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    // The AMD guard's scope (owner 2026-12-03, relayed: "masih demo jadi kerjakan sekarang saja"; src/amd-guard.mjs
    // amdGuardScope). Read only while the guard is "on". Not an era switch (the decision engine is outside ENGINE_CODE);
    // "on" records stamp its rule version (amd_guard.rule_version) so the metrics never pool the two scopes.
    key: "AMD_GUARD_SCOPE", label: "AMD guard scope", group: "plans",
    description: "Which side the AMD manipulation guard holds back while it is on and the manipulation is active. all: both sides, as the guard has always done. trend: only the side against the trend; the side with the trend (the same trend reading and threshold the opposing-zone-ahead check uses) passes, noted only. With no readable trend both sides stay blocked. Has no effect while the guard is record or off.",
    values: ["all", "trend"], default_value: "all", config_value: null, read: (raw) => (s(raw) === "trend" ? "trend" : "all")
  }),
  entry({
    // PR-RFC2a (src/amd-guard.mjs): the AMD analyzer's corroboration (GMI footprint, lens B's sweep) in the decision.
    key: "AMD_CORROBORATION_MODE", label: "AMD corroboration", group: "plans", amd_metrics: "corroboration",
    description: "The 15m GMI footprint (absorption, wall limit, squeeze) and lens B's reclaimed sweep read into the decision: the same side corroborates; an opposite-side footprint is counter-absorption, an explicit caution in record and on. record writes each decision's corroboration and the counterfactual block of a trade against counter-absorption; on also gives the council the caution and keeps the amd_distribution_15r confirmation plan only on a corroborated side; off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    // MSS witness (src/mss-witness.mjs): the newest market structure shift per timeframe as one witness at a dominant
    // weight. Not an era switch (no ENGINE_CODE module reads it; v4 replays each recorded signal); "on" changes the quorum
    // every mode's pass shares, so it restarts the mode evidence (src/mode-shadow.mjs ruleVersionOf "+mss_witness@1").
    key: "MSS_WITNESS_MODE", label: "MSS signal source (market structure)", group: "plans", restarts_mode_evidence: true,
    description: "The newest market structure shift (an internal or swing BOS, CHoCH or CHoCH+, SMC_V1) on 5m, 15m, 1H, 4H and 1D, combined into one directional score by horizon weights fitted from data (scripts/studies/mss-witness: 1H 0.3, 1D 0.7; 5m, 15m and 4H 0). record stores decision.mss_witness (each timeframe's MSS, side, age, freshness and trend alignment, the directional score, and the counterfactual vote shares, weighted average score and stance with the source, would_change) with no behaviour change; on adds the source to the weighted majority rule at the fitted weight, outside the source-weight tuner (the study found no significant value, so the fitted weight is 0 and on moves no decision); a stale or missing reading drops out; off reads nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    // QUORUM_DISCOUNT_MODE (src/quorum-discount.mjs; owner 2026-12-12 "diskon bobot pakai switch record", "diskon dari
    // stance_bias_conflict dan stuck saja"): the stance-bias conflict and stuck-state discounts mapped to quorum cards (room level, share-weighted; stuck sources on STRATEGY). Not an era switch
    // (no ENGINE_CODE module reads it); "on" changes the quorum every mode's pass shares, so it restarts the mode evidence
    // (src/mode-shadow.mjs ruleVersionOf "+quorum_discount@1").
    key: "QUORUM_DISCOUNT_MODE", label: "Source weight discounts (compliance, stuck states)", group: "plans", restarts_mode_evidence: true,
    description: "The room agents' stance-bias conflicts (a stance against the agent's own bias; above 15 per 100 of the agent's messages: 1 - rate/100, at least 0.25; the other compliance checks never weigh) scale their room card (M15, H1, H4, D1) by each agent's share of the room's messages; an open stuck state of prophet_r37, prophet_r38 or gmi_v12_70 sets STRATEGY to 0 (context only since SW1, so stamped, with no effect on the weighted majority rule). record stores decision.quorum_discount (each card's weight today and under on, the vote shares, the weighted average score and the replayed stance with the discounts, would_flip) and changes no decision; on applies the weights to the weighted majority rule. Price-free.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    // COUNCIL_SUBSTITUTE_GATE_MODE (src/substitute-gate.mjs; owner 2026-12-14 "Buat gate pengganti"): the confidence floor's
    // substitute, read from the quorum, never from the model (the moderator's reported confidence is 0.50 to 0.85 in
    // production, never under the floor). Not an era switch (no ENGINE_CODE module reads it); "on" holds trades in every
    // mode's replay, so it restarts the mode evidence (src/mode-shadow.mjs ruleVersionOf "+substitute_gate@1").
    key: "COUNCIL_SUBSTITUTE_GATE_MODE", label: "Council substitute gate (weak evidence)", group: "plans", restarts_mode_evidence: true,
    description: "Holds a council BUY or SELL that the signal sources barely back: the side's vote share below 70% and the weighted average score toward it below +10, read from the signal sources, never from the model's own confidence (the substitute for the 0.40 confidence floor, which does not bind: the moderator's reported confidence is 0.50 to 0.85 in production). record stamps decision.substitute_gate (the inputs, would_block and the reason; the model's raw confidence and an evidence confidence beside it) and changes nothing; on holds the side like the floor (check substitute_gate). Replay since 12-01 (the previous moderator's 131 traded calls): holds 21, 37% hit against 53% for those it passes.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    // DEBIAS_QUORUM_MODE (src/debias-quorum.mjs; #1036, registered 2026-12-15): same-direction collinear witnesses
    // discounted before the quorum. Not an era switch (no ENGINE_CODE module reads it); code default off, wrangler "on"
    // (owner 2026-12-15: "Keduanya on sekarang").
    // "on" changes the quorum every mode's pass shares, so it restarts the mode evidence (src/mode-shadow.mjs
    // ruleVersionOf "+debias_quorum@2"; @1 until the measured matrix, 2026-12-15). The rule is debiasQuorumMode's; test FS-2 pins the two equal.
    key: "DEBIAS_QUORUM_MODE", label: "Correlated source discount (signal sources that move together)", group: "plans", restarts_mode_evidence: true,
    description: "Signal-source cards that point the same way and are known to move together (fixed pair correlations, e.g. H1 with H4) are discounted so they are not counted as independent votes (each card's factor at least 0.25). record stamps decision.debias_audit (the factors, the effective number of independent sources, the vote shares with and without the discount, bias flags) and changes nothing the council reads or decides. on applies the discounted weights to the weighted majority rule, adds an anti-bias sentence to the council prompt and, when a calibration fit exists, its win-rate anchor to the evidence. off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "on", read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    // ICT setup layer (src/ict-setup.mjs): ICT as confirmation and context. Not an era switch and no mode-evidence
    // restart: the decision engine is outside ENGINE_CODE; record changes no stance, trade, EA signal or Omega input, and
    // on only adds a caution and a confluence note for the council (evidence, never a block).
    key: "ICT_SETUP_MODE", label: "ICT setup (confirmation and context)", group: "plans",
    description: "The 15m ICT setup (liquidity sweep, displacement, market structure shift, the retrace into the leg's FVG or OTE; 5m trigger; kill zones; H1/H4 bias). record stores decision.ict_setup (state, side, with or counter trend, kill zone, invalidation, next-liquidity target) and the plan's agreement or conflict with it, and lets the shadow agent ict_sweep_mss record its plans; on also gives the council an explicit caution when the plan conflicts with a live setup and a confluence note when they agree, never a block; off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    // xauusd#780 (PR-SMC1, src/smc-structure.mjs): registered with its default before the route and page use it.
    key: "SMC_STRUCTURE_MODE", label: "SMC structure and volumetric zones", group: "plans",
    description: "xauusd#780: deterministic SMC structure (BOS, CHoCH, CHoCH+), equal highs and lows, premium/equilibrium/discount, volumetric order blocks and breakers, FVGs and wick sweeps on the feed's closed bars. record and on serve the read-only view (/api/smc-structure) and the Market structure page; off serves nothing. This switch still feeds no decision itself, but the same structure (src/smc-structure.mjs) is the Key Level set's source under KEY_LEVEL_SET (owner 2026-12-04: \"Key Level terlalu noise, kita akan ubah hanya key level supply/demmand yang sesuai SMC dan ICT saja yang akan ditampilkan di omega dan posting cta. sekaligus menjadi referensi dan target posisi decision/signal/omega\"): under smc_ict the Decision Engine, the EA signal and Omega read its order blocks, breakers and FVGs.",
    values: ["on", "record", "off"], default_value: "off", config_value: null, read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    // KEY_LEVEL_SET (src/key-level-set.mjs; owner 2026-12-04 "Key Level terlalu noise, kita akan ubah hanya key level
    // supply/demmand yang sesuai SMC dan ICT saja ...", the design "Setuju sesuai rekomendasi dan lanjut"). smc_ict changes
    // every mode's entries and targets: src/mode-shadow.mjs ruleVersionOf adds "+key_level_set:smc_ict" (algo_labs, owner
    // 2026-12-12, moves every mode's TP1: "+key_level_set:algo_labs"; src/kls-algo-labs.mjs). Not an era switch
    // (no ENGINE_CODE file changes; Omega reads the set only through the signal's key_levels).
    key: "KEY_LEVEL_SET", label: "Key Level set (SMC/ICT supply and demand)", group: "plans", restarts_mode_evidence: true,
    description: "Which key levels the system uses. all: today's set (12 families clustered: Camarilla, pivots, value area, swings, sessions, Fibonacci, bands, round numbers and the rest). smc_ict: only SMC/ICT supply and demand on 15m, 1H, 4H and 1D: active order blocks, breakers, FVGs in the displacement leg of the latest structure shift, and Prophet/GMI/whale boxes confirmed by one of those; the nearest two a side within 4 ATR(1H), each with its freshness (fresh, tested or worn). Equal highs/lows and the previous day's and week's highs and lows are liquidity targets only. TP1 is the nearest qualifying opposing zone or liquidity target at TP1_MIN_R or more (nearer zones skipped), else the nearest zone or a 2R projection with the mode's reward guard; TP1_KEY_ZONE_MODE is not read. It is what the decision, the EA signal, Omega, the Nexus Omega page and the public analysis (CTA) use. Turning smc_ict on restarts the mode evidence. smc_ict_confluence (the owner, 2026-12-04: \"key level filter baru ini menjadi zona bagi decision/signal/omega/position\"): only the key levels that meet an SMC/ICT zone, at the band where both agree, are the zones of the decision, the EA signal, Omega and the Position Manager (TP1 by D2, as smc_ict); the same set the Omega chart and the CTA posts show. Turning it on restarts the mode evidence. algo_labs (the owner, 2026-12-12: \"Bangun, langsung bisa on\"): today's set stays (the zones, the entry and the stop are exactly all's); only the first target moves, to the nearest Algo Labs target (a 5m target-confluence cluster, or the near edge of an Algo Labs order block, breaker or confirmed FVG) ahead of the entry that pays between TP1_MIN_R and 3R of the plan's own risk; with none, or when the Algo Labs 5m snapshot is missing or older than 10 minutes, TP1 stays as today (TP1-KZ) and the decision says it fell back and why. TP2 stays unless it would sit at or inside the new TP1 (then the next Algo Labs target beyond it, else a projection). It reaches the decision, the agents' plans, the EA signal, Omega and the Position Manager through the decision's trade. It needs the Algo Labs 5m run (ALGO_LABS_MODE paper); without it every plan falls back to today's TP1. Turning it on restarts the mode evidence. record: today's set stays in force; decision.key_level_set records the filtered set and a shadow arm decided with it (scored as engine:15:key_level_set), and the first target algo_labs would take on each side (in R and ATR, with the reason when it falls back; recorded only, not scored).",
    values: ["algo_labs", "smc_ict_confluence", "smc_ict", "record", "all"], default_value: "all", config_value: "record", read: (raw) => { const v = s(raw); return ["algo_labs", "smc_ict_confluence", "smc_ict", "record", "all"].includes(v) ? v : "all"; }
  }),
  entry({
    // WORN_ZONE_OBSTACLE_MODE (src/worn-zone-obstacle.mjs; owner 2026-12-04, "Worn zone bukan penghalang"): a worn zone
    // stays displayed but is no obstacle for the decision guardrails. "on" changes every mode's checks and D2's TP1:
    // src/mode-shadow.mjs ruleVersionOf adds "+worn_zone_obstacle:on". Not an era switch (no ENGINE_CODE file changes).
    key: "WORN_ZONE_OBSTACLE_MODE", label: "Worn zones are not obstacles", group: "plans", restarts_mode_evidence: true,
    description: "The owner, 2026-12-04: \"Worn zone bukan penghalang\". A zone is worn when price came back into it three times or more in the last 40 closed 15m bars (the zone typing's rule; an SMC order block price closed through is already gone, a breaker or mitigated). on: a worn zone stays on the chart, in the key levels, the CTA and Omega, but it no longer blocks zone_ahead, smc_zone_ahead or room (the squeeze), and D2 never takes it as TP1; a fresh or tested zone blocks as before. With it, the owner's strong-trend exemption (\"Pengecualian trend kuat\"): on a side whose vote share is 0.70 or more, a 15m internal-tier order block or zone ahead does not block that side either (zone_ahead, smc_zone_ahead, room); swing-tier zones, every 1H, 4H, daily or weekly zone, and any zone under a lower vote share still block. Only the decision's guardrails change; the EA signal's own gates and Omega's checks do not. Turning it on restarts the mode evidence. record: nothing changes; decision.worn_zone_obstacle records which checks would flip on each side and why (worn or trend_exempt). off: as before.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    // Rule D1 of the AMD structure study (scripts/studies/amd/amd-structure-replay.mjs; src/smc-confirm.mjs): the 5m
    // structure confirmation of a decision. Registered off; record and on are wired in a later PR, each needing the
    // orchestrator's verification and the owner's word.
    key: "SMC_CONFIRM_MODE", label: "5m structure confirmation (D1)", group: "plans",
    description: "Rule D1: a decision is taken only after the 5m chart prints a BOS or CHoCH in its direction within 3 closed 5m bars of its 15m close. record writes the confirmation status on each decision with no behaviour change; on holds the decision's side until it confirms and makes it WAIT when it does not (or when the 5m series cannot be read); off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: null, read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  // ---- RFC2c (owner-approved 2026-12-02 via the orchestrator; src/execution-gating.mjs): "record" by default, no wrangler
  // value; record stores the outcome on the decision (execution_gating, price-free) and changes no stance, trade, EA
  // signal or Omega plan. Not era switches: Omega's code and the v4 replay never read them (each decision's trade is).
  entry({
    key: "SL_LIQUIDITY_BUFFER_MODE", label: "Stop beyond liquidity pools (RFC2c)", group: "plans",
    description: "A plan's stop less than 0.5 ATR(1H) inside an open liquidity pool (shorts: 1H equal highs, the previous day high, the 1H value area high; longs: 1H equal lows, the previous day low, the 1H value area low) moves beyond the pool plus 0.1 ATR(1H) and its RRR is recomputed; the reward guardrail and Omega's min entry RRR then pass or block it. record stores the would-be move and RRR on each decision only; off computes nothing.",
    values: ["on", "record", "off"], default_value: "record", config_value: null, read: (raw) => { const v = s(isSet(raw) ? raw : "record"); return v === "on" || v === "off" ? v : "record"; }
  }),
  entry({
    key: "LIMIT_FIRST_DISCIPLINE_MODE", label: "Limit-first discipline (RFC2c)", group: "plans",
    description: "With Omega's limit_first on and the entry zone at edge, a council market entry taken mid-range (the side's edge key zone more than 0.25 ATR(1H) away and untested by the last four 15m bars) becomes a limit that Omega rests at the zone's edge, unless it is a clear breakout with the trend (a fresh 15m pattern breakout, a waived room breakout, or the last 15m close through a key zone with the D1/4H trend). record stores what it would do; off computes nothing.",
    values: ["on", "record", "off"], default_value: "record", config_value: null, read: (raw) => { const v = s(isSet(raw) ? raw : "record"); return v === "on" || v === "off" ? v : "record"; }
  }),
  entry({
    // #798 Layer 2 (src/orb-regime-router.mjs): the follow-up to RFC2c's #818, the owner's choice.
    key: "ORB_REGIME_ROUTER_MODE", label: "ORB regime router (RFC2c)", group: "plans",
    description: "The session's regime from the opening range's width in ATR(1H) and the 1H regime: compression_trend (narrower than 1.2 ATR and trending), rotation (wider than 2.0 ATR, or a ranging 1H), defensive (the 1H and 15m both chaotic), else neutral. on turns a market entry into a limit at the same prices in rotation and defensive sessions (Omega rests it at the zone's edge); the 0.5x defensive risk is recorded only. record stores the regime and what on would do; off computes nothing.",
    values: ["on", "record", "off"], default_value: "record", config_value: null, read: (raw) => { const v = s(isSet(raw) ? raw : "record"); return v === "on" || v === "off" ? v : "record"; }
  }),
  entry({
    // Gating order (owner 2026-12-03, src/pre-council-gates.mjs): the EA signal's gates read before the council.
    key: "PRE_COUNCIL_GATES_MODE", label: "Pre-council gates", group: "agents",
    description: "The EA signal's gates that are knowable at the 15m close (the kill switch, Omega's pause, the event blackout, the strategy arm, the range mode and the range strategies' cell gate), read before the council. on adds a held gate's failing check (pre_kill, pre_pause, pre_blackout, pre_arm, pre_range_mode, pre_cell_gate) to the side(s) it holds, so a BUY or SELL that could not be entered becomes WAIT and, with both sides closed, the council is not asked; a blackout bar is then a WAIT and sends no signal to the Signal Ledger. record stores each gate's state, would_hold and the council call on would remove, with no behaviour change; off reads nothing. The EA signal keeps its own gates either way.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  entry({
    // DPG-2 (src/decide-price-gate.mjs; study docs/studies/DPG-1.md): the decide-time price gate. Not an era switch.
    key: "DECIDE_PRICE_GATE_MODE", label: "Decide-time price gate", group: "plans",
    description: "A decision's plan is built at the 15m close and handed out up to minutes later. on makes a BUY or SELL whose limit is already past price when it is decided (a BUY limit at or above the ask, a SELL limit at or below the bid; the EA refuses such an order) a WAIT, \"price already past the entry at decide time\" (DPG-1: no alternative beat WAIT). record stores what on would do on the decision (decide_price_gate, price-free) and the Signal Ledger scores it, with no behaviour change; off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  entry({
    // LS1 (owner 2026-12-04 "Limit tanpa konfirmasi 5m"; src/limit-signal.mjs). Not an era switch: each decision carries
    // its stamp, and the live signal, Omega and the v4 replay read the stamp, never this key at read time.
    key: "LIMIT_SIGNAL_MODE", label: "Limit signal life and 5m confirmation", group: "plans",
    description: "on: the 5m structure confirmation gates market entries only, a limit entry passes it (limit_first and Omega's checks stay); an ENTER_LIMIT signal stays valid for its mode's limit life (scalp 30, intraday 60, swing 240, range 60 minutes) from its decision, and a later WAIT keeps it alive within that life (a new BUY or SELL, or a WAIT whose council wanted the other side, ends it). record stores what on would place or keep on each decision (limit_signal, price-free) and the Signal Ledger shows what the longer window would have filled, with no behaviour change; off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  entry({
    // LR1 (owner 2026-12-04 "RR minimum 1R untuk limit"; src/limit-rr.mjs). Not an era switch: Omega and the replays read
    // only each decision's trade.
    key: "LIMIT_RR_MODE", label: "Limit target: swing/intraday, at least 1R", group: "plans",
    description: "on: a limit entry's target follows the swing/intraday target, never scalp's nearest level: the nearest key level ahead with a 1H-or-higher source (1H, 4H, daily, weekly) that pays at least 1R against the plan's stop and at most the max-R row (no 1.5R ceiling); with none the decision waits (\"no target pays 1R for the limit\"). Market entries are untouched. record stores what on would do on the decision (limit_rr, R multiples only) and the Signal Ledger replays the moved target beside the row, with no behaviour change; off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  entry({
    // LR1: src/limit-rr.mjs limitTpMaxR, the farthest a limit's target may lie (the owner: "client hanya menghendaki max 10R").
    key: "LIMIT_TP_MAX_R", label: "Limit target max (R)", group: "plans",
    description: "LIMIT_RR_MODE: the farthest a limit entry's target may lie, in R of the plan's stop (2 to 20, in steps of 0.5; 10 by default). Levels beyond it are not targets.",
    values: { type: "number", min: 2, max: 20, step: 0.5, unit: "R" }, default_value: "10", config_value: null, read: (raw) => barOf(raw, { min: 2, max: 20, step: 0.5 }, "10")
  }),
  entry({
    // TC1 (owner 2026-12-04 "Lanjutan trend", stop "Swing struktur 5m"; src/trend-continuation.mjs). Not an era switch: each
    // decision carries its stamp, and the live signal and the replays read the stamp, never this key at read time.
    key: "TREND_CONTINUATION_MODE", label: "Trend continuation of a left-behind limit", group: "plans",
    description: "on: a limit entry whose side holds a vote share of at least 70% and that price leaves behind (half an R past the entry in the trade's direction without touching it, or past price at decide time) becomes a market entry in the same direction once the 5m structure confirms (a BOS or CHoCH, the 5m confirmation's rule) inside the limit's life: the same signal (no double entry), the stop at the confirming leg's 5m swing plus 0.1 ATR(1H) and never wider than the plan's, the target re-checked at the new entry (the swing/intraday target paying 1R to the max-R row). record stores the eligibility on each decision (trend_continuation, price-free) and the Signal Ledger shows what the conversion would have done, with no behaviour change; off computes nothing.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  entry({
    // RT1 (#734 audit P1, #756, #932 F3; src/pm-refusal-throttle.mjs): the refusal-retry throttle of Omega's stop and target
    // modifies. Not an era switch: it changes when a refused modify is sent again, never what is planned.
    key: "PM_REFUSAL_THROTTLE_MODE", label: "Refused modify retry throttle", group: "plans",
    description: "on: a stop or target modify the EA refused for a reason that does not clear in seconds (the EA's sl_removal_forbidden, sl_widening_forbidden, sl_wrong_side, tp_wrong_side, stops_level, freeze_level, or the broker's invalid stops) is not sent again under the same id for 5 minutes (the window in which Omega treats a commanded stop as current), where it was re-sent on every sync up to 10 times; a new plan is never held. record: nothing changes; each re-send on would have held is logged once (omega_events pm_refusal_throttle). off: nothing is computed.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  entry({
    // TP_PARTIAL_1R (owner 2026-12-12 via the orchestrator: "Partial 1R + trail", "Record + jalur on"; src/tp-partial-1r.mjs,
    // src/omega-engine.mjs partial1rPlan). Not an Omega setting and not an ERA_SWITCHES member: "on" is the parity era's
    // token tp_partial_1r=on (src/ledger-omega4.mjs withTpPartial1rEra), as SMC_CONFIRM_MODE's. It changes Omega's
    // management of open positions only, never a decision or a plan, so the mode evidence does not restart.
    key: "TP_PARTIAL_1R_MODE", label: "Partial 1R + break-even + trail", group: "plans",
    description: "on: on each Omega position, once price is 1R past the entry (R = the stop distance at entry), Omega closes half the volume once and moves the stop to break-even after the round-trip costs; the rest runs to the original target under the existing trail. Only when the lot splits (at least 0.02 lots, half on the broker's volume step and at least its minimum); at most once per position, also after a restart. The first partial owns the position: a TP ladder partial before or at the same moment stands it down, and after it the ladder takes no more partials on that position (its stop locks go on). Turning it on starts a new Omega parity era. record: Omega and the Position Manager are unchanged; the Signal Ledger's v4 replay stamps each Omega position with whether it touched 1R, when, what the partial would have made in R beside the actual R, whether the lot could split and whether the break-even stop would have been hit (R and times only). off: nothing is computed.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  entry({
    key: "SCALP_HORIZON_WEIGHTS_MODE", label: "Scalp horizon weights (RFC2c)", group: "agents",
    description: "In scalp mode the Daily room's source weight never exceeds the 15m room's (the excess is dropped and the weights renormalise). record stores the capped weights and the vote shares and weighted average score they would give, and whether either side's weighted majority check would change; off computes nothing.",
    values: ["on", "record", "off"], default_value: "record", config_value: null, read: (raw) => { const v = s(isSet(raw) ? raw : "record"); return v === "on" || v === "off" ? v : "record"; }
  }),
  entry({
    // B5 (src/pm-line-breaker.mjs): the hand switch of the Position Manager lines; each line also has its own breaker.
    key: "PM_LINES_OFF", label: "Position Manager lines", group: "plans",
    description: "B5: the Position Manager's rules that send a close, a stop or a target, one line each; the tokens listed are the lines ON. A line also goes off by itself when its last 15 closes average below 0R, and comes back only with a new version or the owner's turn-on (POST /omega/api/pm-lines). An off line's rule acts as if it did not fire. Not set in the config: every line on.",
    values: { tokens: PM_LINE_IDS }, default_value: [...PM_LINE_IDS], config_value: null,
    // The env holds the lines left OFF (src/pm-line-breaker.mjs pmLinesOffEnv); the panel shows the lines ON.
    read: (raw) => { const off = tokensGiven(raw); return PM_LINE_IDS.filter((t) => !off.has(t)); },
    toEnv: (on) => PM_LINE_IDS.filter((t) => !on.includes(t)).join(",")
  }),
  entry({
    // PR-G2.1 (Gating phase 2, owner "Ok fase 2"): src/strategy-engine.mjs squeezeGuardEnabled. Off changes which checks exist
    // in every mode, so it restarts the mode evidence (src/mode-shadow.mjs ruleVersionOf adds "+squeeze_guard:off").
    key: "SQUEEZE_GUARD", label: "Squeeze guardrail", group: "plans", emergency_stop: true, restarts_mode_evidence: true,
    description: "The no-trade guardrail when price is squeezed between key zones (the corridor under 1 x 1H ATR of room): on blocks a side whose plan has no room to its target. Off removes the check from every decision and restarts the mode evidence. Emergency stop: type the key to change it.",
    values: ["on", "off"], default_value: "on", config_value: null, read: onUnlessOff
  }),
  entry({
    // PR-G2.1: src/ea-signal.mjs rangeCellGateMode, the signal's range-mode cell gate (src/htf-cells.mjs applyCellGate).
    key: "RANGE_CELL_GATE", label: "Range cell gate", group: "plans", emergency_stop: true,
    description: "Range mode: a range strategy trades only with the H4/D1 trend and only in a cell whose evidence passes (its bar of setups and mean R). Trend keeps the H4/D1 trend filter and sweep_reversal's counter-trend probation but drops the evidence count: a cell with or neutral to the trend trades at full risk whatever its record (the record is still stamped and measured). Off lets the signal trade every range cell, proven or not, with no trend filter and no probation. Emergency stop: type the key to change it.",
    values: ["on", "trend", "off"], default_value: "on", config_value: null, read: (raw) => { const v = s(raw); return v === "off" || v === "trend" ? v : "on"; }
  }),
  entry({
    // PR-G2.6: src/strategy-engine.mjs vetoesOff, riskChecks' three vetoes; the env holds the vetoes left OFF.
    key: "STRATEGY_VETOES_OFF", label: "Strategy vetoes", group: "plans", emergency_stop: true, restarts_mode_evidence: true,
    description: "The strategy engine's vetoes; the tokens listed are the vetoes ON (prophet: Prophet's ruthless cut loss on the 1-hour chart blocks a long; gmi: the GMI verdict of a strong sell or buy on the 1-hour chart blocks the other side; swing_sentiment: in swing mode, composite sentiment at -0.6 or worse against the trade blocks it). A veto taken off no longer blocks and adds no caution; the decision names it in waived_vetoes. Emergency stop: type the key to change it. Restarts the mode evidence.",
    values: { tokens: STRATEGY_VETO_IDS }, default_value: [...STRATEGY_VETO_IDS], config_value: null,
    // The env holds the vetoes left OFF; the panel shows the vetoes ON.
    read: (raw) => { const off = tokensGiven(raw); return STRATEGY_VETO_IDS.filter((t) => !off.has(t)); },
    toEnv: (on) => STRATEGY_VETO_IDS.filter((t) => !on.includes(t)).join(",")
  }),
  entry({
    // PR-G2.5: src/strategy-engine.mjs tp1MinROf, TP1-KZ's floor; any value but 1 joins the rule version (src/mode-shadow.mjs).
    key: "TP1_MIN_R", label: "TP1 floor (R)", group: "plans", restarts_mode_evidence: true,
    description: "TP1-KZ: the first target (the nearest key zone ahead) must pay at least this many R, else the agent has no plan and the side waits (0.8 to 1.5, in steps of 0.1). It moves every agent's TP1 and the reward check in every mode at once. Omega's 1m re-entry keeps its own 1R.",
    values: { type: "number", min: 0.8, max: 1.5, step: 0.1, unit: "R" }, default_value: "1", config_value: null, read: (raw) => barOf(raw, { min: 0.8, max: 1.5, step: 0.1 }, "1")
  }),
  entry({
    // PR-G2.4: src/htf-cells.mjs cellGateMinSetups, the setups a range cell needs before its record counts.
    key: "CELL_GATE_MIN_SETUPS", label: "Range cell bar: setups", group: "plans",
    description: "Range mode: a range strategy's cell (agent, side, H4/D1 context) trades once its replayed record has at least this many resolved setups (20 to 60, in steps of 5); fewer setups keep collecting. The plan learner's cells are unchanged.",
    values: { type: "number", min: 20, max: 60, step: 5, unit: "setups" }, default_value: "30", config_value: null, read: (raw) => barOf(raw, { min: 20, max: 60, step: 5 }, "30")
  }),
  entry({
    // PR-G2.4: src/htf-cells.mjs cellGateMinMeanR, the mean R per setup a range cell needs.
    key: "CELL_GATE_MIN_MEAN_R", label: "Range cell bar: mean R", group: "plans",
    description: "Range mode: a range cell with enough setups trades only when their mean is at least this many R per setup (+0.00 to +0.30, in steps of 0.05); below it the cell is held.",
    values: { type: "number", min: 0, max: 0.3, step: 0.05, unit: "R" }, default_value: "0.1", config_value: null, read: (raw) => barOf(raw, { min: 0, max: 0.3, step: 0.05 }, "0.1")
  }),
  entry({
    // CGE1 (owner 2026-12-04, relayed by the orchestrator): src/plan-learning.mjs cellEvidenceMode, range_all.
    key: "CELL_GATE_EVIDENCE_MODE", label: "Range cell evidence", group: "plans",
    description: "Range mode: the range strategies' plans from every decision (any council stance, both sides) are recorded and replayed as evidence (range_all), never traded. on: the cell gate counts them with the live setups (the bar is unchanged). record: the gate counts live setups only, and Gating and the plan learner show each cell both ways. off: the gate counts live setups only and nothing reads range_all.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "on" || v === "record" ? v : "off"; }
  }),
  // ---- Strategy agents and councils
  entry({
    key: "AGENT_VETO_RULE", label: "Strategy-agent veto rule", group: "agents", resolve: "agent-veto",
    description: "SV1b: two_sided lets an agent that speaks on both sides no longer count against the side it also speaks for (A6, A7); it goes back to classic by itself for 7 days when its softened trades lose. The owner's choice here wins over that revert; reset hands it back to the revert and the config.",
    values: ["two_sided", "classic"], default_value: "classic", config_value: "two_sided", read: (raw) => (s(raw) === "two_sided" ? "two_sided" : "classic")
  }),
  entry({
    // CR1 (owner 2026-11-28 via the orchestrator, "setuju semua"; src/council-conf-retry.mjs).
    key: "COUNCIL_CONF_RETRY", label: "Council missing-confidence retry", group: "agents",
    description: "CR1: the decision council reads the doctrine's confidence threshold as its own answer, never as a missing input; a WAIT with confidence 0, or one that cites a missing confidence, on a decision where a side passes its guardrails is asked once more with one correction, at most 20 times a UTC day (decision.conf_retry). Off: neither.",
    values: ["on", "off"], default_value: "off", config_value: "on", read: offUnlessOn
  }),
  entry({
    // ET1 (owner 2026-11-28 via the orchestrator, "setuju semua"; src/event-trigger.mjs).
    key: "EVENT_TRIGGER_MODE", label: "5-minute event trigger", group: "agents",
    description: "ET1: when the latest 15m decision WAITed on a side whose guardrails all passed for the 5m confirmation, and a verified 5m Prophet confirmation on that side closes before the next 15m close, the event is recorded with its counterfactual R (the plan at market through the plan learner's replay). record: rows only; off: nothing. No model call and no order either way.",
    values: ["record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return v === "record" || v === "on" ? "record" : "off"; }
  }),
  entry({
    key: "CFC_MODE", label: "Call for Councils", group: "agents",
    description: "suggest runs the hourly suggestion flags (no model call); on also lets the owner open council sessions (with the switch on the Councils page) and approve or reject a suggestion; auto is on plus the council-led steps of CFC-A (a decided proposal with no follow-up in 7 days expires; the council's own pick comes later); off runs nothing.",
    values: ["off", "suggest", "on", "auto"], default_value: "suggest", config_value: "on",
    read: (raw) => { if (!isSet(raw) || String(raw).trim() === "") return "suggest"; const v = s(raw); return ["off", "suggest", "on", "auto"].includes(v) ? v : "off"; }
  }),
  entry({
    // PR-RFC3 (owner-approved 2026-12-02): the live set of src/strategy-agents.mjs agentStatuses, so a later re-promotion
    // or demotion needs no PR. The env holds the live ids, comma-separated, exactly as wrangler.jsonc does.
    key: "STRATEGY_AGENTS_LIVE", label: "Live strategy agents", group: "agents",
    description: "The owner's pin list (AG1): the agents listed are always live beside zone_pullback (always live), never moved by the agent policy; only the breaker suspends a pin, when its record is negative over 30 setups, and lets it back when the record recovers. An agent not listed is the agent policy's (AGENT_POLICY_MODE): suspended until its fresh record earns its return, then live, and suspended again by the breaker; a suspended agent is still recorded and measured by the plan learner, never voted or chosen. STRATEGY_AGENTS_OFF (config only) still wins. Not set: only zone_pullback is pinned.",
    values: { tokens: LIVE_AGENT_TOKENS }, default_value: [], config_value: ["sweep_reversal", "breakout_retest", "pattern_peaks", "pattern_lines", "pattern_pole", "pattern_gaps", "pattern_legs", "pattern_event"],
    // The accessor's rule (strategy-agents.mjs idList): comma-separated, trimmed, lower case, unknown ids dropped.
    read: (raw) => { const on = new Set(String(raw ?? "").split(",").map((t) => t.trim().toLowerCase())); return LIVE_AGENT_TOKENS.filter((t) => on.has(t)); },
    toEnv: (on) => LIVE_AGENT_TOKENS.filter((t) => on.includes(t)).join(",")
  }),
  entry({
    // AG1 (the owner 2026-12-06, via the orchestrator: "tidak ada lagi agent shadow ... kecuali aether tuning"): src/agent-policy.mjs.
    // record by default and in wrangler; the owner flips it to on (wave W3), never an agent.
    key: "AGENT_POLICY_MODE", label: "Strategy agent policy (Aether)", group: "agents",
    description: "Every strategy agent outside the owner's pins is moved between live and suspended by a policy Aether tunes within hard bounds: suspended by the breaker (a negative record over 30 setups since it went live), live again after its last 20 fresh setups (15 to 40, Aether's) average 0R or better; at most 3 returns per week (never more than 6); never on fewer than 15 setups. zone_pullback and the pins are never moved by it. record computes and stores the policy's statuses beside today's with no behaviour change; on makes the council and the decision read them; off computes nothing.",
    values: ["on", "record", "off"], default_value: "record", config_value: null, read: (raw) => { const v = s(isSet(raw) ? raw : "record"); return v === "on" || v === "off" ? v : "record"; }
  }),
  entry({
    // Algo Labs cockpit (owner-approved 2026-12-10): ALGO_LABS_MODE as a switch, so the paper engine is resolved from the
    // store like every other row. The reader is src/algo-labs-engine.mjs algoLabsModeState's rule: "paper" runs; "demo"
    // and "live" are refused there and run as "paper" (F7, #932), so they are never offered here; anything else is off.
    key: "ALGO_LABS_MODE", label: "Algo Labs paper engine", group: "agents",
    description: "Algo Labs on the 5m feed bars: paper runs its setups as simulated trades in its own paper ledger (no order is ever sent; Omega and the EA are never touched); off computes and records nothing. Algo Labs is paper only: demo and live are refused and run as paper (F7), so they are not offered.",
    values: ["off", "paper"], default_value: "off", config_value: "paper",
    read: (raw) => { const v = s(raw); return v === "paper" || v === "demo" || v === "live" ? "paper" : "off"; }
  }),
  entry({
    // Algo Labs cockpit (owner-approved 2026-12-10): AL-EA-6's mute and demotion rules, enforced on the paper ledger
    // (src/algo-labs-paper.mjs algoSelfDefenseEnforced / algoSelfDefenseBlock). Not in wrangler.jsonc (TB-1): the store only.
    key: "ALGO_LABS_SELF_DEFENSE_ENFORCE", label: "Algo Labs self-defense (paper)", group: "agents",
    description: "On: Algo Labs opens no new paper trade in a pattern cell or session whose last 20 closed paper trades average below 0R, and none at all while the global demotion holds (the last 30 average below 0R, or the paper drawdown is over 6R). Off: the same telemetry is shown and nothing is blocked. Paper ledger only: never Omega, the EA or any order.",
    values: ["on", "off"], default_value: "off", config_value: null, read: offUnlessOn
  }),
  entry({
    // RFC #943 PR-ALI0 (src/al-integration.mjs): one list var for every Algo Labs integration surface (TB-1). Writable
    // since the Algo Labs cockpit (owner 2026-12-10: off | record | on per surface); "on" stays "record" in effect until a
    // stage's on-path ships (al-integration.mjs AL_INTEGRATION_ON_BUILT: `public` since 2026-12-11), and the payload says so (`effective`).
    key: "AL_INTEGRATION", label: "Algo Labs integration (RFC #943)", group: "agents",
    description: "Algo Labs readings beside the live surfaces, each surface=mode (off | record | on, code default off): pm_shadow (stage A) runs Algo Labs' position-management rules as a counterfactual on open Omega positions and stores R only; signal_stamp (stage B) is not built yet; witness (stage C, owner 2026-12-11: no existing weight is replaced) adds Algo Labs' 5m evaluation, from the snapshot its 5m run stores at each bar close, as one more signal source card: record stores the card on the decision (decision.al_witness, with its would-be weight and the vote shares and weighted average score with it) and changes nothing; on counts it in the weighted majority rule at 0.10 (at most 0.10) and scales every other source by 0.90, replacing no weight, and the council reads it; signal_stamp (stage B) is not built yet. guard (stage G) reads Algo Labs' veto side and hard blocks at the last closed 5m bar and, on, holds that side of the decision before the council (veto only: it never opens a side); levels adds Algo Labs' order blocks, breakers and S&D-confirmed zones, its swing and BOS/CHoCH levels and PDH/PDL to the key levels (from the snapshot its last closed 5m bar stored): record stores them on the decision only, on lets the plans use them for entry, stop and targets like the other sources. public (education only) adds price-free readings (order-block volume, liquidity pools, premium/discount, the opening ranges, the AMD state, swing and internal direction) to the public analysis from the last 5m run's stored snapshot (at most 15 minutes old); at record it computes and logs the fields but the public answer stays unchanged. filter stamps the owner's all-agree checklist per decision side (Algo Labs MTF, veto and hard blocks, validators, zone, targets, patterns, news, macro, ORB, exhaustion, session volume profile, pattern target) and, on, holds a side that is not all-pass (veto only). zone_ladder records, beside each Algo Labs paper trade, what a ladder of limits across the zone (and beyond it) would have made, per exit, in R only, and never creates an order (no on-path: on records like record). record never acts. Only guard, levels, witness, public and filter have an on-path; for the other surfaces on behaves exactly like record (pm_shadow never commands Omega; zone_ladder is record only by design); the row's effective field shows it. Unknown surfaces or modes are off.",
    values: [], accepts: alIntegrationAccepts, default_value: "off", config_value: "pm_shadow=record,witness=record,guard=record,levels=record,public=record,filter=record,zone_ladder=record",
    read: (raw) => formatAlIntegration(parseAlIntegration(raw)) || "off",
    toEnv: (v) => (v === "off" ? "" : v),
    // The payload's `effective`: the canonical value that runs (the Algo Labs cockpit reads it as the row's value in
    // force); `effective_surfaces`: per surface { requested, effective, on_path_built, note }.
    effective: (value) => alIntegrationEffectiveValue(value === "off" ? "" : value),
    effective_surfaces: (value) => alIntegrationEffective(value === "off" ? "" : value)
  }),
  entry({
    // PR-G2.1: src/decision-engine.mjs councilSkipBlockedEnabled.
    key: "COUNCIL_SKIP_BLOCKED", label: "Skip the council when both sides are blocked", group: "agents",
    description: "On: a bar whose long and short sides both fail their guardrails is a WAIT without a council call (skipped_both_sides_blocked), saving a model call. Off: the council is asked on every bar, blocked or not; it still cannot trade a blocked side.",
    values: ["on", "off"], default_value: "off", config_value: "on", read: offUnlessOn
  }),
  // ---- Trading-mode evidence (MS2, src/mode-shadow.mjs)
  entry({
    key: "MODE_SHADOW_EVIDENCE", label: "Shadow per-mode evidence", group: "modes",
    description: "MS2: each mode not in force is decided deterministically at every 15m decision, for the mode selector's evidence only; off writes no shadow row and the selector reads live setups alone.",
    values: ["on", "off"], default_value: "on", config_value: null, read: onUnlessOff
  }),
  entry({
    // PR-ALI0 (#943): left to its code default ("on") in wrangler.jsonc to keep a text binding free (TB-1).
    key: "MODE_PROBATION", label: "Mode probation", group: "modes",
    description: "MS2: a switch to a mode with fewer than 31 live setups trades at half the risk on Omega's new orders of that mode until it passes or fails; off: full risk.",
    values: ["on", "off"], default_value: "on", config_value: null, read: onUnlessOff
  }),
  // ---- Liquidity lens and calendar
  entry({
    // NEWS_GEOPOLITICS_MODE (src/news-geopolitics.mjs; owner 2026-12-05, "pastikan geo politic juga menjadi issue
    // related"): News Daily's TLDR feeds the strategy engine (riskChecks, the swing sentiment veto), so "on" changes its
    // news input. Not an era switch (no ENGINE_CODE file changes). The news Worker tags the headlines under its own var.
    key: "NEWS_GEOPOLITICS_MODE", label: "Geopolitical news", group: "lens",
    description: "The owner, 2026-12-05: \"pastikan geo politic juga menjadi issue related\". The news Worker tags a headline about war, military escalation, sanctions, attacks or a ceasefire GEOPOLITICS (before, such a headline was dropped unless it named gold, oil or the dollar), and keeps them in a list of their own beside the market headlines (under on, one list, and GDELT is also asked for geopolitical, sanctions and safe haven). on: those headlines are news like any other: they enter the hour's articles, News Daily's tags and its TLDR (which the strategy engine reads), and the News Analyst reads geopolitical risk as gold news (escalation usually supports gold as a safe haven, de-escalation usually weighs on it). record: nothing the engine reads changes (the hour's articles, the tags and the TLDR input are as under off); the headlines are stored beside them and shown on Nexus (Fundamental › News › Headlines, the Geopolitics filter). off: as before; geopolitical-only headlines are left out.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    key: "LIQUIDITY_WITNESS", label: "Liquidity card for the council", group: "lens",
    description: "B15: lens B's LIQUIDITY card beside the signal sources, for the council only (never the weighted majority rule, the guardrails or the weights); off: no card and the council's prompt as before.",
    values: ["on", "off"], default_value: "on", config_value: null, read: onUnlessOff
  }),
  entry({
    key: "LENS_ROOM_LINE", label: "Liquidity conditions in the rooms", group: "lens",
    description: "B16: conditions lets the risk desk and the moderator read lens B's liquidity conditions (plain words, no price); brief keeps the brief's line only. No model call is added either way.",
    values: ["conditions", "brief"], default_value: "conditions", config_value: null, read: (raw) => (s(raw) === "brief" ? "brief" : "conditions")
  }),
  entry({
    key: "LENS_LEVEL_READINGS", label: "Lens B skip and hold readings", group: "lens",
    description: "B19: on records and scores lens B's skip readings (a limit-council skip on liquidity_sweep_against) and hold readings (a stop moved to a lens B level); reported only, never in the automatic floor. Off stops both; no trading behaviour changes either way.",
    values: ["on", "off"], default_value: "on", config_value: null, read: onUnlessOff
  }),
  entry({
    key: "CALENDAR_CONTRARIAN", label: "Calendar contrarian drift", group: "lens",
    description: "The Calendar Agent: a release kind whose gold drifted against the consensus significantly takes a directional score the other way; off holds the score at 0.",
    values: ["on", "off"], default_value: "off", config_value: "on", read: offUnlessOn
  }),
  entry({
    // CALENDAR_PRIMARY_MODE (src/econ-calendar.mjs calendarPrimaryMode; owner 2026-12-16, brief 2 item B): which calendar
    // the event-risk gate reads first. Not an era switch (no Omega setting) and no mode-evidence restart: the council's
    // rules are unchanged; only the gate's events change under on.
    key: "CALENDAR_PRIMARY_MODE", label: "Calendar primary source (MQL5 or ForexFactory)", group: "lens",
    description: "Which calendar the event-risk gate, the strategy's caution, the EA blackout, the Position Manager and the council's calendar read first. off: ForexFactory, the broker's MQL5 calendar only as the fallback when the ForexFactory copy misses the week. record: the same gate, and once an hour the MQL5 calendar is compared with the ForexFactory copy (counts by impact, matched, MQL5-only and ForexFactory-only titles, time and impact mismatches; no value), shown on GET /api/calendar. on: MQL5 first while it is fresh (its last payload at most 30 minutes old), the same-series ForexFactory twin's title, forecast and previous carried so the Calendar Agent's consensus reads as before; ForexFactory when MQL5 is stale, empty or unread. Price-free.",
    values: ["on", "record", "off"], default_value: "off", config_value: "record", read: (raw) => { const v = s(raw); return ["on", "record", "off"].includes(v) ? v : "off"; }
  }),
  entry({
    // PR-G2.1: src/ea-signal.mjs blackoutBeforeMinutes (the window blackoutWindow puts before a high-impact event).
    key: "BLACKOUT_BEFORE_MINUTES", label: "Event blackout: minutes before", group: "lens",
    description: "The EA opens no new trade this many minutes before a high-impact calendar event (30 to 240, in steps of 15). BLACKOUT_MINUTES, when set in the config, still sets both sides and wins.",
    values: { type: "number", min: 30, max: 240, step: 15, unit: "minutes" }, default_value: "120", config_value: null, read: (raw) => String(minutesOf(raw, 120))
  }),
  entry({
    // PR-G2.1: src/ea-signal.mjs blackoutAfterMinutes (the window after the event; 0 is none).
    key: "BLACKOUT_AFTER_MINUTES", label: "Event blackout: minutes after", group: "lens",
    description: "The EA opens no new trade this many minutes after a high-impact calendar event (0 to 90, in steps of 15; 0 is none). BLACKOUT_MINUTES, when set in the config, still sets both sides and wins.",
    values: { type: "number", min: 0, max: 90, step: 15, unit: "minutes" }, default_value: "30", config_value: null, read: (raw) => String(minutesOf(raw, 30))
  }),
  // ---- Knowledge and shadow arms
  entry({
    key: "SHADOW_KNOWLEDGE_ENABLED", label: "Learned-note shadow arm", group: "knowledge", emergency_stop: true,
    description: "Aether's learned notes tested in shadow (an extra opening call per agent, capped per hour), never in a live prompt; off stops the arm at once. Shown as on/off; the variable holds true/false.",
    values: ["on", "off"], default_value: "off", config_value: "on", read: (raw) => (s(raw) === "true" ? "on" : "off"),
    toEnv: (v) => (v === "on" ? "true" : "false")
  }),
  entry({
    key: "KNOWLEDGE_VERDICT_POSTS", label: "Knowledge verdicts to the platform", group: "knowledge",
    description: "KA2: the arm's verdicts posted to the platform for Aether's curator; needs the learned-note shadow arm on.",
    values: ["on", "off"], default_value: "off", config_value: "on", read: (raw) => (s(isSet(raw) ? raw : "off") === "on" ? "on" : "off")
  }),
  entry({
    key: "OWNER_CORRECTIONS", label: "Owner corrections to the platform (H3f)", group: "knowledge",
    description: "HAIC H3f: the owner's ratings and corrections of Nexus outputs (POST /omega/api/correction) stored here with prices masked and sent to the platform as nexus-teacher; off records and sends nothing. Never changes a parameter, a weight or a gate.",
    values: ["on", "off"], default_value: "off", config_value: null, read: offUnlessOn
  }),
  entry({
    key: "CONFIDENCE_CALIBRATION_MODE", label: "Council confidence calibration (per model)", group: "knowledge",
    description: "Owner-approved P0 2026-12-02 (after the council incident since 11-30): each council model's raw confidence is calibrated on its own closed outcomes in the Signal Ledger (Platt scaling, refitted hourly; a model with fewer than 50 outcomes is refused; the newest 30% held out; target ECE at most 0.05; pre-registered). record stores the calibrated value beside the raw one and changes nothing; on makes the confidence guard read the calibrated value, only for a model with at least 50 outcomes and held-out ECE at most 0.05; off computes nothing. decision.min_confidence stays 0.40 in every mode.",
    values: ["off", "record", "on"], default_value: "record", config_value: null, read: (raw) => { const v = s(raw); return ["off", "record", "on"].includes(v) ? v : "record"; }
  }),
  entry({
    key: "ROUTER_DECISION", label: "Model router: decision and conclusions (CL1 PR2)", group: "knowledge", emergency_stop: true,
    description: "CL1 PR2: the decision council and the War Room, timeframe-room and Macro Room conclusions ask Reflection's Beam first (free; xauusd's share 6M input and 600k output tokens a day, 30 a minute), then their Workers AI model as before (the Claude Haiku step was removed on 2026-12-14). Any timeout, 429, 5xx, refusal, cut-off or invalid answer, paid sign or cap goes to the next step, so the decision is never empty. A provider with validity under 95% or timeouts over 2% in a day is rolled back for that role (Telegram) until this switch goes off and on again. off: Workers AI only, as before.",
    values: ["on", "off"], default_value: "off", config_value: null, read: offUnlessOn
  }),
  entry({
    key: "ROUTER_TEXT", label: "Model router: news and text roles (CL1 PR2)", group: "knowledge", emergency_stop: true,
    description: "CL1 PR2: the News Daily TLDR and the plain-language rewrite of a decision ask Beam first, then the text role's Workers AI model (the Claude Haiku step was removed on 2026-12-14), with the same caps, fallbacks and rollback as ROUTER_DECISION. off: Workers AI only, as before.",
    values: ["on", "off"], default_value: "off", config_value: null, read: offUnlessOn
  }),
  entry({
    key: "MODEL_GBM_CONNECT", label: "Decision model (GBM) to the council (MA1 b)", group: "knowledge",
    description: "MA1 (b): the daily decision model (LightGBM) may reach the Decision Engine council as advice once its own prospective record passes the baseline's gate (300 decisions per side, p < 0.05, AUC ≥ 0.55; a model older than 48 hours never). off: the gate still runs and records would_promote, nothing reaches the council. With both models connected, the one with the higher worse-side skill advises (a tie: the baseline). The guardrails still decide what can trade.",
    values: ["on", "off"], default_value: "off", config_value: null, read: offUnlessOn
  }),
  entry({
    // MODEL_BASELINE_REGULARIZED (src/model-baseline.mjs; #1036, registered 2026-12-15): the baseline's trainer. Not an era
    // switch and no mode-evidence restart: it changes how the daily baseline model is fitted, not a decision rule. Code
    // default off, wrangler "on" (owner 2026-12-15: "Keduanya on sekarang"). The rule is modelBaselineRegularizedMode's; test FS-2 pins the two equal.
    key: "MODEL_BASELINE_REGULARIZED", label: "Baseline model: regularized trainer", group: "knowledge",
    description: "The daily baseline model's trainer. on: features that move together (correlation above 0.92) are pruned, the ridge strength and a shrinkage toward the base rate are chosen on a purged validation split, and the model's probabilities are shrunk and kept inside 1% to 99%. off (the default): the plain logistic fit, as before. Takes effect at the next retrain; a model reaches the council only through its own promotion gate.",
    values: ["on", "off"], default_value: "off", config_value: "on", read: offUnlessOn
  }),
  // RSI-1 P1 (docs/RFC_RSI1_RECURSIVE_SELF_IMPROVEMENT.md, owner 2026-12-06): the improvement ledger's switch. The rule is
  // rsiMode's (src/improvement-ledger.mjs); test RSI-FS pins the two equal. Not an era switch and no mode-evidence restart:
  // it only records, it changes no loop, decision or timing.
  entry({
    key: "RSI_MODE", label: "Self-improvement ledger (RSI-1)", group: "knowledge",
    description: "RSI-1 P1: record writes one improvement_ledger row each time a self-improvement loop (signal source weights, council knobs, room guardrail, lens weights, agent status, confidence and pattern calibration, plan learner, Omega policy, learned knowledge, breakers) applies or rolls back a change, closes each row with its realised effect once its window ends, and builds the weekly RSI report (Monday, GET /api/rsi/report). Records only: no loop, decision or timing changes. off writes nothing.",
    values: ["record", "off"], default_value: "off", config_value: "record", read: (raw) => (s(raw) === "record" ? "record" : "off")
  }),
  // Activity clock (src/tau-clock.mjs, owner 2026-12-12): the rule is tauClockMode's; test FS-2 pins the two equal.
  // Not an era switch and no mode-evidence restart: it only records. There is no "on".
  entry({
    key: "TAU_CLOCK_MODE", label: "Activity clock (tau)", group: "knowledge",
    description: "record stamps each 15m decision with the feed's activity clock (the bar's clock rate against its seasonal expectation, tau since the day roll, and each signal source's age in minutes and in tau) and fills GET /api/tau-clock. Price-free and record-only: no decision, guardrail, council, Omega or EA path reads it. off computes and reads nothing.",
    values: ["record", "off"], default_value: "off", config_value: "record", read: (raw) => (s(raw) === "record" ? "record" : "off")
  }),
  // Outcome scoring v4 (src/outcome-scoring-v4.mjs, owner 2026-12-13): the rule is outcomeScoringV4Mode's; test SV4-8 pins
  // the two equal. Not an era switch and no mode-evidence restart: it only records, beside v3. There is no "on".
  entry({
    key: "OUTCOME_SCORING_V4_MODE", label: "Outcome scoring v4 (R, calibration)", group: "knowledge",
    description: "record scores the calls v3 scored again, on the same feed bars: in R against a fixed ladder (stop 1 x ATR, targets 1R and 2R, 8 bars) and the plan's own geometry where the call has a plan, with the Brier score and reliability buckets of the stated confidence, Wilson 95% intervals on hit rates, a bootstrap 95% CI on the mean R, and splits by regime and session (its own table, GET /api/scorecards/v4). Price-free and record-only: allocation, reputation, the weighted majority rule and every decision keep reading v3. off computes and writes nothing.",
    values: ["record", "off"], default_value: "off", config_value: "record", read: (raw) => (s(raw) === "record" ? "record" : "off")
  }),
  entry({
    key: "RSI_META_MODE", label: "Meta-evaluator (RSI-1 L2)", group: "knowledge",
    description: "RSI-1 P2: record computes, for each self-improvement loop, its realised value, hit rate, regret and oscillation from the improvement ledger, the L2 actions (step size, window, freeze, order) and the holdout score, and stores them (GET /api/rsi/report). Never applied: no loop, decision or timing changes. off computes nothing.",
    values: ["record", "off"], default_value: "off", config_value: "record", read: (raw) => (s(raw) === "record" ? "record" : "off")
  }),
  entry({
    key: "RSI_BREAKER_MODE", label: "Drawdown breaker (RSI-1)", group: "knowledge",
    description: "RSI-1 P2: record computes the global drawdown breaker (the last 20 closed trades at -6 R or worse, or an account 10 % below its peak) and keeps its state and events; it would freeze the loops' apply steps. Never applied, never touches trading. off computes nothing.",
    values: ["record", "off"], default_value: "off", config_value: "record", read: (raw) => (s(raw) === "record" ? "record" : "off")
  }),
  // ---- Omega engine, the owner's settings (D1 omega_settings; the Omega settings page's write path)
  entry({
    key: "profit_lock_gate", label: "Profit-lock gate", group: "omega", worker: "omega", write: "omega-settings", resolve: "omega-settings", era_switch: true,
    description: "SLG1: no stop moves into profit until the position's MFE on closed bars of its mode's timeframe reaches the mode's threshold; legacy: the earlier locks.",
    values: ["on", "legacy"], default_value: "on", config_value: null, read: (raw) => raw
  }),
  entry({
    key: "change_thresholds", label: "Change thresholds", group: "omega", worker: "omega", write: "omega-settings", resolve: "omega-settings", era_switch: true,
    description: "CH1: a confluence or confidence change acts only past its threshold, per trigger (conf, tpw, limit, skip, stance); a trigger left off uses the earlier rule.",
    values: { tokens: CHANGE_TOKENS }, default_value: [...CHANGE_TOKENS], config_value: null,
    // Stored as the on-list ("conf,tpw,…") or "off" (src/change-thresholds.mjs changeTokens).
    read: (raw) => { if (!isSet(raw)) return [...CHANGE_TOKENS]; const v = s(raw); if (v === "" || v === "off" || v === "none") return []; if (v === "on" || v === "all") return [...CHANGE_TOKENS]; const parts = v.split(/[\s,]+/).filter(Boolean); if (!parts.length || parts.some((p) => !CHANGE_TOKENS.includes(p))) return [...CHANGE_TOKENS]; return CHANGE_TOKENS.filter((t) => parts.includes(t)); },
    toEnv: (on) => (on.length ? CHANGE_TOKENS.filter((t) => on.includes(t)).join(",") : "off")
  }),
  entry({
    key: "pm_fast_1m", label: "1m fast-protect layer", group: "omega", worker: "omega", write: "omega-settings", resolve: "omega-settings", era_switch: true,
    description: "PM-1M: the fast TP anticipation and loss reduction on closed broker M1 bars; off: the engine as before.",
    values: ["on", "off"], default_value: "on", config_value: null, read: (raw) => raw
  }),
  entry({
    key: "reentry_1m", label: "1m re-entry after a lock stop", group: "omega", worker: "omega", write: "omega-settings", resolve: "omega-settings", era_switch: true,
    description: "RE1: one re-entry of a setup a break-even or lock stop closed, when a closed broker 1m bar closes back beyond the lock; off: the engine as before.",
    values: ["on", "off"], default_value: "on", config_value: null, read: (raw) => raw
  }),
  entry({
    key: "limit_supersede", label: "Newer signal supersedes a resting limit", group: "omega", worker: "omega", write: "omega-settings", resolve: "omega-settings", era_switch: true,
    description: "SS1: a newer same-side signal deletes Omega's older resting, unfilled limit, then goes through every gate; off: the engine as before.",
    values: ["on", "off"], default_value: "on", config_value: null, read: (raw) => raw
  }),
  entry({
    key: "cd_gate", label: "Confidence-drop gate (CDG)", group: "omega", worker: "omega", write: "omega-settings", resolve: "omega-settings", era_switch: true,
    description: "CDG: a confidence drop closes a winner only where the learned gate passes for the agent, side and drop bucket (lift >= 0.10 over n >= 30); every other drop is held. Reverts itself to off once if its first 15 outcomes average worse than the earlier rule; off: the engine as before.",
    values: ["on", "off"], default_value: "on", config_value: null, read: (raw) => raw
  }),
  entry({
    // Z3a (owner-set only; Aether's policy, its rollback and Z5's breaker never write it): OMEGA_DEFAULTS.zone_mgmt,
    // settingsFrom's check and ERA_SWITCHES' entry. Z3b adds omega_pm and Z4 full.
    key: "zone_mgmt", label: "Zone-typed management (Z3a)", group: "omega", worker: "omega", write: "omega-settings", resolve: "omega-settings", era_switch: true,
    description: "Z3a: omega moves SL+ behind the position's own decisive demand or supply zone (at most 0.15-0.30R looser than today's, never below the lock) and the trailing TP to a decisive opposing zone at most one zone further; one modify per position per 3 minutes across this and the 1m fast layer. off: the engine as before (the documented rollback). The owner's switch only.",
    values: ["off", "omega"], default_value: "off", config_value: null, read: (raw) => raw
  }),
  entry({
    // Z6 (owner 2026-11-26: "Langsung signal + zone_sd"; owner-set only: Aether's policy and its rollback never write
    // it): OMEGA_DEFAULTS.zone_sd, settingsFrom's check and ERA_SWITCHES' entry.
    key: "zone_sd", label: "Supply/demand box levels in management (Z6)", group: "omega", worker: "omega", write: "omega-settings", resolve: "omega-settings", era_switch: true,
    description: "Z6: on lets the signal's /sd box levels into SL+ (only ever tighter than without them, a box counts as passed once wholly passed), the trailing TP (only ever nearer) and the TP ladder's rungs (at a box's far edge); the Position Council still sees 12 levels. off drops them: the engine as before. The owner's switch only.",
    values: ["on", "off"], default_value: "on", config_value: null, read: (raw) => raw
  }),
  entry({
    // E1 (owner 2026-11-27): OMEGA_DEFAULTS.limit_first, settingsFrom's check and ERA_SWITCHES' entry (src/limit-first.mjs).
    key: "limit_first", label: "Limit-first for pullback strategies (E1)", group: "omega", worker: "omega", write: "omega-settings", resolve: "omega-settings", era_switch: true,
    description: "E1: with entry_order limit or council, a pullback strategy (zone pullback, break and retest) always rests a limit 0.1 ATR(1H) behind its entry or inside its own demand/supply zone, never a market order; the council's skip stays a skip. Reverts itself to off once if its first 30 closed trades average worse than the plan replay at the plan's own entry. off: the engine as before.",
    values: ["on", "off"], default_value: "on", config_value: null, read: (raw) => raw
  }),
  entry({
    // LF-CONF (owner 2026-12-06: "pullback harusnya tidak limit first jika confidence tertentu"): OMEGA_DEFAULTS.limit_first_conf,
    // settingsFrom's check and ERA_SWITCHES' entry (src/limit-first.mjs). Its threshold limit_first_conf_min (0.5 to 1,
    // default 0.80) is an Omega setting beside it. The owner flips; no session or policy writes it.
    key: "limit_first_conf", label: "Confident pullbacks may enter at market (LF-CONF)", group: "omega", worker: "omega", write: "omega-settings", resolve: "omega-settings", era_switch: true,
    description: "LF-CONF: with limit-first on and entry_order council, a pullback signal whose agent's confidence on its side is at least limit_first_conf_min (default 0.80) and whose entry council answered enter_market takes the market entry instead of the limit-first limit (on). A council skip stays a skip; a silent council stays limit-first. record (default) stamps what on would do in the plan notes and changes nothing; off is limit-first as before.",
    values: ["on", "record", "off"], default_value: "record", config_value: null, read: (raw) => raw
  })
]);

export const FEATURE_SWITCH_KEYS = Object.freeze(FEATURE_SWITCHES.map((e) => e.key));
/** Pure: the registry entry of a key, or null. */
export function switchByKey(key) {
  return typeof key === "string" ? FEATURE_SWITCHES.find((e) => e.key === key) ?? null : null;
}
export const isTokens = (e) => !Array.isArray(e?.values);
/** Pure: the panel value of a raw value (unset: the code default). */
export function readSwitch(e, raw) {
  if (!isSet(raw)) return isTokens(e) ? [...e.default_value] : e.default_value;
  return e.read(raw);
}
/** Pure: the env (or stored) form of a panel value. */
export const envForm = (e, value) => (typeof e.toEnv === "function" ? e.toEnv(value) : value);

/**
 * Pure: a value the owner may set, normalized ({ value } in the panel form, token lists in token order), or
 * { error: "invalid_value" }. Token lists take the on-list: an array of tokens or a comma-separated text ("" is none).
 */
export function normalizeValue(e, value) {
  if (isTokens(e)) {
    const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\s,]+/).filter(Boolean) : null;
    if (!list || list.some((t) => typeof t !== "string" || !e.values.tokens.includes(t.trim().toLowerCase()))) return { error: "invalid_value" };
    const on = new Set(list.map((t) => t.trim().toLowerCase()));
    return { value: e.values.tokens.filter((t) => on.has(t)) };
  }
  // A number row (PR-G2.1) takes a number or its text: one of its steps, exactly.
  if (e.number && typeof value === "number" && Number.isFinite(value)) value = String(Math.round(value * 1e6) / 1e6);
  if (typeof value !== "string") return { error: "invalid_value" };
  const v = value.trim().toLowerCase();
  // A row with its own grammar (AL_INTEGRATION: `accepts`) takes any value the grammar accepts; `values` lists its parts.
  return (typeof e.accepts === "function" ? e.accepts(v) : e.values.includes(v)) ? { value: v } : { error: "invalid_value" };
}

/**
 * Pure: is a stored override of `e` valid? Its value must be the env form of a value the panel may set, exactly (an
 * override the panel could not have written, a config-only value, a read-only or an Omega-settings key, is not).
 */
export function validOverride(e, o) {
  if (!e || e.read_only || e.write !== "feature-switch" || !o || typeof o !== "object" || typeof o.value !== "string") return false;
  const v = e.read(o.value);
  const allowed = isTokens(e) ? true : typeof e.accepts === "function" ? e.accepts(v) : e.values.includes(v);
  return allowed && envForm(e, v) === o.value;
}

/** Pure: the stored overrides document ({} when empty or unreadable as JSON). */
export function parseOverrides(raw) {
  try { const d = typeof raw === "string" ? JSON.parse(raw) : raw; return d && typeof d === "object" && !Array.isArray(d) ? d : {}; } catch { return {}; }
}

/**
 * Pure: the env patch of the overrides ({ KEY: env form } for every valid override copied onto env) and the keys
 * ignored (unknown, invalid, read-only or not FS1's to store). AGENT_VETO_RULE's override is valid but not copied: its
 * resolution is SV1b's (the owner's force before the automatic revert).
 */
export function overridePatch(doc) {
  const patch = {}, ignored = [];
  for (const [key, o] of Object.entries(parseOverrides(doc))) {
    const e = switchByKey(key);
    if (!validOverride(e, o)) { ignored.push(key); continue; }
    if (e.resolve === "env") patch[key] = o.value;
  }
  return { patch, ignored };
}

/**
 * Pure: an env row's value in force: the owner's override, then the env (wrangler) value, then the code default.
 * { value, source: "override" | "config" | "default", set_by, set_at }.
 */
/**
 * Pure: a switch's raw value in the env: its own key when set, else (an entry with `list: { var, name }`) its pair in that
 * comma list of name=value (SW3_CONSUMERS, src/sw3-consumers.mjs; test SW3C pins the two readings equal), else undefined.
 */
export function envRawOf(e, env) {
  const own = env?.[e.key];
  if (isSet(own) && String(own).trim() !== "") return own;
  if (!e?.list) return own;
  for (const pair of String(env?.[e.list.var] ?? "").split(",")) {
    const [k, v] = pair.split("=").map((x) => String(x ?? "").trim().toLowerCase());
    if (k === e.list.name && v) return v;
  }
  return own;
}

export function resolveEnvSwitch(e, { override = null, env = {} } = {}) {
  if (validOverride(e, override)) return { value: readSwitch(e, override.value), source: "override", set_by: roleWord(override.actor), set_at: isoOrNull(override.at) };
  const raw = envRawOf(e, env);
  if (isSet(raw)) return { value: readSwitch(e, raw), source: "config", set_by: null, set_at: null };
  return { value: readSwitch(e, undefined), source: "default", set_by: null, set_at: null };
}

/** Pure: who set a value, as a role word (never an email or an identity): owner, aether, agent or system. */
export function roleWord(actor) {
  const a = String(actor ?? "").trim();
  if (!a) return null;
  if (/^aether/i.test(a)) return "aether";
  if (a.startsWith("agent:") || a === "agent") return "agent";
  if (a === "system") return "system";
  return "owner";
}
export const isoOrNull = (v) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : Number.isFinite(v) ? new Date(v).toISOString() : null);

/** Pure: the payload's values field: the allowed values, or for a token list { type, tokens, on } (the tokens ON). */
export function valuesField(e, value) {
  return isTokens(e) ? { type: "tokens", tokens: [...e.values.tokens], on: Array.isArray(value) ? [...value] : [] } : [...e.values];
}

/** Pure: one payload row (exactly the shape promised to the panel). */
export function switchRow(e, { value, source, config_value = null, set_by = null, set_at = null }) {
  return {
    key: e.key, label: e.label, description: e.description, group: e.group, worker: e.worker,
    values: valuesField(e, value), value: Array.isArray(value) ? [...value] : value, source,
    config_value: Array.isArray(config_value) ? [...config_value] : config_value, default_value: Array.isArray(e.default_value) ? [...e.default_value] : e.default_value,
    set_by: set_by == null ? null : roleWord(set_by), set_at: set_at ?? null,
    era_switch: e.era_switch, restarts_mode_evidence: e.restarts_mode_evidence, emergency_stop: e.emergency_stop, read_only: e.read_only, write: e.write,
    // Algo Labs cockpit: a row whose requested value can differ from what runs (AL_INTEGRATION) states both.
    ...(typeof e.effective === "function" ? { effective: e.effective(value) } : {}),
    ...(typeof e.effective_surfaces === "function" ? { effective_surfaces: e.effective_surfaces(value) } : {}),
    // PR-G2.1: a number row's bounds and step, for a slider (its `values` already list every step as text).
    ...(e.number ? { number: { ...e.number } } : {})
  };
}

/** Pure: a value in words for a Telegram line (token lists "tp, stop" or "none"). */
export const valueText = (v) => (Array.isArray(v) ? (v.length ? v.join(", ") : "none") : String(v ?? "unset"));
