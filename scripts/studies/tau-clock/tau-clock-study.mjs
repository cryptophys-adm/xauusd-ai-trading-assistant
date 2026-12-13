// Tau clock study, the runner (owner 2026-12-12: "ya, mulai studi offline τ pada seri 1m"). The method is in
// tau-core.mjs (pre-registered there). Read-only: it reads 1m bars exported by SELECT from production D1
// (corpus_bars and broker_bars_1m: minute_ms, c, tick_volume of one source) and writes aggregates only.
//
//   node scripts/studies/tau-clock/tau-clock-study.mjs --data <dir> [--out scripts/studies/tau-clock]
//     <dir>/sets.json = [{ name, rows: [[minute, close, tick_volume], ...] }], the primary venue first;
//   node scripts/studies/tau-clock/tau-clock-study.mjs --mt5-csv <file> --tag v3 [--name "..."]
//     the MT5 terminal's own M1 export (Symbols, Bars, Export Bars); the file stays out of the repository;
//   node scripts/studies/tau-clock/tau-clock-study.mjs --result <tau-clock-study.json>
//     writes the report again from a stored result (the run of 2026-12-12 computed the result beside the SELECT, with
//     this same tau-core.mjs, so no bar left the database).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { analyzeTau } from "./tau-core.mjs";
import { parseMt5Csv } from "./mt5-csv.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg("--out", "scripts/studies/tau-clock"), DATA = arg("--data"), RESULT = arg("--result"), CSV = arg("--mt5-csv"), TAG = arg("--tag", "");
const coreHash = createHash("sha256").update(readFileSync(new URL("./tau-core.mjs", import.meta.url))).digest("hex");

let result;
if (RESULT) result = JSON.parse(readFileSync(RESULT, "utf8"));
else if (DATA) result = { ...analyzeTau(JSON.parse(readFileSync(`${DATA}/sets.json`, "utf8"))), core_sha256: coreHash };
else if (CSV) {
  const text = readFileSync(CSV, "utf8"), parsed = parseMt5Csv(text);
  console.error(`mt5 csv: ${parsed.bars} bars, ${parsed.rows.length} used; break hour per week: ${parsed.weeks.map((w) => w.break_hour ?? "?").join(" ")}`);
  result = { ...analyzeTau([{ name: arg("--name", "MT5 terminal export, M1"), rows: parsed.rows }]), core_sha256: coreHash, run: `MT5 export (sha256 ${createHash("sha256").update(text).digest("hex").slice(0, 16)}), server time read from the daily break per week` };
} else { console.error("give --data <dir>, --mt5-csv <file> or --result <file>"); process.exit(2); }

const f = (x, d = 2) => (x === null || x === undefined ? "n/a" : Number(x).toFixed(d));
const ci = (c) => `${f(c.diff)} [${f(c.lo)}, ${f(c.hi)}]`;
const iso = (m) => new Date(m * 60_000).toISOString().slice(0, 16) + "Z";
const L = [];
L.push(`# Tau clock study (${result.study})`, "");
L.push("Is activity time tau (cumulative MT5 tick volume) a better clock for XAUUSD than clock time? Method and verdict rules: `tau-core.mjs` (written before the results were read). Price-free: counts, ratios and exponents only.", "");
const SFX = RESULT?.match(/(-v\d+(?:-[a-z]+)?)\.json$/)?.[1] ?? (TAG ? `-${TAG}` : "");
L.push(Array.isArray(result.options.scales) ? `Options: scales ${result.options.scales.join(", ")} minutes; segments end at a gap above ${result.options.max_gap_minutes} minutes; ${result.options.boot} day-block bootstrap resamples (seed ${result.options.seed}).` : `Options: scales and gap per set (below); ${result.options.boot} day-block bootstrap resamples (seed ${result.options.seed}).`, "");
for (const s of result.sets) {
  L.push(`## ${s.name}`, "");
  if (s.error) { L.push(`Not analysed: ${s.error.replace("1m ", "")} (${s.rows} rows).`, ""); continue; }
  if (s.options) L.push(`Scales ${s.options.scales.join(", ")} minutes; a segment ends at a gap above ${s.options.max_gap_minutes} minutes.`, "");
  L.push(`${s.rows} ${s.rows_are ?? "1m"} bars, ${iso(s.first_minute)} to ${iso(s.last_minute)}, ${s.trading_days} trading days, ${s.segments} segments, mean tick volume ${f(s.mean_volume_per_minute, 0)} per minute (data fnv ${s.data_fnv}).`, "");
  L.push(`**Verdict: ${s.verdict.label}** (tau better than clock: ${s.verdict.tau_better}; more than the time of day: ${s.verdict.live_info}).`, "");
  L.push("| scale | clock | bars | excess kurtosis | beyond 3 sigma | abs r lag-1 | RV CV | minutes p50 |", "|---|---|---|---|---|---|---|---|");
  for (const k of (s.options ?? result.options).scales) for (const c of ["clock", "seasonal", "tau"]) { const x = s.scales[k][c]; L.push(`| ${k} | ${c} | ${x.bars} | ${f(x.excess_kurtosis)} | ${f(x.beyond_3_sigma * 100, 2)}% | ${f(x.abs_r_lag1, 3)} | ${f(x.rv_cv)} | ${x.minutes_p50} |`); }
  L.push("", "Differences with the 95% day-block interval (below 0 = tau is better):", "", "| scale | against | excess kurtosis | abs r lag-1 | RV CV |", "|---|---|---|---|---|");
  for (const k of (s.options ?? result.options).scales) for (const c of ["clock", "seasonal"]) { const x = s.scales[k][`tau_minus_${c}`]; L.push(`| ${k} | ${c} | ${ci(x.excess_kurtosis)} | ${ci(x.abs_r_lag1)} | ${ci(x.rv_cv)} |`); }
  const k0 = (s.options ?? result.options).scales[0], sc = s.scales[k0];
  L.push("", `Mean squared return by UTC hour, highest / lowest (scale ${k0}): clock ${f(sc.clock.hour_var_max_over_min, 1)}, seasonal ${f(sc.seasonal.hour_var_max_over_min, 1)}, tau ${f(sc.tau.hour_var_max_over_min, 1)}.`, "");
  L.push(`Scaling (scale ${k0} bars, sums of 1 to 32): ` + ["clock", "seasonal", "tau"].map((c) => `${c} H ${f(sc.scaling[c].H, 3)}, gap ${f(sc.scaling[c].multifractal_gap, 3)}`).join("; ") + ".", "");
  const o = s.options ?? result.options, US = o.unequal_scale ?? 60, RS = o.rate_scale ?? 15, u = s.scales[US]?.unequal, cr = s.scales[RS]?.clock_rate;
  if (u) L.push(`How unequal an hour is: the volume of a ${US}-minute bar is ${f(u.clock_bar_volume_over_median.p5)}x to ${f(u.clock_bar_volume_over_median.p95)}x the median (p5 to p95; max ${f(u.clock_bar_volume_over_median.max, 1)}x). ${US} minutes of average activity take ${u.tau_bar_minutes.p5} to ${u.tau_bar_minutes.p95} minutes (p5 to p95; median ${u.tau_bar_minutes.p50}, min ${u.tau_bar_minutes.min}, max ${u.tau_bar_minutes.max}).`, "");
  if (cr) L.push(`Clock rate of a ${RS}-minute bar (volume / seasonal expectation) against the next bar's realised variance, Spearman over ${cr.pairs} pairs: ${f(cr.rho_vs_next_rv, 3)}; the bar's own realised variance: ${f(cr.own_rv_vs_next_rv, 3)}; partial for the clock rate given the own variance: ${f(cr.partial_rho_given_own_rv, 3)}.`, "");
  L.push("| DC threshold | events | overshoot / threshold | length CV, minutes | length CV, tau |", "|---|---|---|---|---|");
  for (const th of (s.options ?? result.options).dc_thresholds) { const d = s.directional_change[th]; L.push(`| ${f(th * 100, 2)}% | ${d.events} | ${f(d.overshoot_over_threshold)} | ${f(d.length_cv_minutes)} | ${f(d.length_cv_tau)} |`); }
  L.push("", `Count exponent ${f(s.directional_change.count_exponent)} (a synthetic random walk on 1m closes gives about 1.75 in this method, not the continuous 2; coarser rows give less).`, "");
}
if (result.cross_venue.length) { L.push("## Cross venue", ""); for (const c of result.cross_venue) L.push(`- ${c.a} against ${c.b}: Spearman ${f(c.volume_spearman, 3)} of the 15-minute tick volume over ${c.common_15m_slots} common slots.`); L.push(""); }
if (result.core_sha256) L.push(`tau-core.mjs sha256 ${result.core_sha256}.`, "");
if (result.run) L.push(`Run: ${result.run}.`, "");
if (RESULT && existsSync(new URL(`./reading${SFX}.md`, import.meta.url))) L.push(readFileSync(new URL(`./reading${SFX}.md`, import.meta.url), "utf8")); // the stored run's reading

mkdirSync(OUT, { recursive: true });
if (!RESULT) writeFileSync(`${OUT}/tau-clock-study${SFX}.json`, JSON.stringify(result, null, 1) + "\n");
writeFileSync(`${OUT}/report${SFX}.md`, L.join("\n"));
console.log(L.join("\n"));
