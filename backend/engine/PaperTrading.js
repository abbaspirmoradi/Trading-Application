// Paper trading: resolves simulated trades against real daily bars.
//
// The same conservative rules the backtest uses, so paper results and
// backtested results are comparable:
//   * a bar touching both barriers is scored as the STOP;
//   * a pending order fills only when price trades through the trigger.
//
// Gaps are modelled: a bar opening beyond a barrier fills at the open.
//
// shortcut: no spread or commission, and an entry still fills at the exact
// trigger even when the bar gapped past it. Fine for judging directional
// merit; add a cost model before treating the return as realisable.

import { getBars } from '../data/marketDataService.js';
import { listPaperTrades, savePaperTrades } from '../data/store.js';
import { mapLimit } from '../lib/concurrency.js';
import { BARRIERS } from '../config/constants.js';
import { mean } from '../lib/stats.js';

// A resting order goes stale: the setup that justified it has moved on.
const PENDING_EXPIRY_DAYS = 20;

/**
 * Walks bars forward for one trade and returns the fields that changed,
 * or null if nothing did.
 */
function advance(trade, bars) {
  const after = (d) => bars.filter((b) => b.date > d);
  const pickedDate = new Date(trade.pickedAt).toISOString().slice(0, 10);

  let status = trade.status;
  let entryDate = trade.entryDate;
  let entryPrice = trade.entryPrice;
  const patch = {};

  if (status === 'PENDING') {
    const window = after(pickedDate).slice(0, PENDING_EXPIRY_DAYS);
    const fill = window.find((b) => b.high >= trade.triggerPrice);
    if (fill) {
      status = 'OPEN';
      entryDate = fill.date;
      entryPrice = trade.triggerPrice;
      Object.assign(patch, { status, entryDate, entryPrice });
    } else if (window.length >= PENDING_EXPIRY_DAYS) {
      return {
        status: 'CLOSED',
        barrierHit: 'UNFILLED',
        exitDate: window.at(-1).date,
        returnPct: 0,
        rMultiple: 0,
        resolvedAt: new Date(),
      };
    } else {
      return null; // still resting, trigger not reached
    }
  }

  if (status === 'OPEN') {
    const held = after(entryDate);
    const limit = Math.min(held.length, BARRIERS.maxHoldingDays);
    for (let i = 0; i < limit; i++) {
      const b = held[i];
      // Stop checked first: a bar spanning both barriers counts as the stop.
      const hitStop = b.low <= trade.stopPrice;
      const hitTarget = b.high >= trade.profitTarget;
      if (hitStop || hitTarget) {
        // A bar that OPENED beyond the barrier gapped through it, so the fill
        // is at the open, not the barrier. Measured on real history, 15.6% of
        // stop touches gap, with slippage up to 21%.
        const exitPrice = hitStop
          ? Math.min(b.open, trade.stopPrice)
          : Math.max(b.open, trade.profitTarget);
        return {
          ...patch,
          status: 'CLOSED',
          barrierHit: hitStop ? 'STOP' : 'TARGET',
          exitDate: b.date,
          exitPrice,
          returnPct: Number((((exitPrice - entryPrice) / entryPrice) * 100).toFixed(3)),
          rMultiple: Number(((exitPrice - entryPrice) / (entryPrice - trade.stopPrice)).toFixed(3)),
          resolvedAt: new Date(),
        };
      }
    }
    if (held.length >= BARRIERS.maxHoldingDays) {
      const b = held[BARRIERS.maxHoldingDays - 1];
      return {
        ...patch,
        status: 'CLOSED',
        barrierHit: 'TIME',
        exitDate: b.date,
        exitPrice: b.close,
        returnPct: Number((((b.close - entryPrice) / entryPrice) * 100).toFixed(3)),
        rMultiple: Number(((b.close - entryPrice) / (entryPrice - trade.stopPrice)).toFixed(3)),
        resolvedAt: new Date(),
      };
    }
  }

  return Object.keys(patch).length ? patch : null;
}

/** Resolves every non-closed trade for an owner against current bars. */
export async function resolveOpenTrades(owner) {
  const open = (await listPaperTrades(owner)).filter((t) => t.status !== 'CLOSED');
  if (!open.length) return { checked: 0, updated: 0 };

  const patches = [];
  await mapLimit([...new Set(open.map((t) => t.ticker))], 4, async (ticker) => {
    let bars;
    try { bars = await getBars(ticker); } catch { return; }
    for (const trade of open.filter((t) => t.ticker === ticker)) {
      const patch = advance(trade, bars);
      if (patch) patches.push({ id: trade._id, patch });
    }
  });

  await savePaperTrades(patches);
  return { checked: open.length, updated: patches.length };
}

/**
 * Ledger statistics. Unfilled orders are reported separately: counting them as
 * break-even trades would hide how often a pick never actually triggered.
 */
export function summarise(trades) {
  const closed = trades.filter((t) => t.status === 'CLOSED');
  const filled = closed.filter((t) => t.barrierHit !== 'UNFILLED');
  const unfilled = closed.length - filled.length;
  const rets = filled.map((t) => t.returnPct);
  const wins = filled.filter((t) => t.returnPct > 0);
  const grossWin = wins.reduce((a, t) => a + t.returnPct, 0);
  const grossLoss = Math.abs(filled.filter((t) => t.returnPct <= 0).reduce((a, t) => a + t.returnPct, 0));

  // Compounded as if each trade were taken at the same fraction of equity.
  let equity = 1;
  for (const t of filled) equity *= 1 + t.returnPct / 100;

  return {
    total: trades.length,
    pending: trades.filter((t) => t.status === 'PENDING').length,
    open: trades.filter((t) => t.status === 'OPEN').length,
    closed: closed.length,
    filled: filled.length,
    unfilled,
    fillRatePct: closed.length ? Number(((filled.length / closed.length) * 100).toFixed(1)) : null,
    winRatePct: filled.length ? Number(((wins.length / filled.length) * 100).toFixed(1)) : null,
    meanReturnPct: filled.length ? Number(mean(rets).toFixed(2)) : null,
    meanRMultiple: filled.length ? Number(mean(filled.map((t) => t.rMultiple)).toFixed(2)) : null,
    compoundedPct: filled.length ? Number(((equity - 1) * 100).toFixed(2)) : null,
    profitFactor: filled.length ? Number((grossLoss ? grossWin / grossLoss : 99).toFixed(2)) : null,
    barriers: {
      TARGET: filled.filter((t) => t.barrierHit === 'TARGET').length,
      STOP: filled.filter((t) => t.barrierHit === 'STOP').length,
      TIME: filled.filter((t) => t.barrierHit === 'TIME').length,
    },
    // The honest sample-size gate: fewer than this and the numbers mean nothing.
    verdict: filled.length < 30
      ? `Too few resolved trades (${filled.length}) to conclude anything. At least 30 are needed before the win rate carries information.`
      : `Based on ${filled.length} resolved trades.`,
  };
}

export { PENDING_EXPIRY_DAYS, advance };
