// Market structure (xauusd issue 780 PR-SMC3): Intelligence › Market structure at /#/structure, after Harmonics. One
// read, GET /api/smc-structure (SMC_READS): the newest 160 closed feed bars of 5m, 15m, 1H, 4H and 1D (the analysis reads
// up to 500 with the Toolkit profile, owner 2026-12-02; the chip and its ⓘ say so), and their SMC structure (BOS / CHoCH / CHoCH+, equal highs and lows, premium / equilibrium / discount, order blocks and breakers with
// their volume share, fair value gaps, sweeps). Read-only: no order line, no execution. The model is lib/smc.ts.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BarChart3, CandlestickChart, Info, ShieldAlert, Table2, Waypoints } from "lucide-react";
import { Badge, Empty, Panel, PollBody } from "../components/ui";
import IntelChart, { barsOf, closeText } from "../components/IntelChart";
import TfTabs from "../components/TfTabs";
import { usePoll, type Poll } from "../lib/usePoll";
import { CHIP } from "../lib/tokens";
import { PLAN_TICK_MS, localNow, markKey, planMark } from "../lib/pollState";
import { SMC_READS, CHART_TF_LABEL, arr, intelGet, num, obj, str, type ChartTf } from "../lib/intel";
import {
  ALL_LAYERS, OB_COLUMN_W, OB_VOL_NOTE, OB_VOL_PARTIAL_NOTE, SMC_LAYERS, barCloseSec, buildSmcOverlays, lastCloseSec, defaultSmcTf, hasObVol, layerCounts, obVolDistText, obVolPartial, obVolRows,
  readingFacts, smcIntelOff, smcMode, smcProfileNote, smcProfileText, confirmChip, smcReady, smcRows, type ObVolRow, type SmcLayer
} from "../lib/smc";

const TONE_TEXT: Record<string, string> = { bull: "text-bull", bear: "text-bear", neutral: "text-neutral", plain: "text-slate-300" };

function Page({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  return <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">{heading}{children}</div>;
}

function Heading({ chips, note }: { chips?: ReactNode; note?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg">
          <Waypoints className="h-[18px] w-[18px] text-cyan-300" />
          Market structure
        </h1>
        <span className="text-[11px] text-muted">Intelligence · SMC structure · 160 closed bars · Read-only</span>
      </div>
      {chips ? <div className="flex flex-wrap items-center gap-1.5">{chips}</div> : null}
      {note}
    </div>
  );
}

/**
 * The analysis profile, quietly (owner 2026-12-02): a mono chip ("Toolkit · swing 50 · internal 5") and an ⓘ that opens
 * the trailing swing leg and the analysis window in words. Nothing for an older answer without a profile.
 */
function ProfileChip({ text, open, onToggle }: { text: string | null; open: boolean; onToggle: () => void }) {
  if (!text) return null;
  return (
    <span className="inline-flex items-center gap-1">
      <span className={`chip mono font-normal ${CHIP.plain}`}>{text}</span>
      <button type="button" aria-label="About the analysis profile" aria-expanded={open} aria-controls="smc-profile-note" onClick={onToggle}
        className={`inline-flex h-6 w-6 items-center justify-center rounded-md border transition ${open ? "border-ok-fill/40 bg-ok-fill/8 text-ok" : "border-transparent text-fg-2 hover:border-white/10 hover:text-fg"}`}>
        <Info className="h-3.5 w-3.5" />
      </button>
    </span>
  );
}

/**
 * Order block volume (owner 2026-12-02, after comparing /#/structure 5m with OpenMarket: the order blocks are to become the
 * key levels of position target zones, for entry and exit; here display only): every order block and breaker drawn, top to bottom as on the chart, with its tick
 * volume, buy and sell, buy %, its share of every box drawn (the chart's distribution column) and, for an active order
 * block, the share of its side. No price: the boxes' ranges stay in the detail table. An ⓘ says what the split is.
 */
function ObVolumePanel({ rows, dist, tf, closeOf }: { rows: ObVolRow[]; dist: string | null; tf: string; closeOf: (t: number) => string }) {
  const [open, setOpen] = useState(false);
  const info = (
    <span className="inline-flex items-center gap-1.5">
      {dist ? <Badge tone={dist.startsWith("partial") ? "late" : "plain"}>{dist}</Badge> : null}
      <button type="button" aria-label="About order block volume" aria-expanded={open} aria-controls="smc-obvol-note" onClick={() => setOpen((x) => !x)}
        className={`inline-flex h-6 w-6 items-center justify-center rounded-md border transition ${open ? "border-ok-fill/40 bg-ok-fill/8 text-ok" : "border-transparent text-fg-2 hover:border-white/10 hover:text-fg"}`}>
        <Info className="h-3.5 w-3.5" />
      </button>
    </span>
  );
  return (
    <Panel title={`Order block volume · ${tf}`} icon={<BarChart3 className="h-3.5 w-3.5 text-cyan-300" />} right={info}>
      <p id="smc-obvol-note" className={`${open ? "flex" : "hidden"} mb-3 max-w-[760px] items-start gap-2 text-[12px] leading-normal text-fg-2`}>
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-2" aria-hidden="true" />
        <span>{OB_VOL_NOTE}</span>
      </p>
      {rows.length === 0 ? (
        <Empty when={`No active order block or breaker on the ${tf} chart.`}>No order block on this chart</Empty>
      ) : (
        <div className="overflow-x-auto">
          {/* One line per row: on a phone the table scrolls inside the panel, never the page. */}
          <table className="w-full whitespace-nowrap text-left text-[12px]">
            <thead>
              <tr className="border-b border-white/10 text-[11px] text-muted">
                <th className="py-1.5 pr-2 font-medium">Type</th>
                <th className="px-2 py-1.5 font-medium">Side</th>
                <th className="px-2 py-1.5 font-medium">State</th>
                <th className="px-2 py-1.5 text-right font-medium">Volume</th>
                <th className="px-2 py-1.5 text-right font-medium">Buy</th>
                <th className="px-2 py-1.5 text-right font-medium">Sell</th>
                <th className="px-2 py-1.5 text-right font-medium">Buy %</th>
                <th className="px-2 py-1.5 text-right font-medium">Share of drawn</th>
                <th className="px-2 py-1.5 text-right font-medium">Share of side</th>
                <th className="py-1.5 pl-2 font-medium">Formed</th>
              </tr>
            </thead>
            <tbody className="mono divide-y divide-white/5 text-slate-300">
              {rows.map((r, i) => (
                <tr key={`${r.kind}-${r.time ?? "x"}-${i}`}>
                  <td className="py-1.5 pr-2 text-fg">{r.kind}</td>
                  <td className={`px-2 py-1.5 ${r.tone === "bull" ? "text-bull" : "text-bear"}`}>{r.side}</td>
                  <td className="px-2 py-1.5">{r.state}</td>
                  <td className="px-2 py-1.5 text-right text-fg">{r.total}</td>
                  <td className="px-2 py-1.5 text-right">{r.buy}</td>
                  <td className="px-2 py-1.5 text-right">{r.sell}</td>
                  <td className="px-2 py-1.5 text-right">{r.buyPct}</td>
                  <td className="px-2 py-1.5 text-right text-fg">{r.drawn}</td>
                  <td className="px-2 py-1.5 text-right">{r.sideShare}</td>
                  <td className="py-1.5 pl-2 text-muted">{r.early ? "before the chart" : r.time != null ? closeOf(r.time) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/**
 * The distribution column's partial mark (the orchestrator's ruling 2026-12-02), under the chart: a small mono chip and
 * an ⓘ that says the shares are of the boxes with MT5 volume only. Nothing when every drawn box has volume.
 */
function PartialMark({ show }: { show: boolean }) {
  const [open, setOpen] = useState(false);
  if (!show) return null;
  return (
    <div className="flex flex-col items-end gap-1">
      <span className="inline-flex items-center gap-1">
        <span className={`chip mono font-normal ${CHIP.late}`}>Vol share · partial</span>
        <button type="button" aria-label="About the partial volume shares" aria-expanded={open} aria-controls="smc-obvol-partial-note" onClick={() => setOpen((x) => !x)}
          className={`inline-flex h-6 w-6 items-center justify-center rounded-md border transition ${open ? "border-ok-fill/40 bg-ok-fill/8 text-ok" : "border-transparent text-fg-2 hover:border-white/10 hover:text-fg"}`}>
          <Info className="h-3.5 w-3.5" />
        </button>
      </span>
      <p id="smc-obvol-partial-note" className={`${open ? "flex" : "hidden"} max-w-[520px] items-start gap-2 text-right text-[12px] leading-normal text-fg-2`}>
        <span>{OB_VOL_PARTIAL_NOTE}</span>
      </p>
    </div>
  );
}

/** The page before its first answer, or after a failed one with nothing to show. */
export function StructureUnread({ poll }: { poll: Poll }) {
  return (
    <Page heading={<Heading />}>
      <Panel title="Market structure" icon={<Waypoints className="h-3.5 w-3.5 text-cyan-300" />} poll={poll}>
        <PollBody poll={poll} skeleton={4} empty={<Empty when="SMC structure reads 160 closed feed bars per timeframe.">No market structure view yet</Empty>}>{null}</PollBody>
      </Panel>
    </Page>
  );
}

/** The pure view of one /api/smc-structure body; `tf0` opens a chart tab other than the default (the render check). */
export function StructureView({ d, poll, tf0 }: { d: any; poll?: Poll; tf0?: ChartTf }) {
  const [tf, setTf] = useState<ChartTf>(() => tf0 ?? defaultSmcTf(d));
  const [layers, setLayers] = useState<readonly SmcLayer[]>(ALL_LAYERS);
  const [about, setAbout] = useState(false);
  const activeTf: ChartTf = obj(d?.charts?.[tf]) ? tf : defaultSmcTf(d);
  const ch = obj(d?.charts?.[activeTf]);
  const bars = useMemo(() => barsOf({ candles: arr(ch?.ohlcv) }), [ch]);
  const overlays = useMemo(() => buildSmcOverlays(ch, layers, bars), [ch, layers, bars]);
  const rows = useMemo(() => smcRows(ch), [ch]);

  if (!smcReady(d)) {
    return (
      <Page heading={<Heading />}>
        <Panel title="Market structure" icon={<ShieldAlert className="h-3.5 w-3.5 text-cyan-300" />} poll={poll}>
          {smcIntelOff(d)
            ? <Empty when="The Intelligence views are off on the AI Worker.">intel_views_off</Empty>
            : <Empty when="SMC structure reads 160 closed feed bars per timeframe.">No market structure view yet</Empty>}
        </Panel>
      </Page>
    );
  }

  const mode = smcMode(d);
  const scale = str(d?.scale?.prices) ?? "feed";
  const sym = str(d?.symbol) ?? "OANDA:XAUUSD";
  const confirm = confirmChip(d);
  const chips = (
    <>
      <Badge tone={mode === "on" ? "ok" : mode === "record" ? "shadow" : "off"}>SMC_STRUCTURE_MODE · {mode}</Badge>
      {mode !== "off" ? <Badge tone="late">Read-only · never read by the Decision Engine or Omega</Badge> : null}
      <Badge tone="plain">{scale} scale · {sym}</Badge>
      {mode !== "off" ? <ProfileChip text={smcProfileText(d)} open={about} onToggle={() => setAbout((x) => !x)} /> : null}
      {confirm ? <Badge tone={confirm.tone}>{confirm.text}</Badge> : null}
    </>
  );
  const profileNote = smcProfileNote(d);
  const note = mode !== "off" && profileNote ? (
    <p id="smc-profile-note" className={`${about ? "flex" : "hidden"} max-w-[760px] items-start gap-2 text-[12px] leading-normal text-fg-2`}>
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-2" aria-hidden="true" />
      <span>{profileNote}</span>
    </p>
  ) : null;

  if (mode === "off") {
    return (
      <Page heading={<Heading chips={chips} />}>
        <Panel title="Market structure" icon={<Waypoints className="h-3.5 w-3.5 text-cyan-300" />} right={<Badge tone="off">SMC structure off</Badge>} poll={poll}>
          <Empty when="Switched off by the owner: SMC_STRUCTURE_MODE is off on the AI Worker, so the view reads nothing.">SMC structure is off</Empty>
        </Panel>
      </Page>
    );
  }

  const counts = layerCounts(ch);
  const intervalS = num(ch?.interval_s) ? ch!.interval_s : 900;
  const toggle = (k: SmcLayer) => setLayers((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k]));

  const tfTabs = <TfTabs active={activeTf} onPick={setTf} count={(k) => arr(d?.charts?.[k]?.structure).length} />;

  const layerChips = (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Layers">
      {SMC_LAYERS.map((l) => {
        const on = layers.includes(l.key);
        return (
          <button key={l.key} type="button" aria-pressed={on} onClick={() => toggle(l.key)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] transition ${on ? "border-cyan-400/50 bg-cyan-400/10 text-fg" : "border-white/10 bg-white/5 text-slate-500 hover:border-white/25"}`}>
            <span>{l.label}</span>
            <span className="mono text-muted">{counts[l.key]}</span>
          </button>
        );
      })}
    </div>
  );

  const facts = readingFacts(ch?.reading);
  const obRows = obVolRows(ch);
  // The distribution column (and so the line labels' inset) only when the chart has a share to draw.
  const gutter = [...arr(ch?.order_blocks), ...arr(ch?.breakers)].some((o) => hasObVol(o) && num(o?.vol_share_drawn)) ? OB_COLUMN_W : 0;
  const closeOf = (t: number) => closeText(barCloseSec(ch, t, intervalS) - intervalS, intervalS);

  return (
    <Page heading={<Heading chips={chips} note={note} />}>
      <Panel title={`Structure chart · ${CHART_TF_LABEL[activeTf]}`} icon={<CandlestickChart className="h-3.5 w-3.5 text-cyan-300" />} right={tfTabs} poll={poll} live>
        <div className="flex flex-col gap-3">
          {layerChips}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {facts.map((f) => (
              <div key={f.k} className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[11px] text-muted">{f.k}</span>
                <span className="mono text-[12px] leading-normal text-slate-300">{f.v}</span>
              </div>
            ))}
          </div>
          <IntelChart
            bars={bars}
            zones={overlays.zones}
            lines={overlays.lines}
            markers={overlays.markers}
            fit={overlays.fit}
            plan={[]}
            visible={() => Math.min(160, Math.max(80, bars.length))}
            timeVisible={activeTf !== "D"}
            intervalS={intervalS}
            lastClose={lastCloseSec(ch)}
            gutterPx={layers.includes("ob") ? gutter : 0}
            label={`Market structure chart (${CHART_TF_LABEL[activeTf]})`}
            emptyTitle={`No ${CHART_TF_LABEL[activeTf]} candles yet`}
            emptyWhen={`Closed ${CHART_TF_LABEL[activeTf]} feed bars appear once the series cache has them.`}
          />
          <PartialMark show={layers.includes("ob") && gutter > 0 && obVolPartial(ch)} />
          {layers.includes("ob") && obRows.length > 0 ? (
            <ul className="sr-only" aria-label={`Order block volume labels on the ${CHART_TF_LABEL[activeTf]} chart`}>
              {obRows.map((r, i) => <li key={`${r.label}-${i}`}>{r.label}</li>)}
            </ul>
          ) : null}
        </div>
      </Panel>

      <ObVolumePanel rows={obRows} dist={obVolDistText(ch)} tf={CHART_TF_LABEL[activeTf]} closeOf={closeOf} />

      <Panel title={`Detail · ${CHART_TF_LABEL[activeTf]}`} icon={<Table2 className="h-3.5 w-3.5 text-cyan-300" />} right={<Badge tone="plain">{rows.length} items</Badge>}>
        {rows.length === 0 ? (
          <Empty when={`Nothing detected in the last ${num(ch?.bars) ? ch!.bars : 0} closed ${CHART_TF_LABEL[activeTf]} bars.`}>No structure on this chart</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead>
                <tr className="border-b border-white/10 text-[11px] text-muted">
                  <th className="py-1.5 pr-2 font-medium">Type</th>
                  <th className="px-2 py-1.5 font-medium">Side</th>
                  <th className="px-2 py-1.5 font-medium">State</th>
                  <th className="px-2 py-1.5 font-medium">Price ({scale})</th>
                  <th className="px-2 py-1.5 font-medium">Bar close</th>
                  <th className="py-1.5 pl-2 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="mono divide-y divide-white/5 text-slate-300">
                {rows.map((r, i) => (
                  <tr key={`${r.kind}-${r.time ?? "x"}-${i}`}>
                    <td className="py-1.5 pr-2 text-fg">{r.kind}</td>
                    <td className={`px-2 py-1.5 ${TONE_TEXT[r.tone]}`}>{r.side}</td>
                    <td className="px-2 py-1.5">{r.state}</td>
                    <td className="px-2 py-1.5">{r.range}</td>
                    <td className="px-2 py-1.5 text-muted">{r.early ? "before the chart" : r.time != null ? closeOf(r.time) : "—"}</td>
                    <td className="py-1.5 pl-2 text-muted">{r.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </Page>
  );
}

export default function Structure() {
  const poll = usePoll(() => intelGet(SMC_READS, "smc"), SMC_READS.smc.everyMs);
  const facts = { hasData: poll.data != null, error: poll.error, lastOk: poll.lastOk, intervalMs: poll.intervalMs };
  const mark = planMark(facts, localNow());
  const markNow = useRef({ facts, key: markKey(mark) });
  markNow.current = { facts, key: markKey(mark) };
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (markKey(planMark(markNow.current.facts, localNow())) !== markNow.current.key) setTick((n) => n + 1);
    }, PLAN_TICK_MS);
    return () => window.clearInterval(id);
  }, []);
  // No answer yet, or a failed first read: PollBody shows the loading state, or the error with its Retry now control.
  if (poll.data == null) return <StructureUnread poll={poll} />;
  return <StructureView d={poll.data} poll={poll} />;
}
