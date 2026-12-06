import PriceChart from "../components/PriceChart";
import ThreadsPanel from "../components/ThreadsPanel";
import AssistantPanel, { SentimentCard, SessionClock } from "../components/AssistantPanel";
import GlobalDecision from "../components/GlobalDecision";
import NextEventCard from "../components/NextEventCard";
import { MarketProvider } from "../lib/market";
import { TabProvider } from "../lib/tab";

/**
 * Owner decision 2026-11-06, revised 2026-12-05 ("Panel kiri war room tidak perlu news desk karena sudah di pindah, system
 * status juga tidak perlu ditampilkan diganti dengan running text ... war room panel kiri dihapus pindah sebelah atas
 * chart isinya, hanya perlu ada 1 kartu event saja untuk rekomendasi owner, session clock, dan sentiment dengan ukuran
 * proporsional ... sehingga kita mendapatkan chart yang lebih luas. sisanya pertahankan dulu"):
 * - No left column. Above the chart, one strip of three compact cards: the next high-impact event (the owner's choice
 *   for the event card), the session clock and market sentiment (both moved from the right panel).
 * - The system status (Engine status, data source, Shadow mode, Priority Queue, System issues) is the header's running
 *   line (components/StatusMarquee.tsx). The MT5 fallback switch lives on System › Data Feeds, the Shadow mode kill
 *   switch on Intelligence › Neuron Budget. The News desk roster is on the News tab of the rooms below.
 * - Center: the chart, and under it the living War Rooms of every timeframe in one tabbed card (as before).
 * - Right: the trading assistant (as before, less the two cards that moved up); sticky, scrolling inside itself.
 * On narrower screens the strip stacks and the right panel moves under the center.
 */
export default function WarRoom() {
  return (
    <MarketProvider>
      <TabProvider>
      <div className="mx-auto flex max-w-[1680px] gap-5 px-3 py-3 sm:px-6 sm:py-5">
        <main className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3" data-war-room-strip="">
            <NextEventCard />
            <SessionClock compact />
            <SentimentCard compact />
          </div>
          <PriceChart />
          <div className="lg:hidden">
            <GlobalDecision />
          </div>
          <ThreadsPanel className="h-[78vh] min-h-[420px] max-lg:h-[500px]" />
          <AssistantPanel className="lg:hidden" hideGlobalDecision />
        </main>
        <aside className="hidden w-[360px] shrink-0 lg:block">
          <AssistantPanel className="sticky top-[calc(var(--hdr,0px)+1rem)] max-h-[calc(100vh-var(--hdr,0px)-2rem)] overflow-y-auto pr-1" />
        </aside>
      </div>
      </TabProvider>
    </MarketProvider>
  );
}
