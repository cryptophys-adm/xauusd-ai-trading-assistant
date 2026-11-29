// Audit #328 Workstream C: composite indexes on agent_thread_messages eliminate full-thread scans
// on per-run reads (`WHERE thread_id = ? AND run_id = ? ORDER BY id`) and compliance fallback queries.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { THREAD_SCHEMA_SQL } from "../src/agent-threads.mjs";
import { readCompliance, resetComplianceSchemaCacheForTests } from "../src/compliance.mjs";

function applyMigrations() {
  const db = new DatabaseSync(":memory:");
  for (const name of readdirSync(new URL("../migrations/", import.meta.url)).filter((n) => n.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
  }
  return db;
}

function applyRuntimeSchema() {
  const db = new DatabaseSync(":memory:");
  for (const sql of THREAD_SCHEMA_SQL) db.exec(sql);
  return db;
}

function d1Wrap(db) {
  return {
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...a) { params = a.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}

function seedMessages(db) {
  const ins = db.prepare(
    "INSERT INTO agent_thread_messages (thread_id, run_id, step, agent, bar_time, ts, stance, confidence, body_json, status) VALUES (?, ?, ?, ?, ?, ?, 'WAIT', 0.5, '{\"bias\":\"NEUTRAL\",\"claim\":\"ok\"}', 'ok')"
  );
  // Seed many historical runs across tf:H1 and warroom:* so SQLite query planner chooses realistic plans.
  for (let d = 1; d <= 15; d++) {
    const day = String(d).padStart(2, "0");
    const bar = `2026-11-${day}T10:00:00.000Z`;
    ins.run("tf:H1", bar, "brief", "system", bar, bar);
    ins.run("tf:H1", bar, "open:h1", "h1", bar, bar);
    ins.run("tf:H1", bar, "conclusion", "moderator", bar, bar);
    ins.run(`warroom:2026-11-${day}`, bar, "open:risk", "risk", bar, bar);
    ins.run(`warroom:2026-11-${day}`, bar, "conclusion", "moderator", bar, bar);
  }
}

test("TRI-1 both migrations and runtime THREAD_SCHEMA_SQL create the composite indexes", () => {
  for (const [label, db] of [["migrations", applyMigrations()], ["runtime", applyRuntimeSchema()]]) {
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'agent_thread_messages'")
      .all().map((r) => r.name);
    assert.ok(names.includes("idx_agent_thread_messages_thread_run_id"), `${label}: missing thread_run_id index`);
    assert.ok(names.includes("idx_agent_thread_messages_status_bar"), `${label}: missing status_bar index`);
  }
});

test("TRI-2 per-run thread query uses idx_agent_thread_messages_thread_run_id without a temp B-tree sort", () => {
  for (const [label, db] of [["migrations", applyMigrations()], ["runtime", applyRuntimeSchema()]]) {
    seedMessages(db);
    const plan = db.prepare(
      "EXPLAIN QUERY PLAN SELECT * FROM agent_thread_messages WHERE thread_id = ? AND run_id = ? ORDER BY id"
    ).all("tf:H1", "2026-11-15T10:00:00.000Z").map((r) => r.detail).join(" | ");
    assert.match(plan, /USING INDEX idx_agent_thread_messages_thread_run_id \(thread_id=\? AND run_id=\?\)/, `${label}: ${plan}`);
    assert.doesNotMatch(plan, /TEMP B-TREE/, `${label}: unexpected sort in ${plan}`);
  }
});

test("TRI-3 compliance fallback query bounds by (status, bar_time) via idx_agent_thread_messages_status_bar and counts accurately", async () => {
  resetComplianceSchemaCacheForTests();
  const db = applyMigrations();
  seedMessages(db);
  const complianceSql = "SELECT thread_id, agent, COUNT(*) AS n FROM agent_thread_messages WHERE status = 'ok' AND bar_time >= ? AND ((thread_id >= 'warroom:' AND thread_id < 'warroom;') OR (thread_id >= 'tf:' AND thread_id < 'tf;')) AND (step LIKE 'open:%' OR step LIKE 'debate:%' OR step = 'conclusion') GROUP BY thread_id, agent";
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${complianceSql}`).all("2026-11-10T00:00:00.000Z").map((r) => r.detail).join(" | ");
  assert.match(plan, /USING INDEX idx_agent_thread_messages_status_bar \(status=\? AND bar_time>\?\)/, plan);

  // Days 10..15 inclusive = 6 days * (2 messages in tf:H1 + 2 messages in warroom:*) = 24 counted messages (brief excluded).
  const view = await readCompliance({ DB: d1Wrap(db) }, { days: 6, now: Date.parse("2026-11-15T23:00:00.000Z") });
  assert.equal(view.total.messages, 24);
});
