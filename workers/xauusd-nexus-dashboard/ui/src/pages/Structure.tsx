// Market structure (xauusd issue 780 PR-SMC3): Intelligence › Market structure at /#/structure, after Harmonics. One
// read, GET /api/smc-structure (SMC_READS): the newest 160 closed feed bars of 15m, 1H, 4H and 1D, and their SMC
// structure (BOS / CHoCH / CHoCH+, equal highs and lows, premium / equilibrium / discount, order blocks and breakers with
// their volume share, fair value gaps, sweeps). Read-only: no order line, no execution. The model is lib/smc.ts.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CandlestickChart, ShieldAlert, Table2, Waypoints } from "lucide-react";
import { Badge, Empty, Panel, PollBody } from "../components/ui";
import IntelChart, { barsOf, closeText } from "../components/IntelChart";
import { usePoll, type Poll } from "../lib/usePoll";
import { PLAN_TICK_MS, localNow, markKey, planMark } from "../lib/pollState";
import { SMC_READS, TF_KEYS, TF_LABEL, arr, intelGet, num, obj, str, type TfKey } from "../lib/intel";
import {
  ALL_LAYERS, SMC_LAYERS, barCloseSec, buildSmcOverlays, lastCloseSec, defaultSmcTf, layerCounts, readingFacts, smcIntelOff, smcMode, smcReady, smcRows,
  type SmcLayer
} from "../lib/smc";

const TONE_TEXT: Record<string, string> = { bull: "text-bull", bear: "text-bear", neutral: "text-neutral", plain: "text-slate-300" };

function Page({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  return <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">{heading}{children}</div>;
}

function Heading({ chips }: { chips?: ReactNode }) {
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
export function StructureView({ d, poll, tf0 }: { d: any; poll?: Poll; tf0?: TfKey }) {
  const [tf, setTf] = useState<TfKey>(() => tf0 ?? defaultSmcTf(d));
  const [layers, setLayers] = useState<readonly SmcLayer[]>(ALL_LAYERS);
  const activeTf: TfKey = obj(d?.charts?.[tf]) ? tf : defaultSmcTf(d);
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
  const chips = (
    <>
      <Badge tone={mode === "on" ? "ok" : mode === "record" ? "shadow" : "off"}>SMC_STRUCTURE_MODE · {mode}</Badge>
      {mode !== "off" ? <Badge tone="late">Read-only · never read by the Decision Engine or Omega</Badge> : null}
      <Badge tone="plain">{scale} scale · {sym}</Badge>
    </>
  );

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

  const tfTabs = (
    <div className="flex flex-wrap items-center gap-1.5">
      {TF_KEYS.map((k) => {
        const n = arr(d?.charts?.[k]?.structure).length;
        const active = k === activeTf;
        return (
          <button key={k} type="button" onClick={() => setTf(k)}
            className={`mono rounded-md border px-2.5 py-1 text-[11px] transition ${active ? "border-cyan-400/50 bg-cyan-400/15 text-cyan-200" : "border-white/10 bg-white/5 text-slate-400 hover:border-white/25 hover:text-slate-200"}`}>
            {TF_LABEL[k]} ({n})
          </button>
        );
      })}
    </div>
  );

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

  return (
    <Page heading={<Heading chips={chips} />}>
      <Panel title={`Structure chart · ${TF_LABEL[activeTf]}`} icon={<CandlestickChart className="h-3.5 w-3.5 text-cyan-300" />} right={tfTabs} poll={poll} live>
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
            label={`Market structure chart (${TF_LABEL[activeTf]})`}
            emptyTitle={`No ${TF_LABEL[activeTf]} candles yet`}
            emptyWhen={`Closed ${TF_LABEL[activeTf]} feed bars appear once the series cache has them.`}
          />
        </div>
      </Panel>

      <Panel title={`Detail · ${TF_LABEL[activeTf]}`} icon={<Table2 className="h-3.5 w-3.5 text-cyan-300" />} right={<Badge tone="plain">{rows.length} items</Badge>}>
        {rows.length === 0 ? (
          <Empty when={`Nothing detected in the last ${num(ch?.bars) ? ch!.bars : 0} closed ${TF_LABEL[activeTf]} bars.`}>No structure on this chart</Empty>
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
                    <td className="px-2 py-1.5 text-muted">{r.time != null ? closeText(barCloseSec(ch, r.time, intervalS) - intervalS, intervalS) : "—"}</td>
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
