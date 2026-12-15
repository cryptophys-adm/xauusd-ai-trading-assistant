// MS2 (2026-11-23): shadow per-mode evidence and the probation switch (docs/RFC_ACCOUNT_PROFILES.md §7).
//
// The daily mode selector (src/mode-selector.mjs) only had evidence for the mode that traded, so the other modes rarely
// collected enough setups. At every 15m decision the Decision Engine (src/decision-engine.mjs shadowModeDecisions) now
// re-runs only the deterministic part of its decision for each mode that is not in force, with the same witnesses and the
// same council answer; a mode that would trade writes its plans here (D1 mode_shadow_plans, one row per decision and
// mode). The plan learner (src/plan-learning.mjs) derives setups from those rows with the live setup rules, tagged
// plan_setups.source = 'shadow', and replays them on the control arm only. The mode selector is the ONLY reader of
// shadow setups; every other plan_setups reader reads source = 'live'.
//
// Switches (read like the repository's other env switches):
//   MODE_SHADOW_EVIDENCE  "on" (default) | "off": no shadow row written or derived; the selector reads live only, as before.
//   MODE_PROBATION        "on" (default) | "off": no probation and no risk scale.
// Nothing here reaches a room, a council, a price in a room, the EA or a model.
import { techConfluenceMode } from "./technical-confluence.mjs";
import { tcKeyLevelMode, TC_KEY_LEVEL_RULE_TOKEN } from "./tc-key-level.mjs";
import { tcStrategyMode, TC_STRATEGY_RULE_TOKEN } from "./tc-strategy.mjs";
import { quorumDiscountMode, QUORUM_DISCOUNT_RULE_TOKEN } from "./quorum-discount.mjs";
import { substituteGateMode, SUBSTITUTE_GATE_RULE_TOKEN } from "./substitute-gate.mjs";
import { debiasQuorumMode, DEBIAS_QUORUM_RULE_TOKEN } from "./debias-quorum.mjs";
import { mssWitnessMode, MSS_RULE_TOKEN } from "./mss-witness.mjs";
import { alGuardMode, AL_GUARD_RULE_TOKEN } from "./al-guard.mjs";
import { alLevelsMode, AL_LEVELS_RULE_TOKEN } from "./al-levels.mjs";
import { alWitnessMode, AL_WITNESS_RULE_TOKEN } from "./al-witness.mjs";
import { alFilterMode, AL_FILTER_RULE_TOKEN } from "./al-filter.mjs";
import { WITNESS_RULE_TOKEN } from "./strategy-witness.mjs";
import { keyLevelSetRuleToken } from "./key-level-set.mjs";
import { wornZoneObstacleRuleToken } from "./worn-zone-obstacle.mjs";
import { tp1KeyZoneMode, squeezeGuardEnabled, SQUEEZE_OFF_RULE, tp1MinRRuleToken, vetoesOffRuleToken } from "./strategy-engine.mjs";
import { zoneRuleToken, zoneAimRuleToken } from "./zone-types.mjs";

export function modeShadowEvidence(env) {
  return String(env?.MODE_SHADOW_EVIDENCE ?? "on").trim().toLowerCase() === "off" ? "off" : "on";
}
export function modeProbationMode(env) {
  return String(env?.MODE_PROBATION ?? "on").trim().toLowerCase() === "off" ? "off" : "on";
}

/**
 * The target rule a setup was planned under (plan_setups.rule_version, mode_shadow_plans.rule_version): TP1-KZ on or off
 * (src/strategy-engine.mjs tp1KeyZoneMode). TP1-KZ changes the geometry in every mode, so the selector counts only the
 * setups of the rule in force: its evidence restarts at TP1-KZ's deploy and the shadow refills it on every bar. TP1-KZ
 * itself did not write it; MS2 prepares the column. Z2 (2026-11-24): while the zone_ahead check is in the guardrails
 * (ZONE_PRIORITY on, ZONE_AHEAD_MODE 'trend' or 'all') the version adds "+zone_ahead@1" ("+zone_ahead@1:all"): the check
 * changes which decisions trade in every mode, so the evidence restarts at its deploy as it did at TP1-KZ's. Off or
 * 'record': the version as before. Z2b (2026-11-25): while the zone rules aim the execution plans (ZONE_PRIORITY on,
 * typed zones, a rule of ZONE_AIM_OFF still on) it adds "+zone_aim@1" (":qualified" in ZONE_AIM_TP 'qualified',
 * ":no_<token>" per rule left off): they move stops and targets in every mode, so the evidence restarts at their deploy.
 * The plans keep zone_rules (the base's distances), so a replay keeps a base arm.
 */
// PR-G2.1 (Gating phase 2): SQUEEZE_GUARD "off" (an FS1 emergency stop) changes which checks exist in every mode, so it adds
// "+squeeze_guard:off" and the evidence restarts; on (the default) adds nothing, the version as before.
// MSS witness (src/mss-witness.mjs): MSS_WITNESS_MODE "on" adds the witness to the quorum every mode's pass shares, so it
// adds "+mss_witness@1" and the evidence restarts; off and record (no change to any decision) add nothing.
// PR-G2.5: the owner's TP1 floor other than 1R adds "+tp1_min_r:<value>" (it moves every agent's TP1 and the reward check).
// PR-G2.6: any strategy veto the owner left off adds "+vetoes_off:<tokens>" (the shadow modes replay the vetoes).
// SW1 / SW1b (owner 2026-12-06: "Restart"): the STRATEGY card out of the quorum and the one MACRO witness move every mode's
// quorum, unevenly across the modes, so the version always ends with "+witness_rule@<rule>" (src/strategy-witness.mjs
// WITNESS_RULE_TOKEN) and the evidence restarts at the deploy. No switch: every version from now carries it. SW2 (the Macro
// and Technical cards) moves it again: "+witness_rule@sw2".
// KEY_LEVEL_SET (src/key-level-set.mjs): "smc_ict" changes every mode's entries and targets, so it adds
// "+key_level_set:smc_ict" and the evidence restarts; "all" and "record" (no decision changes) add nothing. "algo_labs"
// (src/kls-algo-labs.mjs) moves every mode's TP1: "+key_level_set:algo_labs".
// SW3 step 2 (TECH_CONFLUENCE_MODE "on"): the Technical lean moves with the confluence, unevenly across the modes, so the
// version adds "+tech_confluence@v1" before the witness rule and the evidence restarts; off and record add nothing.
// SW3 3b-2 (TC_STRATEGY_MODE "on"): the strategy arm's pick and plan placement move, so "+tc_strategy@v1" restarts the evidence.
// SW3 3b-1 (TC_KEY_LEVEL_MODE "on"): the plans read the ranked key zones, so "+tc_key_level@v1" restarts the evidence.
// RFC #943 stage G (AL_INTEGRATION guard "on", src/al-guard.mjs): the guard closes vetoed or hard-blocked sides before the
// council, so "+al_guard@1" restarts the evidence; off and record add nothing.
// RFC #943 (AL_INTEGRATION levels "on", src/al-levels.mjs): the plans read Algo Labs levels among the key levels, so
// "+al_levels@1" restarts the evidence; off and record add nothing.
// RFC #943 stage C (AL_INTEGRATION witness "on", src/al-witness.mjs): the Algo Labs card joins every mode's quorum, so
// "+al_witness@1" restarts the evidence; off and record add nothing.
// AL_INTEGRATION filter "on" (src/al-filter.mjs): the owner's checklist closes the sides that are not all-pass, so
// "+al_filter@1" restarts the evidence; off and record add nothing.
export const TECH_CONFLUENCE_RULE_TOKEN = "tech_confluence@v1";
export const ruleVersionOf = (env) => `tp1_kz:${tp1KeyZoneMode(env)}${[zoneRuleToken(env), zoneAimRuleToken(env), squeezeGuardEnabled(env) ? null : SQUEEZE_OFF_RULE, tp1MinRRuleToken(env), mssWitnessMode(env) === "on" ? MSS_RULE_TOKEN : null, alGuardMode(env) === "on" ? AL_GUARD_RULE_TOKEN : null, alLevelsMode(env) === "on" ? AL_LEVELS_RULE_TOKEN : null, alWitnessMode(env) === "on" ? AL_WITNESS_RULE_TOKEN : null, alFilterMode(env) === "on" ? AL_FILTER_RULE_TOKEN : null, quorumDiscountMode(env) === "on" ? QUORUM_DISCOUNT_RULE_TOKEN : null, substituteGateMode(env) === "on" ? SUBSTITUTE_GATE_RULE_TOKEN : null, debiasQuorumMode(env) === "on" ? DEBIAS_QUORUM_RULE_TOKEN : null, vetoesOffRuleToken(env), keyLevelSetRuleToken(env), wornZoneObstacleRuleToken(env), techConfluenceMode(env) === "on" ? TECH_CONFLUENCE_RULE_TOKEN : null, tcKeyLevelMode(env) === "on" ? TC_KEY_LEVEL_RULE_TOKEN : null, tcStrategyMode(env) === "on" ? TC_STRATEGY_RULE_TOKEN : null, WITNESS_RULE_TOKEN].filter(Boolean).map((t) => `+${t}`).join("")}`;

/** The probation (owner via the orchestrator, MS2): a switch to a mode with fewer live setups is one. */
export const MODE_PROBATION_RULES = Object.freeze({ min_live_setups: 31, fail_setups: 15, risk_scale: 0.5 });

export const MODE_SHADOW_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS mode_shadow_plans (
    decision_key TEXT NOT NULL, bar_close TEXT NOT NULL, decided_at TEXT NOT NULL, mode TEXT NOT NULL, side TEXT NOT NULL,
    agent TEXT, plans_json TEXT NOT NULL, atr_h1 REAL, regime TEXT, rule_version TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY (decision_key, mode)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_mode_shadow_plans_close ON mode_shadow_plans(bar_close)"
];
const ready = new WeakSet();
export async function ensureModeShadowSchema(db) {
  if (!db || ready.has(db)) return;
  for (const sql of MODE_SHADOW_SCHEMA_SQL) await db.prepare(sql).run();
  ready.add(db);
}

/**
 * Writes the shadow modes that would trade (`rows` from shadowModeDecisions: { mode, stance, agent, plans, trade }) for
 * one decision. One INSERT OR IGNORE per row (a batch when D1 has one). Never throws; returns the rows written.
 */
export async function writeShadowPlans(env, { record, rows, now = Date.now() }) {
  const db = env?.DB;
  if (!db || modeShadowEvidence(env) === "off") return 0;
  const trading = (rows || []).filter((r) => r && (r.stance === "BUY" || r.stance === "SELL"));
  if (!trading.length) return 0;
  try {
    await ensureModeShadowSchema(db);
    const rv = ruleVersionOf(env), at = new Date(now).toISOString();
    const st = trading.map((r) => db.prepare("INSERT OR IGNORE INTO mode_shadow_plans (decision_key, bar_close, decided_at, mode, side, agent, plans_json, atr_h1, regime, rule_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(record.decision_key, record.bar_close, record.decided_at, r.mode, r.stance, r.agent ?? null, JSON.stringify({ [r.stance === "BUY" ? "long" : "short"]: r.plans ?? {}, trade: r.trade ?? null }), Number.isFinite(record?.strategy?.atr_h1) ? record.strategy.atr_h1 : null, record?.context?.regime_1h ?? null, rv, at));
    if (typeof db.batch === "function") await db.batch(st); else for (const s of st) await s.run();
    return trading.length;
  } catch { return 0; }
}

/**
 * The retention (orchestrator ruling 4, MS2): shadow rows older than MODE_SHADOW_KEEP_DAYS (90) by their bar close are
 * dropped, at most MODE_SHADOW_PRUNE_MAX a run (about 300 rows a day are written, so one run keeps up). A sweep step of
 * the cron's retention line (src/index.ts, beside pruneShadowKnowledge). The plan learner reads only
 * the rows of its window (plan-learning.mjs loadShadowDecisions: 2 days, 30 at its first run), so a pruned row was
 * derived long before. The shadow setups in plan_setups stay: no sweep prunes plan_setups by age (a follow-up, not a
 * new policy here). Never throws.
 */
export const MODE_SHADOW_KEEP_DAYS = 90;
export const MODE_SHADOW_PRUNE_MAX = 5000;
export async function pruneModeShadowPlans(env, { now = Date.now(), days = MODE_SHADOW_KEEP_DAYS, max = MODE_SHADOW_PRUNE_MAX } = {}) {
  const db = env?.DB;
  if (!db) return { status: "unavailable" };
  try {
    await ensureModeShadowSchema(db);
    const cutoff = new Date(now - days * 86_400_000).toISOString();
    const r = await db.prepare("DELETE FROM mode_shadow_plans WHERE rowid IN (SELECT rowid FROM mode_shadow_plans WHERE bar_close < ? ORDER BY bar_close LIMIT ?)").bind(cutoff, max).run();
    return { status: "ok", pruned: Number(r?.meta?.changes ?? 0) };
  } catch (e) { return { status: "failed", error: e instanceof Error ? e.message : String(e) }; }
}
