// Agent marginal-contribution study (owner 2026-12-13 via the orchestrator: "setuju, jalankan skor v4 dan studi kontribusi
// agen"). Read only: D1 SELECT (xauusd-signals) and one KV GET per timeframe's bar series (SIGNAL_CACHE). No write, no price
// in the output, no actor column.
//
// Run as the body of the Cloudflare API sandbox (an async arrow function with `cloudflare` and `accountId`), so the 80 MB of
// run documents are reduced server side and only the aggregates come back. The pure functions are copied verbatim from
// src/weighting.mjs (WEIGHTING_DEFAULT, weightFromSums, quorumFor), src/weighting-replay.mjs (replayQuorum, roomsFromRows) and
// src/outcome-scoring.mjs (atrAt, crossesGap, scoreStance); the room quorum is the deterministic replay the weighting tuner
// uses: the room's direction is the moderator's bias, BUY/SELL when more than the quorum share of the reputation weight holds
// it, else WAIT.
//
// Per timeframe room (15m warroom, tf:H1, tf:H4, tf:D1), from FROM_ISO to TO_ISO:
//   A. ablation: the replayed stance with every agent, then without each agent; flips, and the flipped stance's v3 result
//      against the baseline's (hit better than not; v4 and trade outcomes once they exist);
//   B. redundancy: pairwise agreement and correlation of the agents' biases; each agent's bias predicted by the others'
//      majority (leave one out) against its own base rate;
//   C. cost: tokens and calls per agent from the run documents' steps (open, debate, shadow), and the marginal value per
//      1k tokens.
async () => {
  const DB = "ff99b940-254e-4d44-ac1d-bccb9ed18f6e", KV = "4ada6196de5a4000a28a047bf6b30ff3";
  const FROM_ISO = "2026-11-13T00:00:00.000Z", TO_ISO = "2026-12-12T00:00:00.000Z";
  const ONLY = null; // e.g. ["60"]: the timeframes of one run (the sandbox has a time budget); null runs all four
  const ROOMS = { "15": "warroom", "60": "tf:H1", "240": "tf:H4", "1D": "tf:D1" };
  const SERIES = { "15": "15m", "60": "1h", "240": "4h", "1D": "1D" };
  const TF_MS = { "15": 900_000, "60": 3_600_000, "240": 4 * 3_600_000, "1D": 86_400_000 };
  const V3 = "cryptophys.outcome-scoring.v3";
  const q = async (sql) => (await cloudflare.request({ method: "POST", path: `/accounts/${accountId}/d1/database/${DB}/query`, body: { sql } })).result[0].results;
  const esc = (s) => String(s).replace(/'/g, "''");

  // ---- src/weighting.mjs (verbatim)
  const DAY_MS = 86_400_000;
  const r3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const WEIGHTING_DEFAULT = { prior: 10, weight_range: [0.25, 2], days: 30, half_life_days: null, calibration_beta: 0, quorum_share: 0.5, regime_prior: null, high_vol_quorum_bonus: 0 };
  function quorumFor(params, regime = null, { analytics = null } = {}) {
    const p = { ...WEIGHTING_DEFAULT, ...params };
    const volBonus = String(regime ?? "").startsWith("high") ? p.high_vol_quorum_bonus : 0;
    const frictionBonus = analytics?.quorum_weighting_input?.friction_surcharge ?? 0;
    return r3(clamp(p.quorum_share + volBonus + frictionBonus, 0.45, 0.75));
  }
  function weightFromSums({ H = 0, D = 0, B = 0, NB = 0, n = 0 }, params, regimeSums = null, { discount = 1, isStuck = false } = {}) {
    const p = { ...WEIGHTING_DEFAULT, ...params };
    if (isStuck) return { weight: p.weight_range[0], accuracy: null, calibration: null, decisive: r3(D), n, stuck: true };
    const accG = (H + p.prior / 2) / (D + p.prior);
    const acc = p.regime_prior != null && regimeSums ? (regimeSums.H + p.regime_prior * accG) / (regimeSums.D + p.regime_prior) : accG;
    const cal = NB ? B / (0.25 * (NB + p.prior)) : 0;
    const d = Number.isFinite(discount) ? clamp(discount, 0.25, 1.0) : 1;
    const weight = clamp(2 * acc * (1 + p.calibration_beta * cal) * d, p.weight_range[0], p.weight_range[1]);
    return { weight: r3(weight), accuracy: r3(acc), calibration: r3(cal), decisive: r3(D), n };
  }
  // ---- src/weighting-replay.mjs replayQuorum (verbatim)
  const SIDE = { BULLISH: "BUY", BEARISH: "SELL" };
  function replayQuorum(params, rows, rooms, { horizonMs = 4 * 3_600_000, analytics = null } = {}) {
    const p = { ...WEIGHTING_DEFAULT, ...params };
    const hl = p.half_life_days ? p.half_life_days * DAY_MS : null;
    const origin = rows.length ? rows[0].close_ms : 0;
    const lift = (close) => (hl ? 2 ** ((close - origin) / hl) : 1);
    const sums = new Map();
    const bump = (r, sign) => {
      const s = sums.get(r.agent) || { H: 0, D: 0, B: 0, NB: 0, n: 0, reg: new Map() };
      const k = sign * lift(r.close_ms);
      s.n += sign;
      if (r.result === "hit" || r.result === "miss" || r.result === "missed_opportunity") {
        s.D += k; if (r.result === "hit") s.H += k;
        if (r.regime) { const g = s.reg.get(r.regime) || { H: 0, D: 0 }; g.D += k; if (r.result === "hit") g.H += k; s.reg.set(r.regime, g); }
      }
      if (Number.isFinite(r.brier)) { s.B += k * (0.25 - r.brier); s.NB += k; }
      sums.set(r.agent, s);
    };
    const out = new Map();
    let add = 0, drop = 0;
    for (const room of rooms) {
      const t = room.close_ms;
      while (add < rows.length && rows[add].close_ms + horizonMs <= t) bump(rows[add++], 1);
      while (drop < add && rows[drop].close_ms < t - p.days * DAY_MS) bump(rows[drop++], -1);
      const down = hl ? 2 ** (-(t - origin) / hl) : 1;
      const weighted = { BULLISH: 0, BEARISH: 0, NEUTRAL: 0 };
      let total = 0;
      for (const e of room.entries) {
        const s = sums.get(e.agent);
        const reg = s && room.regime ? s.reg.get(room.regime) : null;
        const w = weightFromSums(s ? { H: s.H * down, D: s.D * down, B: s.B * down, NB: s.NB * down, n: s.n } : {}, p, room.regime ? { H: (reg?.H ?? 0) * down, D: (reg?.D ?? 0) * down } : null).weight;
        weighted[e.bias in weighted ? e.bias : "NEUTRAL"] += w; total += w;
      }
      const side = SIDE[room.bias];
      const share = side && total ? weighted[room.bias] / total : null;
      out.set(room.candle_key, { stance: side && share > quorumFor(p, room.regime, { analytics }) ? side : "WAIT", share: r3(share) });
    }
    return out;
  }
  const normBias = (bias, stance) => (["BULLISH", "BEARISH", "NEUTRAL"].includes(String(bias).toUpperCase()) ? String(bias).toUpperCase() : stance === "BUY" ? "BULLISH" : stance === "SELL" ? "BEARISH" : "NEUTRAL");
  // roomsFromRows (verbatim; open/debate/conclusion only, as the replay reads)
  function roomsFromRows(rows, closeOf) {
    const byKey = new Map();
    for (const r of rows) {
      const key = r.key;
      const close_ms = key ? closeOf(key) : NaN;
      if (!key || !Number.isFinite(close_ms)) continue;
      let room = byKey.get(key);
      if (!room || String(r.run_id) > room.run_id) { room = { candle_key: key, run_id: String(r.run_id), close_ms, agents: new Map(), bias: null, stance: null }; byKey.set(key, room); }
      if (String(r.run_id) !== room.run_id) continue;
      const bias = normBias(r.bias, r.stance);
      if (r.step === "conclusion") { room.bias = bias; room.stance = r.stance; continue; }
      if (r.step.startsWith("open:") || room.agents.has(r.agent)) room.agents.set(r.agent, bias);
    }
    return [...byKey.values()].filter((r) => r.stance && r.agents.size).map((r) => ({ candle_key: r.candle_key, close_ms: r.close_ms, bias: r.bias, stance: r.stance, entries: [...r.agents].map(([agent, bias]) => ({ agent, bias })) })).sort((a, b) => a.close_ms - b.close_ms);
  }
  // ---- src/outcome-scoring.mjs (verbatim)
  const finite = (x) => typeof x === "number" && Number.isFinite(x);
  const SCORING = { horizon: 4, atrPeriod: 14, thresholdAtr: 0.5, waitTargetAtr: 1 };
  const MAX_BAR_GAP_MS = 2 * 3_600_000, DAILY_MAX_GAP_MS = 3.5 * 86_400_000;
  const normalizeStance = (stance) => { const s = String(stance ?? "").trim().toUpperCase(); return s === "BUY" || s === "LONG" ? "BUY" : s === "SELL" || s === "SHORT" ? "SELL" : s === "WAIT" || s === "NO_TRADE" || s === "NEUTRAL" ? "WAIT" : null; };
  function atrAt(bars, index, period = 14) { if (index < period) return null; let sum = 0; for (let i = index - period + 1; i <= index; i++) { const b = bars[i], prev = bars[i - 1].close; sum += Math.max(b.high - b.low, Math.abs(b.high - prev), Math.abs(b.low - prev)); } return sum / period; }
  function crossesGap(bars, i, horizon = 4) {
    for (let j = i + 1; j <= i + horizon && j < bars.length; j++) {
      const open = Date.parse(bars[j].open_time ?? ""), prevClose = Date.parse(bars[j - 1].close_time ?? "");
      const span = prevClose - Date.parse(bars[j - 1].open_time ?? "");
      const maxGap = Number.isFinite(span) && span >= 20 * 3_600_000 ? DAILY_MAX_GAP_MS : MAX_BAR_GAP_MS;
      if (Number.isFinite(open) && Number.isFinite(prevClose) && open - prevClose > maxGap) return true;
    }
    return false;
  }
  function scoreStance({ stance, bars, closeMs, horizon = 4, k = 0.5, waitTarget = 1 }) {
    const s = normalizeStance(stance); if (!s) return { result: "not_scored" };
    const i = bars.findIndex((b) => Date.parse(b.close_time) === closeMs); if (i < 0) return { result: "no_data" };
    const atr = atrAt(bars, i, 14); if (!finite(atr) || atr <= 0) return { result: "no_data" };
    if (bars.length - 1 - i < horizon) return { result: "pending" };
    if (crossesGap(bars, i, horizon)) return { result: "no_data" };
    const entry = bars[i].close, threshold = k * atr; let first = null;
    for (let j = i + 1; j <= i + horizon; j++) { const up = bars[j].high - entry, down = entry - bars[j].low; if (!first && (up >= threshold || down >= threshold)) first = { up: up >= threshold, down: down >= threshold }; }
    if (s === "WAIT") {
      const target = waitTarget * atr;
      const wins = (side) => { for (let j = i + 1; j <= i + horizon; j++) { const fav = side === "BUY" ? bars[j].high - entry : entry - bars[j].low; const adv = side === "BUY" ? entry - bars[j].low : bars[j].high - entry; if (adv >= threshold) return false; if (fav >= target) return true; } return false; };
      return { result: wins("BUY") || wins("SELL") ? "missed_opportunity" : "hit" };
    }
    return { result: !first ? "neutral" : first.up && first.down ? "miss" : (s === "BUY" ? first.up : first.down) ? "hit" : "miss" };
  }

  // ---- the study
  const report = { window: { from: FROM_ISO, to: TO_ISO }, weighting: "WEIGHTING_DEFAULT (weighting_states is empty: no point was activated)", rooms: {} };
  const weekStarts = []; for (let t = Date.parse(FROM_ISO); t < Date.parse(TO_ISO); t += 7 * DAY_MS) weekStarts.push(t);
  for (const tf of Object.keys(ROOMS).filter((t) => !ONLY || ONLY.includes(t))) {
    const room = ROOMS[tf];
    // Steps of the run documents (status ok), a week at a time.
    const steps = [];
    for (const t of weekStarts) {
      const a = new Date(t).toISOString(), b = new Date(Math.min(t + 7 * DAY_MS, Date.parse(TO_ISO))).toISOString();
      const rows = await q(`SELECT r.run_id, r.candle_key AS key, r.bar_close, json_extract(s.value,'$.step') AS step, json_extract(s.value,'$.agent') AS agent, json_extract(s.value,'$.stance') AS stance, json_extract(json_extract(s.value,'$.body_json'),'$.bias') AS bias, json_extract(s.value,'$.usage_tokens') AS tok, json_extract(s.value,'$.model') AS model, json_extract(s.value,'$.status') AS st FROM room_runs r, json_each(r.body_json,'$.steps') s WHERE r.room = '${esc(room)}' AND r.bar_close >= '${a}' AND r.bar_close < '${b}' AND json_extract(s.value,'$.step') <> 'brief'`);
      for (const r of rows) steps.push(r);
    }
    const ok = steps.filter((r) => r.st === "ok");
    // The replay's order: by run, then open, debate, conclusion.
    const rank = (s) => (s.startsWith("open:") ? 0 : s.startsWith("debate:") ? 1 : 2);
    const replayRows = ok.filter((r) => r.step.startsWith("open:") || r.step.startsWith("debate:") || r.step === "conclusion").sort((x, y) => (x.run_id < y.run_id ? -1 : x.run_id > y.run_id ? 1 : rank(x.step) - rank(y.step)));
    const rooms = roomsFromRows(replayRows, (key) => Number(String(key).split(":").pop()) + TF_MS[tf]);
    // Agent rows for the weights (30 days before the window too).
    const since = new Date(Date.parse(FROM_ISO) - 30 * DAY_MS).toISOString();
    const raw = await q(`SELECT subject, statement_close, result, brier FROM outcome_scores WHERE timeframe = '${tf}' AND subject LIKE 'agent:%' AND scoring_version = '${V3}' AND statement_close >= '${since}' ORDER BY statement_close`);
    const rows = raw.map((r) => ({ agent: String(r.subject).slice(6), close_ms: Date.parse(r.statement_close), result: r.result, brier: Number.isFinite(r.brier) ? r.brier : null, regime: null })).filter((r) => r.agent !== "moderator" && Number.isFinite(r.close_ms)).sort((a, b) => a.close_ms - b.close_ms);
    // Outcomes: the v3 result of a stance on a candle when stored, else scored on the feed bars.
    const known = new Map();
    const scored = await q(`SELECT candle_key, stance, result FROM outcome_scores WHERE timeframe = '${tf}' AND scoring_version = '${V3}' AND statement_close >= '${FROM_ISO}' AND statement_close < '${TO_ISO}' GROUP BY candle_key, stance`);
    for (const s of scored) (known.get(s.candle_key) || known.set(s.candle_key, new Map()).get(s.candle_key)).set(s.stance, s.result);
    let bars = [];
    try {
      const txt = await cloudflare.request({ method: "GET", path: `/accounts/${accountId}/storage/kv/namespaces/${KV}/values/${encodeURIComponent(`market-data:v2:series:OANDA:XAUUSD|${SERIES[tf]}`)}` });
      const rec = typeof txt === "string" ? JSON.parse(txt) : txt;
      bars = (Array.isArray(rec?.candles) ? rec.candles : []).filter((c) => [c.open, c.high, c.low, c.close].every(Number.isFinite) && c.close_time).sort((a, b) => Date.parse(a.close_time) - Date.parse(b.close_time));
    } catch { bars = []; }
    const byKey = new Map(rooms.map((r) => [r.candle_key, r]));
    const outcome = (key, stance) => {
      const k = known.get(key)?.get(stance);
      if (k) return ["hit", "miss", "neutral", "missed_opportunity"].includes(k) ? k : null;
      const rm = byKey.get(key); if (!rm || !bars.length) return null;
      const s = scoreStance({ stance, bars, closeMs: rm.close_ms });
      return ["hit", "miss", "neutral", "missed_opportunity"].includes(s.result) ? s.result : null;
    };
    const horizonMs = SCORING.horizon * TF_MS[tf];
    const base = replayQuorum(WEIGHTING_DEFAULT, rows, rooms, { horizonMs });
    const agents = [...new Set(rooms.flatMap((r) => r.entries.map((e) => e.agent)))].sort();
    const baseScored = rooms.map((r) => ({ r, d: base.get(r.candle_key) })).map(({ r, d }) => ({ key: r.candle_key, stance: d.stance, res: outcome(r.candle_key, d.stance) }));
    const ablation = {};
    for (const ag of agents) {
      const present = rooms.filter((r) => r.entries.some((e) => e.agent === ag));
      const without = replayQuorum(WEIGHTING_DEFAULT, rows.filter((x) => x.agent !== ag), rooms.map((r) => ({ ...r, entries: r.entries.filter((e) => e.agent !== ag) })), { horizonMs });
      let flips = 0, better = 0, worse = 0, same = 0, unscored = 0, toWait = 0, fromWait = 0;
      for (const r of present) {
        const b = base.get(r.candle_key).stance, a = without.get(r.candle_key).stance;
        if (a === b) continue;
        flips += 1; if (a === "WAIT") toWait += 1; if (b === "WAIT") fromWait += 1;
        const rb = outcome(r.candle_key, b), ra = outcome(r.candle_key, a);
        if (!rb || !ra) { unscored += 1; continue; }
        const hb = rb === "hit" ? 1 : 0, ha = ra === "hit" ? 1 : 0;
        if (ha > hb) better += 1; else if (ha < hb) worse += 1; else same += 1;
      }
      ablation[ag] = { rooms: present.length, flips, flip_rate: present.length ? r3(flips / present.length) : null, to_wait: toWait, from_wait: fromWait, without_better: better, without_worse: worse, no_change: same, unscored, marginal_hits: worse - better };
    }
    // B. redundancy over the rooms' biases (+1 BULLISH, -1 BEARISH, 0 NEUTRAL).
    const num = { BULLISH: 1, BEARISH: -1, NEUTRAL: 0 };
    const pair = {};
    for (let i = 0; i < agents.length; i++) for (let j = i + 1; j < agents.length; j++) {
      const A = agents[i], B = agents[j]; let n = 0, agree = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      for (const r of rooms) {
        const a = r.entries.find((e) => e.agent === A), b = r.entries.find((e) => e.agent === B); if (!a || !b) continue;
        const x = num[a.bias] ?? 0, y = num[b.bias] ?? 0; n += 1; if (a.bias === b.bias) agree += 1;
        sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
      }
      const cov = n ? sxy / n - (sx / n) * (sy / n) : 0, vx = n ? sxx / n - (sx / n) ** 2 : 0, vy = n ? syy / n - (sy / n) ** 2 : 0;
      if (n >= 20) pair[`${A}|${B}`] = { n, agree: r3(agree / n), corr: vx > 0 && vy > 0 ? r3(cov / Math.sqrt(vx * vy)) : null };
    }
    const loo = {};
    for (const ag of agents) {
      let n = 0, right = 0; const counts = { BULLISH: 0, BEARISH: 0, NEUTRAL: 0 };
      for (const r of rooms) {
        const me = r.entries.find((e) => e.agent === ag); if (!me) continue;
        const others = r.entries.filter((e) => e.agent !== ag); if (!others.length) continue;
        const c = { BULLISH: 0, BEARISH: 0, NEUTRAL: 0 }; for (const e of others) c[e.bias in c ? e.bias : "NEUTRAL"] += 1;
        const top = Object.entries(c).sort((x, y) => y[1] - x[1]);
        const pred = top[0][1] === top[1][1] ? "NEUTRAL" : top[0][0];
        n += 1; if (pred === me.bias) right += 1; counts[me.bias in counts ? me.bias : "NEUTRAL"] += 1;
      }
      const baseRate = n ? Math.max(...Object.values(counts)) / n : null;
      loo[ag] = { n, predicted_by_others: n ? r3(right / n) : null, own_base_rate: r3(baseRate), lift: n ? r3(right / n - baseRate) : null, mix: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, n ? r3(v / n) : null])) };
    }
    // C. cost per agent: steps' tokens and calls (open, debate, shadow; the moderator's conclusion apart).
    const cost = {};
    for (const r of ok) {
      if (r.step === "conclusion") continue;
      const kind = r.step.split(":")[0];
      const c = cost[r.agent] || (cost[r.agent] = { calls: 0, tokens: 0, shadow_calls: 0, shadow_tokens: 0, models: {} });
      const t = Number(r.tok) || 0;
      if (kind === "shadow") { c.shadow_calls += 1; c.shadow_tokens += t; } else { c.calls += 1; c.tokens += t; }
      if (r.model) c.models[r.model] = (c.models[r.model] || 0) + 1;
    }
    const failed = steps.filter((r) => r.st !== "ok" && r.step !== "conclusion").length;
    report.rooms[tf] = {
      room, runs: new Set(steps.map((r) => r.run_id)).size, rooms_replayed: rooms.length, agent_rows: rows.length, failed_steps: failed,
      baseline: { buy_sell: baseScored.filter((x) => x.stance !== "WAIT").length, wait: baseScored.filter((x) => x.stance === "WAIT").length, hits: baseScored.filter((x) => x.res === "hit").length, scored: baseScored.filter((x) => x.res).length,
        moderator_agreement: r3(rooms.filter((r) => base.get(r.candle_key).stance === r.stance).length / (rooms.length || 1)) },
      // One row per agent: [agent, rooms, flips, without_better, without_worse, unscored, marginal_hits, loo_predicted, loo_base,
      // loo_lift, calls, tokens, shadow_calls, shadow_tokens].
      columns: ["agent", "rooms", "flips", "without_better", "without_worse", "unscored", "marginal_hits", "loo_predicted", "loo_base", "loo_lift", "calls", "tokens", "shadow_calls", "shadow_tokens"],
      agents: [...new Set([...agents, ...Object.keys(cost)])].sort().map((ag) => { const x = ablation[ag] ?? {}, l = loo[ag] ?? {}, c = cost[ag] ?? {}; return [ag, x.rooms ?? 0, x.flips ?? 0, x.without_better ?? 0, x.without_worse ?? 0, x.unscored ?? 0, x.marginal_hits ?? 0, l.predicted_by_others ?? null, l.own_base_rate ?? null, l.lift ?? null, c.calls ?? 0, c.tokens ?? 0, c.shadow_calls ?? 0, c.shadow_tokens ?? 0]; }),
      top_pairs: Object.entries(pair).sort((a, b) => (b[1].corr ?? -2) - (a[1].corr ?? -2)).slice(0, 10).map(([k, v]) => [k, v.n, v.agree, v.corr]),
      low_pairs: Object.entries(pair).filter(([, v]) => v.corr != null).sort((a, b) => a[1].corr - b[1].corr).slice(0, 5).map(([k, v]) => [k, v.n, v.agree, v.corr]),
      pairs_n: Object.keys(pair).length,
      mean_corr: r3(Object.values(pair).filter((v) => v.corr != null).reduce((s, v, _, a) => s + v.corr / a.length, 0)),
      mean_agree: r3(Object.values(pair).reduce((s, v, _, a) => s + v.agree / a.length, 0))
    };
  }
  return report;
}
