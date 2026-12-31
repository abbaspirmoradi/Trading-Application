// Pick churn: what changed between two screener runs, and why.
//
// Churn is a reliability signal in its own right. A top list that turns over
// completely between runs is not finding persistent leadership — it is fitting
// noise, and the individual names in it deserve less trust than their rank
// scores suggest.

import { BARRIERS } from '../config/constants.js';

/** Reduces a finished screen to the durable record kept for comparison. */
export function buildSnapshot(owner, screen) {
  const rankOf = new Map(screen.picks.map((p, i) => [p.ticker, i + 1]));
  const heldBack = new Map((screen.watchlist ?? []).map((w) => [w.ticker, w.heldBackBy ?? null]));

  // picks + watchlist + avoid, deduplicated — every name the screen had an
  // opinion about, so a departure can be explained rather than guessed at.
  const seen = new Set();
  const rows = [...screen.picks, ...(screen.watchlist ?? []), ...(screen.avoid ?? [])]
    .filter((r) => (seen.has(r.ticker) ? false : seen.add(r.ticker)))
    .map((r) => ({
      ticker: r.ticker,
      rank: rankOf.get(r.ticker) ?? null,
      rankScore: r.rankScore ?? null,
      rankComponents: r.rankComponents ?? {},
      finalAction: r.finalAction ?? null,
      compositeScore: r.compositeScore ?? null,
      probabilityOfProfit: r.probabilityOfProfit ?? null,
      stage: r.stage ?? null,
      rsRating: r.rsRating ?? null,
      price: r.price ?? null,
      blocked: Boolean(r.blocked),
      heldBackBy: heldBack.get(r.ticker) ?? null,
      pick: rankOf.has(r.ticker),
    }));

  return {
    owner,
    generatedAt: screen.generatedAt ? new Date(screen.generatedAt) : new Date(),
    horizon: BARRIERS.horizon,
    universeSize: screen.universeSize,
    analysed: screen.analysed,
    marketTone: screen.marketBreadth?.tone ?? null,
    rows,
  };
}

/** The rank component that moved most between two runs. */
function biggestMover(before = {}, after = {}) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  let best = null;
  for (const k of keys) {
    const delta = Number(((after[k] ?? 0) - (before[k] ?? 0)).toFixed(1));
    if (!best || Math.abs(delta) > Math.abs(best.delta)) best = { component: k, delta };
  }
  return best && best.delta !== 0 ? best : null;
}

/** Plain-language reason a name is no longer a pick. */
function departureReason(prevRow, nowRow) {
  if (!nowRow) return 'Dropped out of the screen entirely';
  if (nowRow.stage !== prevRow.stage && nowRow.stage != null) {
    return `Stage ${prevRow.stage} to Stage ${nowRow.stage}`;
  }
  if (nowRow.blocked && !prevRow.blocked) return `Blocked by ${nowRow.heldBackBy ?? 'a hard veto'}`;
  if (nowRow.heldBackBy) return nowRow.heldBackBy;
  if (nowRow.finalAction !== prevRow.finalAction) {
    return `${prevRow.finalAction} downgraded to ${nowRow.finalAction}`;
  }
  return 'Outranked by other names';
}

/**
 * Diffs the current snapshot against the previous one.
 *
 * `prev` is null on an owner's first ever run, which is reported as such rather
 * than as zero churn — no comparison is not the same as no change.
 */
export function diffSnapshots(prev, curr) {
  const currPicks = curr.rows.filter((r) => r.pick);

  if (!prev) {
    return {
      comparedTo: null,
      firstRun: true,
      headline: 'First recorded screen — there is nothing to compare it against yet. Re-screen tomorrow to see how stable this list is.',
      entered: [], dropped: [], moved: [], held: [],
      churnPct: null,
    };
  }

  const prevPicks = prev.rows.filter((r) => r.pick);
  const prevByTicker = new Map(prev.rows.map((r) => [r.ticker, r]));
  const currByTicker = new Map(curr.rows.map((r) => [r.ticker, r]));
  const prevPickSet = new Set(prevPicks.map((r) => r.ticker));

  const entered = currPicks
    .filter((r) => !prevPickSet.has(r.ticker))
    .map((r) => {
      const was = prevByTicker.get(r.ticker);
      return {
        ticker: r.ticker,
        rank: r.rank,
        rankScore: r.rankScore,
        previously: was ? (was.heldBackBy ?? was.finalAction ?? 'not a pick') : 'not screened',
        because: was ? biggestMover(was.rankComponents, r.rankComponents) : null,
      };
    });

  const dropped = prevPicks
    .filter((r) => !currByTicker.get(r.ticker)?.pick)
    .map((r) => ({
      ticker: r.ticker,
      wasRank: r.rank,
      reason: departureReason(r, currByTicker.get(r.ticker)),
      because: biggestMover(r.rankComponents, currByTicker.get(r.ticker)?.rankComponents),
    }));

  const survivors = currPicks.filter((r) => prevPickSet.has(r.ticker));
  const moved = survivors
    .map((r) => {
      const was = prevByTicker.get(r.ticker);
      return {
        ticker: r.ticker,
        fromRank: was.rank,
        toRank: r.rank,
        rankDelta: was.rank - r.rank, // positive = moved up the list
        scoreDelta: Number(((r.rankScore ?? 0) - (was.rankScore ?? 0)).toFixed(1)),
        because: biggestMover(was.rankComponents, r.rankComponents),
      };
    })
    .filter((m) => m.rankDelta !== 0 || Math.abs(m.scoreDelta) >= 0.1)
    .sort((a, b) => Math.abs(b.rankDelta) - Math.abs(a.rankDelta));

  const held = survivors.filter((r) => !moved.some((m) => m.ticker === r.ticker)).map((r) => r.ticker);

  const churnPct = currPicks.length
    ? Number(((entered.length / currPicks.length) * 100).toFixed(0))
    : null;

  const hours = (new Date(curr.generatedAt) - new Date(prev.generatedAt)) / 3_600_000;

  return {
    comparedTo: new Date(prev.generatedAt).toISOString(),
    hoursSincePrevious: Number(hours.toFixed(1)),
    firstRun: false,
    churnPct,
    entered,
    dropped,
    moved,
    held,
    headline: churnHeadline(churnPct, entered.length, currPicks.length, hours),
  };
}

function churnHeadline(churnPct, enteredCount, total, hours) {
  if (!total) return 'Nothing qualifies in this run, so there is no list to compare.';
  const when = hours < 1 ? 'since the last run minutes ago'
    : hours < 36 ? 'since the last run'
      : `since the last run ${Math.round(hours / 24)} days ago`;
  const stem = `${enteredCount} of ${total} names are new ${when}`;
  if (churnPct >= 60) {
    return `${stem}. That is a near-complete turnover: a list this unstable is tracking short-term noise rather than persistent leadership, and every name in it deserves less weight than its score suggests.`;
  }
  if (churnPct >= 30) {
    return `${stem}. Moderate turnover — the names that stayed are the more durable signal.`;
  }
  if (churnPct > 0) {
    return `${stem}. The list is largely stable, which is what a leadership screen should look like.`;
  }
  return `No change ${when} — the same names in the same order.`;
}
