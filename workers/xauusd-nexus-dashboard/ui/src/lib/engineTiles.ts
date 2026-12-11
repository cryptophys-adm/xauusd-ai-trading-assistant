import { get } from "./api";
import { useRole } from "./access";
import { usePoll } from "./usePoll";
import { engineTiles, type EngineTile } from "./switchHomes";

// System › Master Switch's engine tiles (Orchestrator 2026-12-11, option A): the reads StatusMarquee already makes, GET only
// (Omega control from /api/organism/status for everyone; Shadow mode and the MT5 fallback from Omega for the owner only),
// each every 60 s. No write here: each tile links to the page whose own control changes it.

async function omegaRead(path: string) {
  const res = await fetch(path, { credentials: "same-origin", headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
const NONE = async () => null;

export function useEngineTiles(): EngineTile[] {
  const owner = useRole() === "owner";
  const organism = usePoll(() => get("/api/organism/status"), 60_000).data;
  const shadow = usePoll(owner ? () => omegaRead("/omega/api/shadow-mode") : NONE, owner ? 60_000 : 0, [owner]).data;
  const feedFallback = usePoll(owner ? () => omegaRead("/omega/api/feed-fallback") : NONE, owner ? 60_000 : 0, [owner]).data;
  return engineTiles({ organism, shadow, feedFallback, owner });
}
