import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import clsx from "clsx";
import PriceChart from "../components/PriceChart";
import ThreadsPanel from "../components/ThreadsPanel";
import { useLevels } from "../components/AssistantPanel";
import { WarRoomCockpitView, WarRoomRecordsView, useNow } from "../components/WarRoomCockpit";
import { MarketProvider, useMarket } from "../lib/market";
import { TabProvider } from "../lib/tab";
import { get } from "../lib/api";
import { usePoll } from "../lib/usePoll";
import { useTradingMode } from "../lib/tradingMode";
import { useRole } from "../lib/access";

/**
 * War Room (owner 2026-12-11: "ok bangun, key levels cukup di chart saja", on the approved cockpit mockup; before it
 * 2026-12-10: "nexus ini sedianya harus seperti cockpit pesawat ... semua record dicatat di background" and "semua
 * catatan buatkan tab tersendiri sesudahnya"). Two tabs, as Algo Labs:
 * - Cockpit (the default, `#/` and `#/war-room`): a lamp rail, the chart unchanged and full width, then the
 *   instruments (components/WarRoomCockpit.tsx). The right assistant column, the strip above the chart and the mobile
 *   Decision card are gone from this page; key levels are drawn on the chart only.
 * - Records (`#/war-room/records`; the first segment is no page key, so the app still renders the War Room and keeps
 *   its nav item current): the rooms' threads, then the decision's words, guardrail detail, witness notes and the market
 *   context, all text.
 */
export type WarTab = "cockpit" | "records";
export const WAR_TABS: { id: WarTab; label: string }[] = [{ id: "cockpit", label: "Cockpit" }, { id: "records", label: "Records" }];
export const RECORDS_HASH = "#/war-room/records";
/** The tab a hash opens: #/war-room/records the records, anything else (#/, #/war-room) the cockpit. */
export function warTabOfHash(hash: string): WarTab {
  const [first, second] = hash.replace(/^#\/?/, "").split("/");
  return first === "war-room" && second === "records" ? "records" : "cockpit";
}

function Tabs({ tab, onTab }: { tab: WarTab; onTab: (t: WarTab) => void }) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const onKey = (e: ReactKeyboardEvent) => {
    const i = WAR_TABS.findIndex((t) => t.id === tab);
    const n = e.key === "ArrowRight" ? (i + 1) % WAR_TABS.length : e.key === "ArrowLeft" ? (i - 1 + WAR_TABS.length) % WAR_TABS.length : e.key === "Home" ? 0 : e.key === "End" ? WAR_TABS.length - 1 : null;
    if (n == null) return;
    e.preventDefault();
    onTab(WAR_TABS[n].id);
    refs.current[WAR_TABS[n].id]?.focus();
  };
  return (
    <div role="tablist" aria-label="War Room view" className="inline-flex gap-[2px] rounded-[9px] border border-white/10 p-[2px]" onKeyDown={onKey} data-wr-tabs>
      {WAR_TABS.map((t) => (
        <button key={t.id} ref={(el) => { refs.current[t.id] = el; }} type="button" role="tab" id={`wr-tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`wr-panel-${t.id}`}
          tabIndex={tab === t.id ? 0 : -1} onClick={() => onTab(t.id)}
          className={clsx("rounded-[7px] px-3 py-1 text-[12.5px]", tab === t.id ? "bg-ok-fill/12 text-ok shadow-[inset_0_0_0_1px_rgba(34,211,238,0.3)]" : "text-fg-2 hover:text-fg")}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** The page's frame and its tabs; `cockpit` and `records` are the two panels (only the selected one is mounted). */
export function WarRoomView({ initialTab = "cockpit", tab: tabProp, onTab, cockpit, records }: {
  initialTab?: WarTab; tab?: WarTab; onTab?: (t: WarTab) => void; cockpit: ReactNode; records: ReactNode;
}) {
  const [tabState, setTabState] = useState<WarTab>(initialTab);
  const tab = tabProp ?? tabState;
  const pickTab = (t: WarTab) => { setTabState(t); onTab?.(t); };
  return (
    <div className="mx-auto flex max-w-[1680px] flex-col gap-3 px-3 py-3 sm:px-6 sm:py-5" data-war-room={tab}>
      <h1 className="sr-only">XAUUSD War Room</h1>
      <div className="flex items-center justify-end"><Tabs tab={tab} onTab={pickTab} /></div>
      <div role="tabpanel" id={`wr-panel-${tab}`} aria-labelledby={`wr-tab-${tab}`} className="min-w-0">
        {tab === "cockpit" ? cockpit : records}
      </div>
    </div>
  );
}

function Cockpit() {
  const { engine: e, strategy: s, news } = useMarket();
  const cal = usePoll(() => get("/api/calendar"), 300_000);
  const rk = usePoll(() => get("/api/risk-kernel").catch(() => null), 60_000);
  const { levels } = useLevels();
  const tm = useTradingMode();
  const role = useRole();
  const now = useNow();
  return <WarRoomCockpitView e={e} s={s} news={news} cal={cal.data} levels={levels} tm={tm} role={role} now={now} rk={rk.data} chart={<PriceChart />} />;
}

function Records() {
  const { engine: e, strategy: s } = useMarket();
  return <WarRoomRecordsView e={e} s={s} threads={<ThreadsPanel className="h-[78vh] min-h-[420px] max-lg:h-[500px]" />} />;
}

export default function WarRoom() {
  // The tab follows the hash: #/ and #/war-room the cockpit, #/war-room/records the records (a tab click rewrites the
  // hash without a new history entry; a link moves it).
  const [tab, setTab] = useState<WarTab>(() => warTabOfHash(window.location.hash));
  useEffect(() => {
    const on = () => setTab(warTabOfHash(window.location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const pickTab = (t: WarTab) => {
    setTab(t);
    window.history.replaceState(null, "", t === "records" ? RECORDS_HASH : "#/");
  };
  return (
    <MarketProvider>
      <TabProvider>
        <WarRoomView tab={tab} onTab={pickTab} cockpit={<Cockpit />} records={<Records />} />
      </TabProvider>
    </MarketProvider>
  );
}
