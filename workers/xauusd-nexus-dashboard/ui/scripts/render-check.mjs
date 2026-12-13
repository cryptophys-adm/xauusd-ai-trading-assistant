// The Nexus page render check (Track C1; .github/workflows/validate-nexus-dashboard.yml, `npm run render-check`).
//
// esbuild bundles scripts/render-entry.tsx as CommonJS for Node (an ESM bundle breaks on react-dom/server's dynamic
// require), with lightweight-charts aliased to scripts/lw-stub.mjs. For each view of the registry it renders the
// static markup (react-dom/server renderToStaticMarkup) over:
//   - the fixture (test/fixtures/nexus-intel/*.json, nexus-ez1/*.json), which must also show the entry's `shows` texts
//     and none of its `hides` texts;
//   - the not_found bodies: the AI Worker's unrouted /api/* answer { error: "Not found" }, the { status: "not_found" }
//     of its per-key reads, a route's { status: "error" }, an empty object and null, plus the entry's own `missing`;
//   - the fixture with each path nulled in turn;
//   - the fixture with each array emptied.
// At most MAX_VARIANTS per view (evenly spaced past that, the fixture and the not_found bodies always kept). A variant
// fails on a thrown error, or on "NaN", "undefined" or "[object Object]" in the markup. Exit 0 when every variant
// passes, 1 on a finding, 2 when the check itself cannot run (the bundle).
//
// `--self-test` runs the same check over the registry's BROKEN views (each prints NaN, undefined or [object Object], or
// throws) and must fail: it exits 1 when it caught every one of them, and 0, with what it missed, when it did not.
//
// #976: the views are checked on worker threads (node:worker_threads), the main thread bundling the registry once and
// handing out one view at a time to whichever worker is free, so a slow view does not hold up a whole share. The
// results are put back in the registry's order, so the output is the same as on one thread. RENDER_CHECK_WORKERS sets
// the number of workers (1 checks on the main thread); the default is the machine's parallelism, at most 4.
import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const MAX_VARIANTS = 600;
const NOT_FOUND = [{ error: "Not found" }, { status: "not_found" }, { status: "error" }, {}, null];
const BAD = [["NaN", /\bNaN\b/], ["undefined", /\bundefined\b/], ["[object Object]", /\[object Object\]/]];

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const selfTest = isMainThread ? process.argv.includes("--self-test") : workerData.selfTest;
const MAX_WORKERS = 4;

/** RENDER_CHECK_WORKERS when it is a positive whole number, else the machine's parallelism, at most MAX_WORKERS. */
function workerCount(env = process.env.RENDER_CHECK_WORKERS) {
  const n = Number(env);
  return Number.isInteger(n) && n > 0 ? n : Math.max(1, Math.min(MAX_WORKERS, availableParallelism()));
}

/** Bundles the registry into dir/render-entry.cjs (the workers load the same file) and returns its path. */
async function bundleRegistry(dir) {
  const out = await build({
    absWorkingDir: root,
    entryPoints: ["scripts/render-entry.tsx"],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: ["node20"],
    jsx: "automatic",
    write: false,
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" },
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "warning"
  });
  const file = join(dir, "render-entry.cjs");
  writeFileSync(file, out.outputFiles[0].text);
  return file;
}

const loadRegistry = (file) => createRequire(import.meta.url)(file);
const entriesOf = (registry) => (selfTest ? registry.BROKEN : registry.VIEWS);

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const label = (path) => path.map((k) => (typeof k === "number" ? `[${k}]` : `.${k}`)).join("").replace(/^\./, "");

/** Every path below the root to a value that is not null, depth first ([key, …], array indexes as numbers). */
function pathsOf(v, at = []) {
  if (v == null || typeof v !== "object") return [];
  return Object.entries(v).flatMap(([k, x]) => {
    const p = [...at, Array.isArray(v) ? Number(k) : k];
    return [...(x !== null ? [p] : []), ...pathsOf(x, p)];
  });
}

function withAt(v, path, value) {
  const out = clone(v);
  let o = out;
  for (const k of path.slice(0, -1)) o = o[k];
  o[path.at(-1)] = value;
  return out;
}

/** The variants of one entry: [{ name, body }], at most MAX_VARIANTS. */
function variantsOf(entry) {
  const fixed = [
    { name: "fixture", body: clone(entry.fixture) },
    ...[...NOT_FOUND, ...(entry.missing ?? [])].map((b) => ({ name: `not_found ${JSON.stringify(b)}`, body: clone(b) }))
  ];
  const paths = pathsOf(entry.fixture);
  const lookup = (p) => p.reduce((o, k) => o?.[k], entry.fixture);
  // Each variant is a whole copy of the fixture, so only the picked ones are built: building every path's copy first
  // (8,000 copies of the Market structure fixture per view) cost seconds a view and pushed IP3 past its limit.
  const more = [
    ...paths.map((p) => ({ name: `${label(p)} = null`, path: p, value: null })),
    ...paths.filter((p) => Array.isArray(lookup(p)) && lookup(p).length > 0).map((p) => ({ name: `${label(p)} = []`, path: p, value: [] }))
  ];
  const built = (v) => ({ name: v.name, body: withAt(entry.fixture, v.path, v.value) });
  const room = MAX_VARIANTS - fixed.length;
  if (more.length <= room) return { variants: [...fixed, ...more.map(built)], capped: null };
  const picked = Array.from({ length: room }, (_, i) => built(more[Math.floor((i * more.length) / room)]));
  return { variants: [...fixed, ...picked], capped: more.length + fixed.length };
}

/** One variant's findings: a throw, or each bad text in its markup with a little of what surrounds it. */
function findingsOf(render, View, body) {
  let html;
  try { html = render(View, body); } catch (e) { return { html: null, found: [`throws ${e instanceof Error ? e.message : String(e)}`] }; }
  const found = [];
  for (const [name, re] of BAD) {
    const m = re.exec(html);
    if (m) found.push(`"${name}" in …${html.slice(Math.max(0, m.index - 60), m.index + name.length + 20)}…`);
  }
  return { html, found };
}

/** Checks one entry; returns { failures: [{ view, variant, finding }], count: { view, variants, capped } }. */
function checkEntry(entry, render) {
  const failures = [];
  const { variants, capped } = variantsOf(entry);
  for (const v of variants) {
    const { html, found } = findingsOf(render, entry.View, v.body);
    for (const f of found) failures.push({ view: entry.name, variant: v.name, finding: f });
    if (v.name === "fixture" && html != null) {
      if (!html.trim()) failures.push({ view: entry.name, variant: v.name, finding: "renders nothing" });
      for (const t of entry.shows ?? []) if (!html.includes(t)) failures.push({ view: entry.name, variant: v.name, finding: `does not show "${t}"` });
      for (const t of entry.hides ?? []) if (html.includes(t)) failures.push({ view: entry.name, variant: v.name, finding: `shows "${t}"` });
    }
  }
  return { failures, count: { view: entry.name, variants: variants.length, capped } };
}

/** A worker: loads the bundle, then checks each entry index the main thread sends and answers with its result. */
function serve() {
  const registry = loadRegistry(workerData.file);
  const entries = entriesOf(registry);
  parentPort.on("message", (i) => parentPort.postMessage({ i, ...checkEntry(entries[i], registry.render) }));
  parentPort.postMessage({ ready: true });
}

/** Checks entries 0..total-1 on `n` workers, one entry at a time to whichever is free; the results in entry order. */
function checkOnWorkers(file, total, n) {
  return new Promise((resolve, reject) => {
    const results = new Array(total);
    const workers = [];
    let next = 0;
    let done = 0;
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      for (const w of workers) w.terminate();
      if (err) reject(err); else resolve(results);
    };
    for (let k = 0; k < n; k++) {
      const w = new Worker(new URL(import.meta.url), { workerData: { file, selfTest } });
      workers.push(w);
      w.on("message", (m) => {
        if (m.ready !== true) {
          results[m.i] = m;
          if (++done === total) return finish();
        }
        if (next < total) w.postMessage(next++);
      });
      w.on("error", (e) => finish(e));
      w.on("exit", (code) => { if (code !== 0 && !settled) finish(new Error(`a worker exited with ${code}`)); });
    }
  });
}

if (!isMainThread) {
  serve();
} else {
  await main();
}

async function main() {
const dir = mkdtempSync(join(tmpdir(), "nexus-render-check-"));
let registry;
let file;
try { file = await bundleRegistry(dir); registry = loadRegistry(file); } catch (e) {
  rmSync(dir, { recursive: true, force: true });
  console.error(`render-check: the registry did not bundle: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}

const entries = entriesOf(registry);
const n = Math.min(workerCount(), entries.length);
let results;
try {
  results = n <= 1 ? entries.map((e) => checkEntry(e, registry.render)) : await checkOnWorkers(file, entries.length, n);
} catch (e) {
  console.error(`render-check: a worker failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
const failures = results.flatMap((r) => r.failures);
const counts = results.map((r) => r.count);
console.log(`render-check: ${n} worker${n === 1 ? "" : "s"}`);
for (const c of counts) console.log(`render-check: ${c.view} ${c.variants} variants${c.capped ? ` (capped from ${c.capped})` : ""}`);
for (const f of failures.slice(0, 40)) console.error(`render-check: FAIL ${f.view} [${f.variant}] ${f.finding}`);
if (failures.length > 40) console.error(`render-check: … and ${failures.length - 40} more`);

if (selfTest) {
  const missed = entries.filter((e) => !failures.some((f) => f.view === e.name)).map((e) => e.name);
  if (missed.length) {
    console.error(`render-check: self-test MISSED ${missed.join(", ")}: the check passes a broken view`);
    process.exit(0);
  }
  console.error(`render-check: self-test caught all ${entries.length} broken views (${failures.length} findings), as it must: exit 1`);
  process.exit(1);
}
if (failures.length) {
  console.error(`render-check: ${failures.length} failing variants`);
  process.exit(1);
}
console.log(`render-check: ok, ${counts.reduce((n, c) => n + c.variants, 0)} variants over ${counts.length} views`);
}
