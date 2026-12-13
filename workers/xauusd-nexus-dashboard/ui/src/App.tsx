import { useEffect, useState } from "react";
import AppShell from "./components/AppShell";
import WarRoom from "./pages/WarRoom";
import Shadow from "./pages/Shadow";
import Scorecards from "./pages/Scorecards";
import Performance from "./pages/Performance";
import Correlations from "./pages/Correlations";
import Calendar from "./pages/Calendar";
import Alerts from "./pages/Alerts";
import Audit from "./pages/Audit";
import Status from "./pages/Status";
import Aether from "./pages/Aether";
import Omega from "./pages/Omega";
import Gating from "./pages/Gating";
import Model from "./pages/Model";
import Strategy from "./pages/Strategy";
import Orb from "./pages/Orb";
import Amd from "./pages/Amd";
import Harmonics from "./pages/Harmonics";
import Structure from "./pages/Structure";
import AlgoLabs from "./pages/AlgoLabs";
import Patterns from "./pages/Patterns";
import Liquidity from "./pages/Liquidity";
import Zones from "./pages/Zones";
import Neurons from "./pages/Neurons";
import Councils from "./pages/Councils";
import Switches from "./pages/Switches";
import Feeds from "./pages/Feeds";
import News from "./pages/News";
import FundamentalAnalysis from "./pages/FundamentalAnalysis";
import TechnicalAnalysis from "./pages/TechnicalAnalysis";
import TauClock from "./pages/TauClock";
import { OwnerOnly } from "./components/OwnerOnly";
import { ownerView, useRole } from "./lib/access";
import { routeOf } from "./lib/route";

/** N1-B: the owner-only pages (Execution) and their names on the Owner only page. */
export const OWNER_PAGES: Record<string, string> = { omega: "Omega", gating: "Risk Gates" };

// A hash route (#/shadow) wins; without one, the path names the page (lib/route.ts), so /omega#setup/profile is Omega.
const parse = (hash: string) => routeOf(hash, window.location.pathname);

export default function App() {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const on = () => { setRoute(parse(window.location.hash)); window.scrollTo({ top: 0 }); };
    window.addEventListener("hashchange", on);
    window.addEventListener("popstate", on);
    return () => {
      window.removeEventListener("hashchange", on);
      window.removeEventListener("popstate", on);
    };
  }, []);
  const PAGES: Record<string, () => JSX.Element> = { shadow: Shadow, scorecards: Scorecards, performance: Performance, correlations: Correlations, calendar: Calendar, alerts: Alerts, audit: Audit, status: Status, feeds: Feeds, aether: Aether, "tau-clock": TauClock, omega: Omega, gating: Gating, model: Model, amd: Amd, harmonics: Harmonics, structure: Structure, "algo-labs": AlgoLabs, strategy: Strategy, orb: Orb, patterns: Patterns, liquidity: Liquidity, zones: Zones, neurons: Neurons, councils: Councils, switches: Switches, news: News, "fundamental-analysis": FundamentalAnalysis, "technical-analysis": TechnicalAnalysis };
  const current = route in PAGES ? route : "";
  // N1-B: #/omega, /omega/ and #/gating render only for the confirmed owner (fail closed); otherwise OwnerOnly in their
  // place, so none of their reads is ever sent.
  const role = useRole();
  if (current in OWNER_PAGES && !ownerView(role)) return <AppShell current={current}><OwnerOnly role={role} page={OWNER_PAGES[current]} /></AppShell>;
  const Page = PAGES[current] ?? WarRoom;
  return <AppShell current={current}><Page /></AppShell>;
}
