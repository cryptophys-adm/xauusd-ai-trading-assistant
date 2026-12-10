// SW3 3b (docs/RFC_SW3_TECHNICAL_CONFLUENCE.md §2b): one text binding for the four confluence consumers, so the AI Worker
// stays under Cloudflare's 128 text bindings (the ROOM_RUNS_READERS and AL_INTEGRATION pattern). `SW3_CONSUMERS` is a comma
// list of `consumer=mode` pairs (conf_drop, key_level, strategy, pm; off | record | on). Each consumer's own var
// (TC_CONF_DROP_MODE, TC_KEY_LEVEL_MODE, TC_STRATEGY_MODE, TC_PM_MODE), when set, wins over the list, and so does an FS1
// override (withFeatureSwitches writes it to the consumer's own key). Neither set: the code default "off".
export const SW3_CONSUMERS_VAR = "SW3_CONSUMERS";
/** The consumer's name in the list, by its own var. */
export const SW3_CONSUMER_NAMES = Object.freeze({ TC_CONF_DROP_MODE: "conf_drop", TC_KEY_LEVEL_MODE: "key_level", TC_STRATEGY_MODE: "strategy", TC_PM_MODE: "pm" });

/** Pure: the list as { name: value } (raw strings, trimmed, lower case); unknown or malformed pairs are dropped. */
export function sw3ConsumersOf(env) {
  const out = {};
  for (const pair of String(env?.[SW3_CONSUMERS_VAR] ?? "").split(",")) {
    const [k, v] = pair.split("=").map((x) => String(x ?? "").trim().toLowerCase());
    if (k && v && Object.values(SW3_CONSUMER_NAMES).includes(k)) out[k] = v;
  }
  return out;
}

/** Pure: a consumer's raw mode: its own var when set, else its pair in SW3_CONSUMERS, else undefined. */
export function sw3RawMode(env, key) {
  const own = env?.[key];
  if (own !== undefined && own !== null && String(own).trim() !== "") return own;
  const name = SW3_CONSUMER_NAMES[key];
  return name ? sw3ConsumersOf(env)[name] : undefined;
}
