// Daily screener.
//
// Runs the full agent pipeline across the universe and ranks what survives.
// The ranking is deliberately conservative: a name only qualifies as a BUY
// candidate if it clears every hard veto. High conviction with a blocking veto
// is not a "strong buy with a caveat" — it is not a buy.
//
// Results are cached, because a daily screen should behave like one: the same
// answer all session unless explicitly refreshed.

import { runAnalysis } from './ManagerOrchestrator.js';
import { buildMarketContext } from '../data/marketDataService.js';
import { mapLimit, serialQueue } from '../lib/concurrency.js';
import { SCREENER_UNIVERSE, BARRIERS } from '../config/constants.js';
import { AGENT_IDS } from '../agents/index.js';
import { clamp } from '../lib/stats.js';
import { loadCalibration } from './Caveats.js';
import { buildSnapshot, diffSnapshots } from './PickChurn.js';
import { savePickSnapshot, latestPickSnapshot } from '../data/store.js';
import { recordShadowTrades } from './PaperTrading.js';

const CACHE_TTL_MS = 15 * 60_000;

// One full screen at a time per process. Measured locally, a single screen
// peaks at 320 MB resident with 2 names in flight and up to 454 MB with 4;
// Render's free plan allows 512 MB for the whole server, and a live screen
// there died mid-request. Two overlapping screens — the evening job plus a
// manual Re-screen — would double that, whatever the concurrency.
const oneScreenAtATime = serialQueue();
const DEFAULT_CONCURRENCY = Number(process.env.SCREEN_CONCURRENCY ?? 2);
const cache = new Map();

/**
 * Composite ranking. Every term is disclosed on the result so a pick can be
 * argued with rather than merely trusted.
 */
function scoreCandidate(d) {
  const stage = d.agentBreakdown.find((a) => a.agentId === 'Weinstein_Stage_Agent')?.payload ?? {};
  const rs = d.agentBreakdown.find((a) => a.agentId === 'Relative_Strength_Agent')?.payload ?? {};
  const vol = d.agentBreakdown.find((a) => a.agentId === 'Volume_OrderFlow_Agent')?.payload ?? {};
  const pattern = d.agentBreakdown.find((a) => a.agentId === 'Chart_Pattern_Agent')?.payload ?? {};

  const components = {
    // Weight of evidence from the agent panel.
    consensus: clamp(d.compositeScore, 0, 100) * 0.30,
    // Historically-calibrated odds from the meta-model.
    probability: clamp((d.probabilityOfProfit - 0.5) * 200, 0, 100) * 0.25,
    // Leadership: the most persistent edge in this framework.
    leadership: clamp(rs.rsRating ?? 50, 0, 100) * 0.15,
    // Stage 2 is the only stage worth buying; a fresh breakout is best of all.
    stage: (stage.stage === 2 ? (stage.freshBreakout ? 100 : 70) : stage.stage === 1 ? 30 : 0) * 0.15,
    // Institutional participation behind the move.
    volume: clamp((vol.volumeRatio ?? 1) * 40, 0, 100) * 0.08,
    // Asymmetry of the actual trade on offer.
    rewardRisk: clamp(((d.barriers?.riskRewardRatio ?? 0) / 4) * 100, 0, 100) * 0.07,
  };

  const total = Object.values(components).reduce((a, b) => a + b, 0);
  return {
    total: Number(total.toFixed(1)),
    components: Object.fromEntries(Object.entries(components).map(([k, v]) => [k, Number(v.toFixed(1))])),
    patternName: pattern.pattern ?? null,
  };
}

/**
 * How long this pick is likely to be held.
 *
 * The barriers are set in ATR multiples, so a name whose ATR is twice the
 * universe median covers the same barrier distance in roughly half the calendar
 * time. Scaling the backtest's median hold by that ratio is crude, and the
 * ratio is capped so one quiet or wild name cannot produce an absurd number —
 * the distribution matters far more than the point estimate, which is why both
 * are returned.
 */
export function expectedHold({ atrPercent, medianAtrPercent, holdingPeriod }) {
  const maxDays = BARRIERS.maxHoldingDays;

  if (!holdingPeriod?.medianDays) {
    return {
      typicalDays: null,
      maxDays,
      basis: `No measured holding periods yet — run \`npm run calibrate\` to populate them. Until then the only certainty is the ${maxDays}-day time barrier.`,
    };
  }

  const scale = (atrPercent > 0 && medianAtrPercent > 0)
    ? clamp(medianAtrPercent / atrPercent, 0.5, 2)
    : 1;

  const typicalDays = Math.min(maxDays, Math.round(holdingPeriod.medianDays * scale));
  const stop = holdingPeriod.byBarrier?.STOP;
  const time = holdingPeriod.byBarrier?.TIME;

  return {
    typicalDays,
    maxDays,
    medianDaysUnscaled: holdingPeriod.medianDays,
    p90Days: holdingPeriod.p90Days,
    volatilityScale: Number(scale.toFixed(2)),
    byBarrier: holdingPeriod.byBarrier ?? null,
    basis: [
      `Backtested trades were held a median ${holdingPeriod.medianDays} days (ceiling ${maxDays})`,
      atrPercent ? `this name's ATR is ${atrPercent}% of price, scaling that to ~${typicalDays} days` : null,
      stop?.count ? `${stop.sharePct}% of exits are stops, median ${stop.medianDays} days` : null,
      time?.count ? `${time.sharePct}% run to the ${maxDays}-day time barrier` : null,
    ].filter(Boolean).join('; ') + '.',
  };
}

// Below this share of the universe a screen is too partial to record.
const MIN_COMPLETE_SHARE = 0.95;
export const isCompleteScreen = (analysed, universeSize) => universeSize > 0 && analysed / universeSize >= MIN_COMPLETE_SHARE;

export async function screenUniverse({
  universe = SCREENER_UNIVERSE,
  activeAgentIds = AGENT_IDS,
  portfolio,
  performanceWeights = {},
  limit = 10,
  concurrency = DEFAULT_CONCURRENCY,
  force = false,
  owner = null,
} = {}) {
  // Owner is part of the key: position sizing and the portfolio-heat vetoes are
  // computed against the caller's own book, so one user's screen is not another's.
  const key = `screen:${owner ?? 'anon'}:${universe.length}:${activeAgentIds.length}:${new Date().toISOString().slice(0, 10)}`;
  const hit = cache.get(key);
  if (!force && hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return { ...hit.value, cached: true, cacheAgeSeconds: Math.round((Date.now() - hit.at) / 1000) };
  }

  const startedAt = Date.now();

  const rows = await oneScreenAtATime(() => mapLimit(universe, concurrency, async (ticker) => {
    const ctx = await buildMarketContext(ticker);
    const d = await runAnalysis({ ticker, activeAgentIds, marketContext: ctx, portfolio, performanceWeights });
    const stageP = d.agentBreakdown.find((a) => a.agentId === 'Weinstein_Stage_Agent')?.payload ?? {};
    const rsP = d.agentBreakdown.find((a) => a.agentId === 'Relative_Strength_Agent')?.payload ?? {};
    const exitP = d.agentBreakdown.find((a) => a.agentId === 'Triple_Barrier_Exit_Agent')?.payload ?? {};
    const rank = scoreCandidate(d);

    return {
      ticker,
      atrPercent: exitP.atr && d.price ? Number(((exitP.atr / d.price) * 100).toFixed(2)) : null,
      price: d.price,
      finalAction: d.finalAction,
      compositeScore: d.compositeScore,
      confidence: d.confidence,
      probabilityOfProfit: d.probabilityOfProfit,
      stage: stageP.stage ?? null,
      stageName: stageP.stageName ?? null,
      freshBreakout: Boolean(stageP.freshBreakout),
      rsRating: rsP.rsRating ?? null,
      pattern: rank.patternName,
      blocked: d.blocked,
      vetoes: d.vetoesTriggered.map((v) => ({ code: v.code, severity: v.severity })),
      entryTrigger: d.executionPlan?.triggerPrice ?? null,
      stopLoss: d.executionPlan?.stopLoss ?? d.barriers?.stopLoss ?? null,
      profitTarget: d.executionPlan?.profitTarget ?? d.barriers?.profitTarget ?? null,
      riskRewardRatio: d.barriers?.riskRewardRatio ?? null,
      suggestedShares: d.positionSizing?.suggestedShares ?? 0,
      allocationDollar: d.positionSizing?.allocationDollar ?? 0,
      rankScore: rank.total,
      rankComponents: rank.components,
      rationale: d.executiveSummary?.slice(1, 4) ?? [],
      dataSources: d.dataSources,
    };
  }));

  const analysed = rows.filter((r) => r && !r.error);
  const errors = rows.filter((r) => r && r.error).map((r) => ({ ticker: r.item, error: r.error }));

  // Holding period is attached to every analysed row, in place, before the
  // lists are split — the watchlist filter identifies picks by reference.
  const holdingPeriod = loadCalibration()?.strategyValidation?.holdingPeriod ?? null;
  const atrs = analysed.map((r) => r.atrPercent).filter((x) => x > 0).sort((a, b) => a - b);
  const medianAtrPercent = atrs.length ? atrs[Math.floor(atrs.length / 2)] : null;
  for (const r of analysed) {
    r.expectedHold = expectedHold({ atrPercent: r.atrPercent, medianAtrPercent, holdingPeriod });
  }

  // A candidate must clear every hard veto — no exceptions for conviction.
  const buys = analysed
    .filter((r) => !r.blocked && ['BUY', 'STRONG_BUY'].includes(r.finalAction) && r.suggestedShares > 0)
    .sort((a, b) => b.rankScore - a.rankScore)
    .slice(0, limit);

  // Names that pass on merit but are held back by a specific rule — worth
  // watching, because the rule may clear.
  const watchlist = analysed
    .filter((r) => !buys.includes(r) && r.compositeScore > 20 && r.stage !== 4)
    .sort((a, b) => b.rankScore - a.rankScore)
    .slice(0, 8)
    .map((r) => ({
      ...r,
      heldBackBy: r.blocked
        ? r.vetoes.find((v) => v.severity === 'BLOCK')?.code ?? 'VETO'
        : r.finalAction === 'HOLD' ? 'Conviction or odds below the entry threshold' : r.finalAction,
    }));

  const avoid = analysed
    .filter((r) => r.stage === 4 || r.compositeScore < -35)
    .sort((a, b) => a.compositeScore - b.compositeScore)
    .slice(0, 8);

  const stageCounts = [1, 2, 3, 4].reduce((acc, st) => {
    acc[`stage${st}`] = analysed.filter((r) => r.stage === st).length;
    return acc;
  }, {});

  // Breadth of the universe itself is a market-health read in its own right.
  const bullishShare = analysed.length ? (stageCounts.stage2 / analysed.length) * 100 : 0;
  const marketTone = bullishShare > 55 ? 'BROAD_ADVANCE'
    : bullishShare > 35 ? 'MIXED'
      : bullishShare > 20 ? 'NARROW' : 'DEFENSIVE';

  const value = {
    generatedAt: new Date().toISOString(),
    universeSize: universe.length,
    analysed: analysed.length,
    elapsedMs: Date.now() - startedAt,
    marketBreadth: {
      ...stageCounts,
      stage2SharePct: Number(bullishShare.toFixed(1)),
      tone: marketTone,
      interpretation: {
        BROAD_ADVANCE: 'Most of the universe is in a Stage 2 advance. Trend-following entries have the best odds in this environment.',
        MIXED: 'Participation is split. Be selective and demand leadership — an average setup is not good enough here.',
        NARROW: 'Few names are advancing. Leadership is thin, which historically precedes broader weakness.',
        DEFENSIVE: 'Very little is working. The highest-expectancy action in this tape is usually to hold cash.',
      }[marketTone],
    },
    picks: buys,
    watchlist,
    avoid,
    errors,
    cached: false,
  };

  // Persist the run, then report what moved since the previous one. The read
  // must happen before the write, or every run would compare against itself.
  //
  // Only a COMPLETE screen is persisted. When the data provider rate-limits a
  // few names, they vanish from the result, and recording that would show them
  // as "dropped out of the screen" in tomorrow's churn and bias the shadow
  // ledger towards whichever names happened to load.
  value.complete = isCompleteScreen(analysed.length, universe.length);
  if (owner && !value.complete) {
    value.churn = { unavailable: `Incomplete screen (${analysed.length}/${universe.length} names loaded) — not recorded, so it cannot distort the history.` };
  }
  if (owner && value.complete) {
    const snapshot = buildSnapshot(owner, value);
    try {
      const previous = await latestPickSnapshot(owner);
      value.churn = diffSnapshots(previous, snapshot);
      await savePickSnapshot(snapshot);
      // Every pick becomes a shadow trade, so the forward record tests the
      // whole list rather than whichever names the user chose to click.
      value.shadow = await recordShadowTrades(owner, value.picks, value.generatedAt);
    } catch (err) {
      // A screen is still useful without its history; never fail the whole run
      // because the snapshot could not be stored.
      value.churn = { unavailable: err.message };
    }
  }

  cache.set(key, { at: Date.now(), value });
  return value;
}
