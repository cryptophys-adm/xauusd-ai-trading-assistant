// AL_INTEGRATION surface `filter` (src/al-filter.mjs, src/al-filter-snapshot.mjs): the owner's all-agree checklist per
// decision side. off and record are today's decision byte for byte (record adds only decision.al_filter); on holds a
// side that is not all-pass with the al_filter check and never opens one; closed bars only, no lookahead; price-free.
import { parseAlIntegration } from "../src/al-integration.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as oe from "../src/omega-engine.mjs";
import * as af from "../src/al-filter.mjs";
import { alFilterSnapshotFrom, sessionVolumeProfile, orbReadingOf, algoEntryContextFrom } from "../src/al-filter-snapshot.mjs";
import { algoEntrySnapshot, entryPositionOf } from "../src/algo-labs-entry-snapshot.mjs";
import { AL_INTEGRATION_SURFACES, AL_INTEGRATION_ON_BUILT, alIntegrationEffective } from "../src/al-integration.mjs";
import { switchByKey } from "../src/feature-switches.mjs";
import { checkWords } from "../src/decision-text.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ENGINE_CODE } from "../src/ledger-omega4.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const PRICE_LIKE = /\d{3,}\.\d/;
const DAY = 86_400_000, M15 = 900_000, M5 = 300_000, H = 3_600_000;
const RFC2C_OFF = { SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off" };

test("AF-1 the surface: filter in AL_INTEGRATION, code default off, wrangler record, on-path built; +al_filter@1 under on only; both hashes as pinned", () => {
  // The full list is pinned in ALI0-1 and ALS-2; here only this surface's place in it.
  assert.ok(AL_INTEGRATION_SURFACES.includes("filter"));
  assert.ok(AL_INTEGRATION_ON_BUILT.includes("filter"));
  assert.deepEqual([af.alFilterMode({}), af.alFilterMode({ AL_INTEGRATION: "filter=record" }), af.alFilterMode({ AL_INTEGRATION: "guard=record, filter=ON" }), af.alFilterMode({ AL_INTEGRATION: "filter=maybe" })], ["off", "record", "on", "off"]);
  assert.deepEqual(alIntegrationEffective("filter=on").filter, { requested: "on", effective: "on", on_path_built: true, note: null });
  const row = switchByKey("AL_INTEGRATION");
  assert.equal(row.default_value, "off");
  assert.equal(parseAlIntegration(row.config_value).filter, "record");
  assert.ok(row.accepts("filter=on") && row.accepts(row.config_value));
  const w = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").match(/^\s*"AL_INTEGRATION":\s*"([^"]*)"/m);
  assert.equal(w?.[1], row.config_value, "wrangler and the FS row agree (FS-1)");
  assert.equal(af.alFilterMode({ AL_INTEGRATION: w[1] }), "record", "wrangler records; on is the owner's flip");
  // MS2's rule version: on adds "+al_filter@1"; off and record add nothing.
  assert.equal(ruleVersionOf({ AL_INTEGRATION: "filter=record" }), ruleVersionOf({}));
  assert.equal(ruleVersionOf({ AL_INTEGRATION: "filter=off" }), ruleVersionOf({}));
  assert.match(ruleVersionOf({ AL_INTEGRATION: "filter=on" }), /\+al_filter@1/);
  assert.doesNotMatch(ruleVersionOf({ AL_INTEGRATION: "guard=on" }), /al_filter/);
  assert.doesNotMatch(ruleVersionOf({}), /al_filter/);
  assert.equal(checkWords("al_filter"), "Algo Labs filter");
  assert.equal(Object.keys(ENGINE_CODE).some((m) => /al-filter|al-guard|algo-labs|decision-engine/.test(m)), false);
  assert.deepEqual([ENGINE_CODE_HASH.slice(0, 8), ENGINE_BEHAVIOUR_HASH.slice(0, 8)], ["c4460dcd", "88a589e8"]);
  // The decision side imports no Algo Labs engine, frame or detector module (HPM-4 scans the transitive reach).
  const src = readFileSync(new URL("../src/al-filter.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /from "\.\/(algo-labs-engine|algo-structure-frame|al-filter-snapshot|al-guard-snapshot|chart-patterns|harmonic-patterns)\.mjs"/);
  const view = readFileSync(new URL("../src/algo-labs-view.mjs", import.meta.url), "utf8");
  assert.match(view, /from "\.\/al-filter-snapshot\.mjs"/);
});

test("AF-2 (i) ORB: side_vs_orb's table; with_held, against_invalidated and none pass, against_held fails", () => {
  const t = [
    [1, { dir: 1, state: "held" }, "with_held"],
    [-1, { dir: 1, state: "held" }, "against_held"],
    [-1, { dir: 1, state: "invalidated" }, "against_invalidated"],
    [1, { dir: 1, state: "invalidated" }, "none"],
    [1, { dir: -1, state: "invalidated" }, "against_invalidated"],
    [1, { dir: 0, state: "none" }, "none"],
    [-1, null, "none"],
  ];
  for (const [dir, orb, want] of t) assert.equal(af.sideVsOrb(dir, orb), want, JSON.stringify([dir, orb]));
  const anchor = { close: 100, unit: 2 };
  const snap = (orb) => ({ anchor_close_ms: 0, hard_blocks: { BUY: [], SELL: [] }, sides: {}, orb, levels: { zones: [] } });
  for (const [orb, buy, sell] of [[{ dir: 1, state: "held" }, true, false], [{ dir: 1, state: "invalidated" }, true, true], [{ dir: 0, state: "none" }, true, true]]) {
    assert.equal(af.alFilterSide(1, snap(orb), { anchor, plan: { entry: 100, tp1: 104 } }).items.i, buy);
    assert.equal(af.alFilterSide(-1, snap(orb), { anchor, plan: { entry: 100, tp1: 96 } }).items.i, sell);
  }
  assert.equal(af.alFilterSide(1, { ...snap(null) }, { anchor, plan: { entry: 100 } }).items.i, null, "no ORB reading: null");
});

// London opens at 08:00 UTC in December (03:00 New York); New York at 13:00 UTC.
const DAY0 = Date.UTC(2026, 11, 9);
const bar15 = (openMs, o, h, l, c) => ({ open_time: new Date(openMs).toISOString(), close_time: new Date(openMs + M15).toISOString(), open_ms: openMs, close_ms: openMs + M15, open: o, high: h, low: l, close: c });

test("AF-3 (i) the opening-range reading: breakout 0.1 ATR beyond an edge, held until a close back through the middle, width class, release in the range", () => {
  const atr = 4;
  const pre = Array.from({ length: 8 }, (_, i) => bar15(DAY0 + 6 * H + i * M15, 100, 101, 99, 100));
  // The range: 08:00 to 08:45 UTC, high 102, low 98 (width 4 = 1.0 ATR: compression).
  const range = [bar15(DAY0 + 8 * H, 100, 102, 99, 101), bar15(DAY0 + 8 * H + M15, 101, 101.5, 98, 99), bar15(DAY0 + 8 * H + 2 * M15, 99, 101, 98.5, 100)];
  const up = bar15(DAY0 + 8 * H + 3 * M15, 100, 103, 100, 102.5); // close 0.5 beyond the high: >= 0.1 x 4
  const after = [bar15(DAY0 + 9 * H, 102.5, 103, 101.5, 102)];
  const held = orbReadingOf([...pre, ...range, up, ...after], { atr });
  assert.deepEqual([held.session, held.dir, held.state, held.width_class, held.width_atr, held.minutes_since_breakout, held.release_in_range], ["london", 1, "held", "compression", 1, 15, false]);
  const back = orbReadingOf([...pre, ...range, up, bar15(DAY0 + 9 * H, 102.5, 102.5, 99, 99.5)], { atr });
  assert.equal(back.state, "invalidated", "a close back through the middle (100)");
  const quiet = orbReadingOf([...pre, ...range, bar15(DAY0 + 8 * H + 3 * M15, 100, 101, 99, 100.2)], { atr });
  assert.deepEqual([quiet.dir, quiet.state], [0, "none"]);
  assert.equal(orbReadingOf([...pre, ...range, up], { atr: 1.5 }).width_class, "rotation", "width 4 over a 1.5 ATR: over 2.0");
  assert.equal(orbReadingOf([...pre, ...range, up], { atr: 2.5 }).width_class, "normal");
  const rel = orbReadingOf([...pre, ...range, up], { atr, events: [{ time: new Date(DAY0 + 8 * H + 20 * 60_000).toISOString(), currency: "USD", impact: "High", title: "x" }] });
  assert.equal(rel.release_in_range, true);
  assert.deepEqual([orbReadingOf(pre, { atr }).state, orbReadingOf(pre, { atr }).session], ["none", null], "before the session: none");
});

const bar1 = (openMs, h, l, v) => ({ open_ms: openMs, close_ms: openMs + 60_000, high: h, low: l, close: (h + l) / 2, volume: v });

test("AF-4 (k) the session volume profile on synthetic 1m bars: POC at the fullest price, a 70% value area around it", () => {
  const t0 = DAY0 + 13 * H;
  // Volume concentrated at 100 (bars 99.9 to 100.1, volume 100), thin at 104 and 96 (volume 5).
  const bars = [
    ...Array.from({ length: 20 }, (_, i) => bar1(t0 + i * 60_000, 100.1, 99.9, 100)),
    ...Array.from({ length: 5 }, (_, i) => bar1(t0 + (20 + i) * 60_000, 104.1, 103.9, 5)),
    ...Array.from({ length: 5 }, (_, i) => bar1(t0 + (25 + i) * 60_000, 96.1, 95.9, 5)),
  ];
  const p = sessionVolumeProfile(bars, { fromMs: t0, toMs: t0 + 30 * 60_000, unit: 4 });
  assert.ok(Math.abs(p.poc - 100) <= 0.2, `POC ${p.poc}`);
  assert.ok(p.val <= 100 && p.vah >= 100 && p.vah - p.val < 1, "the value area is the 100 block (it holds over 70% of the volume)");
  assert.equal(p.bars, 30);
  // A bar after the window is not read (closed bars, up to the snapshot's close).
  const later = sessionVolumeProfile([...bars, ...Array.from({ length: 50 }, (_, i) => bar1(t0 + (31 + i) * 60_000, 104.1, 103.9, 1000))], { fromMs: t0, toMs: t0 + 30 * 60_000, unit: 4 });
  assert.equal(later.poc, p.poc);
  // A two-sided profile: the value area grows toward the fuller neighbour.
  const two = sessionVolumeProfile([...Array.from({ length: 10 }, (_, i) => bar1(t0 + i * 60_000, 100.1, 99.9, 100)), ...Array.from({ length: 10 }, (_, i) => bar1(t0 + (10 + i) * 60_000, 101.1, 100.9, 60)), ...Array.from({ length: 10 }, (_, i) => bar1(t0 + (20 + i) * 60_000, 98.1, 97.9, 10))], { fromMs: t0, toMs: t0 + 30 * 60_000, unit: 4 });
  assert.ok(two.vah >= 101 && two.val > 98.1, "VA spans 100 and 101, not the thin 98");
  assert.deepEqual(sessionVolumeProfile(bars.slice(0, 5), { fromMs: t0, toMs: t0 + 30 * 60_000, unit: 4 }), { why: "vp_few_1m_bars" });
  assert.deepEqual(sessionVolumeProfile(bars.map((b) => ({ ...b, volume: null })), { fromMs: t0, toMs: t0 + 30 * 60_000, unit: 4 }), { why: "vp_no_1m_volume" });
  assert.deepEqual(sessionVolumeProfile(bars, { fromMs: t0, toMs: t0 + 30 * 60_000, unit: null }), { why: "vp_no_unit" });
});

// A snapshot whose SELL side at entry offset E = 0 passes every item (anchor 100, unit 2: an offset of 1 is 2 in price).
const anchor = { close: 100, unit: 2 };
const passSnap = (over = {}) => ({
  schema: af.AL_FILTER_SCHEMA, bar_close_ms: 0, anchor_close_ms: 0, veto_side: null, hard_blocks: { BUY: [], SELL: [] },
  sides: { BUY: { mtf: true, mtf_reason: "htf_aligned", vfail: [], pat: true }, SELL: { mtf: true, mtf_reason: "htf_aligned", vfail: [], pat: true } },
  orb: { dir: 0, state: "none" },
  levels: {
    zones: [{ lo: -0.1, hi: 0.1, d: -1, sd: true, k: "ob" }],
    targets: [-1.5, 2], pattern_levels: [-1.6], dr15: { lo: -2, hi: 0.1, pd: 50 }, pdh: 1, pdl: -3,
    vp: { poc: -0.5, vah: -0.2, val: -0.8, anchor: "session_open", bars: 120 },
  },
  ...over,
});
const sellPlan = { entry: 100, tp1: 97 }; // E 0, T -1.5
const bearish = { key: "MACRO", available: true, stale: false, lean: -0.4, side: "BEARISH" };

test("AF-5 the items one by one (a..l), (j) exhaustion, both max-zone readings, nulls with their reason; price-free", () => {
  const ctx = { anchor, plan: sellPlan, macroCard: bearish, closeMs: DAY0 };
  const ok = af.alFilterSide(-1, passSnap(), ctx);
  assert.deepEqual(ok.items, { a: true, b: true, c: true, d: true, e: true, f: true, g: true, h: true, i: true, j: true, k: true, l: true });
  assert.deepEqual([ok.all_pass, ok.nulls, ok.failing], [true, 0, []]);
  assert.equal(ok.details.zone_sd, true);
  assert.deepEqual([ok.details.pd, ok.details.beyond_pdh_pdl, ok.details.al_zone_beyond], [95.24, false, false]);
  assert.deepEqual(ok.details.vp, { poc: 0.5, vah: 0.2, val: 0.8, tail: true, anchor: "session_open" });
  const one = (over, plan = sellPlan, extra = {}) => af.alFilterSide(-1, passSnap(over), { ...ctx, plan, ...extra });
  const lv = passSnap().levels;
  // (a) MTF, (b) veto and hard block, (c) validators strict, (f) patterns.
  assert.equal(one({ sides: { SELL: { mtf: false, vfail: [], pat: true } } }).items.a, false);
  assert.equal(one({ veto_side: "SELL" }).items.b, false);
  assert.equal(one({ hard_blocks: { BUY: [], SELL: ["amd:amd_manipulation_chasing_sweep"] } }).items.b, false);
  assert.equal(one({ hard_blocks: { BUY: [], SELL: null } }).items.b, null);
  assert.equal(one({ sides: { SELL: { mtf: true, vfail: ["trend:opposing_rsi12_climax"], pat: true } } }).items.c, false, "strict: the opposing RSI12 climax fails (c)");
  assert.equal(one({ sides: { SELL: { mtf: true, vfail: ["harmonic:opposing_fit_harmonic_prz"], pat: true } } }).items.c, false);
  assert.equal(one({ sides: { SELL: { mtf: true, vfail: [], pat: false } } }).items.f, false);
  assert.deepEqual(one({ sides: {} }).details.why, { a: "mtf_unread", c: "validators_unread", f: "patterns_unread" });
  // (d) the zone must contain the entry and point the side's way.
  assert.equal(one({ levels: { ...lv, zones: [{ lo: -0.1, hi: 0.1, d: 1, sd: false }] } }).items.d, false, "a zone pointing up does not count for a SELL");
  assert.equal(one({ levels: { ...lv, zones: [{ lo: 0.2, hi: 0.4, d: -1 }] } }).items.d, false);
  // (e) TP1 within 0.25 ATR of a target ahead; (l) of a pattern level.
  assert.equal(one({}, { entry: 100, tp1: 98 }).items.e, false, "TP1 at -1: the nearest target ahead is 0.5 away");
  assert.equal(one({}, { entry: 100, tp1: 97.4 }).items.e, true, "0.2 away");
  assert.equal(one({}, { entry: 100, tp1: 98 }).items.l, false);
  assert.equal(one({ levels: { ...lv, pattern_levels: [] } }).items.l, false);
  assert.equal(one({}, { entry: 100 }).items.e, null);
  // (j) exhaustion: P/E/D at the entry >= 90 for a SELL, <= 10 for a BUY.
  assert.equal(one({ levels: { ...lv, dr15: { lo: -1, hi: 1 } } }).items.j, false, "the equilibrium");
  assert.equal(af.alFilterSide(1, passSnap({ levels: { ...lv, dr15: { lo: -0.05, hi: 2 } } }), { ...ctx, plan: { entry: 100, tp1: 104 } }).items.j, true);
  assert.equal(one({ levels: { ...lv, dr15: null } }).items.j, null);
  assert.deepEqual([one({ levels: { ...lv, pdh: -0.5 } }).details.beyond_pdh_pdl, one({ levels: { ...lv, zones: [...lv.zones, { lo: 1, hi: 1.2, d: -1 }] } }).details.al_zone_beyond], [true, true]);
  // (k) the session volume profile: a SELL passes only above VAH (owner 2026-12-12); unread is null with the snapshot's reason.
  assert.equal(one({ levels: { ...lv, vp: { poc: 0.5, vah: 1, val: 0 } } }).items.k, false);
  const noVp = one({ levels: { ...lv, vp: null, vp_why: "vp_no_session" } });
  assert.deepEqual([noVp.items.k, noVp.details.why.k], [null, "vp_no_session"]);
  // (h) the MACRO card.
  assert.equal(one({}, sellPlan, { macroCard: { ...bearish, side: "NEUTRAL" } }).items.h, true, "neutral passes (owner 2026-12-12)");
  assert.equal(one({}, sellPlan, { macroCard: { ...bearish, side: "BULLISH" } }).items.h, false);
  assert.equal(one({}, sellPlan, { macroCard: null }).items.h, null);
  assert.equal(one({}, sellPlan, { macroCard: { ...bearish, stale: true } }).items.h, null);
  // No anchor, no plan, no levels: every price-placed item is null with its reason.
  const noAnchor = af.alFilterSide(-1, passSnap(), { ...ctx, anchor: null });
  assert.deepEqual(["d", "e", "j", "k", "l"].map((x) => [noAnchor.items[x], noAnchor.details.why[x]]), ["d", "e", "j", "k", "l"].map(() => [null, "no_anchor"]));
  assert.equal(af.alFilterSide(-1, passSnap({ levels: null, levels_why: "frame_unavailable" }), ctx).details.why.d, "frame_unavailable");
  assert.equal(af.alFilterSide(-1, passSnap(), { ...ctx, plan: null }).details.why.d, "no_plan");
  // The max-zone readings: A at a dealing-range extreme at a zone; B in the far third of a zone.
  assert.deepEqual(af.maxZoneReadings(-1, 0.09, { zones: [{ lo: -0.1, hi: 0.1 }], pd: 85 }), { a: true, b: true });
  assert.deepEqual(af.maxZoneReadings(-1, -0.09, { zones: [{ lo: -0.1, hi: 0.1 }], pd: 85 }), { a: true, b: false }, "SELL near the zone's low: not the far third");
  assert.deepEqual(af.maxZoneReadings(-1, 0.09, { zones: [{ lo: -0.1, hi: 0.1 }], pd: 60 }), { a: false, b: true });
  assert.deepEqual(af.maxZoneReadings(1, -0.09, { zones: [{ lo: -0.1, hi: 0.1 }], pd: 15 }), { a: true, b: true });
  assert.deepEqual(af.maxZoneReadings(1, 0.5, { zones: [{ lo: -0.1, hi: 0.1 }], pd: 5 }), { a: false, b: false }, "outside every zone");
  assert.deepEqual(af.maxZoneReadings(1, null, {}), { a: null, b: null });
  for (const s of [ok, noAnchor, noVp]) assert.doesNotMatch(JSON.stringify(s), PRICE_LIKE);
});

test("AF-6 (g) news: no window passes; inside one the released surprise must match, else only a max-zone reversal rescues it; no actual is null", () => {
  const t = DAY0 + 13.5 * H;
  const ev = [{ title: "Nonfarm Payrolls", currency: "USD", impact: "High", time: new Date(t).toISOString() }];
  const rel = (g) => [{ title: "Nonfarm Payrolls", time: new Date(t).toISOString(), gold_direction: g }];
  assert.deepEqual(af.newsItem(-1, { events: ev, releases: rel(-1), closeMs: t - 3 * H }), { pass: true, why: "no_news_window" });
  assert.deepEqual(af.newsItem(-1, { events: ev, releases: [], closeMs: t - H }), { pass: null, why: "pre_release_no_actual" });
  assert.deepEqual(af.newsItem(-1, { events: ev, releases: rel(-1), closeMs: t + 15 * 60_000 }), { pass: true, why: "with_surprise" });
  assert.deepEqual(af.newsItem(1, { events: ev, releases: rel(-1), closeMs: t + 15 * 60_000 }), { pass: false, why: "against_surprise" });
  assert.deepEqual(af.newsItem(1, { events: ev, releases: [], closeMs: t + 15 * 60_000 }), { pass: null, why: "no_consensus_or_actual" });
  assert.deepEqual(af.newsItem(1, { events: [{ ...ev[0], impact: "Medium" }], releases: [], closeMs: t }), { pass: true, why: "no_news_window" }, "the gate's high-impact USD events only");
  // Against the surprise: g passes only through a max-zone reversal (either reading).
  const closeMs = t + 15 * 60_000;
  const against = af.alFilterSide(-1, passSnap(), { anchor, plan: sellPlan, macroCard: bearish, closeMs, events: ev, releases: rel(1) });
  assert.deepEqual([against.details.news, against.details.mz, against.items.g], ["against_surprise", { a: true, b: false }, true], "pd 95 at a zone: reading A");
  const noZone = af.alFilterSide(-1, passSnap({ levels: { ...passSnap().levels, zones: [] } }), { anchor, plan: sellPlan, macroCard: bearish, closeMs, events: ev, releases: rel(1) });
  assert.deepEqual([noZone.items.g, noZone.all_pass], [false, false]);
  const pre = af.alFilterSide(-1, passSnap(), { anchor, plan: sellPlan, macroCard: bearish, closeMs: t - H, events: ev, releases: [] });
  assert.deepEqual([pre.items.g, pre.details.why.g, pre.nulls, pre.all_pass], [null, "pre_release_no_actual", 1, true], "a null is skipped (owner 2026-12-12) and counted");
});

test("AF-7 the snapshot builder: the guard's fields, per-side MTF, failing validators and patterns, levels as anchor offsets; no anchor: levels null; price-free", () => {
  const close = DAY0 + 10 * H;
  // 48 15m bars up to the anchor: each hour's range 4 (so the 1H ATR is 4), close 2000-ish.
  const bars15 = Array.from({ length: 48 }, (_, i) => bar15(close - (48 - i) * M15, 2000, 2002, 1998, 2000 + (i === 47 ? 1 : 0)));
  const a = af.alFilterAnchor(bars15, close);
  assert.deepEqual(a, { close: 2001, unit: 4 });
  const frame5m = {
    available: true, price: 2001, atr: 1.5,
    ob_volume_zones: [{ kind: "order_block", low: 2003, high: 2005, pattern_dir: -1, volume_pattern: "resistance_confluence", sd_confirmed: true }, { kind: "breaker", low: 1995, high: 1997, pattern_dir: 1, volume_pattern: "bullish_divergence" }],
    target_confluence: { all: [{ price: 1993 }, { price: 2009 }] },
    chart_patterns: [{ status: "forming", direction: -1, upper: 2007, lower: 1991 }],
    harmonics: [],
  };
  const frame15m = { available: true, trend: { swing_dir: -1 }, dealing_range: { low: 1981, high: 2005, pd_pct: 83.3 } };
  const ctx = { lensB: { measured: true }, amd: { phase: "ACCUMULATION", direction: 0 } };
  const s = alFilterSnapshotFrom({ evalRes: { veto_side: "BUY", reason: "t" }, frame5m, frame15m, frame1h: { trend: { swing_dir: -1 } }, validatorsCtx: ctx, barCloseMs: close, closed15m: bars15, pdh: 2009, pdl: 1985, now: close + 8_000 });
  assert.equal(s.schema, af.AL_FILTER_SCHEMA);
  assert.deepEqual([s.veto_side, s.hard_blocks, s.anchor_close_ms], ["BUY", { BUY: [], SELL: [] }, close]);
  assert.deepEqual([s.sides.SELL.mtf, s.sides.SELL.pat, s.sides.SELL.vfail], [true, true, []]);
  assert.deepEqual([s.sides.BUY.mtf, s.sides.BUY.mtf_reason], [false, "counter_trend_not_at_htf_extreme"], "BUY against a falling HTF: a divergence zone, but the 15m P/E/D is no discount extreme");
  assert.equal(s.sides.BUY.pat, false);
  assert.deepEqual(s.levels.zones, [{ lo: 0.5, hi: 1, d: -1, sd: true, k: "ob" }, { lo: -1.5, hi: -1, d: 1, sd: false, k: "br" }]);
  assert.deepEqual(s.levels.targets, [-2, 2]);
  assert.deepEqual(s.levels.pattern_levels, [1.5, -2.5]);
  assert.deepEqual(s.levels.dr15, { lo: -5, hi: 1, pd: 83.3 });
  assert.deepEqual([s.levels.pdh, s.levels.pdl], [2, -4]);
  assert.deepEqual([s.orb.session, s.orb.state, s.levels.vp_why], ["london", "none", "vp_few_1m_bars"], "London's window, no 1m bars");
  // With 1m bars from the London open (no release inside the session): the profile at the session open, in offsets.
  const m1 = Array.from({ length: 120 }, (_, i) => bar1(close - 120 * 60_000 + i * 60_000, 2003.1, 2002.9, 10));
  const sv = alFilterSnapshotFrom({ evalRes: {}, frame5m, frame15m, validatorsCtx: ctx, barCloseMs: close, closed15m: bars15, bars1m: m1, now: close });
  assert.deepEqual([sv.levels.vp.anchor, sv.levels.vp.bars, Math.abs(sv.levels.vp.poc - 0.5) <= 0.05], ["session_open", 120, true]);
  const rel = alFilterSnapshotFrom({ evalRes: {}, frame5m, frame15m, validatorsCtx: ctx, barCloseMs: close, closed15m: bars15, bars1m: m1, events: [{ time: new Date(close - 60 * 60_000).toISOString(), currency: "USD", impact: "High", title: "x" }], now: close });
  assert.deepEqual([rel.levels.vp.anchor, rel.levels.vp.bars], ["release", 60], "anchored at the release inside the session");
  assert.doesNotMatch(JSON.stringify(s), PRICE_LIKE);
  // The decision places a SELL entry inside the supply OB and finds it again from its own 15m bars.
  const side = af.alFilterSide(-1, s, { anchor: af.alFilterAnchor(bars15, s.anchor_close_ms), plan: { entry: 2004, tp1: 1993 }, macroCard: bearish, closeMs: close });
  assert.deepEqual([side.items.d, side.items.e, side.items.l, side.details.pd], [true, true, false, 95.83]);
  // No anchor bar: the levels are not stored, and say why.
  const noAnchor = alFilterSnapshotFrom({ evalRes: {}, frame5m, frame15m, validatorsCtx: ctx, barCloseMs: close, closed15m: bars15.slice(0, 40), now: close });
  assert.deepEqual([noAnchor.levels, noAnchor.levels_why], [null, "no_anchor"]);
  const noFrame = alFilterSnapshotFrom({ evalRes: {}, frame5m: { available: false }, barCloseMs: close, closed15m: bars15, now: close });
  assert.deepEqual([noFrame.levels, noFrame.levels_why, noFrame.sides], [null, "frame_unavailable", { BUY: null, SELL: null }]);
  assert.equal(alFilterSnapshotFrom({ evalRes: {} }), null, "no bar close: no snapshot");
});

test("AF-8 closed bars only: the decision reads the newest snapshot at or before its close, at most ten minutes old; off reads and writes nothing", async () => {
  const close = DAY0 + 10 * H;
  const store = new Map();
  let gets = 0, puts = 0;
  const kvSpy = { get: async (k) => { gets += 1; return store.get(k) ?? null; }, put: async (k, v) => { puts += 1; store.set(k, v); } };
  const snap = (ms) => ({ ...passSnap(), bar_close_ms: ms });
  assert.equal(await af.writeAlFilterSnapshot({ SIGNAL_CACHE: kvSpy }, snap(close)), "off");
  assert.equal(await af.readAlFilterSnapshot({ SIGNAL_CACHE: kvSpy }, { closeMs: close }), undefined);
  assert.deepEqual([gets, puts], [0, 0]);
  const env = { SIGNAL_CACHE: kvSpy, AL_INTEGRATION: "filter=record" };
  for (const ms of [close - 3 * M5, close - 2 * M5, close - M5, close, close + M5]) assert.equal(await af.writeAlFilterSnapshot(env, snap(ms)), "written");
  assert.equal(JSON.parse(store.get(af.AL_FILTER_SNAPSHOT_KEY)).length, 4);
  assert.equal((await af.readAlFilterSnapshot(env, { closeMs: close })).bar_close_ms, close, "the bar after the close is never read");
  const stale = { SIGNAL_CACHE: { get: async () => JSON.stringify([snap(close - 3 * M5)]) }, AL_INTEGRATION: "filter=on" };
  assert.equal(await af.readAlFilterSnapshot(stale, { closeMs: close }), null);
  const later = { SIGNAL_CACHE: { get: async () => JSON.stringify([snap(close + M5)]) }, AL_INTEGRATION: "filter=on" };
  assert.equal(await af.readAlFilterSnapshot(later, { closeMs: close }), null);
  const broken = { SIGNAL_CACHE: { get: async () => { throw new Error("kv down"); }, put: async () => { throw new Error("kv down"); } }, AL_INTEGRATION: "filter=on" };
  assert.equal(await af.readAlFilterSnapshot(broken, { closeMs: close }), null);
  assert.equal(await af.writeAlFilterSnapshot(broken, snap(close)), "failed");
  // Unavailable: nothing held under on; the stamp says so.
  const r = af.alFilterReading(null, { closeMs: close });
  const g = { long: { allowed: true, checks: [] }, short: { allowed: true, checks: [] } };
  assert.equal(af.withAlFilterChecks(g, r, "on"), g);
  assert.deepEqual([af.alFilterStamp(r, { mode: "on", stance: "SELL" }).available, af.alFilterStamp(r, { mode: "on" }).applied], [false, false]);
  assert.equal(af.alFilterStamp(r, { mode: "off" }), null);
});

test("AF-9 veto only: on closes a failing side with the named check and never opens one; record names would_hold; the stamp is compact and price-free", () => {
  const bars15 = Array.from({ length: 48 }, (_, i) => bar15(DAY0 + 10 * H - (48 - i) * M15, 99, 101, 97, 100));
  const snap = { ...passSnap(), anchor_close_ms: DAY0 + 10 * H };
  const plans = { long: { entry: 100, tp1: 104 }, short: { entry: 100, tp1: 94 } };
  const r = af.alFilterReading(snap, { closeMs: DAY0 + 10 * H, bars15, plans, macroCard: bearish });
  assert.equal(r.sides.short.all_pass, true);
  assert.equal(r.sides.long.all_pass, false);
  assert.deepEqual(r.held.short, []);
  assert.ok(r.held.long.includes("d") && r.held.long.includes("h"));
  assert.match(r.checks.long[0].detail, /Algo Labs filter: the BUY checklist fails \(.*d.*h.*\): no BUY entry/);
  const g = { long: { allowed: true, checks: [{ id: "quorum", pass: true }] }, short: { allowed: true, checks: [] } };
  assert.equal(af.withAlFilterChecks(g, r, "record"), g);
  const on = af.withAlFilterChecks(g, r, "on");
  assert.deepEqual([on.long.allowed, on.long.checks.map((c) => c.id), on.short], [false, ["quorum", "al_filter"], g.short]);
  assert.equal(g.long.allowed, true, "a copy");
  const blocked = { long: { allowed: false, checks: [] }, short: { allowed: false, checks: [] } };
  assert.deepEqual([af.withAlFilterChecks(blocked, r, "on").short.allowed], [false], "never opens a side");
  const st = af.alFilterStamp(r, { mode: "record", stance: "BUY" });
  assert.deepEqual([st.all_pass, st.applied, st.available], [{ BUY: false, SELL: true }, false, true]);
  assert.deepEqual(st.would_hold, r.sides.long.failing);
  assert.equal(af.alFilterStamp(r, { mode: "record", stance: "SELL" }).would_hold, null);
  assert.equal(af.alFilterLine(st), null);
  const so = af.alFilterStamp(r, { mode: "on", stance: "WAIT" });
  assert.equal(so.applied, true);
  assert.match(af.alFilterLine(so), /^Algo Labs filter: BUY \(fails .*\) held before the council\.$/);
  assert.doesNotMatch(JSON.stringify(st), PRICE_LIKE);
  assert.ok(JSON.stringify(st).length < 2000, `compact: ${JSON.stringify(st).length} chars`);
});

test("AF-10 R by item (measurement helper): the decided side's items split the joined R", () => {
  const items = (d) => ({ a: true, b: true, c: true, d, e: true, f: true, g: null, h: true, i: true, j: false, k: true, l: true });
  const rows = [
    { stance: "SELL", r: 1.5, al_filter: { items: { SELL: items(true) } } },
    { stance: "SELL", r: -1, al_filter: { items: { SELL: items(false) } } },
    { stance: "BUY", r: 2, al_filter: { items: { SELL: items(true) } } },
    { stance: "SELL", r: null, al_filter: { items: { SELL: items(true) } } },
  ];
  const out = af.alFilterRByItem(rows);
  assert.deepEqual(out.d, { pass: { n: 1, mean_r: 1.5 }, fail: { n: 1, mean_r: -1 }, null: { n: 0, mean_r: null } });
  assert.deepEqual(out.g.null, { n: 2, mean_r: 0.25 });
  assert.deepEqual(out.j.fail, { n: 2, mean_r: 0.25 });
});

test("AF-11 the paper trade's entry snapshot: ORB, exhaustion and the session volume profile against the entry, written once; price-free", () => {
  const ctx = {
    unit: 4,
    orb: { session: "london", dir: 1, state: "held", minutes_since_breakout: 45, width_atr: 1.1, width_class: "compression", release_in_range: false },
    vp: { poc: 2000, vah: 2002, val: 1998, anchor: "release" },
    dr15: { low: 1980, high: 2010 },
    pdh: 2007, pdl: 1985,
    zones: [{ low: 2012, high: 2014 }],
  };
  const p = entryPositionOf(-1, 2008, ctx);
  assert.deepEqual(p.orb, { dir: 1, state: "held", minutes_since_breakout: 45, width_class: "compression", width_atr: 1.1, release_in_range: false, session: "london", side_vs_orb: "against_held" });
  assert.deepEqual(p.exhaustion, { pd_15m: 93.33, exhausted: true, beyond_pdh_pdl: true, al_zone_beyond: true });
  assert.deepEqual(p.session_vp, { poc_atr: 2, vah_atr: 1.5, val_atr: 2.5, in_low_volume_tail: true, anchor: "release" });
  const buy = entryPositionOf(1, 2000, { ...ctx, vp: { why: "vp_no_session" } });
  assert.deepEqual([buy.orb.side_vs_orb, buy.exhaustion.exhausted, buy.exhaustion.beyond_pdh_pdl, buy.session_vp], ["with_held", false, false, { why: "vp_no_session" }]);
  const ev = { action: "SELL", validators: {}, plan: { entry: 2008, tp1: 2000, net_rrr: 1, risk_atr: 1 } };
  const s = algoEntrySnapshot(ev, ctx);
  assert.deepEqual([s.orb.side_vs_orb, s.exhaustion.exhausted, s.session_vp.in_low_volume_tail], ["against_held", true, true]);
  assert.equal("orb" in algoEntrySnapshot(ev), false, "without the context, as before");
  assert.doesNotMatch(JSON.stringify(s), PRICE_LIKE);
  // The context builder: none without a bar close; the readings from the run's own bars.
  assert.equal(algoEntryContextFrom({}), null);
  const close = DAY0 + 10 * H;
  const bars15 = Array.from({ length: 48 }, (_, i) => bar15(close - (48 - i) * M15, 2000, 2002, 1998, 2000));
  const c = algoEntryContextFrom({ frame5m: { ob_volume_zones: [{ low: 1, high: 2 }] }, frame15m: { dealing_range: { low: 1990, high: 2010 } }, barCloseMs: close, closed15m: bars15, pdh: 2010, pdl: 1990 });
  assert.deepEqual([c.unit, c.dr15, c.zones.length, c.orb.session], [4, { low: 1990, high: 2010 }, 1, "london"]);
});

// The frozen production capture of 2026-11-20 through runDecisionEngine (as test/al-guard.test.mjs ALG-6).
async function captureRun() {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY, closeMs = Math.floor(now / M15) * M15, close = new Date(closeMs).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = () => ({ inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending" });
  const answer = (stance, entry) => ({ stance, bias: stance === "BUY" ? "BULLISH" : "BEARISH", confidence: 0.7, entry_type: entry, target: "tp1", summary: `Decision ${stance}, the witnesses lean that way.`, reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] });
  const executor = (t) => ({
    connected: true, received_ms: t - 2_000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: strategy.price, ask: strategy.price + 0.2, spread_points: 20 },
    positions: [], orders: []
  });
  const run = async ({ mode = "intraday", ans, sw, snaps = [] }) => {
    de.resetDecisionSchemaCacheForTests();
    let calls = 0;
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => { calls += 1; return { response: JSON.stringify(ans) }; } }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", COUNCIL_SKIP_BLOCKED: "on", ...RFC2C_OFF, ...(sw ? { AL_INTEGRATION: `filter=${sw}` } : {}) };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, mode);
    if (snaps.length) await env.SIGNAL_CACHE.put(af.AL_FILTER_SNAPSHOT_KEY, JSON.stringify(snaps));
    const warn = console.warn; console.warn = () => {};
    const sent = [];
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(), send: async (m) => { sent.push(m); } }); } finally { console.warn = warn; }
    const stored = JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
    const signal = ea.eaSignalFromDecision({ decision: stored, now: now + 6_000 });
    const intents = oe.planIntents({ signal, control: { mode: "active" }, settings: { ...oe.OMEGA_DEFAULTS, enabled: true, tp_ladder: false }, executor: executor(now + 60_000), now: now + 60_000, engineEnabled: true });
    return { stored, signal, intents, calls, sent };
  };
  // The anchor: the capture's last 15m bar (its 15m bars run past the replayed close; the decision finds it the same way).
  const anchorMs = Date.parse(slim.m15Bars.at(-1).close_time);
  const anchorOf = af.alFilterAnchor(slim.m15Bars, anchorMs);
  // A snapshot under which the SELL plan (entry, tp1) passes every item, and the BUY fails; `zone: false` fails the SELL's (d).
  const snapFor = (trade, { ms = closeMs, zone = true } = {}) => {
    const E = (trade.entry - anchorOf.close) / anchorOf.unit, T = (trade.tp1 - anchorOf.close) / anchorOf.unit;
    const r4 = (x) => Math.round(x * 1e4) / 1e4;
    return {
      schema: af.AL_FILTER_SCHEMA, bar_close_ms: ms, at_ms: ms + 8_000, anchor_close_ms: anchorMs, veto_side: null, hard_blocks: { BUY: [], SELL: [] }, reason: "test",
      sides: { BUY: { mtf: false, mtf_reason: "counter_trend_requires_divergence", vfail: [], pat: false }, SELL: { mtf: true, mtf_reason: "htf_aligned", vfail: [], pat: true } },
      orb: { dir: 0, state: "none", minutes_since_breakout: null, width_class: null, release_in_range: null, session: null },
      levels: {
        zones: zone ? [{ lo: r4(E - 0.1), hi: r4(E + 0.1), d: -1, sd: true, k: "ob" }] : [],
        targets: [r4(T)], pattern_levels: [r4(T + 0.1)], dr15: { lo: r4(E - 1), hi: r4(E + 0.05), pd: 50 }, pdh: r4(E + 2), pdl: r4(E - 3),
        vp: { poc: r4(E - 0.5), vah: r4(E - 0.2), val: r4(E - 0.8), anchor: "session_open", bars: 120 },
      },
    };
  };
  return { run, answer, snapFor, closeMs };
}

test("AF-12 the real capture: off and record are today's decision byte for byte but record's own al_filter (stance, trade, EA signal, Omega, message)", async () => {
  const { run, answer, snapFor } = await captureRun();
  const sell = (await run({ ans: answer("SELL", "market") })).stored.trade;
  for (const mode of ["scalp", "intraday"]) {
    for (const ans of [answer("SELL", "market"), answer("SELL", "limit"), answer("BUY", "market")]) {
      for (const snaps of [[], [snapFor(sell)], [snapFor(sell, { zone: false })]]) {
        const tag = `${mode} ${ans.stance} ${ans.entry_type} ${snaps.length ? snaps[0].levels.zones.length : "none"}`;
        const base = await run({ mode, ans, snaps }), off = await run({ mode, ans, sw: "off", snaps }), rec = await run({ mode, ans, sw: "record", snaps });
        assert.equal("al_filter" in base.stored, false, `${tag}: unset adds nothing`);
        assert.equal("al_filter" in off.stored, false, `${tag}: off adds nothing`);
        const { al_filter: p, ...recRest } = rec.stored;
        assert.deepEqual([off.stored, off.signal, off.intents, off.calls], [base.stored, base.signal, base.intents, base.calls], `${tag}: off is today's`);
        assert.deepEqual([recRest, rec.signal, rec.intents, rec.calls], [off.stored, off.signal, off.intents, off.calls], `${tag}: record changes nothing`);
        assert.deepEqual(rec.sent, off.sent, `${tag}: record's message is off's`);
        assert.equal(p.available, snaps.length > 0, tag);
        assert.doesNotMatch(JSON.stringify(p), PRICE_LIKE, `${tag}: price-free`);
      }
    }
  }
  // record names what on would hold, and the all-pass SELL holds nothing.
  const pass = await run({ ans: answer("SELL", "market"), sw: "record", snaps: [snapFor(sell)] });
  assert.deepEqual([pass.stored.stance, pass.stored.al_filter.all_pass, pass.stored.al_filter.would_hold, pass.stored.al_filter.applied], ["SELL", { BUY: false, SELL: true }, null, false]);
  const fail = await run({ ans: answer("SELL", "market"), sw: "record", snaps: [snapFor(sell, { zone: false })] });
  assert.equal(fail.stored.stance, "SELL");
  assert.ok(fail.stored.al_filter.would_hold.includes("d"));
});

test("AF-13 on: a SELL failing an item is a WAIT with the al_filter check naming it, no trade and no EA side; all-pass, no, stale or a later snapshot change nothing", async () => {
  const { run, answer, snapFor, closeMs } = await captureRun();
  const ans = answer("SELL", "market");
  const off = await run({ ans, sw: "off" });
  assert.equal(off.stored.stance, "SELL");
  assert.ok(off.stored.trade, "the capture trades under off");
  const sell = off.stored.trade;
  // Held: the SELL's entry is in no Algo Labs zone pointing down, (d).
  const on = await run({ ans, sw: "on", snaps: [snapFor(sell, { zone: false })] });
  assert.equal(on.stored.stance, "WAIT");
  assert.equal(on.stored.trade, null, "no trade, no Signal Ledger row");
  const chk = on.stored.guardrails.short.checks.at(-1);
  assert.deepEqual([on.stored.guardrails.short.allowed, chk.id], [false, "al_filter"]);
  assert.match(chk.detail, /the SELL checklist fails \(d.*\)/);
  assert.equal(on.stored.al_filter.applied, true);
  assert.equal(on.signal.side ?? "NONE", "NONE", "no side to the EA");
  assert.equal(on.intents.intents.some((i) => i.kind === "open" || i.kind === "place_limit"), false, "Omega opens nothing");
  assert.match(de.decisionMessage(on.stored), /Algo Labs filter: BUY \(fails .*\); SELL \(fails d.*\) held before the council\./);
  // All-pass SELL: the decision, its signal and Omega's plan are off's (only the failing BUY side's guardrails differ).
  const allPass = await run({ ans, sw: "on", snaps: [snapFor(sell)] });
  assert.deepEqual([allPass.stored.stance, allPass.stored.trade, allPass.signal, allPass.intents], [off.stored.stance, off.stored.trade, off.signal, off.intents]);
  assert.deepEqual([allPass.stored.al_filter.all_pass.SELL, allPass.stored.guardrails.long.allowed, allPass.stored.guardrails.short.allowed], [true, false, off.stored.guardrails.short.allowed]);
  // No snapshot, a stale one, or one after the close: unchanged and available false.
  for (const [label, snaps] of [["none", []], ["stale", [snapFor(sell, { ms: closeMs - 3 * M5, zone: false })]], ["lookahead", [snapFor(sell, { ms: closeMs + M5, zone: false })]]]) {
    const r = await run({ ans, sw: "on", snaps });
    const { al_filter: p, ...rest } = r.stored;
    assert.deepEqual([rest, r.signal, r.intents, r.calls], [off.stored, off.signal, off.intents, off.calls], label);
    assert.deepEqual([p.available, p.applied], [false, false], label);
  }
  // Veto only: a BUY answer is never made into anything new.
  const buyOn = await run({ ans: answer("BUY", "market"), sw: "on", snaps: [snapFor(sell)] });
  assert.notEqual(buyOn.stored.stance, "BUY", "the failing BUY side is held");
  assert.notEqual(buyOn.signal.side, "BUY");
  assert.notEqual(buyOn.stored.stance, "SELL", "and the council's BUY is not turned into the all-pass SELL");
});

test("AF-14 the owner's rules (2026-12-12): a null is skipped, a neutral MACRO passes, (k) is the side's low-volume tail, max-zone A or B", () => {
  const ctx = { anchor, plan: sellPlan, macroCard: bearish, closeMs: DAY0 };
  const lv = passSnap().levels;
  // Rule 1: null = skip. One unread item, the rest true: all_pass true, the null counted with its why, nothing failing.
  const oneNull = af.alFilterSide(-1, passSnap(), { ...ctx, macroCard: null });
  assert.deepEqual([oneNull.items.h, oneNull.details.why.h, oneNull.nulls, oneNull.failing, oneNull.all_pass], [null, "macro_unread", 1, [], true]);
  // A false item still fails, nulls or not.
  const nullAndFalse = af.alFilterSide(-1, passSnap({ veto_side: "SELL" }), { ...ctx, macroCard: null });
  assert.deepEqual([nullAndFalse.all_pass, nullAndFalse.failing, nullAndFalse.nulls], [false, ["b"], 1]);
  // Every item null: the side is unavailable (all_pass null), nothing failing, no check, never held or would_hold.
  const empty = { schema: af.AL_FILTER_SCHEMA, bar_close_ms: 0, anchor_close_ms: 0, veto_side: null, hard_blocks: { BUY: null, SELL: null }, sides: {}, orb: null, levels: null, levels_why: "frame_unavailable" };
  const H = 3_600_000, t = DAY0 + 10 * H;
  const ev = [{ time: new Date(t).toISOString(), impact: "High", currency: "USD", title: "CPI" }];
  const reading = af.alFilterReading(empty, { closeMs: t - H, bars15: [], plans: { long: null, short: sellPlan }, events: ev, releases: [], macroCard: null });
  const side = reading.sides.short;
  assert.equal(Object.values(side.items).every((v) => v === null), true, "every item unread (the pre-release window nulls (g))");
  assert.deepEqual([side.all_pass, side.failing, side.nulls], [null, [], af.AL_FILTER_ITEMS.length]);
  assert.deepEqual([reading.checks.short, reading.held.short], [[], []], "no check, no hold");
  const st = af.alFilterStamp(reading, { mode: "record", stance: "SELL" });
  assert.deepEqual([st.all_pass.SELL, st.would_hold, st.applied], [null, null, false]);
  const on = af.alFilterStamp(reading, { mode: "on", stance: "SELL" });
  assert.deepEqual([on.would_hold, on.applied], [null, false]);
  // Rule 2: (h) a neutral MACRO passes with why macro_neutral; only a card against the side fails.
  const neutral = af.alFilterSide(-1, passSnap(), { ...ctx, macroCard: { ...bearish, side: "NEUTRAL" } });
  assert.deepEqual([neutral.items.h, neutral.details.macro, neutral.all_pass], [true, "macro_neutral", true]);
  assert.equal(af.alFilterSide(-1, passSnap(), { ...ctx, macroCard: { ...bearish, side: "BULLISH" } }).items.h, false);
  assert.equal(af.alFilterSide(1, passSnap(), { ...ctx, plan: { entry: 100, tp1: 103 }, macroCard: { ...bearish, side: "NEUTRAL" } }).items.h, true, "neutral passes a BUY too");
  // Rule 3: (k) the side's low-volume tail. SELL at E 0: above VAH passes; inside the value area or below VAL fails.
  const k = (dir, vp, plan) => af.alFilterSide(dir, passSnap({ levels: { ...lv, vp } }), { ...ctx, plan });
  const buyPlan = { entry: 100, tp1: 103 };
  assert.equal(k(-1, { poc: -0.5, vah: -0.2, val: -0.8 }, sellPlan).items.k, true, "SELL above VAH");
  assert.equal(k(-1, { poc: 0, vah: 0.3, val: -0.3 }, sellPlan).items.k, false, "SELL inside the value area");
  assert.equal(k(-1, { poc: 0, vah: 0, val: -0.3 }, sellPlan).items.k, false, "SELL at VAH: not beyond it");
  assert.equal(k(-1, { poc: 0.5, vah: 0.8, val: 0.2 }, sellPlan).items.k, false, "SELL below VAL: the other side's tail");
  assert.equal(k(1, { poc: 0.5, vah: 0.8, val: 0.2 }, buyPlan).items.k, true, "BUY below VAL");
  assert.equal(k(1, { poc: 0, vah: 0.3, val: -0.3 }, buyPlan).items.k, false, "BUY inside the value area");
  assert.equal(k(1, { poc: -0.5, vah: -0.2, val: -0.8 }, buyPlan).items.k, false, "BUY above VAH");
  const inside = k(-1, { poc: 0, vah: 0.3, val: -0.3, anchor: "release" }, sellPlan);
  assert.deepEqual(inside.details.vp, { poc: 0, vah: -0.3, val: 0.3, tail: false, anchor: "release" }, "the distances and in_low_volume_tail still stamped");
  // would_hold recomputed where (h) is neutral: the decided SELL is no longer held for (h); a real fail still is.
  const snapRing = passSnap();
  const sideNeutral = af.alFilterSide(-1, snapRing, { ...ctx, macroCard: { ...bearish, side: "NEUTRAL" } });
  const sideNeutralInside = af.alFilterSide(-1, passSnap({ levels: { ...lv, vp: { poc: 0, vah: 0.3, val: -0.3 } } }), { ...ctx, macroCard: { ...bearish, side: "NEUTRAL" } });
  const asReading = (short) => ({ available: true, snapshot_bar_close_ms: 0, age_ms: 0, orb: null, sides: { long: sideNeutral, short }, held: { long: [], short: short.all_pass === false ? short.failing : [] }, checks: { long: [], short: [] } });
  assert.equal(af.alFilterStamp(asReading(sideNeutral), { mode: "record", stance: "SELL" }).would_hold, null, "neutral (h) alone no longer holds the SELL");
  assert.deepEqual(af.alFilterStamp(asReading(sideNeutralInside), { mode: "record", stance: "SELL" }).would_hold, ["k"], "inside the value area still does");
  // Rule 4: max-zone A or B, both stamped; either rescues (g) (AF-6 covers the rescue).
  assert.deepEqual(Object.keys(neutral.details.mz), ["a", "b"]);
});
