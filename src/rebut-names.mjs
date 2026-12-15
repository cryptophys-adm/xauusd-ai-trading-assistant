// Rebuttal targets named by the models (production 2026-11-09: "aegis_footprint_matrix",
// "macro_aether_sensors" and "the kinetic_engine" for aegis_footprint, macro_aether and
// kinetic_engine were lost as rebuts_invalid). Shared by the War Rooms and the Macro War Room.

/** "The Aegis Footprint Matrix" -> "aegis_footprint_matrix": lower case, a leading "the" dropped, non-alphanumerics as "_". */
export const nameSlug = (v) => String(v ?? "").trim().toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/**
 * Pure: each target as a bus id when its slug is the slug of an agent's id, display name (`nameOf`) or one of its other
 * spellings (`aliasesOf`: the former name, the name without its parenthetical; MN1 2026-12-15); others unchanged. An id
 * or display name always wins over another agent's alias.
 */
export function matchRebuts(rebuts, busAgents, nameOf = (id) => String(id), aliasesOf = () => []) {
  if (!Array.isArray(rebuts)) return null;
  const bySlug = new Map();
  for (const id of busAgents) for (const alias of aliasesOf(id) || []) { const k = nameSlug(alias); if (k && !bySlug.has(k)) bySlug.set(k, id); }
  for (const id of busAgents) { bySlug.set(nameSlug(id), id); bySlug.set(nameSlug(nameOf(id)), id); }
  return rebuts.map((r) => (busAgents.includes(r) ? r : bySlug.get(nameSlug(r)) ?? r));
}
