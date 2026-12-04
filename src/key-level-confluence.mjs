// Key levels that meet SMC/ICT (the owner 2026-12-04: "yang diminta itu hanya tampilkan key level di omega yang titiknya
// bertemu dengan smc/ict karena kalau sekarang sangat noise dan berimpitan"; then "cta post juga pakai filter
// supply/demmand yang bertemu smc/ict"). One pure selection for the Omega chart (GET /api/conclusion/global's
// key_level_confluence) and the public analysis CTA posts from (src/public-analysis.mjs), so both show the same set.
// Display and public only: no decision, plan, guardrail or switch reads it.
//
// The SMC/ICT zones are KEY_LEVEL_SET's (src/key-level-set.mjs): under "record" the strategy carries them beside the
// live set (strategy.key_level_set.reading.zones); under "smc_ict" they are the live set itself (strategy.key_levels,
// marked key_level_set: "smc_ict"). Under "all" there are none and nothing changes anywhere.
//
// The rule: a Key Level Agent candidate is kept when its band meets an SMC/ICT zone (inclusive: touching edges meet);
// it takes the basis, chart and side of the zone it meets (the highest timeframe when several do), every zone's tag
// ("1H OB"), and worn when any of them is worn. Same-role kept bands that meet merge into one (lowest low to highest
// high, the stronger strength, the tags joined; the highest-timeframe basis kept). Sorted by price, highest first.

export const KEY_LEVEL_CONFLUENCE_VERSION = "cryptophys.key-level-confluence.v1";
/** The public analysis's zone_set when its zones are this selection. */
export const ZONE_SET = "smc_ict_confluence";
export const NO_CONFLUENCE_NOTE = "no SMC/ICT confluence";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const BASIS_WORD = Object.freeze({ ob: "OB", breaker: "breaker", fvg: "FVG", sd_confirmed: "OB+SD" });
const TF_RANK = Object.freeze({ "15m": 1, "1H": 2, "4H": 3, "1D": 4, "1W": 5 });
const STRENGTH_RANK = Object.freeze({ weak: 1, medium: 2, strong: 3 });
const meets = (a, b) => a.low <= b.high && b.low <= a.high;
const isWorn = (z) => z?.ds?.freshness === "worn" || z?.freshness === "worn" || z?.worn === true;
const band = (z) => z && isNum(z.low) && isNum(z.high) && z.low <= z.high;

/** Pure: the SMC/ICT zones the strategy carries (KEY_LEVEL_SET record or smc_ict), or null under "all". */
export function smcIctZonesOf(strategy) {
  const kls = strategy?.key_level_set;
  // smc_ict and smc_ict_confluence: the live set is already the SMC/ICT one (the confluence reading's own zones).
  const live = strategy?.key_levels?.key_level_set;
  const list = kls?.mode === "record" ? kls?.reading?.zones : live === "smc_ict" || live === "smc_ict_confluence" ? strategy?.key_levels?.zones : null;
  return Array.isArray(list) ? list.filter(band) : null;
}

/** Pure: an SMC/ICT zone's tag ("1H OB", "4H FVG", "15m breaker"). */
export function smcTag(z) {
  const basis = BASIS_WORD[String(z?.basis ?? "")] ?? "zone";
  return z?.tf ? `${z.tf} ${basis}` : basis;
}

/**
 * Pure: the candidates of `keyLevels` (the Key Level Agent's reading) that meet a zone of `smcZones`, merged (see the
 * header). Each: the candidate's own fields with low, high and price of the merged band, basis, tf and side of its
 * highest-timeframe SMC/ICT zone, tags, worn and merged (how many candidates it holds). [] without zones.
 */
export function keyLevelConfluence(keyLevels, smcZones) {
  const smc = (Array.isArray(smcZones) ? smcZones : []).filter(band);
  if (!smc.length) return [];
  const hits = [];
  for (const z of (Array.isArray(keyLevels?.candidates) ? keyLevels.candidates : [])) {
    if (!band(z)) continue;
    const met = smc.filter((s) => meets(z, s)).sort((a, b) => (TF_RANK[b.tf] ?? 0) - (TF_RANK[a.tf] ?? 0));
    if (!met.length) continue;
    const top = met[0];
    hits.push({ ...z, basis: top.basis ?? null, tf: top.tf ?? null, side: top.side ?? null, tags: [...new Set(met.map(smcTag))], worn: met.some(isWorn), merged: 1 });
  }
  const out = [];
  for (const z of hits.sort((a, b) => a.low - b.low)) {
    const into = out.find((o) => (o.role ?? "") === (z.role ?? "") && meets(o, z));
    if (!into) { out.push({ ...z }); continue; }
    into.low = Math.min(into.low, z.low); into.high = Math.max(into.high, z.high);
    into.price = Math.round(((into.low + into.high) / 2) * 100) / 100;
    if ((STRENGTH_RANK[z.strength] ?? 0) > (STRENGTH_RANK[into.strength] ?? 0)) into.strength = z.strength;
    if ((TF_RANK[z.tf] ?? 0) > (TF_RANK[into.tf] ?? 0)) { into.basis = z.basis; into.tf = z.tf; into.side = z.side; }
    into.tags = [...new Set([...into.tags, ...z.tags])];
    into.worn = into.worn || z.worn;
    into.merged += 1;
  }
  return out.sort((a, b) => b.high - a.high || b.low - a.low);
}

/**
 * Pure: GET /api/conclusion/global's key_level_confluence for the Omega chart and the War Room list, or null under
 * KEY_LEVEL_SET "all" (no SMC/ICT zones): { version, zone_set, zones, note } with note NO_CONFLUENCE_NOTE when none meet.
 * Prices on the feed's scale, as strategy.key_levels (the same authed response).
 */
export function keyLevelConfluenceOf(strategy) {
  const smc = smcIctZonesOf(strategy);
  if (!smc) return null;
  const zones = keyLevelConfluence(strategy?.key_levels, smc);
  return { version: KEY_LEVEL_CONFLUENCE_VERSION, zone_set: ZONE_SET, zones, note: zones.length ? null : NO_CONFLUENCE_NOTE };
}

// ---------------------------------------------------------------- KEY_LEVEL_SET "smc_ict_confluence" (engine zones)
// The owner, 2026-12-04: "key level filter baru ini menjadi zona bagi decision/signal/omega/position". Under KEY_LEVEL_SET
// "smc_ict_confluence" the strategy's key levels ARE the confluence (the decision, the EA signal, Omega's plan guard and
// the Position Manager all read strategy.key_levels). Geometry for engine use: the band where both agree, the
// intersection of the candidate and its highest-timeframe SMC/ICT zone; under CONFLUENCE_RULES.min_width_atr x ATR(1H)
// (a touch, or a sliver) the SMC/ICT zone's own band. Each zone keeps the candidate's fields (members, sources, label,
// strength) and takes the SMC/ICT zone's type, freshness and tier (ds.type / ds.freshness, basis, tf, side, tier), so
// zone_ahead, WORN_ZONE_OBSTACLE_MODE and its trend exemption read it as they read an smc_ict zone.

export const CONFLUENCE_RULES = Object.freeze({ min_width_atr: 0.1 });
const r2 = (v) => Math.round(v * 100) / 100;

/**
 * Pure: the engine's confluence zones from the Key Level Agent's reading (`reading.candidates`) and KEY_LEVEL_SET's set
 * (`set.zones`, smcIctSet's, with `set.internal_15m`), at ATR(1H) `atrH1`. Same-role zones that meet merge (as
 * keyLevelConfluence). Sorted by low.
 */
export function confluenceZones(reading, set, atrH1) {
  const smc = (Array.isArray(set?.zones) ? set.zones : []).filter(band);
  if (!smc.length || !isNum(atrH1) || atrH1 <= 0) return [];
  const internal = new Set((Array.isArray(set?.internal_15m) ? set.internal_15m : []).map((z) => `${r2(z.low)}|${r2(z.high)}`));
  const minW = CONFLUENCE_RULES.min_width_atr * atrH1;
  const hits = [];
  for (const c of (Array.isArray(reading?.candidates) ? reading.candidates : [])) {
    if (!band(c)) continue;
    const met = smc.filter((s) => meets(c, s)).sort((a, b) => (TF_RANK[b.tf] ?? 0) - (TF_RANK[a.tf] ?? 0));
    if (!met.length) continue;
    const top = met[0];
    const lo = Math.max(c.low, top.low), hi = Math.min(c.high, top.high);
    const [low, high] = hi - lo >= minW ? [lo, hi] : [top.low, top.high];
    const strength = (STRENGTH_RANK[c.ds?.strength ?? c.strength] ?? 0) >= (STRENGTH_RANK[top.ds?.strength ?? top.strength] ?? 0) ? (c.ds?.strength ?? c.strength) : (top.ds?.strength ?? top.strength);
    const worn = met.some(isWorn);
    hits.push({
      ...c, low: r2(low), high: r2(high), price: r2((low + high) / 2), candidate: true,
      ds: { ...(c.ds || {}), type: top.side ?? c.ds?.type ?? null, strength, freshness: worn ? "worn" : (top.ds?.freshness ?? c.ds?.freshness ?? "fresh"), sources: [...new Set([...(c.ds?.sources || []), ...(top.ds?.sources || [])])] },
      basis: top.basis ?? null, tf: top.tf ?? null, side: top.side ?? null,
      ...(top.tf === "15m" && internal.has(`${r2(top.low)}|${r2(top.high)}`) ? { tier: "internal" } : {}),
      tags: [...new Set(met.map(smcTag))], worn, merged: 1
    });
  }
  const out = [];
  for (const z of hits.sort((a, b) => a.low - b.low)) {
    const into = out.find((o) => (o.role ?? "") === (z.role ?? "") && meets(o, z));
    if (!into) { out.push({ ...z }); continue; }
    into.low = Math.min(into.low, z.low); into.high = Math.max(into.high, z.high); into.price = r2((into.low + into.high) / 2);
    if ((STRENGTH_RANK[z.strength] ?? 0) > (STRENGTH_RANK[into.strength] ?? 0)) into.strength = z.strength;
    if ((TF_RANK[z.tf] ?? 0) > (TF_RANK[into.tf] ?? 0)) { into.basis = z.basis; into.tf = z.tf; into.side = z.side; into.ds = { ...into.ds, type: z.ds.type }; }
    if (z.tier !== "internal" || into.tier !== "internal") delete into.tier;
    into.tags = [...new Set([...into.tags, ...z.tags])];
    into.worn = into.worn || z.worn;
    if (into.worn) into.ds = { ...into.ds, freshness: "worn" };
    into.merged += 1;
  }
  return out;
}

/**
 * Pure: the reading KEY_LEVEL_SET "smc_ict_confluence" puts in force: the Key Level Agent's reading with zones and
 * candidates = confluenceZones, the set's confirmed Z6 boxes and its liquidity targets (TP only, as smc_ict), marked
 * key_level_set: "smc_ict_confluence". The reading itself without a set.
 */
export function confluenceReading(reading, set, atrH1) {
  if (!reading || !set) return reading;
  const zones = confluenceZones(reading, set, atrH1);
  return { ...reading, zones, candidates: zones, sd_levels: set.sd_levels ?? [], liquidity_targets: set.liquidity_targets ?? [], key_level_set: "smc_ict_confluence" };
}

/** Pure: the 15m internal-tier confluence zones' bands, for WORN_ZONE_OBSTACLE_MODE's trend exemption (internal_zones). */
export const confluenceInternal = (zones) => (Array.isArray(zones) ? zones : []).filter((z) => z.tier === "internal" && z.tf === "15m").map((z) => ({ low: r2(z.low), high: r2(z.high) }));
