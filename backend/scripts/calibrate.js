// Calibration: measures the system against itself and writes the results to
// config/calibration.json, which the orchestrator reads to attach caveats to
// every decision. Re-run whenever agents, thresholds or the universe change:
//
//   npm run calibrate
//
// Everything here is cross-sectional — it cannot be computed from one
// decision, only from the population of them. That is why it lives in a file
// with a timestamp rather than being recomputed per request.

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runAnalysis } from '../engine/ManagerOrchestrator.js';
import { pooledBacktest, EXIT_POLICIES } from '../engine/PooledBacktest.js';
import { buildMarketContext, getFullHistory } from '../data/marketDataService.js';
import { AGENT_IDS } from '../agents/index.js';
import { correlation, stdev } from '../lib/stats.js';
import { closes, sma, atr } from '../lib/indicators.js';
import { SCREENER_UNIVERSE, BARRIERS, COSTS } from '../config/constants.js';
import { mapLimit } from '../lib/concurrency.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, '../config/calibration.json');

const VOTERS = AGENT_IDS.filter((id) => !['Portfolio_Risk_Agent', 'Triple_Barrier_Exit_Agent'].includes(id));
const portfolio = { equity: 250000, cash: 250000, positions: [] };

console.log(`[calibrate] horizon ${BARRIERS.horizon}, universe ${SCREENER_UNIVERSE.length} names\n`);

/* ---------------- 1. Agent redundancy ---------------- */
console.log('[calibrate] 1/4 running every agent across the universe…');
const decisions = (await mapLimit(SCREENER_UNIVERSE, 5, async (t) => {
  const ctx = await buildMarketContext(t);
  return runAnalysis({ ticker: t, activeAgentIds: AGENT_IDS, marketContext: ctx, portfolio });
})).filter((d) => d && !d.error);

const scoreOf = (d, id) => d.agentBreakdown.find((a) => a.agentId === id)?.score ?? 0;
const series = Object.fromEntries(VOTERS.map((id) => [id, decisions.map((d) => scoreOf(d, id))]));

const correlationMatrix = {};
for (const a of VOTERS) {
  correlationMatrix[a] = {};
  for (const b of VOTERS) correlationMatrix[a][b] = a === b ? 1 : Number(correlation(series[a], series[b]).toFixed(3));
}

/**
 * Effective number of independent opinions among a set of agents:
 *   N_eff = N² / Σ|r_ij|   (= N when uncorrelated, 1 when identical)
 */
function effectiveOpinions(ids) {
  const n = ids.length;
  if (!n) return 0;
  let total = 0;
  for (const a of ids) for (const b of ids) total += Math.abs(correlationMatrix[a]?.[b] ?? (a === b ? 1 : 0));
  return (n * n) / total;
}

const pairs = [];
for (let i = 0; i < VOTERS.length; i++) for (let j = i + 1; j < VOTERS.length; j++) {
  pairs.push({ a: VOTERS[i], b: VOTERS[j], r: correlationMatrix[VOTERS[i]][VOTERS[j]] });
}
pairs.sort((x, y) => Math.abs(y.r) - Math.abs(x.r));
console.log(`   ${VOTERS.length} voting agents behave like ${effectiveOpinions(VOTERS).toFixed(1)} independent opinions`);

/* ---------------- 2. Pattern detection rates ---------------- */
console.log('[calibrate] 2/4 pattern detection rates…');
const patternCounts = {};
for (const d of decisions) {
  const p = d.agentBreakdown.find((a) => a.agentId === 'Chart_Pattern_Agent')?.payload?.pattern ?? 'none';
  patternCounts[p] = (patternCounts[p] || 0) + 1;
}
const patternRates = Object.fromEntries(
  Object.entries(patternCounts).map(([k, v]) => [k, Number((v / decisions.length).toFixed(3))]),
);
for (const [k, v] of Object.entries(patternRates)) console.log(`   ${k.padEnd(26)} ${(v * 100).toFixed(0)}%`);

/* ---------------- 3. Strategy vs buy-and-hold ---------------- */
console.log('[calibrate] 3/4 pooled backtest…');
const bt = await pooledBacktest({ universe: SCREENER_UNIVERSE, exitPolicy: EXIT_POLICIES.FIXED_BARRIER });
for (const line of bt.config.assumptions) console.log(`   ${line}`);

// Variants, reported side by side rather than selected between. Histories are
// already cached in-process, so these cost computation only — and a cheaper
// bootstrap, since the interval is not the headline for a sensitivity row.
console.log('[calibrate] 3b/4 sensitivity variants…');
const VARIANTS = [
  { id: 'noRegimeFilter', label: 'No benchmark regime filter', opts: { requireBenchRegime: false } },
  { id: 'noCosts', label: 'Zero friction (what the old figures assumed)', opts: { costPct: 0, entryDelayDays: 0 } },
  { id: 'trailingExit', label: 'Trailing 30-week exit, no profit target', opts: { exitPolicy: EXIT_POLICIES.STAGE_TRAIL } },
  { id: 'shortTimeBarrier', label: '120-day time barrier', opts: { maxHoldingDays: 120 } },
  { id: 'spyBenchmark', label: 'Benchmarked against SPY instead of QQQ', opts: { benchmark: 'SPY' } },
];
const variants = {};
for (const v of VARIANTS) {
  const r = await pooledBacktest({ universe: SCREENER_UNIVERSE, bootstrapIterations: 500, ...v.opts });
  variants[v.id] = {
    label: v.label,
    trades: r.pooled.trades,
    winRatePct: r.pooled.winRatePct,
    meanExcessPerTradePct: r.pooled.meanExcessVsBuyHoldPct,
    medianHoldDays: r.pooled.holdingPeriod?.medianDays ?? null,
    stopSharePct: r.pooled.holdingPeriod?.byBarrier?.STOP?.sharePct ?? null,
    tickersBeatingBuyAndHold: r.versusBuyAndHold.tickersWhereStrategyWon,
  };
  console.log(`   ${v.label.padEnd(44)} ${String(r.pooled.trades).padStart(5)} trades, excess ${String(r.pooled.meanExcessVsBuyHoldPct).padStart(6)}%, beats ${r.versusBuyAndHold.tickersWhereStrategyWon}/${r.versusBuyAndHold.tickersCompared}`);
}

/* ---------------- 4. Drawdown comparison ---------------- */
console.log('[calibrate] 4/4 drawdown curves…');
function curveStats(rets) {
  let eq = 1, peak = 1, maxDD = 0;
  for (const r of rets) { eq *= 1 + r; peak = Math.max(peak, eq); maxDD = Math.max(maxDD, (peak - eq) / peak); }
  const years = rets.length / 252;
  const cagr = years > 0 ? (Math.pow(eq, 1 / years) - 1) * 100 : 0;
  return { cagrPct: cagr, maxDDPct: maxDD * 100, volPct: stdev(rets) * Math.sqrt(252) * 100 };
}
// The curve walker must carry the SAME assumptions as the pooled backtest —
// costs, next-open fills and the regime gate — or the headline CAGR and
// drawdown describe a different strategy from the one measured above. A
// divergence like that has bitten this file once already, with gap fills.
const benchBarsForCurve = await getFullHistory('QQQ');
const benchClosesForCurve = closes(benchBarsForCurve);
const benchMa200 = sma(benchClosesForCurve, 200);
const benchIdxByDate = new Map(benchBarsForCurve.map((b, i) => [b.date, i]));
const HALF = COSTS.roundTripPct / 200;

const curves = (await mapLimit(SCREENER_UNIVERSE, 5, async (ticker) => {
  const bars = await getFullHistory(ticker);
  if (bars.length < 600) return null;
  const px = closes(bars);
  const maSlow = sma(px, 200), maFast = sma(px, 50), a = atr(bars, BARRIERS.atrPeriod);
  const strat = [], bh = [];
  let inPos = false, stop = 0, pendingEntry = false;

  const regimeOk = (i) => {
    const bi = benchIdxByDate.get(bars[i].date);
    if (bi == null || benchMa200[bi] == null) return false;
    return benchClosesForCurve[bi] > benchMa200[bi];
  };

  for (let i = 260; i < bars.length; i++) {
    const r = px[i] / px[i - 1] - 1;
    bh.push(r);

    if (pendingEntry) {
      // Filled at today's open, paying half the round trip. The day's return is
      // measured from that fill, not from yesterday's close.
      pendingEntry = false;
      inPos = true;
      const fill = bars[i].open * (1 + HALF);
      stop = bars[i].open - BARRIERS.stopAtrMultiple * (a[i] || 0);
      strat.push(px[i] / fill - 1);
      continue;
    }

    if (inPos) {
      // Gap fill, same rule as the backtest: a bar opening below the stop blew
      // through it overnight, so the exit is at the open.
      if (bars[i].low <= stop) {
        inPos = false;
        strat.push((Math.min(bars[i].open, stop) * (1 - HALF)) / px[i - 1] - 1);
        continue;
      }
      strat.push(r);
      if (px[i] >= stop + (BARRIERS.profitAtrMultiple + BARRIERS.stopAtrMultiple) * (a[i] || 0)) {
        inPos = false;
      }
    } else {
      strat.push(0);
      // Signal on today's close arms a fill at tomorrow's open.
      if (maSlow[i] != null && maFast[i] != null && px[i] > maSlow[i] && maFast[i] > maSlow[i] && a[i] && regimeOk(i)) {
        pendingEntry = true;
      }
    }
  }
  return { strat: curveStats(strat), bh: curveStats(bh) };
})).filter(Boolean);
const med = (xs) => { const s = [...xs].sort((x, y) => x - y); return Number(s[Math.floor(s.length / 2)].toFixed(2)); };

const calibration = {
  generatedAt: new Date().toISOString(),
  horizon: BARRIERS.horizon,
  universeSize: SCREENER_UNIVERSE.length,
  decisionsSampled: decisions.length,

  agentRedundancy: {
    votingAgents: VOTERS,
    correlationMatrix,
    effectiveOpinionsAllVoters: Number(effectiveOpinions(VOTERS).toFixed(2)),
    mostRedundantPairs: pairs.slice(0, 5).map((p) => ({ a: p.a, b: p.b, r: p.r })),
  },

  patternDetectionRates: patternRates,

  strategyValidation: {
    method: 'Pooled cross-sectional backtest, fixed triple barrier, buy-and-hold benchmark, bootstrap by ticker',
    period: bt.period,
    trades: bt.pooled.trades,
    winRatePct: bt.pooled.winRatePct,
    meanExcessPerTradePct: bt.pooled.meanExcessVsBuyHoldPct,
    bootstrapCi95: bt.bootstrap ? [bt.bootstrap.ci95Low, bt.bootstrap.ci95High] : null,
    perTradeEdgeSignificant: Boolean(bt.bootstrap?.excludesZero),
    tickersBeatingBuyAndHold: bt.versusBuyAndHold.tickersWhereStrategyWon,
    tickersCompared: bt.versusBuyAndHold.tickersCompared,
    medianStrategyTotalPct: bt.versusBuyAndHold.medianStrategyPct,
    medianBuyHoldTotalPct: bt.versusBuyAndHold.medianBuyHoldPct,
    holdingPeriod: bt.pooled.holdingPeriod,
    // The three assumptions that silently change every figure in this block.
    assumptions: bt.config.assumptions,
    roundTripCostPct: bt.config.roundTripCostPct,
    entryDelayDays: bt.config.entryDelayDays,
    requireBenchRegime: bt.config.requireBenchRegime,
    benchmark: bt.config.benchmark,
    // Reported, not chosen between: picking the best row here would be the
    // same data snooping the exit-policy sweep was flagged for.
    sensitivity: variants,
    medianCagr: { strategy: med(curves.map((c) => c.strat.cagrPct)), buyHold: med(curves.map((c) => c.bh.cagrPct)) },
    medianMaxDrawdown: { strategy: med(curves.map((c) => c.strat.maxDDPct)), buyHold: med(curves.map((c) => c.bh.maxDDPct)) },
    namesWithShallowerDrawdown: curves.filter((c) => c.strat.maxDDPct < c.bh.maxDDPct).length,
    namesWithHigherCagr: curves.filter((c) => c.strat.cagrPct > c.bh.cagrPct).length,
    survivorshipBias: 'The universe is today\'s large caps, which by construction survived. Buy-and-hold is flattered; the comparison is directional, not precise.',
  },
};

fs.writeFileSync(OUT, JSON.stringify(calibration, null, 2) + '\n');
console.log(`\n[calibrate] written to ${path.relative(process.cwd(), OUT)}`);
console.log(`   per-trade edge significant: ${calibration.strategyValidation.perTradeEdgeSignificant}`);
console.log(`   beats buy-and-hold on ${calibration.strategyValidation.tickersBeatingBuyAndHold}/${calibration.strategyValidation.tickersCompared} names`);
const hp = calibration.strategyValidation.holdingPeriod;
if (hp) {
  console.log(`   hold: median ${hp.medianDays}d, 90th pct ${hp.p90Days}d, ceiling ${hp.maxHoldingDays}d`);
  for (const [k, v] of Object.entries(hp.byBarrier)) {
    if (v.count) console.log(`     ${k.padEnd(11)} ${String(v.sharePct).padStart(5)}% of exits, median ${v.medianDays}d`);
  }
}
console.log(`   median CAGR ${calibration.strategyValidation.medianCagr.strategy}% vs ${calibration.strategyValidation.medianCagr.buyHold}% | max DD ${calibration.strategyValidation.medianMaxDrawdown.strategy}% vs ${calibration.strategyValidation.medianMaxDrawdown.buyHold}%`);
process.exit(0);
