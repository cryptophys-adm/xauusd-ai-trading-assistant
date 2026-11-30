// Builds the local_computation record (`engine: "probe_mizan"`) for the latest closed 15m bar (B26, MZ1).
import { computeMizanProbe } from "../../mizan-probe/src/mizan-probe.mjs";
import { LOCAL_CALCULATION_CONTRACT_VERSION, CHART_TICKERID } from "./h1-producer.mjs";
import { ENGINE_PROVENANCE } from "./provenance.generated.mjs";

const M15_TIMEFRAME_PERIOD = "15";
const MIN_M15_BARS = 400;
const M15_WINDOW = 1000;
const M15_MS = 15 * 60 * 1000;

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const bars = (frame) => (Array.isArray(frame?.candles) ? frame.candles : []);

/**
 * Returns `{ candle_key, candle_time, bar, record }` for the latest closed 15m candle.
 * Emits `engine: "probe_mizan"`, timeframe `"15"`, comparable under `probe_mizan_hud` (including
 * `net_witness` and `prior_edge` for `probe_mizan_witness`).
 */
export function buildMizanProbeM15(bundle, { now = Date.now(), mintick = 0.001 } = {}) {
  const m15 = bars(bundle?.timeframes?.M15).slice(-M15_WINDOW);
  if (m15.length < MIN_M15_BARS) {
    throw Object.assign(new Error(`insufficient 15m history: ${m15.length} < ${MIN_M15_BARS}`), { code: "insufficient_m15_history" });
  }
  const last = m15.at(-1);
  const openMs = Date.parse(last.open_time);
  if (!finite(openMs) || Date.parse(last.close_time) > now) {
    throw Object.assign(new Error("latest 15m bar is not closed"), { code: "m15_bar_not_closed" });
  }
  if (Date.parse(last.close_time) - openMs !== M15_MS) {
    throw Object.assign(new Error("latest bar is not a 15m bar"), { code: "m15_bar_invalid" });
  }

  const probe = computeMizanProbe(bundle, { mintick });
  const candleKey = [CHART_TICKERID, M15_TIMEFRAME_PERIOD, String(openMs)].join(":");
  const candleTime = new Date(openMs).toISOString();
  const prov = ENGINE_PROVENANCE.probe_mizan;
  const mizanDep = ENGINE_PROVENANCE.mizan;

  const record = {
    schema_version: LOCAL_CALCULATION_CONTRACT_VERSION,
    engine: "probe_mizan",
    symbol: CHART_TICKERID,
    timeframe: M15_TIMEFRAME_PERIOD,
    candle_time: candleTime,
    candle_key: candleKey,
    computed_at: new Date(now).toISOString(),
    calculation_version: "probe-mizan-v1@" + prov.implementation_hash.slice(0, 12),
    values: {
      candle: probe.candle,
      comparable: probe.comparable
    },
    provenance: {
      source: "local-engines/mizan-probe m15",
      source_hash: prov.source_hash,
      implementation_hash: prov.implementation_hash,
      files: prov.files,
      dependencies: {
        mizan: {
          source_hash: mizanDep.source_hash,
          implementation_hash: mizanDep.implementation_hash
        }
      }
    }
  };

  return { candle_key: candleKey, candle_time: candleTime, bar: probe.candle, record };
}
