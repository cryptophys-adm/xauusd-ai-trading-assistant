// Reads MetaTrader 5's own bar export (Symbols, Bars, "Export Bars": DATE TIME OPEN HIGH LOW CLOSE TICKVOL VOL SPREAD,
// tab or comma separated) into the tau study's rows [minute (UTC), close, tick_volume].
// The file's times are the broker server's. No offset is asked for: per week, the server hour with no bars on any day
// is gold's daily break, 17:00 New York, and New York's own offset (EST or EDT on that date) gives UTC. So a server on
// New York-close time and a server on a fixed offset both come out right, across a daylight-saving change too.
const HOUR = 3_600_000;
const nyOffsetHours = (ms) => { // hours New York is behind UTC at this instant: 5 (EST) or 4 (EDT)
  const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(ms));
  return (new Date(ms).getUTCHours() - h + 24) % 24;
};

export function parseMt5Csv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const cut = (l) => l.split(/[\t,;]/).map((x) => x.trim());
  const head = cut(lines[0]).map((x) => x.replace(/[<>]/g, "").toUpperCase());
  const hasHead = head.includes("CLOSE");
  const col = (name, dflt) => (hasHead && head.indexOf(name) >= 0 ? head.indexOf(name) : dflt);
  const iD = col("DATE", 0), iT = col("TIME", 1), iC = col("CLOSE", 5), iV = col("TICKVOL", 6);
  const bars = [];
  for (const l of lines.slice(hasHead ? 1 : 0)) {
    const f = cut(l), d = f[iD]?.match(/^(\d{4})[.\-/](\d{2})[.\-/](\d{2})$/), t = f[iT]?.match(/^(\d{2}):(\d{2})/);
    const c = Number(f[iC]), v = Number(f[iV]);
    if (!d || !t || !(c > 0) || !(v > 0)) continue;
    bars.push({ server: Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]), c, v });
  }
  // per week: the hour of the day no bar ever falls in = the daily break
  const weekOf = (ms) => Math.floor((ms - 2 * 86_400_000) / (7 * 86_400_000)); // weeks start on Saturday (1970-01-03), so a Sunday open goes with its week
  const byWeek = new Map();
  for (const b of bars) { const w = weekOf(b.server); let e = byWeek.get(w); if (!e) byWeek.set(w, (e = { hours: new Array(24).fill(0), bars: [] })); const day = new Date(b.server).getUTCDay(); if (day >= 2 && day <= 4) e.hours[new Date(b.server).getUTCHours()]++; e.bars.push(b); }
  const weeks = [], rows = [];
  let last = null;
  for (const [w, e] of [...byWeek].sort((a, b) => a[0] - b[0])) {
    const total = e.hours.reduce((s, x) => s + x, 0), min = Math.min(...e.hours);
    const found = total >= 1000 && min <= total / 24 / 10; // midweek bars enough, and one hour nearly empty
    const breakHour = found ? e.hours.indexOf(min) : last;
    if (breakHour === null) { weeks.push({ week: w, bars: e.bars.length, break_hour: null, used: false }); continue; }
    last = breakHour;
    // the server is -12 to +11 hours ahead of New York
    for (const b of e.bars) { const ny = b.server - ((((breakHour - 17 + 12) % 24) + 24) % 24 - 12) * HOUR; rows.push([(ny + nyOffsetHours(ny + 5 * HOUR) * HOUR) / 60_000, b.c, b.v]); }
    weeks.push({ week: w, bars: e.bars.length, break_hour: breakHour, used: true, detected: found });
  }
  rows.sort((a, b) => a[0] - b[0]);
  return { rows, weeks, bars: bars.length };
}
