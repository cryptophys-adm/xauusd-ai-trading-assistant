// The trading-mode control, shared by the War Room's Decision card (components/GlobalDecision.tsx) and its cockpit
// (components/WarRoomCockpit.tsx): one hook, one read, one write, so both behave the same.
//
// The active mode (the next decision uses it) is read from the AI Worker (GET /api/trading-mode); this decision's own
// mode is e.trading_mode. A change is a same-origin POST through the Omega Worker, as a signed-in person (owner
// 2026-11-13: a GET never changes state). Phase 4 (owner 2026-11-18): Auto hands the mode to the selector and its
// council; a chosen mode pins it; Veto reverts the last automatic switch. Owner only, checked again server-side.
import { useEffect, useState } from "react";

export const MODE_READ_PATH = "/api/trading-mode";
export const MODE_POST_PATH = "/omega/api/trading-mode";
export const TRADING_MODES = ["scalp", "intraday", "swing", "range"] as const;
export const RANGE_MODE_NOTE = "Only the range strategies trade, with the H4/D1 trend and only in cells whose evidence passes; it returns to the previous mode by itself on a breakout";
export const AUTO_CONFIRM = "Hand the trading mode to the selector and its council (Auto)?";

export type ModeSwitch = { from?: string; to?: string; actor?: string; at_ms?: number };
export type ModeSel = { auto?: boolean; owner_pinned?: boolean; last_switch?: ModeSwitch | null };

export const vetoConfirm = (l: ModeSwitch): string => `Veto the switch ${l.from} → ${l.to} and pin ${l.from}?`;

/** The last automatic switch to the mode in force, within a day: the one Veto reverts. */
export function lastAutoOf(sel: ModeSel | null, mode: string | null, now = Date.now()): ModeSwitch | null {
  return sel?.last_switch && sel.last_switch.actor !== "owner" && sel.last_switch.to === mode && (now - Number(sel.last_switch.at_ms ?? 0)) < 86_400_000 ? sel.last_switch : null;
}

/** The words of a refused change. */
export const modeErrorOf = (d: any, status: number): string =>
  d?.error === "pinned_by_server" ? "the server pins the mode" : d?.error === "owner_only" ? "owner only" : d?.error || `HTTP ${status}`;

export type TradingMode = {
  mode: string | null; pinned: boolean; error: string | null; sel: ModeSel | null; lastAuto: ModeSwitch | null;
  postMode: (body: Record<string, unknown>) => Promise<void>; changeMode: (next: string) => Promise<void>; reload: () => Promise<void>;
};

export function useTradingMode(): TradingMode {
  const [mode, setMode] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<ModeSel | null>(null);
  const reload = () => fetch(MODE_READ_PATH, { credentials: "include" }).then((r) => r.json()).then((d) => { if (d?.mode) { setMode(d.mode); setPinned(d.pinned === true); setSel({ auto: d.auto === true, owner_pinned: d.owner_pinned === true, last_switch: d.last_switch ?? null }); } else console.warn("trading-mode no data", d); }).catch((e) => console.warn("trading-mode fetch failed", e));
  useEffect(() => { void reload(); }, []);
  const postMode = async (body: Record<string, unknown>) => {
    setError(null);
    try {
      const r = await fetch(MODE_POST_PATH, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d?.ok === false) throw new Error(modeErrorOf(d, r.status));
      if (d.mode) setMode(d.mode);
      await reload();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  const changeMode = (next: string) => postMode({ mode: next });
  return { mode, pinned, error, sel, lastAuto: lastAutoOf(sel, mode), postMode, changeMode, reload };
}
