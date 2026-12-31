// Automatic daily screen.
//
// Once per trading day, half an hour after the US close, every account's
// screen is run so that the pick history and the shadow ledger keep growing
// whether or not anyone opens the Daily Picks tab. A forward test with gaps in
// it is a forward test of whichever days someone happened to look.
//
// No state is kept here. "Already done today" is read from the owner's latest
// snapshot, so a restart mid-evening neither skips nor repeats a day, and a
// manual screen after the close counts as that day's record.
//
// shortcut: each account is screened separately, refetching the universe each
// time (the price cache lives 60s). Fine for a handful of accounts; past that,
// run one market pass and size it per portfolio.

import { screenUniverse } from './Screener.js';
import { listUserIds, getPortfolio, getPerformanceWeights, latestPickSnapshot } from '../data/store.js';
import { getBars } from '../data/marketDataService.js';
import { AGENT_IDS } from '../agents/index.js';
import { BENCHMARK } from '../config/constants.js';

// 16:30 New York: thirty minutes after the close, so the day's bar is final.
const RUN_AFTER_MINUTES = 16 * 60 + 30;
// Stop retrying an incomplete day before the New York date rolls over.
const CUTOFF_MINUTES = 23 * 60 + 30;
const TICK_MS = 15 * 60_000;

/** Calendar date, weekday and minutes since midnight in New York, DST-aware. */
export function nyClock(d = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
    }).formatToParts(d).map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday,
    minutes: (Number(parts.hour) % 24) * 60 + Number(parts.minute),
  };
}

/**
 * Whether an owner's daily screen is due. Pure, so the rules are testable.
 *
 * Holidays need no calendar: on a day the market was shut, the benchmark has
 * no bar dated today, and that is the check.
 */
export function dailyScreenDue({ now = new Date(), lastSnapshotAt = null, lastBarDate = null }) {
  const ny = nyClock(now);
  if (ny.weekday === 'Sat' || ny.weekday === 'Sun') return { due: false, reason: 'weekend' };
  if (ny.minutes < RUN_AFTER_MINUTES) return { due: false, reason: 'before 16:30 New York' };
  if (ny.minutes > CUTOFF_MINUTES) return { due: false, reason: 'past the evening cutoff' };
  if (lastBarDate !== ny.date) return { due: false, reason: `no session today (latest bar ${lastBarDate ?? 'unknown'})` };
  if (lastSnapshotAt) {
    const s = nyClock(new Date(lastSnapshotAt));
    if (s.date === ny.date && s.minutes >= RUN_AFTER_MINUTES) {
      return { due: false, reason: 'already screened after today\'s close' };
    }
  }
  return { due: true, reason: 'due' };
}

let running = false;

/**
 * Runs every due account's screen once. `force` skips the timing rules, for a
 * manual run; it does not skip the completeness gate inside the screener.
 */
export async function runDailyScreens({ now = new Date(), force = false } = {}) {
  if (running) return { skipped: 'a run is already in progress' };
  running = true;
  try {
    const ny = nyClock(now);
    // Cheap to skip early: outside the window nothing is due for anyone.
    if (!force) {
      const window = dailyScreenDue({ now, lastBarDate: ny.date });
      if (!window.due) return { nyDate: ny.date, skipped: window.reason };
    }

    let lastBarDate;
    try {
      lastBarDate = (await getBars(BENCHMARK)).at(-1)?.date ?? null;
    } catch (err) {
      return { nyDate: ny.date, skipped: `benchmark unavailable: ${err.message}` };
    }

    const owners = await listUserIds();
    const performanceWeights = await getPerformanceWeights();
    const results = [];

    for (const owner of owners) {
      const last = await latestPickSnapshot(owner);
      const decision = force
        ? { due: true, reason: 'forced' }
        : dailyScreenDue({ now, lastSnapshotAt: last?.generatedAt, lastBarDate });
      if (!decision.due) { results.push({ owner, ran: false, reason: decision.reason }); continue; }

      try {
        const screen = await screenUniverse({
          owner,
          portfolio: await getPortfolio(owner),
          performanceWeights,
          activeAgentIds: AGENT_IDS,
          limit: 10,
          force: true,
        });
        results.push({
          owner,
          ran: true,
          complete: screen.complete,
          analysed: `${screen.analysed}/${screen.universeSize}`,
          picks: screen.picks.length,
          shadow: screen.shadow ?? null,
          // An incomplete run wrote nothing, so the next tick retries it.
          ...(screen.complete ? {} : { retry: 'next tick' }),
        });
      } catch (err) {
        results.push({ owner, ran: false, reason: err.message });
      }
    }
    return { nyDate: ny.date, lastBarDate, accounts: owners.length, results };
  } finally {
    running = false;
  }
}

/** Starts the in-process timer. DAILY_SCREEN=off disables it. */
export function startDailyScheduler({ log = console.log } = {}) {
  if (String(process.env.DAILY_SCREEN ?? 'on').toLowerCase() === 'off') {
    log('[daily] automatic screen disabled (DAILY_SCREEN=off)');
    return null;
  }

  const tick = async () => {
    try {
      const r = await runDailyScreens();
      // Silent on the many ticks where nothing is due; loud when work happened.
      const ran = r.results?.filter((x) => x.ran) ?? [];
      const failed = r.results?.filter((x) => !x.ran && !/already|no session|weekend|before|cutoff/.test(x.reason)) ?? [];
      if (ran.length || failed.length) {
        log(`[daily] ${r.nyDate}: screened ${ran.length} account(s)`
          + `${ran.some((x) => !x.complete) ? ', some incomplete (will retry)' : ''}`
          + `${failed.length ? `, ${failed.length} failed` : ''}`);
      }
    } catch (err) {
      log(`[daily] run failed: ${err.message}`);
    }
  };

  const timer = setInterval(tick, TICK_MS);
  timer.unref?.();
  // First look a minute after boot, so a restart during the evening window
  // catches up without waiting a full tick.
  setTimeout(tick, 60_000).unref?.();
  log('[daily] automatic screen on — weekdays after 16:30 New York');
  return timer;
}
