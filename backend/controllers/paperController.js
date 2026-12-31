import { createPaperTrade, listPaperTrades } from '../data/store.js';
import { resolveOpenTrades, summarise, rankCalibration } from '../engine/PaperTrading.js';
import { BARRIERS, COSTS } from '../config/constants.js';

const ownerOf = (req) => req.user.id;

/** Opens a paper trade from a pick. The order rests until price triggers it. */
export async function openPaperTrade(req, res, next) {
  try {
    const p = req.body || {};
    const num = (v) => (v == null ? null : Number(v));
    const trigger = num(p.triggerPrice ?? p.entryTrigger);
    const stop = num(p.stopPrice ?? p.stopLoss);
    const target = num(p.profitTarget);
    const shares = num(p.shares ?? p.suggestedShares);

    if (!p.ticker || ![trigger, stop, target, shares].every((v) => Number.isFinite(v) && v > 0)) {
      return res.status(400).json({ ok: false, error: 'ticker, triggerPrice, stopPrice, profitTarget and shares are all required' });
    }
    if (stop >= trigger) return res.status(400).json({ ok: false, error: 'stopPrice must sit below triggerPrice' });
    if (target <= trigger) return res.status(400).json({ ok: false, error: 'profitTarget must sit above triggerPrice' });

    const trade = await createPaperTrade({
      owner: ownerOf(req),
      ticker: String(p.ticker).toUpperCase(),
      status: 'PENDING',
      triggerPrice: trigger,
      stopPrice: stop,
      profitTarget: target,
      shares,
      pickedAt: new Date(),
      pickedPrice: num(p.price),
      rankScore: num(p.rankScore),
      stage: num(p.stage),
      rsRating: num(p.rsRating),
      pattern: p.pattern ?? null,
      compositeScore: num(p.compositeScore),
      probabilityOfProfit: num(p.probabilityOfProfit),
      horizon: BARRIERS.horizon,
      source: 'MANUAL',
      costPct: COSTS.roundTripPct,
    });

    res.status(201).json({ ok: true, trade });
  } catch (err) { next(err); }
}

/**
 * The ledger. Resolves against the latest bars first, so reading it is what
 * advances it — no scheduler to run or forget.
 */
export async function getPaperLedger(req, res, next) {
  try {
    const owner = ownerOf(req);
    const resolution = await resolveOpenTrades(owner);
    const trades = await listPaperTrades(owner, { source: 'MANUAL' });
    res.json({
      ok: true,
      resolution,
      stats: summarise(trades),
      horizon: BARRIERS.horizon,
      maxHoldingDays: BARRIERS.maxHoldingDays,
      trades,
    });
  } catch (err) { next(err); }
}

/**
 * The shadow ledger: every pick the screen has made, traded automatically.
 * Unlike the manual ledger it measures the app's selection, not the user's
 * selection from it — and it is the only place the rank order gets tested.
 */
export async function getShadowLedger(req, res, next) {
  try {
    const owner = ownerOf(req);
    const resolution = await resolveOpenTrades(owner);
    const trades = await listPaperTrades(owner, { source: 'SHADOW', limit: 5000 });
    res.json({
      ok: true,
      resolution,
      stats: summarise(trades),
      rankCalibration: rankCalibration(trades),
      costPct: COSTS.roundTripPct,
      horizon: BARRIERS.horizon,
      maxHoldingDays: BARRIERS.maxHoldingDays,
      // The list is for display; the statistics above use every trade.
      trades: trades.slice(0, 100),
    });
  } catch (err) { next(err); }
}
