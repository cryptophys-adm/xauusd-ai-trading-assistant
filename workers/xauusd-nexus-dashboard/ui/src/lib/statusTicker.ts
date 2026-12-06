// The header's running text (owner 2026-12-05: "system status juga tidak perlu ditampilkan diganti dengan running text one
// liner di header jadi header ada 2 layer. Second layer berisi running text dari kanan ke kiri"). What the War Room's
// left column showed (Engine status, the data source, Shadow mode, Priority Queue, System issues) as one line of short
// items. Pure: the items from the reads; components/StatusMarquee.tsx reads and scrolls them.
//
// Execution state stays the owner's (N1-B): Omega control, the EA heartbeat and the bridge, the data-source fallback and
// Shadow mode appear only when `owner` is true, and their reads are not sent otherwise.
import type { HealthItem, Tone } from "./health";
import { alertLabel, alertTone } from "./healthAlerts";

export type TickerItem = { key: string; tone: Tone; text: string; href?: string };

const ageText = (ms: unknown): string | null => {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  const s = Math.round(ms / 1000);
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
};
const since = (iso: unknown, now: number): string | null => (typeof iso === "string" && Number.isFinite(Date.parse(iso)) ? ageText(now - Date.parse(iso)) : null);

export type TickerInputs = {
  now: number;
  owner: boolean;
  /** GET /api/organism/status */
  organism?: any;
  /** GET /api/health/alerts */
  alerts?: any;
  /** lib/health useSystemHealth items (late and fault are issues) and whether its reads failed. */
  health?: { items?: HealthItem[]; readFailed?: string[] };
  /** Owner only: GET /omega/api/feed-fallback and /omega/api/shadow-mode. */
  feedFallback?: any;
  shadow?: any;
};

/** Pure: the running text's items, in reading order. Never throws; a read that has not answered adds nothing. */
export function tickerItems({ now, owner, organism, alerts, health, feedFallback, shadow }: TickerInputs): TickerItem[] {
  const out: TickerItem[] = [];
  const org = organism?.organism;
  if (org) {
    const market = org.market_state === "open" ? "open" : org.market_state === "closed" ? "closed" : null;
    if (market) out.push({ key: "market", tone: market === "open" ? "ok" : "off", text: `Market ${market}` });
    const de = org.decision_engine;
    if (de?.enabled === true) out.push({ key: "engine", tone: "ok", text: `Decision Engine on${since(de.latest_decided_at, now) ? ` · last decision ${since(de.latest_decided_at, now)} ago` : ""}` });
    else if (de?.enabled === false) out.push({ key: "engine", tone: "off", text: "Decision Engine off" });
    if (owner) {
      const om = org.omega;
      if (typeof om?.control_mode === "string" && om.control_mode) out.push({ key: "omega", tone: om.control_mode === "active" ? "ok" : om.control_mode === "killed" ? "fault" : "late", text: `Omega control ${om.control_mode}`, href: "/#/omega" });
      if (om && (om.ea_connected != null || om.ea_heartbeat_age_ms != null)) {
        const a = ageText(om.ea_heartbeat_age_ms);
        out.push({ key: "ea", tone: om.ea_connected === true ? "ok" : "late", text: `EA heartbeat ${om.ea_connected === true ? "fresh" : a ? "stale" : "never seen"}${a ? ` · ${a}` : ""}` });
      }
      if (om && (om.bridge_connected != null || om.bridge_sync_age_ms != null)) {
        const a = ageText(om.bridge_sync_age_ms);
        out.push({ key: "bridge", tone: om.bridge_connected === true ? "ok" : "late", text: `Bridge ${om.bridge_connected === true ? "synced" : "not synced"}${a ? ` ${a} ago` : ""}` });
      }
    }
  }
  if (owner && feedFallback && typeof feedFallback === "object") {
    const mode = feedFallback.mode === "auto" ? "auto" : feedFallback.mode === "off" ? "off" : null;
    if (mode) out.push({ key: "feed", tone: mode === "auto" ? "ok" : "off", text: `MT5 fallback ${mode}`, href: "/#/feeds" });
  }
  if (owner && shadow && typeof shadow === "object" && typeof shadow.mode === "string") {
    out.push({ key: "shadow", tone: shadow.mode === "off" ? "late" : "ok", text: `Shadow mode ${shadow.mode}`, href: "/#/neurons" });
  }
  if (alerts && typeof alerts === "object") {
    const open: any[] = Array.isArray(alerts.open) ? alerts.open : [];
    if (!open.length) out.push({ key: "alerts", tone: "ok", text: "Priority Queue clear", href: "/#/alerts" });
    else {
      const tones = open.map((a) => alertTone(a?.kind, a?.severity));
      const first = open[0];
      const label = alertLabel(first?.kind) ?? (typeof first?.kind === "string" ? first.kind.replace(/_/g, " ") : "alert");
      out.push({ key: "alerts", tone: tones.includes("fault") ? "fault" : "late", text: `Priority Queue ${open.length} open · ${label}`, href: "/#/alerts" });
    }
  }
  if (health) {
    const issues = [...(health.readFailed ?? []).map((l) => ({ key: `read-${l}`, tone: "late" as Tone, text: `${l} unreadable` })),
      ...(health.items ?? []).filter((i) => i.tone === "fault" || i.tone === "late").map((i) => ({ key: `lane-${i.key}`, tone: i.tone, text: `${i.label} ${i.detail}`.trim() }))];
    if (issues.length) out.push(...issues.map((i) => ({ ...i, href: "/#/status" })));
    else if ((health.items ?? []).length) out.push({ key: "lanes", tone: "ok", text: "All lanes healthy", href: "/#/status" });
  }
  return out;
}
