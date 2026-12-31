// Verification that needs real market data. Run it whenever the network is
// reachable; it needs nothing but node and a live Yahoo connection:
//
//   npm run verify:live
//
// Written because a sandboxed session could not reach Yahoo, so the paper
// trading resolver was only ever exercised against generated bars. These are
// the checks generated bars cannot make.

import 'dotenv/config';
import { getBars, provider } from '../data/marketDataService.js';
import { advance, summarise } from '../engine/PaperTrading.js';
import { BARRIERS } from '../config/constants.js';

let pass = 0, fail = 0, warn = 0;
const ok = (n, d = '') => { console.log(`  PASS  ${n}${d ? ` — ${d}` : ''}`); pass++; };
const no = (n, d) => { console.log(`  FAIL  ${n}\n        ${d}`); fail++; };
const hmm = (n, d) => { console.log(`  WARN  ${n}\n        ${d}`); warn++; };

if (provider() !== 'yahoo') {
  console.error(`MARKET_DATA_PROVIDER is "${provider()}" — set it to yahoo; this script is pointless otherwise.`);
  process.exit(2);
}

console.log(`\nVerifying against live data (horizon ${BARRIERS.horizon})\n`);

/* 1. Are fetched prices split-adjusted?
   If they are not, a split inside a trade looks like a crash and fabricates a
   stop hit — which would corrupt the backtest and the meta-model labels too,
   not only paper trading. A real split should NOT appear as a one-day collapse. */
console.log('1. Split adjustment');
for (const [ticker, note] of [['NVDA', '10:1 in June 2024'], ['AAPL', '4:1 in Aug 2020']]) {
  try {
    const bars = await getBars(ticker, 5040);
    let worst = { drop: 0, date: null };
    for (let i = 1; i < bars.length; i++) {
      const drop = 1 - bars[i].close / bars[i - 1].close;
      if (drop > worst.drop) worst = { drop, date: bars[i].date };
    }
    const pct = (worst.drop * 100).toFixed(1);
    if (worst.drop > 0.5) {
      no(`${ticker} prices are NOT split-adjusted`,
        `A ${pct}% single-session drop on ${worst.date} (${note}). Every bar-walking component is affected: paper trades, the pooled backtest and the meta-model labels. Fix the fetch to use adjusted prices before trusting any of their output.`);
    } else if (worst.drop > 0.25) {
      hmm(`${ticker} has a ${pct}% single-session drop on ${worst.date}`,
        'Large, but possibly a genuine crash rather than an unadjusted split. Check that date against the split history.');
    } else {
      ok(`${ticker} prices look split-adjusted`, `largest single-session drop ${pct}% on ${worst.date} (${note})`);
    }
  } catch (e) { no(`${ticker} fetch`, e.message); }
}

/* 2. Bar integrity — the invariants the resolver relies on. */
console.log('\n2. Bar integrity');
try {
  const bars = await getBars('MSFT', 1300);
  const bad = bars.filter((b) => !(b.high >= b.low && b.high >= b.close && b.low <= b.close && b.volume >= 0));
  bad.length ? no('OHLC invariants', `${bad.length} malformed bars, first ${JSON.stringify(bad[0])}`)
             : ok('OHLC invariants hold', `${bars.length} bars`);
  const dates = bars.map((b) => b.date);
  const sorted = [...dates].sort();
  JSON.stringify(dates) !== JSON.stringify(sorted) ? no('date ordering', 'bars are not ascending by date')
    : new Set(dates).size !== dates.length ? no('duplicate dates', `${dates.length - new Set(dates).size} duplicates`)
    : ok('dates ascending and unique');
} catch (e) { no('bar integrity', e.message); }

/* 3. The resolver on real bars, back-dated so outcomes are already known. */
console.log('\n3. Paper resolver on real history');
const results = [];
for (const ticker of ['AAPL', 'MSFT', 'NVDA', 'AMD', 'COST', 'QCOM']) {
  try {
    const bars = await getBars(ticker, 1300);
    const ref = bars[bars.length - 400];
    const trade = {
      status: 'PENDING',
      pickedAt: ref.date,
      triggerPrice: Number((ref.close * 1.02).toFixed(2)),
      stopPrice: Number((ref.close * 0.90).toFixed(2)),
      profitTarget: Number((ref.close * 1.25).toFixed(2)),
    };
    const p = advance(trade, bars) || { status: 'PENDING' };
    results.push({ ...trade, ...p, ticker });

    if (p.status === 'CLOSED' && p.barrierHit !== 'UNFILLED') {
      const expected = ((p.exitPrice - trade.triggerPrice) / trade.triggerPrice) * 100;
      Math.abs(p.returnPct - expected) > 0.01
        ? no(`${ticker} return arithmetic`, `reported ${p.returnPct}%, recomputed ${expected.toFixed(3)}%`)
        : ok(`${ticker} ${p.barrierHit}`, `entry ${p.entryPrice} on ${p.entryDate} -> exit ${p.exitPrice} on ${p.exitDate}, ${p.returnPct}%`);
      if (p.exitDate <= p.entryDate) no(`${ticker} exit ordering`, `exit ${p.exitDate} not after entry ${p.entryDate}`);
    } else {
      ok(`${ticker} ${p.barrierHit ?? p.status}`, 'resolved without a fill');
    }
  } catch (e) { no(`${ticker} resolver`, e.message); }
}

/* 4. Gap risk — the limitation worth quantifying, not just noting.
   Fills are booked at the exact stop price; when a bar GAPS through the stop,
   a real fill would be at the open, which is worse. */
console.log('\n4. Gap-through-stop exposure');
try {
  let gapped = 0, total = 0, worstSlip = 0;
  for (const ticker of ['AAPL', 'MSFT', 'NVDA', 'AMD', 'TSLA', 'META']) {
    const bars = await getBars(ticker, 1300);
    for (let i = 1; i < bars.length; i++) {
      const prev = bars[i - 1].close;
      const stop = prev * 0.96; // a stop 4% below the prior close
      if (bars[i].low <= stop) {
        total++;
        if (bars[i].open < stop) { // gapped straight through it
          gapped++;
          worstSlip = Math.max(worstSlip, (stop - bars[i].open) / stop);
        }
      }
    }
  }
  const share = total ? (gapped / total) * 100 : 0;
  console.log(`  INFO  ${gapped} of ${total} stop touches (${share.toFixed(1)}%) gapped through the stop`);
  console.log(`        worst slippage past the stop: ${(worstSlip * 100).toFixed(1)}%`);
  console.log(`        The ledger books these at the stop price, so reported losses are optimistic by roughly this much on that ${share.toFixed(0)}% of exits.`);
} catch (e) { no('gap analysis', e.message); }

console.log(`\n${pass} passed, ${fail} failed, ${warn} warnings`);
console.log(summarise(results.map((r) => ({ ...r, status: r.status ?? 'PENDING' }))).verdict);
process.exit(fail ? 1 : 0);
