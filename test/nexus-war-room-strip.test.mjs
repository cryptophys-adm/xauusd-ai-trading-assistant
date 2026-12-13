// War Room, owner 2026-12-05: "Panel kiri war room tidak perlu news desk karena sudah di pindah, system status juga tidak
// perlu ditampilkan diganti dengan running text one liner di header jadi header ada 2 layer. Second layer berisi running
// text dari kanan ke kiri. war room panel kiri dihapus pindah sebelah atas chart isinya, hanya perlu ada 1 kartu event
// saja untuk rekomendasi owner, session clock, dan sentiment ... sisanya pertahankan dulu." (The event card: the owner
// chose the next calendar event; the MT5 fallback switch moved to Data Feeds, the Shadow kill switch stays on Neurons.)
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const src = (p) => readFileSync(`${UI}src/${p}`, "utf8").replace(/\r\n/g, "\n");
const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/statusTicker"; export { nextEventOf, countdown } from "./src/components/NextEventCard";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

const NOW = Date.parse("2026-12-04T14:03:00Z");
const iso = (m) => new Date(NOW + m * 60_000).toISOString();

test("WR1 the War Room: no left column; the cockpit (owner 2026-12-11) replaces the strip, the right panel and the mobile Decision card", () => {
  const w = src("pages/WarRoom.tsx");
  for (const gone of ["OrganismCard", "FeedFallbackCard", "ShadowSwitchCard", "PriorityQueue", "SystemIssues", "Roster", "w-[260px]"]) assert.ok(!w.includes(gone), gone);
  // Owner 2026-12-11 ("ok bangun, key levels cukup di chart saja", the cockpit mockup): the strip above the chart, the
  // right assistant column and the mobile Decision card are gone; the next event, the session clock and sentiment are
  // cockpit instruments under the chart (components/WarRoomCockpit.tsx), the lamp rail sits above it.
  for (const gone of ["data-war-room-strip", "<NextEventCard />", "<SentimentCard compact />", "<GlobalDecision />", "<AssistantPanel", "w-[360px]"]) assert.ok(!w.includes(gone), gone);
  const c = src("components/WarRoomCockpit.tsx");
  assert.ok(c.indexOf("data-wr-rail") < c.indexOf("{chart}") && c.indexOf("{chart}") < c.indexOf("data-wr-instruments"), "the rail above the chart, the instruments under it");
  assert.match(c, /<SessionClock compact \/>/);
  assert.match(c, /<EventInst cal=\{cal\} now=\{now\} \/>/);
  assert.match(c, /<SentimentInst e=\{e\} news=\{news\} \/>/);
  // Kept: the chart (unchanged) and the rooms, now on the Records tab.
  for (const kept of ["<PriceChart />", "<ThreadsPanel"]) assert.ok(w.includes(kept), kept);
  // The right panel no longer repeats the two cards that moved up.
  const a = src("components/AssistantPanel.tsx");
  assert.ok(!a.includes("<SentimentCard />") && !a.includes("<SessionClock />"));
  // WR2 (2026-12-06): the strip's form is the only one (a lean bar and the headlines' stacked bar; no gauge).
  assert.match(a, /export function SentimentCard\(/);
  assert.doesNotMatch(a, /SentimentGauge|<Donut/);
  assert.match(a, /export function SessionClock\(\{ compact = false \}/);
  // The two owner controls keep a home: the MT5 fallback on Data Feeds, the Shadow kill switch on Neuron Budget.
  assert.match(src("pages/Feeds.tsx"), /<FeedFallbackCard \/>/);
  assert.match(src("pages/Neurons.tsx"), /<ShadowSwitchCard \/>/);
  // System Health keeps the full Priority Queue.
  assert.match(src("pages/Status.tsx"), /<PriorityQueue \/>/);
});

test("WR2 the header's second layer: the running line under the main row, right to left, paused on hover, still for reduced motion", () => {
  const shell = src("components/AppShell.tsx");
  const header = shell.slice(shell.indexOf("<header"), shell.indexOf("</header>"));
  assert.ok(header.includes("<StatusMarquee owner={owner} />"), "in the header, the owner flag passed");
  assert.ok(header.indexOf("<StatusMarquee") > header.indexOf("<StatusRow"), "the last layer of the header");
  const css = src("index.css");
  assert.match(css, /@keyframes nexus-marquee \{ from \{ transform: translateX\(0\); \} to \{ transform: translateX\(-50%\); \} \}/);
  assert.match(css, /\.nexus-marquee:hover \.nexus-marquee-track[^{]*\{ animation-play-state: paused; \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\n  \.nexus-marquee \{ overflow-x: auto; \}\n  \.nexus-marquee-track \{ animation: none;/);
  const m = src("components/StatusMarquee.tsx");
  assert.match(m, /<Pass items=\{items\} \/>\n\s*<Pass items=\{items\} hidden \/>/, "two passes for a seamless loop, the second hidden from screen readers");
  // The owner's reads only for the owner.
  assert.match(m, /usePoll\(owner \? \(\) => omegaRead\("\/omega\/api\/feed-fallback"\) : NONE, owner \? 60_000 : 0, \[owner\]\)/);
  assert.match(m, /usePoll\(owner \? \(\) => omegaRead\("\/omega\/api\/shadow-mode"\) : NONE, owner \? 60_000 : 0, \[owner\]\)/);
});

test("WR3 tickerItems: what the left column showed, in one line; the execution state only for the owner; never throws", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const organism = { organism: { market_state: "open", decision_engine: { enabled: true, latest_decided_at: iso(-3) }, omega: { control_mode: "paused", ea_connected: false, ea_heartbeat_age_ms: 400_000, bridge_connected: true, bridge_sync_age_ms: 8_000 } } };
  const alerts = { open: [{ kind: "war_room_stale" }, { kind: "calendar_value_missing" }] };
  const health = { items: [{ key: "pull", label: "Pull adapter", tone: "fault", detail: "down" }, { key: "ai", label: "AI Worker", tone: "ok", detail: "ok" }], readFailed: ["System Health"] };
  const owner = u.tickerItems({ now: NOW, owner: true, organism, alerts, health, feedFallback: { mode: "off" }, shadow: { mode: "off" } });
  assert.deepEqual(owner.map((i) => [i.key, i.tone, i.text]), [
    ["market", "ok", "Market open"],
    ["engine", "ok", "Decision Engine on · last decision 3m ago"],
    ["omega", "late", "Omega control paused"],
    ["ea", "late", "EA heartbeat stale · 7m"],
    ["bridge", "ok", "Bridge synced 8s ago"],
    ["feed", "off", "MT5 fallback off"],
    ["shadow", "late", "Shadow mode off"],
    ["alerts", "fault", "Priority Queue 2 open · war room stale"],
    ["read-System Health", "late", "System Health unreadable"],
    ["lane-pull", "fault", "Pull adapter down"]
  ].map(([k, t, x]) => [k, t, x]).map((r) => r), JSON.stringify(owner.map((i) => i.text)));
  const viewer = u.tickerItems({ now: NOW, owner: false, organism, alerts: { open: [] }, health: { items: [health.items[1]] }, feedFallback: { mode: "off" }, shadow: { mode: "off" } });
  assert.deepEqual(viewer.map((i) => i.text), ["Market open", "Decision Engine on · last decision 3m ago", "Priority Queue clear", "All lanes healthy"]);
  assert.ok(viewer.every((i) => !/Omega|EA|Bridge|MT5|Shadow/.test(i.text)), "no execution state for a viewer, even if a read were passed");
  for (const bad of [{}, { organism: null }, { organism: { organism: { decision_engine: { enabled: false } } } }, { alerts: "x" }, { health: {} }]) assert.doesNotThrow(() => u.tickerItems({ now: NOW, owner: true, ...bad }));
  assert.deepEqual(u.tickerItems({ now: NOW, owner: true, organism: { organism: { decision_engine: { enabled: false } } } }).map((i) => i.text), ["Decision Engine off"]);
  assert.deepEqual(u.tickerItems({ now: NOW, owner: false }), []);
});

test("WR4 the next event: the earliest high-impact USD release ahead (or within the half hour after it), the countdown", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const ev = (t, title, more = {}) => ({ title, time: iso(t), currency: "USD", impact: "High", ...more });
  const v = { events: [ev(-120, "past"), ev(200, "later"), ev(-20, "just released"), ev(30, "euro", { currency: "EUR" }), ev(10, "medium", { impact: "Medium" })] };
  assert.equal(u.nextEventOf(v, NOW).title, "just released");
  assert.equal(u.nextEventOf({ events: [ev(-31, "old"), ev(200, "later")] }, NOW).title, "later");
  for (const b of [null, {}, { events: null }, { events: [null, { time: "x" }] }]) assert.equal(u.nextEventOf(b, NOW), null);
  assert.deepEqual([u.countdown(-1), u.countdown(4 * 60_000), u.countdown(87 * 60_000), u.countdown(50 * 3_600_000)], ["now", "in 4m", "in 1h 27m", "in 2d 2h"]);
});
