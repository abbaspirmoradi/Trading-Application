import test from 'node:test';
import assert from 'node:assert/strict';

import { computeKellySize } from '../engine/KellyEngine.js';
import { evaluateVetoes } from '../engine/VetoEngine.js';
import { buildBarriers } from '../agents/RiskAgents.js';
import { runAnalysis } from '../engine/ManagerOrchestrator.js';
import { buildMarketContext } from '../data/marketDataService.js';
import { AGENT_IDS } from '../agents/index.js';
import { fracDiff, adfTest } from '../lib/indicators.js';
import { BARRIERS } from '../config/constants.js';
import { seededRandom, adfPValue } from '../lib/stats.js';

const agent = (agentId, cluster, payload, score = 0) => ({
  agentId, cluster, status: 'COMPLETE', score, confidence: 0.8, signal: 'NEUTRAL', payload, reasoning: [], metrics: {},
});

const OK_BARRIERS = { riskRewardRatio: 3.0, riskPerShare: 2, stopLoss: 98, profitTarget: 106 };

test('Kelly: f* = (p(b+1)-1)/b', () => {
  const r = computeKellySize({
    winProbability: 0.6, payoffRatio: 2, equity: 100000, price: 100,
    riskPerShare: 5, maxRiskDollar: 1000, maxPositionDollar: 5000,
  });
  assert.equal(r.fullKelly, 0.4); // (0.6*3-1)/2 = 0.4
  assert.equal(r.fractionalKelly, 0.1); // quarter-Kelly
});

test('Kelly: a negative edge sizes to zero', () => {
  const r = computeKellySize({
    winProbability: 0.25, payoffRatio: 1.5, equity: 100000, price: 100,
    riskPerShare: 5, maxRiskDollar: 1000, maxPositionDollar: 5000,
  });
  assert.ok(r.fullKelly < 0);
  assert.equal(r.suggestedShares, 0);
});

test('Kelly: the per-trade risk limit binds before Kelly when the stop is wide', () => {
  const r = computeKellySize({
    winProbability: 0.9, payoffRatio: 5, equity: 100000, price: 100,
    riskPerShare: 40, maxRiskDollar: 1000, maxPositionDollar: 5000,
  });
  assert.equal(r.suggestedShares, 25); // 1000 / 40
  assert.match(r.bindingConstraint, /risk limit/);
});

test('Kelly: position value never exceeds the 5% hard cap', () => {
  const r = computeKellySize({
    winProbability: 0.95, payoffRatio: 10, equity: 100000, price: 100,
    riskPerShare: 0.5, maxRiskDollar: 5000, maxPositionDollar: 5000,
  });
  assert.ok(r.allocationDollar <= 5000);
});

test('Veto: Stage 4 blocks a long no matter how bullish everything else is', () => {
  const results = [
    agent('Weinstein_Stage_Agent', 'TECHNICAL', { stage: 4 }, -90),
    agent('Chart_Pattern_Agent', 'TECHNICAL', {}, 95),
    agent('Relative_Strength_Agent', 'TECHNICAL', {}, 95),
  ];
  const v = evaluateVetoes(results, 1, OK_BARRIERS);
  assert.ok(v.blocked);
  assert.equal(v.sizeMultiplier, 0);
  assert.ok(v.vetoes.some((x) => x.code === 'STAGE_4_VETO'));
});

test('Veto: Stage 4 does NOT block a short', () => {
  const results = [agent('Weinstein_Stage_Agent', 'TECHNICAL', { stage: 4 }, -90)];
  const v = evaluateVetoes(results, -1, OK_BARRIERS);
  assert.equal(v.blocked, false);
});

test('Veto: Stage 2 blocks shorting a confirmed advance', () => {
  const results = [agent('Weinstein_Stage_Agent', 'TECHNICAL', { stage: 2 }, 80)];
  const v = evaluateVetoes(results, -1, OK_BARRIERS);
  assert.ok(v.vetoes.some((x) => x.code === 'STAGE_2_SHORT_VETO'));
  assert.ok(v.blocked);
});

test('Veto: an unconfirmed breakout halves the size rather than blocking', () => {
  const results = [
    agent('Volume_OrderFlow_Agent', 'TECHNICAL', { hasBreakout: true, volumeConfirmed: false, volumeRatio: 0.9 }, -20),
  ];
  const v = evaluateVetoes(results, 1, OK_BARRIERS);
  assert.equal(v.blocked, false);
  assert.equal(v.sizeMultiplier, 0.5);
});

test('Veto: portfolio heat breach blocks all new risk', () => {
  const results = [
    agent('Portfolio_Risk_Agent', 'RISK', { heatBreach: true, correlationBreach: false, portfolioHeatPct: 7.2, maxCorrelation: 0.2 }, -80),
  ];
  const v = evaluateVetoes(results, 1, OK_BARRIERS);
  assert.ok(v.blocked);
  assert.ok(v.vetoes.some((x) => x.code === 'PORTFOLIO_HEAT_BREACH'));
});

test('Veto: correlation above 0.70 blocks a duplicated risk factor', () => {
  const results = [
    agent('Portfolio_Risk_Agent', 'RISK', { heatBreach: false, correlationBreach: true, portfolioHeatPct: 1, maxCorrelation: 0.82 }, -60),
  ];
  const v = evaluateVetoes(results, 1, OK_BARRIERS);
  assert.ok(v.blocked);
});

test('Veto: reward:risk below 1:1 blocks the entry', () => {
  const v = evaluateVetoes([], 1, { riskRewardRatio: 0.8 });
  assert.ok(v.blocked);
  assert.ok(v.vetoes.some((x) => x.code === 'REWARD_RISK_FLOOR'));
});

test('Veto: downgrade multipliers compound', () => {
  const results = [
    agent('Volume_OrderFlow_Agent', 'TECHNICAL', { hasBreakout: true, volumeConfirmed: false, volumeRatio: 0.9 }),
    agent('Intermarket_Macro_Agent', 'MACRO', { threatRadar: true }),
  ];
  const v = evaluateVetoes(results, 1, OK_BARRIERS);
  assert.equal(v.sizeMultiplier, 0.25); // 0.5 * 0.5
});

test('Barriers: a long stop sits below entry and the target above, with R:R > 0', () => {
  const b = buildBarriers({ price: 100, atrNow: 2, ma30w: 95, swingLow: 96, swingHigh: 104, direction: 'LONG' });
  assert.ok(b.stopLoss < 100);
  assert.ok(b.profitTarget > 100);
  assert.ok(b.riskRewardRatio > 0);
});

test('Barriers: a short mirrors the long geometry', () => {
  const b = buildBarriers({ price: 100, atrNow: 2, ma30w: 105, swingLow: 96, swingHigh: 104, direction: 'SHORT' });
  assert.ok(b.stopLoss > 100);
  assert.ok(b.profitTarget < 100);
});

test('Barriers: structure is preferred over the ATR stop when it is close enough', () => {
  // Derived from the ACTIVE horizon profile rather than hardcoded, so the test
  // asserts the rule (prefer viable structure) instead of numbers that only
  // hold for one holding period.
  const atrNow = 2;
  const minDistance = BARRIERS.minStopAtrMultiple * atrNow;
  const atrDistance = BARRIERS.stopAtrMultiple * atrNow;
  const wanted = (minDistance + atrDistance) / 2; // comfortably inside both bounds
  const swingLow = (100 - wanted) / 0.985;        // undo the buffer buildBarriers applies

  const b = buildBarriers({ price: 100, atrNow, ma30w: 60, swingLow, swingHigh: 104, direction: 'LONG' });
  assert.match(b.stopBasis, /reaction low/, `stop basis was "${b.stopBasis}" at horizon ${BARRIERS.horizon}`);
});

test('Barriers: the position horizon rejects a stop that a swing horizon would accept', () => {
  // A stop 3.5% away is reasonable over weeks and pure noise over years.
  const b = buildBarriers({ price: 100, atrNow: 2, ma30w: 90, swingLow: 98, swingHigh: 104, direction: 'LONG' });
  const distance = 100 - b.stopLoss;
  assert.ok(
    distance >= BARRIERS.minStopAtrMultiple * 2,
    `stop sat ${distance.toFixed(2)} away, inside the ${(BARRIERS.minStopAtrMultiple * 2).toFixed(2)} noise floor for ${BARRIERS.horizon}`,
  );
});

test('Barriers: absurdly distant structure falls back to the volatility stop', () => {
  const b = buildBarriers({ price: 100, atrNow: 2, ma30w: 40, swingLow: 45, swingHigh: 104, direction: 'LONG' });
  assert.match(b.stopBasis, /ATR/);
});

test('Quorum: fewer than three active agents produces no decision', async () => {
  const ctx = await buildMarketContext('AAPL');
  const d = await runAnalysis({
    ticker: 'AAPL', activeAgentIds: ['Weinstein_Stage_Agent'], marketContext: ctx,
    portfolio: { equity: 100000, cash: 100000, positions: [] },
  });
  assert.equal(d.finalAction, 'HOLD');
  assert.equal(d.blocked, true);
  assert.match(d.blockReason, /Quorum not met/);
});

test('Orchestrator: only the selected agents run', async () => {
  const ctx = await buildMarketContext('AAPL');
  const ids = ['Weinstein_Stage_Agent', 'Chart_Pattern_Agent', 'Portfolio_Risk_Agent'];
  const d = await runAnalysis({
    ticker: 'AAPL', activeAgentIds: ids, marketContext: ctx,
    portfolio: { equity: 100000, cash: 100000, positions: [] },
  });
  assert.equal(d.agentBreakdown.length, 3);
  assert.deepEqual(d.agentBreakdown.map((a) => a.agentId).sort(), [...ids].sort());
});

test('Orchestrator: every agent completes on a full run and risk never votes', async () => {
  const ctx = await buildMarketContext('NVDA');
  const d = await runAnalysis({
    ticker: 'NVDA', activeAgentIds: AGENT_IDS, marketContext: ctx,
    portfolio: { equity: 250000, cash: 250000, positions: [] },
  });
  assert.equal(d.agentBreakdown.length, 8);
  assert.equal(d.agentBreakdown.filter((a) => a.status === 'ERROR').length, 0);
  const risk = d.consensus.contributions.find((c) => c.agentId === 'Portfolio_Risk_Agent');
  assert.equal(risk.directionalVote, false);
  assert.equal(risk.effectiveWeight, 0);
});

test('Orchestrator: risk limits are respected in the final sizing', async () => {
  const ctx = await buildMarketContext('NVDA');
  const equity = 250000;
  const d = await runAnalysis({
    ticker: 'NVDA', activeAgentIds: AGENT_IDS, marketContext: ctx,
    portfolio: { equity, cash: equity, positions: [] },
  });
  assert.ok(d.positionSizing.portfolioPercent <= 5.0001, 'never exceeds the 5% position cap');
  assert.ok(d.positionSizing.actualRiskPercent <= 1.0001, 'never risks more than 1% of equity');
});

test('Fractional differentiation: stationarity increases monotonically with d', () => {
  const rnd = seededRandom(42);
  let p = 100;
  const walk = [];
  for (let i = 0; i < 600; i++) { p += (rnd() - 0.5) * 2; walk.push(p); }

  const pLow = adfPValue(adfTest(fracDiff(walk, 0.1).series, 1).tStat);
  const pHigh = adfPValue(adfTest(fracDiff(walk, 0.9).series, 1).tStat);
  assert.ok(pHigh < pLow, 'higher d must be more stationary');
  assert.ok(adfPValue(adfTest(walk, 1).tStat) > 0.10, 'a raw random walk is not stationary');
});

test('Veto: an existing holding is an add, not a correlation breach', () => {
  const results = [
    agent('Portfolio_Risk_Agent', 'RISK', {
      heatBreach: false, correlationBreach: false, positionCapExhausted: false,
      portfolioHeatPct: 1, maxCorrelation: 0.2,
    }),
  ];
  const v = evaluateVetoes(results, 1, OK_BARRIERS);
  assert.equal(v.blocked, false, 'adding to a winner must not be blocked as a correlated duplicate');
});

test('Veto: an exhausted position cap blocks further adds', () => {
  const results = [
    agent('Portfolio_Risk_Agent', 'RISK', {
      heatBreach: false, correlationBreach: false, positionCapExhausted: true,
      portfolioHeatPct: 1, maxCorrelation: 0.2,
    }),
  ];
  const v = evaluateVetoes(results, 1, OK_BARRIERS);
  assert.ok(v.blocked);
  assert.ok(v.vetoes.some((x) => x.code === 'POSITION_CAP_REACHED'));
});

test('Risk agent: self-correlation is excluded, and the cap accounts for the existing holding', async () => {
  const ctx = await buildMarketContext('NVDA');
  const { PortfolioRiskAgent } = await import('../agents/RiskAgents.js');
  const equity = 250000;
  ctx.portfolio = {
    equity,
    cash: equity,
    positions: [{ ticker: 'NVDA', side: 'LONG', shares: 100, entryPrice: 30, currentPrice: 36, stopPrice: 28 }],
  };
  const r = await new PortfolioRiskAgent().run(ctx);
  assert.equal(r.payload.correlationBreach, false, 'holding the same ticker must not trip the correlation veto');
  assert.equal(r.payload.maxCorrelation, 0, 'self-correlation is excluded from the maximum');
  // 5% of 250k = 12,500 ceiling, minus the 3,600 already held.
  assert.ok(Math.abs(r.payload.maxPositionDollar - (12500 - 3600)) < 1, `headroom was ${r.payload.maxPositionDollar}`);
});

test('Synthetic data: every window reports the same current price', async () => {
  const { generateBars } = await import('../data/syntheticMarket.js');
  const prices = [120, 260, 400, 750].map((d) => generateBars('NVDA', d).at(-1).close);
  assert.equal(new Set(prices).size, 1, `quote strip and analysis must agree: got ${prices.join(', ')}`);
});

test('Synthetic data: a window is a strict suffix of the longer series', async () => {
  const { generateBars } = await import('../data/syntheticMarket.js');
  const long = generateBars('AAPL', 400);
  const short = generateBars('AAPL', 120);
  assert.deepEqual(short, long.slice(-120));
});

test('Barriers: a stop is never placed inside the daily noise band', () => {
  // Structure sits only 0.2 ATR away — too tight to survive an ordinary session.
  const b = buildBarriers({ price: 100, atrNow: 5, ma30w: 80, swingLow: 99.8, swingHigh: 104, direction: 'LONG' });
  const distance = 100 - b.stopLoss;
  assert.ok(distance >= 5 * 0.8, `stop was only ${distance.toFixed(2)} away against an ATR of 5`);
  assert.ok(b.riskRewardRatio <= 6, `reward:risk of ${b.riskRewardRatio} implies an unrealistically tight stop`);
});

test('Advisor: a breached stop is the top-priority alert', async () => {
  const { advisePortfolio } = await import('../engine/PortfolioAdvisor.js');
  const { getQuote } = await import('../data/marketDataService.js');
  const q = await getQuote('NVDA');
  const portfolio = {
    equity: 250000, cash: 200000, peakEquity: 250000,
    positions: [{
      _id: 'x', ticker: 'NVDA', side: 'LONG', shares: 100,
      entryPrice: q.price * 1.5, stopPrice: q.price * 1.2, openedAt: '2026-01-01',
    }],
  };
  const r = await advisePortfolio({ portfolio });
  assert.equal(r.alerts[0].severity, 'CRITICAL');
  assert.equal(r.alerts[0].code, 'STOP_BREACHED');
  assert.equal(r.holdings[0].verdict, 'EXIT');
});

test('Screener: no pick may carry a blocking veto', async () => {
  const { screenUniverse } = await import('../engine/Screener.js');
  const r = await screenUniverse({
    universe: ['AAPL', 'NVDA', 'TSLA', 'MSFT', 'AMD', 'META'],
    portfolio: { equity: 100000, cash: 100000, positions: [] },
    force: true,
  });
  for (const p of r.picks) {
    assert.equal(p.blocked, false, `${p.ticker} was recommended despite a blocking veto`);
    assert.ok(p.suggestedShares > 0, `${p.ticker} was recommended with zero size`);
    assert.notEqual(p.stage, 4, `${p.ticker} was recommended while in a Stage 4 decline`);
  }
});

test('Execution plan: the profit target always sits beyond the entry price', async () => {
  const { runAnalysis } = await import('../engine/ManagerOrchestrator.js');
  const { buildMarketContext } = await import('../data/marketDataService.js');
  const { SCREENER_UNIVERSE } = await import('../config/constants.js');

  for (const ticker of SCREENER_UNIVERSE.slice(0, 12)) {
    const ctx = await buildMarketContext(ticker);
    const d = await runAnalysis({
      ticker, activeAgentIds: AGENT_IDS, marketContext: ctx,
      portfolio: { equity: 100000, cash: 100000, positions: [] },
    });
    const p = d.executionPlan;
    if (p.orderType === 'WATCH') {
      // The entry is out of reach, so there are no live levels — only projected
      // ones, anchored at the trigger rather than at spot.
      assert.equal(p.stopLoss, null, `${ticker}: a WATCH item exposed a live stop`);
      assert.ok(p.projected, `${ticker}: a WATCH item should still project its levels`);
      assert.ok(p.projected.profitTarget > p.projected.ifTriggeredAt, `${ticker}: projected target is not beyond the trigger`);
      assert.ok(p.projected.stopLoss < p.projected.ifTriggeredAt, `${ticker}: projected stop is not below the trigger`);
      continue;
    }
    if (p.orderType === 'NONE') continue; // HOLD: reference levels at spot are fine
    // Direction-aware: a short's target sits below its entry and its stop above.
    const isLong = p.side === 'BUY';
    if (isLong) {
      assert.ok(p.profitTarget > p.triggerPrice, `${ticker}: long target ${p.profitTarget} is not above entry ${p.triggerPrice}`);
      assert.ok(p.stopLoss < p.triggerPrice, `${ticker}: long stop ${p.stopLoss} is not below entry ${p.triggerPrice}`);
    } else {
      assert.ok(p.profitTarget < p.triggerPrice, `${ticker}: short target ${p.profitTarget} is not below entry ${p.triggerPrice}`);
      assert.ok(p.stopLoss > p.triggerPrice, `${ticker}: short stop ${p.stopLoss} is not above entry ${p.triggerPrice}`);
    }
    assert.ok(p.distanceToTriggerPct <= 8.01, `${ticker}: entry is ${p.distanceToTriggerPct}% from spot`);
  }
});

test('Macro: the generated snapshot is schema-compatible with the live one', async () => {
  const { generateMacro } = await import('../data/syntheticMarket.js');
  const m = generateMacro();
  // Every field the Intermarket agent reads must exist on both sources,
  // otherwise a fallback silently produces NaN scores.
  const required = [
    'vix', 'vxn', 'tnx', 'tnxChange20d', 'bill3m', 'yieldCurve3m10s',
    'dxy', 'dxyChange20d', 'oil', 'gold', 'creditStressProxy',
    'advanceDeclineSlope', 'newHighsMinusLows', 'percentAboveMa50',
  ];
  for (const k of required) {
    assert.ok(k in m, `generated macro is missing "${k}"`);
    assert.ok(Number.isFinite(m[k]), `generated macro "${k}" is not finite: ${m[k]}`);
  }
});

test('Macro: the Intermarket agent scores finitely on a generated snapshot', async () => {
  const { IntermarketMacroAgent } = await import('../agents/MacroSentimentAgents.js');
  const ctx = await buildMarketContext('AAPL');
  const r = await new IntermarketMacroAgent().run(ctx);
  assert.equal(r.status, 'COMPLETE', r.error);
  assert.ok(Number.isFinite(r.score), `score was ${r.score}`);
  assert.ok(['RISK_ON', 'RISK_OFF', 'NEUTRAL'].includes(r.payload.regime));
  assert.ok(r.reasoning.every((line) => !/NaN|undefined/.test(line)), `reasoning contains a bad value: ${r.reasoning.join(' | ')}`);
});

test('Caveats: effective opinions collapse to 1 for identical agents and N for independent ones', async () => {
  const { effectiveOpinions } = await import('../engine/Caveats.js');
  const identical = { agentRedundancy: { correlationMatrix: { A: { A: 1, B: 1, C: 1 }, B: { A: 1, B: 1, C: 1 }, C: { A: 1, B: 1, C: 1 } } } };
  const independent = { agentRedundancy: { correlationMatrix: { A: { A: 1, B: 0, C: 0 }, B: { A: 0, B: 1, C: 0 }, C: { A: 0, B: 0, C: 1 } } } };
  assert.equal(effectiveOpinions(['A', 'B', 'C'], identical), 1);
  assert.equal(effectiveOpinions(['A', 'B', 'C'], independent), 3);
});

test('Caveats: a meta-model with no out-of-sample skill produces a HIGH probability caveat', async () => {
  const { buildCaveats } = await import('../engine/Caveats.js');
  const meta = {
    method: 'BASE_RATE_AFTER_FAILED_VALIDATION',
    fittedProbability: 0.72, probability: 0.53, baseRate: 0.53,
    trainingSamples: 4000, effectiveSamples: 60, horizonDays: 252,
    validation: { verdict: 'NO_SKILL', summary: 'Does NOT beat the baseline.' },
  };
  const caveats = buildCaveats({ meta, consensus: {}, agentResults: [], dataSources: {}, direction: 1 });
  const c = caveats.find((x) => x.code === 'META_MODEL_NO_SKILL');
  assert.ok(c, 'no-skill caveat missing');
  assert.equal(c.severity, 'HIGH');
  assert.equal(c.appliesTo, 'probability');
  assert.match(c.detail, /72%/, 'should disclose the discarded fitted value');
});

test('Caveats: an over-firing pattern is flagged as uninformative', async () => {
  const { buildCaveats } = await import('../engine/Caveats.js');
  const agentResults = [{ agentId: 'Chart_Pattern_Agent', status: 'COMPLETE', cluster: 'TECHNICAL', payload: { pattern: 'Double Bottom' } }];
  const caveats = buildCaveats({ meta: null, consensus: {}, agentResults, dataSources: {}, direction: 1 });
  const c = caveats.find((x) => x.code === 'PATTERN_DETECTION_RATE');
  // Only asserts when calibration exists (it is committed, so it should).
  if (c) {
    assert.ok(c.severity === 'HIGH' || c.severity === 'MEDIUM', `Double Bottom at its measured rate should not be LOW, got ${c.severity}`);
  }
});

test('Caveats: agents reading generated data are named on the composite', async () => {
  const { buildCaveats } = await import('../engine/Caveats.js');
  const agentResults = [
    { agentId: 'Intermarket_Macro_Agent', agentName: 'Intermarket & Macro Regime', status: 'COMPLETE', cluster: 'MACRO', payload: {} },
    { agentId: 'Weinstein_Stage_Agent', agentName: 'Weinstein Stage', status: 'COMPLETE', cluster: 'TECHNICAL', payload: {} },
  ];
  // Under the synthetic provider the macro feed is generated; the caveat must name it.
  const caveats = buildCaveats({ meta: null, consensus: {}, agentResults, dataSources: { macro: 'MODELLED' }, direction: 1 });
  const c = caveats.find((x) => x.code === 'MODELLED_INPUTS');
  assert.ok(c);
  assert.match(c.title, /1 contributing agent/);
  assert.match(c.detail, /Intermarket/);
  assert.doesNotMatch(c.detail, /Weinstein/);
});

test('Meta-model: effective samples are far fewer than training labels at a long horizon', async () => {
  const { metaLabel } = await import('../engine/MetaLabeler.js');
  const ctx = await buildMarketContext('AAPL');
  const m = await metaLabel(ctx, 1);
  assert.ok(m.effectiveSamples < m.trainingSamples / 5,
    `overlapping ${m.horizonDays}-day labels should shrink ${m.trainingSamples} to well under a fifth, got ${m.effectiveSamples}`);
});

test('Meta-model: the shown probability never strays further from the base rate than the fitted one', async () => {
  const { metaLabel } = await import('../engine/MetaLabeler.js');
  for (const t of ['AAPL', 'NVDA', 'MSFT']) {
    const ctx = await buildMarketContext(t);
    const m = await metaLabel(ctx, 1);
    if (m.fittedProbability == null) continue;
    const fittedDist = Math.abs(m.fittedProbability - m.baseRate);
    const shownDist = Math.abs(m.probability - m.baseRate);
    assert.ok(shownDist <= fittedDist + 1e-9, `${t}: shrinkage moved the probability AWAY from the base rate`);
    if (m.validation.verdict === 'NO_SKILL') {
      assert.ok(Math.abs(m.probability - m.baseRate) < 1e-6, `${t}: NO_SKILL must show exactly the base rate`);
    }
  }
});

/* ------------------------- paper trading ------------------------- */

const bar = (date, high, low, close = (high + low) / 2) => ({ date, open: close, high, low, close, volume: 1e6 });

test('Paper: a resting order fills only when price trades through the trigger', async () => {
  const { advance } = await import('../engine/PaperTrading.js');
  const trade = { status: 'PENDING', pickedAt: '2026-01-01', triggerPrice: 100, stopPrice: 90, profitTarget: 120 };

  // Five sessions that never reach 100 -> still resting, nothing changes.
  const below = [1, 2, 3, 4, 5].map((d) => bar(`2026-01-0${d + 1}`, 99, 95));
  assert.equal(advance(trade, below), null, 'order filled without the trigger being touched');

  // A session that trades through it -> filled at the trigger.
  const touched = [...below, bar('2026-01-07', 101, 98)];
  const p = advance(trade, touched);
  assert.equal(p.status, 'OPEN');
  assert.equal(p.entryPrice, 100);
  assert.equal(p.entryDate, '2026-01-07');
});

test('Paper: a bar spanning both barriers is scored as the stop', async () => {
  const { advance } = await import('../engine/PaperTrading.js');
  const trade = { status: 'OPEN', pickedAt: '2026-01-01', entryDate: '2026-01-02', entryPrice: 100, triggerPrice: 100, stopPrice: 90, profitTarget: 120 };
  const p = advance(trade, [bar('2026-01-02', 100, 100), bar('2026-01-03', 125, 85)]);
  assert.equal(p.barrierHit, 'STOP', 'optimistic tie-breaking would flatter the ledger');
  assert.equal(p.exitPrice, 90);
  assert.equal(p.returnPct, -10);
  assert.equal(p.rMultiple, -1);
});

test('Paper: target exit computes return and R correctly', async () => {
  const { advance } = await import('../engine/PaperTrading.js');
  const trade = { status: 'OPEN', pickedAt: '2026-01-01', entryDate: '2026-01-02', entryPrice: 100, triggerPrice: 100, stopPrice: 90, profitTarget: 120 };
  const p = advance(trade, [bar('2026-01-02', 100, 100), bar('2026-01-03', 121, 110)]);
  assert.equal(p.barrierHit, 'TARGET');
  assert.equal(p.returnPct, 20);
  assert.equal(p.rMultiple, 2); // 20 gain over 10 risk
});

test('Paper: an order that never triggers expires UNFILLED, not break-even', async () => {
  const { advance, PENDING_EXPIRY_DAYS } = await import('../engine/PaperTrading.js');
  const trade = { status: 'PENDING', pickedAt: '2026-01-01', triggerPrice: 100, stopPrice: 90, profitTarget: 120 };
  const bars = Array.from({ length: PENDING_EXPIRY_DAYS }, (_, i) => bar(`2026-02-${String(i + 1).padStart(2, '0')}`, 99, 95));
  const p = advance(trade, bars);
  assert.equal(p.status, 'CLOSED');
  assert.equal(p.barrierHit, 'UNFILLED');
});

test('Paper: an open position hits the time barrier at the configured horizon', async () => {
  const { advance } = await import('../engine/PaperTrading.js');
  const trade = { status: 'OPEN', pickedAt: '2026-01-01', entryDate: '2026-01-02', entryPrice: 100, triggerPrice: 100, stopPrice: 90, profitTarget: 1000 };
  // Enough quiet sessions to run out the clock without touching either barrier.
  const bars = [bar('2026-01-02', 100, 100)];
  for (let i = 0; i < BARRIERS.maxHoldingDays + 5; i++) {
    bars.push({ ...bar(`d${String(i).padStart(5, '0')}`, 105, 95, 102), date: `2027-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}-${i}` });
  }
  const p = advance(trade, bars);
  assert.equal(p.barrierHit, 'TIME');
  assert.equal(p.returnPct, 2);
});

test('Paper: unfilled orders are excluded from the win rate', async () => {
  const { summarise } = await import('../engine/PaperTrading.js');
  const s = summarise([
    { status: 'CLOSED', barrierHit: 'TARGET', returnPct: 10, rMultiple: 2 },
    { status: 'CLOSED', barrierHit: 'STOP', returnPct: -5, rMultiple: -1 },
    { status: 'CLOSED', barrierHit: 'UNFILLED', returnPct: 0, rMultiple: 0 },
    { status: 'PENDING' },
  ]);
  assert.equal(s.filled, 2);
  assert.equal(s.unfilled, 1);
  assert.equal(s.winRatePct, 50, 'an unfilled order must not count as a trade');
  assert.equal(s.pending, 1);
  assert.match(s.verdict, /Too few resolved trades/);
});

test('Paper: back-dated trades resolve against real history', async () => {
  // Proves the whole pipeline without waiting months: place an order as of a
  // year ago at levels drawn from the bar that existed then, and let the
  // resolver walk real bars forward.
  const { advance } = await import('../engine/PaperTrading.js');
  const { getBars } = await import('../data/marketDataService.js');
  const bars = await getBars('AAPL');
  const i = bars.length - 300;
  const ref = bars[i];

  const trade = {
    status: 'PENDING',
    pickedAt: ref.date,
    triggerPrice: Number((ref.close * 1.02).toFixed(2)),
    stopPrice: Number((ref.close * 0.90).toFixed(2)),
    profitTarget: Number((ref.close * 1.30).toFixed(2)),
  };

  const p = advance(trade, bars);
  assert.ok(p, 'a year-old order should have resolved one way or another');
  assert.ok(['OPEN', 'CLOSED'].includes(p.status));
  if (p.status === 'CLOSED' && p.barrierHit !== 'UNFILLED') {
    assert.ok(p.exitDate > trade.pickedAt, 'exit must come after the pick');
    const expected = ((p.exitPrice - trade.triggerPrice) / trade.triggerPrice) * 100;
    assert.ok(Math.abs(p.returnPct - expected) < 0.01, `return ${p.returnPct} does not match the fill arithmetic`);
  }
});

test('Paper: a gap through the stop fills at the open, not the stop', async () => {
  const { advance } = await import('../engine/PaperTrading.js');
  const trade = { status: 'OPEN', pickedAt: '2026-01-01', entryDate: '2026-01-02', entryPrice: 100, triggerPrice: 100, stopPrice: 90, profitTarget: 130 };
  // Opens at 82 — straight through the 90 stop overnight.
  const p = advance(trade, [bar('2026-01-02', 100, 100), { date: '2026-01-03', open: 82, high: 84, low: 80, close: 83, volume: 1e6 }]);
  assert.equal(p.barrierHit, 'STOP');
  assert.equal(p.exitPrice, 82, 'a gapped stop must fill at the open, not the stop price');
  assert.equal(p.returnPct, -18, 'the real loss is 18%, not the 10% the stop implies');
});

test('Paper: a gap through the target fills at the open too', async () => {
  const { advance } = await import('../engine/PaperTrading.js');
  const trade = { status: 'OPEN', pickedAt: '2026-01-01', entryDate: '2026-01-02', entryPrice: 100, triggerPrice: 100, stopPrice: 90, profitTarget: 120 };
  const p = advance(trade, [bar('2026-01-02', 100, 100), { date: '2026-01-03', open: 128, high: 130, low: 126, close: 129, volume: 1e6 }]);
  assert.equal(p.barrierHit, 'TARGET');
  assert.equal(p.exitPrice, 128, 'a favourable gap should be modelled as well, not truncated to the target');
});

test('Paper: a stop touched intraday without a gap still fills at the stop', async () => {
  const { advance } = await import('../engine/PaperTrading.js');
  const trade = { status: 'OPEN', pickedAt: '2026-01-01', entryDate: '2026-01-02', entryPrice: 100, triggerPrice: 100, stopPrice: 90, profitTarget: 130 };
  const p = advance(trade, [bar('2026-01-02', 100, 100), { date: '2026-01-03', open: 99, high: 100, low: 88, close: 95, volume: 1e6 }]);
  assert.equal(p.exitPrice, 90, 'no gap, so the stop should fill at the stop');
});

/* --------------------- pick snapshots, churn, hold -------------------- */

const pickRow = (ticker, rank, score, components = {}) => ({
  ticker, rankScore: score, rankComponents: { consensus: 20, probability: 10, ...components },
  finalAction: 'BUY', compositeScore: 50, probabilityOfProfit: 0.55, stage: 2, rsRating: 80,
  price: 100, blocked: false,
});

const screenOf = (picks, watchlist = [], avoid = []) => ({
  generatedAt: '2026-12-31T00:00:00.000Z',
  universeSize: 52, analysed: 52, marketBreadth: { tone: 'MIXED' },
  picks, watchlist, avoid,
});

test('Churn: the first run reports no comparison, not zero change', async () => {
  const { buildSnapshot, diffSnapshots } = await import('../engine/PickChurn.js');
  const snap = buildSnapshot('u1', screenOf([pickRow('AAPL', 1, 70)]));
  const churn = diffSnapshots(null, snap);
  assert.equal(churn.firstRun, true);
  assert.equal(churn.churnPct, null, 'no previous run means churn is unknown, not 0%');
  assert.equal(churn.entered.length, 0);
});

test('Churn: ranks the entered, dropped and moved names with a reason', async () => {
  const { buildSnapshot, diffSnapshots } = await import('../engine/PickChurn.js');

  const prev = buildSnapshot('u1', screenOf([
    pickRow('AAPL', 1, 70, { probability: 10 }),
    pickRow('MSFT', 2, 65),
    pickRow('COST', 3, 60),
  ]));
  // AAPL slips to 2, NVDA arrives at 1, COST drops out into Stage 3.
  const curr = buildSnapshot('u1', screenOf([
    pickRow('NVDA', 1, 80),
    pickRow('AAPL', 2, 68, { probability: 22 }),
    pickRow('MSFT', 3, 64),
  ], [{ ...pickRow('COST', null, 40), stage: 3, heldBackBy: 'STAGE_3_DISTRIBUTION' }]));

  const churn = diffSnapshots(prev, curr);
  assert.deepEqual(churn.entered.map((e) => e.ticker), ['NVDA']);
  assert.deepEqual(churn.dropped.map((d) => d.ticker), ['COST']);
  assert.match(churn.dropped[0].reason, /Stage 2 to Stage 3/);
  assert.equal(churn.churnPct, 33, '1 of 3 names is new');

  const aapl = churn.moved.find((m) => m.ticker === 'AAPL');
  assert.equal(aapl.fromRank, 1);
  assert.equal(aapl.toRank, 2);
  assert.equal(aapl.rankDelta, -1, 'a negative delta means it slipped down the list');
  assert.equal(aapl.because.component, 'probability', 'the component that moved most must be named');
  assert.equal(aapl.because.delta, 12);
});

test('Churn: a complete turnover is called out as noise, not as a strong list', async () => {
  const { buildSnapshot, diffSnapshots } = await import('../engine/PickChurn.js');
  const prev = buildSnapshot('u1', screenOf([pickRow('AAPL', 1, 70), pickRow('MSFT', 2, 65)]));
  const curr = buildSnapshot('u1', screenOf([pickRow('NVDA', 1, 72), pickRow('AMD', 2, 66)]));
  const churn = diffSnapshots(prev, curr);
  assert.equal(churn.churnPct, 100);
  assert.match(churn.headline, /noise/i, 'full turnover must be flagged, not reported neutrally');
});

test('Churn: the snapshot keeps non-picks so a departure can be explained', async () => {
  const { buildSnapshot } = await import('../engine/PickChurn.js');
  const snap = buildSnapshot('u1', screenOf([pickRow('AAPL', 1, 70)], [pickRow('COST', null, 40)], [pickRow('INTC', null, -50)]));
  assert.equal(snap.rows.length, 3, 'picks, watchlist and avoid are all recorded');
  assert.equal(snap.rows.filter((r) => r.pick).length, 1);
  assert.equal(snap.rows.find((r) => r.ticker === 'AAPL').rank, 1);
  assert.equal(snap.rows.find((r) => r.ticker === 'COST').rank, null);
});

test('Hold: a volatile name is expected to reach a barrier sooner', async () => {
  const { expectedHold } = await import('../engine/Screener.js');
  const holdingPeriod = {
    medianDays: 60, p90Days: 252, maxHoldingDays: 252,
    byBarrier: { STOP: { count: 800, sharePct: 50, medianDays: 30 }, TIME: { count: 300, sharePct: 18, medianDays: 252 } },
  };
  const calm = expectedHold({ atrPercent: 1, medianAtrPercent: 2, holdingPeriod });
  const wild = expectedHold({ atrPercent: 4, medianAtrPercent: 2, holdingPeriod });
  assert.ok(wild.typicalDays < calm.typicalDays, 'higher ATR must shorten the expected hold');
  assert.equal(wild.typicalDays, 30, '2x the median ATR halves the median hold');
  assert.equal(calm.typicalDays, 120);
  assert.ok(calm.basis.includes('50%'), 'the stop share belongs in the stated basis');
});

test('Hold: the scale is capped and never exceeds the time barrier', async () => {
  const { expectedHold } = await import('../engine/Screener.js');
  const { BARRIERS } = await import('../config/constants.js');
  const holdingPeriod = { medianDays: 200, p90Days: 252, maxHoldingDays: 252, byBarrier: {} };
  const h = expectedHold({ atrPercent: 0.01, medianAtrPercent: 5, holdingPeriod });
  assert.equal(h.volatilityScale, 2, 'the scale is clamped so one quiet name cannot invent a decade');
  assert.ok(h.typicalDays <= BARRIERS.maxHoldingDays, 'nothing can be held past the time barrier');
});

test('Hold: with no calibration it reports the time barrier and says why', async () => {
  const { expectedHold } = await import('../engine/Screener.js');
  const h = expectedHold({ atrPercent: 2, medianAtrPercent: 2, holdingPeriod: null });
  assert.equal(h.typicalDays, null, 'an uncalibrated estimate must be absent, not guessed');
  assert.match(h.basis, /calibrate/);
});

test('Churn: snapshots round-trip through the store and are owner-scoped', async () => {
  const { savePickSnapshot, latestPickSnapshot } = await import('../data/store.js');
  const { buildSnapshot, diffSnapshots } = await import('../engine/PickChurn.js');

  await savePickSnapshot(buildSnapshot('owner-a', screenOf([pickRow('AAPL', 1, 70)])));
  await savePickSnapshot(buildSnapshot('owner-b', screenOf([pickRow('TSLA', 1, 70)])));

  // Newest first, so owner-a still sees its own run, not owner-b's.
  const a = await latestPickSnapshot('owner-a');
  assert.equal(a.rows.find((r) => r.pick).ticker, 'AAPL', 'one user must not read another user\'s screen');
  assert.equal(await latestPickSnapshot('owner-nobody'), null);

  const next = buildSnapshot('owner-a', screenOf([pickRow('NVDA', 1, 80), pickRow('AAPL', 2, 69)]));
  const churn = diffSnapshots(a, next);
  assert.deepEqual(churn.entered.map((e) => e.ticker), ['NVDA']);
  assert.equal(churn.dropped.length, 0, 'AAPL only slipped a rank, it did not leave');
});

/* ------------------ costs, fill timing, regime filter ----------------- */

// A clean uptrend long enough to clear the 260-bar warm-up, with a jump at the
// end so a profit target is reachable.
function trendBars(n = 400) {
  const bars = [];
  for (let i = 0; i < n; i++) {
    const close = 100 + i * 0.5;
    bars.push({
      date: `2020-01-${String((i % 28) + 1).padStart(2, '0')}-${i}`,
      open: close - 0.1, high: close + 0.5, low: close - 0.5, close, volume: 1e6,
    });
  }
  return bars;
}

test('Backtest: the fill is the next open, never the signal bar close', async () => {
  const { simulate, precompute } = await import('../engine/PooledBacktest.js');
  const bars = trendBars();
  const pre = precompute(bars);
  const bench = bars.map((_, i) => 50 + i * 0.05); // rises slower, so the stock leads
  const benchIndexFor = (i) => i;
  const benchMaSlow = bench.map((c) => c * 0.9);

  const trades = simulate(bars, pre, bench, benchIndexFor, 260, bars.length, {
    costPct: 0, entryDelayDays: 1, benchMaSlow,
  });
  assert.ok(trades.length > 0, 'the rule should fire on a clean uptrend');
  const t = trades[0];
  assert.equal(t.entryPrice, bars[t.entryIndex].open, 'entry must be the open of the fill bar');
  assert.notEqual(t.entryPrice, bars[t.entryIndex - 1].close, 'entering at the signal close is look-ahead');
});

test('Backtest: round-trip cost makes the net return worse than gross', async () => {
  const { simulate, precompute } = await import('../engine/PooledBacktest.js');
  const bars = trendBars();
  const pre = precompute(bars);
  const bench = bars.map((_, i) => 50 + i * 0.05);
  const benchMaSlow = bench.map((c) => c * 0.9);
  const run = (costPct) => simulate(bars, pre, bench, (i) => i, 260, bars.length, { costPct, benchMaSlow });

  const free = run(0);
  const charged = run(0.2);
  assert.equal(free.length, charged.length, 'cost must not change which trades are taken');
  assert.ok(charged[0].returnPct < free[0].returnPct, 'friction has to reduce the net return');
  assert.equal(charged[0].grossReturnPct, free[0].grossReturnPct, 'the gross figure is kept for comparison');
  // 0.2% round trip on a position is worth roughly 0.2 points of return.
  const drag = free[0].returnPct - charged[0].returnPct;
  assert.ok(drag > 0.15 && drag < 0.45, `drag of ${drag} is not the ~0.2% charged`);
});

test('Backtest: the regime filter blocks entries while the index is below its 200-day', async () => {
  const { simulate, precompute } = await import('../engine/PooledBacktest.js');
  const bars = trendBars();
  const pre = precompute(bars);
  const bench = bars.map((_, i) => 50 + i * 0.05);

  // Index beneath its own average throughout: a bear market for the market.
  const bearRegime = bench.map((c) => c * 1.1);
  const bullRegime = bench.map((c) => c * 0.9);

  const blocked = simulate(bars, pre, bench, (i) => i, 260, bars.length, { benchMaSlow: bearRegime });
  const allowed = simulate(bars, pre, bench, (i) => i, 260, bars.length, { benchMaSlow: bullRegime });

  assert.equal(blocked.length, 0, 'no long may be taken while the index is in a downtrend');
  assert.ok(allowed.length > 0, 'the same bars must still trade when the index is healthy');

  // Null disables the gate entirely, which is what the sensitivity run uses.
  const ungated = simulate(bars, pre, bench, (i) => i, 260, bars.length, { benchMaSlow: null });
  assert.ok(ungated.length > 0, 'a null regime series means no gate, not a closed gate');
});

test('Backtest: barriers are anchored to the fill, so R is measured from what you paid', async () => {
  const { simulate, precompute } = await import('../engine/PooledBacktest.js');
  const { BARRIERS } = await import('../config/constants.js');
  const bars = trendBars();
  const pre = precompute(bars);
  const bench = bars.map((_, i) => 50 + i * 0.05);
  const trades = simulate(bars, pre, bench, (i) => i, 260, bars.length, {
    costPct: 0, benchMaSlow: bench.map((c) => c * 0.9),
  });
  const t = trades[0];
  const atrAtSignal = pre.atrSeries[t.entryIndex - 1];
  const expectedStop = t.entryPrice - BARRIERS.stopAtrMultiple * atrAtSignal;
  const impliedR = (t.exitPrice - t.entryPrice) / (t.entryPrice - expectedStop);
  assert.ok(Math.abs(t.rMultiple - impliedR) < 0.05, `R ${t.rMultiple} does not match the fill-anchored stop`);
});

/* ---------------------------- shadow ledger --------------------------- */

const shadowPick = (ticker, over = {}) => ({
  ticker, entryTrigger: 100, stopLoss: 90, profitTarget: 130, suggestedShares: 10,
  price: 98, rankScore: 70, stage: 2, rsRating: 85, ...over,
});

test('Shadow: an order bar that gaps above the trigger fills at its open', async () => {
  const { advance } = await import('../engine/PaperTrading.js');
  const trade = { status: 'PENDING', pickedAt: '2026-01-01', triggerPrice: 100, stopPrice: 90, profitTarget: 130 };
  const p = advance(trade, [{ date: '2026-01-02', open: 104, high: 106, low: 103, close: 105, volume: 1e6 }]);
  assert.equal(p.status, 'OPEN');
  assert.equal(p.entryPrice, 104, 'a gap through a resting buy-stop fills at the open, not the skipped trigger');
});

test('Shadow: the trade\'s own costPct makes the result net; absent means gross', async () => {
  const { advance } = await import('../engine/PaperTrading.js');
  const base = { status: 'OPEN', pickedAt: '2026-01-01', entryDate: '2026-01-02', entryPrice: 100, triggerPrice: 100, stopPrice: 90, profitTarget: 120 };
  const bars = [bar('2026-01-02', 100, 100), { date: '2026-01-03', open: 110, high: 121, low: 109, close: 120, volume: 1e6 }];
  const gross = advance(base, bars);
  const net = advance({ ...base, costPct: 0.2 }, bars);
  assert.equal(gross.returnPct, 20, 'legacy trades without costPct must resolve exactly as before');
  assert.ok(net.returnPct < gross.returnPct && net.returnPct > 19.6, `net ${net.returnPct} should be ~0.2-0.25 below gross`);
});

test('Shadow: every pick is recorded once, with its rank, and repeats are not duplicated', async () => {
  const { recordShadowTrades } = await import('../engine/PaperTrading.js');
  const { listPaperTrades } = await import('../data/store.js');
  const owner = 'shadow-owner-1';

  const first = await recordShadowTrades(owner, [shadowPick('AAA'), shadowPick('BBB'), shadowPick('CCC')], '2026-01-01');
  assert.equal(first.recorded, 3);

  // Next screen: AAA and BBB still listed, DDD new. Only DDD may be added.
  const second = await recordShadowTrades(owner, [shadowPick('BBB'), shadowPick('DDD'), shadowPick('AAA')], '2026-01-02');
  assert.equal(second.recorded, 1, 'a name still open must not be counted again on every re-screen');
  assert.equal(second.alreadyOpen, 2);

  const rows = await listPaperTrades(owner, { source: 'SHADOW' });
  assert.equal(rows.length, 4);
  assert.equal(rows.find((t) => t.ticker === 'DDD').rank, 2, 'rank is the position in the list when recorded');
  assert.ok(rows.every((t) => t.source === 'SHADOW' && t.costPct > 0), 'shadow trades are net of the configured cost');
});

test('Shadow: an impossible order is skipped, not recorded', async () => {
  const { recordShadowTrades } = await import('../engine/PaperTrading.js');
  const out = await recordShadowTrades('shadow-owner-2', [
    shadowPick('BAD1', { entryTrigger: null }),
    shadowPick('BAD2', { stopLoss: 105 }),     // stop above the trigger
    shadowPick('BAD3', { profitTarget: 95 }),  // target below the trigger
    shadowPick('GOOD'),
  ]);
  assert.equal(out.invalid, 3);
  assert.equal(out.recorded, 1);
});

test('Shadow: the manual and shadow ledgers do not mix', async () => {
  const { recordShadowTrades } = await import('../engine/PaperTrading.js');
  const { createPaperTrade, listPaperTrades } = await import('../data/store.js');
  const owner = 'shadow-owner-3';
  await recordShadowTrades(owner, [shadowPick('AUTO')]);
  // A legacy manual row written before `source` existed.
  await createPaperTrade({ owner, ticker: 'MINE', status: 'PENDING', triggerPrice: 100, stopPrice: 90, profitTarget: 130, shares: 5 });

  assert.deepEqual((await listPaperTrades(owner, { source: 'MANUAL' })).map((t) => t.ticker), ['MINE'],
    'a row with no source is a manual trade, and shadow rows must not appear in the manual ledger');
  assert.deepEqual((await listPaperTrades(owner, { source: 'SHADOW' })).map((t) => t.ticker), ['AUTO']);
});

test('Shadow: the benchmark leg lines up on the last bar on or before each date', async () => {
  const { benchReturnPct } = await import('../engine/PaperTrading.js');
  const bench = [
    { date: '2026-01-02', close: 100 },
    { date: '2026-01-05', close: 102 },
    { date: '2026-01-06', close: 110 },
  ];
  assert.equal(benchReturnPct(bench, '2026-01-02', '2026-01-06'), 10);
  // Entry on a benchmark holiday uses the previous close.
  assert.equal(benchReturnPct(bench, '2026-01-03', '2026-01-05'), 2);
  assert.equal(benchReturnPct(bench, '2025-12-01', '2026-01-05'), null, 'a window the benchmark does not cover is unknown, not zero');
});

const closedShadow = (rank, returnPct) => ({
  status: 'CLOSED', barrierHit: returnPct > 0 ? 'TARGET' : 'STOP', rank, returnPct, rMultiple: returnPct / 10, benchReturnPct: 1,
});

test('Rank calibration: too few trades is reported as untested, not as a verdict', async () => {
  const { rankCalibration } = await import('../engine/PaperTrading.js');
  const r = rankCalibration([closedShadow(1, 5), closedShadow(8, -3)]);
  assert.equal(r.verdict, 'INSUFFICIENT');
  assert.equal(r.ci95, null);
  assert.match(r.explanation, /unordered/);
});

test('Rank calibration: detects a ranking that works, one that is noise, and one that is inverted', async () => {
  const { rankCalibration } = await import('../engine/PaperTrading.js');
  const many = (rank, rets) => rets.map((x) => closedShadow(rank, x));
  const wobble = (centre) => Array.from({ length: 20 }, (_, i) => centre + ((i % 5) - 2));

  const works = rankCalibration([...many(1, wobble(8)), ...many(9, wobble(-2))]);
  assert.equal(works.verdict, 'RANK_PREDICTS');
  assert.ok(works.ci95[0] > 0);

  const noise = rankCalibration([...many(2, wobble(1)), ...many(8, wobble(1))]);
  assert.equal(noise.verdict, 'NO_DIFFERENCE', 'equal outcomes must not be called a working ranking');

  const inverted = rankCalibration([...many(1, wobble(-4)), ...many(10, wobble(6))]);
  assert.equal(inverted.verdict, 'RANK_INVERTED');
});

test('Rank calibration: unfilled orders and trades without a rank are left out', async () => {
  const { rankCalibration } = await import('../engine/PaperTrading.js');
  const r = rankCalibration([
    { status: 'CLOSED', barrierHit: 'UNFILLED', rank: 1, returnPct: 0, rMultiple: 0 },
    { ...closedShadow(null, 5) },
    closedShadow(1, 5),
  ]);
  assert.equal(r.buckets.find((b) => b.id === 'top').filled, 1);
});

/* --------------------------- daily scheduler -------------------------- */

test('Daily: New York clock handles the date boundary and daylight saving', async () => {
  const { nyClock } = await import('../engine/DailyScheduler.js');
  // 04:50 UTC on the 31st is still 23:50 on the 30th in New York (EST, UTC-5).
  assert.deepEqual(nyClock(new Date('2026-12-31T04:50:00Z')), { date: '2026-12-30', weekday: 'Wed', minutes: 23 * 60 + 50 });
  // July is EDT, UTC-4: 20:45 UTC is 16:45 local, not 15:45.
  assert.equal(nyClock(new Date('2026-07-15T20:45:00Z')).minutes, 16 * 60 + 45);
  assert.equal(nyClock(new Date('2026-12-30T05:00:00Z')).minutes, 0, 'midnight is 0, not 24:00');
});

test('Daily: runs once per trading day after the close, and only then', async () => {
  const { dailyScreenDue } = await import('../engine/DailyScheduler.js');
  const wed = '2026-12-30';
  const at = (iso, extra = {}) => dailyScreenDue({ now: new Date(iso), lastBarDate: wed, ...extra });

  assert.equal(at('2026-12-30T21:45:00Z').due, true, '16:45 New York on a trading day is due');
  assert.equal(at('2026-12-30T20:00:00Z').due, false, '15:00 is before the bar is final');
  assert.equal(at('2026-12-31T04:50:00Z').due, false, '23:50 is past the cutoff');
  assert.equal(dailyScreenDue({ now: new Date('2027-01-02T22:00:00Z'), lastBarDate: '2027-01-02' }).reason, 'weekend');

  // Summer, EDT: 20:45 UTC is 16:45 local and due.
  assert.equal(dailyScreenDue({ now: new Date('2026-07-15T20:45:00Z'), lastBarDate: '2026-07-15' }).due, true);
});

test('Daily: a holiday is detected from the benchmark having no bar today', async () => {
  const { dailyScreenDue } = await import('../engine/DailyScheduler.js');
  // Thanksgiving 2026, a Thursday: the latest bar is still Wednesday's.
  const r = dailyScreenDue({ now: new Date('2026-11-26T22:00:00Z'), lastBarDate: '2026-11-25' });
  assert.equal(r.due, false);
  assert.match(r.reason, /no session today/);
});

test('Daily: a screen already taken after the close counts; an intraday one does not', async () => {
  const { dailyScreenDue } = await import('../engine/DailyScheduler.js');
  const now = new Date('2026-12-30T23:00:00Z'); // 18:00 New York
  const base = { now, lastBarDate: '2026-12-30' };

  assert.equal(dailyScreenDue({ ...base, lastSnapshotAt: '2026-12-30T21:50:00Z' }).due, false,
    'a run at 16:50 (manual or automatic) is that day\'s record — no second run');
  assert.equal(dailyScreenDue({ ...base, lastSnapshotAt: '2026-12-30T15:00:00Z' }).due, true,
    'a 10:00 intraday screen used an unfinished bar, so the close still needs recording');
  assert.equal(dailyScreenDue({ ...base, lastSnapshotAt: '2026-12-29T22:00:00Z' }).due, true, 'yesterday\'s run does not cover today');
});

test('Daily: outside the window the job returns without touching the data provider', async () => {
  const { runDailyScreens } = await import('../engine/DailyScheduler.js');
  const r = await runDailyScreens({ now: new Date('2026-12-30T15:00:00Z') });
  assert.match(r.skipped, /before/);
  assert.equal(r.results, undefined, 'no account may be screened outside the window');
});

test('Daily: a partial screen is not complete enough to record', async () => {
  const { isCompleteScreen } = await import('../engine/Screener.js');
  assert.equal(isCompleteScreen(52, 52), true);
  assert.equal(isCompleteScreen(50, 52), true, '2 names missing is within tolerance');
  assert.equal(isCompleteScreen(48, 52), false, 'a rate-limited run must not be written into the history');
  assert.equal(isCompleteScreen(0, 0), false);
});

test('Data: a timed-out Yahoo request is retried, not dropped from the screen', async () => {
  const { getBars } = await import('../data/marketDataService.js');
  const realFetch = globalThis.fetch;
  const realProvider = process.env.MARKET_DATA_PROVIDER;

  const n = 300;
  const t0 = Date.UTC(2025, 0, 1) / 1000;
  const body = {
    chart: { result: [{
      timestamp: Array.from({ length: n }, (_, i) => t0 + i * 86400),
      indicators: { quote: [{
        open: Array(n).fill(10), high: Array(n).fill(11), low: Array(n).fill(9),
        close: Array(n).fill(10.5), volume: Array(n).fill(1000),
      }] },
    }] },
  };

  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    // What Render actually produced: the request aborts on its own timeout.
    if (calls === 1) throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    return { ok: true, status: 200, json: async () => body };
  };
  process.env.MARKET_DATA_PROVIDER = 'yahoo';
  try {
    const bars = await getBars('RETRYTEST', 260);
    assert.equal(calls, 2, 'one timeout, then one successful retry');
    assert.equal(bars.length, 260);
  } finally {
    globalThis.fetch = realFetch;
    if (realProvider === undefined) delete process.env.MARKET_DATA_PROVIDER;
    else process.env.MARKET_DATA_PROVIDER = realProvider;
  }
});

test('Concurrency: the serial queue never runs two tasks at once, and survives a failure', async () => {
  const { serialQueue } = await import('../lib/concurrency.js');
  const run = serialQueue();
  let active = 0, maxActive = 0;
  const order = [];
  const task = (id, ms, fail = false) => run(async () => {
    active++; maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, ms));
    active--; order.push(id);
    if (fail) throw new Error(`task ${id} failed`);
    return id;
  });

  const results = await Promise.allSettled([task(1, 30), task(2, 5, true), task(3, 1)]);
  assert.equal(maxActive, 1, 'two screens must never hold the universe in memory at the same time');
  assert.deepEqual(order, [1, 2, 3], 'tasks run in the order they were queued');
  assert.equal(results[1].status, 'rejected');
  assert.equal(results[2].value, 3, 'a failed screen must not jam the queue behind it');
});
