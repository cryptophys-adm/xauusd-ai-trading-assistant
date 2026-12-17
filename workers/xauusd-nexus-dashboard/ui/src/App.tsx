import { Suspense, lazy, useEffect, useState, type ComponentType, type LazyExoticComponent } from "react";
import AppShell, { NAV, NAV_GROUPS } from "./components/AppShell";
import WarRoom from "./pages/WarRoom";
import { OwnerOnly } from "./components/OwnerOnly";
import { PageBoundary } from "./components/PageBoundary";
import { Skeleton } from "./components/ui";
import { ownerView, useRole } from "./lib/access";
import { routeOf } from "./lib/route";

const Shadow = lazy(() => import("./pages/Shadow"));
const Scorecards = lazy(() => import("./pages/Scorecards"));
const Performance = lazy(() => import("./pages/Performance"));
const Correlations = lazy(() => import("./pages/Correlations"));
const Calendar = lazy(() => import("./pages/Calendar"));
const Alerts = lazy(() => import("./pages/Alerts"));
const Audit = lazy(() => import("./pages/Audit"));
const Status = lazy(() => import("./pages/Status"));
const Aether = lazy(() => import("./pages/Aether"));
const Omega = lazy(() => import("./pages/Omega"));
const Gating = lazy(() => import("./pages/Gating"));
const Model = lazy(() => import("./pages/Model"));
const Strategy = lazy(() => import("./pages/Strategy"));
const Orb = lazy(() => import("./pages/Orb"));
const Amd = lazy(() => import("./pages/Amd"));
const Harmonics = lazy(() => import("./pages/Harmonics"));
const Structure = lazy(() => import("./pages/Structure"));
const AlgoLabs = lazy(() => import("./pages/AlgoLabs"));
const Patterns = lazy(() => import("./pages/Patterns"));
const Liquidity = lazy(() => import("./pages/Liquidity"));
const Zones = lazy(() => import("./pages/Zones"));
const Neurons = lazy(() => import("./pages/Neurons"));
const Councils = lazy(() => import("./pages/Councils"));
const Switches = lazy(() => import("./pages/Switches"));
const Feeds = lazy(() => import("./pages/Feeds"));
const News = lazy(() => import("./pages/News"));
const FundamentalAnalysis = lazy(() => import("./pages/FundamentalAnalysis"));
const TechnicalAnalysis = lazy(() => import("./pages/TechnicalAnalysis"));
const TauClock = lazy(() => import("./pages/TauClock"));
// Athena's three pages (owner 2026-12-17) share one module (pages/Athena.tsx), loaded with the first of them opened.
const athena = <K extends "AthenaReading" | "AthenaLedger" | "AthenaCompare">(k: K) => lazy(() => import("./pages/Athena").then((m) => ({ default: m[k] })));
const AthenaReading = athena("AthenaReading");
const AthenaLedger = athena("AthenaLedger");
const AthenaCompare = athena("AthenaCompare");
// The Wiki's six pages share one module (pages/Wiki.tsx), loaded with the first of them opened.
const wiki = <K extends "WikiArchitecture" | "WikiAgents" | "WikiPipeline" | "WikiExecution" | "WikiSwitches" | "WikiGlossary">(k: K) => lazy(() => import("./pages/Wiki").then((m) => ({ default: m[k] })));
const WikiArchitecture = wiki("WikiArchitecture");
const WikiAgents = wiki("WikiAgents");
const WikiPipeline = wiki("WikiPipeline");
const WikiExecution = wiki("WikiExecution");
const WikiSwitches = wiki("WikiSwitches");
const WikiGlossary = wiki("WikiGlossary");

/** N1-B: the owner-only pages (Execution; Athena, owner 2026-12-17) and their names on the Owner only page. */
export const OWNER_PAGES: Record<string, string> = { omega: "Omega", gating: "Risk Gates", athena: "Live Reading", "athena-ledger": "Paper Ledger", "athena-compare": "vs Omega" };
/** The menu group of an owner-only page, for the Owner only page's trail ("Athena › Paper Ledger"). */
export const ownerGroupOf = (key: string): string => NAV_GROUPS.find((g) => g.ownerOnly && g.items.some((i) => i.key === key))?.title ?? "Execution";

// A hash route (#/shadow) wins; without one, the path names the page (lib/route.ts), so /omega#setup/profile is Omega.
const parse = (hash: string) => routeOf(hash, window.location.pathname);

export default function App() {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  // The page boundary's reset key: the path and hash, so another page or tab renders again after an error.
  const [loc, setLoc] = useState(() => window.location.pathname + window.location.hash);
  useEffect(() => {
    const on = () => { setRoute(parse(window.location.hash)); setLoc(window.location.pathname + window.location.hash); window.scrollTo({ top: 0 }); };
    window.addEventListener("hashchange", on);
    window.addEventListener("popstate", on);
    return () => {
      window.removeEventListener("hashchange", on);
      window.removeEventListener("popstate", on);
    };
  }, []);
  const PAGES: Record<string, ComponentType | LazyExoticComponent<ComponentType>> = { shadow: Shadow, scorecards: Scorecards, performance: Performance, correlations: Correlations, calendar: Calendar, alerts: Alerts, audit: Audit, status: Status, feeds: Feeds, aether: Aether, "tau-clock": TauClock, omega: Omega, gating: Gating, model: Model, amd: Amd, harmonics: Harmonics, structure: Structure, "algo-labs": AlgoLabs, strategy: Strategy, orb: Orb, patterns: Patterns, liquidity: Liquidity, zones: Zones, neurons: Neurons, councils: Councils, switches: Switches, news: News, "fundamental-analysis": FundamentalAnalysis, "technical-analysis": TechnicalAnalysis,
    athena: AthenaReading, "athena-ledger": AthenaLedger, "athena-compare": AthenaCompare,
    "wiki-architecture": WikiArchitecture, "wiki-agents": WikiAgents, "wiki-pipeline": WikiPipeline, "wiki-execution": WikiExecution, "wiki-switches": WikiSwitches, "wiki-glossary": WikiGlossary };
  const current = route in PAGES ? route : "";
  useEffect(() => {
    const item = NAV.find((n) => n.key === current);
    document.title = item && current ? `Nexus · ${item.label}` : "Nexus · XAUUSD War Room";
  }, [current]);
  // N1-B: #/omega, /omega/, #/gating and Athena's pages render only for the confirmed owner (fail closed); otherwise OwnerOnly in their
  // place, so none of their reads is ever sent.
  const role = useRole();
  if (current in OWNER_PAGES && !ownerView(role)) return <AppShell current={current}><OwnerOnly role={role} page={OWNER_PAGES[current]} group={ownerGroupOf(current)} /></AppShell>;
  const Page = PAGES[current] ?? WarRoom;
  return (
    <AppShell current={current}>
      <PageBoundary resetKey={loc}>
        <Suspense fallback={<div className="mx-auto max-w-[1680px] px-3 py-4 sm:px-6"><Skeleton rows={6} /></div>}>
          <Page />
        </Suspense>
      </PageBoundary>
    </AppShell>
  );
}
