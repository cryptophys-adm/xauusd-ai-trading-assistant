import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { motion } from "framer-motion";
import { Activity, BellRing, BookA, BookOpenCheck, Bot, ListOrdered, Send, ToggleLeft, Workflow, Brain, CalendarDays, CandlestickChart, Scale, ChevronDown, ChevronRight, Newspaper, Droplets, ExternalLink, FlaskConical, GitCompareArrows, GraduationCap, Home, Layers, LineChart, Menu, Network, Puzzle, RadioTower, Shapes, Sunrise, Swords, ToggleRight, Triangle, Trophy, Users, Waypoints, X, Zap, Cpu, Timer, Radar, NotebookPen, GitCompare } from "lucide-react";
import { StatusRow, StatusStrip } from "./HeaderStatus";
import { AccountMenu } from "./AccountMenu";
import { TvQuote } from "./TvQuote";
import StatusMarquee from "./StatusMarquee";
import { AmbientToggle } from "./SpacetimeAmbient";
import { QuantCopilotDrawer } from "./QuantCopilotDrawer";
import { ownerView, useRole, type Role } from "../lib/access";
import { omegaCell, roomCell } from "../lib/headerStatus";
import { useWarRoom } from "../lib/warroom";
import { useOmegaStatus } from "../lib/omega";
import { marketClosed } from "../lib/health";
import { groupHeader, groupOpen, readChoices, toggleGroup, writeChoices, type NavChoices } from "../lib/navCollapse";

// Same header, glass panels and footer as the Cerebrum Console (cryptophys-cloud-platform
// workers/console/ui; Nexus joins the Console in phase 2, ADR-0008). Navigation is a grouped left
// sidebar (owner request 2026-11-07) so each analytic layer has its own page; layers still being
// built are listed as "soon" and are not links.
//
// N1 (owner 2026-12-05: "setuju", then "tetap di bawah command"; the doc "Nexus navigation: canonical menu, groups and
// tabs"): seven collapsible groups in the order of a trading day (decide, execute, read the market, check the machine,
// measure, run) and the canonical labels. Every href and key is unchanged, so bookmarks and Telegram links keep working.
// Command and Execution open by default; the group of the page on screen is always open (lib/navCollapse.ts).
// NO1 (owner 2026-12-10: "urutkan dulu masing-masing sub menu di nexus sesuai importancy nya"): groups and the items inside
// each group by importance. Command, Execution, Technical, Fundamental, Analytics, Intelligence, System; Algo Labs right
// after Technical Analysis; Feature Switches right after System Health. Every label, href and key is unchanged.
type NavItem = { label: string; href: string; key: string; icon: typeof Swords; soon?: boolean };
export const NAV_GROUPS: { title: string; defaultOpen?: boolean; ownerOnly?: boolean; items: NavItem[] }[] = [
  // Councils (owner 2026-11-16: its own navigator item, never part of the Omega page; docs/RFC_CALL_FOR_COUNCILS.md).
  { title: "Command", defaultOpen: true, items: [
    { label: "War Room", href: "/#/", key: "", icon: Swords },
    { label: "Councils", href: "/#/councils", key: "councils", icon: Users },
    { label: "Decision Journal", href: "/#/audit", key: "audit", icon: BookOpenCheck }
  ] },
  // Omega (owner decisions 2026-11-09): rendered in the main pane beside the left sidebar (#/omega and /omega/) behind the
  // same Cloudflare Access sign-in; /omega/api/* forwards to xauusd-omega. Risk Gates (owner 2026-12-02, then "Gating"):
  // every rule between the witnesses and the EA as a node graph, directly after Omega.
  // N1-B (owner 2026-12-05: "Execution agar di hide dari user view only"): shown only to the confirmed owner (lib/access.ts).
  { title: "Execution", defaultOpen: true, ownerOnly: true, items: [
    { label: "Omega", href: "/#/omega", key: "omega", icon: Zap },
    { label: "Risk Gates", href: "/#/gating", key: "gating", icon: Network }
  ] },
  // owner 2026-12-17: menu Athena setelah Execution, owner only, 3 halaman. Athena is the cloud record of Nexus Local
  // (RFC #1064, NL-1 and NL-2): the four-trend reading, its paper ledger in R and its weeks beside Omega. Record only:
  // no order is sent and no decision reads it. Shown only to the confirmed owner, like Execution.
  { title: "Athena", defaultOpen: true, ownerOnly: true, items: [
    { label: "Live Reading", href: "/#/athena", key: "athena", icon: Radar },
    { label: "Paper Ledger", href: "/#/athena-ledger", key: "athena-ledger", icon: NotebookPen },
    { label: "vs Omega", href: "/#/athena-compare", key: "athena-compare", icon: GitCompare }
  ] },
  // Track C (owner 2026-11-22), issue 710, issue 780 PR-SMC3, ZN1 (owner 2026-11-25): the chart readings, each on its own page.
  { title: "Technical", items: [
    // N3b (owner 2026-12-06): the Technical witness's breakdown, a chart per timeframe.
    { label: "Analysis", href: "/#/technical-analysis", key: "technical-analysis", icon: CandlestickChart },
    { label: "Algo Labs", href: "/#/algo-labs", key: "algo-labs", icon: FlaskConical },
    { label: "Market Structure", href: "/#/structure", key: "structure", icon: Waypoints },
    { label: "Supply & Demand", href: "/#/zones", key: "zones", icon: Layers },
    { label: "Liquidity", href: "/#/liquidity", key: "liquidity", icon: Droplets },
    { label: "AMD Cycle", href: "/#/amd", key: "amd", icon: Activity },
    { label: "Chart Patterns", href: "/#/patterns", key: "patterns", icon: Shapes },
    { label: "Harmonics", href: "/#/harmonics", key: "harmonics", icon: Triangle },
    { label: "Opening Range (ORB)", href: "/#/orb", key: "orb", icon: Sunrise }
  ] },
  // N2 (the doc's "New page: Fundamental › News"); NO1 puts the Economic Calendar first (the scheduled risk of the day).
  { title: "Fundamental", items: [
    { label: "Economic Calendar", href: "/#/calendar", key: "calendar", icon: CalendarDays },
    { label: "News", href: "/#/news", key: "news", icon: Newspaper },
    // N3a (owner 2026-12-06): the Macro witness's breakdown.
    { label: "Analysis", href: "/#/fundamental-analysis", key: "fundamental-analysis", icon: Scale },
    { label: "Macro Room", href: "/#/correlations", key: "correlations", icon: GitCompareArrows }
  ] },
  { title: "Analytics", items: [
    { label: "Performance", href: "/#/performance", key: "performance", icon: LineChart },
    { label: "Signal Scorecards", href: "/#/scorecards", key: "scorecards", icon: Trophy },
    { label: "Shadow Testing", href: "/#/shadow", key: "shadow", icon: FlaskConical }
  ] },
  // How the platform learns from its own decisions (owner 2026-11-13: "pastikan semua ada visualisasi").
  { title: "Intelligence", items: [
    { label: "Aether", href: "/#/aether", key: "aether", icon: Brain },
    { label: "Strategy Agents", href: "/#/strategy", key: "strategy", icon: Puzzle },
    { label: "Activity Clock", href: "/#/tau-clock", key: "tau-clock", icon: Timer },
    { label: "Model Lab", href: "/#/model", key: "model", icon: GraduationCap },
    { label: "Neuron Budget", href: "/#/neurons", key: "neurons", icon: Cpu }
  ] },
  // F4 (owner 2026-11-27): the data-only feed bridges and their logins; FS1 (owner 2026-11-25): the owner's feature
  // switches on their own page (#/switches). The Omega page keeps its own settings.
  { title: "System", items: [
    { label: "System Health", href: "/#/status", key: "status", icon: Activity },
    { label: "Master Switch", href: "/#/switches", key: "switches", icon: ToggleRight },
    { label: "Alerts", href: "/#/alerts", key: "alerts", icon: BellRing },
    { label: "Data Feeds", href: "/#/feeds", key: "feeds", icon: RadioTower }
  ] },
  // The Wiki (owner 2026-12-15: "Grup Wiki sendiri, lengkap"): six read-only pages that explain the platform, last.
  { title: "Wiki", items: [
    { label: "Architecture", href: "/#/wiki-architecture", key: "wiki-architecture", icon: Workflow },
    { label: "Agents & Metrics", href: "/#/wiki-agents", key: "wiki-agents", icon: Bot },
    { label: "Decision Pipeline", href: "/#/wiki-pipeline", key: "wiki-pipeline", icon: ListOrdered },
    { label: "Execution", href: "/#/wiki-execution", key: "wiki-execution", icon: Send },
    { label: "Switches", href: "/#/wiki-switches", key: "wiki-switches", icon: ToggleLeft },
    { label: "Glossary", href: "/#/wiki-glossary", key: "wiki-glossary", icon: BookA }
  ] }
];
export const NAV = NAV_GROUPS.flatMap((g) => g.items).filter((i) => !i.soon);
type NavGroup = (typeof NAV_GROUPS)[number];

/**
 * N1: the grouped sidebar, desktop and mobile alike: each group's header a button (aria-expanded, aria-controls) that
 * opens or closes it, its words from groupHeader (a closed group counts its items); the current page's group always open.
 */
export function SideNav({ current, mobile, choices, onToggle, navigate, role = "checking" }: {
  current: string; mobile: boolean; choices: NavChoices; onToggle: (g: NavGroup) => void; navigate: (e: MouseEvent<HTMLAnchorElement>, href: string) => void; role?: Role;
}) {
  return (
    <div className="flex flex-col gap-2">
      {NAV_GROUPS.filter((g) => !g.ownerOnly || ownerView(role)).map((g) => {
        const shown = groupOpen(g, current, choices);
        const id = `nav-${mobile ? "m" : "d"}-${g.title.toLowerCase()}`;
        return (
          <div key={g.title}>
            <button type="button" onClick={() => onToggle(g)} aria-expanded={shown} aria-controls={id}
              className={`flex w-full items-center gap-1.5 rounded-md px-3 text-left text-[11px] font-medium text-muted hover:text-slate-200 ${mobile ? "min-h-[44px]" : "min-h-[28px]"}`}>
              {shown ? <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" /> : <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />}
              <span>{groupHeader(g, shown)}</span>
            </button>
            {shown ? (
              <div id={id} className="mt-0.5 flex flex-col gap-0.5">
                {g.items.map((item) => {
                  const active = !item.soon && item.key === current;
                  const cls = `flex items-center gap-2.5 rounded-md border font-semibold transition ${mobile ? "px-4 py-3 text-[13px]" : "px-3 py-2 text-[12px]"}`;
                  if (item.soon) return (
                    <span key={item.key} className={`${cls} cursor-default border-transparent text-slate-600`} aria-disabled="true">
                      <item.icon className="h-4 w-4 text-slate-700" />{item.label}<span className="ml-auto rounded-sm border border-white/10 px-1.5 text-[10px] text-muted">soon</span>
                    </span>
                  );
                  return (
                    <a key={item.key} href={item.href} onClick={(e) => navigate(e, item.href)} aria-current={active ? "page" : undefined}
                      className={`${cls} ${active ? "border-cyan-400/40 bg-cyan-400/10 text-white" : "border-transparent text-slate-400 hover:border-white/10 hover:bg-white/5 hover:text-white"}`}>
                      <item.icon className={`h-4 w-4 ${active ? "text-cyan-300" : "text-slate-500"}`} />{item.label}
                    </a>
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}


export default function AppShell({ current, children }: { current: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCopilotOpen((v) => !v);
      } else if (e.key === "Escape") {
        setCopilotOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // N1: the viewer's open/closed groups, kept in the browser (lib/navCollapse.ts).
  const [choices, setChoices] = useState<NavChoices>(() => readChoices());
  const toggle = (g: NavGroup) => setChoices((c) => { const next = toggleGroup(g, current, c); writeChoices(next); return next; });
  const { room, error } = useWarRoom();
  // The header cells (lib/headerStatus.ts): LIVE only while the 15m room is current (owner 2026-11-13: never on an old room).
  const roomMs = Date.parse(String(room?.bar_close ?? room?.bar_time ?? ""));
  const roomStatus = roomCell({ barMs: roomMs, hasRoom: !!room, error: !!error, closed: marketClosed() });
  // DEF-10 (UI audit 2026-11-14): the Omega badge from a light status read (one bridge row), every 60 s while
  // the page is visible; never the full overview (ADR-0015 resource audit).
  // N1-B: the owner check, fail closed; anyone else gets no Omega cell and sends no Omega status read.
  const role = useRole();
  const owner = ownerView(role);
  const omegaStatus = useOmegaStatus(owner);
  const omega = owner ? omegaCell(omegaStatus) : null;
  // The sticky header's height, so the desktop sidebar sits under it.
  const head = useRef<HTMLElement>(null);
  const [hdr, setHdr] = useState(0);
  useEffect(() => {
    const el = head.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setHdr(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const navigate = (e: MouseEvent<HTMLAnchorElement>, href: string) => {
    setOpen(false);
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    window.history.pushState(null, "", href);
    window.dispatchEvent(new Event("popstate"));
  };

  const sideNav = (mobile: boolean) => <SideNav current={current} mobile={mobile} choices={choices} onToggle={toggle} navigate={navigate} role={role} />;
  // The copilot's page list: an owner-only group (Execution, Athena) only for the confirmed owner.
  const flatNav = NAV_GROUPS.filter((g) => !g.ownerOnly || owner).flatMap((g) => g.items.filter((i) => !i.soon).map((i) => ({ label: i.label, href: i.href, key: i.key, group: g.title })));

  return (
    <div className="min-h-screen text-slate-100" style={{ ["--hdr" as string]: `${hdr}px` }}>
      <header ref={head} className="sticky top-0 z-30 border-b border-white/10 bg-obsidian-panel">
        <div className="mx-auto flex max-w-[1680px] items-center gap-3 px-3 py-3 sm:px-6 sm:py-4">
          <a href="/#/" onClick={(e) => navigate(e, "/#/")} className="flex items-center gap-3" aria-label="Nexus War Room">
            <motion.div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-cyan-400/40 bg-cyan-400/10 sm:h-11 sm:w-11" animate={{ boxShadow: ["0 0 0 rgba(34,211,238,0)", "0 0 22px rgba(34,211,238,0.35)", "0 0 0 rgba(34,211,238,0)"] }} transition={{ duration: 4, repeat: Infinity }}>
              <Activity className="h-4 w-4 text-cyan-300 sm:h-5 sm:w-5" />
            </motion.div>
            <div className="flex items-baseline gap-2.5">
              <span className="text-[15px] font-semibold text-white">Nexus</span>
              <span className="hidden text-[13px] text-slate-400 min-[420px]:inline">XAUUSD War Room</span>
            </div>
          </a>
          {/* N1-C (owner: "live aja dari TVC trading view widget, seperti di cta"): TradingView's quote, mounted once here. */}
          <TvQuote className="ml-auto min-w-0 flex-1 items-end sm:flex-none sm:items-stretch" />
          <div className="hidden min-w-0 items-center gap-2.5 sm:flex">
            <div className="hidden xl:flex"><StatusStrip room={roomStatus} omega={omega} omegaActive={current === "omega"} navigate={navigate} /></div>
            <AccountMenu role={role} variant="header" />
          </div>
          <button type="button" className="flex h-[44px] w-[44px] items-center justify-center rounded-lg border border-white/10 bg-white/4 text-slate-300 hover:text-white sm:ml-0 md:hidden"
            onClick={() => setOpen((o) => !o)} aria-label="Toggle navigation" aria-expanded={open}>
            {open ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
        <StatusRow room={roomStatus} omega={omega} omegaActive={current === "omega"} navigate={navigate} />
        <div className="hidden border-t border-white/10 px-6 py-2 sm:flex sm:justify-end xl:hidden">
          <StatusStrip room={roomStatus} omega={omega} omegaActive={current === "omega"} navigate={navigate} />
        </div>
        {/* The second layer (owner 2026-12-05): the system status as one running line, right to left. */}
        <StatusMarquee owner={owner} />
      </header>

      {open && (
        <nav className="border-b border-white/10 bg-obsidian-bar px-3 py-3 md:hidden" aria-label="Nexus">
          {sideNav(true)}
          <div className="mt-3"><AccountMenu role={role} variant="mobile" /></div>
          <a href="https://nexus.cryptophys.work/console/" className="mt-2 inline-flex items-center gap-3 rounded-md px-4 py-3 text-[13px] font-semibold text-slate-400 hover:text-white"><Home className="h-4 w-4 text-slate-500" />Cerebrum Console</a>
        </nav>
      )}

      <div className="flex">
        <aside className="sticky top-[var(--hdr,0px)] hidden h-[calc(100vh-var(--hdr,0px))] w-56 shrink-0 flex-col gap-4 overflow-y-auto border-r border-white/10 bg-obsidian-bar px-2 pb-16 pt-4 md:flex" aria-label="Nexus">
          {/* N1c (owner 2026-12-06): no account panel here, it is in the header. */}
          <button type="button" onClick={() => setCopilotOpen(true)} title="Open Quant OS Copilot & Command Bar (Ctrl+K / Cmd+K)"
            className="mx-1 flex items-center gap-2 rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-3 py-2 text-[12px] font-semibold text-cyan-200 transition hover:border-cyan-400/60 hover:bg-cyan-400/15">
            <Brain className="h-3.5 w-3.5 shrink-0" /><span>Quant Copilot</span>
            <span className="mono ml-auto rounded bg-black/30 px-1.5 py-0.5 text-[10px] text-cyan-300/80">⌘K</span>
          </button>
          {sideNav(false)}
        </aside>
        <main className="min-w-0 flex-1">{children}</main>
      </div>

      <footer className="sticky bottom-0 z-20 border-t border-white/10 bg-obsidian-foot/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1680px] items-center gap-4 overflow-x-auto px-3 py-3 text-[11px] font-medium text-muted sm:px-6">
          <AmbientToggle />
          <button type="button" onClick={() => setCopilotOpen(true)} title="Open Quant OS Copilot & Command Bar (Ctrl+K / Cmd+K)"
            className="inline-flex items-center gap-1.5 rounded-md border border-cyan-400/30 bg-cyan-400/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 transition hover:border-cyan-400/60 hover:bg-cyan-400/15">
            <Brain className="h-3 w-3" /><span>Copilot</span><span className="mono text-[10px] text-cyan-300/80">⌘K</span>
          </button>
          <a href="https://nexus.cryptophys.work/console/" target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex items-center gap-1 whitespace-nowrap text-cyan-300/80 hover:text-cyan-200">Console <ExternalLink className="h-3 w-3" /></a>
        </div>
      </footer>
      <QuantCopilotDrawer open={copilotOpen} onClose={() => setCopilotOpen(false)} navItems={flatNav} role={role} current={current} navigate={navigate} />
    </div>
  );
}
