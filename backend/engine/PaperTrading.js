// Paper trading: resolves simulated trades against real daily bars.
//
// The same conservative rules the backtest uses, so paper results and
// backtested results are comparable:
//   * a bar touching both barriers is scored as the STOP;
//   * a pending order fills only when price trades through the trigger.
//
// Gaps are modelled on both sides: an order bar that opens above the trigger
// fills at that open, and a bar opening beyond a barrier exits at the open.
// Each trade carries the round-trip cost it was opened under (`costPct`), so
// returns are net and comparable with the backtest.

import { getBars } from '../data/marketDataService.js';
import { listPaperTrades, savePaperTrades, createPaperTrade } from '../data/store.js';
import { mapLimit } from '../lib/concurrency.js';
import { BARRIERS, BENCHMARK, COSTS } from '../config/constants.js';
import { mean, seededRandom } from '../lib/stats.js';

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
      // A session that opened above the trigger gapped through the resting
      // order; it fills at that open, not at the better price it skipped.
      entryPrice = Math.max(fill.open, trade.triggerPrice);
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

  // Costs land on the fills, as in the backtest; costPct absent means gross,
  // which keeps trades recorded before the field existed exactly as they were.
  const half = (trade.costPct ?? 0) / 200;
  const closeAt = (exitPrice) => {
    const netEntry = entryPrice * (1 + half);
    const netExit = exitPrice * (1 - half);
    return {
      exitPrice,
      returnPct: Number((((netExit - netEntry) / netEntry) * 100).toFixed(3)),
      rMultiple: Number(((netExit - netEntry) / (netEntry - trade.stopPrice)).toFixed(3)),
    };
  };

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
          ...closeAt(exitPrice),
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
        ...closeAt(b.close),
        resolvedAt: new Date(),
      };
    }
  }

  return Object.keys(patch).length ? patch : null;
}

/** Benchmark return between two dates, close to close; null if not covered. */
function benchReturnPct(benchBars, fromDate, toDate) {
  if (!benchBars?.length || !fromDate || !toDate) return null;
  const at = (d) => {
    // Last bar on or before the date, so a fill on a benchmark holiday still lines up.
    let k = -1;
    for (let i = 0; i < benchBars.length && benchBars[i].date <= d; i++) k = i;
    return k;
  };
  const a = at(fromDate);
  const b = at(toDate);
  if (a < 0 || b < 0 || b < a) return null;
  return Number(((benchBars[b].close / benchBars[a].close - 1) * 100).toFixed(3));
}

/**
 * Resolves every non-closed trade for an owner against current bars, manual and
 * shadow alike. Reads open trades only: a newest-N read would quietly stop
 * resolving old positions once enough newer ones had piled up.
 */
export async function resolveOpenTrades(owner) {
  const open = await listPaperTrades(owner, { openOnly: true, limit: 5000 });
  if (!open.length) return { checked: 0, updated: 0 };

  // The benchmark leg is what makes a shadow result comparable with the
  // backtest's per-trade excess. Missing it costs the comparison, not the trade.
  let benchBars = null;
  try { benchBars = await getBars(BENCHMARK); } catch { /* excess left null */ }

  const patches = [];
  await mapLimit([...new Set(open.map((t) => t.ticker))], 4, async (ticker) => {
    let bars;
    try { bars = await getBars(ticker); } catch { return; }
    for (const trade of open.filter((t) => t.ticker === ticker)) {
      const patch = advance(trade, bars);
      if (!patch) continue;
      if (patch.status === 'CLOSED' && patch.barrierHit !== 'UNFILLED') {
        patch.benchReturnPct = benchReturnPct(benchBars, patch.entryDate ?? trade.entryDate, patch.exitDate);
      }
      patches.push({ id: trade._id, patch });
    }
  });

  await savePaperTrades(patches);
  return { checked: open.length, updated: patches.length };
}

/**
 * Records a shadow trade for every pick in a screen.
 *
 * One open shadow trade per ticker at a time, as in the backtest's "no
 * overlapping positions in one name". Without this a name that stays on the
 * list for a month would be counted thirty times and dominate every statistic,
 * and each Re-screen click would add another copy.
 */
export async function recordShadowTrades(owner, picks, pickedAt = new Date()) {
  const open = await listPaperTrades(owner, { source: 'SHADOW', openOnly: true, limit: 5000 });
  const held = new Set(open.map((t) => t.ticker));
  const out = { recorded: 0, alreadyOpen: 0, invalid: 0 };

  for (const [i, p] of picks.entries()) {
    if (held.has(p.ticker)) { out.alreadyOpen++; continue; }
    const trigger = p.entryTrigger, stop = p.stopLoss, target = p.profitTarget;
    // Same validation as a manual paper trade: an order that cannot exist
    // cannot be tested.
    if (![trigger, stop, target].every((v) => Number.isFinite(v) && v > 0) || stop >= trigger || target <= trigger) {
      out.invalid++;
      continue;
    }
    await createPaperTrade({
      owner,
      source: 'SHADOW',
      rank: i + 1,
      ticker: p.ticker,
      status: 'PENDING',
      triggerPrice: trigger,
      stopPrice: stop,
      profitTarget: target,
      shares: p.suggestedShares > 0 ? p.suggestedShares : 1,
      pickedAt: new Date(pickedAt),
      pickedPrice: p.price ?? null,
      rankScore: p.rankScore ?? null,
      stage: p.stage ?? null,
      rsRating: p.rsRating ?? null,
      pattern: p.pattern ?? null,
      compositeScore: p.compositeScore ?? null,
      probabilityOfProfit: p.probabilityOfProfit ?? null,
      horizon: BARRIERS.horizon,
      costPct: COSTS.roundTripPct,
    });
    held.add(p.ticker);
    out.recorded++;
  }
  return out;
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
  const excess = filled.filter((t) => t.benchReturnPct != null).map((t) => t.returnPct - t.benchReturnPct);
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
    // Versus holding the benchmark over each trade's own window — the figure
    // the backtest's headline is stated in, so the two can be compared.
    meanExcessPct: excess.length ? Number(mean(excess).toFixed(2)) : null,
    excessSample: excess.length,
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

/**
 * Does a higher rank predict a better outcome?
 *
 * The one question the shadow ledger exists to answer. If picks ranked 1-3 do
 * no better than picks ranked 7 and below, the ordering on the Daily Picks tab
 * is decoration and should be read as an unordered list.
 *
 * The interval resamples trades within each bucket. Trades in one name are
 * not fully independent, so it is somewhat too narrow — treat a result near
 * the edge of significance as inconclusive.
 */
const RANK_BUCKETS = [
  { id: 'top', label: 'Ranks 1-3', test: (r) => r >= 1 && r <= 3 },
  { id: 'middle', label: 'Ranks 4-6', test: (r) => r >= 4 && r <= 6 },
  { id: 'bottom', label: 'Ranks 7+', test: (r) => r >= 7 },
];
const MIN_PER_BUCKET = 15;

export function rankCalibration(trades, { iterations = 2000, seed = 7 } = {}) {
  const filled = trades.filter((t) => t.status === 'CLOSED' && t.barrierHit !== 'UNFILLED' && t.rank != null);

  const buckets = RANK_BUCKETS.map((b) => {
    const ts = filled.filter((t) => b.test(t.rank));
    const ex = ts.filter((t) => t.benchReturnPct != null).map((t) => t.returnPct - t.benchReturnPct);
    return {
      id: b.id,
      label: b.label,
      filled: ts.length,
      winRatePct: ts.length ? Number(((ts.filter((t) => t.returnPct > 0).length / ts.length) * 100).toFixed(1)) : null,
      meanReturnPct: ts.length ? Number(mean(ts.map((t) => t.returnPct)).toFixed(2)) : null,
      meanRMultiple: ts.length ? Number(mean(ts.map((t) => t.rMultiple)).toFixed(2)) : null,
      meanExcessPct: ex.length ? Number(mean(ex).toFixed(2)) : null,
    };
  });

  const top = filled.filter((t) => RANK_BUCKETS[0].test(t.rank)).map((t) => t.returnPct);
  const bottom = filled.filter((t) => RANK_BUCKETS[2].test(t.rank)).map((t) => t.returnPct);

  if (top.length < MIN_PER_BUCKET || bottom.length < MIN_PER_BUCKET) {
    return {
      buckets,
      topMinusBottomPct: null,
      ci95: null,
      verdict: 'INSUFFICIENT',
      explanation: `Needs at least ${MIN_PER_BUCKET} resolved trades in both the top (ranks 1-3) and bottom (ranks 7+) buckets; currently ${top.length} and ${bottom.length}. Until then the rank order is untested — read the list as unordered.`,
    };
  }

  const rnd = seededRandom(seed);
  const draw = (xs) => { let sum = 0; for (let i = 0; i < xs.length; i++) sum += xs[Math.floor(rnd() * xs.length)]; return sum / xs.length; };
  const diffs = [];
  for (let k = 0; k < iterations; k++) diffs.push(draw(top) - draw(bottom));
  diffs.sort((a, b) => a - b);
  const lo = diffs[Math.floor(0.025 * iterations)];
  const hi = diffs[Math.floor(0.975 * iterations)];
  const diff = mean(top) - mean(bottom);

  const verdict = lo > 0 ? 'RANK_PREDICTS' : hi < 0 ? 'RANK_INVERTED' : 'NO_DIFFERENCE';
  const explanation = {
    RANK_PREDICTS: `Top-ranked picks returned ${diff.toFixed(2)} points more per trade than the bottom bucket, and the interval excludes zero. The order on the list carries information.`,
    RANK_INVERTED: `Lower-ranked picks did better than top-ranked ones, by ${Math.abs(diff).toFixed(2)} points per trade. The ranking is pointing the wrong way.`,
    NO_DIFFERENCE: `No detectable difference between top and bottom ranks (${diff.toFixed(2)} points, interval includes zero). So far, the order on the list is indistinguishable from noise.`,
  }[verdict];

  return {
    buckets,
    topMinusBottomPct: Number(diff.toFixed(2)),
    ci95: [Number(lo.toFixed(2)), Number(hi.toFixed(2))],
    verdict,
    explanation,
  };
}

export { PENDING_EXPIRY_DAYS, MIN_PER_BUCKET, advance, benchReturnPct };
