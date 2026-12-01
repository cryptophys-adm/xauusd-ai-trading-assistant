// AMD Calibration Study — Data Extractor (read-only).
// Turns saved Cloudflare query results (read-only SELECTs / KV GETs) into the study's JSON inputs.
//   node scripts/studies/amd/amd-extract.mjs <data dir> <saved files...>
//
// Expected kinds:
//   amd_bars_m15  — { kind, bars: [[open_ms, open, high, low, close, close_ms]] }
//   amd_bars_h1   — same shape, H1 bars for ATR_1H computation
//   amd_decisions — { kind, rows: [{ bar_close, atr_h1, price, mode, regime, ... }] }
import fs from "node:fs";
const [, , dir, ...files] = process.argv;
if (!dir || !files.length) {
  console.error("Usage: node scripts/studies/amd/amd-extract.mjs <data dir> <saved files...>");
  process.exit(1);
}
const decisions = [];
for (const f of files) {
  const t = fs.readFileSync(f, "utf8");
  let j = JSON.parse(t.slice(t.indexOf("{")));
  if (typeof j === "string") j = JSON.parse(j);
  if (j.kind === "amd_bars_m15") fs.writeFileSync(`${dir}/bars_m15.json`, JSON.stringify(j));
  else if (j.kind === "amd_bars_h1") fs.writeFileSync(`${dir}/bars_h1.json`, JSON.stringify(j));
  else if (j.kind === "amd_decisions") decisions.push(...j.rows);
  console.log(f.split(/[/\\]/).pop(), j.kind, JSON.stringify(j.n ?? j.bars?.length));
}
if (decisions.length) {
  const seen = new Set();
  const uniq = decisions.filter((d) => !seen.has(d.bar_close) && seen.add(d.bar_close));
  uniq.sort((a, b) => a.bar_close.localeCompare(b.bar_close));
  fs.writeFileSync(`${dir}/decisions.json`, JSON.stringify(uniq));
  console.log("decisions", uniq.length, uniq[0].bar_close, uniq.at(-1).bar_close);
}
