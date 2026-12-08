// SL-D5 (#756, owner decision 2026-12-02): OmegaExecutor 1.23 execution-boundary hardening.
// Verifies tick_size normalization, mandatory SL on open/limit, and ModifyRefusal checks
// (tighten-only SL, wrong-side, SYMBOL_TRADE_STOPS_LEVEL, SYMBOL_TRADE_FREEZE_LEVEL) without
// mutating any Worker/engine behaviour hash.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ea = readFileSync(new URL("../ea/mt5/OmegaExecutor.mq5", import.meta.url), "utf8");

function sliceFn(name) {
  const start = ea.indexOf(name);
  assert.ok(start >= 0, `missing ${name}`);
  const end = ea.indexOf("\n  }\n", start);
  assert.ok(end > start, `unterminated ${name}`);
  return ea.slice(start, end + 5);
}

test("SL-D5.1 OmegaExecutor version bumped cleanly to 1.23 in both #property and constant", () => {
  assert.match(ea, /#property version\s+"1\.23"/);
  assert.ok(ea.includes('const string OMEGA_EXECUTOR_VERSION = "1.23";'));
});

test("SL-D5.2 NormalizePriceToTick snaps positive prices to SYMBOL_TRADE_TICK_SIZE and SYMBOL_DIGITS", () => {
  const fn = sliceFn("double NormalizePriceToTick(");
  assert.ok(fn.includes("if(price <= 0.0) return 0.0;"));
  assert.ok(fn.includes("SYMBOL_TRADE_TICK_SIZE"));
  assert.ok(fn.includes("MathRound(price / tickSize) * tickSize"));
  assert.ok(fn.includes("NormalizeDouble(snapped, digits)"));
  for (const caller of [
    "void ExecuteOpenIntent(",
    "void ExecuteModifySlIntent(",
    "void ExecuteModifyTpIntent(",
    "void ExecuteModifySlTpIntent(",
    "void ExecutePlaceLimitIntent("
  ]) {
    assert.ok(sliceFn(caller).includes("NormalizePriceToTick("), `${caller} must snap prices to tick_size`);
  }
});

test("SL-D5.3 OpenRefusal and LimitRefusal refuse sl <= 0.0 with sl_required", () => {
  const openRefusal = sliceFn("string OpenRefusal(");
  const limitRefusal = sliceFn("string LimitRefusal(");
  assert.ok(openRefusal.includes('if(sl <= 0.0) return "refused: sl_required";'));
  assert.ok(limitRefusal.includes('if(sl <= 0.0) return "refused: sl_required";'));
});

test("SL-D5.4 ModifyRefusal enforces tighten-only SL, wrong-side, stops_level, and freeze_level without moving levels", () => {
  const fn = sliceFn("string ModifyRefusal(");
  assert.match(fn, /string ModifyRefusal\(const string sym, const bool buy, const bool isSl, const double oldLevel, const double newLevel\)/);
  assert.ok(fn.includes('"refused: sl_removal_forbidden"'));
  assert.ok(fn.includes('"refused: sl_widening_forbidden"'));
  assert.ok(fn.includes('"refused: no_price"'));
  assert.ok(fn.includes("SYMBOL_TRADE_STOPS_LEVEL"));
  assert.ok(fn.includes('"refused: sl_wrong_side"'));
  assert.ok(fn.includes('"refused: tp_wrong_side"'));
  assert.ok(fn.includes('"refused: stops_level"'));
  assert.ok(fn.includes("SYMBOL_TRADE_FREEZE_LEVEL"));
  assert.ok(fn.includes('"refused: freeze_level"'));
  // Never mutates or normalizes inside ModifyRefusal: refusal only.
  assert.ok(!/NormalizeDouble|oldLevel\s*=|newLevel\s*=/.test(fn));
});

test("SL-D5.5 Modify intent handlers pass normalized prices and check SL vs TP flags accurately", () => {
  const modSl = sliceFn("void ExecuteModifySlIntent(");
  assert.ok(modSl.includes("ModifyRefusal(sym, buy, true, currentSl, normSl)"));
  assert.ok(modSl.includes("trade.PositionModify(ticket, normSl, tp)"));

  const modTp = sliceFn("void ExecuteModifyTpIntent(");
  assert.ok(modTp.includes("ModifyRefusal(sym, buy, false, currentTp, normTp)"));
  assert.ok(modTp.includes("trade.PositionModify(ticket, sl, normTp)"));

  const modBoth = sliceFn("void ExecuteModifySlTpIntent(");
  // TP-only edits skip SL refusal when normSl == curSl; SL-only edits skip TP refusal when normTp == curTp.
  assert.ok(modBoth.includes("(normSl != curSl) ? ModifyRefusal(sym, buy, true, curSl, normSl) : \"\""));
  assert.ok(modBoth.includes("normTp != curTp) refusal = ModifyRefusal(sym, buy, false, curTp, normTp)"));
  assert.ok(modBoth.includes("trade.PositionModify(ticket, normSl, normTp)"));
});

test("SL-D5.6 Local EA risk management defaults remain disabled (SL-D4)", () => {
  assert.match(ea, /input bool\s+AutoBreakEvenEnabled\s*=\s*false;/);
  assert.match(ea, /input bool\s+TrailingStopEnabled\s*=\s*false;/);
});
