import { createContext, useContext, useState, type ReactNode } from "react";

/**
 * Owner decision 2026-11-06: News first, then the rooms from the fastest timeframe up. N2: the News reading moved to
 * Fundamental › News (#/news); the War Room shows ROOM_TABS (the rooms only) and opens on 15m. NEWS stays a Tab for the
 * readers that key on it (TAB_HUD_TF).
 */
export const TABS = [["NEWS", "News"], ["M15", "15m"], ["H1", "1H"], ["H4", "4H"], ["D1", "D1"]] as const;
export type Tab = (typeof TABS)[number][0];
export const ROOM_TABS = TABS.filter(([k]) => k !== "NEWS");

/** HUD snapshot timeframe of a tab (News reads the 1-hour chart). */
export const TAB_HUD_TF: Record<Tab, string> = { NEWS: "60", M15: "15", H1: "60", H4: "240", D1: "1D" };
export const tabLabel = (t: Tab) => TABS.find(([k]) => k === t)?.[1] ?? t;

const TabContext = createContext<{ tab: Tab; setTab: (t: Tab) => void }>({ tab: "M15", setTab: () => {} });

/**
 * The active War Room tab, shared by the tab card under the chart, the agents panel on the left
 * and the timeframe charts on the right. Not remembered: every page load opens on 15m (N2).
 */
export function TabProvider({ children }: { children: ReactNode }) {
  const [tab, setTab] = useState<Tab>("M15");
  return <TabContext.Provider value={{ tab, setTab }}>{children}</TabContext.Provider>;
}

export const useTab = () => useContext(TabContext);
