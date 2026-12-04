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
  const list = kls?.mode === "record" ? kls?.reading?.zones : strategy?.key_levels?.key_level_set === "smc_ict" ? strategy?.key_levels?.zones : null;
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
