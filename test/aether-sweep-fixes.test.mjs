// The Aether interface sweep's xauusd fixes (2026-12-01): F6 and F7 (the Mizan witness's writes and scorer), B1 (the
// OmegaGateway owner checks fail closed) and C2 (INDICATOR_SOURCE other than "local" cannot stall the H1 chain).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { reconcileMizanProbeParity, scoreMizanReadings, mizanParityState, MIZAN_LATEST_KEY } from "../src/mizan-witness.mjs";
import { ensureLensReadingsSchema, resetLensReadingsSchemaForTests } from "../src/lens-policy.mjs";
import { indicatorSourceModeOf } from "../src/webhook-retirement.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

function d1() {
  const raw = new DatabaseSync(":memory:");
  const sqls = [];
  return {
    raw, sqls,
    prepare(sql) {
      sqls.push(sql);
      let params = [];
      const stmt = {
        bind(...a) { params = a.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = raw.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async first() { return raw.prepare(sql).get(...params) ?? null; },
        async all() { return { results: raw.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}
function kv() {
  const m = new Map(), puts = [], gets = [];
  return { map: m, puts, gets, get: async (k) => { gets.push(k); return m.get(k) ?? null; }, put: async (k, v) => { puts.push(k); m.set(k, v); }, delete: async (k) => { m.delete(k); } };
}

const OPEN = 1796126400000;
const keyOf = (i) => `OANDA:XAUUSD:15:${OPEN + i * 900_000}`;
const record = (k) => ({ engine: "probe_mizan", candle_key: k, timeframe: "15", candle_time: new Date(Number(k.split(":").pop())).toISOString(), provenance: { source_hash: "a".repeat(64), implementation_hash: "b".repeat(64) }, values: { comparable: { probe_mizan_hud: { net_witness: 0.4, prior_edge: 0.2 } } } });

test("F6: the latest reading is written only for a newer close; no hook read while webhooks are retired; no DDL on the decision read", async () => {
  const buf = kv(), sig = kv();
  const env = { WEBHOOK_BUFFER: buf, SIGNAL_CACHE: sig };
  for (const i of [0, 1]) await buf.put(`localcalc-observed:${keyOf(i)}:probe_mizan`, JSON.stringify(record(keyOf(i))));
  await reconcileMizanProbeParity(env, keyOf(1), { now: OPEN + 3_600_000 });
  assert.equal(sig.puts.filter((k) => k === MIZAN_LATEST_KEY).length, 1);
  // The sweep revisits the same candle, and an older one: neither rewrites the latest reading.
  await reconcileMizanProbeParity(env, keyOf(1), { now: OPEN + 3_700_000 });
  await reconcileMizanProbeParity(env, keyOf(0), { now: OPEN + 3_800_000 });
  assert.equal(sig.puts.filter((k) => k === MIZAN_LATEST_KEY).length, 1, "an equal or older close is not rewritten");
  assert.equal(JSON.parse(sig.map.get(MIZAN_LATEST_KEY)).candle_key, keyOf(1));
  // No read of the Probe's TradingView alert key while WEBHOOK_INGEST is off (the default since S3).
  assert.ok(!buf.gets.some((k) => k.startsWith("candle:")), "no dead hook read");
  // With S3's rollback (WEBHOOK_INGEST "on") the hook is read again.
  await reconcileMizanProbeParity({ ...env, WEBHOOK_INGEST: "on" }, keyOf(1), { now: OPEN + 3_900_000 });
  assert.ok(buf.gets.some((k) => k === `candle:${keyOf(1)}:probe_mizan_hud`));

  // The decision's parity read runs no CREATE statement.
  const db = d1();
  const st = await mizanParityState(db, { now: OPEN });
  assert.equal(st.running, false);
  assert.ok(!db.sqls.some((q) => /CREATE\s/i.test(q)), "no DDL per decision");
});

test("F7: unscorable readings are voided and never hold the batch; pending ones wait; void never counts in the floor", async () => {
  resetLensReadingsSchemaForTests();
  const db = d1(), sig = kv();
  await ensureLensReadingsSchema(db);
  // A cached 15m series of 60 bars, the first closing at T0.
  const T0 = Date.parse("2026-11-20T00:15:00.000Z");
  const candles = Array.from({ length: 60 }, (_, i) => { const c = 4000 + i * 0.5; return { open_time: new Date(T0 - 900_000 + i * 900_000).toISOString(), close_time: new Date(T0 + i * 900_000).toISOString(), open: c, high: c + 2, low: c - 2, close: c + 0.4 }; });
  await sig.put("market-data:v2:series:OANDA:XAUUSD|15m", JSON.stringify({ candles }));
  const ins = (id, atMs) => db.prepare("INSERT INTO lens_readings (id, lens, kind, at_ms, mode, side, outcome) VALUES (?, 'mizan', 'witness', ?, 'intraday', 1, NULL)").bind(id, atMs).run();
  // 120 readings older than the series (can never be scored), a scorable one, one inside its horizon, one after the series.
  for (let i = 0; i < 120; i++) await ins(`old:${i}`, T0 - (200 - i) * 900_000);
  await ins("scorable", T0 + 30 * 900_000);
  await ins("pending", T0 + 57 * 900_000);
  await ins("future", T0 + 70 * 900_000);
  const now = T0 + 60 * 900_000;
  const env = { DB: db, SIGNAL_CACHE: sig };
  const first = await scoreMizanReadings(env, { now });
  assert.equal(first.status, "ok");
  const second = await scoreMizanReadings(env, { now: now + 1 });
  assert.equal(second.status, "ok");
  const out = (id) => db.raw.prepare("SELECT outcome FROM lens_readings WHERE id = ?").get(id)?.outcome ?? null;
  assert.equal(out("old:0"), "void");
  assert.equal(out("old:119"), "void");
  assert.ok(["hit", "miss", "neutral"].includes(out("scorable")), "the scorable reading is scored once the old ones leave the queue");
  assert.equal(out("pending"), null, "still inside its 6-bar horizon");
  assert.equal(out("future"), null, "after the series' last bar: not selected, not voided");
  const counted = db.raw.prepare("SELECT COUNT(*) AS n FROM lens_readings WHERE lens = 'mizan' AND outcome IN ('hit', 'miss')").get().n;
  assert.ok(counted <= 1, "void readings never count in the floor");
});

test("C2: INDICATOR_SOURCE other than local cannot select the webhook chain while webhooks are retired; the configs say local", () => {
  assert.deepEqual(indicatorSourceModeOf({}), { mode: "local", refused: false });
  assert.deepEqual(indicatorSourceModeOf({ INDICATOR_SOURCE: "local" }), { mode: "local", refused: false });
  assert.deepEqual(indicatorSourceModeOf({ INDICATOR_SOURCE: "webhook" }), { mode: "local", refused: true }, "no webhook can arrive: the chain would stall");
  assert.deepEqual(indicatorSourceModeOf({ INDICATOR_SOURCE: "tradingview" }), { mode: "local", refused: true });
  assert.deepEqual(indicatorSourceModeOf({ INDICATOR_SOURCE: "webhook", WEBHOOK_INGEST: "on" }), { mode: "webhook", refused: false }, "S3's rollback restores it");
  for (const rel of ["wrangler.jsonc", "wrangler.preview.jsonc"]) {
    const text = readFileSync(join(root, rel), "utf8");
    const m = text.match(/"INDICATOR_SOURCE"\s*:\s*"([^"]*)"/);
    assert.ok(m, `${rel} sets INDICATOR_SOURCE`);
    assert.equal(m[1], "local", `${rel}: INDICATOR_SOURCE must be "local" (webhooks are retired since S3)`);
  }
});

test("B1: OmegaGateway's council, setCouncilAuto and unpinStrategy refuse when OWNER_ACCESS_SUB is unset (fail closed)", async () => {
  const out = await build({
    entryPoints: [join(root, "src/index.ts")], bundle: true, format: "esm", platform: "browser", conditions: ["workerd", "worker", "browser"], write: false, logLevel: "silent",
    alias: { "cloudflare:workers": join(root, "test/support/cloudflare-workers-stub.mjs") }
  });
  const dir = await mkdtemp(join(tmpdir(), "ai-worker-b1-"));
  const file = join(dir, "worker.mjs");
  await writeFile(file, out.outputFiles[0].text);
  const mod = await import(pathToFileURL(file).href);
  await rm(dir, { recursive: true, force: true });
  const ctx = { waitUntil: () => {}, passThroughOnException() {} };
  const touched = [];
  const db = { prepare: (sql) => { touched.push(sql); throw new Error("must not reach the database"); } };
  for (const sub of [undefined, ""]) {
    const gw = new mod.OmegaGateway(ctx, { SIGNAL_CACHE: kv(), DB: db, ...(sub === undefined ? {} : { OWNER_ACCESS_SUB: sub }) });
    assert.deepEqual(await gw.council({ action: "start", actor_sub: "anyone" }), { ok: false, error: "owner_only" });
    assert.deepEqual(await gw.setCouncilAuto({ on: true, actor_sub: "anyone" }), { ok: false, error: "owner_only" });
    assert.deepEqual(await gw.unpinStrategy({ strategy_id: "x", actor_sub: "anyone" }), { ok: false, error: "owner_only" });
  }
  // Set but not matching: refused as before.
  const gw = new mod.OmegaGateway(ctx, { SIGNAL_CACHE: kv(), DB: db, OWNER_ACCESS_SUB: "the-owner" });
  assert.deepEqual(await gw.council({ action: "start", actor_sub: "someone-else" }), { ok: false, error: "owner_only" });
  assert.deepEqual(touched, []);
});

test("C2b: the scheduled H1 backfill uses the guarded mode; INDICATOR_SOURCE webhook without WEBHOOK_INGEST still records the fail-closed run", async () => {
  const { backfillRecentAnalyses, closedH1CandleKeys, LOCAL_MISSING_AFTER_MS } = await import("../src/parity-sweep.mjs");
  // A Tuesday H1 close, LOCAL_MISSING_AFTER_MS + 1 minute ago: no local record and no webhook payload arrived.
  const close = Date.parse("2026-11-03T14:00:00.000Z");
  const now = close + LOCAL_MISSING_AFTER_MS + 60_000;
  const [key] = closedH1CandleKeys(now, { lookback: 1 });
  const db = { prepare() { return { bind() { return { async first() { return null; }, async all() { return { results: [] }; } }; } }; } };
  const run = async (env) => {
    const calls = [];
    await backfillRecentAnalyses(env, { now, lookback: 1, loadPayloads: async () => ({}), runAnalysis: async (_e, k) => { calls.push(k); } });
    return calls;
  };
  // "webhook" while webhooks are retired: the local fail-closed path runs, no wait for payloads that cannot arrive.
  assert.deepEqual(await run({ DB: db, WEBHOOK_BUFFER: kv(), INDICATOR_SOURCE: "webhook" }), [key]);
  // With S3's rollback (WEBHOOK_INGEST "on") the legacy path waits for its payloads, as before.
  assert.deepEqual(await run({ DB: db, WEBHOOK_BUFFER: kv(), INDICATOR_SOURCE: "webhook", WEBHOOK_INGEST: "on" }), []);
  // Local (the configs): the fail-closed run.
  assert.deepEqual(await run({ DB: db, WEBHOOK_BUFFER: kv(), INDICATOR_SOURCE: "local" }), [key]);
});
